'use strict';
/* ===== 节目报：多频道时间轴（三件套3）=====
   横轴时间 × 纵轴频道，now 线贯穿。规范学 IPTVnator multi-EPG：
   - 只渲染「当前分类 ∩ 有 EPG 数据」的频道（XMLTV 覆盖 ~112 台，避免满屏空行；上限 60 行防 DOM 爆炸）
   - 窗口化：只画时间窗 [winStart, winEnd] 内的节目块（窗口外直接不建 DOM，天然窗口化）
   - now 线 30s 刷新；点节目块 → 底部详情条（预约 / 录制 / 回看跳转） */

const EG = {
  open: false,
  day: 0,        // 0=今天 … 6（XMLTV 预载窗口）
  zoom: 0,       // 0=粗粒度 2px/min（约10.5h视野），1=细粒度 4px/min（约5h视野）
  rows: [],      // [{a, pick, list}]
  pxPerMin: 2,
  winStart: 0,
  winEnd: 0,
  seq: 0,
};

const EG_PX = [3, 6];          // 两档：px / 分钟（粗≈8h视野，细≈4h视野）
const EG_MAX_ROWS = 60;

function egPxPerMin() { return EG_PX[EG.zoom]; }

function egDayRange() {
  const d = new Date(Date.now() + EG.day * 86400000);
  const s = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return { dayStart: s, dayEnd: s + 86400000 };
}

/* 打开抽屉：收集当前分类下有 EPG 数据的频道 */
function openEpgGrid() {
  EG.open = true;
  $('epgGridScrim').hidden = false;
  $('egCatName').textContent = state.activeCat || '全部频道';
  $('egDayLabel').textContent = EG.day === 0 ? '今天' : EG.day === 1 ? '明天' : epgDayLabel(EG.day);
  renderEpgGrid();
}

function closeEpgGrid() {
  closeDrawer('epgGridScrim');
  EG.open = false;
  clearInterval(window.__egTimer);
  EG.seq++;
}

/* 收集频道行：当前分类（收藏/历史/全部照常支持）∩ EPG 有数据，截 60 行 */
function egCollectRows() {
  if (!state.epg) return [];
  const cat = state.activeCat;
  const favOnly = !!settings.favOnly;
  let rows = state.aggregated.filter((a) => {
    if (cat === FAV_CAT ? !isFav(a.cat, a.name) : (cat && a.cat !== cat)) return false;
    if (favOnly && cat !== FAV_CAT && !isFav(a.cat, a.name)) return false;
    return true;
  });
  if (cat === HIS_CAT) rows = historyRows().filter((a) => !favOnly || isFav(a.cat, a.name));
  const out = [];
  for (const a of rows) {
    const pick = pickDefaultItem(a);
    const list = epgListFor(pick.ch);
    if (list.length) out.push({ a, pick, list });
    if (out.length >= EG_MAX_ROWS) break;
  }
  return out;
}

