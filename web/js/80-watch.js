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
  playChannel(it.ch, it.src);
  watchRenderFollow();
  toast('已跟上房主：' + WATCH.followName);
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
  if (!on) watchRenderFollow();   // 回大厅态：跟随区收起
}

function watchReset(msg) {
  try { WATCH.room && WATCH.room.disconnect(); } catch (e) {}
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
  await room.connect(info.wsUrl, info.token);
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
  room.on('trackSubscribed', (track) => {
    if (track.kind === 'audio') track.attach();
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

async function watchToggleMic() {
  const room = WATCH.room;
  if (!room || !WATCH.joined) return;
  try {
    await room.localParticipant.setMicrophoneEnabled(!WATCH.micOn);
    watchResumeAudio();   // 开/关麦是用户手势，顺手恢复可能被拦截的远端声音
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
