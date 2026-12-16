---
area: ui
type: feature
since: v2.0.1
---

节目指南融合进主界面：像设置页（SET-VIEW）一样成为主界面里的一个视图，不再盖在居中的全屏遮罩上。

- 开关与形式：`body.guide-view` 时 `#epgGridScrim` 从全屏遮罩改成停靠在顶栏下、频道栏右侧的内容区（`top:52px; left:var(--rail-w); right:0; bottom:0`，底色换主界面底色、不再压暗）。顶栏与频道栏原地不动，视频继续播；`#guideRoot` 与旧单面板 `.epg-grid-panel` 都铺满内容区并去掉圆角/阴影。
- 两条入口一致：`openGuide({})`（工作区）与 `openEpgGrid()` / `egEntry()`（`guideAI=false` 的旧单面板）都走视图态；关闭（× / Esc / `hideAllDrawers` / 切台）统一在 `00-core` 的 `closeDrawer('epgGridScrim')` 里摘类名并复位侧栏节目指南键的 `aria-pressed`，侧栏键经 `body.guide-view #rail [data-guide]` 高亮为当前页。
- 视图互斥：打开设置视图时自动收走节目指南视图，打开节目指南时自动收走设置视图（两边都只走 `closeDrawer`，不新增 17↔85 的文件级依赖）。
- 响应式与布局沿用 SET-VIEW 规则 4：≥1100 与频道栏并排；641–1099 频道栏让位、节目指南从左边 0 起独占；≤640 全屏；影院布局让开 64px 图标轨与浮层侧栏（侧栏收起时退到 64px）。
- AI 管家栏默认仍为展开（`settings.guideAiCol` 默认 true，折叠状态照旧记住）。
- 基线：合入 `feat/settings-view` 后在其上叠加；`face-style-drawers` 基线按新视图几何重采（epggrid 步 60 个元素），`drawers.json` 结构基线不变（视图化只动 body 类名/aria 与 CSS）。
- 验证：单测 164 例（含 setview 4 例）；冒烟 `guide-workspace.js` 增补视图几何、互斥、窄屏让位、旧单面板视图态断言；全量 `run-web.sh` 30 项通过。
