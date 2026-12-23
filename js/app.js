/* 应用状态：方案、撤销/重做、保存、算路衔接、搜索、附近、增删改、导入导出 */
window.TP = window.TP || {};
(function (TP) {
  const U = TP.U, E = TP.Engine, M = TP.MapView, UI = TP.UI, IO = TP.IO, R = TP.Router, G = TP.Geo;
  const $ = (id) => document.getElementById(id);
  const COLORS = ['#d6127e', '#1f6feb', '#e8590c', '#2b8a3e', '#7048e8', '#0c8599', '#c92a2a', '#a8551b', '#4263eb', '#e67700', '#087f5b', '#ae3ec9'];
  const KEY = 'tp.trips.v1';

  const A = (TP.App = {
    trips: [], trip: null, plan: null, sel: null, compareId: null,
    undoS: [], redoS: [], need: [],
  });
  let lastKey = null, lastAt = 0;

  A.colorOf = (d) => COLORS[d % COLORS.length];
  A.stop = (id) => A.trip.stops.find((s) => s.id === id);
  A.canUndo = () => A.undoS.length > 0;
  A.canRedo = () => A.redoS.length > 0;

  // 朋友的只读查看（输入了分享密码）：行程来自分享，不能改、不保存、不同步
  A.ro = !!(TP.Share && TP.Share.view()) && !(TP.Sync && TP.Sync.on());

  /* ---------- 保存 ---------- */
  const saveNow = () => {
    if (A.ro) { U.store.set('tp.view.cur', A.trip && A.trip.id); return; }
    U.store.set(KEY, A.trips);
    U.store.set('tp.cur', A.trip && A.trip.id);
    if (TP.Sync) TP.Sync.changed();
  };
  A.save = U.debounce(saveNow, 300);
  window.addEventListener('beforeunload', saveNow);
  window.addEventListener('pagehide', saveNow);
  // 同时开着几个行程栏（插件版每个标签页一个）：别处改了，这里跟着更新，免得互相覆盖
  window.addEventListener('storage', (e) => {
    if (e.key !== KEY || !A.trip || A.ro) return;
    const list = (U.store.get(KEY, []) || []).filter((t) => t && Array.isArray(t.stops)).map(normTrip);
    if (!list.length) return;
    A.trips = list;
    const t = list.find((x) => x.id === A.trip.id);
    if (!t) { A.switchTrip(list[0].id); return; }
    A.trip = t;
    A.render();
  });

  const normTrip = (t) => {
    t.id = t.id || U.uid();
    t.name = t.name || '未命名行程';
    t.startDate = t.startDate || U.today();
    t.settings = Object.assign(E.defaults(), t.settings || {});
    // 新加地点的默认停留从 1 小时改成半小时
    if (!t.settings.stay30) { if (+t.settings.defStay === 60) t.settings.defStay = 30; t.settings.stay30 = true; }
    t.dayOv = t.dayOv || {};
    t.stops = (t.stops || []).map((s) => s.brk ? { id: s.id || U.uid(), brk: true } : E.newStop(Object.assign({}, s, { leg: Object.assign({ mode: 'drive', min: null, km: null }, s.leg || {}) })));
    // 以前住宿会自动结束当天；现在天只按「新的一天」分隔来分，把原来住宿处的换天变成分隔（住几晚就几个）
    if (!t.dayv) {
      let lastIdx = -1;
      t.stops.forEach((s, i) => { if (!s.brk && !s.skip && s.lat != null) lastIdx = i; });
      const out = [];
      t.stops.forEach((s, i) => {
        out.push(s);
        if (!s.brk && !s.skip && s.lat != null && s.type === 'lodging' && i !== lastIdx) for (let k = 0; k < Math.max(1, +s.nights || 1); k++) out.push({ id: U.uid(), brk: true });
      });
      t.stops = out;
      t.dayv = 2;
    }
    // 旧版的「在这里过夜」标记 → 换成「新的一天」分隔
    for (let i = t.stops.length - 1; i >= 0; i--) if (t.stops[i].breakAfter) { delete t.stops[i].breakAfter; t.stops.splice(i + 1, 0, { id: U.uid(), brk: true }); }
    // 旧版示例：当时还不算时差，把时差算进了航班时间（6:57 写成 3:57、6:30 写成 9:30）。现在按当地时间算，改回真实飞行时间
    if (t.sample === 2) {
      for (const x of t.stops) {
        if (x.leg && x.leg.mode === 'manual' && /^Ted Stevens/.test(x.name) && x.leg.min === 237) x.leg.min = 417;
        if (x.leg && x.leg.mode === 'manual' && /^DFW/.test(x.name) && x.leg.min === 570) x.leg.min = 390;
      }
      t.sample = 3;
    }
    return t;
  };

  /* ---------- 撤销 ---------- */
  A.commit = (fn, key) => {
    if (A.ro) return;
    const now = Date.now();
    if (!(key && key === lastKey && now - lastAt < 1500)) {
      A.undoS.push(JSON.stringify(A.trip));
      if (A.undoS.length > 120) A.undoS.shift();
      A.redoS = [];
    }
    lastKey = key; lastAt = now;
    fn(A.trip);
    A.trip.updated = now;
    A.save();
    A.render();
  };
  const restore = (json) => {
    if (A.ro) return;
    const t = JSON.parse(json);
    t.updated = Date.now(); // 撤销也算一次修改，同步时才不会被旧版本盖回去
    const i = A.trips.findIndex((x) => x.id === t.id);
    if (i >= 0) A.trips[i] = t; else A.trips.push(t);
    A.trip = t;
    lastKey = null;
    A.save();
    A.render();
    const ed = UI.editing();
    if (ed) { if (A.stop(ed)) UI.openEditor(ed); else UI.closeEditor(); }
  };
  A.undo = () => { if (!A.undoS.length) return; A.redoS.push(JSON.stringify(A.trip)); restore(A.undoS.pop()); };
  A.redo = () => { if (!A.redoS.length) return; A.undoS.push(JSON.stringify(A.trip)); restore(A.redoS.pop()); };

  /* ---------- 同步 ---------- */
  // 别的设备改过的方案拉下来了：换进来，不算本机的修改
  A.applySync = (list) => {
    const curId = A.trip && A.trip.id;
    A.trips = list.map(normTrip);
    if (!A.trips.length) A.trips.push(normTrip({ name: '新行程', startDate: U.today(), stops: [] }));
    const cur = A.trips.find((t) => t.id === curId);
    if (cur !== A.trip) {
      A.trip = cur || A.trips.slice().sort((a, b) => (b.updated || 0) - (a.updated || 0))[0];
      A.undoS = []; A.redoS = []; lastKey = null;
      if (!cur) { A.sel = null; A.selDay = null; }
      if (A.sel && !A.stop(A.sel)) A.sel = null;
    }
    U.store.set(KEY, A.trips);
    U.store.set('tp.cur', A.trip.id);
    A.render();
    if (!cur) A.fitAll();
    if (UI.onSync) UI.onSync();
  };
  // 正在输入、拖动或者开着详情：先别把别处的改动换进来
  A.busyUI = () => {
    const ae = document.activeElement;
    // 只算正在打字的地方（勾选框、按钮点完焦点还留着，不算）
    const typing = ae && (ae.isContentEditable || ae.tagName === 'TEXTAREA' || (ae.tagName === 'INPUT' && !/^(checkbox|radio|button|submit|range|color|file)$/i.test(ae.type)));
    if (typing && ae.closest && ae.closest('#side, #dlg')) return true;
    if (UI.editing && UI.editing()) return true;
    return !!document.querySelector('.sortable-chosen, .sortable-drag, .dragging');
  };

  /* ---------- 算路 ---------- */
  A.gkey = (a, b) => [a.lat, a.lng, b.lat, b.lng].map((v) => (+v).toFixed(5)).join(',');
  const isAirport = (s) => /airport|机场|航站|\bintl\b|\([A-Z]{3}\)\s*$/i.test(s.name || '');
  // 航班画大圆弧（地图上看是一条平滑的弧线）
  const arc = (a, b) => {
    const r = Math.PI / 180, p1 = [a.lat * r, a.lng * r], p2 = [b.lat * r, b.lng * r];
    const d = 2 * Math.asin(Math.sqrt(Math.sin((p2[0] - p1[0]) / 2) ** 2 + Math.cos(p1[0]) * Math.cos(p2[0]) * Math.sin((p2[1] - p1[1]) / 2) ** 2));
    if (!d) return [[a.lat, a.lng], [b.lat, b.lng]];
    const out = [];
    for (let i = 0; i <= 48; i++) {
      const f = i / 48, A1 = Math.sin((1 - f) * d) / Math.sin(d), B1 = Math.sin(f * d) / Math.sin(d);
      const x = A1 * Math.cos(p1[0]) * Math.cos(p1[1]) + B1 * Math.cos(p2[0]) * Math.cos(p2[1]);
      const y = A1 * Math.cos(p1[0]) * Math.sin(p1[1]) + B1 * Math.cos(p2[0]) * Math.sin(p2[1]);
      const z = A1 * Math.sin(p1[0]) + B1 * Math.sin(p2[0]);
      out.push([Math.atan2(z, Math.hypot(x, y)) / r, Math.atan2(y, x) / r]);
    }
    return out;
  };
  A.lookup = (a, b) => {
    const L = b.leg || {};
    const straight = U.hav(a, b);
    const line = [[a.lat, a.lng], [b.lat, b.lng]];
    const ovr = L.min != null && L.min !== '' && isFinite(L.min);
    // 交通方式：开车（按路线算）/ 步行 / 航班 / 其他（渡轮、火车…）。两头都是机场的，默认当航班
    const fly = L.mode === 'fly' || (isAirport(a) && isAirport(b) && straight > 80 && (L.mode === 'manual' || !L.modeSet));
    if (fly) return { min: ovr ? +L.min : Math.round((straight / 780) * 60 + 35), km: L.km != null ? +L.km : straight, geom: arc(a, b), state: 'manual', kind: 'fly', guess: !ovr };
    if (L.mode === 'walk') {
      // 步行：读过 Google 的步行时间就用它（两头没动过才算数），否则按直线 ×1.25、每小时 4.8 公里估
      const g = L.gmin != null && L.gmode === 'walk' && L.gkey === A.gkey(a, b);
      if (g) return { min: ovr ? +L.min : +L.gmin, km: L.gkm != null ? +L.gkm : straight * 1.25, geom: L.ggeom && L.ggeom.length > 1 ? L.ggeom : line, state: 'manual', kind: 'walk', g: true, gshape: !!(L.ggeom && L.ggeom.length > 1), gtried: L.gnoshape === L.gkey };
      return { min: ovr ? +L.min : Math.round(((straight * 1.25) / 4.8) * 60), km: straight * 1.25, geom: line, state: 'manual', kind: 'walk', guess: !ovr };
    }
    if (L.mode === 'manual') return { min: ovr ? +L.min : 0, km: L.km != null ? +L.km : straight, geom: line, state: 'manual', kind: 'other' };
    if (straight < 0.02) return { min: ovr ? +L.min : 0, km: 0, geom: null, state: ovr ? 'override' : 'ok' };
    const speed = +A.trip.settings.speed || 1;
    const c = R.get(a, b);
    // 从 Google 地图读来的车程（插件版）：两头的位置没动过才算数，动过就退回 OSRM
    if (L.gmin != null && L.gmode !== 'walk' && L.gkey === A.gkey(a, b)) {
      // 读到了 Google 的路线形状：直接用
      if (L.ggeom && L.ggeom.length > 1) return { min: ovr ? +L.min : L.gmin * speed, km: L.gkm != null ? +L.gkm : straight * 1.3, geom: L.ggeom, state: ovr ? 'override' : 'google', gshape: true };
      const gtried = L.gnoshape === L.gkey; // 读过路线形状但没读到：不再算「还要读」
      if (!c && !R.isFailed(a, b)) A.need.push({ a, b }); // 没有 Google 的形状：用 OSRM 的
      // OSRM 的路线比 Google 的长很多：多半是 OSRM 绕了路，那条线就不能信了，改画成直线示意
      const detour = !!(c && L.gkm != null && c.km > L.gkm * 1.3 + 2);
      return { min: ovr ? +L.min : L.gmin * speed, km: L.gkm != null ? +L.gkm : c ? c.km : straight * 1.3, geom: c && !detour ? c.g : line, state: ovr ? 'override' : 'google', detour, gtried };
    }
    if (c) return { min: ovr ? +L.min : c.min * speed, km: c.km, geom: c.g, state: ovr ? 'override' : 'ok' };
    A.need.push({ a, b });
    return { min: ovr ? +L.min : ((straight * 1.3) / 75) * 60 * speed, km: straight * 1.3, geom: line, state: R.isFailed(a, b) ? 'est' : 'pending' };
  };
  const cachedOnly = (a, b) => {
    const c = R.get(a, b);
    return c ? { min: c.min, km: c.km, geom: c.g, state: 'ok' } : { min: 0, km: U.hav(a, b), geom: [[a.lat, a.lng], [b.lat, b.lng]], state: 'est' };
  };

  A.render = () => {
    A.need = [];
    const f0 = A.trip.stops.find((x) => !x.skip && E.located(x));
    const tz = A.trip.settings.tz || (f0 ? U.stopTz(f0) : '');
    const offCache = {};
    // 这一站当地时间比行程基准时区快多少分钟（DFW 比阿拉斯加快 3 小时）
    const off = (s, d) => {
      const z = U.stopTz(s, tz);
      if (!z || z === tz) return 0;
      const k = z + '|' + d;
      if (offCache[k] == null) { const dt = U.dateOf(A.trip.startDate, d); dt.setHours(12); offCache[k] = U.tzOffset(z, dt) - U.tzOffset(tz, dt); }
      return offCache[k];
    };
    A.plan = E.compute(A.trip, A.lookup, { off, sun: (d, lat, lng) => TP.Sun.times(A.trip.startDate, d, lat, lng, U.guessTz(lat, lng) || tz) });
    M.render(A.plan, A.sel, A.colorOf);
    UI.render(A.plan);
    if (A.need.length) R.request(A.need);
    if (A.insAt) {
      if (!A.plan.items.some((it) => it.s.id === A.insAt)) A.setInsert(A.insAt);
      else document.querySelectorAll('#list .leg').forEach((el) => el.classList.toggle('insat', el.dataset.leg === A.insAt));
    }
    status();
  };
  const renderSoon = U.debounce(() => A.render(), 120);
  R.onUpdate(renderSoon);

  const status = () => {
    const el = $('status');
    const pend = R.busy();
    const est = A.plan.items.filter((it) => it.leg && it.leg.state === 'est').length;
    if (pend) el.innerHTML = `正在算路，还剩 ${pend} 段…`;
    else if (est) { el.innerHTML = `${est} 段没算出路线，先按直线估算 <button id="retryBtn">重试</button>`; $('retryBtn').onclick = () => { R.retryFailed(); A.render(); }; }
    else el.innerHTML = '';
  };

  A.setCompare = (id) => {
    A.compareId = id;
    const t = A.trips.find((x) => x.id === id);
    M.setCompare(t ? E.compute(t, cachedOnly) : null);
    if (t) {
      const pairs = [];
      const act = t.stops.filter((s) => !s.skip && E.located(s));
      for (let i = 1; i < act.length; i++) if ((act[i].leg || {}).mode !== 'manual' && !R.get(act[i - 1], act[i])) pairs.push({ a: act[i - 1], b: act[i] });
      if (pairs.length) R.request(pairs);
    }
  };
  R.onUpdate(U.debounce(() => { if (A.compareId) A.setCompare(A.compareId); }, 400));

  /* ---------- 选择 ---------- */
  // 选中：列表里那一行变成可编辑；center = 地图居中（保持缩放）
  A.select = (id, o) => {
    o = o || {};
    const changed = A.sel !== id;
    A.sel = id;
    if (A.selDay != null) { A.selDay = null; UI.markDay(null); }
    M.render(A.plan, A.sel, A.colorOf);
    if (changed) UI.markSel(id);
    if (!id) return;
    if (o.center) M.centerStop(id);
    else if (o.pan) M.focusStop(id);
    if (o.edit) UI.openEditor(id, o.leg);
    if (o.scroll) UI.scrollToStop(id);
  };
  A.stepSel = (dir) => {
    const ids = [...A.plan.items.map((it) => it.s.id), ...A.plan.skipped.map((s) => s.id)];
    const i = ids.indexOf(A.sel);
    const n = ids[(i + dir + ids.length) % ids.length];
    if (n) A.select(n, { center: true, edit: true, scroll: true });
  };

  // 全览：首尾如果是航班连过来的（比如从家里机场飞过去），不算进范围
  A.fitAll = () => {
    let act = A.plan ? A.plan.items.slice() : [];
    while (act.length > 2 && act[1].leg && act[1].leg.state === 'manual') act = act.slice(1);
    while (act.length > 2 && act[act.length - 1].leg && act[act.length - 1].leg.state === 'manual') act = act.slice(0, -1);
    const pts = act.map((it) => [it.s.lat, it.s.lng]);
    if (A.plan) for (const s of A.plan.skipped) if (E.located(s)) pts.push([s.lat, s.lng]);
    if (pts.length) M.fit(pts, 12);
  };
  // 选中某一天：之后在地图上「加入行程」就加到这天的最后
  A.selectDay = (d) => {
    if (A.sel) A.select(null);
    A.selDay = d;
    UI.markDay(d);
  };
  A.fitDay = (d) => {
    const day = A.plan.days[d];
    if (!day) return;
    A.selectDay(d);
    const its = day.items.length ? day.items : day.stay ? [day.stay] : [];
    const pts = [];
    for (const it of its) { pts.push([it.s.lat, it.s.lng]); if (it.leg && it.leg.geom) pts.push(...it.leg.geom); }
    M.fit(pts, 13);
  };

  /* ---------- 增删改 ---------- */
  const inferType = (kind) => {
    kind = String(kind || '');
    if (/hotel|motel|guest_house|hostel|chalet|camp_site|caravan|apartment|alpine_hut/.test(kind)) return 'lodging';
    if (/fuel/.test(kind)) return 'fuel';
    if (/restaurant|cafe|fast_food|bar|pub|food/.test(kind)) return 'food';
    if (/viewpoint/.test(kind)) return 'view';
    if (/trailhead|peak|path|track|nature_reserve|national_park/.test(kind)) return 'hike';
    if (/aerodrome|airport|ferry|station|terminal/.test(kind)) return 'transport';
    if (/supermarket|mall|shop|convenience|marketplace/.test(kind)) return 'shop';
    return 'sight';
  };

  // mode: smart | end | after | skip
  A.addPlace = (p, mode) => {
    const st = A.trip.settings;
    const type = p.type || inferType(p.kind);
    const s = E.newStop({
      name: p.name, lat: p.lat, lng: p.lng, addr: p.addr || '', type, dur: type === 'lodging' ? 0 : st.defStay || 30,
      link: p.link || '', gmaps: p.gmaps || '', notes: p.phone ? '电话 ' + p.phone : '',
    });
    let where = '';
    if (A.originMode) mode = 'origin';
    if (mode === 'auto') { const x = A.sel && A.stop(A.sel); mode = x && !x.skip && !x.brk && E.located(x) ? 'after' : A.selDay != null && A.plan.days[A.selDay] ? 'day' : 'end'; }
    const dayN = A.selDay;
    A.commit((t) => {
      if (mode === 'origin') {
        // 起点只有一个：换起点就替换掉原来的
        t.stops = t.stops.filter((x) => !x.origin);
        Object.assign(s, { origin: true, dur: 0, type: 'other' });
        t.stops.unshift(s);
        where = '起点';
      } else if (mode === 'skip') { s.skip = true; t.stops.push(s); where = '备选'; }
      else if (mode === 'end') { t.stops.push(s); where = '行程末尾'; }
      else if (mode === 'day') {
        // 加到这天的最后：下一天开头那个分隔前面；没有下一天就放到最后
        const nx = A.plan.days[dayN + 1], i = nx && nx.brk ? t.stops.findIndex((x) => x.id === nx.brk) : -1;
        if (i >= 0) t.stops.splice(i, 0, s); else t.stops.push(s);
        where = `第${dayN + 1}天`;
      }
      else if (mode === 'at' && A.insAt && t.stops.some((x) => x.id === A.insAt)) {
        const i = t.stops.findIndex((x) => x.id === A.insAt);
        const act = t.stops.filter((x) => !x.skip && E.located(x));
        const k = act.findIndex((x) => x.id === A.insAt);
        where = k > 0 ? `「${act[k - 1].name}」和「${act[k].name}」之间` : '指定位置';
        t.stops.splice(i, 0, s);
      } else if (mode === 'after' && A.sel) {
        const i = t.stops.findIndex((x) => x.id === A.sel);
        t.stops.splice(i + 1, 0, s);
        where = '所选站点后面';
      } else {
        const i = E.bestInsert(t.stops, s);
        t.stops.splice(i, 0, s);
        const act = t.stops.filter((x) => !x.skip && E.located(x));
        const k = act.indexOf(s);
        where = k <= 0 ? '行程开头' : k === act.length - 1 ? '行程末尾' : `「${act[k - 1].name}」和「${act[k + 1].name}」之间`;
      }
      if (!t.settings.tz) t.settings.tz = U.guessTz(s.lat, s.lng);
    });
    M.showTemp(null);
    if (mode === 'at') A.setInsert(null);
    if (mode === 'origin') A.setOriginMode(false);
    A.select(s.id, { scroll: true });
    UI.toast(`已加到${where}`, { t: '撤销', fn: A.undo });
  };

  A.moveStopTo = (id, ll, name) => {
    A.commit((t) => {
      const s = t.stops.find((x) => x.id === id);
      if (!s) return;
      s.lat = ll.lat; s.lng = ll.lng;
      if (name && (!s.name || /^地图上的点|^-?\d+\.\d+, /.test(s.name))) s.name = name;
    });
    if (UI.editing() === id) UI.openEditor(id);
  };

  // 改了地名：在原位置附近搜新名字，搜到了就问要不要把点挪过去（挪了路线和车程会重算）
  // 换成 Google 地图上搜到的这个地点：名字、位置、链接都换掉；类别、时间、备注、星标不动
  A.relocate = (id, p) => {
    const s0 = A.stop(id);
    if (!s0) return;
    A.commit((t) => {
      const s = t.stops.find((x) => x.id === id);
      if (!s) return;
      s.name = p.name;
      s.lat = +p.lat;
      s.lng = +p.lng;
      s.addr = p.addr || '';
      if (p.gmaps) s.gmaps = p.gmaps;
    });
    A.select(id);
    if (M.centerStop) M.centerStop(id);
  };
  A.suggestMove = async (id, name) => {
    const s = A.stop(id);
    if (!s || !E.located(s) || name.length < 2) return;
    let r;
    try { r = await G.search(name, { lat: s.lat, lng: s.lng }); } catch (e) { return; }
    const s2 = A.stop(id);
    if (!s2 || s2.name !== name) return;
    const hit = (r || []).map((p) => Object.assign(p, { d: U.hav(s2, p) })).filter((p) => p.d < 300).sort((a, b) => a.d - b.d)[0];
    if (!hit || hit.d < 0.3) return;
    const dist = U.fmtDist(hit.d, A.trip.settings.units);
    UI.toast(`「${name}」搜到的位置离现在的点 ${dist}${hit.addr ? '（' + hit.addr + '）' : ''}，要挪过去吗？`, {
      t: '挪过去',
      fn: () => {
        A.commit((t) => { const x = t.stops.find((z) => z.id === id); if (x) { x.lat = hit.lat; x.lng = hit.lng; x.addr = hit.addr || ''; } });
        M.flyTo([hit.lat, hit.lng]);
        UI.toast('位置已更新，车程重新计算中', { t: '撤销', fn: A.undo });
      },
    }, 12000);
  };

  // 手动指定插入位置：在两站之间点「+」，接下来从地图/搜索加的点就放在这里
  A.insAt = null;
  A.insertLabel = () => {
    if (!A.insAt || !A.plan) return '';
    const k = A.plan.items.findIndex((it) => it.s.id === A.insAt);
    if (k <= 0) return '';
    const cut = (x) => (x.length > 14 ? x.slice(0, 13) + '…' : x);
    return `「${cut(A.plan.items[k - 1].s.name)}」和「${cut(A.plan.items[k].s.name)}」之间`;
  };
  A.setInsert = (id) => {
    A.insAt = A.insAt === id ? null : id;
    const bar = $('insBar');
    document.querySelectorAll('#list .leg').forEach((el) => el.classList.toggle('insat', el.dataset.leg === A.insAt));
    if (A.insAt) {
      $('insText').textContent = '插到' + A.insertLabel();
      // 插件版：地图下方的小条已经变成「插入行程」，行程栏顶上不再弹提示
      bar.hidden = document.body.classList.contains('ext');
      $('q').focus();
    } else bar.hidden = true;
    if (M.refreshPlace) M.refreshPlace();
  };

  // 设置起点：接下来搜到或在地图上点开的地点，就当作第一天从哪出发
  A.setOriginMode = (on) => {
    A.originMode = !!on;
    if (on && A.insAt) A.setInsert(A.insAt);
    // 提示就写在「设置起点」那一行里，不另外弹条子，免得画面跳
    if (on) $('q').focus();
    if (M.refreshPlace) M.refreshPlace();
    UI.renderList(A.plan);
  };

  // 新的一天：在当前最后一站后面断开，后面加的点都到新的一天
  A.newDay = () => A.commit((t) => {
    let k = -1;
    t.stops.forEach((s, i) => { if (!s.brk && !s.skip && E.located(s)) k = i; });
    if (k < 0) return;
    if (t.stops.slice(k + 1).some((s) => s.brk)) return; // 已经有一个了
    t.stops.splice(k + 1, 0, { id: U.uid(), brk: true });
  });
  // 整天挪到别的位置：按「新的一天」分隔把行程切成一段一段，挪那一段
  A.moveDay = (from, to) => {
    const days = A.plan.days;
    const segOf = (t, d) => {
      const day = days[d];
      if (!day) return null;
      const id = day.items.length ? (day.items.find((x) => !x.origin) || day.items[0]).s.id : day.brk;
      return id;
    };
    A.commit((t) => {
      const org = t.stops.filter((s) => s.origin);
      const rest = t.stops.filter((s) => !s.brk && !s.origin && (s.skip || !E.located(s)));
      const main = t.stops.filter((s) => !s.origin && !rest.includes(s));
      const segs = [[]], brks = [];
      for (const s of main) { if (s.brk) { brks.push(s); segs.push([]); } else segs[segs.length - 1].push(s); }
      const find = (id) => { if (!id) return -1; const b = brks.findIndex((x) => x.id === id); if (b >= 0) return b + 1; return segs.findIndex((g) => g.some((x) => x.id === id)); };
      const fi = find(segOf(t, from));
      if (fi < 0) return;
      // to 是挪完以后这天排第几：往后挪就放到原来第 to 天的后面，往前挪就放到原来第 to 天的前面
      const anchor = find(segOf(t, Math.min(to, days.length - 1)));
      if (anchor < 0) return;
      const [seg] = segs.splice(fi, 1);
      const ti = to > from ? (anchor > fi ? anchor - 1 : anchor) + 1 : anchor;
      segs.splice(ti, 0, seg);
      const out = [...org];
      segs.forEach((g, i) => { if (i > 0) out.push(brks[i - 1]); out.push(...g); });
      t.stops = out.concat(rest);
    });
  };

  A.removeBreak = (id) => A.commit((t) => { t.stops = t.stops.filter((s) => s.id !== id); });
  // 删掉第 d 天：keep = 地点并到下一天（最后一天就并到前一天）；否则连地点一起删（起点不删）
  A.deleteDay = (d, keep) => {
    const days = A.plan.days, day = days[d];
    if (!day) return;
    const nx = days[d + 1];
    const brk = keep ? (nx && nx.brk) || day.brk : day.brk || (nx && nx.brk);
    if (!brk) return;
    const gone = new Set([brk]);
    if (!keep) day.items.forEach((it) => { if (!it.s.origin) gone.add(it.s.id); });
    if (A.sel && gone.has(A.sel)) A.sel = null;
    A.commit((t) => { t.stops = t.stops.filter((s) => !gone.has(s.id)); });
    UI.toast(`已删掉第${d + 1}天${keep ? '' : '和这天的地点'}`, { t: '撤销', fn: A.undo });
  };
  // 在第 d 天前面插入一个空白天
  A.insertDay = (d) => {
    const plan = A.plan, day = plan.days[d];
    if (!day) return A.newDay();
    A.commit((t) => {
      const nb = { id: U.uid(), brk: true };
      let i = -1;
      if (day.items.length) i = t.stops.findIndex((s) => s.id === day.items[0].s.id);
      else if (day.brk) i = t.stops.findIndex((s) => s.id === day.brk) + 1;
      if (i < 0) {
        // 续住的日子：插到下一个有安排的那天前面
        const nx = plan.days.find((x) => x.i > d && (x.items.length || x.brk));
        if (nx && nx.items.length) i = t.stops.findIndex((s) => s.id === nx.items[0].s.id);
        else if (nx) i = t.stops.findIndex((s) => s.id === nx.brk);
      }
      if (i < 0) return;
      t.stops.splice(i, 0, nb);
    });
  };

  A.remove = (id) => {
    const s = A.stop(id);
    if (!s) return;
    if (A.sel === id) A.sel = null;
    A.commit((t) => { t.stops = t.stops.filter((x) => x.id !== id); });
    UI.closeEditor();
    UI.toast(`删除了「${s.name}」`, { t: '撤销', fn: A.undo });
  };

  A.duplicate = (id) => {
    const s = A.stop(id);
    if (!s) return;
    const c = Object.assign(U.clone(s), { id: U.uid() });
    A.commit((t) => { const i = t.stops.findIndex((x) => x.id === id); t.stops.splice(i + 1, 0, c); });
    A.select(c.id, { edit: true, scroll: true });
    UI.toast('已复制一份，排在原来那站后面');
  };

  A.reorder = (order) => {
    A.commit((t) => {
      const by = new Map(t.stops.map((s) => [s.id, s]));
      const next = [];
      for (const o of order) { const s = by.get(o.id); if (s) { s.skip = o.skip; next.push(s); by.delete(o.id); } }
      t.stops = next.concat([...by.values()]);
    });
  };

  A.locateByName = async (id) => {
    const s = A.stop(id);
    if (!s) return;
    $('q').value = s.name;
    doSearch(s.name, id);
    $('q').focus();
  };

  /* ---------- 地图交互 ---------- */
  const placeButtons = (p, onDone) => {
    const b = [];
    if (A.originMode) return [{ t: '设为起点', pri: true, fn: () => A.addPlace(p, 'origin') }, { t: '不设了', fn: () => A.setOriginMode(false) }];
    const ins = A.insertLabel();
    if (ins) b.push({ t: '插到' + ins, pri: true, fn: () => A.addPlace(p, 'at') });
    // 默认：加到选中那一站后面；没选中就加到最后。另外给一个「智能添加」（插到绕路最少的地方）
    const sel = A.sel && A.stop(A.sel);
    const after = sel && !sel.skip && !sel.brk && E.located(sel);
    b.push({ t: after ? `加到「${sel.name.length > 12 ? sel.name.slice(0, 11) + '…' : sel.name}」后面` : A.selDay != null ? `加到第${A.selDay + 1}天` : '加到最后', pri: !ins, fn: () => A.addPlace(p, 'auto') });
    b.push({ t: '智能添加', fn: () => A.addPlace(p, 'smart') });
    b.push({ t: '放进备选', fn: () => A.addPlace(p, 'skip') });
    const ed = UI.editing() && A.stop(UI.editing());
    if (ed) b.push({ t: `把「${ed.name.slice(0, 12)}」移到这里`, fn: () => A.moveStopTo(ed.id, p, p.name) });
    return b;
  };
  const placeLinks = (p) => {
    const l = [{ t: '在 Google 地图里看', href: U.gmapsPlace(p) }];
    if (p.link) l.unshift({ t: '网站', href: p.link });
    return l;
  };
  A.placeButtons = placeButtons;
  A.placeLinks = placeLinks;
  A.showPlace = (p, fly) => {
    if (fly) M.flyTo([p.lat, p.lng]);
    M.showTemp([p.lat, p.lng]);
    M.popup([p.lat, p.lng], { title: p.name, addr: [p.addr, p.phone].filter(Boolean).join(' · '), buttons: placeButtons(p), links: placeLinks(p) });
  };

  const handlers = {
    onMapClick: async (ll) => {
      if (A.ro) return;
      const p = { name: '地图上的点', lat: ll.lat, lng: ll.lng, addr: '正在识别地名…' };
      M.showTemp([ll.lat, ll.lng]);
      const pop = M.popup(ll, { title: p.name, addr: p.addr, buttons: placeButtons(p), links: placeLinks(p) });
      const r = await G.reverse(ll.lat, ll.lng);
      p.name = r.name; p.addr = r.addr;
      pop.update({ title: p.name, addr: p.addr, buttons: placeButtons(p) });
    },
    onMarkerClick: (id, e) => {
      const dbl = e && e.originalEvent && e.originalEvent.detail >= 2;
      A.select(id, { scroll: true, edit: dbl });
    },
    onMarkerDrag: (id, ll) => {
      if (A.ro) { A.render(); return; }
      A.moveStopTo(id, ll);
      UI.toast('位置已更新', { t: '撤销', fn: A.undo });
    },
    onLegClick: (id, e) => {
      const dbl = e && e.originalEvent && e.originalEvent.detail >= 2;
      A.select(id, { scroll: true, edit: dbl, leg: dbl });
    },
  };

  /* ---------- 搜索 ---------- */
  let results = [], hi = -1, locateFor = null;
  const renderResults = () => {
    $('results').innerHTML = results.map((p, i) => `<button data-i="${i}" class="${i === hi ? 'hi' : ''}">${U.esc(p.name)}<small>${U.esc(p.addr || p.kind || '')}</small></button>`).join('');
  };
  const pickResult = (i) => {
    const p = results[i];
    if (!p) return;
    results = []; renderResults();
    if (locateFor && A.stop(locateFor)) {
      const id = locateFor;
      locateFor = null;
      A.commit((t) => { const s = t.stops.find((x) => x.id === id); if (s) { s.lat = p.lat; s.lng = p.lng; if (!s.addr) s.addr = p.addr || ''; } });
      if (UI.editing() === id) UI.openEditor(id);
      M.flyTo([p.lat, p.lng]);
      UI.toast(`「${A.stop(id).name}」已定位`);
      return;
    }
    A.showPlace(p, true);
  };
  const doSearch = async (q, forId) => {
    locateFor = forId || null;
    q = q.trim();
    const ll = U.parseLatLng(q);
    if (ll) {
      const g = U.isGmaps(q) ? q : '';
      results = [{ name: U.gmapsName(q) || (q.length < 40 ? q : '链接里的位置'), lat: ll.lat, lng: ll.lng, addr: ll.lat.toFixed(5) + ', ' + ll.lng.toFixed(5), gmaps: g, kind: g ? 'Google 地图地点' : '' }];
      hi = 0; renderResults(); return;
    }
    if (/^https?:\/\/(maps\.app\.goo\.gl|goo\.gl\/maps)\//i.test(q)) {
      results = [];
      $('results').innerHTML = '<button disabled>这是 Google 地图的短链接，读不出坐标。请在电脑上的 Google 地图里打开这个地点，复制地址栏里的完整链接再贴进来</button>';
      return;
    }
    if (q.length < 2) { results = []; renderResults(); return; }
    try {
      results = await G.search(q, M.center());
      hi = results.length ? 0 : -1;
      if (!results.length) results = [];
      renderResults();
      if (!results.length) $('results').innerHTML = '<button disabled>没找到。换个说法，或者直接在地图上点位置</button>';
    } catch (e) {
      if (e.name !== 'AbortError') $('results').innerHTML = '<button disabled>搜索失败，检查一下网络</button>';
    }
  };
  const searchSoon = U.debounce((q) => doSearch(q, locateFor), 350);

  /* ---------- 附近 ---------- */
  let nearCat = null;
  A.nearby = async (cat) => {
    const btns = document.querySelectorAll('#near [data-cat]');
    if (nearCat === cat) { nearCat = null; btns.forEach((b) => b.classList.remove('on')); M.setPois([]); $('nearClear').hidden = true; return; }
    const b = M.bounds();
    if ((b.n - b.s) * (b.e - b.w) > 6 || M.zoom() < 8) { UI.toast('范围太大了，先把地图放大一些再找'); return; }
    nearCat = cat;
    btns.forEach((x) => x.classList.toggle('on', x.dataset.cat === cat));
    $('nearClear').hidden = false;
    const c = G.CATS[cat];
    UI.toast(`正在找这一片的${c.n}…`);
    try {
      const list = await G.nearby(cat, b);
      if (nearCat !== cat) return;
      M.setPois(list, c.n[0], (p) => A.showPlace(p, false));
      UI.toast(list.length ? `找到 ${list.length} 个${c.n}，点图标可以加入行程` : `这片区域没找到${c.n}`);
    } catch (e) {
      UI.toast('附近搜索失败（Overpass 忙），稍后再试');
    }
  };
  A.findNear = (id, cat) => {
    const s = A.stop(id);
    if (!s) return;
    M.flyTo([s.lat, s.lng], 11);
    nearCat = null;
    setTimeout(() => A.nearby(cat), 800);
  };

  /* ---------- 方案 ---------- */
  A.switchTrip = (id) => {
    const t = A.trips.find((x) => x.id === id);
    if (!t) return;
    A.trip = t; A.sel = null; A.selDay = null; A.undoS = []; A.redoS = []; lastKey = null;
    UI.closeEditor();
    if (A.compareId === id) A.setCompare(null);
    saveNow();
    A.render();
    A.fitAll();
    UI.setTab('plan');
  };
  A.addTrip = (t) => { normTrip(t); A.trips.push(t); A.switchTrip(t.id); };
  A.newTrip = () => {
    A.addTrip({ name: '新行程', startDate: U.today(), stops: [] });
    UI.toast('新方案已建好，搜地点或在地图上点一下开始');
  };
  A.dupTrip = () => {
    const t = U.clone(A.trip);
    t.id = U.uid(); t.name = A.trip.name + '（副本）'; t.updated = Date.now(); delete t.sample;
    t.stops.forEach((s) => (s.id = U.uid()));
    const from = A.trip.id;
    A.addTrip(t);
    A.setCompare(from);
    UI.toast('复制好了，原方案用灰线叠在地图上方便对比（设置里可以关）');
  };
  A.loadSample = () => {
    const ex = A.trips.find((t) => t.sample === TP.SAMPLE_VERSION);
    if (ex) return A.switchTrip(ex.id);
    A.addTrip(TP.sampleTrip());
  };
  A.deleteTrip = async () => {
    const name = A.trip.name;
    const ok = await UI.dialog({ title: '删除方案', html: `<p>确定删除「${U.esc(name)}」？这个操作撤销不了，建议先导出 JSON 备份。</p>`, buttons: [{ t: '取消', v: false }, { t: '删除', v: true, dan: true }] });
    if (!ok) return;
    const gone = A.trip.id;
    A.trips = A.trips.filter((t) => t.id !== gone);
    if (TP.Sync) TP.Sync.dead(gone);
    if (!A.trips.length) A.trips.push(normTrip({ name: '新行程', startDate: U.today(), stops: [] }));
    A.switchTrip(A.trips[0].id);
    UI.toast(`已删除「${name}」`);
  };

  /* ---------- 导入导出 ---------- */
  A.exportAs = (kind) => {
    const t = A.trip, p = A.plan;
    if (kind === 'json') U.download(IO.fileName(t, 'json'), IO.json(t), 'application/json');
    if (kind === 'gpx') U.download(IO.fileName(t, 'gpx'), IO.gpx(t, p), 'application/gpx+xml');
    if (kind === 'kml') U.download(IO.fileName(t, 'kml'), IO.kml(t, p, A.colorOf), 'application/vnd.google-earth.kml+xml');
    if (kind === 'csv') U.download(IO.fileName(t, 'csv'), IO.csv(t, p), 'text/csv;charset=utf-8');
    if (R.busy()) UI.toast('还有路段在算，导出的路线可能不完整');
  };

  const finishImport = async (res, mode, label) => {
    if (res.trip) {
      const t = normTrip(U.clone(res.trip));
      t.id = U.uid();
      t.updated = Date.now();
      delete t.sample;
      if (A.trips.some((x) => x.name === t.name)) t.name += '（导入）';
      t.stops.forEach((s) => (s.id = U.uid()));
      A.addTrip(t);
      UI.toast(`已导入方案「${t.name}」`);
      return;
    }
    const stops = (res.stops || []).map((s) => E.newStop(s));
    if (!stops.length) { UI.toast('没认出任何地点'); return; }
    const missing = stops.filter((s) => !E.located(s));
    if (missing.length) {
      let cancel = false;
      const d = $('dlg');
      d.innerHTML = `<div class="dl"><h3>正在给地点定位</h3><p id="gp-t" class="muted"></p><progress id="gp" max="${missing.length}" value="0"></progress><div class="row"><button class="btn" id="gp-x">跳过剩下的</button></div></div>`;
      d.showModal();
      $('gp-x').onclick = () => { cancel = true; };
      const left = await IO.geocodeMissing(stops, (i, n, name) => { $('gp').value = i; $('gp-t').textContent = name ? `${i + 1} / ${n}：${name}` : '完成'; }, () => cancel);
      d.close();
      left.forEach((s) => (s.skip = true));
      if (left.length) UI.toast(`${left.length} 个地点没找到，放在备选里，点开可以手动定位`, null, 8000);
    }
    if (mode === 'append') {
      A.commit((t) => { t.stops.push(...stops); if (!t.settings.tz) { const f = stops.find(E.located); if (f) t.settings.tz = U.guessTz(f.lat, f.lng); } });
      A.fitAll();
      UI.setTab('plan');
      UI.toast(`追加了 ${stops.length} 个地点`);
    } else {
      const f = stops.find(E.located);
      A.addTrip({ name: label || '导入的行程', startDate: U.today(), stops, settings: Object.assign(E.defaults(), { tz: f ? U.guessTz(f.lat, f.lng) : '' }) });
      UI.toast(`导入了 ${stops.length} 个地点。记得在「设置」里改出发日期`, null, 7000);
    }
  };
  A.importFile = async (file, mode) => {
    try {
      const res = await IO.readFile(file);
      await finishImport(res, mode, file.name.replace(/\.[^.]+$/, ''));
    } catch (e) {
      console.error(e);
      UI.dialog({ title: '导入失败', html: `<p>${U.esc(e.message || e)}</p>` });
    }
  };
  A.importText = async (text, mode) => {
    try {
      await finishImport({ stops: IO.fromCSV(text) }, mode, '从表格粘贴的行程');
      $('paste').value = '';
    } catch (e) {
      UI.dialog({ title: '导入失败', html: `<p>${U.esc(e.message || e)}</p>` });
    }
  };

  /* ---------- 启动 ---------- */
  const boot = () => {
    M.init($('map'), handlers);
    UI.init(A);

    // 底图
    const seg = $('baseSeg');
    const syncBase = (st) => {
      if (seg) seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.l === st.base));
      $('lblChk').checked = st.labels;
      $('lblChk').parentElement.style.display = st.base === 'sat' ? '' : 'none';
    };
    syncBase(M.base());
    if (seg) seg.onclick = (e) => { const b = e.target.closest('[data-l]'); if (b) syncBase(M.setBase(b.dataset.l)); };
    $('lblChk').onchange = (e) => syncBase(M.setBase(M.base().base, e.target.checked));
    $('fitBtn').onclick = () => A.fitAll();

    // 搜索框
    const q = $('q');
    q.addEventListener('input', () => { locateFor = null; searchSoon(q.value); });
    q.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { hi = Math.min(results.length - 1, hi + 1); renderResults(); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { hi = Math.max(0, hi - 1); renderResults(); e.preventDefault(); }
      else if (e.key === 'Enter') { if (results.length) pickResult(Math.max(0, hi)); else doSearch(q.value, locateFor); }
      else if (e.key === 'Escape') { results = []; renderResults(); q.blur(); }
    });
    $('results').addEventListener('click', (e) => { const b = e.target.closest('[data-i]'); if (b) pickResult(+b.dataset.i); });
    $('results').addEventListener('mouseover', (e) => { const b = e.target.closest('[data-i]'); if (b) { const p = results[+b.dataset.i]; if (p) M.showTemp([p.lat, p.lng]); } });
    document.addEventListener('click', (e) => { if (!$('sbox').contains(e.target)) { results = []; renderResults(); } });

    // 附近
    $('near').addEventListener('click', (e) => { const b = e.target.closest('[data-cat]'); if (b) A.nearby(b.dataset.cat); });
    $('nearClear').onclick = () => { if (nearCat) A.nearby(nearCat); };
    $('nearToggle').onclick = () => $('near').classList.toggle('open');
    $('insX').onclick = () => A.setInsert(A.insAt);

    // 读入方案（只读查看时用分享来的）
    document.body.classList.toggle('ro', A.ro);
    A.trips = ((A.ro ? TP.Share.view().trips : U.store.get(KEY, [])) || []).filter((t) => t && Array.isArray(t.stops)).map(normTrip);
    let curId = U.store.get(A.ro ? 'tp.view.cur' : 'tp.cur', null);
    // 第一次打开（一个方案都没有）才放示例；示例没改过就不同步
    if (!A.trips.length && A.ro) A.trips.push(normTrip({ name: '还没有分享的行程', startDate: U.today(), stops: [] }));
    if (!A.trips.length) {
      const s = normTrip(TP.sampleTrip());
      A.trips.push(s);
      curId = s.id;
    }
    A.trip = A.trips.find((t) => t.id === curId) || A.trips[0];
    A.render();
    if (A.trip.stops.some(E.located)) A.fitAll();
    saveNow();
    if (TP.Sync) TP.Sync.init(A);
    if (A.ro) A.viewRefresh();
  };

  /* ---------- 只读查看 ---------- */
  // 输入分享密码后进来；退出就回到这台设备自己的行程
  A.enterView = () => { location.reload(); };
  // 退出后马上问一次密码（输同步密码就回到你自己的完整版）
  A.exitView = () => { TP.Share.leave(); U.store.set('tp.sync.skip', false); location.reload(); };
  let viewT = null;
  A.viewRefresh = async () => {
    clearTimeout(viewT);
    viewT = setTimeout(A.viewRefresh, 5 * 60000);
    if (document.visibilityState === 'hidden') return;
    let r = null;
    try { r = await TP.Share.refresh(); } catch (e) { return; } // 没网：用存着的
    if (r === 'locked') { UI.toast('分享密码换了，重新输入一下'); TP.Share.leave(); setTimeout(() => location.reload(), 1500); return; }
    if (!Array.isArray(r)) return;
    const curId = A.trip && A.trip.id;
    A.trips = r.length ? r.map(normTrip) : [normTrip({ name: '还没有分享的行程', startDate: U.today(), stops: [] })];
    A.trip = A.trips.find((t) => t.id === curId) || A.trips[0];
    A.render();
  };
  document.addEventListener('visibilitychange', () => { if (A.ro && document.visibilityState === 'visible') A.viewRefresh(); });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})(window.TP);
