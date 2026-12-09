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
  const agg = state.aggregated.find((a) => a.items.some((it) => it.ch.url === ch.url));
  const cat = agg ? agg.cat : (ch.group || '');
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

function enterFsMode() {
  document.body.classList.add('fs-mode');
  fsWake();
  pbWake();
  if (mpvOn) {
    mpvCall('fullscreen');   // 系统全屏 + UI 隐藏后 #screen 铺满窗口 → 画面真全屏
  } else if (IS_IOS && $('video').webkitEnterFullscreen) {
    // iOS Safari/PWA 只支持 video 元素的原生全屏（自带旋转与系统控制条）
    $('video').webkitEnterFullscreen();
    document.body.classList.remove('fs-mode', 'fs-idle');
  } else {
    $('screen').requestFullscreen?.().catch(() => {});
  }
}

function exitFsMode() {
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

  document.addEventListener('mousemove', () => { if (isFsMode()) fsWake(); pbWake(); });

  // 首帧渲染完成 → 控制条开始 2.6s 淡出倒计时（起播即计时，不等第一次鼠标动；
  // 事件由 10-mpv-pip 只报事实，这里订阅——分层约束禁止 10 反向调本文件的函数）
  bus.on(EV.firstFrame, pbWake);

  document.addEventListener('keydown', (e) => {
    if (normKey(e) !== 'Escape') return;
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
    const send = (on) => nativeBridge.postMessage({ action: 'editing', on: on }).catch(() => {});
    const isEditable = (el) => !!(el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable));
    document.addEventListener('focusin', (e) => { if (isEditable(e.target)) send(true); });
    document.addEventListener('focusout', (e) => { if (isEditable(e.target)) send(false); });
  })();

  window.__kaitaiKey = function (key) {
    key = String(key || '');
    if (key === 'Escape') {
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

  // 点画面 = 暂停/播放；控制条/角标/状态浮层的点击不算画面点击（防冒泡误触）。
  // 双击 = 全屏：两次单击各自 toggle 暂停（净效果为零）+ dblclick 切全屏，
  // 这是 YouTube/IINA 同款的无歧义解法，不需要引入点击延迟。
  const screenClickTarget = (e) => e.target.closest && e.target.closest('.playbar, #screenChip, .overlay');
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
