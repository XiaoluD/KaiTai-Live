'use strict';
/* 文件级耦合分析：算出 web/js 下每个文件引用了哪些「别的文件定义的名字」，
   再找 A→B 且 B→A 的双向依赖对。

   口径说明（重要，决定了数字的意义）：
   - 只统计顶层声明（function / const / let / var），这些才是跨文件契约。
   - 引用点排除注释、字符串字面量，避免误报。
   - 同名声明只算最早定义的那份（项目里函数名唯一，const 有个别重名会报出来）。
*/
const fs = require('fs');
const path = require('path');

const JS_DIR = path.resolve(process.argv[2] || path.join(__dirname, '../../web/js'));
const files = fs.readdirSync(JS_DIR).filter((f) => f.endsWith('.js')).sort();

/** 去掉注释与字符串/模板字面量/正则字面量，留下可安全做标识符扫描的代码骨架
 *
 *  2026-12-07 补正则识别：此前 strip 只认识 ' " ` 三种字符串，遇到正则字面量
 *  （如 00-core 的 /[&<>"']/g）会把里面的引号当成字符串起点，一路吞到下一行，
 *  连带丢掉中间的花括号 → topLevelDecls 的 depth 从此错位，该文件后半段的
 *  顶层声明全部漏统计（closeDrawer / state / settings 都不在册）。
 *  表现是「明明有引用，边里却没有这个符号」，等于给双向依赖开了漏报口子。 */
function strip(src) {
  let out = '';
  let mode = 'code';
  for (let i = 0; i < src.length; i++) {
    const c = src[i], n = src[i + 1];
    if (mode === 'code') {
      if (c === '/' && n === '/') { mode = 'line'; continue; }
      if (c === '/' && n === '*') { mode = 'block'; i++; continue; }
      if (c === '/') {
        // 是除号还是正则起点？看前一个非空白字符：`)`、标识符、数字后面是除号
        let k = out.length - 1;
        while (k >= 0 && /\s/.test(out[k])) k--;
        const prev = k >= 0 ? out[k] : '';
        const isRegex = k < 0 || '=(,:[!&|?+-*%~^<>{};\\n'.indexOf(prev) >= 0;
        if (isRegex) {
          let j = i + 1, inClass = false;
          for (; j < src.length; j++) {
            const d = src[j];
            if (d === '\\') { j++; continue; }
            if (d === '[') { inClass = true; continue; }
            if (d === ']') { inClass = false; continue; }
            if (d === '/' && !inClass) break;
            if (d === '\n') break;            // 正则不跨行，防御性终止
          }
          out += ' ';                        // 正则整体丢弃，只留一个占位空格
          i = j;
          continue;
        }
      }
      if (c === "'") { mode = 'sq'; continue; }
      if (c === '"') { mode = 'dq'; continue; }
      if (c === '`') { mode = 'tpl'; continue; }
      out += c;
    } else if (mode === 'line') {
      if (c === '\n') { mode = 'code'; out += c; }
    } else if (mode === 'block') {
      if (c === '*' && n === '/') { mode = 'code'; i++; }
      else if (c === '\n') out += c;              // 保留行数
    } else if (mode === 'sq') {
      if (c === '\\') { i++; } else if (c === "'") mode = 'code';
    } else if (mode === 'dq') {
      if (c === '\\') { i++; } else if (c === '"') mode = 'code';
    } else if (mode === 'tpl') {
      if (c === '\\') { i++; } else if (c === '`') mode = 'code';
    }
  }
  return out;
}

/** 顶层声明名 + 每个名字所在的行号（1-based） */
function topLevelDecls(code) {
  const out = new Map();
  const lines = code.split('\n');
  let depth = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (depth === 0) {
      let m = /^(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/.exec(l);
      if (m) out.set(m[1], i + 1);
      else if ((m = /^(?:const|let|var)\s+([A-Za-z_$][\w$]*)/.exec(l))) out.set(m[1], i + 1);
      else if ((m = /^const\s*\{([^}]*)\}\s*=/.exec(l))) {
        for (const part of m[1].split(',')) {
          const name = part.split(':').pop().trim();
          if (name) out.set(name, i + 1);
        }
      }
    }
    for (const c of l) { if (c === '{') depth++; else if (c === '}') depth--; }
    if (depth < 0) depth = 0;
  }
  return out;
}

