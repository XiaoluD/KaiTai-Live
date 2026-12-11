'use strict';
/* ===== 顶栏控件矩形上报（仅 App 内）=====
   原生拖动条钉在顶栏整条（x≥80、高 52px），不知道网页哪里有按钮——
   不上报的话顶栏按钮（预约/录制/设置/一起看等）的点击全被拖动条吃掉。
   这里把 header 内可交互元素的矩形推给原生，DragStripView.hitTest 命中即穿透，
   空白处才拖窗口。坐标系：AppKit 左下原点，y = innerHeight - cssY - cssH

   ⚠️ `.rail-head button` 也在这条拖动条的覆盖范围里（侧栏升到窗口顶以后，
   它的头顶 52px、x≥80 那一段正是拖动条）。2026-12-12 五改把抽屉开关和外观键
   搬进侧栏头顶，**必须一起上报**，否则两颗键在 App 里是静默死键 ——
   网页端（无桥）一切正常，只有真机点不动，最难查的一类。 */
function sendHeaderControls() {
  if (!nativeBridge || !nativeBridge.postMessage) return;
  const H = window.innerHeight;
  const rects = [];
  document.querySelectorAll('header button, header input, header select, header [role="button"], header .volwrap, .rail-head button')
    .forEach((el) => {
      if (el.hidden || el.offsetParent === null) return;   // 隐藏态（如全屏 UI 隐藏）不上报
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      rects.push({ x: r.x, y: H - r.y - r.height, w: r.width, h: r.height });
    });
  nativeBridge.postMessage({ action: 'headerrects', rects }).catch(() => {});
}
let headerSendTimer = null;
const sendHeaderControlsSoon = () => {
  clearTimeout(headerSendTimer);
  headerSendTimer = setTimeout(sendHeaderControls, 120);
};
function setupHeaderHitTest() {
  try {
    if (!nativeBridge) return;
    window.addEventListener('resize', sendHeaderControlsSoon);
    window.addEventListener('load', () => sendHeaderControlsSoon());
    // 全屏模式 body class 切换（fs-mode/fs-idle）会显隐顶栏 UI —— class 一变就重发
    new MutationObserver(sendHeaderControlsSoon).observe(document.body, { attributes: true, attributeFilter: ['class'] });
    setTimeout(sendHeaderControls, 800);    // 首屏布局稳定后
    setTimeout(sendHeaderControls, 2500);   // 字体/晚到元素兜底
  } catch (e) {
    nativeBridge && nativeBridge.postMessage({ action: 'jslog', msg: 'setupHeaderHitTest: ' + e.message });
  }
}
setupHeaderHitTest();

/* ===== 一起看：两种模式 =====
   模式 A「同步播放」：成员各自拉源，房主切台广播（可带房主线路 URL，成员直接照拉）。
   模式 B「共享画面」：房主把本机 mpv 播放器画面通过 LiveKit 视频轨推给成员——
     mpv 画在原生 NSView 的 layer.contents 上，WKWebView 里的 <video> 根本看不到，
     所以走「原生渲染帧 → 127.0.0.1/watchframe.jpg → canvas.captureStream →
     LiveKit publishTrack」这条链；成员收到轨后 attach 到屏幕上的 <video>。
   语音：房主/成员都用 LiveKit 的 audio track。此前只调了 setMicrophoneEnabled，
   从没监听 trackSubscribed / 把远端音频轨 attach 到 <audio>——所以「麦克风开了
   也没声音」。这条监听在本文件里补齐。
   服务端只签 token，同步全走 LiveKit DataChannel。
   端点不再写死在源码里（2026-12-08）：改由 00-config.js 的 ENDPOINTS 提供，
   源码内零 IP、零域名。换 SFU / 换 token 服务只改配置，本文件不动。
   配置入口是「设置 › 服务端点」（界面可填），也可由部署注入 window.KAITAI_ENDPOINTS。 */
const WATCH = {
  // 公网托管版（https://watch.wusi321.top）走同源 nginx 反代 /api → watch-svc，
  // 避开 https 页面调 http 接口的 mixed content；App/本地环境仍直连 ECS http 接口
  /* 端点配置化：每次现取 ENDPOINTS.get('watchApi')，源码零 IP/域名。
     在「设置 › 服务端点」填地址或部署注入 window.KAITAI_ENDPOINTS；未配置时提示去设置。 */
  get api() { return ENDPOINTS.get('watchApi'); },
  joined: false, isHost: false, room: null,
  code: '', identity: '', micOn: false,
  camOn: false, screenOn: false,
  tiles: {},           // trackSid → 视频小窗元素（本端+远端统一管）
  screenTrack: null,   // 当前共享的本地视频轨（停止时用）
  shareEl: null,       // 「本应用」共享时的隐藏播放元素
  shareKind: '',       // app | win | desk
  followName: '', followUrl: '', autoFollow: true,   // 成员侧：房主在看什么 + 是否自动跟上
  mode: 'follow',        // 房间模式：follow=跟随切台 / share=屏幕共享（服务端权威）
  delegated: false,      // 共享模式：房间连接已交给独立会议窗口，本机只保留回接信息
  _token: '', _ws: '',   // 最近一次进房凭证（弹会议窗口时直接复用，省一次 /api/resume）
  // 本地「播放器画面共享」兼容字段（v1.9.1 合并保留）：远端音轨 attach 的元素表 + 帧总线状态。
  // 缺了 remoteAudioEls 会让 watchReset 第一步 for...of 抛错、整个离房流程失效（实测）。
  remoteAudioEls: new Map(),
  sharing: false, shareTimer: null, shareSeq: 0,
};
let watchMeetingTimer = 0;   // 会议窗口存活的轮询定时器

/* 房间模式文案：跟随=房主切台全员跟随；共享=房主推画面全员观看（原型屏3/4） */
function watchUpdateModeSub() {
  const el = $('watchModeSub');
  if (el) el.textContent = WATCH.mode === 'share'
    ? '成员（房主共享画面，全员观看）'
    : '成员（房主切台，全员跟随）';
}

