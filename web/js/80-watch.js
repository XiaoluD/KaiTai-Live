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
  api: 'http://101.132.78.110:7882',
  joined: false, isHost: false, room: null,
  code: '', identity: '', micOn: false,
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

/* 房主切台广播：playChannel 挂钩（跟随者收到后按名字找到频道播放） */
function watchBroadcastSwitch(name) {
  if (WATCH.joined && WATCH.isHost) watchSendRaw({ t: 'switch', channel: name });
}
function watchFollowSwitch(name) {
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

function watchSetRoomUI(on) {
  $('watchLobby').hidden = on;
  $('watchRoom').hidden = !on;
  $('watchMic').textContent = '开麦克风';
  $('watchMic').classList.toggle('on', false);
  WATCH.micOn = false;
}

function watchReset(msg) {
  try { WATCH.room && WATCH.room.disconnect(); } catch (e) {}
  WATCH.joined = false; WATCH.isHost = false; WATCH.room = null;
  WATCH.code = ''; WATCH.identity = ''; WATCH.micOn = false;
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
    else if (m.t === 'switch' && !WATCH.isHost) watchFollowSwitch(m.channel);
    else if (m.t === 'now' && !WATCH.isHost) toast('房主正在看：' + m.channel);
    else if (m.t === 'bye' && !WATCH.isHost) {
      // 房主离开=房间失去意义（没人切台同步了），成员自动退出。
      // LiveKit 的 disconnected 只在自己连接断时触发，远端离开不会——必须自己广播
      watchReset('房主已离开，已自动退出房间');
    }
  });
  room.on('participantConnected', () => {
    watchRenderMembers();
    if (WATCH.isHost && state.current) watchSendRaw({ t: 'now', channel: state.current.name });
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
