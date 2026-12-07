'use strict';
/* ===== 源/EPG 的「界面层」（30-sources-domain.js 之上） =====
 *
 * 分层约定（P2）：
 *   下层 30-sources-domain.js —— 数据与业务：清单解析/源增删改/EPG 抓取/收藏历史/回看探测。
 *     不含任何 document/$() 访问，也不直接调本文件的 renderXXX 与 toast。
 *   上层 31-sources-ui.js     —— 只做 DOM 渲染与用户交互。
 *     可以随意调下层的任何函数，方向单向。
 *
 * 下层要「让人看见变化」时不再直接调 render*，而是 emit 事实事件，由本文件末尾的
 * 订阅块统一重画。这样删掉/替换整个界面层，下层照样能跑（无界面模式/单测就是这个用法）。
 *
 * 已知例外：domain 层 probeOne() 里 document.createElement('video') 是离屏探活用的
 * 媒体元素，不产生任何界面，属于「用 DOM API 的探测」而非 UI，故保留在原地。
 */
/* 画「设置 → 播放源」的源列表 */
function renderSourceList() {
  const box = $('srcList');
  if (!box) return;
  box.innerHTML = '';

  if (!state.sources.length) {
    const empty = document.createElement('div');
    empty.className = 'src-empty';
    empty.textContent = '还没有任何源。点下面添加一个自定义源，或在 sources.json 里补内置源。';
    box.appendChild(empty);
    return;
  }

  state.sources.forEach((s) => {
    const row = document.createElement('div');
    row.className = 'src-item' + (s.enabled === false ? ' off' : '');

    const main = document.createElement('div');
    main.className = 'src-main';

    const nm = document.createElement('div');
    nm.className = 'src-name';
    nm.appendChild(document.createTextNode(s.name || s.id));
    const tag = document.createElement('span');
    tag.className = 'src-tag' + (s.builtin ? '' : ' custom');
    tag.textContent = s.builtin ? '内置' : '自定义';
    nm.appendChild(tag);
    if (s.default) {
      const d = document.createElement('span');
      d.className = 'src-tag def';
      d.textContent = '默认线路';
      nm.appendChild(d);
    }

    const meta = document.createElement('div');
    meta.className = 'src-meta';
    if (s.enabled === false) {
      meta.textContent = '已停用 · 重新打开后参与聚合';
    } else {
      const n = s.channelCount ? s.channelCount + ' 个频道' : '待加载';
      meta.textContent = n + (s.url ? ' · 支持一键更新' : ' · 仅本地文件');
    }
    main.append(nm, meta);

    const ops = document.createElement('div');
    ops.className = 'src-ops';

    const sw = document.createElement('button');
    sw.className = 'switch';
    sw.setAttribute('role', 'switch');
    sw.setAttribute('aria-checked', String(s.enabled !== false));
    sw.title = s.enabled === false ? '启用这个源' : '停用这个源';
    sw.appendChild(document.createElement('span'));
    sw.addEventListener('click', () => {
      sw.disabled = true;
      toggleSource(s).catch(() => { sw.disabled = false; });
    });
    ops.appendChild(sw);

    if (!s.builtin) {
      const ops2 = document.createElement('div');
      ops2.className = 'src-ops';

      // 编辑：改名 / 换链接。走同一个表单，回填当前值
      const edit = document.createElement('button');
      edit.className = 'src-edit';
      edit.type = 'button';
      edit.textContent = '编辑';
      edit.title = '编辑「' + s.name + '」的名称或链接';
      edit.addEventListener('click', () => {
        if (typeof window.__editSource === 'function') window.__editSource(s);
      });
      ops2.appendChild(edit);

      const del = document.createElement('button');
      del.className = 'src-del';
      del.type = 'button';
      const label = () => { del.textContent = '✕'; del.classList.remove('armed'); del.title = '删除这个源'; };
      label();
      del.addEventListener('click', () => {
        if (!del.classList.contains('armed')) {
          // 第一次点：进入待确认态，3 秒内再点一次才真删
          del.classList.add('armed');
          del.textContent = '确认删除';
          del.title = '再点一次删除「' + s.name + '」';
          clearTimeout(del._t);
          del._t = setTimeout(label, 3000);
          return;
        }
        clearTimeout(del._t);
        del.disabled = true;
        removeCustomSource(s).catch(() => { del.disabled = false; label(); });
      });
      ops2.appendChild(del);
      ops.appendChild(ops2);
    }

    row.append(main, ops);
    box.appendChild(row);
  });
}

