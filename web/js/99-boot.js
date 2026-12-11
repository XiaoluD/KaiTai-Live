'use strict';
// EPG 静默预载：频道行「正在播」需要节目单（TTL 30 分钟，boot 起跑与源加载并行）。
// 到位后无需整列表重渲——ticker（startProgTicker，30s 一轮）下一轮自动把行补上。
if (typeof loadEpg === 'function') loadEpg().catch(() => {});
// 挂交互绑定（2026-12-08）：50-bindings.js 现在只声明、不执行，
// 这一行之前页面上所有按钮都是死的。跑在 boot() 之前，保证首帧就绪。
bindAll();
boot();

/* 启动态取证（2026-12-12 十九改）：用户报「打开应用就自己弹出提醒框、点 × 也关不掉」，
   但网页端复现不出来。这里在 boot 跑完之后记一行：五个抽屉此刻的属性与计算样式。
   配合 00-core 的 recordNotifyOpen（每次打开记调用栈），两条一起写进 tick.log：
     · 启动那行就是 hidden=false  → HTML/样式层的问题（谁也没碰它）
     · 启动 hidden=true 而后有 notify-open 行 → 有代码中途打开了它，栈就在那行里 */
(function () {
  try {
    const snap = () => ['notifyScrim', 'settingsScrim', 'aiScrim'].map(function (id) {
      const el = document.getElementById(id);
      if (!el) return id + ':missing';
      return id + '=' + (el.hidden ? 'hidden' : 'shown') + '/' + getComputedStyle(el).display;
    }).join(' ');
    const log = function (tag) {
      ktLog('boot[' + tag + '] ' + snap() + ' v=' + (window.__appVersion || '-')
        + ' file=' + (location.protocol === 'file:'));
    };
    log('now');
    window.addEventListener('load', function () { setTimeout(function () { log('load+1s'); }, 1000); });
  } catch (e) { /* 取证失败不许影响启动 */ }
})();
