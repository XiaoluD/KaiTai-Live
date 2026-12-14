'use strict';
/* ---------- 画面内叠加层：频道台标 + 静音提示 ----------
 *
 * ## 为什么是 DOM（2026-12-14）
 *
 * mpv 的画面视图垫在 webview **下层**，网页本身是透明的（见 main.rs 里
 * `.transparent(true)` 那一行）。所以任何要浮在画面上的东西，一个绝对定位元素
 * 就够了 —— 不需要碰 Objective-C，也不需要每帧 layout。
 *
 * Swift 版是 `NSImageView` 贴在 mpv 视图上，`setFrameSize` 里手动重排
 * （MpvPlayer.swift:599 layoutLogo）。那份逻辑今天可以直接翻译成 CSS：
 *   右上角 · 宽度 14% · 边距 2%/3% · 0.85 不透明
 * 见 web-next/src/theme/theme.css 的 .chan-logo（2026-12-14 从 web/css/overlay.css
 * 并入主题源：全站只许一份 CSS，见 tools/test/theme-wiring.test.js）。
 *
 * ## 一个必须知道的事实
 *
 * 原版的台标**从来没显示过**：`main.swift:634` 有 `case "logo"`，但网页层
 * 从头到尾没发过这条消息（全仓库搜 `op:'logo'` 零命中）。所以这不是"回迁原功能"，
 * 是第一次真正实现它 —— 不要去找"原版是怎么接线"的参考，没有。
 *
 * ## 三条容易踩的坑（都已在下面处理）
 *
 * 1. **换台竞态**：A 台的图还没下完就切到 B 台，A 的图晚到会盖住 B。
 *    用 `ovLogoToken` 递增作废：回调里 token 不匹配就丢弃。
 * 2. **同台重复下载**：A→B→A 来回切，不该每次重新拉图。
 *    用 `el.dataset.want` + `el.complete` 判断已加载好，直接显形。
 * 3. **画中画**：视图搬进悬浮窗后，这些 DOM 仍留在主窗口，会浮在空画面上。
 *    由 `setOverlayPip(true)` 加 `.pip-on` 收起（CSS 里 display:none）。
 *
 * ## 不受影响的路径
 *
 * 播放走 `<video>`（网页版 / PWA / 非内嵌包）时同样显示 —— 叠加层是纯 CSS 定位，
 * 与画面由谁渲染无关。这正是 DOM 方案相比 NSImageView 的额外收益。
 */

/* 静音角标的图标：与控制条同一套实心喇叭字形（10-mpv-pip.js 的 VOL_OFF 同源），
   只是去掉弧线、放大到 15px —— 角标尺寸下细弧线会糊。 */
const OV_MUTE_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M11 5 6.4 9H2.8v6h3.6L11 19z" fill="currentColor"/>' +
  '<path d="M15.6 9.2l5.2 5.6"/><path d="M20.8 9.2l-5.2 5.6"/></svg>';

let ovLogoToken = 0;        // 换台令牌：在途下载的图如果 token 过期就丢弃

function ovScreen() {
  return $('screen');
}

/* 节点按需创建，不写进 Screen.vue 模板。理由：
 * #screen 的子节点由 Vue 挂载一次、之后永不 patch（Screen.vue 头注释），
 * 而这份叠加层是纯命令式的。走模板就要动 Vue 源码 + 重建 b-stage.js 产物，
 * 收益为零、风险是一次构建差异。50-bindings 往里 append OSD 也是这么做的。 */
function ovEnsureLogo() {
  let el = $('chanLogo');
  if (el) return el;
  const host = ovScreen();
  if (!host) return null;
  el = document.createElement('img');
  el.id = 'chanLogo';
  el.className = 'chan-logo';
  el.alt = '';
  el.hidden = true;
  // 图床（fastly.jsdelivr 代理 fanmingming/live）对 referer 敏感；
  // ChanLogo.vue 的侧栏台标同样加了这条，两边保持一致。
  el.referrerPolicy = 'no-referrer';
  el.draggable = false;
  host.appendChild(el);
  return el;
}

function ovEnsureMute() {
  let el = $('muteBadge');
  if (el) return el;
  const host = ovScreen();
  if (!host) return null;
  el = document.createElement('div');
  el.id = 'muteBadge';
  el.className = 'mute-badge';
  el.hidden = true;
  el.innerHTML = OV_MUTE_SVG + '<span>静音</span>';
  host.appendChild(el);
  return el;
}

