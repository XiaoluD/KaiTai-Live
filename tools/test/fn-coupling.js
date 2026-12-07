'use strict';
/* 函数级调用环分析（2026-12-08）
 *
 * 为什么需要它：文件级 coupling.js 只看「文件 A 引用文件 B 的符号」。
 * 同一个文件里 A 调 B、B 又调 A，文件级完全看不见——因为都在一个文件内。
 * 60-rec-book.js 就吃过这个亏：refreshRecDrawer → renderRecList →
 * deleteRuleById → refreshRecDrawer 是个三节点环，文件级永远是 0 对。
 *
 * 口径：
 *   - 只统计顶层函数声明（function foo(){}）之间的调用，其它形式不算。
 *   - 只认函数体里的直接调用 foo(，属性调用 a.foo() 不算（那是别人的方法）。
 *   - 递归不算环（自己调自己）。
 *   - 找长度 2..6 的所有简单环，按节点集去重。
 *
 * 用法：node tools/test/fn-coupling.js      # 只报告
 *      const { analyzeFn } = require('./fn-coupling')
 */
const fs = require('fs');
const path = require('path');

const JS_DIR = path.resolve(process.argv[2] || path.join(__dirname, '../../web/js'));

/** 与 coupling.js 同款：去注释/字符串/模板/正则，留下可扫的骨架 */
function strip(src) {
  let out = '', mode = 'code';
  for (let i = 0; i < src.length; i++) {
    const c = src[i], n = src[i + 1];
    if (mode === 'code') {
      if (c === '/' && n === '/') { mode = 'line'; continue; }
      if (c === '/' && n === '*') { mode = 'block'; i++; continue; }
      if (c === '/') {
        let k = out.length - 1;
        while (k >= 0 && /\s/.test(out[k])) k--;
        const p = k >= 0 ? out[k] : '';
        if (k < 0 || '=(,:[!&|?+-*%~^<>{};\n'.indexOf(p) >= 0) {
          let j = i + 1, cls = false;
          for (; j < src.length; j++) {
            const d = src[j];
            if (d === '\\') { j++; continue; }
            if (d === '[') { cls = true; continue; }
            if (d === ']') { cls = false; continue; }
            if (d === '/' && !cls) break;
            if (d === '\n') break;
          }
          out += ' '; i = j; continue;
        }
      }
      if (c === "'") { mode = 'sq'; continue; }
      if (c === '"') { mode = 'dq'; continue; }
      if (c === '`') { mode = 'tpl'; continue; }
      out += c;
    } else if (mode === 'line') { if (c === '\n') { mode = 'code'; out += c; } }
    else if (mode === 'block') { if (c === '*' && n === '/') { mode = 'code'; i++; } else if (c === '\n') out += c; }
    else if (mode === 'sq') { if (c === '\\') i++; else if (c === "'") mode = 'code'; }
    else if (mode === 'dq') { if (c === '\\') i++; else if (c === '"') mode = 'code'; }
    else if (mode === 'tpl') { if (c === '\\') i++; else if (c === '`') mode = 'code'; }
  }
  return out;
}

/** 顶层函数声明 → 花括号配平出的函数体区间 */
function funcBodies(code) {
  const out = new Map();
  const re = /^(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/gm;
  let m;
  while ((m = re.exec(code))) {
    const name = m[1];
    let i = m.index + m[0].length - 1;
    let depth = 0;
    for (; i < code.length; i++) {
      const c = code[i];
      if (c === '{') depth++;
      else if (c === '}') { depth--; if (depth === 0) break; }
    }
    if (!out.has(name)) out.set(name, { start: m.index, end: i + 1 });
  }
  return out;
}

/** 有向图：name -> Set(被直接调用的顶层函数名) */
function buildGraph(code) {
  const bodies = funcBodies(code);
  const names = [...bodies.keys()];
  const g = new Map();
  for (const [name, { start, end }] of bodies) {
    const body = code.slice(start, end);
    const hit = new Set();
    for (const n of names) {
      if (n === name) continue;
      if (new RegExp('(?<![.\\w$])' + n.replace(/[$]/g, '\\$') + '\\s*\\(', 'g').test(body)) hit.add(n);
    }
    g.set(name, hit);
  }
  return g;
}

/** 找长度 2..maxLen 的简单环；用节点集去重（同一组函数只报一次） */
function findCycles(g, maxLen = 6) {
  const nodes = [...g.keys()].sort();
  const seen = new Set();
  const cycles = [];
  const dfs = (start, cur, path) => {
    for (const next of g.get(cur) || []) {
      if (next === start && path.length >= 2) {
        const key = [...path].sort().join('|');
        if (!seen.has(key)) { seen.add(key); cycles.push([...path]); }
        continue;
      }
      if (path.length >= maxLen) continue;
      if (path.includes(next)) continue;
      path.push(next);
      dfs(start, next, path);
      path.pop();
    }
  };
  for (const n of nodes) dfs(n, n, [n]);
  return cycles;
}

function analyzeFn() {
  const files = fs.readdirSync(JS_DIR).filter((f) => f.endsWith('.js')).sort();
  const result = [];
  for (const f of files) {
    const code = strip(fs.readFileSync(path.join(JS_DIR, f), 'utf8'));
    const g = buildGraph(code);
    const cycles = findCycles(g);
    if (cycles.length) result.push({ file: f, fnCount: g.size, cycles });
  }
  return { files, result, total: result.reduce((n, r) => n + r.cycles.length, 0) };
}

function report() {
  const r = analyzeFn();
  const total = r.total;
  console.log('=== 函数级调用环：' + total + ' 个（' + r.files.length + ' 个文件）');
  for (const { file, fnCount, cycles } of r.result) {
    console.log('\n' + file + '（' + fnCount + ' 个顶层函数，' + cycles.length + ' 个环）');
    for (const c of cycles) {
      console.log('  ' + c.join(' → ') + ' → ' + c[0]);
    }
  }
  if (!total) console.log('\n没有函数级调用环');
  return total;
}

module.exports = { analyzeFn, JS_DIR };

if (require.main === module) {
  /* CLI 只报告，不做判定：白名单在 layers.test.js 里（和 coupling.js 同口径）。
     这里若按「环数 > 0」退出非零，白名单内的已知环会让 CI 永远红。 */
  report();
}
