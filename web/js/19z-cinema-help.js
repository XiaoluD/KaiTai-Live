'use strict';
/* 影院模式「讲清功能与用法」四件套（2026-12-15）
 *
 * ① 底栏 ? 按钮 + 快捷键浮层（dialog）
 * ② 控件 tooltip：把键名显示在按钮自己的提示上（Screen.vue / NowBar.vue
 *    的 title 属性由本文件在启动时补齐，避免改动静态 Vue 模板）
 * ③ 首启一次性提示（localStorage 记忆，"别再提示"永久关闭）
 * ④ 空状态说明书：由 00-core.js 的 setOverlay(..., keys=true) 负责，
 *    本文件只提供入口——空态里的「点底栏 ? 查看」通向 ①。
 *
 * 为什么全命令式、不进 Vue 模板：
 *   Screen.vue / NowBar.vue 是刻意做成全静态的（见其头注释）——被旧代码
 *   命令式写得很深（setOverlay 重造 #overlay、renderSrcSwitch 重造 #srcSwitch）。
 *   模板里一旦出现响应式数据，一次 re-render 就会把这些内容抹回初始值。
 *   本模块挂载一次、此后不改 DOM 结构，天然满足"节点不变"。
 *
 * 键位数据来自 core 的 KT_SHORTCUTS（单一数据源），与 handleShortcut 的
 * switch 是同一套真值；改键位只需改 core 的表 + 50-bindings 的 switch。
 * 所有键经真机自检 21 条全绿（tools/cinema-prototype-1to4.html 附录）。
 */

const KT_HELP_KEY = 'kt.cinema.helpSeen';   // 首启提示已读标记（"别再提示"写 'never'）

function ktHelpBuildDialog() {
  if ($('kbdHelpDlg')) return $('kbdHelpDlg');
  const dlg = document.createElement('dialog');
  dlg.id = 'kbdHelpDlg';
  dlg.className = 'kbd-help';
  dlg.setAttribute('aria-label', '快捷键');

  const head = document.createElement('div');
  head.className = 'kh-head';
  const h = document.createElement('h2');
  h.textContent = '快捷键';
  const sub = document.createElement('span');
  sub.textContent = 'Esc 关闭';
  head.append(h, sub);

  const cols = document.createElement('div');
  cols.className = 'kh-cols';
  KT_SHORTCUTS.forEach((g) => {
    const sec = document.createElement('div');
    const gt = document.createElement('h3');
    gt.textContent = g.group;
    sec.append(gt);
    g.keys.forEach(([label, k]) => {
      const row = document.createElement('div');
      row.className = 'kh-row';
      const l = document.createElement('span');
      l.textContent = label;
      const cap = document.createElement('kbd');
      cap.textContent = k;
      row.append(l, cap);
      sec.append(row);
    });
    cols.append(sec);
  });

  const foot = document.createElement('div');
  foot.className = 'kh-foot';
  const tip = document.createElement('span');
  tip.textContent = '影院模式下菜单栏依然可用';
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = '关闭';
  close.addEventListener('click', () => dlg.close());
  foot.append(tip, close);

  dlg.append(head, cols, foot);
  // 点遮罩空白处关闭（dialog 本身：点到内容区外的 backdrop 时 e.target === dlg）
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  document.body.append(dlg);
  return dlg;
}

function ktHelpOpen() {
  const dlg = ktHelpBuildDialog();
  if (dlg.open) { dlg.close(); return; }
  if (typeof dlg.showModal === 'function') dlg.showModal();
  else dlg.setAttribute('open', '');   // 老 WebKit 兜底
}

/* ② 控件 tooltip：给已有按钮补 title 里的键名，并做一枚自绘提示（原生 title
 * 在 macOS 要等 ~1.5s，观感太慢）。键名映射与 KT_SHORTCUTS 一致，集中在这里。 */
const KT_TITLE_KEYS = {
  pause: '空格', retry: 'R', volico: 'M', fullscreen: 'F',
  hqBtn: '', pipBtn: '⇧⌘P', epgBtn: 'E', streamInfoBtn: ''
};
function ktHelpEnhanceTitles() {
  const patches = {
    pause: '暂停 / 继续', retry: '重试当前频道', volico: '静音',
    fullscreen: '全屏 / 退出全屏', hqBtn: '画质增强',
    pipBtn: '画中画', epgBtn: '节目单 / 回看', streamInfoBtn: '正在播放的流信息'
  };
  Object.keys(patches).forEach((id) => {
    const el = $(id);
    if (!el) return;
    const k = KT_TITLE_KEYS[id];
    el.setAttribute('title', patches[id] + (k ? '（' + k + '）' : ''));
    if (k) el.setAttribute('data-kt-key', k);   // 给自绘 tooltip 用
  });
}

/* 自绘 tooltip：一个跟随鼠标的浮动层，hover 带 data-kt-key 的按钮时出现。
 * 只用 CSS 类切换（不用 JS 定位，避免 mousemove 每帧写 style 触发重排）。 */
