'use strict';
/* B 版（web-next）→ 经典脚本（web/js）全局符号契约闸门（2026-12-16，解耦候选 #1）
 *
 * 背景：web-next/src 在构建期编译成 web/vendor/b-*.js，不 import 任何 web/js 文件；
 * 组件脚本里直接按裸标识符调 web/js 的顶层函数/对象（bus、state、railParts、listModel…），
 * 靠运行时全局作用域解析。后果：
 *   - web/js 侧把 renderList / listModel 改名或搬家 → npm run build:all 照过、
 *     b-vendor-fresh 只认指纹也不管语义 → 只有线上侧栏 mount 失败或静默死键；
 *   - web-next 侧新增一个全局调用 → 没有任何清单记它，下一次 JS 重构无从知道谁在依赖。
 *
 * 机制：清单 docs/vue-globals.json 是唯一真相来源，本测试做双向比对：
 *   1) 清单里每个符号在它声明的 web/js 文件里仍有顶层声明（抓 JS 侧改名 / 删除 / 搬家）；
 *   2) 扫描 web-next/src 的实际引用（.vue 只扫 <script> 块；.js/.ts/.mjs 全文件；
 *      剥注释与字符串/模板字面量；同文件局部声明与 import 不算）与清单键集合完全相等，
 *      且每个符号的引用文件集合与清单 users 一致（抓漏登记 / 陈旧条目）。
 * 扫描只认「web/js 顶层声明里同名的裸标识符」，所以查不出「Vue 引了一个 web/js
 * 根本不存在、也从没存在过的名字」——那类拼写错仍要靠真机冒烟。清单守的是已知接口面。
 * 零 npm 依赖（只用 node 内置），无 skip 分支，随 bash tools/test/run.sh 进 CI。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const JS_DIR = path.join(ROOT, 'web', 'js');
const VUE_SRC = path.join(ROOT, 'web-next', 'src');
const MANIFEST = path.join(ROOT, 'docs', 'vue-globals.json');

/* ---------- web/js：顶层声明 → 文件 ---------- */
function jsTopLevelDecls() {
  const map = new Map();
  for (const f of fs.readdirSync(JS_DIR).filter((x) => x.endsWith('.js')).sort()) {
    const src = fs.readFileSync(path.join(JS_DIR, f), 'utf8');
    const re = /^(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm;
    let m;
    while ((m = re.exec(src))) if (!map.has(m[1])) map.set(m[1], f);
  }
  return map;
}

/* ---------- 剥注释与字符串/模板字面量（与 coupling.js 同款口径） ---------- */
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
            if (d === '[') cls = true;
            if (d === ']') cls = false;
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

function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else if (/\.(vue|js|ts|mjs)$/.test(e.name)) out.push(p);
  }
  return out;
}

/* `.vue` 只取 <script> 块：template 里的 id="recFormat" 之类会被误当成全局函数 */
function scriptPart(file, src) {
  if (!file.endsWith('.vue')) return src;
  return [...src.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n');
}

/* ---------- 扫描：web-next 脚本里真正按裸标识符引用了哪些 web/js 全局 ---------- */
function scanVueGlobals() {
  const decls = jsTopLevelDecls();
  const found = new Map(); // name -> Set(相对路径)
  for (const abs of walk(VUE_SRC)) {
    const code = strip(scriptPart(abs, fs.readFileSync(abs, 'utf8')));
    const rel = path.relative(ROOT, abs).split(path.sep).join('/');
    for (const [name] of decls) {
      if (name === '$' || name.length < 2) continue; // $ 太短，误报率高且不值当
      const esc = name.replace(/\$/g, '\\$');
      if (!new RegExp('(?<![\\w$.])' + esc + '(?![\\w$])').test(code)) continue;
      // 同文件里有同名局部声明 / import → 引用的是本地绑定，不是全局
      if (new RegExp('(?:const|let|var|function|class)\\s+' + esc + '\\b').test(code)) continue;
      if (new RegExp('import\\s*\\{[^}]*\\b' + esc + '\\b').test(code)) continue;
      if (!found.has(name)) found.set(name, new Set());
      found.get(name).add(rel);
    }
  }
  return { decls, found };
}

const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
const listed = new Map(manifest.globals.map((g) => [g.name, new Set(g.users)]));

test('vue-globals 清单：每个符号在声明的 web/js 文件里仍有顶层声明', () => {
  const decls = jsTopLevelDecls();
  const bad = [];
  for (const g of manifest.globals) {
    assert.ok(g.definedIn && fs.existsSync(path.join(ROOT, g.definedIn)), g.name + ' 的 definedIn 文件不存在：' + g.definedIn);
    const file = path.basename(g.definedIn);
    const actual = decls.get(g.name);
    if (!actual) bad.push(g.name + '（web/js 已无此顶层声明，Vue 侧调用会变成运行期报错）');
    else if (actual !== file) bad.push(g.name + '（声明在 ' + actual + '，清单写 ' + file + '，文件拆分/搬迁后要同步）');
  }
  assert.deepStrictEqual(bad, [], '清单里的全局符号与 web/js 声明对不上：\n  ' + bad.join('\n  '));
});

test('vue-globals 清单：web-next 脚本扫描到的引用集合与清单完全一致（不多不少）', () => {
  const { found } = scanVueGlobals();
  const actualNames = [...found.keys()].sort();
  const listedNames = [...listed.keys()].sort();
  const missing = actualNames.filter((n) => !listed.has(n));   // Vue 用了但没登记
  const stale = listedNames.filter((n) => !found.has(n));      // 登记了但 Vue 不再用
  assert.deepStrictEqual(missing, [], 'web-next 新增了未登记的全局引用（补进 docs/vue-globals.json）：' + missing.join(', '));
  assert.deepStrictEqual(stale, [], '清单里有陈旧条目（web-next 已不再引用，从 docs/vue-globals.json 删掉）：' + stale.join(', '));
  assert.ok(actualNames.length >= 10, '只扫到 ' + actualNames.length + ' 个全局引用，扫描器疑似失效');
});

test('vue-globals 清单：每个符号的引用方（users）与扫描结果一致', () => {
  const { found } = scanVueGlobals();
  const bad = [];
  for (const [name, users] of listed) {
    const actual = [...(found.get(name) || [])].sort().join(',');
    const declared = [...users].sort().join(',');
    if (actual !== declared) bad.push(name + '：清单 [' + declared + '] vs 实际 [' + actual + ']');
  }
  assert.deepStrictEqual(bad, [], '引用方对不上（新增/删除组件调用后要同步清单）：\n  ' + bad.join('\n  '));
});
