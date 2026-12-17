#!/usr/bin/env node
/* 可选主题的契约冒烟：原生 classic / 深色 focus / 影院 cinema / 卡片 card（2026-12-17）
 *
 * 背景：03 深色、05 卡片、07 影院 原本只是设计稿，用户拍板「都做成单独的主题」；
 * 07 沉浸（ambient）已在 2026-12-17 按用户「去掉沉浸主题」移除（旧配置存了 ambient 会归一落回 classic）。
 * 四个主题各自改的是整个骨架（data-layout），没有既有快照守得住，所以单独一个文件。
 * 每个主题只守「坏了会被一眼看出来」的那几件事，不抄 face-style 的像素基线：
 *
 *   原生 classic（双轨导航）
 *     1. 头顶右侧是「钉住」图钉键（.rail-pin，默认 .on / aria-pressed=true）；「频道」行头 + 源更新按钮已删；
 *     2. 竖排重排（2026-12-17 晚）：字标行下移到顶栏下沿 52–90（行高 38 · 选型 13）→ 搜索框 102–138
 *        → 分类下拉 150–186（行距统一 12）；#list 下沿 = .screen 下沿（视口高 − 60）；
 *     3. 图标轨「收藏」是爱心（不是星）；
 *     4. 收藏 / 最近与侧栏解耦：点爱心 → 切分类且中间栏常驻；再点一次 → 直接隐藏中间栏；
 *     5. 图钉：取消钉住 → 点空白自动隐藏中间栏；重新钉住 → 点空白不隐藏。
 *   深色 focus
 *     1. 强制石墨深色（theme=dark / skin=graphite），顶栏隐藏；
 *     2. 64px 图标轨仍在最左、舞台从 64 起；频道库默认藏在左缘外（visibility:hidden）；
 *     3. 点「频道库」→ 抽屉从 64 起滑出（宽 300）+ 暗幕出现；再点 / 点暗幕 / Esc 收起；
 *     4. 抽屉头顶那颗 #railToggle 在 focus 下是「关抽屉」而不是「改钉住设置」；
 *     5. 点「收藏」→ 抽屉打开 + 分类切到收藏；切回原生后 theme/skin/几何全部复位。
 *   卡片 card
 *     1. --rail-w = 324，频道库 324 宽，舞台左缘 = 64 + 324；
 *     2. #list 是两列等宽 grid + 分段胶囊（quick-row）；
 *     3. 正在播放的频道升为跨两列主卡（横向排、LIVE 角标、进度条），其余小卡竖排；
 *     4. 切回后不残留 grid。
 *   中间栏重排 + 分割线（切回原生后追加）
 *     1. 全部频道按分类分组，#list .grp-hd 组头 sticky(-2px) 吸顶、带条数；每组包 .grp；
 *     2. 播放后出现 .now-card（分类行与列表之间，左 76 / 宽 275，列表滚动时不动），
 *        含台名 / LIVE / 正在播节目 / 进度条 / 已播 N%；卡本体 12 声波（4 根渐变竖条）+ 淡红 LIVE
 *        胶囊，装饰 05 顶沿单扫（.now-card::before nowEdgeScan 2.4s，2px 光带贴顶边）；
 *     3. 分割线（2026-12-17 晚；18 日右线改渐隐）：左轨↔中栏 = 03 渐隐线（.rb-railbar::after
 *        1px 渐变，上下各 14px 淡出，右边框透明）；中栏↔主区 = 拖拽感应线 × 渐隐线：
 *        常态是一条同款渐隐线（.rail-resizer::after 1px 渐变，right 0 落在右边框槽里），
 *        悬停 9px 热区/拖拽 → 以原线为轴加粗成 3px 品牌渐隐线 + drop-shadow 辉光，::before 无把手；
 *     4. 网格形态不显示置顶卡/组头，.grp 变 display:contents。
 *   影院 cinema
 *     1. 强制暗色，顶栏隐藏，舞台铺满整窗（左缘 0）；64px 图标轨仍浮在最左；
 *     2. 频道库默认收起（淡出 + visibility:hidden）；点「频道库」→ 浮卡展开（left 72 / top 14 / 宽 300）；
 *     3. 点浮卡外空白 → 自动收起。
 *
 * 用法：node tools/smoke/layout-themes.js http://127.0.0.1:39107
 */
const { chromium, executablePath } = require('./pw-launch.js');

const BASE = process.argv[2] || 'http://127.0.0.1:39107';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
const ok = (cond, label, extra) => {
  if (!cond) fail++;
  console.log((cond ? 'OK  ' : 'FAIL') + ' ' + label + (extra !== undefined ? ' — ' + extra : ''));
};

const waitBootGone = async (page) => {
  try {
    await page.waitForFunction(() => !document.getElementById('boot'), null, { timeout: 5000 });
  } catch (_) { /* 超时继续，后面断言会如实报红 */ }
  await sleep(120);
};

