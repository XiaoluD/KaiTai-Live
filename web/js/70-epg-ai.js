'use strict';
/* ---------- EPG 定时规则 ----------
 * 规则按「频道 + HH:MM + 标题」对齐：到点前先查 EPG 拿到当天的实际起止
 * （节目表每天会漂几分钟），再按 ±2 分钟缓冲派发一次性任务。
 * days: 'once'（仅一次，默认；录完自动清除）/ 'all'（每天）/ 'weekday'（周一~五）/
 * 'weekend'（周六日），规则列表里点击天数徽标循环切换。 */

function loadRecRules() {
  try { return JSON.parse(localStorage.getItem(REC_RULES_KEY) || '[]') || []; }
  catch (e) { return []; }
}
function saveRecRules(rules) {
  try { localStorage.setItem(REC_RULES_KEY, JSON.stringify(rules)); } catch (e) {}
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

/* ---------- AI 节目管家（App 内；对话式推荐 + 一句话建录制任务） ----------
 * 请求由原生 ai 桥代理（绕 CORS，OpenAI 兼容 /chat/completions）。
 * 协议：模型用 <<REC>>{json}<<END>> 标记要录的节目，前端解析成任务按钮。 */

/* 主流服务商预设（2026-12-01）：全走 OpenAI 兼容 /chat/completions，
 * 地址必须带版本段（DeepSeek 的 /anthropic 是 Claude 兼容端点，拼
 * /chat/completions 会 404 —— 用户已实测踩坑） */
const AI_PRESETS = [
  { id: 'deepseek', name: 'DeepSeek', url: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { id: 'qwen', name: '通义千问', url: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  { id: 'kimi', name: 'Kimi', url: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
  { id: 'glm', name: '智谱GLM', url: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash' },
  { id: 'openai', name: 'OpenAI', url: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { id: 'custom', name: '自定义', url: '', model: '' },
];

function loadAiCfg() {
  try { return JSON.parse(localStorage.getItem(AI_CFG_KEY) || '{}') || {}; }
  catch (e) { return {}; }
}
function saveAiCfg(cfg) {
  try { localStorage.setItem(AI_CFG_KEY, JSON.stringify(cfg)); } catch (e) {}
}

/* 给模型的节目上下文：收藏频道 + 当前台优先，最多 30 个台、未来 12 小时，
 * 每行带可录地址（resolvePlayUrl 解析过，AI 原样回传即可建任务）。 */
async function buildAIContext() {
  const now = Date.now();
  const horizon = now + 12 * 3600 * 1000;
  let epg = null;
  try { epg = await loadEpg(); } catch (e) {}
  const cur = state.current;
  const favNames = state.favs.map((k) => k.split('::').pop());
  const seen = new Set();
  const chans = [];
  const push = (c) => {
    const k = normName(c.name);
    if (!k || seen.has(k) || chans.length >= 30) return;
    seen.add(k); chans.push(c);
  };
  if (cur) push(cur);
  state.aggregated.filter((c) => favNames.includes(c.name)).forEach(push);
  state.aggregated.forEach(push);
  const lines = [];
  for (const c of chans) {
    const key = epgKey(c.tvgId, c.name);
    const list = epg ? (epg.map.get(key) || epg.map.get(normName(c.name)) || []) : [];
    const progs = list.filter((p) => p.stop > now && p.start < horizon);
    // 聚合条目没有 .url，必须走 chanPlayUrl 从 items[].ch 取（直接 c.url 曾全为 undefined，
    // 导致 AI 以为所有频道都「录不了」）
    const url = chanPlayUrl(c);
    const head = c.name + ' [url=' + url + ']';
    if (!progs.length) { lines.push(head + ': 节目表暂无'); continue; }
    lines.push(head + ': ' + progs.map((p) => hm(p.start) + '-' + hm(p.stop) + ' ' + (p.title || '?')).join('、'));
  }
  return '当前时间：' + new Date().toLocaleString('zh-CN') +
    '。用户正在看：' + (cur ? cur.name : '无') +
    '。可用频道及未来 12 小时节目表（url 为录制用地址，为空 = 该频道当前线路不支持录制，但预约播放不受影响）：\n' + lines.join('\n');
}

function aiChatRender(msgs) {
  $('aiMsgs').innerHTML = msgs.map((m, mi) => {
    if (m.role === 'user') return '<div class="ai-msg user">' + esc(m.text) + '</div>';
    // 助手消息：<<REC>>/<<BOOK>> 块解析成创建按钮，其余按纯文本显示
    const recs = m.recs || [];
    const books = m.books || [];
    const plain = (m.text || '').replace(/<<REC>>[\s\S]*?<<END>>/g, '').replace(/<<BOOK>>[\s\S]*?<<END>>/g, '');
    let html = '<div class="ai-msg bot">' + esc(plain.trim()).replace(/\n/g, '<br>') + '</div>';
    if (recs.length) {
      html += recs.map((r, ri) =>
        '<button class="ai-rec-btn" data-mi="' + mi + '" data-ri="' + ri + '">⏺ 创建录制：' + esc(r.title || r.channel) +
        (r.time ? '（' + esc(r.time) + '）' : '') + '</button>').join('');
    }
    if (books.length) {
      html += books.map((b, bi) =>
        '<button class="ai-rec-btn book" data-mi="' + mi + '" data-bi="' + bi + '">⏰ 创建预约：' + esc(b.title || b.channel) +
        (b.time ? '（' + esc(b.date || '') + ' ' + esc(b.time) + (b.days && b.days !== 'once' ? ' · ' + esc(b.days) : '') + '）' : '') + '</button>').join('');
    }
    return html;
  }).join('');
  $('aiMsgs').querySelectorAll('.ai-rec-btn').forEach((el) => {
    el.addEventListener('click', async () => {
      const msg = aiMsgs[+el.dataset.mi] || {};
      el.disabled = true;
      // 预约按钮：date+time+days 组装成 kaitai-book-list 条目（与手动添加同构）
      if (el.dataset.bi !== undefined) {
        const b = (msg.books || [])[+el.dataset.bi] || {};
        const days = ['all', 'weekday', 'weekend'].includes(b.days) ? b.days : 'once';
        const timeHM = /^\d{1,2}:\d{2}$/.test(b.time || '') ? b.time : '20:00';
        let startTs = Date.now();
        if (/^\d{4}-\d{2}-\d{2}$/.test(b.date || '')) {
          const d = new Date(b.date + 'T' + timeHM.padStart(5, '0') + ':00');
          if (!isNaN(d)) startTs = d.getTime();
        } else {
          const [hh, mm] = timeHM.split(':').map(Number);
          const d = new Date(); d.setHours(hh || 0, mm || 0, 0, 0);
          startTs = d.getTime();
        }
        const list = loadBook();
        const entry = {
          id: 'b' + Date.now() + Math.random().toString(36).slice(2, 6),
          seq: ++BOOK_SEQ,
          channel: b.channel || '', tvgId: '',
          title: b.title || (b.channel || '预约') + ' ' + hm(startTs),
          startTs, stopTs: startTs + Math.max(5, +b.durMin || 30) * 60000,
          created: Date.now(), days, timeHM,
        };
        list.push(entry);
        saveBook(list);
        el.textContent = '✓ 已创建预约任务';
        renderBookList();
        updateRecBadge();
        toast('已创建预约：' + entry.title + '（' + entry.channel + ' ' + (days === 'once' ? dayLabel(startTs) + ' ' : REC_DAYS_LABEL[days] + ' ') + timeHM + '）');
        return;
      }
      const rec = (msg.recs || [])[+el.dataset.ri] || {};
      const [, err] = await recCreate(rec.url, rec.channel || '录制', rec.title || rec.channel,
        rec.startAt || Date.now(), rec.durMin ? rec.durMin * 60000 : 0);
      if (err) { el.disabled = false; toast('创建失败：' + err); return; }
      el.textContent = '✓ 已创建录制任务';
      updateRecBadge();
    });
  });
  $('aiMsgs').scrollTop = $('aiMsgs').scrollHeight;
}

/* 会话态：文本 + REC 块都挂在 aiMsgs 各消息上，渲染和按钮引用同一份数据 */
let aiMsgs = [];
let aiBusy = false;

async function aiSendFlow(text) {
  const cfg = loadAiCfg();
  if (!cfg.url || !cfg.model) {
    $('aiHint').textContent = '请先在 设置 → AI 管家 里填写接口地址和模型名';
    return;
  }
  if (aiBusy || !text.trim()) return;
  aiBusy = true;
  $('aiHint').textContent = '';
  aiMsgs.push({ role: 'user', text: text.trim() });
  saveAiChat();
  aiChatRender(aiMsgs);
  $('aiSend').disabled = true;
  $('aiInput').value = '';
  const thinking = document.createElement('div');
  thinking.className = 'ai-msg bot dim';
  thinking.textContent = '思考中…';
  $('aiMsgs').appendChild(thinking);
  $('aiMsgs').scrollTop = $('aiMsgs').scrollHeight;

  try {
    const context = await buildAIContext();
    const sys = '你是 IPTV 应用的「AI 节目管家」。根据节目表回答用户问题、推荐节目。' +
      '介绍节目时：节目表里的信息（频道/时间/片名）必须与给出的节目表一致；' +
      '剧情、演员等背景知识可以用你自己的知识补充，但没把握就明说「我不确定」，绝不编造。' +
      '节目表里没有的深度资料（剧情简介等），如实说明拿不到，再用自己的知识尽力介绍。\n' +
      '你有两种任务能力，按用户意图选用：\n' +
      '① 录制（用户说录/录制/记下来，想存成视频文件）：输出录制指令，格式严格为：\n' +
      '<<REC>>{"channel":"频道名","title":"节目名","url":"上面给的url原样","startAt":毫秒时间戳,"durMin":分钟数,"time":"HH:MM"}<<END>>\n' +
      '录制规则：startAt = 节目开播时间减 2 分钟；durMin = 节目时长加 4 分钟；录制指令只基于节目表给出的 url；' +
      'url 为空的频道不支持录制——此时若用户主要是想看该节目，改建议预约播放。\n' +
      '② 预约播放（用户说预约/预约任务/到点自动切台/想看，不想存文件）：输出预约指令，格式严格为：\n' +
      '<<BOOK>>{"channel":"频道名","title":"节目名","date":"YYYY-MM-DD","time":"HH:MM","durMin":分钟数,"days":"once或all或weekday或weekend"}<<END>>\n' +
      '预约规则：date 用当前时间推算（今天=今天的日期）；days 缺省 once（每天/工作日/周末用 all/weekday/weekend）；' +
      'durMin = 节目时长（拿不准就 30）；预约不需要 url，任何频道都能约；' +
      '两种指令都只基于节目表里真实存在的节目，不编造；同一类任务可一次输出多条指令块。\n' +
      '回复用简体中文，简洁口语。';
    const payload = {
      model: cfg.model,
      messages: [
        { role: 'system', content: sys + '\n\n' + context },
        ...aiMsgs.slice(-8).map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.text })),
      ],
      temperature: 0.5,
    };
    const r = await recCall('ai', { url: cfg.url, apiKey: cfg.key || '', payload });
    thinking.remove();
    if (!r) throw new Error('原生桥无响应');
    if (r.__error) throw new Error(r.__error);
    let content = '';
    try {
      const j = JSON.parse(r.text);
      content = (j.choices && j.choices[0] && j.choices[0].message &&
        (j.choices[0].message.content || j.choices[0].message.reasoning_content)) || '';
      if (!content && j.error) throw new Error(j.error.message || '接口报错');
    } catch (e) {
      if (r.text && r.text.trim().startsWith('{')) throw new Error('响应解析失败');
      content = r.text || '';
    }
    // GLM 等推理模型把正文放 reasoning_content、content 为 null 的兜底已含在上面
    if (!content) throw new Error('模型返回为空');
    const recs = [];
    const re = /<<REC>>([\s\S]*?)<<END>>/g;
    let m;
    while ((m = re.exec(content))) {
      try {
        const rec = JSON.parse(m[1].trim());
        if (rec && rec.url) recs.push(rec);
      } catch (e) { /* 单块坏了不拖垮整体 */ }
    }
    const books = [];
    const reB = /<<BOOK>>([\s\S]*?)<<END>>/g;
    while ((m = reB.exec(content))) {
      try {
        const b = JSON.parse(m[1].trim());
        if (b && b.channel) books.push(b);
      } catch (e) { /* 同上 */ }
    }
    aiMsgs.push({ role: 'assistant', text: content, recs, books });
    saveAiChat();
    aiChatRender(aiMsgs);
  } catch (e) {
    thinking.remove();
    $('aiHint').textContent = '请求失败：' + ((e && e.message) || e);
  } finally {
    aiBusy = false;
    $('aiSend').disabled = false;
  }
}

/* 从接口拉模型列表（GET {base}/models）填进抽屉下拉；失败静默保留手填模型 */
async function loadAiModels(manual) {
  const cfg = loadAiCfg();
  const sel = $('aiModelSel');
  if (!cfg.url) {
    if (manual) toast('先在设置 → AI 管家 填接口地址和 Key');
    sel.innerHTML = '<option value="">模型：未配置</option>';
    return;
  }
  if (manual) toast('正在获取模型列表…');
  const r = await recCall('ai-models', { url: cfg.url, apiKey: cfg.key || '' });
  if (r && !r.__error && Array.isArray(r.models) && r.models.length) {
    const cur = cfg.model || '';
    sel.innerHTML = '<option value="">模型：' + esc(cur || '未选') + '</option>' +
      r.models.map((m) => '<option value="' + esc(m) + '"' + (m === cur ? ' selected' : '') + '>' +
        esc(m) + '</option>').join('');
    if (manual) toast('获取到 ' + r.models.length + ' 个模型');
  } else {
    const detail = r && r.__error ? '：' + r.__error.slice(0, 80) : '';
    sel.innerHTML = '<option value="">模型：' + esc(cfg.model || '未配置') + '</option>';
    if (manual) toast('获取模型列表失败' + detail);
  }
}

function setupAI() {
  if (!AI_SUPPORT) return;
  try {
    $('aiBtn').hidden = false;          // 控制条 AI 管家入口（浏览器/无支持时保持隐藏）
    $('setAiSection').hidden = false;   // 设置面板露出 AI 配置（此前漏了这行，配置区一直藏着）
    const cfg = loadAiCfg();
    const iu = $('aiUrl'), ik = $('aiKey'), im = $('aiModel');
    iu.value = cfg.url || ''; ik.value = cfg.key || ''; im.value = cfg.model || '';
    const persist = () => saveAiCfg({ url: iu.value.trim(), key: ik.value.trim(), model: im.value.trim() });

    $('aiBtn').addEventListener('click', openAiDrawer);
    $('aiClose').addEventListener('click', closeAiDrawer);
    $('aiScrim').addEventListener('click', (e) => { if (e.target === $('aiScrim')) closeAiDrawer(); });

    // ---- 设置面板：服务商预设 ----
    const presetBox = $('aiPresets');
    const syncPresets = () => {
      const cfg = loadAiCfg();
      presetBox.querySelectorAll('button').forEach((b) =>
        b.classList.toggle('on', AI_PRESETS.find((p) => p.id === b.dataset.id).url === cfg.url ||
          (b.dataset.id === 'custom' && !AI_PRESETS.some((p) => p.url && p.url === cfg.url))));
    };
    presetBox.innerHTML = AI_PRESETS.map((p) =>
      '<button data-id="' + p.id + '">' + esc(p.name) + '</button>').join('');
    presetBox.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const p = AI_PRESETS.find((x) => x.id === b.dataset.id);
      iu.value = p.url; im.value = p.model;
      persist();
      syncPresets();
      toast(p.id === 'custom' ? '已切换为自定义，填入接口地址' : '已填入 ' + p.name + ' 预设，输入 API Key 后点「测试连接」');
    });
    [iu, ik, im].forEach((el) => el.addEventListener('change', () => { persist(); syncPresets(); }));

    // ---- 设置面板：测试连接 / 保存 ----
    $('aiSaveBtn').addEventListener('click', () => { persist(); toast('AI 管家配置已保存'); });
    $('aiTestBtn').addEventListener('click', async () => {
      const st = $('aiTestStatus');
      const url = iu.value.trim(), key = ik.value.trim(), model = im.value.trim();
      if (!url || !model) { st.textContent = '✗ 请先填接口地址和模型名'; st.className = 'ai-test-status bad'; return; }
      persist();
      st.textContent = '测试中…'; st.className = 'ai-test-status';
      const t0 = Date.now();
      const r = await recCall('ai', {
        url, apiKey: key,
        payload: { model, messages: [{ role: 'user', content: '回复OK' }], max_tokens: 8 },
      });
      const ms = Date.now() - t0;
      if (!r) { st.textContent = '✗ 原生桥无响应'; st.className = 'ai-test-status bad'; return; }
      if (r.__error) { st.textContent = '✗ 失败：' + r.__error.slice(0, 160); st.className = 'ai-test-status bad'; return; }
      let ok = false;
      try {
        const j = JSON.parse(r.text);
        ok = !!(j.choices && j.choices[0] && j.choices[0].message);
        if (!ok && j.error) { st.textContent = '✗ 接口报错：' + (j.error.message || '').slice(0, 140); st.className = 'ai-test-status bad'; return; }
      } catch (e) { ok = false; }
      if (ok) { st.textContent = '✓ 连接成功 · ' + ms + 'ms · ' + model; st.className = 'ai-test-status good'; }
      else { st.textContent = '✗ 响应不是 OpenAI 兼容格式（确认地址是 /v1 而非 /anthropic 等专用端点）'; st.className = 'ai-test-status bad'; }
    });
    syncPresets();

    // ---- 抽屉：模型选择 ----
    $('aiModelRefresh').addEventListener('click', () => loadAiModels(true));
    $('aiClear').addEventListener('click', () => {
      aiMsgs = [];
      try { localStorage.removeItem(AI_CHAT_KEY); } catch (e) {}
      aiMsgs.push({ role: 'assistant', text: '已清空会话。直接问我「今晚有什么好看的」或「帮我录 XX 台的 XX」。' });
      saveAiChat();
      aiChatRender(aiMsgs);
    });
    $('aiModelSel').addEventListener('change', () => {
      const v = $('aiModelSel').value;
      if (!v) return;
      const cfg = loadAiCfg();
      saveAiCfg(Object.assign(cfg, { model: v }));
      im.value = v;
      toast('已切换模型：' + v);
    });

    $('aiQuick').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (b) aiSendFlow(b.dataset.q);
    });
    const send = () => aiSendFlow($('aiInput').value);
    $('aiSend').addEventListener('click', send);
    // textarea：Enter 发送，Shift+Enter 换行
    $('aiInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
    });
    window.__aiBound = true;   // 原生启动自检读这个标记
  } catch (e) {
    toast('AI 管家初始化失败：' + e.message);
    nativeBridge && nativeBridge.postMessage({ action: 'jslog', msg: 'setupAI: ' + e.message });
  }
}