async function watchApi(path, body) {
  if (!WATCH.api) throw new Error(ENDPOINTS.missingHint('一起看服务地址'));
  const r = await fetch(WATCH.api + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
  return j;
}

function watchChatLine(from, text, mine) {
  const box = $('watchChat');
  const d = document.createElement('div');
  d.className = 'watch-chat-line' + (mine ? ' mine' : '');
  d.innerHTML = '<b></b><span></span>';
  d.querySelector('b').textContent = from;
  d.querySelector('span').textContent = text;
  box.appendChild(d);
  box.scrollTop = box.scrollHeight;
}

function watchSendRaw(obj) {
  const room = WATCH.room;
  if (!room) return;
  try {
    room.localParticipant.publishData(new TextEncoder().encode(JSON.stringify(obj)), { reliable: true });
  } catch (e) {}
}

/* 房主切台广播：订阅播放链路的 channel:changed 事实，40-playback 不认识一起看。
   2026-12-08 合并 v1.9.0：跟随逻辑升级为「房主同款线路优先 + 自动跟随开关 + 中继提示」。 */
bus.on(EV.channelChanged, (ev) => {
  if (WATCH.joined && WATCH.isHost) {
    watchSendRaw({ t: 'switch', channel: ev.name, url: ev.url || '' });
  }
});
/* 同名频道候选线路：跨聚合 entry 按 normName 收集（与 renderSrcSwitch 同配方） */
function watchCandidates(name) {
  return state.aggregated
    .filter((a) => normName(a.name) === normName(name))
    .flatMap((a) => a.items);
}
/* 挑线路：优先房主同款 url，其次跳过已失败的线路，实在没有就硬上第一条 */
function watchPickRoute(cands, hostUrl) {
  if (hostUrl) {
    const same = cands.find((it) => it.ch.url === hostUrl);
    if (same) return same;
  }
  const failed = state.failedUrls || new Set();
  return cands.find((it) => !failed.has(it.ch.url)) || cands[0];
}
/* 记住房主在看什么（进房/切台都更新），面板「跟随」区据此渲染 */
function watchSetFollow(name, url) {
  WATCH.followName = name || '';
  WATCH.followUrl = url || '';
  watchRenderFollow();
}
/* App 本机中继线路（央视频 /ysp/<台>.m3u8，相对或 127.0.0.1 写法）。
   网页端不跳过——resolvePlayUrl 会把它映射到远程 akira 中继照常播放，
   这里只负责在网页端跟随时说明一句去向。 */
function watchIsRelayLine(url) {
  const path = String(url || '').split('?')[0];
  return /^\/ysp\/[a-z0-9]+\.m3u8$/.test(path)
    || /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/ysp\/[a-z0-9]+\.m3u8$/.test(path);
}

function watchFollowSwitch(name, url) {
  // 先记住房主在看什么（关自动跟随时也要更新，否则「跟上」按的是旧频道）
  watchSetFollow(name, url);
  const sameAsBefore = WATCH.followName && normName(WATCH.followName) === normName(name);
  const already = state.current && normName(state.current.name) === normName(name);
  if (!WATCH.autoFollow) {
    if (!already) toast('房主切台：' + name + '（自动跟随已关，面板里可手动跟上）');
    return;
  }
  // 已经在看这个台：保留自己选的线路不换——同台不同线画面内容一致，
  // 成员手动选好的线路不该被房主的广播打回（路线 2/3 可用性的关键）。
  // 重复收到的 now（握手+盲推双通道）走静默分支，不重复弹提示
  if (already) {
    if (!sameAsBefore) toast('房主也切到 ' + name + '，与你正在看的一致');
    return;
  }
  const cands = watchCandidates(name);
  // 房主统一拉源（本地路线 3）：房主广播的线路 URL 不在成员清单里时直接照拉——
  // 新用户默认只有内置源时尤其重要。放在 autoFollow 分支内，关跟随时不打扰。
  // 注意带 http(s) 且能在本地清单匹配到同款 url 时交给 watchPickRoute（保留源归属，能显示线路按钮）。
  const sameInList = url && cands.some((it) => it.ch.url === url);
  if (url && /^https?:\/\//i.test(url) && !sameInList) {
    playChannel({ name, url, group: '' }, null, true);
    toast('跟随房主拉源：' + name);
    return;
  }
  if (!cands.length) { toast('没有找到房主在看的频道：' + name); return; }
  const it = watchPickRoute(cands, url);
  if (!mpvOn && watchIsRelayLine(it.ch.url)) {
    // 网页端经远程 akira 中继播放（resolvePlayUrl 负责映射），提示去向
    toast('「' + name + '」是 App 线路，网页端经远程中继播放（画质以 App 内最佳）');
  }
  playChannel(it.ch, it.src);
  watchRenderFollow();   // 起播后刷新线路高亮（渲染发生在 playChannel 之前，选中态会落空）
  toast('跟随房主切台：' + name);
}

function watchRenderMembers() {
  const room = WATCH.room;
  if (!room) return;
  const box = $('watchMembers');
  box.innerHTML = '';
  const add = (name, host) => {
    const d = document.createElement('div');
    d.className = 'watch-member' + (host ? ' is-host' : '');
    d.textContent = name + (host ? '（房主）' : '');
    box.appendChild(d);
  };
  add(WATCH.identity, WATCH.isHost);
  for (const p of room.remoteParticipants.values()) add(p.identity, p.identity.endsWith('·房主'));
  watchSyncBar();   // 通话条成员数同步
}

/* 跟随区渲染：房主在看什么 + 同台可选线路（成员手动换线不打断跟随关系）。
   线路按钮配方与播放器信息条 renderSrcSwitch 一致：源名 + 画质标签，重名编号 */
function watchRenderFollow() {
  const sec = $('watchFollowSec');
  const box = $('watchFollow');
  const routesBox = $('watchRoutes');
  if (!sec || !box || !routesBox) return;
  const show = WATCH.joined && !WATCH.isHost && !!WATCH.followName;
  sec.hidden = !show;
  box.hidden = !show;
  routesBox.hidden = !show;
  $('watchFollowAuto').textContent = WATCH.autoFollow ? '自动跟随：开' : '自动跟随：关';
  $('watchFollowAuto').classList.toggle('on', WATCH.autoFollow);
  if (!show) return;
  $('watchFollowName').textContent = WATCH.followName;
  const cands = watchCandidates(WATCH.followName);
  routesBox.innerHTML = '';
  const labelCount = {};
  cands.forEach((it) => {
    let label = it.src.name;
    const q = qualTag(it.ch.name);
    if (q) label += ' · ' + q;
    if (labelCount[label]) { labelCount[label] += 1; label += ' ' + labelCount[label]; }
    else labelCount[label] = 1;
    const b = document.createElement('button');
    b.className = 'watch-route' + (state.current && state.current.url === it.ch.url ? ' on' : '');
    b.textContent = label;
    b.title = '切换到「' + it.src.name + '」的线路：' + it.ch.url;
    b.addEventListener('click', () => {
      playChannel(it.ch, it.src);   // 手动选线：重置失败记录（auto=false），跟随关系保留
      watchRenderFollow();
      toast('已切换线路：' + label);
    });
    routesBox.appendChild(b);
  });
  routesBox.hidden = cands.length < 2;   // 只有一条线路时不显示换线区
}

/* 手动「跟上」：自动跟随关了也能点一下同步到房主当前频道 */
function watchGoFollow() {
  if (!WATCH.followName) { toast('房主还没开播'); return; }
  const cands = watchCandidates(WATCH.followName);
  if (!cands.length) { toast('没有找到房主在看的频道：' + WATCH.followName); return; }
  const it = watchPickRoute(cands, WATCH.followUrl);
  const relayNote = !mpvOn && watchIsRelayLine(it.ch.url)
    ? '（App 线路，网页端经远程中继播放）' : '';
  playChannel(it.ch, it.src);
  watchRenderFollow();
  toast('已跟上房主：' + WATCH.followName + relayNote);
}

function watchToggleAutoFollow() {
  WATCH.autoFollow = !WATCH.autoFollow;
  watchRenderFollow();
  toast(WATCH.autoFollow ? '自动跟随已开（房主切台你会跟着切）' : '自动跟随已关（切台只提示，不打扰你选台）');
}

/* 观看模式文案（兼容层）：2026-12-08 合并 v1.9.0 后房间模式用 follow/share 语义，
   本地旧的 sync 等价于 follow；这里统一归一，避免旧消息里的 sync 让界面失配。 */
function watchModeLabel(mode) {
  return mode === 'share' ? '共享画面（看房主屏幕）' : '同步播放（各自拉源，房主切台跟随）';
}

function watchApplyMode(mode, fromRemote) {
  WATCH.mode = (mode === 'share') ? 'share' : 'follow';
  // 线上结构里模式卡片是 watchModeFollow / watchModeShare，说明文案在 watchModeSub。
  // 本地旧 DOM（.watch-mode / watchModeSec / watchShare）在合并后已移除，全部做存在性判断。
  const f = $('watchModeFollow'), s = $('watchModeShare');
  if (f) f.classList.toggle('sel', WATCH.mode === 'follow');
  if (s) s.classList.toggle('sel', WATCH.mode === 'share');
  document.querySelectorAll('.watch-mode').forEach((b) => {
    b.classList.toggle('on', b.dataset.mode === WATCH.mode || (WATCH.mode === 'follow' && b.dataset.mode === 'sync'));
  });
  if (typeof watchUpdateModeSub === 'function') watchUpdateModeSub();
  const modeSec = $('watchModeSec');
  if (modeSec) modeSec.textContent = '观看模式：' + watchModeLabel(WATCH.mode);
  const sb = $('watchShare');
  if (sb) sb.hidden = !(WATCH.joined && WATCH.isHost && WATCH.mode === 'share');
  if (!fromRemote && WATCH.joined && WATCH.isHost) {
    watchSendRaw({ t: 'mode', mode: WATCH.mode });
  }
}

/* 共享画面显示：成员看到房主的播放器画面时，共享 <video>（#watchShareVideo，
   z-index 4）直接盖住画面区——层级翻转后网页本就在 mpv 之上，无需再藏原生层。 */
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

function watchSetRoomUI(on) {
  // 已经在房里（或连接进行中）时，false 只是显示态调整，绝不清理房间资产——
  // trackSubscribed 会在 connect 返回前、state 还是 connecting 时就派发，
  // 此时清 tile 会把共享画面抹掉。真正退房前 watchReset 会先置空 WATCH.room。
  const inRoom = WATCH.joined || !!WATCH.room;
  if (!on && inRoom) {
    $('watchLobby').hidden = true;
    $('watchRoom').hidden = false;
    watchSyncBar();
    const bar = $('watchBar');
    if (bar) bar.hidden = false;
    return;
  }
  $('watchLobby').hidden = on;
  $('watchRoom').hidden = !on;
  const dm = $('watchMic');
  if (dm) { dm.textContent = '开麦克风'; dm.classList.toggle('on', false); }
  WATCH.micOn = false;
  const camBtn = $('watchCam');
  if (camBtn) { camBtn.textContent = '开摄像头'; camBtn.classList.toggle('on', false); }
  WATCH.camOn = false; WATCH.screenOn = false;
  WATCH.screenTrack = null; WATCH.shareEl = null; WATCH.shareKind = '';
  watchUpdateShareButtons();
  // 不清 tile：connect 窗口期派发的 trackSubscribed 会先建 tile、末尾的
  // watchSetRoomUI(true) 再到——在这里清就把共享画面抹了。清 tile 只归 watchReset。
  watchSyncBar();
  // 通话条 / PiP 浮层随房间状态显隐（原型第 3 屏：通话是伴随态，不占页面）
  const bar = $('watchBar');
  if (bar) bar.hidden = !on;
  if (!on) {
    const fl = $('watchFloat');
    if (fl) { fl.innerHTML = ''; fl.hidden = true; }
    watchRenderFollow();   // 回大厅态：跟随区收起
  }
}

/* 通话条状态同步：抽屉按钮与条上按钮双向一致 */
function watchSyncBar() {
  const bar = $('watchBar');
  const mic = $('watchBarMic');
  const cam = $('watchBarCam');
  const share = $('watchBarShare');
  if (WATCH.delegated) {
    // 会议窗口接管中：主程序只留提示 + 离开，麦克风/摄像头/共享全在窗口里操作
    if (bar) bar.hidden = false;
    if (mic) mic.hidden = true;
    if (cam) cam.hidden = true;
    if (share) {
      share.hidden = false;
      share.disabled = true;
      share.innerHTML = icon('screen', 14) + ' 会议窗口接管中';
      share.classList.add('on');
    }
    const mem = $('watchBarMembers');
    if (mem) mem.innerHTML = icon('users', 14) + ' 房间 ' + esc(WATCH.code) + ' · 节目照常播放';
    return;
  }
  if (share) share.disabled = false;
  if (share) {
    const active = WATCH.screenOn;
    share.innerHTML = active ? icon('stop', 14) + ' 停止共享' : icon('screen', 14) + ' 共享';
    share.classList.toggle('on', active);
    share.hidden = !WATCH.isHost;   // 最小权限：只有房主能发起共享
  }
  if (mic) { mic.hidden = false; mic.innerHTML = icon('mic', 14) + (WATCH.micOn ? ' 关麦' : ' 开麦'); mic.classList.toggle('on', WATCH.micOn); }
  if (cam) { cam.hidden = false; cam.innerHTML = icon('cam', 14) + (WATCH.camOn ? ' 关' : ''); cam.classList.toggle('on', WATCH.camOn); }
  const mem = $('watchBarMembers');
  if (mem && WATCH.room) {
    const names = [WATCH.identity + (WATCH.isHost && !WATCH.identity.endsWith('·房主') ? '（房主）' : '')]
      .concat(Array.from(WATCH.room.remoteParticipants.keys()));
    mem.innerHTML = icon('users', 14) + ' ' + names.length + ' · ' + esc(names.join('、'));
  }
}

/* 视频小窗分三类（原型第 3/6/11 屏）：
   - App 内摄像头（本端+远端）→ #watchFloat：浮在节目画面右上角，可拖拽（跟随模式 PiP，屏3）
   - 网页端摄像头 → #watchFilm 底部胶片条（屏11 FocusLayout：点小放大，共享自动占主位）
   - 屏幕共享 → 抽屉 watchStage：整宽；点它放大到主屏（watchToggleFocus）
   屏幕共享用 contain 保证完整画面 */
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

/* ===== 房主共享播放器画面：帧总线 → canvas → LiveKit 视频轨 ===== */
async function watchStartShare() {
  if (!WATCH.joined || !WATCH.isHost || WATCH.sharing) return;
  const room = WATCH.room;
  if (!room) return;
  try {
    // 1) 打开原生帧总线（App 内才有 mpv；网页版没有桥就退回屏幕捕获）
    const r = nativeBridge && nativeBridge.postMessage
      ? await nativeBridge.postMessage({ action: 'mpv', op: 'share', on: true })
      : null;
    if (r && r.ok === false) throw new Error(r.reason || '原生共享未开启');

    // 2) 建隐藏 canvas，持续把 /watchframe.jpg 的最新帧画上去
    const canvas = document.createElement('canvas');
    canvas.width = 960; canvas.height = 540;
    canvas.style.display = 'none';
    document.body.appendChild(canvas);
    const ctx = canvas.getContext('2d');
    WATCH.shareSeq = 0;

    // 204 = 暂无新帧，稍等再拉；200 = 有新帧，立刻拉下一张。
    let stopped = false;
    const loop = async () => {
      while (!stopped && WATCH.sharing) {
        try {
          const resp = await fetch('/watchframe.jpg?seq=' + WATCH.shareSeq, { cache: 'no-store' });
          if (resp.status === 200) {
            const blob = await resp.blob();
            const bmp = await createImageBitmap(blob);
            ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
            bmp.close && bmp.close();
            WATCH.shareSeq = Number(resp.headers.get('X-Frame-Seq') || (WATCH.shareSeq + 1));
          } else {
            await new Promise((res) => setTimeout(res, 200));
          }
        } catch (e) {
          await new Promise((res) => setTimeout(res, 300));
        }
      }
    };
    WATCH._shareStop = () => { stopped = true; };

    // 3) canvas 流 → LiveKit 视频轨（标记为 screen_share 源）
    const stream = canvas.captureStream(15);
    const msTrack = stream.getVideoTracks()[0];
    if (!msTrack) throw new Error('canvas 捕获视频轨失败');
    const track = new LivekitClient.LocalVideoTrack(msTrack);
    track.source = LivekitClient.Track.Source.ScreenShare;
    WATCH.shareTrack = track;
    WATCH.sharing = true;
    loop();
    await room.localParticipant.publishTrack(track, { name: 'player-screen', source: 'screen_share' });
    watchSendRaw({ t: 'share', on: true });
    const b = $('watchShare');
    b.textContent = '停止共享';
    b.classList.add('on');
    toast('已共享播放器画面，房间内成员可直接看到');
  } catch (e) {
    WATCH.sharing = false;
    toast('共享画面失败：' + e.message);
  }
}

function watchStopShare(silent) {
  if (!WATCH.sharing && !WATCH.shareTrack) return;
  WATCH.sharing = false;
  if (WATCH._shareStop) { try { WATCH._shareStop(); } catch (e) {} WATCH._shareStop = null; }
  if (WATCH.shareTimer) { clearTimeout(WATCH.shareTimer); WATCH.shareTimer = null; }
  if (WATCH.shareTrack) {
    try { WATCH.room && WATCH.room.localParticipant.unpublishTrack(WATCH.shareTrack); } catch (e) {}
    try { WATCH.shareTrack.stop(); } catch (e) {}
    WATCH.shareTrack = null;
  }
  nativeBridge && nativeBridge.postMessage({ action: 'mpv', op: 'share', on: false }).catch(() => {});
  if (WATCH.joined && WATCH.isHost && !silent) watchSendRaw({ t: 'share', on: false });
  const b = $('watchShare');
  if (b) { b.textContent = '共享画面'; b.classList.remove('on'); }
}

/* ===== 共享模式 · 独立会议窗口（原型屏4，腾讯会议式）
 * 房主选「共享我的屏幕」建房（或跟随房中点通话条「共享」升级）后：
 * 原生弹独立「一起看」窗口（meeting.html，LiveKit 连接只在窗口里），
 * 主程序让位断开房间连接、继续播节目；窗口心跳 /api/meeting，
 * 主程序轮询 /api/room，窗口关了（或心跳超时 10s）自动以房主身份回接。 */
function watchHostNick() {
  return (WATCH.identity || '房主').replace(/·房主$/, '') || '房主';
}

async function watchDelegateToMeeting() {
  if (!nativeBridge || !WATCH.code || !WATCH._token) return false;
  await watchStopShare().catch(() => {});   // 让位前停掉本机采集，避免两路同名轨
  const url = location.origin + '/meeting.html?code=' + WATCH.code
    + '&token=' + encodeURIComponent(WATCH._token)
    + '&ws=' + encodeURIComponent(WATCH._ws)
    + '&nick=' + encodeURIComponent(watchHostNick())
    + '&host=1&key=' + encodeURIComponent(WATCH._key);
  try {
    await nativeBridge.postMessage({ action: 'watch-win', op: 'open', url });
  } catch (e) {
    toast('会议窗口打开失败：' + e.message);
    return false;
  }
  WATCH.delegated = true;
  WATCH.joined = false;   // 先摘旗再断开，避免 disconnected 回调触发 watchReset
  try { WATCH.room && WATCH.room.disconnect(); } catch (e) {}
  WATCH.room = null;
  WATCH.micOn = false; WATCH.camOn = false; WATCH.screenOn = false;
  watchClearTiles();
  watchUnfocus(); watchFocusAutoSid = ''; watchProgramAutoPaused = false;
  watchDucked = false; applyWatchDuck();
  closeDrawer('watchScrim');
  watchSyncBar();
  toast('已弹出「一起看」窗口，节目继续在这里播');
  watchPollMeeting();
  return true;
}

/* 跟随房升级共享：改服务端模式 → 让位给会议窗口 */
async function watchUpgradeToShare() {
  if (!WATCH.isHost || !WATCH.code) return;
  try {
    await watchApi('/api/mode', { code: WATCH.code, key: WATCH._key, mode: 'share' });
  } catch (e) {
    toast('切换共享模式失败：' + e.message);
    return;
  }
  WATCH.mode = 'share';
  watchUpdateModeSub();
  await watchDelegateToMeeting();
}

async function watchPollMeeting() {
  clearTimeout(watchMeetingTimer);
  watchMeetingTimer = setTimeout(async () => {
    if (!WATCH.delegated || !WATCH.code) return;
    try {
      const r = await fetch(WATCH.api + '/api/room?code=' + WATCH.code).then(x => x.json());
      const alive = r.meeting && (Date.now() / 1000 - r.meeting < 10);
      if (alive) { watchPollMeeting(); return; }
      // 会议窗口已关：房主回接（/api/resume 校验密钥+房主昵称后发房主 token）
      const info = await watchApi('/api/resume', { code: WATCH.code, key: WATCH._key, name: watchHostNick() });
      WATCH.delegated = false;
      await watchConnect(info);
      toast('已回接房间（会议窗口已关闭）');
    } catch (e) {
      if (/密钥|回接|房间不存在/.test(e.message || '')) {
        // 密钥已被撤销/不匹配：放弃回接，避免无限轮询
        WATCH.delegated = false;
        watchSyncBar();
        toast('会议窗口已关闭，但邀请密钥已失效，请离开房间重新创建');
        return;
      }
      watchPollMeeting();   // 网络抖动：下一轮再试
    }
  }, 2000);
}

async function watchConnect(info) {
  // 加密房间：watch-svc 随 token 下发房间密钥，LiveKit E2EE（AES-GCM）只在勾选时启用
  let roomOpts = { adaptiveStream: false, dynacast: false };
  if (info.e2ee && info.key) {
    try {
      const kp = new LivekitClient.ExternalE2EEKeyProvider();
      await kp.setKey(info.key);
      roomOpts.e2ee = { keyProvider: kp };
    } catch (e) {
      toast('端到端加密初始化失败，本次以普通模式进房：' + e.message);
    }
  }
  const room = new LivekitClient.Room(roomOpts);
  WATCH.room = room;

  // 远端音轨/视频轨：LiveKit 送来后必须 attach，否则「开麦了也没声」
  room.on('trackSubscribed', (track, publication, participant) => {
    watchAttachTrack(track, publication, participant);
  });
  room.on('trackUnsubscribed', (track) => watchDetachTrack(track));

  WATCH.e2eeOn = !!roomOpts.e2ee;
  room.on('dataReceived', (payload, participant) => {
    let m = null;
    try { m = JSON.parse(new TextDecoder().decode(payload)); } catch (e) { return; }
    const who = participant ? participant.identity : '对方';
    if (m.t === 'chat') watchChatLine(who, m.text, false);
    else if ((m.t === 'switch' || m.t === 'now') && !WATCH.isHost) watchFollowSwitch(m.channel, m.url || '');
    else if (m.t === 'hello' && WATCH.isHost && state.current) {
      // 成员进房握手：成员连上后主动打招呼，房主应答当前频道+线路。
      // 比 participantConnected 盲推可靠——发数据时双方 DataChannel 都已建好
      watchSendRaw({ t: 'now', channel: state.current.name, url: state.current.url });
    }
    else if (m.t === 'mode' && !WATCH.isHost && typeof watchApplyMode === 'function') watchApplyMode(m.mode, true);
    else if (m.t === 'share' && !WATCH.isHost && typeof watchShowRemoteShare === 'function') watchShowRemoteShare(!!m.on);    else if (m.t === 'bye' && !WATCH.isHost) {
      // 房主离开=房间失去意义（没人切台同步了），成员自动退出。
      watchReset('房主已离开，已自动退出房间');
    }
  });
  room.on('participantConnected', () => {
    watchRenderMembers();
    // 新成员进房：房主把「在看什么 + 哪条线路」发过去，成员端按自动跟随开关决定直接播还是仅提示
    if (WATCH.isHost && state.current) {
      watchSendRaw({ t: 'now', channel: state.current.name, url: state.current.url });
      if (typeof watchApplyMode === 'function') watchSendRaw({ t: 'mode', mode: WATCH.mode || 'follow' });
      if (typeof watchSendRaw === 'function' && WATCH.sharing) watchSendRaw({ t: 'share', on: true });    }
  });
  room.on('participantDisconnected', () => watchRenderMembers());
  // 说话降背景音（音频体验规则）：远端有人说话时本机节目音量降到设定比例，
  // 停说 2 秒后恢复；共享全屏时不避让（对方声音就是主角）。
  // 注意：LiveKit JS SDK 事件名是 activeSpeakersChanged（曾误写 activeSpeakers，从不触发）
  let duckTimer = 0;
  room.on('activeSpeakersChanged', (speakers) => {
    const remoteTalking = (speakers || []).some((s) => !s.isLocal);
    if (remoteTalking) {
      clearTimeout(duckTimer);
      watchDuck(true);
    } else {
      clearTimeout(duckTimer);
      duckTimer = setTimeout(() => watchDuck(false), 2000);
    }
  });
  room.on('disconnected', (reason) => {
    if (WATCH.joined && !WATCH.delegated) watchReset('已断开连接' + (reason ? '（' + reason + '）' : ''));
  });
  // 远端音轨挂载：LiveKit SDK 订阅成功后不会自动挂 <audio> 元素，attachedElements
  // 为空意味着完全没有声音输出（这是「权限有但没声音」的根因）。必须显式 attach()；
  // attach 内部会 play()，若被 autoplay 策略拦截则触发下面的 audioPlaybackStatusChanged 兜底。
  // ★ 这些监听必须在 room.connect() 之前注册：房主先共享、访客后进房时，
  //   订阅事件在 connect 返回瞬间就已派发，注册晚了对存量轨道永远收不到（看了个 p 的根因）。
  room.on('audioPlaybackStatusChanged', () => {
    if (!room.canPlaybackAudio) {
      toast('对方的声音被浏览器拦截了，点一下本面板任意处即可恢复');
      $('watchScrim').addEventListener('click', watchResumeAudio, { once: true });
    }
  });
  room.on('trackSubscribed', (track, pub, participant) => {
    if (track.kind === 'audio') { track.attach(); return; }
    watchAddTile(track, participant, false);   // 远端摄像头/屏幕共享 → 小窗
    // 收到屏幕共享：自动切到共享画面（原型第 6 屏「共享优先」）——
    // 放大主屏 + 暂停本机节目 + 6 秒可撤回；手动收起大窗 = 撤销
    if (track.source === 'screen_share') {
      const who = (participant && participant.identity) || '对方';
      watchToggleFocus(track.sid);
      watchFocusAutoSid = track.sid;
      watchProgramAutoPaused = watchProgramSetPaused(true);
      watchUndoToast(who + ' 开始共享，已为你切换', watchUndoAutoFocus);
      // 通话条入口可见（抽屉不关大窗）。仅 App 内需要：网页端抽屉是模态会挡住通话条
      if (nativeBridge && $('watchScrim').hidden) openWatchDrawer();
    }
  });
  room.on('trackUnsubscribed', (track) => {
    if (track.kind !== 'audio') {
      // 正在自动看的共享结束了：收起大窗、恢复节目、提示回跟随
      if (watchFocusAutoSid === track.sid) {
        watchFocusAutoSid = '';
        if (watchFocusSid === track.sid) watchUnfocus();
        if (watchProgramAutoPaused) {
          watchProgramAutoPaused = !watchProgramSetPaused(false);
          toast('共享已结束，已恢复你的播放');
        } else {
          toast('共享已结束');
        }
      }
      watchRemoveTile(track.sid);
    }
  });
  // 本端摄像头/屏幕共享也进小窗（静音预览），方便确认自己画面正常
  room.on('localTrackPublished', (pub, participant) => {
    if (pub.track && pub.track.kind !== 'audio') watchAddTile(pub.track, participant, true);
  });
  room.on('localTrackUnpublished', (pub) => {
    if (pub.track && pub.track.kind !== 'audio') watchRemoveTile(pub.track.sid);
  });
  // 信令地址按环境分流：App/本地用服务器下发的 ws:// 直连（不绕 nginx），
  // https 网页版强制走 wss 反代（mixed content 不允许 http/ws 混合）
  let wsUrl = info.wsUrl;
  if (location.protocol === 'https:' && info.wsUrl.indexOf('ws://') === 0) {
    wsUrl = info.wsUrl.replace(/^ws:\/\/[^/]+/, 'wss://watch.wusi321.top/lk');
  }
  await room.connect(wsUrl, info.token);
  // 连接一成功就置 joined：connect 与后续赋值之间是异步窗口，期间就会派发
  // 存量轨道的 trackSubscribed（共享自动放大路径会 openWatchDrawer），
  // joined 还是 false 会被误判"未进房"把刚建的 tile 全清掉
  WATCH.joined = true;
  WATCH.isHost = !!info.isHost;
  // 兜底 reconcile：connect 前已注册监听，正常不会漏；但 SDK 对"加入前已存在的
  // 轨道"可能直接置 isSubscribed 而不补事件——连上后扫一遍存量轨道，缺的补上。
  room.remoteParticipants.forEach((p) => {
    p.trackPublications.forEach((pub) => {
      if (pub.isSubscribed && pub.track) {
        if (pub.track.kind === 'audio') { pub.track.attach(); return; }
        if (!WATCH.tiles[pub.track.sid]) {
          watchAddTile(pub.track, p, false);
          if (pub.source === 'screen_share' && !watchFocusSid) {
            watchToggleFocus(pub.track.sid);
            watchFocusAutoSid = pub.track.sid;
            watchProgramAutoPaused = watchProgramSetPaused(true);
            watchUndoToast((p.identity || '对方') + ' 开始共享，已为你切换', watchUndoAutoFocus);
          }
        }
      }
    });
  });
  // 成员进房握手：主动 hello，房主应答 now（当前频道+线路）——解决盲推时
  // DataChannel 未建好导致进房提示/自动开播偶发丢失的问题
  if (!WATCH.isHost) watchSendRaw({ t: 'hello' });
  WATCH.code = info.code;
  WATCH.identity = room.localParticipant.identity;
  WATCH._key = info.key || '';   // 邀请链接的密钥（撤销后由房主重取）
  WATCH._token = info.token || ''; WATCH._ws = info.wsUrl || '';   // 会议窗口接管时复用
  WATCH.mode = info.mode || WATCH.mode || 'follow';               // 服务端权威模式
  watchUpdateModeSub();
  $('watchCodeBig').textContent = WATCH.code;
  const rotBtn = $('watchRotate');
  if (rotBtn) rotBtn.hidden = !WATCH.isHost;
  $('watchChat').innerHTML = '';
  watchChatLine('系统', WATCH.isHost
    ? '房间已创建，把邀请链接发给朋友即可加入'
    : '已加入房间，会跟随房主切台', false);
  if (WATCH.e2eeOn) watchChatLine('系统', '端到端加密已开启：服务器只转密文', false);
  watchRenderMembers();
  watchSetRoomUI(true);
  watchApplyMode(WATCH.mode, false);
  toast(WATCH.isHost ? '房间已创建：' + WATCH.code : '已加入房间：' + WATCH.code);
}

function openWatchDrawer() {
  /* 未配端点就别打开一个「按了必然失败」的面板：直接说缺什么、去哪儿配。
     比让用户点完「创建房间」再吃一个网络错误清楚得多。
     文案由 ENDPOINTS.missingHint 统一给（含「设置 › 服务端点」的去处），这里不再拼。

     ⚠️ 2026-12-10 改：原来这里只飘一条 4 秒 toast 就返回。按 ⇧⌘W 的用户看到的是
     「什么都没打开」——写成 bug 就是「快捷键到不了 App」，实际是按键到了、被这里挡了。
     现在把设置面板直接开到「服务端点」并把光标放进输入框：按键必有可见反应，
     下一步就落在该填的那一格上（和 toast 并存，toast 说原因、面板给出路）。 */
  if (!WATCH.api) {
    toast(ENDPOINTS.missingHint('一起看服务地址'));
    if (typeof setSettingsOpen === 'function') setSettingsOpen(true);
    /* 十改：服务地址搬进了「连接」这一页，默认页是「通用」——
       不先切页的话 focus() 打在一个 hidden 的输入框上，静默无效，
       用户看到的还是「面板开了但不知道该填哪儿」。 */
    if (typeof showSettingsTab === 'function') showSettingsTab('conn');
    const input = $('epWatchApi');
    if (input) {
      input.scrollIntoView({ block: 'center' });
      input.focus();
      input.select();
    }
    return;
  }
  try {
    $('watchScrim').hidden = false;
    // （原 mpvCall('overlay') 已退役：层级翻转后网页盖在 mpv 之上，抽屉天然可见）
    if (!WATCH.joined && !WATCH.delegated
        && (!WATCH.room || WATCH.room.state !== 'connected')) watchSetRoomUI(false);
  } catch (e) { toast('一起看面板打开失败：' + e.message); }
}

async function watchCreateOrJoin(path) {
  const nick = ($('watchNick').value || '').trim() || '访客';
  const btn = path === '/create' ? $('watchCreate') : $('watchJoin');
  const hint = $('watchHint');
  btn.disabled = true;
  hint.textContent = '';
  try {
    const body = { name: nick };
    if (path === '/create') {
      // E2EE 暂缓上线（vendored SDK 无配套 e2ee worker，勾选已下线）；密钥仍用于链接校验/撤销
      body.e2ee = false;
      body.mode = WATCH.mode || 'follow';
    }
    if (path === '/join') {
      const code = ($('watchCode').value || '').trim().toUpperCase();
      if (!code) throw new Error('请输入房间码');
      body.code = code;
      // 邀请链接携带的密钥：校验+加密用；手输房间码没有它也能进（兼容兜底）
      const u = new URLSearchParams(location.search);
      body.key = u.get('key') || '';
    }
    const info = await watchApi('/api' + path, body);
    info.e2ee = !!body.e2ee;
    await watchConnect(info);
    closeDrawer('watchScrim');   // 连上就收抽屉，专心看片
    if (path === '/create' && WATCH.mode === 'share') {
      // 共享模式（原型屏4）：独立会议窗口接管；无原生桥（网页版）退回应用内共享
      if (nativeBridge && await watchDelegateToMeeting()) return;
      toast('房间已建好：点底部通话条的「共享」把画面推给朋友');
    }
  } catch (e) {
    hint.textContent = '失败：' + e.message;
  } finally {
    btn.disabled = false;
  }
}

/* 恢复被拦截的音频播放（用户手势上下文里调 startAudio 才能生效） */
function watchResumeAudio() {
  const room = WATCH.room;
  if (!room) return;
  room.startAudio()
    .then(() => toast('声音已恢复'))
    .catch(() => {});
}

/* 通话音质：跟随模式下两边节目进度难免有偏差，对方电视里放的节目声
   会被他的麦克风收进去漏给你——听起来就是两套不同步的声音。
   解法是采集端回声消除（AEC）：WebRTC 用本机扬声器输出做参考信号，
   把节目声从麦克风里滤掉，只传人声。降噪/自动增益一并开启。
   注意不是把本地电视静音——那样自己都听不到节目了。 */
async function watchToggleMic() {
  const room = WATCH.room;
  if (!room || !WATCH.joined) return;
  try {
    await room.localParticipant.setMicrophoneEnabled(!WATCH.micOn, {
      echoCancellation: true, noiseSuppression: true, autoGainControl: true,
    });
    watchResumeAudio();   // 开/关麦是用户手势，顺手恢复可能被拦截的远端声音
    WATCH.micOn = !WATCH.micOn;
    const b = $('watchMic');
    if (b) { b.textContent = WATCH.micOn ? '关麦克风' : '开麦克风'; b.classList.toggle('on', WATCH.micOn); }
    watchSyncBar();
    toast(WATCH.micOn ? '麦克风已开（回声消除已启用，仍建议戴耳机）' : '麦克风已关');
  } catch (e) {
    toast('麦克风开关失败：' + e.message);
  }
}

async function watchToggleCam() {
  const room = WATCH.room;
  if (!room || !WATCH.joined) return;
  try {
    await room.localParticipant.setCameraEnabled(!WATCH.camOn);
    WATCH.camOn = !WATCH.camOn;
    const b = $('watchCam');
    if (b) { b.textContent = WATCH.camOn ? '关摄像头' : '开摄像头'; b.classList.toggle('on', WATCH.camOn); }
    watchSyncBar();
    toast(WATCH.camOn ? '摄像头已开（画面在节目右上角小窗，可拖拽）' : '摄像头已关');
  } catch (e) {
    toast('摄像头开关失败：' + e.message);
  }
}

/* ===== 屏幕共享：三种入口
   - 本应用（app）：先尝试免选择器方案——用隐藏 <video> 播放当前频道，
     captureStream 直接抓电视画面发布（系统选择器选不了「本 App」时就靠它）；
     抓不了（编码/格式不支持）再回退到窗口选择器手动选
   - 窗口（win）/桌面（desk）：getDisplayMedia 带 displaySurface 约束，
     让系统选择器默认定位到「窗口」或「整屏」标签（WKWebView 不一定遵守约束，忽略时退化为普通选择器）
   SDK 自带的 setScreenShareEnabled 不透传 displaySurface，所以手动采集 + publishTrack。 */
const WATCH_SHARE_BTNS = [
  ['watchShareApp', 'app', '本应用'],
  ['watchShareWin', 'win', '窗口'],
  ['watchShareDesk', 'desk', '桌面'],
];
function watchUpdateShareButtons() {
  for (const [id, kind, label] of WATCH_SHARE_BTNS) {
    const b = $(id);
    if (!b) continue;   // 抽屉三键已移除（控制收敛到通话条），留空时静默
    const active = WATCH.screenOn && WATCH.shareKind === kind;
    b.textContent = active ? '停止共享' : label;
    b.classList.toggle('on', active);
    b.disabled = WATCH.screenOn && !active;
    // 最小权限（改动项 7）：共享入口仅房主可见
    b.hidden = !WATCH.isHost;
  }
  watchSyncBar();
}
/* 发布采集到的屏幕视频轨（三种入口共用），并处理「系统停止共享」的 ended 事件 */
async function watchPublishShare(mediaTrack, kind) {
  const track = new LivekitClient.LocalVideoTrack(mediaTrack, undefined, false);
  track.source = 'screen_share';
  await WATCH.room.localParticipant.publishTrack(track);
  WATCH.screenTrack = track;
  mediaTrack.addEventListener('ended', () => { watchStopShare().catch(() => {}); });
  WATCH.screenOn = true;
  WATCH.shareKind = kind;
  watchUpdateShareButtons();
  toast('屏幕共享已开启（对方打开面板即可看到）');
}
async function watchStopShare() {
  const t = WATCH.screenTrack;
  WATCH.screenOn = false;
  WATCH.shareKind = '';
  WATCH.screenTrack = null;
  if (WATCH.shareEl) {   // 「本应用」的隐藏播放元素停掉，避免后台继续解码耗电
    WATCH.shareEl.pause();
    WATCH.shareEl.removeAttribute('src');
    WATCH.shareEl = null;
  }
  watchUpdateShareButtons();
  if (t && WATCH.room) {
    try { await WATCH.room.localParticipant.unpublishTrack(t, true); } catch (e) {}
    try { t.stop(); } catch (e) {}
  }
}
/* 「本应用」免选择器共享：隐藏 <video> 放当前频道，captureStream 抓画面。
   限制：依赖浏览器解码能力（WebKit 原生支持 m3u8/H.264；HEVC、裸 .ts、
   Chrome 上的 HLS 都解不了），失败返回 false 让调用方回退到窗口选择器。 */
async function watchShareAppCapture() {
  const url = state.current && state.current.url;
  if (!url) { toast('还没在播放频道：先播一个台，再共享本应用画面'); return false; }
  const v = document.createElement('video');
  v.muted = true; v.playsInline = true;
  if (!v.captureStream) return false;
  v.src = url;
  const ok = await new Promise((resolve) => {
    let done = false;
    const finish = (yes) => { if (!done) { done = true; resolve(yes); } };
    const timer = setTimeout(() => finish(false), 6000);
    v.addEventListener('loadeddata', () => { clearTimeout(timer); finish(v.videoWidth > 0); });
    v.addEventListener('error', () => { clearTimeout(timer); finish(false); });
    v.play().then(() => {
      setTimeout(() => { if (v.videoWidth > 0) { clearTimeout(timer); finish(true); } }, 1500);
    }).catch(() => { clearTimeout(timer); finish(false); });
  });
  if (!ok) { v.removeAttribute('src'); return false; }
  const stream = v.captureStream();
  const mst = stream.getVideoTracks()[0];
  if (!mst) { v.removeAttribute('src'); return false; }
  WATCH.shareEl = v;
  await watchPublishShare(mst, 'app');
  return true;
}
async function watchShare(kind) {
  const room = WATCH.room;
  if (!room || !WATCH.joined) return;
  if (WATCH.screenOn) {   // 共享中点任意一个共享按钮 = 停止
    await watchStopShare();
    toast('屏幕共享已停止');
    return;
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
    toast('当前环境不支持屏幕共享（请用系统浏览器打开页面再试）');
    return;
  }
  try {
    if (kind === 'app') {
      const ok = await watchShareAppCapture();
      if (ok) return;
      toast('电视画面无法直接捕获，请在弹出的选择器里选开台直播的窗口');
    }
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { displaySurface: kind === 'desk' ? 'monitor' : 'window' },
      audio: false,
    });
    const mst = stream.getVideoTracks()[0];
    if (!mst) throw new Error('没有拿到视频轨');
    await watchPublishShare(mst, kind);
  } catch (e) {
    toast('屏幕共享未开启：' + e.message);
  }
}

