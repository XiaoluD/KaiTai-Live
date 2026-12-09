// 顶栏迁移冒烟（B 版 P1，2026-12-09）：线上顶栏由 Vue 渲染后，这一面的契约必须还成立。
// 用法: node tools/smoke/topbar.js [baseURL]
//
// 守四件事：
//   1. 顶栏标记只有一处源（header#topbar 由 b-topbar.js 渲染，不是 index.html 里的静态标记）
//   2. 原生顶栏穿透依赖的控件数量/唯一性（sendHeaderControls 收 5 个、7 个 id 各 1 个）
//   3. 几何没漂（搜索胶囊在窗口正中 0px、宽 440、品牌左内边距 84）
//   4. 监听真的绑在 Vue 渲染出来的节点上（输入能过滤、两个按钮能开抽屉）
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
    const wrap = document.querySelector('.top-search-wrap');
    const rw = wrap ? wrap.getBoundingClientRect() : null;
    // sendHeaderControls（03-bridge / main.swift）用的就是这套选择器
    const sel = 'header button, header input, header select, header [role="button"], header .volwrap';
    return {
      kids: [...h.children].map((k) => k.className),
      controls: document.querySelectorAll(sel).length,
      dupIds: ['railToggle', 'q', 'stageTop', 'bookBtn', 'recBtn', 'recBadge', 'gridBtn']
        .filter((id) => document.querySelectorAll('#' + id).length !== 1),
      centerDelta: rw ? Math.round(Math.abs((rw.left + rw.width / 2) - window.innerWidth / 2)) : -1,
      wrapWidth: rw ? Math.round(rw.width) : -1,
      brandLeft: Math.round(document.querySelector('.brand').getBoundingClientRect().left),
      brandText: document.querySelector('.brand-name').textContent,
      logoLoaded: (() => { const i = document.querySelector('.brand-mark'); return !!i && i.complete && i.naturalWidth > 0; })(),
      rows: document.querySelectorAll('#list .chan').length,
    };
  });

  ok(!s.noHeader, 'header#topbar 存在（b-topbar.js 挂载点）');
  if (s.noHeader) { await browser.close(); process.exit(1); }

  ok(s.kids.length === 3 && /brand/.test(s.kids[0]) && /top-search-wrap/.test(s.kids[1]) && /stage-top/.test(s.kids[2]),
    '顶栏三段式由 Vue 渲染（brand / 居中搜索 / 工具）', s.kids.join(','));
  ok(s.controls === 5, 'sendHeaderControls 仍收到 5 个控件', '实际 ' + s.controls);
  ok(s.dupIds.length === 0, '7 个控件 id 各只有 1 个节点', s.dupIds.join(',') || '无重复');
  ok(s.centerDelta === 0, '搜索胶囊在窗口正中', '偏差 ' + s.centerDelta + 'px');
  ok(s.wrapWidth === 440, '搜索胶囊宽度 440', '实际 ' + s.wrapWidth);
  ok(s.brandLeft === 84, '品牌区左内边距 84（macOS 红绿灯避让）', '实际 ' + s.brandLeft);
  ok(s.brandText === '开台直播' && s.logoLoaded, '品牌文案与台标都渲染出来了');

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

  for (const [id, scrim] of [['gridBtn', 'epgGridScrim'], ['bookBtn', 'bookScrim']]) {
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
