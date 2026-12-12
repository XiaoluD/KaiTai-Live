'use strict';
/* ===== 一起看 · 画面层 =====
 *
 * 远端音视频轨 attach / detach、底部胶片条与拖拽小窗、说话避让、聚焦放大与撤销、
 * 离房清理（watchReset）。从 80-watch.js 拆出，拆分依据见 80 文件头部。
 *
 * 依赖方向：本文件 → 80（watchChatLine / watchSyncBar / watchRenderFollow）；
 *           → 83（watchToggleMic / watchToggleCam / watchUpdateShareButtons / watchSetRoomUI、
 *                  设备自检 watchStopMicTest / watchStopCamTest）。
 *           80 与 83 都不反过来依赖本文件。 */

function watchShowRemoteShare(on) {
  WATCH.remoteShare = on;
  const v = $('watchShareVideo');
  const tag = $('watchShareTag');
  if (!v || !tag) return;
  v.hidden = !on;
  tag.hidden = !on;
  if (on) {
    v.play().catch(() => {});
    toast('正在看房主共享的播放器画面');
  }
}

/* ===== 轨道订阅：语音 + 共享画面 =====
   LiveKit 只负责把轨送到浏览器，attach 是前端的活。此前缺了这段，
   远端音频轨从来没接进 <audio>，所以「麦克风开了听不到」。 */

function watchAttachTrack(track, publication, participant) {
  if (track.kind === 'audio') {
    const a = document.createElement('audio');
    a.autoplay = true;
    a.playsInline = true;
    a.style.display = 'none';
    track.attach(a);
    document.body.appendChild(a);
    WATCH.remoteAudioEls.set(track.sid, a);
    a.play().catch((e) => {
      // 浏览器自动播放策略：用户点过「开麦克风 / 加入房间」后一般就能播
      nativeBridge && nativeBridge.postMessage({
        action: 'jslog', msg: 'watch audio autoplay: ' + e.message
      }).catch(() => {});
    });
    watchChatLine('系统', (participant ? participant.identity : '对方') + ' 的语音已接入', false);
    return;
  }
  if (track.kind === 'video') {
    const fromHost = !participant || participant.identity.endsWith('·房主');
    if (!fromHost) return;
    const v = $('watchShareVideo');
    if (!v) return;
    track.attach(v);
    watchShowRemoteShare(true);
  }
}

function watchDetachTrack(track) {
  if (!track) return;
  if (track.kind === 'audio') {
    const a = WATCH.remoteAudioEls.get(track.sid);
    if (a) { try { track.detach(a); } catch (e) {} a.remove(); WATCH.remoteAudioEls.delete(track.sid); }
  } else if (track.kind === 'video') {
    const v = $('watchShareVideo');
    if (v) { try { track.detach(v); } catch (e) {} }
    watchShowRemoteShare(false);
  }
}

let watchFilmEl = null;

function watchFilm() {
  if (watchFilmEl) return watchFilmEl;
  const sc = $('screen');
  if (!sc) return null;
  watchFilmEl = document.createElement('div');
  watchFilmEl.id = 'watchFilm';
  // 全屏按钮（屏11规则5）：网页端全屏 #screen，胶片条作为 overlay 仍在
  const fs = document.createElement('button');
  fs.className = 'watch-film-fs';
  fs.innerHTML = icon('fullscreen', 14);
  fs.title = '全屏';
  fs.addEventListener('click', (e) => {
    e.stopPropagation();
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else sc.requestFullscreen && sc.requestFullscreen().catch(() => {});
  });
  watchFilmEl.appendChild(fs);
  // 收起按钮（屏12）：共享全屏时胶片条收成只露名字的细条
  const cl = document.createElement('button');
  cl.className = 'watch-film-fs';
  cl.innerHTML = icon('collapse', 14);
  cl.title = '收起大窗 / 展开';
  cl.addEventListener('click', (e) => {
    e.stopPropagation();
    watchFilmEl.classList.toggle('collapsed');
    cl.innerHTML = watchFilmEl.classList.contains('collapsed') ? icon('expand', 14) : icon('collapse', 14);
  });
  watchFilmEl.appendChild(cl);
  sc.appendChild(watchFilmEl);
  return watchFilmEl;
}

function watchFilmSync() {
  if (!watchFilmEl) return;
  const has = watchFilmEl.querySelectorAll('.watch-tile').length > 0;
  watchFilmEl.hidden = !has;   // 屏11规则3：没有视频时胶片条整排隐藏
}

