'use strict';
/* ---------- 录制任务（仅内嵌版；观看与录制分离，2026-12-02） ----------
 * 原生侧 RecordingManager：每路任务 = 独立 headless mpv + stream-record 字节级
 * 流拷贝（零转码），并发上限 5、磁盘余量 10GB 闸；mp4 录完走 AVFoundation 无损
 * 转封装。网页侧职责：入口按钮/徽标、任务抽屉、EPG「每天」循环规则（存
 * localStorage，60s tick 到点派发 rec-create；规则在网页层，重启 App 也不丢）。 */

const REC_SUPPORT = !!(nativeBridge && window.__recSupport);
const REC_FORMAT_KEY = STORE_KEYS.recFormat;
const REC_RULES_KEY = STORE_KEYS.recRules;
/* 一次性迁移（v1.4.5，2026-12-01）：旧版 dispatch 先设 lastDay 后创建任务，创建失败
   规则当天永久卡死。把 lastDay=今天的规则解冻一次，交给新版「成功才记 lastDay」重试。 */
try {
  if (!store.str(STORE_KEYS.lastdayMig)) {
    const _migRules = loadRecRules();
    const _today = new Date().toISOString().slice(0, 10);
    let _migChanged = false;
    for (const r of _migRules) {
      if (r.lastDay === _today) { r.lastDay = ''; _migChanged = true; }
    }
    if (_migChanged) saveRecRules(_migRules);
    store.set(STORE_KEYS.lastdayMig, '1');
  }
} catch (e) { /* 迁移失败不阻塞 */ }
const REC_COMPRESS_KEY = STORE_KEYS.recCompress;

function recCompress() {
  return store.bool(REC_COMPRESS_KEY);
}

/* JS 错误回传原生 NSLog（2026-12-01）：WKWebView 里 JS 静默挂掉已坑过多次
 * （设置面板打不开、快捷键失灵都是），界面无反应时统一日志是唯一线索 */
window.addEventListener('error', (e) => {
  try {
    nativeBridge && nativeBridge.postMessage({
      action: 'jslog',
      msg: (e.message || 'error') + ' @ ' + (e.filename || '').split('/').pop() + ':' + e.lineno,
    });
  } catch (err) { /* 忽略 */ }
});
window.addEventListener('unhandledrejection', (e) => {
  try {
    nativeBridge && nativeBridge.postMessage({
      action: 'jslog',
      msg: 'unhandled rejection: ' + String((e.reason && (e.reason.message || e.reason)) || e.reason),
    });
  } catch (err) { /* 忽略 */ }
});

let recBadgeTimer = null;
let recRuleTimer = null;
let ruleEpgRenderer = null;   // setupRecording 里赋值，openRecDrawer 触发节目预览渲染

function recFormat() {
  return store.str(REC_FORMAT_KEY) === 'ts' ? 'ts' : 'mp4';
}

/* 桥调用统一包装：原生 reply(nil, err) 会让 Promise reject（WKWebView 语义），
 * 这里不吞掉——包成 {__error} 让调用方能拿到错误文案（如「并发已满」「磁盘空间不足」） */
async function recCall(action, extra) {
  if (!nativeBridge) return null;
  try {
    return await nativeBridge.postMessage(Object.assign({ action }, extra || {}));
  } catch (e) {
    return { __error: (e && e.message) || String(e) };
  }
}

async function recListTasks() {
  const r = await recCall('rec-list');
  return (r && r.tasks) || [];
}

/* 返回 [id, err]：err 为 null 即成功。startAt/stopAfter 毫秒（stopAfter=录多久）。 */
async function recCreate(url, channel, title, startAt, stopAfter) {
  if (!REC_SUPPORT) return [null, '录制仅 App 内可用'];
  if (!url) return [null, '该频道地址不支持录制'];
  const r = await recCall('rec-create', {
    url, channel, title: title || channel,
    format: recFormat(),
    startAt: startAt || Date.now(),
    stopAfter: stopAfter || 0,
    compress: recFormat() === 'mp4' && recCompress(),
  });
  if (!r) return [null, '原生桥无响应'];
  if (r.__error) return [null, r.__error];
  updateRecBadge();
  return [r.id, null];
}

/* ---------- EPG 定时规则 ----------
 * 规则按「频道 + HH:MM + 标题」对齐：到点前先查 EPG 拿到当天的实际起止
 * （节目表每天会漂几分钟），再按 ±2 分钟缓冲派发一次性任务。
 * days: 'once'（仅一次，默认；录完自动清除）/ 'all'（每天）/ 'weekday'（周一~五）/
 * 'weekend'（周六日），规则列表里点击天数徽标循环切换。 */

function loadRecRules() {
  return store.json(REC_RULES_KEY, []);
}
function saveRecRules(rules) {
  store.setJson(REC_RULES_KEY, rules);
}
function recAddRule(rule) {
  const rules = loadRecRules();
  if (!rule.days) rule.days = 'once';   // 默认仅一次：录完自动清除，要重复得手动切「每天」
  const k = rule.channel + '|' + rule.timeHM + '|' + rule.title;
  if (rules.some((r) => r.channel + '|' + r.timeHM + '|' + r.title === k)) return;
  rules.push(Object.assign({ id: 'r' + Date.now() + Math.random().toString(36).slice(2, 6) }, rule));
  saveRecRules(rules);
}
const REC_DAYS_LABEL = { once: '仅一次', all: '每天', weekday: '仅工作日', weekend: '仅周末' };
function ruleDayMatch(days, date) {
  const dow = date.getDay();
  if (days === 'weekday') return dow >= 1 && dow <= 5;
  if (days === 'weekend') return dow === 0 || dow === 6;
  return true;   // once / all：不限星期（once 的一次性由 done 标记保证）
}

