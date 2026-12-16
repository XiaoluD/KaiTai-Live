#!/usr/bin/env node
/* 侧栏到顶 + 拖拽调宽 + 收起记忆（2026-12-12 四改新增）
 *
 * 为什么单独一个文件：这一轮四条改动里，只有「侧栏管理」是**新功能**而不是挪外观。
 * 新功能没有既有快照可回退，也没有既有断言会红 —— 不单独守，坏了没人知道。
 *
 * 守五件事：
 *  1. **到顶 + 同色**：`.rail` 是 position:fixed 贴 (0,0)、高 = 视口高，
 *     底色与顶栏是同一个计算值。这条用「和 topbar 比」而不是写死 rgb ——
 *     同色系是相对关系，写死颜色会在换皮肤那天变成假红。
 *  2. **--rail-w 是唯一宽度源**：顶栏与舞台的左缘必须**恰好**等于侧栏右缘。
 *     任何一处把 300 抄成字面量，这里立刻差几十像素。
 *  3. **拖得动且跟手**：拖 +80 → 宽 +80，顶栏/舞台同步右移（不是只动侧栏）。
 *  4. **松手才落盘、下次还在**：拖动中不许写 localStorage（一次拖几十帧会把
 *     localStorage 写爆），松手写一次；**刷新后宽度还是那个数**才是真记住。
 *  5. **上下限与双击复位 / 收起可逆**：拖到 -400 → 220（不是 0）、拖到 +1000 → 460；
 *     双击回 300；点抽屉开关 → 宽度 0 且顶栏贴左；再点 → 回到原宽度。
 *
 * 用法：node tools/smoke/rail-manage.js http://127.0.0.1:39107
 */
const { chromium, executablePath } = require('./pw-launch.js');

const BASE = process.argv[2] || 'http://127.0.0.1:39107';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* 等启动遮罩 #boot 真正摘除再往下走（2026-12-16）。
   遮罩由 99-boot.js 摘：首帧 / video playing / 2.6s 超时兜底 → 加 .gone → transitionend 或 400ms 后 remove。
   原先写死 sleep(1600)，但本机与 CI 上启动普遍 ~3s，拖拽事件打在 #boot 上（elementFromPoint 返回它），
   五条拖拽断言全红 —— 不是功能回归。改成轮询「节点不在了」，上限 5s。 */
const waitBootGone = async (page) => {
  try {
    await page.waitForFunction(() => !document.getElementById('boot'), null, { timeout: 5000 });
  } catch (_) { /* 超时也继续：后续断言会如实报失败，不在这里吞掉 */ }
  await sleep(120);
};
let fail = 0;
const ok = (cond, label, extra) => {
  if (!cond) fail++;
  console.log((cond ? 'OK  ' : 'FAIL') + ' ' + label + (extra !== undefined ? ' — ' + extra : ''));
};

/* 一处取全量：宽度、三个左缘、底色、横拖条几何。
 * 全部走 getBoundingClientRect / getComputedStyle —— 不用 offsetLeft，
 * 那个在有 1px 边框的容器里会差 1px，而这里要判的正是「恰好相等」。 */
