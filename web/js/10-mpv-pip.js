'use strict';
/* ---------- 内嵌播放内核（libmpv，仅内嵌版有） ----------
 *
 * 分工：原生拿一块视图盖在 #screen 上，mpv 负责解码和渲染；
 * 网页只做三件事——告诉它播什么、告诉它视图该在哪、以及接管失败提示。
 * 视图位置走 getBoundingClientRect：WKWebView 的可视区就是它的 frame，
 * 所以在网页里量到的坐标可以一比一还原成原生坐标。
 */

let mpvOn = false;
let mpvRectTimer = null;
let mpvObserver = null;
let mpvLastRect = '';   // 上次同步的 rect 缓存（变化才跨桥，见 syncMpvRect）
let pipOn = false;      // 画中画中：画面在原生悬浮面板，主窗口不跟进 rect

/* ---------- 画中画（⇧⌘P / 菜单「播放 → 画中画」，仅内嵌版） ----------
 * 原生侧把 mpv 视图搬进悬浮面板；网页这边只管开关与状态提示。
 * 返回主窗口时清 rect 缓存，让下一次 syncMpvRect 立刻把视图放回 #screen。 */
async function togglePip() {
  if (!hasEmbeddedPlayer) { toast('画中画仅内嵌版（App）支持'); return; }
  if (!mpvOn && !pipOn) { toast('还没有在播的频道'); return; }
  pipOn = !pipOn;
  const pb = $('pipBtn');
  if (pb) pb.classList.toggle('on', pipOn);
  await mpvCall('pip', { on: pipOn });
  if (!pipOn) {
    mpvLastRect = '';      // 强制重发主窗口 rect，播放视图回到 #screen
    syncMpvRect();
    toast('已返回主窗口');
  } else {
    toast('已进入画中画 · ⇧⌘P 或双击顶条返回');
  }
}

function mpvCall(op, extra) {
  if (!nativeBridge) return Promise.resolve(null);
  return nativeBridge
    .postMessage(Object.assign({ action: 'mpv', op }, extra || {}))
    .catch(() => null);
}

function syncMpvRect() {
  if (!mpvOn) return;
  if (pipOn) return;   // 画中画时画面在悬浮面板里，主窗口 rect 不再驱动位置
  const el = $('screen');
  if (!el) return;
  const r = el.getBoundingClientRect();
  if (r.width < 8 || r.height < 8) return;
  // rect 没变就不跨桥：500ms 轮询兜底场景 99% 是静止的，原实现每 500ms 白发一次
  // postMessage + JSON 序列化（实测优化点，2026-12-02）
  const key = Math.round(r.x) + ',' + Math.round(r.y) + ',' + Math.round(r.width) + ',' + Math.round(r.height);
  if (key === mpvLastRect) return;
  mpvLastRect = key;
  mpvCall('rect', { x: r.x, y: r.y, w: r.width, h: r.height });
}

function startMpvRectWatch() {
  stopMpvRectWatch();
  mpvObserver = new ResizeObserver(syncMpvRect);
  mpvObserver.observe($('screen'));
  window.addEventListener('resize', syncMpvRect);
  window.addEventListener('scroll', syncMpvRect, true);
  // 滚动 / 布局变化基本都会触发上面几个事件，这里再兜一层，代价可以忽略
  mpvRectTimer = setInterval(syncMpvRect, 500);
}

function stopMpvRectWatch() {
  if (mpvObserver) {
    try { mpvObserver.disconnect(); } catch (e) {}
    mpvObserver = null;
  }
  window.removeEventListener('resize', syncMpvRect);
  window.removeEventListener('scroll', syncMpvRect, true);
  if (mpvRectTimer) {
    clearInterval(mpvRectTimer);
    mpvRectTimer = null;
  }
}

