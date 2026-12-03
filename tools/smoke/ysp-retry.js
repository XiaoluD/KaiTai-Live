// 央视频中继失败自愈冒烟：模拟内嵌播放器 fail / ended，验证
//   ① 中继还挂着（502）→ 覆盖层先亮中继真实原因，延迟补枪后再透出 mpv 原始错误
//   ② 探测时中继已恢复（200）→ 自动重播一次（mpvPlay 被再次调用）
//   ③ 同一播放动作只补一轮（第二次 fail 直接报错，不再探测）
//   ④ ended（EOF）同样走自愈——直播没有「播完」，EOF 是中继给了毒响应（2026-12-03 实锤）
// 用法: node tools/smoke/ysp-retry.js [baseURL]   （默认 http://127.0.0.1:39107）
//
// 注意：必须 stub __yspRelay + yspIds，否则 resolvePlayUrl 走网页分支把 /ysp/<台>.m3u8
// 映射到远程 akira 中继（2026-12-03 网页端修复），自愈逻辑按设计不接管那种地址。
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

  // 布置：模拟 App 内嵌环境（中继桥存在 + cctv6 在中继名单）；当前频道是中继线路；
  // stub 原生桥与延迟补枪间隔（真实环境 20 秒，测试等不起）
  await page.evaluate(() => {
    window.__yspRelay = true;
    yspIds = new Set(['cctv6']);
    state.current = { name: 'CCTV6电影', url: '/ysp/cctv6.m3u8', group: '央视频' };
    state.yspRetried = null;
    yspHealRetryMs = 300;
    window.__mpvPlayCalls = 0;
    window.__origMpvPlay = mpvPlay;
    mpvPlay = async () => { window.__mpvPlayCalls++; };
  });

  // ① 中继 502：覆盖层先亮真实原因（恢复中提示的副文案），延迟补枪仍 502 后透出原始错误
  await page.evaluate(() => {
    window.__origFetch = window.fetch;
    window.fetch = async () => new Response('上游不可用：票池已满（每分钟上限 18 张）', { status: 502 });
    window.__mpv('fail', 'loading failed');
  });
  await sleep(400);
  const overlay1 = await page.evaluate(() => document.getElementById('overlay').textContent);
  check('fail 后覆盖层透出中继真实原因', overlay1.includes('票池已满'));
  await sleep(600);   // 等 300ms 的延迟补枪打完（仍是 502）
  const overlay1b = await page.evaluate(() => document.getElementById('overlay').textContent);
  check('延迟补枪失败后才亮 mpv 原始错误', overlay1b.includes('loading failed'));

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
  check('同一播放动作只补一轮（不再探测）', noRefetch === 0);

  // ④ ended（EOF）也走自愈：中继已恢复时自动重播，不再晾「播放已结束」
  await page.evaluate(() => {
    state.yspRetried = null;
    window.__mpvPlayCalls = 0;
    window.fetch = async () => new Response('#EXTM3U\n', { status: 200 });
    window.__mpv('ended');
  });
  await sleep(400);
  const endedReplayed = await page.evaluate(() => window.__mpvPlayCalls);
  check('ended（EOF）同样自动重播一次', endedReplayed === 1);

  // 收尾：还原 stub
  await page.evaluate(() => {
    window.fetch = window.__origFetch;
    mpvPlay = window.__origMpvPlay;
  });

  console.log(failed === 0 ? 'SMOKE OK' : 'SMOKE FAILED: ' + failed);
  await browser.close();
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
