// 视觉体检（2026-12-10）—— 把「不专业」拆成六个能算出来的量。
//
// 为什么需要它：AI 判断不了美丑，人又很难把"哪不对"讲成可执行参数。于是两边卡住。
// 这个脚本只做一件事：**把界面拍成数字**。判断留给人（对着报告打 ❌），
// 执行留给 AI（按指标改参数），改完重跑同一套口径看数字有没有往参照区间走。
//
// 参照值不是编的：取自 IPTVNator（同为 IPTV 桌面客户端，成熟开源实现）的
//   apps/tv/src/tokens.css · libs/ui/styles/_scales.scss · docs/architecture/iptvnator-ui-guidelines.md
// 其中两条原则直接当阈值用：
//   「Drive emphasis through selection state, not through constant decoration」
//   「Neutral rows should stay quiet. Only active or current items pick up strong color.」
//
// 六个指标（每条的"为什么这么算"写在各自函数上方）：
//   M1 字号分层   —— 有没有第二层级（标题档）
//   M2 间距节奏   —— 是不是单一基数，还是 3/5/7/9/11 混着来
//   M3 密度与留白 —— 内容覆盖率、四边留白
//   M4 对齐       —— 左边界散成几种，偏离主网格多少
//   M5 强调色通胀 —— 品牌色铺在多少个元素上
//   M6 同类一致性 —— 同一类控件有几种参数变体
//
// 用法:
//   node tools/audit/visual-metrics.js                 # 主界面
//   node tools/audit/visual-metrics.js --deep          # 连六个抽屉
//   node tools/audit/visual-metrics.js --json           # 只打印 JSON（给脚本比对用）
// 产物: docs/audit/visual-metrics.json + docs/audit/visual-metrics.html
const fs = require('fs');
const path = require('path');
const { chromium } = require('../smoke/pw-launch.js');

