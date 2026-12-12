'use strict';
/* ---------- 移动壳：侧栏抽屉 + 锁屏信息 ----------
 *
 * 2026-12-08 从 20-pwa-boot.js（490 行、5 类职责）拆出。
 * 依赖方向单向：只依赖 00-core / 03-bridge，不被下层认识
 * 加载顺序见 web/index.html（14 → 16 → 17 → 18 → 20），名字数字即顺序。
 */
'use strict';
/* ---------- iPhone/iPad（PWA）：抽屉与锁屏控制 ---------- */

function openRail() {
  document.body.classList.add('rail-open');
  const s = $('railScrim');
  s.hidden = false;
  requestAnimationFrame(() => s.classList.add('show'));
}

function closeRail() {
  document.body.classList.remove('rail-open');
  const s = $('railScrim');
  s.classList.remove('show');
  setTimeout(() => { if (!document.body.classList.contains('rail-open')) s.hidden = true; }, 260);
}

function isNarrow() { return window.matchMedia('(max-width: 640px)').matches; }

/* ---------- 侧栏管理：宽度 / 收起（2026-12-12 四改） ----------
 * 用户要求「左侧边栏到顶，同色系，支持横向拉拽，并引入边栏管理」。
 * 这一块只管**状态落 DOM**：宽度写 `--rail-w`（侧栏本身、顶栏的左让位、舞台的左让位
 * 共用这一份，改一处三处一起走），收起挂 body.rail-collapsed。
 * 宽度与收起都是设置项（settings.railWidth / settings.railCollapsed），跨会话记住。
 *
 * ⚠️ 只有 applyRailState() 一个落地函数：文件顶层调一次（首帧就是上次的宽度，
 * 避免 300 → 360 跳一下），17-settings-ui 的 applySettings 再调一次（改完立即生效）。
 * 拖拽过程中 Sidebar.vue 会临时写内联 --rail-w，那是**预览**，松手 saveSettings 之后
 * 仍由这里校正 —— 别把临时值当状态存起来。
 */
const RAIL_MIN = 220, RAIL_MAX = 460, RAIL_DEFAULT = 300;
function railClamp(w) {
  const v = Number(w);
  if (!Number.isFinite(v)) return RAIL_DEFAULT;
  return Math.min(RAIL_MAX, Math.max(RAIL_MIN, v));
}
function railWidthNow() {
  const v = Number(settings && settings.railWidth);
  return Number.isFinite(v) && v >= RAIL_MIN ? v : RAIL_DEFAULT;
}
function applyRailState() {
  /* ⚠️ 960 及以下**必须撤掉内联值**，不能只写新值。
     `--rail-w` 的内联声明在 html 上，优先级高于样式表里任何规则 —— 包括媒体查询。
     第一版写的是「960 断点用 :root{--rail-w:236px}」，结果那个断点一次都没生效：
     700–960 的窗口里侧栏仍是用户上次的 300，顶栏与舞台各被挤掉 64px
     （responsive.js 在 960/700 两档各多出 8 处差异才暴露出来）。
     宽窗口才写内联；窄窗口交回样式表，resize 时重新算一次。 */
  const root = document.documentElement;
  if (window.innerWidth <= 960) root.style.removeProperty('--rail-w');
  else root.style.setProperty('--rail-w', Math.round(railClamp(railWidthNow())) + 'px');
  document.body.classList.toggle('rail-collapsed', !!(settings && settings.railCollapsed));
}
function toggleRailCollapse() {
  const next = !document.body.classList.contains('rail-collapsed');
  document.body.classList.toggle('rail-collapsed', next);
  if (typeof saveSettings === 'function') saveSettings({ railCollapsed: next });
}

/* 「点别处收起侧栏」（2026-12-12 十八改）
 *
 * 毛玻璃与影院里侧栏是**浮在内容上的抽屉**（不是占位三栏），所以它必须能被
 * 「点一下旁边」关掉 —— 否则开着抽屉想看画面只能再去找那颗按钮。
 *
 * 三条边界，缺一条就会咬到自己的脚：
 *  1. 只在变体主题下生效。经典版的侧栏是常驻的，点画面就收起会把人烦死。
 *  2. 抽屉里点任何东西**都不算**「点别处」：换台、搜索、拖 resizer 都要留在原地。
 *  3. 抽屉里开出来的浮层（设置/节目单/提醒/AI）也不算：那是从抽屉延伸出去的动作，
 *     点浮层就收侧栏等于把用户刚打开的面板连根拔了。
 *
 * 用捕获阶段：侧栏里的频道项、搜索框都可能在冒泡路上 stopPropagation，
 * 用冒泡会漏掉「点了个占位的空白处」这类情况，抽屉就关不掉了。
 */
