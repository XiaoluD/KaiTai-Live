'use strict';
/* ===== 顶栏控件矩形上报（仅 App 内）=====
   原生拖动条钉在顶栏整条（x≥80、高 52px），不知道网页哪里有按钮——
   不上报的话顶栏按钮（预约/录制/设置/一起看等）的点击全被拖动条吃掉。
   这里把 header 内可交互元素的矩形推给原生，DragStripView.hitTest 命中即穿透，
   空白处才拖窗口。坐标系：AppKit 左下原点，y = innerHeight - cssY - cssH */
function sendHeaderControls() {
  if (!nativeBridge || !nativeBridge.postMessage) return;
  const H = window.innerHeight;
  const rects = [];
  document.querySelectorAll('header button, header input, header select, header [role="button"], header .volwrap')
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

/* ===== 一起看（LiveKit 房间：房主切台全员跟随 + 文字聊天 + 语音连麦） =====
   服务端只签 token（watch-svc @101.132.78.110:7882），聊天/切台同步全走
   LiveKit DataChannel（零自建 WS），语音走 getUserMedia（App 内 127.0.0.1
   是 secure context，直接可用）。SDK 已本地化 web/vendor/livekit-client.umd.js */
const WATCH = {
  // 公网托管版（https://watch.wusi321.top）走同源 nginx 反代 /api → watch-svc，
  // 避开 https 页面调 http 接口的 mixed content；App/本地环境仍直连 ECS http 接口
  api: location.protocol === 'https:' ? '' : 'http://101.132.78.110:7882',
  joined: false, isHost: false, room: null,
  code: '', identity: '', micOn: false,
  camOn: false, screenOn: false,
  tiles: {},           // trackSid → 视频小窗元素（本端+远端统一管）
  screenTrack: null,   // 当前共享的本地视频轨（停止时用）
  shareEl: null,       // 「本应用」共享时的隐藏播放元素
  shareKind: '',       // app | win | desk
  followName: '', followUrl: '', autoFollow: true,   // 成员侧：房主在看什么 + 是否自动跟上
};

async function watchApi(path, body) {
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

/* 房主切台广播：playChannel 挂钩（跟随者收到后按名字找到频道播放）。
   带 url 是为了让成员优先用「房主同款线路」——同名频道聚合了多条线路，
   成员本地第一条线路可能已失效（地域/运营商差异），对齐房主线可播率最高 */
function watchBroadcastSwitch(name) {
  if (WATCH.joined && WATCH.isHost) {
    watchSendRaw({ t: 'switch', channel: name, url: state.current ? state.current.url : '' });
  }
}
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
  const cands = watchCandidates(name);
  if (!cands.length) { toast('没有找到房主在看的频道：' + name); return; }
  const sameAsBefore = WATCH.followName && normName(WATCH.followName) === normName(name);
  const already = state.current && normName(state.current.name) === normName(name);
  watchSetFollow(name, url);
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

function watchSetRoomUI(on) {
  $('watchLobby').hidden = on;
  $('watchRoom').hidden = !on;
  $('watchMic').textContent = '开麦克风';
  $('watchMic').classList.toggle('on', false);
  WATCH.micOn = false;
  const camBtn = $('watchCam');
  if (camBtn) { camBtn.textContent = '开摄像头'; camBtn.classList.toggle('on', false); }
  WATCH.camOn = false; WATCH.screenOn = false;
  WATCH.screenTrack = null; WATCH.shareEl = null; WATCH.shareKind = '';
  watchUpdateShareButtons();
  watchClearTiles();
  if (!on) watchRenderFollow();   // 回大厅态：跟随区收起
}

/* 视频小窗：本端/远端摄像头与屏幕共享统一渲染。屏幕共享用 contain 保证完整画面 */
function watchAddTile(track, participant, isLocal) {
  const stage = $('watchStage');
  if (!stage || WATCH.tiles[track.sid]) return;
  const isScreen = track.source === 'screen_share';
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
  stage.appendChild(tile);
  stage.hidden = false;
  WATCH.tiles[track.sid] = tile;
}
function watchRemoveTile(trackSid) {
  const tile = WATCH.tiles[trackSid];
  if (tile) { tile.remove(); delete WATCH.tiles[trackSid]; }
  const stage = $('watchStage');
  if (stage && !Object.keys(WATCH.tiles).length) stage.hidden = true;
}
function watchClearTiles() {
  Object.keys(WATCH.tiles).forEach(watchRemoveTile);
}

function watchReset(msg) {
  try { WATCH.room && WATCH.room.disconnect(); } catch (e) {}
  watchStopShare().catch(() => {});   // 离房时停掉共享采集
  watchStopMicTest(); watchStopCamTest();
  WATCH.joined = false; WATCH.isHost = false; WATCH.room = null;
  WATCH.code = ''; WATCH.identity = ''; WATCH.micOn = false;
  WATCH.followName = ''; WATCH.followUrl = '';   // 离开房间即脱离跟随
  watchSetRoomUI(false);
  if (msg) toast(msg);
}

async function watchConnect(info) {
  const room = new LivekitClient.Room({ adaptiveStream: false, dynacast: false });
  WATCH.room = room;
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
    else if (m.t === 'bye' && !WATCH.isHost) {
      // 房主离开=房间失去意义（没人切台同步了），成员自动退出。
      // LiveKit 的 disconnected 只在自己连接断时触发，远端离开不会——必须自己广播
      watchReset('房主已离开，已自动退出房间');
    }
  });
  room.on('participantConnected', () => {
    watchRenderMembers();
    // 新成员进房：房主把「在看什么 + 哪条线路」发过去，成员端按自动跟随开关决定直接播还是仅提示
    if (WATCH.isHost && state.current) {
      watchSendRaw({ t: 'now', channel: state.current.name, url: state.current.url });
    }
  });
  room.on('participantDisconnected', () => watchRenderMembers());
  room.on('disconnected', (reason) => {
    if (WATCH.joined) watchReset('已断开连接' + (reason ? '（' + reason + '）' : ''));
  });
  // 信令地址按环境分流：App/本地用服务器下发的 ws:// 直连（不绕 nginx），
  // https 网页版强制走 wss 反代（mixed content 不允许 http/ws 混合）
  let wsUrl = info.wsUrl;
  if (location.protocol === 'https:' && wsUrl.indexOf('ws://') === 0) {
    wsUrl = wsUrl.replace(/^ws:\/\/[^/]+/, 'wss://watch.wusi321.top/lk');
  }
  await room.connect(wsUrl, info.token);
  // 音频播放状态监听：浏览器/WKWebView 可能拦截远端音轨的自动播放（有声 autoplay），
  // 表现为「mic 都开着但听不到对方」。被拦截时给可操作提示，点击面板任意处即恢复。
  room.on('audioPlaybackStatusChanged', () => {
    if (!room.canPlaybackAudio) {
      toast('对方的声音被浏览器拦截了，点一下本面板任意处即可恢复');
      $('watchScrim').addEventListener('click', watchResumeAudio, { once: true });
    }
  });
  // 远端音轨挂载：LiveKit SDK 订阅成功后不会自动挂 <audio> 元素，attachedElements
  // 为空意味着完全没有声音输出（这是「权限有但没声音」的根因）。必须显式 attach()；
  // attach 内部会 play()，若被 autoplay 策略拦截则触发上面的 audioPlaybackStatusChanged 兜底。
  room.on('trackSubscribed', (track, pub, participant) => {
    if (track.kind === 'audio') track.attach();
    else {
      watchAddTile(track, participant, false);   // 远端摄像头/屏幕共享 → 小窗
      // 收到屏幕共享时自动打开面板：画面在小窗里，抽屉若收着用户会误以为共享没成功
      if (track.source === 'screen_share') {
        toast(((participant && participant.identity) || '对方') + ' 正在共享屏幕');
        if ($('watchScrim').hidden) openWatchDrawer();
      }
    }
  });
  room.on('trackUnsubscribed', (track) => {
    if (track.kind !== 'audio') watchRemoveTile(track.sid);
  });
  // 本端摄像头/屏幕共享也进小窗（静音预览），方便确认自己画面正常
  room.on('localTrackPublished', (pub, participant) => {
    if (pub.track && pub.track.kind !== 'audio') watchAddTile(pub.track, participant, true);
  });
  room.on('localTrackUnpublished', (pub) => {
    if (pub.track && pub.track.kind !== 'audio') watchRemoveTile(pub.track.sid);
  });
  WATCH.joined = true;
  WATCH.isHost = !!info.isHost;
  // 成员进房握手：主动 hello，房主应答 now（当前频道+线路）——解决盲推时
  // DataChannel 未建好导致进房提示/自动开播偶发丢失的问题
  if (!WATCH.isHost) watchSendRaw({ t: 'hello' });
  WATCH.code = info.code;
  WATCH.identity = room.localParticipant.identity;
  $('watchCodeBig').textContent = WATCH.code;
  $('watchChat').innerHTML = '';
  watchChatLine('系统', WATCH.isHost
    ? '房间已创建，把房间码发给朋友即可加入'
    : '已加入房间，会跟随房主切台', false);
  watchRenderMembers();
  watchSetRoomUI(true);
  toast(WATCH.isHost ? '房间已创建：' + WATCH.code : '已加入房间：' + WATCH.code);
}

