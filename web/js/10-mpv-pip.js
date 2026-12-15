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
let mpvResizeEndTimer = 0;   // 缩放停止后的回补（见 onMpvResizeEnd）
let mpvObserver = null;
let mpvRectRaf = 0;     // 合帧用（见 syncMpvRectSoon）
let mpvLastRect = '';   // 上次同步的**内缩量**缓存（变化才跨桥，见 syncMpvRect）
let pipOn = false;      // 画中画中：画面在原生悬浮面板，主窗口不跟进 rect

/* ---------- 画中画（⇧⌘P / 菜单「播放 → 画中画」，仅内嵌版） ----------
 * 原生侧把 mpv 视图搬进悬浮面板；网页这边只管开关与状态提示。
 * 返回主窗口时清 rect 缓存，让下一次 syncMpvRect 立刻把视图放回 #screen。 */
async function togglePip() {
  if (!hasEmbeddedPlayer) { toast('画中画仅内嵌版（App）支持'); return; }
  if (!mpvOn && !pipOn) { toast('还没有在播的频道'); return; }
  const want = !pipOn;
  /* 先请求、成功才改状态（2026-12-13 修）。
   * 原来的顺序是「pipOn 翻转 → 点亮按钮 → await 一个必然失败的调用」，
   * 而 mpvCall 里的 .catch(() => null) 把失败吞了，于是界面显示"已进入画中画"、
   * 按钮亮着、toast 也弹了，画面上什么都没发生。
   * 这种假成功比直接报错更伤：用户会怀疑是自己不会用，而不是功能没做。 */
  const r = await mpvCallStrict('pip', { on: want });
  if (!r.ok) {
    toast('画中画暂不可用（本版未实现）');
    // 技术原因写日志而不是弹给用户："Swift 版是独立 NSPanel" 对人没用，对排查有用。
    if (nativeBridge) {
      nativeBridge.postMessage({ action: 'jslog', msg: '[pip] 请求失败：' + r.error }).catch(() => {});
    }
    return;
  }
  pipOn = want;
  const pb = $('pipBtn');
  if (pb) pb.classList.toggle('on', pipOn);
  // 叠加层跟着画面走：视图被搬进悬浮窗后，DOM 仍留在主窗口，必须收起
  if (typeof setOverlayPip === 'function') setOverlayPip(pipOn);
  if (!pipOn) {
    mpvLastRect = '';      // 强制重发主窗口 rect，播放视图回到 #screen
    syncMpvRect();
    toast('已返回主窗口');
  } else {
    toast('已进入画中画 · ⇧⌘P 或双击顶条返回');
  }
}

/* 原生广播的画中画状态（窗口被直接关掉 / 被系统收走时走这里）。
 * 只同步状态，不弹 toast：用户是自己关的，不需要再被告知一次。
 * `mpvLastRect` 必须清空 —— 否则回到主窗口后视图停在旧位置（半截画面）。 */
window.__pip = function (on) {
  const want = !!on;
  if (want === pipOn) return;
  pipOn = want;
  const pb = $('pipBtn');
  if (pb) pb.classList.toggle('on', pipOn);
  if (typeof setOverlayPip === 'function') setOverlayPip(pipOn);
  if (!pipOn) {
    mpvLastRect = '';
    syncMpvRect();
  }
};

function mpvCall(op, extra) {
  if (!nativeBridge) return Promise.resolve(null);
  return nativeBridge
    .postMessage(Object.assign({ action: 'mpv', op }, extra || {}))
    .catch(() => null);
}

/* 严格版：失败要能被上层看见。
 * 为什么留两个版本而不是把 mpvCall 改严格：rect 同步、位置跟随这类"尽力而为"的调用
 * 失败无所谓（下一帧还会再发），静默吞掉是对的；而用户主动拨了一个开关
 * （画中画、台标），失败必须报出来。一个函数同时承担两种语义，最后一定两头都不对。 */
function mpvCallStrict(op, extra) {
  if (!nativeBridge) return Promise.resolve({ ok: false, error: '当前不是内嵌版（App）' });
  return nativeBridge
    .postMessage(Object.assign({ action: 'mpv', op }, extra || {}))
    .then((r) => ({ ok: true, data: r }))
    .catch((e) => ({ ok: false, error: String((e && e.message) || e || '未知原因') }));
}