function renderEpgGrid() {
  const grid = $('egGrid');
  if (!state.epg) {
    grid.innerHTML = '<div class="eg-empty">节目单数据加载中…（几秒后自动重试）</div>';
    setTimeout(() => { if (EG.open && state.epg) renderEpgGrid(); }, 3000);
    return;
  }
  EG.rows = egCollectRows();
  const { dayStart, dayEnd } = egDayRange();
  const now = Date.now();
  // 时间窗：今天=now-10min 起（聚焦未来，过去块不再挤在窗口左缘）；其他天=全天
  const px = egPxPerMin();
  EG.winStart = EG.day === 0 ? Math.max(dayStart, now - 10 * 60000) : dayStart;
  EG.winEnd = Math.min(dayEnd, EG.winStart + (24 * 60) / px * 60000);
  if (EG.winEnd <= EG.winStart) EG.winEnd = EG.winStart + 60000;
  const winMin = (EG.winEnd - EG.winStart) / 60000;
  const width = winMin * px;

  // 时间刻度：每 30 分钟一条（粗粒度每 60 分钟）
  const stepMin = EG.zoom === 0 ? 60 : 30;
  let ticks = '';
  for (let m = 0; m <= winMin; m += stepMin) {
    const ts = EG.winStart + m * 60000;
    ticks += '<div class="eg-tick" style="left:' + (m * px) + 'px"><span>' + hm(ts) + '</span></div>';
  }

  // 频道行（带台标：随包台标优先，失败回退源 logo，再失败隐藏留序号）
  // 按主题取地址：暗色用原图、浅色用墨色版 —— 与侧栏/网格同一份映射
  // （ink.js 挂在 window 的 ktLogoSrc；06-sources.js 已把 a.logo 本地化）。
  // 网格只在打开/重绘时求值：开着网格切主题不会即时换，重新打开即正确。
  const egLogo = (u) => (typeof ktLogoSrc === 'function' && u ? ktLogoSrc(u) : u);
  let rowsHtml = '';
  EG.rows.forEach(({ a, pick, list }, idx) => {
    let blocks = '';
    for (const p of list) {
      if (p.stop <= EG.winStart || p.start >= EG.winEnd) continue;   // 窗口外不建 DOM（窗口化）
      const left = Math.max(0, (p.start - EG.winStart) / 60000 * px);
      const right = Math.min(width, (p.stop - EG.winStart) / 60000 * px);
      const w = right - left;
      if (w < 3) continue;
      const cls = p.stop <= now ? 'past' : (p.start <= now ? 'now' : 'next');
      const live = cls === 'now' && w > 110 ? '<span class="eg-live">直播</span>' : '';
      // 快捷图标常显：预约 / 录制（块 >72px 即放，图标区 46px 常态预留，点击直接执行）
      const booked = egIsBooked(pick.ch.name, p.start);
      const ops = cls !== 'past' && w > 72 ? '<span class="eg-ops">' +
        '<button class="eg-ic' + (booked ? ' on' : '') + '" data-act="book" title="' + (booked ? '已预约' : '预约：到点自动切台播放') + '">' + IC_CAL + '</button>' +
        (recSupport() ? '<button class="eg-ic" data-act="rec" title="录制这一档节目">' + IC_REC + '</button>' : '') +
        '</span>' : '';
      blocks += '<div class="eg-block ' + cls + (ops ? ' has-ops' : '') + '" style="left:' + left.toFixed(1) + 'px;width:' + Math.max(3, w - 3).toFixed(1) + 'px"' +
        ' data-s="' + p.start + '" data-e="' + p.stop + '" data-t="' + escapeHtml(p.title || '') + '"' +
        ' data-row="' + idx + '" title="' + escapeHtml(a.name + ' ' + hm(p.start) + '–' + hm(p.stop) + ' ' + (p.title || '')) + '">' +
        live + ops + '<span class="eg-bt">' + (p.title || '') + '</span></div>';
    }
    rowsHtml += '<div class="eg-row" data-idx="' + idx + '">' +
      '<div class="eg-chan"><span class="eg-no">' + (idx + 1) + '</span>' +
      '<img class="eg-logo" alt="" loading="lazy" referrerPolicy="no-referrer"' +
      (a.logo ? ' src="' + escapeHtml(egLogo(a.logo)) + '"' : '') +
      (a.fallbackLogo ? ' data-fb="' + escapeHtml(egLogo(a.fallbackLogo)) + '"' : '') + '>' +
      '<span class="eg-cname">' + escapeHtml(a.name) + '</span></div>' +
      '<div class="eg-track" style="width:' + width + 'px">' + blocks + '</div></div>';
  });

  const nowLeft = EG.day === 0 && now >= EG.winStart && now < EG.winEnd
    ? ((now - EG.winStart) / 60000 * px).toFixed(1) : null;

  grid.style.width = (216 + width + 20) + 'px';
  grid.innerHTML =
    '<div class="eg-headrow"><div class="eg-chan eg-chan-head">频道 / 时间</div>' +
    '<div class="eg-track" style="width:' + width + 'px">' + ticks + '</div></div>' +
    rowsHtml +
    (nowLeft ? '<div class="eg-nowline" style="left:' + (216 + 10 + +nowLeft) + 'px"></div>' : '');

  // now 线 30s 推进（仅今天视图）
  clearInterval(window.__egTimer);
  if (EG.day === 0 && nowLeft) {
    window.__egTimer = setInterval(() => {
      const line = document.querySelector('#egGrid .eg-nowline');
      if (!line || !EG.open) { clearInterval(window.__egTimer); return; }
      const n = Date.now();
      if (n < EG.winStart || n >= EG.winEnd) { clearInterval(window.__egTimer); return; }
      line.style.left = (216 + 10 + (n - EG.winStart) / 60000 * egPxPerMin()).toFixed(1) + 'px';
    }, 30000);
  }

  if (!EG.rows.length) {
    grid.innerHTML = '<div class="eg-empty">当前分类的频道没有节目单数据（EPG 覆盖约 112 个主流频道，换到央视/卫视分类试试）</div>';
    return;
  }
  // 台标加载失败回退：高清图床 → 源 logo → 隐藏（留序号）
  grid.querySelectorAll('.eg-logo').forEach((img) => {
    img.addEventListener('error', () => {
      if (img.dataset.fb && img.dataset.stage !== 'fb') {
        img.dataset.stage = 'fb';
        img.src = img.dataset.fb;
      } else {
        img.classList.add('eg-logo-off');
      }
    });
  });
  // 打开即选中第一个「正在播」的节目，详情条常显（预约/录制快捷入口不用先点块）
  const firstNow = grid.querySelector('.eg-block.now');
  if (firstNow) egShowDetail(+firstNow.dataset.s, +firstNow.dataset.e, firstNow.dataset.t, +firstNow.dataset.row);
}

