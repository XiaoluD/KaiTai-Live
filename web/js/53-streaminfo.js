'use strict';
/* ---------- 流信息浮层（2026-12-16 从 50-bindings.js 拆出） ----------
 * 画面右上角那枚图标点开的面板：打开时现算 streamInfoRows（频道 / 源 / 协议 / 内核 / 画面 /
 * 已播 / 缓冲 / 中继 / 地址），mediaText 读 window.__mpvMedia（原生上报的宽高/编码/帧率/码率），
 * 读不到就写「—」不猜；图标 5s 空闲淡出（siWake / SI_IDLE_MS）也在这里。
 * 本文件只声明不执行；监听与订阅仍在 50-bindings.js 的 bindAll()。 */

/* ---------- 流信息面板（2026-12-12） ----------
 * 画面右上角那枚图标点开的就是这里。三条约定：
 *  1. **打开那一刻现算**，不缓存不订阅（除了切台时重算一次）——缓冲与已播每秒都在变，
 *     缓存下来只会说谎，而订阅又会让整棵画面子树不停重画（它被旧代码按 id 抓着）。
 *  2. **取不到就写「—」，不猜**。以前 mpv 内核不向网页暴露分辨率/码率，画面那一行只能
 *     直说读不到；2026-12-12 起原生侧补了上报通道（见下面的 mediaText），那一行就有真读数了。
 *     但**仍然不猜**：缺哪段少哪段，读不到就是读不到。
 *  3. 内容一律走 esc()：频道名来自用户清单，可能带 & < >。
 */
let siOpen = false;

/* 「画面」那一行取什么（2026-12-12 修）
 * 原来只有一句 `video.videoWidth ? … : '原生层渲染，网页侧读不到'`。mpv 走 libmpv 渲染到
 * 自己的图层，#video 元素是空的、videoWidth 恒为 0 —— 于是用户点开面板，看到的就是
 * 「画面：原生层渲染，网页侧读不到」。他要的恰恰是这一行（2026-12-12 反馈）。
 * 现在原生侧 MpvPlayer.reportMediaInfo 从 mpv 读出宽高/编码/帧率/码率，经
 * window.__mpv('media', json) 送上来到 window.__mpvMedia，这里拼成人话。
 * 口径：取不到就少一段，绝不编数字；刚换台那几百毫秒明确说「等待流解析」，
 * 而不是留一个「—」让人以为读不到。 */
const CODEC_NAME = {
  h264: 'H.264', hevc: 'H.265', h265: 'H.265', av1: 'AV1', vp9: 'VP9',
  vp8: 'VP8', mpeg2video: 'MPEG-2', mpeg4: 'MPEG-4', theora: 'Theora'
};

function mediaText() {
  const m = window.__mpvMedia;
  if (m && m.w > 0 && m.h > 0) {
    const bits = [m.w + ' × ' + m.h];
    const codec = CODEC_NAME[m.fmt] || (m.fmt ? String(m.fmt).toUpperCase() : '');
    if (codec) bits.push(codec);
    // 色深单列一小段：同一个 H.265 有 8bit / 10bit 两种源，画质观感差别明显
    if (m.pix && /\d{2}(le|be)?$/.test(m.pix) && /10|12/.test(m.pix)) bits.push('10bit');
    if (m.fps > 0) bits.push((Math.round(m.fps * 10) / 10) + ' fps');
    if (m.kbps > 0) {
      bits.push(m.kbps >= 1000 ? (m.kbps / 1000).toFixed(1) + ' Mbps' : m.kbps + ' kbps');
    }
    return bits.join(' · ');
  }
  const video = $('video');
  if (video && video.videoWidth) {
    return video.videoWidth + ' × ' + video.videoHeight + ' · 网页解码';
  }
  return mpvOn ? '等待流解析…' : '—';
}

/* ---------- 流信息图标的空闲淡出（2026-12-12 用户要求） ----------
 * 「显示 5 秒后隐藏，鼠标移过去才显示」。做成一枚会自己躲起来的按钮，理由和播放器
 * 控制条一样：它盖在画面上，常驻就是一块擦不掉的污点。
 * 与控制条的区别是时长（5s vs 2.6s）：控制条跟着「手正停在画面上」的直觉走，而这枚
 * 按钮信息量小、使用频率低，可以躲得更久，免得在画面右上角一直闪。
 * ⚠️ 唤醒入口只有 mousemove 一处。**不要**给按钮自己挂 mouseenter —— 空闲态它
 * pointer-events:none，永远收不到事件；「鼠标移过去就出现」正是靠 #screen 的
 * mousemove 在全画面唤醒实现的，鼠标一进画面它就回来。
 * ⚠️ 不要按「有没有播放」来判要不要显示：空态（overlay 盖着）时这枚按钮也在，
 * 此时点开显示「还没选频道」，是有用的引导，不比播放中少。 */
const SI_IDLE_MS = 5000;
let siIdleTimer = null;

function siWake() {
  const btn = $('streamInfoBtn');
  if (!btn) return;
  btn.classList.remove('idle');
  clearTimeout(siIdleTimer);
  // 面板开着就一直显示：既为看清读数，也为还找得到关闭入口
  if (siOpen) return;
  siIdleTimer = setTimeout(() => btn.classList.add('idle'), SI_IDLE_MS);
}

/* 秒数说成人话：不足 1 分钟写「42 秒」，以上写「1 小时 03 分」/「12 分 05 秒」。
 * 直播看久了「已播 3712 秒」这种读数没有意义，得让人一眼读出来。 */