/* ---------- 把 #screen 的位置告诉原生（2026-12-14 晚改成「内缩量」） ----------
 *
 * 报的**不是**绝对 x/y/w/h，而是画面相对网页视口的四条内缩（左/上/右/下）。
 *
 * 为什么（用户原话「软件界面放大缩小的时候，播放画面的放大缩小和整体软件界面
 * 衔接不流畅，不丝滑」）：拖窗口边框时 window 的 resize 每帧都来一次，原来的实现
 * 每帧都跨一次桥送绝对矩形 —— postMessage（跨进程 + JSON）→ bridge → 再排队到
 * 主线程 setFrame:。三跳下来，画面永远在追**上一帧**的界面位置，看起来就是
 * 「画面被界面拖着走」。
 *
 * 内缩量的好处是它在窗口缩放时**不变**：拉着边框放大缩小，左/上/右/下四个数
 * 一模一样，`mpvLastRect` 一命中就直接返回，一次跨桥都没有。原生那边则靠
 * `autoresizingMask`（四边距固定、宽高吸收）在 AppKit 自己的 layout 里跟，零延迟。
 *
 * 换算方向与原生侧 `view.rs::apply_insets` 一一对应，改一边必须改另一边。
 * 这几个数只在**布局形状**变了时才动：切沉浸/影院布局、收展侧栏、nowbar 出现、
 * 进出全屏、画中画归位。那几种情况本来就该重算。
 */
function syncMpvRect() {
  if (!mpvOn) return;
  if (pipOn) return;   // 画中画时画面在悬浮面板里，主窗口 rect 不再驱动位置
  const el = $('screen');
  if (!el) return;
  const r = el.getBoundingClientRect();
  // 视口尺寸取根元素：它是 getBoundingClientRect 的原点，两者必须在同一坐标系里
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  if (r.width < 8 || r.height < 8 || vw <= 0 || vh <= 0) return;
  // 取整再比对：亚像素抖动不该触发跨桥，也不该让原生 setFrame 反复落 0.3pt 的位移
  const l = Math.round(r.left);
  const t = Math.round(r.top);
  const right = Math.round(vw - r.right);
  const bottom = Math.round(vh - r.bottom);
  const key = l + ',' + t + ',' + right + ',' + bottom;
  if (key === mpvLastRect) return;
  mpvLastRect = key;
  mpvCall('rect', { l, t, r: right, b: bottom, vw, vh });
}

/* resize 一次拖动会来几十次，ResizeObserver 也可能一帧来好几条；
 * 合到一帧里只量一次 —— getBoundingClientRect 是强制布局，频道列表六百多项时
 * 这一步是实打实的毫秒，放在 resize 回调里逐次跑会把布局抖动放大。 */
function syncMpvRectSoon() {
  if (mpvRectRaf) return;
  mpvRectRaf = requestAnimationFrame(() => {
    mpvRectRaf = 0;
    syncMpvRect();
  });
}

/* 拖动窗口期间，原生侧把视频视图右/上各外扩 16pt（overscan，见 main.rs 的
 * RESIZE_OVERSCAN）。停下之后必须把外扩收回来，否则静止时画面构图会永久偏
 * 1~2%。这里用「resize 停止 200ms」做回补：清掉内缩量缓存、强发一次 rect，
 * 原生 set_rect 走的 apply_rect 是 pad=0 的精确矩形。 */
function onMpvResizeEnd() {
  if (mpvResizeEndTimer) clearTimeout(mpvResizeEndTimer);
  mpvResizeEndTimer = setTimeout(() => {
    mpvResizeEndTimer = 0;
    mpvLastRect = '';
    syncMpvRect();
  }, 200);
}

function startMpvRectWatch() {
  stopMpvRectWatch();
  mpvObserver = new ResizeObserver(syncMpvRectSoon);
  mpvObserver.observe($('screen'));
  window.addEventListener('resize', syncMpvRectSoon);
  window.addEventListener('resize', onMpvResizeEnd);
  window.addEventListener('scroll', syncMpvRectSoon, true);
  // 滚动 / 布局变化基本都会触发上面几个事件，这里再兜一层，代价可以忽略
  mpvRectTimer = setInterval(syncMpvRect, 500);
}

