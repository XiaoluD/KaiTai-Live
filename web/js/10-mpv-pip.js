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
  // 上一台的画面参数立刻作废：原生侧要等新流解析出 SPS/PMT 才会再报，
  // 这段空窗期（几百毫秒到几秒）里如果留着旧值，流信息面板会显示上一台的分辨率。
  window.__mpvMedia = null;
  syncMpvRect();
  startMpvRectWatch();
  await mpvCall('play', { url });
  await mpvCall('setopt', { key: 'hwdec', value: settings.hwdec ? 'videotoolbox' : 'no' });
  applyVideoQuality();   // 每个新频道都重设一次（mpv 换流后部分属性会回落）
  // （原 mpvCall('overlay') 已退役：层级翻转后网页盖在 mpv 之上，画面层常显即可）
  // mpv 内核的音量跟随全局设置（新内核默认 100，得推一次）
  applyVolume(curVol(), false);
}

async function mpvStop() {
  mpvOn = false;
  mpvPaused = false;
  stopMpvRectWatch();
  await mpvCall('stop');
}

/* 向原生要一份「当前画面参数」快照（2026-12-13）。
 * 流信息面板是「打开时取值」的设计，所以它由面板来要，而不是靠原生不停推：
 * 换台时上面 mpvPlay() 会把 __mpvMedia 清空，而 mpv 对相同分辨率的新流不会再发
 * width 变化通知 —— 两条一夹，推送就断了。请求这条路原生侧不去重（readMediaInfo），
 * 读到什么给什么。回包走 window.__mpv('media', json)，与本函数无关。 */
async function mpvRefreshMedia() {
  if (!mpvOn) return;
  await mpvCall('media');
}

