'use strict';
/* AI 支持标记 + 配置/会话存储键（2026-12-07 从 60-rec-book 归位：只有 AI 功能在用） */
const AI_SUPPORT = !!(nativeBridge && window.__aiSupport);
const AI_CFG_KEY = STORE_KEYS.aiCfg;
const AI_CHAT_KEY = STORE_KEYS.aiChat;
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
  return store.json(AI_CFG_KEY, {});
}
function saveAiCfg(cfg) {
  store.setJson(AI_CFG_KEY, cfg);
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
    if (m.role === 'user') return '<div class="ai-msg user">' + escapeHtml(m.text) + '</div>';
    // 助手消息：<<REC>>/<<BOOK>> 块解析成创建按钮，其余按纯文本显示
    const recs = m.recs || [];
    const books = m.books || [];
    const plain = (m.text || '').replace(/<<REC>>[\s\S]*?<<END>>/g, '').replace(/<<BOOK>>[\s\S]*?<<END>>/g, '');
    let html = '<div class="ai-msg bot">' + escapeHtml(plain.trim()).replace(/\n/g, '<br>') + '</div>';
    if (recs.length) {
      html += recs.map((r, ri) =>
        '<button class="ai-rec-btn" data-mi="' + mi + '" data-ri="' + ri + '">⏺ 创建录制：' + escapeHtml(r.title || r.channel) +
        (r.time ? '（' + escapeHtml(r.time) + '）' : '') + '</button>').join('');
    }
    if (books.length) {
      html += books.map((b, bi) =>
        '<button class="ai-rec-btn book" data-mi="' + mi + '" data-bi="' + bi + '">⏰ 创建预约：' + escapeHtml(b.title || b.channel) +
        (b.time ? '（' + escapeHtml(b.date || '') + ' ' + escapeHtml(b.time) + (b.days && b.days !== 'once' ? ' · ' + escapeHtml(b.days) : '') + '）' : '') + '</button>').join('');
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
        el.innerHTML = icon('check', 13) + ' 已创建预约任务';
        renderBookList();
        updateRecBadge();
        toast('已创建预约：' + entry.title + '（' + entry.channel + ' ' + (days === 'once' ? dayLabel(startTs) + ' ' : REC_DAYS_LABEL[days] + ' ') + timeHM + '）');
        return;
      }
      const rec = (msg.recs || [])[+el.dataset.ri] || {};
      const [, err] = await recCreate(rec.url, rec.channel || '录制', rec.title || rec.channel,
        rec.startAt || Date.now(), rec.durMin ? rec.durMin * 60000 : 0);
      if (err) { el.disabled = false; toast('创建失败：' + err); return; }
      el.innerHTML = icon('check', 13) + ' 已创建录制任务';
      updateRecBadge();
    });
  });
  $('aiMsgs').scrollTop = $('aiMsgs').scrollHeight;
}

/* 会话态：文本 + REC 块都挂在 aiMsgs 各消息上，渲染和按钮引用同一份数据 */
let aiMsgs = [];
let aiBusy = false;

/* AI 会话持久化（2026-12-01 用户要求）：重启 App 后二次打开抽屉仍能看到历史。
 * 存 localStorage，保留最近 60 条；恢复的「创建录制」按钮仍可用（rec.url 存在消息里）。 */
function saveAiChat() {
  store.setJson(AI_CHAT_KEY, aiMsgs.slice(-60));
}
function loadAiChat() {
  try {
    const a = store.json(AI_CHAT_KEY, []);
    return Array.isArray(a) ? a : [];
  } catch (e) { return []; }
}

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
    sel.innerHTML = '<option value="">模型：' + escapeHtml(cur || '未选') + '</option>' +
      r.models.map((m) => '<option value="' + escapeHtml(m) + '"' + (m === cur ? ' selected' : '') + '>' +
        escapeHtml(m) + '</option>').join('');
    if (manual) toast('获取到 ' + r.models.length + ' 个模型');
  } else {
    const detail = r && r.__error ? '：' + r.__error.slice(0, 80) : '';
    sel.innerHTML = '<option value="">模型：' + escapeHtml(cfg.model || '未配置') + '</option>';
    if (manual) toast('获取模型列表失败' + detail);
  }
}

/* AI 抽屉开关（2026-12-07 从 60-rec-book 归位：AI 界面归 AI 文件，录制文件不再认识 aiMsgs / loadAiModels） */
function openAiDrawer() {
  try {
    $('aiScrim').hidden = false;
    if (!aiMsgs.length) {
      aiMsgs = loadAiChat();   // 恢复上次会话（含可点击的创建录制按钮）
      if (!aiMsgs.length) {
        aiMsgs.push({ role: 'assistant', text: '我是你的节目管家，直接问我「今晚有什么好看的」或「帮我录 XX 台的 XX」。' });
        saveAiChat();
      }
      aiChatRender(aiMsgs);
    }
    loadAiModels(false);   // 静默刷新模型下拉；失败保留手填模型
  } catch (e) { toast('AI 管家打开失败：' + e.message); }
}
function closeAiDrawer() {
  closeDrawer('aiScrim');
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
      '<button data-id="' + p.id + '">' + escapeHtml(p.name) + '</button>').join('');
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
      if (!url || !model) { st.innerHTML = icon('close', 13) + ' 请先填接口地址和模型名'; st.className = 'ai-test-status bad'; return; }
      persist();
      st.textContent = '测试中…'; st.className = 'ai-test-status';
      const t0 = Date.now();
      const r = await recCall('ai', {
        url, apiKey: key,
        payload: { model, messages: [{ role: 'user', content: '回复OK' }], max_tokens: 8 },
      });
      const ms = Date.now() - t0;
      if (!r) { st.innerHTML = icon('close', 13) + ' 原生桥无响应'; st.className = 'ai-test-status bad'; return; }
      if (r.__error) { st.innerHTML = icon('close', 13) + ' 失败：' + esc(r.__error.slice(0, 160)); st.className = 'ai-test-status bad'; return; }
      let ok = false;
      try {
        const j = JSON.parse(r.text);
        ok = !!(j.choices && j.choices[0] && j.choices[0].message);
        if (!ok && j.error) { st.innerHTML = icon('close', 13) + ' 接口报错：' + esc((j.error.message || '').slice(0, 140)); st.className = 'ai-test-status bad'; return; }
      } catch (e) { ok = false; }
      if (ok) { st.innerHTML = icon('check', 13) + ' 连接成功 · ' + ms + 'ms · ' + esc(model); st.className = 'ai-test-status good'; }
      else { st.innerHTML = icon('close', 13) + ' 响应不是 OpenAI 兼容格式（确认地址是 /v1 而非 /anthropic 等专用端点）'; st.className = 'ai-test-status bad'; }
    });
    syncPresets();

    // ---- 抽屉：模型选择 ----
    $('aiModelRefresh').addEventListener('click', () => loadAiModels(true));
    $('aiClear').addEventListener('click', () => {
      aiMsgs = [];
      store.del(AI_CHAT_KEY);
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

/* ---------- 本模块对外暴露的菜单命令（AI 管家） ---------- */
cmds.on('ai', openAiDrawer);
