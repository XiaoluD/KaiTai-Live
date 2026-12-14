// 抽屉显隐闸门：**查计算样式，不查 hidden 属性**（2026-12-12 十九改）
//
// 为什么必须查 display：`hidden` 是个属性，藏不藏住由 CSS 决定。
// 带 id 的 display 规则特异性 (1,0,0) 会压过 `[hidden]{display:none}` (0,1,0) 与
// `.settings-scrim[hidden]{display:none}` (0,2,0) —— 属性写着 hidden，元素照样在屏幕上。
// 真机症状：打开应用就弹出提醒框，点 × 也关不掉（属性确实变了，视觉没变）。
//
// 本轮三个裸 id 规则已改成 `:not([hidden])`。这条闸门做两件事：
//   1) 五个抽屉启动时 / 点 × 后，display 必须是 none；
//   2) **把全局兜底那条 `[hidden]{display:none!important}` 从 CSSOM 里删掉再跑一遍** ——
//      证明系统不依赖单点兜底。这条是「不会变红的闸门等于没有闸门」的同一套纪律：
//      兜底规则在，任何 id 级 display 的错误都测不出来。
const { chromium } = require('./pw-launch.js');

// 端口不写死：run-web.sh 会导出 KAITAI_BASE/KAITAI_URL（它自己起服务，端口可能换），
// 直接 `node drawer-hidden.js <url>` 的老用法仍然可用。
const URL = process.env.KAITAI_URL
  || (process.env.KAITAI_BASE ? process.env.KAITAI_BASE + '/index.html' : 'http://127.0.0.1:39107/index.html');
// 五个抽屉 + 更新对话框：后者是 2026-12-12 二十改新增的裸 id 浮层，同一个坑（(1,0,0) 压过
// [hidden]），所以它必须进这张名单，否则「哪天 style 顺序一变对话框关不掉」没人拦。
const DRAWERS = ['notifyScrim', 'aiScrim', 'watchScrim', 'epgGridScrim', 'settingsScrim', 'updDlg'];

let pass = 0, fail = 0;
const ok = (name, cond, got) => {
  if (cond) { pass++; console.log('OK   ' + name); }
  else { fail++; console.log('FAIL ' + name + '  got=' + JSON.stringify(got)); }
};

(async () => {
  const browser = await chromium.launch({ channel: 'chrome' });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  // 同 update-dialog：不用 networkidle。频道台标是 jsdelivr 远程图，网络受限时长期
  // pending，networkidle 永远不到（2026-12-13 实测 9 秒后仍有 60+ image 请求挂着）。
  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1200);

  // ---- 1) 启动态：五个抽屉 + 更新对话框都必须 display:none ----
  const boot = await page.evaluate((ids) => {
    const out = {};
    for (const id of ids) {
      const el = document.getElementById(id);
      out[id] = el ? getComputedStyle(el).display : 'MISSING';
    }
    return out;
  }, DRAWERS);
  for (const id of DRAWERS) ok('启动态 #' + id + ' 不显示', boot[id] === 'none', boot[id]);

  // 提醒框的内容也必须是「没渲染出尺寸」——display:none 的父节点里 popup 的 rect 应为 0
  const popRect = await page.evaluate(() => {
    const p = document.querySelector('#notifyScrim .settings-notify');
    if (!p) return null;
    const r = p.getBoundingClientRect();
    return [Math.round(r.width), Math.round(r.height)];
  });
  ok('启动态提醒框尺寸为 0', popRect && popRect[0] === 0 && popRect[1] === 0, popRect);

  // ---- 2) 开 → 点 × → 必须 display:none（属性 + 计算样式都要对）----
  const closePath = await page.evaluate(() => {
    const sc = document.getElementById('notifyScrim');
    sc.hidden = false;
    const opened = getComputedStyle(sc).display;
    document.getElementById('notifyClose').click();
    return {
      opened,
      attr: sc.hasAttribute('hidden'),
      display: getComputedStyle(sc).display,
    };
  });
  ok('打开后提醒框可见（display 不是 none）', closePath.opened !== 'none', closePath.opened);
  ok('点 × 后 hidden 属性为真', closePath.attr === true, closePath.attr);
  ok('点 × 后 display 回到 none', closePath.display === 'none', closePath.display);

  // ---- 3) 抗脆弱：删掉全局兜底规则，重跑上面两条 ----
  const frag = await page.evaluate((ids) => {
    let removed = 0;
    for (const sh of document.styleSheets) {
      let rules;
      try { rules = sh.cssRules; } catch (e) { continue; }
      for (let i = rules.length - 1; i >= 0; i--) {
        const r = rules[i];
        const v = r.style && r.style.getPropertyValue('display');
        if (r.selectorText === '[hidden]' && v === 'none' && r.style.getPropertyPriority('display') === 'important') {
          sh.deleteRule(i);
          removed++;
        }
      }
    }
    const after = {};
    for (const id of ids) {
      const el = document.getElementById(id);
      after[id] = el ? getComputedStyle(el).display : 'MISSING';
    }
    const p = document.querySelector('#notifyScrim .settings-notify');
    const r = p ? p.getBoundingClientRect() : null;
    return { removed, after, pop: r ? [Math.round(r.width), Math.round(r.height)] : null };
  }, DRAWERS);

  ok('确实删掉了全局 [hidden] 兜底规则', frag.removed >= 1, frag.removed);
  for (const id of DRAWERS) {
    ok('无兜底时 #' + id + ' 仍不显示', frag.after[id] === 'none', frag.after[id]);
  }
  ok('无兜底时提醒框尺寸仍为 0', frag.pop && frag.pop[0] === 0 && frag.pop[1] === 0, frag.pop);

  ok('没有页面错误', errors.length === 0, errors.slice(0, 2));

  await browser.close();
  console.log('\nDRAWER-HIDDEN: ' + (fail ? 'FAIL' : 'OK') + '（' + pass + ' OK / ' + fail + ' FAIL）');
  process.exit(fail ? 1 : 0);
})();
