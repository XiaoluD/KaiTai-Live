// 按钮可点性冒烟：顶栏穿透回归（DragStripView 曾吃掉整条顶栏点击，2026-12-02）。
// 用法: node tools/smoke/buttons.js [baseURL]
// 断言: bookBtn 点击 → bookScrim 打开（JS 层）。原生 hitTest 穿透仍需 App 内人工点一下确认。
const { chromium } = require('./pw-launch.js');
const BASE = process.argv[2] || 'http://127.0.0.1:39107';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await chromium.launch({
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true, args: ['--no-first-run'],
  });
  /* 2026-12-08：一起看的端点已从源码移出（见 web/js/00-config.js）。
   * 未配置时点「一起看」只会提示、不开面板，所以这里先注入一个假端点，
   * 让本用例继续覆盖「已配置 → 面板打开」那条正常路径。
   * 假地址不会真发请求：本用例只点开抽屉，不点创建/加入。 */
  const ctx = await browser.newContext();
  await ctx.addInitScript(() => {
    try {
      localStorage.setItem('kaitai-endpoints', JSON.stringify({ watchApi: 'http://127.0.0.1:1/__smoke' }));
    } catch (_) { /* 隐私模式拒写：退化成未配置场景，下面的断言会如实失败 */ }
  });
  const page = await ctx.newPage();
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await sleep(2000);

  await page.evaluate(() => document.getElementById('bookBtn').click());
  await sleep(400);
  const bookOk = await page.evaluate(() => document.getElementById('bookScrim').hidden === false
    && getComputedStyle(document.getElementById('bookScrim')).display !== 'none');
  console.log(`${bookOk ? 'OK  ' : 'FAIL'} bookBtn → bookScrim 打开`);
  await page.evaluate(() => { document.getElementById('bookScrim').hidden = true; });

  // watchBtn 打开抽屉（浏览器端 watchBtn 可见，JS 绑定无条件注册）
  await page.evaluate(() => document.getElementById('watchBtn').click());
  await sleep(300);
  const watchOk = await page.evaluate(() => document.getElementById('watchScrim').hidden === false);
  console.log(`${watchOk ? 'OK  ' : 'FAIL'} watchBtn → watchScrim 打开（已配端点）`);

  /* 反过来验一次：未配端点时不许打开一个「按了必然失败」的空面板。
     这条是 2026-12-08 新增的行为，没有它就无法区分「忘了配」和「打开坏了」。 */
  const bareCtx = await browser.newContext();   // 不注入 ENDPOINTS
  const bare = await bareCtx.newPage();
  await bare.goto(BASE, { waitUntil: 'domcontentloaded' });
  await sleep(1800);
  await bare.evaluate(() => document.getElementById('watchBtn').click());
  await sleep(300);
  const bareClosed = await bare.evaluate(() => document.getElementById('watchScrim').hidden === true);
  console.log(`${bareClosed ? 'OK  ' : 'FAIL'} 未配端点 → 不开面板（提示而非空抽屉）`);

  await browser.close();
  if (bookOk && watchOk && bareClosed) console.log('SMOKE OK');
  else { console.log('SMOKE FAIL'); process.exit(1); }
})().catch((e) => { console.error('FAIL:', e.message); process.exit(1); });
