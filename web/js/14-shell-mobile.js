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
