---
area: ui
type: improvement
since: v2.0.1
---

节目指南工作区交互四项调整（2026-12-16，用户反馈）：

- **入口切换**：侧栏「节目指南」按钮 / 菜单与快捷键 `epggrid` 再点一次收起工作区回主界面（`88` 新增 `toggleGuide`，`85 egEntry` 同改；`Sidebar.vue` 的 `openGuidePanel` 优先调它，`docs/vue-globals.json` 补登记）。
- **AI 管家栏可拖拽调宽 + 折叠**：AI 栏右缘加 `#guideResizer` 把手（pointer 拖动实时改 `--guide-ai-w`，范围 240–680px 且不超过工作区 60%；←/→ 微调 16px；双击折叠）。宽度松手写入 `settings.guideAiW`（默认 0 走 CSS 响应式默认宽度），重开保持；折叠仍写回 `settings.guideAiCol`。
- **AI 栏头部设置齿轮 → 折叠按钮**：去掉 `#gapSetBtn`（⚙ 跳设置），换成 `#gapFoldBtn`（collapse 图标）折叠 AI 栏；AI 接口配置仍从顶栏齿轮 → 设置 → 连接进入。
- **预约节目表行宽按时长缩放**：行宽 `calc((100% - 缩进) * ratio)`，`ratio = clamp(时长 / 90 分钟, 0.34, 1)`（90 分钟及以上满格、45 分钟半格、短节目保底 34%），梯次缩进与长片名换行完整显示不变。
- 测试：`tools/smoke/guide-workspace.js` 新增 5c 行宽比例、5d 头部折叠按钮、入口切换、拖拽宽度/持久化/双击折叠断言；`guide-ai.test.js` 无改动（164 例仍全过）。
