/* 通用小工具：时间、距离、日期、时区、下载、复制 */
window.TP = window.TP || {};
(function (TP) {
  const U = (TP.U = {});
  const pad = (n) => String(n).padStart(2, '0');
  U.pad = pad;
  U.KM_PER_MI = 1.609344;

  U.uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-3);

  U.esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  U.clone = (o) => JSON.parse(JSON.stringify(o));

  // 两点间大圆距离（公里）
  U.hav = (a, b) => {
    const R = 6371, r = Math.PI / 180;
    const dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
    const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(x)));
  };

  // 分钟 → "1h 34m" / "45m"
  U.fmtDur = (min) => {
    if (min == null || !isFinite(min)) return '–';
    min = Math.round(min);
    const h = Math.floor(min / 60), m = min % 60;
    if (!h) return m + 'm';
    return m ? `${h}h ${pad(m)}m` : `${h}h`;
  };

  // 停留时长输入框用 "1:30"
  U.fmtHMM = (min) => {
    min = Math.round(min || 0);
    return Math.floor(min / 60) + ':' + pad(min % 60);
  };

  // 绝对分钟 → "HH:MM"，跨过午夜显示 +1
  U.fmtT = (abs, day) => {
    if (abs == null) return '';
    abs = Math.round(abs);
    const d = Math.floor(abs / 1440), m = ((abs % 1440) + 1440) % 1440;
    const s = pad(Math.floor(m / 60)) + ':' + pad(m % 60);
    return day != null && d > day ? s + '⁺' + (d - day) : s;
  };
  U.fmtTod = (m) => {
    if (m == null) return '';
    m = ((Math.round(m) % 1440) + 1440) % 1440;
    return pad(Math.floor(m / 60)) + ':' + pad(m % 60);
  };

  // 解析 "8:30" "830" "1h30" "90m" "1.5h" "2h" → 分钟；空 → null
  U.parseHM = (s) => {
    s = String(s ?? '').trim().toLowerCase().replace('：', ':');
    if (!s) return null;
    let m;
    if ((m = s.match(/^(\d{1,3}):(\d{1,2})$/))) return +m[1] * 60 + +m[2];
    if ((m = s.match(/^(\d+(?:\.\d+)?)\s*h(?:\s*(\d+)\s*m?)?$/))) return Math.round(+m[1] * 60 + +(m[2] || 0));
    if ((m = s.match(/^(\d+)\s*(m|min|分钟?)$/))) return +m[1];
    if ((m = s.match(/^(\d+(?:\.\d+)?)\s*(小时|hr|hrs|hours?)$/))) return Math.round(+m[1] * 60);
    if ((m = s.match(/^(\d{3,4})$/))) return Math.floor(+m[1] / 100) * 60 + (+m[1] % 100);
    if ((m = s.match(/^(\d{1,2})$/))) return +m[1] * 60;
    return null;
  };

  // 时长：光写数字时，停留 ≤12 当小时、更大当分钟；途中停留一律当分钟
  U.parseDur = (s, bareMinutes) => {
    s = String(s ?? '').trim();
    if (/^\d+$/.test(s)) { const n = +s; return bareMinutes || n > 12 ? n : n * 60; }
    return U.parseHM(s);
  };

  U.fmtDist = (km, units) => {
    if (km == null || !isFinite(km)) return '–';
    const v = units === 'km' ? km : km / U.KM_PER_MI;
    return (v < 10 ? v.toFixed(1) : Math.round(v).toLocaleString()) + (units === 'km' ? ' km' : ' mi');
  };
  U.toUnits = (km, units) => (units === 'km' ? km : km / U.KM_PER_MI);
  U.fromUnits = (v, units) => (units === 'km' ? v : v * U.KM_PER_MI);

  U.money = (n) => {
    if (!n) return '';
    const f = Math.abs(n % 1) > 0.001 ? 2 : 0;
    return '$' + (+n).toLocaleString('en-US', { minimumFractionDigits: f, maximumFractionDigits: f });
  };

  // 日期：只用本地日期分量，避免 "YYYY-MM-DD" 被当成 UTC
  U.parseYmd = (s) => {
    const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
  };
  U.ymd = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  U.today = () => U.ymd(new Date());
  U.dateOf = (start, i) => {
    const d = U.parseYmd(start) || new Date();
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + i);
  };
  U.dayDiff = (a, b) => {
    const x = U.parseYmd(a), y = U.parseYmd(b);
    if (!x || !y) return 0;
    return Math.round((Date.UTC(y.getFullYear(), y.getMonth(), y.getDate()) - Date.UTC(x.getFullYear(), x.getMonth(), x.getDate())) / 864e5);
  };
  const WD = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  U.fmtDate = (d) => `${d.getMonth() + 1}/${d.getDate()} ${WD[d.getDay()]}`;

  // 某时区某时刻的“当地时钟”分钟数
  U.tzMinutes = (date, tz) => {
    try {
      const p = new Intl.DateTimeFormat('en-US', { timeZone: tz || undefined, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date);
      const h = +p.find((x) => x.type === 'hour').value, m = +p.find((x) => x.type === 'minute').value;
      return (h % 24) * 60 + m;
    } catch (e) {
      return date.getHours() * 60 + date.getMinutes();
    }
  };

  // 某时区在某天比 UTC 快多少分钟（含夏令时）
  U.tzOffset = (tz, date) => {
    try {
      const p = new Intl.DateTimeFormat('en-US', { timeZone: tz || undefined, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date);
      const g = (t) => +p.find((x) => x.type === t).value;
      return Math.round((Date.UTC(g('year'), g('month') - 1, g('day'), g('hour') % 24, g('minute')) - date.getTime()) / 60000);
    } catch (e) {
      return -date.getTimezoneOffset();
    }
  };
  U.stopTz = (s, fallback) => s.tz || (s.lat != null && s.lng != null ? U.guessTz(s.lat, s.lng) : fallback);

  U.TZS = [
    ['America/Anchorage', '阿拉斯加'], ['Pacific/Honolulu', '夏威夷'], ['America/Los_Angeles', '美西 太平洋'],
    ['America/Denver', '美国 山地'], ['America/Phoenix', '亚利桑那'], ['America/Chicago', '美国 中部'],
    ['America/New_York', '美东'], ['America/Vancouver', '温哥华'], ['America/Edmonton', '加拿大 山地'],
    ['America/Toronto', '多伦多'], ['America/Halifax', '加拿大 大西洋'], ['Europe/London', '伦敦'],
    ['Europe/Paris', '中欧'], ['Atlantic/Reykjavik', '冰岛'], ['Europe/Athens', '东欧'],
    ['Asia/Shanghai', '中国'], ['Asia/Tokyo', '日本'], ['Asia/Seoul', '韩国'], ['Asia/Bangkok', '泰国'],
    ['Australia/Sydney', '澳洲东部'], ['Pacific/Auckland', '新西兰'], ['UTC', 'UTC'],
  ];
  // 按坐标粗猜时区（可在设置里改）
  U.guessTz = (lat, lng) => {
    if (lat > 51 && lng < -129.5) return 'America/Anchorage';
    if (lat < 23 && lat > 18 && lng < -154) return 'Pacific/Honolulu';
    if (lat > 24 && lat < 50 && lng > -125 && lng < -66) {
      if (lng < -114.5) return 'America/Los_Angeles';
      if (lng < -109 && lat < 37 && lng > -114.8) return 'America/Phoenix';
      if (lng < -102) return 'America/Denver';
      if (lng < -86.5) return 'America/Chicago';
      return 'America/New_York';
    }
    if (lat >= 49 && lng > -141 && lng < -52) {
      if (lng < -120) return 'America/Vancouver';
      if (lng < -102) return 'America/Edmonton';
      if (lng < -63) return 'America/Toronto';
      return 'America/Halifax';
    }
    if (lat > 63 && lat < 67 && lng > -25 && lng < -13) return 'Atlantic/Reykjavik';
    if (lat > 18 && lat < 54 && lng > 73 && lng < 135) return 'Asia/Shanghai';
    if (lat > 30 && lat < 46 && lng > 129 && lng < 146) return 'Asia/Tokyo';
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (e) { return 'UTC'; }
  };

  // 道格拉斯-普克 简化折线 [[lat,lng],...]
  U.simplify = (pts, tol) => {
    if (pts.length < 3) return pts;
    const keep = new Uint8Array(pts.length);
    keep[0] = keep[pts.length - 1] = 1;
    const stack = [[0, pts.length - 1]];
    const t2 = tol * tol;
    while (stack.length) {
      const [a, b] = stack.pop();
      const [ax, ay] = pts[a], [bx, by] = pts[b];
      const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
      let best = -1, bi = -1;
      for (let i = a + 1; i < b; i++) {
        const [px, py] = pts[i];
        let t = L ? ((px - ax) * dx + (py - ay) * dy) / L : 0;
        t = Math.max(0, Math.min(1, t));
        const qx = ax + t * dx - px, qy = ay + t * dy - py, d = qx * qx + qy * qy;
        if (d > best) { best = d; bi = i; }
      }
      if (best > t2) { keep[bi] = 1; stack.push([a, bi], [bi, b]); }
    }
    return pts.filter((_, i) => keep[i]);
  };

  U.debounce = (fn, ms) => {
    let t;
    return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  };

  U.download = (name, text, mime) => {
    const blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  };

  U.copyText = async (text) => {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) { /* 退回老办法 */ }
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    ta.remove();
    return ok;
  };

  U.store = {
    get(k, def) { try { const v = localStorage.getItem(k); return v == null ? def : JSON.parse(v); } catch (e) { return def; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } },
  };

  // 从文字里认出坐标或 Google 地图链接里的坐标
  U.parseLatLng = (s) => {
    s = String(s || '');
    let m = s.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/) || s.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/) ||
      s.match(/[?&](?:q|query|ll|destination)=(-?\d+\.\d+),\s*(-?\d+\.\d+)/) || s.match(/^\s*(-?\d{1,2}\.\d+)\s*[, ]\s*(-?\d{1,3}\.\d+)\s*$/);
    if (!m) return null;
    const lat = +m[1], lng = +m[2];
    return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
  };

  // 某个地点的 Google 地图链接：存了 Google 自己的地点链接就用它（打开就是地点卡片）；
  // 否则在这个坐标附近按名字搜，通常也会直接落到那个地点
  U.isGmaps = (u) => /^https?:\/\/(www\.)?google\.[a-z.]+\/maps|^https?:\/\/maps\.google\.|^https?:\/\/(maps\.app\.goo\.gl|goo\.gl\/maps)\//i.test(String(u || ''));
  U.gmapsPlace = (s) => {
    if (s.gmaps) return s.gmaps;
    if (!Number.isFinite(s.lat)) return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(s.name || '');
    const name = String(s.name || '').trim();
    const ll = s.lat.toFixed(6) + ',' + s.lng.toFixed(6);
    return name && !/^-?\d+\.\d+, /.test(name)
      ? 'https://www.google.com/maps/search/' + encodeURIComponent(name).replace(/%20/g, '+') + '/@' + ll + ',15z'
      : 'https://www.google.com/maps/search/?api=1&query=' + ll;
  };
  // 从 Google 地图链接里取地名：/maps/place/Hatcher+Pass/@...
  U.gmapsName = (u) => {
    const m = String(u || '').match(/\/maps\/place\/([^/@?]+)/);
    try { return m ? decodeURIComponent(m[1].replace(/\+/g, ' ')).trim() : ''; } catch (e) { return ''; }
  };

  // 用路径形式的导航链接（/maps/dir/A/B/C），插件里可以直接在当前的 Google 地图页面打开；Google 一次最多 10 个点
  U.gmapsDir = (pts) => {
    const f = (p) => p.lat.toFixed(6) + ',' + p.lng.toFixed(6);
    if (pts.length < 2) return 'https://www.google.com/maps/search/' + f(pts[0]);
    const use = pts.length > 10 ? [pts[0], ...pts.slice(1, -1).slice(0, 8), pts[pts.length - 1]] : pts;
    return 'https://www.google.com/maps/dir/' + use.map(f).join('/') + '/data=!4m2!4m1!3e0';
  };
})(window.TP);
