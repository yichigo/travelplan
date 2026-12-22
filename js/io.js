/* 导入导出：JSON / GPX / KML(KMZ) / CSV */
window.TP = window.TP || {};
(function (TP) {
  const U = TP.U, E = TP.Engine;
  const IO = (TP.IO = {});
  const x = (s) => U.esc(s);
  const TYPE_BY_NAME = Object.fromEntries(Object.entries(E.TYPES).map(([k, v]) => [v.n, k]));
  const safeName = (s) => String(s || 'trip').replace(/[^\p{L}\p{N} ._-]+/gu, ' ').trim().replace(/\s+/g, ' ') || 'trip';

  const timeLine = (it, d) => {
    if (!it) return '';
    const a = U.fmtT(it.start, d.i), b = it.s.type === 'lodging' ? '入住' : U.fmtT(it.end, d.i);
    return `第${d.i + 1}天 ${U.fmtDate(d.date)} ${a}${b ? '–' + b : ''}`;
  };

  /* ---------- 导出 ---------- */
  IO.json = (trip) => JSON.stringify({ app: 'TravelPlan', v: 1, trip }, null, 1);

  IO.gpx = (trip, plan) => {
    const out = ['<?xml version="1.0" encoding="UTF-8"?>', '<gpx version="1.1" creator="TravelPlan" xmlns="http://www.topografix.com/GPX/1/1">', `<metadata><name>${x(trip.name)}</name></metadata>`];
    for (const d of plan.days)
      for (const it of d.items)
        out.push(`<wpt lat="${it.s.lat}" lon="${it.s.lng}"><name>${x(it.lbl + ' ' + it.s.name)}</name><desc>${x([timeLine(it, d), it.s.notes].filter(Boolean).join('\n'))}</desc><type>${x(E.TYPES[it.s.type].n)}</type></wpt>`);
    for (const s of plan.skipped.filter(E.located)) out.push(`<wpt lat="${s.lat}" lon="${s.lng}"><name>${x(s.name)}</name><desc>${x(s.notes)}</desc><type>备选</type></wpt>`);
    for (const d of plan.days) {
      const segs = d.items.filter((it) => it.leg && it.leg.geom && it.leg.geom.length > 1);
      if (!segs.length) continue;
      out.push(`<trk><name>${x('第' + (d.i + 1) + '天 ' + U.fmtDate(d.date))}</name>`);
      for (const it of segs) out.push('<trkseg>' + it.leg.geom.map((p) => `<trkpt lat="${p[0]}" lon="${p[1]}"/>`).join('') + '</trkseg>');
      out.push('</trk>');
    }
    out.push('</gpx>');
    return out.join('\n');
  };

  const kmlColor = (hex) => {
    const h = hex.replace('#', '');
    return 'ff' + h.slice(4, 6) + h.slice(2, 4) + h.slice(0, 2);
  };
  IO.kml = (trip, plan, colorOf) => {
    const out = ['<?xml version="1.0" encoding="UTF-8"?>', '<kml xmlns="http://www.opengis.net/kml/2.2"><Document>', `<name>${x(trip.name)}</name>`];
    plan.days.forEach((d) => {
      const c = kmlColor(colorOf(d.i));
      out.push(`<Style id="d${d.i}"><IconStyle><color>${c}</color></IconStyle><LineStyle><color>${c}</color><width>4</width></LineStyle></Style>`);
    });
    for (const d of plan.days) {
      if (!d.items.length) continue;
      out.push(`<Folder><name>${x('第' + (d.i + 1) + '天 ' + U.fmtDate(d.date))}</name>`);
      for (const it of d.items)
        out.push(`<Placemark><name>${x(it.lbl + ' ' + it.s.name)}</name><description>${x([timeLine(it, d), it.s.notes, it.s.link].filter(Boolean).join('\n'))}</description><styleUrl>#d${d.i}</styleUrl><Point><coordinates>${it.s.lng},${it.s.lat},0</coordinates></Point></Placemark>`);
      const pts = [];
      for (const it of d.items) if (it.leg && it.leg.geom) pts.push(...it.leg.geom);
      if (pts.length > 1) out.push(`<Placemark><name>${x('路线 第' + (d.i + 1) + '天')}</name><styleUrl>#d${d.i}</styleUrl><LineString><tessellate>1</tessellate><coordinates>${pts.map((p) => p[1] + ',' + p[0] + ',0').join(' ')}</coordinates></LineString></Placemark>`);
      out.push('</Folder>');
    }
    const sk = plan.skipped.filter(E.located);
    if (sk.length) {
      out.push('<Folder><name>备选</name>');
      for (const s of sk) out.push(`<Placemark><name>${x(s.name)}</name><description>${x(s.notes)}</description><Point><coordinates>${s.lng},${s.lat},0</coordinates></Point></Placemark>`);
      out.push('</Folder>');
    }
    out.push('</Document></kml>');
    return out.join('\n');
  };

  // 日程表的行（CSV / 复制到表格共用）
  IO.rows = (trip, plan) => {
    const units = plan.settings.units;
    const head = ['天', '日期', '到达', '离开', '地点', '类型', '停留', '车程', '距离(' + units + ')', '费用', '备注', '链接', '纬度', '经度'];
    const rows = [head];
    for (const d of plan.days) {
      if (!d.items.length && d.stay) rows.push(['Day' + (d.i + 1), U.fmtDate(d.date), '', '', '续住 ' + d.stay.s.name, '', '', '', '', '', '', '', '', '']);
      for (const it of d.items) {
        const s = it.s, lodging = s.type === 'lodging';
        rows.push([
          'Day' + (d.i + 1), U.fmtDate(d.date), U.fmtT(it.start, d.i), lodging ? (it.depart != null ? '住' + it.nights + '晚' : '') : U.fmtT(it.end, d.i) + (it.autoNight ? ' 过夜' : ''),
          s.name, E.TYPES[s.type].n, lodging ? '' : U.fmtHMM(s.dur), it.leg ? U.fmtHMM(it.leg.min) : '',
          it.leg ? U.toUnits(it.leg.km, units).toFixed(1) : '', s.cost || '', s.notes || '', s.link || '', s.lat, s.lng,
        ]);
      }
    }
    for (const s of plan.skipped) rows.push(['备选', '', '', '', s.name, E.TYPES[s.type].n, U.fmtHMM(s.dur), '', '', s.cost || '', s.notes || '', s.link || '', s.lat ?? '', s.lng ?? '']);
    return rows;
  };
  const csvCell = (v) => { v = String(v ?? ''); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
  IO.csv = (trip, plan) => '﻿' + IO.rows(trip, plan).map((r) => r.map(csvCell).join(',')).join('\r\n');
  IO.tsv = (trip, plan) => IO.rows(trip, plan).map((r) => r.map((v) => String(v ?? '').replace(/[\t\r\n]+/g, ' ')).join('\t')).join('\n');

  IO.fileName = (trip, ext) => safeName(trip.name) + '.' + ext;

  /* ---------- 导入 ---------- */
  IO.parseCSV = (text) => {
    text = text.replace(/^﻿/, '');
    const delim = (text.split('\n')[0].match(/\t/g) || []).length > (text.split('\n')[0].match(/,/g) || []).length ? '\t' : ',';
    const rows = []; let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
        else cell += c;
      } else if (c === '"') q = true;
      else if (c === delim) { row.push(cell); cell = ''; }
      else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
      else if (c !== '\r') cell += c;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return rows;
  };

  const LODGE_RE = /hotel|lodge|inn\b|motel|suites|hostel|cabin|resort|b&b|airbnb|酒店|旅馆|民宿|宾馆/i;
  const AIR_RE = /airport|机场|\([A-Z]{3}\)/i;

  IO.fromCSV = (text) => {
    const rows = IO.parseCSV(text).filter((r) => r.some((c) => c.trim()));
    // 找表头：包含“地点/location/name”的第一行
    const hi = rows.findIndex((r) => r.some((c) => /^(location|地点|名称|name|place|stop|地名)$/i.test(c.trim())));
    if (hi < 0) throw new Error('CSV 里没找到“地点 / Location / Name”这一列');
    const H = rows[hi].map((c) => c.trim().toLowerCase());
    const col = (re) => H.findIndex((h) => re.test(h));
    const C = {
      name: col(/^(location|地点|名称|name|place|stop|地名)$/i), notes: col(/^(plan|计划|备注|notes?|description|desc)$/i),
      ref: col(/reference|info|链接|link|url/i), dur: col(/^(stay|停留|duration|时长)$/i), cost: col(/^(cost|费用|价格|price)$/i),
      lat: col(/^(lat|latitude|纬度)$/i), lng: col(/^(lng|lon|long|longitude|经度)$/i), type: col(/^(type|类型|category)$/i),
      road: col(/^(road time|车程|drive)$/i), diff: col(/^(diff|time diff|时差)$/i),
    };
    const get = (r, k) => (C[k] >= 0 ? String(r[C[k]] ?? '').trim() : '');
    const stops = [];
    let prevRoad = null, prevAir = false;
    for (const r of rows.slice(hi + 1)) {
      const name = get(r, 'name').split('\n')[0].trim();
      if (!name) continue;
      const plan = get(r, 'notes'), ref = get(r, 'ref');
      const last = stops[stops.length - 1];
      const road = U.parseHM(get(r, 'road')), diff = U.parseHM(get(r, 'diff').replace('-', ''));
      const diffSigned = diff != null && /^-/.test(get(r, 'diff')) ? -diff : diff;
      const air = AIR_RE.test(name);
      // 同一个地方连续两行（入住/退房、起飞/降落前后）合并
      if (last && last.name.toLowerCase() === name.toLowerCase()) {
        if (plan && !/^check\s*out/i.test(plan)) last.notes = [last.notes, plan].filter(Boolean).join('\n');
        prevRoad = road; prevAir = air; // 时差现在按每一站的当地时间自动算，不再加进航班时间
        continue;
      }
      const lat = parseFloat(get(r, 'lat')), lng = parseFloat(get(r, 'lng'));
      let type = TYPE_BY_NAME[get(r, 'type')] || (E.TYPES[get(r, 'type')] ? get(r, 'type') : '');
      if (!type) {
        if (/check\s*in|入住|住\s*\d\s*晚/i.test(plan) || (LODGE_RE.test(name) && !/check\s*out/i.test(plan) && !/restaurant|bar\b/i.test(plan))) type = 'lodging';
        else if (air) type = 'transport';
        else if (/trail|hike|徒步/i.test(name + ' ' + r.join(' '))) type = 'hike';
        else if (/viewpoint|overlook|turnout|pullover|wayside|观景/i.test(name)) type = 'view';
        else if (/gas|fuel|加油|chevron|shell|tesoro|exxon|holiday station/i.test(name)) type = 'fuel';
        else if (/walmart|costco|safeway|fred meyer|carrs|supermarket|market|超市|采购/i.test(name + ' ' + plan)) type = 'shop';
        else if (/restaurant|cafe|pizza|taco|grill|餐厅|吃饭/i.test(name)) type = 'food';
        else type = 'sight';
      }
      const isUrl = /^https?:\/\//i.test(ref);
      const notes = [plan, isUrl ? '' : ref].filter(Boolean).join('\n');
      const link = isUrl ? ref.split(/\s/)[0] : (notes.match(/https?:\/\/\S+/) || [''])[0];
      const s = E.newStop({
        name, notes, type,
        link: U.isGmaps(link) ? '' : link, gmaps: U.isGmaps(link) ? link : '',
        lat: isFinite(lat) ? lat : null, lng: isFinite(lng) ? lng : null,
        dur: U.parseHM(get(r, 'dur')) ?? (type === 'lodging' ? 0 : 60),
        cost: parseFloat(get(r, 'cost').replace(/[$,¥￥]/g, '')) || 0,
        skip: r.some((c) => /^(备选|backup|plan\s*b)$/i.test(String(c).trim())) || /备选/.test(r.slice(0, 3).join(' ')),
      });
      if (air && prevAir && prevRoad != null) s.leg = { mode: 'manual', min: Math.max(0, prevRoad), km: null }; // 航班
      stops.push(s);
      prevRoad = road; prevAir = air; // 时差现在按每一站的当地时间自动算，不再加进航班时间
    }
    return stops;
  };

  const xmlText = (el, tag) => { const n = el.getElementsByTagName(tag)[0]; return n ? n.textContent.trim() : ''; };
  const stripHtml = (s) => { const d = document.createElement('div'); d.innerHTML = s.replace(/<br\s*\/?>/gi, '\n'); return d.textContent.trim(); };

  IO.fromGPX = (text) => {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    const pts = [...doc.getElementsByTagName('wpt'), ...doc.getElementsByTagName('rtept')];
    return pts.map((p) => {
      const t = xmlText(p, 'type');
      return E.newStop({
        name: xmlText(p, 'name').replace(/^\d+\.\s*/, '') || '航点', lat: +p.getAttribute('lat'), lng: +p.getAttribute('lon'),
        notes: xmlText(p, 'desc') || xmlText(p, 'cmt'), type: TYPE_BY_NAME[t] || 'sight', skip: t === '备选',
      });
    });
  };

  IO.fromKML = (text) => {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    const out = [];
    for (const pm of doc.getElementsByTagName('Placemark')) {
      const pt = pm.getElementsByTagName('Point')[0];
      if (!pt) continue;
      const [lng, lat] = xmlText(pt, 'coordinates').split(',').map(Number);
      if (!isFinite(lat) || !isFinite(lng)) continue;
      const folder = pm.parentNode && pm.parentNode.nodeName === 'Folder' ? xmlText(pm.parentNode, 'name') : '';
      const name = (pm.getElementsByTagName('name')[0] || {}).textContent || '地点';
      out.push(E.newStop({ name: name.trim().replace(/^\d+\.\s*/, ''), lat, lng, notes: stripHtml(xmlText(pm, 'description')), skip: folder === '备选' }));
    }
    return out;
  };

  // KMZ 是 zip：读中央目录，解出第一个 .kml
  IO.unzipKml = async (buf) => {
    const dv = new DataView(buf);
    let e = buf.byteLength - 22;
    while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
    if (e < 0) throw new Error('KMZ 文件坏了');
    const count = dv.getUint16(e + 10, true);
    let p = dv.getUint32(e + 16, true);
    for (let i = 0; i < count; i++) {
      const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
      const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
      const off = dv.getUint32(p + 42, true);
      const name = new TextDecoder().decode(new Uint8Array(buf, p + 46, nlen));
      if (/\.kml$/i.test(name)) {
        const start = off + 30 + dv.getUint16(off + 26, true) + dv.getUint16(off + 28, true);
        const data = new Uint8Array(buf, start, csize);
        if (method === 0) return new TextDecoder().decode(data);
        const ds = new DecompressionStream('deflate-raw');
        return await new Response(new Blob([data]).stream().pipeThrough(ds)).text();
      }
      p += 46 + nlen + xlen + clen;
    }
    throw new Error('KMZ 里没有 KML');
  };

  // 返回 { trip } 或 { stops }
  IO.readFile = async (file) => {
    const name = file.name.toLowerCase();
    if (name.endsWith('.kmz')) return { stops: IO.fromKML(await IO.unzipKml(await file.arrayBuffer())) };
    const text = await file.text();
    if (name.endsWith('.json') || /^\s*\{/.test(text)) {
      const js = JSON.parse(text);
      const t = js.trip || js;
      if (!Array.isArray(t.stops)) throw new Error('不是 TravelPlan 的行程文件');
      return { trip: t };
    }
    if (name.endsWith('.gpx') || /<gpx[\s>]/.test(text)) return { stops: IO.fromGPX(text) };
    if (name.endsWith('.kml') || /<kml[\s>]/.test(text)) return { stops: IO.fromKML(text) };
    return { stops: IO.fromCSV(text) };
  };

  // 给没坐标的站点逐个搜（约 1 秒一个）
  IO.geocodeMissing = async (stops, onProgress, isCancelled) => {
    const todo = stops.filter((s) => !E.located(s));
    let bias = stops.find(E.located) || null, done = 0;
    for (const s of todo) {
      if (isCancelled && isCancelled()) break;
      onProgress && onProgress(done, todo.length, s.name);
      const ll = U.parseLatLng(s.link) || U.parseLatLng(s.notes);
      if (ll) Object.assign(s, ll);
      else {
        const qs = [s.name, s.name.replace(/\s*[-–(].*$/, '')].filter((q, i, a) => q && a.indexOf(q) === i);
        for (const q of qs) {
          try {
            const r = await TP.Geo.search(q, bias);
            if (r[0]) { Object.assign(s, { lat: r[0].lat, lng: r[0].lng, addr: r[0].addr }); break; }
          } catch (e) { /* 继续下一个 */ }
          await new Promise((r) => setTimeout(r, 1000));
        }
        await new Promise((r) => setTimeout(r, 600));
      }
      if (E.located(s)) bias = s;
      done++;
    }
    onProgress && onProgress(done, todo.length, '');
    return todo.filter((s) => !E.located(s));
  };
})(window.TP);
