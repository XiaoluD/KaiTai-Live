// 原生壳里的全屏契约（2026-12-13 重做后的回归闸门）。
//
// 为什么单独一条、不塞进 stage.js：这段要在**假装自己是 Tauri 壳**的页面里跑
// （注入 `__TAURI_INTERNALS__`，让 js/00-tauri-bridge.js 真的把桥装起来），
// 而 stage.js 那一整页是"浏览器壳"语义，两边混在一起会把别的断言带歪。
//
// 钉的是这次真机 bug 的三条契约：
//   ① Tauri 壳里点全屏 → **只发** `{action:'window-fs', on:true}`，
//      不再调那个永远返回 Err 的 `mpv fullscreen`（旧实现的半套全屏根因）；
//   ② 点完**不能自己加** body.fs-mode —— 窗口还在动画里，类名先加就又是一次"UI 全屏、画面没全屏"；
//   ③ `winfs` 事件（原生广播的窗口状态）是 fs-mode 的唯一写入口：true 进、false 出。
//
// 跑法：bash tools/smoke/run-web.sh（清单里叫 fullscreen-native），或
//       node tools/smoke/fullscreen-native.js http://127.0.0.1:39199
const { chromium, executablePath } = require('./pw-launch.js');

const BASE = process.argv[2] || process.env.NEMO_BASE || 'http://127.0.0.1:39199';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
const ok = (cond, label, extra) => {
  console.log((cond ? 'OK  ' : 'FAIL') + ' ' + label + (extra !== undefined ? ' → ' + extra : ''));
  if (!cond) fail = 1;
};