function stopMpvRectWatch() {
  if (mpvObserver) {
    try { mpvObserver.disconnect(); } catch (e) {}
    mpvObserver = null;
  }
  window.removeEventListener('resize', syncMpvRectSoon);
  window.removeEventListener('resize', onMpvResizeEnd);
  window.removeEventListener('scroll', syncMpvRectSoon, true);
  if (mpvResizeEndTimer) {
    clearTimeout(mpvResizeEndTimer);
    mpvResizeEndTimer = 0;
  }
  if (mpvRectRaf) {
    cancelAnimationFrame(mpvRectRaf);
    mpvRectRaf = 0;
  }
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
  // 【顺序有意义，2026-12-14】换台命令先发出去，再去算视图矩形。
  // syncMpvRect 会 getBoundingClientRect（强制一次布局），列表有六百多个频道时
  // 这一步是实打实的毫秒；放在 play 前面等于把它加到「点了台名 → 内核开始拉流」上。
  const firing = mpvCall('play', { url });
  syncMpvRect();
  startMpvRectWatch();
  await firing;
  // hwdec 与画质档都不再「每次换台无条件重发」：两者都会让 mpv 重建视频链，
  // 而这两个调用原来正压在解复用器起播的窗口里（2026-12-14 实测切台后帧率掉一半）。
  applyHwdec();
  applyVideoQuality();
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
    /* https 线路握手失败时换 http 再试一次（2026-12-13）。
     * 真实现场：用户自建中继 `https://<ip>:10010/...` 的 TLS 只支持老协议，
     * 同一条路径 `http://` 是好的 —— 清单里写成 https 就整台播不了。
     * 只在**原生明确报 TLS/证书类失败**时才降级（原生从 mpv log message 里认出
     * SSL/TLS，写进 fail 文案），不能拿任意错误当借口降级：
     *   · 换过一次就记在 state.tlsDowngrade，同一地址不再来回跳；
     *   · 只换协议，主机与路径一字不动（与 updater 的 flip_scheme 同规矩）。 */
    if (/SSL|TLS|证书|握手/.test(text || '') && /^https:\/\//i.test(relayUrl)
        && state.tlsDowngrade !== relayUrl) {
      const httpUrl = relayUrl.replace(/^https:/i, 'http:');
      state.tlsDowngrade = relayUrl;
      toast('这条线路的 https 握手失败，已改用 http 重试');
      mpvPlay(httpUrl);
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
    setOverlay('播放已结束', '这个台没有新数据了，换一个试试。', false, null, true);
  }
};

/* ---------- 画质增强（三档）：按渲染器分两条路 ----------
 *
 * 2026-12-14 第二次重写。第一次（同日上午）把三档从 GPU 选项改成了 lavfi 滤镜，
 * 因为当时渲染上下文是 `MPV_RENDER_API_TYPE_SW`（软件），GPU 那些键软件渲染器压根不读。
 * 那个判断没错，但**方向反了**：问题不在「参数选错」，在于渲染器是软件。
 *
 * 现在渲染器改成 GPU 优先（`mpv/gl.rs`，OpenGL 离屏 FBO），于是：
 *   · GPU → 走 mpv **原生参数**，与 `mac-app/MpvPlayer.swift` 的 std/sharp 档逐项对齐。
 *     这些是 GPU 管线里的着色器与采样器，跑在**缩放之后**、在显卡上 —— 几乎不花时间。
 *   · 软件（GPU 上下文没建起来）→ 仍然走 lavfi。那条路在 CPU 上按**源分辨率**处理，
 *     4K 源的 deband 实测约 48ms/帧、首帧多 447ms（docs/tauri2-parity-audit.html §10）。
 *
 * 判据来自原生 `op=render`，不是猜。早期注释里那句「有内嵌内核就是 GPU」是错的：
 * GPU 上下文可能建不起来而静默回退，「猜」的代价正是画质档看着生效、其实没生效。
 */
