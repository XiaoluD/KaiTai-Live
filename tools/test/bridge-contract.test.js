'use strict';
/* 桥 action 契约测试（2026-12-16）
 *
 * 背景：JS ↔ 原生桥靠约定传 `{ action: 'xxx' }` 字符串，两端各写各的：
 *   - JS 调用点散在 20+ 个文件里（`action: '...'` / `recCall('...')` / mpvCall('...')）
 *   - Rust 侧是 src-tauri/src/bridge.rs 的 match 分支（含 mpv / watch-win / appupdate 子操作）
 *   - 文档里还有一张手抄表（早已过时）
 * 结果是「新加一边、漏另一边」没有任何东西会报警：JS 发了原生不认识的 action →
 * 用户看到「操作失败：unknown action: xxx」，而且只在点到那颗按钮时才发现。
 * 第一次跑这份比对就抓到一例：排队录制条目的「取消」按钮发 `rec-cancel`，
 * Swift/Rust 两侧都没有这个分支（2026-12-16 补上 recording::cancel）。
 *
 * 现在唯一清单是 docs/bridge-actions.json，本测试做三方比对：
 *   ① 清单 ↔ Rust：顶层 action、mpvOps、watchWinOps、appupdateOps 分支集合完全相等
 *   ② 清单 ↔ JS：JS 里出现的 action / 子操作都必须在清单里
 *   ③ 清单里的 callers 字段 ↔ JS 实况：标 "js" 的必须有 JS 调用点；
 *      标 "none"/"native"/"legacy" 的不许被 JS 引用（要么补调用点，要么改清单）
 * 扫描范围只含产品脚本 web/js/*.js（剥掉注释；tools/ 下的夹具不算调用点）。
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs', 'bridge-actions.json'), 'utf8'));
const BRIDGE_RS = fs.readFileSync(path.join(ROOT, 'src-tauri', 'src', 'bridge.rs'), 'utf8');
const JS_DIR = path.join(ROOT, 'web', 'js');

const stripComments = (s) => s
  .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
  .replace(/(^|[^:'"\\])\/\/[^\n]*/g, (m, p1) => p1 + ' '.repeat(m.length - p1.length));

const JS_FILES = fs.readdirSync(JS_DIR).filter((f) => f.endsWith('.js')).map((f) => ({
  f,
  code: stripComments(fs.readFileSync(path.join(JS_DIR, f), 'utf8')),
}));

const namesOf = (arr) => arr.map((x) => x.name);

/** 从 Rust 代码片段里收集指定缩进层级上的 match 分支名（支持 "a" | "b" =>） */
function armNames(region, indent) {
  const re = new RegExp('^' + ' '.repeat(indent) + '("[a-z0-9-]+"(?:\\s*\\|\\s*"[a-z0-9-]+")*)\\s*=>', 'gm');
  const out = [];
  for (const m of region.matchAll(re)) {
    for (const q of m[1].matchAll(/"([a-z0-9-]+)"/g)) out.push(q[1]);
  }
  return out;
}

/** 取从某个顶层 `fn` 签名开始，到下一个顶层函数之前的源码 */
function regionOfFn(src, sigStart) {
  const re = /\n(?:pub )?fn [a-z_]/g;
  re.lastIndex = sigStart + 1;
  const nx = re.exec(src);
  return src.slice(sigStart, nx ? nx.index : src.length);
}

function diffSets(label, declared, actual) {
  const d = new Set(declared);
  const a = new Set(actual);
  const missingInRust = [...d].filter((x) => !a.has(x));
  const missingInManifest = [...a].filter((x) => !d.has(x));
  assert.deepStrictEqual(
    { missingInRust, missingInManifest },
    { missingInRust: [], missingInManifest: [] },
    `${label} 与清单不一致：\n` +
      (missingInRust.length ? `  清单有、Rust/JS 没有: ${missingInRust.join(', ')}\n` : '') +
      (missingInManifest.length ? `  Rust/JS 有、清单没有: ${missingInManifest.join(', ')}` : ''));
}

/* ---------- ① 清单自身合法 ---------- */

test('清单结构合法：四段齐全、名字唯一、callers 取值受限', () => {
  assert.strictEqual(MANIFEST.schema, 'kaitai-bridge-actions/1');
  assert.ok(MANIFEST.summary && MANIFEST.summary.length > 10);
  const validCallers = new Set(['js', 'native', 'none', 'legacy']);
  for (const section of ['actions', 'mpvOps', 'watchWinOps', 'appupdateOps']) {
    const arr = MANIFEST[section];
    assert.ok(Array.isArray(arr) && arr.length > 0, section + ' 必须是非空数组');
    const names = namesOf(arr);
    assert.deepStrictEqual(names.length, new Set(names).size, section + ' 有重名: ' + names.join(','));
    for (const item of arr) {
      assert.match(item.name, /^[a-z][a-z0-9-]*$/, section + ' 名字不合法: ' + item.name);
      assert.ok(Array.isArray(item.callers) && item.callers.length > 0, item.name + ' 缺 callers');
      for (const c of item.callers) assert.ok(validCallers.has(c), item.name + ' callers 非法: ' + c);
      assert.ok(typeof item.note === 'string' && item.note.length > 0, item.name + ' 缺 note');
    }
  }
});

/* ---------- ② 清单 ↔ Rust 分支 ---------- */

const bridgeRegion = BRIDGE_RS.slice(
  BRIDGE_RS.indexOf('match action.as_str()'),
  BRIDGE_RS.indexOf('fn handle_mpv'),
);

test('Rust 顶层 match 分支与清单 actions 完全相等', () => {
  const rustTop = armNames(bridgeRegion, 8);
  assert.ok(rustTop.length >= 20, '顶层分支解析结果异常少：' + rustTop.length);
  diffSets('actions', namesOf(MANIFEST.actions), rustTop);
});

