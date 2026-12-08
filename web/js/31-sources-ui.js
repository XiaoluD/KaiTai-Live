'use strict';
/* ---------- 分类栏 / 频道列表 + 唯一重画入口 ----------
 *
 * 2026-12-08 拆分：源管理界面 → 35-source-panel-ui.js，EPG 面板 → 36-epg-ui.js。
 * 本文件留下两件东西：
 *   ① 侧边栏的分类行与频道列表（renderGroups / renderChannelList）
 *   ② 事件订阅编排（文件末尾）：domain 层只管广播事实，这里决定「谁该重画」。
 *      订阅集中在一个地方，才不会出现「加了一处 emit，忘了某处 render」。 */

/* 侧边栏第二区：分类行（收藏 / 最近观看 / 上游分组 / 全部） */
function renderGroups() {
  const box = $('groups');
  box.innerHTML = '';

  const mk = (label, val, n) => {
    const b = document.createElement('button');
    b.className = 'gitem' + (state.activeCat === val ? ' on' : '');
    b.innerHTML =
      '<span class="gname">' + escapeHtml(label) + '</span>' +
      '<span class="gn">' + n + '</span>';
    b.addEventListener('click', () => {
      stateW.activeCat(val);
      box.querySelectorAll('.gitem').forEach((x) => x.classList.toggle('on', x === b));
      renderList();
    });
    box.appendChild(b);
  };

  mk(FAV_CAT, FAV_CAT, state.favs.length);
  // 「只看收藏」开着时，分类行数字要跟着过滤 —— 否则出现「写着最近观看 13、
  // 点进去只有 3 条」的矛盾（2026-11-30 用户反馈的正是这个）
  const favOnly = !!settings.favOnly;
  const nOf = (list) => list.filter((a) => !favOnly || isFav(a.cat, a.name)).length;
  mk(HIS_CAT, HIS_CAT, nOf(historyRows()));

  const order = categoryOrder();
  // 一次算出所有分类的「按当前过滤口径可见的条数」，选中态兜底和画行都用这一份
  const counts = new Map();
  order.forEach((c) => counts.set(c, nOf(state.aggregated.filter((a) => a.cat === c))));

  // 当前分类不可见就跳到第一个还有内容的分类。两种情况会踩到：
  // ① 源被删/停用，分类整个没了；②「只看收藏」开着，把这分类过滤成 0 条。
  // 不跳的话界面会出现「分类行里找不到选中项、列表又是空的」，用户看不出为什么。
  const isRealCat = state.activeCat && state.activeCat !== FAV_CAT && state.activeCat !== HIS_CAT;
  if (isRealCat && !(counts.get(state.activeCat) > 0)) {
    stateW.activeCat(order.find((c) => counts.get(c) > 0) || '');
  }

  order.forEach((c) => {
    const n = counts.get(c) || 0;
    if (n > 0) mk(c, c, n);
  });
  mk('全部频道', '', nOf(state.aggregated));
}

/* 列表渲染统一入口：播放源视图已移除（2026-11-30），只走跨源聚合的频道列表 */
function renderList() {
  return renderChannelList();
}

