---
area: internal
type: refactor
since: v1.9.3
---

无用户可见变化（六个抽屉的长相 / 位置 / 尺寸 / 交互全部一致）。
B 版迁移第四步：`web/index.html` 里 440 行抽屉标记（六个 `div.settings-scrim`，含 115 个内部 id）
搬进 `web-next/src/components/drawers/*.vue`，一个产物 `web/vendor/b-drawers.js`
（29.22KB / gzip 6.87KB）挂六个点。`index.html` 从 33027 字节降到 8414 字节（−74.5%，
gzip 9721 → 3450），加上产物后总量净增约 500 字节 / 5%。

**外壳刻意留给 HTML**：`index.html` 保留
`<div class="settings-scrim" id="settingsScrim" hidden></div>`，组件只渲染它的**子节点**。
因为外壳上的 `hidden` 就是开关状态本身——`closeDrawer(id)` 干的事就是 `el.hidden = true`。
外壳节点连同 id/class/hidden 都由 HTML 持有，翻转作用的对象与迁移前是同一个节点。

模板是**脚本从 index.html 原样抽出来的**，不是手抄。439 行手抄必错一个 id 或 class，
而这类错误的表现是「面板能开但某项设置点了没反应」——冒烟里最难发现的一类。

守门：

- 新增 `tools/smoke/drawers-shape.js`（19 条，已挂 `run-all.sh`）：核心是**结构快照**，
  `tools/test/fixtures/drawers.json` 存了改造前六个 scrim 展开后的 372 个元素
  （depth / tag / id / class / hidden / 直接文本），迁移后逐节点比对，**0 处差异**。
  另验 id 无重复、六个抽屉各用真实打开函数能开能关、打开后旧代码确实把列表填上了、
  以及「旧代码能改写 Vue 渲染的 `.seg` 高亮」。
- `layers.test.js` 新增一条：六个 scrim 必须是空挂载点，且**从组件源码反向扫 id**
  （不硬编码那 115 个，组件加了新 id 闸门自动覆盖）。
- 几何证明：把 P3 版 `web/` 用 `git worktree` 拉出来同机对比，**2010 个元素位形 0 处差异**
  （rect ≤1px 容差；字号 / 前景 / 背景 / display / position 逐字相等）。
- 单测 69/69；首屏同机 median-of-6 交错采样：P3 232ms vs P4 241ms，**+3.7%**（噪声内）。
- 真机（App 9.9.9）：设置 ⌘, / 录制 ⇧⌘T / 预约 ⇧⌘B / 节目指南 ⇧⌘G / AI 点控制条，五个都能打开、
  内容渲染完整；一起看因本机未配 watchApi 按设计拒绝并 toast 提示（浏览器内注入端点后已验证可开）。

踩坑（都写进了 `docs/validation-map.md §2.6d` 与 `docs/B-MIGRATION.md` 的 P4 记录）：

- **`openDrawer` 根本不存在**，只有 `closeDrawer` 是通用的，打开一律各模块自己来。
  测试必须走真实入口，绕过它直接翻 `hidden` 等于没验。
- **`setSettingsOpen()` 不传参会静默不动**（幂等闸 `if (sc.hidden === !open) return`）。
- **用标题当 OCR 判据会被 tooltip 骗**：鼠标悬停顶栏按钮时 WKWebView 弹原生 tooltip，
  标题被读出第二次 → 「Esc 关不掉」全是假红。改用抽屉内容独有文字立刻转绿。
- **`closeTopDrawer()` 一次只关一个**，测试脚本开头要连按 Esc 清场。

顺带记录两个**既有问题**（P3 旧包同条件复测表现一致，不是本次引入）：
设置面板在 App 里 Esc 关不掉（浏览器里正常）；`⇧⌘A` / `⇧⌘W` 到不了 App 的快捷键拦截层。
