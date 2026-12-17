'use strict';
/* GUIDE-AI：节目指南左侧常驻「AI 管家栏」（FR-5 / 03 §组件规格）。
 *
 * 会话数据仍是 70-epg-ai.js 的 aiMsgs / aiSendFlow / nemo-ai-chat 存储；本文件只负责
 * 这套 DOM 的渲染与按钮动作（原 #aiScrim 抽屉仍保留旧版界面作回退，id 一个都不复用：
 * #gapMsgs / #gapInput / #gapSend / #gapHint / #gapQuick / #gapSel）。
 *
 * 与其它文件的通信：
 *   - 读 70 的 aiMsgs / aiSendFlow / loadAiCfg / aiLastText；顶层把渲染适配器挂回 70 的 aiAdapter；
 *   - 与 88 的通信走本文件声明的钩子变量 gapSelectHook / gapFoldHook（88 顶层赋值）；
 *   - 预约写入走 62 的 saveBook()（单点广播 book:changed → 86 预约表与 85 网格角标自动重画）。 */

let gapMounted = false;
let gapSelectHook = null;    // 88 注入：选中节目 {channel,start,stop,title,cat} | null
let gapFoldHook = null;      // 88 注入：折叠 AI 常驻栏（头部按钮，取代原设置齿轮）
let gapSel = null;           // 当前选中节目（含 inCat 标记：分类切换后仍保留选中）

function gapHMOf(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s == null ? '' : s).trim());
  return m ? (String(m[1]).length < 2 ? '0' + m[1] : String(m[1])) + ':' + m[2] : '';
}

/* 指令里的预约开播时刻：方案 B 校验过的带 startTs（精确）；否则按旧口径由 date+time 组装 */
function gapBookStart(b) {
  b = b || {};
  if (typeof b.startTs === 'number' && Number.isFinite(b.startTs)) return b.startTs;
  const t = gapHMOf(b.time) || '20:00';
  if (/^\d{4}-\d{2}-\d{2}$/.test(b.date || '')) {
    const d = new Date(b.date + 'T' + t + ':00');
    if (!isNaN(d)) return d.getTime();
  }
  const hmArr = t.split(':').map(Number);
  const d = new Date();
  d.setHours(hmArr[0] || 0, hmArr[1] || 0, 0, 0);
  return d.getTime();
}

function gapFindBooking(channel, start) {
  const key = normName(channel);
  return loadBook().find((x) => normName(x.channel) === key && Math.abs((x.startTs || 0) - start) < 60000) || null;
}
function gapIsBooked(channel, start) { return !!gapFindBooking(channel, start); }
function gapBookDone(b) { return gapIsBooked(b && b.channel, gapBookStart(b)); }

/* 由一条指令创建预约（指令卡与选中条共用）：返回 {ok, entry} | {ok:false, reason} */
function gapCreateBooking(b, source) {
  const channel = (b && b.channel) || '';
  const startTs = gapBookStart(b);
  const days = ['all', 'weekday', 'weekend'].indexOf(b && b.days) >= 0 ? b.days : 'once';
  const stopTs = (typeof b.stopTs === 'number' && b.stopTs > startTs) ? b.stopTs : startTs + Math.max(5, +b.durMin || 30) * 60000;
  const timeHM = hm(startTs);
  if (!channel) return { ok: false, reason: '这条指令格式不完整，没有创建' };
  if (gapIsBooked(channel, startTs)) return { ok: false, reason: '已经预约过了' };
  if (days === 'once' && startTs < Date.now() - 60000) return { ok: false, reason: '这个时间已经过去了' };
  const list = loadBook();
  const entry = {
    id: 'b' + Date.now() + Math.random().toString(36).slice(2, 6),
    seq: ++BOOK_SEQ,
    channel, tvgId: '',
    title: (b && b.title) || (channel + ' ' + hm(startTs)),
    startTs, stopTs, created: Date.now(), days, timeHM,
    via: 'ai',
  };
  list.push(entry);
  saveBook(list, { source: source || 'guide-ai', act: 'add' });
  const when = days === 'once' ? (dayLabel(startTs) + ' ' + timeHM) : ((REC_DAYS_LABEL[days] || '重复') + ' ' + timeHM);
  toast('已创建预约：' + entry.title + '（' + entry.channel + ' ' + when + ' 到点自动切台）');
  return { ok: true, entry };
}

/* ---------- 会话渲染 ---------- */

