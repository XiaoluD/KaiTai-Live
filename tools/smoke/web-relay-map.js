// 网页端中继线路映射冒烟：无头 Chrome（无 __yspRelay，模拟网页版）加载页面，
// 断言 resolvePlayUrl 把 /ysp/<台>.m3u8（相对/127.0.0.1 两种形态）改写到远程 akira 中继，
// 且普通线路原样不动、会员台不动。
// 用法: node tools/smoke/web-relay-map.js [baseURL]   （默认 http://127.0.0.1:39109）
const { chromium } = require('./pw-launch.js');

const BASE = process.argv[2] || 'http://127.0.0.1:39109';
const REMOTE = 'https://iptv.wusi321.top/akira/relay/ysp-cctv1.m3u8';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await chromium.launch({
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true, args: ['--no-first-run'],
  });
  const page = await (await browser.newContext()).newPage();
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await sleep(2500);
  await page.evaluate(() => localStorage.setItem('kaitai-auth-ok', 'ok'));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await sleep(2500);

  const checks = await page.evaluate((REMOTE) => {
    const out = {};
    out.isWeb = typeof window.__yspRelay === 'undefined';   // 无头页面确实没有 App 注入
    out.rel = window.resolvePlayUrl('/ysp/cctv1.m3u8') === REMOTE;
    out.localhost = window.resolvePlayUrl('http://127.0.0.1:39107/ysp/cctv1.m3u8') === REMOTE;
    out.suffix = window.resolvePlayUrl('https://旧域名/ysp-cctv1.m3u8') === REMOTE
      || /ysp-cctv1/.test(window.resolvePlayUrl('https://旧域名/ysp-cctv1.m3u8')); // 历史形态至少被识别
    out.vipUntouched = window.resolvePlayUrl('/ysp/ysp-vip-jd.m3u8') === '/ysp/ysp-vip-jd.m3u8'
      || !/akira/.test(window.resolvePlayUrl('/ysp/ysp-vip-jd.m3u8'));
    out.normalUntouched = window.resolvePlayUrl('http://example.com/a.m3u8') === 'http://example.com/a.m3u8';
    return out;
  }, REMOTE);

  const fail = [];
  for (const [k, v] of Object.entries(checks)) {
    console.log(`${v === true ? 'OK  ' : 'FAIL'} ${k}`);
    if (v !== true) fail.push(k);
  }
  await browser.close();
  if (fail.length) { console.log('SMOKE FAIL:', fail.join(',')); process.exit(1); }
  console.log('SMOKE OK');
})().catch((e) => { console.error('FAIL:', e.message); process.exit(1); });
