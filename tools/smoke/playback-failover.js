#!/usr/bin/env node
/* 播放失败的换线决策（2026-12-13 新增）
 *
 * 为什么测这个：`tryNextItemOnFail` 决定「这条线路挂了之后该试哪一条」，是四件事
 * 叠在一起的小状态机 —— 记住失败过的线路、按频道名跨聚合条目收集候选、过滤掉
 * 不能播的扩展名、试遍就停。它错了的症状是「换线换到第一条又循环回去」或者
 * 「明明还有三条线路，却直接报播不了」。而它跑在**媒体错误回调**里，人眼很难复现。
 *
 * 测的是决策不是播放：playChannel 打成 spy，只记录「打算切到哪条」。真实切台由
 * ai-protocol.js 端到端守。setTimeout 里的 1.5 秒延迟是真延时，这里等它。
 *
 * 用法：node tools/smoke/playback-failover.js http://127.0.0.1:39107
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

  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () => document.querySelectorAll('#list .chan').length > 0,
    null, { timeout: 15000 });
  await page.addScriptTag({
    content: 'window.__R = { state, tryNextItemOnFail };',
  });

  const res = await page.evaluate(async () => {
    const R = window.__R;
    const out = {};
    const put = (label, pass, detail) => { out[label] = { pass: !!pass, detail: String(detail) }; };
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));

    const NAME = 'TEST-FAILOVER';
    const mkItem = (letter, ext) => ({
      ch: { name: NAME, url: 'http://t/' + letter + '.' + ext, group: '测试' },
      src: { id: 's-' + letter, name: '源' + letter },
    });
    const entry = { name: NAME, cat: '测试', tvgId: '', items: [mkItem('a', 'm3u8'), mkItem('b', 'm3u8'), mkItem('c', 'm3u8'), mkItem('d', 'flv')] };
    const origAgg = R.state.aggregated;
    R.state.aggregated = origAgg.concat([entry]);

    const realPlay = window.playChannel;
    const plays = [];
    window.playChannel = (ch, src, auto) => { plays.push({ url: ch.url, auto: !!auto }); };

    // 1. 第一条线路挂了 → 返回 true，1.5 秒后自动切到第二条（auto=true）
    R.state.current = entry.items[0].ch;
    const r1 = R.tryNextItemOnFail();
    await wait(1700);
    put('next-route', r1 === true && plays.length === 1 && plays[0].url === 'http://t/b.m3u8' && plays[0].auto === true,
      `ret=${r1} plays=${plays.map((p) => p.url).join('|')} auto=${plays[0] && plays[0].auto}`);

    // 2. 第二条也挂了 → 切第三条（说明失败记录在累积，不会回头重试 b）
    R.state.current = entry.items[1].ch;
    const r2 = R.tryNextItemOnFail();
    await wait(1700);
    put('skip-failed', r2 === true && plays.length === 2 && plays[1].url === 'http://t/c.m3u8',
      `ret=${r2} plays=${plays.map((p) => p.url).join('|')}`);

    // 3. 第三条也挂 → 没有候选了，返回 false（.flv 不是可换的线路）
    R.state.current = entry.items[2].ch;
    const r3 = R.tryNextItemOnFail();
    await wait(1700);
    put('exhausted', r3 === false && plays.length === 2,
      `ret=${r3} plays=${plays.length}`);

    // 4. 把那条 flv 改成 mp4 → 又能换了。证明第 3 步的 false 来自**扩展名过滤**，
    //    不是「候选数用完」，否则把扩展名改掉它照样该是 false。
    entry.items[3].ch.url = 'http://t/d.mp4';
    R.state.current = entry.items[2].ch;
    const r4 = R.tryNextItemOnFail();
    await wait(1700);
    put('ext-filter', r4 === true && plays.length === 3 && plays[2].url === 'http://t/d.mp4',
      `ret=${r4} last=${plays[2] && plays[2].url}`);

    // 5. 主动点击（auto=false）清空失败记录 → 三条 m3u8 又都可试
    //    ⚠️ 这里**不能**用「再触发一次换线、数第 4 次播放」来验（2026-12-13 改）。
    //    那条路要先调真的 playChannel，而无头环境里 http://t/a.m3u8 必然异步失败，
    //    失败回调又会自己换线 —— 数出来的播放次数取决于这个异步赛跑谁先到，
    //    实测 3 次里挂 2 次。改成直接看那条被清空的记录本身：
    //    playChannel 第一行就是 `if (!auto) playerFailedUrls = null`，同步可读、无歧义。
    //    ⚠️ 它是 40-playback.js 里的 `let`（全局词法绑定，不是 window 属性）——
    //    必须按裸标识符读，写成 window.playerFailedUrls 只会拿到 undefined。
    const hadFailures = !!(playerFailedUrls && playerFailedUrls.size > 0);
    window.playChannel = realPlay;
    try { realPlay(entry.items[0].ch, null, false); } catch (e) { /* 播放本身在无头环境会失败，不影响判定 */ }
    const cleared = playerFailedUrls === null;
    R.state.current = null;   // 让随后异步失败路径直接 bail，不污染后续用例
    put('manual-reset', hadFailures && cleared === true,
      `挂之前有失败记录=${hadFailures} 点击后清空=${cleared}`);

    R.state.aggregated = origAgg;
    R.state.current = null;
    if (typeof destroyHls === 'function') { try { destroyHls(); } catch (e) {} }
    return out;
  });

  const board = [
    ['next-route', '线路挂了自动换下一条（auto=true，不是当作用户点击）'],
    ['skip-failed', '已失败的线路不再重试，接着往后换'],
    ['exhausted', '候选试完返回 false（而不是死循环）'],
    ['ext-filter', '换线只认 m3u8/mp4，flv 不被当成候选'],
    ['manual-reset', '用户主动点击会清空失败记录，让所有线路重新可试'],
  ];
  for (const [k, label] of board) {
    const r = res[k] || { pass: false, detail: 'missing' };
    ok(r.pass, label, r.detail);
  }

  ok(errors.length === 0, 'pageerror 为 0', errors.length || '0');
  await browser.close();
  console.log(fail ? 'PLAYBACK-FAILOVER: FAIL' : 'PLAYBACK-FAILOVER: OK');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('PLAYBACK-FAILOVER: FAIL', e); process.exit(1); });
