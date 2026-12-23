/* 给朋友看：同一个网址，输入分享密码就是只读查看。
   朋友拿到的只是标了「给朋友看」的那些方案的加密副本，解不开你的令牌，所以改不了。
   - 副本放在公开仓库 travelplan 的 shares 分支（shares/<方案id>.json、shares/index.json），不会触发网站重建
   - 分享密码 → PBKDF2-SHA256（60 万次）→ AES-GCM 密钥 K；K 存在私有仓库 travelplan-data 的 share.json，
     你的每台设备都用它更新副本；朋友那边用分享密码自己算出 K
   - 只有在这台设备上改过（并且已经同步上去）的方案才更新副本，免得几台设备重复写 */
window.TP = window.TP || {};
(function (TP) {
  const U = TP.U;
  const Sh = (TP.Share = { state: '', msg: '', last: 0 });
  const ITER = 600000, BRANCH = 'shares', DIR = 'shares';
  const DIRTY = 'tp.share.dirty', VIEW = 'tp.view';
  const S = () => TP.Sync;
  const te = new TextEncoder(), td = new TextDecoder();
  const rand = (n) => crypto.getRandomValues(new Uint8Array(n));
  const b64u = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
  const unb64u = (s) => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

  // 代码仓库（网站）是哪个：从网址 yichigo.github.io/travelplan 推出来
  const code = () => { const u = new URL(S().APP_URL); return { owner: u.hostname.split('.')[0], repo: u.pathname.split('/').filter(Boolean)[0] || 'travelplan' }; };
  Sh.RAW = () => { const c = code(); return `https://raw.githubusercontent.com/${c.owner}/${c.repo}/${BRANCH}/${DIR}/`; };

  const derive = async (pw, salt, iter) => {
    const base = await crypto.subtle.importKey('raw', te.encode(String(pw).normalize('NFC')), 'PBKDF2', false, ['deriveBits']);
    return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' }, base, 256));
  };
  const aes = (raw) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  const gz = async (bytes, back) => {
    const Cls = back ? window.DecompressionStream : window.CompressionStream;
    if (!Cls) return null;
    return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new Cls('gzip'))).arrayBuffer());
  };
  const seal = async (K, obj) => {
    let data = te.encode(JSON.stringify(obj)), z = 0;
    const g = await gz(data).catch(() => null);
    if (g) { data = g; z = 1; }
    const iv = rand(12);
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, K, data));
    return { v: 1, z, iv: b64u(iv), ct: b64u(ct) };
  };
  const open = async (K, f) => {
    let pt = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64u(f.iv) }, K, unb64u(f.ct)));
    if (f.z) pt = await gz(pt, true);
    return JSON.parse(td.decode(pt));
  };

  /* ---------- 朋友这边：用分享密码打开 ---------- */
  const raw = async (name, bust) => {
    const r = await fetch(Sh.RAW() + name + '?t=' + encodeURIComponent(bust || Date.now()), { cache: 'no-store' });
    if (!r.ok) return null;
    return r.json();
  };
  Sh.index = async () => { const x = await raw('index.json'); return x && x.ct && x.salt ? x : null; };
  const fetchTrips = async (K, list, have) => Promise.all(list.map(async (e) => {
    const old = have && have.find((t) => t.id === e.id && t.updated === e.updated);
    if (old) return old;
    const f = await raw(e.id + '.json', e.updated);
    if (!f) return old || null;
    return open(K, f);
  }));
  // 输入分享密码：对了就存下钥匙和行程，返回行程列表
  Sh.unlock = async (pw, idx) => {
    idx = idx || (await Sh.index());
    if (!idx) throw new Error('没有分享');
    const kraw = await derive(pw, unb64u(idx.salt), idx.iter || ITER);
    const K = await aes(kraw);
    let list;
    try { list = await open(K, idx); } catch (e) { throw new Error('密码不对'); }
    const trips = (await fetchTrips(K, list)).filter(Boolean);
    U.store.set(VIEW, { k: b64u(kraw), salt: idx.salt, trips, at: Date.now() });
    return trips;
  };
  Sh.view = () => U.store.get(VIEW, null);
  Sh.leave = () => { try { localStorage.removeItem(VIEW); } catch (e) { /* 忽略 */ } };
  // 只读查看时：拉最新的（分享密码换了就返回 'locked'）
  Sh.refresh = async () => {
    const v = Sh.view();
    if (!v) return null;
    const idx = await Sh.index();
    if (!idx) return null;
    if (idx.salt !== v.salt) return 'locked';
    const K = await aes(unb64u(v.k));
    let list;
    try { list = await open(K, idx); } catch (e) { return 'locked'; }
    const trips = (await fetchTrips(K, list, v.trips)).filter(Boolean);
    U.store.set(VIEW, Object.assign(v, { trips, at: Date.now() }));
    return trips;
  };

  /* ---------- 你这边：设分享密码、更新副本 ---------- */
  const api = () => S().api;
  const keyPath = () => { const c = S().cfg(); return `/repos/${c.owner}/${c.repo}/contents/share.json`; };
  const codePath = (p) => { const c = code(); return `/repos/${c.owner}/${c.repo}/${p}`; };
  // 私有仓库里的 share.json：{ salt, iter, k, at }
  Sh.keyInfo = async () => {
    if (!S() || !S().on()) return null;
    const r = await api().gh(keyPath(), { headers: { Accept: 'application/vnd.github.raw+json' } });
    if (r.status === 404) return null;
    await api().ok(r);
    return JSON.parse(await r.text());
  };
  Sh.hasPassword = async () => !!(await Sh.keyInfo().catch(() => null));

  const setState = (st, msg) => { Sh.state = st; Sh.msg = msg || ''; if (st === 'ok') Sh.last = Date.now(); if (Sh.onState) Sh.onState(st); };

  Sh.setPassword = async (pw) => {
    const w = S().weak(pw);
    if (w) throw new Error(w);
    const salt = rand(16);
    const kraw = await derive(pw, salt, ITER);
    const info = { v: 1, kdf: 'PBKDF2-SHA256', iter: ITER, salt: b64u(salt), k: b64u(kraw), at: Date.now() };
    const cur = await api().gh(keyPath());
    const sha = cur.ok ? (await cur.json()).sha : undefined;
    const body = { message: '分享密码', content: api().b64(JSON.stringify(info)) };
    if (sha) body.sha = sha;
    await api().ok(await api().gh(keyPath(), { method: 'PUT', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }));
    await Sh.publish(true); // 换了钥匙：全部重新加密，旧密码立刻打不开
  };

  // 发给朋友的那份：去掉你选了不给看的东西
  Sh.snapshot = (t) => {
    const o = t.share || {};
    const x = JSON.parse(JSON.stringify(t));
    delete x.share; delete x.sample;
    x.stops.forEach((s) => {
      if (!o.notes) delete s.notes;
      if (!o.cost) s.cost = 0;
      if (!o.booking) delete s.booking;
    });
    return x;
  };

  const dirtySet = () => new Set(U.store.get(DIRTY, []) || []);
  let soonT = null, busy = false, again = false;
  Sh.dirty = (id) => { const d = dirtySet(); d.add(id); U.store.set(DIRTY, [...d]); Sh.soon(); };
  Sh.soon = (ms) => { clearTimeout(soonT); soonT = setTimeout(() => Sh.publish(false), ms == null ? 3000 : ms); };

  const ensureBranch = async () => {
    const r = await api().gh(codePath(`git/ref/heads/${BRANCH}`));
    if (r.ok) return;
    const main = await (await api().ok(await api().gh(codePath('git/ref/heads/main')))).json();
    const c = await api().gh(codePath('git/refs'), { method: 'POST', body: JSON.stringify({ ref: 'refs/heads/' + BRANCH, sha: main.object.sha }), headers: { 'Content-Type': 'application/json' } });
    if (!c.ok && c.status !== 422) await api().ok(c); // 422 = 别的设备刚建好
  };
  const files = async () => {
    const r = await api().gh(codePath(`contents/${DIR}?ref=${BRANCH}`));
    if (r.status === 404) return new Map();
    await api().ok(r);
    return new Map((await r.json()).filter((f) => f.type === 'file').map((f) => [f.name, f.sha]));
  };
  const putFile = async (name, obj, sha, msg) => {
    const body = { message: msg, content: api().b64(JSON.stringify(obj)), branch: BRANCH };
    if (sha) body.sha = sha;
    const r = await api().gh(codePath(`contents/${DIR}/${name}`), { method: 'PUT', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
    await api().ok(r);
    return (await r.json()).content.sha;
  };
  const delFile = async (name, sha) => {
    const r = await api().gh(codePath(`contents/${DIR}/${name}`), { method: 'DELETE', body: JSON.stringify({ message: '停止分享', sha, branch: BRANCH }), headers: { 'Content-Type': 'application/json' } });
    if (!r.ok && r.status !== 404) await api().ok(r);
  };

  // 更新副本。force：换了分享密码，全部重写
  Sh.publish = async (force) => {
    if (!S() || !S().on() || !TP.App || TP.App.ro) return;
    if (busy) { again = true; return; }
    const dirty = dirtySet();
    if (!force && !dirty.size) return;
    busy = true;
    try {
      const info = await Sh.keyInfo();
      if (!info) { U.store.set(DIRTY, []); return; } // 还没设分享密码：没什么可更新的
      setState('busy');
      const K = await aes(unb64u(info.k));
      await ensureBranch();
      const have = await files();
      const shared = TP.App.trips.filter((t) => t.share && t.share.on);
      const ids = new Set(shared.map((t) => t.id));
      let changed = force;
      for (const t of shared) {
        const name = t.id + '.json';
        if (!force && have.has(name) && !dirty.has(t.id)) continue;
        await putFile(name, await seal(K, Sh.snapshot(t)), have.get(name), '分享 ' + (t.name || t.id));
        changed = true;
      }
      for (const [name, sha] of have) {
        const id = name.replace(/\.json$/, '');
        if (name === 'index.json' || ids.has(id)) continue;
        await delFile(name, sha);
        changed = true;
      }
      if (changed || !have.has('index.json')) {
        const list = shared.map((t) => ({ id: t.id, name: t.name, startDate: t.startDate, updated: t.updated || 0 }));
        const idx = Object.assign({ kdf: 'PBKDF2-SHA256', iter: info.iter, salt: info.salt }, await seal(K, list));
        await putFile('index.json', idx, have.get('index.json'), '分享目录');
      }
      const now = dirtySet();
      dirty.forEach((id) => now.delete(id));
      U.store.set(DIRTY, [...now]);
      setState('ok');
    } catch (e) {
      if (e.status === 409 || e.status === 422) { setState('busy'); Sh.soon(3000); return; } // 别的设备同时在写：等一下再来
      console.warn('分享', e);
      setState('err', e.status === 403 || e.status === 404 ? '令牌不能写 travelplan 仓库' : '更新分享失败：' + (e.message || e));
      Sh.soon(30000);
    } finally {
      busy = false;
      if (again) { again = false; Sh.soon(1000); }
    }
  };
})(window.TP);
