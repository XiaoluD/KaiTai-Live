// 顶栏迁移冒烟（B 版 P1，2026-12-09）：线上顶栏由 Vue 渲染后，这一面的契约必须还成立。
// 用法: node tools/smoke/topbar.js [baseURL]
//
// 守四件事：
//   1. 顶栏标记只有一处源（header#topbar 由 b-topbar.js 渲染，不是 index.html 里的静态标记）
//   2. 原生顶栏穿透依赖的控件数量/唯一性（sendHeaderControls 收 3 个、id 各 1 个）
//   3. 几何没漂（顶栏左缘接住侧栏右缘；2026-12-12 十三改后顶栏只剩品牌，
//      原先「工具组靠右 / 顺序 / 尺寸」那几条随按钮一起搬到侧栏页脚去量）
//   4. 监听真的绑在 Vue 渲染出来的节点上（输入能过滤、按钮能开抽屉）
const { chromium } = require('./pw-launch.js');
const BASE = process.argv[2] || 'http://127.0.0.1:39107';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let fail = 0;
const ok = (cond, label, extra) => {
  console.log(`${cond ? 'OK  ' : 'FAIL'} ${label}${extra ? ' — ' + extra : ''}`);
  if (!cond) fail = 1;
};

(async () => {
  const browser = await chromium.launch({
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true, args: ['--no-first-run'],
  });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  // 网页端有访问密码门（16-auth.js），App 内免密；这里直接写放行标记
  await ctx.addInitScript(() => {
    try { document.cookie = 'kaitai-auth-ok=ok; path=/'; } catch (_) { /* 隐私模式：下面会如实失败 */ }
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
      dupIds: ['railToggle', 'themeToggle', 'notifyBtn', 'notifyBadge', 'railExpand', 'q',
        'aiBtn', 'watchBtn', 'settingsBtn']
        .filter((id) => document.querySelectorAll('#' + id).length !== 1),
      topRight: Math.round(hb.right),
      // 一起看 / 节目指南 的「搬家」判据：住哪儿才算数，光有 id 不行。
      watchInFoot: !!document.querySelector('.foot-btns #watchBtn'),
      watchLeftOfSettings: !!(wb && sb && wb.right <= sb.left),
      footOrder: foot.map((b) => b.id).join(','),
      /* 2026-12-12 十四改：AI 节目管家从页脚搬到搜索框右边（用户要求「换成 AI 图标、
         放在搜索框后面」）。判据是**住哪儿 + 顺序**：住在 .rail-search-row 里，
         且排在 .rail-search 之后。不做几何比较——网页端 AI_SUPPORT 为假时这颗键
         是 `hidden`（宽 0），量左右关系只会量到一个 0×0 的点。 */
      aiInSearchRow: !!document.querySelector('.rail-search-row #aiBtn'),
      aiAfterSearch: (() => {
        const row = document.querySelector('.rail-search-row');
        const ai = document.getElementById('aiBtn');
        if (!row || !ai) return false;
        const kids = [...row.children];
        return kids.indexOf(ai) > kids.findIndex((k) => k.classList.contains('rail-search'));
      })(),
      aiHiddenOnWeb: (() => {
        const ai = document.getElementById('aiBtn');
        return !!(ai && ai.hidden);
      })(),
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
      // 顶栏左缘必须**恰好**接住侧栏右缘：这条是「--rail-w 是唯一宽度源」的检测点，
      // 任一处把 300 抄成字面量，这里就会差几十像素。
      topLeft: Math.round(hb.left),
      railRight: rb ? Math.round(rb.right) : -1,
      railWidth: rb ? Math.round(rb.width) : -1,
      brandPadLeft: Math.round(parseFloat(getComputedStyle(h).paddingLeft) || 0),
      // 2026-12-12 三改：左上角的台标与「开台直播」四个字被删掉，品牌区只剩抽屉开关。
      // 这里从「文案与台标都渲染出来了」反过来守 —— 少了这两样才是对的状态。
      brandGone: !document.querySelector('.brand-name') && !document.querySelector('.brand-mark'),
      /* 2026-12-12 五改：抽屉开关搬进侧栏（用户要求「放到边栏左侧」），
         顶栏这一格留的是**回程键** railExpand（只在收起时显示）。
         所以「画在哪儿」才是判据：railToggle 必须住在 .rail 里，railExpand 必须住在
         header 里，两者都不能同时可见。 */
      railToggleInRail: !!document.querySelector('.rail #railToggle'),
      railExpandInHeader: !!document.querySelector('.brand #railExpand'),
      railExpandHidden: (() => {
        const b = document.getElementById('railExpand');
        return !!(b && b.offsetParent === null);
      })(),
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
  ok(s.topbarControls === 0, '顶栏内没有可见的可交互控件（回程键收起时才显示）',
    '实际 ' + s.topbarControls + ' 个');
  /* 上报数量从 5 变 3：顶栏按钮全没了，只剩侧栏头顶 3 颗（收起 / 外观 / 提醒）。
     这个数字是 sendHeaderControls 上报给原生拖动条穿透用的**矩形数量**：
     少报一个，那颗键的点击就被拖拽区吃掉 —— 而侧栏头顶那 52px 恰好在拖动条下方，
     少报就是「真机点不动、网页端一切正常」的那种死键。加键时这里要跟着改。 */
  ok(s.controls === 3, 'sendHeaderControls 上报 3 个可见控件（侧栏头顶三键）',
    `实际 ${s.controls}（含隐藏命中 ${s.controlsRaw} 个）`);
  ok(s.dupIds.length === 0, '9 个控件 id 各只有 1 个节点', s.dupIds.join(',') || '无重复');
  /* 「一起看搬去侧栏」的判据是**住在哪儿**，光有 id 不算：
     id 还在顶栏里时这一条会假绿，而用户要的正是位置。 */
  ok(s.watchInFoot, '一起看住在侧栏页脚（.foot-btns 里）');
  /* 2026-12-12 十四改：AI 键搬走，页脚只剩一起看 + 设置两颗。 */
  ok(s.watchLeftOfSettings && s.footOrder === 'watchBtn,settingsBtn',
    '页脚顺序：一起看 → 设置（页脚只剩两颗键）', s.footOrder);
  ok(s.aiInSearchRow && s.aiAfterSearch,
    'AI 节目管家住在搜索行、排在搜索框右边（十四改搬家判据）',
    `inRow ${s.aiInSearchRow} / after ${s.aiAfterSearch}`);
  ok(s.aiHiddenOnWeb, '网页端 AI 键仍按 AI_SUPPORT 隐藏（无桥时不该出现）');
  ok(s.countClipped === false, '页脚读数「显示 N / M 个频道」没被省略号截断', s.countText);
  ok(s.footRowH > 0 && s.footRowH <= s.footBtnH,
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
  ok(s.btnSizes === '36x36', '页脚的一起看键 36×36（十四改「边栏按钮大一点」）', s.btnSizes);
  ok(s.brandGone, '左上角不再有台标与「开台直播」四个字（2026-12-12 三改）');
  /* 2026-12-12 五改：功能键一个都没删，只是**换了位置**。
     收起键跟着侧栏走（住在 .rail 里），顶栏这一格留给回程键（收起后才露出来）。 */
  ok(s.railToggleInRail, '抽屉开关搬进了侧栏（收起的键在 .rail 里）');
  ok(s.railExpandInHeader && s.railExpandHidden,
    '顶栏左边只剩回程键，且未收起时不显示（两个收起/展开键永不同时出现）');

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