/* 依次尝试候选地址，第一个成功就回调。
 * 用 Image 预载而不是直接改 <img>.src：后者在失败时会先画出破图占位，
 * 表现为"台标位置闪一下方块"。 */
function ovLoadImage(candidates, done) {
  const list = candidates.filter((u) => !!u);
  let i = 0;
  const next = () => {
    if (i >= list.length) { done(''); return; }
    const url = list[i++];
    const probe = new Image();
    probe.referrerPolicy = 'no-referrer';
    probe.onload = () => {
      // 有的图床会回 200 + 空图，naturalWidth 能挡住这种"假的成功"
      if (probe.naturalWidth > 0) done(url);
      else next();
    };
    probe.onerror = next;
    probe.src = url;
  };
  next();
}

function ovApplyLogoVisible(el, on) {
  const host = ovScreen();
  if (el) el.hidden = !on;
  if (host) host.classList.toggle('has-logo', !!on);
}

function ovHideLogo() {
  ovLogoToken++;              // 作废在途下载
  const el = $('chanLogo');
  if (el) { el.dataset.want = ''; ovApplyLogoVisible(el, false); }
  else { const host = ovScreen(); if (host) host.classList.remove('has-logo'); }
}

/* 设置当前频道台标。primary 顺序：高清台标 → 源里的 tvg-logo → 都没有就隐藏。 */
function setChanLogo(primary, fallback) {
  const el = ovEnsureLogo();
  if (!el) return;
  const want = String(primary || '').trim() || String(fallback || '').trim();
  if (!want) { ovHideLogo(); return; }

  // 已经在显示同一张，且图确实加载好了 → 不重新拉（A→B→A 最常见）
  if (el.dataset.want === want && el.complete && el.naturalWidth > 0) {
    ovApplyLogoVisible(el, true);
    return;
  }

  const token = ++ovLogoToken;
  el.dataset.want = want;
  ovApplyLogoVisible(el, false);   // 先收起来：避免上一台的台标在新台上闪一下

  ovLoadImage([primary, fallback], (ok) => {
    if (token !== ovLogoToken) return;   // 已换台，旧图丢弃
    if (!ok) { ovApplyLogoVisible(el, false); return; }
    el.src = ok;
    ovApplyLogoVisible(el, true);
  });
}

/* 静音角标：只在真的静音时出现。
 * 为什么要放在画面上而不是只改控制条图标：控制条会自动隐藏，
 * "为什么没声音"这个疑问发生的时候它通常正好是藏着的。 */
function setMuteBadge(muted) {
  const el = ovEnsureMute();
  if (!el) return;
  el.hidden = !muted;
}

/* 画中画开关：视图被搬走后叠加层必须一起收起，否则它们会浮在空白上。 */
function setOverlayPip(on) {
  const host = ovScreen();
  if (host) host.classList.toggle('pip-on', !!on);
  const n = ovEnsurePipNotice();
  if (n) n.hidden = !on;
}

/* 画中画期间主窗口的占位说明。
 *
 * 为什么必须有：mpv 视图搬走后 #screen 里**什么都不剩**，而主窗口是透明窗口，
 * 于是那块区域直接透出桌面 —— 看起来既像"播放挂了"，又像"窗口破了个洞"。
 * 原生侧没法补这一层（那里已经没有视图了），只能由网页来兜。
 *
 * 不接点击：这块区域不该吃掉鼠标事件，用户要能直接点侧栏切台
 * （切台时 togglePip 之外的路径不会自动退出画中画，属于已知的交互边界）。 */
function ovEnsurePipNotice() {
  let el = $('pipNotice');
  if (el) return el;
  const host = ovScreen();
  if (!host) return null;
  el = document.createElement('div');
  el.id = 'pipNotice';
  el.className = 'pip-notice';
  el.hidden = true;
  el.innerHTML =
    '<div class="pn-ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
    'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<rect x="2.5" y="4.5" width="19" height="15" rx="2.5"/>' +
    '<rect x="12.5" y="12" width="6.5" height="5" rx="1.2" fill="currentColor" stroke="none"/>' +
    '</svg></div>' +
    '<div class="pn-title">画面在画中画小窗</div>' +
    '<div class="pn-sub">小窗可拖动 · ⇧⌘P 或 Esc 返回</div>';
  host.appendChild(el);
  return el;
}