function bindSourceManager(syncers) {
  const form = $('srcForm');
  const msg = $('srcMsg');
  const nameEl = $('srcName');
  const urlEl = $('srcUrl');
  const submit = $('srcSubmit');
  const toggle = $('srcAddToggle');
  if (!form || !toggle || !submit) return;

  // 编辑态：正在改哪个源。null = 新增模式
  let editing = null;

  const setFormOpen = (open, source) => {
    form.hidden = !open;
    editing = open ? (source || null) : null;
    toggle.textContent = open ? '收起' : '＋ 添加自定义源';
    if (open) {
      msg.textContent = '';
      nameEl.value = source ? source.name : '';
      urlEl.value = source ? source.url : '';
      submit.textContent = source ? '保存' : '添加';
      nameEl.focus();
    } else {
      nameEl.value = '';
      urlEl.value = '';
      submit.textContent = '添加';
    }
  };
  toggle.addEventListener('click', () => setFormOpen(form.hidden));
  $('srcCancel').addEventListener('click', () => setFormOpen(false));
  // 行内的 ✎ 也走这个表单；渲染层通过 window.__editSource 触发
  window.__editSource = (source) => setFormOpen(true, source);

  submit.addEventListener('click', async () => {
    const name = nameEl.value.trim();
    const url = urlEl.value.trim();
    if (!name) { msg.textContent = '先给这个源起个名字'; nameEl.focus(); return; }
    if (!/^https?:\/\//i.test(url)) { msg.textContent = '链接要以 http:// 或 https:// 开头'; urlEl.focus(); return; }
    // 查重时排除自己：编辑不改链接是合法操作
    if (state.sources.some((s) => s !== editing && s.url === url)) {
      msg.textContent = '这个链接已经加过了';
      return;
    }

    submit.disabled = true;
    msg.textContent = editing && url !== editing.url ? '重新下载清单…' : '下载清单…';
    try {
      if (editing) {
        const { count, urlChanged } = await updateCustomSource(editing, name, url);
        setFormOpen(false);
        toast(urlChanged
          ? '已更新源「' + name + '」：' + count + ' 个频道'
          : '已改名「' + name + '」');
      } else {
        const n = await addCustomSource(name, url);
        setFormOpen(false);
        toast('已添加源「' + name + '」：' + n + ' 个频道');
      }
    } catch (e) {
      // 网页/PWA 最常见的失败是跨域（源站不给 Access-Control-Allow-Origin），
      // 这里把话说清楚，免得以为是链接写错了
      const text = String((e && e.message) || e);
      msg.textContent = (editing ? '保存失败：' : '添加失败：') + text +
        (/Failed to fetch|NetworkError|跨域/i.test(text) ? '（源站不允许跨域，App 内添加不受此限制）' : '');
    }
    submit.disabled = false;
  });

  renderSourceList();
  if (syncers) syncers.push(renderSourceList);
}


/* 一键更新源：只有 app 内、且至少一个源带远程地址时才出现
 *
 * 分工：原生负责下载列表 + 写文件；探活放在这里用 <video> 实测。
 * 原因：App 自己发的 http:// 请求会被 ATS 拦（-1022），而 WebKit 加载 http 媒体流是放行的；
 * 且 video 反映的是真实解码能力，比 HTTP 探活准（FLV 能返回 200 但播不了）。
 */
function setupUpdateButton() {
  const st = $('updStatus');
  // 自建源现在也带 url（服务端精选清单），一并纳入更新范围——原先按 local 排除，
  // 导致「服务端补了 CCTV-5/6，App 里永远看不到」，这是 11-24 那次事故的根因
  // 停用的源不参与：用户点「更新源」是刷新正在用的清单，没必要把 667 条的全量源也拉一遍
  const remote = enabledSources().filter((s) => s.url);

  const run = async (ev) => {
    const btnEl = ev && ev.currentTarget;
    if (btnEl) btnEl.disabled = true;
    if (!remote.length) { st.textContent = '没有可更新的远程源'; if (btnEl) btnEl.disabled = false; return; }
    const started = Date.now();
    try {
      await (nativeBridge ? runUpdate(remote, st) : runUpdateWeb(remote, st));
      st.textContent += ' · 用时 ' + Math.round((Date.now() - started) / 1000) + ' 秒';
      // 清单文件被覆盖了，聚合结果整份作废——原先走 selectSource 只重读当前源，
      // 而列表早就不看 state.channels 了，结果是「更新成功但界面还是旧频道」
      await refreshAfterSourceChange();
    } catch (e) {
      st.textContent = '更新失败：' + ((e && e.message) || e);
    }
    if (btnEl) btnEl.disabled = false;
  };

  // macOS App：设置面板触发用的隐藏按钮（原生桥 download/save 链路）
  const btn = $('update');
  if (nativeBridge && remote.length) btn.addEventListener('click', run);

  // 三端可见按钮（侧边栏底部，齿轮旁）：App 走原生桥，网页/PWA 走前端管线
  $('updSourcesBtn').addEventListener('click', run);
}

/* 轻提示：右下角浮出，4 秒淡出 */
function toast(text) {
  let el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.className = 'toast';
    document.body.appendChild(el);
  }
  el.textContent = text;
  el.classList.add('on');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('on'), 4000);
}

