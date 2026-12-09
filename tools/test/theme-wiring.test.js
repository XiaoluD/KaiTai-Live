// B 版主题层（P5）的接线与等价性闸门。
//
// 背景：web/vendor/b-theme.css 是 web-next/src/theme/theme.css 的**构建产物**（和 b-*.js 同待遇），
// 它和 A 版 web/styles.css 同时被 index.html 引用。两份 CSS 一旦对不上，症状是
// 「某个面颜色/字号突然变了」——而且只在其中一个主题下变，肉眼极难归因。
// 所以把「词表只有一份真相」这种事做成断言，而不是靠人记。
//
// 这里守六件事：
//   1. 引用顺序：b-theme.css 必须在 styles.css **之前**（都是无层样式，后者覆盖前者）
//   2. 词表完整：--color-*/--radius-*/--text-*/--shadow-* 浅色都得有值；深色只换颜色，
//      不许把圆角/字号/间距/层级/时长写进深色块
//   3. --color-danger 浅色必须有真值（A 版那行 `--danger: var(--danger)` 是自引用 → 无效值，
//      P5c 已修；这条断言防它被「等价搬迁」的惯性又改回没值）
//   4. 不借旧名：theme.css 不许引用 A 版 token 名（否则靠 styles.css 兜底，删了就变色）
//   5. A 版退场：styles.css 不许再定义 token、不许再出现各面外观的根词汇；行数设上限
//   6. 产物新鲜 / 无 preflight
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// ---------- 极简 CSS 解析（够用就停，不引依赖） ----------

/** 从 marker 所在位置的第一个 `{` 起做花括号配对，返回块内文本 */
function blockAt(src, marker) {
  const i = src.indexOf(marker);
  if (i < 0) return null;
  return blockFromBrace(src, src.indexOf('{', i));
}

function blockFromBrace(src, open) {
  if (open < 0) return null;
  let depth = 0;
  for (let j = open; j < src.length; j++) {
    if (src[j] === '{') depth += 1;
    else if (src[j] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(open + 1, j);
    }
  }
  return null;
}

