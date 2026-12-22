/* 读 Google 的路线形状（行程栏里用）
   Google 地图网页里的导航数据是加密的，拿不到。但 Google 的「嵌入地图」（maps/embed）会把路线
   画进单独的一层地图瓦片里（透明底上只有那条蓝线），瓦片地址里带着这条路线的编号。所以：
     1. 在行程栏里藏一个嵌入地图的 iframe，打开 A → B 的导航；
     2. 嵌入地图页面里的 ext/embed.js 抓到它请求的「directions」瓦片地址，发回来；
     3. 按这个地址去要只有路线那一层的瓦片：先粗（整段在几块瓦片里），再在路线经过的地方要细的；
     4. 在细瓦片上把蓝线描出来（从起点沿着线走到终点，再取线的中心），换回经纬度。 */
(() => {
  const GR = (TP.GRoute = {});
  const waiting = new Map(); // 嵌入地图的地址 → 收到瓦片地址后的回调

  chrome.runtime.onMessage.addListener((m) => {
    if (!m || m.t !== 'groute') return;
    for (const [src, f] of waiting) if (m.href && m.href.split('#')[0] === src) { waiting.delete(src); f(m.url); }
  });

  const embedSrc = (a, b, walk) => {
    const p = (q) => `!4m3!3m2!1d${(+q.lat).toFixed(6)}!2d${(+q.lng).toFixed(6)}`;
    return `https://www.google.com/maps/embed?origin=mfe&pb=${walk ? '!1m10!4m9!3e2' : '!1m9!4m8'}${p(a)}${p(b)}`;
  };

  // 打开嵌入地图，等它请求路线瓦片；拿到瓦片地址就关掉
  const tileTemplate = (a, b, walk) => new Promise((resolve) => {
    const src = embedSrc(a, b, walk);
    const f = document.createElement('iframe');
    f.src = src;
    f.setAttribute('aria-hidden', 'true');
    f.tabIndex = -1;
    f.style.cssText = 'position:fixed;left:-2000px;top:0;width:640px;height:480px;border:0;pointer-events:none';
    const done = (u) => { clearTimeout(tm); waiting.delete(src); f.remove(); resolve(u || null); };
    const tm = setTimeout(() => done(null), 25000);
    waiting.set(src, done);
    document.body.appendChild(f);
  });

  /* ---------- 瓦片 ---------- */
  const tileUrl = (tpl, z, x, y) => tpl.replace(/!1i\d+!2i\d+!3i\d+/, `!1i${z}!2i${x}!3i${y}`);
  // 只要路线那一层：去掉底图那层
  const routeOnly = (u) => u.replace(/!2m3!1e0!2sm!3i\d+/, '');
  const isRoute = (d, i) => d[i + 3] > 100 && d[i + 2] > 140 && d[i + 2] - d[i] > 60 && d[i + 2] - d[i + 1] > 30;
  const loadMask = async (url) => {
    try {
      const r = await fetch(url);
      if (!r.ok) return null;
      const bm = await createImageBitmap(await r.blob());
      const W = bm.width, c = new OffscreenCanvas(W, W), g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(bm, 0, 0);
      const d = g.getImageData(0, 0, W, W).data, m = new Uint8Array(W * W);
      let n = 0;
      for (let i = 0, j = 0; j < m.length; i += 4, j++) if (isRoute(d, i)) { m[j] = 1; n++; }
      return { W, m, n };
    } catch (e) { return null; }
  };
  const pool = async (jobs, k) => {
    const out = new Array(jobs.length);
    let i = 0;
    await Promise.all(Array.from({ length: k }, async () => { while (i < jobs.length) { const j = i++; out[j] = await jobs[j](); } }));
    return out;
  };

  /* ---------- 坐标 ---------- */
  const wx = (lng) => (lng + 180) / 360;
  const wy = (lat) => { const s = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180); return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI); };
  const unx = (x) => x * 360 - 180;
  const uny = (y) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;

  // 从瓦片地址模板描出 A → B 的路线
  const fail = (w) => { GR.why = w; return null; };
  const trace = async (tpl, a, b) => {
    tpl = routeOnly(tpl);
    // 粗：让 A、B 和四周留白落在 3～4 块瓦片里
    const ax = wx(a.lng), ay = wy(a.lat), bx = wx(b.lng), by = wy(b.lat);
    const span = Math.max(Math.abs(ax - bx), Math.abs(ay - by), 1e-6);
    const zc = Math.max(3, Math.min(14, Math.floor(Math.log2(1.5 / span))));
    const zf = Math.max(12, Math.min(15, zc + 4));
    const nC = 2 ** zc;
    let x0 = Math.floor((Math.min(ax, bx) - span * 0.6) * nC), x1 = Math.floor((Math.max(ax, bx) + span * 0.6) * nC);
    let y0 = Math.floor((Math.min(ay, by) - span * 0.6) * nC), y1 = Math.floor((Math.max(ay, by) + span * 0.6) * nC);
    const coarse = new Map();
    // 路线碰到边就往外再扩一圈（最多两次）：Google 可能绕得比直线远
    for (let round = 0; round < 3; round++) {
      const jobs = [];
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
        const k = x + ',' + y;
        if (!coarse.has(k)) { coarse.set(k, null); jobs.push(async () => coarse.set(k, await loadMask(tileUrl(tpl, zc, ((x % nC) + nC) % nC, y)))); }
      }
      await pool(jobs, 6);
      let edge = false;
      for (const [k, t] of coarse) {
        if (!t || !t.n) continue;
        const [x, y] = k.split(',').map(Number), W = t.W;
        if (!(x === x0 || x === x1 || y === y0 || y === y1)) continue;
        for (let i = 0; i < W && !edge; i++) {
          if ((x === x0 && t.m[i * W]) || (x === x1 && t.m[i * W + W - 1]) || (y === y0 && t.m[i]) || (y === y1 && t.m[(W - 1) * W + i])) edge = true;
        }
      }
      if (!edge) break;
      x0--; x1++; y0--; y1++;
    }
    let any = false;
    for (const t of coarse.values()) if (t && t.n) any = true;
    if (!any) return fail(1);
    // 细：只要粗图上有路线经过的那些细瓦片
    const f = 2 ** (zf - zc), need = new Set();
    for (const [k, t] of coarse) {
      if (!t || !t.n) continue;
      const [cx, cy] = k.split(',').map(Number), W = t.W;
      for (let p = 0; p < W * W; p++) {
        if (!t.m[p]) continue;
        const gx = (cx + (p % W) / W) * f, gy = (cy + Math.floor(p / W) / W) * f, r = (2 * f) / W; // 粗图一个像素在细图里有多大，往外多留一点
        for (let x = Math.floor(gx - r); x <= Math.floor(gx + r); x++) for (let y = Math.floor(gy - r); y <= Math.floor(gy + r); y++) need.add(x + ',' + y);
      }
    }
    if (need.size > 600) return fail(2); // 太长了（几千公里）：不读
    const nF = 2 ** zf, fine = new Map();
    const fetchTiles = (keys) => pool(keys.filter((k) => !fine.has(k)).map((k) => { fine.set(k, null); return async () => { const [x, y] = k.split(',').map(Number); fine.set(k, await loadMask(tileUrl(tpl, zf, ((x % nF) + nF) % nF, y))); }; }), 6);
    // 起终点所在的细瓦片也要（粗图上起终点附近常被地名盖住）
    for (const q of [[ax, ay], [bx, by]]) need.add(Math.floor(q[0] * nF) + ',' + Math.floor(q[1] * nF));
    await fetchTiles([...need]);
    // 顺着线往外长：线从哪块瓦片的边上出去、旁边那块还没要，就去要（粗图上被地名盖住的地方靠这个补上）
    for (let round = 0; round < 40; round++) {
      const more = new Set();
      for (const [k, t] of fine) {
        if (!t || !t.n) continue;
        const [x, y] = k.split(',').map(Number), Wt = t.W, m = t.m;
        let L = false, R = false, T = false, B = false;
        for (let i = 0; i < Wt; i++) {
          if (m[i * Wt]) L = true;
          if (m[i * Wt + Wt - 1]) R = true;
          if (m[i]) T = true;
          if (m[(Wt - 1) * Wt + i]) B = true;
        }
        if (L) more.add(x - 1 + ',' + y);
        if (R) more.add(x + 1 + ',' + y);
        if (T) more.add(x + ',' + (y - 1));
        if (B) more.add(x + ',' + (y + 1));
        if (m[0]) more.add(x - 1 + ',' + (y - 1));
        if (m[Wt - 1]) more.add(x + 1 + ',' + (y - 1));
        if (m[(Wt - 1) * Wt]) more.add(x - 1 + ',' + (y + 1));
        if (m[Wt * Wt - 1]) more.add(x + 1 + ',' + (y + 1));
      }
      const todo = [...more].filter((k) => !fine.has(k));
      if (!todo.length) break;
      if (fine.size + todo.length > 900) return fail(10);
      await fetchTiles(todo);
    }
    let W = 0;
    for (const t of fine.values()) if (t) { W = t.W; break; }
    if (!W) return fail(3);
    const at = (gx, gy) => { const t = fine.get(Math.floor(gx / W) + ',' + Math.floor(gy / W)); return t ? t.m[(gy - Math.floor(gy / W) * W) * W + (gx - Math.floor(gx / W) * W)] : 0; };
    // 起点、终点：离 A、B 最近的路线像素
    const near = (qx, qy) => {
      const cx = Math.round(qx * nF * W), cy = Math.round(qy * nF * W);
      for (let r = 0; r <= W; r += 2) {
        let best = null, bd = Infinity;
        for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r && r) continue;
          if (at(cx + dx, cy + dy)) { const d = dx * dx + dy * dy; if (d < bd) { bd = d; best = [cx + dx, cy + dy]; } }
        }
        if (best) return best;
      }
      return null;
    };
    const s = near(ax, ay), e = near(bx, by);
    if (!s || !e) return fail(5);
    // 蓝线会被起终点的名字（白色描边的文字）切断，步行路线干脆是一串点。
    // 所以先把蓝色像素分成一段段连通的块，再从起点所在的块开始，一块接一块跳到终点所在的块。
    const K = 33554432, key = (x, y) => x * K + y, kx = (k) => Math.floor(k / K), ky = (k) => k % K;
    const comp = new Map(), comps = [];
    for (const [tk, t] of fine) {
      if (!t || !t.n) continue;
      const [tx, ty] = tk.split(',').map(Number);
      for (let p = 0; p < W * W; p++) {
        if (!t.m[p]) continue;
        const k0 = key(tx * W + (p % W), ty * W + Math.floor(p / W));
        if (comp.has(k0)) continue;
        const id = comps.length, px = [k0];
        comp.set(k0, id);
        for (let h = 0; h < px.length; h++) {
          const x = kx(px[h]), y = ky(px[h]);
          for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
            const nk = key(x + dx, y + dy);
            if (!comp.has(nk) && at(x + dx, y + dy)) { comp.set(nk, id); px.push(nk); }
          }
          if (comp.size > 8e6) return fail(6);
        }
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const k of px) { const x = kx(k), y = ky(k); if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
        // 按 32 像素的格子分组：算两段之间最近距离时只看格子
        const cells = new Map();
        for (const k of px) { const ck = (kx(k) >> 5) * 1048576 + (ky(k) >> 5); let a3 = cells.get(ck); if (!a3) cells.set(ck, (a3 = [])); if (a3.length < 64) a3.push(k); }
        comps.push({ px, box: [x0, y0, x1, y1], cells });
      }
    }
    const cs = comp.get(key(s[0], s[1])), ce = comp.get(key(e[0], e[1]));
    // 块和块之间：最近两点的距离（先用外框筛掉远的）
    const G = Math.round(W * 0.6), big = (c) => c.px.length >= 12;
    const gap = (a2, b2) => {
      const A2 = comps[a2], B2 = comps[b2];
      if (A2.box[0] - B2.box[2] > G || B2.box[0] - A2.box[2] > G || A2.box[1] - B2.box[3] > G || B2.box[1] - A2.box[3] > G) return null;
      // 从小的那段的每个格子，看大的那段附近的格子
      const [S2, L2] = A2.cells.size <= B2.cells.size ? [A2, B2] : [B2, A2], cr = Math.ceil(G / 32);
      let bd = Infinity, pa = 0, pb = 0;
      for (const [ck, ka] of S2.cells) {
        const cx = Math.floor(ck / 1048576), cy = ck % 1048576;
        for (let dx = -cr; dx <= cr; dx++) for (let dy = -cr; dy <= cr; dy++) {
          const kb = L2.cells.get((cx + dx) * 1048576 + (cy + dy));
          if (!kb) continue;
          for (const p1 of ka) for (const p2 of kb) { const d = (kx(p1) - kx(p2)) ** 2 + (ky(p1) - ky(p2)) ** 2; if (d < bd) { bd = d; pa = p1; pb = p2; } }
        }
      }
      if (bd > G * G) return null;
      return S2 === A2 ? { d: Math.sqrt(bd), pa, pb } : { d: Math.sqrt(bd), pa: pb, pb: pa };
    };
    // 在块组成的图上找起点块到终点块跳得最少（跳的距离总和最短）的一串
    const dist = new Map([[cs, 0]]), prev = new Map(), done = new Set(), cand = comps.map((c, n) => n).filter((n) => n === cs || n === ce || big(comps[n]));
    while (true) {
      let u = -1, du = Infinity;
      for (const [n, d] of dist) if (!done.has(n) && d < du) { du = d; u = n; }
      if (u < 0 || u === ce) break;
      done.add(u);
      for (const v of cand) {
        if (v === u || done.has(v)) continue;
        const g2 = gap(u, v);
        if (!g2) continue;
        const nd = du + g2.d + 1;
        if (nd < (dist.has(v) ? dist.get(v) : Infinity)) { dist.set(v, nd); prev.set(v, { u, g: g2 }); }
      }
    }
    if (!dist.has(ce)) return fail(8);
    const chain = [ce];
    while (chain[0] !== cs) chain.unshift(prev.get(chain[0]).u);
    // 在一个块里从 p 走到 q（广度优先）
    const walkIn = (p, q) => {
      if (p === q) return [p];
      const from = new Map([[p, -1]]);
      let fr = [p], found = false;
      while (fr.length && !found) {
        const nf = [];
        for (const k of fr) {
          const x = kx(k), y = ky(k);
          for (let dx = -1; dx <= 1 && !found; dx++) for (let dy = -1; dy <= 1; dy++) {
            const nk = key(x + dx, y + dy);
            if (from.has(nk) || !at(x + dx, y + dy)) continue;
            from.set(nk, k);
            if (nk === q) { found = true; break; }
            nf.push(nk);
          }
        }
        fr = nf;
      }
      if (!found) return [p, q];
      const out2 = [];
      for (let k = q; k !== -1; k = from.get(k)) out2.push(k);
      return out2.reverse();
    };
    const path = [];
    let entry = key(s[0], s[1]);
    for (let n = 0; n < chain.length; n++) {
      const exit = n === chain.length - 1 ? key(e[0], e[1]) : prev.get(chain[n + 1]).g.pa;
      for (const k of walkIn(entry, exit)) path.push([kx(k), ky(k)]);
      if (n < chain.length - 1) entry = prev.get(chain[n + 1]).g.pb;
    }
    if (path.length < 2) return fail(9);
    // 最短路会贴着弯道内侧走：每隔几个像素取附近线条像素的中心，回到线的正中
    const out = [], R = Math.max(3, Math.round(W / 100));
    for (let i = 0; i < path.length; i += Math.max(2, R)) {
      const [x, y] = path[i];
      let sx = 0, sy = 0, n = 0;
      for (let dx = -R; dx <= R; dx++) for (let dy = -R; dy <= R; dy++) if (dx * dx + dy * dy <= R * R && at(x + dx, y + dy)) { sx += x + dx; sy += y + dy; n++; }
      const cx = n ? sx / n : x, cy = n ? sy / n : y;
      out.push([+uny((cy + 0.5) / (nF * W)).toFixed(6), +unx((cx + 0.5) / (nF * W)).toFixed(6)]);
    }
    // 两头接上真正的起终点
    out[0] = [+a.lat, +a.lng];
    out.push([+b.lat, +b.lng]);
    return TP.U.simplify(out, 0.00003);
  };

  // A → B 的 Google 路线：[[lat, lng], …]；拿不到就是 null
  GR.get = async (a, b, walk) => {
    const tpl = await tileTemplate(a, b, walk);
    if (!tpl) return null;
    return trace(tpl, a, b);
  };
  GR._trace = trace; // 测试用
})();
