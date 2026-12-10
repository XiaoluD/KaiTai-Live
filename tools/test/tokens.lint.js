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

// P7 起只剩**一个**文件：styles.css 整份并进了主题层，全站样式只有这一份源。
// （P5c 那阵要扫两个文件，是因为外观搬家后新家没人管；现在没有第二个家了。）
const FILES = [
  { rel: 'web-next/src/theme/theme.css', label: 'theme' },
];
const SOURCES = FILES.map((f) => ({ ...f, css: fs.readFileSync(path.join(ROOT, f.rel), 'utf8') }));

/* DESIGN.md 规范档位（步2 扩 token 后引用应逐步换成 var，数字档位是最后防线） */
/* typography 八档（2026-12-10 加 18/22）：
   11/12/13/14/15 是 UI 密档（每 1px 一档，用于正文、标签、元信息），
   18/22 是**标题档**——加它们的原因见 DESIGN.md Typography：
   全站最大字号只有 17 时，任何元素之间最多差 2px，视觉上等于没有层级。 */
const FS_OK = new Set([11, 12, 13, 14, 15, 17, 18, 22]);   // typography 八档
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

/* ---- 3) 档外 font-size ----
   ⚠️ 2026-12-10 修：这里原来是 `(\d+)px`，**只认整数**，于是 12.5px / 11.5px / 13.5px
   三处一直活在闸门下面（`tokens.lint` 连续三个月报「档外字号 0」，实际渲染出来是 12.5px）。
   半像素字号是最容易漏的一类：它不像 18px 那样一眼看出档外，肉眼也几乎无感，
   但会让「六档」这个约定变成一句空话，而且跨引擎的 rounding 不一致。
   现在改成 `(\d+(?:\.\d+)?)px` 并按数值比对——12.5 不等于 12，会被判为档外。 */
const offFont = [];
for (const { file, line, text } of lines) {
  for (const m of text.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)) {
    if (!FS_OK.has(Number(m[1]))) offFont.push({ where: `${file}:${line}`, val: m[1] + 'px', src: text.trim().slice(0, 90) });
  }
}

/* ---- 4) 档外 border-radius（999px/50%/0 豁免） ---- */
const offRadius = [];
for (const { file, line, text } of lines) {
  if (!/border-radius\s*:/.test(text)) continue;
  for (const m of text.matchAll(/border-radius\s*:([^;]+)/g)) {
    // 同样支持小数：12.5px 与 999.5px（胶囊用）都得能被判出来，不能只认整数
    for (const n of m[1].matchAll(/(\d+(?:\.\d+)?)px/g)) {
      const v = Number(n[1]);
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
  ['offScaleFont', '档外 font-size（规范 11/12/13/14/15/17/18/22）', offFont],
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
