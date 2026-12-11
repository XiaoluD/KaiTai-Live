// 键盘焦点环闸门（2026-12-10 界面优化 2）。
//
// 治什么病：焦点环是**唯一一个"平时看不见"的状态**——鼠标用户一辈子碰不到它，
// 改了 CSS 也不会在截图里露出来。所以它会安安静静地退化：可能整块没有环（全靠浏览器
// 默认的 1px 系统蓝，实测在品牌橙的界面里既细又跳），也可能画了环但被 overflow 容器
// 裁成「⌐」形（侧栏列表里的行贴着容器左缘，外扩 2px 就有 4px 被切）。
//
// 口径（三条全部要过）：
//   1. 键盘 Tab 到的每个元素，要么有**品牌色 2px 实线环**，要么属于自带焦点态的输入框
//      （`.top-search` / `.src-input` / `#authInput` 用边框 + 软色环表达，登记在
//      SELF_STYLED 里，新增一个就得在这里登记）
//   2. 环的**外接矩形完整可见**：不许被任何 overflow 容器或视口裁掉（容差 0.5px）
//   3. 每个面至少走到 MIN_PER_SURFACE 个元素——否则「0 个元素 0 处违规」是自欺
//      （validation-map §2.6f）
//
// 注意：`outline` 会跟着 `transition` 插值，刚按完 Tab 的前 100ms 读到的是过渡中间值
// （实测 #retry 读成 rgb(213,142,110) / offset 1px）。所以不匹配时等 300ms 复读一次，
// 而不是直接判红——否则这个闸门会自己制造假红。
//
// 用法: node tools/smoke/focus-ring.js [--deep] [url]
//   --deep  连五个抽屉也逐个打开扫一遍（抽屉里控件最多，发版前必跑）
const { chromium } = require('./pw-launch.js');

const argv = process.argv.slice(2);
const DEEP = argv.includes('--deep');
const urlArg = argv.find((a) => !a.startsWith('--'));
const BASE = urlArg || 'http://127.0.0.1:39107';
const VIEWPORT = { width: 1440, height: 900 };
const TAB_LIMIT = 96;
const MIN_PER_SURFACE = 4;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 五个抽屉；提醒面板的两个分段各扫一轮（它们是同一个外壳里的两块内容，
// 关掉另一块就扫不到 —— 所以用两次打开分别落在 book / rec 段）。
const DRAWERS = [
  ['settings', 'setSettingsOpen', [true]],
  ['notifyRec', 'openNotifyDrawer', ['rec']],
  ['notifyBook', 'openNotifyDrawer', ['book']],
  ['ai', 'openAiDrawer', []],
  ['epggrid', 'openEpgGrid', []],
  ['watch', 'openWatchDrawer', []],
];

// 自带焦点态的输入框：不要求 outline 环，改为要求「边框变成品牌色」
const SELF_STYLED = ['#q', '.src-input', '#authInput'];

let fail = 0;
const ok = (cond, label, extra) => {
  console.log((cond ? 'OK  ' : 'FAIL') + ' ' + label + (extra !== undefined ? ' → ' + extra : ''));
  if (!cond) fail = 1;
};

/** 页面内执行：读当前 activeElement 的环、环的外接矩形、以及会被谁裁掉 */
const READ = `(() => {
  const el = document.activeElement;
  if (!el || el === document.body || el === document.documentElement) return null;
  const cs = getComputedStyle(el);
  const w = parseFloat(cs.outlineWidth) || 0;
  const off = parseFloat(cs.outlineOffset) || 0;
  const r = el.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) return null;
  if (cs.visibility === 'hidden' || cs.display === 'none') return null;
  const ring = { l: r.left - off - w, t: r.top - off - w, rr: r.right + off + w, b: r.bottom + off + w };
  const clips = [{ name: 'viewport', l: 0, t: 0, rr: innerWidth, b: innerHeight }];
  for (let n = el.parentElement; n && n !== document.documentElement; n = n.parentElement) {
    const s = getComputedStyle(n);
    if (s.overflow === 'visible' && s.overflowX === 'visible' && s.overflowY === 'visible') continue;
    const q = n.getBoundingClientRect();
    clips.push({ name: n.id || (n.getAttribute('class') || n.tagName).split(' ')[0],
      l: q.left + n.clientLeft, t: q.top + n.clientTop,
      rr: q.left + n.clientLeft + n.clientWidth, b: q.top + n.clientTop + n.clientHeight });
  }
  let cut = 0, by = '';
  for (const c of clips) {
    const d = Math.max(c.l - ring.l, c.t - ring.t, ring.rr - c.rr, ring.b - c.b);
    if (d > cut) { cut = d; by = c.name; }
  }
  // --color-brand 的真实 rgb：拿一个临时节点让浏览器自己算，省得手写色值解析
  const probe = document.createElement('span');
  probe.style.color = 'var(--color-brand)';
  document.body.appendChild(probe);
  const brandRgb = getComputedStyle(probe).color;
  probe.remove();
  // 自带焦点态的输入框把证据画在**自己或最多两层祖先**的边框上
  // （.src-input 变自己的边框色、.top-search 变外层胶囊的边框色）。
  // 注意 borderColor 是简写：四边不同色时返回空串，所以退回 borderTopColor。
  const bc = (n) => getComputedStyle(n).borderColor || getComputedStyle(n).borderTopColor;
  let evidence = '';
  if (bc(el) === brandRgb) evidence = '自身边框';
  else {
    for (let n = el.parentElement, i = 0; n && i < 2; n = n.parentElement, i++) {
      if (bc(n) === brandRgb) {
        evidence = (n.id ? '#' + n.id : '.' + (n.getAttribute('class') || '').split(' ')[0]) + ' 边框';
        break;
      }
    }
  }
  const cls = (el.getAttribute('class') || '').trim().split(/\\s+/)[0] || '';
  return {
    tag: el.tagName.toLowerCase(),
    id: el.id || '', cls,
    who: el.id ? '#' + el.id : el.tagName.toLowerCase() + '.' + cls,
    style: cs.outlineStyle, width: cs.outlineWidth, color: cs.outlineColor,
    offset: cs.outlineOffset, border: cs.borderColor, brandRgb, evidence,
    cut: Math.round(cut * 10) / 10, by,
  };
})()`;