/* 探测本机装了哪个外部播放器，有才显示按钮，并把名字写进文案 */
async function setupExternalButton() {
  const btn = $('player');
  externalPlayers = await probePlayers();
  if (!externalPlayers.length) {
    btn.hidden = true;
    return;
  }
  btn.hidden = false;
  btn.disabled = true;
  btn.textContent = '用 ' + externalPlayers[0] + ' 打开';
  btn.title =
    '检测到：' + externalPlayers.join(' / ') + '。点一下把这个直链交给它播放，流量走你本机。';

  btn.addEventListener('click', async () => {
    const ch = state.current;
    if (!ch) return;
    btn.disabled = true;
    const used = await openInExternal(ch.url);
    btn.disabled = false;
    if (used) {
      setOverlay('已交给 ' + used, '播放器已在新窗口起播，本窗口可以留着或关掉。', false);
    } else {
      setOverlay(
        '没有可用的外部播放器',
        '装一个 IINA 或 VLC（brew install --cask iina），装好后重开本 app 即可。',
        true
      );
    }
  });
}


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

const IC_CAL = '<svg viewBox="0 0 24 24" width="10" height="10" aria-hidden="true"><path fill="currentColor" d="M19 4h-1V2h-2v2H8V2H6v2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2zm0 16H5V10h14zM5 8V6h14v2z"/></svg>';
const IC_REC = '<svg viewBox="0 0 24 24" width="10" height="10" aria-hidden="true"><circle cx="12" cy="12" r="7" fill="currentColor"/></svg>';

function epgTimelineHtml(list, canReplay, now) {
  const px = 8;
  const d = new Date(now + epgDay * 86400000);
  const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const dayEnd = dayStart + 86400000;
  const width = 1440 * px;
  let ticks = '';
  for (let m = 0; m <= 1440; m += 60) {
    const ts = dayStart + m * 60000;
    ticks += '<div class="eg-tick" style="left:' + (m * px) + 'px"><span>' + hm(ts) + '</span></div>';
  }
  let blocks = '';
  for (const p of list) {
    if (p.stop <= dayStart || p.start >= dayEnd) continue;
    const left = Math.max(0, (p.start - dayStart) / 60000 * px);
    const right = Math.min(width, (p.stop - dayStart) / 60000 * px);
    const w = right - left;
    if (w < 8) continue;
    const cls = p.stop <= now ? 'past' : (p.start <= now ? 'now' : 'next');
    const live = cls === 'now' ? '<span class="eg-live">● 正在播放</span>' : '';
    const replayTag = cls === 'past' && canReplay ? '<span class="epg-tag re">回看</span>' : '';
    let bar = '';
    if (cls === 'now') {
      const pct = Math.max(0, Math.min(100, ((now - p.start) / (p.stop - p.start)) * 100));
      bar = '<div class="tl-bar"><i data-s="' + p.start + '" data-e="' + p.stop + '" style="width:' + pct.toFixed(1) + '%"></i></div>';
    }
    const ops = (cls !== 'past' && w > 72) ? '<span class="tl-ops">' +
      '<button class="tl-ic" data-act="book" title="预约：到点自动切台播放">' + IC_CAL + '</button>' +
      (REC_SUPPORT ? '<button class="tl-ic" data-act="rec" title="录制这一档节目">' + IC_REC + '</button>' : '') +
      '</span>' : '';
    blocks += '<div class="eg-block tl-block ' + cls + (ops ? ' has-ops' : '') + '" style="left:' + left.toFixed(0) + 'px;width:' + Math.max(6, w - 3).toFixed(0) + 'px"' +
      ' data-s="' + p.start + '" data-e="' + p.stop + '" data-t="' + escapeHtml(p.title || '') + '"' +
      ' title="' + escapeHtml(hm(p.start) + '–' + hm(p.stop) + ' ' + (p.title || '') + (p.desc ? '\n' + p.desc : '')) + '">' +
      live +
      '<div class="tl-time">' + hm(p.start) + '–' + hm(p.stop) + '</div>' +
      '<div class="tl-title">' + replayTag + escapeHtml(p.title || '—') + '</div>' +
      bar + ops + '</div>';
  }
  let line = '';
  if (now >= dayStart && now < dayEnd) {
    line = '<div class="eg-nowline tl-nowline" style="left:' + ((now - dayStart) / 60000 * px).toFixed(1) + 'px"></div>';
  }
  return '<div class="epg-tl" id="epgTl"><div class="epg-tl-track" style="width:' + width + 'px">' +
    '<div class="epg-tl-scale">' + ticks + '</div>' +
    '<div class="epg-tl-row">' + blocks + '</div>' + line + '</div></div>';
}

