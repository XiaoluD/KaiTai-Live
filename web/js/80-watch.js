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
  /* 每次现取，不在加载时快照（2026-12-08 二次改动）。
   * 原来这里写 api: ENDPOINTS.watchApi —— 加载那一刻就把值钉死了，
   * 用户在设置面板里改完地址，本对象还握着旧值，保存了等于没保存。 */
  get api() { return ENDPOINTS.get('watchApi'); },
  joined: false, isHost: false, room: null,
  code: '', identity: '', micOn: false,
  mode: 'sync', sharing: false, remoteShare: false,
  shareTrack: null, shareTimer: null, shareSeq: 0,
  remoteAudioEls: new Map(),
};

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

/* 房主切台广播：订阅播放链路的 channel:changed 事实，而不是被播放器直接调用。
   这样 40-playback.js 不需要认识一起看，未加入房间时也没有空调用开销。 */
bus.on(EV.channelChanged, (ev) => {
  if (WATCH.joined && WATCH.isHost) {
    watchSendRaw({ t: 'switch', channel: ev.name, url: ev.url || '' });
  }
});
function watchFollowSwitch(name, url) {
  // 路线 3 的「房主统一拉源」：房主把当前线路 URL 一并广播，成员直接照拉——
  // 不需要成员本地清单里也有这个频道（新用户默认只有内置源时尤其重要）。
  if (url && /^https?:\/\//i.test(url)) {
    const ch = { name, url, group: '' };
    playChannel(ch, null, true);
    toast('跟随房主拉源：' + name);
    return;
  }
  const a = state.aggregated.find((x) => normName(x.name) === normName(name));
  if (!a || !a.items.length) { toast('没有找到房主在看的频道：' + name); return; }
  playChannel(a.items[0].ch, a.items[0].src, true);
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

function watchModeLabel(mode) {
  return mode === 'share' ? '共享画面（看房主播放器画面）' : '同步播放（各自拉源，房主切台跟随）';
}

function watchApplyMode(mode, fromRemote) {
  WATCH.mode = mode === 'share' ? 'share' : 'sync';
  document.querySelectorAll('.watch-mode').forEach((b) => {
    b.classList.toggle('on', b.dataset.mode === WATCH.mode);
  });
  $('watchModeSec').textContent = '观看模式：' + watchModeLabel(WATCH.mode);
  const sb = $('watchShare');
  if (sb) sb.hidden = !(WATCH.joined && WATCH.isHost && WATCH.mode === 'share');
  if (!fromRemote && WATCH.joined && WATCH.isHost) {
    watchSendRaw({ t: 'mode', mode: WATCH.mode });
  }
}

/* 共享画面显示：成员看到房主的播放器画面时，原生 mpv 层必须藏起来——
   它是 NSView，盖在 WKWebView 之上，不藏的话会把共享 <video> 整个压住。 */
function watchShowRemoteShare(on) {
  WATCH.remoteShare = on;
  const v = $('watchShareVideo');
  const tag = $('watchShareTag');
  if (!v || !tag) return;
  v.hidden = !on;
  tag.hidden = !on;
  try { mpvCall('overlay', { hidden: on ? true : mpvPaused }); } catch (e) {}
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
  $('watchLobby').hidden = on;
  $('watchRoom').hidden = !on;
  $('watchMic').textContent = '开麦克风';
  $('watchMic').classList.toggle('on', false);
  WATCH.micOn = false;
  const sb = $('watchShare');
  if (sb) {
    sb.hidden = !(on && WATCH.isHost && WATCH.mode === 'share');
    sb.textContent = '共享画面';
    sb.classList.remove('on');
  }
}

function watchReset(msg) {
  watchStopShare(true);
  for (const t of WATCH.remoteAudioEls.values()) t.remove();
  WATCH.remoteAudioEls.clear();
  try { WATCH.room && WATCH.room.disconnect(); } catch (e) {}
  WATCH.joined = false; WATCH.isHost = false; WATCH.room = null;
  WATCH.code = ''; WATCH.identity = ''; WATCH.micOn = false;
  watchShowRemoteShare(false);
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

async function watchConnect(info) {
  const room = new LivekitClient.Room({ adaptiveStream: false, dynacast: false });
  WATCH.room = room;

  // 远端音轨/视频轨：LiveKit 送来后必须 attach，否则「开麦了也没声」
  room.on('trackSubscribed', (track, publication, participant) => {
    watchAttachTrack(track, publication, participant);
  });
  room.on('trackUnsubscribed', (track) => watchDetachTrack(track));

  room.on('dataReceived', (payload, participant) => {
    let m = null;
    try { m = JSON.parse(new TextDecoder().decode(payload)); } catch (e) { return; }
    const who = participant ? participant.identity : '对方';
    if (m.t === 'chat') watchChatLine(who, m.text, false);
    else if (m.t === 'switch' && !WATCH.isHost) watchFollowSwitch(m.channel, m.url);
    else if (m.t === 'mode' && !WATCH.isHost) watchApplyMode(m.mode, true);
    else if (m.t === 'share' && !WATCH.isHost) watchShowRemoteShare(!!m.on);
    else if (m.t === 'now' && !WATCH.isHost) toast('房主正在看：' + m.channel);
    else if (m.t === 'bye' && !WATCH.isHost) {
      // 房主离开=房间失去意义（没人切台同步了），成员自动退出。
      watchReset('房主已离开，已自动退出房间');
    }
  });
  room.on('participantConnected', () => {
    watchRenderMembers();
    if (WATCH.isHost && state.current) {
      watchSendRaw({ t: 'now', channel: state.current.name });
      watchSendRaw({ t: 'mode', mode: WATCH.mode });
      watchSendRaw({ t: 'share', on: WATCH.sharing });
    }
  });
  room.on('participantDisconnected', () => watchRenderMembers());
  room.on('disconnected', (reason) => {
    if (WATCH.joined) watchReset('已断开连接' + (reason ? '（' + reason + '）' : ''));
  });
  await room.connect(info.wsUrl, info.token);
  WATCH.joined = true;
  WATCH.isHost = !!info.isHost;
  WATCH.code = info.code;
  WATCH.identity = room.localParticipant.identity;
  $('watchCodeBig').textContent = WATCH.code;
  $('watchChat').innerHTML = '';
  watchChatLine('系统', WATCH.isHost
    ? '房间已创建，把房间码发给朋友即可加入'
    : '已加入房间，会跟随房主切台', false);
  watchRenderMembers();
  watchSetRoomUI(true);
  watchApplyMode(WATCH.mode, false);
  toast(WATCH.isHost ? '房间已创建：' + WATCH.code : '已加入房间：' + WATCH.code);
}

function openWatchDrawer() {
  /* 未配端点就别打开一个「按了必然失败」的面板：直接说缺什么、去哪儿配。
     比让用户点完「创建房间」再吃一个网络错误清楚得多。
     文案由 ENDPOINTS.missingHint 统一给（含「设置 › 服务端点」的去处），这里不再拼。 */
  if (!WATCH.api) { toast(ENDPOINTS.missingHint('一起看服务地址')); return; }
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

async function watchToggleMic() {
  const room = WATCH.room;
  if (!room || !WATCH.joined) return;
  try {
    await room.localParticipant.setMicrophoneEnabled(!WATCH.micOn);
    WATCH.micOn = !WATCH.micOn;
    const b = $('watchMic');
    b.textContent = WATCH.micOn ? '关麦克风' : '开麦克风';
    b.classList.toggle('on', WATCH.micOn);
    toast(WATCH.micOn ? '麦克风已开（建议戴耳机防回声）' : '麦克风已关');
  } catch (e) {
    toast('麦克风开关失败：' + e.message);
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
    document.querySelectorAll('.watch-mode').forEach((b) => {
      b.addEventListener('click', () => {
        if (WATCH.joined && !WATCH.isHost) { toast('观看模式由房主决定'); return; }
        watchApplyMode(b.dataset.mode, false);
      });
    });
    $('watchShare').addEventListener('click', () => {
      if (WATCH.sharing) watchStopShare(false);
      else watchStartShare();
    });
    $('watchLeave').addEventListener('click', () => {
      if (WATCH.isHost) watchSendRaw({ t: 'bye' });   // 房主离开 → 通知全员自动退出
      watchReset('已离开房间');
    });
    $('watchCopy').addEventListener('click', () => {
      if (!WATCH.code) return;
      navigator.clipboard.writeText('【开台直播·一起看】房间码：' + WATCH.code
        + '。打开 App → 控制条「一起看」→ 输入房间码加入。');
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
  } catch (e) {
    nativeBridge && nativeBridge.postMessage({ action: 'jslog', msg: 'setupWatch: ' + e.message });
  }
}
setupWatch();

/* ---------- 本模块对外暴露的菜单命令 ---------- */
cmds.on('watch', openWatchDrawer);
