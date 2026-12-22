/* Chrome 插件版的「地图」：自己不画地图，把路线和站点发给 Google 地图页面里的 content.js 去画。
   对外的接口和 js/map.js 一样（TP.MapView），所以行程栏、算路、编辑这些代码不用改。 */
window.TP = window.TP || {};
(function (TP) {
  const U = TP.U, E = TP.Engine;
  const M = (TP.MapView = {});
  const $ = (id) => document.getElementById(id);
  const isMaps = (url) => /^https:\/\/www\.google\.com\/maps(\/|\?|$)/.test(url || '');

  let H = null;
  const FORCED = +new URLSearchParams(location.search).get('tab') || null;
  let winId = null, tabId = null, link = 'none'; // none | stale | ok
  let view = null;            // Google 地图当前视野 {lat,lng,z,w,h,left,sat}
  let draw = null, lastPlan = null;
  let labels = U.store.get('tp.glabels', false);
  let pois = [], poiLetter = '', poiClick = null, cmp = null, temp = null;
  const hov = { s: null, l: null, d: null };
  let gplace = null, gpop = null, curPop = null, pinfoSig = '';

  /* ---------- 和页面通信 ---------- */
  const send = (msg) => {
    if (tabId == null) return Promise.resolve(null);
    return chrome.tabs.sendMessage(tabId, msg).catch(() => null);
  };
  const state = () => ({ t: 'state', draw, labels, pois: pois.map((p) => ({ lat: p.lat, lng: p.lng, name: p.name })), poiLetter, cmp, temp, hov });

  const pick = async () => {
    let t = null;
    try {
      if (FORCED) t = await chrome.tabs.get(FORCED); // 测试用：?tab=标签页编号
      else [t] = await chrome.tabs.query({ active: true, windowId: winId != null ? winId : chrome.windows.WINDOW_ID_CURRENT });
    } catch (e) { /* 忽略 */ }
    const id = t && isMaps(t.url) ? t.id : null;
    if (id !== tabId) {
      if (tabId != null) chrome.tabs.sendMessage(tabId, { t: 'clear' }).catch(() => {});
      tabId = id;
      view = null;
      onPlace(null);
    }
    if (tabId == null) { link = 'none'; return bar(); }
    const r = await send(state());
    link = r && r.ok ? 'ok' : 'stale';
    if (r && r.view) view = r.view;
    if (r && r.place !== undefined) onPlace(r.place);
    bar();
  };

  const bar = () => {
    const el = $('gbar');
    if (!el || job) return;
    if (link === 'ok') { el.innerHTML = ''; return; } // 连上了就不占地方，只有连不上时才提示
    if (link === 'stale') {
      el.innerHTML = '<span class="dot off"></span><span>这个 Google 地图页面还没连上，刷新一下就好</span><button class="pri" data-g="reload">刷新页面</button>';
    } else {
      el.innerHTML = '<span class="dot off"></span><span>当前标签页不是 Google 地图</span><button class="pri" data-g="open">打开 Google 地图</button>';
    }
  };

  const openMaps = () => {
    let url = 'https://www.google.com/maps';
    const its = TP.App && TP.App.plan ? TP.App.plan.items : [];
    if (its.length) {
      const pts = its.map((it) => [it.s.lat, it.s.lng]);
      const f = fitView(pts, 12, { w: 1200, h: 800, left: 0 });
      if (f) url += `/@${f.lat.toFixed(6)},${f.lng.toFixed(6)},${f.z}z`;
    }
    // 行程栏是跟着这个标签页的，就在这个标签页里打开 Google 地图
    if (FORCED) chrome.tabs.update(FORCED, { url }); else chrome.tabs.create({ url });
  };

  /* ---------- 墨卡托换算（和 Google 地图一样的 256 像素瓦片） ---------- */
  const X = (lng) => (lng + 180) / 360;
  const Y = (lat) => { const s = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180); return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI); };
  const LNG = (x) => x * 360 - 180;
  const LAT = (y) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;
  const toPx = (v, lat, lng) => {
    const S = 256 * 2 ** v.z;
    let dx = (X(lng) - X(v.lng)) * S;
    if (dx > S / 2) dx -= S; else if (dx < -S / 2) dx += S;
    return [v.w / 2 + dx, v.h / 2 + (Y(lat) - Y(v.lat)) * S];
  };
  const inView = (lat, lng, m) => {
    if (!view) return false;
    const [x, y] = toPx(view, lat, lng);
    m = m == null ? 50 : m;
    return x > (view.left || 0) + m && x < view.w - m && y > m && y < view.h - m;
  };
  function fitView(pts, maxZ, v) {
    v = v || view;
    if (!v || !pts.length) return null;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const p of pts) { const x = X(p[1]), y = Y(p[0]); x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    const left = v.left || 0;
    const W = Math.max(200, v.w - left - 120), Hh = Math.max(200, v.h - 140);
    let z;
    if (pts.length === 1 || (x1 - x0 < 1e-9 && y1 - y0 < 1e-9)) z = Math.max(v.z || 12, 12);
    else z = Math.floor(Math.log2(Math.min(W / ((x1 - x0) * 256 || 1e-12), Hh / ((y1 - y0) * 256 || 1e-12))));
    z = Math.max(2, Math.min(maxZ || 14, z));
    const S = 256 * 2 ** z;
    const cx = (x0 + x1) / 2 - left / 2 / S, cy = (y0 + y1) / 2;
    return { lat: LAT(cy), lng: LNG(cx), z };
  }
  const go = (lat, lng, z) => { send({ t: 'go', lat, lng, z: Math.round(z) }); };

  /* ---------- TP.MapView 接口 ---------- */
  M.init = (el, handlers) => {
    H = handlers;
    chrome.windows.getCurrent().then((w) => { winId = w.id; pick(); }).catch(() => pick());
    if (!FORCED) chrome.tabs.onActivated.addListener((i) => { if (winId == null || i.windowId === winId) pick(); });
    chrome.tabs.onUpdated.addListener((id, ch) => { if ((ch.url || ch.status === 'complete') && (FORCED ? id === FORCED : id === tabId || winId != null)) pick(); });
    chrome.runtime.onMessage.addListener(onMsg);
    document.addEventListener('click', (e) => {
      const g = e.target.closest('#gbar [data-g]');
      if (e.target.closest('#gtBtn')) { M.googleTimes(); return; }
      if (g) { if (g.dataset.g === 'reload' && tabId != null) chrome.tabs.reload(tabId); else openMaps(); return; }
      // 行程栏里的 Google 地图链接：在旁边这个 Google 地图页面里打开，不另开标签页
      const a = e.target.closest('a[href]');
      const tab = tabId != null ? tabId : FORCED;
      if (a && tab != null && !e.metaKey && !e.ctrlKey && !e.shiftKey && /^https:\/\/www\.google\.com\/maps/.test(a.href) && !/[?&]api=1/.test(a.href)) {
        e.preventDefault();
        // 在这个 Google 地图页面里就地打开；页面里的插件脚本没响应（比如页面还没加载好）就直接让这个标签页跳过去
        const url = a.href;
        chrome.tabs.update(tab, { active: true }).catch(() => {});
        (link === 'ok' && tabId != null ? chrome.tabs.sendMessage(tabId, { t: 'open', url }).then(() => true).catch(() => false) : Promise.resolve(false))
          .then((ok) => { if (!ok) chrome.tabs.update(tab, { url }).catch(() => {}); });
      }
    }, true);
    return null;
  };
  M.map = () => null;
  M.setBase = (name, lbl) => {
    if (lbl != null) { labels = !!lbl; U.store.set('tp.glabels', labels); send({ t: 'labels', on: labels }); }
    return { base: 'sat', labels };
  };
  M.base = () => ({ base: 'sat', labels });

  /* ---------- 地形海拔（3D 倾斜时用：Google 的地面有起伏，点和线要贴在地面上，而不是海平面上） ----------
     用公开的地形瓦片（AWS Terrain Tiles，Terrarium 编码：海拔 = R×256 + G + B/256 − 32768）。
     同一个地方永远读到同一个海拔，所以同一条路走两遍会画在同一条线上。
     先加载 8 级（每像素约 500 米，整条路线几块就够），再加载相机附近的 11 级（每像素约 60 米）。 */
  const DEM = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/';
  const ZL = 8, ZH = 11;
  const tiles = new Map(), tileWait = new Map(), tileQ = [];
  let tileBusy = 0;
  const tKey = (z, x, y) => z + '/' + x + '/' + y;
  const tPos = (lat, lng, z) => {
    const n = 2 ** z, sn = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180);
    return [((lng + 180) / 360) * n, (0.5 - Math.log((1 + sn) / (1 - sn)) / (4 * Math.PI)) * n];
  };
  const tileOf = (lat, lng, z) => { const [x, y] = tPos(lat, lng, z); return tKey(z, Math.floor(x), Math.floor(y)); };
  const tilePump = () => {
    while (tileBusy < 6 && tileQ.length) {
      const k = tileQ.shift();
      tileBusy++;
      fetch(DEM + k + '.png')
        .then((r) => { if (!r.ok) throw new Error(r.status); return r.blob(); })
        .then((b) => createImageBitmap(b))
        .then((bm) => {
          const c = new OffscreenCanvas(256, 256), g = c.getContext('2d', { willReadFrequently: true });
          g.drawImage(bm, 0, 0);
          const d = g.getImageData(0, 0, 256, 256).data, a = new Float32Array(65536);
          for (let i = 0; i < 65536; i++) a[i] = d[i * 4] * 256 + d[i * 4 + 1] + d[i * 4 + 2] / 256 - 32768;
          tiles.set(k, a);
        })
        .catch(() => tiles.set(k, false))
        .finally(() => { tileBusy--; const w = tileWait.get(k); tileWait.delete(k); if (w) w.forEach((f) => f()); tilePump(); });
    }
  };
  const loadTiles = (keys) => {
    const ps = [...new Set(keys)].map((k) => {
      if (tiles.has(k) && !tileWait.has(k)) return null;
      return new Promise((f) => {
        if (!tileWait.has(k)) { tileWait.set(k, []); tiles.set(k, null); tileQ.push(k); }
        tileWait.get(k).push(f);
      });
    });
    tilePump();
    return Promise.all(ps);
  };
  const eAtZ = (lat, lng, z) => {
    const [fx, fy] = tPos(lat, lng, z), tx = Math.floor(fx), ty = Math.floor(fy);
    const a = tiles.get(tKey(z, tx, ty));
    if (!a) return null;
    const px = Math.max(0, Math.min(255, (fx - tx) * 256 - 0.5)), py = Math.max(0, Math.min(255, (fy - ty) * 256 - 0.5));
    const x0 = Math.floor(px), y0 = Math.floor(py), x1 = Math.min(255, x0 + 1), y1 = Math.min(255, y0 + 1), dx = px - x0, dy = py - y0;
    const v = (x, y) => a[y * 256 + x];
    return (v(x0, y0) * (1 - dx) + v(x1, y0) * dx) * (1 - dy) + (v(x0, y1) * (1 - dx) + v(x1, y1) * dx) * dy;
  };
  const eAt = (lat, lng) => { const h = eAtZ(lat, lng, ZH); return h != null ? h : eAtZ(lat, lng, ZL); };
  // 把海拔挂到点和线上；返回有没有变化
  const attachElev = (d) => {
    let ch = false;
    for (const m of d.marks) { const e = eAt(m.lat, m.lng), v = e == null ? undefined : Math.round(e); if (v !== m.e) { m.e = v; ch = true; } }
    for (const L of d.legs) {
      const es = L.g.map((p) => eAt(p[0], p[1]));
      if (es.every((e) => e == null)) { if (L.e) { delete L.e; ch = true; } continue; }
      // 个别点没有数据：用前后有的补上，免得一条线里忽高忽低
      let last = null;
      for (let i = 0; i < es.length; i++) { if (es[i] != null) last = es[i]; else if (last != null) es[i] = last; }
      last = null;
      for (let i = es.length - 1; i >= 0; i--) { if (es[i] != null) last = es[i]; else es[i] = last; }
      const out = es.map((e) => Math.round(e));
      if (!L.e || L.e.length !== out.length || out.some((v, i) => v !== L.e[i])) { L.e = out; ch = true; }
    }
    return ch;
  };
  const sendDraw = () => { if (draw) send({ t: 'draw', d: draw }); };
  // 地图倾斜（3D）时才加载：先整条路线的 8 级，再相机附近 60 公里内的 11 级（2D 卫星图是平的，用不着）
  let demView = null;
  const ensureDem = async (v) => {
    const d = draw;
    if (!d || !v || !v.tilt) return;
    demView = v;
    const pts = d.marks.map((m) => [m.lat, m.lng]);
    for (const L of d.legs) for (const p of L.g) pts.push(p);
    await loadTiles(pts.map((p) => tileOf(p[0], p[1], ZL)).concat(tileOf(v.lat, v.lng, ZL)));
    if (draw !== d) return;
    if (attachElev(d)) sendDraw();
    if (demView !== v) return;
    const near = pts.filter((p) => U.hav({ lat: p[0], lng: p[1] }, { lat: v.lat, lng: v.lng }) < 60);
    near.sort((a, b) => U.hav({ lat: a[0], lng: a[1] }, v) - U.hav({ lat: b[0], lng: b[1] }, v));
    await loadTiles([tileOf(v.lat, v.lng, ZH)].concat(near.map((p) => tileOf(p[0], p[1], ZH))));
    if (draw !== d) return;
    if (attachElev(d)) sendDraw();
  };
  const ensureDemSoon = U.debounce((v) => ensureDem(v), 300);
  // 路线上的点太稀的地方补点（每 300 米一个），3D 时线才能贴着起伏的地面走
  const densify = (g) => {
    const out = [g[0]];
    for (let i = 1; i < g.length; i++) {
      const a = g[i - 1], b = g[i], km = U.hav({ lat: a[0], lng: a[1] }, { lat: b[0], lng: b[1] }), n = Math.min(400, Math.floor(km / 0.3));
      for (let j = 1; j <= n; j++) { const f = j / (n + 1); out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]); }
      out.push(b);
    }
    return out;
  };

  M.render = (plan, sel, colorOf) => {
    if (plan === lastPlan && draw) {
      draw.sel = sel;
      send({ t: 'sel', id: sel });
      return;
    }
    lastPlan = plan;
    const units = plan.settings.units;
    const legs = [], marks = [];
    const r5 = (v) => Math.round(v * 1e5) / 1e5;
    for (const d of plan.days) {
      const c = colorOf(d.i);
      for (const it of d.items) {
        const s = it.s;
        if (it.leg && it.leg.geom && it.leg.geom.length > 1) {
          const st = it.leg.state;
          legs.push({
            id: s.id, day: d.i, c: it.scenicLeg ? c : '#48484a', dash: st === 'manual' ? '10 9' : st === 'est' || st === 'pending' || it.leg.detour ? '2 9' : '',
            g: densify(it.leg.geom).map((p) => [r5(p[0]), r5(p[1])]),
            tip: `${U.fmtDur(it.leg.min)} · ${U.fmtDist(it.leg.km, units)}${st === 'pending' ? ' · 算路中' : st === 'est' ? ' · 估算' : st === 'manual' ? (it.leg.g ? ' · Google 步行' : ' · 手动') : st === 'google' ? ' · Google' + (it.leg.detour ? '（线是示意）' : '') : ''}`,
          });
        }
        const tm = s.type === 'lodging' ? U.fmtT(it.start, d.i) + ' 入住' : U.fmtT(it.start, d.i) + '–' + U.fmtT(it.end, d.i);
        marks.push({ id: s.id, day: d.i, c, n: it.lbl, ord: it.n, sq: s.type === 'lodging', nt: !E.scenic(s.type), lat: s.lat, lng: s.lng, name: s.name, tip: `第${d.i + 1}天 ${tm}` });
      }
    }
    for (const s of plan.skipped) {
      if (!E.located(s)) continue;
      marks.push({ id: s.id, day: -1, c: '#999', n: '备', sk: true, lat: s.lat, lng: s.lng, name: s.name, tip: '备选' });
    }
    draw = { legs, marks, sel };
    attachElev(draw);
    sendDraw();
    if (view && view.tilt) ensureDemSoon(view);
    gBtn();
    if (gplace) pinfo();
  };

  M.hoverDay = (d) => { hov.d = d; send({ t: 'hov', hov }); };
  M.hover = (id, on) => { if (!on && hov.s && hov.s !== id) return; hov.s = on ? id : null; send({ t: 'hov', hov }); };
  M.hoverLeg = (id, on) => { hov.l = on ? id : null; send({ t: 'hov', hov }); };

  const markOf = (id) => draw && draw.marks.find((m) => m.id === id);
  // 单击行程：点在视野里就不动地图（只是变醒目），在视野外才让 Google 地图移过去
  M.centerStop = (id) => {
    const m = markOf(id);
    if (!m || !view || inView(m.lat, m.lng, 60)) return;
    // 左边如果开着 Google 的地点卡片，把点放在右边空出来的那块中间
    const S = 256 * 2 ** view.z;
    go(m.lat, LNG(X(m.lng) - (view.left || 0) / 2 / S), view.z);
  };
  M.focusStop = (id, zoom) => {
    const m = markOf(id);
    if (!m || !view) return;
    if (zoom && view.z < zoom) go(m.lat, m.lng, zoom);
    else if (!inView(m.lat, m.lng, 40)) go(m.lat, m.lng, view.z);
  };
  M.fit = (pts, maxZoom) => {
    const f = fitView(pts, maxZoom || 14);
    if (f) go(f.lat, f.lng, f.z);
    else if (tabId == null) UI().toast('先打开一个 Google 地图标签页');
  };
  M.bounds = () => {
    if (!view) return { s: -80, w: -180, n: 80, e: 180 };
    const S = 256 * 2 ** view.z;
    const cx = X(view.lng), cy = Y(view.lat);
    return { w: LNG(cx - view.w / 2 / S), e: LNG(cx + view.w / 2 / S), n: LAT(cy - view.h / 2 / S), s: LAT(cy + view.h / 2 / S) };
  };
  M.center = () => (view ? { lat: view.lat, lng: view.lng } : null);
  // Google 地图的搜索提示：[{name, addr, lat, lng, fid}]（near 附近的优先）
  M.suggest = async (q, near) => {
    if (tabId == null) return [];
    const c = near || M.center() || { lat: 0, lng: 0 };
    try { return (await chrome.tabs.sendMessage(tabId, { t: 'suggest', q, lat: c.lat, lng: c.lng, span: near ? 60000 : 400000 })) || []; } catch (e) { return []; }
  };
  // Google 地图上这个地点的链接
  M.placeUrl = (p) => `https://www.google.com/maps/place/${encodeURIComponent(p.name)}/@${(+p.lat).toFixed(7)},${(+p.lng).toFixed(7)},15z${p.fid ? '/data=!4m2!3m1!1s' + p.fid : ''}`;
  M.zoom = () => (view ? view.z : 3);
  M.flyTo = (ll, z) => {
    const lat = Array.isArray(ll) ? ll[0] : ll.lat, lng = Array.isArray(ll) ? ll[1] : ll.lng;
    go(lat, lng, z || Math.max(view ? view.z : 13, 13));
  };
  M.showTemp = (ll) => {
    temp = ll ? (Array.isArray(ll) ? ll : [ll.lat, ll.lng]) : null;
    send({ t: 'temp', ll: temp });
  };
  M.setPois = (list, letter, onClick) => {
    pois = list || []; poiLetter = letter || ''; poiClick = onClick || null;
    send({ t: 'pois', list: pois.map((p) => ({ lat: p.lat, lng: p.lng, name: p.name })), letter: poiLetter });
  };
  M.setCompare = (plan) => {
    cmp = plan ? { legs: plan.items.filter((it) => it.leg && it.leg.geom).map((it) => it.leg.geom), marks: plan.items.map((it) => ({ lat: it.s.lat, lng: it.s.lng, name: it.lbl + ' ' + it.s.name })) } : null;
    send({ t: 'cmp', cmp });
  };

  // 弹窗：放在行程栏顶上（Google 地图上已经有它自己的卡片了）
  M.popup = (ll, o) => {
    const box = $('gpop');
    const me = {};
    curPop = me;
    const close = () => { if (curPop !== me) return; curPop = null; box.hidden = true; box.innerHTML = ''; if (!me.g) M.showTemp(null); };
    const paint = () => {
      if (curPop !== me) return;
      box.innerHTML = `<button class="x" title="关闭" aria-label="关闭">✕</button><b>${U.esc(o.title)}</b>` +
        (o.note ? `<div class="in">${U.esc(o.note)}</div>` : '') +
        `<div class="a">${U.esc(o.addr || '')}</div><div class="row"></div>` +
        (o.links || []).map((l) => `<div class="glk"><a href="${U.esc(l.href)}" target="_blank" rel="noopener">${U.esc(l.t)}</a></div>`).join('');
      box.querySelector('.x').onclick = close;
      const row = box.querySelector('.row');
      for (const b of o.buttons || []) {
        const btn = document.createElement('button');
        btn.textContent = b.t;
        if (b.pri) btn.className = 'pri';
        btn.onclick = () => { close(); b.fn(); };
        row.appendChild(btn);
      }
      box.hidden = false;
    };
    paint();
    Object.assign(me, { update(n) { Object.assign(o, n); paint(); }, close });
    return me;
  };

  /* ---------- 用 Google 的车程 ---------- */
  let job = null;
  const waits = new Map();
  const ask = (a, b, mode) => new Promise((res) => {
    const token = U.uid();
    const to = setTimeout(() => { waits.delete(token); res({ ok: false, why: '超时' }); }, 25000);
    waits.set(token, (r) => { clearTimeout(to); waits.delete(token); res(r); });
    send({ t: 'gdir', token, mode, a: { lat: a.lat, lng: a.lng }, b: { lat: b.lat, lng: b.lng } });
  });
  // 哪些段还没用上 Google 的车程（自动算路的段；航班这种手动的不管）
  const canG = (it) => it.leg && (it.leg.state !== 'manual' || it.leg.kind === 'walk');
  // 还要从 Google 读的：没有 Google 时间的，或者有时间但还没有 Google 路线形状的
  const gNeeded = (plan) => (plan ? plan.items.filter((it) => it.leg && it.leg.km > 0.05 && (it.leg.state === 'ok' || it.leg.state === 'pending' || it.leg.state === 'est' || (it.leg.kind === 'walk' && !it.leg.g) || ((it.leg.state === 'google' || it.leg.g) && !it.leg.gshape && !it.leg.gtried))) : []);
  const gBtn = () => {
    const b = $('gtBtn');
    if (!b) return;
    if (job) { b.textContent = `停止（${job.i}/${job.n}）`; b.classList.add('on'); return; }
    b.classList.remove('on');
    const n = gNeeded(TP.App && TP.App.plan).length;
    b.textContent = n ? `Google 车程 ${n}` : 'Google 车程 ✓';
    b.title = n ? `还有 ${n} 段用的是 OSRM 的时间，点一下全部从 Google 地图读` : '都用上了 Google 的车程；点一下全部重读';
    b.title = n ? `还有 ${n} 段没用上 Google 的车程或路线。点一下，插件会一段一段读出 Google 的时间和路线（每段几秒）` : '所有路段都用上了 Google 的车程和路线。点一下全部重新读一遍';
  };
  M.googleTimes = async (ids) => {
    const A = TP.App;
    if (job) { job.stop = true; return; }
    if (link !== 'ok' || tabId == null) { UI().toast('先连上 Google 地图（行程栏顶上那行）'); return; }
    const its = A.plan.items;
    let list = ids ? its.filter((it) => ids.includes(it.s.id) && canG(it)) : gNeeded(A.plan);
    if (!ids && !list.length) list = its.filter((it) => canG(it) && it.leg.km > 0.05); // 全都读过了：重读一遍
    if (!list.length) { UI().toast('没有需要读的路段'); return; }
    const back = view;
    const got = [], bad = [];
    let shapeBad = 0;
    job = { stop: false, i: 0, n: list.length };
    gBtn();
    for (const it of list) {
      if (job.stop) break;
      job.i++;
      gBtn();
      const k = its.indexOf(it);
      const a = it.legFrom || (its[k - 1] && its[k - 1].s), b = it.s;
      if (!a) continue;
      const walk = it.leg.kind === 'walk';
      // 已经有 Google 时间、只差路线形状：不用再去导航页读时间
      const hasTime = (it.leg.state === 'google' || it.leg.g) && !ids;
      const r = hasTime ? { ok: true, min: null, keep: true } : await ask(a, b, walk ? 'walk' : 'drive');
      // Google 绕了远路（比如它认为某段路封了）：这个数不能用
      const line = U.hav(a, b);
      if (r.ok && r.min != null && r.km != null && line > 1 && r.km > Math.max(line * 2.5, line + 80))
        bad.push(`${a.name} → ${b.name}（Google 绕了远路：${U.fmtDist(r.km, A.plan.settings.units)}，两点直线才 ${U.fmtDist(line, A.plan.settings.units)}，可能是它认为这段路封了）`);
      else if (r.ok && (r.min != null || r.keep)) {
        // 再读 Google 的路线形状（藏着的嵌入地图 → 路线瓦片 → 描线），读不到就还用 OSRM 的
        const geom = TP.GRoute ? await TP.GRoute.get(a, b, walk).catch(() => null) : null;
        if (!geom) shapeBad++;
        got.push(r.keep ? { id: b.id, keep: true, ggeom: geom } : { id: b.id, gmin: r.min, gkm: r.km, gkey: A.gkey(a, b), gmode: walk ? 'walk' : 'drive', ggeom: geom });
      } else bad.push(`${a.name} → ${b.name}${r.why ? '（' + r.why + '）' : ''}`);
    }
    const stopped = job.stop;
    job = null;
    if (got.length) {
      A.commit((t) => {
        for (const g of got) {
          const s = t.stops.find((x) => x.id === g.id);
          if (!s) continue;
          s.leg = Object.assign({ mode: 'drive', min: null, km: null }, s.leg);
          if (!g.keep) Object.assign(s.leg, { gmin: g.gmin, gkm: g.gkm, gkey: g.gkey, gmode: g.gmode });
          if (g.ggeom) { s.leg.ggeom = g.ggeom; delete s.leg.gnoshape; } else { if (!g.keep) delete s.leg.ggeom; s.leg.gnoshape = s.leg.gkey; }
        }
      });
    }
    bar();
    gBtn();
    if (back && !ids) go(back.lat, back.lng, back.z); // 读完回到原来的地图视野
    const nt = got.filter((g) => !g.keep).length, ns = got.filter((g) => g.ggeom).length;
    const msg = `${stopped ? '已停止。' : ''}${nt ? `更新了 ${nt} 段时间，` : ''}${ns} 段用上了 Google 的路线${shapeBad ? `（${shapeBad} 段路线没读到，还用原来的）` : ''}${bad.length ? `，${bad.length} 段没读到` : ''}`;
    if (bad.length) UI().dialog({ title: msg, html: '<p>这几段没读到，还是用 OSRM 的估算，可以在那段路上直接改时间：</p><ul>' + bad.map((x) => `<li>${U.esc(x)}</li>`).join('') + '</ul>' });
    else UI().toast(msg, got.length ? { t: '撤销', fn: A.undo } : null);
  };

  /* ---------- Google 地图上选中的地点 ---------- */
  const UI = () => TP.UI;
  const samePlace = (a, b) => {
    const k = (u) => { const m = String(u || '').match(/!1s(0x[0-9a-f]+:0x[0-9a-f]+)/i); return m ? m[1] : null; };
    return k(a) && k(a) === k(b);
  };
  const findInTrip = (p) => {
    const A = TP.App;
    if (!A || !A.trip) return null;
    const s = A.trip.stops.find((x) => (p.gmaps && samePlace(x.gmaps, p.gmaps)) || (E.located(x) && U.hav(x, p) < 0.05 && (x.name === p.name || U.hav(x, p) < 0.015)));
    if (!s) return null;
    const it = A.plan && A.plan.items.find((i) => i.s.id === s.id);
    return { id: s.id, n: it ? it.n : null, lbl: it ? it.lbl : null, skip: s.skip };
  };
  const pinfo = () => {
    const hit = gplace && findInTrip(gplace);
    const A = TP.App;
    const msg = { t: 'pinfo', inTrip: hit ? (hit.lbl === '起' ? '起点' : hit.lbl ? hit.lbl : '备选') : '', ins: A && A.insertLabel ? A.insertLabel() : '', org: !!(A && A.originMode) };
    const sig = JSON.stringify(msg);
    if (sig === pinfoSig) return hit;
    pinfoSig = sig;
    send(msg);
    if (gpop && curPop === gpop) showG();
    return hit;
  };
  M.refreshPlace = () => { if (gplace) pinfo(); };
  // Google 地图上选中的地点：操作都在地图下方的小条上，行程栏不再弹卡片
  const showG = () => {
    return;
    const p = gplace, A = TP.App;
    if (!p || !A || !A.trip) return;
    const hit = findInTrip(p);
    const o = {
      title: p.name,
      addr: p.addr || '',
      note: hit ? `已在行程 · ${hit.n ? '第 ' + hit.n + ' 站' : hit.n === 0 ? '起点' : '备选'}` : '',
      buttons: hit ? [{ t: '选中', pri: true, fn: () => A.select(hit.id, { scroll: true }) }] : A.placeButtons(p),
    };
    if (gpop && curPop === gpop) gpop.update(o);
    else { gpop = M.popup([p.lat, p.lng], o); gpop.g = true; }
  };
  async function onPlace(p) {
    const sig = (x) => (x ? [x.raw || x.name, x.lat, x.lng, x.gmaps].join('|') : '');
    if (sig(p) === sig(gplace)) return;
    if (!p) { gplace = null; if (gpop && curPop === gpop) gpop.close(); gpop = null; pinfoSig = ''; return; }
    const pin = /°|^-?\d+(\.\d+)?,\s*-?\d+(\.\d+)?$/.test(p.name);
    gplace = { raw: p.name, name: pin ? '地图上的点' : p.name, lat: p.lat, lng: p.lng, gmaps: p.gmaps, kind: p.name.toLowerCase(), type: /\b(lodge|hotel|motel|inn|resort|cabins?|hostel|b&b|bed and breakfast|campground|rv park)\b/i.test(p.name) ? 'lodging' : undefined, addr: pin ? '正在识别地名…' : '' };
    pinfoSig = '';
    if (gpop && curPop === gpop) gpop = null;
    showG();
    pinfo();
    if (pin) {
      const me = gplace;
      try {
        const r = await TP.Geo.reverse(p.lat, p.lng);
        if (gplace === me) { me.name = r.name; me.addr = r.addr; showG(); }
      } catch (e) { /* 忽略 */ }
    }
  }

  function onMsg(m, sender) {
    if (!m || !sender.tab) return;
    if (m.t === 'hello') { if (FORCED ? sender.tab.id === FORCED : winId == null || sender.tab.windowId === winId) pick(); return; }
    if (sender.tab.id !== tabId) { if (FORCED && sender.tab.id === FORCED) pick(); return; }
    if (link !== 'ok') { link = 'ok'; bar(); }
    if (m.t === 'view') { view = m.v; if (view && view.tilt) ensureDemSoon(view); }
    else if (m.t === 'place') onPlace(m.p);
    else if (m.t === 'elev') loadTiles([tileOf(m.lat, m.lng, ZH), tileOf(m.lat, m.lng, ZL)]).then(() => { const e = eAt(m.lat, m.lng); send({ t: 'elevr', k: m.k, e: e == null ? null : Math.round(e) }); });
    else if (m.t === 'gdirres') { const f = waits.get(m.token); if (f) f(m); }
    else if (m.t === 'mk') {
      H.onMarkerClick(m.id, { originalEvent: { detail: m.dbl ? 2 : 1 } });
      // 地图上行程的点盖住了 Google 的地点：点它也出「加入行程」的小条，可以再加一次（比如住两次）
      const s = TP.App && TP.App.stop(m.id);
      if (s && E.located(s)) {
        gplace = { raw: s.name, name: s.name, lat: s.lat, lng: s.lng, gmaps: s.gmaps || '', link: s.link || '', type: s.type, addr: s.addr || '', kind: '' };
        pinfoSig = '';
        send({ t: 'mkplace', p: { name: s.name, lat: s.lat, lng: s.lng } });
        pinfo();
      }
    }
    else if (m.t === 'drag') H.onMarkerDrag(m.id, { lat: m.lat, lng: m.lng });
    else if (m.t === 'poi') { const p = pois[m.i]; if (p && poiClick) poiClick(p); }
    else if (m.t === 'add') {
      const A = TP.App;
      const hit = gplace && findInTrip(gplace);
      if (m.mode === 'sel') { if (hit) A.select(hit.id, { scroll: true }); }
      else if (gplace) A.addPlace(gplace, m.mode === 'smart' ? 'smart' : m.mode === 'skip' ? 'skip' : A.insAt ? 'at' : 'auto');
    } else if (m.t === 'mkhov') {
      document.querySelectorAll('#list .stop.hl').forEach((el) => el.classList.remove('hl'));
      if (m.id) { const r = document.querySelector(`#list .stop[data-id="${m.id}"]`); if (r) r.classList.add('hl'); }
    }
  }
})(window.TP);