function epgTimelineBind(box, ch, canReplay) {
  const tl = box.querySelector('#epgTl');
  if (!tl) return;
  tl.addEventListener('click', async (e) => {
    // 快捷图标：预约 / 录制（直接执行，不弹详情）
    const ic = e.target.closest('.tl-ic');
    if (ic) {
      e.stopPropagation();
      const block = ic.closest('.eg-block');
      const start = +block.dataset.s, stop = +block.dataset.e, title = block.dataset.t || '';
      if (ic.dataset.act === 'book') { bookQuick(ch, { start, stop, title }); return; }
      if (ic.dataset.act === 'rec' && REC_SUPPORT) {
        const url = resolvePlayUrl(ch.url);
        const [, err] = await recCreate(url, ch.name, title, start - 120000, (stop - start) / 1000 + 240);
        toast(err ? '创建失败：' + err : '已创建录制：' + title);
      }
      return;
    }
    const block = e.target.closest('.eg-block');
    if (!block) return;
    const start = +block.dataset.s, stop = +block.dataset.e;
    if (stop <= Date.now()) {
      if (canReplay) {
        playChannel(Object.assign({}, ch, { url: catchupUrl(ch, start, stop) }), state.activeSource, true);
        setOverlay('回看中', hm(start) + '–' + hm(stop) + ' · ' + ch.name, false);
      } else toast('该频道不支持回看');
      return;
    }
    if (start > Date.now()) { bookQuick(ch, { start, stop, title: block.dataset.t || '' }); return; }
    // 正在播：切到这个台
    playChannel(ch, state.activeSource);
  });
}

let epgSeq = 0;
let epgDay = 0;   // 节目单日期偏移：0=今天，1..6=未来几天（XMLTV 预载窗口 6 天）

function epgDayLabel(offset) {
  const d = new Date(Date.now() + offset * 86400000);
  const prefix = offset === 0 ? '今天 ' : offset === 1 ? '明天 ' : '';
  return prefix + d.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' }) +
    ' 周' + '日一二三四五六'[d.getDay()];
}

/* 按日期偏移过滤节目（offset=0 保持整档含过去 12h，回看依赖它） */
function epgDayList(list, offset) {
  if (!offset) return list;
  const d = new Date(Date.now() + offset * 86400000);
  const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const dayEnd = dayStart + 86400000;
  return list.filter((p) => p.start < dayEnd && p.stop > dayStart);
}

