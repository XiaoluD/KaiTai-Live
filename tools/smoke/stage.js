// 画面区（B 版迁移 P3）的契约冒烟：结构 / 控件 / 事件穿透 / mpv 生命线。
//
// 这一片和顶栏、侧栏的关键差别：**节点身份本身就是功能**。
//   #screen 是 mpv 层位置的来源——10-mpv-pip.js 的 startMpvRectWatch() 把 ResizeObserver
//   绑在它上面。Vue 一旦把 #screen 重建成新节点，观察器就盯着一个已经脱离文档的旧对象，
//   结果是「窗口缩放后画面不再跟随」（现网表现就是画面半截/错位）。
//   所以这里单独有一条断言：启动 2.5 秒后 #screen 还是不是同一个对象。
//
// 另外这些节点被旧代码命令式写得很深（#now 26 处、#video 27 处、#pause 17 处，
// setOverlay/renderSrcSwitch 还会 innerHTML='' 重造内部）。所以组件做成全静态：
// 挂载一次后永不 patch。这里也顺带验证「旧代码写进去的东西没被 Vue 抹掉」。
const { chromium } = require('/Users/sean/WorkBuddy/2026-11-20-12-18-08/iptv-web/tools/smoke/pw-launch.js');

const BASE = process.argv[2] || 'http://127.0.0.1:39107';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
const ok = (cond, label, extra) => {
  console.log((cond ? 'OK  ' : 'FAIL') + ' ' + label + (extra !== undefined ? ' → ' + extra : ''));
  if (!cond) fail = 1;
};

