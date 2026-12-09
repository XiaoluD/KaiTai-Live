// 顶栏计算样式的**真机**（WKWebView）复核：证明 `b-theme.css` 在 App 里也真的生效。
//
// 为什么 Chrome 那份不够：`web/` 在 App 里跑的是 WKWebView，不是 Chrome。两边对
// `@layer` / `@property` / flex 子项 blockify 这些细节的处理不一样，token 能不能解析出来
// 只能实测。而看不清界面的人（CI、我这双眼睛之外）只有计算样式可依赖。
//
// 原理：App 有现成的调试通道 `IPTV_BRIDGE_TEST` + `IPTV_EVAL`——启动后 2.5s 在 webview 内跑
// 一段 JS，把返回值 NSLog 出来再退出。于是能直接读到真实 WKWebView 的 getComputedStyle。
// ⚠️ 必须等 320ms 再读数：`.screen-btn` 上有 `transition: all 120ms`，切主题那一瞬间读到的
// 还是**过渡起点**的值（踩过：深色下三个按钮报成白色，看着像主题没生效）。
//
// 用法: node tools/smoke/topbar-style-app.js [--app <App 路径>]
// 依赖: 已构建的 App（`APP_VERSION=9.9.9 ./mac-app/build.sh`），且 `b-theme.css` 与 fixture 同源。
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { STRICT, LOOSE } = require('./topbar-props.js');

const ROOT = path.join(__dirname, '..', '..');
const FIXTURE = path.join(ROOT, 'tools', 'test', 'fixtures', 'topbar-style.json');
const appIdx = process.argv.indexOf('--app');
const APP = appIdx >= 0
  ? process.argv[appIdx + 1]
  : path.join(ROOT, 'mac-app', 'build', '开台直播.app');
const BIN = path.join(APP, 'Contents', 'MacOS', 'KaiTai');

// 只比「主题驱动」的属性。布局/排版属性跨引擎本来就不可比，留给同引擎的 topbar-style.js。
const PROPS = ['color', 'backgroundColor', 'borderTopColor', 'borderRadius', 'boxShadow',
  'opacity', 'fontSize', 'fontWeight', 'letterSpacing', 'display'];

// 已知的引擎 / UA 差异。每条都要写理由——排除项是可以的，说不清理由的差异不行。
const EXCLUDE = [
  [/^railToggle:/, 'display:none 的按钮没有显式字号，取的是各引擎 UA 默认（Chrome 13.3333px / WebKit 11px）'],
  [/^stageTop:display$/, 'App 内有原生桥，工具区显示；无头 Chrome 无桥，工具区隐藏（既有行为，P4 基线同样如此）'],
  [/:display$/, 'flex 容器的子项会被 blockify：Chrome 报 inline-flex，WebKit 报 flex，同一条 CSS'],
  [/^(svg|path|circle|rect|line)\.:font/, '内联 SVG 图标不渲染文字，字号只反映继承链上的 UA 默认值'],
];

// ---------- 从 theme.css 取「被引用的颜色 token」清单（P5b 起） ----------
// 为什么要自动取而不是手写一份：加 token 时没人会记得回来改这个脚本，而漏掉的恰好是
// 新加的那个——真机解析不出来的症状是「App 里某一面色不对」，Chrome 侧看不出来。
const THEME_SRC = fs.readFileSync(path.join(ROOT, 'web-next', 'src', 'theme', 'theme.css'), 'utf8');

function blockAt(src, marker) {
  const i = src.indexOf(marker);
  if (i < 0) return '';
  const open = src.indexOf('{', i);
  let depth = 0;
  for (let j = open; j < src.length; j++) {
    if (src[j] === '{') depth += 1;
    else if (src[j] === '}' && --depth === 0) return src.slice(open + 1, j);
  }
  return '';
}