function watchAddTile(track, participant, isLocal) {
  if (WATCH.tiles[track.sid]) return;
  const isScreen = track.source === 'screen_share';
  const webCam = !isScreen && !nativeBridge;   // 网页端摄像头 → 胶片条
  const stage = $(isScreen ? 'watchStage' : (webCam ? null : 'watchFloat')) || (webCam ? watchFilm() : null);
  if (!stage) return;
  const tile = document.createElement('div');
  tile.className = 'watch-tile' + (isScreen ? ' screen' : '');
  const v = document.createElement('video');
  v.autoplay = true; v.playsInline = true;
  if (isLocal) v.muted = true;
  track.attach(v);
  const label = document.createElement('div');
  label.className = 'watch-tile-label';
  label.textContent = (isLocal ? '我' : (participant && participant.identity) || '成员')
    + (isScreen ? ' · 屏幕' : ' · 摄像头');
  tile.appendChild(v);
  tile.appendChild(label);
  stage.appendChild(tile);   // 本端后发布，自然排在胶片条最后（屏11规则4：我=最后一个 tile）
  stage.hidden = false;
  tile._home = stage;
  WATCH.tiles[track.sid] = tile;
  watchFilmSync();
  // 屏幕共享可点击放大（原型第 6 屏：共享=主屏）；网页端摄像头点小放大（屏11 FocusLayout）
  if (isScreen && !isLocal) {
    tile.title = '点击放大到主屏';
    tile.addEventListener('click', () => watchToggleFocus(track.sid));
  } else if (webCam) {
    tile.title = '点击放大';
    tile.addEventListener('click', () => watchToggleFocus(track.sid));
  } else {
    watchMakeDraggable(tile);   // App 内摄像头小窗可拖到画面任意位置（屏3）
  }
}

/* PiP 拖拽：pointer 事件拖动 tile（容器 #watchFloat 在 #screen 内绝对定位） */
function watchMakeDraggable(tile) {
  const box = $('watchFloat');
  if (!box) return;
  tile.addEventListener('pointerdown', (e) => {
    if (e.target.tagName === 'VIDEO') { /* 画面上按住也允许拖 */ }
    const screen = $('screen');
    const sr = screen.getBoundingClientRect();
    const tr = tile.getBoundingClientRect();
    const offX = e.clientX - tr.left, offY = e.clientY - tr.top;
    tile.classList.add('dragging');
    tile.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const x = Math.min(Math.max(ev.clientX - sr.left - offX, 0), sr.width - tr.width);
      const y = Math.min(Math.max(ev.clientY - sr.top - offY, 0), sr.height - tr.height);
      tile.style.left = x + 'px';
      tile.style.top = y + 'px';
    };
    const up = () => {
      tile.removeEventListener('pointermove', move);
      tile.removeEventListener('pointerup', up);
      tile.removeEventListener('pointercancel', up);
    };
    tile.addEventListener('pointermove', move);
    tile.addEventListener('pointerup', up);
    tile.addEventListener('pointercancel', up);
  });
}

/* ===== 说话降背景音 =====
   ducked=true → 节目音量降到用户设定比例（背景音滑杆，默认 30%，0%=关闭避让）；
   内嵌 mpv 与网页 <video> 都走 #vol 滑杆的当前值做基准。 */

let watchDucked = false;

/* 避让深度（百分比），用户可调，持久化 */
let duckPct = parseInt(localStorage.getItem('watch_duck_pct') || '30', 10);
if (isNaN(duckPct) || duckPct < 0 || duckPct > 100) duckPct = 30;

function watchDuckSetPct(p) {
  duckPct = Math.max(0, Math.min(100, p | 0));
  try { localStorage.setItem('watch_duck_pct', String(duckPct)); } catch (e) {}
  applyWatchDuck();
}

function watchDuck(on) {
  if (on === watchDucked) return;
  // 正在全屏看共享（对方声音就是主角）时不避让
  if (on && watchFocusSid) return;
  watchDucked = on;
  applyWatchDuck();
}

/* 用户拖音量滑杆时也保持避让比例（override：改完滑杆立即按新基准重算） */
function applyWatchDuck() {
  const base = parseInt(($('vol') && $('vol').value) || '100', 10);
  const v = watchDucked ? Math.round(base * duckPct / 100) : base;
  if (mpvOn) mpvCall('volume', { value: v });
  const video = $('video');
  if (video) video.volume = v / 100;
}