async function recRuleTick() {
  const rules = loadRecRules();
  const tickLog = (m) => { try { recCall('jslog', { msg: '[tick] ' + m }); } catch (e) {} };
  tickLog('rules=' + rules.length);
  if (!rules.length) return;
  let epg;
  try { epg = await loadEpg(); } catch (e) { tickLog('epg_error=' + e.message); return; }
  const now = new Date();
  const nowTs = now.getTime();
  const today = now.toISOString().slice(0, 10);
  let dirty = false;
  for (const rule of rules) {
    // 仅一次：已触发（done）的规则，错过补录窗口（6 小时）过后自动清除——
    // 任务本身已在任务列表里，规则留着只会误导
    if (rule.days === 'once' && rule.done) {
      const stale = !rule.missedStart || (nowTs - rule.missedStart > 6 * 3600 * 1000);
      if (stale) { rules.splice(rules.indexOf(rule), 1); dirty = true; }
      tickLog('skip done ' + (rule.title || '').slice(0, 14));
      continue;
    }
    if (rule.lastDay === today) { tickLog('skip lastDay ' + (rule.title || '').slice(0, 14)); continue; }
    // 天数模式不匹配今天（仅工作日/仅周末）→ 整天跳过
    if (!ruleDayMatch(rule.days, now)) continue;
    // 时间窗：今天该节目开播前后 40 分钟内找匹配（节目表漂移兜底）
    const [h, m] = String(rule.timeHM || '').split(':').map(Number);
    if (!(h >= 0 && m >= 0)) continue;
    const noon = new Date(); noon.setHours(h, m, 0, 0);
    const target = noon.getTime();
    const missed = nowTs - target;   // 正数=已过开播时间
    if (missed > 40 * 60000) {
      // 已过窗：标记 lastDay 防止每天重复提醒；近 6 小时内的错过提供补录
      rule.lastDay = today;
      if (rule.days === 'once') rule.done = true;   // 仅一次：错过也视为已消费，补录窗口过后自动清除
      if (missed < 6 * 3600 * 1000 && !rule.missedNotified) {
        rule.missedNotified = true;
        dirty = true;
        notifyMissedRule(rule, target);
      }
      continue;
    }
    if (Math.abs(target - nowTs) > 40 * 60000) continue;
    const key = epgKey(rule.tvgId, rule.channel);
    const list = epg.map.get(key) || epg.map.get(normName(rule.channel)) || [];
    tickLog('probe ' + rule.channel + ' ' + rule.timeHM + ' key=' + key + ' listLen=' + list.length +
      ' lastDay=' + (rule.lastDay || '-') + ' days=' + (rule.days || '-'));
    // 存量规则自愈：v1.4.4 前手动添加的规则 url 为空（聚合条目无 .url），按频道名补线路地址
    if (!rule.url) {
      const a = state.aggregated.find((x) => normName(x.name) === normName(rule.channel));
      const u = a ? chanPlayUrl(a) : '';
      if (u) { rule.url = u; dirty = true; tickLog('url_heal ' + rule.channel + ' -> ' + u.slice(0, 40)); }
    }
    // 规则里存的若是本机 ysp 中继地址，校正到当前 origin（中继端口万一变化时自动跟随）
    if (rule.url && window.__yspRelay) {
      const m = /^https?:\/\/127\.0\.0\.1:\d+(\/ysp\/[a-z0-9]+\.m3u8)$/.exec(rule.url);
      if (m && location.origin + m[1] !== rule.url) {
        rule.url = location.origin + m[1];
        dirty = true;
        tickLog('url_rebind ' + rule.channel + ' -> ' + rule.url);
      }
    }
    // 节目匹配：优先按基础标题（去掉「（22:23 CCTV6电影）」这类后缀，v1.3.3 起规则标题
    // 都带时间频道后缀，拿整段去 includes 必然失败 → 规则永远排不上任务，2026-12-01 实锤）；
    // 标题匹配不到时退回纯时间匹配（±25 分钟窗口本身已收紧）
    const baseTitle = (rule.title || '').split('（')[0].trim();
    const hit = list.find((p) => Math.abs(p.start - target) < 25 * 60000 &&
      baseTitle && (p.title || '').includes(baseTitle)) ||
      list.find((p) => Math.abs(p.start - target) < 25 * 60000) || null;
    tickLog('hit=' + (hit ? (hit.title + ' ' + hm(hit.start) + '-' + hm(hit.stop)) : 'none'));
    if (!hit) continue;
    // 节目已播完：标记今天已处理，不再重试
    if (hit.stop <= nowTs) { rule.lastDay = today; dirty = true; continue; }
    rule.missedNotified = false;
    dirty = true;
    // 已开播且还在播：直接录制剩余部分（与添加时「时间已过直接录」行为一致）
    if (hit.start <= nowTs) {
      const remainSec = (hit.stop - nowTs) / 1000 + 240;
      const [, err] = await recCreate(rule.url || '',
        rule.channel, rule.title, Date.now(), remainSec);
      tickLog('dispatch_imm err=' + (err || 'ok') + ' url=' + (rule.url || '').slice(0, 24) +
        ' remainMin=' + Math.round(remainSec / 60000));
      // lastDay 只在创建成功后记录（旧版先记后创建，失败即当天永久卡死——2026-12-01 实锤修复）
      if (!err) {
        rule.lastDay = today;
        if (rule.days === 'once') rule.done = true;
        toast('节目已开播，直接录制剩余 ' + Math.max(1, Math.round((hit.stop - nowTs) / 60000)) + ' 分钟：' + rule.title);
      }
      continue;
    }
    // 未来节目：正常排队（提前 2 分钟起录 + 结束后 4 分钟缓冲）
    const [, err] = await recCreate(rule.url || '',
      rule.channel, rule.title, hit.start - 120000, (hit.stop - hit.start) / 1000 + 240);
    tickLog('dispatch err=' + (err || 'ok'));
    if (!err) {
      rule.lastDay = today;
      if (rule.days === 'once') rule.done = true;   // 仅一次：成功排队即消费
      toast('定时录制已排队：' + rule.title);
    }
  }
  if (dirty) {
    saveRecRules(rules);
    // 仅一次规则被消费/清除、或任务派发后，抽屉开着就同步刷新列表
    if (!$('recScrim').hidden) refreshRecDrawer();
  }
}

/* 错过的定时录制提示：任务列表的定时条目上会出现「回看补录」按钮（仅源支持回看时） */
function notifyMissedRule(rule, targetTs) {
  // 补录可行性：同名频道支持回看（catchup）才能录过去的时间段
  const ch = state.aggregated.find((a) => normName(a.name) === normName(rule.channel));
  const canCatchup = ch ? channelSupportsCatchup(ch) : false;
  toast('错过的定时录制：' + (rule.title || rule.channel) + ' ' + (rule.timeHM || '') +
    (canCatchup ? '，可到任务列表补录' : '（该源不支持回看，无法补录）'));
  if (canCatchup) {
    rule.canCatchup = true;
    rule.missedStart = targetTs - 120000;
  }
}

/* 补录：用该频道的回看地址录过去的时间段（时长按规则 durMin）；入口在任务列表的定时条目上 */
async function recCatchupMissed(ruleId) {
  const rules = loadRecRules();
  const rule = rules.find((x) => x.id === ruleId);
  if (!rule) return;
  const ch = state.aggregated.find((a) => normName(a.name) === normName(rule.channel));
  if (!ch || !channelSupportsCatchup(ch)) { toast('该源不支持回看，无法补录'); return; }
  const start = rule.missedStart || Date.now() - 30 * 60000;
  const stop = start + (rule.durMin ? rule.durMin * 60000 : 30 * 60000);
  const url = catchupUrl(ch, start, stop);
  const [, err] = await recCreate(url, rule.channel,
    '补录 ' + (rule.title || rule.channel), Date.now(), (stop - Date.now()) / 1000);
  toast(err ? '补录失败：' + err : '补录已开始：' + (rule.title || rule.channel));
  updateRecBadge();
  refreshRecDrawer();
}

function esc(s) { return escapeHtml(String(s == null ? '' : s)); }

function recStatusText(t) {
  if (t.status === 'recording') return '<span class="rec-dot"></span>录制中';
  if (t.status === 'scheduled') return '定时待录';
  if (t.status === 'queued') return '等待开始';
  if (t.status === 'remuxing') return '转封装中…';
  if (t.status === 'done') return '已完成';
  if (t.status === 'failed') return '<span class="rec-err">失败</span>';
  return esc(t.status || '—');
}

/* 定时规则 → 任务列表伪条目：下次触发时间（已过或星期模式不符则往后找，最多 7 天） */
function nextRuleFire(r) {
  const [h, m] = String(r.timeHM || '00:00').split(':').map(Number);
  const d = new Date();
  d.setHours(h || 0, m || 0, 0, 0);
  for (let i = 0; i < 8 && (d.getTime() <= Date.now() || !ruleDayMatch(r.days, d)); i++) {
    d.setDate(d.getDate() + 1);
    d.setHours(h || 0, m || 0, 0, 0);
  }
  return d.getTime();
}
function rulePseudoTasks(rules, tasks) {
  // 与已排队任务去重：同频道同标题且开播时间接近（±10 分钟）就不再重复显示；
  // 已消费（done）的规则只在 6 小时补录窗口内保留展示（错过的可回看补录）
  const now = Date.now();
  return (rules || []).filter((r) =>
    (!r.done || (r.canCatchup && r.missedStart && now - r.missedStart < 6 * 3600 * 1000)) &&
    !(tasks || []).some((t) => t.status === 'queued' && t.channel === r.channel && t.title === r.title &&
      Math.abs((t.startAt || 0) - nextRuleFire(r)) < 10 * 60000)
  ).map((r) => ({
    id: 'rule:' + r.id, rid: r.id, status: 'scheduled',
    channel: r.channel, title: r.title, days: r.days, timeHM: r.timeHM,
    durMin: r.durMin, startAt: nextRuleFire(r),
    canCatchup: !!r.canCatchup, missedStart: r.missedStart || 0,
  }));
}

const fmtSize = (n) => !n ? '' : (n >= 1 << 30 ? (n / (1 << 30)).toFixed(2) + ' GB' : (n / (1 << 20)).toFixed(1) + ' MB');

function recItemHtml(t) {
  const live = t.status === 'recording';
  const q = t.status === 'queued';
  const done = t.status === 'done';
  const when = t.startAt ? hm(t.startAt) + ' 起' : '';
  const dur = t.stopAfter ? ' · 录 ' + Math.round(t.stopAfter / 60000) + ' 分钟' : '';
  const size = t.size ? ' · ' + fmtSize(t.size) : '';
  const file = done && t.file
    ? '<div class="rec-file" title="' + esc(t.file) + '">' + esc(t.file.split('/').pop()) + '</div>' : '';
  const err = t.error ? '<div class="rec-file rec-err">' + esc(t.error) + '</div>' : '';
  const acts = live
    ? '<button class="rec-act stop" data-op="stop" data-id="' + esc(t.id) + '">停止</button>'
    : (q ? '<button class="rec-act" data-op="cancel" data-id="' + esc(t.id) + '">取消</button>' : '');
  const acts2 = done || t.status === 'failed'
    ? '<button class="rec-act" data-op="reveal" data-id="' + esc(t.id) + '">Finder</button>' +
      '<button class="rec-act" data-op="remove" data-id="' + esc(t.id) + '">删除</button>'
    : '';
  return '<div class="rec-item' + (live ? ' live' : '') + '">' +
    '<div class="rec-top"><span class="rec-title">' + esc(t.title || t.channel) + '</span>' +
    '<span class="rec-state">' + recStatusText(t) + '</span></div>' +
    '<div class="rec-meta">' + esc(t.channel) + ' · ' + esc(t.format || 'mp4') +
    ' · ' + when + dur + size + '</div>' + file + err +
    ((acts || acts2) ? '<div class="rec-acts">' + acts + acts2 + '</div>' : '') +
    '</div>';
}

