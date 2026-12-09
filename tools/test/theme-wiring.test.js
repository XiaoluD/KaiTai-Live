// B 版主题层（P5）的接线与等价性闸门。
//
// 背景：web/vendor/b-theme.css 是 web-next/src/theme/theme.css 的**构建产物**（和 b-*.js 同待遇），
// 它和 A 版 web/styles.css 同时被 index.html 引用。两份 CSS 一旦对不上，症状是
// 「某个面颜色/字号突然变了」——而且只在其中一个主题下变，肉眼极难归因。
// 所以把「两套词汇表逐值相同」这种事做成断言，而不是靠人记。
//
// 这里守五件事：
//   1. 引用顺序：b-theme.css 必须在 styles.css **之前**（都是无层样式，后者覆盖前者）
//   2. 词汇表等价：--color-*/--radius-*/--text-*/--shadow-* 与 A 版 --bg/--r-*/--fs-*/--card-shadow
//      浅色 + 深色两套逐值相同（先等价搬迁，换皮是后面的事）
//   3. A 版退场：styles.css 不许再把顶栏外观写回去（只允许 @media 里的布局覆盖）
//   4. 产物新鲜：改过 theme.css 但忘了 `npm run build:theme` 要红
//   5. 无 preflight：产物里不许出现 box-sizing 重置（两份 reset 会互相覆盖）
//   6. 不借旧名：theme.css 只用 B 版 token，不许写 var(--accent, #4084ff) 这种靠 A 版 :root 兜底的引用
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
  const clean = src.replace(/\/\*[\s\S]*?\*\//g, '') + ';';   // 压缩产物最后一条没有分号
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

// ---------- A 版 token ↔ B 版 token ----------
// 只列**已经搬迁**的；A 版独有的（--danger / --on-danger / --card-shadow-hover /
// --player-shadow / --sp-* / --z-* / --dur-*）等对应面搬过去时再加，不在 P5a 范围。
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
  ['--ok', '--color-ok'],
  ['--sidebar', '--color-sidebar'],
  ['--logo-bg', '--color-logo-bg'],
  ['--warn', '--color-warn'],
  ['--ink-inv', '--color-ink-inv'],
  ['--bg-deep', '--color-bg-deep'],
  ['--on-danger', '--color-on-danger'],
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

// 故意不一一对应的：A 版浅色里 `--danger: var(--danger)` 是自引用（CSS 变量环 → 无效值），
// 复刻这个语义才叫等价——所以 B 版**浅色也不定义** --color-danger，只在深色给值。
// 修掉它属于「换皮」范畴，留给 P5c。
const ONLY_IN_DARK = [['--danger', '--color-danger']];

const A_CSS = read('web/styles.css');
const B_SRC = read('web-next/src/theme/theme.css');
const A_LIGHT = decls(blockAt(A_CSS, ":root,\nhtml[data-theme='light']"));
const A_DARK = decls(blockAt(A_CSS, "html[data-theme='dark']"));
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

test('主题层：浅色 token 与 A 版逐值相同', () => {
  for (const [a, b] of PAIRS) {
    assert.ok(a in A_LIGHT, `styles.css 的 :root 里没有 ${a}`);
    assert.ok(b in B_LIGHT, `theme.css 的 @theme 里没有 ${b}`);
    assert.strictEqual(norm(B_LIGHT[b]), norm(A_LIGHT[a]), `${b} (${B_LIGHT[b]}) ≠ A 版 ${a} (${A_LIGHT[a]})`);
  }
});

test('主题层：深色 token 与 A 版逐值相同', () => {
  // 深色只覆盖「需要换值」的 token，A 版深色块里没重新定义的沿用浅色值。
  // 圆角 / 字号 / 间距 / 层级 / 时长与主题无关，不该出现在深色块里。
  const covered = [...PAIRS, ...ONLY_IN_DARK].filter(([a]) => a in A_DARK);
  assert.ok(covered.length >= 18, `深色块匹配到的 token 只有 ${covered.length} 个，解析可能失效`);
  for (const [a, b] of covered) {
    assert.ok(b in B_DARK, `theme.css 的深色块缺 ${b}`);
    assert.strictEqual(norm(B_DARK[b]), norm(A_DARK[a]), `${b} 深色 (${B_DARK[b]}) ≠ A 版 ${a} (${A_DARK[a]})`);
  }
  // 反向：B 版深色块不许有 A 版没有的 token（那是「悄悄新增了一个只有 B 版认的值」）
  const known = new Set(covered.map(([, b]) => b));
  const extra = Object.keys(B_DARK).filter((k) => !known.has(k));
  assert.deepStrictEqual(extra, [], 'theme.css 深色块里有 A 版不存在的 token：' + extra.join(', '));
});

test('主题层：--color-danger 只在深色定义（复刻 A 版的无效值语义）', () => {
  assert.ok(!('--color-danger' in B_LIGHT),
    '浅色不该定义 --color-danger：A 版那里是自引用 var(--danger)，等于无效值；'
    + '补一个真值会改变浅色下的实心红（.src-del.armed / .eg-ic[data-act=rec] 等）。要修就单独做，别混在等价搬迁里');
  assert.ok('--color-danger' in B_DARK, '深色必须给 --color-danger 值，否则深色也跟着失效');
});

test('主题层：theme.css 只认自己的 token，不借 A 版 :root 兜底', () => {
  // 为什么必须有这条：B 版页面同时加载 styles.css 和 b-theme.css，A 版的 :root 还在，
  // 所以 `var(--accent, #4084ff)` 这种旧名写法**现在看起来完全正常**（--accent 有值，
  // fallback 不生效，视觉与 A 版一致，计算样式闸门也是绿的）。等 P5c 把 A 版 :root 删掉，
  // 同一行会静悄悄回落到写死的蓝色 fallback——症状是「抽屉建房后按钮从橙变蓝」，
  // 而且只在真机点进去才看得见。P5b 搬抽屉时正是这么留了 14 处。
  const LEGACY = new Map([...PAIRS, ...ONLY_IN_DARK]);
  const clean = B_SRC.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));   // 剥注释但保行号
  const strays = [];
  clean.split('\n').forEach((line, i) => {
    for (const m of line.matchAll(/var\((--[\w-]+)/g)) {
      if (!LEGACY.has(m[1])) continue;
      strays.push(`theme.css:${i + 1}  var(${m[1]}) → var(${LEGACY.get(m[1])})   ${line.trim().slice(0, 64)}`);
    }
  });
  assert.deepStrictEqual(strays, [],
    'theme.css 引用了 A 版 token 名（现在靠 styles.css 的 :root 兜底，P5c 一删就变色）：\n  ' + strays.join('\n  '));
});