function decls(src) {
  const clean = src.replace(/\/\*[\s\S]*?\*\//g, '') + ';';
  const out = {};
  for (const m of clean.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

const REFERENCED = new Set([...THEME_SRC.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]));
const THEME_LIGHT = decls(blockAt(THEME_SRC, '@theme'));
const THEME_DARK = decls(blockAt(THEME_SRC, "html[data-theme='dark']"));
const isColorVal = (v) => /^(#[0-9a-f]{3,8}|rgba?\()/i.test(String(v || '').trim());
const TOKEN_COLORS = [...new Set([...Object.keys(THEME_LIGHT), ...Object.keys(THEME_DARK)])]
  .filter((k) => REFERENCED.has(k) && isColorVal(THEME_LIGHT[k] || THEME_DARK[k]))
  .sort();

const evalJS = `const wait = (ms) => new Promise(r => setTimeout(r, ms));
  const prev = document.documentElement.dataset.theme || 'light';
  /* 采样前先把过渡关掉（P6 修）。
   *
   * 为什么：「.screen-btn」 有 transition: all .12s，「.iconbtn」 有 .15s。切主题那一刻
   * getComputedStyle 读到的是**过渡起点**——等 320ms 本来能躲过去，但前提是 App 在前台：
   * 实测 WebView 处于 visibilityState=hidden 时（App 刚启动、没抢到焦点），WebKit 根本
   * **不推进 CSS 过渡**，等 1.2 秒也还是旧值。症状是深色下三个按钮 + gridBtn（连它里面的
   * svg/path/circle 继承色）报成浅色值，看着像「主题没生效」。
   *
   * 判据应该是「层叠算出来的终值」，不是「过渡到一半的值」。所以这里注入一段
   * transition:none，读完再撤——终值与过渡无关，读数也就不再受窗口可见性影响。
   * transition/animation 本身不在 PROPS 里，不会污染比对。 */
  const nt = document.createElement('style');
  nt.id = '__no-transition';
  nt.textContent = '*,*::before,*::after{transition:none!important;animation-duration:0s!important}';
  document.head.appendChild(nt);
  const grab = () => {
    const root = document.getElementById('topbar');
    if (!root) return null;
    return [root, ...root.querySelectorAll('*')].map(el => {
      const cs = getComputedStyle(el);
      const first = (el.getAttribute('class') || '').trim().split(/\\s+/)[0] || '';
      return [el.id || el.tagName.toLowerCase() + '.' + first].concat(${JSON.stringify(PROPS)}.map(p => cs[p]));
    });
  };
  const tok = () => {
    const cs = getComputedStyle(document.documentElement);
    return cs.getPropertyValue('--color-surface').trim() + ' / ' + cs.getPropertyValue('--color-ink').trim();
  };
  // P5b 起：把「被 var() 引用的颜色 token」全读一遍。真机只读两个 token 的话，
  // 侧栏 / 抽屉新加的那十几个 token 在 WKWebView 里解析不出来也没人知道
  const toks = () => {
    const cs = getComputedStyle(document.documentElement);
    const out = {};
    for (const name of ${JSON.stringify(TOKEN_COLORS)}) out[name] = cs.getPropertyValue(name).trim();
    return out;
  };
  document.documentElement.dataset.theme = 'light'; await wait(320);
  const light = grab(), tokLight = tok(), tokMapLight = toks();
  document.documentElement.dataset.theme = 'dark'; await wait(320);
  const dark = grab(), tokDark = tok(), tokMapDark = toks();
  document.documentElement.dataset.theme = prev;
  nt.remove();
  return { light, dark, tokLight, tokDark, tokMapLight, tokMapDark,
    sheets: [...document.styleSheets].map(s => (s.href || '').split('/').pop()).filter(Boolean).join(',') };`;

// 真机读到的颜色写法与 Chrome 略有出入（空格、rgba 的 alpha 省略），归一后再比。
const norm = (v) => String(v).replace(/\s+/g, ' ').trim()
  .replace(/rgba?\(([^)]+)\)/g, (m, inner) => {
    const p = inner.split(',').map((s) => s.trim());
    return 'rgb(' + p.slice(0, 3).join(',') + (p[3] && p[3] !== '1' ? ',' + p[3] : '') + ')';
  });

(async () => {
  if (!fs.existsSync(BIN)) {
    console.error('找不到 App 可执行文件：' + BIN + '\n先跑 APP_VERSION=9.9.9 ./mac-app/build.sh');
    process.exit(2);
  }
  const fixture = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  // 基线的属性表是「同一套口径」的来源：老基线没存这张表就退回共享定义
  const cols = fixture.__props || [...STRICT, ...LOOSE];
  const missing = PROPS.filter((p) => !cols.includes(p));
  if (missing.length) {
    console.error('基线缺这些属性列：' + missing.join(', ') + '，先重采基线');
    process.exit(2);
  }

  const child = spawn(BIN, [], {
    env: { ...process.env, IPTV_BRIDGE_TEST: '1', IPTV_EVAL: evalJS },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const killer = setTimeout(() => { try { child.kill(); } catch (e) { /* 已退出 */ } }, 25000);

  const code = await new Promise((resolve) => child.on('exit', resolve));
  clearTimeout(killer);

  const mark = out.indexOf('桥自检结果:');
  if (mark < 0) {
    console.error('App 没有回传结果（exit=' + code + '）。日志尾部：\n' + out.slice(-1200));
    process.exit(1);
  }
  let dev;
  try {
    dev = JSON.parse(out.slice(mark + '桥自检结果:'.length).split('\n')[0]);
  } catch (e) {
    console.error('回传的不是 JSON：' + e.message);
    process.exit(1);
  }

  let fail = 0;
  const ok = (cond, label, extra) => {
    console.log((cond ? 'OK  ' : 'FAIL') + ' ' + label + (extra !== undefined ? ' → ' + extra : ''));
    if (!cond) fail = 1;
  };

  ok(dev.sheets === 'b-theme.css', '样式表只有一份', dev.sheets);
  ok(dev.tokLight === '#fff / #1d1d1f', '浅色 token 在 WKWebView 里解析成期望值', dev.tokLight);
  ok(dev.tokDark === '#171b22 / #e9ecf0', '深色 token 在 WKWebView 里解析成期望值', dev.tokDark);

  // 颜色归一成 #rrggbb(aa)：压缩器会把 #ffffff 压成 #fff、rgba(255,255,255,.09) 压成 #ffffff17，
  // 真机读到的是**产物**里的写法，与 theme.css 源码不同但同值。
  const hex2 = (n) => Math.round(n).toString(16).padStart(2, '0');
  const colorKey = (v) => {
    const s = String(v).toLowerCase().replace(/\s+/g, '');
    let m = /^#([0-9a-f]{3})$/.exec(s);
    if (m) return '#' + m[1].split('').map((c) => c + c).join('');
    if (/^#([0-9a-f]{6}|[0-9a-f]{8})$/.test(s)) return s;
    m = /^rgba?\(([\d.]+),([\d.]+),([\d.]+)(?:,([\d.]+))?\)$/.exec(s);
    if (m) {
      const a = m[4] === undefined ? 1 : Number(m[4]);
      const base = '#' + hex2(+m[1]) + hex2(+m[2]) + hex2(+m[3]);
      return a >= 1 ? base : base + hex2(a * 255);
    }
    return s;
  };
  const badTok = [];
  const checkToks = (label, srcMap, gotMap) => {
    for (const name of TOKEN_COLORS) {
      if (!(name in srcMap)) continue;      // 浅色下没定义的不算漏（--color-danger 是故意的）
      const got = (gotMap || {})[name];
      const want = colorKey(srcMap[name]);
      if (!got) badTok.push(`${label} ${name}: WKWebView 读不到值`);
      else if (colorKey(got) !== want) badTok.push(`${label} ${name}: 源码 ${want} → 真机 ${got}`);
    }
  };
  checkToks('浅色', THEME_LIGHT, dev.tokMapLight);
  checkToks('深色', { ...THEME_LIGHT, ...THEME_DARK }, dev.tokMapDark);
  ok(badTok.length === 0, `颜色 token 在 WKWebView 里逐值正确（${TOKEN_COLORS.length} 个）`,
    badTok.length ? badTok.join('; ') : '0 处差异');
  // A 版浅色里 `--danger: var(--danger)` 是自引用（变量环 → 无效值），P5b 曾照抄成「浅色不定义」。
  // P5c 修掉：浅色必须有值，且与深色不同（白底要更暗、暗底要更亮）。
  const dLight = (dev.tokMapLight || {})['--color-danger'];
  const dDark = (dev.tokMapDark || {})['--color-danger'];
  ok(!!dLight && !!dDark && colorKey(dLight) !== colorKey(dDark),
    '浅色 / 深色 danger 都有值且不同（A 版自引用已修）', `${dLight || '(空)'} / ${dDark || '(空)'}`);

  let same = 0, diffs = 0, skipped = 0;
  for (const theme of ['light', 'dark']) {
    const a = fixture[theme] || [], b = dev[theme];
    if (!b) { ok(false, theme + '：没采到'); continue; }
    if (a.length !== b.length) { console.log(`  ${theme} 元素数 ${a.length} vs ${b.length}`); diffs += 1; }
    const bare = (k) => k.replace(/^#\d+:/, '');
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      if (bare(a[i][0]) !== b[i][0]) { console.log(`  ${theme} ${i} 元素身份 ${bare(a[i][0])} vs ${b[i][0]}`); diffs += 1; continue; }
      const key = b[i][0];
      for (const p of PROPS) {
        if (EXCLUDE.some(([re]) => re.test(key + ':' + p))) { skipped += 1; continue; }
        // fixture 的行结构：[key, x, y, w, h, ...strict, ...loose]
        const ci = cols.indexOf(p);
        const cv = norm(a[i][5 + ci]);
        const dv = norm(b[i][1 + PROPS.indexOf(p)]);
        if (cv === dv) same += 1;
        else { console.log(`  ${theme} ${key}.${p}: Chrome ${JSON.stringify(cv)} ≠ WKWebView ${JSON.stringify(dv)}`); diffs += 1; }
      }
    }
  }
  ok(diffs === 0, `真机与 Chrome 基线逐项一致（同值 ${same} / 排除 ${skipped}）`,
    diffs === 0 ? '0 处差异' : diffs + ' 处差异');
  console.log('\nTOPBAR-STYLE-APP: ' + (fail ? 'FAIL' : 'OK'));
  process.exit(fail ? 1 : 0);
})();