let editingRuleId = '';   // 任务列表里正在展开编辑的规则 id（''=无）

function recSchedHtml(t) {
  const days = REC_DAYS_LABEL[t.days] || '定时';
  const today = new Date(t.startAt).toDateString() === new Date().toDateString();
  const editing = editingRuleId === t.rid;
  const editForm = editing ? (
    '<div class="rec-edit">' +
    '<select class="src-input re-days">' +
    ['once', 'all', 'weekday', 'weekend'].map((d) =>
      '<option value="' + d + '"' + (t.days === d ? ' selected' : '') + '>' + REC_DAYS_LABEL[d] + '</option>').join('') +
    '</select>' +
    '<input type="time" class="src-input re-time" value="' + esc(t.timeHM || '') + '">' +
    '<input type="number" class="src-input re-dur" min="5" max="600" value="' + Math.round(t.durMin || 30) + '" title="录制时长（分钟）">' +
    '<span class="rec-rule-unit">分钟</span>' +
    '<button class="rec-act stop" data-op="rsave" data-id="' + esc(t.rid) + '">保存</button>' +
    '<button class="rec-act" data-op="rcancel" data-id="' + esc(t.rid) + '">取消</button>' +
    '</div>'
  ) : '';
  const missed = t.canCatchup && t.missedStart;
  return '<div class="rec-item sched">' +
    '<div class="rec-top"><span class="rec-title">' + esc(t.title || t.channel) + '</span>' +
    '<span class="rec-state">' + days + ' ' + esc(t.timeHM || '') + '</span></div>' +
    '<div class="rec-meta">' + esc(t.channel) + ' · 下次 ' + (today ? '今天 ' : '明天 ') +
    hm(t.startAt) + ' 起录 · 录 ' + Math.round(t.durMin || 30) + ' 分钟</div>' +
    (missed ? '<div class="rec-meta rec-err">错过 ' + hm(t.missedStart + 120000) + ' 的录制</div>' : '') +
    '<div class="rec-acts">' +
    '<button class="rec-act" data-op="redit" data-id="' + esc(t.rid) + '">编辑</button>' +
    '<button class="rec-act stop" data-op="rdel" data-id="' + esc(t.rid) + '">删除规则</button>' +
    (missed ? '<button class="rec-act stop" data-op="rcatchup" data-id="' + esc(t.rid) + '">回看补录</button>' : '') +
    '</div>' + editForm + '</div>';
}

async function saveRuleEdit(id, itemEl) {
  const rules = loadRecRules();
  const r = rules.find((x) => x.id === id);
  if (!r || !itemEl) return;
  const days = itemEl.querySelector('.re-days').value;
  const timeHM = itemEl.querySelector('.re-time').value;
  const durMin = Math.max(5, +itemEl.querySelector('.re-dur').value || 30);
  if (!timeHM) { toast('开播时间不能为空'); return; }
  // 标题里的旧时间同步替换（标题格式「节目名（HH:MM 频道）」）
  if (r.title && r.timeHM && r.title.indexOf('（' + r.timeHM) !== -1) {
    r.title = r.title.replace('（' + r.timeHM, '（' + timeHM);
  }
  r.days = days; r.timeHM = timeHM; r.durMin = durMin;
  r.lastDay = ''; r.missedNotified = false;   // 重置防重标记，改完时间当天即可生效
  saveRecRules(rules);
  editingRuleId = '';
  toast('规则已更新：' + (r.title || r.channel) + ' · ' + REC_DAYS_LABEL[days] + ' ' + timeHM);
  refreshRecDrawer();
}

function deleteRuleById(id) {
  const rules = loadRecRules();
  const i = rules.findIndex((x) => x.id === id);
  if (i < 0) return;
  const gone = rules.splice(i, 1)[0];
  saveRecRules(rules);
  toast('已删除定时规则：' + ((gone && (gone.title || gone.channel)) || ''));
  refreshRecDrawer();
}

function renderRecList(taskList) {
  const box = $('recList'), empty = $('recEmpty');
  if (!box) return;
  // 定时规则并入任务列表顶部展示（与已排队任务去重，到点由 60s tick 派发真实任务）
  let tasks = rulePseudoTasks(loadRecRules(), taskList).concat(taskList || []);
  const q = (($('recSearch') && $('recSearch').value) || '').trim().toLowerCase();
  if (q) {
    tasks = tasks.filter((t) =>
      (t.title || '').toLowerCase().includes(q) || (t.channel || '').toLowerCase().includes(q));
  }
  empty.hidden = tasks.length > 0;
  box.hidden = !tasks.length;
  if (!tasks.length) {
    if (q) empty.textContent = '没有匹配「' + q + '」的录制记录';
    else empty.innerHTML = '还没有录制任务。<br>在节目单里点「录」即可创建，点下方立即录制，或添加定时规则（也会显示在这里）。';
    return;
  }
  const order = { recording: 0, remuxing: 1, scheduled: 2, queued: 3, done: 4, failed: 5 };
  tasks.sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9) ||
    (a.status === 'scheduled' ? (a.startAt || 0) - (b.startAt || 0) : (b.startAt || 0) - (a.startAt || 0)));
  box.innerHTML = tasks.map((t) => t.status === 'scheduled' ? recSchedHtml(t) : recItemHtml(t)).join('');
  box.querySelectorAll('.rec-act').forEach((el) => {
    el.addEventListener('click', async () => {
      const op = el.dataset.op, id = el.dataset.id;
      // 定时规则的操作（编辑/删除/补录）：走 localStorage 规则，不走原生任务桥
      if (op === 'rdel') { deleteRuleById(id); return; }
      if (op === 'rcatchup') { el.disabled = true; await recCatchupMissed(id); return; }
      if (op === 'redit') { editingRuleId = id; refreshRecDrawer(); return; }
      if (op === 'rcancel') { editingRuleId = ''; refreshRecDrawer(); return; }
      if (op === 'rsave') { el.disabled = true; await saveRuleEdit(id, el.closest('.rec-item')); return; }
      el.disabled = true;
      const r = await recCall('rec-' + op, { id, deleteFile: op === 'remove' });
      if (r && r.__error) toast('操作失败：' + r.__error);
      updateRecBadge();
      refreshRecDrawer();
    });
  });
}

async function refreshRecDrawer() {
  if ($('recScrim').hidden) return;
  renderRecList(await recListTasks());
  refreshRecDirLabel();
  refreshNotifBanner();
}

/* ---------- 录制完成提醒自检（2026-12-02） ----------
 * 通知权限被拒时系统静默丢弃横幅，用户只会觉得「录完是哑的」。
 * 抽屉顶部展示授权状态，未授权给出一键测试 + 系统设置指引。 */
async function refreshNotifBanner() {
  const box = $('notifBanner');
  if (!box || !nativeBridge) return;
  const r = await recCall('rec-notif-status');
  const st = r && r.status;
  if (st === 'granted') { box.hidden = true; box.innerHTML = ''; return; }
  const denied = st === 'denied';
  box.hidden = false;
  box.innerHTML = denied
    ? '⚠️ 系统通知已被关闭——录制完成不会有任何提醒。请到 <b>系统设置 → 通知 → 开台直播</b> 打开「允许通知」。<button class="btn" id="notifTest" style="margin-left:8px">发测试通知验证</button>'
    : 'ℹ️ 通知权限还没确认。录制完成想收到提醒的话，点这里验证：<button class="btn" id="notifTest" style="margin-left:8px">发测试通知</button>';
  const btn = $('notifTest');
  if (btn) btn.addEventListener('click', () => recCall('rec-notif-test'));
}