test('A 版退场：已接管各面的根词汇不许在 styles.css 再定义（只允许响应式覆盖）', () => {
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
  ];
  const cleanA = A_CSS.replace(/\/\*[\s\S]*?\*\//g, '');
  const media = mediaRanges(cleanA);
  const inMedia = (i) => media.some(([s, e]) => i >= s && i <= e);
  // 允许留在 A 版的上下文：`.epg-tl .eg-block` 是画面下方那块 #epg 面板（默认 hidden，
  // 不属于三面中的任何一面，P5b 不碰它；它复用抽屉的 .eg-block 词汇）。
  const ALLOW_CTX = { 'eg-block': /\.epg-tl\s*$/ };
  const strays = [];
  for (const name of ROOTS) {
    for (const m of cleanA.matchAll(new RegExp('\\.' + name + '(?![-\\w])', 'g'))) {
      if (inMedia(m.index)) continue;
      if (ALLOW_CTX[name] && ALLOW_CTX[name].test(cleanA.slice(Math.max(0, m.index - 40), m.index))) continue;
      const ctx = cleanA.slice(Math.max(0, m.index - 34), m.index + 46).replace(/\s+/g, ' ');
      strays.push(`.${name} ← …${ctx}…`);
    }
  }
  assert.deepStrictEqual([...new Set(strays)], [],
    '这些面的样式已经归主题层（web-next/src/theme/theme.css），styles.css 里却又定义了：\n  '
    + [...new Set(strays)].join('\n  '));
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