// 原生菜单入口已迁到 15-menu.js（走 cmds 命令表，本文件只登记自己负责的命令，
// 见文件末尾的 cmds.on 块）。这样菜单层不再需要逐个认识各功能模块。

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
    bus.emit(EV.firstFrame);   // 只报事实：控制条淡出计时由 50-bindings 订阅（分层约束，10 不能调上层函数）
    return;
  }
  // 画面参数（2026-12-12，2026-12-13 补请求路径）：mpv 渲染在自己图层里，
  // 网页的 video.videoWidth 永远是 0，流信息面板「画面」那行只能写「读不到」。
  // 原生侧从 mpv 读出宽高/编码/帧率/码率（以及已播/缓冲）后送过来，这里只存 ——
  // 谁要谁读（面板打开那一刻取一次），因为面板是「打开时取值」的设计，
  // 挂响应式会让整棵画面子树不停重画，而这棵子树还被旧代码按 id 抓着。
  // text 是一段 JSON 字符串（notifyMPV 只有两个参数，没地方放结构体）。
  //
  // 回包时如果面板正开着就重画一次：这条消息既可能是推送（换台/分辨率变化），
  // 也可能是面板主动要的快照 —— 两种情况下用户都在看着那九行，都得跟着更新。
  if (kind === 'media') {
    try { window.__mpvMedia = JSON.parse(text || '{}'); } catch (e) { window.__mpvMedia = null; }
    bus.emit(EV.mpvMedia);   // 只报事实：面板是否要重画由 50-bindings 决定（分层约束）
    return;
  }
  if (kind === 'fail') {
    mpvOn = false;
    stopMpvRectWatch();
    $('pause').disabled = true;
    // 央视频中继线路的瞬时故障（取票超时 / 票池打满 / 上游节点抖动）值得一次自动补枪：
    // 先探一次中继——探头已经恢复（换票在后台跑完了）就直接重播；仍是 502 就把中继
    // 写的真实原因（"票池已满"/"接口拒绝"…）端出来，比干巴巴的 loading failed 有用。
    // 2026-12-08 合并 v1.9.0：自愈在本层（握有 mpvPlay/state），兜底仍走事件交给播放层，
    // 保持「10 只报事实、40 负责换线/给提示」的解耦方向。
    const relayUrl = state.current ? resolvePlayUrl(state.current.url) : '';
    if (isYspRelayUrl(relayUrl) && state.yspRetried !== relayUrl) {
      yspRelayHeal(relayUrl, '内嵌播放器解码失败：' + (text || '未知原因'));
      return;
    }
    // 只报事实：补救（换线路/给提示）由播放层订阅 playbackFailed 处理
    bus.emit(EV.playbackFailed, { detail: '内嵌播放器解码失败：' + (text || '未知原因') + '。' });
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

/* ---------- 画质增强（mpv 渲染参数，三档） ----------
 * off   ：全部还原 mpv 默认值
 * std   ：高质量缩放 + 去色带，不加锐化。画面干净，副作用最小
 * sharp ：在 std 基础上加明显边缘锐化（sharpen=2.0，mpv 官方建议的可见范围）。
 *         低码率源观感更利落，但块效应和暗部噪点会被一起放大——这是"锐化档"的代价
 * 三档都不开 interpolation：会增加 1 帧以上延迟，直播不能接受。
 * 全部走 setopt 桥（Swift 侧是 mpv_set_property_string），播放中即时生效。
 */
const HQ_BASE = {
  scale: 'ewa_lanczossharp',      // 上采样最锐，1080p → Retina 全屏收益最大
  cscale: 'ewa_lanczossoft',      // 色度单独用软一点的，减少彩边
  dscale: 'mitchell',
  'sigmoid-upscaling': 'yes',     // 抑制振铃
  'correct-downscaling': 'yes',   // 缩小画面时不丢细节
  deband: 'yes',                  // 去色带：低码率直播最直观的一项
  'deband-iterations': '4',
  'deband-threshold': '64',
  'deband-grain': '24'            // 保留少量颗粒，避免「涂抹感」
};
// 还原 mpv 默认：scale=lanczos、cscale=bilinear、deband=no、sharpen=0
const HQ_OFF = {
  scale: 'lanczos',
  cscale: 'bilinear',
  dscale: 'mitchell',
  'sigmoid-upscaling': 'no',
  'correct-downscaling': 'no',
  deband: 'no',
  sharpen: '0'
};

function applyVideoQuality() {
  if (!mpvOn) return;   // 网页版没有内嵌内核，跳过
  const lv = hqLevel();
  let map;
  if (lv === 'off') {
    map = HQ_OFF;
  } else {
    map = Object.assign({}, HQ_BASE);
    // 锐化：mpv 官方建议可见范围是 2–4。之前 0.35 低了近 10 倍，
    // 实测同帧 PSNR 48.5dB（几乎无差异）；提到 2.0 后 30.1dB，肉眼可见。
    // std 档不锐化（保持"干净"），sharp 档才上 2.0。
    map.sharpen = lv === 'sharp' ? '2.0' : '0';
  }
  Object.keys(map).forEach((k) => mpvCall('setopt', { key: k, value: map[k] }));
}


/* 这三档属于「mpv 渲染参数」，跟播放内核一起放，避免启动文件既管设置又管 mpv 细节。
   档位归一（hqLevel）在 00-core，这里只负责把档位翻成 setopt 调用。 */

/* 央视频中继线路的自动重连：探一次中继，恢复就直接重播，仍 502 亮出中继写的真实原因，
 * 并在 20 秒后再补最后一次（上游风控窗口通常几十秒到几分钟，第二次不用用户动手）。
 * 每次播放动作只补一轮（playChannel / 重试按钮会重置 yspRetried），防死循环。
 * yspHealRetryMs 是 let 不是 const：冒烟测试要把它调到几百毫秒，别真等 20 秒。 */
/* 自愈失败后的兜底：走事件交给播放层（failPlayback 在 40-playback），
   不直调——否则 10 ↔ 40 形成双向依赖（2026-12-08 合并闸门实测）。 */
const healFail = (detail) => bus.emit(EV.playbackFailed, { detail });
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
              healFail(failText + '。中继说：' + reason);
            }
          })
          .catch(() => { if (stillHere()) healFail(failText + '。本地中继无响应，请重启 App 后再试。'); });
      }, yspHealRetryMs);
    })
    .catch(() => {
      if (!stillHere()) return;
      healFail(failText + '。本地中继无响应，请重启 App 后再试。');
    });
}

