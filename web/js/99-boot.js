'use strict';
// EPG 静默预载：频道行「正在播」需要节目单（TTL 30 分钟，boot 起跑与源加载并行）。
// 到位后无需整列表重渲——ticker（startProgTicker，30s 一轮）下一轮自动把行补上。
if (typeof loadEpg === 'function') loadEpg().catch(() => {});
// 挂交互绑定（2026-12-08）：50-bindings.js 现在只声明、不执行，
// 这一行之前页面上所有按钮都是死的。跑在 boot() 之前，保证首帧就绪。
bindAll();
boot();