async function mpvPlay(url) {
  mpvOn = true;
  mpvPaused = false;
  syncMpvRect();
  startMpvRectWatch();
  await mpvCall('play', { url });
  await mpvCall('setopt', { key: 'hwdec', value: settings.hwdec ? 'videotoolbox' : 'no' });
  applyVideoQuality();   // 每个新频道都重设一次（mpv 换流后部分属性会回落）
  await mpvCall('overlay', { hidden: false }); // 确保画面层可见（暂停时会被隐藏）
  // mpv 内核的音量跟随全局设置（新内核默认 100，得推一次）
  applyVolume(curVol(), false);
}

async function mpvStop() {
  mpvOn = false;
  mpvPaused = false;
  stopMpvRectWatch();
  await mpvCall('stop');
}

// 原生菜单栏 → 网页 的入口（main.swift 用 evaluateJavaScript 调它）
//
// ⚠️ 新增/改名动作必须两边同时改：
//    ① 这里加一个 case
//    ② main.swift 的 buildMenu 里加 menuItem(action: "同名")
//    漏掉任何一边的症状都是「菜单能点、但什么都不发生」，而且 sendAction 返回 true、
//    evaluateJavaScript 也不报错 —— 2026-11-30 就是在这上面栽了半天（另一边传的还不是字符串）。
//    改动后建议跑 IPTV_MENU_ACT=1 做端到端自检，判定标准是网页状态真的变了。
window.__kaitaiMenu = function (action) {
  // 容错：原生侧历史版本传的是数组 ["fav"]，这里统一拆成字符串，
  // 免得两边签名对不上时「什么都不发生」又没有任何报错（2026-11-30 踩过）
  if (Array.isArray(action)) action = action[0];
  switch (action) {
    case 'pause': $('pause').click(); break;
    case 'retry': $('retry').click(); break;
    case 'pip': togglePip(); break;
    case 'copy':
      if (state.current) navigator.clipboard.writeText(absChannelUrl(state.current.url));
      break;
    case 'settings': $('settingsBtn').click(); break;
    // 源管理（2026-12-02 菜单「频道 → 源管理…」，原侧边栏按钮已移除）
    case 'sources': openSourcePanel(); break;
    // 录制任务 / AI 节目管家 / 预约节目（菜单「高级」，⇧⌘T / ⇧⌘A / ⇧⌘B；仅 App 内可用）
    case 'rec': if (typeof openRecDrawer === 'function') openRecDrawer(); break;
    case 'ai': if (typeof openAiDrawer === 'function') openAiDrawer(); break;
    case 'book': if (typeof openBookDrawer === 'function') openBookDrawer(); break;
    case 'watch': openWatchDrawer(); break;
    case 'epggrid': openEpgGrid(); break;
    case 'checkupd': { const b = $('checkupd'); if (!b.hidden) b.click(); break; }
    case 'update': { const b = $('update'); if (!b.hidden) b.click(); break; }
    // 画质三档（菜单「播放 → 画质增强」）
    case 'hq-off': saveSettings({ hq: 'off' }); break;
    case 'hq-std': saveSettings({ hq: 'std' }); break;
    case 'hq-sharp': saveSettings({ hq: 'sharp' }); break;
    // 频道
    case 'fav': favCurrent(); break;
    case 'prev': stepChannel(-1); break;
    case 'next': stepChannel(1); break;
    case 'search': focusSearch(); break;
    // 音量（菜单「播放 → 音量 ±」，与 ←→ 同样的步长 5）
    case 'volup': applyVolume(Math.min(100, curVol() + 5), true); break;
    case 'voldown': applyVolume(Math.max(0, curVol() - 5), true); break;
    // 睡眠定时（菜单「播放 → 睡眠定时」）
    case 'sleep-off': setSleep(0); break;
    case 'sleep-30': setSleep(30); break;
    case 'sleep-60': setSleep(60); break;
    case 'sleep-90': setSleep(90); break;
    // 设置项也接到菜单上（2026-11-30）：面板保留为完整入口，常用项在菜单里直接勾选。
    // 改完 applySettings 会把状态回推给原生，菜单里的勾/单选跟着变。
    case 'theme-light': saveSettings({ theme: 'light' }); break;
    case 'theme-dark': saveSettings({ theme: 'dark' }); break;
    case 'theme-system': saveSettings({ theme: 'system' }); break;
    case 'density-normal': saveSettings({ density: 'normal' }); break;
    case 'density-compact': saveSettings({ density: 'compact' }); break;
    case 'favonly': saveSettings({ favOnly: !settings.favOnly }); break;
    case 'resume': saveSettings({ resume: !settings.resume }); break;
    case 'hwdec': saveSettings({ hwdec: !settings.hwdec }); break;
  }
};

