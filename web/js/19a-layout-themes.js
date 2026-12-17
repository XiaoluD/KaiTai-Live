'use strict';
/* ---------- 布局变体的少量状态逻辑：深色抽屉 / 钉住自动隐藏 / 收藏·最近解耦（2026-12-17） ----------
 *
 * 样式全部在 theme.css 末尾「03 深色 / 05 卡片」段（data-layout=focus|card）；
 * 05 卡片是纯 CSS 重排（频道墙 / 当前频道主卡），不需要脚本。
 * 这里管三件 CSS 做不到的事：
 *
 * 1) 03 深色（focus）的频道库浮层抽屉：
 *    `.rail` 改成 fixed 覆盖层（left:64 从图标轨右缘滑出），开合走 body.lib-open +
 *    #railScrim 暗幕。为什么不用 rail-collapsed：那个状态是「侧栏宽度归零」的持久化设置，
 *    而抽屉只是这个主题里的临时开合（切换频道就该自动关）；两者混用会把用户
 *    在经典版里记的侧栏收起状态一起改掉。
 *    点击路径：图标轨「频道库」键（19-railbar 调 toggleFocusDrawer）/ 抽屉头顶图钉键
 *    （在 focus 下劫持为「关抽屉」）/ 暗幕 / Esc / 选了频道自动关。
 *
 * 2) 钉住（2026-12-17 用户定 1）：classic / card ≥961 下 settings.railPinned === false
 *    （applyRailState 挂 body.rail-unpinned）时，点中间栏以外的空白处 → 自动隐藏中间栏。
 *    钉住 / 取消钉住的切换在 14-shell-mobile 的 onRailPinClick（#railToggle 图钉键）。
 *
 * 3) 收藏 / 最近与侧栏解耦（2026-12-17 用户定 7）：图标轨的爱心 / 最近键直接改
 *    state.activeCat，不再模拟点击侧栏里的 .qbtn；再次点击已激活的分类（且中间栏可见）
 *    → 直接隐藏中间栏。
 *
 * 只在 ≥961px 生效（≤960 这些主题在设置里被禁用，CSS 也全关在媒体查询里）。
 * ⚠️ 单元测试 harness（tools/test/harness.js）在 Node 沙箱里按 index.html 顺序加载
 *    所有 web/js/*.js：那里没有 MutationObserver / 真 DOM —— 下面每个入口都要能空跑退出。
 */
