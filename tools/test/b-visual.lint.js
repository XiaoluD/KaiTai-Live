#!/usr/bin/env node
/* B 版（web-next）词汇表闸门：与 A 版的 tools/test/tokens.lint.js 同一份档位，
 * 只是扫 .vue 源码里的 Tailwind 任意值写法。
 *
 * 为什么需要：A 版靠 styles.css + ratchet 卡住"字号 14 档、圆角 19 档"的病；
 * B 版换成 Tailwind 后，`text-[10px]` `rounded-[6px]` 这种任意值写起来更顺手，
 * 一个面迁完就多出七八档。这里只查两件事——字号与圆角——硬卡 0，不设基线。
 *
 * 用法: node tools/test/b-visual.lint.js   （挂 tools/test/run.sh 第 6 段）
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const SRC = path.join(ROOT, 'web-next', 'src');

const FS_OK = new Set([11, 12, 13, 14, 15, 17]);   // DESIGN.md typography 六档
const RADIUS_OK = new Set([10, 14, 16]);           // button / card / player（999=pill 另行豁免）

function walk(dir, out = []) {
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.(vue|js|css)$/.test(name)) out.push(p);
  }
  return out;
}

const stripComments = (s) => s
  .replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '))
  .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
  .replace(/(^|\s)\/\/[^\n]*/g, (m) => m.replace(/[^\n]/g, ' '));

const offFont = [];
const offRadius = [];
const rawHex = [];

for (const file of walk(SRC)) {
  const rel = path.relative(ROOT, file);
  const lines = stripComments(fs.readFileSync(file, 'utf8')).split('\n');
  lines.forEach((line, i) => {
    // 字号：只认整数档位；text-[1.5rem] 这类相对值放行（不参与档位比较）
    for (const m of line.matchAll(/text-\[(\d+(?:\.\d+)?)px\]/g)) {
      const v = Number(m[1]);
      if (!Number.isInteger(v) || !FS_OK.has(v)) offFont.push({ rel, line: i + 1, val: m[1] + 'px', src: line.trim().slice(0, 90) });
    }
    // 圆角：rounded-[Npx]，10/14/16 之外一律违规（0 用 rounded-none，pill 用 rounded-full）
    for (const m of line.matchAll(/rounded-\[(\d+(?:\.\d+)?)px\]/g)) {
      const v = Number(m[1]);
      if (!Number.isInteger(v) || !RADIUS_OK.has(v)) offRadius.push({ rel, line: i + 1, val: m[1] + 'px', src: line.trim().slice(0, 90) });
    }
    // 裸 hex：颜色必须走 token（--color-*），别在组件里写死。
    // token 定义行（style.css 的 @theme / :root）豁免——那里就是色板本体。
    if (/--[\w-]+\s*:/.test(line)) return;
    for (const m of line.matchAll(/(?:^|[^&\w])#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})(?![0-9a-zA-Z])/g)) {
      rawHex.push({ rel, line: i + 1, val: '#' + m[1], src: line.trim().slice(0, 90) });
    }
  });
}

const report = (name, list) => {
  if (!list.length) { console.log(`OK   ${name}: 0`); return false; }
  console.log(`FAIL ${name}: ${list.length}`);
  list.slice(0, 12).forEach((v) => console.log(`  ${v.rel}:${v.line}  ${v.val}  ${v.src}`));
  return true;
};

console.log('== B 版词汇表闸门（web-next/src，字号六档 + 圆角三档 + 无裸色）');
let bad = false;
bad = report('档外 text-[Npx]', offFont) || bad;
bad = report('档外 rounded-[Npx]', offRadius) || bad;
bad = report('裸 hex 色值', rawHex) || bad;
console.log(bad ? 'B-VISUAL-LINT: FAIL' : 'B-VISUAL-LINT: OK');
process.exit(bad ? 1 : 0);