// 原生「在浏览器打开」先取当前直链，再交给 NSWorkspace
window.__kaitaiCurrentURL = function () {
  return state.current ? absChannelUrl(state.current.url) : '';
};

/* 相对地址（内置清单的 /ysp/…）补全为绝对地址：复制直链 / 浏览器打开都用它，
 * 否则剪贴板里是一条没有主机的半截链接 */
function absChannelUrl(url) {
  const u = String(url || '');
  return /^\/[^/]/.test(u) ? location.origin + u : u;
}

// 原生 → 网页 的回调入口（main.swift 用 evaluateJavaScript 调它）
window.__mpv = function (kind, text) {
  if (kind === 'firstframe') {
    setOverlay(null);
    return;
  }
  if (kind === 'fail') {
    mpvOn = false;
    stopMpvRectWatch();
    $('pause').disabled = true;

    // 央视频中继线路的瞬时故障（取票超时 / 票池打满 / 上游节点抖动）值得一次自动补枪：
    // 先探一次中继——探头已经恢复（换票在后台跑完了）就直接重播；仍是 502 就把中继
    // 写的真实原因（"票池已满"/"接口拒绝"…）端出来，比干巴巴的 loading failed 有用。
    const relayUrl = state.current ? resolvePlayUrl(state.current.url) : '';
    if (isYspRelayUrl(relayUrl) && state.yspRetried !== relayUrl) {
      yspRelayHeal(relayUrl, '内嵌播放器解码失败：' + (text || '未知原因'));
      return;
    }
    failPlayback('内嵌播放器解码失败：' + (text || '未知原因') + '。');
    return;
  }
  if (kind === 'ended') {
    mpvOn = false;
    stopMpvRectWatch();
    $('pause').disabled = true;
    // 直播没有「播完」这回事：中继线路收到 EOF，是中继回退链给了一段非清单文本
    // （v1.8.x 裸 302 到远程中继时，远程被风控会回 200+错误文本，mpv 当清单解析
    // 失败按流结束处理，2026-12-03 用户截图实锤）。和 fail 一样自动补一枪，
    // 别拿「播放已结束」把用户晾在这。
    const relayUrl = state.current ? resolvePlayUrl(state.current.url) : '';
    if (isYspRelayUrl(relayUrl) && state.yspRetried !== relayUrl) {
      yspRelayHeal(relayUrl, '直播流中断');
      return;
    }
    setOverlay('播放已结束', '这个台没有新数据了，换一个试试。', false);
  }
};

/* 央视频中继线路的自动重连：探一次中继，恢复就直接重播，仍 502 亮出中继写的真实原因，
 * 并在 20 秒后再补最后一次（上游风控窗口通常几十秒到几分钟，第二次不用用户动手）。
 * 每次播放动作只补一轮（playChannel / 重试按钮会重置 yspRetried），防死循环。
 * yspHealRetryMs 是 let 不是 const：冒烟测试要把它调到几百毫秒，别真等 20 秒。 */
