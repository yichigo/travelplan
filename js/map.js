/* 地图：底图切换、站点标记、路线、弹窗、附近的点、方案对比 */
window.TP = window.TP || {};
(function (TP) {
  const U = TP.U;
  const E = TP.Engine;
  const M = (TP.MapView = {});
  const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services/';
  let map, H, bases = {}, labels, routeL, markL, poiL, cmpL, tempL, cur = 'street', showLabels = true;
  let lastPopupClose = 0;
  const markers = new Map();
  const legLines = new Map();
  let hovId = null, hovLeg = null, hovDay = null;
  const legDay = new Map(), markDay = new Map(), legNt = new Map();

  M.init = (el, handlers) => {
    H = handlers;
    map = L.map(el, { zoomControl: false, worldCopyJump: true, preferCanvas: false }).setView([45, -110], 4);
    L.control.zoom({ position: 'topright' }).addTo(map);
    const t = (path, attr, extra) => L.tileLayer(ESRI + path + '/MapServer/tile/{z}/{y}/{x}', Object.assign({ maxZoom: 19, attribution: attr, crossOrigin: true }, extra || {}));
    bases.street = t('World_Street_Map', 'Tiles © Esri', { maxNativeZoom: 17 });
    bases.sat = t('World_Imagery', 'Imagery © Esri, Maxar, Earthstar Geographics', { maxNativeZoom: 18 });
    bases.topo = t('World_Topo_Map', 'Tiles © Esri', { maxNativeZoom: 17 });
    labels = L.layerGroup([t('Reference/World_Transportation', '', { opacity: 0.75, maxNativeZoom: 17 }), t('Reference/World_Boundaries_and_Places', '', { maxNativeZoom: 17 })]);
    map.attributionControl.setPrefix(false);
    map.attributionControl.addAttribution('路线 OSRM · 数据 © OpenStreetMap');
    cmpL = L.layerGroup().addTo(map);
    routeL = L.layerGroup().addTo(map);
    poiL = L.layerGroup().addTo(map);
    markL = L.layerGroup().addTo(map);
    tempL = L.layerGroup().addTo(map);
    M.setBase(U.store.get('tp.base', 'street'), U.store.get('tp.labels', true));
    map.on('popupclose', () => { lastPopupClose = Date.now(); });
    map.on('click', (e) => {
      if (Date.now() - lastPopupClose < 350) return;
      H.onMapClick(e.latlng);
    });
    return map;
  };

  M.map = () => map;

  M.setBase = (name, lbl) => {
    if (!bases[name]) name = 'street';
    Object.values(bases).forEach((b) => map.removeLayer(b));
    map.removeLayer(labels);
    bases[name].addTo(map).bringToBack();
    cur = name;
    if (lbl != null) showLabels = lbl;
    if (name === 'sat' && showLabels) labels.addTo(map);
    U.store.set('tp.base', name);
    U.store.set('tp.labels', showLabels);
    return { base: cur, labels: showLabels };
  };
  M.base = () => ({ base: cur, labels: showLabels });

  // 编号宽度会变（1-1、10-12）：外层零大小，里面的标记用 translate 居中到坐标上
  const icon = (cls, c, txt, size) => L.divIcon({ className: 'mkw', html: `<div class="${cls}" style="--c:${c}">${U.esc(txt)}</div>`, iconSize: [0, 0], iconAnchor: [0, 0] });

  M.render = (plan, sel, colorOf) => {
    routeL.clearLayers();
    markL.clearLayers();
    markers.clear();
    legLines.clear();
    legDay.clear();
    legNt.clear();
    markDay.clear();
    const units = plan.settings.units;
    // 先画灰线（去交通、吃饭、住宿的），再画彩色线（去景点的），彩色的压在上面
    for (const pass of [false, true]) for (const d of plan.days) {
      const c = colorOf(d.i);
      for (const it of d.items) {
        if (!it.leg || !it.leg.geom || it.leg.geom.length < 2 || !!it.scenicLeg !== pass) continue;
        const st = it.leg.state;
        // 和插件版一样：手动的长虚线；估算、算路中、Google 只给了时间（线是示意）的点线
        const dash = st === 'manual' ? '10 9' : st === 'est' || st === 'pending' || it.leg.detour ? '2 9' : null;
        const cs = L.polyline(it.leg.geom, { color: '#fff', weight: 5.5, opacity: 0.7, interactive: false }).addTo(routeL);
        const pl = L.polyline(it.leg.geom, { color: it.scenicLeg ? c : '#48484a', weight: 3, opacity: 0.95, dashArray: dash }).addTo(routeL);
        pl.bindTooltip(`${U.fmtDur(it.leg.min)} · ${U.fmtDist(it.leg.km, units)}${st === 'pending' ? ' · 算路中' : st === 'est' ? ' · 估算' : st === 'manual' ? (it.leg.g ? ' · Google 步行' : ' · 手动') : st === 'google' ? ' · Google' + (it.leg.detour ? '（线是示意）' : '') : ''}`, { sticky: true });
        pl.on('click', (e) => { L.DomEvent.stop(e); H.onLegClick(it.s.id, e); });
        legLines.set(it.s.id, pl);
        pl._case = cs;
        legDay.set(it.s.id, d.i);
        legNt.set(it.s.id, !it.scenicLeg);
      }
    }
    for (const d of plan.days) {
      const c = colorOf(d.i);
      for (const it of d.items) {
        const s = it.s, on = s.id === sel;
        const m = L.marker([s.lat, s.lng], {
          icon: icon('mk' + (s.type === 'lodging' ? ' sq' : '') + (E.scenic(s.type) ? '' : ' nt') + (on ? ' sel' : ''), c, it.lbl, 28),
          draggable: !(TP.App && TP.App.ro), keyboard: false, riseOnHover: true, zIndexOffset: on ? 2000 : it.n,
        });
        const tm = s.type === 'lodging' ? U.fmtT(it.start, d.i) + ' 入住' : U.fmtT(it.start, d.i) + '–' + U.fmtT(it.end, d.i);
        m.bindTooltip(`${it.origin ? '起点 · ' : it.lbl + ' '}${U.esc(s.name)}<br><span style="font-weight:400">第${d.i + 1}天 ${tm}</span>`, { direction: 'top', offset: [0, -12] });
        m.on('click', (e) => H.onMarkerClick(s.id, e));
        m.on('dragend', () => H.onMarkerDrag(s.id, m.getLatLng()));
        m.addTo(markL);
        m._baseZ = on ? 2000 : it.n;
        markers.set(s.id, m);
        markDay.set(s.id, d.i);
      }
    }
    for (const s of plan.skipped) {
      if (!E.located(s)) continue;
      const m = L.marker([s.lat, s.lng], { icon: icon('mk sk' + (s.id === sel ? ' sel' : ''), '#999', '备', 20), draggable: !(TP.App && TP.App.ro), keyboard: false, zIndexOffset: -500 });
      m.bindTooltip('备选：' + U.esc(s.name), { direction: 'top', offset: [0, -12] });
      m.on('click', (e) => H.onMarkerClick(s.id, e));
      m.on('dragend', () => H.onMarkerDrag(s.id, m.getLatLng()));
      m.addTo(markL);
      m._baseZ = -500;
      markers.set(s.id, m);
    }
    if (hovId) M.hover(hovId, true);
    if (hovLeg) M.hoverLeg(hovLeg, true);
    if (hovDay != null) M.hoverDay(hovDay);
  };

  // 醒目的线：加粗，白边也加宽变实
  const hiLeg = (pl, on, dim) => {
    pl.setStyle({ weight: on ? 4.5 : 3, opacity: dim ? 0.3 : 0.95 });
    if (pl._case) pl._case.setStyle({ weight: on ? 9 : 5.5, opacity: on ? 1 : dim ? 0.15 : 0.7 });
  };
  // 悬停某一天：这天的路线加粗，其他天变淡（不变灰：灰色已经表示「去的不是景点」）；地图不动
  M.hoverDay = (d) => {
    hovDay = d;
    for (const [id, pl] of legLines) {
      const mine = legDay.get(id) === d;
      hiLeg(pl, mine || id === hovLeg, d != null && !mine && id !== hovLeg); // 这天和悬停单个行程项一样：加粗带白边
    }
    // 叠放：灰线在下、彩色线在上；同一类里悬停的这天在上面
    for (const nt of [true, false]) for (const mine of [false, true]) for (const [id, pl] of legLines) if (legNt.get(id) === nt && (legDay.get(id) === d) === mine) { pl._case.bringToFront(); pl.bringToFront(); }
    for (const [id, m] of markers) {
      const el = m.getElement(), dm = d != null && markDay.get(id) === d;
      if (el && el.firstElementChild) el.firstElementChild.classList.toggle('hov', dm || id === hovId);
      if (el) el.style.opacity = d != null && !dm && id !== hovId ? '0.35' : '';
      m.setZIndexOffset(dm || id === hovId ? 5000 : m._baseZ || 0);
    }
  };

  // 列表悬停：让标记变醒目，地图不动
  M.hover = (id, on) => {
    if (!on && hovId && hovId !== id) return;
    const m = markers.get(id);
    hovId = on ? id : null;
    if (!m) return;
    const el = m.getElement();
    if (el && el.firstElementChild) el.firstElementChild.classList.toggle('hov', on);
    m.setZIndexOffset(on ? 5000 : m._baseZ || 0);
    if (on) m.openTooltip(); else m.closeTooltip();
  };
  M.hoverLeg = (id, on) => {
    const pl = legLines.get(id);
    hovLeg = on ? id : null;
    if (!pl) return;
    hiLeg(pl, on);
    if (on) { pl._case.bringToFront(); pl.bringToFront(); }
  };

  // 手机上列表盖住了地图下面一截、搜索框盖住上面一截：居中、全览都按露出来的那块算
  M.inset = { top: 0, bottom: 0 };
  const adj = (ll, z) => {
    ll = L.latLng(ll);
    const dy = (M.inset.bottom - M.inset.top) / 2;
    if (!dy) return ll;
    z = z == null ? map.getZoom() : z;
    return map.unproject(map.project(ll, z).add([0, dy]), z);
  };
  const inView = (ll) => {
    const p = map.latLngToContainerPoint(ll), sz = map.getSize();
    return p.x > sz.x * 0.1 && p.x < sz.x * 0.9 && p.y > M.inset.top + sz.y * 0.05 && p.y < sz.y - M.inset.bottom - sz.y * 0.05;
  };

  // 单击：醒目 + 居中，保持缩放级别
  M.centerStop = (id) => {
    const m = markers.get(id);
    if (!m) return;
    map.panTo(adj(m.getLatLng()), { animate: true, duration: 0.4 });
  };

  M.setCompare = (plan) => {
    cmpL.clearLayers();
    if (!plan) return;
    for (const it of plan.items) {
      if (it.leg && it.leg.geom) L.polyline(it.leg.geom, { color: '#6b6b6b', weight: 4, opacity: 0.7, dashArray: '6 6', interactive: false }).addTo(cmpL);
      L.marker([it.s.lat, it.s.lng], { icon: icon('mk cmp', '#777', '', 14), interactive: true, keyboard: false })
        .bindTooltip('对比方案：' + it.lbl + ' ' + U.esc(it.s.name))
        .addTo(cmpL);
    }
  };

  M.focusStop = (id, zoom) => {
    const m = markers.get(id);
    if (!m) return;
    const ll = m.getLatLng();
    if (zoom) { const z = Math.max(map.getZoom(), zoom); map.setView(adj(ll, z), z); }
    else if (!inView(ll)) map.panTo(adj(ll));
    m.openTooltip();
  };

  M.fit = (pts, maxZoom) => {
    if (!pts.length) return;
    if (pts.length === 1) { const z = Math.max(map.getZoom(), 12); map.setView(adj(pts[0], z), z); return; }
    map.fitBounds(L.latLngBounds(pts), { paddingTopLeft: [40, 40 + M.inset.top], paddingBottomRight: [40, 40 + M.inset.bottom], maxZoom: maxZoom || 14 });
  };

  M.bounds = () => {
    const b = map.getBounds();
    return { s: b.getSouth(), w: b.getWest(), n: b.getNorth(), e: b.getEast() };
  };
  M.center = () => map.getCenter();
  M.zoom = () => map.getZoom();

  // 弹窗：标题、地址、一排按钮、几个链接
  M.popup = (ll, o) => {
    const el = document.createElement('div');
    el.className = 'pop';
    const draw = () => {
      el.innerHTML = `<b>${U.esc(o.title)}</b><div class="a">${U.esc(o.addr || '')}</div><div class="row"></div>` +
        (o.links || []).map((l) => `<div style="margin-top:6px"><a href="${U.esc(l.href)}" target="_blank" rel="noopener">${U.esc(l.t)}</a></div>`).join('');
      const row = el.querySelector('.row');
      for (const b of o.buttons || []) {
        const btn = document.createElement('button');
        btn.textContent = b.t;
        if (b.pri) btn.className = 'pri';
        btn.onclick = () => { map.closePopup(); b.fn(); };
        row.appendChild(btn);
      }
    };
    draw();
    const p = L.popup({ maxWidth: 300, autoPanPadding: [30, 80] }).setLatLng(ll).setContent(el).openOn(map);
    return { update(n) { Object.assign(o, n); draw(); p.update(); }, close() { map.closePopup(p); } };
  };

  M.showTemp = (ll) => {
    tempL.clearLayers();
    if (ll) L.circleMarker(ll, { radius: 9, color: '#d6127e', weight: 3, fillColor: '#fff', fillOpacity: 1, interactive: false }).addTo(tempL);
  };

  M.flyTo = (ll, z) => { z = z || Math.max(map.getZoom(), 13); map.flyTo(adj(ll, z), z, { duration: 0.6 }); };

  M.setPois = (list, letter, onClick) => {
    poiL.clearLayers();
    for (const p of list || []) {
      const m = L.marker([p.lat, p.lng], { icon: icon('mk poi', '#13242e', letter, 22), keyboard: false });
      m.bindTooltip(U.esc(p.name), { direction: 'top', offset: [0, -11] });
      m.on('click', () => onClick(p));
      m.addTo(poiL);
    }
  };
})(window.TP);
