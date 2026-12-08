---
area: internal
type: refactor
since: v1.9.1
---

无用户可见变化（纯内部重构）。把源/EPG 那两个 700+ 行的文件按「谁在用」拆开，
拆完文件数 17 → 22，双向依赖仍是 0 对。

## 30-sources-domain.js（771 → 373 行）

| 新文件 | 内容 |
|---|---|
| `32-prefs-domain.js`（175） | 收藏/历史/偏好：`toggleFav`/`recordHistory`/`categoryOrder`/`historyRows`、`prefs` 落盘 |
| `33-epg-domain.js`（166） | 节目单数据：`fetchEpgOne`/`loadEpg`/`epgAlias`/`epgListFor`/`nowProgram` |
| `34-catchup-domain.js`（66） | 回看：`catchupUrl` 模板、`catchupProbe` 探测与缓存 |

`pad2`/`hm`/`stamp` 三个时间格式化下沉 `00-core.js`（30 与 60 都在用）——
这一步让 domain 分片之间**零引用**，`32`/`33`/`34` 谁都不认识谁。

## 31-sources-ui.js（704 → 249 行）

| 新文件 | 内容 |
|---|---|
| `35-source-panel-ui.js`（251） | 源管理面板：`renderSourceList`/`bindSourceManager`/更新与外链按钮 |
| `36-epg-ui.js`（209） | 节目单面板与时间线：`renderEpg`/`epgTimelineHtml`/`setupEpgPanel` |

31 只剩分类栏 + 频道列表 + 当前节目条，**末尾仍是唯一重画入口（4 个订阅）**。

## 拆出来两个问题，都已修

- **订阅块被复制**：切最后一个函数时切段一路吃到文件末尾，把顶层的
  `bus.on(EV.sourcesReloaded, ...)` 也带进了 36，于是 `31 → 36` 与 `36 → 31`
  （`renderGroups`/`renderList`）同时成立，凭空多出一对双向依赖。切段一律用
  `Math.min(下一个函数起点, 订阅块起点)` 收口。
- **`layers.test.js` 的 domain/UI 常量指向单个文件**：拆完后 `epgListFor` 跑到 33，
  「只定义一次」那条断言按文件名匹配直接红。改成 `DOMAIN_FILES`/`UI_FILES` 整组扫描，
  断言口径变成「整组里恰好一次」——以后再加分片不用改测试。

## 验证

单测 41/41；文件级 22 文件 / 97 边 / 0 对双向；函数级环 4 个（全在白名单）；
`RUN-ALL: OK`（22 个脚本真跑，chanCount 30、pageerror 0，首屏 107ms）。
