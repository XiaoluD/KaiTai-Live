'use strict';
/* ---------- 交互绑定 ---------- */

/* 搜索输入节流：频道列表 600+ 行 innerHTML 全量重建（含节目搜索扫 EPG），
 * 连续按键时每键都重画既卡手又浪费；120ms 合并足够跟手（2026-12-02） */
let qDebounce = null;
/* EPG 拉取失败过一次就不再重试（避免每键都打爆源站）。只有本文件用，
 * 2026-12-08 从全局 state.epgFail 归位成模块局部。 */
let epgLoadFailed = false;

/* ---------- 键盘快捷键（播放器相关） ---------- */

// 在当前可见频道列表里向上/向下换台
function stepChannel(dir) {
  const rows = state.visibleRows || [];
  if (!rows.length) return;
  let idx = rows.findIndex((r) => r.ch.url === state.current?.url);
  idx = idx < 0 ? 0 : (idx + dir + rows.length) % rows.length;
  playChannel(rows[idx].ch, rows[idx].src);
}

/* 数字键 1–9：直接播当前列表的第 n 个（顺序与侧边栏所见一致） */
function playNth(n) {
  const rows = state.visibleRows || [];
  const r = rows[n - 1];
  if (!r) return;
  playChannel(r.ch, r.src);
}

/* ---------- 数字键切台：台号缓冲（2026-12-02） ----------
 * 输入数字累积成台号（如 5 → CCTV5、13 → CCTV13、5+ → CCTV5+），
 * 1.2 秒无后续输入即解析；优先按台号精确匹配当前可见列表里的频道名，
 * 匹配不到回退旧的「第 N 个台」语义。Esc/退格清空缓冲。 */
let chanBuf = '';
let chanBufTimer = null;

function chanBufPush(key) {
  if (key === '+') {
    if (chanBuf && !chanBuf.includes('+')) chanBuf += '+';
  } else {
    if (chanBuf.includes('+') || chanBuf.length >= 2) chanBuf = '';  // 新一轮输入
    chanBuf += key;
  }
  if (chanBuf === '0') { chanBufClear(); return; }
  chanOsdShow(chanBuf);
  clearTimeout(chanBufTimer);
  chanBufTimer = setTimeout(chanBufResolve, 1200);
}

function chanBufClear() {
  chanBuf = '';
  clearTimeout(chanBufTimer);
  chanBufTimer = null;
  chanOsdHide();
}

function chanOsdShow(text) {
  let osd = $('chanOsd');
  if (!osd) {
    osd = document.createElement('div');
    osd.id = 'chanOsd';
    $('screen').appendChild(osd);
  }
  osd.textContent = text;
  osd.classList.add('show');
}

function chanOsdHide() {
  const osd = $('chanOsd');
  if (osd) osd.classList.remove('show');
}

function chanBufResolve() {
  const buf = chanBuf;
  chanBufClear();
  if (!buf) return;
  const rows = state.visibleRows || [];
  const m = buf.match(/^(\d+)(\+?)$/);
  if (m) {
    // 台号语义：CCTV5 / CCTV13 / CCTV5+（从频道名前缀提取台号比对，兼容「CCTV5体育赛事」等带后缀名）
    const num = m[1].replace(/^0+/, '') || '0';
    const wantPlus = !!m[2];
    const hit = rows.find((r) => {
      const mm = (r.ch.name || '').match(/^cctv[- ]?(\d{1,2})(\+?)/i);
      return mm && mm[1] === num && (mm[2] === '+') === wantPlus;
    });
    if (hit) { playChannel(hit.ch, hit.src); return; }
    // 没有对应台号（或非 CCTV 频道）时回退「第 N 个台」
    const n = parseInt(num, 10);
    if (!wantPlus && n >= 1 && n <= rows.length) { playNth(n); return; }
    toast('没有找到台号 ' + buf);
    return;
  }
  // 带加号没匹配上（如 5+ 但列表里没有 CCTV5+）：试第 N 个台
  const n = parseInt(buf, 10);
  if (!isNaN(n) && n >= 1 && n <= rows.length) { playNth(n); return; }
  toast('没有找到台号 ' + buf);
}

/* ⌘F / 菜单「频道 → 搜索频道」：聚焦搜索框并全选，方便直接覆盖输入 */
function focusSearch() {
  const q = $('q');
  if (!q) return;
  q.focus();
  q.select();
}

