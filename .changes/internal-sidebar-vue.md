---
area: internal
type: refactor
since: v1.9.3
---

无用户可见变化（侧栏分类行、频道卡片、页脚计数、收藏星标、密度、整体长相全和之前一致）。
B 版迁移第二步：侧栏的 DOM 改由 Vue 渲染，标记源在 `web-next/src/components/Sidebar.vue`
（+ `ChanLogo.vue`），构建产物 `web/vendor/b-sidebar.js`（5.93KB / gzip 2.46KB）。

为什么这一步比顶栏难：侧栏是全站交互最密的一块——分类切换、搜索过滤、收藏、键盘上下切台、
数字台号、节目进度条、30s 一次「正在播」刷新全压在这两个列表上。所以这次不做整块搬迁，
而是**算/画彻底分开**：

- **算**留在 `web/js/31-sources-ui.js`：`railModel()` 出分类行（含选中态兜底），
  `listModel(q)` 出卡片行。两者都是纯数据，认识 `state`/EPG/收藏但不碰 DOM；`listModel` 顺手把
  `state.visibleRows` 写成与 DOM 同序（键盘切台和数字台号读的就是它）。
- **画**归 `Sidebar.vue`：只把模型摊成 DOM。
- **通知**走版本号订阅：`renderGroups()` / `renderList()` 保留原名但只 `bumpSideRender()`，
  旧代码几十处调用点一行没改。

不把 `state` 包成 `reactive()` 的原因：它是旧模块持有的裸对象，包成 Proxy 也观察不到旧代码对
**原引用**的写入。版本号 + 订阅是唯一能零改动接上的做法。

顺带修掉一个存量 bug：`40-playback.js` 切台时用 `el.dataset.url` 比高亮，但 `.chan` 上根本没有
`data-url`，等于「每切一次台把全部高亮清光」。现在改由 `channel:changed` 订阅重算，实测唯一
`.chan.on` 正确跟随。

守门与踩坑：

- 新增 `tools/smoke/sidebar.js`（23 条断言，已挂 `run-all.sh`）：分类行与 `railModel()` 逐项一致、
  卡片数与顺序 = `listModel()`、`state.visibleRows` 同序同量、搜索 30→22→30、收藏计数 0↔1、
  `↓` 键换台、分类兜底、密度 48→40→48、进度条 0–100%、无 pageerror。
- **`#count` 不能再被直写**：`06-sources.js` / `20-pwa-boot.js` 里 3 处「聚合中 / 未解锁 / 失败」
  文案原来直接写 `$('count').textContent`，现在会被下一次 patch 抹掉；让下层去调 UI 层函数又会造出
  `06-sources → 31-sources-ui` 的文件级环。新增事实事件 `EV.uiCount`（`ui:count`），下层只广播事实，
  怎么显示归 UI 层决定——分层契约仍然成立。
- **不要靠时间猜脚本顺序**（真 bug，会偶发）：初始化第一版写的是 `setTimeout(init, 0)`。
  阻塞脚本**等网络**的空档里主线程空闲、定时器照跑，`init` 就可能抢在 `31-sources-ui.js` 与
  `32-prefs-domain.js` 之间执行——`railModel` 有了、它依赖的 `categoryOrder` 还没有，抛
  `ReferenceError`，侧栏永久停在「加载中…」。全量冒烟（7 个 Chrome 连发）偶发三套一起红、单跑又绿。
  改成 `ready()` 四符号判定 + `window load` 确定性信号 + 16ms 轮询兜底 + `inited` 幂等闸。
- 新增 `tools/smoke/sidebar-race.js` 专门盯这个竞态：给 `31` / `32` 各加 300ms 延迟，把空档从
  毫秒级放大到百毫秒级。旧写法在该条件下必挂（实测 0 行），新写法必过，已挂进 `run-all.sh`。
- `#updStatus` / `#updSourcesBtn` / `#settingsBtn` 用 `v-once` 交给旧代码直写（`35-source-panel-ui`
  写状态、`17-settings-ui` 顶层挂监听），Vue 不接管，避免和旧写入打架。