/* 共享放大层：把屏幕共享 tile 提升为覆盖主播放区的大窗。
   抽屉收起大窗不影响——大窗 fixed 定位，收起抽屉后依然可见（原型「主屏唯一」规则）。
   auto 路径（房主开共享自动切）会暂停本机节目、给可撤回 toast；
   手动点 tile 放大不暂停节目。 */

let watchFocusBox = null, watchFocusSid = '';

let watchFocusAutoSid = '';      // 自动放大中的共享（用于撤销/恢复语义）

let watchProgramAutoPaused = false;  // 我们是否替用户暂停过节目（只恢复自己暂停的）

/* 暂停/恢复本机节目：内嵌 mpv 与网页 <video> 走同一个暂停按钮（50-bindings） */
function watchProgramSetPaused(wantPaused) {
  const btn = $('pause');
  if (!btn || btn.disabled) return false;
  const video = $('video');
  const cur = mpvOn ? mpvPaused : (video ? video.paused : true);
  if (cur === wantPaused) return false;
  btn.click();
  return true;
}

/* 可撤回 toast：共享自动切换时给 6 秒反悔窗口 */
let watchUndoBox = null, watchUndoTimer = 0;

function watchUndoToast(text, onUndo) {
  if (watchUndoBox) { watchUndoBox.remove(); watchUndoBox = null; }
  clearTimeout(watchUndoTimer);
  const d = document.createElement('div');
  d.className = 'watch-undo';
  const span = document.createElement('span');
  span.textContent = text;
  const b = document.createElement('button');
  b.textContent = '返回跟随';
  b.addEventListener('click', () => { clearTimeout(watchUndoTimer); d.remove(); watchUndoBox = null; onUndo(); });
  d.appendChild(span); d.appendChild(b);
  document.body.appendChild(d);
  watchUndoBox = d;
  watchUndoTimer = setTimeout(() => { d.remove(); watchUndoBox = null; }, 6000);
}

/* 撤销自动切换：收起共享、恢复节目（若是我们暂停的）、不再对这个共享自动切换 */
function watchUndoAutoFocus() {
  const sid = watchFocusAutoSid;
  watchFocusAutoSid = '';
  if (watchFocusSid === sid) watchUnfocus();
  if (watchProgramAutoPaused) {
    watchProgramAutoPaused = !watchProgramSetPaused(false);
  }
}

function watchToggleFocus(sid) {
  if (watchFocusSid === sid) { watchUnfocus(); return; }
  watchUnfocus();
  const tile = WATCH.tiles[sid];
  if (!tile) return;
  const box = document.createElement('div');
  box.className = 'watch-focus';
  const bar = document.createElement('div');
  bar.className = 'watch-focus-bar';
  const name = tile.querySelector('.watch-tile-label');
  const title = document.createElement('span');
  title.textContent = (name ? name.textContent : '屏幕共享') + ' · 点击画面或右上角关闭收起';
  bar.appendChild(title);
  // 屏幕 6/8：看共享时语音/视频/全屏控制就在手边，不用收起大窗摸通话条
  /* mkBtn 收 HTML 串（2026-12-11）：原先收纯文本，于是这排按钮只能用 emoji 当图标。
     改成 innerHTML 后按钮内容统一是 icon(name) + 可选文案；aria-label 单独给，
     因为图标对读屏是不可见的（aria-hidden），光有 title 不算可靠的可访问名。 */
  const mkBtn = (html, label, fn) => {
    const b = document.createElement('button');
    b.className = 'watch-focus-cb'; b.innerHTML = html;
    b.title = label; b.setAttribute('aria-label', label.split('（')[0]);
    b.addEventListener('click', (e) => { e.stopPropagation(); fn(b); });
    bar.appendChild(b);
    return b;
  };
  const syncMic = () => {
    micB.innerHTML = icon('mic', 14) + (WATCH.micOn ? ' 开' : '');
    micB.classList.toggle('on', WATCH.micOn);
    micB.setAttribute('aria-label', WATCH.micOn ? '关麦' : '开麦');
  };
  const syncCam = () => {
    camB.innerHTML = icon('cam', 14) + (WATCH.camOn ? ' 开' : '');
    camB.classList.toggle('on', WATCH.camOn);
    camB.setAttribute('aria-label', WATCH.camOn ? '关摄像头' : '开摄像头');
  };
  const micB = mkBtn(icon('mic', 14), '开麦 / 静音', () => { watchToggleMic(); syncMic(); });
  const camB = mkBtn(icon('cam', 14), '摄像头', () => { watchToggleCam(); syncCam(); });
  syncMic(); syncCam();
  const fsTarget = () => nativeBridge ? box : document.documentElement;
  const fsToggle = () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else { const t = fsTarget(); t.requestFullscreen && t.requestFullscreen().catch(() => toast('此环境不支持全屏')); }
  };
  mkBtn(icon('fullscreen', 14), '全屏（或双击画面）', fsToggle);
  // AirPlay（屏幕 8：可投到电视）：仅 webkit 支持时显示
  const v0 = tile.querySelector('video');
  if (v0 && v0.webkitShowPlaybackTargetPicker) {
    mkBtn(icon('cast', 14), '投放到电视（AirPlay）', () => { try { v0.webkitShowPlaybackTargetPicker(); } catch (e) {} });
  }
  box.addEventListener('dblclick', (e) => {
    if (e.target.closest && e.target.closest('.watch-focus-bar')) return;
    fsToggle();
  });
  const x = document.createElement('button');
  x.className = 'watch-focus-x'; x.innerHTML = icon('close', 14); x.title = '收起';
  x.addEventListener('click', (e) => { e.stopPropagation(); watchUnfocus(); });
  bar.appendChild(x);
  box.appendChild(bar);
  box.appendChild(tile);            // 整个 tile（含 <video>）搬进来，播放不中断
  box.addEventListener('click', (e) => { if (e.target === box || e.target.tagName === 'VIDEO') watchUnfocus(); });
  document.body.appendChild(box);
  watchFocusBox = box; watchFocusSid = sid;
  tile.classList.add('focused');
}