function openWatchDrawer() {
  try {
    $('watchScrim').hidden = false;
    mpvCall('overlay', { hidden: true });   // 收 mpv 画面层，否则盖住抽屉（与其他抽屉同款处理）
    if (!WATCH.joined) watchSetRoomUI(false);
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
    if (path === '/join') {
      const code = ($('watchCode').value || '').trim().toUpperCase();
      if (!code) throw new Error('请输入房间码');
      body.code = code;
    }
    const info = await watchApi('/api' + path, body);
    await watchConnect(info);
    closeDrawer('watchScrim');   // 连上就收抽屉，专心看片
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
    b.textContent = WATCH.micOn ? '关麦克风' : '开麦克风';
    b.classList.toggle('on', WATCH.micOn);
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
    b.textContent = WATCH.camOn ? '关摄像头' : '开摄像头';
    b.classList.toggle('on', WATCH.camOn);
    toast(WATCH.camOn ? '摄像头已开' : '摄像头已关');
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
    if (!b) continue;
    const active = WATCH.screenOn && WATCH.shareKind === kind;
    b.textContent = active ? '停止共享' : label;
    b.classList.toggle('on', active);
    b.disabled = WATCH.screenOn && !active;
  }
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

function setupWatch() {
  try {
    $('watchBtn').addEventListener('click', openWatchDrawer);
    $('watchClose').addEventListener('click', () => closeDrawer('watchScrim'));
    $('watchCreate').addEventListener('click', () => watchCreateOrJoin('/create'));
    $('watchJoin').addEventListener('click', () => watchCreateOrJoin('/join'));
    $('watchCode').addEventListener('keydown', (e) => { if (e.key === 'Enter') watchCreateOrJoin('/join'); });
    $('watchMic').addEventListener('click', watchToggleMic);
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
      if (WATCH.isHost) watchSendRaw({ t: 'bye' });   // 房主离开 → 通知全员自动退出
      watchReset('已离开房间');
    });
    $('watchCopy').addEventListener('click', () => {
      if (!WATCH.code) return;
      // 邀请里带网页链接：对方无需装 App，浏览器（含 iPad/手机）打开输密码即可进房
      navigator.clipboard.writeText('【开台直播·一起看】房间码：' + WATCH.code
        + '\n网页直达：https://watch.wusi321.top/?watch=' + WATCH.code
        + '\n（打开后输入访问密码进入；或用 App「一起看」输入房间码）');
      toast('邀请已复制');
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
    // 邀请链接：https://watch.wusi321.top/?watch=房间码 打开即预填并展开面板，
    // 对方不用装 App——网页版输房间码即可进房看共享/连麦（iPad/移动端同理）
    const m = new URLSearchParams(location.search).get('watch');
    if (m && !WATCH.joined) {
      $('watchCode').value = m.toUpperCase();
      openWatchDrawer();
    }
  } catch (e) {
    nativeBridge && nativeBridge.postMessage({ action: 'jslog', msg: 'setupWatch: ' + e.message });
  }
}
setupWatch();
