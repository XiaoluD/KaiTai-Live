'use strict';
/* 菜单接线校验：main.swift 的 buildMenu 里每个 menuItem(action: "X")，
   网页侧必须有一个 cmds.on('X', …)。

   这是「三步法」里最容易漏的一步，漏掉的症状是菜单能点但什么都不发生，
   而且 sendAction 返回 true、evaluateJavaScript 不报错 —— 只能靠静态比对发现。 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const JS_DIR = path.join(ROOT, 'web/js');
const MAIN_SWIFT = path.join(ROOT, 'mac-app/main.swift');
// Tauri 2 壳的菜单（2026-12-13 迁移）：action id 从 Rust 侧出，
// 同一份「菜单能点、网页没登记」的风险一模一样，所以一起扫。
const MENU_RUST = path.join(ROOT, 'src-tauri/src/menu.rs');

const swift = fs.readFileSync(MAIN_SWIFT, 'utf8');
// menuItem("标题", action: "名字") / menuItem("标题", action: "名字", key: …)
const actions = new Set();
for (const m of swift.matchAll(/menuItem\([^)]*?action:\s*"([^"]+)"/gs)) actions.add(m[1]);
// sendAction 走的菜单动作也可能直接写成字符串（自检里出现的）
for (const m of swift.matchAll(/sendAction\("([^"]+)"\)/g)) actions.add(m[1]);

// Rust 侧：MenuItem::with_id(app, "id", …) / CheckMenuItem::with_id(app, "id", …)
let rust = '';
if (fs.existsSync(MENU_RUST)) {
  rust = fs.readFileSync(MENU_RUST, 'utf8');
  for (const m of rust.matchAll(/(?:Menu|CheckMenu)Item::with_id\(\s*app,\s*"([^"]+)"/g)) {
    actions.add(m[1]);
  }
}

/* Rust 自己处理、**不进网页命令表**的那批（menu.rs 的 `handle_native`）。
 *
 * 2026-12-13 这道闸门在 Tauri 壳上第一次跑就报了 4 个"点了没反应"：
 *   fullscreen / openurl / recfolder / reload
 * 全是误报 —— 它们的实现就在 Rust 里（重载走 eval、全屏走 set_fullscreen、
 * 录制文件夹开 Finder、openurl 取完直链交给系统浏览器），网页压根没有对应命令，
 * 也没有理由有：网页 API 既开不了 Finder 也改不了窗口全屏。
 *
 * 从 `handle_native` 的函数体里读 `"id" =>` 分支，而不是在脚本里再抄一份名单 ——
 * 抄一份就多一处会忘记同步的地方，这正是上面那道顶层断言翻车的同一种病因。
 * 读不到这个函数时集合为空，结果是**多报**（false positive），比漏报安全。 */
function rustNativeHandled(src) {
  const at = src.indexOf('pub fn handle_native');
  if (at < 0) return new Set();
  let i = src.indexOf('{', at);
  if (i < 0) return new Set();
  let depth = 0;
  const start = i;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) break;
    }
  }
  const body = src.slice(start, i);
  const set = new Set();
  // 只认行首的 `"id" =>`，避开 eval 里那些 JS 字符串
  for (const m of body.matchAll(/^[ \t]*"([a-z][a-z0-9-]*)"[ \t]*=>/gm)) set.add(m[1]);
  return set;
}
const nativeHandled = rust ? rustNativeHandled(rust) : new Set();

const registered = new Map(); // name -> file
// 只认「行首就是 cmds.on('小写-带连字符')」的真实登记。
// 不这么严会把注释和报错文案里的示例（'cmds.on(' + name + ')'）当成登记。
const ON_RE = /^\s*cmds\.on\('([a-z][a-z0-9-]*)'/;
for (const f of fs.readdirSync(JS_DIR).filter((x) => x.endsWith('.js'))) {
  const lines = fs.readFileSync(path.join(JS_DIR, f), 'utf8').split('\n');
  for (const line of lines) {
    const t = line.trimStart();
    if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) continue;
    const m = ON_RE.exec(line);
    if (!m) continue;
    if (registered.has(m[1])) {
      console.log('重复登记: ' + m[1] + ' 在 ' + registered.get(m[1]) + ' 与 ' + f);
    }
    registered.set(m[1], f);
  }
}

const missing = [...actions].filter((a) => !registered.has(a) && !nativeHandled.has(a)).sort();
// 登记了但菜单里没有的，nativeHandled 里出现的也算「菜单有」——
// 否则这些原生项会在下面被当成"多余的网页命令"再报一次，等于换个地方误报。
const unused = [...registered.keys()].filter((a) => !actions.has(a) && !nativeHandled.has(a)).sort();

console.log('main.swift + menu.rs 菜单动作 ' + actions.size + ' 个，网页登记命令 ' + registered.size + ' 个');
if (nativeHandled.size) {
  console.log('Rust 自己处理（不进网页命令表，无需 cmds.on）：' + [...nativeHandled].sort().join(' / '));
}
if (missing.length) {
  console.log('\n❌ 菜单有、网页没登记（点了没反应）：');
  missing.forEach((a) => console.log('   ' + a));
}
if (unused.length) {
  console.log('\n⚠️ 网页登记了但菜单里没有（可能是快捷键/自检专用，确认下）：');
  unused.forEach((a) => console.log('   ' + a + '  ← ' + registered.get(a)));
}
if (!missing.length && !unused.length) console.log('\n✅ 菜单动作与命令登记一一对应');
process.exit(missing.length ? 1 : 0);