/* ---------- 暂停 / 音量（两条播放路径共用） ---------- */

let mpvPaused = false;
const VOL_KEY = STORE_KEYS.vol;

function curVol() {
  let v = 100;
  v = store.num(VOL_KEY, 100);
  return Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : 100;
}

/* 音量图标（2026-12-12 六改）：换成播放器标准字形 —— **实心喇叭 + 两条弧线**。
   上一版是描边的空心梯形 + 一条弧，15px 下一堆细线挤在一起；而且它跟控制条新换的
   实心暂停/播放不是同一套语言。19px 与控制条的 20px 图标同一档（差 1px 是因为
   喇叭的横向占比更大，同高会显得比邻居胖）。
   注意 fill 与 stroke 同一颜色：喇叭带 1 圈同色描边把尖角磨圆，和暂停键的做法一致。 */
const VOL_ON =
  '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6.4 9H2.8v6h3.6L11 19z" fill="currentColor"/><path d="M15.4 8.8a4.6 4.6 0 0 1 0 6.4"/><path d="M18.4 6a8.6 8.6 0 0 1 0 12"/></svg>';
const VOL_OFF =
  '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6.4 9H2.8v6h3.6L11 19z" fill="currentColor"/><path d="M15.6 9.2l5.2 5.6"/><path d="M20.8 9.2l-5.2 5.6"/></svg>';

function applyVolume(v, persist) {
  if (persist) {
    store.set(VOL_KEY, v);
  }
  const muted = v === 0;
  // 记住最后一次非零音量：无论是图标静音还是拖到 0，点图标都能回到原来的音量
  if (!muted) stateW.prevVol(v);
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
  /* 2026-12-11：`textContent = '▶ 播放' / '⏸ 暂停'` 改成图标 + 独立 span 文案
     （▶ 与 ⏸ 在不同字体里宽度差 30%，切换时按钮会横向抖一下）。
     2026-12-12 五改：**文案也去掉了**，只剩 18px 图标，34×34 方键（用户：
     「播放区这边也改造下，去掉文字，更换大一点的图标」）。
     于是「现在是暂停还是播放」只能由图形本身表达 —— play 是三角、pause 是两竖，
     比任何两个字都直接。可访问名同步切，读屏才不会一直念「暂停」。
     ⚠️ 这里必须整段重写 innerHTML（按钮是 34×34 的方键，没有别的子节点），
     并且 **不能再写 .ctl-label** —— 那个 span 已经不存在了，写了会多出半截文字。 */
  $('pause').innerHTML = icon(paused ? 'play' : 'pause', 20);
  const pb = $('pause');
  if (pb) {
    pb.setAttribute('aria-label', paused ? '继续' : '暂停');
    pb.title = paused ? '继续（空格）' : '暂停（空格）';
  }
  showPlayState(paused);
}

function enablePause(on) {
  $('pause').disabled = !on;
  setPauseUI(mpvPaused);
}

/* （原「抽屉收起后恢复 mpv 画面层」的 drawerClosed 订阅已退役：
   层级翻转后网页常驻 mpv 之上，抽屉开关不再触碰画面层） */

/* ---------- 本模块对外暴露的菜单命令 ----------
   原生菜单只给个名字，实现在这里。新增菜单项时在对应模块登记即可，
   15-menu.js 不需要改（见 05-bus.js 的 cmds 说明）。 */
cmds.on('pause', () => $('pause').click());
cmds.on('retry', () => $('retry').click());
cmds.on('pip', togglePip);
cmds.on('settings', () => $('settingsBtn').click());
cmds.on('copy', () => {
  if (state.current) navigator.clipboard.writeText(absChannelUrl(state.current.url));
});
// 音量步长 5，与 ←→ 一致（菜单「播放 → 音量 ±」）
cmds.on('volup', () => applyVolume(Math.min(100, curVol() + 5), true));
cmds.on('voldown', () => applyVolume(Math.max(0, curVol() - 5), true));
