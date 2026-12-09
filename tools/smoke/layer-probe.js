// 分层重构的运行时验证：确认 domain 层 emit 的事实事件真的让界面重画了。
// 这是本次 P2 唯一有功能风险的改动点（把直调改成事件），冒烟覆盖不到，单独探。
//
// 取全局符号的坑：项目里 state / bus / EV / store 都是顶层 const，落在「全局词法环境」，
// 不是 window 属性。Playwright 的 page.evaluate 会把字符串包进函数里的 eval（局部作用域），
// 看不到这些绑定。解法的关键区别在于：
//   - page.evaluate(...)      → 局部 eval，看不见 const
//   - <script> 标签注入       → 脚本级代码，看得见全局词法环境
// 所以这里先用 addScriptTag 把需要的符号桥到 window.__L，后续断言都走它。
const { chromium } = require('/Users/sean/WorkBuddy/2026-11-20-12-18-08/iptv-web/tools/smoke/pw-launch.js');

const BASE = process.argv[2] || 'http://127.0.0.1:39107';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
const ok = (cond, label, extra) => {
  console.log((cond ? 'OK  ' : 'FAIL') + ' ' + label + (extra !== undefined ? ' → ' + extra : ''));
  if (!cond) fail = 1;
};

const BRIDGE = `
window.__L = {
  bus, EV, state, stateW, store,
  toggleFav, toggleSource, refreshAfterSourceChange,
  renderGroups, renderChannelList, categoryOrder, historyRows,
};
window.__L.ok = true;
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

  // 桥接（脚本级执行，能看见顶层 const）
  const bridged = await page.addScriptTag({ content: BRIDGE }).then(() => true).catch((e) => e.message);
  ok(bridged === true, '注入桥接脚本', bridged);
  if (bridged !== true) {
    console.log('LAYER-PROBE: FAIL');
    await browser.close();
    process.exit(1);
  }

  const L = (expr) => page.evaluate(`(() => { const L = window.__L; return (${expr}); })()`);

  // 0) 分层后的两个文件都真的到位
  // 菜单命令登记数量：静态测试只比对名字，这里确认真的是 34 个都登记上了
  // （某文件加载失败会让它的命令整体缺失，表现为菜单「点了没反应」）
  const cmdCount = await page.evaluate('(function(){return (window.__kaitaiCmdNames||function(){return []})().length})()');
  ok(cmdCount === 34, '菜单命令登记 34 个（与 main.swift 菜单项一致）', cmdCount);

  const wired = await L(`{
    listeners: L.bus.listeners(L.EV.sourcesReloaded) + '/' + L.bus.listeners(L.EV.prefsChanged) + '/' + L.bus.listeners(L.EV.uiToast),
    shared: typeof L.categoryOrder === 'function' && typeof L.historyRows === 'function',
    evs: L.EV.prefsChanged + ',' + L.EV.uiToast,
  }`);
  ok(wired.listeners === '1/1/1', '三个事实事件各 1 个订阅者', wired.listeners);
  ok(wired.shared, 'categoryOrder / historyRows 可从 domain 层调用（预约模块依赖）');
  ok(wired.evs === 'prefs:changed,ui:toast', '新事件名正确', wired.evs);

  // 1) 收藏 → prefs:changed → 分类行重画
  //
  // ⚠️ P2（2026-12-09）后 renderGroups() 不再同步重建 DOM：它只把 Vue 的版本号 ref 置脏，
  // 真正的 patch 在 nextTick（微任务）里。所以这里**必须让出一个宏任务**再读 DOM，
  // 否则读到的是上一帧 —— 不是链路坏了。断言本身不放松，反而更严：
  // 「收藏」分组行是**恒在**的（空的时候也画 0 条），所以「出现 ★ 收藏」永远为真、等于没验。
  // 改成直接读那一行 `.gn` 的计数，要求 0 → 1。
  const fav = await L(`(async () => {
    const tick = () => new Promise((r) => setTimeout(r, 0));
    // 收藏分组行恒在，读它的计数才是有效证据
    const favN = () => {
      const btn = Array.from(document.querySelectorAll('#groups .gitem')).find((el) => {
        const n = el.querySelector('.gname');
        return n && n.textContent === ${JSON.stringify('★ 收藏')};
      });
      return btn ? btn.querySelector('.gn').textContent : null;
    };
    const a = L.state.aggregated[0];
    if (!a) return { err: 'no aggregated' };
    L.state.favs.length = 0;
    L.renderGroups();
    await tick();
    const before = document.getElementById('groups').textContent;
    const beforeN = favN();
    L.toggleFav(a.cat, a.name);
    await tick();
    return { name: a.name, cat: a.cat, before, beforeN, afterN: favN(),
             after: document.getElementById('groups').textContent,
             favs: Array.from(L.state.favs) };
  })()`);
  ok(!fav.err, '有可收藏的频道', fav.name ? fav.cat + ' / ' + fav.name : '(无)');
  ok(fav.before !== fav.after, '收藏后分类行被重画（prefs:changed 生效）');
  ok(fav.beforeN === '0' && fav.afterN === '1', '收藏分组计数 0 → 1', fav.beforeN + ' → ' + fav.afterN);
  ok(fav.favs && fav.favs.length === 1, '收藏条目写入 state.favs', fav.favs && fav.favs.join(','));

  // 2) 取消收藏 → 计数回 0
  const unfav = await L(`(() => {
    const k = L.state.favs[0];
    if (!k) return { favs: [] };
    const i = k.indexOf('::');
    L.toggleFav(k.slice(0, i), k.slice(i + 2));
    return { favs: Array.from(L.state.favs) };
  })()`);
  ok(unfav.favs.length === 0, '取消收藏后 state.favs 清空');

  // 3) 停用第一个源 → sources:reloaded → 聚合条目与列表 DOM 同步变化
  const src = await L(`(async () => {
    const s = L.state.sources.find((x) => x.enabled !== false && !x.sync);
    if (!s) return { err: 'no enabled source' };
    const aggBefore = L.state.aggregated.length;
    const listBefore = document.getElementById('list').querySelectorAll('.chan').length;
    await L.toggleSource(s);
    return { srcName: s.name, aggBefore, aggAfter: L.state.aggregated.length,
             listBefore, listAfter: document.getElementById('list').querySelectorAll('.chan').length };
  })()`);
  ok(!src.err, '找到可停用的源', src.srcName);
  ok(src.aggAfter < src.aggBefore, '停用源后聚合条目减少', src.aggBefore + ' → ' + src.aggAfter);
  ok(src.listAfter < src.listBefore, '频道列表 DOM 同步变短（sources:reloaded 生效）',
     src.listBefore + ' → ' + src.listAfter);

  // 4) 恢复原状
  const back = await L(`(async () => {
    const s = L.state.sources.find((x) => x.enabled === false);
    if (!s) return { ok: false };
    await L.toggleSource(s);
    return { ok: true, agg: L.state.aggregated.length };
  })()`);
  ok(back.ok && back.agg === src.aggBefore, '恢复源后聚合条目回到 ' + src.aggBefore);

  // 5) ui:toast 链路
  const t = await L(`(() => {
    L.bus.emit(L.EV.uiToast, { text: '分层探针' });
    const a = document.getElementById('toast');
    return { shown: !!(a && a.classList.contains('on') && a.textContent === '分层探针'), text: a && a.textContent };
  })()`);
  ok(t.shown, 'ui:toast 事件弹出轻提示', t.text);

  ok(errors.length === 0, 'pageerror 为 0', errors.length ? errors.join(' | ') : '0');
  await browser.close();
  console.log(fail ? 'LAYER-PROBE: FAIL' : 'LAYER-PROBE: OK');
  process.exit(fail);
})();