const probe = () => {
  const q = (s) => document.querySelector(s);
  const rect = (el) => (el ? el.getBoundingClientRect() : null);
  const rail = q('.rail');
  const top = q('.topbar');
  const layout = q('.layout');
  const rz = q('.rail-resizer');
  const rr = rect(rail);
  const tr = rect(top);
  const lr = rect(layout);
  const zr = rect(rz);
  const cs = (el) => (el ? getComputedStyle(el) : null);
  const railCs = cs(rail);
  const topCs = cs(top);
  return {
    varW: Math.round(parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--rail-w')) || 0),
    rail: rr ? { left: Math.round(rr.left), top: Math.round(rr.top), w: Math.round(rr.width), h: Math.round(rr.height) } : null,
    topLeft: tr ? Math.round(tr.left) : -1,
    layoutLeft: lr ? Math.round(lr.left) : -1,
    vh: window.innerHeight,
    railBg: railCs ? railCs.backgroundColor : '',
    topBg: topCs ? topCs.backgroundColor : '',
    railPos: railCs ? railCs.position : '',
    /* 两个抽屉键的可见性（2026-12-12 五改）：收起键在侧栏头顶，展开键在顶栏左上角。
       display:none 的元素 offsetParent 是 null —— 这就是「人点不到」的判据。 */
    toggleVis: (() => { const b = document.getElementById('railToggle'); return !!(b && b.offsetParent !== null); })(),
    expandVis: (() => { const b = document.getElementById('railExpand'); return !!(b && b.offsetParent !== null); })(),
    resizer: zr ? { x: Math.round(zr.left + zr.width / 2), y: Math.round(zr.top + 200), w: Math.round(zr.width) } : null,
    collapsed: document.body.classList.contains('rail-collapsed'),
    saved: (() => {
      try { return JSON.parse(localStorage.getItem('kaitai-settings') || '{}'); } catch (_) { return {}; }
    })(),
    railDisplay: railCs ? railCs.display : '',
  };
};

(async () => {
  const browser = await chromium.launch({
    executablePath,
    headless: true, args: ['--no-first-run'],
  });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript(() => {
    try { document.cookie = 'kaitai-auth-ok=ok; path=/'; } catch (_) { /* 隐私模式：下面会如实失败 */ }
  });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));

  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await waitBootGone(page);

  // ── 1. 默认态：到顶 / 同色 / 300 / 三处左缘对齐 ──────────────────────────
  const s0 = await page.evaluate(probe);
  ok(s0.rail && s0.rail.left === 0 && s0.rail.top === 0, '侧栏贴住窗口左上角（fixed 到顶）',
    s0.rail ? `left ${s0.rail.left} / top ${s0.rail.top}` : '没找到 .rail');
  ok(s0.railPos === 'fixed', '定位是 fixed（不是靠 flex 排在顶栏下面）', s0.railPos);
  ok(s0.rail && Math.abs(s0.rail.h - s0.vh) <= 1, '侧栏高度 = 视口高度（一竖到顶到底）',
    `rail ${s0.rail && s0.rail.h} / 视口 ${s0.vh}`);
  /* 同色系：比的是**关系**不是数值 —— 换皮肤时两边一起变，这条仍然绿；
     只有「侧栏被单独调成灰一档」才会红（那正是改造前的状态：--color-sidebar）。 */
  ok(s0.railBg === s0.topBg, '侧栏与顶栏同一个底色（同色系）', `${s0.railBg} vs ${s0.topBg}`);
  ok(s0.varW === 300 && s0.rail.w === 300, '默认宽度 300（--rail-w 与实测一致）', `变量 ${s0.varW} / 实测 ${s0.rail.w}`);
  ok(s0.topLeft === s0.rail.w && s0.layoutLeft === s0.rail.w, '顶栏与舞台都让出侧栏宽度',
    `topbar ${s0.topLeft} / layout ${s0.layoutLeft} / rail ${s0.rail.w}`);
  /* 抽屉键的位置契约（2026-12-12 五改，用户要求「把边栏管理图标放到边栏左侧」）：
     展开状态下只有侧栏头顶那颗收起键；顶栏左上角那颗展开键藏起来。 */
  ok(s0.toggleVis && !s0.expandVis, '默认态：收起键在侧栏里、展开键在顶栏且隐藏',
    `railToggle ${s0.toggleVis} / railExpand ${s0.expandVis}`);
  const headGeo = await page.evaluate(() => {
    const h = document.querySelector('.rail-head');
    const t = document.getElementById('railToggle');
    const th = document.getElementById('themeToggle');
    const nb = document.getElementById('notifyBtn');
    const rail = document.querySelector('.rail');
    if (!h || !t || !th || !nb || !rail) return null;
    const hr = h.getBoundingClientRect();
    const tr = t.getBoundingClientRect();
    const thr = th.getBoundingClientRect();
    const nbr = nb.getBoundingClientRect();
    const rr = rail.getBoundingClientRect();
    const cs = getComputedStyle(h);
    return {
      headH: Math.round(hr.height),
      headTop: Math.round(hr.top),
      // 「到顶」的判据：这一排的底边正好等于顶栏底边 —— 两排图标同一条水平线
      topbarBottom: Math.round(document.querySelector('.topbar').getBoundingClientRect().bottom),
      headBottom: Math.round(hr.bottom),
      toggleX: Math.round(tr.left), toggleRight: Math.round(tr.right), toggleY: Math.round(tr.top),
      themeX: Math.round(thr.left), themeRight: Math.round(thr.right), themeW: Math.round(thr.width),
      gap: Math.round(thr.left - tr.right),
      notifyX: Math.round(nbr.left), notifyRight: Math.round(nbr.right),
      notifyW: Math.round(nbr.width), gap2: Math.round(nbr.left - thr.right),
      railLeft: Math.round(rr.left), railRight: Math.round(rr.right), railW: Math.round(rr.width),
      justify: cs.justifyContent,
      inRail: !!t.closest('.rail'),
    };
  });
  ok(headGeo && headGeo.inRail, '抽屉键长在侧栏里（不是顶栏）', headGeo ? `inRail ${headGeo.inRail}` : '没找到节点');
  ok(headGeo && headGeo.headBottom === headGeo.topbarBottom,
    '侧栏头顶那排与顶栏同高（两排图标顶在同一条线上）',
    headGeo ? `head 底 ${headGeo.headBottom} / topbar 底 ${headGeo.topbarBottom}` : '');
  /* 八改：两个键排在**侧栏顶部右侧**（用户要求），与侧栏右内衬（12px）对齐。
     判据用「右缘」不是「左缘」—— 左缘会随侧栏宽度变化，右缘才是「靠右」这件事本身。
     同时要求两颗键都落在右半栏，防止有人把 justifyContent 写回去还蒙对右缘。 */
  /* ⚠️ Chrome 把 `flex-end` 的**计算值**规范成 `flow-end`（Blink 内部早改名），
     写死字符串比较会假红。这条守的是「靠右」这件事，不是那个单词 ——
     所以按规范化后的候选值收，真正的判据是下面两条几何断言（右缘 + 右半栏）。 */
  ok(headGeo && /^(flex-end|flow-end|end)$/.test(headGeo.justify), '头顶那排靠右对齐（justify-content: flex-end）',
    headGeo ? headGeo.justify : '');
  /* 十改多了第三颗「提醒」键，它现在是这排的**最右**那颗 —— 「贴右内衬」的判据
     从外观键移到提醒键上（判据仍是远缘，不是近缘）。 */
  ok(headGeo && Math.abs(headGeo.notifyRight - (headGeo.railRight - 12)) <= 1,
    '提醒键的右缘贴住侧栏右内衬（12px）',
    headGeo ? `提醒键右 ${headGeo.notifyRight} / 侧栏右 ${headGeo.railRight}` : '');
  ok(headGeo && Math.abs(headGeo.themeRight - (headGeo.notifyX - 4)) <= 1,
    '外观键紧挨在提醒键左边（间距 4，同一组工具）',
    headGeo ? `外观右 ${headGeo.themeRight} / 提醒左 ${headGeo.notifyX}` : '');
  ok(headGeo && headGeo.toggleX > headGeo.railLeft + headGeo.railW / 2,
    '三颗键都在侧栏右半边（不是左边）',
    headGeo ? `收起键 x ${headGeo.toggleX} / 栏宽 ${headGeo.railW}` : '');
  /* 十四改：用户要求「边栏按钮可以大一点」，`.rail .iconbtn` 32→36。
     这条守的是「同一组工具、间距紧凑」，尺寸跟着按钮走，别写死 32。 */
  ok(headGeo && headGeo.themeW === 36 && headGeo.gap > 0 && headGeo.gap <= 8,
    '外观键紧挨着收起键（36×36，间距 ≤8）',
    headGeo ? `宽 ${headGeo.themeW} / 间距 ${headGeo.gap}` : '');

  // ── 2. 拖 +80：宽度跟手，顶栏/舞台同步，拖动中不落盘 ────────────────────
  if (!s0.resizer) {
    ok(false, '找得到宽度拖拽条 .rail-resizer');
  } else {
    const rz = s0.resizer;
    await page.mouse.move(rz.x, rz.y);
    await page.mouse.down();
    await page.mouse.move(rz.x + 40, rz.y, { steps: 4 });
    const mid = await page.evaluate(probe);
    // 拖动中：变量已经变了，但 localStorage 还是旧值 —— 这是「松手才落盘」的判据
    ok(mid.varW > 300 && (mid.saved.railWidth === undefined || mid.saved.railWidth === 300),
      '拖动中只改画面不改存储（松手才落盘）',
      `画面 ${mid.varW} / 存储 ${mid.saved.railWidth}`);
    await page.mouse.move(rz.x + 80, rz.y, { steps: 4 });
    await page.mouse.up();
    await sleep(120);
    const s1 = await page.evaluate(probe);
    ok(Math.abs(s1.rail.w - 380) <= 2, '往右拖 80 → 侧栏宽 300 → 380', `实际 ${s1.rail.w}`);
    ok(s1.topLeft === s1.rail.w && s1.layoutLeft === s1.rail.w, '拖动时顶栏与舞台跟着走（不是只动侧栏）',
      `topbar ${s1.topLeft} / layout ${s1.layoutLeft} / rail ${s1.rail.w}`);
    ok(s1.saved.railWidth === s1.rail.w, '松手后宽度写进设置', `存储 ${s1.saved.railWidth}`);

    // ── 3. 上下限 ────────────────────────────────────────────────────────
    await page.mouse.move(rz.x + 80, rz.y);
    await page.mouse.down();
    await page.mouse.move(rz.x - 400, rz.y, { steps: 8 });
    await page.mouse.up();
    await sleep(100);
    const lo = await page.evaluate(probe);
    ok(lo.rail.w === 220, '拖到最左收边在 220（不会拖成 0）', `实际 ${lo.rail.w}`);

    /* 收边到 220 之后热区本身也跟着右移了（它贴在 .rail 右缘），
       起点必须按**新**位置重新取，不能沿用上一轮的 x —— 沿用会按空处，
       手势根本没开始，宽度原地不动（第一版就是这么红在这条上的）。 */
    await page.mouse.move(lo.resizer.x, rz.y);
    await page.mouse.down();
    await page.mouse.move(lo.resizer.x + 900, rz.y, { steps: 10 });
    await page.mouse.up();
    await sleep(100);
    const hi = await page.evaluate(probe);
    ok(hi.rail.w === 460, '拖到最右收边在 460（不会把舞台挤没）', `实际 ${hi.rail.w}`);

    // ── 4. 双击复位 ──────────────────────────────────────────────────────
    const rz2 = hi.resizer;
    await page.mouse.click(rz2.x, rz2.y, { clickCount: 2 });
    await sleep(120);
    const r0 = await page.evaluate(probe);
    ok(r0.rail.w === 300, '双击拖拽条复位到 300', `实际 ${r0.rail.w}`);
  }

  // ── 5. 收起 / 记忆（刷新后还在）──────────────────────────────────────────
  await page.evaluate(() => {
    const t = document.getElementById('railToggle');
    if (t) t.click();
  });
  await sleep(160);
  const c = await page.evaluate(probe);
  ok(c.collapsed && c.railDisplay === 'none', '点抽屉开关 → 侧栏整体收起', `display ${c.railDisplay}`);
  ok(c.topLeft === 0 && c.layoutLeft === 0, '收起后顶栏与舞台贴到窗口左缘（不留空档）',
    `topbar ${c.topLeft} / layout ${c.layoutLeft}`);
  ok(c.saved.railCollapsed === true, '收起状态写进设置', String(c.saved.railCollapsed));
  /* 五改的关键一条：收起键住在侧栏里，侧栏一藏它也跟着没了 ——
     必须同时出现顶栏左上角的展开键，否则「收得起、展不开」。
     反过来说：这两颗键**永远不该同时可见**（同时可见会读成两个不同的按钮）。 */
  ok(!c.toggleVis && c.expandVis, '收起后：侧栏那颗收起键不可见，顶栏左上角出现展开键',
    `railToggle ${c.toggleVis} / railExpand ${c.expandVis}`);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await waitBootGone(page);
  const re = await page.evaluate(probe);
  ok(re.collapsed && re.topLeft === 0, '刷新后仍然是收起（记忆生效）', `collapsed ${re.collapsed} / topbar ${re.topLeft}`);
  ok(re.saved.railWidth === 300, '收起不会把宽度清掉（宽度与收起是两个状态）', `存储宽度 ${re.saved.railWidth}`);
  ok(!re.toggleVis && re.expandVis, '刷新后仍是「展开键在、收起键不在」',
    `railToggle ${re.toggleVis} / railExpand ${re.expandVis}`);

  // 展开走**人真正点得到的那颗**（不是 display:none 的 railToggle ——
  // 那个用 .click() 也能触发，用它验「可逆」等于没验）
  await page.evaluate(() => {
    const t = document.getElementById('railExpand');
    if (t) t.click();
  });
  await sleep(160);
  const back = await page.evaluate(probe);
  ok(!back.collapsed && back.rail.w === 300, '再点一次 → 展开且回到记忆的 300（可逆）',
    `width ${back.rail.w}`);
  ok(back.toggleVis && !back.expandVis, '展开后：收起键回到侧栏头顶，展开键消失',
    `railToggle ${back.toggleVis} / railExpand ${back.expandVis}`);

  // ── 6. 外观切换键（2026-12-12 五改）──────────────────────────────────────
  /* 这颗键的判据不能只看「图标变了」：真正的状态是 `document.documentElement.dataset.theme`
     （17-settings-ui 的 applySettings 写它，system 在那里解析成 light/dark）。
     所以量三样：属性值、图标路径、可访问名。三样一起变才叫「键真的接上了」——
     只变图标 = 画了张图；只变属性 = 图标没跟上。 */
  const readThemeBtn = () => page.evaluate(() => {
    const b = document.getElementById('themeToggle');
    const p = b && b.querySelector('svg path');
    return {
      theme: document.documentElement.dataset.theme,
      label: b ? b.getAttribute('aria-label') : '',
      d: p ? p.getAttribute('d') : '',
      svgN: b ? b.querySelectorAll('svg').length : 0,
      saved: (() => {
        try { return JSON.parse(localStorage.getItem('kaitai-settings') || '{}').theme; } catch (_) { return '?'; }
      })(),
    };
  });
  const t0 = await readThemeBtn();
  ok(t0.svgN === 1, '外观键有一颗图标（不是空键）', `svg ${t0.svgN}`);
  await page.click('#themeToggle');
  await sleep(220);
  const t1 = await readThemeBtn();
  ok(t1.theme !== t0.theme, '点外观键 → data-theme 真的翻了',
    `${t0.theme} → ${t1.theme}`);
  ok(t1.d !== t0.d, '图标跟着换（浅色时是月亮，深色时是太阳）', '路径已变');
  ok(/浅色/.test(t1.label) !== /浅色/.test(t0.label), '可访问名同步（切换到浅色 / 切换到深色）',
    `${t0.label} → ${t1.label}`);
  ok(t1.saved === t1.theme, '选择写进设置（刷新后仍是这个外观）', `存储 ${t1.saved}`);
  await page.click('#themeToggle');
  await sleep(220);
  const t2 = await readThemeBtn();
  ok(t2.theme === t0.theme, '再点一次 → 回到原来的外观（可逆，不把主题留给后面的用例）',
    `${t1.theme} → ${t2.theme}`);

  ok(errs.length === 0, 'pageerror 为 0', errs.join(' | ') || '0');
  console.log(fail === 0 ? '\nRAIL-MANAGE: OK' : `\nRAIL-MANAGE: FAIL（${fail} 条）`);
  await browser.close();
  process.exit(fail === 0 ? 0 : 1);
})();