const HQ_OFF = {
  scale: 'lanczos',
  cscale: 'bilinear',
  dscale: 'mitchell',
  'sigmoid-upscaling': 'no',
  'correct-downscaling': 'no',
  deband: 'no',
  sharpen: '0',
};
const HQ_STD = {
  scale: 'ewa_lanczossharp',
  cscale: 'ewa_lanczossoft',
  dscale: 'mitchell',
  'sigmoid-upscaling': 'yes',
  'correct-downscaling': 'yes',
  deband: 'yes',
  'deband-iterations': '4',
  'deband-threshold': '64',
  'deband-grain': '24',
  sharpen: '0',
};
const HQ_GPU = {
  off: HQ_OFF,
  std: HQ_STD,
  // 锐化档 = 标准档 + sharpen。2.0 取原版 `IPTV_SHARPEN` 的默认值（MpvPlayer.swift）。
  sharp: Object.assign({}, HQ_STD, { sharpen: '2.0' }),
};

/* 软件渲染路径专用（GPU 不可用时的兜底）。保留原样，因为老机器只能走这条。 */
const HQ_VF = {
  off: '',
  std: 'lavfi=[deband=1thr=0.02:2thr=0.02:3thr=0.02:4thr=0.02:range=16]',
  // unsharp 用 5x5 而不是 3x3：直播源普遍软编码 + 低码率，3x3 锐出来的主要是块效应。
  sharp:
    'lavfi=[deband=1thr=0.02:2thr=0.02:3thr=0.02:4thr=0.02:range=16,unsharp=5:5:1.2:5:5:0]',
};

let hqFailedFor = '';    // 上次报错的档位，避免同一档反复弹提示
let hqGpu = null;        // 渲染器是否 GPU（首次查询后缓存；进程内不会变）
/* 已经真正下发到内核的档位（"gpu|std" 这种键）。
 * 为什么记这个（2026-12-14 加，用户第三次说「切台没原版流畅」时查出来的）：
 * 原来每次换台都在 `loadfile` 之后紧接着发 1 次 hwdec + 10 次画质参数，
 * 正好压在解复用器起播那个窗口里 —— 每改一次缩放/滤镜参数，mpv 都要重建视频链。
 * 实测同一条 4K 流里，切台后帧率会从 50 掉到 16~24 再慢慢爬回来，就是这个原因。
 * 选项在同一进程内不会因为换文件而"回落"，所以只在**档位或渲染器变了**时才下发。 */
let hqApplied = '';

/* hwdec 的下发点只有这一处（2026-12-14）。
 * 为什么要收口：改 hwdec 会让 mpv 重建整条视频链，而原来换台时无条件在
 * `loadfile` 之后紧跟一次 hwdec —— 键位没变也照发。现在只在下发值真的变了才发，
 * 设置页改开关时也走这里，缓存不会和内核脱节（17-settings-ui.js 调 applyHwdec）。 */
let hwdecApplied = '';
function applyHwdec() {
  const want = settings.hwdec ? 'videotoolbox' : 'no';
  if (want === hwdecApplied) return Promise.resolve(true);
  return mpvCallStrict('setopt', { key: 'hwdec', value: want }).then((r) => {
    if (r.ok) hwdecApplied = want;
    return r.ok;
  });
}

async function rendererIsGPU() {
  if (hqGpu !== null) return hqGpu;
  const r = await mpvCallStrict('render');
  hqGpu = !!(r.ok && r.data && r.data.gpu);
  return hqGpu;
}

