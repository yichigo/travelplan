/* 同步：行程存在你自己的 GitHub 私有仓库里，每个方案一个文件 trips/<id>.json。
   每台设备各自拉取、合并、推送；同一个方案两边都改了，以最后改的那边为准。
   令牌只存在各自的设备上，不进代码。 */
window.TP = window.TP || {};
(function (TP) {
  const U = TP.U;
  const API = 'https://api.github.com';
  const CFG = 'tp.sync.cfg', META = 'tp.sync.meta', DEAD = 'tp.sync.dead', LOCK = 'tp.sync.lock';
  const ME = Math.random().toString(36).slice(2);
  const S = (TP.Sync = { state: 'off', msg: '', last: 0, APP_URL: 'https://yichigo.github.io/travelplan/', REPO: 'travelplan-data' });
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

  /* ---------- 合并 ---------- */
  const once = async (cfg) => {
    const m = meta();
    const remote = await list(cfg);

    // 拉：远端有、这台设备没见过的版本
    const got = [];
    for (const [id, sha] of remote) if (m.sha[id] !== sha) got.push([id, sha, await getFile(cfg, id)]);
    if (got.length && A.busyUI()) return 'busy'; // 正在改东西，等会儿再合并，免得把你手上的改动冲掉

    const byId = new Map(A.trips.map((t) => [t.id, t]));
    let changed = false;
    for (const [id, sha, R] of got) {
      const L = byId.get(id);
      const lu = L ? (L.updated || 0) : (dead()[id] || 0);
      const ru = R.updated || 0;
      if (ru >= lu || (L && S.pristine(L))) {
        if (R.deleted) { if (L) { byId.delete(id); changed = true; } setDead(id, ru); }
        else if (R && Array.isArray(R.stops)) { byId.set(id, R); setDead(id, null); changed = true; }
        m.at[id] = ru;
      }
      m.sha[id] = sha;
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

    // 推：这台设备上改过、还没传上去的
    for (const t of A.trips.slice()) {
      if (S.pristine(t)) continue;
      const u = t.updated || 0;
      if (remote.has(t.id) && m.at[t.id] === u) continue;
      try {
        m.sha[t.id] = await put(cfg, t.id, t, remote.get(t.id));
        m.at[t.id] = u;
        saveMeta(m);
      } catch (e) {
        if (e.status === 409) { delete m.sha[t.id]; saveMeta(m); return 'conflict'; }
        throw e;
      }
    }
    // 删掉的方案留一个标记，别的设备看到就跟着删
    const dd = dead();
    for (const id of Object.keys(dd)) {
      const du = dd[id];
      if (A.trips.some((t) => t.id === id)) { setDead(id, null); continue; }
      if (!remote.has(id) || m.at[id] === du) continue;
      try {
        m.sha[id] = await put(cfg, id, { id, deleted: true, updated: du }, remote.get(id));
        m.at[id] = du;
        saveMeta(m);
      } catch (e) {
        if (e.status === 409) { delete m.sha[id]; saveMeta(m); return 'conflict'; }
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
      else { S.last = Date.now(); setState('ok'); }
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
    saveMeta({ sha: {}, at: {} });
    try { localStorage.removeItem(DEAD); } catch (e) { /* 忽略 */ }
    setState('off');
  };

  /* ---------- 在别的设备上打开：链接里放的是加密后的令牌，要输入你设的密码才能解开 ----------
     密码 → PBKDF2（SHA-256，60 万次）→ AES-GCM 密钥。链接是 #sync=版本+盐+IV+密文（base64url），
     # 后面的部分不会发给网站服务器。 */
  const ITER = 600000;
  const te = new TextEncoder(), td = new TextDecoder();
  const b64u = (bytes) => { let s = ''; bytes.forEach((b) => { s += String.fromCharCode(b); }); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
  const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  const keyFrom = async (pw, salt, use) => {
    const base = await crypto.subtle.importKey('raw', te.encode(String(pw).normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: ITER, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, [use]);
  };
  S.appUrl = () => (/^https:$/.test(location.protocol) ? location.origin + location.pathname : S.APP_URL);
  S.MIN_PW = 6;
  S.sealLink = async (pw) => {
    const c = S.cfg();
    if (!c) throw new Error('还没连上同步');
    const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await keyFrom(pw, salt, 'encrypt');
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, te.encode(JSON.stringify([c.owner, c.repo, c.token]))));
    const blob = new Uint8Array(29 + ct.length);
    blob[0] = 1; blob.set(salt, 1); blob.set(iv, 17); blob.set(ct, 29);
    return S.appUrl() + '#sync=' + b64u(blob);
  };
  // 用密码解开链接，连上同步
  S.unlock = async (blob, pw) => {
    let b;
    try { b = unb64u(blob); } catch (e) { throw new Error('链接不完整，重新扫一次'); }
    if (b[0] !== 1 || b.length < 46) throw new Error('链接不完整，重新扫一次');
    const key = await keyFrom(pw, b.slice(1, 17), 'decrypt');
    let plain;
    try { plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.slice(17, 29) }, key, b.slice(29)); }
    catch (e) { throw new Error('密码不对'); }
    const [owner, repo, token] = JSON.parse(td.decode(plain));
    const c = S.cfg();
    if (!c || c.token !== token || c.owner !== owner || c.repo !== repo) {
      U.store.set(CFG, { owner, repo, token });
      saveMeta({ sha: {}, at: {}, fresh: true });
    }
    clearCookie();
    setState('busy');
    S.soon(0);
    return S.cfg();
  };

  S.ios = () => /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  S.standalone = () => (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
  const cpath = () => location.pathname.replace(/[^/]*$/, '');
  const clearCookie = () => { if (/(?:^|;\s*)tpsync=/.test(document.cookie || '')) document.cookie = 'tpsync=; path=' + cpath() + '; max-age=0; secure; samesite=strict'; };
  const fromHash = () => {
    const m = /[#&]sync=([A-Za-z0-9_-]{40,})/.exec(location.hash || '');
    history.replaceState(null, '', location.pathname + location.search);
    if (!m) return null;
    // iPhone 上「添加到主屏幕」的图标和 Safari 不共用存储，只会带上 cookie：加密的链接先放一天，装好的图标打开时再输一次密码
    if (S.ios() && !S.standalone()) document.cookie = 'tpsync=' + m[1] + '; path=' + cpath() + '; max-age=86400; secure; samesite=strict';
    return m[1];
  };
  const fromCookie = () => {
    if (!S.standalone() || S.on()) return null;
    const m = /(?:^|;\s*)tpsync=([A-Za-z0-9_-]{40,})/.exec(document.cookie || '');
    return m ? m[1] : null;
  };

  // 有人用加密链接打开：交给界面去问密码（ui.js 设置 S.onPair）
  S.onPair = null;
  S.init = (app) => {
    A = app;
    const pending = /[#&]sync=/.test(location.hash || '') ? fromHash() : fromCookie();
    if (S.on()) setState('busy');
    const kick = () => { if (S.on() && Date.now() - lastTry > 5000) S.sync(); };
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') kick(); });
    window.addEventListener('focus', kick);
    window.addEventListener('online', () => S.soon(300));
    setInterval(() => { if (document.visibilityState === 'visible') kick(); }, 60000);
    if (S.on()) S.soon(0);
    if (pending && S.onPair) setTimeout(() => S.onPair(pending), 0);
  };

  /* ---------- 二维码 ---------- */
  S.qrSvg = (text) => {
    if (typeof qrcode !== 'function') return '';
    const q = qrcode(0, 'L');
    q.addData(text);
    q.make();
    return q.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
  };
})(window.TP);
