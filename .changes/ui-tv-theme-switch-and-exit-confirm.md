---
area: ui
type: feature
since: v2.1.1
---

TV 模式里可以随时切主题了：按 M 弹出主题面板（原生 / 深色 / 影院 / TV），首页按 Esc 先问一句再退出。

- 主题面板：TV 任意状态下按 `M` 弹出四档主题（当前档标「当前」），`↑↓` 选择、回车立刻切换，`Esc` 或再按 `M` 关掉；鼠标直接点那一行也行。
- 退出确认：TV 首页按 `Esc` 先弹「退出 TV 模式？」（默认停在「否」，防误退）；`←→` 选 否/是、回车确认、`Esc` 留下。播放态第一次 `Esc` 仍只回首页，第二次才弹确认；选「是」回到进入 TV 前的主题。
- 首页与播放 HUD 的键位提示补上「M 主题」。
- **真机修复（2026-12-17）**：① 原生壳 TV 下 body 被刷成不透明底色，把垫在网页下方的 mpv 画面整块盖死（首页预览窗与播放态都「看不到画面」）→ TV 底色只对 `:not(.native)` 生效，原生沿用 `body` 透明 + `.screen` 100vmax spread 阴影；② 原生壳裸键把 Esc 只送 `window.__nemoKey`，其 Escape 分支漏了 `tvKey` → 真机 TV 里 Esc 全失效，已补上（`siOpen → closeTopDrawer → tvKey → fsMode`）。
- **键位调整（2026-12-17，用户反馈两条）**：① 全屏（播放态）按 `↑` / `↓` 不再弹换台界面，直接在当前分组里切上一台 / 下一台（OSD「已切到 X」、HUD 跟着换；回车 / `←` / `→` 才呼出换台抽屉）；② 预览模式（TV 首页大预览台）按 `←` 弹出分组浮层（左列与预览窗都认；预览窗回左列改由 `Esc`），选分组回车切换后预览窗跟着切到新组焦点台。首页 / 预览信息层 / HUD 的键位提示同步改（`← 分组`、`↑↓ 换台 · 回车 换台列表`）。
- **dev 壳缺 libmpv 的坑（2026-12-17 18:20，用户报「看浙江卫视时播放页镂空透明」）**：`tools/smoke/tauri-shell.sh` 重建 `/tmp/NemoDev.app` 时只放二进制与 plist、不带 `Contents/Frameworks/libmpv*.dylib` → 新进程 `embedded=false` → 网页退化成 `<video>`，原生壳里 `#screen` 整块透出桌面。脚本打包段已补 Frameworks（正式 bundle → `/Applications/小丑鱼.app`）；`probePlayers()` 在「原生桥在但 embedded=false」时落一行 `[boot] 原生壳但内嵌内核不可用…` 便于一眼判定。补库重签重启后 `[mpv] loadfile …channel4k2160p.m3u8` + `首帧已上屏 frame=(356,60 1072x776)` 恢复。