let yspHealRetryMs = 20000;
function yspRelayHeal(relayUrl, failText) {
  state.yspRetried = relayUrl;
  setOverlay('央视频中继开小差了，自动重连…', '', false);
  const stillHere = () => state.current && resolvePlayUrl(state.current.url) === relayUrl;
  fetch(relayUrl, { cache: 'no-store' })
    .then(async (res) => {
      if (!stillHere()) return;   // 探测期间用户已换台/停止：结果直接作废
      if (res.ok) {
        enablePause(true);
        mpvPlay(relayUrl);
        return;
      }
      const reason = (await res.text()).trim().replace(/\s+/g, ' ');
      setOverlay('中继还在恢复中，稍后再自动试一次…', reason, false);
      setTimeout(() => {
        if (!stillHere()) return;
        fetch(relayUrl, { cache: 'no-store' })
          .then((res2) => {
            if (!stillHere()) return;
            if (res2.ok) {
              enablePause(true);
              mpvPlay(relayUrl);
            } else {
              failPlayback(failText + '。中继说：' + reason);
            }
          })
          .catch(() => { if (stillHere()) failPlayback(failText + '。本地中继无响应，请重启 App 后再试。'); });
      }, yspHealRetryMs);
    })
    .catch(() => {
      if (!stillHere()) return;
      failPlayback(failText + '。本地中继无响应，请重启 App 后再试。');
    });
}

/* ---------- 暂停 / 音量（两条播放路径共用） ---------- */

let mpvPaused = false;
const VOL_KEY = 'kaitai-vol';

function curVol() {
  let v = 100;
  try { v = parseInt(localStorage.getItem(VOL_KEY) ?? '100', 10); } catch (e) {}
  return Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : 100;
}

/* 平面风格的音量图标（线性 SVG，跟随文字色，替代 emoji） */
const VOL_ON =
  '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>';
const VOL_OFF =
  '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>';

function applyVolume(v, persist) {
  if (persist) {
    try { localStorage.setItem(VOL_KEY, String(v)); } catch (e) {}
  }
  const muted = v === 0;
  // 记住最后一次非零音量：无论是图标静音还是拖到 0，点图标都能回到原来的音量
  if (!muted) state.prevVol = v;
  $('vol').value = v;
  $('volico').innerHTML = muted ? VOL_OFF : VOL_ON;
  $('volico').title = muted ? '取消静音（M）' : '静音（M）';
  $('volico').setAttribute('aria-label', muted ? '取消静音' : '静音');
  $('volwrap').classList.toggle('muted', muted);
  if (mpvOn) mpvCall('volume', { value: v });
  const video = $('video');
  video.muted = muted;
  video.volume = v / 100;
}

/* 暂停/播放状态图标：暂停时常驻，恢复播放后短暂显示再淡出 */
const STATE_PAUSE =
  '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4.5" height="16" rx="1.5"/><rect x="13.5" y="4" width="4.5" height="16" rx="1.5"/></svg>';
const STATE_PLAY =
  '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 4.8c0-1.2 1.3-1.9 2.3-1.3l11 6.9c1 .6 1 2 0 2.6l-11 6.9c-1 .6-2.3-.1-2.3-1.3V4.8z"/></svg>';

let playStateTimer = null;

function showPlayState(paused) {
  const el = $('playState');
  // 连接中/失败等覆盖层显示时不抢镜
  if (!$('overlay').classList.contains('hide')) {
    el.classList.remove('show');
    return;
  }
  $('playStateBadge').innerHTML = paused ? STATE_PAUSE : STATE_PLAY;
  el.classList.add('show');
  clearTimeout(playStateTimer);
  if (!paused) {
    playStateTimer = setTimeout(() => el.classList.remove('show'), 700);
  }
}

function setPauseUI(paused) {
  $('pause').textContent = paused ? '▶ 播放' : '⏸ 暂停';
  showPlayState(paused);
}

function enablePause(on) {
  $('pause').disabled = !on;
  setPauseUI(mpvPaused);
}
