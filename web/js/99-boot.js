'use strict';
// EPG 静默预载：频道行「正在播」需要节目单（TTL 30 分钟，boot 起跑与源加载并行）。
// 到位后无需整列表重渲——ticker（startProgTicker，30s 一轮）下一轮自动把行补上。
if (typeof loadEpg === 'function') loadEpg().catch(() => {});
// 挂交互绑定（2026-12-08）：50~53 四个绑定片只声明、不执行，
// 这一行之前页面上所有按钮都是死的。跑在 boot() 之前，保证首帧就绪。
bindAll();
// 影院四件套（2026-12-15）：? 浮层 / 控件 tooltip / 首启提示。
// 失败不许拖垮启动——这是增强层，不是播放链路。
try { if (typeof bindCinemaHelp === 'function') bindCinemaHelp(); } catch (e) { ktLog('cinema-help 挂载失败：' + e); }
boot();
// TV 模式（2026-12-17）：建 #tvRoot + 观察 data-layout；当前就是 tv 则直接挂上。失败不拖垮启动。
try { if (typeof initTvMode === 'function') initTvMode(); } catch (e) { ktLog('tv-mode 挂载失败：' + e); }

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

/* 启动动画摘除（2026-12-14）。
 *
 * 遮罩本身是纯 HTML+CSS（见 index.html 的 #boot 与 theme.css 的「启动动画」一节），
 * 这里只负责**在正确的时刻把它去掉** —— 三个触发源，先到先算：
 *   1. 原生首帧上屏（bus 的 play:firstframe）：这才是「可以开始看了」的真信号。
 *      用事件而不是轮询：轮询查不出"首帧到了"这件事，只能猜时间。
 *   2. <video> 的 playing：网页壳和浏览器里没有 mpv，__mpv 永远不会来，
 *      只挂 1 就会把这两种环境的遮罩留到超时。
 *   3. 2.6s 兜底：断网、源全挂、解码失败时，第一个信号可能永远不来。
 *      遮罩不能变成一块把人锁在门外的白板 —— 宁可早一点露出「正在连接…」，
 *      那个提示本来就有，而且它说得比遮罩更清楚。
 *
 * 为什么摘而不是 opacity:0：留一个全屏合成层在 DOM 里既占显存，又会吃掉整窗的命中测试
 * （下一次"某个按钮点不动"的排查会多绕一圈）。所以 transitionend 之后 remove()。
 * 兜底 400ms 必须留着：prefers-reduced-motion 下没有过渡，页面切到后台时 transitionend
 * 也可能不来 —— 只靠事件会留一块永远不会消失的遮罩。 */
(function () {
  var alive = function () { return document.getElementById('boot'); };

  function dismiss(why) {
    var el = alive();
    if (!el || el.dataset.gone) return;
    el.dataset.gone = '1';
    try { ktLog('boot[splash] 摘除：' + why); } catch (_) {}
    el.classList.add('gone');
    var drop = function () { var n = alive(); if (n && n.parentNode) n.parentNode.removeChild(n); };
    el.addEventListener('transitionend', drop, { once: true });
    setTimeout(drop, 400);
  }

  try {
    if (typeof bus !== 'undefined' && bus && typeof bus.on === 'function' && typeof EV !== 'undefined') {
      bus.on(EV.firstFrame, function () { dismiss('首帧'); });
    }
  } catch (_) { /* 订阅失败不许影响启动 */ }

  try {
    var v = document.getElementById('video');
    if (v && v.addEventListener) {
      v.addEventListener('playing', function () { dismiss('video playing'); }, { once: true });
    }
  } catch (_) {}

  setTimeout(function () { dismiss('超时兜底 2.6s'); }, 2600);
})();