const isSelf = (r) => SELF_STYLED.some((s) => (s.startsWith('#') ? r.id === s.slice(1) : r.cls === s.slice(1)));

async function sweep(page, theme, label, seen, stats) {
  let visited = 0;
  for (let i = 0; i < TAB_LIMIT; i++) {
    await page.keyboard.press('Tab');
    await sleep(55);
    let r = await page.evaluate(READ).catch(() => null);
    if (!r) continue;
    visited += 1;
    // 过渡中间值：不匹配就等 320ms 复读一次（见文件头注释）。
    // 自带焦点态的输入框同样要复读：`.top-search-wrap` 的边框也带 150ms 过渡，
    // 55ms 时读到的是 ink 与 brand 的中间色，会被误判成「没有品牌色边框」。
    const looksRight = r.style !== 'none' && r.color === r.brandRgb && parseFloat(r.width) >= 2 && r.cut <= 0.5;
    if (!looksRight && !(isSelf(r) && r.evidence)) {
      await sleep(320);
      r = (await page.evaluate(READ).catch(() => null)) || r;
    }
    // 同一个元素在别的面里已经判过就不再重复判（抽屉是浮层，不改变主界面的环）
    const key = theme + '::' + r.who;
    if (seen.has(key)) continue;
    seen.add(key);
    stats.checked += 1;

    if (isSelf(r)) {
      stats.self += 1;
      ok(!!r.evidence, `${label} ${r.who} 自带焦点态`, r.evidence || '没找到品牌色边框：' + r.border);
      continue;
    }
    if (r.style === 'none' || !(parseFloat(r.width) >= 2)) {
      ok(false, `${label} ${r.who} 没有焦点环`, `${r.width} ${r.style} ${r.color}`);
      continue;
    }
    if (r.color !== r.brandRgb) {
      ok(false, `${label} ${r.who} 焦点环不是品牌色`, `${r.color} ≠ ${r.brandRgb}`);
      continue;
    }
    if (r.cut > 0.5) {
      ok(false, `${label} ${r.who} 环被 ${r.by} 裁掉 ${r.cut}px`, `${r.width} offset ${r.offset}`);
      continue;
    }
    stats.ring += 1;
  }
  ok(visited >= MIN_PER_SURFACE, `${label} 走到了 ${visited} 个可聚焦元素`, '下限 ' + MIN_PER_SURFACE);
}

(async () => {
  const browser = await chromium.launch({
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true, args: ['--no-first-run'],
  });
  const seen = new Set();
  const stats = { checked: 0, ring: 0, self: 0 };

  for (const theme of ['light', 'dark']) {
    const ctx = await browser.newContext({ viewport: VIEWPORT });
    await ctx.addInitScript((t) => {
      try {
        document.cookie = 'kaitai-auth-ok=ok; path=/';
        localStorage.setItem('kaitai-theme', t);
        localStorage.setItem('kaitai-endpoints', JSON.stringify({ watchApi: 'http://127.0.0.1:1/__smoke' }));
      } catch (e) { /* 隐私模式：下面会如实失败 */ }
    }, theme);
    const page = await ctx.newPage();
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await sleep(1900);
    if (theme === 'dark') {
      await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
      await sleep(320);
    }
    console.log(`== ${theme}：主界面${DEEP ? ' + 五个抽屉（提醒面板两个分段各一轮）' : ''}`);
    await sweep(page, theme, theme + '/main', seen, stats);

    if (DEEP) {
      for (const [name, fn, args] of DRAWERS) {
        const opened = await page.evaluate(([f, a]) => {
          const h = window[f];
          if (typeof h !== 'function') return false;
          h(...a); return true;
        }, [fn, args]).catch(() => false);
        if (!opened) { ok(false, `${theme}/${name} 打不开（缺 ${fn}）`); continue; }
        await sleep(420);
        await sweep(page, theme, theme + '/' + name, seen, stats);
        await page.evaluate(() => { if (window.hideAllDrawers) window.hideAllDrawers(); }).catch(() => {});
        await sleep(200);
        await page.evaluate(() => { if (document.activeElement) document.activeElement.blur(); });
      }
    }
    await ctx.close();
  }

  await browser.close();
  console.log(`\n共检查 ${stats.checked} 个可聚焦元素：品牌环 ${stats.ring} 个、自带焦点态 ${stats.self} 个`);
  ok(stats.checked >= 10, '采样量够（不是空转）', stats.checked + ' 个');
  console.log('\nFOCUS-RING: ' + (fail ? 'FAIL' : 'OK'));
  process.exit(fail ? 1 : 0);
})();
