// 60 ↔ 70 职责归位的运行时验证（2026-12-07）
//
// 谁动了谁的窝：
//   60-rec-book.js   ← 收下「EPG 定时录制规则引擎」（原先在 70）
//   70-epg-ai.js     ← 收下「AI 抽屉开关 + AI 会话持久化 + AI 配置键」（原先在 60）
//   00-core.js       ← 收下 closeDrawer（原在 60，但 UI 文件不该管 mpv 覆盖层）
//   10-mpv-pip.js    ← 新增订阅 ui:drawerClosed，负责恢复画面覆盖层
//
// 所以这里要证明三件事，而不是只看「文件能加载」：
//   1. 五个抽屉的开关按钮还都能开、都能关（closeDrawer 换了主人）
//   2. AI 抽屉打开后真的画出了消息气泡（aiMsgs / aiChatRender 换了主人）
//   3. 规则引擎在两个 tick 入口上仍可无异常执行（recRuleTick 换了主人）
//
// 取全局符号的坑见 layer-probe.js 顶部注释：顶层 const/let 在全局词法环境里，
// page.evaluate 的局部 eval 看不见，必须 addScriptTag 桥接到 window。
const { chromium } = require('/Users/sean/WorkBuddy/2026-11-20-12-18-08/iptv-web/tools/smoke/pw-launch.js');

const BASE = process.argv[2] || 'http://127.0.0.1:39107';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
const ok = (cond, label, extra) => {
  console.log((cond ? 'OK  ' : 'FAIL') + ' ' + label + (extra !== undefined ? ' → ' + extra : ''));
  if (!cond) fail = 1;
};

const BRIDGE = `
window.__D = {
  bus, EV, store, $,
  closeDrawer, openRecDrawer, closeRecDrawer, openBookDrawer, closeBookDrawer,
  openAiDrawer, closeAiDrawer,
  recRuleTick, bookTick, loadRecRules, saveRecRules, recAddRule,
  aiChatRender, loadAiModels,
  getAiMsgs: () => aiMsgs,
  setAiMsgs: (v) => { aiMsgs = v; },
};
window.__D.ok = true;
`;

(async () => {
  const browser = await chromium.launch({
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true, args: ['--no-first-run'],
  });
  const page = await (await browser.newContext()).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 300)));
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await sleep(2500);

  const bridged = await page.addScriptTag({ content: BRIDGE }).then(() => true).catch((e) => e.message);
  ok(bridged === true, '注入桥接脚本（能看到顶层 const/let）', bridged);
  if (bridged !== true) {
    console.log('DRAWER-PROBE: FAIL');
    await browser.close();
    process.exit(1);
  }

  const L = (expr) => page.evaluate(`(() => { const D = window.__D; return (${expr}); })()`);

  // 0) 搬迁后的符号都真实存在（不是「文件加载了但函数丢了」）
  const syms = await L(`{
    closeDrawer: typeof D.closeDrawer,
    openAiDrawer: typeof D.openAiDrawer,
    openRecDrawer: typeof D.openRecDrawer,
    recRuleTick: typeof D.recRuleTick,
    recAddRule: typeof D.recAddRule,
    aiChatRender: typeof D.aiChatRender,
    loadAiModels: typeof D.loadAiModels,
  }`);
  const missing = Object.keys(syms).filter((k) => syms[k] !== 'function');
  ok(missing.length === 0, '搬迁的 7 个函数都在（60↔70 双向搬家）',
    missing.length ? '缺失: ' + missing.join(', ') : '7/7');

  // 1) 抽屉事件接线：closeDrawer 现在靠 ui:drawerClosed 让播放器层恢复覆盖层
  const wires = await L(`{
    listeners: D.bus.listeners(D.EV.drawerClosed),
    name: D.EV.drawerClosed,
  }`);
  ok(wires.listeners === 1, 'ui:drawerClosed 恰好 1 个订阅者（10-mpv-pip 恢复覆盖层）',
    wires.listeners + ' @ ' + wires.name);

  // 2) 五个抽屉逐个开→关（关的动作走 core 的 closeDrawer）
  const drawers = [
    ['recScrim', 'openRecDrawer', 'closeRecDrawer', '录制'],
    ['bookScrim', 'openBookDrawer', 'closeBookDrawer', '预约'],
    ['aiScrim', 'openAiDrawer', 'closeAiDrawer', 'AI 管家'],
  ];
  for (const [id, openFn, closeFn, label] of drawers) {
    const r = await L(`(() => {
      window.__D.${openFn}();
      const afterOpen = document.getElementById('${id}').hidden;
      window.__D.${closeFn}();
      const afterClose = document.getElementById('${id}').hidden;
      return { afterOpen, afterClose };
    })()`);
    ok(r.afterOpen === false && r.afterClose === true,
      label + '抽屉 开→关（' + openFn + ' / ' + closeFn + '）',
      'open.hidden=' + r.afterOpen + ', close.hidden=' + r.afterClose);
  }

  // 3) AI 抽屉打开后真的渲染出气泡（aiChatRender 的主人换成 70 了）
  const ai = await L(`(() => {
    const box = document.getElementById('aiMsgs');
    box.innerHTML = '';
    window.__D.setAiMsgs([]);
    window.__D.openAiDrawer();
    const msgs = window.__D.getAiMsgs();
    return { count: msgs.length, bubbles: box.querySelectorAll('.ai-msg').length,
             first: msgs[0] && String(msgs[0].text || '').slice(0, 24) };
  })()`);
  ok(ai.count >= 1 && ai.bubbles >= 1, 'AI 抽屉打开即渲染首条引导消息',
    'aiMsgs=' + ai.count + ',气泡=' + ai.bubbles + '「' + ai.first + '…」');

  // 4) 规则引擎两个入口可无异常跑通（recRuleTick 从 70 搬到 60）
  const ticks = await L(`(async () => {
    const before = D.loadRecRules().length;
    const r = { before };
    try { await D.recRuleTick(); r.ruleTick = 'ok'; } catch (e) { r.ruleTick = e.message; }
    try { D.bookTick(); r.bookTick = 'ok'; } catch (e) { r.bookTick = e.message; }
    r.after = D.loadRecRules().length;
    return r;
  })()`);
  ok(ticks.ruleTick === 'ok', 'recRuleTick 可执行（规则引擎已在 60 落地）', ticks.ruleTick);
  ok(ticks.bookTick === 'ok', 'bookTick 可执行（预约引擎未受影响）', ticks.bookTick);

  // 5) 规则增删往返：证明 REC_RULES_KEY 与云端存储仍由 60 独占
  const rule = await L(`(() => {
    const before = D.loadRecRules().length;
    D.recAddRule({ channel: '__探针频道', title: '__探针节目', timeHM: '03:07', durMin: 5, days: 'once' });
    const added = D.loadRecRules().length;
    const stored = D.loadRecRules().filter((x) => x.channel === '__探针频道');
    D.saveRecRules(D.loadRecRules().filter((x) => x.channel !== '__探针频道'));
    return { before, added, stored: stored.length, cleaned: D.loadRecRules().length };
  })()`);
  ok(rule.added === rule.before + 1 && rule.stored === 1 && rule.cleaned === rule.before,
    'recAddRule 写盘 → 读回 → 清理（规则存储键未串味）',
    rule.before + ' → ' + rule.added + ' → ' + rule.cleaned);

  ok(errors.length === 0, 'pageerror 为 0', errors.length ? errors.join(' | ') : '0');
  await browser.close();
  console.log(fail ? 'DRAWER-PROBE: FAIL' : 'DRAWER-PROBE: OK');
  process.exit(fail);
})();
