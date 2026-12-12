#!/usr/bin/env node
/* 录制链路的请求契约 + 桥的失败语义（2026-12-13 新增）
 *
 * 为什么测这个：录制是**唯一会产生不可挽回损失**的功能 —— 请求发出去、原生没收到、
 * 或者字段拼错（format 写成 "TS"、stopAfter 单位当分钟），症状都是「界面说建了，
 * 到点没录到，事后才知道」。它只跨一次边界（web → 原生 action 字符串），
 * 恰好是能用报文断言钉死的地方。
 *
 * 两件事在这里一起守：
 *   ① rec-create 报文：字段名、单位、默认值，以及「格式设置真的传下去了」；
 *   ② 桥的三种失败：回错误、抛异常、**永不回包**。第三种是 2026-12-12 修的那条
 *      超时 —— 没有它，Promise 永不 settle，调用方永远卡在 loading。
 *
 * 能力开关走 window.__kaitaiCaps（03-bridge 的 capOn），不再靠伪造 window.webkit
 * 来「碰巧」让 REC_SUPPORT 成立。
 *
 * 用法：node tools/smoke/rec-bridge.js http://127.0.0.1:39107
 */
const { chromium, executablePath } = require('./pw-launch.js');

const BASE = process.argv[2] || 'http://127.0.0.1:39107';
let fail = 0;
const ok = (cond, label, extra) => {
  if (!cond) fail++;
  console.log((cond ? 'OK  ' : 'FAIL') + ' ' + label + (extra !== undefined ? ' — ' + extra : ''));
};