const argv = process.argv.slice(2);
const DEEP = argv.includes('--deep');
const JSON_ONLY = argv.includes('--json');
const injectAt = argv.indexOf('--inject');
const INJECT = injectAt >= 0 ? argv[injectAt + 1] : null;   // 自检用：注入违例 CSS
const urlArg = argv.find((a, i) => !a.startsWith('--') && argv[i - 1] !== '--inject');
const BASE = urlArg || 'http://127.0.0.1:39107';
const VIEWPORT = { width: 1440, height: 900 };
const ROOT = path.resolve(__dirname, '../..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 六个面：主界面按区域切（顶栏 / 侧栏 / 画面与控制条），抽屉整体算一面。
// type 决定「哪些指标对它有意义」：顶栏是 chrome（不是内容），拿"要有标题档"
// 去要求它没有道理；侧栏/画面/抽屉才是内容区，六项全判。
const SURFACES = [
  { name: '顶栏', sel: '#topbar', kind: 'chrome' },
  { name: '侧栏', sel: '#rail', kind: 'list' },      // 列表型：天然铺满，不判密度
  { name: '画面+控制条', sel: '.stage', kind: 'media' },  // 画面区主体是视频，不判密度/对齐
];
const DRAWERS = [
  ['设置', 'setSettingsOpen', [true], '#settingsScrim'],
  ['录制', 'openRecDrawer', [], '#recScrim'],
  ['预约', 'openBookDrawer', [], '#bookScrim'],
  ['AI', 'openAiDrawer', [], '#aiScrim'],
  ['节目指南', 'openEpgGrid', [], '#epgGridScrim', 'grid'],
  ['一起看', 'openWatchDrawer', [], '#watchScrim'],
];

/* ───────────────────────── 采集：一次 evaluate 把原始事实捞回来 ─────────────────────────
   注意几条口径上的取舍，都是踩过的：
   1. **排除铺满视口的背景容器**（html/body/#app 之类）：它们面积占比接近 100%，
      会把"内容覆盖率"直接顶到饱和，指标就失去分辨力。
   2. **只认「直接文本」和「有可见装饰」的元素**：纯布局 div 不参与字号/对齐统计，
      否则满屏都是 0 号文本节点。
   3. 颜色统一转 HSL 再按 30° 分桶：直接比 RGB 字符串会把 #b8400a 和 #ba3f0b 当成两种色，
      而人眼根本分不出来。 */
const COLLECT = (rootSel) => {
  const root = rootSel ? document.querySelector(rootSel) : document.body;
  if (!root) return null;
  const vw = window.innerWidth, vh = window.innerHeight;
  const vArea = vw * vh;

  /* 坐标系改成**相对区域**（2026-12-10 第一版踩的坑）：
     getBoundingClientRect 给的是视口坐标。拿"视口高度 − 元素 bottom"算留白，
     侧栏这种贴底的区域会算出 -1183px 这种荒谬值；覆盖率也会把区域外的内容算进来。
     所以先取区域 rect，之后所有几何量一律减原点、超界一律丢弃。 */
  const rr = root.getBoundingClientRect();
  const rw = Math.max(1, Math.round(rr.width));
  const rh = Math.max(1, Math.round(rr.height));
  const rel = (r) => ({
    left: r.left - rr.left, top: r.top - rr.top,
    right: r.right - rr.left, bottom: r.bottom - rr.top,
    width: r.width, height: r.height,
  });
  // 只保留与区域有交集的元素（抽屉打开时 body 里还有一堆区域外的节点）
  const inside = (r) => r.right > rr.left + 0.5 && r.left < rr.right - 0.5
    && r.bottom > rr.top + 0.5 && r.top < rr.bottom - 0.5;

  const all = [...root.querySelectorAll('*')];
  const visible = [];
  const hasText = (el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
  for (const el of all) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    if (parseFloat(cs.opacity) < 0.05) continue;
    const r0 = el.getBoundingClientRect();
    if (r0.width < 1 || r0.height < 1) continue;
    if (!inside(r0)) continue;
    if (r0.width * r0.height > vArea * 0.5) continue;   // 铺满的背景壳子不参与
    visible.push({ el, cs, r: rel(r0), text: hasText(el) });
  }

  /* ── M1 字号分层 ──
     只看含直接文本的元素。核心不是"几档"，而是"档与档之间有没有断层"：
     UI 密档每 1px 一档没问题（11/12/13/14/15），但**密档到标题档必须有 ≥3px 跳跃**，
     否则元素之间永远只差 1px，视觉上等于没有层级。 */
  const sizes = new Map();
  for (const v of visible) {
    if (!v.text) continue;
    const s = Math.round(parseFloat(v.cs.fontSize) * 10) / 10;
    sizes.set(s, (sizes.get(s) || 0) + 1);
  }
  const sizeList = [...sizes.entries()].sort((a, b) => a[0] - b[0]);

  /* ── M2 间距节奏 ──
     把简写拆成四边再收集，否则 "8px 16px" 会被漏掉。

     ⚠️ **脱流元素的 margin 不计**（position: absolute/fixed）。
     这类 margin 的用途是「在剩余空间里分余量」（典型是 `top:19; bottom:0;
     margin-block:auto` 做纵向居中），浏览器把它解析成一个 px 报给 getComputedStyle ——
     可它不是作者写的「间距节奏」，收进来就会凭空造出奇数值：侧栏收藏星在卡高 53 下
     解析出 7px（上余 8、下余 8 的居中结果），让 M2 一直判 BAD，而卡片间距其实全在 2px 步长上。
     同一条错在 2026-12-12 又出现过一次：`.density-row` 的 `margin-left:auto` 解析出 133px。
     那次连 CSS 一起改了（换成 flex 占位）；但居中式 margin 没有替代写法（替代就是
     把卡高抄进公式），所以口径必须认这一条。 */
  const gaps = new Map();
  const pushPx = (v) => {
    if (!v || v === 'auto' || v === 'normal') return;
    for (const p of String(v).split(/\s+/)) {
      const n = parseFloat(p);
      if (!Number.isFinite(n) || n === 0) continue;
      gaps.set(n, (gaps.get(n) || 0) + 1);
    }
  };
  const outOfFlow = (cs) => cs.position === 'absolute' || cs.position === 'fixed';
  for (const v of visible) {
    pushPx(v.cs.paddingTop); pushPx(v.cs.paddingRight);
    pushPx(v.cs.paddingBottom); pushPx(v.cs.paddingLeft);
    if (!outOfFlow(v.cs)) {
      pushPx(v.cs.marginTop); pushPx(v.cs.marginRight);
      pushPx(v.cs.marginBottom); pushPx(v.cs.marginLeft);
    }
    pushPx(v.cs.gap);
  }
  const gapList = [...gaps.entries()].sort((a, b) => b[1] - a[1]);

  /* ── M3 密度与留白 ──
     用 8px 网格采样求「内容面积占比」。并集面积直接算很贵，栅格近似足够分辨
     "30% 还是 55%"。只统计有文本或有背景/边框的元素，避免布局壳子充数。 */
  const CELL = 8;
  const cols = Math.ceil(rw / CELL), rows = Math.ceil(rh / CELL);
  const grid = new Uint8Array(cols * rows);
  for (const v of visible) {
    const cs = v.cs;
    const decorated = v.text || cs.backgroundColor !== 'rgba(0, 0, 0, 0)'
      || parseFloat(cs.borderTopWidth) > 0;
    if (!decorated) continue;
    // rel 坐标已平移到区域原点，这里还要按区域尺寸裁一次：滚出可视区的行不算内容
    const x0 = Math.max(0, Math.floor(Math.max(0, v.r.left) / CELL));
    const x1 = Math.min(cols - 1, Math.floor(Math.min(rw, v.r.right) / CELL));
    const y0 = Math.max(0, Math.floor(Math.max(0, v.r.top) / CELL));
    const y1 = Math.min(rows - 1, Math.floor(Math.min(rh, v.r.bottom) / CELL));
    if (x0 > x1 || y0 > y1) continue;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) grid[y * cols + x] = 1;
  }
  let hit = 0;
  for (let i = 0; i < grid.length; i++) hit += grid[i];
  const coverage = hit / grid.length;

  /* ── M4 对齐 ──
     口径：只取含文本元素的**文本左边缘**（不是边框盒）。容器 left 没法比（壳子套壳子，
     差一层就差几像素）。主网格 = 出现次数 top6 的 x 值；不在主网格 ±1px 内的算"游离"。

     为什么要改成 Range 量文本起点（2026-12-10 第三次口径修正）：
     边框盒左边缘对**有内衬**的元素是不可见的 —— `.section-label` 在 pl=0 的区块里
     自带 padding-left:16px，盒边在 21，字却从 37 开始。拿盒边算，区块标题就被判成
     「比抽屉标题右缩 1px」的游离项，而它其实和所有行文字严丝合缝压在 37 上。
     同理 1px 边框也会把内层盒整体推 1px（21 vs 20），那 1px 谁都没看见。
     对齐说的是眼睛能看到的边，那就必须量眼睛能看到的那个位置。 */
  const textStartX = (el) => {
    const tn = [...el.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
    if (!tn) return null;
    const rg = document.createRange();
    rg.selectNodeContents(tn);
    const r = rg.getBoundingClientRect();
    rg.detach && rg.detach();
    return r.width || r.height ? Math.round(r.left - rr.left) : null;
  };
  const lefts = new Map();
  const seenParent = new Set();
  for (const v of visible) {
    if (!v.text) continue;
    /* 只取**能起行的块**（2026-12-10 第四次修正）：
       行内元素（display:inline*）的 left 由文字排版流决定 —— 「键盘快捷键」区块里
       `⇧⌘T` 这样的 kbd 胶囊跟着句子往下排，它出现在哪个 x 完全取决于前面那句话多长。
       把行内元素算进对齐，等于要求"每句话里每个词都从同一列开始"，永远不可能达标。
       第一版漏了这条，设置面板的游离项全是这些胶囊和行内 em 副标题，占 39%。 */
    const p = v.el.parentElement;
    if (String(v.cs.display).startsWith('inline')) continue;
    if (seenParent.has(p)) continue;
    seenParent.add(p);
    /* 只取**行首**：同一父节点下文档序第一个文本元素。
       两列表格式布局（设置面板的 label + 控件、节目行的名称 + 时间）里，右列本来就
       不该和左列对齐 —— 第一版把右列也算进来，设置面板直接算出 52% 游离，纯误判。 */
    const tx = textStartX(v.el);
    if (tx === null) continue;
    lefts.set(tx, (lefts.get(tx) || 0) + 1);
  }
  const leftList = [...lefts.entries()].sort((a, b) => b[1] - a[1]);
  const gridX = leftList.slice(0, 6).map((e) => e[0]);
  const textCount = [...lefts.values()].reduce((a, b) => a + b, 0);
  let offGrid = 0;
  for (const [x, n] of lefts) if (!gridX.some((g) => Math.abs(g - x) <= 1)) offGrid += n;
  /* 左边界**簇**数（±1px 合并成一簇）。为什么要它：只看"游离比例"有个盲点 ——
     一整列整体偏移 5px 时，偏移后的新位置因为数量大，自己就进 top6 变成"主网格"，
     于是 5% 游离、看着没事，实际版式已经错位。簇数不会被这种"大部队一起走"骗到：
     每多一簇就多一条真实的竖向参考线。
     经验值：两列表单 = 标题列 + 标签列 + 控件列，3~6 簇都正常；7 簇起说明有东西
     自成一路了。（2026-12-10 用 sabotage.css 破坏性自检发现的盲点。） */
  const clusters = [];
  for (const [x] of leftList.slice().sort((a, b) => a[0] - b[0])) {
    if (clusters.length && x - clusters[clusters.length - 1] <= 1) continue;
    clusters.push(x);
  }

  /* ── M5 强调色通胀 ──
     「强色只给选中/当前项」。这里量的是：品牌橙出现在多少个可见元素上
     （文字、背景、边框任一命中即算），以及一共用了几种色相。
     色相分桶 30°，饱和度 <0.15 视为中性（灰阶不算"用色"）。

     两条 2026-12-10 修正，都是「别把看不见的色算成用色」：
     ① **先把 alpha 合成到实际底色上再判断**。EPG 节目块画的是
        rgba(232,89,12,.09) —— 9% 品牌橙盖在 #f5f5f7 上，合成后 l≈0.94，
        眼睛看到的是浅灰米色，不是橙。不合成直接读声明值，会把 130 个块算成
        「品牌色铺满」，33% 直接判死；合成后它们自然落进"浅到不算色"。
     ② **品牌家族按色相 ±15° 认，不用 0–60° 大扫**。0–60 那个区间顺手把
        danger 红（rgb(217,48,37)，色相 3.6°）和 warn 黄都算成品牌橙；
        红是 LIVE / 危险的语义色，跟"强调色通胀"是两回事，算进来只会让
        指标失效。语义色另有「活跃色相 N 个」在报。 */
  const parseRGBA = (str) => {
    const m = String(str).match(/rgba?\(([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?/);
    if (!m) return null;
    return [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]];
  };
  // 取一个不透明底：从区域根往上找到第一个实色背景，找不到就当白
  let plate = [255, 255, 255];
  for (let el = root; el; el = el.parentElement) {
    const c = parseRGBA(getComputedStyle(el).backgroundColor);
    if (c && c[3] >= 0.5) { plate = [c[0], c[1], c[2]]; break; }
  }
  const flat = (str) => {
    const c = parseRGBA(str);
    if (!c) return null;
    const [r, g, b, a] = c;
    if (a >= 0.999) return `rgb(${r}, ${g}, ${b})`;
    if (a < 0.03) return null;
    const mix = (f, k) => Math.round(f * a + k * (1 - a));
    return `rgb(${mix(r, plate[0])}, ${mix(g, plate[1])}, ${mix(b, plate[2])})`;
  };
  const toHsl = (str) => {
    const m = String(str).match(/rgba?\(([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?/);
    if (!m) return null;
    const [r, g, b] = [+m[1] / 255, +m[2] / 255, +m[3] / 255];
    const a = m[4] === undefined ? 1 : +m[4];
    if (a < 0.05) return null;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const l = (max + min) / 2;
    const d = max - min;
    const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
    let h = 0;
    if (d !== 0) {
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
      if (h < 0) h += 360;
    }
    return { h, s, l };
  };
  // 品牌色相：从 --color-brand 现取，取不到按参照值 25° 兜底
  const brandRaw = String(getComputedStyle(root).getPropertyValue('--color-brand') || '').trim();
  const brandHsl = brandRaw ? toHsl(brandRaw) : null;
  const brandHue = brandHsl && brandHsl.s > 0.2 ? brandHsl.h : 25;
  const inBrand = (h) => {
    const d = Math.abs(((h - brandHue + 540) % 360) - 180);
    return d <= 15;   // 色相环上离品牌色 15° 以内
  };
  const hues = new Map();
  let accentEls = 0, accentTotal = 0;
  for (const v of visible) {
    const props = [v.cs.color, v.cs.backgroundColor, v.cs.borderTopColor];
    const seen = new Set();
    for (const p of props) {
      const hsl = toHsl(flat(p) || '');
      if (!hsl || hsl.s < 0.15 || hsl.l < 0.1 || hsl.l > 0.92) continue;
      const bucket = Math.round(hsl.h / 30) * 30 % 360;
      hues.set(bucket, (hues.get(bucket) || 0) + 1);
      seen.add(bucket);
    }
    /* 分母只算「会占视觉面积的东西」：有文本、或有自己的底色。
       把 svg/path/纯布局 div 也算进去，等于拿空气稀释分母 —— 比例会假性好看。 */
    const carries = v.text || v.cs.backgroundColor !== 'rgba(0, 0, 0, 0)';
    if (!carries) continue;
    accentTotal++;
    if ([...seen].some((b) => inBrand(b))) accentEls++;
  }
  const hueList = [...hues.entries()].sort((a, b) => b[1] - a[1]);

  /* ── M6 同类一致性 ──
     分组是"用户眼里的同类"，不是 DOM 结构：按钮 / 卡片 / 输入框。
     每组统计 radius、border-width、padding 的唯一值个数 —— 1 个是克制，5 个是没有系统。 */
  const groups = { 按钮: [], 卡片: [], 输入框: [] };
  /* 「无形按钮」不参与一致性（2026-12-10）：背景透明 + 零边框的 button，
     圆角画在空气上 —— 卡片右上角那个 ☆ 收藏按钮就是这样，它报 0px，于是侧栏被算成
     「按钮 3 种圆角」。比较看不见的圆角没有意义，这类先排除。 */
  const bareBtn = (cs) => parseFloat(cs.borderTopWidth) === 0
    && cs.backgroundColor === 'rgba(0, 0, 0, 0)' && (!cs.boxShadow || cs.boxShadow === 'none');
  for (const v of visible) {
    const cs = v.cs, el = v.el;
    const tag = el.tagName.toLowerCase();
    const isBtn = tag === 'button' || el.getAttribute('role') === 'button'
      || el.classList.contains('btn') || el.classList.contains('iconbtn');
    if (isBtn) { if (!bareBtn(cs)) groups.按钮.push(v); continue; }
    const isInput = tag === 'input' || tag === 'textarea' || tag === 'select';
    if (isInput) { groups.输入框.push(v); continue; }
    const hasShadow = cs.boxShadow && cs.boxShadow !== 'none';
    const hasBorder = parseFloat(cs.borderTopWidth) > 0;
    // 卡片 = 有装饰的块（阈值排掉列表行：行高 40–48px，被 height>60 挡在外面）
    const isCard = v.r.width > 120 && v.r.height > 60 && (hasShadow || hasBorder)
      && cs.borderRadius !== '0px' && cs.backgroundColor !== 'rgba(0, 0, 0, 0)';
    if (isCard) groups.卡片.push(v);
  }
  const uniq = (arr, fn) => new Set(arr.map(fn)).size;
  const consistency = {};
  for (const [k, arr] of Object.entries(groups)) {
    if (!arr.length) { consistency[k] = null; continue; }
    consistency[k] = {
      数量: arr.length,
      圆角: [...new Set(arr.map((v) => v.cs.borderTopLeftRadius))].sort(),
      边框: [...new Set(arr.map((v) => v.cs.borderTopWidth))],
      内边距: [...new Set(arr.map((v) => `${v.cs.paddingTop}/${v.cs.paddingLeft}`))].slice(0, 6),
    };
  }

  // 四边留白：区域边缘到最近文本（rel 坐标系，结果必然 ≥0；第一版用视口算，出现 -1183px）
  let mLeft = rw, mTop = rh, mRight = rw, mBottom = rh;
  for (const v of visible) {
    if (!v.text) continue;
    mLeft = Math.min(mLeft, Math.max(0, v.r.left));
    mTop = Math.min(mTop, Math.max(0, v.r.top));
    mRight = Math.min(mRight, Math.max(0, rw - v.r.right));
    mBottom = Math.min(mBottom, Math.max(0, rh - v.r.bottom));
  }

  return {
    elements: visible.length,
    textElements: visible.filter((v) => v.text).length,
    sizes: sizeList,
    gaps: gapList.slice(0, 16),
    gapUnique: gapList.length,
    coverage: Math.round(coverage * 1000) / 1000,
    margins: { 左: Math.round(mLeft), 上: Math.round(mTop), 右: Math.round(mRight), 下: Math.round(mBottom) },
    lefts: leftList.slice(0, 10),
    gridX,
    leftDistinct: leftList.length,
    leftClusters: clusters.length,
    offGridRatio: textCount ? Math.round((offGrid / textCount) * 1000) / 1000 : 0,
    hueCount: hueList.length,
    hues: hueList.slice(0, 8),
    accentRatio: accentTotal ? Math.round((accentEls / accentTotal) * 1000) / 1000 : 0,
    accentEls,
    accentTotal,
    consistency,
  };
};

/* ───────────────────────── 判定：现状 vs 参照区间 ─────────────────────────
   每条给 现状值 / 参照区间 / 来源 / 判定。判定只有三档：ok / warn / bad。
   阈值宁可宽松：过严会让报告满屏红，人就不看了（和 tokens.lint 的 ratchet 一个道理）。 */
function judge(m, kind) {
  const rows = [];
  /* 指标有适用范围，这不是放水，是别拿尺子量体温：
     - chrome（顶栏）：只有品牌名和图标按钮，不该有标题档、也不存在"留白"
     - list（侧栏列表）：列表天生铺满，密度 84% 是正常形态，不是"挤"
     - media（画面区）：主体是视频块，文字只在控制条上，密度/对齐都无从谈起
     - grid（EPG）：时间轴网格每块的 left 都不同，判"左对齐"等于判它不该是网格
     kind 只影响"判不判"，不影响数值 —— 数值照常算出来摆在那儿，人想看仍然看得到。 */
  const noType = kind === 'chrome';
  /* 只有面板（抽屉）要求「标题档」。列表/媒体面不该有：
     Finder、iOS 设置、Spotify 的**区块标题一律比条目小**（11–12px 大写 + 字距），
     因为列表的空间要留给条目本身。把它们判成"缺标题档"等于要求所有界面长成表单。
     这两类面改为只查「密档不超过 4 档」——列表字号越多越乱，这条是真需求。 */
  const needTitle = kind === 'panel' || kind === 'grid';
  const noDensity = kind === 'chrome' || kind === 'list' || kind === 'media';
  const noAlign = kind === 'media' || kind === 'grid';
  const whyNA = {
    chrome: '顶栏是壳：只有品牌名与图标按钮，没有层级/留白/配色可言',
    list: '列表型：铺满列宽是正常形态，密度指标对它没有区分力',
    media: '画面区主体是视频块，文字只在控制条上，密度/对齐无从谈起',
    grid: '时间轴网格：每块 left 都不同，判"左对齐"等于判它不该是网格',
  };
  const na = (id, name, k) => rows.push({
    id, name, value: '—', detail: whyNA[k] || '', ref: '不适用', verdict: 'na', why: '',
  });

  // M1：密档（≤16px）之外有没有 ≥18px 的档？有 = 有第二层级
  const sizes = m.sizes.map((e) => e[0]);
  const dense = sizes.filter((s) => s <= 16);
  const above = sizes.filter((s) => s >= 18);
  const maxJump = (() => {
    let mx = 0;
    for (let i = 1; i < sizes.length; i++) mx = Math.max(mx, sizes[i] - sizes[i - 1]);
    return Math.round(mx * 10) / 10;
  })();
  if (noType) na('M1', '字号分层', 'chrome');
  else rows.push({
    id: 'M1', name: '字号分层',
    value: `${sizes.join(' / ')}（密档 ${dense.length} 档，≥18px 的 ${above.length} 档）`,
    detail: `档间最大跳跃 ${maxJump}px`,
    ref: needTitle
      ? 'IPTVNator: 11/12/13/14/15 → 18/22 → 28+（密档到标题档要跳 ≥3px）'
      : '列表/媒体面：区块标题本就该比条目小，只查密档 ≤4 档',
    verdict: needTitle
      ? (above.length === 0 ? 'bad' : maxJump >= 3 ? 'ok' : 'warn')
      : (dense.length <= 4 ? 'ok' : 'warn'),
    why: needTitle && above.length === 0
      ? '没有标题档：最大字号只比正文大 2px，等于全站只有一级信息'
      : (!needTitle && dense.length > 4 ? `密档 ${dense.length} 种，列表字号太散` : ''),
  });

  /* M2：间距节奏。
     ⚠️ 口径修正（2026-12-10 第一次跑出来的报告是错的）：原先判「4 的倍数」，
     而 IPTVNator 的体系是 **4 基数 + 2/6/10 半步**（`_scales.scss` 里 space-0-5=2、
     space-1-5=6、space-2-5=10，注释写明是给密集行用的）。按 4 判会把大量合法的
     10/6 打进违规，占比永远上不去。
     真正乱的是**奇数**：3 / 5 / 7 / 9 / 13 —— 它们既不是基数也不是半步。
     另：1px 是视觉微调（防文字被裁、对齐像素），单列出来看数量，不计入节奏。 */
  const gapVals = m.gaps.filter((e) => e[0] >= 2);
  const onePx = (m.gaps.find((e) => e[0] === 1) || [1, 0])[1];
  const totalGap = gapVals.reduce((a, e) => a + e[1], 0);
  const onGrid = gapVals.filter((e) => e[0] % 2 === 0).reduce((a, e) => a + e[1], 0);
  const ratio2 = totalGap ? onGrid / totalGap : 1;
  const odd = gapVals.filter((e) => e[0] % 2 !== 0);
  rows.push({
    id: 'M2', name: '间距节奏',
    value: `${m.gapUnique} 种间距值，落在 2px 步长上的占 ${Math.round(ratio2 * 100)}%`
      + (onePx ? `（另有 1px 微调 ${onePx} 次）` : ''),
    detail: odd.length
      ? '奇数（该收）: ' + odd.map((e) => `${e[0]}px×${e[1]}`).join('  ')
      : 'top: ' + gapVals.slice(0, 8).map((e) => `${e[0]}×${e[1]}`).join('  '),
    ref: 'IPTVNator: 4px 基数 + 2/6/10 半步 → 所有间距落在 2px 步长（奇数 0 种）',
    verdict: odd.length === 0 ? 'ok' : ratio2 >= 0.9 ? 'warn' : 'bad',
    why: odd.length ? `${odd.length} 种奇数值：${odd.map((e) => e[0] + 'px').join('/')}` : '',
  });

  /* M3：密度 / 留白。
     ⚠️ 口径修正（2026-12-10 第二次）：22%–38% 这条经验区间是给**展示型界面**
     （卡片墙、仪表盘）的，套到"卡片式表单"上必然全红，而且红得没有信息量 ——
     表单里每个设置组都是一张带底色+边框的卡片，覆盖率几乎等于"1 − 区块间隙占比"，
     跟"挤不挤"没关系。实测证据：设置面板覆盖率 84%，但行距中位 63px、一屏 11 行，
     一点都不挤；把区块间隙从 18 加到 24、行内衬 12 加到 14，覆盖率几乎不动（结构决定）。
     所以按 kind 分档：
       · panel（表单抽屉）→ 只查上界 88%（再多就是区块之间彻底没呼吸了）+ 左右留白
         是否对称（≥12px 且左右差 ≤6px，这是真正会露出"歪"的地方）
       · grid（时间轴）→ 不判：网格天然铺满，覆盖率恒接近 1，无分辨力
       · media / list / chrome → 不判（各自的形态本来就不该按留白比例衡量）
     表单面板"够不够空"留给行距与四边留白的实测值看（写在结论里），不做阈值判定 ——
     那是产品判断，不是脚本能拍板的。 */
  const cov = m.coverage;
  const side = Math.min(m.margins.左, m.margins.右);
  const sideSkew = Math.abs(m.margins.左 - m.margins.右);
  if (noDensity || kind === 'grid') na('M3', '密度 / 留白', kind);
  else {
    const covMax = kind === 'panel' ? 0.88 : 0.42;
    const tooFull = cov > covMax;
    const skew = side < 12 || sideSkew > 6;
    rows.push({
      id: 'M3', name: '密度 / 留白',
      value: `内容覆盖 ${Math.round(cov * 100)}%　四边留白 ${m.margins.左}/${m.margins.上}/${m.margins.右}/${m.margins.下}px`,
      detail: `${m.elements} 个可见元素，其中 ${m.textElements} 个承载文本`,
      ref: kind === 'panel'
        ? '表单面板：覆盖率 ≤88%（卡片底色决定它天然偏高）+ 左右留白 ≥12px 且对称（差 ≤6px）'
        : '工具型界面经验区 22%–38%（>42% 偏挤，<18% 偏空）',
      verdict: tooFull && skew ? 'bad' : tooFull || skew ? 'warn' : 'ok',
      why: tooFull ? '内容几乎铺满，区块之间没有呼吸' : (skew ? `左右留白不对称（${m.margins.左} vs ${m.margins.右}）` : ''),
    });
  }

  // M4：偏离主网格
  if (noAlign) na('M4', '左对齐', kind);
  else rows.push({
    id: 'M4', name: '左对齐',
    value: `主网格 x = ${m.gridX.join(', ')}；${m.leftClusters} 簇左边界，游离 ${Math.round(m.offGridRatio * 100)}%`,
    detail: 'columns: ' + m.lefts.slice(0, 8).map((e) => `${e[0]}×${e[1]}`).join('  '),
    ref: '偏离主网格 ≤5%，左边界簇 ≤6（两列表单的合理值）',
    verdict: m.offGridRatio > 0.12 || m.leftClusters >= 9 ? 'bad'
      : m.offGridRatio > 0.05 || m.leftClusters >= 7 ? 'warn' : 'ok',
    why: m.leftClusters >= 7 ? `散成 ${m.leftClusters} 簇，有元素自成一路` : '',
  });

  // M5：强调色通胀
  if (noType) na('M5', '强调色通胀', 'chrome');
  else rows.push({
    id: 'M5', name: '强调色通胀',
    value: `品牌橙落在 ${Math.round(m.accentRatio * 100)}% 的可见元素上（${m.accentEls}/${m.accentTotal}）；活跃色相 ${m.hueCount} 个`,
    detail: 'hues: ' + m.hues.map((e) => `${e[0]}°×${e[1]}`).join('  '),
    ref: 'IPTVNator: "mint marks focus and progress only"；强色元素 ≤8%',
    /* 样本护栏（2026-12-10）：比例在小样本上没意义 —— 一起看抽屉只有 19 个承载
       元素，一个主行动按钮就是 5%，AI 抽屉 8 个元素里一个「发送」是 13%。
       这两面按比例判，只会把"该有的那个 CTA"判成通胀。样本不足 25 个时只报
       绝对个数（N/M 已经写在结论里，不隐藏事实），比例留给人自己看。 */
    verdict: m.accentTotal < 25 ? 'na'
      : m.accentRatio <= 0.08 ? 'ok' : m.accentRatio <= 0.15 ? 'warn' : 'bad',
    why: m.accentTotal < 25 ? '承载元素太少，比例不判；看左边绝对个数'
      : m.accentRatio > 0.15 ? '品牌色被当成装饰用，选中态就不显眼了' : '',
  });

  // M6：同类一致性
  const c = m.consistency;
  const variants = Object.entries(c).filter(([, v]) => v).map(([k, v]) => `${k} 圆角 ${v.圆角.length} 种`);
  const worst = Math.max(0, ...Object.values(c).filter(Boolean).map((v) => v.圆角.length));
  rows.push({
    id: 'M6', name: '同类一致性',
    value: variants.join('，') || '无可分组控件',
    detail: Object.entries(c).filter(([, v]) => v).map(([k, v]) => `${k} ${v.数量} 个 · 边框 ${v.边框.join('/')}`).join('；'),
    ref: '同一类控件圆角 ≤2 种、边框 ≤2 种',
    verdict: worst <= 2 ? 'ok' : worst <= 3 ? 'warn' : 'bad',
    why: '',
  });

  return rows;
}

/* ───────────────────────── HTML 报告 ───────────────────────── */
function renderHTML(data) {
  const V = { ok: ['✅', '#1a7f37'], warn: ['⚠️', '#b26b00'], bad: ['❌', '#c0341d'], na: ['—', '#a89f96'] };
  const bar = (n, max) => {
    const w = max ? Math.max(2, Math.round((n / max) * 100)) : 0;
    return `<span style="display:inline-block;height:8px;width:${w}%;background:#b8400a;border-radius:2px;opacity:.55;vertical-align:middle"></span>`;
  };
  const surfaceBlock = (s) => {
    const rows = judge(s.metrics, s.kind);
    const bads = rows.filter((r) => r.verdict === 'bad').length;
    const warns = rows.filter((r) => r.verdict === 'warn').length;
    const maxSize = Math.max(...s.metrics.sizes.map((e) => e[1]), 1);
    const maxGap = Math.max(...s.metrics.gaps.map((e) => e[1]), 1);
    return `
  <section class="card">
    <h2>${s.name}
      <span class="tag">${bads ? `❌ ${bads}` : ''}${warns ? ` ⚠️ ${warns}` : ''}${!bads && !warns ? ' ✅ 全部达标' : ''}</span>
    </h2>
    <table>
      <thead><tr><th style="width:44px">编号</th><th style="width:96px">维度</th><th>现状</th><th style="width:32%">参照（IPTVNator / 经验）</th><th style="width:44px">判定</th><th style="width:44px">改?</th></tr></thead>
      <tbody>
      ${rows.map((r) => `<tr class="v-${r.verdict}">
        <td><b>${r.id}</b></td><td>${r.name}</td>
        <td>${r.value}${r.detail ? `<div class="sub">${r.detail}</div>` : ''}${r.why ? `<div class="why">→ ${r.why}</div>` : ''}</td>
        <td class="sub">${r.ref}</td>
        <td style="text-align:center;color:${V[r.verdict][1]}">${V[r.verdict][0]}</td>
        <td style="text-align:center"><input type="checkbox" data-id="${s.name}/${r.id}"></td>
      </tr>`).join('')}
      </tbody>
    </table>
    <div class="cols">
      <div><h3>字号分布</h3>${s.metrics.sizes.map(([sz, n]) => `
        <div class="row"><span class="k">${sz}px</span><span class="b">${bar(n, maxSize)}</span><span class="n">${n}</span></div>`).join('')}</div>
      <div><h3>间距分布（top 10）</h3>${s.metrics.gaps.slice(0, 10).map(([g, n]) => `
        <div class="row"><span class="k">${g}px</span><span class="b">${bar(n, maxGap)}</span><span class="n">${n}</span></div>`).join('')}</div>
      <div><h3>色相分布</h3>${s.metrics.hues.map(([h, n]) => `
        <div class="row"><span class="k">${h}°</span><span class="b"><i style="display:inline-block;height:10px;width:${Math.max(2, Math.round(n / Math.max(...s.metrics.hues.map((e) => e[1])) * 100))}%;background:hsl(${h},65%,48%);border-radius:2px;vertical-align:middle"></i></span><span class="n">${n}</span></div>`).join('')}</div>
    </div>
  </section>`;
  };

  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<title>开台直播 · 视觉体检</title>
<style>
  :root { color-scheme: light; }
  body { margin:0; padding:32px 28px 64px; background:#f6f4f1; color:#26221e;
    font:14px/1.65 -apple-system,"PingFang SC","Helvetica Neue",sans-serif; }
  h1 { font-size:22px; margin:0 0 4px; letter-spacing:-.01em; }
  .meta { color:#7a716a; font-size:12px; margin-bottom:20px; }
  .card { background:#fff; border:1px solid #e6e1da; border-radius:14px; padding:18px 20px 20px;
    margin-bottom:18px; box-shadow:0 1px 2px rgba(0,0,0,.04); }
  h2 { font-size:15px; margin:0 0 12px; display:flex; align-items:center; gap:10px; }
  h3 { font-size:12px; color:#7a716a; margin:16px 0 8px; font-weight:600; letter-spacing:.04em; }
  .tag { font-size:11px; font-weight:500; color:#7a716a; background:#f2ede7; border-radius:6px; padding:2px 8px; }
  table { width:100%; border-collapse:collapse; font-size:13px; }
  th { text-align:left; font-size:11px; color:#8a8179; font-weight:600; letter-spacing:.04em;
    border-bottom:1px solid #e6e1da; padding:6px 8px; }
  td { border-bottom:1px solid #f0ece6; padding:9px 8px; vertical-align:top; }
  tr.v-bad td:first-child { box-shadow:inset 3px 0 0 #c0341d; }
  tr.v-warn td:first-child { box-shadow:inset 3px 0 0 #b26b00; }
  .sub { color:#7a716a; font-size:12px; margin-top:2px; }
  .why { color:#c0341d; font-size:12px; margin-top:3px; }
  .cols { display:grid; grid-template-columns:repeat(3,1fr); gap:20px; margin-top:6px; }
  .row { display:grid; grid-template-columns:52px 1fr 34px; gap:8px; align-items:center; font-size:12px; }
  .k { color:#5f564e; font-variant-numeric:tabular-nums; }
  .n { color:#8a8179; text-align:right; font-variant-numeric:tabular-nums; }
  .note { background:#fffdf7; border:1px solid #ecdfc6; border-radius:12px; padding:14px 16px; font-size:13px; }
  .note b { color:#8a5a00; }
</style></head><body>
<h1>视觉体检</h1>
<div class="meta">${new Date(data.at).toLocaleString('zh-CN')} · 视口 ${data.viewport.width}×${data.viewport.height} · ${data.surfaces.length} 个面 ·
 参照来源：IPTVNator（tokens.css / _scales.scss / iptvnator-ui-guidelines.md）</div>
<div class="note"><b>怎么用：</b>只看 ❌ / ⚠️ 那几行，在「改?」列打个勾（或者直接跟我说「M3、M5 改」）。
不需要描述哪里不好看 —— 指标本身就是描述。改完重跑本脚本，同一套数字会告诉你有没有往参照区间走。</div>
${data.surfaces.map(surfaceBlock).join('')}
</body></html>`;
}

/* ───────────────────────── 主流程 ───────────────────────── */
(async () => {
  const browser = await chromium.launch({
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true,
  });
  const ctx = await browser.newContext({ viewport: VIEWPORT });
  await ctx.addInitScript(() => {
    try {
      localStorage.setItem('kaitai-auth-ok', 'ok');
      localStorage.setItem('kaitai-endpoints', JSON.stringify({ watchApi: 'http://127.0.0.1:1/__audit' }));
    } catch (e) { /* 隐私模式下忽略 */ }
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE, { waitUntil: 'load' });
  await sleep(3000);
  // 自检注入：故意违例的样式，用来确认指标还抓得住
  if (INJECT) {
    await page.addStyleTag({ content: fs.readFileSync(path.resolve(ROOT, INJECT), 'utf8') });
    await sleep(300);
  }

  const surfaces = [];
  for (const s of SURFACES) {
    const m = await page.evaluate(COLLECT, s.sel);
    if (m) surfaces.push({ name: s.name, kind: s.kind, metrics: m });
    else console.log(`  跳过 ${s.name}（选择器没命中 ${s.sel}）`);
  }

  if (DEEP) {
    const gridSkip = DRAWERS.filter((d) => d[4] === 'grid').map((d) => d[0]);
    for (const [name, fn, args, scrim] of DRAWERS) {
      await page.evaluate(([f, a]) => { try { window[f](...a); } catch (e) { /* 打开失败下一步会看出来 */ } }, [fn, args]);
      await sleep(700);
      // 抽屉只量面板本身（`.settings`），不含全屏遮罩：遮罩是 00 号背景，会把覆盖率顶满
      const m = await page.evaluate(COLLECT, scrim + ' .settings');
      if (m) surfaces.push({ name: '抽屉·' + name, kind: gridSkip.includes(name) ? 'grid' : 'panel', metrics: m });
      await page.evaluate(() => { try { window.closeTopDrawer(); } catch (e) {} });
      await sleep(250);
    }
  }

  await browser.close();

  /* --inject：给「尺子本身」做自检。
     指标改过口径就得能证明它还抓得住真问题 —— 往页面里灌一段故意违例的 CSS，
     看对应指标会不会变红。不会变红的闸门等于没有闸门（键盘自检那边同一条纪律）。
     注入模式下不写 docs/audit，免得污染正式报告。 */
  const data = { at: Date.now(), viewport: VIEWPORT, base: BASE, deep: DEEP, errors, surfaces };
  if (INJECT) {
    if (!JSON_ONLY) console.log(`（已注入 ${INJECT}，结果不落盘）`);
  } else {
    fs.mkdirSync(path.join(ROOT, 'docs/audit'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'docs/audit/visual-metrics.json'), JSON.stringify(data, null, 2));
    fs.writeFileSync(path.join(ROOT, 'docs/audit/visual-metrics.html'), renderHTML(data));
  }

  if (JSON_ONLY) { console.log(JSON.stringify(data, null, 2)); return; }
  for (const s of data.surfaces) {
    const rows = judge(s.metrics, s.kind);
    console.log(`\n== ${s.name}（${s.metrics.elements} 元素 / ${s.metrics.textElements} 带文本）`);
    for (const r of rows) {
      const mark = r.verdict === 'ok' ? 'OK  ' : r.verdict === 'warn' ? 'WARN' : r.verdict === 'na' ? '--  ' : 'BAD ';
      console.log(`${mark} ${r.id} ${r.name}: ${r.value}`);
      if (r.why) console.log(`       → ${r.why}`);
    }
  }
  const bad = data.surfaces.flatMap((s) => judge(s.metrics, s.kind)).filter((r) => r.verdict === 'bad').length;
  console.log(`\n报告: docs/audit/visual-metrics.html（❌ ${bad} 条）`);
  if (errors.length) console.log('pageerror:', errors.slice(0, 3));
})();
