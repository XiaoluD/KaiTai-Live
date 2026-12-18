// 播放栏真实点击契约（2026-12-17，Windows 安装版事故回归）
//
// 事故：点一次暂停键 = 暂停又立刻恢复（tick.log 里同一毫秒 `pause=true` / `pause=false` 两条），
// 看起来「播放栏图标全不生效」。机制：
//   #pause 的 click 处理器里 setPauseUI() 重写 $('pause').innerHTML → 被点的 <svg> 当场脱离文档
//   → 事件继续冒泡到 #screen → 旧的 `e.target.closest('.playbar')` 对脱离节点返回 null
//   → 被误判成「点了画面」→ 处理器再合成一次 $('pause').click() → 第二次 toggle 把它恢复了。
// 这里用真 Chrome + 真鼠标点击（不是 dispatchEvent）把「一次点击只发一条 mpv pause」钉死，
// 同时守住「点画面仍然单次切换」这条被 screenClickTarget 保护的既有行为。
//
// 纯前端：静态服务 + 桩桥（embedded=true，走 mpv 分支），不需要真 App。
const { chromium, executablePath, PW_DESC } = require('./pw-launch.js');

const BASE = (process.argv.slice(2).find((a) => /^https?:\/\//.test(a))) || process.env.NEMO_BASE || 'http://127.0.0.1:39107';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
const ok = (cond, label, extra) => {
  console.log((cond ? 'OK  ' : 'FAIL') + ' ' + label + (extra !== undefined ? ' → ' + extra : ''));
  if (!cond) fail = 1;
};

(async () => {
  console.log('[playbar-click] ' + PW_DESC);
  const browser = await chromium.launch({ executablePath, headless: true, args: ['--no-first-run', '--no-proxy-server'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });

  // 桩桥：只要 mpv 分支被真走到（hasEmbeddedPlayer=true），别的 action 一律空对象放行
  await ctx.addInitScript(() => {
    window.__calls = [];
    window.__listeners = {};
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' } },
      invoke(cmd, args) {
        if (cmd !== 'bridge') return Promise.resolve(null);
        const m = (args && args.msg) || {};
        if (m.action !== 'jslog') window.__calls.push(m);
        if (m.action === 'mpv') {
          if (m.op === 'render') return Promise.resolve({ ok: true, gpu: true });
          if (m.op === 'getopt') return Promise.resolve({ ok: true, value: '' });
          return Promise.resolve({ ok: true });
        }
        if (m.action === 'probe') return Promise.resolve({ players: [], embedded: true, version: 'test' });
        if (m.action === 'pip') return Promise.resolve({ ok: true });
        if (m.action === 'config-load') return Promise.resolve({ content: '{}' });
        if (m.action === 'window-fs') {
          setTimeout(() => (window.__listeners['winfs'] || []).forEach((cb) => cb({ payload: !!m.on })), 30);
          return Promise.resolve({ ok: true });
        }
        return Promise.resolve({});
      },
      transformCallback: (cb) => cb,
    };
    window.__TAURI__ = {
      event: {
        listen(name, cb) {
          (window.__listeners[name] = window.__listeners[name] || []).push(cb);
          return Promise.resolve(() => {});
        },
      },
      window: { getCurrentWindow: () => ({ minimize() {}, toggleMaximize() {}, close() {}, isMaximized: () => Promise.resolve(false) }) },
    };
  });

  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 300)));
  await page.route('**/*', (route) => {
    const u = route.request().url();
    if (u.startsWith(BASE) || u.startsWith('data:') || u.startsWith('blob:')) return route.continue();
    return route.abort();
  });
  await page.goto(BASE.replace(/\/$/, '') + '/index.html', { waitUntil: 'domcontentloaded' });
  await sleep(3000);

  // 就位：已起播、mpv 在线、暂停可用、浮层收起、控制条亮着
  await page.evaluate(() => {
    mpvOn = true;
    mpvPaused = false;
    pipOn = false;
    enablePause(true);
    setOverlay(null);
    state.current = { url: 'http://127.0.0.2:39199/fake.m3u8', name: '测试台', group: '测试' };
    if (typeof syncHqButton === 'function') syncHqButton();
    document.body.classList.remove('fs-mode', 'fs-idle', 'pb-idle');
    window.__calls.length = 0;
  });
  await sleep(200);

  const pre = await page.evaluate(() => ({
    embedded: hasEmbeddedPlayer,
    pauseDisabled: document.getElementById('pause').disabled,
    barVisible: getComputedStyle(document.querySelector('.playbar')).opacity,
  }));
  ok(pre.embedded === true, '桩桥下走 mpv 分支（hasEmbeddedPlayer）', String(pre.embedded));
  ok(pre.pauseDisabled === false, '起播后暂停键可用', String(pre.pauseDisabled));

  const centerOf = (id) => page.evaluate((id) => {
    const el = document.getElementById(id);
    const b = el.getBoundingClientRect();
    return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) };
  }, id);

  // 只取这一轮点击之后新增的 bridge 调用
  const callsSince = (n) => page.evaluate((n) => window.__calls.slice(n).map((m) => ({
    action: m.action, op: m.op, paused: m.paused, on: m.on, volume: m.volume, value: m.value,
  })), n);
  const callCount = () => page.evaluate(() => window.__calls.length);
  const pauseCalls = (calls) => calls.filter((c) => c.action === 'mpv' && c.op === 'pause');

  // ---------- 1. 播放栏暂停键：一次点击 = 一条 pause=true ----------
  const p = await centerOf('pause');
  let n = await callCount();
  await page.mouse.click(p.x, p.y);
  await sleep(350);
  let calls = await callsSince(n);
  let pc = pauseCalls(calls);
  let st = await page.evaluate(() => ({ mpvPaused, dis: document.getElementById('pause').disabled }));
  ok(pc.length === 1, '点一次暂停键只发一条 mpv pause（不是 toggled 两次）',
    pc.length + ' 条: ' + JSON.stringify(pc.map((c) => c.paused)));
  ok(pc.length === 1 && pc[0].paused === true && st.mpvPaused === true, '第一下 = 暂停', 'paused=' + st.mpvPaused);

  // 第二下恢复播放（同一颗键、同一条路径）
  n = await callCount();
  await page.mouse.click(p.x, p.y);
  await sleep(350);
  calls = await callsSince(n);
  pc = pauseCalls(calls);
  st = await page.evaluate(() => ({ mpvPaused }));
  ok(pc.length === 1 && pc[0].paused === false && st.mpvPaused === false, '再点一下 = 恢复播放（仍只发一条）',
    JSON.stringify(pc.map((c) => c.paused)) + ' mpvPaused=' + st.mpvPaused);

  // ---------- 2. 点画面仍单次切换（screenClickTarget 的既有契约不能被修坏） ----------
  n = await callCount();
  await page.mouse.click(720, 420);
  await sleep(350);
  calls = await callsSince(n);
  pc = pauseCalls(calls);
  st = await page.evaluate(() => ({ mpvPaused }));
  ok(pc.length === 1 && pc[0].paused === true && st.mpvPaused === true, '点画面一次 = 单次切换暂停', JSON.stringify(pc.map((c) => c.paused)));

  // ---------- 3. 同类按钮：音量为 0 只发一条、重试只走一轮 ----------
  // 复位到播放中
  await page.evaluate(() => { mpvPaused = false; setPauseUI(false); applyVolume(50, false); });
  await sleep(150);
  const v = await centerOf('volico');
  n = await callCount();
  await page.mouse.click(v.x, v.y);
  await sleep(350);
  calls = await callsSince(n);
  const vol0 = calls.filter((c) => c.action === 'mpv' && c.op === 'volume' && (c.value === 0 || c.volume === 0));
  const pauseFromVol = pauseCalls(calls);
  ok(vol0.length === 1 && pauseFromVol.length === 0, '点静音键 = 单条 volume=0，且不误触暂停',
    'vol0=' + vol0.length + ' pause=' + pauseFromVol.length);

  const r = await centerOf('retry');
  n = await callCount();
  await page.mouse.click(r.x, r.y);
  await sleep(600);
  calls = await callsSince(n);
  const stops = calls.filter((c) => c.action === 'mpv' && c.op === 'stop');
  const plays = calls.filter((c) => c.action === 'mpv' && c.op === 'play');
  ok(stops.length === 1 && plays.length === 1, '点重试 = 停一次、播一次（不重复起播）', 'stop=' + stops.length + ' play=' + plays.length);

  ok(errors.length === 0, '页面无未捕获异常', errors.join(' | ') || '无');

  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