function gapRenderChat() {
  const box = $('gapMsgs');
  if (!box) return;
  if (!aiMsgs.length) {
    // 首屏引导：不写入会话存储（一问一答后才落库），只是空态占位
    box.innerHTML = '<div class="ai-msg bot dim gap-note">我是 AI 节目管家：说一句想看什么（比如「我想听音乐」），' +
      '我在这张节目单里帮你找，找到后一键切台或预约。</div>';
    return;
  }
  box.innerHTML = aiMsgs.map((m, mi) => {
    if (m.role === 'user') return '<div class="ai-msg user">' + escapeHtml(m.text) + '</div>';
    const recs = m.recs || [];
    const books = m.books || [];
    const plays = m.plays || [];
    const plain = (m.text || '')
      .replace(/<<REC>>[\s\S]*?<<END>>/g, '')
      .replace(/<<BOOK>>[\s\S]*?<<END>>/g, '')
      .replace(/<<PLAY>>[\s\S]*?<<END>>/g, '');
    let html = '<div class="ai-msg bot">' + escapeHtml(plain.trim()).replace(/\n/g, '<br>') + '</div>';
    if (recs.length) {
      html += recs.map((r, ri) => {
        const done = !!r.done;
        return '<button class="ai-rec-btn' + (done ? ' done' : '') + '" type="button" data-mi="' + mi + '" data-ri="' + ri + '"' +
          (done ? ' disabled' : '') + '>' +
          icon(done ? 'check' : 'cam', 13) + (done ? ' 已创建录制任务' : ' 创建录制：' + escapeHtml(r.title || r.channel) +
            (r.time ? '（' + escapeHtml(r.time) + '）' : '')) + '</button>';
      }).join('');
    }
    if (books.length) {
      html += books.map((b, bi) => {
        const done = gapBookDone(b);
        return '<button class="ai-rec-btn book' + (done ? ' done' : '') + '" type="button" data-mi="' + mi + '" data-bi="' + bi + '"' +
          (done ? ' disabled' : '') + '>' + icon(done ? 'check' : 'calGrid', 13) + (done ? ' 已加入预约：' : ' 创建预约：') +
          escapeHtml(b.title || b.channel) +
          (b.time ? '（' + escapeHtml(b.date || '') + ' ' + escapeHtml(b.time) +
            (b.days && b.days !== 'once' ? ' · ' + escapeHtml(REC_DAYS_LABEL[b.days] || b.days) : '') + '）' : '') + '</button>';
      }).join('');
    }
    if (plays.length) {
      html += plays.map((p, pi) => {
        const done = !!p.done;
        return '<button class="ai-rec-btn play' + (done ? ' done' : '') + '" type="button" data-mi="' + mi + '" data-pi="' + pi + '"' +
          (done ? ' disabled' : '') + '>' +
          icon(done ? 'check' : 'play', 13) + (done ? ' 已切到 ' : ' 切到 ') + escapeHtml(p.channel) + '</button>';
      }).join('');
    }
    if (m.bad) {
      html += '<div class="ai-msg bot dim">有 ' + m.bad + ' 条指令格式不对，没能变成按钮 —— 可以再问一次</div>';
    }
    (m.notes || []).forEach((n) => {
      html += '<div class="ai-msg bot dim gap-note">' + escapeHtml(n) + '</div>';
    });
    return html;
  }).join('');
  box.scrollTop = box.scrollHeight;
}

/* 指令卡按钮点击（委托绑定在 #gapMsgs 上，不随重绘丢绑） */
async function gapOnMsgClick(e) {
  const el = e.target && e.target.closest ? e.target.closest('.ai-rec-btn') : null;
  if (!el || el.disabled) return;
  const msg = aiMsgs[+el.dataset.mi] || {};
  // 1) 切台：复用「预约到点切台」那条已验证路径；hideAllDrawers 会收起工作区
  if (el.dataset.pi !== undefined) {
    const p = (msg.plays || [])[+el.dataset.pi] || {};
    const a = state.aggregated.find((x) => normName(x.name) === normName(p.channel));
    if (!a || !a.items.length) { toast('频道不在当前清单里：' + (p.channel || '')); return; }
    el.disabled = true;
    p.done = true; saveAiChat();   // 已执行态落库：重开/重画后按钮仍保持禁用
    hideAllDrawers();
    playChannel(a.items[0].ch, null, false);
    el.innerHTML = icon('check', 13) + ' 已切到 ' + escapeHtml(p.channel);
    return;
  }
  // 2) 预约：校验后的指令 或 旧口径指令都走 gapCreateBooking；成功即三端联动
  if (el.dataset.bi !== undefined) {
    const b = (msg.books || [])[+el.dataset.bi] || {};
    if (gapBookDone(b)) { toast('已经预约过了'); return; }
    const r = gapCreateBooking(b, 'guide-ai');
    if (!r.ok) { toast(r.reason || '创建失败'); return; }
    el.classList.add('done');
    el.disabled = true;
    el.innerHTML = icon('check', 13) + ' 已加入预约：' + escapeHtml(r.entry.title || r.entry.channel);
    if (typeof gapSelectHook === 'function') {
      gapSelectHook({ channel: r.entry.channel, start: r.entry.startTs, stop: r.entry.stopTs, title: r.entry.title, flash: true });
    }
    return;
  }
  // 3) 录制
  const rec = (msg.recs || [])[+el.dataset.ri] || {};
  el.disabled = true;
  const res = await recCreate(rec.url, rec.channel || '录制', rec.title || rec.channel,
    rec.startAt || Date.now(), rec.durMin ? rec.durMin * 60000 : 0);
  const err = res && res[1];
  if (err) { el.disabled = false; toast('创建失败：' + err); return; }
  rec.done = true; saveAiChat();
  el.innerHTML = icon('check', 13) + ' 已创建录制任务';
  updateRecBadge();
}

