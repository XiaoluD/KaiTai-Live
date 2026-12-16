'use strict';
/* GUIDE-AI：节目指南工作区的「预约节目表」与本地分享码（FR-4 / 03 §预约节目表）。
 *
 * 数据：只读 loadBook()，排序按 bookTargetTs(b, now) 升序、同日同刻按频道名；
 *       写一律走 saveBook()（单点广播 book:changed → 本表、网格角标、提醒抽屉自动重画）。
 * 行：第 i 行缩进 min(i,4)×18px（上下梯次依次排列 + 每行向右递增缩进），标题完整显示不截断。
 * 分享码：ID = MT-XXXX-XXXX（字符集剔除了 I/L/O/0/1）；Token = mt_ + 24 位 a-z0-9；
 *         仅本机 crypto.getRandomValues 生成、存 STORE_KEYS.guideShare，P0 不上传、不可跨设备导入。
 * 与 88 的通信走钩子变量 gbtLocateHook（88 顶层赋值），本文件不认识 88。 */

const GBT_ID_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const GBT_TOKEN_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';
const GBT_ID_RE = /^MT-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}$/;
const GBT_TOKEN_RE = /^mt_[a-z0-9]{24}$/;
const GBT_SHARE_KEY = STORE_KEYS.guideShare;
const GBT_INDENT_STEP = 18;
const GBT_INDENT_MAX = 4;
const GBT_W_REF_MIN = 90;     // 预约表行宽度满格基准（分钟）：≥90 分钟的行占满可用宽度
const GBT_W_MIN_RATIO = 0.34; // 短节目最小宽度比例（15 分钟档也不至于窄到无法读）

let gbtLocateHook = null;   // 88-guide-shell 注入：点行 → 在节目指南里定位该节目
let gbtRoot = null;         // 挂载容器（#guideBookPanel）
let gbtMounted = false;
let gbtSelKey = null;       // 选中行：normName(channel)+'|'+取整到分钟的开播毫秒

/* ---------- 随机与分享码 ---------- */

function gbtRand(chars, n) {
  const out = [];
  let c = null;
  try { c = (typeof crypto !== 'undefined' && crypto && crypto.getRandomValues) ? crypto : null; } catch (e) { c = null; }
  if (c) {
    const buf = new Uint32Array(n);
    c.getRandomValues(buf);
    for (let i = 0; i < n; i++) out.push(chars.charAt(buf[i] % chars.length));
  } else {
    for (let i = 0; i < n; i++) out.push(chars.charAt(Math.floor(Math.random() * chars.length)));
  }
  return out.join('');
}

function gbtShareGen() {
  const s = {
    v: 1,
    id: 'MT-' + gbtRand(GBT_ID_CHARS, 4) + '-' + gbtRand(GBT_ID_CHARS, 4),
    token: 'mt_' + gbtRand(GBT_TOKEN_CHARS, 24),
    createdAt: Date.now(),
    rotatedAt: null,
    server: null,
  };
  store.setJson(GBT_SHARE_KEY, s);
  return s;
}

/* 读取分享码：缺失/损坏/格式不对一律静默重新生成（不阻塞工作区） */
function gbtShareLoad() {
  const s = store.json(GBT_SHARE_KEY, null);
  if (s && s.v === 1 && typeof s.id === 'string' && GBT_ID_RE.test(s.id) &&
      typeof s.token === 'string' && GBT_TOKEN_RE.test(s.token)) return s;
  return gbtShareGen();
}

/* 重新生成：ID 与 Token 同时变化，旧 Token 立即失效 */
function gbtShareRotate() {
  const old = gbtShareLoad();
  const s = gbtShareGen();
  if (old && old.createdAt) s.createdAt = old.createdAt;
  s.rotatedAt = Date.now();
  store.setJson(GBT_SHARE_KEY, s);
  return s;
}

function gbtLegacyCopy(text) {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    if (ta.select) ta.select();
    const ok = !!(document.execCommand && document.execCommand('copy'));
    document.body.removeChild(ta);
    return ok;
  } catch (e) { return false; }
}

function gbtCopy(text, label) {
  const fallback = () => {
    if (gbtLegacyCopy(text)) toast('已复制 ' + label);
    else toast('复制失败，请手动选中文本复制');
  };
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => toast('已复制 ' + label), fallback);
      return;
    }
  } catch (e) { /* 落到同步兜底 */ }
  fallback();
}

