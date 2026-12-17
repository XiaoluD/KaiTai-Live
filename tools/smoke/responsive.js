// 响应式几何闸门（B 版 P7 起）。
//
// 治什么病：六面快照全在 1440×900 下采，`@media` 里的规则**一条都没进闸门**。
// P7 把 styles.css 整份并进主题层（产物被压缩），三条断点（1080 / 960 / 640）和
// safe-area / body.mac / body.fs-mode 这些状态规则一起换了宿主——"值没改"这话
// 在窄屏上没人验过就等于没说。
//
// 口径：
//   · 只比**几何**（rect / display / position / flex / height），不比颜色：
//     A/B 两份代码常常带着配色差异，混在一起看会把布局差异淹掉
//   · 只采固定的锚点元素（布局契约那几个），不遍历整棵 DOM：
//     遍历会采到「频道列表渲染了几行」这种和数据有关的差异，噪音
//   · 宽度固定五档：1440（桌面）/ 1080（侧栏收窄临界）/ 960 / 700 / 390（iPhone）
//
// 用法:
//   node tools/smoke/responsive.js                      # 与基线 fixture 比
//   node tools/smoke/responsive.js --write              # 故意改布局后重采基线
//   node tools/smoke/responsive.js --against http://127.0.0.1:39119   # 与另一份代码 A/B 比
const fs = require('fs');
const path = require('path');
const { chromium, executablePath } = require('./pw-launch.js');

const ROOT = path.join(__dirname, '..', '..');
const FIXTURE = path.join(ROOT, 'tools/test/fixtures/responsive.json');
const argv = process.argv.slice(2);
const WRITE = argv.includes('--write');
const AGAINST = (() => {
  const i = argv.indexOf('--against');
  return i >= 0 ? argv[i + 1] : null;
})();
const urlArg = argv.find((a) => !a.startsWith('--') && a !== AGAINST);
const BASE = urlArg || 'http://127.0.0.1:39107';
const WIDTHS = [1440, 1080, 960, 700, 390];
const HEIGHT = 900;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 布局契约锚点。挑的是「改一条就会动一片」的元素，不是随便取样：
//   .topbar 52px + 红绿灯避让 / .layout 高度 / .rail 宽度（1080 收窄、640 变抽屉）
//   .stage / .screen 是 mpv 观察器的定位基准（改错画面就跑偏）
//   .brand 640 以下 display:none / .top-search-wrap 640 以下从绝对居中改回整行铺满
//   2026-12-12 五改：`.rail-toggle` 从顶栏搬进侧栏头顶，锚点跟着换成 `.rail-head`
//   （那一排整体在 640 以下隐藏；继续量按钮本身只会量到「父级隐藏、自己 display:grid」
//   这种读不出结论的值）。
//   `.stage-top` 已删（2026-12-12 十三改）：那个容器里只有一颗「节目指南」键，
//   键搬到侧栏分类区后容器一起没了，继续量只会每条断点报「现在没有」。
const ANCHORS = [
  '.topbar', '.brand', '.brand-name',
  // 搜索框从顶栏搬进侧栏（2026-12-12），锚点跟着搬 —— 留在 .top-search-wrap 上等于
  // 每条断点都报「现在没有」，而真正会压坏移动端布局的是侧栏里这一行。
  '.rail-search',
  /* 2026-12-17：`.rail-title-sub`（源更新按钮 + 「频道」行头）已删，锚点一并撤掉 */
  '.layout', '.rail', '.rail-head', '.rail-notify',
  '.stage', '.screen', '.chans', '.groups', 'aside',
];

const SNAP = `(anchors) => {
  const round = (n) => Math.round(n * 100) / 100;
  const out = {};
  for (const sel of anchors) {
    const el = document.querySelector(sel);
    if (!el) { out[sel] = null; continue; }
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    out[sel] = {
      x: round(r.x), y: round(r.y), w: round(r.width), h: round(r.height),
      display: cs.display, position: cs.position,
      flexDirection: cs.flexDirection, order: cs.order,
      padding: [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].join(' '),
      overflowY: cs.overflowY, boxSizing: cs.boxSizing,
      fs: cs.fontSize, radius: cs.borderTopLeftRadius, aspect: cs.aspectRatio,
    };
  }
  return out;
}`;