function renderChannelList() {
  const q = $('q').value.trim().toLowerCase();
  const cat = state.activeCat;
  let rows;
  if (cat === HIS_CAT) {
    rows = historyRows();
    if (q) rows = rows.filter((a) => a.name.toLowerCase().includes(q));
  } else {
    rows = state.aggregated.filter((a) => {
      if (cat === FAV_CAT ? !isFav(a.cat, a.name) : (cat && a.cat !== cat)) return false;
      if (q && !a.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }

  // 「只看收藏」：在分类/搜索的基础结果上再收敛一层（收藏分组本身已是收藏，不用再过滤）
  if (settings.favOnly && cat !== FAV_CAT) {
    rows = rows.filter((a) => isFav(a.cat, a.name));
  }

  // 「频道按名称排序」（设置开关，2026-12-01）：默认保持清单原始顺序
  if (settings.nameSort) {
    rows = [...rows].sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
  }

  // 节目搜索（2026-12-01）：频道名没命中的频道，再按节目单搜节目名。
  // 口径：正在播 + 之后开播的节目（stop > now），取每个频道最近一条命中；
  // 频道名命中的排前面，节目命中的追加在后，meta 行显示「HH:MM 节目名」。
  let progHits = [];
  if (q && state.epg) {
    const nameHit = new Set(rows.map((a) => a.cat + '|' + a.name));
    const pool = state.aggregated.filter((a) => {
      if (cat === FAV_CAT ? !isFav(a.cat, a.name) : (cat && a.cat !== cat)) return false;
      if (settings.favOnly && cat !== FAV_CAT && !isFav(a.cat, a.name)) return false;
      return !nameHit.has(a.cat + '|' + a.name);
    });
    const nowTs = Date.now();
    for (const a of pool) {
      const pick = pickDefaultItem(a);
      const key = epgKey(pick.ch.tvgId, pick.ch.name || a.name);
      const plist = state.epg.map.get(key) || state.epg.map.get(normName(a.name)) || [];
      const hit = plist.find((p) => p.stop > nowTs && p.title.toLowerCase().includes(q));
      if (hit) progHits.push({ a, hit });
      if (progHits.length >= 50) break;   // 上限：防止全网同名节目刷屏
    }
  }

  const box = $('list');
  const frag = document.createDocumentFragment();
  stateW.visibleRows([]);

  // 行构建：频道名命中与节目命中共用（metaOverride = 节目搜索时显示命中的节目信息）
  const buildRow = (a, metaOverride) => {
    const pick = pickDefaultItem(a);
    state.visibleRows.push({ ch: pick.ch, src: pick.src });
    const playing = state.current && a.items.some((it) => it.ch.url === state.current.url);

    const btn = document.createElement('button');
    btn.className = 'chan' + (playing ? ' on' : '');

    const img = document.createElement('img');
    img.alt = '';
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.style.visibility = 'hidden';
    img.addEventListener('load', () => { img.style.visibility = 'visible'; });
    // 高清台标加载失败时回退到源里带的 logo
    img.addEventListener('error', () => {
      if (a.fallbackLogo && img.dataset.stage !== 'fb') {
        img.dataset.stage = 'fb';
        img.src = a.fallbackLogo;
      } else {
        img.style.visibility = 'hidden';
      }
    });
    if (a.logo) img.src = a.logo;

    const col = document.createElement('div');
    col.className = 'col';
    const nm = document.createElement('div');
    nm.className = 'nm';
    nm.textContent = a.name;
    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = metaOverride || a.cat;   // 默认显示分类；节目命中显示「HH:MM 节目名」
    // 「正在播」进度条（IPTVnator 式规范行）：EPG 命中时显示，秒级宽度由 ticker 维护
    const progWrap = document.createElement('div');
    progWrap.className = 'prog';
    progWrap.hidden = true;
    const progFill = document.createElement('div');
    progFill.className = 'prog-fill';
    progWrap.appendChild(progFill);
    col.append(nm, meta, progWrap);

    // 收藏星标
    const fav = isFav(a.cat, a.name);
    const star = document.createElement('span');
    star.className = 'fav' + (fav ? ' on' : '');
    star.textContent = fav ? '★' : '☆';
    star.title = fav ? '取消收藏' : '收藏';
    star.addEventListener('click', (ev) => {
      ev.stopPropagation();
      toggleFav(a.cat, a.name);
    });

    btn.append(img, col, star);
    btn._row = { ch: pick.ch, cat: a.cat, meta, progWrap, progFill, override: !!metaOverride };
    if (state.epg) applyNowProgram(btn);   // EPG 已就绪则渲染时直接填当前节目
    btn.addEventListener('click', () => playChannel(pick.ch, pick.src));
    frag.appendChild(btn);
  };

  rows.forEach((a) => buildRow(a, ''));
  // 节目命中的频道追加在频道名命中之后（同频道不重复：nameHit 已排除）
  for (const { a, hit } of progHits) {
    const on = hit.start <= Date.now();
    buildRow(a, (on ? '正在播 ' : '即将播 ') + hm(hit.start) + ' ' + hit.title);
  }

  box.innerHTML = '';
  box.appendChild(frag);

  // 一条都没有时把原因说清楚。最常见的是「只看收藏」开着、当前分类里一个收藏的台都没有，
  // 光看「显示 0 / 667」完全猜不到为什么（2026-11-30 用户就是这么被卡住的）
  if (!rows.length && settings.favOnly && cat !== FAV_CAT) {
    $('count').textContent = '只看收藏已开，当前分类没有收藏的台 · 共 ' + state.aggregated.length + ' 个频道';
  } else if (!rows.length && q && !progHits.length) {
    $('count').textContent = '没有匹配「' + $('q').value.trim() + '」的频道或节目';
  } else if (q && progHits.length) {
    $('count').textContent = '频道 ' + rows.length + ' · 节目匹配 ' + progHits.length + '（正在播/即将播）';
  } else {
    $('count').textContent =
      '显示 ' + rows.length + ' / ' + state.aggregated.length + ' 个频道';
  }

  const cur = box.querySelector('.chan.on');
  if (cur) cur.scrollIntoView({ block: 'nearest' });

  startProgTicker();   // 频道行「正在播」分钟级刷新（幂等，只起一个）
}

function applyNowProgram(btn) {
  const r = btn && btn._row;
  if (!r) return;
  const np = nowProgram(r.ch);
  if (np) {
    const now = Date.now();
    const pct = Math.max(0, Math.min(100, ((now - np.start) / (np.stop - np.start)) * 100));
    r.progWrap.hidden = false;
    r.progFill.style.width = pct.toFixed(1) + '%';
    if (!r.override) r.meta.textContent = np.title + '  ' + hm(np.start) + '–' + hm(np.stop);
  } else {
    r.progWrap.hidden = true;
    if (!r.override) r.meta.textContent = r.cat;
  }
}

function startProgTicker() {
  if (window.__progTimer) return;
  const tick = () => {
    document.querySelectorAll('#list .chan').forEach(applyNowProgram);
    window.__progTimer = setTimeout(tick, 30000);
  };
  tick();
}


/* ---------- 界面层对下层事实事件的订阅（唯一重画入口） ----------

   domain 层只管把「变了」这件事广播出来，不再认识 renderGroups / renderList / toast。
   本块只**注册回调**，回调要等事件真的发生才求值——35-source-panel-ui.js 与
   36-epg-ui.js 在它之后加载，等 99-boot.js 触发 boot() 时全部脚本已就位。 */
bus.on(EV.sourcesReloaded, () => {
  renderGroups();
  renderList();
  renderSourceList();
});

bus.on(EV.prefsChanged, () => {
  renderGroups();
  renderList();
});

bus.on(EV.uiToast, (p) => {
  if (p && p.text) toast(p.text);
});

/* 切台后节目单跟着刷新（面板关闭时 renderEpg 内部直接 return，代价可忽略） */
bus.on(EV.channelSwitched, () => { renderEpg(); });
