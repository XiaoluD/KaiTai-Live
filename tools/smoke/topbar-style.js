// 顶栏**计算样式快照**闸门（B 版 P5a 起）。
//
// 为什么抽屉有结构快照、顶栏还要再来一个：P5a 干的事是「把顶栏的外观从 web/styles.css
// 搬进 web-next/src/theme/theme.css，改用 --color-* 这层 token」。这类改动**不动标记**，
// 所以结构快照看不出来；它的风险全在「值搬错了」——比如按 token 名字近义去套，
// 把品牌名的 14px 套成 --text-brand 的 17px（本轮真踩到过，靠这个闸门抓出来）。
// 唯一的硬证据是：换完之后每个元素的计算样式与换之前**逐字相等**。
//
// 用法：
//   node tools/smoke/topbar-style.js --write            # 改造前采基线（已入库，见 fixture）
//   node tools/smoke/topbar-style.js                    # 改造后比对（默认，浅色+深色各一轮）
//   node tools/smoke/topbar-style.js --against http://127.0.0.1:39117
//                                                       # 直接与另一份代码 A/B 比（不碰 fixture）
//
// 口径：
//   · 元素身份 = id，没有 id 的用「序号 + tag + 第一个 class」（DOM 顺序必须一致，多一个少一个都算红）
//   · 主题类属性（颜色/字号/字重/字距/圆角/阴影/透明度/字体栈/定位/对齐）**严格相等**
//   · 布局类属性（rect、宽高、内外边距、gap）容差 ±1px：不同机器字体度量会有亚像素差，
//     这类值的轻微漂移不值得拦，但「塌了/挪了」必须拦
//   · 浅色与深色各跑一轮：token 有两套值，只验浅色等于没验深色
const fs = require('fs');
const path = require('path');
const { chromium } = require('./pw-launch.js');

const argv = process.argv.slice(2);
const urlArg = argv.find((a) => !a.startsWith('--') && argv[argv.indexOf(a) - 1] !== '--against');
const BASE = urlArg || 'http://127.0.0.1:39107';
const WRITE = argv.includes('--write');
const againstIdx = argv.indexOf('--against');
const AGAINST = againstIdx >= 0 ? argv[againstIdx + 1] : null;
const FIXTURE = path.join(__dirname, '..', 'test', 'fixtures', 'topbar-style.json');
const VIEWPORT = { width: 1440, height: 900 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
const ok = (cond, label, extra) => {
  console.log((cond ? 'OK  ' : 'FAIL') + ' ' + label + (extra !== undefined ? ' → ' + extra : ''));
  if (!cond) fail = 1;
};

// 比对口径（严格 / 容差两套属性）在 topbar-props.js 里单点维护，真机复核工具共用同一份
const { STRICT, LOOSE } = require('./topbar-props.js');

/** 拆成「数字 / 非数字」片段，数字部分允许 ±1 */
function looseEqual(a, b) {
  const norm = (s) => String(s).match(/[-\d.]+|[^\d.]+/g) || [];
  const x = norm(a), y = norm(b);
  if (x.length !== y.length) return false;
  for (let i = 0; i < x.length; i++) {
    const nx = Number(x[i]), ny = Number(y[i]);
    if (!Number.isNaN(nx) && !Number.isNaN(ny) && x[i].trim() !== '' && y[i].trim() !== '') {
      if (Math.abs(nx - ny) > 1) return false;
    } else if (x[i] !== y[i]) return false;
  }
  return true;
}

async function grab(browser, base, theme) {
  const ctx = await browser.newContext({ viewport: VIEWPORT });
  const page = await ctx.newPage();
  // 网页端有访问密码门（16-auth.js），App 内免密；这里直接写放行标记
  await ctx.addInitScript((t) => {
    try {
      document.cookie = 'kaitai-auth-ok=ok; path=/';
      localStorage.setItem('kaitai-theme', t);
    } catch (e) { /* 隐私模式：下面会如实失败 */ }
  }, theme);
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await sleep(1800);
  if (theme === 'dark') {
    // 主题是 16-auth/主题模块在启动时读 localStorage 写上去的；再显式写一次，
    // 免得「读设置失败」被当成「深色没生效」，让闸门空跑一轮。
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await sleep(250);
  }
  const rows = await page.evaluate(({ strict, loose }) => {
    const root = document.getElementById('topbar');
    if (!root) return null;
    const props = [...strict, ...loose];
    return [root, ...root.querySelectorAll('*')].map((el, i) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      const first = (el.getAttribute('class') || '').trim().split(/\s+/)[0] || '';
      const key = el.id || `#${i}:${el.tagName.toLowerCase()}.${first}`;
      return [key, Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height),
        ...props.map((p) => (p === 'appRegion' || p === 'WebkitAppRegion' ? cs.getPropertyValue('app-region') : cs[p]))];
    });
  }, { strict: STRICT, loose: LOOSE });
  await ctx.close();
  return rows;
}