/* 收藏当前正在播的频道（菜单 ⇧⌘D）。
 * state.current 只有 url/name/group，收藏键要的是聚合条目的 cat，
 * 所以按 url 反查聚合表，保证与列表里点星标落到同一个 key。 */
function favCurrent() {
  if (!state.current) { toast('还没有在播的频道'); return; }
  const ch = state.current;
  const cat = nowCat();   // 与信息条那颗星同一个口径（2026-12-12 收成一处）
  toggleFav(cat, ch.name);
  toast(isFav(cat, ch.name) ? '已收藏：' + ch.name : '已取消收藏：' + ch.name);
}

/* 睡眠定时：minutes 为 0 表示取消。到点只暂停播放，
 * 不退出全屏、不关应用 —— 看电视看到睡着是最常见的使用场景。 */
let sleepTimer = null;
let sleepEndAt = 0;
function setSleep(minutes) {
  clearTimeout(sleepTimer);
  sleepTimer = null;
  sleepEndAt = 0;
  if (!minutes) { toast('已取消睡眠定时'); return; }
  const ms = minutes * 60 * 1000;
  sleepEndAt = Date.now() + ms;
  sleepTimer = setTimeout(() => {
    sleepTimer = null;
    sleepEndAt = 0;
    if (!$('pause').disabled && !mpvPaused) $('pause').click();
    toast('睡眠定时到点，已暂停播放');
  }, ms);
  toast('睡眠定时：' + minutes + ' 分钟后自动暂停');
}

function toggleMute() {
  if (curVol() > 0) {
    stateW.prevVol(curVol());
    applyVolume(0, true);
  } else {
    applyVolume(state.prevVol || 50, true);
  }
}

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
 *   · Swift 壳 / 网页壳 → 维持原样（Swift 的 mpv 有全屏实现；网页走 Fullscreen API）。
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
  if (mpvOn) {
    mpvCall('fullscreen');   // Swift 壳：系统全屏 + UI 隐藏后 #screen 铺满窗口 → 画面真全屏
  } else if (IS_IOS && $('video').webkitEnterFullscreen) {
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
  if (mpvOn) {
    mpvCall('fullscreen');
  } else if (IS_IOS && $('video').webkitExitFullscreen) {
    $('video').webkitExitFullscreen();
  } else if (document.fullscreenElement) {
    document.exitFullscreen();
  }
}

function toggleFullscreen() {
  if (isFsMode()) exitFsMode();
  else enterFsMode();
}

// 全屏按钮：toggle（内嵌版走 mpv 原生全屏 + UI 隐藏，网页版走 Fullscreen API）

// 网页版：浏览器 Esc 退出全屏时同步移除 UI 隐藏态

// 全屏中鼠标动一下 → 控制条浮现，2.6s 无操作自动隐藏

// Esc：任何时候都可退出播放器全屏（不受快捷键开关限制）

// ⌘F / Ctrl+F：聚焦搜索框（与菜单「频道 → 搜索频道」同效）。
// 单独一条是因为下面那个全局处理器遇到 metaKey 会直接 return。

/* 告诉原生层「现在是不是在打字」：输入法候选阶段按的字母键
 * 必须放行给输入法，不能被快捷键兜底吞掉。
 * 2026-12-02 从只盯搜索框改为盯所有可编辑元素——源管理表单/设置项里
 * 打「tst」被当成快捷键、URL 里的数字触发切台，都是只豁免搜索框的漏网。 */

/* 键盘归一化（2026-11-30 修「所有快捷键都不生效」）：
 * 中文/日文输入法处于激活状态时，macOS WebKit 会把单键的 e.key 变成
 * "Process"（keyCode 229），switch (e.key) 全部匹配不上 —— 用户感知就是
 * 「一个快捷键都不灵」。物理键位 e.code 不受输入法影响，所以优先用它。
 * 顺便把大小写统一成小写，少写一倍 case。 */
function normKey(e) {
  const code = e.code || '';
  const k = e.key || '';
  const usable = k && k !== 'Process' && k !== 'Unidentified';
  if (usable && k.length === 1) return k.toLowerCase();
  if (usable && k.length > 1) return k;          // ArrowUp / Escape / Enter…
  if (code === 'Space') return ' ';
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^Numpad[0-9]$/.test(code)) return code.slice(6);
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
  if (/^Arrow(Up|Down|Left|Right)$/.test(code)) return code;
  if (code === 'Escape') return 'Escape';
  return k;
}