/* 手动添加规则下拉：常用（当前台/收藏/最近观看）+ 按分类分组的全部频道（optgroup） */
let ruleChansData = null;   // 频道下拉数据缓存 {html, chans}：录制与预约两个下拉共用
function fillChannelSelect(selId) {
  const sel = $(selId);
  if (!sel) return;
  if (!ruleChansData) {
    if (!state.aggregated.length) return;   // 频道还没聚合完，下次抽屉打开再填
    // 分组规则（2026-12-01 用户指定）：★收藏 置顶；央视频按 CCTV1→N 编号序；
    // 其他分类按「频道热度」（最近观看次数，无观看记录的按名称自然序兜底）
    const common = [];
    const seen = new Set();
    const push = (c, arr) => {
      if (!c || !c.name || seen.has(normName(c.name))) return;
      seen.add(normName(c.name));
      arr.push(c);
    };
    state.favs.map((k) => k.split('::').pop()).forEach((n) => {
      push(state.aggregated.find((a) => a.name === n), common);
    });
    const nat = (a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true });   // 数字自然序：CCTV1 < CCTV2 < CCTV13
    // 频道热度：history 是去重的最近观看序列，位置越靠前越热（index 0 → 30 分，无记录 → 0 分）
    const heatOf = (name) => {
      const i = state.history.findIndex((h) => h.name === name);
      return i < 0 ? 0 : 30 - i;
    };
    const cats = categoryOrder().filter((c) => state.aggregated.some((a) => a.cat === c));
    let html = common.length ? '<optgroup label="★ 收藏">' +
      common.map((c) => '<option value="' + esc(normName(c.name)) + '">' + esc(c.name) + '</option>').join('') +
      '</optgroup>' : '';
    cats.forEach((cat) => {
      const list = state.aggregated.filter((a) => a.cat === cat);
      if (cat === CNY_CAT) list.sort(nat);
      else list.sort((a, b) => heatOf(b.name) - heatOf(a.name) || nat(a, b));
      html += '<optgroup label="' + esc(cat) + '">' +
        list.map((c) => '<option value="' + esc(normName(c.name)) + '">' + esc(c.name) + '</option>').join('') +
        '</optgroup>';
    });
    ruleChansData = { html, chans: [...common, ...state.aggregated] };
  }
  sel.innerHTML = ruleChansData.html;
  sel._chans = ruleChansData.chans;
}

/* ---------- 预约节目：按时间线预约，到点自动切台播放（2026-12-01） ----------
 * 与定时录制同构但语义不同：预约是「某天某时刻看某节目」（一次性、绝对时间），
 * 规则是「每天 HH:MM 录某档」（重复、按 EPG 对齐）。
 * 冲突策略：同一时段允许多条并存；到点播「最新添加」的那条（刚设的通常是当下
 * 想看的），被覆盖的标记「已跳过」并保留一键切换入口。添加时即时警示重叠。 */

const BOOK_KEY = STORE_KEYS.bookList;

/* EPG 卡片一键预约（三件套2，节目单卡流的「预约」按钮入口）：
   绝对时间仅一次预约，与预约抽屉共用同一记录结构（bookTick/bookPlay 直接消费） */
function bookQuick(ch, prog) {
  const list = loadBook();
  if (list.some((b) => b.channel === ch.name && Math.abs((b.startTs || 0) - prog.start) < 60000)) {
    toast('该频道同一时间已有预约');
    return;
  }
  const entry = {
    id: 'b' + Date.now() + Math.random().toString(36).slice(2, 6),
    seq: ++BOOK_SEQ,
    channel: ch.name, tvgId: ch.tvgId || '',
    title: prog.title || (ch.name + ' ' + hm(prog.start)),
    startTs: prog.start, stopTs: prog.stop, created: Date.now(),
    days: 'once', timeHM: hm(prog.start),
  };
  list.push(entry);
  saveBook(list);
  toast('已预约：' + entry.title + '（' + hm(prog.start) + ' 到点自动切台）');
}
function loadBook() {
  return store.json(BOOK_KEY, []);
}
function saveBook(list) {
  store.setJson(BOOK_KEY, list);
}

/* 时段窗口：once 用绝对起止；重复预约（2026-12-01）用「下一次触发日」的 timeHM 窗口 */
function bookTargetTs(b, now) {
  now = now || Date.now();
  if (b.days === 'once' || !b.timeHM) return b.startTs;
  const [h, m] = String(b.timeHM || '00:00').split(':').map(Number);
  const d = new Date(now);
  d.setHours(h || 0, m || 0, 0, 0);
  return d.getTime();
}
function bookNextTs(b, now) {
  now = now || Date.now();
  if (b.days === 'once' || !b.timeHM) return b.startTs;
  const [h, m] = String(b.timeHM || '00:00').split(':').map(Number);
  const today = new Date(now).toDateString();
  for (let i = 0; i < 8; i++) {
    const d = new Date(now);
    d.setDate(d.getDate() + i);
    d.setHours(h || 0, m || 0, 0, 0);
    if (!ruleDayMatch(b.days, d)) continue;
    if (d.getTime() > now) return d.getTime();
    if (i === 0 && b.lastDay === today) continue;   // 今天的已处理过，看下一个匹配日
    return d.getTime();
  }
  return now;
}
function bookWindow(b, now) {
  if (b.days === 'once') return { s: b.startTs, e: b.stopTs || b.startTs + 30 * 60000 };
  const t0 = bookTargetTs(b, now);
  const dur = (b.stopTs && b.startTs) ? (b.stopTs - b.startTs) : 30 * 60000;
  return { s: t0, e: t0 + Math.max(5 * 60000, dur) };
}
/* 重叠检测：与「其他活跃预约」的下一次时段窗口相交 */
function bookConflicts(b, now) {
  const w = bookWindow(b, now);
  return loadBook().filter((x) => {
    if (x.id === b.id) return false;
    if (x.days === 'once' && (x.played || x.skipped || x.missed)) return false;
    const w2 = bookWindow(x, now);
    return w2.s < w.e && w.s < w2.e;
  });
}

function bookStatus(b, now) {
  now = now || Date.now();
  const today = new Date(now).toDateString();
  if (b.days === 'once') {
    if (b.played) return '已播放';
    if (b.skipped) return '已跳过';
    if (now - b.startTs > 90 * 1000) return '已错过';
    if (b.startTs - now <= 120 * 1000) return '即将开始';
    return '待播放';
  }
  if (b.lastDay === today) {
    if (b.lastResult === 'played') return '今天已播';
    if (b.lastResult === 'skipped') return '今天被跳过';
    if (b.lastResult === 'missed') return '今天已错过';
  }
  if (ruleDayMatch(b.days, new Date(now)) && bookTargetTs(b, now) - now <= 120 * 1000) return '即将开始';
  return '待播放';
}

function dayLabel(ts) {
  const d = new Date(ts), t = new Date();
  const day = 24 * 3600 * 1000;
  const base = new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime();
  const diff = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - base) / day);
  if (diff === 0) return '今天';
  if (diff === 1) return '明天';
  if (diff === 2) return '后天';
  if (diff < 0) return '之前';
  return (d.getMonth() + 1) + '月' + d.getDate() + '日';
}

/* 时间线甘特图（用户 2026-12-01 提议「类似微软 Project」）：今天起 3 条泳道，
   0-24h 刻度带时间点标注；同一天重叠/过近的块自动拆到最多 4 条子行（用户指定
   「拆成 4 根线」）；点块高亮下方列表对应条目 */
