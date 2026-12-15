---
area: ui
type: change
since: v1.9.12
---

设置 → 外观的「应用图标」改为浅色 / 深色两行同屏、各选各的（用户：「应用图标的选择其实是可以同时设置的，没必要在浅色和深色之间去做切换」）。

- 原来是 4 格 + 缩略图随当前明暗换图 + 浅深共用一个 `settings.appIcon`；要挑另一明暗的图
  得先切主题。现在同屏两行：**应用图标 · 浅色**（4 格浅色图，`#setAppIconLight`）与
  **应用图标 · 深色**（4 格深色图，`#setAppIconDark`），8 张缩略图同时可见。
- `web/js/01-settings.js`：`appIcon` 拆成 `appIconLight` / `appIconDark`（均默认 `'g1'` 满屏大鱼）；
  旧配置只存过 `appIcon` 的自动迁移到两键并删除旧键（实测 `{appIcon:'g2'}` → 浅深都 `g2`，
  保存后 localStorage 只剩新键）。
- `web/js/17-settings-ui.js`：`seg('setAppIconLight','appIconLight')` + `seg('setAppIconDark','appIconDark')`；
  `syncAppIconThumbs()` 不再读主题，按 `data-icon="gX-light|gX-dark"` 静态填 8 张 128px 缩略图；
  `pushDockTheme()` 按当前明暗取对应键的下标下发 `{action:'theme', dark, pick}`（原生 dock.rs /
  bridge.rs 协议不变）。非当前明暗那一栏改动只存不即时下发，切到该明暗时生效。
- `SettingsDrawer.vue` 拆两行（默认浅色 20 浅水气泡 + 左上柔光 / 深色 03 松石墨绿 + 左上柔光），
  `theme.css` 复用 `.seg.icon-seg`；重建 vendor（b-drawers.js 36.17kB、b-theme.css 107.02kB），
  重写 drawers.json 基线（settingsScrim 316→332 节点，合计 463）。
- 真机验证：浅色下点浅色行「经典」→ Dock 立刻变 18 水波米白（254,248,237）；再点深色行
  「像素小丑鱼」Dock 不变；切深色 → Dock 变 13 深海微光（22,41,57 + 橙 238,129,77）；恢复默认后
  浅色 Dock 回 g1 浅水气泡（233,245,248 + 橙 187,86,41）。