/** 块内 `--name: value;` 声明表（先剥注释，否则被注释掉的旧值会冒充真值） */
function decls(src) {
  const clean = String(src || '').replace(/\/\*[\s\S]*?\*\//g, '') + ';';   // 压缩产物最后一条没有分号
  const out = {};
  for (const m of clean.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

/** 值归一：小写、去空白、`.05` → `0.05`（两边写法不同但同值，不该算差异） */
const norm = (v) => String(v).toLowerCase().replace(/\s+/g, '')
  .replace(/\d*\.\d+/g, (n) => String(Number(n)));   // .05 与 0.05、0.10 与 0.1 同值

/** 所有 @media 块在原文里的区间（判断「某条规则是不是只在响应式里覆盖」用） */
function mediaRanges(src) {
  const ranges = [];
  for (const m of src.matchAll(/@media[^{]*/g)) {
    const open = src.indexOf('{', m.index);
    let depth = 0;
    for (let j = open; j < src.length; j++) {
      if (src[j] === '{') depth += 1;
      else if (src[j] === '}') {
        depth -= 1;
        if (depth === 0) { ranges.push([m.index, j]); break; }
      }
    }
  }
  return ranges;
}

// ---------- A 版旧名 → B 版新名 ----------
// P5c 之后 A 版 :root 已经删了，这张表不再是「逐值对照」，而是**黑名单**：
// theme.css 里出现左边任何一个名字，说明它在借 A 版的壳，删旧名那天就会失效。
const PAIRS = [
  ['--bg', '--color-bg'],
  ['--surface', '--color-surface'],
  ['--surface-2', '--color-surface-2'],
  ['--line', '--color-line'],
  ['--line-strong', '--color-line-strong'],
  ['--ink', '--color-ink'],
  ['--ink-2', '--color-ink-2'],
  ['--ink-3', '--color-ink-3'],
  ['--accent', '--color-brand'],
  ['--on-accent', '--color-on-brand'],
  ['--accent-from', '--color-brand-from'],
  ['--accent-to', '--color-brand-to'],
  ['--accent-soft', '--color-brand-soft'],
  ['--accent-weak', '--color-brand-soft'],
  ['--ok', '--color-ok'],
  ['--danger', '--color-danger'],
  ['--on-danger', '--color-on-danger'],
  ['--sidebar', '--color-sidebar'],
  ['--logo-bg', '--color-logo-bg'],
  ['--warn', '--color-warn'],
  ['--ink-inv', '--color-ink-inv'],
  ['--bg-deep', '--color-bg-deep'],
  ['--sub', '--color-ink-2'],
  ['--tx', '--color-ink'],
  ['--tx2', '--color-ink-3'],
  ['--bg2', '--color-surface-2'],
  ['--card-shadow', '--shadow-card'],
  ['--card-shadow-hover', '--shadow-card-hover'],
  ['--player-shadow', '--shadow-player'],
  ['--r-btn', '--radius-btn'],
  ['--r-card', '--radius-card'],
  ['--r-player', '--radius-player'],
  ['--r-pill', '--radius-pill'],
  ['--fs-micro', '--text-micro'],
  ['--fs-meta', '--text-meta'],
  ['--fs-page', '--text-page'],
  ['--fs-body', '--text-body'],
  ['--fs-now', '--text-now'],
  ['--fs-brand', '--text-brand'],
];

// 深色块只该覆盖颜色。圆角 / 字号 / 间距 / 层级 / 时长与主题无关，出现在深色块里
// 意味着有人把「主题变量」和「设计常量」混了。
const COLOR_PREFIX = /^--(color|shadow)-/;

const A_CSS = read('web/styles.css');
const B_SRC = read('web-next/src/theme/theme.css');
const B_LIGHT = decls(blockAt(B_SRC, '@theme'));
const B_DARK = decls(blockAt(B_SRC, "html[data-theme='dark']"));

test('主题层：index.html 的引用顺序与唯一性', () => {
  const html = read('web/index.html');
  const links = [...html.matchAll(/<link[^>]+href="([^"]+)"[^>]*>/g)].map((m) => m[1]);
  const iTheme = links.indexOf('./vendor/b-theme.css');
  const iStyles = links.indexOf('./styles.css');
  assert.notStrictEqual(iTheme, -1, 'index.html 没引 ./vendor/b-theme.css');
  assert.notStrictEqual(iStyles, -1, 'index.html 没引 ./styles.css');
  assert.ok(iTheme < iStyles, 'b-theme.css 必须排在 styles.css 之前：两者都是无层样式，后者覆盖前者；'
    + '窄屏媒体查询（.top-search-wrap 改回整行铺满）还在 styles.css 里，主题层排后面会把它盖掉');
  assert.strictEqual(links.filter((h) => h === './vendor/b-theme.css').length, 1, 'b-theme.css 被引了多次');
});

test('主题层：浅色词表齐全（色板只有这一处真相）', () => {
  const missing = [];
  for (const [, b] of PAIRS) if (!(b in B_LIGHT)) missing.push(b);
  assert.deepStrictEqual([...new Set(missing)], [],
    'theme.css 的 @theme 缺这些 token（A 版 :root 已经删了，缺了就真的没值）：' + [...new Set(missing)].join(', '));
});

test('主题层：深色块只换颜色，不混设计常量', () => {
  const strays = Object.keys(B_DARK).filter((k) => !COLOR_PREFIX.test(k));
  assert.deepStrictEqual(strays, [],
    '深色块里出现了非颜色 token：' + strays.join(', ')
    + '。圆角/字号/间距/层级/时长与主题无关，写进深色块等于有两份值');
  // 反向：深色必须覆盖那些「深色下确实换值」的颜色（少了就意味着深色沿用浅色值）
  const mustDark = ['--color-bg', '--color-surface', '--color-ink', '--color-brand', '--color-brand-soft',
    '--color-ok', '--color-sidebar', '--color-danger', '--color-on-danger'];
  const lost = mustDark.filter((k) => !(k in B_DARK));
  assert.deepStrictEqual(lost, [], '深色块缺这些必须换值的 token：' + lost.join(', '));
});

test('主题层：--color-danger 浅色必须有真值（A 版那行是自引用，等于没值）', () => {
  // A 版 `--danger: var(--danger)` 是 CSS 变量环 → 无效值，浅色下所有 var(--danger)
  // 全部静默失效：进度条不红、录制角标不红、报错文字不红、删除确认不红。
  // P5b 为了「等价」照抄了这个没值；P5c 修掉。这里防它被改回去。
  assert.ok('--color-danger' in B_LIGHT, '浅色必须给 --color-danger 真值');
  assert.ok('--color-danger' in B_DARK, '深色必须给 --color-danger 值');
  assert.notStrictEqual(norm(B_LIGHT['--color-danger']), norm(B_DARK['--color-danger']),
    '深浅两色的 danger 不该同值：白底要更暗才够对比度，暗底要更亮才够');
  // 配白字作底时的对比度（WCAG 相对亮度比）：低于 4.5 就是「红底白字看不清」
  const lum = (hex) => {
    const m = /^#([0-9a-f]{6})$/i.exec(norm(hex));
    if (!m) return null;
    const ch = [0, 2, 4].map((i) => {
      const c = parseInt(m[1].substr(i, 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  };
  const L = lum(B_LIGHT['--color-danger']);
  assert.ok(L !== null, '--color-danger 应是 #rrggbb 形式，实际是 ' + B_LIGHT['--color-danger']);
  const ratioWhite = 1.05 / (L + 0.05);
  assert.ok(ratioWhite >= 4.5, `浅色 danger 配白字只有 ${ratioWhite.toFixed(2)}:1，低于 AA 4.5`);
});

test('主题层：theme.css 只认自己的 token，不借 A 版旧名', () => {
  // B 版页面同时加载 styles.css 和 b-theme.css。以前 A 版的 :root 还在，
  // `var(--accent, #4084ff)` 这种旧名写法**看起来完全正常**（--accent 有值，fallback 不生效），
  // P5c 删掉 A 版 :root 之后才回落到写死的蓝色。P5b 搬抽屉时正是这么留了 14 处。
  const LEGACY = new Map(PAIRS);
  const clean = B_SRC.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));   // 剥注释但保行号
  const strays = [];
  clean.split('\n').forEach((line, i) => {
    for (const m of line.matchAll(/var\((--[\w-]+)/g)) {
      if (!LEGACY.has(m[1])) continue;
      strays.push(`theme.css:${i + 1}  var(${m[1]}) → var(${LEGACY.get(m[1])})   ${line.trim().slice(0, 64)}`);
    }
  });
  assert.deepStrictEqual(strays, [],
    'theme.css 引用了 A 版 token 名（A 版 :root 已删，这些已无定义）：\n  ' + strays.join('\n  '));
});

test('A 版退场：styles.css 不再定义 token、不再出现各面外观的根词汇', () => {
  // 只看各面的**根词汇**（不是每个叶子类）：叶子类里有一堆通用状态名（.on / .show / .now），
  // 反推会把别的面误判成回流。根词汇能回来说明「这一面又在 A 版长出来了」，那才是要拦的。
  const ROOTS = [
    // P5a 顶栏
    'brand-mark', 'brand-name', 'top-search-wrap', 'top-search', 'screen-btn', 'rec-badge',
    // P5b 侧栏
    'rail', 'rail-title', 'rail-foot', 'sources', 'groups', 'gitem', 'chans', 'chan', 'fav',
    'upd-status', 'foot-row', 'foot-btns', 'count', 'brand-logo',
    // P5b 控制条 + 信息条
    'nowbar', 'controls', 'src-switch', 'ss-btn', 'ctl', 'volwrap', 'playbar', 'pb-flex',
    // P5b 抽屉
    'scrim', 'settings', 'settings-scrim', 'settings-head', 'settings-body', 'settings-section',
    'section-label', 'row-label', 'kbd-help', 'src-list', 'src-item', 'seg', 'switch',
    'epg-grid-panel', 'eg-scroll', 'eg-grid', 'eg-row', 'eg-chan', 'eg-block', 'eg-ops', 'ec-btn',
    'epg-tag', 'epg-day-label', 'ai-msgs', 'ai-msg', 'ai-quick', 'ai-presets', 'ai-test-status',
    'rec-quick', 'rec-list', 'rec-item', 'rec-act', 'rec-rule-add', 'rule-epg',
    'book-gantt', 'book-block', 'book-pop', 'book-track',
    'watch-sec', 'watch-row', 'watch-code', 'watch-members', 'watch-chat', 'watch-routes',
    'watch-mode-card', 'watch-test-row', 'watch-meter', 'tag-g', 'tag-o',
    // P5c 壳层浮层（访问门 / 通话条 / 节目单面板 / 一起看浮层）
    'iconbtn', 'overlay', 'ov-ico', 'ov-title', 'ov-sub', 'ov-link', 'play-state',
    'screen-chip', 'watch-share-tag', 'auth-card', 'auth-logo', 'auth-title', 'auth-sub', 'auth-err',
    'toast', 'epg-head', 'epg-sub', 'epg-empty', 'epg-days', 'epg-tl', 'epg-tl-track',
    'epg-tl-scale', 'epg-tl-row', 'tl-time', 'tl-title', 'tl-bar', 'tl-nowline', 'tl-ops',
    'tl-ic', 'watch-tile', 'watch-tile-label', 'watch-focus', 'watch-focus-bar', 'watch-focus-cb',
    'watch-focus-x', 'watch-undo', 'wb-btn', 'wb-members', 'wb-duck', 'watch-film-fs',
  ];
  const cleanA = A_CSS.replace(/\/\*[\s\S]*?\*\//g, '');
  const media = mediaRanges(cleanA);
  const inMedia = (i) => media.some(([s, e]) => i >= s && i <= e);
  // 留在 A 版的「状态覆盖」：这些不是外观，是「什么情况下显示 / 多大」——
  // 它们只在某个 body 状态或父容器下生效，改了外观也轮不到它们管。逐条给理由，不许空放。
  const ALLOW_CTX = {
    iconbtn: /body\.touch\s*$/,                 // 触屏把 32px 热区放大到 40px（Apple HIG）
    overlay: /\.screen\s*$/,                    // `.screen video, .screen .overlay { inset: 0 }`：画面契约
    'screen-chip': /body\.fs-mode\s*$/,         // 全屏时才显示频道角标
    'watch-tile': /body\.fs-mode\s+#watchFloat\s*$/,   // 全屏时 PiP 小窗改 200px
    'watch-focus': /body\.fs-mode\s*$/,         // 全屏时共享大窗铺满（去 border/贴边）
  };
  const strays = [];
  for (const name of ROOTS) {
    for (const m of cleanA.matchAll(new RegExp('\\.' + name + '(?![-\\w])', 'g'))) {
      if (inMedia(m.index)) continue;
      const before = cleanA.slice(Math.max(0, m.index - 48), m.index);
      if (ALLOW_CTX[name] && ALLOW_CTX[name].test(before)) continue;
      const ctx = cleanA.slice(Math.max(0, m.index - 34), m.index + 46).replace(/\s+/g, ' ');
      strays.push(`.${name} ← …${ctx}…`);
    }
  }
  assert.deepStrictEqual([...new Set(strays)], [],
    '这些面的样式已经归主题层（web-next/src/theme/theme.css），styles.css 里却又定义了：\n  '
    + [...new Set(strays)].join('\n  '));
});

test('A 版退场：styles.css 里不许再有 token 定义，且行数设上限', () => {
  const cleanA = A_CSS.replace(/\/\*[\s\S]*?\*\//g, '');
  const declared = [...cleanA.matchAll(/(?:^|[;{\s])(--[\w-]+)\s*:/g)].map((m) => m[1]);
  assert.deepStrictEqual([...new Set(declared)], [],
    'styles.css 里出现了 token 定义：' + [...new Set(declared)].join(', ')
    + '。色板与设计常量只在 web-next/src/theme/theme.css 维护（否则又是两处真相）');
  // ratchet：P5c 搬完后 264 行。留一点余量给注释，但外观规则回流会立刻撞线。
  const n = A_CSS.split('\n').length;
  assert.ok(n <= 300, `styles.css 已经 ${n} 行，超过 300 行说明外观规则正在回流（外观归主题层）`);
});

test('产物新鲜：web/vendor/b-theme.css 与 theme.css 同步', () => {
  const built = read('web/vendor/b-theme.css');

  // 颜色归一成 #rrggbb(aa)：压缩器会把 #ffffff 压成 #fff、把 rgba(255,255,255,.09)
  // 压成 #ffffff17，两边写法不同但同值——不归一就会把压缩器的自由当成回归。
  const hex2 = (n) => Math.round(n).toString(16).padStart(2, '0');
  const color = (v) => {
    const s = norm(v);
    let m = /^#([0-9a-f]{3})$/.exec(s);
    if (m) return '#' + m[1].split('').map((c) => c + c).join('');
    m = /^#([0-9a-f]{4})$/.exec(s);
    if (m) return '#' + m[1].split('').map((c) => c + c).join('');
    if (/^#[0-9a-f]{6}$/.test(s) || /^#[0-9a-f]{8}$/.test(s)) return s;   // 已经是标准写法
    m = /^rgba?\(([\d.]+),([\d.]+),([\d.]+)(?:,([\d.]+))?\)$/.exec(s);
    if (m) {
      const a = m[4] === undefined ? 1 : Number(m[4]);
      const base = '#' + hex2(+m[1]) + hex2(+m[2]) + hex2(+m[3]);
      return a >= 1 ? base : base + hex2(a * 255);
    }
    return null;                       // 非颜色（px / 多层 shadow）
  };

  // Tailwind v4 会把没被引用的 @theme token 摇掉（--text-now / --text-brand 当前就没人用），
  // 那是正常的，不算产物过期。判据：只有**被 var() 引用过**的 token 必须在产物里。
  const referenced = new Set([...B_SRC.matchAll(/var\((--[\w-]+)\)/g)].map((m) => m[1]));

  const bad = [];
  const checks = [
    ['浅色', B_LIGHT, decls(blockFromBrace(built, built.indexOf('{', built.indexOf(':root,:host'))))],
    ['深色', B_DARK, decls(blockFromBrace(built, built.indexOf('{', built.indexOf('[data-theme=dark]'))))],
  ];
  for (const [label, src, got] of checks) {
    for (const [name, value] of Object.entries(src)) {
      if (!(name in got)) {
        if (referenced.has(name)) bad.push(`${label} ${name}: 被 var() 引用了，产物里却没有（产物过期？）`);
        continue;
      }
      const want = color(value);
      if (!want) continue;             // shadow 一类：压缩写法不可比，只验存在（上面已验）
      const have = color(got[name]);
      if (have !== want) bad.push(`${label} ${name}: 源码 ${want} → 产物 ${got[name]}`);
    }
  }
  assert.deepStrictEqual(bad, [], '产物和源码不同步，跑 `cd web-next && npm run build:theme`：\n  ' + bad.join('\n  '));
});

test('产物没有引 preflight（通用选择器上的 reset）', () => {
  const built = read('web/vendor/b-theme.css');
  // 判据要精确：`.rec-rule-add > *` 这类组件规则里出现 box-sizing 是正常的（A 版本来就有），
  // preflight 的特征是「selector 只有通配符/伪元素」的 reset 块。
  const offenders = [];
  for (const m of built.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    if (!/box-sizing\s*:\s*border-box/.test(m[2])) continue;
    const parts = m[1].trim().split(',').map((s) => s.trim());
    const universal = parts.every((p) => /^(::?before|::?after|::?backdrop|\*)$/.test(p));
    if (universal) offenders.push(m[1].trim());
  }
  assert.deepStrictEqual(offenders, [],
    'b-theme.css 里出现了通配符 reset：' + offenders.join(' / ') + '。web/styles.css 已有自家 reset'
    + '（* { margin:0; padding:0 }），两份 reset 互覆盖的症状是「某个面突然塌了」');
});
