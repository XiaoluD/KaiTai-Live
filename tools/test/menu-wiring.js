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

const swift = fs.readFileSync(MAIN_SWIFT, 'utf8');
// menuItem("标题", action: "名字") / menuItem("标题", action: "名字", key: …)
const actions = new Set();
for (const m of swift.matchAll(/menuItem\([^)]*?action:\s*"([^"]+)"/gs)) actions.add(m[1]);
// sendAction 走的菜单动作也可能直接写成字符串（自检里出现的）
for (const m of swift.matchAll(/sendAction\("([^"]+)"\)/g)) actions.add(m[1]);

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

const missing = [...actions].filter((a) => !registered.has(a)).sort();
const unused = [...registered.keys()].filter((a) => !actions.has(a)).sort();

console.log('main.swift 菜单动作 ' + actions.size + ' 个，网页登记命令 ' + registered.size + ' 个');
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
