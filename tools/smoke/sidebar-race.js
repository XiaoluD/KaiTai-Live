// 侧栏初始化的**脚本顺序竞态**回归（2026-12-09 P2 踩到，见 Sidebar.vue 的 ready() 注释）。
//
// 背景：b-sidebar.js（Vue 挂载侧栏）排在所有 js/ 之前，mount 那一刻 railModel 还不存在，
// 所以初始化只能「等」。等法写错就是定时炸弹：
//   旧写法 setTimeout(init, 0) —— 阻塞脚本**等待网络**的那段空档主线程是空闲的，
//   已到期的定时器会照跑。于是 init 可能抢在 31-sources-ui.js / 32-prefs-domain.js 之间执行：
//   railModel 已定义、它依赖的 categoryOrder 还没定义 → pageerror: categoryOrder is not defined
//   → 侧栏永久停在「加载中…」。本地文件毫秒级加载时几乎撞不到，跑全量冒烟（7 个 Chrome 连发、
//   静态服务器排队）就偶发三套冒烟一起红、单跑又绿。
//
// 复现手法：给 31 / 32 两个文件各加 300ms 网络延迟，把那个空档从「毫秒级」放大到「百毫秒级」。
// 这样回归是**确定性**的，不靠碰运气 —— 旧写法在这个条件下必挂。
const { chromium } = require('/Users/sean/WorkBuddy/2026-11-20-12-18-08/iptv-web/tools/smoke/pw-launch.js');

const BASE = process.argv[2] || 'http://127.0.0.1:39107';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
const ok = (cond, label, extra) => {
  console.log((cond ? 'OK  ' : 'FAIL') + ' ' + label + (extra !== undefined ? ' → ' + extra : ''));
  if (!cond) fail = 1;
};

// 顶层 const 落在全局词法环境里，page.evaluate 的 eval 看不见 → 用 <script> 注入桥接
const BRIDGE = `
window.__R = { railModel, listModel };
window.__R.ok = true;
`;

(async () => {
  const browser = await chromium.launch({
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true, args: ['--no-first-run'],
  });
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 200)));

  // 把顺序空档放大：两个关键文件各延迟 300ms
  for (const f of ['31-sources-ui.js', '32-prefs-domain.js']) {
    await page.route('**/js/' + f, async (route) => { await sleep(300); await route.continue(); });
  }

  await page.goto(BASE, { waitUntil: 'domcontentloaded' });

  // 等侧栏真的把数据填出来（最多 5s）。填不出来就是初始化丢了，不用管它内部怎么等
  // 分类区 2026-12-11 改成「2 个快捷图标 + 下拉」，所以判「填出来了」看的是下拉选项数。
  let rows = 0;
  for (let i = 0; i < 50; i++) {
    rows = await page.evaluate(() => document.querySelectorAll('#catSel option').length);
    if (rows > 0) break;
    await sleep(100);
  }
  ok(rows > 0, '延迟加载下侧栏分类区仍然渲染出来', rows + ' 个选项');
  ok(errors.length === 0, '延迟加载下 pageerror 为 0', errors.length ? errors.join(' | ') : '0');

  const bridged = await page.addScriptTag({ content: BRIDGE }).then(() => true).catch((e) => e.message);
  ok(bridged === true, '注入桥接脚本', bridged);
  if (bridged === true) {
    const m = await page.evaluate(`(() => {
      const R = window.__R;
      /* 分类区的 DOM 总数 = 快捷图标数 + 下拉选项数：railModel() 仍是扁平的全量序列，
         这两段加起来必须正好等于它（少一段就说明快捷项或分类漏渲染了）。
         ⚠️ 注意 :not([data-guide]) —— 2026-12-12 起 quick-row 第三个按钮是「节目指南」，
         它故意不在 railModel 里（混进去会让下拉多一个假分类），所以这条口径要排除它；
         不排除就会永远差 1，而差 1 的含义每次改动都不一样，等于把这条断言废掉。 */
      const g = document.querySelectorAll('.quick-row .qbtn:not([data-guide])').length
              + document.querySelectorAll('#catSel option:not([data-quick])').length;
      const c = document.querySelectorAll('#list .chan').length;
      const on = document.querySelectorAll('.quick-row .qbtn.on').length
               + document.querySelectorAll('#catSel option:checked:not([data-quick])').length;
      const cnt = document.getElementById('count').textContent;
      return { g, c, on, cnt, rg: R.railModel().length, rc: R.listModel('').rows.length,
               wantCnt: R.listModel('').countText };
    })()`);
    ok(m.g === m.rg, '快捷图标 + 下拉选项数 = railModel() 长度', m.g + ' / ' + m.rg);
    ok(m.c === m.rc, '卡片数与 listModel() 一致', m.c + ' / ' + m.rc);
    ok(m.on === 1, '恰好一个分类选中', m.on);
    ok(m.cnt === m.wantCnt, '计数行已不是「加载中…」', m.cnt);
  }

  await browser.close();
  console.log(fail ? 'SIDEBAR-RACE: FAIL' : 'SIDEBAR-RACE: OK');
  process.exit(fail);
})();
