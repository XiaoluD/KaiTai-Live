---
area: ui
type: feature
since: v2.0.1
---

「节目指南」升级为工作区：左侧 AI 管家对话栏 + 中间节目单（分类下拉、粗/细粒度、翻日、选中节目条），底部独立「预约节目表」。

- 入口：侧栏「节目指南」、顶栏 AI 按钮、菜单 `epggrid`/`ai` 都按 `settings.guideAI` 分发——开时进工作区，关时回退旧的单抽屉（`openEpgGrid()` / `openAiDrawer()` 旧语义不变，冒烟与快照仍依赖）。
- 工作区复用 `#epgGridScrim`，旧 `.epg-grid-panel` 加 `.guide-legacy-off` 隐藏，`#egScroll/#egDetail` 在旧面板与新 `.guide-gridwrap` 之间搬家（节点不克隆）；`#guideRoot` 惰性创建，不改动 `#topbar/#rail/#screen` 节点契约。
- AI 栏（`87`）：372px（≤1360 收窄至 344/320/296px，≤960 280px），可折叠并写回 `settings.guideAiCol`；已打开时再点 AI 入口只展开并聚焦输入框，不重开不重绘；状态点在线/未配置按 `aiCfg` 显示。
- 节目单：分类下拉只用现有分类且首项为「全部频道」（不新增分类）；≤60 行上限提示；切分类保留滚动与选中（跨分类时选中条标注「当前分类下不显示」）；空分类给空态三件套 + 「查看全部频道」；「现在」把 now 线滚进视口；选中块高亮、`.booked` + 「约」角标随预约状态增删。
- 预约节目表（`86`）：独立面板在节目单下方，按开播时间升序排列，每行向右递增缩进 `min(i,4)×18px`，长片名完整换行显示不截断；每行显示起止与时长、频道、✕ 取消；「清空」写库并 toast。
- 分享码：本机生成 `MT-XXXX-XXXX` 格式分享 ID 与 `mt_` + 24 位 Token（去掉易混字符），存 `kaitai-guide-share`（v=1，`server:null`），「重新生成」同时换 ID 与 Token 并保留 `createdAt`；点 ID 复制有兜底与 toast；说明气泡如实写明仅本机保存、尚未上传服务器。
- 预约域单点广播：`saveBook(list, meta)` 统一发 `bookChanged`（`meta.act` 为 add/remove/clear/sync，`silent:true` 只落盘），网格、预约表、AI 栏选中条、指令卡完成态四处订阅联动。
- 验证：`tools/smoke/guide-workspace.js`（已加入 `run-web.sh`，共 30 项）；`docs/vue-globals.json` 补 `openGuide`，`web/vendor` 产物重建。
