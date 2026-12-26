/* 侧栏界面：行程列表、站点编辑、日程表、设置、方案菜单、提示和对话框 */
window.TP = window.TP || {};
(function (TP) {
  const U = TP.U, E = TP.Engine;
  const UI = (TP.UI = {});
  const $ = (id) => document.getElementById(id);
  const esc = U.esc;
  let A, edId = null, sortable = null, tab = 'plan', openCmp = null;
  let folded = new Set(), foldTrip = null;

  /* ---------- 提示与对话框 ---------- */
  let toastT;
  UI.toast = (msg, action, ms) => {
    const t = $('toast');
    t.innerHTML = `<span>${esc(msg)}</span>`;
    if (action) {
      const b = document.createElement('button');
      b.textContent = action.t;
      b.onclick = () => { t.classList.remove('on'); action.fn(); };
      t.appendChild(b);
    }
    t.classList.add('on');
    clearTimeout(toastT);
    toastT = setTimeout(() => t.classList.remove('on'), ms || (action ? 6000 : 3000));
  };

  // 返回 Promise<按钮的 v>，表单内容通过 onOpen 取
  UI.dialog = ({ title, html, buttons, onOpen }) =>
    new Promise((resolve) => {
      const d = $('dlg');
      d.innerHTML = `<form class="dl" method="dialog"><h3>${esc(title)}</h3><div>${html || ''}</div><div class="row"></div></form>`;
      const row = d.querySelector('.row');
      for (const b of buttons || [{ t: '好', v: true, pri: true }]) {
        const btn = document.createElement('button');
        btn.className = 'btn' + (b.pri ? ' pri' : '') + (b.dan ? ' dan' : '');
        btn.textContent = b.t;
        btn.value = String(b.v);
        btn.onclick = (e) => { e.preventDefault(); const r = b.get ? b.get(d) : b.v; d.close(); resolve(r); };
        row.appendChild(btn);
      }
      // 上一个弹窗关掉的事件可能晚到：这时新弹窗已经开着，不算关
      d.onclose = () => { if (!d.open) resolve(null); };
      d.addEventListener('cancel', () => resolve(null), { once: true });
      d.showModal();
      onOpen && onOpen(d);
    });

  /* ---------- 初始化 ---------- */
  UI.init = (app) => {
    A = app;
    // 标签页
    $('tabs').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-tab]');
      if (b) UI.setTab(b.dataset.tab);
    });
    $('tripName').addEventListener('input', (e) => A.commit((t) => { t.name = e.target.value; }, 'tripname'));
    if (A.ro) {
      $('tripName').readOnly = true;
      // 只读查看：标题旁边一直挂着「只读」，点它可以退出，免得以为自己的行程没了
      const p = document.createElement('button');
      p.type = 'button'; p.className = 'spill ro'; p.textContent = '只读 · 退出';
      p.title = '你在看分享给你的行程，只能看不能改。点这里退出，回到这台设备自己的行程';
      p.onclick = async () => {
        const ok = await UI.dialog({ title: '只读查看', html: '<p>你在看分享给你的行程，只能看不能改。退出后回到这台设备自己的行程。</p>', buttons: [{ t: '取消', v: false }, { t: '退出查看', v: true, pri: true }] });
        if (ok) A.exitView();
      };
      $('undo').before(p);
    }
    $('undo').onclick = () => A.undo();
    $('redo').onclick = () => A.redo();
    $('tripBtn').onclick = (e) => { e.stopPropagation(); UI.toggleTripMenu(); };
    document.addEventListener('click', (e) => {
      const m = $('tripMenu');
      if (!m.hidden && !m.contains(e.target) && e.target.id !== 'tripBtn') m.hidden = true;
    });

    // 量一下 "00:00" 在当前字体下多宽，开始/结束时间就固定这个宽度（数字等宽，任何时间都一样宽）
    const measure = () => {
      const m = document.createElement('div');
      m.className = 'stop';
      m.style.cssText = 'position:absolute;visibility:hidden;left:-9999px';
      m.innerHTML = '<div class="mt"><span class="tm"><span class="tw"><span class="td" style="width:auto">0</span><span class="td" style="width:auto">8</span></span></span></div>';
      document.body.appendChild(m);
      const tds = [...m.querySelectorAll('.td')];
      const w = Math.max(...tds.map((x) => x.getBoundingClientRect().width));
      const fs = parseFloat(getComputedStyle(tds[0]).fontSize) || 13;
      m.remove();
      // 按字号的比例存，这样详情页里大一号的时间也对得上
      if (w) document.documentElement.style.setProperty('--dw', (Math.ceil((w / fs) * 1000) / 1000) + 'em');
    };
    measure();
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(measure);

    // 列表事件
    const list = $('list');
    let memo = { id: null, was: false }, viaTab = 0;
    const openDetail = (id, leg) => {
      if (document.activeElement && list.contains(document.activeElement)) document.activeElement.blur();
      A.select(id, { center: true });
      UI.openEditor(id, leg);
    };
    // 按下鼠标时就让这一行的文字可编辑，这样单击就能把光标放进点到的那段文字
    list.addEventListener('mousedown', (e) => {
      if (e.target.closest('[data-step],[data-qk]')) { e.preventDefault(); return; }
      const row = e.target.closest('.stop');
      if (row && e.target.closest('.ed,.tw') && !row.classList.contains('sel')) UI.markSel(row.dataset.id);
      const lg = e.target.closest('.leg');
      if (lg && e.target.closest('.ed') && !lg.classList.contains('sel')) UI.markSel(lg.dataset.leg);
    });
    list.addEventListener('click', (e) => {
      const t = e.target;
      if (t.closest('#loadSample')) return A.loadSample();
      const ds = t.closest('[data-dayset]');
      if (ds) { e.stopPropagation(); return UI.dayTimes(+ds.dataset.dayset); }
      if (t.closest('a')) return;
      if (t.closest('[data-setorigin]')) return A.setOriginMode(!A.originMode);
      const ub = t.closest('[data-unbrk]');
      if (ub) {
        // 删一天要确认：连地点一起删，或者地点留下并到相邻的一天
        e.stopPropagation();
        const di = +ub.dataset.di, day = A.plan.days[di];
        if (pm && pm.dataset.k === 'ub' + di) return closePm();
        const has = day && day.items.some((it) => !it.s.origin);
        const last = di === A.plan.days.length - 1;
        return UI.pmenu(ub, has
          ? [{ t: '连同地点一起删', dan: true, fn: () => A.deleteDay(di, false) }, { t: last ? '地点并到前一天' : '地点并到下一天', fn: () => A.deleteDay(di, true) }]
          : [{ t: '删掉这一天', dan: true, fn: () => A.deleteDay(di, true) }], 'ub' + di);
      }
      if (t.closest('[data-newday]')) return A.newDay();
      const ad = t.closest('[data-addday]');
      if (ad) { e.stopPropagation(); return A.insertDay(+ad.dataset.addday); }
      const dd = t.closest('[data-date]');
      if (dd) return pickDate(dd, +dd.dataset.date);
      const sb = t.closest('[data-star]');
      if (sb) return A.commit((tr) => { const x = tr.stops.find((z) => z.id === sb.dataset.star); if (x) x.star = !x.star; });
      const del = t.closest('[data-del]');
      if (del) return confirmDel(del, del.dataset.del);
      const stp = t.closest('[data-step]');
      if (stp) { const inp = stp.closest('.mt').querySelector('.tw[data-f="dur"] .ti'); if (inp && document.activeElement === inp) stepDur(inp, +stp.dataset.step); return; }
      const qk = t.closest('[data-qk]');
      if (qk) { const inp = qk.closest('.mt').querySelector('.tw[data-f="dur"] .ti'); if (inp) { inp.value = durHM(+qk.dataset.qk).replace(':', ''); inp.blur(); } return; }
      const ty = t.closest('[data-ty]');
      if (ty) return typeMenu(ty, ty.dataset.ty);
      const lt = t.closest('[data-lt]');
      if (lt) return legMenu(lt, lt.dataset.lt);
      const al = t.closest('[data-addlodge]');
      if (al) return A.findNear(al.dataset.addlodge, 'lodging');
      const lk = t.closest('.lk.on');
      if (lk && lk.closest('.stop.sel')) {
        const id = lk.closest('.stop').dataset.id;
        inlineSet(id, (x) => { x.fixed = null; x.fixedDate = ''; });
        UI.toast('已解锁，开始时间改回自动计算', { t: '撤销', fn: A.undo });
        return;
      }
      const insB = t.closest('[data-ins]');
      if (insB) return A.setInsert(insB.dataset.ins);
      if (t.closest('.dep')) return;
      const leg = t.closest('.leg');
      if (leg) {
        const id = leg.dataset.leg, inEd = !!t.closest('.ed');
        if (e.detail >= 2) { if (inEd && memo.id === id && memo.was) return; return openDetail(id, true); }
        memo = { id, was: A.sel === id };
        if (inEd && A.sel === id) return;
        return A.select(id, { center: true });
      }
      const st = t.closest('.stop');
      if (st) {
        const id = st.dataset.id, inEd = !!t.closest('.ed,.tw');
        if (e.detail >= 2) {
          // 双击：刚被第一下选中的行 → 进详情；已经在改的文字上双击 → 让它选词
          if (inEd && memo.id === id && memo.was) return;
          return openDetail(id);
        }
        memo = { id, was: A.sel === id };
        if (inEd && A.sel === id) return;
        A.select(id, { center: true });
        // 第一下点在时间上：直接让时间进入输入状态
        const tw = t.closest('.tw');
        if (tw) { const inp = tw.querySelector('.ti'); if (inp) inp.focus(); }
        return;
      }
      const dh = t.closest('.dh');
      const cmp = t.closest('.cmp');
      if (cmp) {
        const was = cmp.classList.contains('show');
        list.querySelectorAll('.cmp.show').forEach((x) => x.classList.remove('show'));
        if (!was) cmp.classList.add('show');
        openCmp = was ? null : cmp.dataset.k;
        return;
      }
      const fold = t.closest('[data-fold]');
      if (fold) {
        const d = +fold.dataset.fold;
        folded.has(d) ? folded.delete(d) : folded.add(d);
        U.store.set('tp.fold.' + A.trip.id, [...folded]);
        list.querySelectorAll(`[data-d="${d}"]`).forEach((x) => x.classList.toggle('fold', folded.has(d)));
        fold.closest('.dh').classList.toggle('folded', folded.has(d));
        return;
      }
      if (dh && !t.closest('.dt')) return A.fitDay(+dh.dataset.day);
    });
    // Safari 的触控板重按
    list.addEventListener('webkitmouseforcewillbegin', (e) => { if (e.target.closest('.stop,.leg')) e.preventDefault(); });
    list.addEventListener('webkitmouseforcedown', (e) => {
      const r = e.target.closest('.stop,.leg');
      if (r) openDetail(r.dataset.id || r.dataset.leg, r.classList.contains('leg'));
    });
    // 手机：长按进详情
    let press = null;
    list.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'touch' || e.target.closest('.h,a,button,[contenteditable="true"]')) return;
      const r = e.target.closest('.stop,.leg');
      if (!r) return;
      press = { x: e.clientX, y: e.clientY, t: setTimeout(() => { press = null; openDetail(r.dataset.id || r.dataset.leg, r.classList.contains('leg')); }, 550) };
    });
    const cancelPress = (e) => { if (press && (!e || e.type !== 'pointermove' || Math.hypot(e.clientX - press.x, e.clientY - press.y) > 8)) { clearTimeout(press.t); press = null; } };
    ['pointerup', 'pointercancel', 'pointermove'].forEach((ev) => list.addEventListener(ev, cancelPress));
    // 悬停：地图上的点变醒目，地图不动
    let hov = null;
    const hoverFn = (k) => (k[0] === 'D' ? (d, on) => TP.MapView.hoverDay(on ? +d : null) : k[0] === 'L' ? TP.MapView.hoverLeg : TP.MapView.hover);
    const hoverOff = () => { if (hov) hoverFn(hov)(hov.slice(1), false); };
    // 手机上点一下也会触发 mouseover，而且不会再有 mouseleave：不当成悬停，免得其他天一直是暗的
    let lastPtr = 'mouse';
    list.addEventListener('pointerdown', (e) => { lastPtr = e.pointerType; }, true);
    list.addEventListener('mouseover', (e) => {
      if (lastPtr === 'touch') return;
      const r = e.target.closest('.stop,.leg,.dh');
      const key = !r ? null : r.classList.contains('dh') ? 'D' + r.dataset.day : r.classList.contains('leg') ? 'L' + r.dataset.leg : 'S' + r.dataset.id;
      if (key === hov) return;
      hoverOff();
      hov = key;
      if (hov) hoverFn(hov)(hov.slice(1), true);
    });
    list.addEventListener('mouseleave', () => {
      hoverOff();
      hov = null;
    });
    /* 改地名时，下面浮出搜索提示：选一个就把这一站换成那个地点（名字、位置、链接）。
       插件里用 Google 地图的提示；手机和网页版没有 Google，用 OpenStreetMap 的搜索 */
    const suggest = async (q, near) => {
      if (TP.MapView.suggest) return TP.MapView.suggest(q, near);
      try { return (await TP.Geo.search(q, near)).slice(0, 6); } catch (e) { return []; }
    };
    let sg = null; // { el, sp, id, items, hi, timer, q }
    const sgBox = () => { let b = $('sugg'); if (!b) { b = document.createElement('div'); b.id = 'sugg'; b.className = 'sugg'; b.hidden = true; document.body.appendChild(b); } return b; };
    const sgClose = () => { if (!sg) return; clearTimeout(sg.timer); sgBox().hidden = true; sg = null; };
    const sgPlace = () => {
      if (!sg) return;
      const b = sgBox(), r = sg.sp.getBoundingClientRect();
      b.style.left = Math.max(4, Math.min(r.left, innerWidth - b.offsetWidth - 4)) + 'px';
      b.style.top = r.bottom + 4 + 'px';
    };
    const sgShow = () => {
      const b = sgBox();
      if (!sg || !sg.items.length) { b.hidden = true; return; }
      b.innerHTML = sg.items.map((p, i) => `<button type="button" data-sg="${i}" class="${i === sg.hi ? 'on' : ''}"><b>${esc(p.name)}</b>${p.addr ? `<span>${esc(p.addr)}</span>` : ''}</button>`).join('');
      b.hidden = false;
      sgPlace();
    };
    const sgPick = (i) => {
      if (!sg || !sg.items[i]) return;
      const p = sg.items[i], id = sg.id, sp = sg.sp;
      sp.dataset.orig = sp.textContent; // 不再按「改名」保存
      sgClose();
      sp.blur();
      A.relocate(id, { name: p.name, lat: p.lat, lng: p.lng, addr: p.addr, gmaps: TP.MapView.placeUrl ? TP.MapView.placeUrl(p) : '' });
    };
    sgBox().addEventListener('mousedown', (e) => { const b = e.target.closest('[data-sg]'); if (!b) return; e.preventDefault(); sgPick(+b.dataset.sg); });
    sgBox().addEventListener('touchstart', (e) => { const b = e.target.closest('[data-sg]'); if (!b) return; e.preventDefault(); sgPick(+b.dataset.sg); }, { passive: false });
    list.addEventListener('input', (e) => {
      const sp = e.target.closest && e.target.closest('.ed');
      if (!sp || sp.dataset.f !== 'name' || A.ro) return;
      const id = rowId(sp), q = sp.textContent.trim();
      if (!sg || sg.sp !== sp) { sgClose(); sg = { sp, id, items: [], hi: -1, timer: 0, q: '' }; }
      clearTimeout(sg.timer);
      if (q.length < 2) { sg.items = []; sgShow(); return; }
      sg.timer = setTimeout(async () => {
        const s0 = A.stop(id), my = sg;
        const items = await suggest(q, s0 && E.located(s0) ? { lat: s0.lat, lng: s0.lng } : null);
        if (sg !== my || sp.textContent.trim() !== q) return;
        sg.items = items; sg.hi = -1; sg.q = q;
        sgShow();
      }, 250);
    });
    list.addEventListener('scroll', () => sgPlace(), { passive: true });

    // 就地改字：回车或点别处就保存，Esc 放弃
    list.addEventListener('focusin', (e) => {
      const sp = e.target.closest && e.target.closest('.ed');
      if (!sp) return;
      sp.dataset.orig = sp.textContent;
      if (sp.dataset.f !== 'name') sp.style.minWidth = sp.getBoundingClientRect().width + 'px';
      if (Date.now() - viaTab < 400) selectAll(sp);
    });
    list.addEventListener('focusout', (e) => {
      const sp = e.target.closest && e.target.closest('.ed');
      if (!sp || !sp.isContentEditable) return;
      if (sg && sg.sp === sp) sgClose();
      sp.style.minWidth = '';
      const v = sp.textContent;
      if (v !== sp.dataset.orig) inlineCommit(rowId(sp), sp.dataset.f, v);
    });
    list.addEventListener('keydown', (e) => {
      const sp = e.target.closest && e.target.closest('.ed');
      if (!sp || !sp.isContentEditable) return;
      const f = sp.dataset.f;
      if (e.key === 'Tab') viaTab = Date.now();
      // 有搜索提示时：↑↓ 选，回车用选中的那个；Esc 先收起提示
      if (sg && sg.sp === sp && sg.items.length && !sgBox().hidden) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          const n = sg.items.length;
          sg.hi = e.key === 'ArrowDown' ? (sg.hi + 1) % n : (sg.hi - 1 + n) % n;
          sgShow();
          return;
        }
        if (e.key === 'Enter' && sg.hi >= 0) { e.preventDefault(); sgPick(sg.hi); return; }
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); sgClose(); return; }
      }
      if (e.key === 'Enter') { e.preventDefault(); sp.blur(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); sp.textContent = sp.dataset.orig ?? sp.textContent; sp.blur(); }
      else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && f === 'rest') {
        e.preventDefault();
        const m = U.parseDur(sp.textContent, true) ?? 0;
        sp.textContent = U.fmtDur(Math.max(0, e.key === 'ArrowUp' ? Math.floor(m / 15) * 15 + 15 : Math.ceil(m / 15) * 15 - 15));
        caretEnd(sp);
      }
      else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && (f === 'dur' || f === 'nights')) {
        e.preventDefault();
        const dir = e.key === 'ArrowUp' ? 1 : -1;
        sp.textContent = String(Math.max(1, Math.min(60, (parseInt(sp.textContent) || 1) + dir)));
        caretEnd(sp);
      }
    });
    // 时间：四个数字格子 + 固定的冒号，键盘只需要输数字（列表和详情页共用）
    bindTime(list, (tw, hm) => {
      const dt = tw.closest('.dt,.dep');
      if (dt) dayCommit(+dt.dataset.day, tw.dataset.f === 'dend' ? 'end' : 'start', hm);
      else inlineCommit(tw.closest('.stop').dataset.id, tw.dataset.f, hm);
    });
    bindTime($('editor'), (tw, hm) => { if (edId) inlineCommit(edId, tw.dataset.f, hm); });
    $('editor').addEventListener('click', (e) => {
      if (e.target.closest('.lk3') && edId) {
        inlineSet(edId, (x) => { x.fixed = null; x.fixedDate = ''; });
        UI.toast('已解锁，开始时间改回自动计算', { t: '撤销', fn: A.undo });
      }
    });
    list.addEventListener('paste', (e) => {
      const sp = e.target.closest && e.target.closest('.ed');
      if (!sp || e.target.classList.contains('ti')) return;
      e.preventDefault();
      document.execCommand('insertText', false, (e.clipboardData.getData('text') || '').replace(/\s+/g, ' ').trim());
    });
    sortable = Sortable.create(list, {
      disabled: !!A.ro,
      // 标题、路段这些行也算「位置」（只是拖不动它们），这样能直接拖到某天第一项之前、最后一项之后
      draggable: '.stop:not(.origin), .dropz, .dh, .leg, .night, .sep, .ostub.newday', handle: '.h, .dhh', animation: 150, forceFallback: true, fallbackTolerance: 3, scroll: true, bubbleScroll: true,
      // 拖整天：拖的时候先把这天的内容收起来，只拖标题
      onStart: (ev) => {
        listDrag = true;
        if (!ev.item.classList.contains('dh')) return;
        const d = ev.item.dataset.day;
        list.querySelectorAll(`[data-d="${d}"]`).forEach((x) => { x.style.display = 'none'; });
      },
      onEnd: (ev) => {
        listDrag = false;
        if (listPending) { listPending = false; setTimeout(() => UI.renderList(A.plan), 0); }
        if (ev.item.classList.contains('dh')) {
          const from = +ev.item.dataset.day;
          let to = 0;
          for (const el of list.children) { if (el === ev.item) break; if (el.classList.contains('dh')) to++; }
          // 等 Sortable 自己收完尾再重画，否则它会去找已经被换掉的元素
          setTimeout(() => (to === from ? UI.renderList(A.plan) : A.moveDay(from, to)), 0);
          return;
        }
        const order = [];
        let skip = false;
        for (const el of list.children) {
          if (el.id === 'skipSep') { skip = true; continue; }
          if (el.classList.contains('stop') && el.dataset.id) order.push({ id: el.dataset.id, skip });
          else if (el.classList.contains('dh') && el.dataset.brk && !skip) order.push({ id: el.dataset.brk, skip: false });
        }
        A.reorder(order);
      },
    });

    // 日程表
    $('copyTsv').onclick = async () => {
      const ok = await U.copyText(TP.IO.tsv(A.trip, A.plan));
      UI.toast(ok ? '已复制，去表格里粘贴吧' : '复制失败，请改用导出 CSV');
    };
    $('printBtn').onclick = () => window.print();

    // 导入导出
    document.querySelectorAll('[data-exp]').forEach((b) => (b.onclick = () => A.exportAs(b.dataset.exp)));
    $('file').onchange = async (e) => {
      const f = e.target.files[0];
      e.target.value = '';
      if (f) A.importFile(f, $('impMode').value);
    };
    $('pasteImp').onclick = () => {
      const txt = $('paste').value.trim();
      if (!txt) return UI.toast('先把表格内容粘贴进来');
      A.importText(txt, $('impMode').value);
    };

    // 键盘
    document.addEventListener('keydown', (e) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
      // 删除确认弹出来时：回车 = 确认，Esc = 取消
      if (pm && /^del/.test(pm.dataset.k || '') && !typing && (e.key === 'Enter' || e.key === 'Escape')) {
        e.preventDefault();
        const b = pm.querySelector('button.dan');
        if (e.key === 'Enter' && b) b.click(); else closePm();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !typing) {
        e.preventDefault();
        e.shiftKey ? A.redo() : A.undo();
      } else if (e.key === 'Escape' && !typing) {
        if (!$('editor').hidden) UI.closeEditor();
        else if (A.originMode) A.setOriginMode(false);
        else if (A.insAt) A.setInsert(A.insAt);
        else if (A.sel) A.select(null);
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && !typing && A.sel && $('editor').hidden && !e.metaKey && !e.ctrlKey) {
        // 选中一站（没在改字）时按删除键：删掉，可以撤销
        e.preventDefault();
        const r = document.querySelector(`#list .stop[data-id="${A.sel}"] .del`);
        if (r) confirmDel(r, A.sel); else A.remove(A.sel);
      }
    });
  };

  /* ---------- 就地改字 ---------- */
  const bindTime = (root, commit) => {
    root.addEventListener('focusin', (e) => {
      if (!e.target.classList.contains('ti')) return;
      const inp = e.target, tw = inp.closest('.tw');
      inp.dataset.orig = inp.value;
      tw.classList.add('focus');
      const q = tw.dataset.f === 'dur' && tw.parentElement.querySelector('.qk');
      if (q) { q.style.left = tw.offsetLeft + 'px'; q.style.top = tw.offsetTop + tw.offsetHeight + 3 + 'px'; }
      setTimeout(() => { if (document.activeElement === inp && inp.value === inp.dataset.orig) { inp.select(); paintTime(tw); } }, 0);
      paintTime(tw);
    });
    root.addEventListener('focusout', (e) => {
      if (!e.target.classList.contains('ti')) return;
      const inp = e.target, tw = inp.closest('.tw');
      tw.classList.remove('focus', 'all');
      if (inp.value !== inp.dataset.orig) commit(tw, digitsToHM(inp.value));
      else paintTime(tw);
    });
    root.addEventListener('input', (e) => {
      if (!e.target.classList.contains('ti')) return;
      const inp = e.target, v = inp.value.replace(/\D/g, '').slice(0, 4);
      if (v !== inp.value) inp.value = v;
      paintTime(inp.closest('.tw'));
    });
    root.addEventListener('mouseup', (e) => {
      // 点进时间：保持全选，接着输数字就整段替换
      const inp = e.target;
      if (inp.classList && inp.classList.contains('ti') && inp.value === inp.dataset.orig) { e.preventDefault(); inp.select(); paintTime(inp.closest('.tw')); }
    });
    root.addEventListener('keydown', (e) => {
      if (!e.target.classList.contains('ti')) return;
      const inp = e.target;
      if (e.key === 'Enter') { e.preventDefault(); inp.blur(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); inp.value = inp.dataset.orig || ''; inp.blur(); }
      else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && inp.dataset.f === 'dur') { e.preventDefault(); stepDur(inp, e.key === 'ArrowUp' ? 1 : -1); }
      else if (/^(ArrowLeft|ArrowRight|ArrowUp|ArrowDown|Home|End)$/.test(e.key)) e.preventDefault();
      else setTimeout(() => paintTime(inp.closest('.tw')), 0);
    });
  };
  const rowId = (el) => { const r = el.closest('.stop,.leg'); return r ? r.dataset.id || r.dataset.leg : null; };
  const findIt = (id) => A.plan.items.find((x) => x.s.id === id);
  const inlineSet = (id, fn, key) => A.commit((t) => { const s = t.stops.find((x) => x.id === id); if (s) fn(s); }, key);
  const selectAll = (el) => { const r = document.createRange(); r.selectNodeContents(el); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); };
  const caretEnd = (el) => { const r = document.createRange(); r.selectNodeContents(el); r.collapse(false); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); };
  const caretGet = (el) => {
    const sel = getSelection();
    if (!sel.rangeCount || !el.contains(sel.anchorNode)) return null;
    const r = sel.getRangeAt(0), pre = r.cloneRange();
    pre.selectNodeContents(el);
    pre.setEnd(r.startContainer, r.startOffset);
    return { s: pre.toString().length, n: r.toString().length };
  };
  const caretSet = (el, c) => {
    const tn = el.firstChild;
    if (!c || !tn || tn.nodeType !== 3) return selectAll(el);
    const L = tn.length, r = document.createRange();
    r.setStart(tn, Math.min(c.s, L));
    r.setEnd(tn, Math.min(c.s + c.n, L));
    const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
  };
  // 文字 → 对站点的修改；看不懂的输入就恢复原样
  const dayCommit = (d, k, v) => {
    const k2 = v.match(/^(\d+):(\d+)$/);
    const bad = k2 && (+k2[2] > 59 || +k2[1] > 47);
    const m = v ? U.parseHM(v) : null;
    setTimeout(() => {
      if (bad || (v && m == null)) return UI.renderList(A.plan);
      A.commit((t) => {
        t.dayOv = t.dayOv || {};
        const o = Object.assign({}, t.dayOv[d]);
        if (m == null) delete o[k]; else o[k] = m;
        if (o.start == null && o.end == null) delete t.dayOv[d]; else t.dayOv[d] = o;
      });
    }, 0);
  };
  const inlineCommit = (id, f, v) => {
    const s = A.stop(id), it = findIt(id);
    if (!s) return;
    v = String(v).replace(/\s+/g, ' ').trim();
    let fn = null;
    if (f === 'name' && v && v !== s.name) { fn = (x) => { x.name = v; }; setTimeout(() => A.suggestMove(id, v), 50); }
    const badHM = (t) => { const k = String(t).match(/^(\d+):(\d+)$/); return k && (+k[2] > 59 || +k[1] > 47); };
    if ((f === 'start' || f === 'end') && badHM(v)) { setTimeout(() => UI.renderList(A.plan), 0); return; }
    if (f === 'start') {
      const m = U.parseHM(v);
      if (!v && s.fixed != null) fn = (x) => { x.fixed = null; x.fixedDate = ''; };
      else if (m != null) fn = (x) => { x.fixed = m % 1440; };
    }
    if (f === 'end' && it) {
      const m = U.parseHM(v);
      if (m != null) {
        let end = Math.floor(it.start / 1440) * 1440 + (m % 1440);
        if (end < it.start) end += 1440;
        const dur = Math.round(end - it.start);
        fn = (x) => { x.dur = dur; };
      }
    }
    if (f === 'dur') { const m = v ? U.parseDur(v) : 0; if (m != null && m !== (+s.dur || 0)) fn = (x) => { x.dur = m; }; }
    if (f === 'rest') {
      const m = v ? U.parseDur(v, true) : 0;
      if (m != null && m !== (+(s.leg || {}).rest || 0)) fn = (x) => { x.leg = Object.assign({ mode: 'drive', min: null, km: null }, x.leg, { rest: m }); };
    }
    if (f === 'legmin' && it && it.leg) {
      const L = s.leg || {}, cur = Math.round(it.leg.min);
      if (!v) { if (L.mode !== 'manual' && L.min != null) fn = (x) => { x.leg.min = null; }; }
      else { const m = U.parseDur(v); if (m != null && m !== cur) fn = (x) => { x.leg = Object.assign({ mode: 'drive', min: null, km: null }, x.leg, { min: m }); }; }
    }
    if (f === 'nights') { const n = parseInt(v); if (n >= 1) fn = (x) => { x.nights = Math.min(60, n); }; }
    if (f === 'cost') {
      const c = v ? parseFloat(v.replace(/[$,\s]/g, '')) : 0;
      if (isFinite(c) && c !== (+s.cost || 0)) fn = (x) => { x.cost = Math.max(0, Math.round(c * 100) / 100); };
    }
    // 等焦点移到下一处再重画；重画后焦点会放回去
    setTimeout(() => (fn ? inlineSet(id, fn) : UI.renderList(A.plan)), 0);
  };
  // 可编辑的一段文字；只有选中的那一行才真的能改
  const ed = (f, text, on, title, ph) => `<span class="ed" data-f="${f}"${on ? ' contenteditable="true" spellcheck="false"' : ''}${title ? ` title="${title}"` : ''}${ph ? ` data-ph="${ph}"` : ''}>${esc(text)}</span>`;
  const LOCK_SVG = '<svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true"><path d="M4.6 7.2V5.1a3.4 3.4 0 0 1 6.8 0v2.1" fill="none" stroke="currentColor" stroke-width="1.9"/><rect x="2.6" y="7" width="10.8" height="8" rx="1.8" fill="currentColor"/></svg>';
  // 开始时间前面固定留一个锁的位置：锁定了就显示锁，没锁就空着，排版不变
  const lockSlot = (s) => {
    if (s.fixed == null) return '';
    const when = (s.fixedDate ? U.fmtDate(U.parseYmd(s.fixedDate)) + ' ' : '') + U.fmtTod(s.fixed);
    return `<span class="lk on" title="开始时间锁定在 ${esc(when)}；选中这一行后点锁可以解锁">${LOCK_SVG}</span>`;
  };
  // 费用：有就显示；没有也留着位置，选中这一行时才看得见，点进去就能填
  // 费用：靠右对齐；没有也留着位置，选中这一行时才看得见，点进去就能填
  const costPart = (s, on) => `<span class="cst${+s.cost ? '' : ' ecx'}">${ed('cost', +s.cost ? U.money(s.cost) : '', on, '费用', '$')}</span>`;
  // ▲▼：到下一个 / 上一个整半小时（45m → ▲ 1h、▼ 30m），回车或点别处才保存
  const stepDur = (inp, dir) => {
    const m = U.parseHM(digitsToHM(inp.value)) ?? 0;
    inp.value = durHM(Math.max(0, dir > 0 ? Math.floor(m / 30) * 30 + 30 : Math.ceil(m / 30) * 30 - 30)).replace(':', '');
    paintTime(inp.closest('.tw'));
  };
  // 改某一天的日期：整个行程（含锁定在某天的站）一起平移，天和天之间的关系不变
  const pickDate = (btn, di) => {
    const old = U.dateOf(A.trip.startDate, di);
    const inp = document.createElement('input');
    inp.type = 'date';
    inp.value = U.ymd(old);
    const r = btn.getBoundingClientRect();
    inp.style.cssText = `position:fixed;left:${r.left}px;top:${r.bottom}px;width:${Math.max(r.width, 10)}px;height:1px;opacity:0;border:0;padding:0`;
    document.body.appendChild(inp);
    let done = false;
    const end = () => { if (!done) { done = true; setTimeout(() => inp.remove(), 0); } };
    inp.addEventListener('change', () => {
      const delta = U.dayDiff(U.ymd(old), inp.value);
      end();
      if (!inp.value || !delta) return;
      const sh = (ymd) => U.ymd(U.dateOf(ymd, delta));
      A.commit((t) => {
        t.startDate = sh(t.startDate);
        for (const x of t.stops) if (x.fixedDate) x.fixedDate = sh(x.fixedDate);
      });
      UI.toast(`行程改到 ${U.fmtDate(U.dateOf(A.trip.startDate, 0))} 出发（整体${delta > 0 ? '推后' : '提前'} ${Math.abs(delta)} 天）`, { t: '撤销', fn: A.undo });
    });
    inp.addEventListener('blur', end);
    inp.focus();
    try { inp.showPicker(); } catch (e) { /* 老浏览器：点了会出日历 */ }
  };
  // 每天从住处出发的那段路前面：几点出门。直接改；清空就按默认（第一站锁了时间就倒推）
  const depBox = (it, d) => {
    const p = A.plan.items[A.plan.items.indexOf(it) - 1];
    if (!p || !p.night || p.depart == null) return '';
    const set = A.trip.dayOv && A.trip.dayOv[it.day] && A.trip.dayOv[it.day].start != null;
    return `<span class="dep${set ? ' ov' : ''}" data-day="${it.day}" title="几点从住处出发：直接输数字；清空就恢复自动">出发 ${timeBox('dep', U.fmtTod(p.depart), !A.ro)}</span> · `;
  };
  /* ---------- 小菜单（类别、路段时间的来源） ---------- */
  let pm = null;
  const closePm = () => { if (pm) { pm.remove(); pm = null; } };
  const place = (r) => {
    const w = pm.offsetWidth, hh = pm.offsetHeight;
    let y = r.bottom + 4;
    if (y + hh > innerHeight - 6) y = Math.max(6, r.top - hh - 4);
    pm.style.left = Math.max(6, Math.min(r.left, innerWidth - w - 6)) + 'px';
    pm.style.top = y + 'px';
  };
  UI.pmenu = (anchor, items, key) => {
    closePm();
    const r = anchor.getBoundingClientRect();
    pm = document.createElement('div');
    pm.className = 'pmenu';
    pm.setAttribute('role', 'menu');
    if (key) pm.dataset.k = key;
    let h = '', inGrid = false;
    items.forEach((it, i) => {
      if (it.chip && !inGrid) { h += '<div class="pg">'; inGrid = true; }
      if (!it.chip && inGrid) { h += '</div>'; inGrid = false; }
      if (it === '-') h += '<hr>';
      else if (it.note) h += `<div class="pn">${esc(it.note)}</div>`;
      else h += `<button type="button" role="menuitem" data-i="${i}" class="${it.chip ? 'pc' : ''}${it.on ? ' on' : ''}${it.dan ? ' dan' : ''}">${esc(it.t)}</button>`;
    });
    if (inGrid) h += '</div>';
    pm.innerHTML = h;
    document.body.appendChild(pm);
    pm._a = anchor;
    place(r);
    pm.addEventListener('click', (e) => { const b = e.target.closest('[data-i]'); if (!b) return; const it = items[+b.dataset.i]; closePm(); it.fn(); });
  };
  document.addEventListener('mousedown', (e) => { if (pm && !pm.contains(e.target) && !e.target.closest('[data-ty],[data-lt],[data-unbrk],[data-del]')) closePm(); }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && pm) { e.stopPropagation(); closePm(); } }, true);
  // 列表滚动时菜单跟着那个标签走；标签滚出去了就关掉
  document.addEventListener('scroll', (e) => {
    if (!pm || pm.contains(e.target)) return;
    const a = pm._a;
    if (!a || !a.isConnected) return closePm();
    const r = a.getBoundingClientRect();
    if (r.bottom < 0 || r.top > innerHeight) return closePm();
    place(r);
  }, true);
  // 点类别：换类别、移到备选、复制、删除
  const typeMenu = (el, id) => {
    if (pm && pm.dataset.k === 'ty' + id) return closePm();
    const s = A.stop(id);
    if (!s) return;
    const up = (fn) => A.commit((t) => { const x = t.stops.find((z) => z.id === id); if (x) fn(x); });
    const items = Object.entries(E.TYPES).map(([k, v]) => ({
      t: v.n, chip: true, on: s.type === k,
      fn: () => up((x) => {
        const was = x.type;
        x.type = k;
        if (k === 'lodging' && was !== 'lodging') x.nights = x.nights || 1;
        if (was === 'lodging' && k !== 'lodging' && !x.dur) x.dur = A.trip.settings.defStay || 30;
      }),
    }));
    items.push('-');
    items.push({ t: s.skip ? '加回行程' : '移到备选', fn: () => up((x) => { x.skip = !x.skip; }) }, { t: '复制一份', fn: () => A.duplicate(id) }, { t: '删除', dan: true, fn: () => setTimeout(() => confirmDel(el, id)) });
    UI.pmenu(el, items, 'ty' + id);
  };
  // 删地点前确认一下
  const confirmDel = (el, id) => {
    if (pm && pm.dataset.k === 'del' + id) return closePm();
    const s = A.stop(id);
    if (!s) return;
    UI.pmenu(el, [{ t: s.origin ? '去掉起点' : '删除这个地点', dan: true, fn: () => A.remove(id) }], 'del' + id);
  };
  // 点路段的来源标签（OSRM / Google / 手动…）
  const legMenu = (el, id) => {
    if (pm && pm.dataset.k === 'lt' + id) return closePm();
    const s = A.stop(id), it = findIt(id);
    if (!s || !it || !it.leg) return;
    const L = s.leg || { mode: 'drive' }, manual = L.mode === 'manual';
    const upLeg = (fn) => A.commit((t) => { const x = t.stops.find((z) => z.id === id); if (x) { x.leg = Object.assign({ mode: 'drive', min: null, km: null }, x.leg); fn(x.leg); } });
    const items = [];
    const cur = it.leg.kind || 'drive';
    const setMode = (m) => upLeg((l) => {
      const was = l.mode;
      l.modeSet = true;
      l.mode = m;
      if (m === 'drive' || m === 'walk' || (was === 'drive' && m !== 'drive')) { l.min = null; l.km = null; }
    });
    [['drive', '开车'], ['walk', '步行'], ['fly', '航班'], ['manual', '其他']].forEach(([m, t]) => items.push({ t, chip: true, on: cur === m || (m === 'manual' && cur === 'other'), fn: () => setMode(m) }));
    if ((cur === 'drive' || cur === 'walk') && TP.MapView.googleTimes) items.push({ t: it.leg.state === 'google' || it.leg.g ? '重新从 Google 读' : '从 Google 读', fn: () => TP.MapView.googleTimes([id]) });
    // 手机和网页版读不了 Google（只有电脑上的插件能读）：打开 Google 地图看这一段，看完可以把时间改成 Google 的
    if ((cur === 'drive' || cur === 'walk') && !TP.MapView.googleTimes) {
      const its = A.plan.items, from = it.legFrom || (its[its.indexOf(it) - 1] || {}).s;
      if (from && E.located(from) && E.located(s)) {
        const f = (p) => p.lat.toFixed(6) + ',' + p.lng.toFixed(6);
        const url = `https://www.google.com/maps/dir/?api=1&origin=${f(from)}&destination=${f(s)}&travelmode=${cur === 'walk' ? 'walking' : 'driving'}`;
        items.push({ t: '在 Google 地图里看这段', fn: () => { window.open(url, '_blank', 'noopener'); UI.toast('看完回来，点这段的时间就能改成 Google 的'); } });
      }
    }
    if ((cur === 'drive' || cur === 'walk') && L.min != null) items.push({ t: '不用改过的时间，恢复自动', fn: () => upLeg((l) => { l.min = null; }) });
    UI.pmenu(el, items, 'lt' + id);
  };
  // 停留：后面固定留着 ▲▼ 的位置，改停留时才显示；常用时长浮在下面，不挤动排版
  const QK = [10, 20, 30, 60, 120];
  // 停留和开始/离开时间一样：四个数字格子 + 固定的冒号（时:分），宽度不变，后面的 ▲▼ 就不会跟着挪
  const durHM = (m) => { m = Math.max(0, Math.min(99 * 60 + 59, Math.round(+m || 0))); return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); };
  const durEd = (s, on) => timeBox('dur', durHM(s.dur), on, TIP_DUR) +
    `<span class="stb2"><button type="button" data-step="1" tabindex="-1" aria-label="多半小时">▲</button><button type="button" data-step="-1" tabindex="-1" aria-label="少半小时">▼</button></span>` +
    `<span class="qk">${QK.map((m) => `<button type="button" data-qk="${m}" tabindex="-1">${U.fmtDur(m)}</button>`).join('')}</span>`;
  const digitsToHM = (d) => {
    d = String(d || '').replace(/\D/g, '');
    if (!d) return '';
    if (d.length <= 2) return d + ':00';
    return d.slice(0, -2) + ':' + d.slice(-2);
  };
  const slotsHtml = (d) => {
    const c = (i) => (d[i] != null ? `<span class="td">${d[i]}</span>` : '<span class="td ph">–</span>');
    return c(0) + c(1) + '<span class="tc">:</span>' + c(2) + c(3);
  };
  const tInput = (f, d) => `<input class="ti" data-f="${f}" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="off" spellcheck="false" value="${d}" aria-label="${f === 'start' ? '开始时间' : f === 'dur' ? '停留时长' : '离开时间'}">`;
  const timeBox = (f, hm, on, title) => {
    const d = hm.replace(':', '');
    return `<span class="tw" data-f="${f}" data-v="${d}"${title ? ` title="${title}"` : ''}><span class="tds">${slotsHtml(d)}</span>${on ? tInput(f, d) : ''}</span>`;
  };
  // 按输入框里的数字重画四个格子；正在输入时下一个格子下面画一道线当光标
  const paintTime = (tw) => {
    if (!tw) return;
    const inp = tw.querySelector('.ti');
    const d = inp ? inp.value : tw.dataset.v;
    tw.querySelector('.tds').innerHTML = slotsHtml(d);
    const focused = inp && document.activeElement === inp;
    const all = focused && d.length > 0 && inp.selectionStart === 0 && inp.selectionEnd === d.length;
    tw.classList.toggle('all', !!all);
    if (focused && !all && d.length < 4) tw.querySelectorAll('.td')[d.length].classList.add('cur');
  };
  const T = (abs, day) => { const x = U.fmtT(abs, day); const k = x.indexOf('⁺'); return k < 0 ? [x, ''] : [x.slice(0, k), x.slice(k)]; };

  // 选中/取消选中：只切换样式和可编辑状态，不重画，画面不跳
  UI.markSel = (id) => {
    document.querySelectorAll('#list .stop, #list .leg').forEach((row) => {
      const sel = (row.dataset.id || row.dataset.leg) === id;
      const on = sel && !A.ro; // 只读查看：能选中，不能改
      row.classList.toggle('sel', sel);
      row.querySelectorAll('.ed').forEach((sp) => {
        if (on) { sp.setAttribute('contenteditable', 'true'); sp.spellcheck = false; }
        else sp.removeAttribute('contenteditable');
      });
      row.querySelectorAll('.tw').forEach((tw) => {
        const inp = tw.querySelector('.ti');
        if (on && !inp) tw.insertAdjacentHTML('beforeend', tInput(tw.dataset.f, tw.dataset.v));
        if (!on && inp) inp.remove();
      });
    });
  };

  UI.markDay = (d) => {
    document.querySelectorAll('#list .dh').forEach((x) => x.classList.toggle('sel', d != null && +x.dataset.day === d));
  };

  UI.setTab = (name) => {
    tab = name;
    setTimeout(fitStars, 0);
    document.body.classList.toggle('wide', name === 'table');
    setTimeout(() => TP.MapView.map() && TP.MapView.map().invalidateSize(), 50);
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
    document.querySelectorAll('.tab').forEach((s) => s.classList.toggle('on', s.id === 'tab-' + name));
    if (name === 'table') UI.renderTable(A.plan);
    if (name === 'settings') UI.renderSettings();
  };

  /* ---------- 总渲染 ---------- */
  UI.render = (plan) => {
    const t = A.trip, units = plan.settings.units;
    if (document.activeElement !== $('tripName')) $('tripName').value = t.name;
    const tt = plan.totals;
    const first = plan.days[0], last = plan.days[plan.days.length - 1];
    $('stats').innerHTML = tt.stops
      ? `<span><b>${U.fmtDate(first.date)}</b> – <b>${U.fmtDate(last.date)}</b> · ${tt.days} 天</span><span><b>${tt.stops}</b> 站</span><span>驾车 <b>${U.fmtDur(tt.driveMin)}</b></span><span><b>${U.fmtDist(tt.km, units)}</b></span>${tt.cost ? `<span>费用 <b>${U.money(tt.cost)}</b></span>` : ''}`
      : '<span>还没有站点</span>';
    $('undo').disabled = !A.canUndo();
    $('redo').disabled = !A.canRedo();
    UI.renderList(plan);
    if (tab === 'table') UI.renderTable(plan);
    if (edId) UI.refreshEditor(plan);
  };

  const TIP_START = '改了就锁定这个时间；清空就恢复自动排';
  const TIP_REST = '路上休息、边走边停的时间，会加进到达时间，但不算开车时间；↑↓ 每次加减 15 分钟';
  const TIP_DUR = '停留多久（时:分），只输数字；↑↓ 或右边的小箭头每次加减半小时';
  const timeText = (it, d, on) => {
    const s = it.s;
    const [a, ap] = T(it.start, d.i);
    const st = lockSlot(s) + timeBox('start', a, on, TIP_START) + ap;
    if (s.type === 'lodging') return `<span class="tm">${st}</span> 入住`;
    const last = it === A.plan.items[A.plan.items.length - 1];
    if (!s.dur && !it.leg) return `<span class="tm">${st}</span>`;
    if (!s.dur && it.n > 1) {
      let y = `<span class="tm">${st}</span> ${last || s.type === 'transport' ? '到达' : '路过'}`;
      if (it.wait > 1 && it.wait < 1440) y += ` · 早到 ${U.fmtDur(it.wait)}`;
      return y;
    }
    const [b, bp] = T(it.end, d.i);
    let x = `<span class="tm">${st}–${timeBox('end', b, on, '改离开时间，停留会跟着变')}${bp}</span>`;
    x += ' · 停留 ' + durEd(s, on);
    if (it.wait > 1 && it.wait < 1440) x += ` · 早到 ${U.fmtDur(it.wait)}`;
    return x;
  };
  // 太阳方位小罗盘：上北下南，线指向太阳；单击显示角度
  const DIRS = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
  const compass = (deg, what, k) => {
    if (deg == null) return '';
    const r = (deg * Math.PI) / 180, x = (7 + 5.2 * Math.sin(r)).toFixed(2), y = (7 - 5.2 * Math.cos(r)).toFixed(2);
    const dir = DIRS[Math.round(deg / 45) % 8];
    return `<span class="cmp${openCmp === k ? ' show' : ''}" data-k="${k}" title="${what}方位（单击看角度）"><svg viewBox="0 0 14 14" width="14" height="14" aria-hidden="true"><circle cx="7" cy="7" r="6.3" fill="none" stroke="currentColor" stroke-width="1"/><path d="M7 .9v2" stroke="currentColor" stroke-width="1.4"/><line x1="7" y1="7" x2="${x}" y2="${y}" stroke="#e8a200" stroke-width="1.8" stroke-linecap="round"/><circle cx="${x}" cy="${y}" r="1.6" fill="#e8a200"/></svg><span class="cdeg">${what} ${deg}°（${dir}）</span></span>`;
  };
  // 月相小图标：亮的部分按当晚月相画；单击显示农历和亮度
  const moonIcon = (m, k) => {
    if (!m) return '';
    const p = m.phase, r = 6, rx = (r * Math.abs(Math.cos(2 * Math.PI * p))).toFixed(2);
    const waxing = p < 0.5, gib = (p > 0.25 && p < 0.75);
    // 亮的半边 + 明暗交界的椭圆弧
    const lit = waxing
      ? `M7 1A${r} ${r} 0 0 1 7 13A${rx} ${r} 0 0 ${gib ? 1 : 0} 7 1Z`
      : `M7 1A${r} ${r} 0 0 0 7 13A${rx} ${r} 0 0 ${gib ? 0 : 1} 7 1Z`;
    return `<span class="cmp moon${openCmp === k ? ' show' : ''}" data-k="${k}" title="当晚月相（单击看农历日期）"><svg viewBox="0 0 14 14" width="14" height="14" aria-hidden="true"><circle cx="7" cy="7" r="6.3" fill="#3d4a52" stroke="currentColor" stroke-width="0.8"/><path d="${lit}" fill="#f3e3a1"/></svg><span class="cdeg">${esc(m.lunar)}</span></span>`;
  };
  const GM_SVG = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M8 1.2a4.6 4.6 0 0 0-4.6 4.6c0 3.4 4.6 9 4.6 9s4.6-5.6 4.6-9A4.6 4.6 0 0 0 8 1.2Z" fill="#ea4335"/><circle cx="8" cy="5.8" r="1.8" fill="#fff"/></svg>';
  const gmIcon = (s) => `<a class="gm${s.gmaps ? ' lk2' : ''}" href="${esc(U.gmapsPlace(s))}" target="_blank" rel="noopener" title="${s.gmaps ? '打开存着的 Google 地图地点' : '在 Google 地图里打开（按名字在这个位置附近搜）'}">${GM_SVG}</a>`;
  const warnHtml = (ws) => ws.map((w) => `<div class="w ${w.lvl}">${esc(w.msg)}</div>`).join('');
  // 标星：点亮就是重要的站，灰色是普通的
  const starBtn = (s) => `<button type="button" class="star${s.star ? ' on' : ''}" data-star="${s.id}" title="${s.star ? '取消标星' : '标星：重要'}" aria-label="标星" aria-pressed="${s.star ? 'true' : 'false'}">★</button>`;
  const typeTag = (s) => `<button type="button" class="ty" data-ty="${s.id}" title="点一下换类别、移到备选、复制或删除">${E.TYPES[s.type] ? E.TYPES[s.type].n : '类别'}</button>`;
  const extras = (s) => {
    const a = [];
    if (s.rating) a.push('★'.repeat(s.rating));
    return a.length ? ' · ' + a.join(' · ') : '';
  };

  // 拖动中别重画列表（算路结果回来也先攒着），不然拖着的那一行会被换掉
  let listDrag = false, listPending = false;
  // 日期行上的星标地点：放得下几个就显示几个完整的名字，剩下的用「+N」，悬停看全部
  const fitStars = () => {
    document.querySelectorAll('#list .dh .stars').forEach((el) => {
      const ns = [...el.querySelectorAll('.sn')], more = el.querySelector('.more');
      ns.forEach((n) => { n.hidden = false; });
      more.textContent = '';
      el.classList.add('meas'); // 量的时候名字都不许缩
      let k = ns.length;
      while (k > 1 && el.scrollWidth > el.clientWidth + 1) { k--; ns[k].hidden = true; more.textContent = '+' + (ns.length - k); }
      el.classList.remove('meas'); // 只剩一个还放不下：这一个用省略号
    });
  };
  if (window.ResizeObserver) new ResizeObserver(U.debounce(() => fitStars(), 80)).observe(document.body);
  UI.renderList = (plan) => {
    if (listDrag) { listPending = true; return; }
    if (foldTrip !== A.trip.id) { foldTrip = A.trip.id; folded = new Set(U.store.get('tp.fold.' + A.trip.id, [])); }
    const list = $('list'), units = plan.settings.units, h = [];
    if (A.ro && !A.trip.stops.length) {
      // 只读查看、对方现在没有分享任何方案
      list.innerHTML = `<div class="empty"><b>现在没有分享给你的行程</b>对方分享以后，这里会自动出现。<br><br><button class="btn" id="roExit2">退出查看</button></div>`;
      $('roExit2').onclick = () => A.exitView();
      return;
    }
    if (!A.trip.stops.length) {
      h.push(`<div class="empty"><b>从地图开始</b>在地图上方搜地点，或者直接在地图上点一下，就能把它加进行程。<br><br><button class="btn" id="loadSample">打开示例行程</button></div>`);
    }
    const hasOrigin = plan.items.some((it) => it.origin);
    if (!hasOrigin && plan.items.length) h.push(`<div class="ostub org${A.originMode ? ' on' : ''}" data-setorigin="1"><span class="h"></span><span class="pin sq">起</span><div><div class="nm">${A.originMode ? '在地图上选起点' : '设置起点'}</div></div>${A.originMode ? '<button type="button" class="lnk cx" data-setorigin="1">取消</button>' : ''}</div>`);
    for (const d of plan.days) {
      const c = A.colorOf(d.i);
      // 当天导航：从前一晚住的地方出发；当天坐了航班就从落地的地方算起
      let seg = 0;
      d.items.forEach((it, k) => { if (it.leg && it.leg.state === 'manual') seg = k; });
      const pts = d.items.slice(seg).map((it) => it.s);
      const flewIn = d.items[seg] && d.items[seg].leg && d.items[seg].leg.state === 'manual';
      const before = flewIn ? null : plan.items.filter((it) => it.day < d.i).pop();
      const home = d.items[seg] && d.items[seg].legFrom;
      const route = home && seg === 0 ? [home, ...pts] : before ? [before.s, ...pts] : pts;
      const nav = route.length ? `<a href="${esc(U.gmapsDir(route))}" target="_blank" rel="noopener" title="在 Google 地图里打开这一天">导航</a>` : '';
      const fd = folded.has(d.i), F = fd ? ' fold' : '';
      h.push(`<div class="dh${fd ? ' folded' : ''}${A.selDay === d.i ? ' sel' : ''}" data-day="${d.i}"${d.brk ? ` data-brk="${d.brk}"` : ''} style="--c:${c}"><span class="dhh" title="拖动整天">⋮⋮</span>${d.i > 0 ? `<button type="button" class="addday" data-addday="${d.i}" title="在这天前面插入一天" aria-label="在这天前面插入一天">+</button>` : ''}<div class="t"><button class="fb" data-fold="${d.i}" title="折叠 / 展开这一天" aria-label="折叠或展开第${d.i + 1}天"><svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true"><path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button><b>第${d.i + 1}天</b><button type="button" class="d" data-date="${d.i}" title="点一下改日期：整个行程跟着前后挪">${U.fmtDate(d.date)}</button>${(() => { const st = d.items.filter((x) => x.s.star && !x.s.origin).map((x) => x.s.name); return st.length ? `<span class="stars" title="${esc(st.join('、'))}"><i>★</i>${st.map((n) => `<span class="sn">${esc(n)}</span>`).join('')}<b class="more"></b></span>` : ''; })()}<span class="acts">${nav}${(() => { const ub = d.brk || (d.i === 0 && plan.days[1] && plan.days[1].brk); return ub ? `<button type="button" class="lnk ub" data-unbrk="${ub}" data-di="${d.i}" title="删掉这一天" aria-label="删掉这一天">×</button>` : '<span class="ub ph" aria-hidden="true">×</span>'; })()}</span></div>` +
        `<div class="m">${d.driveMin ? `<span>驾车 ${U.fmtDur(d.driveMin)}</span><span>${U.fmtDist(d.km, units)}</span>` : ''}${d.rise != null ? `<span>日出 ${U.fmtTod(d.rise)}${compass(d.riseAz, '日出', 'r' + d.i)} · 日落 ${U.fmtTod(d.set)}${compass(d.setAz, '日落', 's' + d.i)} · 月相${moonIcon(d.moon, 'm' + d.i)}</span>` : ''}</div>${(() => { const h = d.items.filter((x) => x.s.type === 'lodging').pop(); return h ? `<div class="stayn" title="${esc(h.s.name)}">${esc(h.s.name)}</div>` : ''; })()}${warnHtml(d.warn)}</div>`);
      if (!d.items.length) h.push(`<div class="night${d.brk ? ' dropz' : ''}${F}" data-d="${d.i}" style="--c:${c}">${d.stay ? '续住 ' + esc(d.stay.s.name) + '，这天没有安排移动' : '还没有安排'}</div>`);
      for (const it of d.items) {
        if (it.leg) {
          const st = it.leg.state;
          const kd = it.leg.kind;
          const tag = st === 'manual' ? (kd === 'fly' ? '航班' : kd === 'walk' ? (it.leg.g ? '步行 · Google' : '步行') : '其他') : st === 'override' ? '改过时间' : st === 'pending' ? '算路中…' : st === 'est' ? '估算' : st === 'google' ? (it.leg.detour ? 'Google · 线是示意' : 'Google') : 'OSRM';
          const dist = (st === 'manual' && it.leg.kind === 'other' && it.s.leg && it.s.leg.km == null ? '' : ' · ' + U.fmtDist(it.leg.km, units)) +
            (it.tzShift ? `<span class="tzs" title="两地时差，到达时间已经按当地时间显示"> · 时差 ${it.tzShift > 0 ? '+' : '−'}${U.fmtDur(Math.abs(it.tzShift))}</span>` : '');
          const lon = it.s.id === A.sel && !A.ro, rest = it.leg.rest || 0;
          const restPart = rest
            ? ` · 途中停留 ${ed('rest', U.fmtDur(rest), lon, TIP_REST)}`
            : `<span class="ecx"> · 途中停留 ${ed('rest', '', lon, TIP_REST, '0m')}</span>`;
          h.push(`<div class="leg${lon ? ' sel' : ''}${it.scenicLeg ? '' : ' nt'}${F}" data-d="${d.i}" data-leg="${it.s.id}" style="--c:${c}"><button type="button" class="ins" data-ins="${it.s.id}" title="在这两站之间插入一个地点" aria-label="在这里插入地点">+</button>${depBox(it, d)}${ed('legmin', U.fmtDur(it.leg.min), lon, '改这段的时间；清空就恢复自动')}${dist}${restPart}<button type="button" class="tag" data-lt="${it.s.id}" title="时间从哪来；点一下可以从 Google 读、改成手动">${tag}</button></div>`);
        }
        const s = it.s;
        const on = s.id === A.sel && !A.ro;
        if (it.origin) {
          h.push(`<div class="stop origin${on ? ' sel' : ''}${F}" data-d="${d.i}" data-id="${s.id}" style="--c:${c}"><button type="button" class="del" data-del="${s.id}" title="去掉起点" aria-label="去掉起点">×</button><span class="h"></span><span class="pin sq nt">起</span><div><div class="nm">${ed('name', s.name, on)}${gmIcon(s)}</div><div class="mt">起点${A.ro ? '' : ' · <button type="button" class="lnk" data-setorigin="1">换一个</button>'}</div></div></div>`);
          continue;
        }
        h.push(`<div class="stop${on ? ' sel' : ''}${F}" data-d="${d.i}" data-id="${s.id}" style="--c:${c}"><button type="button" class="del" data-del="${s.id}" title="删除（可以撤销）" aria-label="删除">×</button><span class="h" title="拖动排序">⋮⋮</span><span class="pin${s.type === 'lodging' ? ' sq' : ''}${E.scenic(s.type) ? '' : ' nt'}">${it.lbl}</span><div><div class="nm">${ed('name', s.name, on)}${typeTag(s)}${gmIcon(s)}${starBtn(s)}</div><div class="mt">${costPart(s, on)}${timeText(it, d, on)}${extras(s)}</div>${warnHtml(it.warn)}</div></div>`);
        if (it.autoNight) {
          h.push(`<div class="night${F}" data-d="${d.i}" style="--c:${c}">后面的安排当天排不下，要在这附近过夜，第二天 ${U.fmtT(it.depart, d.i + 1)} 出发。<button class="btn" data-addlodge="${s.id}" style="padding:1px 8px;font-size:12px">找附近住宿</button></div>`);
        }
      }
    }
    const lastD = plan.days[plan.days.length - 1];
    if (plan.items.length && lastD && lastD.items.length) h.push(`<div class="ostub newday" data-newday="1"><span class="h"></span><span class="pin">+</span><div><div class="nm">新的一天</div></div></div>`);
    if (!A.ro) h.push(`<div class="sep" id="skipSep">备选 · ${plan.skipped.length}<small>拖到上面就加进行程，拖到这里就先不去</small></div>`);
    else if (plan.skipped.length) h.push(`<div class="sep" id="skipSep">备选 · ${plan.skipped.length}</div>`);
    for (const s of plan.skipped) {
      const loc = E.located(s);
      const on = s.id === A.sel && !A.ro;
      h.push(`<div class="stop${on ? ' sel' : ''}" data-id="${s.id}"><button type="button" class="del" data-del="${s.id}" title="删除（可以撤销）" aria-label="删除">×</button><span class="h" title="拖动排序">⋮⋮</span><span class="pin sk">${loc ? '备' : '?'}</span><div><div class="nm">${ed('name', s.name, on)}${typeTag(s)}${loc ? gmIcon(s) : ''}</div><div class="mt">${loc ? costPart(s, on) + (s.type === 'lodging' ? '住宿' : '停留 ' + durEd(s, on)) + extras(s) : '<span class="w err">还没定位：双击打开后搜索，或在地图上点位置</span>'}</div></div></div>`);
    }
    const ae = document.activeElement;
    const keep = ae && list.contains(ae) && ae.classList.contains('ed') && ae.isContentEditable
      ? { id: rowId(ae), f: ae.dataset.f, text: ae.textContent, orig: ae.dataset.orig, c: caretGet(ae) }
      : null;
    const keepT = ae && list.contains(ae) && ae.classList.contains('ti')
      ? { id: ae.closest('.dt,.dep') ? 'day' + ae.closest('.dt,.dep').dataset.day : ae.closest('.stop').dataset.id, f: ae.dataset.f, v: ae.value, orig: ae.dataset.orig }
      : null;
    list.innerHTML = h.join('');
    fitStars();
    if (keepT) {
      const inp = keepT.id.startsWith('day')
        ? list.querySelector(`.dep[data-day="${keepT.id.slice(3)}"] .tw[data-f="${keepT.f}"] .ti`)
        : list.querySelector(`.stop[data-id="${keepT.id}"] .tw[data-f="${keepT.f}"] .ti`);
      if (inp) {
        const dirty = keepT.v !== keepT.orig;
        inp.focus({ preventScroll: true });
        if (dirty) { inp.value = keepT.v; inp.dataset.orig = keepT.orig; }
        paintTime(inp.closest('.tw'));
      }
    }
    if (keep) {
      const el = list.querySelector(`.stop[data-id="${keep.id}"] .ed[data-f="${keep.f}"], .leg[data-leg="${keep.id}"] .ed[data-f="${keep.f}"]`);
      if (el && el.isContentEditable) {
        const dirty = keep.orig != null && keep.text !== keep.orig;
        if (dirty) el.textContent = keep.text;
        el.focus({ preventScroll: true });
        el.dataset.orig = dirty ? keep.orig : el.textContent;
        caretSet(el, keep.c);
      }
    }
  };

  UI.scrollToStop = (id) => {
    let el = document.querySelector(`#list .stop[data-id="${id}"]`);
    // 在地图上点了折叠起来那天的点：先把那天展开
    if (el && el.classList.contains('fold')) { const b = document.querySelector(`#list [data-fold="${el.dataset.d}"]`); if (b) b.click(); el = document.querySelector(`#list .stop[data-id="${id}"]`); }
    if (el) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };

  /* ---------- 编辑面板 ---------- */
  UI.editing = () => edId;
  UI.closeEditor = () => {
    edId = null;
    $('editor').hidden = true;
  };

  // 详情页只放列表里放不下的：名称、备注（住宿多一个预订信息）。其他都在列表里直接改
  UI.openEditor = (id) => {
    const s = A.stop(id);
    if (!s) return UI.closeEditor();
    edId = id;
    const ed = $('editor');
    ed.hidden = false;
    const lod = s.type === 'lodging';
    ed.innerHTML = `
      <div class="eh"><button class="ib" id="edBack">← 返回</button><span class="sub" id="edSub"></span>
        <button class="ib" id="edPrev" title="上一站" aria-label="上一站">↑</button><button class="ib" id="edNext" title="下一站" aria-label="下一站">↓</button></div>
      <div class="eb">
        <input id="f-name" class="ttl" value="${esc(s.name)}" autocomplete="off" aria-label="名称">
        ${E.located(s) ? '' : `<div class="box"><h4>还没定位</h4><div class="row"><button class="btn pri" id="edLocate">用名称搜索</button></div><p class="muted">也可以在地图上点一下，选「把这一站移到这里」。</p></div>`}
        ${lod ? `<textarea id="f-booking" class="note" placeholder="预订信息：确认号、取消政策……" aria-label="预订信息">${esc(s.booking)}</textarea>` : ''}
        <textarea id="f-notes" class="note" placeholder="备注" aria-label="备注">${esc(s.notes)}</textarea>
        ${s.link ? `<a class="elink" href="${esc(s.link)}" target="_blank" rel="noopener">${esc(s.link.replace(/^https?:\/\/(www\.)?/, '').slice(0, 70))}</a>` : ''}
      </div>`;
    const up = (fn, key) => A.commit((t) => { const x = t.stops.find((z) => z.id === id); if (x) fn(x); }, key && key + id);
    const bindIn = (fid, fn) => { const el = $(fid); if (el) el.addEventListener('input', () => up((x) => fn(x, el.value), fid)); };
    $('edBack').onclick = () => UI.closeEditor();
    $('edPrev').onclick = () => A.stepSel(-1);
    $('edNext').onclick = () => A.stepSel(1);
    bindIn('f-name', (x, v) => { x.name = v; });
    bindIn('f-booking', (x, v) => { x.booking = v; });
    bindIn('f-notes', (x, v) => { x.notes = v; });
    // 备注框跟着内容长高，不出现小滚动条
    const grow = (el) => { if (!el) return; el.style.height = 'auto'; el.style.height = Math.max(el.scrollHeight + 2, el.id === 'f-notes' ? 160 : 70) + 'px'; };
    ['f-notes', 'f-booking'].forEach((k) => { const el = $(k); if (el) { grow(el); el.addEventListener('input', () => grow(el)); } });
    // 改了名字（离开输入框时）：和列表一样，搜到新位置就问要不要挪过去
    const nm = $('f-name');
    nm.addEventListener('focus', () => { nm.dataset.orig = nm.value; });
    nm.addEventListener('change', () => { const v = nm.value.trim(); if (v && v !== nm.dataset.orig) A.suggestMove(id, v); });
    const loc = $('edLocate');
    if (loc) loc.onclick = () => A.locateByName(id);
    UI.refreshEditor(A.plan);
  };

  // 每次重算后只更新顶上那行「第几站 · 哪天 · 几点」
  UI.refreshEditor = (plan) => {
    if (!edId) return;
    const s = A.stop(edId);
    if (!s) return UI.closeEditor();
    const it = plan.items.find((x) => x.s.id === edId);
    const sub = $('edSub');
    if (it) {
      const d = plan.days[it.day];
      if (it.origin) { sub.textContent = '起点 · 第1天从这里出发'; return; }
      sub.textContent = `${it.lbl} · 第${it.day + 1}天 ${U.fmtDate(d.date)} · ${s.type === 'lodging' ? U.fmtT(it.start, d.i) + ' 入住' : U.fmtT(it.start, d.i) + '–' + U.fmtT(it.end, d.i)}`;
    } else sub.textContent = E.located(s) ? '备选（不在行程里）' : '备选 · 还没定位';
  };

  /* ---------- 某一天的出发/收工时间 ---------- */
  UI.dayTimes = async (d) => {
    const pd = A.plan.days[d];
    const r = await UI.dialog({
      title: `第${d + 1}天 ${U.fmtDate(pd.date)} 的时间`,
      html: `<div class="g2"><label class="f"><span>出发</span><input type="time" id="dt-s" value="${U.fmtTod(pd.sodStart)}"></label><label class="f"><span>收工</span><input type="time" id="dt-e" value="${U.fmtTod(pd.sodEnd)}"></label></div><p class="muted">只改这一天。其他天用「设置」里的默认时间。</p>`,
      buttons: [
        { t: '恢复默认', v: 'reset' },
        { t: '取消', v: null },
        { t: '保存', pri: true, get: (dl) => ({ start: U.parseHM(dl.querySelector('#dt-s').value), end: U.parseHM(dl.querySelector('#dt-e').value) }) },
      ],
    });
    if (!r) return;
    A.commit((t) => {
      t.dayOv = t.dayOv || {};
      if (r === 'reset') delete t.dayOv[d];
      else t.dayOv[d] = { start: r.start, end: r.end };
    });
  };

  /* ---------- 日程表 ---------- */
  UI.renderTable = (plan) => {
    const units = plan.settings.units;
    const h = [`<table><thead><tr><th>到达</th><th>离开</th><th>地点</th><th>类型</th><th>停留</th><th>车程</th><th>距离</th><th>费用</th><th>备注</th></tr></thead><tbody>`];
    for (const d of plan.days) {
      const c = A.colorOf(d.i);
      h.push(`<tr class="dr" style="--c:${c}"><td colspan="9">第${d.i + 1}天 · ${U.fmtDate(d.date)}${d.driveMin ? ` · 驾车 ${U.fmtDur(d.driveMin)} · ${U.fmtDist(d.km, units)}` : ''}${d.set != null ? ` · 日落 ${U.fmtTod(d.set)}` : ''}${d.stay ? ' · 续住 ' + esc(d.stay.s.name) : ''}</td></tr>`);
      for (const it of d.items) {
        const s = it.s, lod = s.type === 'lodging';
        h.push(`<tr><td class="n">${U.fmtT(it.start, d.i)}</td><td class="n">${lod ? (it.depart != null ? '住' + it.nights + '晚' : '') : U.fmtT(it.end, d.i)}${it.autoNight ? '<br>需过夜' : ''}</td><td><b>${it.lbl}</b> ${esc(s.name)}${s.link ? ` <a href="${esc(s.link)}" target="_blank" rel="noopener">链接</a>` : ''}</td><td>${E.TYPES[s.type].n}</td><td class="n">${lod ? '' : U.fmtDur(s.dur)}</td><td class="n">${it.leg ? U.fmtDur(it.leg.min) : ''}</td><td class="n">${it.leg ? U.fmtDist(it.leg.km, units) : ''}</td><td class="n">${U.money(s.cost)}</td><td class="nt">${esc([s.notes, s.booking].filter(Boolean).join('\n'))}</td></tr>`);
      }
    }
    if (plan.skipped.length) {
      h.push(`<tr class="dr" style="--c:#999"><td colspan="9">备选</td></tr>`);
      for (const s of plan.skipped) h.push(`<tr><td></td><td></td><td>${esc(s.name)}</td><td>${E.TYPES[s.type].n}</td><td class="n">${s.type === 'lodging' ? '' : U.fmtDur(s.dur)}</td><td></td><td></td><td class="n">${U.money(s.cost)}</td><td class="nt">${esc(s.notes)}</td></tr>`);
    }
    h.push(`</tbody><tfoot><tr><td colspan="5"><b>合计</b> ${plan.totals.days} 天 · ${plan.totals.stops} 站</td><td class="n"><b>${U.fmtDur(plan.totals.driveMin)}</b></td><td class="n"><b>${U.fmtDist(plan.totals.km, units)}</b></td><td class="n"><b>${U.money(plan.totals.cost)}</b></td><td></td></tr></tfoot></table>`);
    $('table').innerHTML = h.join('');
  };

  /* ---------- 设置 ---------- */
  UI.renderSettings = () => {
    if (A.ro) {
      $('settings').innerHTML = `<h3>只读</h3><p class="muted">这是分享给你的行程，只能看，不能改。行程更新了这里会自动跟着变。</p>
        <div class="row"><button class="btn" id="ro-exit">退出查看</button></div>`;
      $('ro-exit').onclick = () => A.exitView();
      return;
    }
    const t = A.trip, st = Object.assign(E.defaults(), t.settings), u = st.units;
    const num = (km) => (km ? Math.round(U.toUnits(km, u)) : 0);
    const tzs = U.TZS.slice();
    if (st.tz && !tzs.some((z) => z[0] === st.tz)) tzs.unshift([st.tz, st.tz]);
    const others = A.trips.filter((x) => x.id !== t.id);
    $('settings').innerHTML = `
      <h3>同步</h3>
      <div id="sync"></div>
      <h3>行程</h3>
      <label class="f"><span>出发日期</span><input type="date" id="s-date" value="${esc(t.startDate)}"></label>
      <label class="f"><span>早上默认几点离开住处（第二天第一站锁了时间的话，按那个时间倒推，不用管这里）</span><input type="time" id="s-ds" value="${U.fmtTod(st.dayStart)}"></label>
      <label class="f"><span>行程的主要时区（每一站的时间都按它所在地的当地时间显示，跨时区自动换算；这里只影响按哪个时区划分「第几天」）</span><select id="s-tz">${tzs.map(([z, n]) => `<option value="${esc(z)}"${z === st.tz ? ' selected' : ''}>${esc(n)} · ${esc(z)}</option>`).join('')}</select></label>
      <h3>开车</h3>
      <div class="g2">
        <label class="f"><span>距离单位</span><select id="s-units"><option value="mi"${u === 'mi' ? ' selected' : ''}>英里 mi</option><option value="km"${u === 'km' ? ' selected' : ''}>公里 km</option></select></label>
        <label class="f"><span>车程系数</span><select id="s-speed">${[[0.9, '比导航快 10%'], [1, '跟导航一样'], [1.1, '比导航慢 10%'], [1.2, '慢 20%'], [1.3, '慢 30%'], [1.5, '慢 50%']].map(([v, n]) => `<option value="${v}"${+st.speed === v ? ' selected' : ''}>${n}</option>`).join('')}</select></label>
        <label class="f"><span>新加的点默认停留</span><input id="s-stay" value="${U.fmtHMM(st.defStay)}"></label>
        <label class="f"><span>油箱续航（${u}，0 = 不提醒）</span><input id="s-fuel" inputmode="numeric" value="${num(st.fuelKm)}"></label>
        <label class="f"><span>每天最多开车（时:分，0 = 不限）</span><input id="s-maxd" value="${U.fmtHMM(st.maxDriveMin)}"></label>
        <label class="f"><span>每天最远（${u}，0 = 不限）</span><input id="s-maxkm" inputmode="numeric" value="${num(st.maxKm)}"></label>
      </div>
      <div class="row"><button class="btn" id="s-retry">重算失败的路段</button></div>
      <h3>对比方案</h3>
      <label class="f"><span>在地图上用灰色虚线叠加另一个方案</span><select id="s-cmp"><option value="">不叠加</option>${others.map((x) => `<option value="${x.id}"${A.compareId === x.id ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
      <h3>用到的免费服务</h3>
      <p class="muted">底图 Esri（街道、卫星、地形）；算路 OSRM 公共服务器（OpenStreetMap 数据）；搜地点 Photon（komoot）；附近的点 Overpass API；日出日落 SunCalc。公共服务有频率限制，偶尔会慢或失败，失败的路段会先按直线估算。</p>`;
    const set = (fn, key) => A.commit((tt) => { tt.settings = Object.assign(E.defaults(), tt.settings); fn(tt.settings, tt); }, key);
    const on = (id, ev, fn) => $(id).addEventListener(ev, (e) => fn(e.target.value));
    on('s-date', 'change', (v) => v && set((s, tt) => { tt.startDate = v; }));
    on('s-ds', 'change', (v) => { const m = U.parseHM(v); if (m != null) set((s) => { s.dayStart = m; }); });
    on('s-tz', 'change', (v) => set((s) => { s.tz = v; }));
    on('s-units', 'change', (v) => { set((s) => { s.units = v; }); UI.renderSettings(); });
    on('s-speed', 'change', (v) => set((s) => { s.speed = +v; }));
    on('s-stay', 'input', (v) => { const m = U.parseHM(v); if (m != null) set((s) => { s.defStay = m; }, 'defstay'); });
    on('s-fuel', 'input', (v) => set((s) => { s.fuelKm = U.fromUnits(+v || 0, u); }, 'fuel'));
    on('s-maxd', 'input', (v) => { const m = U.parseHM(v); set((s) => { s.maxDriveMin = m || 0; }, 'maxd'); });
    on('s-maxkm', 'input', (v) => set((s) => { s.maxKm = U.fromUnits(+v || 0, u); }, 'maxkm'));
    on('s-cmp', 'change', (v) => A.setCompare(v || null));
    $('s-retry').onclick = () => { TP.Router.retryFailed(); A.render(); UI.toast('正在重新算路'); };
    UI.renderSync();
  };

  /* ---------- 同步 ---------- */
  const SY = () => TP.Sync;
  const ago = (t) => {
    const s = (Date.now() - t) / 1000;
    return s < 60 ? '刚刚' : s < 3600 ? Math.floor(s / 60) + ' 分钟前' : s < 86400 ? Math.floor(s / 3600) + ' 小时前' : U.fmtDate(new Date(t));
  };
  const syncLine = () => {
    const S = SY(), c = S.cfg();
    const st = S.state;
    const dot = st === 'err' ? 'err' : st === 'offline' ? 'off' : st === 'busy' ? 'busy' : 'ok';
    const txt = st === 'err' || st === 'offline' ? S.msg : st === 'busy' ? '正在同步…' : S.last ? '已同步 · ' + ago(S.last) : '已连上';
    return `<span class="sdot ${dot}"></span><span class="stx">${esc(txt)}</span><span class="srepo">${esc(c.owner + '/' + c.repo)}</span>`;
  };
  UI.renderSync = () => {
    const box = $('sync');
    if (!box || !SY()) return;
    if (!SY().on()) {
      box.innerHTML = `<p class="muted">在电脑和手机之间同步行程，存在你自己的 GitHub 私有仓库里。</p>
        <div class="row"><button class="btn" id="sy-pwin" hidden>输入密码</button><button class="btn pri" id="sy-set">设置同步</button></div>`;
      $('sy-set').onclick = () => UI.syncSetup();
      Promise.all([SY().vault(), TP.Share ? TP.Share.index().catch(() => null) : null]).then(([v, idx]) => {
        const b = $('sy-pwin');
        if ((!v && !idx) || !b) return;
        b.hidden = false; b.classList.add('pri'); $('sy-set').classList.remove('pri');
        b.onclick = () => UI.syncUnlock(v, null, false, idx);
      });
      return;
    }
    const bad = SY().state === 'err' && /令牌/.test(SY().msg);
    box.innerHTML = `<div class="sline" id="sy-line">${syncLine()}</div>
      <div class="row">${bad ? '<button class="btn pri" id="sy-re">重新连接</button>' : ''}<button class="btn" id="sy-qr">在手机上打开</button><button class="btn" id="sy-now">立即同步</button><button class="btn" id="sy-off">断开</button></div>
      <h3>给朋友看</h3><div id="share" class="shbox"></div>`;
    UI.renderShare();
    if (bad) $('sy-re').onclick = () => UI.syncSetup();
    $('sy-qr').onclick = () => UI.syncQr();
    $('sy-now').onclick = () => SY().sync();
    $('sy-off').onclick = async () => {
      const ok = await UI.dialog({ title: '断开同步', html: '<p>这台设备上的行程都留着，只是不再和其他设备同步。</p>', buttons: [{ t: '取消', v: false }, { t: '断开', v: true, dan: true }] });
      if (ok) { SY().disconnect(); UI.renderSync(); }
    };
  };
  UI.onSync = () => {
    if (!$('tab-settings') || !$('tab-settings').classList.contains('on')) return;
    if (document.activeElement && document.activeElement.closest && document.activeElement.closest('#settings')) return;
    UI.renderSettings();
  };
  setInterval(() => { const l = $('sy-line'); if (l && SY() && SY().on()) l.innerHTML = syncLine(); UI.syncPill(); }, 30000);
  // 标题栏的小提示：只在没同步上的时候出现（离线、出错），平时什么都不显示。放在方案名同一行，不改变高度
  const short = (t) => {
    if (!t) return '';
    const s = (Date.now() - t) / 1000;
    return s < 120 ? '刚刚' : s < 3600 ? Math.floor(s / 60) + ' 分钟前' : s < 86400 ? Math.floor(s / 3600) + ' 小时前' : Math.floor(s / 86400) + ' 天前';
  };
  UI.syncPill = () => {
    let p = $('syncPill');
    if (!p) {
      const undo = $('undo');
      if (!undo) return;
      p = document.createElement('button');
      p.id = 'syncPill'; p.className = 'spill'; p.hidden = true; p.type = 'button';
      p.onclick = () => { const b = document.querySelector('#tabs button[data-tab="settings"]'); if (b) b.click(); if (TP.Sheet && TP.Sheet.cur() === 0) TP.Sheet.to(1); };
      undo.before(p);
    }
    const S = SY();
    const st = S && S.on() ? S.state : 'off';
    if (st !== 'offline' && st !== 'err') { p.hidden = true; return; }
    const when = short(S.last);
    p.classList.toggle('err', st === 'err');
    p.textContent = st === 'err' ? '同步出错' : '离线' + (when ? ' · ' + when + '同步' : '');
    p.title = st === 'err' ? S.msg : '没网：看到的是' + (when ? when : '上次') + '同步的版本，联网后自动同步';
    p.hidden = false;
  };
  if (TP.Sync) TP.Sync.onState((st, was) => {
    const l = $('sy-line');
    if (l && SY().on()) { if ((st === 'err') !== (was === 'err')) UI.renderSync(); else l.innerHTML = syncLine(); }
    UI.syncPill();
    if (st === 'err' && was !== 'err') UI.toast(SY().msg);
  });

  UI.syncSetup = async (err, tok) => {
    const S = SY();
    const repoUrl = 'https://github.com/new?name=' + S.REPO + '&visibility=private&description=' + encodeURIComponent('TravelPlan 行程数据');
    const tokUrl = 'https://github.com/settings/personal-access-tokens/new?name=TravelPlan&description=' + encodeURIComponent('TravelPlan 同步行程') + '&expires_in=none&contents=write';
    const token = await UI.dialog({
      title: '设置同步',
      html: `<ol class="steps">
        <li><a href="${repoUrl}" target="_blank" rel="noopener">建一个私有仓库</a><small>名字和「私有」都填好了，直接点 Create repository</small></li>
        <li><a href="${tokUrl}" target="_blank" rel="noopener">建一个令牌</a><small>Repository access 选 Only select repositories → 勾上 ${S.REPO} 和 ${S.CODE_REPO}，点 Generate token，复制</small></li>
        <li>粘贴令牌<input class="in" id="sy-tok" autocomplete="off" spellcheck="false" placeholder="github_pat_…" value="${esc(tok || '')}"></li>
      </ol>${err ? `<p class="err">${esc(err)}</p>` : ''}`,
      buttons: [{ t: '取消', v: null }, { t: '连接', pri: true, get: (d) => d.querySelector('#sy-tok').value }],
      onOpen: (d) => { const i = d.querySelector('#sy-tok'); i.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); d.querySelector('.btn.pri').click(); } }); },
    });
    if (token == null) return;
    try {
      UI.toast('正在连接…');
      await S.connect(token);
      UI.renderSync();
      UI.toast('同步已开启');
    } catch (e) {
      UI.syncSetup(e.message || String(e), token);
    }
  };

  const pwInput = (id, ph, auto) => `<input class="in" id="${id}" type="password" autocomplete="${auto}" placeholder="${ph}" spellcheck="false">`;
  const enterSubmits = (d, id) => {
    const i = d.querySelector('#' + id);
    i.focus();
    i.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); d.querySelector('.btn.pri').click(); } });
  };
  // 在手机上打开：固定网址，打开后输入同步密码
  UI.syncQr = async () => {
    const S = SY();
    const v = await S.vault();
    if (!v) return UI.syncSetPw(null, null, true);
    const url = S.appUrl();
    const again = await UI.dialog({
      title: '在手机上打开',
      html: `<div class="qr">${S.qrSvg(url)}</div>
        <p class="url">${esc(url.replace(/^https:\/\//, ''))}</p>
        <p class="muted">打开后输入同步密码就连上了，再添加到主屏幕。</p>`,
      buttons: [{ t: '改同步密码', v: 'pw' }, { t: '好', v: null, pri: true }],
    });
    if (again === 'pw') UI.syncSetPw();
  };
  // 设 / 改同步密码
  UI.syncSetPw = async (err, val, thenQr) => {
    const S = SY();
    const pw = await UI.dialog({
      title: '设同步密码',
      html: `<p class="muted">以后任何设备打开 ${esc(S.appUrl().replace(/^https:\/\//, ''))}，输入这个密码就能连上同步。</p>
        <input class="in" id="sy-pw" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="至少 ${S.MIN_PW} 位，别用纯数字" value="${esc(val || '')}">${err ? `<p class="err">${esc(err)}</p>` : ''}`,
      buttons: [{ t: '取消', v: null }, { t: '保存', pri: true, get: (d) => d.querySelector('#sy-pw').value }],
      onOpen: (d) => enterSubmits(d, 'sy-pw'),
    });
    if (pw == null) return;
    const w = S.weak(pw);
    if (w) return UI.syncSetPw(w, pw, thenQr);
    try {
      UI.toast('正在保存…');
      await S.setPassword(pw);
    } catch (e) {
      if (e.message === 'noaccess') {
        await UI.dialog({
          title: '令牌还差一个权限',
          html: `<p>同步密码要存到 <b>${esc(S.CODE_REPO)}</b> 仓库，令牌现在只能写 ${esc(S.cfg().repo)}。</p>
            <ol class="steps"><li><a href="https://github.com/settings/personal-access-tokens" target="_blank" rel="noopener">打开令牌列表</a>，点 TravelPlan<small>Repository access 里再勾上 ${esc(S.CODE_REPO)}，点 Update</small></li><li>回来再点一次保存</li></ol>`,
          buttons: [{ t: '好', v: true, pri: true }],
        });
        return UI.syncSetPw(null, pw, thenQr);
      }
      return UI.syncSetPw(e.message || String(e), pw, thenQr);
    }
    UI.toast('同步密码设好了，一两分钟后生效');
    if (thenQr) UI.syncQr();
  };
  // 没连上的设备：输入密码。同步密码 → 完整版；分享密码 → 只读查看
  UI.syncUnlock = async (vault, err, auto, idx) => {
    const pw = await UI.dialog({
      title: '输入密码',
      html: `${pwInput('sy-pw2', '密码', 'current-password')}${err ? `<p class="err">${esc(err)}</p>` : ''}`,
      buttons: [{ t: auto ? '不用了' : '取消', v: null }, { t: '打开', pri: true, get: (d) => d.querySelector('#sy-pw2').value }],
      onOpen: (d) => enterSubmits(d, 'sy-pw2'),
    });
    if (pw == null) { if (auto) SY().skipAsk(); return; }
    UI.toast('正在打开…');
    try {
      if (vault) {
        try {
          await SY().unlock(pw, vault);
          if (TP.Share) TP.Share.leave();
          if (A.ro) { location.reload(); return; }
          UI.renderSync();
          UI.toast('已连上同步，正在下载行程');
          return;
        } catch (e) { if (e.message !== '密码不对' || !idx) throw e; }
      }
      if (idx && TP.Share) { await TP.Share.unlock(pw, idx); A.enterView(); return; }
      throw new Error('密码不对');
    } catch (e) {
      UI.syncUnlock(vault, e.message || String(e), auto, idx);
    }
  };
  if (TP.Sync) TP.Sync.onAsk = (v, idx) => UI.syncUnlock(v, null, true, idx);

  /* 给朋友看：这个方案要不要分享、分享哪些内容；分享密码 */
  UI.renderShare = () => {
    const box = $('share');
    if (!box || !TP.Share) return;
    const t = A.trip, o = t.share || {}, url = SY().appUrl().replace(/^https:\/\//, '');
    const ck = (id, v, txt) => `<label><input type="checkbox" id="${id}"${v ? ' checked' : ''}>${txt}</label>`;
    box.innerHTML = `<label class="chk"><input type="checkbox" id="sh-on"${o.on ? ' checked' : ''}>「${esc(t.name || '这个方案')}」给朋友看</label>
      <div class="sh-opts"${o.on ? '' : ' hidden'}><span>包括</span>${ck('sh-notes', o.notes !== false, '备注')}${ck('sh-cost', o.cost, '费用')}${ck('sh-booking', o.booking, '预订信息')}</div>
      <p class="muted" id="sh-st">朋友打开 ${esc(url)}，输入分享密码就能看，改不了。</p>
      <div class="row"><button class="btn" id="sh-pw">设分享密码</button></div>`;
    const save = (patch) => A.commit((tr) => { tr.share = Object.assign({ on: false, notes: true, cost: false, booking: false }, tr.share || {}, patch); });
    let has = null;
    const stLine = () => {
      const st = $('sh-st');
      if (!st) return;
      const S = TP.Share;
      if (has === false) st.textContent = '先设一个分享密码，再告诉朋友。';
      else if (S.state === 'err' && S.msg) st.textContent = S.msg;
      else st.textContent = `朋友打开 ${url}，输入分享密码就能看，改不了。`;
    };
    TP.Share.hasPassword().then((h) => { has = h; const b = $('sh-pw'); if (b) { b.textContent = h ? '改分享密码' : '设分享密码'; b.classList.toggle('pri', !h); } stLine(); });
    TP.Share.onState = stLine;
    $('sh-on').onchange = async (e) => {
      const on = e.target.checked;
      if (on && has === false) {
        e.target.checked = false;
        if (!(await UI.shareSetPw())) return;
        has = true;
      }
      save({ on });
      UI.renderShare();
    };
    ['notes', 'cost', 'booking'].forEach((k) => { $('sh-' + k).onchange = (e) => save({ [k]: e.target.checked }); });
    $('sh-pw').onclick = async () => { if (await UI.shareSetPw()) { has = true; UI.renderShare(); } };
  };
  UI.shareSetPw = async (err, val) => {
    const pw = await UI.dialog({
      title: '分享密码',
      html: `<p class="muted">告诉朋友这个密码，他们打开 ${esc(SY().appUrl().replace(/^https:\/\//, ''))} 输入它，就能看你标了「给朋友看」的方案。换密码后旧密码马上失效。</p>
        <input class="in" id="sh-pwi" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="至少 ${SY().MIN_PW} 位，别和同步密码一样" value="${esc(val || '')}">${err ? `<p class="err">${esc(err)}</p>` : ''}`,
      buttons: [{ t: '取消', v: null }, { t: '保存', pri: true, get: (d) => d.querySelector('#sh-pwi').value }],
      onOpen: (d) => enterSubmits(d, 'sh-pwi'),
    });
    if (pw == null) return false;
    const w = SY().weak(pw);
    if (w) return UI.shareSetPw(w, pw);
    try {
      UI.toast('正在保存…');
      const v = await SY().vault();
      if (v) { try { await SY().unlock(pw, v); return UI.shareSetPw('不能和同步密码一样', ''); } catch (e) { /* 不一样，好 */ } }
      await TP.Share.setPassword(pw);
    } catch (e) {
      return UI.shareSetPw(e.status === 403 || e.status === 404 ? '令牌不能写 travelplan 仓库' : e.message || String(e), pw);
    }
    UI.toast('分享密码设好了');
    return true;
  };

  /* 两边改了同一处：已经先用云端的，这里列出来，想用这台设备上的就选它 */
  const CF_F = { name: '名字', notes: '备注', dur: '停留', fixed: '固定时间', fixedDate: '固定日期', type: '类型', lat: '位置', lng: '位置', addr: '地址', rating: '星标', skip: '备选', cost: '费用', nights: '住几晚', link: '链接', gmaps: 'Google 链接', booking: '预订', mode: '交通方式', min: '路上时间', km: '距离', start: '出发时间', end: '收工时间' };
  const hhmm = (v) => `${String(Math.floor(v / 60) % 24).padStart(2, '0')}:${String(Math.round(v) % 60).padStart(2, '0')}`;
  const cfVal = (path, v) => {
    const k = path[path.length - 1];
    if (v == null || v === '') return '（空）';
    if (typeof v === 'boolean') return v ? '是' : '否';
    if (typeof v === 'object') return '（改过）';
    if (k === 'dur' || k === 'min') return U.fmtDur(v);
    if (k === 'fixed' || k === 'start' || k === 'end') return hhmm(v);
    if (k === 'type') return (TP.Engine.TYPES[v] || {}).n || v;
    if (k === 'rating') return v ? '★' : '无';
    const t = String(v);
    return t.length > 60 ? t.slice(0, 58) + '…' : t;
  };
  const cfLabel = (t, path) => {
    const f = (k) => CF_F[k] || k;
    if (path[0] === 'stops') {
      const st = t.stops.find((x) => x.id === path[1]);
      return `${st && st.name ? st.name : '一站'} · ${f(path[path.length - 1])}`;
    }
    if (path[0] === 'name') return '方案名';
    if (path[0] === 'startDate') return '出发日期';
    if (path[0] === 'dayOv') return `第${+path[1] + 1}天 · ${f(path[path.length - 1])}`;
    if (path[0] === 'settings') return '设置 · ' + path.slice(1).join(' ');
    return path.join(' · ');
  };
  UI.syncConflicts = async (found) => {
    for (const g of found) {
      const t = A.trips.find((x) => x.id === g.id);
      if (!t) continue;
      const rows = g.conflicts.map((c, i) => {
        if (c.kind === 'del') {
          const nm = esc((c.item && c.item.name) || '一站');
          const why = c.by === 'cloud' ? '别的设备删了这一站，这台设备上改过它' : '这台设备删了这一站，别的设备上改过它';
          return `<div class="cf"><div class="cf-h">${nm}<small>${why}</small></div>
            <label><input type="radio" name="cf${i}" value="cloud" checked>留着</label><label><input type="radio" name="cf${i}" value="local">删掉</label></div>`;
        }
        if (c.kind === 'order') {
          return `<div class="cf"><div class="cf-h">站点顺序<small>两边都调过</small></div>
            <label><input type="radio" name="cf${i}" value="cloud" checked>云端的顺序</label><label><input type="radio" name="cf${i}" value="local">这台设备的顺序</label></div>`;
        }
        return `<div class="cf"><div class="cf-h">${esc(cfLabel(t, c.path))}</div>
          <label><input type="radio" name="cf${i}" value="cloud" checked><span class="cf-w">云端</span>${esc(cfVal(c.path, c.cloud))}</label>
          <label><input type="radio" name="cf${i}" value="local"><span class="cf-w">这台设备</span>${esc(cfVal(c.path, c.local))}</label></div>`;
      }).join('');
      const pickd = await UI.dialog({
        title: '两边都改过的地方',
        html: `<p class="muted">「${esc(t.name || '')}」这几处在别的设备上也改了，现在用的是云端的。想用这台设备上的，就选它。</p><div class="cfs">${rows}</div>`,
        buttons: [{ t: '好', pri: true, get: (d) => g.conflicts.map((c, i) => (d.querySelector(`input[name="cf${i}"]:checked`) || {}).value || 'cloud') }],
      });
      if (!pickd || !pickd.includes('local')) continue;
      if (A.trip.id !== t.id) A.switchTrip(t.id);
      A.commit((tr) => {
        g.conflicts.forEach((c, i) => {
          if (pickd[i] !== 'local') return;
          if (c.kind === 'del') { tr.stops = tr.stops.filter((x) => x.id !== c.id); return; }
          if (c.kind === 'order') {
            const pos = new Map(c.local.map((id, k) => [id, k]));
            const known = tr.stops.filter((x) => pos.has(x.id)).sort((a, b) => pos.get(a.id) - pos.get(b.id));
            let k = 0;
            tr.stops = tr.stops.map((x) => (pos.has(x.id) ? known[k++] : x));
            return;
          }
          let o = tr, p = c.path;
          if (p[0] === 'stops') { o = tr.stops.find((x) => x.id === p[1]); if (!o) return; p = p.slice(2); }
          for (let j = 0; j < p.length - 1; j++) { if (!isPlain(o[p[j]])) o[p[j]] = {}; o = o[p[j]]; }
          const k = p[p.length - 1];
          if (c.local === undefined) delete o[k]; else o[k] = JSON.parse(JSON.stringify(c.local));
        });
      });
      UI.toast('用了这台设备上的');
    }
  };
  const isPlain = (v) => v && typeof v === 'object' && !Array.isArray(v);
  if (TP.Sync) TP.Sync.onConflict = (found) => UI.syncConflicts(found);

  /* ---------- 方案菜单 ---------- */
  UI.toggleTripMenu = () => {
    const m = $('tripMenu');
    if (!m.hidden) { m.hidden = true; return; }
    const trips = A.trips.slice().sort((a, b) => (b.updated || 0) - (a.updated || 0));
    m.innerHTML = trips.map((t) => `<button data-trip="${t.id}" class="${t.id === A.trip.id ? 'cur' : ''}">${esc(t.name || '未命名')}<br><small>${t.stops.filter((x) => !x.brk).length} 站 · ${esc(t.startDate)}</small></button>`).join('') +
      (A.ro ? `<hr><button data-act="exit">退出查看</button>` : `<hr><button data-act="new">新建空白方案</button><button data-act="dup">复制当前方案（另起一版）</button><button data-act="sample">打开示例行程</button><hr><button data-act="del" style="color:var(--err)">删除当前方案…</button>`);
    m.hidden = false;
    m.onclick = (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      m.hidden = true;
      if (b.dataset.trip) A.switchTrip(b.dataset.trip);
      else if (b.dataset.act === 'new') A.newTrip();
      else if (b.dataset.act === 'dup') A.dupTrip();
      else if (b.dataset.act === 'sample') A.loadSample();
      else if (b.dataset.act === 'del') A.deleteTrip();
      else if (b.dataset.act === 'exit') A.exitView();
    };
  };
  // 只读查看：详情页也能打开看，但改不了
  const openEd0 = UI.openEditor;
  UI.openEditor = (...args) => {
    openEd0(...args);
    if (!A.ro) return;
    const ed = $('editor');
    ed.classList.add('ro');
    ed.querySelectorAll('.eb input, .eb textarea, .eb select').forEach((x) => { x.readOnly = true; if (x.tagName === 'SELECT' || x.type === 'checkbox' || x.type === 'radio' || x.type === 'time' || x.type === 'date') x.disabled = true; });
  };
})(window.TP);