/* ===== 设备测试：进房前先验麦克风（音量条）和摄像头（预览），
   与通话互不干扰——测试流只在本地跑，不发布 ===== */
let testMicStream = null, testCtx = null, testRaf = 0;
function watchStopMicTest() {
  cancelAnimationFrame(testRaf); testRaf = 0;
  if (testCtx) { testCtx.close().catch(() => {}); testCtx = null; }
  if (testMicStream) { testMicStream.getTracks().forEach((t) => t.stop()); testMicStream = null; }
  const fill = $('watchTestLevel');
  if (fill) fill.style.width = '0';
  const b = $('watchTestMic');
  if (b) { b.textContent = '测试麦克风'; b.classList.toggle('on', false); }
}
async function watchTestMic() {
  if (testMicStream) { watchStopMicTest(); return; }
  try {
    testMicStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    testCtx = new AudioContext();
    const src = testCtx.createMediaStreamSource(testMicStream);
    const ana = testCtx.createAnalyser();
    ana.fftSize = 256;
    src.connect(ana);
    const buf = new Uint8Array(ana.frequencyBinCount);
    const fill = $('watchTestLevel');
    const tick = () => {
      ana.getByteTimeDomainData(buf);
      let peak = 0;
      for (let i = 0; i < buf.length; i++) { const d = Math.abs(buf[i] - 128); if (d > peak) peak = d; }
      fill.style.width = Math.min(100, Math.round((peak / 128) * 160)) + '%';
      testRaf = requestAnimationFrame(tick);
    };
    tick();
    const b = $('watchTestMic');
    b.textContent = '停止测试'; b.classList.toggle('on', true);
    toast('麦克风测试中：对着麦克风说话，看音量条跳动');
  } catch (e) {
    toast('麦克风测试失败：' + e.message);
  }
}
let testCamStream = null;
function watchStopCamTest() {
  if (testCamStream) { testCamStream.getTracks().forEach((t) => t.stop()); testCamStream = null; }
  const v = $('watchTestPreview');
  if (v) { v.srcObject = null; v.hidden = true; }
  const b = $('watchTestCam');
  if (b) { b.textContent = '测试摄像头'; b.classList.toggle('on', false); }
}
async function watchTestCam() {
  if (testCamStream) { watchStopCamTest(); return; }
  try {
    testCamStream = await navigator.mediaDevices.getUserMedia({ video: true });
    const v = $('watchTestPreview');
    v.srcObject = testCamStream;
    v.hidden = false;
    await v.play().catch(() => {});
    const b = $('watchTestCam');
    b.textContent = '停止测试'; b.classList.toggle('on', true);
    toast('摄像头预览已开启');
  } catch (e) {
    toast('摄像头测试失败：' + e.message);
  }
}