function ktHelpTooltip() {
  let tip = null;
  function ensure() {
    if (tip) return tip;
    tip = document.createElement('div');
    tip.className = 'kt-tip';
    tip.hidden = true;
    document.body.append(tip);
    return tip;
  }
  document.addEventListener('mouseover', (e) => {
    const t = e.target && e.target.closest && e.target.closest('[data-kt-key]');
    if (!t) return;
    const el = ensure();
    el.innerHTML = '';
    const cap = document.createElement('kbd');
    cap.textContent = t.getAttribute('data-kt-key');
    const label = document.createElement('span');
    label.textContent = (t.getAttribute('aria-label') || t.getAttribute('title') || '').replace(/（.*?）$/, '');
    el.append(cap, label);
    const r = t.getBoundingClientRect();
    el.style.left = Math.round(r.left + r.width / 2) + 'px';
    el.style.top = Math.round(r.top - 8) + 'px';
    el.hidden = false;
  });
  document.addEventListener('mouseout', (e) => {
    if (!tip) return;
    const t = e.target && e.target.closest && e.target.closest('[data-kt-key]');
    if (t && (!e.relatedTarget || !t.contains(e.relatedTarget))) tip.hidden = true;
  });
}

/* ③ 首启提示：首次进入影院布局时浮一张卡，4 条最常用键 + "看全部"入口。
 * 任何一次手动关闭都写 localStorage（'never' = 别再提示 / 'seen' = 知道了），
 * 此后永不再来。用 MutationObserver 盯 data-layout，而不是轮询。 */
function ktHelpFirstRun() {
  let shown = false;
  function maybe() {
    if (shown) return;
    const cinema = document.documentElement.getAttribute('data-layout') === 'cinema';
    if (!cinema) return;
    let seen = null;
    try { seen = localStorage.getItem(KT_HELP_KEY); } catch (e) {}
    if (seen) { shown = true; return; }

    const card = document.createElement('div');
    card.className = 'kt-first';
    card.innerHTML = [
      '<span class="kt-first-x" role="button" tabindex="0" aria-label="关闭">' + icon('close') + '</span>',
      '<b>影院模式已开启</b>',
      '<div class="kt-first-keys">',
      '  <span><kbd>空格</kbd> 暂停</span><span><kbd>↑↓</kbd> 换台</span>',
      '  <span><kbd>F</kbd> 全屏</span><span><kbd>?</kbd> 看全部</span>',
      '</div>',
      '<div class="kt-first-mini">',
      '  <button type="button" class="ok">知道了</button>',
      '  <button type="button" class="ghost">别再提示</button>',
      '</div>'
    ].join('');
    const screen = $('screen');
    if (!screen) return;
    screen.append(card);
    shown = true;

    const close = (mode) => {
      try { localStorage.setItem(KT_HELP_KEY, mode); } catch (e) {}
      card.remove();
    };
    card.querySelector('.kt-first-x').addEventListener('click', () => close('seen'));
    card.querySelector('.ok').addEventListener('click', () => close('seen'));
    card.querySelector('.ghost').addEventListener('click', () => close('never'));
    // 8 秒无操作自动消失（只记 seen —— 用户没说"别再提示"，下次还能看到）
    setTimeout(() => { if (card.isConnected) close('seen'); }, 8000);
  }
  const obs = new MutationObserver(maybe);
  obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-layout'] });
  maybe();   // 启动就已经在影院布局时立刻判断
}

/* ① 底栏 ? 按钮：加进 .controls（NowBar.vue 的静态区，不被重造）。
 * 注意绑定到 document 的 ? 键；? 在多数键盘是 Shift+/，normKey(e) 得到 '?'。 */
function ktHelpBind() {
  const bar = document.querySelector('.nowbar .controls') || $('nowbar');
  const btn = document.createElement('button');
  btn.id = 'kbdHelpBtn';
  btn.className = 'ctl kbd-help-btn';
  btn.type = 'button';
  btn.title = '快捷键（?）';
  btn.setAttribute('aria-label', '快捷键');
  btn.setAttribute('data-kt-key', '?');
  btn.innerHTML = '<span class="qm">?</span>';
  btn.addEventListener('click', (e) => { e.stopPropagation(); ktHelpOpen(); });
  if (bar) bar.append(btn);

  document.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    if (normKey(e) !== '?') return;
    // 浮层开着时 ? 再按一次 = 关闭（与按钮 toggle 同义）
    e.preventDefault();
    ktHelpOpen();
  });
}

/* 启动：绑按钮/快捷键、补 title、装 tooltip、装首启提示。
 * 由 99-boot.js 调（与 bindAll 同处），保证 DOM 已挂载。 */
function bindCinemaHelp() {
  ktHelpBind();
  ktHelpEnhanceTitles();
  ktHelpTooltip();
  ktHelpFirstRun();
}
