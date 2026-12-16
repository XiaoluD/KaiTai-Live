'use strict';
/* ---------- 全屏模式与空闲淡出（2026-12-16 从 50-bindings.js 拆出） ----------
 * 内容：窗口全屏（applyFsMode / enterFsMode / exitFsMode / toggleFullscreen / isTauriShell，
 * window.__kaitaiWinFs 的落点）与两枚 2.6s 空闲计时器（fs-idle 隐藏鼠标/控件、pb-idle 淡出控制条）。
 * 窗口是否全屏是唯一事实来源：Tauri 壳只发 window-fs 请求，原生 emit winfs → applyFsMode 改类名。
 * 本文件只声明不执行（仅一行 window.__kaitaiWinFs 赋值）；监听仍在 50-bindings.js 的 bindAll()。 */

/* ---------- 播放器全屏：隐藏侧边栏/顶栏，画面铺满整个屏幕 ---------- */
let fsIdleTimer = null;

function isFsMode() { return document.body.classList.contains('fs-mode'); }

function fsWake() {
  document.body.classList.remove('fs-idle');
  clearTimeout(fsIdleTimer);
  fsIdleTimer = setTimeout(() => document.body.classList.add('fs-idle'), 2600);
}

/* ---------- 画面内控制条自动隐藏（.playbar → body.pb-idle，2.6s 同节奏） ----------
   淡出必须同时满足：正在播 + 无状态浮层 + 无抽屉 + 焦点不在条内。
   暂停/连接中/出错/空状态时控制条长驻——通用播放器惯例，暂停键永远点得到。 */
let pbIdleTimer = null;

function pbCanHide() {
  if (!$('overlay').classList.contains('hide')) return false;      // 空状态 / 连接中 / 出错（浮层兜底）
  if (anyDrawerOpen()) return false;                               // 抽屉开着：用户在操作
  if ($('playbar').contains(document.activeElement)) return false; // 焦点在控制条内（键盘可达性）
  return mpvOn ? !mpvPaused : (!$('video').paused && !$('video').ended);
}

function pbWake() {
  document.body.classList.remove('pb-idle');
  clearTimeout(pbIdleTimer);
  pbIdleTimer = setTimeout(() => { if (pbCanHide()) document.body.classList.add('pb-idle'); }, 2600);
}

/* ---------- 播放器全屏：**窗口状态是唯一事实来源**（2026-12-13 重做） ----------
 * 三个入口都会改「窗口是否全屏」：菜单 ⌃⌘F、系统绿灯、控制条那颗按钮（或 F 键）。
 *
 * 以前这颗按钮在 Tauri 壳里只做了半套：先给 body 挂 fs-mode，再调
 * `mpvCall('fullscreen')` —— 而那个 op 在 Tauri 侧**一直返回 Err**
 * （bridge 的 handle_mpv 末尾写着「全屏由网页 requestFullscreen 或窗口 API 负责」）。
 * 于是用户看到的是「侧栏顶栏都收起了，窗口还是原来那个窗口」：UI 全屏了、画面没全屏。
 * 这也正是 2026-12-13「设置按钮和播放条叠在一起」那次排查的现场 —— 全屏真的生效了
 * 才会把图标轨底部的设置键顶进播放条那一行。
 *
 * 现在统一成两个动作：
 *   · 原生壳（Tauri）→ 只发请求 `{action:'window-fs', on:true/false}`，**不自己加类名**。
 *     窗口真进出全屏后，原生 emit `winfs`（main.rs 的 on_window_event），
 *     由 applyFsMode() 统一改类名。网页自己加就又回到"半套全屏"的老路上；
 *   · 网页壳 → 走浏览器 Fullscreen API（iOS 走 video 元素原生全屏）。
 *     （Swift 旧壳的 `mpv fullscreen` 分支已于 2026-12-16 随该壳停发删除；
 *       Tauri 壳从未实现该 op，见 bridge.rs 的 `"fullscreen" => Err(..)` 墓碑。）
 */
function isTauriShell() {
  // 优先用垫片打的标（js/00-tauri-bridge.js 末尾 `window.__kaitaiShell = 'tauri2'`），
  // 它比直接探测 `__TAURI_INTERNALS__` 稳：垫片装失败时不会误判成 Tauri 壳。
  return window.__kaitaiShell === 'tauri2' || !!window.__TAURI_INTERNALS__;
}

/* 原生侧窗口全屏状态变了的唯一落点（来源不限：菜单 / 绿灯 / 网页按钮）。
   ⚠️ Tauri 壳内**只有这里**能加删 fs-mode —— 单一写入口是这次重做的一半价值。 */
function applyFsMode(on) {
  if (on) {
    document.body.classList.add('fs-mode');
    fsWake();
    pbWake();
  } else {
    document.body.classList.remove('fs-mode', 'fs-idle');
    clearTimeout(fsIdleTimer);
  }
  // 一行可断言的读数（2026-12-13）。为什么值得专门落盘：这次故障的形态是
  // 「UI 收起了、窗口没全屏」，两个半套状态从外面看一模一样 —— 界面上没有任何东西
  // 能区分「窗口真全屏了、网页也收到了」和「窗口没动、网页自己贴了个 fs-mode」。
  // 现在 tick.log 里 `[web] fs-mode=1` 出现一次，就证明 winfs 这条反向通道真的通了
  // （vite 的 fullscreen-native.js 只能证明契约，证明不了真壳）。
  try {
    nativeBridge.postMessage({ action: 'jslog', msg: '[web] fs-mode=' + (on ? 1 : 0) });
  } catch (_) {}
}
window.__kaitaiWinFs = applyFsMode;

function enterFsMode() {
  if (isTauriShell()) {
    // 计时器先复活：窗口要做 0.4s 左右的动画，这期间鼠标不动也不该判空闲
    fsWake();
    pbWake();
    nativeBridge.postMessage({ action: 'window-fs', on: true });
    return;
  }
  document.body.classList.add('fs-mode');
  fsWake();
  pbWake();
  if (IS_IOS && $('video').webkitEnterFullscreen) {
    // iOS Safari/PWA 只支持 video 元素的原生全屏（自带旋转与系统控制条）
    $('video').webkitEnterFullscreen();
    document.body.classList.remove('fs-mode', 'fs-idle');
  } else {
    $('screen').requestFullscreen?.().catch(() => {});
  }
}

function exitFsMode() {
  if (isTauriShell()) {
    nativeBridge.postMessage({ action: 'window-fs', on: false });
    return;
  }
  document.body.classList.remove('fs-mode', 'fs-idle');
  clearTimeout(fsIdleTimer);
  if (IS_IOS && $('video').webkitExitFullscreen) {
    $('video').webkitExitFullscreen();
  } else if (document.fullscreenElement) {
    document.exitFullscreen();
  }
}

function toggleFullscreen() {
  if (isFsMode()) exitFsMode();
  else enterFsMode();
}