function watchUnfocus() {
  if (!watchFocusBox) return;
  const tile = watchFocusBox.querySelector('.watch-tile');
  const home = (tile && tile._home) || $('watchStage');
  if (tile && home) { home.appendChild(tile); home.hidden = false; tile.classList.remove('focused'); }
  watchFocusBox.remove();
  watchFocusBox = null; watchFocusSid = '';
  watchFilmSync();
  // 用户手动收起"自动切换"的共享 → 等同撤销：恢复节目，且本共享不再自动切换
  if (watchFocusAutoSid && watchProgramAutoPaused) {
    watchProgramAutoPaused = !watchProgramSetPaused(false);
  }
  watchFocusAutoSid = '';
}

function watchRemoveTile(trackSid) {
  if (watchFocusSid === trackSid) watchUnfocus();   // 放大态下轨道没了：先收回再删
  const tile = WATCH.tiles[trackSid];
  if (tile) { tile.remove(); delete WATCH.tiles[trackSid]; }
  for (const id of ['watchStage', 'watchFloat']) {
    const stage = $(id);
    if (stage && stage.id !== 'watchFloat' && !Object.keys(WATCH.tiles).length) stage.hidden = true;
  }
  const fl = $('watchFloat');
  if (fl && !fl.querySelector('.watch-tile')) fl.hidden = true;
  watchFilmSync();
}

function watchClearTiles() {
  Object.keys(WATCH.tiles).forEach(watchRemoveTile);
}

function watchReset(msg) {
  watchStopShare(true);
  if (WATCH.remoteAudioEls) {
    for (const t of WATCH.remoteAudioEls.values()) t.remove();
    WATCH.remoteAudioEls.clear();
  }
  try { WATCH.room && WATCH.room.disconnect(); } catch (e) {}
  watchStopShare().catch(() => {});   // 离房时停掉共享采集
  watchStopMicTest(); watchStopCamTest();
  watchUnfocus();
  watchFocusAutoSid = ''; watchProgramAutoPaused = false;
  if (watchUndoBox) { watchUndoBox.remove(); watchUndoBox = null; }
  clearTimeout(watchUndoTimer);
  WATCH.joined = false; WATCH.isHost = false; WATCH.room = null;
  watchClearTiles();   // 清 tile 收归 watchReset（watchSetRoomUI 里已移除，防 connect 窗口误清）
  WATCH.code = ''; WATCH.identity = ''; WATCH.micOn = false;
  if (typeof watchShowRemoteShare === 'function') watchShowRemoteShare(false);  // 本地共享画面兼容
  WATCH.followName = ''; WATCH.followUrl = '';   // 离开房间即脱离跟随
  WATCH._key = ''; WATCH.e2eeOn = false;
  WATCH.delegated = false; clearTimeout(watchMeetingTimer);
  watchDucked = false; applyWatchDuck();   // 退出房间恢复背景音
  watchSetRoomUI(false);
  if (msg) toast(msg);
}
