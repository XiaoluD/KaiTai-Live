// 文字对比度审计闸门（B 版 P6 起）。
//
// 治什么病：`ink-3` 这类"弱化文字"最容易在调色时掉到 2:1 还看不出来——因为它是**故意淡**的，
// 眼睛会觉得"就是这样"。而 WCAG 只看数字：正文 4.5:1、大字 3.0:1。
//
// 和 face-style.js 的分工：那个比"值搬得对不对"，这个比"值本身够不够看"。
// 换皮（改 token）之后必须跑它——否则"更好看"可能等于"更看不清"。
//
// 口径：
//   · 只看**可见文本节点**（rect 有面积、非 display:none、非 visibility:hidden、opacity 链为 1）
//   · 底色取"向上第一个非透明 background-color"；body 兜底
//   · 遇到 background-image（渐变 scrim / 台标图）→ **跳过并计数**：算不出来就说算不出来，
//     不许猜一个数糊过去
//   · 大字号 = ≥24px，或 ≥18.66px 且 font-weight ≥ 700（WCAG 定义），阈值降到 3.0
//
// 用法: node tools/smoke/contrast.js [--deep] [url]
//   --deep  连六个抽屉也打开扫一遍（慢一倍，发版前用）
const path = require('path');
const { chromium } = require('./pw-launch.js');

const argv = process.argv.slice(2);
const DEEP = argv.includes('--deep');
const urlArg = argv.find((a) => !a.startsWith('--'));
const BASE = urlArg || 'http://127.0.0.1:39107';
const VIEWPORT = { width: 1440, height: 900 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const DRAWERS = [
  ['settings', 'setSettingsOpen', '[true]'],
  ['rec', 'openRecDrawer', '[]'],
  ['book', 'openBookDrawer', '[]'],
  ['ai', 'openAiDrawer', '[]'],
  ['epggrid', 'openEpgGrid', '[]'],
  ['watch', 'openWatchDrawer', '[]'],
];

// 页面内执行：把每个可见文本节点的前景/底色/比值算出来。
// 用相对亮度公式（WCAG 2.x），不做 gamma 猜测。
const SCAN = `(() => {
  const parse = (c) => {
    const m = /rgba?\\(([\\d.]+),\\s*([\\d.]+),\\s*([\\d.]+)(?:,\\s*([\\d.]+))?\\)/.exec(c || '');
    return m ? { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] } : null;
  };
  const lum = ({ r, g, b }) => {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const ratio = (a, b) => {
    const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
    return (x + 0.05) / (y + 0.05);
  };
  const nameOf = (el) => {
    if (el.id) return '#' + el.id;
    const cls = (el.getAttribute('class') || '').trim().split(/\\s+/).filter(Boolean).slice(0, 2);
    return el.tagName.toLowerCase() + (cls.length ? '.' + cls.join('.') : '');
  };
  const out = [], skipped = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    const text = (node.nodeValue || '').trim();
    if (!text) continue;
    const el = node.parentElement;
    if (!el) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    // opacity 链：任何一层 <1 都会让实际对比度偏离"声明值"，算不准就跳过
    let op = 1, p = el;
    while (p && p !== document.documentElement) { op *= parseFloat(getComputedStyle(p).opacity || '1'); p = p.parentElement; }
    if (op < 0.99) { skipped.push({ key: nameOf(el), why: 'opacity ' + op.toFixed(2) }); continue; }

    const fg = parse(cs.color);
    if (!fg || fg.a < 0.99) { skipped.push({ key: nameOf(el), why: '前景半透明' }); continue; }

    // 向上找第一个"实底"：先看 background-image（有图/渐变就算不出来），再看 background-color
    let bg = null, q = el, blocked = false;
    while (q && q !== document.documentElement) {
      const s = getComputedStyle(q);
      if (s.backgroundImage && s.backgroundImage !== 'none') { blocked = true; break; }
      const c = parse(s.backgroundColor);
      if (c && c.a > 0.99) { bg = c; break; }
      q = q.parentElement;
    }
    if (blocked) { skipped.push({ key: nameOf(el), why: '背景是渐变/图片' }); continue; }
    if (!bg) {
      const c = parse(getComputedStyle(document.body).backgroundColor);
      bg = (c && c.a > 0.99) ? c : { r: 255, g: 255, b: 255, a: 1 };
    }

    const px = parseFloat(cs.fontSize);
    const bold = (parseInt(cs.fontWeight, 10) || 400) >= 700;
    const large = px >= 24 || (px >= 18.66 && bold);
    const need = large ? 3.0 : 4.5;
    const got = ratio(fg, bg);
    out.push({ key: nameOf(el), text: text.slice(0, 22), px, bold, need: need, got: Math.round(got * 100) / 100,
      fg: cs.color, bg: 'rgb(' + bg.r + ', ' + bg.g + ', ' + bg.b + ')' });
  }
  return { out, skipped: skipped.length, sample: skipped.slice(0, 6) };
})()`;

(async () => {
  const browser = await chromium.launch({
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true, args: ['--no-first-run'],
  });
  console.log(`== 文字对比度审计（WCAG AA：正文 4.5 / 大字 3.0）${DEEP ? ' · 含六个抽屉' : ''}`);
  let fail = 0;
  let total = 0;

  const steps = [{ name: 'main', fn: null }];
  if (DEEP) for (const d of DRAWERS) steps.push({ name: d[0], fn: [d[1], JSON.parse(d[2])] });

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
    await sleep(1800);
    if (theme === 'dark') {
      await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
      await sleep(320);                               // 等 transition 走完，否则读到过渡起点
    }

    for (const step of steps) {
      if (step.fn) {
        await page.evaluate(([fn, args]) => { window[fn](...args); }, step.fn)
          .catch(() => { /* 抽屉打不开就跳过这一步 */ });
        await sleep(420);
      }
      const { out, skipped, sample } = await page.evaluate(SCAN);
      const bad = out.filter((o) => o.got < o.need).sort((a, b) => a.got - b.got);
      total += out.length;
      console.log(`${bad.length ? 'FAIL' : 'OK  '} ${theme}/${step.name}：${out.length} 个文本节点，` +
        `低于标准 ${bad.length} 个（跳过 ${skipped}）`);
      for (const b of bad.slice(0, 12)) {
        console.log(`       ${b.got}:1（需 ${b.need}）${b.key}  ${b.px}px${b.bold ? ' bold' : ''}  ` +
          `"${b.text}"  ${b.fg} on ${b.bg}`);
      }
      if (bad.length > 12) console.log(`       … 其余 ${bad.length - 12} 条`);
      if (bad.length && process.env.CONTRAST_SKIP) console.log('       跳过样本: ' + JSON.stringify(sample));
      if (bad.length) fail = 1;
      if (step.fn) {
        await page.evaluate(() => {
          if (typeof window.closeDrawer === 'function') window.closeDrawer();
          else if (window.hideAllDrawers) window.hideAllDrawers();
        }).catch(() => { /* 关不掉下一步会覆盖 */ });
        await sleep(200);
      }
    }
    await ctx.close();
  }

  await browser.close();
  console.log(`\n共审计 ${total} 个文本节点位形`);
  console.log(fail ? 'CONTRAST: FAIL' : 'CONTRAST: OK');
  process.exit(fail ? 1 : 0);
})();