/* ---------- 选中条 ---------- */

function gapSetSelected(p) {
  gapSel = p ? Object.assign({}, p) : null;
  const bar = $('gapSel');
  if (!bar) return;
  if (!gapSel) { bar.hidden = true; bar.innerHTML = ''; return; }
  const booked = gapIsBooked(gapSel.channel, gapSel.start);
  const start = gapSel.start || 0;
  const stop = gapSel.stop || 0;
  /* 2026-12-17 选型 05「左色条」（askbar-20 原型）：三行自然流 —— 节目名 / 频道·时段 / 操作键；
     不 line-clamp、不 nowrap，缩窄只折行；操作行左对齐独立成行（不再 margin-left:auto 右飘） */
  const gsTitle = '《' + (gapSel.title || '无片名') + '》';
  bar.innerHTML =
    '<div class="gs-title" title="' + escapeHtml(gsTitle) + '">' + escapeHtml(gsTitle) + '</div>' +
    '<div class="gs-sub">' + escapeHtml(gapSel.channel || '') + ' · ' + hm(start) + '–' + hm(stop) +
      (gapSel.inCat === false ? ' · <span class="gs-warn">当前分类下不显示</span>' : '') + '</div>' +
    '<div class="gs-ops">' +
      '<button class="ec-btn' + (booked ? '' : ' book') + '" id="gapSelBook" type="button">' + (booked ? '取消预约' : '预约') + '</button>' +
      '<button class="ec-btn" id="gapSelAsk" type="button">问 AI 这个节目</button>' +
      '<button class="iconbtn gs-x" id="gapSelX" type="button" title="取消选中" aria-label="取消选中">' + icon('close', 12) + '</button>' +
    '</div>';
  bar.hidden = false;
}

function gapOnSelClick(e) {
  const t = e.target;
  if (!t || !t.closest || !gapSel) return;
  if (t.closest('#gapSelX')) {
    if (typeof gapSelectHook === 'function') gapSelectHook(null);
    else gapSetSelected(null);
    return;
  }
  if (t.closest('#gapSelAsk')) {
    const input = $('gapInput');
    if (input) {
      input.value = '《' + (gapSel.title || '') + '》' + (gapSel.channel || '') + ' ' + hm(gapSel.start) + ' 这档节目怎么样？';
      if (input.focus) input.focus();
    }
    return;
  }
  if (t.closest('#gapSelBook')) {
    if (!gapSel.channel || !gapSel.start) return;
    const exists = gapFindBooking(gapSel.channel, gapSel.start);
    if (exists) {
      const list = loadBook();
      const idx = list.findIndex((x) => x.id === exists.id);
      if (idx >= 0) {
        list.splice(idx, 1);
        saveBook(list, { source: 'guide-ai', act: 'remove' });
        toast('已取消预约：' + (exists.title || exists.channel));
      }
    } else {
      const r = gapCreateBooking({
        channel: gapSel.channel, title: gapSel.title,
        startTs: gapSel.start, stopTs: gapSel.stop,
        durMin: Math.round(((gapSel.stop || 0) - (gapSel.start || 0)) / 60000) || 30,
        days: 'once',
      }, 'guide-ai');
      if (!r.ok) toast(r.reason || '创建失败');
    }
    gapSetSelected(gapSel);   // 按钮在 预约 ↔ 取消预约 之间切换
  }
}

/* ---------- 状态 / 输入 ---------- */

function gapRefreshStatus() {
  const st = $('gapStat');
  if (!st) return;
  const cfg = loadAiCfg();
  const on = !!(cfg && cfg.url && cfg.model);
  st.textContent = on ? '在线' : '未配置';
  st.classList.toggle('on', on);
}

function gapSetHint(html) {
  const h = $('gapHint');
  if (h) h.innerHTML = html == null ? '' : String(html);
}

