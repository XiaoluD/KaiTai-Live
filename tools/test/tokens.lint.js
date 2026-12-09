#!/usr/bin/env node
/* 词汇表静态闸门（UI 审计步4，2026-12-09，仿 menu-wiring.js 的纯静态比对思路）。
 *
 * 治什么病：规范（DESIGN.md）写在纸上没人执行——字号 14 档（规范 6 档）、圆角 19 档
 * （规范 4 档）、styles.css 区外 40 处裸 hex、未定义 token 渲染 unset、动效超 180ms。
 * 这些都不报错、只是"不像一个 app"，测试网兜不住，只能靠静态比对。
 *
 * Ratchet（棘轮）模式：每类违规数与内嵌 BASELINE 比，**只许少、不许多**——
 * 步3 逐处归位后把基线数字改小（清零后本文件可收紧为硬卡 0）。
 * 新增一处违规 → FAIL 并列出行号；减少 → OK 并提示可下调基线。
 *
 * 用法: node tools/test/tokens.lint.js     （挂 tools/test/run.sh 第 5 段）
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

// P5c 起扫**两个**文件：外观规则搬进主题层以后，只看 styles.css 等于放任新家没人管。
// token 定义也取两边的并集——styles.css 已不再定义色板（改由 theme.css 供），
// 但 --sp-* / --z-* / --dur-* 仍在 theme.css 里，两边各管一段，合起来才是全集。
const FILES = [
  { rel: 'web/styles.css', label: 'styles' },
  { rel: 'web-next/src/theme/theme.css', label: 'theme' },
];
const SOURCES = FILES.map((f) => ({ ...f, css: fs.readFileSync(path.join(ROOT, f.rel), 'utf8') }));

/* DESIGN.md 规范档位（步2 扩 token 后引用应逐步换成 var，数字档位是最后防线） */
const FS_OK = new Set([11, 12, 13, 14, 15, 17]);          // typography 六档
const RADIUS_OK = new Set([10, 14, 16]);                   // button/card/player（pill=999/50% 另行豁免）
const DUR_MAX_MS = 180;                                    // 组件规则 6：120–180ms

/* 当前基线（2026-12-09 步3 归位后全部清零 → 硬卡模式：任何新增违规即 FAIL）。 */
const BASELINE = {
  undefinedVar: 0,   // P0 类：var(--x) 无定义（硬卡）
  rawHex: 0,         // 步3 已清零：区外硬编码色一律走 token
  offScaleFont: 0,   // 步3 已清零：字号只许 DESIGN.md 六档
  offScaleRadius: 0, // 步3 已清零：圆角只许 10/14/16/999
  overlongDur: 0,    // 步3 已清零：过渡 >180ms 违规（infinite 循环动画豁免）
};

const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
// 扁平化：每条记录带上来源文件，报错才能定位到是哪个文件第几行
const lines = [];
for (const s of SOURCES) {
  stripComments(s.css).split('\n').forEach((text, i) => lines.push({ file: s.label, line: i + 1, text }));
}

/* ---- 1) 未定义 token：var(--x) 必须有 --x: 定义（fallback 不算定义） ---- */
const defined = new Set();
for (const { text } of lines) {
  for (const m of text.matchAll(/(--[\w-]+)\s*:/g)) defined.add(m[1]);
}
const undefVar = [];
for (const { file, line, text } of lines) {
  for (const m of text.matchAll(/var\(\s*(--[\w-]+)/g)) {
    if (!defined.has(m[1])) undefVar.push({ where: `${file}:${line}`, tok: m[1], src: text.trim().slice(0, 90) });
  }
}

/* ---- 2) 区外裸 hex：`值: #hex` 形态且该行不是 token 定义行 ---- */
const rawHex = [];
for (const { file, line, text } of lines) {
  if (/--[\w-]+\s*:/.test(text)) continue;            // token 定义行（:root/dark 色板）豁免
  for (const m of text.matchAll(/:\s*(#[0-9a-fA-F]{6}|#[0-9a-fA-F]{3})(?![0-9a-zA-Z])/g)) {
    rawHex.push({ where: `${file}:${line}`, val: m[1], src: text.trim().slice(0, 90) });
  }
}

/* ---- 3) 档外 font-size ---- */
const offFont = [];
for (const { file, line, text } of lines) {
  for (const m of text.matchAll(/font-size:\s*(\d+)px/g)) {
    if (!FS_OK.has(+m[1])) offFont.push({ where: `${file}:${line}`, val: m[1] + 'px', src: text.trim().slice(0, 90) });
  }
}

/* ---- 4) 档外 border-radius（999px/50%/0 豁免） ---- */
const offRadius = [];
for (const { file, line, text } of lines) {
  if (!/border-radius\s*:/.test(text)) continue;
  for (const m of text.matchAll(/border-radius\s*:([^;]+)/g)) {
    for (const n of m[1].matchAll(/(\d+)px/g)) {
      const v = +n[1];
      if (v !== 0 && v !== 999 && !RADIUS_OK.has(v)) offRadius.push({ where: `${file}:${line}`, val: v + 'px', src: text.trim().slice(0, 90) });
    }
  }
}

/* ---- 5) 超限动效时长（ms 与 s 都换算；只查 transition/animation 声明行） ----
   infinite 循环动画（呼吸灯/脉冲）豁免：规则6 的 120–180ms 针对过渡，不是循环节拍。 */
const overDur = [];
for (const { file, line, text } of lines) {
  if (!/(transition|animation)\s*:/.test(text)) continue;
  if (/\binfinite\b/.test(text)) continue;
  for (const m of text.matchAll(/(\d*\.?\d+)(ms|s)\b/g)) {
    const ms = m[2] === 'ms' ? +m[1] : +m[1] * 1000;
    if (ms > DUR_MAX_MS + 0.001) overDur.push({ where: `${file}:${line}`, val: m[1] + m[2], src: text.trim().slice(0, 90) });
  }
}

/* ---- 汇总比对 ---- */
const checks = [
  ['undefinedVar', '未定义 var(--x)（P0 硬卡）', undefVar],
  ['rawHex', '区外裸 hex', rawHex],
  ['offScaleFont', '档外 font-size（规范 11/12/13/14/15/17）', offFont],
  ['offScaleRadius', '档外 border-radius（规范 10/14/16）', offRadius],
  ['overlongDur', '超限动效（>180ms）', overDur],
];

console.log('== 词汇表静态闸门（ratchet：每类只许少、不许多）');
let fail = 0;
for (const [key, label, hits] of checks) {
  const base = BASELINE[key];
  const over = hits.length > base;
  if (over) fail = 1;
  console.log(`${over ? 'FAIL' : 'OK  '} ${label}: ${hits.length}（基线 ${base}）${hits.length < base ? '  ← 可下调基线' : ''}`);
  if (over || process.env.TOKENS_LINT_VERBOSE) {
    for (const h of hits.slice(0, 12)) console.log(`       ${h.where}: ${h.val || h.tok}  ${h.src}`);
    if (hits.length > 12) console.log(`       … 其余 ${hits.length - 12} 条`);
  }
}
console.log(fail ? 'TOKENS-LINT: FAIL（新增违规，归位后再提交）' : 'TOKENS-LINT: OK');
process.exit(fail);