/* 一次取全量：主题/皮肤/几何/抽屉/网格/设置存储 */
const probe = () => {
  const de = document.documentElement;
  const cs = getComputedStyle(de);
  const q = (s) => document.querySelector(s);
  const R = (el) => {
    if (!el) return null;
    const x = el.getBoundingClientRect();
    return { left: Math.round(x.left), top: Math.round(x.top), w: Math.round(x.width), h: Math.round(x.height) };
  };
  const rail = q('.rail');
  const rcs = rail ? getComputedStyle(rail) : null;
  const rb = q('.rb-railbar');
  const top = q('.topbar');
  const list = document.getElementById('list');
  const lcs = list ? getComputedStyle(list) : null;
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem('nemo-settings') || '{}'); } catch (_) { /* ignore */ }
  return {
    layout: de.dataset.layout || '',
    theme: de.dataset.theme || '',
    skin: de.dataset.skin || '',
    body: document.body.className,
    vw: window.innerWidth, vh: window.innerHeight, sw: de.scrollWidth,
    varRailW: Math.round(parseFloat(cs.getPropertyValue('--rail-w')) || 0),
    rail: R(rail),
    railVis: rcs ? rcs.visibility : '',
    railOp: rcs ? rcs.opacity : '',
    railBf: rcs ? rcs.backdropFilter : '',
    railRadius: rcs ? rcs.borderRadius : '',
    railBg: rcs ? rcs.backgroundColor : '',
    rb: R(rb),
    rbD: rb ? getComputedStyle(rb).display : '',
    topD: top ? getComputedStyle(top).display : 'none',
    top: R(top),
    layoutRect: R(q('.layout')),
    stage: R(q('.stage')),
    listD: lcs ? lcs.display : '',
    cols: lcs ? lcs.gridTemplateColumns : '',
    quickD: q('.quick-row') ? getComputedStyle(q('.quick-row')).display : '',
    quick: R(q('.quick-row')),
    libOpen: document.body.classList.contains('lib-open'),
    scrimHidden: document.getElementById('railScrim').hidden,
    rbOn: [...document.querySelectorAll('.rb-railbar .rb.on')].map((e) => e.id),
    cat: (typeof state === 'object' && state && state.activeCat) || '',
    pin: (() => {
      const t = document.getElementById('railToggle');
      return t ? { title: t.title, aria: t.getAttribute('aria-pressed'), on: t.classList.contains('on') } : null;
    })(),
    head: R(q('.rail-head')),
    groups: R(q('#groups')),
    search: R(q('.rail-search-row')),
    list: R(q('#list')),
    screen: R(q('.screen')),
    saved,
  };
};

