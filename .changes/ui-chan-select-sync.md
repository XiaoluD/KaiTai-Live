---
area: ui
type: fix
since: 待发版统一
---

Windows：修复中间栏「频道选中态与正在播放频道不符」

- 根因：鼠标点过一行频道卡后再按 ↑/↓（或数字键台号）换台，只有播放状态变了，DOM 焦点仍留在最初点的那一行；一旦按过方向键，Chromium 切到键盘模态，给那一行画 2px 实心品牌色焦点环（`outline-offset:-2px`），而当时 `.chan.on` 只有品牌 5% 淡底 + 55% 描边，比焦点环淡得多 → 画面里两行都像「选中」（真机截图：焦点框停在 CCTV5+，置顶卡与画面却是 CCTV12）
- 焦点跟着播放行走（`web-next/src/components/Sidebar.vue`）：切台后若焦点原本就在频道列表里（`.chan`），随 `.on` 行一起滚进视野并 `focus({ preventScroll: true })`；焦点在搜索框 / 抽屉时不抢
- 选中态加重（`web-next/src/theme/theme.css`）：`--chan-on-bg` 品牌 5%→11%、`--chan-on-edge` 55%→70%，`.chan.on::before` 加左侧 3px 品牌竖条（网格形态已有 `::after` 竖条，`.grid-mode .chan.on::before` 关掉不重复）；非选中行的键盘焦点环改为品牌 45% 淡环，不再盖过正在播放行
- 新回归 `tools/smoke/chan-select-sync.js`（已进 `tools/smoke/run-web.sh` 清单）：点第 2 行 → ↓×3 → 播放行、焦点行都在第 5 行，且底色差 ≥10、台名加粗 ≥600、左侧 3px 竖条、Live 角标、置顶卡台名一致