async function snap(browser, url, width) {
  const ctx = await browser.newContext({ viewport: { width, height: HEIGHT } });
  await ctx.addInitScript(() => {
    try {
      document.cookie = 'nemo-auth-ok=ok; path=/';
      localStorage.setItem('nemo-theme', 'light');
      localStorage.setItem('nemo-endpoints', JSON.stringify({ watchApi: 'http://127.0.0.1:1/__smoke' }));
    } catch (e) { /* 隐私模式：下面如实失败 */ }
  });
  const page = await ctx.newPage();
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await sleep(1500);
  const data = await page.evaluate(new Function('return ' + SNAP)(), ANCHORS);
  await ctx.close();
  return data;
}

/* 数据相关的锚点：高度由「这次解析到多少个频道」决定，不是布局常量。
 * `.chans` 是频道列表容器，其 h = 内容高度 —— 换一次清单就变几行。
 * 这份 fixture 记的是采基线那天解析到的条数，于是**本机绿、CI 红**（2026-12-13：
 * 390px 1886 → 2040，差的是 3~4 行频道，布局其实完全正确）。
 * 处理方式是「比布局、不比内容」：这些选择器跳过 h，但仍要求 h > 0（塌成 0 要抓）；
 * 真正守布局的 w / padding / display / overflowY 一个不减。
 * 不要用「重采基线」了事 —— 那只是把红的日子推到下一次换清单。 */
const DATA_DEPENDENT_H = new Set(['.chans']);

function diff(base, now, width) {
  const out = [];
  /* 遍历两侧的**并集**：只遍历基线会在「新加了一个锚点」时静默跳过它 ——
     加锚点本该是加强检查，跳过等于加了个假锚点（2026-12-12 五改踩到：
     换成 .rail-head 后基线里没有这个选择器，diff 直接崩在 b[k] 上）。 */
  const sel = [...new Set([...Object.keys(base), ...Object.keys(now)])];
  for (const s of sel) {
    const a = base[s], b = now[s];
    if (a === null && b === null) continue;
    if (!a || !b) { out.push(`${width}px ${s}：${!a ? '基线没有' : '现在没有'}`); continue; }
    for (const k of Object.keys(a)) {
      if (k === 'h' && DATA_DEPENDENT_H.has(s)) {
        if (!(b.h > 0)) out.push(`${width}px ${s}.h：塌成 ${b.h}（数据相关锚点也只许>0）`);
        continue;
      }
      if (a[k] === b[k]) continue;
      out.push(`${width}px ${s}.${k}：${a[k]} → ${b[k]}`);
    }
  }
  return out;
}

(async () => {
  const browser = await chromium.launch({
    executablePath,
    headless: true, args: ['--no-first-run'],
  });
  console.log(`== 响应式几何（${WIDTHS.join(' / ')} × ${HEIGHT}）` + (AGAINST ? ` · A/B vs ${AGAINST}` : ''));

  const now = {};
  for (const w of WIDTHS) now[w] = await snap(browser, BASE, w);

  if (WRITE) {
    fs.writeFileSync(FIXTURE, JSON.stringify(now, null, 1) + '\n');
    console.log(`基线已写入 ${path.relative(ROOT, FIXTURE)}`);
    await browser.close();
    console.log('\nRESPONSIVE: OK');
    return;
  }

  let base = null;
  if (AGAINST) {
    base = {};
    for (const w of WIDTHS) base[w] = await snap(browser, AGAINST, w);
  } else {
    if (!fs.existsSync(FIXTURE)) {
      console.log('缺基线：先跑一次 --write');
      await browser.close();
      process.exit(1);
    }
    base = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  }

  let bad = 0;
  for (const w of WIDTHS) {
    const d = diff(base[w], now[w], w);
    bad += d.length;
    console.log(`${d.length ? 'FAIL' : 'OK  '} ${w}px：${Object.keys(now[w]).length} 个锚点，${d.length} 处差异`);
    for (const line of d.slice(0, 10)) console.log('       ' + line);
    if (d.length > 10) console.log(`       … 其余 ${d.length - 10} 条`);
  }

  await browser.close();
  console.log(bad ? '\nRESPONSIVE: FAIL' : '\nRESPONSIVE: OK');
  process.exit(bad ? 1 : 0);
})();
