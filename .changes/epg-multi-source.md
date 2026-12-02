---
area: epg
type: feature
since: v1.6.7
---

EPG 多源合并：同时加载所有源清单头声明的节目单（fanmingming + 老张 EPG + 112114），按频道键合并去重互补。频道键从 112 → 593，央视/卫视/凤凰/CHC 等主流频道覆盖显著提升；单源失效不再导致节目单全灭（fanmingming 永远兜底参与）。App 内置 /epgrelay 中继代理 http 源（私网黑名单防内网探测，公网放行），纯网页版自动跳过 http 源。

