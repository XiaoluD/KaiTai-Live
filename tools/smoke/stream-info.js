#!/usr/bin/env node
/* 流信息面板的「画面 / 已播 / 缓冲」数据来源（2026-12-13 新增）
 *
 * 为什么单独测这一支：这三行在 App 内**从来没有过读数**。
 *   · mpv 用 libmpv 渲染到自己的图层，`#video` 是空元素 —— `videoWidth`、
 *     `currentTime`、`buffered` 全部恒为 0/空表；
 *   · 唯一的读数来源是原生从 mpv 读属性再送回来（MpvPlayer.readMediaInfo →
 *     notifyMPV("media") → window.__mpv('media', json)）。
 * 而这条链在真实 App 里断过一次：网页 `mpvPlay()` 会把 `window.__mpvMedia` 清空，
 * mpv 对**相同分辨率**的新流又不会再发 width 变化通知 —— 换到一个同样 1080p 的台，
 * 面板就永远停在「等待流解析…」。修法是给面板加一条**主动要快照**的请求路径
 * （op=media，原生侧不去重）。这里把三条行为钉死：
 *   ① 打开面板 → 发一次 {action:'mpv', op:'media'}（且只在 mpv 起播时发）；
 *   ② 回包到了、面板正开着 → 就地重画（不用关掉再开一次）；
 *   ③ 已播 / 缓冲用原生读数（秒数说成人话），没有读数就写「—」不编造。
 *
 * 用法：node tools/smoke/stream-info.js http://127.0.0.1:39197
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

  // 假原生桥：只记录请求，不真干活。必须在页面脚本之前装 ——
  // nativeBridge 在 03-bridge 里按 window.webkit.messageHandlers.iptv 是否存在定下。
  await page.addInitScript(() => {
    window.__sent = [];
    const post = (msg) => {
      window.__sent.push(msg);
      return Promise.resolve(null);
    };
    window.webkit = {
      messageHandlers: { iptv: { postMessage: post } },
    };
    window.chrome = undefined;
  });

  await page.goto(BASE + '/index.html', { waitUntil: 'load' });
  await page.waitForTimeout(400);

  // 面板的九行来自 state.current / state.aggregated；这里给一个最小可用的频道，
  // 不去碰真实清单（清单内容是数据，不是这条测试的对象）。
  await page.evaluate(() => {
    state.current = { name: '测试台', group: '测试', url: 'http://example.test/a.m3u8' };
    state.aggregated = [];
  });

  const rowText = (label) => page.evaluate((l) => {
    let v = null;
    document.querySelectorAll('#streamInfoPop .si-row').forEach((r) => {
      if (r.querySelector('.si-k').textContent === l) v = r.querySelector('.si-v').textContent;
    });
    return v;
  }, label);

  // ① 没起播（mpvOn=false）时打开面板：不该白发请求（网页版没有原生，发了也是丢）
  const beforePlay = await page.evaluate(() => {
    window.__sent.length = 0;
    const btn = document.getElementById('streamInfoBtn');
    if (!document.getElementById('streamInfoPop').hidden) btn.click();
    btn.click();                                   // 打开
    const sentWhenOff = window.__sent.filter((m) => m.op === 'media').length;
    btn.click();                                   // 关掉，回到干净状态
    return sentWhenOff;
  });
  ok(beforePlay === 0, '没起播时打开面板不发 media 请求（没有原生可问）', '发了 ' + beforePlay + ' 次');

  // ② 起播后打开面板：发且只发一次 op=media
  const pull = await page.evaluate(() => {
    mpvOn = true;                                  // 模拟 mpv 已起播（静态页没有真内核）
    window.__sent.length = 0;
    document.getElementById('streamInfoBtn').click();   // 打开
    const reqs = window.__sent.filter((m) => m.action === 'mpv' && m.op === 'media');
    return { n: reqs.length, shape: reqs[0] || null };
  });
  ok(pull.n === 1, '打开面板就向原生要一次快照（op=media）', JSON.stringify(pull.shape));

  // ③ 回包（原生推送或快照回包走同一条消息）：面板开着 → 就地重画
  const live = await page.evaluate(() => {
    window.__mpv('media', JSON.stringify({
      w: 1920, h: 1080, fmt: 'h264', pix: 'yuv420p10le', fps: 25, kbps: 4200,
      pos: 3725, buf: 12.4,
    }));
    const read = (l) => {
      let v = null;
      document.querySelectorAll('#streamInfoPop .si-row').forEach((r) => {
        if (r.querySelector('.si-k').textContent === l) v = r.querySelector('.si-v').textContent;
      });
      return v;
    };
    return { 画面: read('画面'), 已播: read('已播'), 缓冲: read('缓冲') };
  });
  ok(/1920\s*×\s*1080/.test(live['画面'] || ''), '回包一到，画面行就地变成真读数（不用关开一次）', live['画面']);
  ok(/1 小时 02 分/.test(live['已播'] || ''),
    '已播用原生 time-pos，且秒数说成人话（3725 秒 → 1 小时 02 分）', live['已播']);
  ok(/12 秒/.test(live['缓冲'] || ''), '缓冲用原生 demuxer-cache-time − time-pos', live['缓冲']);

  // ④ 关掉面板后再来一条推送：不该重画（面板是「打开时取值」，关着就别算）
  const closed = await page.evaluate(() => {
    document.getElementById('streamInfoBtn').click();     // 关掉
    window.__mpv('media', JSON.stringify({ w: 1280, h: 720, pos: 10 }));
    const pop = document.getElementById('streamInfoPop');
    return { hidden: pop.hidden, html: pop.innerHTML.length };
  });
  ok(closed.hidden === true, '关掉面板后推送不会把面板弄回来');

  // ⑤ 读不到就写「—」，不编造：空回包（原生读不到尺寸时给的就是 {}）
  const empty = await page.evaluate(() => {
    document.getElementById('streamInfoBtn').click();     // 打开
    window.__mpv('media', '{}');
    const read = (l) => {
      let v = null;
      document.querySelectorAll('#streamInfoPop .si-row').forEach((r) => {
        if (r.querySelector('.si-k').textContent === l) v = r.querySelector('.si-v').textContent;
      });
      return v;
    };
    const out = { 画面: read('画面'), 已播: read('已播'), 缓冲: read('缓冲') };
    document.getElementById('streamInfoBtn').click();
    window.__mpvMedia = null;
    mpvOn = false;
    return out;
  });
  ok(!/1280|1920/.test(empty['画面'] || ''), '空回包时画面行不残留上一台的数字', empty['画面']);
  ok(empty['已播'] === '—' && empty['缓冲'] === '—',
    '没有读数时已播/缓冲写「—」，不编数字', empty['已播'] + ' / ' + empty['缓冲']);

  const real = errors.filter((e) => !/favicon/.test(e));
  ok(real.length === 0, '无未捕获异常', real.slice(0, 2).join(' | '));

  await browser.close();
  console.log(fail ? '\nSTREAM-INFO: FAIL（' + fail + ' 条）' : '\nSTREAM-INFO: OK');
  process.exit(fail ? 1 : 0);
})();