function renderBookGantt(list, now) {
  const g = $('bookGantt');
  if (!g) return;
  if (!list || !list.length) { g.hidden = true; g.innerHTML = ''; return; }
  // 重画前记住已打开气泡对应的预约 id（重画后原位恢复）
  const prevPop = g.querySelector('.book-pop');
  const popBid = prevPop && prevPop._bid ? prevPop._bid : null;
  now = now || Date.now();
  const dayMs = 24 * 3600 * 1000;
  const h12 = 12 * 3600 * 1000;                       // 每条轴 12 小时
  const W1 = 9 * 3600 * 1000, W2 = 21 * 3600 * 1000;  // 轴1从 9 时起、轴2从 21 时起
  const n = new Date(now);
  const base = new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();

  // 双轴设计（2026-12-01 用户反馈：0-24h 一根轴晚间块太窄看不清节目名）：
  //   轴1「白天」 09:00–21:00；轴2「夜间」21:00→24:00→次日 0:00→9:00 连续排布。
  // 块与轴窗口求交集归属，跨 21 点的块拆两段分别画（各自带时间标注不歧义）。
  // 分行高度取 3 天同轴最大行数，保证刻度行与所有泳道上下对齐。
  const days = [];
  for (let i = 0; i < 3; i++) {
    const dayStart = base + i * dayMs;
    const raw = [];
    for (const b of list) {
      let s = -1, e = -1;
      if (b.days === 'once') {
        s = b.startTs; e = b.stopTs || s + 30 * 60000;
      } else if (ruleDayMatch(b.days, new Date(dayStart))) {
        const [h, m] = String(b.timeHM || '00:00').split(':').map(Number);
        const d = new Date(dayStart); d.setHours(h || 0, m || 0, 0, 0);
        s = d.getTime();
        e = s + Math.max(5 * 60000, (b.stopTs && b.startTs) ? (b.stopTs - b.startTs) : 30 * 60000);
      }
      if (s < 0) continue;
      const cs = Math.max(s, dayStart), ce = Math.min(e, dayStart + dayMs);
      if (ce <= cs) continue;
      raw.push({ b, cs, ce });
    }
    const seg1 = [], seg2 = [];
    for (const r of raw) {
      const t0 = r.cs - dayStart, t1 = r.ce - dayStart;   // 相对当天 0 点的毫秒
      const a0 = Math.max(t0, W1), a1 = Math.min(t1, W2);
      if (a1 > a0) seg1.push({ b: r.b, t0: a0, t1: a1 });
      const n0 = Math.max(t0, W2), n1 = Math.min(t1, dayMs);
      if (n1 > n0) seg2.push({ b: r.b, t0: n0, t1: n1 });           // 21:00–24:00 段
      if (t0 < W1) {                                                 // 凌晨 0:00–9:00 段
        const m0 = t0, m1 = Math.min(t1, W1);
        if (m1 > m0) seg2.push({ b: r.b, t0: m0 + dayMs, t1: m1 + dayMs });  // 映射到 24h–33h 虚拟域，紧接夜间段
      }
    }
    // 贪心分行：与前序块重叠或间隔不足 2 分钟的换子行，最多 4 行
    // （命中已有行时必须把块 push 进该行，否则行内只有一个首块、重叠检测失效）
    const place = (segs, origin) => {
      segs.sort((x, y) => x.t0 - y.t0);
      const rows = [];
      for (const s of segs) {
        s.left = (s.t0 - origin) / h12 * 100;   // origin：轴1=9时、轴2=21时（凌晨块已 +24h 平移到虚拟域）
        s.width = Math.max(1.2, (s.t1 - s.t0) / h12 * 100);
        let ri = rows.findIndex((row) => row.every((x) => x.t1 + 2 * 60000 <= s.t0));
        if (ri < 0 && rows.length < 4) { rows.push([s]); ri = rows.length - 1; }
        else if (ri < 0) ri = 0;
        rows[ri].push(s);
        s.row = ri;
      }
      return rows.length;
    };
    place(seg1, W1);
    place(seg2, W2);
    days.push({ dayStart, seg1, seg2 });
  }
  const H1 = Math.max(1, ...days.map((d) => d.seg1.length ? Math.max(...d.seg1.map((x) => x.row)) + 1 : 0)) * 36 + 8;
  const H2 = Math.max(1, ...days.map((d) => d.seg2.length ? Math.max(...d.seg2.map((x) => x.row)) + 1 : 0)) * 36 + 8;

  const mkTicks = (vals, labels, originH) => vals.map((h, idx) =>
    '<span class="book-tick" style="left:' + ((h - originH) / 12 * 100).toFixed(2) + '%">' + labels[idx] + '</span>').join('');

  const blockHtml = (s, dayStart) => {
    // 最小宽度 144px（2026-12-01 用户要求翻倍，节目名尽量显完）；
    // 块靠轨道右缘时按剩余空间收缩（最低 56px），否则 min-width 会溢出被裁掉
    const room = 100 - s.left - s.width;
    const mw = Math.round(Math.max(56, Math.min(144, room > 12 ? 144 : 144 * room / 12)));
    return '<div class="book-block" data-bid="' + esc(s.b.id) +
      '" title="' + esc((s.b.title || s.b.channel) + ' ' + hm(dayStart + (s.t0 % dayMs)) + '-' + hm(dayStart + (s.t1 % dayMs))) +
      '" style="left:' + s.left.toFixed(2) + '%;width:' + s.width.toFixed(2) +
      '%;min-width:' + mw + 'px;top:' + (4 + s.row * 36) + 'px">' +
      // 两行版式：节目名一行 + 起止时间一行（截断时保住的是节目名）
      '<div class="bb-t">' + esc(s.b.title || s.b.channel) + '</div>' +
      '<div class="bb-h">' + esc(hm(dayStart + (s.t0 % dayMs)) + '–' + hm(dayStart + (s.t1 % dayMs))) + '</div></div>';
  };

  // 分组布局（2026-12-01 用户反馈：两条刻度堆在顶部与泳道对不上号）：
  //   「白天 9–21」和「夜间 21–次日9」各成一组，组头刻度紧贴组内第一条轨道，
  //   同组内 3 天轨道同宽对齐，一眼看出哪条刻度配哪些轨道。
  const groups = [
    { seg: 'seg1', H: H1, name: '白天 · 9时 – 21时',
      ticks: mkTicks([9, 12, 15, 18, 21], ['9时', '12时', '15时', '18时', '21时'], 9) },
    { seg: 'seg2', H: H2, name: '夜间 · 21时 – 次日9时',
      ticks: mkTicks([21, 24, 27, 30, 33], ['21时', '24时', '3时', '6时', '9时'], 21) },
  ];
  let html = '';
  for (const gp of groups) {
    html += '<div class="book-group"><div class="book-group-head">' + gp.name + '</div>' +
      '<div class="book-lane book-ruler"><span class="book-lane-day"></span>' +
      '<div class="book-track book-ruler-track">' + gp.ticks + '</div></div>';
    for (let i = 0; i < days.length; i++) {
      const d = days[i], seg = d[gp.seg];
      if (!seg.length && i > 0) continue;   // 空轨道且非今天：不渲染（今天始终渲染，给 now 线留锚点）
      let nowline = '';
      if (i === 0) {
        const t = now - base;
        if (gp.seg === 'seg1' && t >= W1 && t < W2) nowline = '<div class="book-nowline" style="left:' + ((t - W1) / h12 * 100).toFixed(2) + '%"></div>';
        if (gp.seg === 'seg2' && t >= W2) nowline = '<div class="book-nowline" style="left:' + ((t - W2) / h12 * 100).toFixed(2) + '%"></div>';
        if (gp.seg === 'seg2' && t < W1) nowline = '<div class="book-nowline" style="left:' + ((t + dayMs - W2) / h12 * 100).toFixed(2) + '%"></div>';
      }
      html += '<div class="book-lane"><span class="book-lane-day">' + dayLabel(d.dayStart) + '</span>' +
        '<div class="book-track" style="height:' + gp.H + 'px" data-day="' + d.dayStart + '">' + nowline +
        seg.map((x) => blockHtml(x, d.dayStart)).join('') + '</div></div>';
    }
    html += '</div>';
  }
  g.innerHTML = html;
  g.hidden = false;
  // 20s 轮询会重画列表把气泡清掉：重画后按记录的 bid 原位恢复气泡
  if (popBid) {
    const el = g.querySelector('.book-block[data-bid="' + popBid + '"]');
    const b = loadBook().find((x) => x.id === popBid);
    if (el && b) openBookPop(b, dayLabel(Number(el.closest('.book-track').dataset.day) || base), el);
  }
  // 点击块 → 就地弹出节目详情气泡（完整标题/频道/时段/状态 + 切台/删除）
  g.querySelectorAll('.book-block').forEach((el) => {
    el.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const track = el.closest('.book-track');
      const dayStart = Number(track && track.dataset.day) || base;
      const list2 = loadBook();
      const b = list2.find((x) => x.id === el.dataset.bid);
      if (!b) return;
      openBookPop(b, dayLabel(dayStart), el);
    });
  });
}

/* 甘特块详情气泡：展示完整节目信息，可就地切台/删除 */
function closeBookPop() {
  const p = document.querySelector('.book-pop');
  if (p) p.remove();
}

function openBookPop(b, dayLabel_, anchor) {
  closeBookPop();
  const g = $('bookGantt');
  if (!g) return;
  const now = Date.now();
  const st = bookStatus(b, now);
  const recurring = b.days && b.days !== 'once';
  const win = bookWindow(b, now);
  const pop = document.createElement('div');
  pop.className = 'book-pop';
  pop._bid = b.id;   // 重画恢复用
  pop.innerHTML =
    '<div class="book-pop-title">' + esc(b.title || b.channel) + '</div>' +
    '<div class="book-pop-meta">' + esc(b.channel) + ' · ' + esc(dayLabel_) + (recurring ? ' · ' + esc(REC_DAYS_LABEL[b.days] || '重复') : '') + '</div>' +
    '<div class="book-pop-meta">' + hm(win.s) + ' – ' + hm(win.e) + ' · 到点自动切台</div>' +
    '<div class="book-pop-meta">状态：' + esc(st) + '</div>' +
    '<div class="book-pop-acts">' +
    '<button class="rec-act" data-bop="play">切到该节目</button>' +
    '<button class="rec-act stop" data-bop="del">删除</button>' +
    '<button class="rec-act" data-bop="close">收起</button></div>';
  g.appendChild(pop);
  // 定位：块正下方，左右夹在容器内；块下方在抽屉可视区放不下时才翻到块上方
  // （翻转判断必须用 .settings-body 可视区，不能用 g 高度——气泡 absolute 超出 g
  //  底部只会让抽屉出滚动条，不影响显示；误判会把气泡翻到莫名其妙的位置）
  const gr = g.getBoundingClientRect(), ar = anchor.getBoundingClientRect();
  const body = g.closest('.settings-body');
  const br2 = body ? body.getBoundingClientRect() : gr;
  const w = 248, estH = 150;
  let left = Math.min(Math.max(ar.left - gr.left, 4), gr.width - w - 4);
  let top = ar.bottom - gr.top + 4;
  const absBottom = gr.top + top + estH;
  if (absBottom > br2.bottom - 8 && ar.top - br2.top > estH + 16) {
    top = ar.top - gr.top - estH - 4;
  }
  pop.style.left = Math.max(4, left) + 'px';
  pop.style.top = Math.max(4, top) + 'px';
  pop.addEventListener('click', (ev) => ev.stopPropagation());
  pop.querySelectorAll('.rec-act').forEach((el) => {
    el.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const op = el.dataset.bop;
      if (op === 'close') { closeBookPop(); return; }
      if (op === 'play') { closeBookPop(); bookPlay(b); return; }
      if (op === 'del') {
        const list2 = loadBook();
        const idx = list2.findIndex((x) => x.id === b.id);
        if (idx >= 0) {
          list2.splice(idx, 1);
          saveBook(list2);
          toast('已删除预约：' + (b.title || b.channel));
          closeBookPop();
          renderBookList();
        }
      }
    });
  });
  document.addEventListener('click', closeBookPop, { once: true });
}