function compare(label, a, b) {
  let diffs = 0;
  const note = (msg) => { if (diffs < 25) console.log('  ' + msg); diffs++; };
  if (!a || !b) { ok(false, `${label} 有一侧没抓到顶栏`); return 1; }
  if (a.length !== b.length) note(`元素数 ${a.length} → ${b.length}`);
  const n = Math.max(a.length, b.length);
  const props = [...STRICT, ...LOOSE];
  for (let i = 0; i < n; i++) {
    const x = a[i], y = b[i];
    if (!x || !y) { note(`${i} 一侧缺元素`); continue; }
    if (x[0] !== y[0]) { note(`${i} 元素身份变了: ${x[0]} → ${y[0]}`); continue; }
    for (let k = 1; k <= 4; k++) {
      if (Math.abs(x[k] - y[k]) > 1) {
        note(`${x[0]} 位置/尺寸 ${x.slice(1, 5).join(',')} → ${y.slice(1, 5).join(',')}`);
        break;
      }
    }
    for (let k = 5; k < x.length; k++) {
      const p = props[k - 5];
      const same = LOOSE.includes(p) ? looseEqual(x[k], y[k]) : x[k] === y[k];
      if (!same) note(`${x[0]}.${p}: ${JSON.stringify(x[k])} → ${JSON.stringify(y[k])}`);
    }
  }
  ok(diffs === 0, `${label}：${a.length} 个元素`, diffs === 0 ? '0 处差异' : `${diffs} 处差异`);
  return diffs;
}

(async () => {
  const browser = await chromium.launch({
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true, args: ['--no-first-run'],
  });
  let diffs = 0;

  if (WRITE) {
    const out = {
      note: '由 tools/smoke/topbar-style.js --write 生成；比对口径见该文件头部注释',
      at: new Date().toISOString().slice(0, 10),
      // 属性顺序也存下来：真机复核工具（topbar-style-app.js）要按名字定位列
      __props: [...STRICT, ...LOOSE],
    };
    for (const theme of ['light', 'dark']) out[theme] = await grab(browser, BASE, theme);
    ok(!!out.light && !!out.dark, '采到顶栏快照', `${(out.light || []).length} 个元素`);
    if (!fail) {
      fs.mkdirSync(path.dirname(FIXTURE), { recursive: true });
      fs.writeFileSync(FIXTURE, JSON.stringify(out, null, 1) + '\n');
      console.log('基线已写入 ' + path.relative(path.join(__dirname, '..', '..'), FIXTURE));
    }
  } else if (AGAINST) {
    for (const theme of ['light', 'dark']) {
      diffs += compare(theme, await grab(browser, AGAINST, theme), await grab(browser, BASE, theme));
    }
  } else {
    const base = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
    for (const theme of ['light', 'dark']) {
      diffs += compare(theme, base[theme], await grab(browser, BASE, theme));
    }
  }

  await browser.close();
  console.log('');
  console.log(diffs ? 'TOPBAR-STYLE: FAIL' : 'TOPBAR-STYLE: OK');
  process.exit(diffs || fail ? 1 : 0);
})();