function watchCopyInvite() {
  if (!WATCH.code) return;
  // 邀请链接带密钥：打开免输入直接进房；key 也是链接可撤销的抓手
  const key = WATCH._key || '';
  const url = 'https://watch.wusi321.top/?watch=' + WATCH.code + (key ? '&key=' + key : '');
  navigator.clipboard.writeText('【开台直播·一起看】房间码：' + WATCH.code
    + '\n网页直达（点开即进）：' + url
    + '\n（或用 App「一起看」输房间码加入）');
  toast('邀请已复制');
}

function setupWatch() {
  try {
    $('watchBtn').addEventListener('click', openWatchDrawer);
    $('watchClose').addEventListener('click', () => closeDrawer('watchScrim'));
    // 点遮罩关闭（与其他抽屉同款；Escape 走 closeTopDrawer）：一起看抽屉原先只能点 X 关，
    // 是「关闭一起看设置后界面灰掉」事故里那个关不掉的入口
    $('watchScrim').addEventListener('click', (e) => {
      if (e.target === $('watchScrim')) closeDrawer('watchScrim');
    });
    $('watchCreate').addEventListener('click', () => watchCreateOrJoin('/create'));
    $('watchJoin').addEventListener('click', () => watchCreateOrJoin('/join'));
    $('watchCode').addEventListener('keydown', (e) => { if (e.key === 'Enter') watchCreateOrJoin('/join'); });
    const dmBtn = $('watchMic');
    if (dmBtn) dmBtn.addEventListener('click', watchToggleMic);   // 抽屉按钮已收敛到通话条，兼容保留
    const camBtn = $('watchCam');
    if (camBtn) camBtn.addEventListener('click', watchToggleCam);
    for (const [id, kind] of WATCH_SHARE_BTNS) {
      const b = $(id);
      if (b) b.addEventListener('click', () => watchShare(kind));
    }
    const tmBtn = $('watchTestMic');
    if (tmBtn) tmBtn.addEventListener('click', watchTestMic);
    const tcBtn = $('watchTestCam');
    if (tcBtn) tcBtn.addEventListener('click', watchTestCam);
    const goBtn = $('watchFollowGo');
    if (goBtn) goBtn.addEventListener('click', watchGoFollow);
    const autoBtn = $('watchFollowAuto');
    if (autoBtn) autoBtn.addEventListener('click', watchToggleAutoFollow);
    $('watchLeave').addEventListener('click', () => {
      if (WATCH.delegated && nativeBridge) {
        nativeBridge.postMessage({ action: 'watch-win', op: 'close' });   // 连会议窗口一起关
        watchReset('已离开房间');
        return;
      }
      if (WATCH.isHost) watchSendRaw({ t: 'bye' });   // 房主离开 → 通知全员自动退出
      watchReset('已离开房间');
    });
    // 模式卡片（原型第 2 屏）：默认跟随，点选切换
    WATCH.mode = 'follow';
    const cardF = $('watchModeFollow');
    const cardS = $('watchModeShare');
    if (cardF && cardS) {
      const pick = (el) => {
        cardF.classList.toggle('sel', el === cardF);
        cardS.classList.toggle('sel', el === cardS);
        WATCH.mode = el === cardS ? 'share' : 'follow';
      };
      cardF.addEventListener('click', () => pick(cardF));
      cardS.addEventListener('click', () => pick(cardS));
    }
    const rotB = $('watchRotate');
    if (rotB) rotB.addEventListener('click', async () => {
      if (!WATCH.code || !WATCH.isHost) return;
      if (WATCH.delegated) { toast('会议窗口接管中，回到应用内后再撤销链接'); return; }
      try {
        await watchApi('/api/rotate', { code: WATCH.code });
        WATCH._key = '';
        toast('旧邀请链接已撤销，再复制一次邀请拿新链接');
        watchChatLine('系统', '邀请链接已撤销，旧链接失效', false);
      } catch (e) { toast('撤销失败：' + e.message); }
    });
    const send = () => {
      const inp = $('watchMsg');
      const text = (inp.value || '').trim();
      if (!text || !WATCH.joined) return;
      watchSendRaw({ t: 'chat', text });
      watchChatLine(WATCH.identity, text, true);
      inp.value = '';
    };
    $('watchSend').addEventListener('click', send);
    $('watchMsg').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
    // 通话条（原型第 3 屏）：主界面底部常驻控制，不必开抽屉
    const barMic = $('watchBarMic');
    if (barMic) barMic.addEventListener('click', watchToggleMic);
    const barCam = $('watchBarCam');
    if (barCam) barCam.addEventListener('click', watchToggleCam);
    const barShare = $('watchBarShare');
    if (barShare) barShare.addEventListener('click', async () => {
      if (WATCH.delegated) return;                       // 会议窗口接管中，共享在窗口里操作
      if (WATCH.screenOn) { await watchStopShare(); return; }
      // 房主点共享 = 升级/进入共享模式，弹独立会议窗口（原型屏4）；非房主或无桥退回旧逻辑
      if (WATCH.isHost && nativeBridge) { await watchUpgradeToShare(); return; }
      watchShare('app');
    });
    const barLink = $('watchBarLink');
    if (barLink) barLink.addEventListener('click', watchCopyInvite);
    const barPanel = $('watchBarPanel');
    if (barPanel) barPanel.addEventListener('click', openWatchDrawer);
    const barMem = $('watchBarMembers');
    if (barMem) barMem.addEventListener('click', openWatchDrawer);
    const barLeave = $('watchBarLeave');
    if (barLeave) barLeave.addEventListener('click', () => $('watchLeave').click());
    // 用户拖音量时保持避让比例实时重算
    const volEl = $('vol');
    if (volEl) volEl.addEventListener('input', applyWatchDuck);
    // 背景音避让深度滑杆（原型音频体验规则：0%=关闭避让）
    const duckR = $('watchDuckPct');
    if (duckR) {
      duckR.value = String(duckPct);
      const dv = $('watchDuckPctV');
      if (dv) dv.textContent = duckPct + '%';
      duckR.addEventListener('input', () => {
        watchDuckSetPct(parseInt(duckR.value, 10));
        if (dv) dv.textContent = duckPct + '%';
      });
    }
    // 邀请链接：https://watch.wusi321.top/?watch=房间码&key=密钥 打开自动进房（免输入），
    // 对方不用装 App——失败（房间过期/撤销）回退到手动输入面板
    const u = new URLSearchParams(location.search);
    const m = u.get('watch');
    if (m && !WATCH.joined) {
      $('watchCode').value = m.toUpperCase();
      (async () => {
        try {
          const info = await watchApi('/api/join', {
            name: '访客', code: m.toUpperCase(), key: u.get('key') || '',
          });
          await watchConnect(info);
        } catch (e) {
          openWatchDrawer();
          $('watchHint').textContent = '链接进房失败：' + e.message;
        }
      })();
    }
  } catch (e) {
    nativeBridge && nativeBridge.postMessage({ action: 'jslog', msg: 'setupWatch: ' + e.message });
  }
}
setupWatch();

/* ---------- 本模块对外暴露的菜单命令 ---------- */
cmds.on('watch', openWatchDrawer);
