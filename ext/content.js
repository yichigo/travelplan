/* 在 Google 地图页面上画 TravelPlan 的路线和站点。
   原理：地址栏里的 @纬度,经度,缩放 就是当前视野，按墨卡托投影算出每个点在屏幕上的位置，
   在地图上盖一层透明的图层来画。拖动时跟着手移动，缩放时先藏起来，等地址栏更新再重画。 */
(() => {
  if (window.__tpOverlay) return;
  window.__tpOverlay = true;

  const RE = 6371008.8; // 地球半径（米）
  const K = 156543.03392; // 0 级时赤道上每像素多少米（256 像素瓦片）
  const st = { draw: null, labels: false, pois: [], poiLetter: '', cmp: null, temp: null, hov: { s: null, l: null, d: null }, pinfo: null };
  let connected = false;
  let cal = { dx: 0, dy: 0, r: 1 }; // dx/dy：手动校准的偏移；r：卫星图「米」换算成缩放级别的系数
  let navMode = 'spa';
  let href = '', view = null, place = null;
  let mkPlace = null; // 点了地图上行程里的点：小条显示这一站，也能再加一次
  let root = null, svg = null, gLines = null, mkBox = null, tip = null, chip = null, scene = null;
  const nadirE = new Map(), nadirAsk = new Set();
  let lastEn = null;
  let cur = null; // 当前这次绘制用的视野（含宽高）
  const legEls = new Map(), mkEls = new Map();
  let dragView = null; // 3D 拖动时：按鼠标位置推算出来的临时视野（地址栏要松手后才更新）
  let hideTimer = null, pan = null, tipFor = null, hidden = false, urlSinceHide = false;

  const post = (m) => { try { chrome.runtime.sendMessage(m).catch(() => {}); } catch (e) { /* 插件被重新加载过，忽略 */ } };
  const save = (o) => { try { chrome.storage.local.set(o); } catch (e) { /* 忽略 */ } };
  try {
    chrome.storage.local.get(['tpCal2', 'tpCal', 'tpNav']).then((o) => {
      if (o.tpCal2) cal = Object.assign(cal, o.tpCal2);
      // 旧的校准里「米」的系数可能被高度格式的地址带歪了：只保留手动偏移
      else if (o.tpCal) { cal.dx = o.tpCal.dx || 0; cal.dy = o.tpCal.dy || 0; }
      if (o.tpNav) navMode = o.tpNav;
      render();
    });
  } catch (e) { /* 忽略 */ }

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const NS = 'http://www.w3.org/2000/svg';
  const el = (tag, cls) => { const e = document.createElement(tag); if (cls) e.className = cls; return e; };
  const sv = (tag, at) => { const e = document.createElementNS(NS, tag); for (const k in at || {}) e.setAttribute(k, at[k]); return e; };

  /* ---------- 地址栏 → 视野 ---------- */
  const parseView = (u) => {
    const m = String(u).match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(\d+(?:\.\d+)?)([zma])/);
    if (!m) return null;
    const rest = String(u).slice(m.index + m[0].length).split('/')[0];
    const h = rest.match(/,(-?\d+(?:\.\d+)?)h/), t = rest.match(/,(\d+(?:\.\d+)?)t/), y = rest.match(/,(\d+(?:\.\d+)?)y/);
    const hd = h ? ((+h[1] % 360) + 360) % 360 : 0;
    let val = +m[3], unit = m[4];
    // 「高度 a + 视角 y」：俯视时，屏幕上下能看到的地面 = 2 × 高度 × tan(视角/2)，换算成和 m 一样
    const tl = t ? +t[1] : 0, fov = y ? +y[1] : 35;
    // 高度 a 是相机离它正下方地面的高度，@ 后面的坐标是相机正下方的点（倾斜时画面中心在它前方）。
    // 这是真实的物理量，按相机模型算（不倾斜的俯视也一样），不参与「米」的校准
    const alt = unit === 'a' ? val : 0;
    const bad = tl >= 80; // 接近水平（街景）就不画了
    return { lat: +m[1], lng: +m[2], val, unit, hd: hd > 0.05 && hd < 359.95 ? hd : 0, tilt: tl > 0.5 ? tl : 0, fov, alt, bad, sat: m[4] !== 'z' || /!1e3/.test(u) };
  };
  const zOf = (v, H) => {
    if (v.unit === 'z') return v.val;
    const c = Math.cos((v.lat * Math.PI) / 180);
    // a：画面中心那点离相机 a / cos(倾斜) 米，每像素 = 距离 / 焦距
    if (v.unit === 'a') return Math.log2((K * c * (H / 2 / Math.tan((((v.fov || 35) / 2) * Math.PI) / 180))) / (v.val / Math.cos((Math.min(v.tilt || 0, 80) * Math.PI) / 180)));
    return Math.log2((K * c * H * cal.r) / v.val);
  };

  const parsePlace = (u) => {
    const m = String(u).match(/\/maps\/place\/([^/@?]+)/);
    if (!m) return null;
    let name;
    try { name = decodeURIComponent(m[1].replace(/\+/g, ' ')); } catch (e) { name = m[1]; }
    let lat, lng;
    const d = [...String(u).matchAll(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/g)].pop();
    if (d) { lat = +d[1]; lng = +d[2]; }
    else { const v = String(u).match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/); if (!v) return null; lat = +v[1]; lng = +v[2]; }
    return { name, lat, lng, gmaps: String(u).split('?')[0] };
  };

  /* ---------- 地图所在的那块区域 ---------- */
  const findScene = () => {
    const s = document.getElementById('scene');
    if (s) { const r = s.getBoundingClientRect(); if (r.width > 200 && r.height > 200) return s; }
    let best = null, area = 0;
    for (const c of document.querySelectorAll('canvas')) {
      const r = c.getBoundingClientRect();
      if (r.width * r.height > area) { area = r.width * r.height; best = c; }
    }
    return best && area > 60000 ? best.parentElement : null;
  };
  // 左边 Google 自己的地点卡片挡住的宽度
  const leftInset = (sr) => {
    const m = document.querySelector('div[role="main"]');
    if (!m) return 0;
    const r = m.getBoundingClientRect();
    if (r.width > 0 && r.width < sr.width * 0.6 && r.left - sr.left < 160 && r.height > sr.height * 0.5) return Math.max(0, Math.round(r.right - sr.left));
    return 0;
  };

  const build = () => {
    root = el('div', 'tp-ov');
    svg = sv('svg', { class: 'tp-svg' });
    gLines = sv('g');
    svg.appendChild(gLines);
    mkBox = el('div', 'tp-mks');
    tip = el('div', 'tp-tip');
    root.append(svg, mkBox, tip);
    chip = el('div', 'tp-chip');
    chip.addEventListener('click', (e) => { const b = e.target.closest('[data-a]'); if (b) post({ t: 'add', mode: b.dataset.a }); });
    document.documentElement.appendChild(chip);
  };
  const mount = () => {
    const s = findScene();
    if (!s) return false;
    if (!root) build();
    if (root.parentElement !== s) s.appendChild(root);
    scene = s;
    return true;
  };

  /* ---------- 投影 ---------- */
  const X = (lng) => (lng + 180) / 360;
  const Y = (lat) => { const s = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180); return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI); };
  const px = (lat, lng, ep) => {
    const S = 256 * 2 ** cur.z;
    let dx = (X(lng) - X(cur.lng)) * S;
    if (dx > S / 2) dx -= S; else if (dx < -S / 2) dx += S;
    const dy = (Y(lat) - Y(cur.lat)) * S;
    // 地图转了 h 度（屏幕上方朝 h 方向）：点绕屏幕中心反着转 h 度
    const gx = dx * cur.cos + dy * cur.sin, gy = -dx * cur.sin + dy * cur.cos;
    if (cur.A) {
      // 相机在 @ 那点正上方 A 米，往画面上方倾斜 t 度看：先换成米，再按透视投到屏幕
      const q = (S > 0 ? cur.mE / S : 0);
      let mx = gx * q, my = gy * q;
      // 地球是圆的：离得越远，地面越往下沉（250 公里外低将近 5 公里），不算的话远处的点会飘到天上
      const d = Math.hypot(mx, my), th = d / RE;
      if (th > 1.5) return null;
      // 相机离海平面 = a + 正下方地面海拔；点在它自己的海拔上（两个都知道才算，不然都按海平面）
      // Google 的 2D（不倾斜）卫星图是平的，不算地形起伏；倾斜时才按地形高度算
      const de = cur.ts && cur.en != null && ep != null ? cur.en - ep : 0;
      const f = d > 0 ? (RE * Math.sin(th)) / d : 1, hz = cur.A + de + RE * (1 - Math.cos(th));
      mx *= f; my *= f;
      // 在地平线后面（被地球挡住）就不画
      if (RE * Math.cos(th) * (RE + cur.A) < RE * RE) return null;
      const zc = -my * cur.ts + hz * cur.tc;
      if (zc < cur.A * 0.02) return null;
      return [cur.w / 2 + (cur.D * mx) / zc + cal.dx, cur.h / 2 + (cur.D * (my * cur.tc + hz * cur.ts)) / zc + cal.dy];
    }
    if (!cur.ts) return [cur.w / 2 + gx + cal.dx, cur.h / 2 + gy + cal.dy];
    // 倾斜（3D）：相机在画面中心那点的斜上方，按透视缩放；跑到相机后面的点不画
    const zc = cur.D - gy * cur.ts;
    if (zc < cur.D * 0.05) return null;
    const k = cur.D / zc;
    return [cur.w / 2 + gx * k + cal.dx, cur.h / 2 + gy * cur.tc * k + cal.dy];
  };
  const unpx = (x, y, c = cur) => {
    const S = 256 * 2 ** c.z;
    let rx = x - c.w / 2 - cal.dx, ry = y - c.h / 2 - cal.dy;
    if (c.A) {
      // 从相机沿这个像素的方向打一条线，看落在地面哪里
      // 相机在 (0,0,A)，地心在 (0,0,-RE)：射线和地球求交，再换回沿地面的距离
      const u = rx / c.D, w = ry / c.D, q = S / c.mE;
      const vx = u, vy = -c.ts + w * c.tc, vz = -c.tc - w * c.ts, h0 = c.A + RE;
      const a2 = vx * vx + vy * vy + vz * vz, b2 = 2 * vz * h0, c2 = h0 * h0 - RE * RE, disc = b2 * b2 - 4 * a2 * c2;
      const sc = disc >= 0 ? (-b2 - Math.sqrt(disc)) / (2 * a2) : c.A / Math.max(1e-6, c.tc + w * c.ts);
      const x3 = sc * vx, y3 = sc * vy, z3 = c.A + sc * vz, rho = Math.hypot(x3, y3);
      const arc = rho > 0 ? RE * Math.atan2(rho, RE + z3) : 0, g = rho > 0 ? arc / rho : 1;
      rx = x3 * g * q; ry = y3 * g * q;
    } else if (c.ts) { const gy = (ry * c.D) / (c.tc * c.D + ry * c.ts), k = c.D / (c.D - gy * c.ts); rx /= k; ry = gy; }
    const wx = X(c.lng) + (rx * c.cos - ry * c.sin) / S, wy = Y(c.lat) + (rx * c.sin + ry * c.cos) / S;
    return { lat: (Math.atan(Math.sinh(Math.PI * (1 - 2 * wy))) * 180) / Math.PI, lng: (((wx * 360 - 180) + 540) % 360) - 180 };
  };

  const viewOut = () => {
    if (!view || !mount()) return null;
    const r = scene.getBoundingClientRect();
    return { lat: view.lat, lng: view.lng, z: zOf(view, r.height), w: r.width, h: r.height, left: leftInset(r), sat: view.sat, bad: view.bad, tilt: view.tilt || 0, alt: view.alt || 0 };
  };

  /* ---------- 画 ---------- */
  const has = () => connected && (st.draw || (st.pois && st.pois.length) || st.cmp || st.temp);
  function render() {
    const vw = dragView || view;
    if (!has() || !vw || vw.bad || !mount()) { if (root) root.style.display = 'none'; paintChip(); return; }
    const r = scene.getBoundingClientRect();
    const rad = ((vw.hd || 0) * Math.PI) / 180, tr = ((vw.tilt || 0) * Math.PI) / 180;
    cur = { lat: vw.lat, lng: vw.lng, z: zOf(vw, r.height), w: r.width, h: r.height, cos: Math.cos(rad), sin: Math.sin(rad),
      tc: Math.cos(tr), ts: Math.sin(tr), D: r.height / 2 / Math.tan((((vw.fov || 35) / 2) * Math.PI) / 180),
      // 3D 相机：离地高度（米，按校准系数换算）、相机所在纬度上每单位 X/Y 多少米
      A: vw.alt || 0, mE: 40075016.686 * Math.cos((vw.lat * Math.PI) / 180), en: null };
    // 相机正下方地面的海拔：高度 a 是从那里量的；不知道的话先问行程栏，回来后重画
    if (cur.A && cur.ts) {
      const k = vw.lat.toFixed(4) + ',' + vw.lng.toFixed(4); // 约 10 米：悬崖边上差 1 公里海拔能差几百米
      if (nadirE.has(k)) cur.en = nadirE.get(k);
      else {
        // 还没拿到：先用最近一次的，免得拖动时忽高忽低
        cur.en = lastEn;
        if (!nadirAsk.has(k)) { nadirAsk.add(k); post({ t: 'elev', k, lat: vw.lat, lng: vw.lng }); }
      }
      if (cur.en != null) lastEn = cur.en;
    }
    root.dataset.en = cur.en == null ? '' : cur.en; // 测试用
    const li = leftInset(r);
    root.dataset.calr = cal.r; // 测试用：校准系数
    Object.assign(root.style, { display: '', left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px', transform: '', visibility: hidden ? 'hidden' : '', clipPath: li ? `inset(0 0 0 ${li}px)` : '' });
    svg.setAttribute('width', r.width);
    svg.setAttribute('height', r.height);
    gLines.textContent = '';
    mkBox.textContent = '';
    legEls.clear();
    mkEls.clear();
    const M = 400; // 视野外多画一点，拖动时不会露馅
    const off = (pts) => { if (!pts.length) return true; let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity; for (const p of pts) { a = Math.min(a, p[0]); b = Math.max(b, p[0]); c = Math.min(c, p[1]); d = Math.max(d, p[1]); } return b < -M || a > cur.w + M || d < -M || c > cur.h + M; };
    // 3D 时跑到相机后面的点是 null：线在那里断开
    const path = (g, es) => {
      const pts = [];
      let d = '', pen = false;
      for (let i = 0; i < g.length; i++) {
        const q = g[i], p = px(q[0], q[1], es ? es[i] : null);
        if (!p) { pen = false; continue; }
        pts.push(p);
        d += (pen ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1);
        pen = true;
      }
      return { pts, d: d || 'M0 0' };
    };
    // 对比方案：灰色虚线
    if (st.cmp) {
      for (const g of st.cmp.legs) { const p = path(g); if (!off(p.pts)) gLines.appendChild(sv('path', { d: p.d, class: 'tp-cmp' })); }
    }
    if (st.draw) {
      // 先画灰线、再画彩色线：去景点的彩色线永远压在上面
      const grey = (L) => L.c === '#48484a';
      const legs = st.draw.legs.filter(grey).concat(st.draw.legs.filter((L) => !grey(L)));
      for (const L of legs) {
        const p = path(L.g, L.e);
        if (off(p.pts)) continue;
        const a = sv('path', { d: p.d, class: 'tp-case' });
        const b = sv('path', { d: p.d, class: 'tp-leg', stroke: L.c, 'data-day': L.day });
        if (L.dash) b.setAttribute('stroke-dasharray', L.dash);
        gLines.append(a, b);
        legEls.set(L.id, { a, b, day: L.day, nt: grey(L) });
      }
    }
    const addMk = (cls, c, txt, lat, lng, size, ep) => {
      const q = px(lat, lng, ep);
      if (!q) return null;
      const [x, y] = q;
      if (x < -60 || y < -60 || x > cur.w + 60 || y > cur.h + 60) return null;
      const e = el('div', 'tp-mk ' + cls);
      e.style.setProperty('--c', c);
      e.textContent = txt;
      // 用 left/top 定位，不用 transform：放大（scale）是以 transform 为基准的，会把点放大到别处去
      // 中心对准坐标：宽度随编号变（1-1、10-12），用 CSS 的 translate:-50% -50% 居中
      e.style.left = x + 'px';
      e.style.top = y + 'px';
      e._xy = [x, y];
      e._sz = size;
      mkBox.appendChild(e);
      return e;
    };
    if (st.cmp) for (const m of st.cmp.marks) { const e = addMk('cmp', '#777', '', m.lat, m.lng, 14); if (e) e.title = '对比方案：' + m.name; }
    (st.pois || []).forEach((p, i) => {
      const e = addMk('poi', '#13242e', st.poiLetter, p.lat, p.lng, 22);
      if (!e) return;
      e.title = p.name;
      e.addEventListener('click', (ev) => { ev.stopPropagation(); ev.preventDefault(); post({ t: 'poi', i }); });
      stopMap(e);
    });
    if (st.draw) {
      for (const m of st.draw.marks) {
        const e = addMk((m.sk ? 'sk' : '') + (m.sq ? ' sq' : '') + (m.nt && !m.sk ? ' nt' : ''), m.c, m.n, m.lat, m.lng, m.sk ? 16 : 20, m.e);
        if (!e) continue;
        e._m = m;
        mkEls.set(m.id, e);
        if (st.labels) {
          const lb = el('div', 'tp-lb');
          lb.textContent = m.name;
          lb.style.transform = `translate(${e._xy[0] + e.offsetWidth / 2 + 3}px,${e._xy[1] - 9}px)`;
          mkBox.appendChild(lb);
        }
        bindMk(e);
      }
    }
    if (st.temp) addMk('tmp', '#d6127e', '', st.temp[0], st.temp[1], 18);
    applyHov();
    paintChip();
  }

  // 悬停、选中只改样式，不重画
  function applyHov() {
    if (!root) return;
    const h = st.hov || {}, sel = st.draw && st.draw.sel;
    // 悬停某一天、这天的某一站或某一段：这天的路线都提到最上面，不被别的日子盖住
    let front = h.d;
    if (front == null && h.l && legEls.get(h.l)) front = legEls.get(h.l).day;
    if (front == null && h.s && mkEls.get(h.s)) front = mkEls.get(h.s)._m.day;
    if (front == null && sel && mkEls.get(sel)) front = mkEls.get(sel)._m.day;
    // 悬停某一天：这天的线和点，和悬停单个行程项时一样醒目（加粗、放大）；别的天变淡（不变灰：灰色已经表示「去的不是景点」）
    for (const [id, o] of legEls) {
      const mine = h.d != null && o.day === h.d;
      const on = h.l === id || mine, dim = h.d != null && !mine && h.l !== id;
      o.b.style.strokeWidth = on ? 4.5 : '';
      // 醒目时白边也跟着加宽、变实，和悬停单个点的白圈一个样子
      o.a.style.strokeWidth = on ? 9 : '';
      o.a.style.strokeOpacity = on ? 1 : '';
      o.b.style.opacity = dim ? 0.3 : '';
      o.a.style.opacity = dim ? 0.15 : '';
    }
    // 叠放顺序：灰线（别的天 → 这天）在下，彩色线（别的天 → 这天）在上；彩色线永远压着灰线
    const f = front != null && front >= 0 ? front : null;
    for (const nt of [true, false]) for (const mine of [false, true]) for (const o of legEls.values()) if (o.nt === nt && (o.day === f) === mine) gLines.append(o.a, o.b);
    if (h.l && legEls.get(h.l)) { const o = legEls.get(h.l); gLines.append(o.a, o.b); }
    for (const [id, e] of mkEls) {
      e.classList.toggle('sel', id === sel);
      const dm = h.d != null && e._m.day === h.d && !e._m.sk;
      e.classList.toggle('hov', id === h.s || dm);
      e.style.opacity = h.d != null && !dm && id !== h.s ? 0.35 : '';
      e.style.zIndex = id === h.s ? 5000 : dm ? 3000 + (+e._m.ord || 0) : id === sel ? 2000 : e._m.sk ? 1 : 10 + (+e._m.ord || 0);
    }
    showTip(h.s && mkEls.get(h.s));
  }
  function showTip(e) {
    if (!tip) return;
    tipFor = e || null;
    if (!e) { tip.style.display = 'none'; return; }
    const m = e._m;
    tip.innerHTML = `${esc(m.sk ? '' : m.n === '起' ? '起点 · ' : m.n + ' ')}${esc(m.name)}<span>${esc(m.tip || '')}</span>`;
    tip.style.display = 'block';
    tip.style.transform = `translate(-50%,-100%) translate(${e._xy[0]}px,${e._xy[1] - e._sz / 2 - 6}px)`;
  }

  // 我们的标记上按下去，不要让 Google 地图以为在拖地图
  const stopMap = (e) => { ['mousedown', 'dblclick', 'contextmenu'].forEach((t) => e.addEventListener(t, (ev) => ev.stopPropagation())); };
  function bindMk(e) {
    stopMap(e);
    let drag = null, suppress = false;
    e.addEventListener('mouseenter', () => { showTip(e); post({ t: 'mkhov', id: e._m.id }); });
    e.addEventListener('mouseleave', () => { if (tipFor === e && st.hov.s !== e._m.id) showTip(null); post({ t: 'mkhov', id: null }); });
    e.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      ev.stopPropagation();
      ev.preventDefault();
      drag = { x: ev.clientX, y: ev.clientY, alt: ev.altKey, moved: false };
      try { e.setPointerCapture(ev.pointerId); } catch (err) { /* 忽略 */ }
    });
    e.addEventListener('pointermove', (ev) => {
      if (!drag) return;
      const dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      drag.moved = true;
      showTip(null);
      if (drag.alt) root.style.transform = `translate(${dx}px,${dy}px)`; // 按住 Option 拖：整体校准
      else { e.style.left = e._xy[0] + dx + 'px'; e.style.top = e._xy[1] + dy + 'px'; }
    });
    const end = (ev) => {
      if (!drag) return;
      const d = drag;
      drag = null;
      if (!d.moved) return;
      suppress = true;
      setTimeout(() => (suppress = false), 300);
      const dx = ev.clientX - d.x, dy = ev.clientY - d.y;
      if (d.alt) { cal.dx += dx; cal.dy += dy; save({ tpCal2: cal }); render(); return; }
      const ll = unpx(e._xy[0] + dx, e._xy[1] + dy);
      post({ t: 'drag', id: e._m.id, lat: ll.lat, lng: ll.lng });
    };
    e.addEventListener('pointerup', end);
    e.addEventListener('pointercancel', end);
    e.addEventListener('click', (ev) => {
      ev.stopPropagation();
      ev.preventDefault();
      if (suppress) return;
      if (ev.altKey && ev.detail >= 2) { cal.dx = 0; cal.dy = 0; save({ tpCal2: cal }); render(); return; } // Option 双击：清掉校准
      post({ t: 'mk', id: e._m.id, dbl: ev.detail >= 2 });
    });
  }

  /* ---------- 页面底部的「加入行程」小条 ---------- */
  function paintChip() {
    if (!chip) { if (!(mkPlace || place) || !connected) return; build(); }
    const P = mkPlace || place;
    if (!P || !connected || !scene) { chip.style.display = 'none'; return; }
    const r = scene.getBoundingClientRect();
    const left = leftInset(r);
    const info = st.pinfo || {};
    chip.innerHTML = `<span class="n">${esc(P.name.length > 34 ? P.name.slice(0, 33) + '…' : P.name)}</span>` +
      // 已经在行程里也照样能再加（比如同一个地方住两次）；点「已在第 N 站」就在行程里选中它
      (info.inTrip ? `<button class="ok" data-a="sel" title="在行程里选中它">已在 ${esc(info.inTrip)}</button>` : '') +
      `<button data-a="auto">${info.org ? '设为起点' : info.ins ? '插入行程' : '加入行程'}</button>` + (info.org ? '' : '<button class="sub" data-a="smart">智能添加</button><button class="sub" data-a="skip">备选</button>');
    chip.style.display = 'flex';
    chip.style.left = r.left + left + (r.width - left) / 2 + 'px';
    chip.style.top = r.bottom - 92 + 'px';
  }

  /* ---------- 拖地图、缩放时 ---------- */
  const onMapEl = (t) => !!(scene && t && !(root && root.contains(t)) && (scene.contains(t) || t.tagName === 'CANVAS'));
  // 缩放、甩动、跳转时先藏起来。Google 的动画结束后才在地址栏写最终的视野，有时还分几次写，
  // 所以地址栏变了以后再等它安静 450 毫秒才重新画出来，免得按半路的视野画在错的位置上
  let revealAfter = 0; // 松手后地图还在惯性滑动：至少等到这个时间再画
  const reveal = () => {
    const w = revealAfter - performance.now();
    if (w > 0) { clearTimeout(hideTimer); hideTimer = setTimeout(reveal, w); return; }
    hidden = false; urlSinceHide = false; render();
  };
  const hideUntilUrl = () => {
    if (!root) return;
    if (!hidden) urlSinceHide = false;
    hidden = true;
    root.style.visibility = 'hidden';
    clearTimeout(hideTimer);
    hideTimer = setTimeout(reveal, urlSinceHide ? 450 : 3000);
  };
  window.addEventListener('pointerdown', (e) => {
    if (!root || root.style.display === 'none' || !onMapEl(e.target)) return;
    // 按着 Ctrl/⌘/Shift 拖、或者右键拖，是在旋转地图：先藏起来，地址栏里的角度定下来再画
    if (e.button === 2 || (e.button === 0 && (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey))) { hideUntilUrl(); return; }
    if (e.button !== 0) return;
    pan = { x: e.clientX, y: e.clientY, lx: e.clientX, ly: e.clientY, lt: performance.now(), v: 0, moved: false, hist: [[performance.now(), e.clientX, e.clientY]] };
    // 3D（倾斜）时整体平移不对：近处地面移得多、远处移得少。记下按下的那点地面，拖动时让它一直在鼠标下面
    if (cur && cur.ts && cur.A && view) {
      const L = parseFloat(root.style.left) || 0, T = parseFloat(root.style.top) || 0;
      pan.cam = Object.assign({}, cur);
      pan.v0 = view;
      pan.L = L; pan.T = T;
      pan.grab = unpx(e.clientX - L, e.clientY - T, pan.cam);
    }
  }, true);
  window.addEventListener('pointermove', (e) => {
    if (!pan) return;
    if (!(e.buttons & 1)) { pan = null; return; }
    const now = performance.now();
    const dx = e.clientX - pan.x, dy = e.clientY - pan.y;
    if (Math.hypot(dx, dy) > 3) pan.moved = true;
    pan.v = Math.hypot(e.clientX - pan.lx, e.clientY - pan.ly) / Math.max(1, now - pan.lt);
    pan.lx = e.clientX; pan.ly = e.clientY; pan.lt = now;
    pan.hist.push([now, e.clientX, e.clientY]);
    while (pan.hist.length > 2 && now - pan.hist[1][0] > 150) pan.hist.shift();
    if (!pan.moved) return;
    if (pan.grab && pan.re) {
      pan.re = false;
      pan.cam = Object.assign({}, cur); pan.v0 = view;
      pan.grab = unpx(e.clientX - pan.L, e.clientY - pan.T, pan.cam);
      return;
    }
    if (pan.grab) {
      // 相机平移多少，按下的那点才会跑到现在鼠标的位置：换算成新的相机位置，重新按透视画
      const m = unpx(e.clientX - pan.L, e.clientY - pan.T, pan.cam);
      let dl = pan.grab.lng - m.lng;
      if (dl > 180) dl -= 360; else if (dl < -180) dl += 360;
      dragView = Object.assign({}, pan.v0, { lat: pan.v0.lat + (pan.grab.lat - m.lat), lng: pan.v0.lng + dl });
      if (!pan.raf) pan.raf = requestAnimationFrame(() => { if (pan) pan.raf = 0; render(); });
    } else root.style.transform = `translate(${dx}px,${dy}px)`;
  }, true);
  window.addEventListener('pointerup', (e) => {
    if (!pan) return;
    const p = pan;
    pan = null;
    if (!p.moved) return;
    // 松手前最后 0.1 秒还在动：Google 会让地图惯性再滑一段。先藏起来，等地图停下、地址栏写好最终位置再画
    const now = performance.now(), h = p.hist, last = h[h.length - 1];
    let k = h.length - 1;
    while (k > 0 && last[0] - h[k - 1][0] <= 100) k--;
    const dt = last[0] - h[k][0], speed = now - last[0] > 80 || dt <= 0 ? 0 : Math.hypot(last[1] - h[k][1], last[2] - h[k][2]) / dt;
    if (speed > 0.08) { revealAfter = now + 900; hideUntilUrl(); }
    // 没有惯性：保持跟着鼠标挪过去的样子，等地址栏更新再按新视野重画（不再按旧地址重画，那样会跳回原处）
    else clearTimeout(hideTimer);
  }, true);
  window.addEventListener('wheel', (e) => { if (onMapEl(e.target)) hideUntilUrl(); }, { capture: true, passive: true });
  window.addEventListener('dblclick', (e) => { if (onMapEl(e.target)) hideUntilUrl(); }, true);
  // 点地图别处：收起行程点的小条，恢复成 Google 上打开的地点（如果有）
  const dropMk = () => { if (!mkPlace) return; mkPlace = null; st.pinfo = null; post({ t: 'place', p: place }); paintChip(); };
  window.addEventListener('click', (e) => { if (onMapEl(e.target)) dropMk(); }, true);
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') dropMk(); }, true);
  window.addEventListener('keydown', (e) => {
    if (/input|textarea/i.test((e.target && e.target.tagName) || '') || (e.target && e.target.isContentEditable)) return;
    if (/^(\+|-|=|_|Arrow\w+)$/.test(e.key)) hideUntilUrl();
  }, true);
  window.addEventListener('resize', () => { render(); post({ t: 'view', v: viewOut() }); });

  /* ---------- 地址栏变化 ---------- */
  const onUrl = () => {
    if (href.includes('tpnav=')) return; // 我们自己刚写的地址，Google 还没移过去，先不按它画
    const nv = parseView(href);
    // 卫星图的地址用「米」表示远近：在地图和卫星图切换的那一下，用前后两个值校准换算系数
    if (view && nv && view.unit !== nv.unit && Math.abs(view.lat - nv.lat) < 2e-4 && Math.abs(view.lng - nv.lng) < 2e-4 && (view.unit === 'z' || nv.unit === 'z') && scene) {
      const zv = view.unit === 'z' ? view : nv, mv = view.unit === 'm' ? view : nv;
      if (mv.unit === 'm') {
        const H = scene.getBoundingClientRect().height;
        const r = (2 ** zv.val * mv.val) / (K * Math.cos((mv.lat * Math.PI) / 180) * H);
        if (r > 0.2 && r < 5) { cal.r = r; save({ tpCal2: cal }); }
      }
    }
    if (nv) { view = nv; dragView = null; if (pan && pan.grab) pan.re = true; } // 拖动中地址栏更新了：以新视野重新对准
    clearTimeout(hideTimer);
    if (hidden) { urlSinceHide = true; hideTimer = setTimeout(reveal, 450); }
    else render();
    post({ t: 'view', v: viewOut() });
    const p = parsePlace(href);
    const sig = (x) => (x ? [x.name, x.lat, x.lng, x.gmaps].join('|') : '');
    if (sig(p) !== sig(place)) {
      place = p;
      mkPlace = null;
      st.pinfo = null;
      post({ t: 'place', p });
      paintChip();
    }
  };
  const tick = () => {
    if (location.href !== href) { href = location.href; onUrl(); }
    else if (has() && view && !view.bad && (!root || !root.isConnected || root.style.display === 'none')) render();
  };
  setInterval(tick, 150);

  /* ---------- 跳转：先试着不刷新页面，不行就整页打开 ---------- */
  const nav = (url) => {
    if (navMode === 'reload') { location.assign(url); return; }
    let u;
    try { u = new URL(url, location.href); } catch (e) { return; }
    const id = String(Date.now() % 1e8) + Math.floor(Math.random() * 1e3);
    u.searchParams.set('tpnav', id); // 每次跳转一个编号：下面只检查这一次的，不会被后面的跳转误判
    hideUntilUrl();
    try {
      history.pushState(null, '', u.href);
      dispatchEvent(new PopStateEvent('popstate', { state: null }));
    } catch (e) { location.assign(url); return; }
    setTimeout(() => {
      if (new URL(location.href).searchParams.get('tpnav') === id) { navMode = 'reload'; save({ tpNav: 'reload' }); location.assign(url); }
    }, 3000);
  };
  const viewUrl = (m) => `https://www.google.com/maps/@${m.lat.toFixed(7)},${m.lng.toFixed(7)},${m.z}z${view && view.hd ? ',' + view.hd.toFixed(1) + 'h' : ''}${view && view.sat ? '/data=!3m1!1e3' : ''}`;

  /* ---------- 读 Google 的车程：打开这一段的导航，读出 Google 显示的第一条路线的时间和距离 ---------- */
  // 时间、距离的写法：1 hr 27 min / 1h 26m / 7 小时 19 分钟 / 2 days 3 hr；54.8 miles / 88 公里
  const DUR = /(?:(\d+)\s*(?:天|days?|d)(?![a-z])\s*)?(?:(\d+)\s*(?:小时|hours?|hrs?|hr|h)(?![a-z])\s*)?(?:(\d+)\s*(?:分钟|分|minutes?|mins?|min|m)(?![a-z]))?/i;
  const DIST = /([\d.,]+)\s*(英里|公里|千米|英尺|米|miles?|mi|km|ft|m)(?![a-z])/i;
  const durOf = (t) => {
    const m = String(t || '').trim().match(new RegExp('^' + DUR.source + '$', 'i'));
    return m && (m[1] || m[2] || m[3]) ? (+m[1] || 0) * 1440 + (+m[2] || 0) * 60 + (+m[3] || 0) : null;
  };
  const distOf = (t) => {
    const d = String(t || '').trim().match(new RegExp('^' + DIST.source + '$', 'i'));
    if (!d) return null;
    const v = parseFloat(d[1].replace(/,/g, '')), u = d[2].toLowerCase();
    return /英里|mi/.test(u) ? v * 1.609344 : /公里|千米|km/.test(u) ? v : /英尺|ft/.test(u) ? v * 0.0003048 : v / 1000;
  };
  const parseTrip = (text) => {
    let min = null, km = null;
    for (const line of String(text || '').split('\n')) {
      if (min == null) { const v = durOf(line); if (v != null) { min = v; continue; } }
      if (km == null) { const v = distOf(line); if (v != null) km = v; }
    }
    return { min, km };
  };
  // 找导航面板里第一条路线。用 textContent 读，Google 左边的面板收起来了也能读到
  const findTrip = () => {
    const old = document.querySelector('[id^="section-directions-trip-0"]') || document.querySelector('[id^="section-directions-trip-"]');
    if (old) return { node: old, text: (old.innerText || old.textContent || '') };
    const main = [...document.querySelectorAll('div[role="main"]')].find((m) => /directions|路线|导航|路線/i.test(m.getAttribute('aria-label') || '')) || document.querySelector('div[role="main"]');
    if (!main) return null;
    // 现在的样子：每条路线是一个 role=link 的块，里面大字是时间，紧挨着的是距离
    for (const el of main.querySelectorAll('[role="link"] *, .fontHeadlineSmall')) {
      if (el.childElementCount || el.closest('[role="radiogroup"]')) continue;
      if (durOf(el.textContent) == null) continue;
      const box = el.parentElement;
      const trip = el.closest('[role="link"]') || box;
      const lines = [...box.children].map((c) => c.textContent.trim());
      return { node: trip, text: lines.join('\n'), all: trip.textContent || '' };
    }
    return null;
  };
  const NOROUTE = /could not calculate|can't find a way|no route|无法计算|找不到.*路线|无法找到/i;
  const readTrip = (token, prev) => {
    const t0 = Date.now();
    const tick = () => {
      if (!/^\/maps\/dir\//.test(location.pathname)) { if (Date.now() - t0 < 15000) return setTimeout(tick, 300); }
      const f = findTrip();
      const main = document.querySelector('div[role="main"]');
      if (!f && main && NOROUTE.test(main.textContent || '')) return done({ ok: false, why: 'Google 没找到能开车的路线' });
      if (f) {
        const fresh = f.node !== prev.node || f.text !== prev.text || Date.now() - t0 > 6000; // 确认已经换成这一段的结果
        const r = parseTrip(f.text);
        if (fresh && Date.now() - t0 > 700 && r.min != null) {
          const winter = /closed in winter|seasonal|冬季.*封|季节性/i.test(f.all || '');
          return done({ ok: true, min: r.min, km: r.km, winter, text: f.text.slice(0, 200) });
        }
      }
      if (Date.now() - t0 > 15000) return done({ ok: false, why: '15 秒内没读到 Google 的结果' });
      setTimeout(tick, 300);
    };
    const done = (r) => { try { sessionStorage.removeItem('tpGdir'); } catch (e) { /* 忽略 */ } post(Object.assign({ t: 'gdirres', token }, r)); };
    tick();
  };
  const gdir = (m) => {
    const ll = (p) => p.lat.toFixed(6) + ',' + p.lng.toFixed(6);
    const url = `https://www.google.com/maps/dir/${ll(m.a)}/${ll(m.b)}/data=!4m2!4m1!3e${m.mode === 'walk' ? 2 : 0}`; // 3e0 = 开车，3e2 = 步行
    try { sessionStorage.setItem('tpGdir', JSON.stringify({ token: m.token, at: Date.now() })); } catch (e) { /* 忽略 */ }
    const f = findTrip();
    readTrip(m.token, { node: f && f.node, text: f ? f.text : '' });
    nav(url);
  };
  // 整页打开的方式下，页面会重新加载：接着读
  try {
    const job = JSON.parse(sessionStorage.getItem('tpGdir') || 'null');
    if (job && Date.now() - job.at < 30000) readTrip(job.token, { node: null, text: '' });
  } catch (e) { /* 忽略 */ }

  /* ---------- 和行程栏通信 ---------- */
  /* ---------- Google 地图的搜索提示（行程栏里改地名时用） ----------
     就是 Google 地图搜索框下面那串提示用的接口：返回名字、地址、坐标和 Google 的地点编号 */
  const findIn = (x, test, depth = 0) => {
    if (depth > 8 || x == null) return null;
    if (test(x)) return x;
    if (Array.isArray(x)) for (const y of x) { const r = findIn(y, test, depth + 1); if (r != null) return r; }
    return null;
  };
  const isLL = (x) => Array.isArray(x) && x.length === 4 && x[0] == null && x[1] == null && typeof x[2] === 'number' && typeof x[3] === 'number';
  const suggest = async (m) => {
    const lat = isFinite(m.lat) ? +m.lat : 0, lng = isFinite(m.lng) ? +m.lng : 0, span = Math.max(2000, +m.span || 200000);
    const pb = `!4m9!1m3!1d${span}!2d${lng}!3d${lat}!2m0!3m2!1i1024!2i768!4f13.1`;
    const hl = document.documentElement.lang || 'en';
    const r = await fetch(`/s?tbm=map&gs_ri=maps&suggest=p&authuser=0&hl=${encodeURIComponent(hl)}&q=${encodeURIComponent(m.q)}&pb=${encodeURIComponent(pb)}`, { credentials: 'include' });
    if (!r.ok) return [];
    const j = JSON.parse((await r.text()).replace(/^\)\]\}'\s*/, ''));
    const out = [];
    for (const it of (j && j[0] && j[0][1]) || []) {
      const p = it && it[22];
      if (!p) continue;
      const ll = findIn(p, isLL);
      if (!ll) continue; // 只是搜索词、不是一个地点
      const name = (p[1] && p[1][0]) || (p[0] && p[0][0]) || '';
      const addr = (p[2] && p[2][0]) || '';
      const fid = findIn(p, (x) => typeof x === 'string' && /^0x[0-9a-f]+:0x[0-9a-f]+$/i.test(x));
      out.push({ name, addr, lat: ll[2], lng: ll[3], fid: fid || '' });
      if (out.length >= 6) break;
    }
    return out;
  };

  chrome.runtime.onMessage.addListener((m, sender, reply) => {
    if (!m || !m.t) return;
    if (m.t === 'suggest') { suggest(m).then(reply, () => reply([])); return true; }
    switch (m.t) {
      case 'state':
        Object.assign(st, { draw: m.draw, labels: !!m.labels, pois: m.pois || [], poiLetter: m.poiLetter || '', cmp: m.cmp, temp: m.temp, hov: m.hov || st.hov });
        connected = true;
        render();
        reply({ ok: true, view: viewOut(), place });
        return;
      case 'ping': reply({ ok: true }); return;
      case 'draw': connected = true; st.draw = m.d; render(); break;
      case 'elevr': if (m.e != null) { nadirE.set(m.k, m.e); render(); } break;
      case 'sel': if (st.draw) st.draw.sel = m.id; applyHov(); break;
      case 'hov': st.hov = m.hov || {}; applyHov(); break;
      case 'labels': st.labels = !!m.on; render(); break;
      case 'pois': st.pois = m.list || []; st.poiLetter = m.letter || ''; render(); break;
      case 'cmp': st.cmp = m.cmp; render(); break;
      case 'temp': st.temp = m.ll; render(); break;
      case 'go': nav(viewUrl(m)); break;
      case 'open': nav(m.url); reply({ ok: true }); return;
      case 'gdir': gdir(m); break;
      case 'pinfo': st.pinfo = m; paintChip(); break;
      case 'mkplace': mkPlace = m.p; st.pinfo = null; paintChip(); break;
      case 'clear':
        connected = false;
        Object.assign(st, { draw: null, pois: [], cmp: null, temp: null, pinfo: null });
        render();
        break;
    }
  });

  href = location.href;
  onUrl();
  post({ t: 'hello' });
})();