function renderBookList() {
  const box = $('bookList'), empty = $('bookEmpty');
  if (!box) return;
  const now = Date.now();
  // 清理旧条目（2026-12-01 用户指定）：once 已终结（已播放/已跳过/已错过）超 4 小时删掉；
  // 重复预约长期保留（lastResult 按天记录）。原 30 天太长，列表全被历史条目堆满。
  let list = loadBook().filter((b) => {
    if (b.days && b.days !== 'once') return true;
    const terminal = b.played || b.skipped || now - (b.startTs || 0) > 90 * 1000;
    return !terminal || now - (b.startTs || 0) < 4 * 3600 * 1000;
  });
  if (list.length !== loadBook().length) saveBook(list);
  list.sort((a, b) => bookNextTs(a, now) - bookNextTs(b, now));
  empty.hidden = list.length > 0;
  box.hidden = !list.length;
  renderBookGantt(list, now);
  if (!list.length) return;
  let html = '', lastDay = '';
  for (const b of list) {
    const st = bookStatus(b, now);
    const nextTs = bookNextTs(b, now);
    const day = dayLabel(nextTs);
    if (day !== lastDay) {
      html += '<div class="book-day">' + day + ' · ' + new Date(nextTs).toDateString().slice(0, 3) + '</div>';
      lastDay = day;
    }
    const stCls = st === '已播放' || st === '今天已播' ? 'book-st-done'
      : st === '待播放' ? '' : 'book-st-warn';
    const conflicts = bookConflicts(b, now);
    const recurring = b.days && b.days !== 'once';
    const win = bookWindow(b, now);
    const rangeTxt = recurring
      ? (REC_DAYS_LABEL[b.days] || '重复') + ' ' + hm(win.s) + '–' + hm(win.e) + ' · 下次 ' + day + ' ' + hm(win.s) + ' 自动切台'
      : hm(win.s) + '–' + hm(win.e) + ' · ' + day + ' ' + hm(win.s) + ' 自动切台';
    html += '<div class="rec-item sched" data-bid="' + esc(b.id) + '">' +
      '<div class="rec-top"><span class="rec-title">' + esc(b.title || b.channel) + '</span>' +
      '<span class="rec-state book-st ' + stCls + '">' + st + '</span></div>' +
      '<div class="rec-meta">' + esc(b.channel) + ' · ' + rangeTxt + '</div>' +
      ((st === '已跳过' || st === '今天被跳过') && b.skippedBy ? '<div class="rec-meta rec-err">被「' + esc(b.skippedBy) + '」覆盖</div>' : '') +
      (conflicts.length && (st === '待播放' || st === '即将开始') ? '<div class="rec-meta rec-err">⚠ 与「' + esc(conflicts[0].title || conflicts[0].channel) + '」时段重叠，到点将播后添加的这条' + (conflicts.length > 1 ? ' 等' + conflicts.length + '条' : '') + '</div>' : '') +
      '<div class="rec-acts">' +
      '<button class="rec-act" data-bop="play" data-bid="' + esc(b.id) + '">切到该节目</button>' +
      '<button class="rec-act stop" data-bop="del" data-bid="' + esc(b.id) + '">删除</button>' +
      '</div></div>';
  }
  box.innerHTML = html;
  box.querySelectorAll('.rec-act').forEach((el) => {
    el.addEventListener('click', () => {
      const id = el.dataset.bid, op = el.dataset.bop;
      const list2 = loadBook();
      const b = list2.find((x) => x.id === id);
      if (!b) return;
      if (op === 'del') {
        list2.splice(list2.indexOf(b), 1);
        saveBook(list2);
        toast('已删除预约：' + (b.title || b.channel));
        renderBookList();
        return;
      }
      if (op === 'play') { bookPlay(b); return; }
    });
  });
}

function hideAllDrawers() {
  ['recScrim', 'bookScrim', 'aiScrim', 'watchScrim', 'epgGridScrim'].forEach(closeDrawer);
}

/* 到点执行：切台播放。先收所有抽屉并恢复画面层（mpv 层在网页之上） */
function bookPlay(b) {
  const a = state.aggregated.find((x) => normName(x.name) === normName(b.channel));
  if (!a || !a.items.length) { toast('频道不在当前清单里：' + b.channel); return false; }
  hideAllDrawers();
  playChannel(a.items[0].ch, null, false);
  toast('预约播放：' + (b.title || b.channel) + '（' + b.channel + '）');
  return true;
}

/* 30s tick：到点切台（90 秒窗口）、冲突裁决（最新创建的赢）、2 分钟前提醒、错过标记。
   once 用绝对时间一次性；重复预约每天按 timeHM 触发，lastDay+lastResult 记录当天结果 */
function bookTick() {
  const list = loadBook();
  if (!list.length) return;
  const now = Date.now();
  const today = new Date(now).toDateString();
  let dirty = false;
  const due = list.filter((b) => {
    if (b.days && b.days !== 'once') {
      return b.lastDay !== today && ruleDayMatch(b.days, new Date(now)) && bookTargetTs(b, now) <= now;
    }
    return !b.played && !b.skipped && !b.missed && b.startTs <= now;
  });
  if (due.length) {
    // 最后创建的赢（seq 递增）；其余标记跳过。超 90 秒窗口的视为错过（App 没开着）
    let winner = due[0];
    for (const b of due) if ((b.seq || 0) > (winner.seq || 0)) winner = b;
    const wStart = (winner.days && winner.days !== 'once') ? bookTargetTs(winner, now) : winner.startTs;
    const fresh = now - wStart <= 90 * 1000;
    for (const b of due) {
      if (b === winner) continue;
      if (b.days && b.days !== 'once') { b.lastDay = today; b.lastResult = 'skipped'; }
      else { b.skipped = true; }
      b.skippedBy = winner.title || winner.channel;
      dirty = true;
    }
    if (fresh && bookPlay(winner)) {
      if (winner.days && winner.days !== 'once') { winner.lastDay = today; winner.lastResult = 'played'; }
      else { winner.played = true; winner.playedAt = now; }
    } else {
      if (winner.days && winner.days !== 'once') { winner.lastDay = today; winner.lastResult = 'missed'; }
      else { winner.missed = true; }
      toast('预约已错过：' + (winner.title || winner.channel) + ' ' + hm(wStart));
    }
    dirty = true;
  }
  for (const b of list) {
    // 开播前 2 分钟提醒：once 一次；重复预约每天提醒一次（remindDay 防重）
    if (b.days && b.days !== 'once') {
      if (b.lastDay === today || b.remindDay === today) continue;
      if (!ruleDayMatch(b.days, new Date(now))) continue;
      const t0 = bookTargetTs(b, now);
      if (t0 - now <= 120 * 1000 && t0 > now) {
        b.remindDay = today; dirty = true;
        toast('预约提醒：' + (b.title || b.channel) + '（' + b.channel + '）即将在 ' + hm(t0) + ' 开播');
      }
      continue;
    }
    if (b.played || b.skipped || b.missed) continue;
    if (!b.reminded && b.startTs - now <= 120 * 1000 && b.startTs > now) {
      b.reminded = true; dirty = true;
      toast('预约提醒：' + (b.title || b.channel) + '（' + b.channel + '）即将在 ' + hm(b.startTs) + ' 开播');
    }
  }
  if (dirty) {
    saveBook(list);
    if (!$('bookScrim').hidden) renderBookList();
  }
}

