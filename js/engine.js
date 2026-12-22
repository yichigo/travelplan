/* 排程引擎：把一串站点 + 每段车程 → 按天的时间表和提醒。纯计算，不碰界面。 */
window.TP = window.TP || {};
(function (TP) {
  const U = TP.U;
  const E = (TP.Engine = {});

  E.TYPES = {
    sight: { n: '景点', c: '景' },
    view: { n: '观景', c: '观' },
    hike: { n: '徒步', c: '徒' },
    lodging: { n: '住宿', c: '住' },
    food: { n: '餐饮', c: '餐' },
    fuel: { n: '加油', c: '油' },
    shop: { n: '购物', c: '购' },
    transport: { n: '交通', c: '交' },
    other: { n: '其他', c: '·' },
  };

  // 只有景点类用当天的颜色（路线也看终点），交通、住宿、吃饭、购物这些用黑白，一眼就能看出当天去哪些景点
  E.scenic = (t) => t === 'sight' || t === 'view' || t === 'hike';

  E.defaults = () => ({
    dayStart: 8 * 60, // 每天出发
    dayEnd: 22 * 60, // 每天收工（最晚到住处）
    units: 'mi',
    speed: 1, // 车程系数：1.1 = 比导航慢 10%
    defStay: 30,
    fuelKm: 0, // 油箱续航，0 = 不提醒
    maxDriveMin: 0, // 每天最多开车，0 = 不限
    maxKm: 0, // 每天最远，0 = 不限
    tz: '',
  });

  E.newStop = (p) =>
    Object.assign(
      { id: U.uid(), name: '', lat: null, lng: null, addr: '', type: 'sight', dur: 30, nights: 1, fixed: null, fixedDate: '', skip: false, cost: 0, link: '', gmaps: '', rating: 0, notes: '', booking: '', leg: { mode: 'drive', min: null, km: null } },
      p || {}
    );

  E.located = (s) => Number.isFinite(s.lat) && Number.isFinite(s.lng);

  /**
   * trip: { startDate, settings, dayOv:{[day]:{start,end}}, stops:[...] }
   * lookup(from, to) → { min, km, geom, state: 'ok'|'override'|'manual'|'pending'|'est' }
   * opts.sun(dayIndex, lat, lng) → { rise, set }（当地钟点分钟）
   */
  E.compute = function (trip, lookup, opts) {
    opts = opts || {};
    const st = Object.assign(E.defaults(), trip.settings || {});
    const ov = trip.dayOv || {};
    const sodStart = (d) => (ov[d] && ov[d].start != null ? ov[d].start : st.dayStart);
    const sodEnd = (d) => (ov[d] && ov[d].end != null ? ov[d].end : st.dayEnd);
    const dS = (d) => d * 1440 + sodStart(d);
    const dE = (d) => d * 1440 + sodEnd(d);
    const units = st.units;
    // 时差：每一站按它所在地的时间显示和锁定；内部统一按行程的基准时区算
    const offOf = (s, d) => (opts.off ? opts.off(s, d) || 0 : 0);

    const active = trip.stops.filter((s) => !s.brk && !s.skip && E.located(s));
    // 「新的一天」分隔：放在哪一站后面，后面的就从第二天开始（不用先定住哪）
    const brkAfter = new Map();
    let lastAct = null;
    for (const s of trip.stops) {
      if (s.brk) { if (lastAct) { if (!brkAfter.has(lastAct)) brkAfter.set(lastAct, []); brkAfter.get(lastAct).push(s.id); } }
      else if (!s.skip && E.located(s)) lastAct = s.id;
    }
    const dayBrk = {};
    let trail = false;
    // 起点（家、机场……）：永远排第一个，只用来算第一天从哪出发
    const org = active.find((s) => s.origin);
    if (org) { active.splice(active.indexOf(org), 1); active.unshift(org); }
    const items = [];
    let day = 0, prev = null, sinceFuel = 0, fuelWarned = false;
    let legFrom = null; // 换天后的第一段路：从前一天住的地方出发（没住宿就从前一天最后一站）

    for (let i = 0; i < active.length; i++) {
      const s = active[i];
      const lodging = s.type === 'lodging';
      const last = i === active.length - 1;
      const dur = lodging ? 0 : Math.max(0, +s.dur || 0);
      const it = { s, n: org ? i : i + 1, warn: [], leg: null, night: false, autoNight: false, nights: 0 };
      let legMin = 0;
      if (prev) {
        const from = legFrom || prev.s;
        it.leg = lookup(from, s);
        if (legFrom) it.legFrom = legFrom;
        legFrom = null;
        // 路上的时间 = 车程 + 途中停留（休息、边走边停），停留不算进开车时间
        it.leg.rest = Math.max(0, +((s.leg || {}).rest) || 0);
        legMin = (it.leg.min || 0) + it.leg.rest;
      }

      // 锁定的日期/时间
      const tday = s.fixedDate ? U.dayDiff(trip.startDate, s.fixedDate) : null;
      const o = offOf(s, day);
      if (s.origin) {
        // 起点和每天早上的住处一样：只有「几点出发」，出发时间写在后面那段路前面
        const t0 = dS(day) - o;
        Object.assign(it, { origin: true, arrive: t0, start: t0, wait: 0, end: t0, depart: t0, day, off: o, tzShift: 0, night: true, nights: 0 });
        items.push(it);
        prev = it;
        continue;
      }
      const place = (dep, curDay) => {
        let target = null, tDay = curDay;
        if (s.fixed != null && s.fixed !== '') {
          tDay = tday != null ? Math.max(tday, 0) : curDay;
          target = tDay * 1440 + +s.fixed - o;
        } else if (tday != null && tday > curDay) {
          tDay = tday;
          target = dS(tday) - o;
        }
        // 从住处出发、下一站锁了时间（比如一早赶飞机）：按锁的时间倒推几点离开住处，不受「每天出发」限制
        if (prev && prev.night && prev.depart != null && target != null && Math.floor(target / 1440) === Math.floor(dep / 1440) && (!(ov[curDay] && ov[curDay].start != null) || dep + legMin > target)) {
          dep = Math.max(target - legMin, prev.start != null ? prev.start : dep - 1440);
          prev.depart = dep;
        }
        const arrive = prev ? dep + legMin : dep;
        let start = arrive;
        if (target != null && target > arrive) start = target;
        if (!prev) {
          // 第一站：锁了时间就从锁的时刻开始（早晚都行），没锁才用默认出发时间
          if (target != null) start = target;
          return { arrive: start, start, wait: 0, end: start + dur, target, tDay: Math.max(curDay, tDay) };
        }
        return { arrive, start, wait: start - arrive, end: start + dur, target, tDay: Math.max(curDay, target != null ? tDay : curDay) };
      };

      let r = place(prev ? prev.depart : dS(day) - o, day);
      const manualIn = !!(it.leg && it.leg.state === 'manual');

      // 当天排不下 → 在上一站附近过夜（Furkot 的做法）。航班、渡轮这类手动段例外：红眼航班跨过午夜就算到第二天
      // 不设每天收工：排到多晚就多晚，在哪过夜由你自己加住宿决定
      const overflow = () => false;
      if (manualIn) {
        const cd = Math.floor(r.start / 1440);
        if (cd > day) day = cd;
      } else if (prev && overflow(r, day) && !prev.night && prev.day === day && r.tDay === day) {
        prev.night = true;
        prev.autoNight = true;
        day += 1;
        prev.departNight = dS(day);
        r = place(dS(day), day);
      }
      day = Math.max(day, r.tDay);

      Object.assign(it, { arrive: r.arrive, start: r.start, wait: r.wait, end: r.end, day, off: o, tzShift: prev ? o - prev.off : 0, scenicLeg: !!(prev && E.scenic(s.type) && E.scenic((it.legFrom || prev.s).type)) }); // 线的颜色：两头都是景点才是彩色；有一头是交通、吃饭、购物、住宿（或起点）就是灰色

      if (r.target != null && r.arrive > r.target + 1) {
        it.warn.push({ lvl: 'err', msg: `预计 ${U.fmtT(r.arrive + o, day)} 到，晚于锁定的 ${U.fmtT(r.target + o, day)}` });
      }
      if (r.wait > 0 && r.target != null) {
        const days = Math.floor(r.target / 1440) - Math.floor(r.arrive / 1440);
        if (days > 0) it.warn.push({ lvl: 'info', msg: `比锁定日期早到 ${days} 天` });
      }
      if (it.leg && it.leg.state === 'est') it.warn.push({ lvl: 'warn', msg: '没算出路线，车程按直线估算，可点车程手动填' });

      // 加油续航
      if (prev && it.leg && it.leg.state !== 'manual') sinceFuel += it.leg.km || 0;
      if (st.fuelKm > 0 && sinceFuel > st.fuelKm && !fuelWarned) {
        it.warn.push({ lvl: 'err', msg: `离上次加油已 ${U.fmtDist(sinceFuel, units)}，超过续航 ${U.fmtDist(st.fuelKm, units)}` });
        fuelWarned = true;
      }
      if (s.type === 'fuel') { sinceFuel = 0; fuelWarned = false; }

      // 离开时间
      // 天只按「新的一天」分隔来分：住宿只是其中一站（可以先入住再出去玩）。
      // 分隔后面的第一个分隔是换天，再多的是空白天；第二天从当天住的地方出发
      const brks = brkAfter.get(s.id) || [];
      if (brks.length) {
        it.night = true;
        it.nights = 1;
        const stay = items.filter((x) => x.day === day && x.s.type === 'lodging').pop() || (lodging ? it : null);
        for (const b of brks) dayBrk[++day] = b;
        const home = stay || it;
        legFrom = home !== it ? home.s : null;
        it.depart = dS(day) - (home.off != null ? home.off : o);
        if (last) trail = true;
      } else {
        it.depart = r.end;
      }
      items.push(it);
      prev = it;
    }
    // 自动过夜的站点：离开时间是第二天出发
    for (const it of items) if (it.autoNight) it.depart = it.departNight;
    // 对外一律给当地时间（每一站自己所在地的钟点）
    for (const it of items) {
      for (const k of ['arrive', 'start', 'end', 'depart']) if (it[k] != null) it[k] += it.off;
    }

    // 按天汇总
    const lastDay = Math.max(items.length ? Math.max(...items.map((it) => it.day)) : 0, trail ? day : 0);
    const days = [];
    for (let d = 0; d <= lastDay; d++) {
      const its = items.filter((it) => it.day === d);
      // 编号：第几天-当天第几站（起点写「起」）
      let k = 0;
      for (const it of its) it.lbl = it.origin ? '起' : `${d + 1}-${++k}`;
      const dd = {
        i: d, date: U.dateOf(trip.startDate, d), items: its, start: dS(d), end: dE(d),
        sodStart: sodStart(d), sodEnd: sodEnd(d), ov: !!ov[d], brk: dayBrk[d] || null,
        driveMin: 0, km: 0, warn: [], stay: null, nightAt: null,
      };
      for (const it of its) if (it.leg && it.leg.state !== 'manual') { dd.driveMin += it.leg.min || 0; dd.km += it.leg.km || 0; }
      const n = its.filter((it) => it.s.type === 'lodging').pop() || its.filter((it) => it.night).pop();
      if (n) dd.nightAt = n;
      if (st.maxDriveMin > 0 && dd.driveMin > st.maxDriveMin) dd.warn.push({ lvl: 'warn', msg: `开车 ${U.fmtDur(dd.driveMin)}，超过每日上限 ${U.fmtDur(st.maxDriveMin)}` });
      if (st.maxKm > 0 && dd.km > st.maxKm) dd.warn.push({ lvl: 'warn', msg: `${U.fmtDist(dd.km, units)}，超过每日上限 ${U.fmtDist(st.maxKm, units)}` });

      // 日出日落：以当天第一个点（没有就用住处）为准
      const ref = dd.nightAt ? dd.nightAt.s : its[0] ? its[0].s : null;
      if (opts.sun && ref) {
        const sun = opts.sun(d, ref.lat, ref.lng);
        if (sun) {
          dd.rise = sun.rise; dd.set = sun.set; dd.riseAz = sun.riseAz; dd.setAz = sun.setAz; dd.moon = sun.moon;
          if (sun.set != null) {
            for (const it of its) {
              const tod = it.start - d * 1440;
              if (it.s.type !== 'lodging' && it.n > 1 && tod > sun.set + 5) it.warn.push({ lvl: 'info', msg: `日落（${U.fmtTod(sun.set)}）后才到` });
            }
          }
        }
      }
      days.push(dd);
    }

    const totals = { km: 0, driveMin: 0, cost: 0, days: items.length ? lastDay + 1 : 0, stops: items.filter((it) => !it.origin).length };
    for (const it of items) {
      if (it.leg && it.leg.state !== 'manual') { totals.km += it.leg.km || 0; totals.driveMin += it.leg.min || 0; }
      totals.cost += +it.s.cost || 0;
    }
    const skipped = trip.stops.filter((s) => !s.brk && (s.skip || !E.located(s)));
    return { items, days, totals, skipped, settings: st };
  };

  // 新点插到绕路最少的位置；返回 stops 数组中的插入下标
  E.bestInsert = (stops, p) => {
    const act = stops.map((s, i) => ({ s, i })).filter((x) => !x.s.skip && E.located(x.s));
    if (!act.length) return stops.length;
    let best = U.hav(act[act.length - 1].s, p), at = act[act.length - 1].i + 1;
    for (let k = 0; k + 1 < act.length; k++) {
      const a = act[k].s, b = act[k + 1].s;
      if (a.type === 'lodging' && b.type === 'lodging' && a.name === b.name) continue;
      const c = U.hav(a, p) + U.hav(p, b) - U.hav(a, b);
      if (c < best) { best = c; at = act[k + 1].i; }
    }
    return at;
  };
})(window.TP);