const info = new Map();   // file -> { decls: Map(name->line), code }
const dupNames = new Map(); // name -> [files]
for (const f of files) {
  const code = strip(fs.readFileSync(path.join(JS_DIR, f), 'utf8'));
  const decls = topLevelDecls(code);
  for (const name of decls.keys()) {
    if (!dupNames.has(name)) dupNames.set(name, []);
    dupNames.get(name).push(f);
  }
  info.set(f, { decls, code });
}

// 名字 -> 定义它的文件（同名取最先定义者，重名单独报告）
const owner = new Map();
const dup = [];
for (const [name, fsWith] of dupNames) {
  owner.set(name, fsWith[0]);
  if (fsWith.length > 1) dup.push(name + ' → ' + fsWith.join(', '));
}

/* 标识符出现即算引用，但要排除两类误报：
   1. 属性访问 a.name —— 前面是 `.`
   2. 对象字面量的键 { name: 1, 'x': 2 } —— 后面紧跟 `:` 且前面是 `{` 或 `,`
      （不做这条排除，00-store.js 的 STORE_KEYS 键名会让它跟每个用到该键的文件都连成"双向"） */
function refsName(code, name) {
  const esc = name.replace(/[$]/g, '\\$');
  const re = new RegExp('(?<![.\\w$])' + esc + '(?![\\w$])', 'g');
  let m;
  while ((m = re.exec(code))) {
    const i = m.index;
    // 后面第一个非空白字符
    let j = i + name.length;
    while (j < code.length && /\s/.test(code[j])) j++;
    const next = code[j];
    // 前面第一个非空白字符
    let k = i - 1;
    while (k >= 0 && /\s/.test(code[k])) k--;
    const prev = code[k];
    if (next === ':' && code[j + 1] !== ':' && (prev === '{' || prev === ',')) continue;
    return true;
  }
  return false;
}

// 计算边：file A 引用 名字 n 且 owner(n) = B ≠ A
const edges = new Map(); // "A|B" -> Set(names)
for (const [f, { code }] of info) {
  const self = info.get(f).decls;
  for (const name of owner.keys()) {
    const b = owner.get(name);
    if (b === f) continue;
    if (self.has(name)) continue;            // 自己也有同名（重名，另报）
    if (refsName(code, name)) {
      const k = f + '|' + b;
      if (!edges.has(k)) edges.set(k, new Set());
      edges.get(k).add(name);
    }
  }
}

/** 找出 A→B 且 B→A 的文件对 */
function computeBidir() {
  const bidir = [];
  for (const k of [...edges.keys()].sort()) {
    const [a, b] = k.split('|');
    if (!edges.has(b + '|' + a)) continue;
    const key = [a, b].sort().join(' ↔ ');
    if (bidir.some((x) => x.key === key)) continue;
    bidir.push({
      key, a, b,
      ab: [...(edges.get(a + '|' + b) || [])],
      ba: [...(edges.get(b + '|' + a) || [])],
    });
  }
  return bidir;
}

/** 文件级有向图：A 引用 B 的名字，则 A → B */
function buildGraph() {
  const g = new Map(files.map((f) => [f, new Set()]));
  for (const k of edges.keys()) {
    const [a, b] = k.split('|');
    if (g.has(a) && g.has(b)) g.get(a).add(b);
  }
  return g;
}

/** Tarjan 强连通分量，只返回节点数 > 1 的分量。
 *
 *  2026-12-08 补：此前本工具只算「A→B 且 B→A」的双向对，**等于只排除 2 节点环**。
 *  A→B→C→A 这类长环完全查不出来，却被「双向依赖 0 对」这句话盖过去了——
 *  和「函数级环文件级看不见」是同一类盲点。现在按 SCC 兜底。 */