/* 预约序号：冲突裁决「最新添加的赢」依赖 seq 递增 */
let BOOK_SEQ = Date.now() % 100000;

/* 频道节目预览公共渲染：预约抽屉与定时录制同款交互——选频道列今日节目，
   点节目行回填时间。onPick 收 { title, hm, start, stop }（start/stop 为节目起止时间戳） */
async function renderChannelEpgPreview(boxId, sel, onPick) {
  const box = $(boxId);
  if (!box) return;
  const ch = (sel._chans || []).find((c) => normName(c.name) === sel.value);
  if (!ch) { box.hidden = true; return; }
  box.hidden = false;
  box.innerHTML = '<div class="rec-empty">节目表加载中…</div>';
  let list = [];
  try {
    const epg = await loadEpg();
    const key = epgKey(ch.tvgId, ch.name);
    list = epg.map.get(key) || epg.map.get(normName(ch.name)) || [];
  } catch (e) { /* 无节目表静默 */ }
  const now = Date.now();
  const rows = list.filter((p) => p.stop > now).slice(0, 12);
  if (!rows.length) {
    box.innerHTML = '<div class="rec-empty">该频道暂无节目表数据，直接填时间添加即可。</div>';
    return;
  }
  box.innerHTML = rows.map((p) =>
    '<div class="rule-epg-row" data-t="' + esc(p.title || '') + '" data-hm="' + hm(p.start) +
    '" data-s="' + p.start + '" data-e="' + p.stop + '">' +
    '<span class="rule-epg-time">' + hm(p.start) + '–' + hm(p.stop) + '</span>' +
    '<span class="rule-epg-name">' + esc(p.title || '—') + '</span></div>').join('');
  box.querySelectorAll('.rule-epg-row').forEach((el) => {
    el.addEventListener('click', () => {
      onPick({ title: el.dataset.t, hm: el.dataset.hm, start: +el.dataset.s, stop: +el.dataset.e });
      box.querySelectorAll('.rule-epg-row').forEach((x) => x.classList.toggle('on', x === el));
    });
  });
}

function setupBooking() {
  try {
    if (window.__bookBound) return;
    window.__bookBound = true;
    $('bookBtn').addEventListener('click', openBookDrawer);
    $('bookClose').addEventListener('click', closeBookDrawer);
    $('bookScrim').addEventListener('click', (e) => { if (e.target === $('bookScrim')) closeBookDrawer(); });

    // 频道下拉 + 节目预览（点节目行填开播时间，与定时录制同款交互）
    const bookSel = $('bookChannel');
    const renderBookEpg = () => renderChannelEpgPreview('bookEpg', bookSel, (p) => {
      bookSel._epg = { title: p.title, start: p.start, stop: p.stop };
      $('bookTime').value = p.hm;
    });
    bookSel.addEventListener('change', () => { bookSel._epg = null; renderBookEpg(); });
    $('bookAddBtn').addEventListener('click', () => {
      const chans = bookSel._chans || [];
      const ch = chans.find((c) => normName(c.name) === bookSel.value);
      if (!ch) { toast('请先选一个频道'); return; }
      const t = $('bookTime').value;
      if (!t) { toast('请设置开播时间'); return; }
      const days = $('bookDays') ? $('bookDays').value : 'once';
      const recurring = days !== 'once';
      let startTs, stopTs, title;
      if (bookSel._epg) {
        title = bookSel._epg.title;
        stopTs = bookSel._epg.stop;
        startTs = bookSel._epg.start;
      } else {
        const [hh, mm] = t.split(':').map(Number);
        const d = new Date(); d.setHours(hh || 0, mm || 0, 0, 0);
        startTs = d.getTime();
      }
      // 重复预约：startTs 只作首日参考，真正触发按 timeHM+days 每天对齐
      const timeHM = t;
      if (recurring) {
        const [hh, mm] = t.split(':').map(Number);
        const d = new Date(); d.setHours(hh || 0, mm || 0, 0, 0);
        startTs = d.getTime();
      }
      const list = loadBook();
      const dup = recurring
        ? list.some((b) => b.channel === ch.name && b.timeHM === timeHM && b.days === days)
        : list.some((b) => b.channel === ch.name && Math.abs((b.startTs || 0) - startTs) < 60000);
      if (dup) { toast('该频道同一时间已有预约'); return; }
      const list2 = loadBook();
      const entry = {
        id: 'b' + Date.now() + Math.random().toString(36).slice(2, 6),
        seq: ++BOOK_SEQ,
        channel: ch.name, tvgId: ch.tvgId || '',
        title: title || (ch.name + ' ' + hm(startTs)),
        startTs, stopTs, created: Date.now(),
        days, timeHM,
      };
      list2.push(entry);
      saveBook(list2);
      // 手动填时间（没点节目行）时异步按时间查 EPG 补节目名与时长
      if (!title) {
        loadEpg().then((epg) => {
          const key = epgKey(ch.tvgId, ch.name);
          const hit = (epg.map.get(key) || epg.map.get(normName(ch.name)) || [])
            .find((p) => Math.abs(p.start - bookTargetTs(entry)) < 25 * 60000);
          if (hit) {
            const cur = loadBook().find((x) => x.id === entry.id);
            if (cur && !cur.played) {
              cur.title = hit.title || cur.title;
              cur.stopTs = hit.stop;
              saveBook(loadBook().map((x) => x.id === entry.id ? cur : x));
              if (!$('bookScrim').hidden) renderBookList();
            }
          }
        }).catch(() => {});
      }
      const cfs = bookConflicts(entry);
      toast('已预约：' + entry.title + '（' + (REC_DAYS_LABEL[days] || '仅一次') + '）' +
        ' ' + dayLabel(bookNextTs(entry)) + ' ' + hm(bookNextTs(entry)) +
        (cfs.length ? ' ⚠ 与「' + (cfs[0].title || cfs[0].channel) + '」重叠，到点播这条' : '，到点自动切台'));
      renderBookList();
    });
    setInterval(bookTick, 30000);
    setTimeout(bookTick, 3000);
    renderBookList();
    bookEpgRenderer = renderBookEpg;
  } catch (e) { toast('预约面板初始化失败：' + e.message); }
}
let bookEpgRenderer = null;

/* 抽屉开/关（与录制抽屉同款：mpv 画面层收起/恢复） */
function openBookDrawer() {
  try {
    $('bookScrim').hidden = false;
    mpvCall('overlay', { hidden: true });
    fillChannelSelect('bookChannel');
    if (typeof bookEpgRenderer === 'function') bookEpgRenderer();
    renderBookList();
  } catch (e) { toast('预约面板打开失败：' + e.message); }
}
function closeBookDrawer() {
  closeDrawer('bookScrim');
}

function refreshRecDirLabel() {
  recCall('rec-dir').then((r) => {
    if (!r || !r.dir) return;
    const em = $('recDirLabel');
    const home = r.dir.startsWith('/Users/') ? r.dir.replace(/^\/Users\/[^/]+/, '~') : r.dir;
    if (em) em.textContent = home + '/按频道分目录';
    $('recDirResetBtn').hidden = !!r.default;
  });
}

async function updateRecBadge() {
  const badge = $('recBadge');
  if (!badge) return;
  const tasks = await recListTasks();
  const n = tasks.filter((t) => t.status === 'recording' || t.status === 'remuxing').length;
  badge.hidden = !n;
  badge.textContent = n > 9 ? '9+' : String(n);
  // 抽屉开着时顺带刷新任务列表：确保「开始录制/定时到点」20 秒内必然出现在列表里
  if (!$('recScrim').hidden) refreshRecDrawer();
}

/* 「录当前台」：立即开录 N 分钟，地址用当前播放链路（含中继解析） */
async function recCurrentChannel(min) {
  const cur = state.current;
  if (!cur) { toast('先选一个频道再录'); return; }
  const url = resolvePlayUrl(cur.url);
  const [, err] = await recCreate(url, cur.name, cur.name + ' ' + hm(Date.now()), Date.now(), min * 60000);
  const durTxt = min === 0 ? '（不限时长）'
    : min >= 60 ? '（' + (min % 60 === 0 ? (min / 60) + ' 小时' : Math.floor(min / 60) + ' 小时 ' + (min % 60) + ' 分') + '）'
    : '（' + min + ' 分钟）';
  toast(err ? '创建失败：' + err : '开始录制 ' + cur.name + durTxt);
  if (!err) { updateRecBadge(); refreshRecDrawer(); }
}

/* 抽屉开/关独立成函数：按钮点击与菜单（__kaitaiMenu 'rec'/'ai'）共用同一路径。
 * 打开时必须收起原生 mpv 画面层 —— mpv 视图在网页之上，不收会正好把居中的
 * 抽屉面板整个盖住（实测现象：只见背景模糊、面板「弹不出来」，与设置面板
 * 当年的坑同款，setSettingsOpen 里同款处理）。关闭时按暂停态恢复画面层。 */
