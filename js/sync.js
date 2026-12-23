/* 同步：行程存在你自己的 GitHub 私有仓库里，每个方案一个文件 trips/<id>.json。
   每台设备各自拉取、合并、推送；同一个方案两边都改了，以最后改的那边为准。
   令牌只存在各自的设备上，不进代码。 */
window.TP = window.TP || {};
(function (TP) {
  const U = TP.U;
  const API = 'https://api.github.com';
  const CFG = 'tp.sync.cfg', META = 'tp.sync.meta', DEAD = 'tp.sync.dead', LOCK = 'tp.sync.lock';
  const ME = Math.random().toString(36).slice(2);
  const S = (TP.Sync = { state: 'off', msg: '', last: +(localStorage.getItem('tp.sync.last') || 0), APP_URL: 'https://yichigo.github.io/travelplan/', REPO: 'travelplan-data' });
  let A = null, busy = false, again = false, retryT = null, soonT = null, lastTry = 0;
  const listeners = [];

  S.cfg = () => { const c = U.store.get(CFG, null); return c && c.token && c.owner && c.repo ? c : null; };
  S.on = () => !!S.cfg();
  const meta = () => Object.assign({ sha: {}, at: {} }, U.store.get(META, {}) || {});
  const saveMeta = (m) => U.store.set(META, m);
  // 删掉的方案：{id: 删除时间}。单独存、每次现读现写，同步进行到一半时删也不会丢
  const dead = () => U.store.get(DEAD, {}) || {};
  const setDead = (id, v) => { const d = dead(); if (v == null) delete d[id]; else d[id] = v; U.store.set(DEAD, d); };

  // 没动过的示例、从没改过的空方案不上传
  S.pristine = (t) => !t.updated && (t.sample === TP.SAMPLE_VERSION || !(t.stops || []).length);

  S.onState = (fn) => listeners.push(fn);
  const setState = (st, msg) => {
    const was = S.state;
    S.state = st; S.msg = msg || '';
    listeners.forEach((fn) => { try { fn(st, was); } catch (e) { console.warn(e); } });
  };

  /* ---------- GitHub ---------- */
  class HttpErr extends Error { constructor(status, msg) { super(msg || 'HTTP ' + status); this.status = status; } }
  const gh = (path, opt, cfg) => fetch(API + path, Object.assign({ cache: 'no-cache' }, opt || {}, {
    headers: Object.assign({ Authorization: 'Bearer ' + cfg.token, Accept: 'application/vnd.github+json' }, (opt && opt.headers) || {}),
  }));
  const ok = async (r) => {
    if (r.ok) return r;
    let m = '';
    try { m = (await r.json()).message || ''; } catch (e) { /* 没有正文 */ }
    throw new HttpErr(r.status, m);
  };
  const fpath = (cfg, id) => `/repos/${cfg.owner}/${cfg.repo}/contents/trips${id ? '/' + encodeURIComponent(id) + '.json' : ''}`;
  const b64 = (str) => {
    const bytes = new TextEncoder().encode(str);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  };

  const list = async (cfg) => {
    const r = await gh(fpath(cfg), null, cfg);
    if (r.status === 404) return new Map(); // 还一个文件都没有
    await ok(r);
    const out = new Map();
    for (const f of await r.json()) {
      const m = /^(.+)\.json$/.exec(f.name || '');
      if (f.type === 'file' && m) out.set(m[1], f.sha);
    }
    return out;
  };
  const getFile = async (cfg, id) => {
    const r = await ok(await gh(fpath(cfg, id), { headers: { Accept: 'application/vnd.github.raw+json' } }, cfg));
    return JSON.parse(await r.text());
  };
  const put = async (cfg, id, obj, sha) => {
    const body = { message: (obj.deleted ? '删除 ' : '') + (obj.name || id), content: b64(JSON.stringify(obj)) };
    if (sha) body.sha = sha;
    const r = await gh(fpath(cfg, id), { method: 'PUT', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }, cfg);
    if (r.status === 409 || r.status === 422) throw new HttpErr(409, 'conflict');
    await ok(r);
    return (await r.json()).content.sha;
  };

  const msgOf = (e) => {
    if (e instanceof HttpErr) {
      if (e.status === 401) return '令牌无效或已过期，重新连接一下';
      if (e.status === 403) return /rate limit/i.test(e.message) ? 'GitHub 请求太频繁，过一会儿自动重试' : '令牌没有写入权限';
      if (e.status === 404) return `找不到仓库 ${S.cfg() ? S.cfg().owner + '/' + S.cfg().repo : ''}`;
      return 'GitHub 出错：' + e.message;
    }
    return '同步出错：' + (e && e.message ? e.message : e);
  };
  const offline = (e) => !(e instanceof HttpErr);
  S.api = { gh: (path, opt) => gh(path, opt, S.cfg()), ok, b64 }; // 给「给朋友看」用

  /* ---------- 合并 ----------
     每个方案记住「上次两边一致的版本」（m.sha：GitHub 上那个文件版本；m.at：当时本机的 updated）。
     - 只有一边改过：直接用改过的那边
     - 两边都改过：拿上次一致的版本做底，按站点、按字段三方合并，两边的改动都留下；
       只有同一站的同一个字段两边都改了，才取后改的那边 */
  const stable = (v) => {
    if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
    if (v && typeof v === 'object') return '{' + Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}';
    return JSON.stringify(v === undefined ? null : v);
  };
  const same = (a, b) => stable(a) === stable(b);
  const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
  // 一个值的三方合并。两边改了同一处：先用云端的（别的设备已经在用它了），本机的值记下来让你挑
  const quiet = (path) => path.includes('leg') && !/^(mode|min)$/.test(path[path.length - 1]); // 路段的缓存（Google 车程、路线形状）不用问
  const pick = (b, l, r, path, cx) => {
    if (same(l, r)) return l;
    if (same(l, b)) return r;
    if (same(r, b)) return l;
    if (isObj(l) && isObj(r)) {
      const bb = isObj(b) ? b : {}, out = {};
      for (const k of new Set([...Object.keys(l), ...Object.keys(r), ...Object.keys(bb)])) {
        const v = pick(bb[k], l[k], r[k], path.concat(k), cx);
        if (v !== undefined) out[k] = v;
      }
      return out;
    }
    if (!quiet(path)) cx.conflicts.push({ kind: 'field', path, cloud: r, local: l });
    return r;
  };
  // 有 id 的列表（站点、分天）：按 id 合并内容；顺序取动过顺序的那边，两边都动过就用云端的；
  // 另一边新加的插在它原来的前一项后面
  const mergeList = (B, L, R, cx) => {
    B = B || []; L = L || []; R = R || [];
    const bm = new Map(B.map((x) => [x.id, x])), lm = new Map(L.map((x) => [x.id, x])), rm = new Map(R.map((x) => [x.id, x]));
    const keep = new Map();
    for (const id of new Set([...lm.keys(), ...rm.keys(), ...bm.keys()])) {
      const b = bm.get(id), l = lm.get(id), r = rm.get(id);
      if (l && r) keep.set(id, b ? pick(b, l, r, ['stops', id], cx) : r);
      else if (l && !r) {
        if (!b) keep.set(id, l);
        else if (!same(l, b)) { keep.set(id, l); if (!l.brk) cx.conflicts.push({ kind: 'del', id, by: 'cloud', item: l }); } // 云端删了、本机改过：先留着
      } else if (r && !l) {
        if (!b) keep.set(id, r);
        else if (!same(r, b)) { keep.set(id, r); if (!r.brk) cx.conflicts.push({ kind: 'del', id, by: 'local', item: r }); } // 本机删了、云端改过：先留着
      }
    }
    const rel = (list, other) => { const o = new Set(other.map((x) => x.id)); return list.map((x) => x.id).filter((id) => o.has(id)); };
    const moved = (X) => rel(B, X).join() !== rel(X, B).join();
    const lMoved = moved(L), rMoved = moved(R);
    const [P, Q] = lMoved && !rMoved ? [L, R] : [R, L];
    if (lMoved && rMoved && rel(L, R).join() !== rel(R, L).join()) cx.conflicts.push({ kind: 'order', local: L.map((x) => x.id) });
    const order = P.map((x) => x.id).filter((id) => keep.has(id));
    const placed = new Set(order);
    Q.forEach((x, i) => {
      if (!keep.has(x.id) || placed.has(x.id)) return;
      let at = 0;
      for (let j = i - 1; j >= 0; j--) { const k = order.indexOf(Q[j].id); if (k >= 0) { at = k + 1; break; } }
      order.splice(at, 0, x.id); placed.add(x.id);
    });
    for (const id of keep.keys()) if (!placed.has(id)) order.push(id);
    return order.map((id) => keep.get(id));
  };
  // 返回 { trip, conflicts }
  S.merge = (B, L, R) => {
    const cx = { conflicts: [] };
    if (!B || B.deleted) {
      // 不知道上次一致的版本（比如刚重新连上）：整份取后改的
      return { trip: (L.updated || 0) >= (R.updated || 0) ? L : R, conflicts: [] };
    }
    const strip = (t) => Object.assign({}, t, { stops: null, updated: null });
    const out = pick(strip(B), strip(L), strip(R), [], cx);
    out.stops = mergeList(B.stops, L.stops, R.stops, cx);
    out.id = L.id;
    out.updated = Date.now();
    return { trip: out, conflicts: cx.conflicts };
  };
  const getBlob = async (cfg, sha) => {
    const r = await gh(`/repos/${cfg.owner}/${cfg.repo}/git/blobs/${sha}`, { headers: { Accept: 'application/vnd.github.raw+json' } }, cfg);
    if (!r.ok) return null;
    try { return JSON.parse(await r.text()); } catch (e) { return null; }
  };

  const once = async (cfg) => {
    const m = meta();
    const remote = await list(cfg);
    const byId = new Map(A.trips.map((t) => [t.id, t]));
    const dd = dead();
    const localChanged = (id) => {
      const L = byId.get(id);
      if (L) return (L.updated || 0) !== m.at[id];
      return dd[id] != null && dd[id] !== m.at[id];
    };

    // 拉：远端有、和上次一致的版本不一样的
    const todo = [];
    for (const [id, sha] of remote) {
      if (m.sha[id] === sha) continue;
      const R = await getFile(cfg, id);
      if (!R || (!R.deleted && !Array.isArray(R.stops))) continue;
      let B = null;
      if (localChanged(id) && m.sha[id]) B = await getBlob(cfg, m.sha[id]);
      todo.push({ id, sha, R, B });
    }
    if (todo.length && A.busyUI()) return 'busy'; // 正在改东西：先不换进来，等改完再合并（两边的改动都会留下）

    let changed = false;
    const found = [];
    for (const { id, sha, R, B } of todo) {
      const L = byId.get(id);
      const mine = localChanged(id) && !(L && S.pristine(L));
      if (!mine) {
        // 本机没改过：直接用远端的
        if (R.deleted) { if (L) { byId.delete(id); changed = true; } setDead(id, R.updated || 0); m.at[id] = R.updated || 0; }
        else { byId.set(id, R); setDead(id, null); changed = true; m.at[id] = R.updated || 0; }
      } else if (R.deleted) {
        // 远端删了、本机还在改：留着，等下传上去
        m.at[id] = -1;
      } else if (!L) {
        // 本机删了、远端又改过：留远端改过的
        byId.set(id, R); setDead(id, null); changed = true; m.at[id] = R.updated || 0;
      } else {
        const { trip: X, conflicts } = S.merge(B, L, R);
        if (X === R) { byId.set(id, R); m.at[id] = R.updated || 0; }
        else { byId.set(id, X); m.at[id] = -1; }
        if (conflicts.length) found.push({ id, name: X.name || L.name || '', conflicts });
        changed = true;
      }
      m.sha[id] = sha; // 现在的底是远端这一版
    }
    if (changed) {
      let ids = A.trips.map((t) => t.id).filter((id) => byId.has(id));
      for (const id of byId.keys()) if (!ids.includes(id)) ids.push(id);
      // 刚连上的设备：远端有行程的话，本机没动过的示例就不要了
      if (m.fresh && ids.some((id) => !S.pristine(byId.get(id)))) ids = ids.filter((id) => !S.pristine(byId.get(id)));
      A.applySync(ids.map((id) => byId.get(id)));
    }
    if (remote.size || changed) delete m.fresh;
    saveMeta(m);
    // 两边改了同一处：已经先用云端的，告诉你本机原来是什么，让你挑
    if (found.length && S.onConflict) setTimeout(() => S.onConflict(found), 0);

    // 推：这台设备上改过、还没传上去的（PUT 带着远端现在的版本号，期间远端又变了就 409，重来一轮）
    for (const t of A.trips.slice()) {
      if (S.pristine(t)) continue;
      const u = t.updated || 0;
      if (remote.has(t.id) && m.at[t.id] === u) continue;
      try {
        m.sha[t.id] = await put(cfg, t.id, t, remote.get(t.id));
        m.at[t.id] = u;
        saveMeta(m);
        if (TP.Share) TP.Share.dirty(t.id);
      } catch (e) {
        if (e.status === 409) return 'conflict';
        throw e;
      }
    }
    // 删掉的方案留一个标记，别的设备看到就跟着删
    const d2 = dead();
    for (const id of Object.keys(d2)) {
      const du = d2[id];
      if (A.trips.some((t) => t.id === id)) { setDead(id, null); continue; }
      if (!remote.has(id) || m.at[id] === du) continue;
      try {
        m.sha[id] = await put(cfg, id, { id, deleted: true, updated: du }, remote.get(id));
        m.at[id] = du;
        saveMeta(m);
        if (TP.Share) TP.Share.dirty(id);
      } catch (e) {
        if (e.status === 409) return 'conflict';
        throw e;
      }
    }
    saveMeta(m);
    return null;
  };

  // 几个行程栏同时开着（插件每个标签页一个）时，同一时间只让一个去同步
  const lock = () => {
    const l = U.store.get(LOCK, null), now = Date.now();
    if (l && l.by !== ME && l.until > now) return false;
    U.store.set(LOCK, { by: ME, until: now + 30000 });
    return true;
  };
  const unlock = () => { const l = U.store.get(LOCK, null); if (l && l.by === ME) try { localStorage.removeItem(LOCK); } catch (e) { /* 忽略 */ } };
  const retry = (ms) => { clearTimeout(retryT); retryT = setTimeout(() => S.sync(), ms); };

  S.sync = async () => {
    const cfg = S.cfg();
    if (!cfg || !A) return;
    if (busy) { again = true; return; }
    if (A.busyUI()) return retry(3000);
    if (!lock()) return retry(4000);
    busy = true; lastTry = Date.now();
    if (S.state !== 'ok') setState('busy');
    try {
      let res = null;
      for (let round = 0; round < 4; round++) {
        again = false;
        res = await once(cfg);
        if (res === 'busy') break;
        if (!res && !again) break;
      }
      if (res === 'busy') { retry(3000); if (S.state === 'busy') setState('ok'); }
      else { S.last = Date.now(); try { localStorage.setItem('tp.sync.last', String(S.last)); } catch (e) { /* 忽略 */ } setState('ok'); }
    } catch (e) {
      console.warn('同步', e);
      if (offline(e)) setState('offline', '没网，联网后自动同步');
      else setState('err', msgOf(e));
      retry(offline(e) ? 20000 : 60000);
    } finally {
      busy = false;
      unlock();
      if (again) { again = false; S.soon(500); }
    }
  };
  S.soon = (ms) => { if (!S.on()) return; clearTimeout(soonT); soonT = setTimeout(() => S.sync(), ms == null ? 1500 : ms); };

  // 本机改动了（每次保存都会调）
  S.changed = () => S.soon(1500);
  // 本机删掉了某个方案
  S.dead = (id) => { setDead(id, Date.now()); S.soon(800); };

  /* ---------- 连接、断开 ---------- */
  S.connect = async (token) => {
    const c0 = { token: String(token || '').trim() };
    if (!c0.token) throw new Error('先粘贴令牌');
    let login;
    try { login = (await (await ok(await gh('/user', null, c0))).json()).login; }
    catch (e) { throw new Error(e.status === 401 ? '令牌不对，确认整串都复制了' : msgOf(e)); }
    let repo = null;
    const r = await gh(`/repos/${login}/${S.REPO}`, null, c0);
    if (r.ok) repo = await r.json();
    else {
      // 仓库不叫 travelplan-data：令牌能看到的私有仓库只有一个就用它
      const rr = await gh('/user/repos?per_page=100&sort=updated', null, c0);
      if (rr.ok) { const rs = (await rr.json()).filter((x) => x.private); if (rs.length === 1) repo = rs[0]; }
    }
    if (!repo) throw new Error(`令牌看不到 ${S.REPO} 仓库。建令牌时 Repository access 要选它`);
    if (!repo.private) throw new Error(`${repo.full_name} 是公开仓库，行程会被别人看到。请用私有仓库`);
    U.store.set(CFG, { owner: repo.owner.login, repo: repo.name, token: c0.token });
    saveMeta({ sha: {}, at: {}, fresh: true });
    setState('busy');
    S.soon(0);
    return S.cfg();
  };
  S.disconnect = () => {
    try { localStorage.removeItem(CFG); } catch (e) { /* 忽略 */ }
    U.store.set('tp.sync.skip', true);
    saveMeta({ sha: {}, at: {} });
    try { localStorage.removeItem(DEAD); } catch (e) { /* 忽略 */ }
    setState('off');
  };

  /* ---------- 同步密码：固定网址 + 密码就能连上 ----------
     加密后的令牌放在网站上（公开仓库 travelplan 的 sync.json），没有密码解不开：
     密码 → PBKDF2（SHA-256，100 万次）→ AES-GCM 密钥。新设备打开网址、输入密码，取回令牌连上同步。 */
  const ITER = 1000000;
  S.CODE_REPO = 'travelplan';
  S.MIN_PW = 8;
  const te = new TextEncoder(), td = new TextDecoder();
  const b64u = (bytes) => { let s = ''; bytes.forEach((b) => { s += String.fromCharCode(b); }); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
  const unb64u = (s) => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  const keyFrom = async (pw, salt, iter, use) => {
    const base = await crypto.subtle.importKey('raw', te.encode(String(pw).normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, [use]);
  };
  S.appUrl = () => (/^https:$/.test(location.protocol) && !/^chrome-extension:/.test(location.href) ? location.origin + location.pathname.replace(/[^/]*$/, '') : S.APP_URL);
  // 网站上的 sync.json（插件里从 GitHub Pages 取，网页版取同一个网站上的）
  const vaultUrl = () => (/^https?:$/.test(location.protocol) ? 'sync.json' : S.APP_URL + 'sync.json');
  S.vault = async () => {
    try {
      const r = await fetch(vaultUrl(), { cache: 'no-store' });
      if (!r.ok) return null;
      const v = await r.json();
      return v && v.ct && v.iv && v.salt ? v : null;
    } catch (e) { return null; }
  };
  S.weak = (pw) => {
    if (String(pw).length < S.MIN_PW) return `至少 ${S.MIN_PW} 位`;
    if (/^\d+$/.test(pw)) return '别用纯数字，加上字母';
    if (/^(.)\1+$/.test(pw)) return '太简单了';
    return '';
  };
  // 设同步密码：把加密后的令牌写到 travelplan 仓库（令牌要有这个仓库的写权限）
  S.setPassword = async (pw) => {
    const c = S.cfg();
    if (!c) throw new Error('还没连上同步');
    const w = S.weak(pw);
    if (w) throw new Error(w);
    const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await keyFrom(pw, salt, ITER, 'encrypt');
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, te.encode(JSON.stringify([c.owner, c.repo, c.token]))));
    const vault = { v: 2, kdf: 'PBKDF2-SHA256', iter: ITER, salt: b64u(salt), iv: b64u(iv), ct: b64u(ct) };
    const path = `/repos/${c.owner}/${S.CODE_REPO}/contents/sync.json`;
    const cur = await gh(path, null, c);
    if (cur.status === 401) throw new Error('令牌无效或已过期，重新连接一下');
    if (cur.status === 403 || (cur.status === 404 && !(await gh(`/repos/${c.owner}/${S.CODE_REPO}`, null, c)).ok)) throw new Error('noaccess');
    const sha = cur.ok ? (await cur.json()).sha : undefined;
    const body = { message: '同步密码', content: b64(JSON.stringify(vault, null, 1) + '\n') };
    if (sha) body.sha = sha;
    const r = await gh(path, { method: 'PUT', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }, c);
    if (r.status === 403 || r.status === 404) throw new Error('noaccess');
    await ok(r);
    try { localStorage.setItem('tp.sync.pwset', String(Date.now())); } catch (e) { /* 忽略 */ }
    return true;
  };
  // 新设备：输入同步密码，连上
  S.unlock = async (pw, vault) => {
    vault = vault || (await S.vault());
    if (!vault) throw new Error('还没设同步密码。先在已经连上的设备上设一个');
    const key = await keyFrom(pw, unb64u(vault.salt), vault.iter || ITER, 'decrypt');
    let plain;
    try { plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64u(vault.iv) }, key, unb64u(vault.ct)); }
    catch (e) { throw new Error('密码不对'); }
    const [owner, repo, token] = JSON.parse(td.decode(plain));
    const c = S.cfg();
    if (!c || c.token !== token || c.owner !== owner || c.repo !== repo) {
      U.store.set(CFG, { owner, repo, token });
      saveMeta({ sha: {}, at: {}, fresh: true });
    }
    setState('busy');
    S.soon(0);
    return S.cfg();
  };

  // 没连上的设备打开时：网站上有同步密码，就问一次（取消了这台设备就不再主动问）
  S.onAsk = null;
  S.onConflict = null;
  S.init = (app) => {
    A = app;
    if (/[#&]sync=/.test(location.hash || '')) history.replaceState(null, '', location.pathname + location.search);
    if (A.ro) return; // 朋友的只读查看：不同步
    if (S.on()) setState('busy');
    const kick = () => { if (S.on() && Date.now() - lastTry > 5000) S.sync(); };
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') kick(); });
    window.addEventListener('focus', kick);
    window.addEventListener('online', () => S.soon(300));
    setInterval(() => { if (document.visibilityState === 'visible') kick(); }, 60000);
    if (S.on()) S.soon(0);
    else if (!A.ro && !U.store.get('tp.sync.skip', false)) {
      Promise.all([S.vault(), TP.Share ? TP.Share.index().catch(() => null) : null]).then(([v, idx]) => { if ((v || idx) && !S.on() && S.onAsk) S.onAsk(v, idx); });
    }
  };
  S.skipAsk = () => U.store.set('tp.sync.skip', true);

  /* ---------- 二维码 ---------- */
  S.qrSvg = (text) => {
    if (typeof qrcode !== 'function') return '';
    const q = qrcode(0, 'L');
    q.addData(text);
    q.make();
    return q.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
  };
})(window.TP);