(function () {
  const hasDom = typeof window !== 'undefined' && typeof document !== 'undefined' && !!document.body;
  const wide = () => window.innerWidth > 960;
  const layout = () => (hasDom ? document.documentElement.dataset.layout : '');
  const scrim = () => (hasDom ? document.getElementById('railScrim') : null);
  const isOpen = () => hasDom && document.body.classList.contains('lib-open');

  function openFocusDrawer() {
    if (!hasDom || layout() !== 'focus' || !wide()) return;
    document.body.classList.add('lib-open');
    const s = scrim();
    if (s) {
      s.hidden = false;
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => s.classList.add('show'));
      else s.classList.add('show');
    }
  }
  function closeFocusDrawer() {
    if (!isOpen()) return;
    document.body.classList.remove('lib-open');
    const s = scrim();
    if (s) {
      s.classList.remove('show');
      setTimeout(() => { if (!isOpen()) s.hidden = true; }, 260);
    }
  }
  function toggleFocusDrawer() { isOpen() ? closeFocusDrawer() : openFocusDrawer(); }
  window.openFocusDrawer = openFocusDrawer;
  window.closeFocusDrawer = closeFocusDrawer;
  window.toggleFocusDrawer = toggleFocusDrawer;

  /* 中间栏此刻是否「看得见」：focus 看抽屉 lib-open；其余看是否被收起 */
  function railVisible() {
    if (!hasDom) return false;
    if (layout() === 'focus') return isOpen();
    return !document.body.classList.contains('rail-collapsed');
  }
  function railShow() {
    if (!hasDom) return;
    if (layout() === 'focus') { openFocusDrawer(); return; }
    if (document.body.classList.contains('rail-collapsed') && typeof toggleRailCollapse === 'function') toggleRailCollapse();
  }
  function railHide() {
    if (!hasDom) return;
    if (layout() === 'focus') { closeFocusDrawer(); return; }
    if (!document.body.classList.contains('rail-collapsed') && typeof toggleRailCollapse === 'function') toggleRailCollapse();
  }

  /* 图标轨「收藏 / 最近」的唯一入口（19-railbar 的 fav / recent 调这里）：
     · 当前分类不是它，或中间栏不可见 → 直接改 state.activeCat（不碰侧栏按钮）+ 展开中间栏；
     · 当前分类就是它且中间栏可见 → 再点一次直接隐藏中间栏。 */
  function railToggleCategory(cat) {
    if (!hasDom || !cat) return;
    const cur = (typeof state === 'object' && state) ? state.activeCat : '';
    if (cur === cat && railVisible()) { railHide(); return; }
    /* 统一走状态写入口 stateW（tools/test/state-contract.test.js 禁止直接写 state.*） */
    if (typeof stateW === 'object' && stateW && typeof stateW.activeCat === 'function') stateW.activeCat(cat);
    if (typeof renderList === 'function') renderList();
    if (typeof renderGroups === 'function') renderGroups();
    railShow();
    if (typeof syncRailbar === 'function') { try { syncRailbar(); } catch (_) { /* ignore */ } }
  }
  window.railToggleCategory = railToggleCategory;

  /* Node 单测沙箱 / 极老环境：没有真 DOM，到此为止（函数已挂上，空跑无害） */
  if (!hasDom || typeof document.addEventListener !== 'function') return;

  document.addEventListener('click', (e) => {
    if (layout() !== 'focus' || !wide()) return;
    const t = e.target;
    if (!t || !t.closest) return;
    /* 抽屉头顶那颗图钉键：在深色主题里改成「关抽屉」，
       别再让它去翻 settings.railPinned（那会把经典版的钉住状态也改掉）。 */
    if (t.closest('#railToggle')) {
      e.preventDefault();
      e.stopPropagation();
      closeFocusDrawer();
      return;
    }
    if (t.closest('#railScrim')) { closeFocusDrawer(); return; }
    /* 选了频道就自动收抽屉（浮层不挡内容）—— 收藏星不算选台 */
    if (t.closest('#list .chan') && !t.closest('.fav')) setTimeout(closeFocusDrawer, 0);
  }, true);

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || layout() !== 'focus' || !isOpen()) return;
    e.stopPropagation();
    closeFocusDrawer();
  }, true);

  /* 未钉住时「点空白自动隐藏中间栏」（classic / card）。捕获阶段，边界与影院那套一致：
     中间栏自己、图标轨、图钉键、拖拽条、顶栏展开键、设置浮层都不算「空白」。 */
  document.addEventListener('click', (e) => {
    if (!wide()) return;
    const l = layout();
    if (l !== 'classic' && l !== 'card') return;
    if (document.body.classList.contains('rail-collapsed')) return;
    if (!document.body.classList.contains('rail-unpinned')) return;
    const t = e.target;
    if (!t || !t.closest) return;
    if (t.closest('.rail') || t.closest('.rb-railbar') || t.closest('#railToggle') || t.closest('#railResizer')) return;
    if (t.closest('.settings-scrim') || t.closest('.settings')) return;
    if (typeof toggleRailCollapse === 'function') toggleRailCollapse();
  }, true);

  /* 切走 03 时把抽屉状态 / 暗幕一起收干净（布局属性由 applySettings 写） */
  function onLayoutChange() {
    if (layout() !== 'focus') {
      if (isOpen()) document.body.classList.remove('lib-open');
      const s = scrim();
      if (s && !s.classList.contains('show')) s.hidden = true;
    }
    if (typeof syncRailbar === 'function') { try { syncRailbar(); } catch (_) {} }
  }
  if (typeof MutationObserver === 'function' && document.documentElement) {
    const mo = new MutationObserver(onLayoutChange);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-layout'] });
  }
})();
