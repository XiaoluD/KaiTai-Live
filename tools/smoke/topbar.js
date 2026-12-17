// 顶栏迁移冒烟（B 版 P1，2026-12-09）：线上顶栏由 Vue 渲染后，这一面的契约必须还成立。
// 用法: node tools/smoke/topbar.js [baseURL]
//
// 守四件事：
//   1. 顶栏标记只有一处源（header#topbar 由 b-topbar.js 渲染，不是 index.html 里的静态标记）
//   2. 原生顶栏穿透依赖的控件数量/唯一性（sendHeaderControls 收 3 个、id 各 1 个）
//   3. 几何没漂（顶栏左缘接住侧栏右缘；2026-12-12 十三改后顶栏只剩品牌，
//      原先「工具组靠右 / 顺序 / 尺寸」那几条随按钮一起搬到侧栏页脚去量）
//   4. 监听真的绑在 Vue 渲染出来的节点上（输入能过滤、按钮能开抽屉）
const { chromium, executablePath } = require('./pw-launch.js');
const BASE = process.argv[2] || 'http://127.0.0.1:39107';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let fail = 0;
const ok = (cond, label, extra) => {
  console.log(`${cond ? 'OK  ' : 'FAIL'} ${label}${extra ? ' — ' + extra : ''}`);
  if (!cond) fail = 1;
};

