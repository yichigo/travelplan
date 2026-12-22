/* 手机：地图铺满，行程是从下往上拉的面板（低、中、全屏三档），像 Apple 地图那样 */
window.TP = window.TP || {};
(function (TP) {
  const mq = matchMedia('(max-width: 820px)');
  const $ = (id) => document.getElementById(id);
  const app = $('app'), side = $('side'), top = $('top');
  if (!app || !side || !top) return;
  const KEY = 'tp.sheet';
  let cur = 1, px = 0, on = false;

  const grab = document.createElement('div');
  grab.className = 'grab';
  grab.setAttribute('aria-hidden', 'true');
  side.prepend(grab);

  const safe = (k) => { const pr = document.createElement('div'); pr.style.cssText = `position:fixed;visibility:hidden;height:var(${k})`; app.appendChild(pr); const v = pr.offsetHeight; pr.remove(); return v; };
  let SAT = 0, SAB = 0;
  const safeTop = () => SAT;
  const H = () => app.clientHeight || window.innerHeight;
  // 三档：只露出标题和标签页 / 一半 / 几乎全屏
  const stops = () => {
    const h = H();
    const low = Math.min(h * 0.45, top.offsetHeight + grab.offsetHeight + Math.max(2, SAB));
    return [Math.round(low), Math.round(h * 0.52), Math.round(h - safeTop() - 8)];
  };
  const M = () => TP.MapView;
  const apply = (v, anim) => {
    const st = stops();
    px = Math.max(st[0] - 40, Math.min(st[2], v));
    side.classList.toggle('drag', !anim);
    app.style.setProperty('--sheet', px + 'px');
    app.classList.toggle('full', px >= st[2] - 4);
    if (M() && M().inset) { M().inset.bottom = Math.min(px, st[1]); M().inset.top = 60 + safeTop(); }
  };
  const to = (i, anim = true) => {
    cur = Math.max(0, Math.min(2, i));
    apply(stops()[cur], anim);
    try { localStorage.setItem(KEY, String(cur)); } catch (e) { /* 忽略 */ }
  };
  TP.Sheet = { to, cur: () => (on ? cur : -1) };

  const setup = () => {
    on = mq.matches;
    app.classList.toggle('sheet', on);
    SAT = safe('--sat'); SAB = safe('--sab');
    const q = $('q');
    if (q) { if (!q.dataset.ph) q.dataset.ph = q.placeholder; q.placeholder = on ? '搜索地点' : q.dataset.ph; }
    if (!on) {
      app.style.removeProperty('--sheet');
      if (M() && M().inset) { M().inset.bottom = 0; M().inset.top = 0; }
      return;
    }
    let saved = 1;
    try { saved = +(localStorage.getItem(KEY) || 1); } catch (e) { /* 忽略 */ }
    to(saved === 0 || saved === 2 ? saved : 1, false);
    requestAnimationFrame(() => side.classList.remove('drag'));
  };

  /* ---------- 拖动 ---------- */
  let g = null; // { y0, px0, t, moved, samples }
  const begin = (y) => { g = { y0: y, px0: px, moved: false, samples: [[performance.now(), y]] }; };
  const move = (y) => {
    if (!g) return false;
    if (!g.moved && Math.abs(y - g.y0) < 6) return false;
    g.moved = true;
    g.samples.push([performance.now(), y]);
    if (g.samples.length > 6) g.samples.shift();
    apply(g.px0 - (y - g.y0), false);
    return true;
  };
  const end = () => {
    if (!g) return;
    const was = g; g = null;
    if (!was.moved) return;
    const s = was.samples, a = s[0], b = s[s.length - 1];
    const v = b[0] > a[0] ? (a[1] - b[1]) / (b[0] - a[0]) : 0; // 往上为正，px/ms
    const aim = px + v * 180;
    const st = stops();
    let best = 0;
    st.forEach((h, i) => { if (Math.abs(h - aim) < Math.abs(st[best] - aim)) best = i; });
    to(best);
    // 拖完别把这次手指抬起当成点击
    const eat = (e) => { e.stopPropagation(); e.preventDefault(); };
    window.addEventListener('click', eat, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', eat, { capture: true }), 350);
  };
  const editable = (t) => t.closest('input, textarea, select, [contenteditable="true"]');

  // 拖标题栏、小横条：随时能拖
  const onDown = (e) => {
    if (!on || e.button > 0 || editable(e.target) || e.target.closest('#tripMenu')) return;
    begin(e.clientY);
    let cap = false;
    const mv = (ev) => {
      if (!move(ev.clientY)) return;
      ev.preventDefault();
      // 真的拖起来了才抓住指针（一开始就抓的话，点标签页、按钮就点不到了）
      if (!cap) { cap = true; try { top.setPointerCapture(ev.pointerId); } catch (er) { /* 忽略 */ } }
    };
    const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); end(); };
    window.addEventListener('pointermove', mv, { passive: false });
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
  top.addEventListener('pointerdown', onDown);
  grab.addEventListener('pointerdown', onDown);
  grab.addEventListener('click', () => to(cur === 2 ? 1 : 2));

  // 在列表上：列表已经到顶还往下拉 → 收起面板；面板在最低一档时往上推 → 拉起面板。
  // 监听挂在手指按下的那个元素上：列表中途重画、元素被换掉时手势也不会断
  let tg = null;
  const tMove = (e) => {
    if (!tg) return;
    const y = e.touches[0].clientY, x = e.touches[0].clientX;
    if (!tg.mode) {
      const dy = y - tg.y, dx = x - tg.x;
      if (Math.abs(dy) < 8 || Math.abs(dx) > Math.abs(dy)) { if (Math.abs(dx) > 8) tg.mode = 'x'; return; }
      const atTop = !tg.sc || tg.sc.scrollTop <= 0;
      if ((dy > 0 && atTop && cur > 0) || (dy < 0 && cur === 0)) { tg.mode = 'sheet'; begin(tg.y); }
      else tg.mode = 'scroll';
    }
    if (tg.mode === 'sheet') { e.preventDefault(); move(y); }
  };
  const tEnd = () => {
    if (!tg) return;
    const t = tg; tg = null;
    t.el.removeEventListener('touchmove', tMove);
    t.el.removeEventListener('touchend', tEnd);
    t.el.removeEventListener('touchcancel', tEnd);
    if (t.mode === 'sheet') end();
  };
  side.addEventListener('touchstart', (e) => {
    if (tg) tEnd();
    if (!on || e.touches.length !== 1 || top.contains(e.target) || grab.contains(e.target)) return;
    tg = { el: e.target, sc: e.target.closest('.tab, #editor'), y: e.touches[0].clientY, x: e.touches[0].clientX, mode: null };
    e.target.addEventListener('touchmove', tMove, { passive: false });
    e.target.addEventListener('touchend', tEnd);
    e.target.addEventListener('touchcancel', tEnd);
  }, { passive: true });

  /* ---------- 跟着用的情况调面板 ---------- */
  // 在地图上点了某一站：面板太低看不到就拉到一半
  const wrapScroll = () => {
    const UI = TP.UI;
    if (!UI || !UI.scrollToStop || UI.scrollToStop._sheet) return;
    const orig = UI.scrollToStop;
    UI.scrollToStop = (id) => {
      if (on && cur === 0) { to(1); setTimeout(() => orig(id), 300); } else orig(id);
    };
    UI.scrollToStop._sheet = true;
  };
  // 搜地点：面板放低，结果不被挡住
  const q = $('q');
  if (q) q.addEventListener('focus', () => { if (on && cur > 0) to(0); });

  mq.addEventListener ? mq.addEventListener('change', setup) : mq.addListener(setup);
  window.addEventListener('resize', () => { if (on) to(cur, false); });
  // 马上就排好（不等页面加载完），这样一打开「全览」就已经按露出来的那块地图算
  setup();
  wrapScroll();
  // 标题栏高度会变（方案名换行、统计行），最低一档跟着变
  if (window.ResizeObserver) new ResizeObserver(() => { if (on && cur === 0) to(0, false); }).observe(top);
})(window.TP);
