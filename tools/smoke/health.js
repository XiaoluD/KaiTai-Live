// 页面健康冒烟：无头 Chrome 加载 App 内嵌页，断言核心元素与无 JS 错误。
// 用法: node tools/smoke/health.js [baseURL]   （默认 http://127.0.0.1:39107）
// 通过标准: 全部断言 OK 且 pageerror 为 0 —— 见 docs/validation-map.md §2.1
const { chromium } = require('./pw-launch.js');

const BASE = process.argv[2] || 'http://127.0.0.1:39107';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await chromium.launch({
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true, args: ['--no-first-run'],
  });
  const page = await (await browser.newContext()).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 200)));
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await sleep(2500);

  const checks = await page.evaluate(() => {
    const $ = (id) => document.getElementById(id);
    return {
      title: document.title.includes('开台直播'),
      hasLivekit: typeof window.LivekitClient !== 'undefined',
      railList: !!$('list'),
      groups: !!$('groups'),
      catSel: !!$('catSel'),          // 分类下拉（2026-12-11 起分类区的主体控件）
      catView: !!$('catView'),
      watchBtn: !!$('watchBtn'),
      // 2026-12-12 十改：顶栏的 bookBtn / recBtn 合成侧栏一颗铃铛，
      // 两个 scrim（bookScrim / recScrim）合成一个 notifyScrim。
      notifyBtn: !!$('notifyBtn'),
      q: !!$('q'),
      scrimPattern: !!$('notifyScrim') && !!$('settingsScrim') && !!$('aiScrim') && !!$('watchScrim'),
      // 2026-12-13 十五改：分段按钮（[data-nseg] / [data-npane]）撤了 —— 预约与录制
      // 两份清单现在上下摞着同时可见，改验「两段都在」（data-nsec = 滚动定位锚点）。
      segTabs: document.querySelectorAll('#notifyScrim [data-nsec]').length === 2,
      chanCount: document.querySelectorAll('.chan').length,
    };
  });

  const fail = [];
  for (const [k, v] of Object.entries(checks)) {
    const ok = k === 'chanCount' ? true : v === true;
    console.log(`${ok ? 'OK  ' : 'FAIL'} ${k}: ${JSON.stringify(v)}`);
    if (!ok) fail.push(k);
  }
  if (checks.chanCount === 0) { console.log('WARN chanCount=0（源可能未加载，若本地起播正常可忽略）'); }
  console.log(`pageerror: ${errors.length}`);
  errors.slice(0, 5).forEach((e) => console.log('  ERR:', e));
  await browser.close();
  if (fail.length || errors.length) { console.log('SMOKE FAIL:', fail.join(',')); process.exit(1); }
  console.log('SMOKE OK');
})().catch((e) => { console.error('FAIL:', e.message); process.exit(1); });