async function renderEpg() {
  const box = $('epg');
  if (!box || box.hidden) return;
  const cur = state.current;
  if (!cur) { box.innerHTML = '<div class="epg-empty">选择频道后显示节目单</div>'; return; }
  const seq = ++epgSeq;
  box.innerHTML = '<div class="epg-head"><span>节目单 · ' + escapeHtml(cur.name) +
    '</span><span class="epg-sub">加载中…</span></div>';
  let epg;
  try {
    epg = await loadEpg();
  } catch (e) {
    if (seq === epgSeq) {
      box.innerHTML = '<div class="epg-head"><span>节目单</span><span class="epg-sub">加载失败 ' +
        escapeHtml(String(e.message || e)) + '</span></div>';
    }
    return;
  }
  if (seq !== epgSeq) return;
  // 匹配两级：先 tvg-id（清单里已对齐 fanmingming e.xml 的 id，如 CCTV1综合→CCTV1），
  // 再退频道显示名（卫视类两者本就一致；4K 后缀会被 normName 归一化掉）
  const list = epgListFor(cur);
  if (!list.length) {
    box.innerHTML = '<div class="epg-head"><span>节目单 · ' + escapeHtml(cur.name) +
      '</span><span class="epg-sub">暂无数据</span></div>';
    return;
  }
  const now = Date.now();
  const dayListFull = epgDayList(list, epgDay);
  const canReplay = await catchupSupported(cur);
  const declared = channelSupportsCatchup(cur);
  const hint = canReplay ? '· 点历史节目回看 / 正在播点击切台 / 未来节目点击预约'
    : (declared ? '· 该源未实现回看' : '· 该频道不支持回看');
  box.innerHTML = '<div class="epg-head"><span>节目单 · ' + escapeHtml(cur.name) + '</span>' +
    '<span class="epg-sub">' + hint + '</span></div>' +
    '<div class="epg-days">' +
    '<button class="ec-btn day-nav" id="epgDayPrev" title="前一天"' + (epgDay <= 0 ? ' disabled' : '') + '>‹</button>' +
    '<span class="epg-day-label">' + epgDayLabel(epgDay) + '</span>' +
    '<button class="ec-btn day-nav" id="epgDayNext" title="后一天"' + (epgDay >= 6 ? ' disabled' : '') + '>›</button>' +
    (epgDay > 0 ? '<button class="ec-btn day-nav" id="epgDayToday">回到今天</button>' : '') +
    '</div>' +
    epgTimelineHtml(dayListFull, canReplay, now);

  // 日期导航：0..6（XMLTV 预载窗口 [now-12h, now+6d]，未来最多 6 天）
  const nav = (delta) => {
    epgDay = Math.max(0, Math.min(6, epgDay + delta));
    renderEpg();
  };
  const prev = $('epgDayPrev'), next = $('epgDayNext'), todayBtn = $('epgDayToday');
  if (prev) prev.addEventListener('click', () => nav(-1));
  if (next) next.addEventListener('click', () => nav(1));
  if (todayBtn) todayBtn.addEventListener('click', () => { epgDay = 0; renderEpg(); });

  epgTimelineBind(box, cur, canReplay);

  // 打开时把时间轴滚到当前时刻附近（居左 1/3 处）；非今天视图停在轴头
  const tl = $('epgTl');
  if (tl) {
    const anchor = epgDay === 0
      ? (tl.querySelector('.tl-block.now')?.offsetLeft ?? (Date.now() - new Date().setHours(0, 0, 0, 0)) / 60000 * 8)
      : 0;
    tl.scrollLeft = Math.max(0, anchor - tl.clientWidth / 3);
  }

  // 「正在播放」进度条与 now 线 30s 推进（面板关了自动停）
  clearInterval(window.__epgPanelTimer);
  window.__epgPanelTimer = setInterval(() => {
    if (box.hidden || !state.current) { clearInterval(window.__epgPanelTimer); return; }
    const nowTs = Date.now();
    const bar = box.querySelector('.tl-block.now .tl-bar i');
    if (bar) {
      const p = { start: +bar.dataset.s, stop: +bar.dataset.e };
      const pct = Math.max(0, Math.min(100, ((nowTs - p.start) / (p.stop - p.start)) * 100));
      bar.style.width = pct.toFixed(1) + '%';
    }
    const line = box.querySelector('.tl-nowline');
    if (line && epgDay === 0) {
      const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
      if (nowTs >= +dayStart && nowTs < +dayStart + 86400000) {
        line.style.left = ((nowTs - +dayStart) / 60000 * 8).toFixed(1) + 'px';
      }
    }
  }, 30000);
}

const EPG_OPEN_KEY = STORE_KEYS.epgOpen;
function setupEpgPanel() {
  const box = $('epg'), btn = $('epgBtn');
  if (!box || !btn) return;
  const apply = (open) => {
    box.hidden = !open;
    btn.classList.toggle('on', open);
    store.setBool(EPG_OPEN_KEY, open);
    if (open) renderEpg();
  };
  btn.addEventListener('click', () => apply(box.hidden));
  let open = false;
  open = store.bool(EPG_OPEN_KEY);
  apply(open);
}

/* ---------- 界面层对下层事实事件的订阅（唯一重画入口） ----------

   domain 层只管把「变了」这件事广播出来，不再认识 renderGroups / renderList / toast。
   订阅放在文件末尾：脚本按 30 → 31 顺序加载，本块执行时所有 render* 都已定义。 */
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