async function applyVideoQuality() {
  if (!mpvOn) return;   // 网页版没有内嵌内核
  const lv = hqLevel();
  const gpu = await rendererIsGPU();
  const key = (gpu ? 'gpu|' : 'sw|') + lv;

  /* 换台沿用已下发的档位：只回读、不重设。
     回读不是摆设 —— 它同时是「跳过」这件事的凭据：如果哪天内核真的在换流后
     把参数回落了，这两行日志会立刻显示值不对，而不是等用户看出画质变差。 */
  if (hqApplied === key) {
    const b1 = await mpvCallStrict('getopt', { key: gpu ? 'deband' : 'vf' });
    const b2 = await mpvCallStrict('getopt', { key: gpu ? 'scale' : 'deband' });
    const v1 = b1.ok && b1.data ? String(b1.data.value) : '（读不到）';
    const v2 = b2.ok && b2.data ? String(b2.data.value) : '（读不到）';
    if (nativeBridge) {
      nativeBridge.postMessage({
        action: 'jslog',
        msg: '[hq] 换台沿用 渲染器=' + (gpu ? 'GPU' : 'SW') + ' 档位=' + lv +
             ' 回读=' + (gpu ? 'deband:' + v1 + ' scale:' + v2 : 'vf:' + v1),
      }).catch(() => {});
    }
    return;
  }

  if (gpu) {
    // ---- GPU：原生着色器参数 ----
    // 查表取不到（未知档位）就落到 off，宁可不变也不要拿猜的档去套。
    const map = HQ_GPU[lv] || HQ_OFF;
    for (const k of Object.keys(map)) {
      const r = await mpvCallStrict('setopt', { key: k, value: map[k] });
      if (!r.ok) {
        if (hqFailedFor !== lv) {
          hqFailedFor = lv;
          toast('画质增强未生效（' + k + ' 被内核拒绝）');
        }
        if (nativeBridge) {
          nativeBridge.postMessage({
            action: 'jslog',
            msg: '[hq] GPU 档位=' + lv + ' 设置 ' + k + '=' + map[k] + ' 失败：' + r.error,
          }).catch(() => {});
        }
        return;
      }
    }
    // 内核若还留着上一台/上一次的 lavfi 滤镜，会盖住 GPU 着色器（两者叠加还更慢）
    await mpvCallStrict('setopt', { key: 'vf', value: '' });
    hqFailedFor = '';
    hqApplied = key;   // 下发成功才记：失败时下一次换台必须重试
    // 回读两个最能说明问题的键：deband（着色器开关）、scale（采样器）
    const b1 = await mpvCallStrict('getopt', { key: 'deband' });
    const b2 = await mpvCallStrict('getopt', { key: 'scale' });
    const v1 = b1.ok && b1.data ? String(b1.data.value) : '（读不到）';
    const v2 = b2.ok && b2.data ? String(b2.data.value) : '（读不到）';
    if (nativeBridge) {
      nativeBridge.postMessage({
        action: 'jslog',
        msg: '[hq] 渲染器=GPU 档位=' + lv + ' 下发=' + Object.keys(map).length +
             ' 项 回读=deband:' + v1 + ' scale:' + v2,
      }).catch(() => {});
    }
    return;
  }

  // ---- 软件渲染：lavfi 滤镜（CPU，按源分辨率处理） ----
  const vf = HQ_VF[lv] || '';
  const r = await mpvCallStrict('setopt', { key: 'vf', value: vf });
  if (!r.ok) {
    /* 失败必须说出来。这一档正是「看起来有效、其实没生效」的重灾区：
       用户没法从画面上区分「档位没起作用」和「这一档本来就这样」。 */
    if (hqFailedFor !== lv) {
      hqFailedFor = lv;
      toast('画质增强未生效（内核不支持该滤镜）');
    }
    if (nativeBridge) {
      nativeBridge.postMessage({ action: 'jslog', msg: '[hq] 设置 vf 失败：' + r.error }).catch(() => {});
    }
    return;
  }
  hqFailedFor = '';
  hqApplied = key;
  /* 回读一次再落日志（2026-12-14）。
     为什么非要回读：`setopt` 返回 ok 只说明"调用没报错"，不等于内核采纳了 ——
     当初 `scale` / `cscale` / `deband` / `sharpen` 写进软件渲染器时 rc=0、不报错、画面不动，
     全靠肉眼才发现。回读到的值才是事实，这也是随机抽查时唯一能从 tick.log
     看出「这一档真的下去了」的凭据。 */
  const back = await mpvCallStrict('getopt', { key: 'vf' });
  const got = back.ok && back.data && typeof back.data.value === 'string' ? back.data.value : '（读不到）';
  if (nativeBridge) {
    nativeBridge.postMessage({
      action: 'jslog',
      msg: '[hq] 渲染器=SW 档位=' + lv + ' 下发=' + (vf || '(空)') + ' 回读=' + (got || '(空)'),
    }).catch(() => {});
  }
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
  // 画面内静音角标（11-overlay.js）：控制条会自动隐藏，而"没声音"的疑问
  // 往往正好发生在它藏着的时候
  if (typeof setMuteBadge === 'function') setMuteBadge(muted);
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
