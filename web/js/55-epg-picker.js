'use strict';
/* ---------- EPG 频道 + 节目选择器（2026-12-08 从 60-rec-book.js 独立） ----------
 * 录制抽屉的「定时规则」和预约抽屉的「新建预约」共用同一套交互：
 * 先选频道（按 当前台/收藏/最近/央视 分组），再列出该频道今日节目供点选。
 * 它不属于录制也不属于预约，两边都往下拿，所以单独一层：60-rec 与 62-book 都只引用它。 */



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