/* 这一档节目是否已预约（SET-VIEW 2026-12-16）：与 bookQuick 的写入口径一致 ——
   同一频道 + 开播时间 ±60s。节目块的「预约」图标与详情条按钮据此显示「已预约」。 */
function egIsBooked(chName, start) {
  try {
    if (typeof loadBook !== 'function') return false;
    return loadBook().some((b) => b.channel === chName && Math.abs((b.startTs || 0) - start) < 60000);
  } catch (e) { return false; }
}

/* 点节目块 → 底部详情条（频道/时段/简介 + 预约/录制） */
function egShowDetail(start, stop, title, rowIdx) {
  const row = EG.rows[rowIdx];
  const det = $('egDetail');
  if (!row) { det.hidden = true; return; }
  const ch = row.pick.ch;
  const past = stop <= Date.now();
  const booked = !past && egIsBooked(ch.name, start);
  det.innerHTML =
    '<div class="egd-main"><div class="egd-title">' + escapeHtml(title) +
    '<span class="egd-sub">' + escapeHtml(row.a.name) + ' · ' + hm(start) + '–' + hm(stop) +
    (past ? ' · 已播完' : '') + '</span></div>' +
    '<div class="egd-ops">' +
    (past ? '<button class="ec-btn" id="egReplay">回看</button>' : '') +
    (!past ? '<button class="ec-btn book' + (booked ? ' on' : '') + '" id="egBook">' + (booked ? '已预约' : '预约') + '</button>' : '') +
    (recSupport() && !past ? '<button class="ec-btn" id="egRec">录制</button>' : '') +
    '<button class="ec-btn" id="egWatch">看这个台</button>' +
    '</div></div>';
  det.hidden = false;
  const q = (id) => det.querySelector('#' + id);
  if (q('egReplay')) q('egReplay').addEventListener('click', () => {
    closeEpgGrid();
    playChannel(Object.assign({}, ch, { url: catchupUrl(ch, start, stop) }), row.pick.src, true);
    setOverlay('回看中', hm(start) + '–' + hm(stop) + ' · ' + ch.name, false);
  });
  if (q('egBook')) q('egBook').addEventListener('click', (e) => {
    if (egIsBooked(ch.name, start)) return;   // 已预约：不重复弹「已有预约」
    if (bookQuick(ch, { start, stop, title })) {
      e.currentTarget.textContent = '已预约';
      e.currentTarget.classList.add('on');
    }
  });
  if (q('egRec')) q('egRec').addEventListener('click', async () => {
    const url = resolvePlayUrl(ch.url);
    const [, err] = await recCreate(url, ch.name, title, start - 120000, (stop - start) / 1000 + 240);
    toast(err ? '创建失败：' + err : '已创建录制：' + title);
  });
  if (q('egWatch')) q('egWatch').addEventListener('click', () => {
    closeEpgGrid();
    playChannel(ch, row.pick.src);
  });
}