(async () => {
  const browser = await chromium.launch({ executablePath, headless: true, args: ['--no-first-run'] });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.addInitScript(() => {
    try { document.cookie = 'nemo-auth-ok=ok; path=/'; } catch (_) { /* 隐私模式：下面如实失败 */ }
  });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));

  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await waitBootGone(page);

  /* 走「人真正点的路径」：设置 → 主题行 → 点按钮 → Esc 关设置 */
  const setLayout = async (v) => {
    await page.evaluate(() => { const b = document.getElementById('settingsBtn'); if (b) b.click(); });
    await sleep(480);
    await page.click(`#setLayout button[data-v="${v}"]`);
    await sleep(700);
    await page.keyboard.press('Escape');
    await sleep(380);
  };

  // ── 主题按钮本身 ──────────────────────────────────────────────────────────
  await page.evaluate(() => { const b = document.getElementById('settingsBtn'); if (b) b.click(); });
  await sleep(480);
  const segBtns = await page.evaluate(() => [...document.querySelectorAll('#setLayout button')].map((b) => `${b.dataset.v}:${b.textContent.trim()}`));
  ok(segBtns.join(',') === 'classic:原生,focus:深色,cinema:影院,card:卡片',
    '设置 → 主题行四档按钮：原生 / 深色 / 影院 / 卡片（沉浸已移除、卡片在最后）', segBtns.join(','));
  const skinLabel = await page.evaluate(() => {
    const lab = [...document.querySelectorAll('.settings .row-label')].find((e) => /配色/.test(e.textContent));
    return lab ? lab.textContent.trim().replace(/\s+/g, ' ') : '';
  });
  ok(/^原生配色/.test(skinLabel), '设置 → 外观：行名「配色」改为「原生配色」', skinLabel.slice(0, 26));
  await page.keyboard.press('Escape');
  await sleep(380);

  // ══ 原生 classic：图钉 / 下移 / 去行头 / 爱心 / 解耦 ════════════════════════
  const n0 = await page.evaluate(probe);
  const nIcons = await page.evaluate(() => {
    const inner = (sel) => { const e = document.querySelector(sel); return e ? e.innerHTML : ''; };
    return {
      pinD: inner('#railToggle svg'),
      favD: inner('#rb-fav svg'),
      upd: !!document.getElementById('updSourcesBtn') || !!document.getElementById('updStatus'),
      sub: !!document.querySelector('.rail .rail-title-sub') || !!document.querySelector('.rail .rt-txt'),
      title: (document.querySelector('.rail-head-title') || {}).textContent || '',
    };
  });
  ok(n0.layout === 'classic' && n0.pin && n0.pin.on && n0.pin.aria === 'true' && /已钉住/.test(n0.pin.title)
      && /M12 17v5/.test(nIcons.pinD),
    '原生：头顶右侧是「钉住」图钉键，默认已钉住（.rail-pin.on / aria-pressed=true / 图钉路径）',
    n0.pin ? `${n0.pin.title} / aria ${n0.pin.aria} / on ${n0.pin.on}` : '缺 #railToggle');
  ok(n0.head && n0.search && n0.groups && n0.head.top === 52 && n0.head.h === 38
      && n0.search.top - (n0.head.top + n0.head.h) === 12
      && n0.groups.top - (n0.search.top + n0.search.h) === 12,
    '原生：竖排重排 —— 字标行 52–90（选型 13 两行）→ 搜索框 102–138 → 分类下拉 150–186，行距统一 12',
    n0.head && n0.search && n0.groups
      ? `head ${n0.head.top}+${n0.head.h} / search ${n0.search.top}+${n0.search.h} / groups ${n0.groups.top}` : '');
  ok(n0.list && n0.screen && n0.list.top + n0.list.h === n0.screen.top + n0.screen.h,
    '原生：列表滚动框下沿与播放框（.screen）下沿对齐（视口高 − 60）',
    n0.list && n0.screen ? `list 底 ${n0.list.top + n0.list.h} / screen 底 ${n0.screen.top + n0.screen.h}` : '');
  ok(!nIcons.upd && !nIcons.sub && /小丑鱼.*Nemo.*v\d+\.\d+\.\d+/.test(nIcons.title),
    '原生：源更新按钮与「频道」行头已删（头顶只剩字标「小丑鱼·Nemo」+ 版本胶囊）',
    `upd ${nIcons.upd} / sub ${nIcons.sub} / title ${nIcons.title.trim()}`);
  ok(/M19 14c1\.49/.test(nIcons.favD) && !/M12 2l3\.09/.test(nIcons.favD),
    '原生：图标轨「收藏」是爱心图标（不是五角星）', nIcons.favD.slice(0, 46));

  // 收藏：与侧栏解耦 + 二次点击隐藏中间栏
  await page.click('#rb-fav');
  await sleep(260);
  const nFav = await page.evaluate(probe);
  ok(nFav.cat === '收藏' && !/rail-collapsed/.test(nFav.body) && nFav.rbOn.includes('rb-fav') && nFav.rail && nFav.rail.w === 300,
    '原生：点爱心 → 切到「收藏」、中间栏常驻', `cat ${nFav.cat} / body ${nFav.body} / rail w ${nFav.rail && nFav.rail.w}`);
  await page.click('#rb-fav');
  await sleep(280);
  const nFav2 = await page.evaluate(probe);
  ok(nFav2.cat === '收藏' && /rail-collapsed/.test(nFav2.body) && nFav2.saved.railCollapsed === true && nFav2.rail && nFav2.rail.w === 0,
    '原生：再点一次爱心 → 直接隐藏中间栏（railCollapsed=true）',
    `body ${nFav2.body} / rail w ${nFav2.rail && nFav2.rail.w} / 存储 ${nFav2.saved.railCollapsed}`);
  await page.click('#rb-list');
  await sleep(360);
  const nBack = await page.evaluate(probe);
  ok(!/rail-collapsed/.test(nBack.body) && nBack.rail && nBack.rail.w === 300,
    '原生：点「频道库」键 → 重新展开中间栏', `body ${nBack.body} / rail w ${nBack.rail && nBack.rail.w}`);
  // 分类切回「全部频道」（收藏为空，后面卡片墙要用）
  await page.evaluate(() => {
    const s = document.querySelector('.cat-sel');
    if (s) { s.value = ''; s.dispatchEvent(new Event('change', { bubbles: true })); }
  });
  await sleep(420);

  // 图钉：取消钉住 → 点空白自动隐藏；重新钉住 → 点空白不隐藏
  await page.evaluate(() => { const t = document.getElementById('railToggle'); if (t) t.click(); });
  await sleep(280);
  const u1 = await page.evaluate(probe);
  ok(/rail-unpinned/.test(u1.body) && u1.pin && u1.pin.aria === 'false' && u1.pin.on === false
      && u1.saved.railPinned === false && !/rail-collapsed/.test(u1.body) && u1.rail && u1.rail.w === 300,
    '图钉：点 #railToggle → 取消钉住（rail-unpinned / aria=false / 存储 railPinned=false），中间栏仍在',
    `body ${u1.body} / aria ${u1.pin && u1.pin.aria} / 存储 ${u1.saved.railPinned}`);
  await page.mouse.click(900, 400);
  await sleep(320);
  const u2 = await page.evaluate(probe);
  ok(/rail-unpinned/.test(u2.body) && /rail-collapsed/.test(u2.body) && u2.rail && u2.rail.w === 0,
    '图钉：未钉住时点空白 → 自动隐藏中间栏', `body ${u2.body} / rail w ${u2.rail && u2.rail.w}`);
  await page.click('#rb-list');
  await sleep(360);
  const u3 = await page.evaluate(probe);
  ok(!/rail-collapsed/.test(u3.body) && u3.rail && u3.rail.w === 300 && /rail-unpinned/.test(u3.body),
    '图钉：点「频道库」键重新展开（仍是未钉住态）', `body ${u3.body} / rail w ${u3.rail && u3.rail.w}`);
  await page.mouse.click(150, 520);
  await sleep(320);
  const u4 = await page.evaluate(probe);
  ok(!/rail-collapsed/.test(u4.body) && u4.rail && u4.rail.w === 300,
    '图钉：未钉住时点中间栏内部 → 不算空白、不收起', `body ${u4.body} / rail w ${u4.rail && u4.rail.w}`);
  await page.evaluate(() => { const t = document.getElementById('railToggle'); if (t) t.click(); });
  await sleep(280);
  const u5 = await page.evaluate(probe);
  ok(!/rail-unpinned/.test(u5.body) && u5.pin && u5.pin.aria === 'true' && u5.pin.on === true && u5.saved.railPinned === true,
    '图钉：再点 #railToggle → 重新钉住（.on / aria=true / 存储 railPinned=true）',
    `body ${u5.body} / aria ${u5.pin && u5.pin.aria} / 存储 ${u5.saved.railPinned}`);
  await page.mouse.click(900, 400);
  await sleep(320);
  const u6 = await page.evaluate(probe);
  ok(!/rail-collapsed/.test(u6.body) && u6.rail && u6.rail.w === 300,
    '图钉：已钉住时点空白 → 中间栏不隐藏', `body ${u6.body} / rail w ${u6.rail && u6.rail.w}`);

  // ══ 03 深色 focus ═════════════════════════════════════════════════════════
  await setLayout('focus');
  const f0 = await page.evaluate(probe);
  ok(f0.layout === 'focus' && f0.theme === 'dark' && f0.skin === 'graphite',
    '深色：强制石墨深色（layout=focus / theme=dark / skin=graphite）',
    `${f0.layout}/${f0.theme}/${f0.skin}`);
  ok(f0.topD === 'none' && f0.rbD !== 'none' && f0.rb && f0.rb.left === 0 && f0.rb.top === 0 && f0.rb.w === 64,
    '深色：顶栏隐藏，64px 图标轨仍在最左',
    f0.rb ? `topbar ${f0.topD} / 图标轨 ${f0.rb.left},${f0.rb.top} ${f0.rb.w}×${f0.rb.h}` : '缺图标轨');
  ok(f0.layoutRect && f0.layoutRect.left === 64 && f0.layoutRect.w === f0.vw - 64,
    '深色：舞台从图标轨右缘（64）起、铺到右缘', f0.layoutRect ? `layout ${f0.layoutRect.left} w ${f0.layoutRect.w}` : '');
  ok(!f0.libOpen && f0.railVis === 'hidden' && f0.scrimHidden,
    '深色：频道库默认藏在左缘外（visibility:hidden），无暗幕',
    `libOpen ${f0.libOpen} / vis ${f0.railVis} / opacity ${f0.railOp}`);

  await page.click('#rb-list');
  await sleep(650);
  const f1 = await page.evaluate(probe);
  ok(f1.libOpen && f1.railVis === 'visible' && f1.rail && f1.rail.left === 64 && f1.rail.w === 300 && f1.rail.top === 0 && f1.rail.h === f1.vh,
    '深色：点「频道库」→ 抽屉从 64 起滑出、宽 300 通高',
    f1.rail ? `libOpen ${f1.libOpen} / rail ${f1.rail.left},${f1.rail.top} ${f1.rail.w}×${f1.rail.h}` : '');
  ok(!f1.scrimHidden && f1.rbOn.includes('rb-list'),
    '深色：抽屉打开时暗幕出现、图标轨「频道库」高亮', `scrimHidden ${f1.scrimHidden} / on ${f1.rbOn.join(',')}`);

  // 抽屉头顶那颗 #railToggle 在 focus 下应表现为「关抽屉」，且不把 railCollapsed 设置翻掉
  await page.evaluate(() => { const t = document.getElementById('railToggle'); if (t) t.click(); });
  await sleep(600);
  const f2 = await page.evaluate(probe);
  ok(!f2.libOpen && f2.scrimHidden && f2.saved.railCollapsed === true,
    '深色：抽屉里的 #railToggle 是「关抽屉」，不翻 railCollapsed 设置',
    `libOpen ${f2.libOpen} / scrimHidden ${f2.scrimHidden} / 存储 railCollapsed ${f2.saved.railCollapsed}`);

  // 点「收藏」：抽屉打开 + 分类切到收藏
  await page.click('#rb-fav');
  await sleep(680);
  const f3 = await page.evaluate(probe);
  ok(f3.libOpen && f3.railVis === 'visible' && f3.cat === '收藏' && f3.rbOn.includes('rb-fav'),
    '深色：点「收藏」→ 抽屉打开并切到收藏分类',
    `libOpen ${f3.libOpen} / cat ${f3.cat} / on ${f3.rbOn.join(',')}`);

  // Esc 收起抽屉
  await page.keyboard.press('Escape');
  await sleep(520);
  const f4 = await page.evaluate(probe);
  ok(!f4.libOpen && f4.scrimHidden, '深色：Esc 收起抽屉', `libOpen ${f4.libOpen} / scrimHidden ${f4.scrimHidden}`);

  // 再来一次，用暗幕点击收起（补齐三条关闭路径）
  await page.click('#rb-list');
  await sleep(600);
  await page.mouse.click(900, 500);
  await sleep(520);
  const f5 = await page.evaluate(probe);
  ok(!f5.libOpen && f5.scrimHidden, '深色：点暗幕收起抽屉（不是只剩 Esc 一条路）',
    `libOpen ${f5.libOpen} / scrimHidden ${f5.scrimHidden}`);

  // ══ 05 卡片 card ══════════════════════════════════════════════════════════
  /* 深色段点过「收藏」——收藏默认是空的，不先切回「全部频道」的话卡片墙 0 张，
     下面四条会全红且看起来像卡片主题坏了（其实是用例串味了）。
     分类切换是侧栏里的 .cat-sel 下拉（value '' = 全部频道）。 */
  await page.evaluate(() => {
    const s = document.querySelector('.cat-sel');
    if (s) { s.value = ''; s.dispatchEvent(new Event('change', { bubbles: true })); }
  });
  await sleep(500);

  await setLayout('card');
  const c0 = await page.evaluate(probe);
  ok(c0.layout === 'card' && c0.varRailW === 324 && c0.rail && c0.rail.left === 64 && c0.rail.w === 324,
    '卡片：频道库 324 宽（--rail-w=324）、从图标轨右缘 64 起',
    c0.rail ? `--rail-w ${c0.varRailW} / rail ${c0.rail.left} w ${c0.rail.w}` : '');
  ok(c0.topD !== 'none' && c0.layoutRect && c0.layoutRect.left === 388 && c0.layoutRect.w === c0.vw - 388,
    '卡片：顶栏与舞台左缘 = 64 + 324 = 388', c0.layoutRect ? `topbar ${c0.topD} / layout ${c0.layoutRect.left} w ${c0.layoutRect.w}` : '');
  ok(c0.listD === 'grid', '卡片：频道列表是 grid（频道墙）', c0.listD);
  const cols0 = c0.cols.split(' ').map((x) => parseFloat(x)).filter((n) => !isNaN(n));
  ok(cols0.length === 2 && Math.abs(cols0[0] - cols0[1]) <= 1 && cols0[0] > 100,
    '卡片：两列等宽（不会一列被台名撑爆压扁另一列）', c0.cols);
  ok(c0.quickD === 'flex' && c0.quick && c0.quick.w > 200 && c0.quick.w <= 300,
    '卡片：收藏/最近 分段胶囊在 324 栏内', c0.quick ? `quick-row ${c0.quickD} w ${c0.quick.w}` : c0.quickD);
  ok(c0.saved.railCollapsed !== true, '卡片：切主题不把频道库收起设置写成 true', String(c0.saved.railCollapsed));

  const cardCards = await page.evaluate(() => {
    const l = document.getElementById('list');
    const cs = [...l.querySelectorAll('.chan')];
    const r = (el) => { const x = el.getBoundingClientRect(); return [Math.round(x.left), Math.round(x.top), Math.round(x.width), Math.round(x.height)]; };
    const one = cs.find((c) => !c.classList.contains('on')) || cs[0];
    const fav = one && one.querySelector('.fav');
    const ocs = one ? getComputedStyle(one) : null;
    const fr = fav ? fav.getBoundingClientRect() : null;
    const or = one ? one.getBoundingClientRect() : null;
    return {
      n: cs.length,
      fdir: ocs ? ocs.flexDirection : '',
      card: one ? r(one) : null,
      favTop: fr && or ? Math.round(fr.top - or.top) : -1,
      favRight: fr && or ? Math.round(or.right - fr.right) : -1,
      favVis: !!(fav && fav.offsetParent !== null),
      progD: one && one.querySelector('.prog') ? getComputedStyle(one.querySelector('.prog')).display : 'absent',
      progH: one && one.querySelector('.prog') ? Math.round(one.querySelector('.prog').getBoundingClientRect().height) : 0,
      // 未在播的小卡 Vue 根本不渲染 .live-chip —— 取不到样式按「不显示」算
      liveD: one && one.querySelector('.live-chip') ? getComputedStyle(one.querySelector('.live-chip')).display : 'absent',
    };
  });
  ok(cardCards.n >= 4 && cardCards.fdir === 'column' && cardCards.card && cardCards.card[3] >= 80 && cardCards.card[3] <= 130,
    '卡片：小卡竖向排（台标上、台名/进度下），高 80–130',
    `${cardCards.n} 张 / 方向 ${cardCards.fdir} / 首张 ${cardCards.card ? cardCards.card.join(',') : ''}`);
  ok(cardCards.favVis && cardCards.favTop >= 4 && cardCards.favTop <= 16 && cardCards.favRight >= 4 && cardCards.favRight <= 16,
    '卡片：小卡的收藏星在右上角（不压进度条）', `top ${cardCards.favTop} / right ${cardCards.favRight}`);
  ok(cardCards.progD === 'block' && cardCards.progH === 3 && cardCards.liveD !== 'block',
    '卡片：小卡有 3px 进度条、不显示 LIVE 角标（角标留给主卡）',
    `prog ${cardCards.progD} ${cardCards.progH}px / live ${cardCards.liveD}`);

  // 点一个频道 → 升为跨两列主卡
  await page.evaluate(() => { const c = document.querySelectorAll('#list .chan')[2]; if (c) c.click(); });
  await sleep(950);
  const cardOn = await page.evaluate(() => {
    const l = document.getElementById('list');
    const on = l.querySelector('.chan.on');
    const r = (el) => { if (!el) return null; const x = el.getBoundingClientRect(); return [Math.round(x.left), Math.round(x.top), Math.round(x.width), Math.round(x.height)]; };
    if (!on) return null;
    const cs = getComputedStyle(on);
    const lr = l.getBoundingClientRect();
    const img = on.querySelector('img');
    return {
      on: r(on), fdir: cs.flexDirection, order: cs.order,
      lInner: Math.round(lr.width - 4),
      img: r(img),
      liveD: on.querySelector('.live-chip') ? getComputedStyle(on.querySelector('.live-chip')).display : 'none',
      progH: on.querySelector('.prog') ? Math.round(on.querySelector('.prog').getBoundingClientRect().height) : 0,
      fav: r(on.querySelector('.fav')),
    };
  });
  ok(cardOn && cardOn.fdir === 'row' && cardOn.order === '-1' && cardOn.on[2] >= cardOn.lInner - 12,
    '卡片：点频道 → 正在播的台升为置顶主卡、跨两列、横向排',
    cardOn ? `on ${cardOn.on.join(',')} / 栏内宽 ${cardOn.lInner} / 方向 ${cardOn.fdir} / order ${cardOn.order}` : '没找到 .chan.on');
  ok(cardOn && cardOn.liveD === 'block' && cardOn.progH >= 3 && cardOn.img && cardOn.img[2] >= 60,
    '卡片：主卡显示 LIVE 角标、进度条变粗、台标放大',
    cardOn ? `live ${cardOn.liveD} / prog ${cardOn.progH}px / 台标 ${cardOn.img ? cardOn.img[2] + '×' + cardOn.img[3] : ''}` : '');

  // ══ 影院 cinema（07 沉浸已移除；影院是独立主题：画面铺满整窗 + 浮动频道库）══════
  await setLayout('cinema');
  const m0 = await page.evaluate(probe);
  ok(m0.layout === 'cinema' && m0.theme === 'dark', '影院：暗色（layout=cinema / theme=dark）', `${m0.layout}/${m0.theme}`);
  ok(m0.topD === 'none' && m0.layoutRect && m0.layoutRect.left === 0 && m0.layoutRect.w === m0.vw,
    '影院：顶栏隐藏，舞台铺满整窗（左缘 0）',
    `topbar ${m0.topD} / layout ${m0.layoutRect ? m0.layoutRect.left + ' w ' + m0.layoutRect.w : ''}`);
  ok(m0.vw === 1280 && m0.sw === m0.vw, '影院：1280 宽无横向溢出', `scrollWidth ${m0.sw}`);
  ok(m0.rb && m0.rb.left === 0 && m0.rb.top === 0 && m0.rb.w === 64 && m0.rbD !== 'none',
    '影院：64px 图标轨仍浮在最左', m0.rb ? `rb ${m0.rb.left},${m0.rb.top} ${m0.rb.w}×${m0.rb.h}` : '缺图标轨');
  ok(/rail-collapsed/.test(m0.body) && m0.railVis === 'hidden',
    '影院：频道库默认收起（淡出 + visibility:hidden）', `body ${m0.body} / vis ${m0.railVis}`);

  await page.click('#rb-list');
  await sleep(720);
  const m1 = await page.evaluate(probe);
  ok(!/rail-collapsed/.test(m1.body) && m1.railVis === 'visible' && m1.rail
      && m1.rail.left === 72 && m1.rail.top === 14 && m1.rail.w === 300 && m1.rail.h === m1.vh - 76,
    '影院：点「频道库」→ 浮卡展开（left 72 / top 14 / 宽 300 / 底让出 62 给播放条）',
    m1.rail ? `rail ${m1.rail.left},${m1.rail.top} ${m1.rail.w}×${m1.rail.h} / vis ${m1.railVis}` : '');

  await page.mouse.click(900, 500);
  await sleep(720);
  const m2 = await page.evaluate(probe);
  ok(/rail-collapsed/.test(m2.body) && m2.railVis === 'hidden',
    '影院：点浮卡外空白 → 自动收起', `body ${m2.body} / vis ${m2.railVis}`);

  // ══ 切回原生 → 中间栏重排（12 分组吸顶 + 15 正在播放置顶）+ 分割线 09 ══════════
  await setLayout('classic');
  await page.evaluate(() => {
    const s = document.querySelector('.cat-sel');
    if (s) { s.value = ''; s.dispatchEvent(new Event('change', { bubbles: true })); }
  });
  await sleep(520);
  const gs = await page.evaluate(() => {
    const list = document.getElementById('list');
    const hds = [...document.querySelectorAll('#list .grp-hd')];
    const lr = list.getBoundingClientRect();
    const groups = [...document.querySelectorAll('#list .grp')];
    list.scrollTop = 300;
    const after = hds[0] ? Math.round(hds[0].getBoundingClientRect().top) : null;
    list.scrollTop = 0;
    return {
      n: hds.length, texts: hds.map((h) => h.innerText.replace(/\s+/g, ' ')),
      pos: hds.map((h) => getComputedStyle(h).position), top: hds.map((h) => getComputedStyle(h).top),
      listTop: Math.round(lr.top), after,
      groups: groups.length, chans: list.querySelectorAll('.chan').length,
      grpWrap: groups[0] ? getComputedStyle(groups[0]).display : '',
    };
  });
  ok(gs.n >= 2 && /^央视频\s+\d+$/.test(gs.texts[0]) && gs.texts.some((x) => /^卫视\s+\d+$/.test(x)),
    '分组吸顶：全部频道按分类分组，组头带条数（央视频 N / 卫视 M）', gs.texts.join(' | '));
  ok(gs.pos.length && gs.pos.every((p) => p === 'sticky') && gs.top.every((t) => t === '-2px') && gs.after === gs.listTop,
    '分组吸顶：组头 sticky(-2px)，列表滚动 300px 后仍贴在列表上沿',
    `pos ${gs.pos.join(',')} / top ${gs.top.join(',')} / 滚动后 ${gs.after} vs listTop ${gs.listTop}`);
  ok(gs.groups === gs.n && gs.grpWrap === 'flex' && gs.chans > 50,
    '分组吸顶：每组包一层 .grp（sticky 行程限定在组内）', `groups ${gs.groups} / wrap ${gs.grpWrap} / chans ${gs.chans}`);

  // 频道行 04 淡描边轻卡（2026-12-17 用户选型）：无投影 + 淡描边 55% + 行高 56
  const c04 = await page.evaluate(() => {
    const c = document.querySelector('#list .chan:not(.on)');
    const cs = getComputedStyle(c);
    const r = c.getBoundingClientRect();
    return { shadow: cs.boxShadow, bw: cs.borderTopWidth, bc: cs.borderTopColor, bg: cs.backgroundColor,
      rad: cs.borderTopLeftRadius, h: Math.round(r.height), line: getComputedStyle(document.documentElement).getPropertyValue('--color-line').trim() };
  });
  ok(c04.shadow === 'none' && c04.bw === '1px' && /0\.55\)$/.test(c04.bc) && c04.h === 56,
    '频道行 04 淡描边轻卡：无投影 + 1px 淡描边（line 55%）+ 行高 56',
    `shadow ${c04.shadow} / border ${c04.bw} ${c04.bc} / h ${c04.h} / radius ${c04.rad}`);
  // 选中行：品牌 55% 描边 + 5% 品牌淡底（同样无投影）
  const c04on = await page.evaluate(() => {
    const c = document.querySelector('#list .chan.on');
    if (!c) return null;
    const cs = getComputedStyle(c);
    return { shadow: cs.boxShadow, bc: cs.borderTopColor, bg: cs.backgroundColor };
  });

  // 播放第 3 个频道 → 正在播放置顶卡出现
  await page.evaluate(() => { const rows = document.querySelectorAll('#list .chan'); if (rows[2]) rows[2].click(); });
  await sleep(900);
  const nw = await page.evaluate(() => {
    const n = document.querySelector('.now-card');
    if (!n) return { has: false };
    const list = document.getElementById('list');
    const sr = document.querySelector('#groups').getBoundingClientRect();
    const r = n.getBoundingClientRect(); const lr = list.getBoundingClientRect();
    const t0 = r.top;
    list.scrollTop = 240;
    const t1 = n.getBoundingClientRect().top;
    list.scrollTop = 0;
    return {
      has: true, top: Math.round(r.top), left: Math.round(r.left), w: Math.round(r.width),
      gapGroups: Math.round(r.top - sr.bottom), gapList: Math.round(lr.top - r.bottom),
      nm: (n.querySelector('.now-nm') || {}).textContent || '',
      live: (n.querySelector('.now-live') || {}).textContent || '',
      line: (n.querySelector('.now-line') || {}).textContent || '',
      pct: (n.querySelector('.now-pct') || {}).textContent || '',
      barW: (() => { const i = n.querySelector('.now-bar i'); return i ? i.style.width : ''; })(),
      eq: n.querySelectorAll('.now-eq i').length,
      flow: getComputedStyle(n, '::before').animationName,
      flowH: getComputedStyle(n, '::before').height,
      flowTop: getComputedStyle(n, '::before').top,
      liveRadius: getComputedStyle(n.querySelector('.now-live')).borderRadius,
      dScroll: Math.round(t1 - t0),
      listAfter: Math.round(lr.top),
    };
  });
  ok(nw.has && nw.gapGroups >= 6 && nw.gapList >= 6 && nw.left === 76 && nw.w === 275,
    '正在播放置顶卡：钉在分类行与列表之间（左 76 / 宽 275，上下留 8）',
    nw.has ? `top ${nw.top} gapGroups ${nw.gapGroups} gapList ${nw.gapList} w ${nw.w}` : '缺 .now-card');
  ok(nw.has && nw.nm.length > 0 && nw.live === 'LIVE' && /正在播/.test(nw.line) && /\d+%/.test(nw.pct) && /%$/.test(nw.barW || ''),
    '正在播放置顶卡：台名 + LIVE 角标 + 正在播节目 + 进度条 + 已播 N%',
    nw.has ? `${nw.nm} / ${nw.live} / ${nw.line} / ${nw.pct} / bar ${nw.barW}` : '');
  ok(nw.has && nw.eq === 4 && nw.flow === 'nowEdgeScan' && nw.flowH === '2px' && nw.flowTop === '0px' && nw.liveRadius === '999px',
    '置顶卡 12 声波 + 05 顶沿单扫：4 根渐变声波 + 淡红 LIVE 胶囊 + ::before 2px 光带贴顶边（nowEdgeScan 2.4s）',
    nw.has ? `eq ${nw.eq} / flow ${nw.flow} / 光带 ${nw.flowH}@${nw.flowTop} / live 圆角 ${nw.liveRadius}` : '缺 .now-card');
  ok(c04on && c04on.shadow === 'none' && c04on.bc !== c04.bc && c04on.bg !== c04.bg,
    '频道行 04 选中态：品牌淡底覆盖 + 无投影', c04on ? `bg ${c04on.bg} / border ${c04on.bc} / shadow ${c04on.shadow}` : '没找到 .chan.on');
  ok(nw.has && nw.dScroll === 0, '正在播放置顶卡：列表滚动 240px 后卡片不动（不随列表滚走）', `Δtop ${nw.dScroll}`);

  // 分割线（2026-12-17 晚；18 日右线改渐隐）：左轨↔中栏 03 渐隐线；中栏↔主区 拖拽感应线 × 渐隐线（无把手）
  await page.mouse.move(700, 420);
  await sleep(220);
  const dv0 = await page.evaluate(() => {
    const res = document.getElementById('railResizer'); const rail = document.querySelector('.rail');
    const rb = document.querySelector('.rb-railbar');
    const a = getComputedStyle(res, '::after'); const b = getComputedStyle(res, '::before'); const c = getComputedStyle(rail);
    const ra = getComputedStyle(rb, '::after'); const rc = getComputedStyle(rb);
    return { aOp: a.opacity, aW: a.width, aTop: a.top, aBottom: a.bottom, aRight: a.right, aImg: a.backgroundImage, aFilter: a.filter,
      bContent: b.content, railBR: c.borderRightColor, railBS: c.boxShadow, railOv: c.overflow,
      rbBR: rc.borderRightColor, rbAfterImg: ra.backgroundImage, rbAfterTop: ra.top, rbAfterBottom: ra.bottom, rbAfterW: ra.width };
  });
  await page.hover('#railResizer');
  await sleep(340);
  const dv1 = await page.evaluate(() => {
    const res = document.getElementById('railResizer');
    const a = getComputedStyle(res, '::after'); const b = getComputedStyle(res, '::before');
    return { aOp: a.opacity, aW: a.width, aRight: a.right, aTop: a.top, aImg: a.backgroundImage, aFilter: a.filter, aBg: a.backgroundColor,
      bContent: b.content, resW: Math.round(res.getBoundingClientRect().width) };
  });
  await page.mouse.move(700, 420);
  await sleep(320);
  const dv2 = await page.evaluate(() => {
    const res = document.getElementById('railResizer');
    const a = getComputedStyle(res, '::after');
    return { aOp: a.opacity, aW: a.width, aImg: a.backgroundImage, bContent: getComputedStyle(res, '::before').content };
  });
  ok(/linear-gradient/.test(dv0.rbAfterImg) && /rgba\(0, 0, 0, 0\)|transparent/.test(dv0.rbBR)
      && dv0.rbAfterW === '1px' && dv0.rbAfterTop === '14px' && dv0.rbAfterBottom === '14px',
    '分割线 03 · 左轨↔中栏：渐隐线（图标轨右缘 1px 渐变，上下各 14px 淡出，原 1px 右边框改透明）',
    `::after ${dv0.rbAfterW} top ${dv0.rbAfterTop} bottom ${dv0.rbAfterBottom} / img ${String(dv0.rbAfterImg).slice(0, 56)} / rb border-right ${dv0.rbBR}`);
  ok(/rgba\(0, 0, 0, 0\)|transparent/.test(dv0.railBR) && dv0.railBS === 'none' && dv0.railOv === 'visible'
      && /linear-gradient/.test(dv0.aImg) && dv0.aW === '1px' && dv0.aOp === '1' && dv0.aTop === '14px' && dv0.aBottom === '14px'
      && parseFloat(dv0.aRight) === 0 && dv0.bContent === 'none',
    '分割线 03 · 中栏↔主区：常态就是同款渐隐线（1px 渐变，上下各 14px 淡出，right 0 落在右边框槽；无把手）',
    `::after ${dv0.aW} top ${dv0.aTop} bottom ${dv0.aBottom} right ${dv0.aRight} op ${dv0.aOp} img ${String(dv0.aImg).slice(0, 48)} / border-right ${dv0.railBR} / ::before ${dv0.bContent}`);
  ok(dv1.aW === '3px' && dv1.aRight === '-1px' && dv1.aTop === '14px' && /linear-gradient/.test(dv1.aImg)
      && /184, 64, 10/.test(dv1.aImg) && /drop-shadow/.test(dv1.aFilter) && dv1.bContent === 'none' && dv1.resW === 9,
    '分割线 09 · 悬停 9px 热区 → 原地加粗成 3px 品牌渐隐线 + 辉光（无拖拽按钮/把手）',
    `::after ${dv1.aW} right ${dv1.aRight} top ${dv1.aTop} ${String(dv1.aImg).slice(0, 64)} / filter ${String(dv1.aFilter).slice(0, 48)} / ::before ${dv1.bContent} / 热区 ${dv1.resW}px`);
  ok(dv2.aW === '1px' && dv2.aOp === '1' && /linear-gradient/.test(dv2.aImg) && !/184, 64, 10/.test(dv2.aImg) && dv2.bContent === 'none',
    '分割线 09 · 移开后收回为常态 1px 渐隐线（仍无把手）',
    `::after ${dv2.aW} op ${dv2.aOp} img ${String(dv2.aImg).slice(0, 48)} / ::before ${dv2.bContent}`);

  // 网格形态：不显示置顶卡与组头，.grp 退出布局（display:contents）
  await page.evaluate(() => { const b = document.querySelector('#catView .vbtn[title="网格显示"]'); if (b) b.click(); });
  await sleep(340);
  const gmode = await page.evaluate(() => {
    const list = document.getElementById('list'); const g = list.querySelector('.grp');
    const cs = getComputedStyle(list);
    const ch = [...list.querySelectorAll('.chan')].slice(0, 2).map((c) => { const r = c.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top)]; });
    return { now: !!document.querySelector('.now-card'), hd: list.querySelectorAll('.grp-hd').length,
      grpD: g ? getComputedStyle(g).display : '', disp: cs.display, cols: cs.gridTemplateColumns, ch };
  });
  ok(!gmode.now && gmode.hd === 0 && gmode.grpD === 'contents' && gmode.disp === 'grid'
      && gmode.ch.length === 2 && gmode.ch[0][1] === gmode.ch[1][1] && gmode.ch[0][0] < gmode.ch[1][0],
    '网格形态：不显示置顶卡与组头，.grp=contents（.chan 直接做 grid 单元格、仍两列）',
    `now ${gmode.now} / hd ${gmode.hd} / grp ${gmode.grpD} / cols ${gmode.cols} / ch ${JSON.stringify(gmode.ch)}`);
  await page.evaluate(() => { const b = document.querySelector('#catView .vbtn[title="列表显示"]'); if (b) b.click(); });
  await sleep(320);

  // ══ 切回原生：全部复位 ════════════════════════════════════════════════════
  await setLayout('classic');
  const bk = await page.evaluate(probe);
  ok(bk.layout === 'classic' && bk.skin === 'default' && bk.theme !== 'dark' && bk.topD !== 'none',
    '切回原生：layout=classic、皮肤回到 default、顶栏回来',
    `${bk.layout}/${bk.theme}/${bk.skin} topbar ${bk.topD}`);
  ok(bk.rail && bk.rail.left === 64 && bk.rail.top === 0 && bk.rail.w === 300 && bk.railVis === 'visible'
    && bk.rb && bk.rb.w === 64 && bk.top && bk.top.left === 364 && bk.scrimHidden,
    '切回原生：双轨几何复位（图标轨 64 + 库 300，顶栏左缘 364，暗幕隐藏）',
    bk.rail ? `rail ${bk.rail.left},${bk.rail.top} ${bk.rail.w}×${bk.rail.h} / rb ${bk.rb.w} / topbar ${bk.top ? bk.top.left : ''}` : '');
  ok(bk.listD !== 'grid' && !bk.libOpen,
    '切回原生：频道列表不是 grid、不残留 lib-open', `list ${bk.listD} / libOpen ${bk.libOpen}`);

  ok(errs.length === 0, 'pageerror 为 0', errs.join(' | ') || '0');
  console.log(fail === 0 ? '\nLAYOUT-THEMES: OK' : `\nLAYOUT-THEMES: FAIL（${fail} 条）`);
  await browser.close();
  process.exit(fail === 0 ? 0 : 1);
})();
