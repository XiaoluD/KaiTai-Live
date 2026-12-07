'use strict';
/* ===== 原生菜单栏 → 网页 的入口 =====
 *
 * main.swift 用 evaluateJavaScript 调 `window.__kaitaiMenu(action)`，
 * action 就是 buildMenu 里 menuItem(action: "同名") 的那个字符串。
 *
 * 本文件只做一件事：把 action 转成一次命令执行（cmds.run）。
 * 具体动作由各功能文件自己 `cmds.on('名字', 函数)` 登记（见 05-bus.js 的 cmds）。
 * 这样入口不需要认识任何模块，加一个菜单项也不会再牵动这个文件。
 *
 * ⚠️ 新增/改名菜单项现在只需两步：
 *    ① main.swift 的 buildMenu 里加 `menuItem("…", action: "cmdName")`
 *    ② 对应功能文件里 `cmds.on('cmdName', 处理函数)`
 * 漏掉 ② 的症状是「菜单能点、什么都不发生」——为了不静默，这里查不到命令会写一条
 * jslog 到 native 日志。改完跑 `IPTV_MENU_ACT=1 <app>` 做端到端自检，
 * 判定标准是**网页状态真的变了**（报告在 ~/Library/Application Support/KaiTai/selfcheck.txt）。
 */

window.__kaitaiMenu = function (action) {
  // 容错：原生侧历史版本传的是数组 ["fav"]，统一拆成字符串，
  // 免得两边签名对不上时「什么都不发生」又没有任何报错（2026-11-30 踩过）
  if (Array.isArray(action)) action = action[0];
  if (!action) return;

  if (cmds.run(action)) return;

  // 没登记：大声记一笔，别让它变成无声的空点击
  const msg = 'menu: 未登记的命令「' + action + '」（main.swift 有菜单项但没人 cmds.on）';
  if (typeof console !== 'undefined') console.warn('[KaiTai] ' + msg);
  try {
    if (typeof nativeBridge !== 'undefined' && nativeBridge && nativeBridge.postMessage) {
      nativeBridge.postMessage({ action: 'jslog', msg });
    }
  } catch (e) { /* 日志通道失败不影响菜单本身 */ }
};

/* 自检辅助：列出当前已登记的命令名。菜单项与命令名对不上时一眼看出来 */
window.__kaitaiCmdNames = function () {
  return cmds.names();
};