(async () => {
  const browser = await chromium.launch({
    executablePath,
    headless: true, args: ['--no-first-run'],
  });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  // 网页端有访问密码门（16-auth.js），App 内免密；这里直接写放行标记
  await ctx.addInitScript(() => {
    try { document.cookie = 'nemo-auth-ok=ok; path=/'; } catch (_) { /* 隐私模式：下面会如实失败 */ }
  });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));

  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await sleep(1800);

  const s = await page.evaluate(() => {
    const h = document.getElementById('topbar');
    if (!h) return { noHeader: true };
    // sendHeaderControls（80-watch.js / main.swift）用的就是这套选择器
    // （2026-12-12 五改多了 .rail-head button —— 侧栏头顶那排也压在原生拖动条下面）
    const sel = 'header button, header input, header select, header [role="button"], header .volwrap, .rail-head button';
    const hb = h.getBoundingClientRect();
    const rail = document.querySelector('.rail');
    const rb = rail ? rail.getBoundingClientRect() : null;
    /* 2026-12-12 十三改：顶栏右端两组工具（一起看 / 节目指南）一个搬进侧栏页脚、
       一个删掉。这里改成量**页脚那排**：一起看必须住在 .foot-btns 里、在设置键左边、
       32×32；节目指南那颗键则**必须不存在**（入口在侧栏分类区 + ⇧⌘G + 菜单）。 */
    const box = (el) => (el && el.offsetParent !== null ? el.getBoundingClientRect() : null);
    const foot = [...document.querySelectorAll('.foot-btns > button')];
    const wb = box(document.getElementById('watchBtn'));
    const sb = box(document.getElementById('settingsBtn'));
    const btns = [{ id: 'watchBtn', w: wb ? Math.round(wb.width) : -1, h: wb ? Math.round(wb.height) : -1,
      text: (document.getElementById('watchBtn') || {}).textContent || '' }];
    const out = {
      kids: [...h.children].map((k) => k.className),
      /* 上报口径与 sendHeaderControls 一致：**可见**的那些才算数（el.hidden 或
         offsetParent === null 的不上报）。原来这里数的是选择器命中数，把无桥时
         隐藏的 aiBtn 也算进去，写成了 7 —— 那个数字对「点击会不会被拖动条吃掉」
         没有意义（隐藏的键本来就没得点）。 */
      controls: [...document.querySelectorAll(sel)].filter((el) => !el.hidden && el.offsetParent !== null).length,
      controlsRaw: document.querySelectorAll(sel).length,
      /* 2026-12-17 晚：#railExpand 已按用户要求从顶栏删除，不再参与 id 唯一性清单 */
      dupIds: ['railToggle', 'themeToggle', 'notifyBtn', 'notifyBadge', 'q',
        'watchBtn', 'settingsBtn']
        .filter((id) => document.querySelectorAll('#' + id).length !== 1),
      topRight: Math.round(hb.right),
      // 一起看 / 节目指南 的「搬家」判据：住哪儿才算数，光有 id 不行。
      watchInFoot: !!document.querySelector('.foot-btns #watchBtn'),
      watchLeftOfSettings: !!(wb && sb && wb.right <= sb.left),
      footOrder: foot.map((b) => b.id).join(','),
      /* 2026-12-16 用户要求：侧栏搜索框右侧的 AI 管家键已删除。AI 管家只在节目指南
         工作区左侧常驻栏里（入口：节目指南键 / 菜单 / ⇧⌘A）。 */
      aiBtnGone: !document.getElementById('aiBtn') && !document.querySelector('.rail-search-row button'),
      gridBtnGone: !document.getElementById('gridBtn'),
      stageTopGone: !document.querySelector('.stage-top') && !document.getElementById('stageTop'),
      // 顶栏里还有没有可见的可交互控件（十三改后应当为 0；回程键收起时才显示）
      topbarControls: [...h.querySelectorAll('button, input, select, [role="button"]')]
        .filter((e) => !e.hidden && e.offsetParent !== null).length,
      /* 页脚读数「显示 N / M 个频道」是判断「源到底加载了没」的唯一读数，加第三颗键后
         它离装不下只差几像素 —— 被 `text-overflow:ellipsis` 切掉时**不报错、不变形、
         快照也看不出来**（截断是绘制结果，计算样式里只有 `ellipsis` 这个声明）。
         所以直接量：文字宽度 ≤ 内容盒宽度（截断 = 现在看到的不是全部），
         且 `.foot-row` 高度不许超过一颗按钮（折行会让整条频道列表矮 7px）。 */
      countText: (document.getElementById('count') || {}).textContent || '',
      countClipped: (() => {
        const c = document.getElementById('count');
        if (!c || !c.offsetParent) return null;
        const rg = document.createRange();
        rg.selectNodeContents(c);
        const pad = parseFloat(getComputedStyle(c).paddingLeft) + parseFloat(getComputedStyle(c).paddingRight);
        return rg.getBoundingClientRect().width > c.getBoundingClientRect().width - pad + 0.5;
      })(),
      footRowH: (() => {
        const r = document.getElementById('count');
        const row = r && r.closest('.foot-row');
        return row ? Math.round(row.getBoundingClientRect().height) : -1;
      })(),
      /* 判「折行」要跟**一颗按钮的高度**比，不能写死数字：`.rail-foot` 是横排 flex，
         `.foot-row` 会被拉伸到和 `.foot-btns` 一样高（十四改按钮 32→36，行也跟着
         36，那不是折行）。真折行时比按钮高一倍以上。 */
      footBtnH: (() => {
        const b = document.querySelector('.foot-btns button');
        return b ? Math.round(b.getBoundingClientRect().height) : -1;
      })(),
      // 只放图标：按钮里不许再有文字（title/aria-label 不算 textContent）
      labelLeft: btns.filter((b) => b.text !== '').map((b) => b.id + ':' + b.text),
      btnSizes: btns.map((b) => b.w + 'x' + b.h).join(','),
      /* 2026-12-16 日常双轨：外观 / 提醒搬去图标轨（#rb-theme / #rb-notify），入口从页脚上移到
         左侧 64px 轨 —— 这里是「换位置」的判据（轨上有、页脚按钮组隐藏）。 */
      railWatch: !!document.querySelector('.rb-railbar #rb-watch'),
      railSettings: !!document.querySelector('.rb-railbar #rb-settings'),
      railWatchSize: (() => {
        const b = document.querySelector('.rb-railbar #rb-watch');
        if (!b) return '';
        const r = b.getBoundingClientRect();
        return Math.round(r.width) + 'x' + Math.round(r.height);
      })(),
      footBtnsHidden: (() => {
        const fb = document.querySelector('.foot-btns');
        return !!fb && getComputedStyle(fb).display === 'none';
      })(),
      // 顶栏左缘必须**恰好**接住侧栏右缘：这条是「--rail-w 是唯一宽度源」的检测点，
      // 任一处把 300 抄成字面量，这里就会差几十像素。
      topLeft: Math.round(hb.left),
      railRight: rb ? Math.round(rb.right) : -1,
      railWidth: rb ? Math.round(rb.width) : -1,
      brandPadLeft: Math.round(parseFloat(getComputedStyle(h).paddingLeft) || 0),
      // 2026-12-12 三改：左上角的台标与「小丑鱼」四个字被删掉，品牌区只剩抽屉开关。
      // 这里从「文案与台标都渲染出来了」反过来守 —— 少了这两样才是对的状态。
      brandGone: !document.querySelector('.brand-name') && !document.querySelector('.brand-mark'),
      /* 2026-12-12 五改：抽屉开关搬进侧栏（用户要求「放到边栏左侧」）。
         2026-12-17 晚：顶栏左上角的边栏展开键 #railExpand 已按用户要求删除 ——
         这里改守「它真的不在了」：DOM 里查无此节点，顶栏只剩空 .brand。
         展开频道库的路径改走图标轨「频道库」键（#rb-list → toggleRailCollapse）。 */
      railToggleInRail: !!document.querySelector('.rail #railToggle'),
      railExpandGone: !document.getElementById('railExpand') && !document.querySelector('.brand button'),
      rows: document.querySelectorAll('#list .chan').length,
    };
    return out;
  });

  ok(!s.noHeader, 'header#topbar 存在（b-topbar.js 挂载点）');
  if (s.noHeader) { await browser.close(); process.exit(1); }

  /* 2026-12-12 十三改：顶栏右端清空，只剩 brand 一个子节点。
     别把这条写成「>=1」——多一个子节点就意味着有人把工具组加回来了，
     而那时 sendHeaderControls 的上报数量会跟着变，必须一起改（下一条守的就是它）。 */
  ok(s.kids.length === 1 && /brand/.test(s.kids[0]),
    '顶栏只有品牌一段（右端工具组已于十三改清空）', s.kids.join(','));
  ok(s.topbarControls === 0, '顶栏内没有可见的可交互控件（边栏按钮已删，顶栏无按钮）',
    '实际 ' + s.topbarControls + ' 个');
  /* 2026-12-16 日常双轨：侧栏头顶那排的「外观 / 提醒」两颗已搬去图标轨（#rb-theme / #rb-notify），
     可见控件从 3 变成 1（只剩收起键）。图标轨在 x<64，不在原生拖动条（x≥80）的覆盖范围里，
     所以上报少了两颗是「换了位置」而不是「漏报」。 */
  ok(s.controls === 1, 'sendHeaderControls 上报 1 个可见控件（双轨：侧栏头顶只剩收起键）',
    `实际 ${s.controls}（含隐藏命中 ${s.controlsRaw} 个）`);
  ok(s.dupIds.length === 0, '7 个控件 id 各只有 1 个节点', s.dupIds.join(',') || '无重复');
  /* 「一起看搬去侧栏」的判据是**住在哪儿**，光有 id 不算：id 还在顶栏里时这一条会假绿。
     2026-12-16 双轨后页脚那颗隐藏，入口在图标轨 —— 两处一起验：DOM 还在页脚、轨上可点。 */
  ok(s.watchInFoot, '一起看 DOM 仍住在侧栏页脚（.foot-btns 里）');
  /* 2026-12-12 十四改：AI 键搬走，页脚只剩一起看 + 设置两颗；2026-12-16 双轨把这两颗藏起、
     入口上移到图标轨（#rb-watch / #rb-settings），DOM 顺序不变。 */
  /* 双轨下按钮组 display:none：两颗键的几何矩形为 0（box() 直接返回 null，量不了左右），
     这时退一步只判 DOM 顺序（footOrder）—— 位置关系由「隐藏在页脚、入口在图标轨」两条兜住。 */
  ok((s.watchLeftOfSettings || s.footBtnsHidden) && s.footOrder === 'watchBtn,settingsBtn',
    '页脚 DOM 顺序：一起看 → 设置（双轨下按钮组隐藏，按 DOM 序判）', s.footOrder);
  ok(s.railWatch && s.railSettings && s.footBtnsHidden,
    '双轨入口在图标轨上（#rb-watch / #rb-settings），页脚按钮组隐藏',
    `rail ${s.railWatch}/${s.railSettings} footHidden ${s.footBtnsHidden}`);
  ok(s.aiBtnGone, '侧栏搜索行不再有 AI 管家键（2026-12-16 用户要求删除）');
  ok(s.countClipped === false, '页脚读数「显示 N / M 个频道」没被省略号截断', s.countText);
  /* 页脚一行：双轨下按钮组隐藏，footBtnH 读不到（-1）—— 改判「行高不超过一颗 36px 按钮」 */
  ok(s.footRowH > 0 && s.footRowH <= Math.max(s.footBtnH, 36),
    '页脚是一行（折行会顶掉频道列表一截高度）',
    `行 ${s.footRowH}px / 按钮 ${s.footBtnH}px`);
  ok(s.gridBtnGone && s.stageTopGone, '顶栏右端节目指南键与 .stage-top 容器都已删除');
  /* 2026-12-12 四改：侧栏 fixed 到窗口顶，顶栏失去左边的 84px 留白，改成「接住侧栏右缘」。
     这条同时守 --rail-w 的唯一性：顶栏 left 与侧栏 right 只要差一像素，就说明有人把
     300 抄成了字面量，或者 margin-left 与 width 用了两个不同的变量。 */
  ok(s.topLeft === s.railRight, '顶栏左缘接住侧栏右缘（--rail-w 单一宽度源）',
    `topbar left ${s.topLeft} / rail right ${s.railRight} / 宽 ${s.railWidth}`);
  ok(s.brandPadLeft === 18, '品牌区内边距 18（红绿灯改由侧栏上沿让开，不再挤顶栏）', '实际 ' + s.brandPadLeft);
  ok(s.labelLeft.length === 0, '一起看只剩图标（无文字标签）', s.labelLeft.join(',') || '无文字');
  /* 双轨下图标轨的一起看键：50×46 纯图标（2026-12-16 用户定：轨上不要文字，整列居中） */
  ok(s.railWatchSize === '50x46', '图标轨的一起看键 50×46（纯图标居中）', s.railWatchSize);
  ok(s.brandGone, '左上角不再有台标与「小丑鱼」四个字（2026-12-12 三改）');
  /* 2026-12-12 五改：功能键一个都没删，只是**换了位置**。
     收起键跟着侧栏走（住在 .rail 里），顶栏这一格留给回程键（收起后才露出来）。 */
  ok(s.railToggleInRail, '抽屉开关搬进了侧栏（收起的键在 .rail 里）');
  ok(s.railExpandGone, '顶栏左上角的边栏展开键 #railExpand 已删除（2026-12-17 晚用户要求）');

  // 输入 → 过滤 → 清空还原（走 onSearchInput 的 120ms 节流）
  const before = s.rows;
  await page.evaluate(() => document.getElementById('q').focus());
  await page.type('#q', 'CCTV', { delay: 40 });
  await sleep(600);
  const filtered = await page.evaluate(() => document.querySelectorAll('#list .chan').length);
  await page.evaluate(() => {
    const q = document.getElementById('q'); q.value = '';
    q.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await sleep(500);
  const restored = await page.evaluate(() => document.querySelectorAll('#list .chan').length);
  ok(filtered > 0 && filtered < before && restored === before,
    '搜索输入驱动列表过滤并还原', `${before} → ${filtered} → ${restored}`);

  /* 节目指南的入口现在只剩三个（侧栏分类区 / ⇧⌘G / 菜单）。这里验**侧栏那条**：
     顶栏那颗删掉后，如果侧栏入口没接上，节目指南就变成「只有快捷键能到」的隐藏功能。 */
  await page.evaluate(() => document.querySelector('.qbtn[data-guide]').click());
  await sleep(400);
  ok(await page.evaluate(() => document.getElementById('epgGridScrim').hidden === false),
    '侧栏分类区的节目指南入口 → epgGridScrim 打开');
  await page.evaluate(() => { document.getElementById('epgGridScrim').hidden = true; });

  /* ⚠️ 这里**不验** watchBtn → watchScrim：一起看的打开函数有前置闸（没配服务地址就
     toast 提示并返回，不开空抽屉），这一页从来没有端点。那条由 buttons.js 在配好端点后验
     —— 在这儿加只会得到一条永远红的假断言。 */
  for (const [id, scrim] of [['notifyBtn', 'notifyScrim']]) {
    await page.evaluate((i) => document.getElementById(i).click(), id);
    await sleep(350);
    const opened = await page.evaluate((s2) => document.getElementById(s2).hidden === false, scrim);
    ok(opened, `${id} → ${scrim} 打开（监听绑在 Vue 节点上）`);
    await page.evaluate((s2) => { document.getElementById(s2).hidden = true; }, scrim);
  }

  ok(errs.length === 0, '无 pageerror', errs.join(' | '));
  await browser.close();
  console.log(fail ? 'TOPBAR: FAIL' : 'TOPBAR: OK');
  process.exit(fail);
})();