function setupEpgGrid() {
  try {
    // 2026-12-12 十三改：顶栏那颗节目指南键删了，入口改为侧栏分类区的 .qbtn[data-guide]
    // （+ ⇧⌘G + 菜单项）。⚠️ 这里**必须先取再判空**，不能直接删这一行也不能不加守卫：
    // 它在 try 块第一行，null.addEventListener 抛错会被下面的 catch 吞掉，
    // 结果是**后面一整个 try 块的绑定全部不执行** —— 关闭键、翻日键、行渲染静默失效，
    // 而控制台干干净净（2026-12-09 就是这么踩过一次）。
    const gb = $('gridBtn');
    if (gb) gb.addEventListener('click', openEpgGrid);
    $('egClose').addEventListener('click', closeEpgGrid);
    $('egDayPrev').addEventListener('click', () => {
      EG.day = Math.max(0, EG.day - 1);
      $('egDayLabel').textContent = EG.day === 0 ? '今天' : EG.day === 1 ? '明天' : epgDayLabel(EG.day);
      renderEpgGrid();
    });
    $('egDayNext').addEventListener('click', () => {
      EG.day = Math.min(6, EG.day + 1);
      $('egDayLabel').textContent = EG.day === 0 ? '今天' : EG.day === 1 ? '明天' : epgDayLabel(EG.day);
      renderEpgGrid();
    });
    $('egZoom').addEventListener('click', () => {
      EG.zoom = (EG.zoom + 1) % EG_PX.length;
      $('egZoom').textContent = EG.zoom === 0 ? '缩放：粗' : '缩放：细';
      renderEpgGrid();
    });
    $('egNowBtn').addEventListener('click', () => {
      if (EG.day !== 0) { EG.day = 0; $('egDayLabel').textContent = '今天'; renderEpgGrid(); }
      const scroll = $('egScroll');
      const now = Date.now();
      if (now >= EG.winStart && now < EG.winEnd) {
        scroll.scrollLeft = Math.max(0, (now - EG.winStart) / 60000 * egPxPerMin() - scroll.clientWidth / 3);
      }
    });
    // 节目块点击（委托：块是动态渲染的）；块内快捷图标优先处理
    $('egGrid').addEventListener('click', async (e) => {
      const ic = e.target.closest('.eg-ic');
      if (ic) {
        e.stopPropagation();
        const block = ic.closest('.eg-block');
        const row = EG.rows[+block.dataset.row];
        if (!row) return;
        const start = +block.dataset.s, stop = +block.dataset.e, title = block.dataset.t || '';
        if (ic.dataset.act === 'book') {
          const ok = bookQuick(row.pick.ch, { start, stop, title });
          if (ok) ic.classList.add('on');
          return;
        }
        if (ic.dataset.act === 'rec' && recSupport()) {
          const url = resolvePlayUrl(row.pick.ch.url);
          const [, err] = await recCreate(url, row.a.name, title, start - 120000, (stop - start) / 1000 + 240);
          toast(err ? '创建失败：' + err : '已创建录制：' + title);
        }
        return;
      }
      const block = e.target.closest('.eg-block');
      if (!block) return;
      egShowDetail(+block.dataset.s, +block.dataset.e, block.dataset.t, +block.dataset.row);
    });
  } catch (e) {
    nativeBridge && nativeBridge.postMessage({ action: 'jslog', msg: 'setupEpgGrid: ' + e.message });
  }
}
setupEpgGrid();

/* ---------- 本模块对外暴露的菜单命令 ---------- */
cmds.on('epggrid', openEpgGrid);