function secText(s) {
  const n = Math.max(0, Math.round(s));
  if (n < 60) return n + ' 秒';
  const h = Math.floor(n / 3600);
  const m = Math.floor((n % 3600) / 60);
  const sec = n % 60;
  const pad = (v) => (v < 10 ? '0' + v : String(v));
  if (h > 0) return h + ' 小时 ' + pad(m) + ' 分';
  return m + ' 分 ' + pad(sec) + ' 秒';
}

function streamInfoRows() {
  const ch = state.current;
  if (!ch) return null;
  const url = resolvePlayUrl(ch.url);          // 真正交给播放器的地址（App 内可能已改走中继）
  const video = $('video');
  // 这个频道归哪个源：在聚合条目里按 url 反查，顺带得出「第 n / 共 m 条线路」
  const agg = state.aggregated.find((a) => a.items.some((it) => it.ch.url === ch.url));
  const idx = agg ? agg.items.findIndex((it) => it.ch.url === ch.url) : -1;
  const item = idx >= 0 ? agg.items[idx] : null;
  const srcName = item && item.src ? item.src.name : '—';
  const proto = /\.m3u8(\?|$)/i.test(url) ? 'HLS / m3u8'
    : /\.flv(\?|$)/i.test(url) ? 'HTTP-FLV'
      : /\.mp4(\?|$)/i.test(url) ? 'MP4 / 直连文件'
        : /^rtmp/i.test(url) ? 'RTMP' : '—';
  // 内核判定：mpv 由原生层渲染（#video 是空的）；hls.js 挂 MSE 后 video.src 是 blob:
  const mse = !!(video && /^blob:/.test(video.currentSrc || video.src || ''));
  const engine = mpvOn ? 'mpv（libmpv 硬解）' : mse ? 'hls.js（MSE）' : '原生 video';
  const res = mediaText();
  /* 已播 / 缓冲（2026-12-13 修）
   * 原来这两行只从 #video 取 —— 但 App 里 mpv 渲染在自己的图层，#video 是空的，
   * `currentTime` 恒为 0、`buffered` 恒为空表，于是**这两行在 App 内永远是「—」**。
   * 现在优先用原生从 mpv 读来的 pos / buf（见 mac-app/MpvPlayer.readMediaInfo），
   * 读不到再回落到 #video（网页版 / hls.js 走的是这条）。
   * 口径不变：都取不到就写「—」，不猜。 */
  const mm = window.__mpvMedia || {};
  let buf = '—';
  if (mm.buf > 0) {
    buf = Math.round(mm.buf) + ' 秒';
  } else {
    try {
      const b = video && video.buffered;
      // 无 MSE 的内核里 buffered 可能是空表，end() 还会抛 IndexSizeError —— 一并兜住
      if (b && b.length) buf = Math.max(0, b.end(b.length - 1) - video.currentTime).toFixed(1) + ' 秒';
    } catch (e) { /* 按「—」处理 */ }
  }
  let played = '—';
  if (mm.pos > 0) {
    played = secText(mm.pos) + (mm.dur > 0 ? ' / ' + secText(mm.dur) : '');
  } else if (video && isFinite(video.currentTime) && video.currentTime > 0) {
    played = secText(video.currentTime) + (isFinite(video.duration) && video.duration > 0
      ? ' / ' + secText(video.duration) : '');
  }
  const relay = isYspRelayUrl(url) ? '央视频 · 本机中继'
    : /\/akira\/relay\//.test(url) ? '央视频 · 远程中继' : '源站直连';
  return [
    ['频道', ch.name + (ch.group ? ' · ' + ch.group : '')],
    ['源', srcName + (idx >= 0 ? '（线路 ' + (idx + 1) + '/' + agg.items.length + '）' : '')],
    ['协议', proto],
    ['内核', engine],
    ['画面', res],
    ['已播', played],
    ['缓冲', buf],
    ['中继', relay],
    ['地址', url]
  ];
}

function renderStreamInfo() {
  const pop = $('streamInfoPop');
  if (!pop) return;
  const rows = streamInfoRows();
  if (!rows) {
    pop.innerHTML = '<div class="si-head">流信息</div>'
      + '<div class="si-empty">还没选频道。选一个台再点这里，能看到这条流的源、协议、内核与缓冲。</div>';
    return;
  }
  pop.innerHTML = '<div class="si-head">流信息<span class="si-sub">打开时取值</span></div>'
    + rows.map(([k, v]) => '<div class="si-row"><span class="si-k">' + esc(k)
      + '</span><span class="si-v' + (k === '地址' ? ' si-url' : '') + '">' + esc(v) + '</span></div>')
      .join('');
}

function setStreamInfo(on) {
  const pop = $('streamInfoPop');
  const btn = $('streamInfoBtn');
  if (!pop || !btn) return;
  siOpen = !!on;
  if (siOpen) {
    renderStreamInfo();      // 先用缓存画一帧，面板立刻有内容，不等原生回包
    // 再向原生要一次实时快照（2026-12-13）。只靠推送是不够的：换台时 10-mpv-pip 会把
    // window.__mpvMedia 清空，而 mpv 对**相同分辨率**的新流不再发 width 变化通知 ——
    // 推送一漏，面板就永远停在「等待流解析…」。请求路径不去重，读到什么给什么。
    // 回包经 __mpv('media') → bus 的 mpvMedia 事件回到本文件重画。
    if (mpvOn) mpvRefreshMedia();
  }
  pop.hidden = !siOpen;
  btn.setAttribute('aria-expanded', siOpen ? 'true' : 'false');
  if (siOpen) pbWake();   // 免得刚看清就被控制条的 2.6s 淡出带走
  siWake();               // 开着 → 保持常显；关掉 → 重新开始 5s 计时
}

function toggleStreamInfo() { setStreamInfo(!siOpen); }
