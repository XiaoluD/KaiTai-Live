// 央视频中继失败自愈冒烟：模拟内嵌播放器 fail，验证
//   ① 中继还挂着（502）→ 覆盖层给出中继返回的真实原因（不再是干巴巴的 loading failed）
//   ② 探测时中继已恢复（200）→ 自动重播一次（mpvPlay 被再次调用）
//   ③ 同一播放动作只补一枪（第二次 fail 直接报错，不再探测）
// 用法: node tools/smoke/ysp-retry.js [baseURL]   （默认 http://127.0.0.1:39107）
const { chromium } = require('./pw-launch.js');

const BASE = process.argv[2] || 'http://127.0.0.1:39107';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok) => {
  console.log((ok ? 'OK  ' : 'FAIL') + ' ' + name);
  if (!ok) failed++;
};

(async () => {
  const browser = await chromium.launch({
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true, args: ['--no-first-run'],
  });
  const page = await (await browser.newContext()).newPage();
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => localStorage.setItem('kaitai-auth-ok', 'ok'));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await sleep(2500);

  // 布置：当前频道是央视频中继线路；stub 原生桥（真实环境由 WKWebView 注入）
  await page.evaluate(() => {
    state.current = { name: 'CCTV6电影', url: '/ysp/cctv6.m3u8', group: '央视频' };
    state.yspRetried = null;
    window.__mpvPlayCalls = 0;
    window.__origMpvPlay = mpvPlay;
    mpvPlay = async () => { window.__mpvPlayCalls++; };
  });

  // ① 中继 502：应透出真实原因
  await page.evaluate(() => {
    window.__origFetch = window.fetch;
    window.fetch = async () => new Response('上游不可用：票池已满（每分钟上限 18 张）', { status: 502 });
    window.__mpv('fail', 'loading failed');
  });
  await sleep(400);
  const overlay1 = await page.evaluate(() => document.getElementById('overlay').textContent);
  check('fail 后覆盖层透出中继真实原因', overlay1.includes('票池已满'));
  check('失败文案仍保留 mpv 原始错误', overlay1.includes('loading failed'));

  // ② 新的播放动作（yspRetried 重置）+ 中继已恢复：应自动重播
  await page.evaluate(() => {
    state.yspRetried = null;
    window.fetch = async () => new Response('#EXTM3U\n', { status: 200 });
    window.__mpv('fail', 'loading failed');
  });
  await sleep(400);
  const replayed = await page.evaluate(() => window.__mpvPlayCalls);
  check('中继恢复时自动重播一次', replayed === 1);

  // ③ 同一播放动作不重复补枪：第二次 fail 直接报错、不再 fetch
  await page.evaluate(() => {
    window.__fetchCalls = 0;
    window.fetch = async () => { window.__fetchCalls++; return new Response('x', { status: 502 }); };
    window.__mpv('fail', 'loading failed');
  });
  await sleep(300);
  const noRefetch = await page.evaluate(() => window.__fetchCalls);
  check('同一播放动作只补一枪（不再探测）', noRefetch === 0);

  // 换台后（playChannel 重置 yspRetried）额度恢复——这里直接模拟换台语义
  await page.evaluate(() => {
    window.fetch = window.__origFetch;
    mpvPlay = window.__origMpvPlay;
  });

  console.log(failed === 0 ? 'SMOKE OK' : 'SMOKE FAILED: ' + failed);
  await browser.close();
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
