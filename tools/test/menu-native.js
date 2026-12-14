'use strict';
/* 原生菜单的「编辑 / 窗口」两组闸门 —— 2026-12-13 判据**反向**了，看仔细。
 *
 * 历史（很重要，别照着老版本"修回去"）：
 *   macOS 上 WKWebView 里的 ⌘C/⌘V/⌘X/⌘A **不走网页事件**，走菜单栏动作
 *   （copy: / paste: / cut: / selectAll: 由 NSResponder chain 派发）。缺了「编辑」组，
 *   输入框按 ⌘V 什么都不发生 —— 网页收不到事件、控制台不报错、单测全绿。
 *   所以迁移时一度加过整组「编辑」菜单，并用这条闸门钉住（症状是「添加源对话框粘不进去」）。
 *
 *   但 2026-12-13 用户要求对齐原版菜单并明确说「**不要编辑菜单**」——原版根本没有这一组
 *   （Swift 版靠自定义 `EditingWebView.performKeyEquivalent` 兜住 ⌘C/⌘V，不需要菜单项；
 *   Tauri 的 WKWebView 由 wry 创建、拿不到那个子类，所以这组删掉就是**已知代价**：
 *   Tauri 壳里 ⌘V 粘贴会失效，Swift 壳不受影响）。
 *
 *   于是这条闸门反过来钉：**编辑组一旦回来，就说明有人把用户的要求改回去了**。
 *   「窗口」组则反过来：2026-12-13 我凭印象加过一组，注释里还写"原版是 7 个"，
 *   并为它写了下面这条**正向**断言（理由写的是"⌘M 是用户手指记着的系统快捷键"）。
 *   真相是原版 `buildMenu()` 一直是 6 组、根本没有窗口菜单 —— 也就是说那条断言
 *   不是在保护正确行为，而是在**锁死我的错误**：删掉错误实现时，测试反而报红。
 *   现在它反过来了：窗口组一旦回来，就是又有人拿"一般 macOS 应用该有什么"当依据。
 *
 * 教训一句话：断言只能钉**从源码读出来的事实**。拿常识当判据写下的断言，
 * 会把错误固化成"规范"，之后每次修正都要先过它这一关。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const MENU_RUST = path.join(ROOT, 'src-tauri/src/menu.rs');

const problems = [];
if (!fs.existsSync(MENU_RUST)) {
  console.log('❌ 找不到 src-tauri/src/menu.rs');
  process.exit(1);
}
const src = fs.readFileSync(MENU_RUST, 'utf8');

/** 从 `at` 处的 '(' 开始做括号配平，返回闭括号下标。 */
function matchParen(s, at) {
  let depth = 0;
  let inStr = false;
  for (let i = at; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (c === '\\') i++;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '(') depth++;
    else if (c === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** 取某个 `let <name> = Submenu::with_items(...)` 的整段源码。 */
function submenuBlock(name) {
  const re = new RegExp('let\\s+' + name + '\\s*=\\s*Submenu::with_items');
  const m = re.exec(src);
  if (!m) return null;
  const open = src.indexOf('(', m.index);
  if (open < 0) return null;
  const close = matchParen(src, open);
  if (close < 0) return null;
  return src.slice(m.index, close + 1);
}

// 1) 「编辑」组必须**不存在**（用户 2026-12-13 要求：原版没有这一组）
if (submenuBlock('edit')) {
  problems.push('menu.rs 里又出现了「编辑」子菜单 —— 用户 2026-12-13 明确要求删掉'
    + '（原版没有这一组；代价是 Tauri 壳里 ⌘V 失效，Swift 壳靠 EditingWebView 兜住）');
}

// 2) 「窗口」组必须**不存在**（原版 buildMenu() 只有 6 组：应用/播放/频道/显示/高级/关于）
const win = submenuBlock('win_menu');
if (win) {
  problems.push('menu.rs 里又出现了「窗口」子菜单 —— 原版没有这一组（读 main.swift 的 buildMenu() 数的）'
    + '；⌘M 在原版同样不生效，所以这不是"退步"而是"对齐"');
}

// 3) 顶层必须正好 6 组。个数断言放在这里是因为它最容易被下一次"顺手加个菜单"破坏 ——
//    名字断言在 tauri-shell.sh 里（真机读菜单结构），这里管静态源码。
const mount = /Menu::with_items\(\s*app\s*,\s*&\[([\s\S]*?)\]\s*,?\s*\)/.exec(src);
if (!mount) {
  problems.push('找不到 `Menu::with_items(app, &[...])`，无法确认顶层菜单');
} else {
  const tops = mount[1].split(',').map((x) => x.trim()).filter(Boolean);
  if (tops.length !== 6) {
    problems.push('顶层菜单应为 6 组，实际 ' + tops.length + ' 组：' + tops.join(' / '));
  }
}

if (problems.length) {
  console.log('❌ 原生菜单闸门未通过：');
  problems.forEach((p) => console.log('   ' + p));
  process.exit(1);
}
console.log('✅ 原生菜单：顶层 6 组，无「编辑」（用户要求）、无「窗口」（原版就没有）');