/* 外壳展开/重开时调用：按最新配置与预约状态重画 */
function gapRefresh() {
  if (!gapMounted) return;
  // 会话从存储恢复（旧抽屉的 loadAiChat 只在打开 #aiScrim 时调；工作区不走那条路径）
  if (!aiMsgs.length) { try { aiMsgs = loadAiChat(); } catch (e) {} }
  gapRefreshStatus();
  gapRenderChat();
  if (gapSel) gapSetSelected(gapSel);
}

function gapFocusInput() {
  const i = $('gapInput');
  if (i && i.focus) { try { i.focus(); } catch (e) {} }
}

function gapSendNow() {
  const i = $('gapInput');
  if (!i) return;
  const v = i.value;
  if (!v || !v.trim()) return;
  aiSendFlow(v);
}

function gapMount(root) {
  if (gapMounted || !root) return;
  root.innerHTML =
    '<div class="gap-head">' +
      '<span class="gap-ava">' + icon('ai', 15) + '</span>' +
      '<div class="gap-ttl"><span class="gap-name">AI 节目管家</span>' +
        '<span class="gap-stat" id="gapStat">未配置</span></div>' +
      '<button class="iconbtn gap-fold" id="gapFoldBtn" type="button" title="折叠 AI 管家栏" aria-label="折叠 AI 管家栏">' + icon('collapse', 15) + '</button>' +
    '</div>' +
    '<div class="gap-msgs" id="gapMsgs"></div>' +
    '<div class="gap-sel" id="gapSel" hidden></div>' +
    '<div class="gap-quick" id="gapQuick">' +
      '<button type="button" data-q="我想听音乐">我想听音乐</button>' +
      '<button type="button" data-q="想看电影">想看电影</button>' +
      '<button type="button" data-q="今晚有什么好看的">今晚有什么好看的</button>' +
    '</div>' +
    '<div class="gap-inputrow">' +
      '<textarea id="gapInput" class="src-input" rows="6" autocomplete="off" ' +
        'placeholder="说一句想看什么，比如「我想听音乐」「帮我约今晚 CCTV6 的电影」"></textarea>' +
    '</div>' +
    '<div class="gap-foot">' +
      '<div class="gap-status"><span class="gap-hint" id="gapHint"></span></div>' +
      '<div class="gap-foot-row">' +
        '<span class="gap-pipe" id="gapPipe">方案 B · 本机 EPG 召回 + AI 精排</span>' +
        '<button class="btn ok gap-send" id="gapSend" type="button">发送</button>' +
      '</div>' +
    '</div>';
  gapMounted = true;

  const sendBtn = $('gapSend');
  if (sendBtn) sendBtn.addEventListener('click', gapSendNow);
  const input = $('gapInput');
  if (input) {
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        if (e.isComposing || e.keyCode === 229) return;   // 中文输入法选词回车不误发
        e.preventDefault();
        gapSendNow();
      }
    });
  }
  const quick = $('gapQuick');
  if (quick) {
    quick.addEventListener('click', (e) => {
      const b = e.target && e.target.closest ? e.target.closest('button[data-q]') : null;
      if (b) aiSendFlow(b.dataset.q);
    });
  }
  const hint = $('gapHint');
  if (hint) {
    hint.addEventListener('click', (e) => {
      if (e.target && e.target.closest && e.target.closest('[data-retry]') && aiLastText) aiSendFlow(aiLastText);
    });
  }
  const msgs = $('gapMsgs');
  if (msgs) msgs.addEventListener('click', gapOnMsgClick);
  const bar = $('gapSel');
  if (bar) bar.addEventListener('click', gapOnSelClick);
  const foldBtn = $('gapFoldBtn');
  if (foldBtn) foldBtn.addEventListener('click', () => { if (typeof gapFoldHook === 'function') gapFoldHook(); });

  // 会话渲染适配器：70 的 aiSendFlow 通过它把气泡/状态行/输入框指向本栏
  aiAdapter = {
    render: gapRenderChat,
    setHint: gapSetHint,
    setSendDisabled(b) { const s = $('gapSend'); if (s) s.disabled = !!b; },
    clearInput() { const i = $('gapInput'); if (i) i.value = ''; },
    restoreInput(v) { const i = $('gapInput'); if (i && !i.value) i.value = v; },
    focusInput: gapFocusInput,
    msgsEl() { return $('gapMsgs'); },
    scrollBottom() { const m = $('gapMsgs'); if (m) m.scrollTop = m.scrollHeight; },
  };
  gapRefresh();
}

/* 预约有变（指令卡 / 选中条 / 网格快捷预约 / 预约表取消 / 提醒抽屉删除）→
   刷新指令卡完成态与选中条按钮文案（幂等，不重建选区） */
bus.on(EV.bookChanged, () => {
  if (!gapMounted) return;
  if ($('gapMsgs')) gapRenderChat();
  if (gapSel) gapSetSelected(gapSel);
});
