'use strict';
/* GUIDE-AI S2：本地全量 EPG 召回（纯函数：零 DOM、零网络、零全局状态）。
 *
 * 输入：
 *   intent   S1 解析出的 Intent（字段见 72 / 04 契约）
 *   epgRows  [{ chId, chName, cat, list: [{start, stop, title, desc}] }]
 *   now      毫秒时间戳
 *   opts     { limit }（默认 12）
 * 输出：Candidate 数组（确定性排序）
 *   { i, chId, chName, start, stop, durMin, title, cat }
 *
 * 过滤顺序：频道集合（channels normName 命中 或 channelKeywords 命中频道名/分类）
 *   → 时间窗（date + timeStart/timeEnd，缺省 now → now+24h，跨天自动顺延）
 *   → titleAny / titleExclude → 时长 durationMin ∈ [min,max]
 * 排序：标题命中 > 频道直中 > 开播更早（sort=longest 时最长优先）> 频道名序。
 * 截断到 limit 条并重新编号。 */

const GAI_RECALL_LIMIT = 12;

function gaiMinsOfDay(ts) {
  const d = new Date(ts);
  return d.getHours() * 60 + d.getMinutes();
}

function gaiDaysShift(date, now) {
  const d0 = new Date(now);
  const t0 = new Date(d0.getFullYear(), d0.getMonth(), d0.getDate()).getTime();
  if (date === 'tomorrow') return 1;
  if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
    const t = new Date(+m[1], +m[2] - 1, +m[3]).getTime();
    if (!isNaN(t)) return Math.round((t - t0) / 86400000);
  }
  return 0;
}

function gaiParseHMToMin(s) {
  if (typeof s !== 'string') return null;
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(s);
  return m ? (+m[1]) * 60 + (+m[2]) : null;
}

/* 时间窗：返回 [ws, we]（毫秒）。缺省 now → now+24h；有 date/time 时按当天（+time）铺开。 */
function gaiWindow(intent, now) {
  const hasDate = !!intent.date;
  const sMin = gaiParseHMToMin(intent.timeStart);
  const eMinRaw = gaiParseHMToMin(intent.timeEnd);
  if (!hasDate && sMin == null && eMinRaw == null) return { ws: now, we: now + 24 * 3600 * 1000 };
  const shift = gaiDaysShift(intent.date, now);
  const d = new Date(now + shift * 86400000);
  const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const startM = sMin != null ? sMin : (hasDate ? 0 : gaiMinsOfDay(now));
  let endM = eMinRaw != null ? eMinRaw : (hasDate ? 24 * 60 : startM + 24 * 60);
  if (endM <= startM) endM += 24 * 60;          // 跨零点（20:00 → 02:00）
  let ws = dayStart + startM * 60000;
  let we = dayStart + endM * 60000;
  // 没给日期、只给了时段，而该时段今天已过完 → 顺延到明天（「今晚 7 点」在晚上 10 点问）
  if (!hasDate && we <= now) { ws += 86400000; we += 86400000; }
  return { ws, we };
}

function gaiRecall(intent, epgRows, now, opts) {
  const out = [];
  if (!intent || !Array.isArray(epgRows)) return out;
  now = now || Date.now();
  const limit = Math.min(60, Math.max(1, (opts && opts.limit) || GAI_RECALL_LIMIT));
  const wantCh = (intent.channels || []).map((n) => normName(n)).filter(Boolean);
  const kw = (intent.channelKeywords || []).map((s) => String(s || '').toLowerCase()).filter(Boolean);
  const any = (intent.titleAny || []).map((s) => String(s || '').toLowerCase()).filter(Boolean);
  const exc = (intent.titleExclude || []).map((s) => String(s || '').toLowerCase()).filter(Boolean);
  const dur = intent.durationMin || {};
  const dMin = typeof dur.min === 'number' ? dur.min : null;
  const dMax = typeof dur.max === 'number' ? dur.max : null;
  const win = gaiWindow(intent, now);
  const hasChFilter = wantCh.length > 0 || kw.length > 0;

  for (const row of epgRows) {
    if (!row || !row.chName || !Array.isArray(row.list)) continue;
    const chKey = normName(row.chName);
    const chDirect = wantCh.indexOf(chKey) >= 0;
    if (hasChFilter && !chDirect) {
      if (!kw.length) continue;
      const chLow = row.chName.toLowerCase();
      const catLow = String(row.cat || '').toLowerCase();
      if (!kw.some((k) => chLow.indexOf(k) >= 0 || catLow.indexOf(k) >= 0)) continue;
    }
    for (const p of row.list) {
      if (!p || !(p.stop > p.start)) continue;
      // 时间窗：与 [ws, we] 有交集，且尚未播完
      if (!(p.stop > now && p.stop > win.ws && p.start < win.we)) continue;
      const title = String(p.title || '');
      const tLow = title.toLowerCase();
      if (any.length && !any.some((k) => tLow.indexOf(k) >= 0)) continue;
      if (exc.length && exc.some((k) => tLow.indexOf(k) >= 0)) continue;
      const durMin = Math.round((p.stop - p.start) / 60000);
      if (dMin != null && durMin < dMin) continue;
      if (dMax != null && durMin > dMax) continue;
      out.push({
        chId: row.chId || chKey,
        chName: row.chName,
        cat: row.cat || '其他',
        start: p.start,
        stop: p.stop,
        durMin,
        title,
        // 排序辅助（最终输出前删掉）：标题命中 0/1、频道直中 0/1
        _t: (any.length && any.some((k) => tLow.indexOf(k) >= 0)) ? 0 : 1,
        _c: chDirect ? 0 : 1,
      });
    }
  }
  const sortMode = intent.sort === 'longest' ? 'longest' : 'start';
  out.sort((a, b) => {
    if (a._t !== b._t) return a._t - b._t;
    if (a._c !== b._c) return a._c - b._c;
    if (sortMode === 'longest') {
      if (b.durMin !== a.durMin) return b.durMin - a.durMin;
    }
    if (a.start !== b.start) return a.start - b.start;
    if (a.chName !== b.chName) return a.chName < b.chName ? -1 : 1;
    return a.stop - b.stop;
  });
  return out.slice(0, limit).map((c, idx) => ({
    i: idx,
    chId: c.chId, chName: c.chName, cat: c.cat,
    start: c.start, stop: c.stop, durMin: c.durMin, title: c.title,
  }));
}
