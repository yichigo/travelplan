/* 外部服务：OSRM 算路（带缓存、限速、按链批量），Photon 搜地点，Overpass 找附近，SunCalc 日出日落 */
window.TP = window.TP || {};
(function (TP) {
  const U = TP.U;
  const CFG = (TP.CFG = {
    osrm: 'https://router.project-osrm.org/route/v1/driving/',
    photon: 'https://photon.komoot.io/',
    overpass: 'https://overpass-api.de/api/interpreter',
  });

  const timeoutFetch = (url, ms, signal) => {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms || 15000);
    if (signal) signal.addEventListener('abort', () => ctl.abort());
    return fetch(url, { signal: ctl.signal }).finally(() => clearTimeout(t));
  };

  /* ---------- 算路 ---------- */
  const R = (TP.Router = {});
  const CKEY = 'tp.legs.v1';
  const cache = new Map(Object.entries(U.store.get(CKEY, {})));
  const failed = new Set();
  const pending = new Set();
  const queue = [];
  let busy = false, lastAt = 0, listeners = [];

  const pk = (p) => p.lat.toFixed(5) + ',' + p.lng.toFixed(5);
  R.key = (a, b) => pk(a) + '>' + pk(b);
  R.get = (a, b) => cache.get(R.key(a, b)) || null;
  R.isPending = (a, b) => pending.has(R.key(a, b));
  R.isFailed = (a, b) => failed.has(R.key(a, b));
  R.onUpdate = (fn) => listeners.push(fn);
  R.busy = () => pending.size;

  const persist = U.debounce(() => {
    let entries = [...cache.entries()];
    if (entries.length > 3000) {
      entries.sort((x, y) => (y[1].t || 0) - (x[1].t || 0));
      entries = entries.slice(0, 2500);
      cache.clear();
      entries.forEach(([k, v]) => cache.set(k, v));
    }
    if (!U.store.set(CKEY, Object.fromEntries(entries))) {
      // 存不下就丢掉一半旧的
      entries.sort((x, y) => (y[1].t || 0) - (x[1].t || 0));
      U.store.set(CKEY, Object.fromEntries(entries.slice(0, Math.floor(entries.length / 2))));
    }
  }, 1200);

  // pairs: [{a,b}]，按顺序给；能连成串的合并成一次请求
  R.request = (pairs) => {
    const fresh = pairs.filter(({ a, b }) => {
      const k = R.key(a, b);
      return !cache.has(k) && !pending.has(k) && !failed.has(k) && R.key(a, a) !== k;
    });
    if (!fresh.length) return;
    let chain = null;
    for (const p of fresh) {
      pending.add(R.key(p.a, p.b));
      if (chain && pk(chain[chain.length - 1].b) === pk(p.a) && chain.length < 20) chain.push(p);
      else { chain = [p]; queue.push(chain); }
    }
    pump();
  };

  const emit = () => listeners.forEach((fn) => { try { fn(); } catch (e) { console.error(e); } });

  async function pump() {
    if (busy) return;
    busy = true;
    while (queue.length) {
      const chain = queue.shift();
      const gap = 1100 - (Date.now() - lastAt);
      if (gap > 0) await new Promise((r) => setTimeout(r, gap));
      lastAt = Date.now();
      const pts = [chain[0].a, ...chain.map((p) => p.b)];
      const url = CFG.osrm + pts.map((p) => p.lng.toFixed(6) + ',' + p.lat.toFixed(6)).join(';') + '?overview=false&steps=true&geometries=geojson';
      let ok = false;
      try {
        const res = await timeoutFetch(url, 20000);
        const js = await res.json();
        if (js.code === 'Ok' && js.routes && js.routes[0] && js.routes[0].legs.length === chain.length) {
          js.routes[0].legs.forEach((leg, i) => {
            let g = [];
            for (const stp of leg.steps || []) for (const c of stp.geometry.coordinates) g.push([+c[1].toFixed(5), +c[0].toFixed(5)]);
            g = U.simplify(g, 0.00015);
            const k = R.key(chain[i].a, chain[i].b);
            cache.set(k, { min: leg.duration / 60, km: leg.distance / 1000, g, t: Date.now() });
            pending.delete(k);
          });
          ok = true;
        }
      } catch (e) { /* 网络错误：下面统一处理 */ }
      if (!ok) {
        if (chain.length > 1) chain.forEach((p) => queue.push([p])); // 拆开单独再试
        else { const k = R.key(chain[0].a, chain[0].b); pending.delete(k); failed.add(k); }
      } else persist();
      emit();
    }
    busy = false;
  }

  R.retryFailed = () => { failed.clear(); };

  /* ---------- 搜地点 ---------- */
  const G = (TP.Geo = {});
  let searchCtl = null;
  const featureToPlace = (f) => {
    const p = f.properties || {};
    const c = f.geometry.coordinates;
    const name = p.name || [p.housenumber, p.street].filter(Boolean).join(' ') || p.city || p.state || '未命名地点';
    const addr = [p.street && p.name ? p.street : '', p.city || p.county || '', p.state || '', p.country || ''].filter(Boolean).join(', ');
    return { name, lat: c[1], lng: c[0], addr, kind: p.osm_value || p.type || '' };
  };
  G.search = async (q, bias) => {
    if (searchCtl) searchCtl.abort();
    searchCtl = new AbortController();
    let url = CFG.photon + 'api/?limit=8&q=' + encodeURIComponent(q);
    if (bias) url += '&lat=' + bias.lat.toFixed(4) + '&lon=' + bias.lng.toFixed(4) + '&location_bias_scale=0.3';
    const res = await timeoutFetch(url, 12000, searchCtl.signal);
    const js = await res.json();
    return (js.features || []).map(featureToPlace);
  };
  G.reverse = async (lat, lng) => {
    try {
      const res = await timeoutFetch(CFG.photon + 'reverse?limit=1&lat=' + lat + '&lon=' + lng, 8000);
      const js = await res.json();
      if (js.features && js.features[0]) {
        const p = featureToPlace(js.features[0]);
        const far = U.hav({ lat, lng }, p) > 0.3;
        return { name: far ? (p.name + ' 附近') : p.name, addr: p.addr };
      }
    } catch (e) { /* 没网就用坐标 */ }
    return { name: lat.toFixed(4) + ', ' + lng.toFixed(4), addr: '' };
  };

  /* ---------- 附近 ---------- */
  G.CATS = {
    lodging: { n: '住宿', type: 'lodging', q: '["tourism"~"^(hotel|motel|guest_house|hostel|chalet|alpine_hut|apartment)$"]' },
    camp: { n: '露营', type: 'lodging', q: '["tourism"~"^(camp_site|caravan_site)$"]' },
    fuel: { n: '加油', type: 'fuel', q: '["amenity"="fuel"]' },
    food: { n: '餐饮', type: 'food', q: '["amenity"~"^(restaurant|cafe|fast_food)$"]' },
    view: { n: '观景', type: 'view', q: '["tourism"~"^(viewpoint|attraction)$"]' },
    trail: { n: '步道', type: 'hike', q: '["highway"="trailhead"]' },
  };
  G.nearby = async (cat, b) => {
    const c = G.CATS[cat];
    const bbox = [b.s, b.w, b.n, b.e].map((x) => x.toFixed(4)).join(',');
    const q = `[out:json][timeout:20];nwr${c.q}(${bbox});out center 120;`;
    const res = await timeoutFetch(CFG.overpass + '?data=' + encodeURIComponent(q), 25000);
    if (!res.ok) throw new Error('overpass ' + res.status);
    const js = await res.json();
    return (js.elements || [])
      .map((el) => {
        const t = el.tags || {};
        const lat = el.lat ?? (el.center && el.center.lat), lng = el.lon ?? (el.center && el.center.lon);
        if (lat == null) return null;
        return {
          name: t.name || t.brand || c.n, lat, lng, type: c.type,
          addr: [t['addr:street'], t['addr:city']].filter(Boolean).join(', '),
          link: t.website || t['contact:website'] || '', phone: t.phone || t['contact:phone'] || '',
        };
      })
      .filter(Boolean);
  };

  /* ---------- 日出日落 ---------- */
  TP.Sun = {
    times(startDate, dayIndex, lat, lng, tz) {
      if (!window.SunCalc) return null;
      const d = U.dateOf(startDate, dayIndex);
      const noon = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), 12) - (lng / 15) * 3600e3);
      const t = SunCalc.getTimes(noon, lat, lng);
      const ok = (x) => x instanceof Date && !isNaN(x);
      // 方位角：SunCalc 从正南起算、向西为正，换成从正北顺时针的罗盘角度
      const az = (x) => (ok(x) ? Math.round(((SunCalc.getPosition(x, lat, lng).azimuth * 180) / Math.PI + 180 + 360) % 360) : null);
      // 当晚月相：取当地大约晚上 10 点
      const night = new Date(noon.getTime() + 10 * 3600e3);
      const mi = SunCalc.getMoonIllumination(night);
      return {
        rise: ok(t.sunrise) ? U.tzMinutes(t.sunrise, tz) : null, set: ok(t.sunset) ? U.tzMinutes(t.sunset, tz) : null,
        riseAz: az(t.sunrise), setAz: az(t.sunset),
        moon: { phase: mi.phase, frac: mi.fraction, lunar: TP.Sun.lunar(d) },
      };
    },
    // 农历日期（用浏览器自带的中国农历）；不支持时按月龄估
    lunar(d) {
      const N = ['初一', '初二', '初三', '初四', '初五', '初六', '初七', '初八', '初九', '初十', '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十', '廿一', '廿二', '廿三', '廿四', '廿五', '廿六', '廿七', '廿八', '廿九', '三十'];
      try {
        const p = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', { timeZone: 'UTC', month: 'long', day: 'numeric' }).formatToParts(new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), 12)));
        const m = p.find((x) => x.type === 'month'), day = p.find((x) => x.type === 'day');
        if (m && day && N[+day.value - 1]) return '农历' + m.value + N[+day.value - 1];
      } catch (e) { /* 没有农历支持 */ }
      if (!window.SunCalc) return '';
      const age = SunCalc.getMoonIllumination(new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), 12))).phase * 29.53;
      return '农历约' + N[Math.min(29, Math.floor(age))];
    },
  };
})(window.TP);