/* 快捷键统一入口：网页 keydown 与原生层兜底（window.__kaitaiKey）都走这里，
 * 业务只在这一处实现，避免两条路径行为不一致。返回是否处理了该键。 */
function handleShortcut(key) {
  if (!settings.hotkeys) return false;
  if (/^[0-9]$/.test(key)) { chanBufPush(key); return true; }
  if (key === '+' || key === '=') { if (chanBuf) { chanBufPush('+'); return true; } }
  if (key === 'Backspace' || key === 'Delete') { chanBufClear(); return true; }
  switch (key) {
    case ' ': $('pause').click(); return true;
    case 'ArrowUp': stepChannel(-1); return true;
    case 'ArrowDown': stepChannel(1); return true;
    case 'ArrowLeft': applyVolume(Math.max(0, curVol() - 5), true); return true;
    case 'ArrowRight': applyVolume(Math.min(100, curVol() + 5), true); return true;
    case 'm': toggleMute(); return true;
    case 'f': toggleFullscreen(); return true;
    case 'r': $('retry').click(); return true;
    case 'e': $('epgBtn').click(); return true;
  }
  return false;
}


/* 暂停：内嵌走 mpv，网页版走 <video>，同一个按钮 */

/* 点画面切换暂停/播放（连接中或出错时不响应） */

/* 音量：内嵌走 mpv，网页版走 <video>；设置持久化 */
/* 点音量图标 = 静音开关，再点恢复；键盘 Enter/Space 同效。
   必须 stopPropagation：全局 keydown 把空格绑成了暂停，不拦会误触 */

/* ---------- 本模块对外暴露的菜单命令（频道切换与睡眠定时） ---------- */

/* ---------- 全部交互绑定（2026-12-08 从加载期收敛到这里） ----------
   原先这些 addEventListener / cmds.on 是散在文件各处的顶层语句，和函数声明交错排列。
   后果：本文件在「加载的那一刻」就必须执行，谁都拦不住——加载期副作用是比
   声明依赖更硬的耦合（声明可以晚到，执行不能），也是 22 个脚本顺序敏感的最后来源。
   现在文件名只声明「有什么」，什么时候真的挂上去由 99-boot.js 调用 bindAll() 决定。
   ⚠️ 新增绑定请一律写进本函数，不要再往文件顶层丢执行语句。 */
/* 搜索输入的唯一处理入口（B 版迁移 P1 抽出，2026-12-09）：
 * 旧顶栏 DOM 与将来 Vue 顶栏共用这一份逻辑——Vue 换掉 #q 之后旧监听会静默失效，
 * 所以监听不放匿名函数，谁渲染输入框谁来调 onSearchInput()，节流在这里做。 */
function onSearchInput() {
  clearTimeout(qDebounce);
  qDebounce = setTimeout(() => {
    renderList();
    // 节目搜索依赖节目单（EPG，30 分钟内存缓存）：首次搜索时异步拉取，到位后重画一次。
    // 拉取失败记 epgFail，避免每个按键都重试打爆源站。
    if ($('q').value.trim() && !state.epg && !epgLoadFailed) {
      loadEpg().then(() => { if ($('q').value.trim()) renderList(); }).catch(() => { epgLoadFailed = true; });
    }
  }, 120);
}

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