/* ---------- 挂载与渲染 ---------- */

function gbtPaintShare() {
  const s = gbtShareLoad();
  const idEl = $('gbtShareId');
  const tkEl = $('gbtShareToken');
  if (idEl) idEl.textContent = s.id;
  if (tkEl) tkEl.textContent = s.token;
}

function gbtMount(root) {
  if (gbtMounted || !root) return;
  gbtRoot = root;
  root.innerHTML =
    '<div class="bt-head">' +
      '<div class="bt-ttl"><span class="bt-bar"></span>预约节目表<span class="bt-count" id="gbtCount">0</span>' +
        '<span class="bt-sub">按开播时间上→下梯次排列 · 点击定位</span></div>' +
      '<div class="bt-acts">' +
        '<button class="ec-btn bt-clear" id="gbtClear" type="button">清空</button>' +
        '<span class="bt-share">' +
          '<span class="bt-sh-label">分享</span>' +
          '<button class="bt-chip" id="gbtIdBtn" type="button" title="本地分享 ID（点按复制）"><span class="bt-sh-k">ID</span><code id="gbtShareId"></code></button>' +
          '<button class="bt-chip" id="gbtTokBtn" type="button" title="本地 Token（点按复制）"><span class="bt-sh-k">TOKEN</span><code id="gbtShareToken"></code></button>' +
          '<button class="bt-chip bt-regen" id="gbtRegen" type="button" title="重新生成 ID 与 Token（旧 Token 立即失效）">' + icon('refresh', 12) + '<span class="bt-sh-k">重新生成</span></button>' +
          '<button class="bt-chip bt-help" id="gbtHelpBtn" type="button" title="分享码说明" aria-label="分享码说明">' + icon('info', 12) + '</button>' +
        '</span>' +
      '</div>' +
    '</div>' +
    '<div class="bt-helpbox" id="gbtHelp" hidden>分享 ID 与 Token 仅在本机生成并保存，用于后续版本分享或导入；' +
      '当前版本尚未上传服务器，其他设备暂时无法导入，请勿把 Token 当作已生效的分享凭证。</div>' +
    '<div class="bt-empty" id="gbtEmpty">还没有预约节目 —— 在节目指南里点节目块的预约，或直接问左侧 AI「我想听音乐」</div>' +
    '<div class="bt-list" id="gbtList"></div>';
  root.addEventListener('click', gbtOnClick);
  root.addEventListener('keydown', gbtOnKey);
  gbtMounted = true;
  gbtPaintShare();
  gbtRender();
}

function gbtRender() {
  if (!gbtMounted || !gbtRoot) return;
  const now = Date.now();
  let raw = [];
  try { raw = loadBook(); } catch (e) { raw = []; }
  const list = raw.slice().sort((a, b) => {
    const ta = bookTargetTs(a, now) || 0;
    const tb = bookTargetTs(b, now) || 0;
    if (ta !== tb) return ta - tb;
    const ca = String(a.channel || ''), cb = String(b.channel || '');
    return ca < cb ? -1 : ca > cb ? 1 : 0;
  });
  const cnt = $('gbtCount');
  if (cnt) cnt.textContent = String(list.length);
  const clearBtn = $('gbtClear');
  if (clearBtn) clearBtn.disabled = !list.length;
  const empty = $('gbtEmpty');
  const box = $('gbtList');
  if (empty) empty.hidden = !!list.length;
  if (!box) return;
  box.innerHTML = list.map((b, i) => {
    const ts = bookTargetTs(b, now) || b.startTs || 0;
    const durMs = (b.stopTs && b.startTs && b.stopTs > b.startTs) ? (b.stopTs - b.startTs) : 30 * 60000;
    const durMin = Math.max(1, Math.round(durMs / 60000));
    const stopTs = ts + durMs;
    const title = b.title || ((b.channel || '预约') + ' ' + hm(ts));
    const key = normName(b.channel) + '|' + Math.round(ts / 60000);
    const on = gbtSelKey && key === gbtSelKey;
    const indent = Math.min(i, GBT_INDENT_MAX) * GBT_INDENT_STEP;
    // 方框长度由节目时长决定（用户 2026-12-16）：以 90 分钟为满格基准线性缩放，短节目下限 34%；
    // 可用宽度再扣掉梯次缩进（margin-left），长片名照旧换行完整显示、不截断。
    const ratio = Math.min(1, Math.max(GBT_W_MIN_RATIO, durMin / GBT_W_REF_MIN));
    const rec = b.days && b.days !== 'once' ? '<span class="bt-days">' + escapeHtml(REC_DAYS_LABEL[b.days] || '重复') + '</span>' : '';
    return '<div class="bt-row' + (on ? ' selected' : '') + '" data-bid="' + escapeHtml(b.id || '') + '" data-k="' + escapeHtml(key) + '"' +
      ' data-dur="' + durMin + '"' +
      ' style="margin-left:' + indent + 'px;width:calc((100% - ' + indent + 'px) * ' + ratio.toFixed(3) + ')" tabindex="0" role="button">' +
      '<div class="bt-time"><span class="bt-start">' + hm(ts) + '</span>' +
      '<span class="bt-end">至 ' + hm(stopTs) + ' · ' + durMin + ' 分钟</span></div>' +
      '<div class="bt-main"><div class="bt-title">' + escapeHtml(title) + '</div>' +
      '<div class="bt-meta"><span class="bt-ch">' + escapeHtml(b.channel || '') + '</span>' + rec + '</div></div>' +
      '<button class="bt-x" type="button" data-btdel="' + escapeHtml(b.id || '') + '" title="取消预约" aria-label="取消预约">' + icon('close', 12) + '</button>' +
      '</div>';
  }).join('');
}

