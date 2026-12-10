#!/usr/bin/env node
/* 图标字形闸门（2026-12-11 图标选型：线性 1.8px + 清掉符号字形）
 *
 * 治什么病：界面上曾用 21 处**字符**当图标——符号字形（★ ✕ ✓ ● ↺ ▶ ⏸ ■ ⇤ ⇥ ✦ ☰ ↻ ✗）
 * 与 emoji（🎙 📷 🖥 🔗 ⛶ 📺 👥 🔒 ⚠️ ℹ️）。这些东西不报错、测试也拦不住，
 * 但它们是"不像一个 app"的主要来源：
 *   · 字形跟着字体走 —— 同一个 `font-size: 13px`，Mac 上是纤细线条、Windows 上变彩色
 *     emoji（还不吃 color）或全角箭头，字重/基线/宽度三者都不同；
 *   · 字号不能当尺寸用 —— 13px 字里的 ✕ 笔画只有 1px 出头，与旁边 1px 的按钮边框同粗；
 *   · emoji 带 U+FE0F 变体选择符，少一个字符就退化成黑白字形。
 *
 * 判据：**代码里**（注释剥掉之后）不许出现这些字符。注释里出现无所谓——那是文档，
 * 甚至应该出现（解释"原来这里是 ⛶"）。
 *
 * 白名单（不是图标，是排版/键位符号，必须留着）：
 *   ⌘ ⇧ ⌥ ⌃  键位；↑ ↓ ← →  键位与方向；→ 在文案里当"然后"（录 → 播）；
 *   ① ② ③     有序列举；– —   破折号。这些字符的形状在所有系统字体里都稳定。
 *
 * 用法: node tools/test/icons.lint.js     （挂 tools/test/run.sh）
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

/* 扫哪些文件：界面源（A 版手写 JS、B 版 Vue、入口 HTML）。
   产物（web/vendor/b-*.js）不扫——它们由源生成，扫源就够，扫产物还会重复报。 */
const DIRS = ['web/js', 'web-next/src'];
const FILES = ['web/index.html'];

/* 禁用字符：符号字形 + emoji。分两段写，便于以后单独扩某一段。 */
const GLYPHS = '★☆✕✓✔✗✘●○◉◐▶◀▲▼⏸⏵■□▸◂⇤⇥↺↻✦✧☰⚠ℹ⛶⌂⚙⚑';
const EMOJI_RANGES = [
  [0x1F000, 0x1FAFF],   // 麻将/扑克/交通/杂项/表情/补充符号
  [0x2600, 0x27BF],     // 杂项符号 + Dingbats（☀★✓✂✈…）
];
const WHITELIST = new Set('⌘⇧⌥⌃↑↓←→①②③④⑤⑥–—…·“”‘’');

const stripCode = (s, ext) => {
  // .vue 的模板注释与 .html 同一种语法；两种都要剥（2026-12-11 首跑就是被
  // Sidebar.vue 里解释"原来是 ★/☆"的模板注释判成违规，注释里的字符是文档，不是图标）
  if (ext === '.html' || ext === '.vue') s = s.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '));
  // 块注释 + 行注释（行注释只在 JS 行尾出现，中文文案里不会以 // 开头）
  s = s.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  s = s.replace(/(^|[^:'"\\])\/\/[^\n]*/g, (m, p1) => p1 + ' '.repeat(m.length - p1.length));
  return s;
};

const isBanned = (ch) => {
  if (WHITELIST.has(ch)) return false;
  if (GLYPHS.includes(ch)) return true;
  const cp = ch.codePointAt(0);
  return EMOJI_RANGES.some(([a, b]) => cp >= a && cp <= b);
};

const walk = (dir) => {
  const out = [];
  for (const name of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.join(dir, name.name);
    if (name.isDirectory()) out.push(...walk(rel));
    else if (/\.(js|vue|html)$/.test(name.name)) out.push(rel);
  }
  return out;
};

const files = [...DIRS.flatMap(walk), ...FILES];
const hits = [];
for (const rel of files) {
  const ext = path.extname(rel);
  const code = stripCode(fs.readFileSync(path.join(ROOT, rel), 'utf8'), ext);
  code.split('\n').forEach((line, i) => {
    for (const ch of line) {
      if (isBanned(ch)) {
        hits.push({ where: `${rel}:${i + 1}`, ch, src: line.trim().slice(0, 80) });
      }
    }
  });
}

console.log('== 图标字形闸门（字符不许当图标用）');
if (!hits.length) {
  console.log(`OK   代码里的符号字形/emoji: 0（扫了 ${files.length} 个源文件；注释不计）`);
  console.log('ICONS-LINT: OK');
  process.exit(0);
}
console.log(`FAIL 代码里的符号字形/emoji: ${hits.length} 处`);
for (const h of hits.slice(0, 20)) console.log(`       ${h.where}: ${h.ch}  ${h.src}`);
if (hits.length > 20) console.log(`       … 其余 ${hits.length - 20} 条`);
console.log('\n改法：换成 icon(\'name\')（A 版，定义在 web/js/00-core.js 的 ICON_PATHS）');
console.log('      或内联 <svg class="ico" ...>（Vue 模板），描边 1.8、24 网格、currentColor。');
console.log('      确实要保留字符（键位、方向、序号）→ 加进本文件的 WHITELIST 并写清理由。');
console.log('ICONS-LINT: FAIL');
process.exit(1);