function bindAll() {
  $('q').addEventListener('input', onSearchInput);

  $('fullscreen').addEventListener('click', toggleFullscreen);

  $('pipBtn').addEventListener('click', togglePip);

  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && !mpvOn) {
      document.body.classList.remove('fs-mode', 'fs-idle');
      clearTimeout(fsIdleTimer);
    }
  });

  document.addEventListener('mousemove', () => { if (isFsMode()) fsWake(); pbWake(); siWake(); });

  // 首帧渲染完成 → 控制条开始 2.6s 淡出倒计时（起播即计时，不等第一次鼠标动；
  // 事件由 10-mpv-pip 只报事实，这里订阅——分层约束禁止 10 反向调本文件的函数）
  bus.on(EV.firstFrame, pbWake);

  // 流信息（2026-12-12）：按钮开合；点面板外任意处 / Esc 关闭。
  // stopPropagation 是必需的：点它不能穿透成「点画面 = 暂停」（见下面 screen 的 click）
  $('streamInfoBtn').addEventListener('click', (e) => { e.stopPropagation(); toggleStreamInfo(); });
  $('streamInfoPop').addEventListener('click', (e) => e.stopPropagation());
  document.addEventListener('click', (e) => {
    if (!siOpen) return;
    if (e.target && e.target.closest && e.target.closest('#streamInfoPop, #streamInfoBtn')) return;
    setStreamInfo(false);
  });
  // 切台时若面板开着，就地重算（不订阅的话它会一直显示上一个台的地址）
  // 顺带唤醒按钮：换台是「画面里的东西全变了」的时刻，这时让人看见那儿有个信息入口
  bus.on(EV.channelChanged, () => { if (siOpen) renderStreamInfo(); siWake(); });
  // 画面参数到达（推送 或 面板刚主动要的那份快照）→ 面板开着就重画一次。
  // 不在 10-mpv-pip 里直接调 renderStreamInfo 是为了守分层：播放层只报事实。
  bus.on(EV.mpvMedia, () => { if (siOpen) renderStreamInfo(); });

  // 启动就露一次（5s 后自己躲起来）。不这么做的话，用户第一眼看到的是空画面，
  // 根本不知道右上角有个入口 —— 一个要等鼠标动过才第一次出现的东西约等于不存在。
  siWake();

  document.addEventListener('keydown', (e) => {
    if (normKey(e) !== 'Escape') return;
    // Escape 优先级：流信息面板（最轻的一层）→ 抽屉 → 退全屏
    if (siOpen) { setStreamInfo(false); e.preventDefault(); return; }
    // Escape 优先级：先关最上层抽屉，再退全屏（原先只退全屏，
    // 一起看抽屉只能点 X 关——「关不掉的灰屏」事故诱因之一）
    if (closeTopDrawer()) { e.preventDefault(); return; }
    if (isFsMode()) exitFsMode();
  });

  document.addEventListener('keydown', (e) => {
    if (!settings.hotkeys) return;
    if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
    if (normKey(e) !== 'f') return;
    e.preventDefault();
    focusSearch();
  });

  (function bindEditingState() {
    if (!nativeBridge) return;
    /* 这个标志决定原生键盘兜底「裸键放行还是拦」：true 时空格/Esc/数字全部放行，
     * 所以它一旦卡在 true，用户看到的就是「快捷键全不灵、面板也关不掉」。
     * 2026-12-13 补三道保险，起因是原版踩过同一个坑（那边用 takeWebFocus 强夺焦点硬解）：
     *   ① 去重：状态没变就不发，省 IPC 也省得日志被刷。
     *   ② focusout 不信任 e.target，改用 activeElement 复判 —— 输入框被重绘替换掉时
     *      focusout 压根不触发，而即便触发了 e.target 也已脱离文档。
     *   ③ keydown 自愈：原生认为「在输入」才会把裸键放行给网页，所以 keydown 能跑到这里
     *      就说明事件已进网页；此时 activeElement 若不在输入框里，立刻把状态改回来，
     *      下一次按键就恢复正常（否则要等用户手动点一下别处）。 */
    let lastSent = null;
    const send = (on) => {
      if (lastSent === on) return;
      lastSent = on;
      nativeBridge.postMessage({ action: 'editing', on: on }).catch(() => {});
    };
    const isEditable = (el) => !!(el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable));
    document.addEventListener('focusin', (e) => { if (isEditable(e.target)) send(true); });
    document.addEventListener('focusout', () => {
      Promise.resolve().then(() => { if (!isEditable(document.activeElement)) send(false); });
    });
    document.addEventListener('keydown', () => {
      if (lastSent === true && !isEditable(document.activeElement)) send(false);
    }, true);
  })();

  window.__kaitaiKey = function (key) {
    key = String(key || '');
    if (key === 'Escape') {
      if (siOpen) { setStreamInfo(false); return true; }   // 流信息面板是最轻的一层，先关它
      if (closeTopDrawer()) return true;   // 抽屉开着先关抽屉（与网页 keydown 路径同规则）
      if (isFsMode()) { exitFsMode(); return true; }
      return false;
    }
    return handleShortcut(key);
  };

  document.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

    const key = normKey(e);

    // 按键留痕：万一还有环境收不到键，可以读 window.__keylog 判断到底是
    // 「事件没到」「被输入法吃了」还是「匹配不上」，比反复猜快得多
    if (!window.__keylog) window.__keylog = [];
    window.__keylog.push(key + '|' + (e.code || '') + '|' + (e.key || '') + '|' + (e.isComposing ? 'C' : ''));
    if (window.__keylog.length > 20) window.__keylog.shift();

    if (handleShortcut(key)) e.preventDefault();
    pbWake();   // 任何快捷键操作都视为「用户在场」，控制条重新计时
  });

  $('retry').addEventListener('click', () => {
    if (!state.current) return;
    setOverlay('正在重试…', state.current.url, false);
    resetPlayer();
    enablePause(true);
    state.yspRetried = null;   // 手动重试也给中继线路一次自动重连额度（与 playChannel 对齐）
    if (hasEmbeddedPlayer) mpvPlay(resolvePlayUrl(state.current.url));
    else startBrowserPlay(resolvePlayUrl(state.current.url));
  });

  // 信息条上的收藏星：与菜单「收藏当前频道」、侧栏卡片上的星同一条路径
  $('nowFav').addEventListener('click', (e) => {
    e.stopPropagation();
    favCurrent();
  });

  $('pause').addEventListener('click', () => {
    pbWake();
    if ($('pause').disabled) return;
    if (mpvOn) {
      mpvPaused = !mpvPaused;
      mpvCall('pause', { paused: mpvPaused });
      // 层级翻转后网页盖在 mpv 之上：暂停图标直接压在画面上，
      // 不再需要「暂停就藏 mpv 层」的 overlay 指令（已整体退役）
      setPauseUI(mpvPaused);
      return;
    }
    const video = $('video');
    if (video.paused) video.play().catch(() => {});
    else video.pause();
  });

  // 点画面 = 暂停/播放；控制条/角标/状态浮层/流信息面板的点击不算画面点击（防冒泡误触）。
  // 双击 = 全屏：两次单击各自 toggle 暂停（净效果为零）+ dblclick 切全屏，
  // 这是 YouTube/IINA 同款的无歧义解法，不需要引入点击延迟。
  const screenClickTarget = (e) => e.target.closest && e.target.closest('.playbar, #screenChip, .overlay, .stream-info, #streamInfoBtn');
  $('screen').addEventListener('click', (e) => {
    pbWake();
    if (screenClickTarget(e)) return;
    if ($('pause').disabled) return;
    if (!$('overlay').classList.contains('hide')) return;
    $('pause').click();
  });
  $('screen').addEventListener('dblclick', (e) => {
    if (screenClickTarget(e)) return;
    toggleFullscreen();
  });

  $('video').addEventListener('pause', () => { setPauseUI(true); pbWake(); });

  $('video').addEventListener('play', () => { setPauseUI(false); pbWake(); });

  $('vol').addEventListener('input', (e) => { applyVolume(+e.target.value || 0, true); pbWake(); });

  $('volico').addEventListener('click', (e) => { e.stopPropagation(); toggleMute(); });

  $('volico').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    e.stopPropagation();
    toggleMute();
  });

  $('vol').value = curVol();

  applyVolume(curVol(), false); // 启动即渲染音量图标与初始状态
}


/* ---------- 菜单命令登记（留在顶层，不进 bindAll） ----------
   2026-12-08 区分清楚：`cmds.on` 是「声明本模块支持哪些命令」，
   注册瞬间不求值、不碰 DOM，加载时登记才是对的；
   只有 addEventListener / DOM 写入那种「必须此刻执行」的才归 bindAll。
   两者混在一起会让菜单接线测试（运行期口径）误判。 */
cmds.on('fav', favCurrent);
cmds.on('prev', () => stepChannel(-1));
cmds.on('next', () => stepChannel(1));
cmds.on('search', focusSearch);
cmds.on('sleep-off', () => setSleep(0));
cmds.on('sleep-30', () => setSleep(30));
cmds.on('sleep-60', () => setSleep(60));
cmds.on('sleep-90', () => setSleep(90));