(async () => {
  const browser = await chromium.launch({
    executablePath, headless: true, args: ['--no-first-run'],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));

  // 能力开关 + 假桥。必须在页面脚本之前：capOn 在启动时被 setupRecording 调用。
  await page.addInitScript(() => {
    window.__kaitaiCaps = { rec: true, ai: false };
    window.__sent = [];
    // 每条请求按 action 决定怎么「失败」，用例里用 window.__mode 切换
    window.__mode = 'ok';
    window.webkit = {
      messageHandlers: {
        iptv: {
          postMessage(req) {
            window.__sent.push(req);
            if (req.action === 'never') return new Promise(() => {});       // 永不回包
            if (window.__mode === 'reject') return Promise.reject(new Error('原生侧崩了'));
            if (window.__mode === 'err') return Promise.resolve({ __error: '并发已满' });
            return Promise.resolve({ id: 'task-1', tasks: [] });
          },
        },
      },
    };
  });

  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () => document.querySelectorAll('#list .chan').length > 0,
    null, { timeout: 15000 });
  await page.addScriptTag({
    content: 'window.__R = { recCreate, recCall, recFormat, store, STORE_KEYS };',
  });

  const res = await page.evaluate(async () => {
    const R = window.__R;
    const out = {};
    const put = (label, pass, detail) => { out[label] = { pass: !!pass, detail: String(detail) }; };
    const lastRec = () => [...window.__sent].reverse().find((r) => r.action === 'rec-create') || {};

    // 0. 能力开关可**运行时**切换（capOn 是查询函数而非加载期常量）：
    //    关掉之后必须当场拒绝，且一条请求都不发。这条同时证明「网页版/降级环境」那条
    //    分支是活的 —— 以前 REC_SUPPORT 是常量，这分支除了重载页面根本走不到。
    window.__sent.length = 0;
    window.__kaitaiCaps = { rec: false };
    const [, errCap] = await R.recCreate('http://x/a.m3u8', 'CCTV1', 'x', 1, 0);
    window.__kaitaiCaps = { rec: true };
    put('cap-off', errCap === '录制仅 App 内可用' && window.__sent.length === 0,
      `err=${errCap} sent=${window.__sent.length}`);

    // 1. 正常创建：报文完整、单位正确
    window.__sent.length = 0;
    window.__mode = 'ok';
    const START = 1700000000000;
    const [id1, err1] = await R.recCreate('http://x/a.m3u8', 'CCTV1', '新闻联播', START, 1800000);
    const req = lastRec();
    put('payload',
      err1 === null && id1 === 'task-1' &&
      req.url === 'http://x/a.m3u8' && req.channel === 'CCTV1' && req.title === '新闻联播' &&
      req.startAt === START && req.stopAfter === 1800000 && typeof req.format === 'string',
      `id=${id1} err=${err1} url=${req.url} start=${req.startAt} stop=${req.stopAfter}`);

    // 2. 没地址就不发请求：宁可当场报错，也不要给原生发一条 url 为空的录制
    window.__sent.length = 0;
    const [, err2] = await R.recCreate('', 'CCTV1', 'x', START, 0);
    put('no-url', err2 === '该频道地址不支持录制' && window.__sent.length === 0,
      `err=${err2} sent=${window.__sent.length}`);

    // 3. 格式设置真的传下去了（ts 档：compress 必须为 false，不该两条规则打架）
    R.store.set(R.STORE_KEYS.recFormat, 'ts');
    window.__sent.length = 0;
    await R.recCreate('http://x/a.m3u8', 'CCTV1', 'x', START, 0);
    const tsReq = lastRec();
    put('format-ts', tsReq.format === 'ts' && tsReq.compress === false,
      `format=${tsReq.format} compress=${tsReq.compress}`);

    // 4. mp4 档 + 开启压缩 → compress=true
    R.store.set(R.STORE_KEYS.recFormat, 'mp4');
    R.store.set(R.STORE_KEYS.recCompress, '1');
    window.__sent.length = 0;
    await R.recCreate('http://x/a.m3u8', 'CCTV1', 'x', START, 0);
    const mp4Req = lastRec();
    put('format-mp4-compress', mp4Req.format === 'mp4' && mp4Req.compress === true,
      `format=${mp4Req.format} compress=${mp4Req.compress}`);
    R.store.set(R.STORE_KEYS.recCompress, '0');

    // 5. 原生回 {__error} → 文案原样透传给界面
    window.__mode = 'err';
    const [, err5] = await R.recCreate('http://x/a.m3u8', 'CCTV1', 'x', START, 0);
    put('bridge-error', err5 === '并发已满', 'err=' + err5);

    // 6. 桥 reject（WKWebView 的 reply(nil, err)）→ 包成 __error，不能让 await 冒泡到调用方
    window.__mode = 'reject';
    let threw = '';
    let err6 = null;
    try { [, err6] = await R.recCreate('http://x/a.m3u8', 'CCTV1', 'x', START, 0); }
    catch (e) { threw = String(e); }
    put('bridge-reject', !threw && err6 === '原生侧崩了', threw ? 'threw:' + threw : 'err=' + err6);
    window.__mode = 'ok';

    // 7. 桥永不回包 → 超时兜底（300ms 试，正式默认 30s）
    const t0 = Date.now();
    const r7 = await R.recCall('never', {}, 300);
    const ms = Date.now() - t0;
    put('timeout', !!(r7 && r7.__error) && /无响应/.test(r7.__error) && ms < 2000,
      `${ms}ms ${r7 && r7.__error}`);

    return out;
  });

  const board = [
    ['cap-off', '能力关掉后当场拒绝且不发请求（开关可运行时切换）'],
    ['payload', 'rec-create 报文完整：url / 频道 / 片名 / 起点 / 时长 / 格式'],
    ['no-url', '没地址当场报错，不给原生发空 url 请求'],
    ['format-ts', '格式设 ts 时 format=ts 且 compress=false（两条规则不打架）'],
    ['format-mp4-compress', '格式设 mp4 + 开压缩时 compress=true'],
    ['bridge-error', '原生回 {__error} 时文案原样透传（如「并发已满」）'],
    ['bridge-reject', '桥 reject 时包成错误值，不把异常冒给调用方'],
    ['timeout', '桥永不回包时会超时返回，不会永久挂住'],
  ];
  for (const [k, label] of board) {
    const r = res[k] || { pass: false, detail: 'missing' };
    ok(r.pass, label, r.detail);
  }

  ok(errors.length === 0, 'pageerror 为 0', errors.length || '0');
  await browser.close();
  console.log(fail ? 'REC-BRIDGE: FAIL' : 'REC-BRIDGE: OK');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('REC-BRIDGE: FAIL', e); process.exit(1); });
