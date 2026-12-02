'use strict';
// EPG 静默预载：频道行「正在播」需要节目单（TTL 30 分钟，boot 起跑与源加载并行）。
// 到位后无需整列表重渲——ticker（startProgTicker，30s 一轮）下一轮自动把行补上。
if (typeof loadEpg === 'function') loadEpg().catch(() => {});
boot();