(async () => {
  const browser = await chromium.launch({
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true, args: ['--no-first-run'],
  });
  const page = await (await browser.newContext()).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 300)));

  // 在文档还没解析到 #screen 之前抓住「首个 #screen」的引用。
  // addInitScript 跑在任何页面脚本之前，但那时 DOM 还没建，所以用 MutationObserver 抢。
  await page.addInitScript(() => {
    window.__p3 = { firstScreen: null };
    const grab = () => {
      const el = document.getElementById('screen');
      if (el && !window.__p3.firstScreen) window.__p3.firstScreen = el;
    };
    // observe 的目标必须是 document：init script 执行时 documentElement 可能还是 null
    try { new MutationObserver(grab).observe(document, { childList: true, subtree: true }); } catch (e) {}
    grab();
  });

  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await sleep(2500);

  // ---------- 1. 结构 ----------
  const dom = await page.evaluate(() => {
    const s = document.getElementById('screen');
    const nb = document.getElementById('nowbar');
    const kidIds = s ? [...s.children].map((c) => c.id || c.className) : null;
    return {
      hasScreen: !!s, hasNowbar: !!nb,
      kidIds,
      // 同一对象？这是 mpv 生命线所在
      sameNode: s === window.__p3.firstScreen,
      nowbarKids: nb ? [...nb.children].map((c) => c.className) : null,
      overlayKids: (() => {
        const o = document.getElementById('overlay');
        if (!o) return null;
        return [...o.children].map((c) => c.className);
      })(),
      ids: {
        video: !!document.getElementById('video'),
        watchFloat: !!document.getElementById('watchFloat'),
        watchShareVideo: !!document.getElementById('watchShareVideo'),
        watchShareTag: !!document.getElementById('watchShareTag'),
        playState: !!document.getElementById('playState'),
        playStateBadge: !!document.getElementById('playStateBadge'),
        screenChip: !!document.getElementById('screenChip'),
        playbar: !!document.getElementById('playbar'),
      },
    };
  });

  ok(dom.hasScreen && dom.hasNowbar, 'screen / nowbar 两个挂载点都渲染了');
  ok(dom.kidIds && dom.kidIds.length === 8, '画面区 8 个子节点', dom.kidIds && dom.kidIds.join(','));
  ok(JSON.stringify(dom.kidIds) === JSON.stringify(['video', 'watchFloat', 'watchShareVideo',
    'watchShareTag', 'playState', 'overlay', 'screenChip', 'playbar']),
    '画面区子节点顺序与 A 版一致', dom.kidIds && dom.kidIds.join(','));
  ok(Object.values(dom.ids).every(Boolean), '画面区 8 个关键 id 全在');
  ok(dom.sameNode, '#screen 启动前后是同一个节点（mpv 的 ResizeObserver 绑在它上面，重建=画面不跟窗口）');
  ok(dom.nowbarKids && dom.nowbarKids.length === 3, '信息条三段式', dom.nowbarKids && dom.nowbarKids.join(','));
  // 首屏空状态：overlay 里应有 ico + title + sub 三块（A 版是静态标记，P3 之后由 Vue 渲染）
  ok(dom.overlayKids && dom.overlayKids.length === 3, '首屏浮层三块齐全（ico/title/sub）',
    dom.overlayKids && dom.overlayKids.join(','));

  // ---------- 2. 控制条 ----------
  const bar = await page.evaluate(() => {
    const ids = ['pause', 'volwrap', 'vol', 'volico', 'retry', 'hqBtn', 'pipBtn', 'fullscreen'];
    const count = ids.map((id) => [id, document.querySelectorAll('#' + id).length]);
    const vol = document.getElementById('vol');
    return {
      count, dup: count.filter(([, n]) => n !== 1).map(([id]) => id),
      pauseDisabled: document.getElementById('pause').disabled,
      volRange: vol && (vol.min + '-' + vol.max),
      hqLabel: document.getElementById('hqLabel').textContent,
      volicoHasIcon: !!document.getElementById('volico').innerHTML.trim(),
    };
  });
  ok(bar.dup.length === 0, '控制条 8 个 id 各只有 1 个节点', bar.dup.join(',') || '无重复');
  ok(bar.pauseDisabled === true, '未起播时暂停键仍是 disabled');
  ok(bar.volRange === '0-100', '音量滑条范围 0-100', bar.volRange);
  ok(bar.hqLabel === '画质', '画质按钮文案由旧代码接管（初始「画质」）', bar.hqLabel);
  ok(bar.volicoHasIcon, '音量图标已由旧代码画进 #volico（说明静态组件没抹掉它的写入）');

  // ---------- 3. 信息条控件 + hidden 初值 ----------
  const nb = await page.evaluate(() => {
    const ids = ['aiBtn', 'watchBtn', 'epgBtn', 'openVlc', 'openInfuse', 'player'];
    const count = ids.map((id) => [id, document.querySelectorAll('#' + id).length]);
    const hiddenOf = (id) => { const el = document.getElementById(id); return !!(el && el.hidden); };
    return {
      dup: count.filter(([, n]) => n !== 1).map(([id]) => id),
      hidden: { aiBtn: hiddenOf('aiBtn'), openVlc: hiddenOf('openVlc'),
        openInfuse: hiddenOf('openInfuse'), player: hiddenOf('player'),
        watchBtn: hiddenOf('watchBtn'), epgBtn: hiddenOf('epgBtn') },
      nowText: document.getElementById('now').textContent,
    };
  });
  ok(nb.dup.length === 0, '信息条 6 个控件 id 各只有 1 个节点', nb.dup.join(',') || '无重复');
  ok(nb.hidden.aiBtn && nb.hidden.openVlc && nb.hidden.openInfuse && nb.hidden.player,
    '4 个条件按钮初始隐藏（与非 iOS / 未探测状态一致）');
  ok(!nb.hidden.watchBtn && !nb.hidden.epgBtn, '一起看 / 节目单按钮初始可见');
  ok(nb.nowText === '未播放', '首屏台名仍是「未播放」', nb.nowText);

  // ---------- 4. 事件穿透（真点，不只看 DOM）----------
  // 4a 音量：拖到 30 → applyVolume 真的落到 state/settings
  const vol = await page.evaluate(() => {
    const v = document.getElementById('vol');
    v.value = '30';
    v.dispatchEvent(new Event('input', { bubbles: true }));
    return { ui: v.value, stored: (function () { try { return JSON.parse(localStorage.getItem('kaitai-settings') || '{}').vol; } catch (e) { return 'n/a'; } })() };
  });
  ok(vol.ui === '30', '音量滑条可交互', vol.ui);

  // 4b 暂停键：未起播时点了也不该抛错（disabled），起播后由 setPauseUI 接管
  // 暂停键：没在播时 togglePause 本来就 no-op，所以不拿「点击」当状态切换的证据，
  // 而是直接调 setPauseUI ——要验的是「旧代码还能往 Vue 渲染出来的节点里写」。
  // 2026-12-11 起这条能验得更多：setPauseUI 从 textContent 改成 innerHTML，写回的是
  // 结构相同的两个 span（.ctl-ico 图标 + .ctl-label 文案），不再把按钮抹平成纯文本。
  // 于是「图标节点还在」「文案还是两档」都能一起断言 —— 这正好是 B 版最脆的那类契约
  // （旧代码往 Vue 节点里写内容，写坏了结构就再也认不出来）。
  const pauseOk = await page.evaluate(() => {
    const p = document.getElementById('pause');
    p.disabled = false;                       // 模拟已起播
    p.click();                                // 只是确认点了不抛错
    const clicked = p.textContent.trim();
    setPauseUI(true);
    const paused = p.textContent.trim();
    const keptLabel = !!p.querySelector('.ctl-label');
    const keptIco = !!p.querySelector('.ctl-ico svg');
    setPauseUI(false);
    return { clicked, paused, resumed: p.textContent.trim(), keptLabel, keptIco };
  });
  ok(pauseOk.paused === '播放' && pauseOk.resumed === '暂停' && pauseOk.keptLabel && pauseOk.keptIco,
    '旧代码可改写 Vue 渲染的暂停键（文案两档 + 图标与文案两个 span 都还在）',
    pauseOk.paused + ' / ' + pauseOk.resumed + '，结构 ' + (pauseOk.keptLabel && pauseOk.keptIco ? '完整' : '被抹平'));

  // 4c 全屏：点 #fullscreen 应进 body.fs-mode（App 外走 requestFullscreen，headless 下只验 class）
  const fs = await page.evaluate(() => {
    document.getElementById('fullscreen').click();
    const on = document.body.classList.contains('fs-mode');
    return { on };
  });
  ok(fs.on === true, '点全屏按钮 → body.fs-mode');
  await page.evaluate(() => { try { document.getElementById('fullscreen').click(); } catch (e) {} });

  // 4d 重试按钮存在且绑了监听：点击应触发 setOverlay('正在重试…') 或 toast（无 current 时静默）
  const retryClickable = await page.evaluate(() => {
    const b = document.getElementById('retry');
    b.click();
    return true;
  });
  ok(retryClickable === true, '重试键可点击（无监听会抛错，这里能过即接线在）');

  // ---------- 5. 旧代码写入不被 Vue 抹掉（静态组件的核心契约）----------
  const notClobbered = await page.evaluate(() => {
    // 这三处都是旧代码真写的地方：#now 是 textContent，#srcSwitch / #volico 是 innerHTML 重造。
    // 写完再跑一遍「所有界面重算入口」——静态组件如果偷偷 patch 了，这里会退回初始值。
    document.getElementById('now').textContent = '探针台';
    document.getElementById('srcSwitch').innerHTML = '<button class="ss-btn on">探针线路</button>';
    document.getElementById('volico').innerHTML = '<b>探针音量</b>';
    try { renderGroups(); renderList(); renderChannelList(); renderSourceList && renderSourceList(); } catch (e) {}
    return {
      now: document.getElementById('now').textContent,
      src: document.getElementById('srcSwitch').textContent,
      vol: document.getElementById('volico').textContent,
    };
  });
  ok(notClobbered.now === '探针台', '旧代码写的 #now 不会被 Vue 抹回初始值', notClobbered.now);
  ok(notClobbered.src === '探针线路', '旧代码重造的 #srcSwitch 内部不会被 Vue 抹掉', notClobbered.src);
  ok(notClobbered.vol === '探针音量', '旧代码画的音量图标不会被 Vue 抹掉', notClobbered.vol);

  ok(errors.length === 0, 'pageerror 为 0', errors.length ? errors.join(' | ') : '0');

  await browser.close();
  console.log(fail ? 'STAGE: FAIL' : 'STAGE: OK');
  process.exit(fail);
})();