/* 选中态：由外壳按「当前选中节目」同步过来（高亮对应行）；不重建 DOM */
function gbtSetSel(channel, start) {
  gbtSelKey = channel ? (normName(channel) + '|' + Math.round((start || 0) / 60000)) : null;
  if (!gbtMounted) return;
  const box = $('gbtList');
  if (!box || !box.querySelectorAll) return;
  box.querySelectorAll('.bt-row').forEach((row) => {
    row.classList.toggle('selected', !!gbtSelKey && row.dataset.k === gbtSelKey);
  });
}

function gbtOnClick(e) {
  const t = e.target;
  if (!t || !t.closest) return;
  const del = t.closest('[data-btdel]');
  if (del) {
    e.stopPropagation();
    const id = del.dataset.btdel;
    const list = loadBook();
    const idx = list.findIndex((x) => x.id === id);
    if (idx >= 0) {
      const b = list[idx];
      list.splice(idx, 1);
      saveBook(list, { source: 'guide-book', act: 'remove' });
      toast('已取消预约：' + (b.title || b.channel));
    }
    return;
  }
  const row = t.closest('.bt-row');
  if (row) {
    const list = loadBook();
    const b = list.find((x) => x.id === row.dataset.bid);
    if (b && typeof gbtLocateHook === 'function') gbtLocateHook(b);
    return;
  }
  if (t.closest('#gbtClear')) {
    if (!loadBook().length) return;
    saveBook([], { source: 'guide-book', act: 'clear' });
    toast('已清空预约节目表');
    return;
  }
  if (t.closest('#gbtIdBtn')) {
    const s = gbtShareLoad();
    gbtPaintShare();
    gbtCopy(s.id, '分享 ID');
    return;
  }
  if (t.closest('#gbtTokBtn')) {
    const s = gbtShareLoad();
    gbtPaintShare();
    gbtCopy(s.token, 'Token');
    return;
  }
  if (t.closest('#gbtRegen')) {
    gbtShareRotate();
    gbtPaintShare();
    toast('已重新生成 ID 与 Token，旧 Token 立即失效');
    return;
  }
  if (t.closest('#gbtHelpBtn')) {
    const h = $('gbtHelp');
    if (h) h.hidden = !h.hidden;
  }
}

/* 行键盘可达：Enter/Space 等同于点击（role=button） */
function gbtOnKey(e) {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const t = e.target;
  if (!t || !t.closest) return;
  const row = t.closest('.bt-row');
  if (!row) return;
  e.preventDefault();
  const list = loadBook();
  const b = list.find((x) => x.id === row.dataset.bid);
  if (b && typeof gbtLocateHook === 'function') gbtLocateHook(b);
}

/* 预约有变 → 重画本表（saveBook 单点广播；本文件只订阅） */
bus.on(EV.bookChanged, () => {
  if (gbtMounted) gbtRender();
});