function openRecDrawer() {
  try {
    $('recScrim').hidden = false;
    mpvCall('overlay', { hidden: true });
    fillChannelSelect('ruleChannel');   // 定时规则下拉（当前台/收藏/最近/央视，幂等）
    if (ruleEpgRenderer) ruleEpgRenderer();   // 节目预览
    refreshRecDrawer();
  } catch (e) { toast('录制面板打开失败：' + e.message); }
}
function closeRecDrawer() {
  closeDrawer('recScrim');
}
function setupRecording() {
  if (!REC_SUPPORT) return;
  try {
    $('stageTop').hidden = false;   // 画面上方工具条：录制任务入口

  // 保存格式 seg：录制抽屉内（设置面板里的重复入口已随死 section 移除）
  const bindSeg = (id) => {
    const seg = $(id);
    if (!seg) return;
    const syncOther = (x) => { const el = $(x); if (el) el.querySelectorAll('button').forEach((n) =>
      n.classList.toggle('on', n.dataset.v === recFormat())); };
    const sync = () => syncOther(id);
    seg.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      store.set(REC_FORMAT_KEY, b.dataset.v);
      sync();
    });
    sync();
  };
  bindSeg('recFormat');

  // 保存位置：自定义目录（系统选择面板）+ 恢复默认
  $('recPickDirBtn').addEventListener('click', async () => {
    const r = await recCall('rec-pickdir');
    if (r && r.__error) { toast('选择失败：' + r.__error); return; }
    if (r && r.dir) { toast('保存位置已更改'); refreshRecDirLabel(); }
  });
  $('recDirResetBtn').addEventListener('click', async () => {
    await recCall('rec-dir', { path: '' });
    toast('已恢复默认保存位置');
    refreshRecDirLabel();
  });

  const ruleSel = $('ruleChannel');   // v1.2.9 重写时漏了定义导致 sel 未定义崩溃（自检抓出）
  ruleSel._epgTitle = '';
  ruleSel.addEventListener('change', () => { ruleSel._epgTitle = ''; renderRuleEpg(); });
  /* 定时配置的节目预览：选频道后列出今日节目，点节目行填时间（模块级，openRecDrawer 也调用） */
  $('ruleAddBtn').addEventListener('click', async () => {
    const sel2 = $('ruleChannel');
    const chans = sel2._chans || [];
    const ch = chans.find((c) => normName(c.name) === sel2.value);
    const t = $('ruleTime').value;
    const dur = Math.max(5, +$('ruleDur').value || 30);
    const days = $('ruleDays') ? $('ruleDays').value : 'once';
    if (!ch) { toast('请先选一个频道'); return; }
    if (!t) { toast('请设置开播时间'); return; }
    // 按时间查节目表：拿节目名 + 实际起止（判断「已开播且未播完」要用 stop）
    const [hh, mm] = t.split(':').map(Number);
    const target = (() => { const d = new Date(); d.setHours(hh || 0, mm || 0, 0, 0); return d.getTime(); })();
    let epgHit = null;
    try {
      const epg = await loadEpg();
      const key = epgKey(ch.tvgId, ch.name);
      const list = epg.map.get(key) || epg.map.get(normName(ch.name)) || [];
      epgHit = list.find((p) => Math.abs(p.start - target) < 25 * 60000) || null;
    } catch (e) { /* 无节目表照常建规则 */ }
    // 标题：优先点选的节目行，其次节目表命中，最后回退频道名
    const title = sel2._epgTitle
      ? sel2._epgTitle + '（' + t + ' ' + ch.name + '）'
      : (epgHit && epgHit.title ? epgHit.title + '（' + t + ' ' + ch.name + '）' : ch.name + ' 定时录制');
    const url = chanPlayUrl(ch);   // 聚合条目没有 .url，必须从 items[].ch 取（曾因此规则 url 为空）

    // 开始时间已过：若节目大概率还在播（EPG stop 未到；无节目表时按「目标时间+录制时长」兜底），
    // 直接立即录制剩余部分到结束（用户 2026-12-01 指定）。
    // 仅一次不落规则（任务已在列表里）；每天/工作日/周末仍建规则供后续日期使用
    const passed = target <= Date.now();
    let immStop = 0;   // 立即录制的预计结束时间（epoch ms）
    if (passed) {
      if (epgHit && epgHit.stop > Date.now()) immStop = epgHit.stop;
      else if (!epgHit && target + dur * 60000 > Date.now()) immStop = target + dur * 60000;
    }
    if (immStop) {
      const remainSec = Math.round((immStop - Date.now()) / 1000) + 240;
      const [, err] = await recCreate(url, ch.name, title, Date.now(), remainSec);
      if (days !== 'once') {
        recAddRule({ channel: ch.name, url, tvgId: ch.tvgId || '', title, timeHM: t, durMin: dur, days });
      }
      toast(err ? '创建失败：' + err
        : '节目已开播，直接开始录制剩余 ' + Math.max(1, Math.round((immStop - Date.now()) / 60000)) + ' 分钟：' + title);
      refreshRecDrawer();
      if (!err) updateRecBadge();
      return;
    }

    recAddRule({ channel: ch.name, url, tvgId: ch.tvgId || '', title, timeHM: t, durMin: dur, days });
    const daysTxt = REC_DAYS_LABEL[days] || '仅一次';
    toast('已添加定时规则：' + title + '（' + daysTxt + '，到点自动录）');
    refreshRecDrawer();   // 任务列表 + 规则区一起刷新（v1.3.2 只刷规则区，列表停留旧状态）
  });

  /* 定时配置的节目预览：选频道后列出今日节目，点节目行填时间（公共渲染，openRecDrawer 也调用） */
  const renderRuleEpg = () => renderChannelEpgPreview('ruleEpg', ruleSel, (p) => {
    $('ruleTime').value = p.hm;
    ruleSel._epgTitle = p.title;
  });
  ruleEpgRenderer = renderRuleEpg;

  // 压缩开关
  const cmp = $('recCompress');
  const syncCmp = () => cmp.setAttribute('aria-checked', String(recCompress()));
  cmp.addEventListener('click', () => {
    const next = !recCompress();
    store.setBool(REC_COMPRESS_KEY, next);
    syncCmp();
    toast(next ? '录制后将自动压缩为 HEVC 1080p（体积约减半，转码需等一会）'
               : '已关闭录制后压缩，保持无损原样');
  });
  syncCmp();

  // 历史搜索
  $('recSearch').addEventListener('input', () => { refreshRecDrawer(); });

  $('recBtn').addEventListener('click', openRecDrawer);
  $('recClose').addEventListener('click', closeRecDrawer);
  $('recScrim').addEventListener('click', (e) => { if (e.target === $('recScrim')) closeRecDrawer(); });

  // 「立即录制当前台」：滑杆选时长（0=不限时长，手动点停止；30分钟~12小时离散档位）
  const REC_DUR_STEPS = [0, 30, 60, 90, 120, 180, 240, 300, 360, 480, 600, 720];
  const durLabel = (min) => min === 0
    ? '当前台 · 不限时长（点「停止」结束）'
    : min >= 60
      ? '当前台 · ' + (min % 60 === 0 ? (min / 60) + ' 小时' : Math.floor(min / 60) + ' 小时 ' + (min % 60) + ' 分')
      : '当前台 · ' + min + ' 分钟';
  const range = $('recDurRange'), durL = $('recDurLabel');
  const stepMin = () => { const v = REC_DUR_STEPS[+range.value]; return v === undefined ? 60 : v; };
  const syncDur = () => { durL.textContent = durLabel(stepMin()); };
  range.addEventListener('input', syncDur);
  syncDur();
  $('recDurGo').addEventListener('click', () => recCurrentChannel(stepMin()));

  // 徽标 20s 轮询 + 「每天」规则 60s tick（录制是原生侧的事，网页只管派发和展示）
  updateRecBadge();
  recBadgeTimer = setInterval(updateRecBadge, 20000);
  recRuleTimer = setInterval(recRuleTick, 60000);
  setTimeout(recRuleTick, 3000);
  window.__recBound = true;   // 原生启动自检读这个标记
  } catch (e) {
    toast('录制功能初始化失败：' + e.message);
    store.set(STORE_KEYS.recErr, String(e.stack || e.message));
    nativeBridge && nativeBridge.postMessage({ action: 'jslog', msg: 'setupRecording: ' + e.message });
  }
}

/* ---------- 本模块对外暴露的菜单命令（录制 / 预约） ---------- */
cmds.on('rec', openRecDrawer);
cmds.on('book', openBookDrawer);