function setupVariantRailDismiss() {
  if (window.__variantRailDismiss) return;
  window.__variantRailDismiss = true;
  document.addEventListener('click', (e) => {
    const layout = document.documentElement.dataset.layout;
    if (layout !== 'cinema') return;
    if (document.body.classList.contains('rail-collapsed')) return;
    const t = e.target;
    if (!t || !t.closest) return;
    if (t.closest('.rail') || t.closest('.rb-railbar') || t.closest('#railToggle')) return;
    if (t.closest('.settings-scrim') || t.closest('.settings')) return;
    toggleRailCollapse();
  }, true);
}
function setupRailManage() {
  try {
    applyRailState();
    // 变体主题下"点别处收起侧栏"（十八改）
    setupVariantRailDismiss();
    /* 两个节点、同一件事（2026-12-12 五改）：
       railToggle 在**侧栏头顶**（收起；用户要求把边栏管理图标搬到边栏左侧），
       railExpand 在**顶栏左上角**（展开，只在 body.rail-collapsed 时显示）。
       必须各绑一次 —— 侧栏收起后 .rail 是 display:none，里面那颗键跟着消失，
       没有回程键就再也展不开。 */
    const t = $('railToggle');
    if (t && !IS_TOUCH) t.addEventListener('click', toggleRailCollapse);
    const te = $('railExpand');
    if (te) te.addEventListener('click', toggleRailCollapse);
    /* 提醒键（2026-12-12 十改）：预约 + 录制合成一个面板，铃铛是它唯一的网页入口
       （另外两条是 ⇧⌘T / 菜单「录制」与「预约」，都走 openNotifyDrawer(pane)）。
       挂在这里而不是 60-rec 或 62-book：那颗键同时属于两个功能域，谁挂谁都得反向依赖
       另一侧 —— 而「打开面板」这件事本身是 core 的（openNotifyDrawer / setNotifyPane）。
       关闭的三条路径（X / 点遮罩 / Esc）也一并挂在这里，理由相同：面板只有一个壳，
       关闭动作也只该有一份实现，否则两个域各挂一次，日后再改就要改两处。 */
    const nb = $('notifyBtn');
    if (nb) nb.addEventListener('click', () => openNotifyDrawer());
    const nc = $('notifyClose');
    if (nc) nc.addEventListener('click', () => closeNotifyDrawer());
    const ns = $('notifyScrim');
    if (ns) ns.addEventListener('click', (e) => { if (e.target === ns) closeNotifyDrawer(); });
    /* 2026-12-13 十五改：分段按钮撤了（两段清单一屏内摞着），这里原来那条
       `#notifyTabs` 的委托因此一起删掉 —— 留着一颗查不到的节点只会让下一个人
       以为分段还在。位置在 openNotifyDrawer 里现算，窗口一变就重算。 */
    window.addEventListener('resize', () => {
      const sc = $('notifyScrim');
      if (sc && !sc.hidden) placeNotifyPopup();
    });
    /* 跨过 960 那条线要重新落一次：宽窗口写内联、窄窗口撤内联，是两条相反的处理。
       不重算的话，从 1440 缩到 800 会一直停在用户拖的宽度（媒体查询被内联压住），
       再放大会把上一档的 236 当成用户宽度。防抖 120ms —— 拖窗口时 resize 眨眼几百次。 */
    let tmr = 0;
    window.addEventListener('resize', () => {
      clearTimeout(tmr);
      tmr = setTimeout(applyRailState, 120);
    });
  } catch (e) {
    console.error('[rail] 侧栏管理绑定失败', e);
    if (typeof nativeBridge === 'object' && nativeBridge && nativeBridge.postMessage) {
      nativeBridge.postMessage({ action: 'jslog', msg: 'setupRailManage: ' + e.message });
    }
  }
}
/* 顶层先落一次：脚本一解析就把宽度写上，侧栏首帧即正确宽度 */
applyRailState();

function closeRailOnNarrow() { if (isNarrow()) closeRail(); }

function setupMobileUI() {
  if (!IS_TOUCH) return;
  /* 契约 docs/ui-contract.md §6：setup* 必须自带 try-catch 与 jslog。
     这里的失败后果很重——它跑在 initApp 途中，抛出去会连带后面
     setupEpgPanel / bindSettingsUI / applySettings / renderView 全不执行，
     表现为半死界面且没有任何日志线索。 */
  try {
    $('railToggle').addEventListener('click', () => {
      document.body.classList.contains('rail-open') ? closeRail() : openRail();
    });
    $('railScrim').addEventListener('click', closeRail);
    // 旋转/调窗口时从窄屏转宽屏，抽屉态复位
    window.addEventListener('resize', () => { if (!isNarrow()) closeRail(); });

    // iOS 外部播放器（VLC/Infuse，App Store 免签全格式内核）：
    // Safari 的 <video> 对 IPTV 混合流天花板低，专业播放器 App 走 URL Scheme 直连播放
    if (IS_IOS) {
      $('openVlc').addEventListener('click', () => openExternalStream('vlc'));
      $('openInfuse').addEventListener('click', () => openExternalStream('infuse'));
    }
  } catch (e) {
    try {
      if (nativeBridge) nativeBridge.postMessage({ action: 'jslog', msg: 'setupMobileUI: ' + e.message });
    } catch (_) { /* 网页版无桥 */ }
  }
}

/* 用 VLC / Infuse 打开当前频道（URL Scheme，x-callback-url 标准） */
function openExternalStream(kind) {
  const url = state.current && state.current.url;
  if (!url) return;
  const enc = encodeURIComponent(url);
  const target =
    kind === 'vlc'
      ? 'vlc://x-callback-url/stream?url=' + enc
      : 'infuse://x-callback-url/play?url=' + enc;
  window.location.href = target;
}

/* iOS 锁屏/灵动岛：显示正在播的频道，提供播放/暂停控制 */
function updateNowPlaying(ch) {
  if (!IS_IOS || !('mediaSession' in navigator)) return;
  try {
    const logo = premiumLogo(ch.name);
    navigator.mediaSession.metadata = new window.MediaMetadata({
      title: ch.name,
      artist: ch.group || 'IPTV 直播',
      artwork: logo ? [{ src: logo, sizes: '512x512', type: 'image/png' }] : [],
    });
    navigator.mediaSession.setActionHandler('play', () => { $('pause').click(); });
    navigator.mediaSession.setActionHandler('pause', () => { $('pause').click(); });
  } catch (e) { /* MediaSession 失败不影响播放 */ }
}

/* 切台后的界面收尾：iPhone 锁屏信息与窄屏收起抽屉（这两件属于壳层，不属于播放） */
bus.on(EV.channelSwitched, (ch) => {
  if (!ch) return;
  updateNowPlaying(ch);
  closeRailOnNarrow();
});
