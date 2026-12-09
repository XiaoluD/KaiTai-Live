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
const norm = (v) => String(v).toLowerCase().replace(/\s+/g, '').replace(/(^|[^\d.])\.(\d)/g, '$10.$2');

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
  ['--card-shadow', '--shadow-card'],
  ['--r-btn', '--radius-btn'],
  ['--r-card', '--radius-card'],
  ['--r-pill', '--radius-pill'],
  ['--fs-micro', '--text-micro'],
  ['--fs-meta', '--text-meta'],
  ['--fs-page', '--text-page'],
  ['--fs-body', '--text-body'],
  ['--fs-now', '--text-now'],
  ['--fs-brand', '--text-brand'],
];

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
  // 目前 14 条（accent-from/to 是品牌渐变，两套主题同值；圆角/字号主题无关）。
  const covered = PAIRS.filter(([a]) => a in A_DARK);
  assert.ok(covered.length >= 14, `深色块匹配到的 token 只有 ${covered.length} 个，解析可能失效`);
  for (const [a, b] of covered) {
    assert.ok(b in B_DARK, `theme.css 的深色块缺 ${b}`);
    assert.strictEqual(norm(B_DARK[b]), norm(A_DARK[a]), `${b} 深色 (${B_DARK[b]}) ≠ A 版 ${a} (${A_DARK[a]})`);
  }
  // 反向：B 版深色块不许有 A 版没有的 token（那是「悄悄新增了一个只有 B 版认的值」）
  const known = new Set(covered.map(([, b]) => b));
  const extra = Object.keys(B_DARK).filter((k) => !known.has(k));
  assert.deepStrictEqual(extra, [], 'theme.css 深色块里有 A 版不存在的 token：' + extra.join(', '));
});

test('A 版退场：styles.css 不再定义顶栏外观（只允许响应式覆盖）', () => {
  const clean = A_CSS.replace(/\/\*[\s\S]*?\*\//g, '');
  const media = mediaRanges(clean);
  const inMedia = (i) => media.some(([s, e]) => i >= s && i <= e);
  // 这些类的「外观」已归主题层。它们还能出现在 styles.css，但只能待在 @media 里做布局覆盖。
  const moved = /\.(brand-mark|brand-name|top-search|top-search-ico|top-search-wrap|screen-btn|rec-badge)\s*(?=[{,:])/g;
  const strays = [];
  for (const m of clean.matchAll(moved)) {
    if (!inMedia(m.index)) strays.push(clean.slice(Math.max(0, m.index - 40), m.index + 30).replace(/\s+/g, ' '));
  }
  assert.deepStrictEqual(strays, [], '这些顶栏类的样式又回到 A 版了（已搬进 web-next/src/theme/theme.css）：\n  ' + strays.join('\n  '));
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

test('产物不含 preflight 的 box-sizing 重置', () => {
  const built = read('web/vendor/b-theme.css');
  assert.ok(!/box-sizing\s*:\s*border-box/.test(built),
    'b-theme.css 里出现了 box-sizing:border-box —— preflight 被带进来了。'
    + 'web/styles.css 已有自家 reset（* { margin:0; padding:0 }），两份 reset 互覆盖的症状是「某个面突然塌了」');
});