function computeScc() {
  const g = buildGraph();
  let idx = 0;
  const stack = [], onStack = new Set(), index = new Map(), low = new Map(), out = [];
  function strong(v) {
    index.set(v, idx); low.set(v, idx); idx += 1;
    stack.push(v); onStack.add(v);
    for (const w of g.get(v)) {
      if (!index.has(w)) {
        strong(w);
        low.set(v, Math.min(low.get(v), low.get(w)));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v), index.get(w)));
      }
    }
    if (low.get(v) === index.get(v)) {
      const comp = []; let w;
      do { w = stack.pop(); onStack.delete(w); comp.push(w); } while (w !== v);
      out.push(comp);
    }
  }
  for (const f of files) if (!index.has(f)) strong(f);
  return out.filter((c) => c.length > 1);
}

/** 枚举简单环（含 2 节点），按节点集去重：同一组文件之间的多条路径只报一条。
 *  MAX_CYCLES 是防御，正常项目不会有这么多。 */
const CYCLE_MAX_LEN = 6;
const CYCLE_LIMIT = 200;
let cyclesTruncated = false;     // 触到 CYCLE_LIMIT 后置位，由 report 明确告知（别再静默截断）
function computeCycles() {
  const g = buildGraph();
  const found = new Map();
  cyclesTruncated = false;
  for (const start of files) {
    const path = [start];
    const inPath = new Set([start]);
    (function walk(cur) {
      if (found.size >= CYCLE_LIMIT) { cyclesTruncated = true; return; }
      for (const w of g.get(cur)) {
        if (w === start && path.length >= 2) {
          const key = [...path].sort().join('|');
          if (!found.has(key)) found.set(key, [...path]);
        } else if (!inPath.has(w) && path.length < CYCLE_MAX_LEN) {
          inPath.add(w); path.push(w);
          walk(w);
          path.pop(); inPath.delete(w);
        }
      }
    })(start);
  }
  return [...found.values()];
}

function analyze() {
  const sccs = computeScc();
  const cycles = computeCycles();          // 顺带设置 cyclesTruncated，故先求值
  return {
    files,
    edgeCount: edges.size,
    bidir: computeBidir(),
    sccs,
    cycles,
    cyclesTruncated,
    dup,
    edges: Object.fromEntries([...edges].map(([k, v]) => [k, [...v]])),
  };
}

function report() {
  const r = analyze();
  console.log('=== 文件数 ' + r.files.length + '，单向引用边 ' + r.edgeCount + '，双向依赖对 ' + r.bidir.length);
  console.log('=== 强连通分量（>1 节点 = 真环，含 3+ 节点）：' + r.sccs.length + ' 个');
  r.sccs.forEach((c) => console.log('  [' + c.length + '] ' + c.join(' ↔ ')));
  console.log('=== 简单环（2~' + CYCLE_MAX_LEN + ' 节点）：' + r.cycles.length + ' 个'
    + (r.cyclesTruncated ? '（已触及上限 ' + CYCLE_LIMIT + '，可能还有未列出）' : ''));
  // 补回落点箭头：只写 01 → 02 → 03 时读者要靠常识补全，报告本身看不出是环
  r.cycles.forEach((c) => console.log('  ' + c.join(' → ') + ' → ' + c[0]));
  if (r.dup.length) {
    console.log('\n=== 同名声明（跨文件重名，需要合并或改名）');
    r.dup.forEach((d) => console.log('  ' + d));
  }
  console.log('\n=== 双向依赖明细');
  for (const { key, a, b, ab, ba } of r.bidir) {
    console.log('\n' + key);
    console.log('  ' + a + ' → ' + b + ' (' + ab.length + '): ' + ab.join(', '));
    console.log('  ' + b + ' → ' + a + ' (' + ba.length + '): ' + ba.join(', '));
  }
}

module.exports = { analyze, JS_DIR };

if (require.main === module) report();