test('handle_mpv 的 op 分支与清单 mpvOps 完全相等', () => {
  const mpv = regionOfFn(BRIDGE_RS, BRIDGE_RS.indexOf('fn handle_mpv'));
  diffSets('mpvOps', namesOf(MANIFEST.mpvOps), armNames(mpv, 8));
});

test('watch_win 的 op 分支与清单 watchWinOps 完全相等', () => {
  const ww = regionOfFn(BRIDGE_RS, BRIDGE_RS.indexOf('fn watch_win('));
  diffSets('watchWinOps', namesOf(MANIFEST.watchWinOps), armNames(ww, 8));
});

test('appupdate 的 op 分支与清单 appupdateOps 完全相等', () => {
  const start = bridgeRegion.indexOf('"appupdate" =>');
  assert.ok(start > 0, 'bridge.rs 里找不到 appupdate 分支');
  const end = bridgeRegion.indexOf('other => Err(format!("unknown action', start);
  assert.ok(end > start, '找不到 appupdate 分支的结束位置');
  diffSets('appupdateOps', namesOf(MANIFEST.appupdateOps), armNames(bridgeRegion.slice(start, end), 12));
});

/* ---------- ③ 清单 ↔ JS 调用点 ---------- */

const jsActions = new Map(); // action -> Set(file)
const add = (map, name, f) => {
  if (!map.has(name)) map.set(name, new Set());
  map.get(name).add(f);
};
const jsMpv = new Map();
const jsWatchWin = new Map();
const jsAppupdate = new Map();

for (const { f, code } of JS_FILES) {
  for (const m of code.matchAll(/\baction\s*:\s*['"]([a-z0-9-]+)['"]/g)) add(jsActions, m[1], f);
  for (const m of code.matchAll(/\brecCall\(\s*['"]([a-z0-9-]+)['"]/g)) add(jsActions, m[1], f);
  for (const m of code.matchAll(/\bmpvCall(?:Strict)?\(\s*['"]([a-z0-9-]+)['"]/g)) add(jsMpv, m[1], f);
  // 几何模块是直接 postMessage({ action: 'mpv', op: 'geometry' })，不经过 mpvCall
  for (const m of code.matchAll(/action\s*:\s*['"]mpv['"][\s\S]{0,160}?op\s*:\s*['"]([a-z0-9-]+)['"]/g)) {
    add(jsMpv, m[1], f);
  }
  for (const m of code.matchAll(/action\s*:\s*['"]watch-win['"][^}]*?op\s*:\s*['"]([a-z]+)['"]/g)) {
    add(jsWatchWin, m[1], f);
  }
  for (const m of code.matchAll(/action\s*:\s*['"]appupdate['"][^}]*?op\s*:\s*['"]([a-z]+)['"]/g)) {
    add(jsAppupdate, m[1], f);
  }
}

const fmtMap = (map) => [...map.entries()].sort().map(([k, v]) => `${k} (${[...v].join(',')})`).join('\n  ');

function assertCallsMatchManifest(label, map, items, { checkCallers = true } = {}) {
  const declared = new Set(namesOf(items));
  const unknown = [...map.keys()].filter((x) => !declared.has(x));
  assert.deepStrictEqual(unknown, [],
    `${label}: JS 用了清单里没有的 action/op：\n  ${fmtMap(new Map(unknown.map((k) => [k, map.get(k)])))}`);
  if (!checkCallers) return;
  const shouldCall = namesOf(items.filter((x) => x.callers.includes('js')));
  const missing = shouldCall.filter((x) => !map.has(x));
  assert.deepStrictEqual(missing, [],
    `${label}: 清单标了 callers:["js"] 但这些在 JS 里找不到调用点：${missing.join(', ')}`);
  // legacy 允许暂留调用点（例如 mpv fullscreen 仍由 Swift 分支调用），只锁 none/native
  const mustNotCall = namesOf(items.filter((x) => !x.callers.includes('js') && !x.callers.includes('legacy')));
  const forbidden = mustNotCall.filter((x) => map.has(x));
  assert.deepStrictEqual(forbidden, [],
    `${label}: 这些标了 none/native 但 JS 里仍有调用点（要么补调用点，要么改 callers）：${forbidden.join(', ')}`);
}

test('JS 顶层 action 字面量都在清单里，且标了 js 的都有调用点', () => {
  assertCallsMatchManifest('actions', jsActions, MANIFEST.actions);
});

test('JS 的 mpv 子操作都在清单里，且标了 js 的都有调用点', () => {
  assertCallsMatchManifest('mpvOps', jsMpv, MANIFEST.mpvOps);
});

test('JS 的 watch-win / appupdate 子操作都在清单里，且标了 js 的都有调用点', () => {
  assertCallsMatchManifest('watchWinOps', jsWatchWin, MANIFEST.watchWinOps);
  assertCallsMatchManifest('appupdateOps', jsAppupdate, MANIFEST.appupdateOps);
});

/* 额外的体检：JS 扫到的集合不为空，避免正则失效导致「空集 ⊆ 任何集合」的假绿 */
test('扫描结果非空（防正则静默失效）', () => {
  assert.ok(jsActions.size >= 15, 'jsActions 只有 ' + jsActions.size + ' 个，正则可能失效');
  assert.ok(jsMpv.size >= 8, 'jsMpv 只有 ' + jsMpv.size + ' 个，正则可能失效');
  assert.ok(jsWatchWin.size === 2, 'watch-win 子操作应扫到 open/close 两个，实际: ' + [...jsWatchWin.keys()]);
  assert.ok(jsAppupdate.size === 2, 'appupdate 子操作应扫到 check/install 两个，实际: ' + [...jsAppupdate.keys()]);
});