(async () => {
  const browser = await chromium.launch({ executablePath, headless: true, args: ['--no-first-run'] });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 840 } });

  // 注入一个最小的 Tauri IPC：契约是 invoke(cmd, args) → Promise。
  // 垫片看到它就会装桥、标 __nemoShell='tauri2'，并注册 listen('winfs')。
  await ctx.addInitScript(() => {
    window.__ipc = [];
    window.__winfs = {};
    window.__TAURI_INTERNALS__ = {
      invoke: (cmd, args) => {
        window.__ipc.push({ cmd, args });
        return Promise.resolve({ ok: true });
      },
    };
    window.__TAURI__ = {
      event: {
        listen: (name, fn) => {
          window.__winfs[name] = fn;
          return Promise.resolve(() => {});
        },
      },
    };
  });

  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 200)));
  await page.goto(BASE + '/index.html', { waitUntil: 'load' });
  await sleep(2500);

  // ---- 0. 前提：桥装上了、壳标对了 ----
  const boot = await page.evaluate(() => ({
    shell: window.__nemoShell,
    hasBridge: !!(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.iptv),
    hasWinfs: typeof (window.__winfs || {}).winfs === 'function',
    hasApply: typeof window.__nemoWinFs === 'function',
  }));
  ok(boot.shell === 'tauri2', '垫片标出 Tauri 壳（__nemoShell=tauri2）', String(boot.shell));
  ok(boot.hasBridge, 'nativeBridge 就位（window.webkit.messageHandlers.iptv）');
  ok(boot.hasWinfs, '注册了 winfs 事件监听');
  ok(boot.hasApply, '暴露了 window.__nemoWinFs（fs-mode 的唯一写入口）');

  // ---- 1. 点全屏：只发请求，不自己加类名 ----
  const click = await page.evaluate(async () => {
    document.body.classList.remove('fs-mode', 'fs-idle');
    window.__ipc.length = 0;
    document.getElementById('fullscreen').click();
    await new Promise((r) => setTimeout(r, 120));
    const sent = window.__ipc.filter((c) => c.cmd === 'bridge').map((c) => c.args && c.args.msg);
    return {
      sent,
      fsClass: document.body.classList.contains('fs-mode'),
      mpvFullscreen: sent.some((m) => m && m.action === 'mpv' && m.op === 'fullscreen'),
    };
  });
  const req = click.sent.find((m) => m && m.action === 'window-fs');
  ok(!!req, '点全屏 → 向原生发 window-fs 请求', JSON.stringify(click.sent));
  ok(req && req.on === true, '请求载荷是 on:true（进入全屏，不用 toggle）', JSON.stringify(req));
  ok(!click.mpvFullscreen, '不再调 mpv fullscreen（那是 Tauri 侧未实现、恒失败的 op）');
  ok(click.fsClass === false, '点完不自己挂 fs-mode（等窗口状态回来再加）');

  // ---- 2. winfs 事件是唯一写入口 ----
  const events = await page.evaluate(() => {
    const fire = (v) => {
      const fn = window.__winfs.winfs;
      if (typeof fn === 'function') fn({ payload: v });
    };
    const out = {};
    out.before = document.body.classList.contains('fs-mode');
    fire(true);
    out.afterOn = document.body.classList.contains('fs-mode');
    fire(false);
    out.afterOff = document.body.classList.contains('fs-mode');
    // 载荷缺失不能抛（原生那边 emit 的是裸 bool，但别假设）
    let threw = false;
    try { fire(undefined); } catch (e) { threw = true; }
    out.threw = threw;
    document.body.classList.remove('fs-mode', 'fs-idle');
    return out;
  });
  ok(events.before === false, '事件前不是全屏态');
  ok(events.afterOn === true, 'winfs(true) → body.fs-mode（进入）');
  ok(events.afterOff === false, 'winfs(false) → 退出 fs-mode（出）');
  ok(events.threw === false, '载荷缺失不抛（垫片统一 !!payload 收边）');

  // ---- 2b. 全屏后左侧家具必须真的消失（2026-12-18 用户反馈「全屏左边栏不消失」） ----
  const hidden = await page.evaluate(() => {
    const fn = window.__winfs.winfs;
    const cs = (el) => (el ? getComputedStyle(el).display : 'missing');
    const oldLayout = document.documentElement.getAttribute('data-layout');
    const out = {};
    // classic（日常双轨）：64px 图标轨 + 侧栏列都该收
    document.documentElement.setAttribute('data-layout', 'classic');
    fn({ payload: true });
    out.classicRail = cs(document.querySelector('.rb-railbar'));
    out.classicSide = cs(document.getElementById('rail'));
    out.vrail = getComputedStyle(document.body).getPropertyValue('--vrail-w').trim();
    fn({ payload: false });
    out.classicBack = cs(document.querySelector('.rb-railbar'));
    // cinema：图标轨/侧栏卡片同样收，播放条不再让 64px
    document.documentElement.setAttribute('data-layout', 'cinema');
    fn({ payload: true });
    out.cinemaRail = cs(document.querySelector('.rb-railbar'));
    out.cinemaSide = cs(document.getElementById('rail'));
    const pb = document.querySelector('.playbar');
    out.cinemaPlaybar = pb ? getComputedStyle(pb).left : 'missing';
    fn({ payload: false });
    if (oldLayout === null) document.documentElement.removeAttribute('data-layout');
    else document.documentElement.setAttribute('data-layout', oldLayout);
    return out;
  });
  ok(hidden.classicRail === 'none', '全屏(classic)：左侧 64px 图标轨 display:none', hidden.classicRail);
  ok(hidden.classicSide === 'none', '全屏(classic)：频道库侧栏 display:none', hidden.classicSide);
  ok(hidden.vrail === '0px', '全屏：--vrail-w 归零（不留 64px 左空档）', hidden.vrail);
  ok(hidden.classicBack === 'flex', '退出全屏：图标轨恢复显示', hidden.classicBack);
  ok(hidden.cinemaRail === 'none', '全屏(cinema)：图标轨 display:none', hidden.cinemaRail);
  ok(hidden.cinemaSide === 'none', '全屏(cinema)：侧栏卡片 display:none', hidden.cinemaSide);
  ok(hidden.cinemaPlaybar === '0px', '全屏(cinema)：播放条 left 归零（不再让 64px）', hidden.cinemaPlaybar);

  // ---- 3. 退出全屏也要发 on:false（Esc / 再次点按钮都走这条路） ----
  const leave = await page.evaluate(async () => {
    window.__ipc.length = 0;
    // 先进全屏态（模拟窗口已经全屏），再点按钮 → 应当请求 on:false
    const fn = window.__winfs.winfs;
    fn({ payload: true });
    document.getElementById('fullscreen').click();
    await new Promise((r) => setTimeout(r, 120));
    const sent = window.__ipc.filter((c) => c.cmd === 'bridge').map((c) => c.args && c.args.msg);
    return { req: sent.find((m) => m && m.action === 'window-fs'), fsClass: document.body.classList.contains('fs-mode') };
  });
  ok(leave.req && leave.req.on === false, '全屏态下再点 → 请求 on:false', JSON.stringify(leave.req));

  ok(errors.length === 0, 'pageerror 为 0', errors.join(' | ') || '0');

  await browser.close();
  console.log(fail ? 'FULLSCREEN-NATIVE: FAIL' : 'FULLSCREEN-NATIVE: OK');
  process.exit(fail);
})();
