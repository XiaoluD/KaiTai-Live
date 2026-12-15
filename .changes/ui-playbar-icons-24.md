---
area: ui
type: change
since: v1.9.12
---

播放控制条（`.playbar`）的图标统一放大并垂直居中：按钮 36→40、图形 20→24（喇叭原 19→24）。

用户：「视频播放控制区图标，都同步放大一点（可参考 youtub 之类视频应用），并垂直居中对齐。」

- `.playbar .ctl` 36×36 → **40×40**，`.playbar .volwrap` / `.playbar #volico` 同步 36→40。
- 新增 `.playbar .ctl svg, .playbar #volico svg { width:24px; height:24px; display:block }`：
  `Screen.vue` 里 `<svg width="20">` 与 `10-mpv-pip.js` 里 `VOL_ON/VOL_OFF` 的
  `width="19"` 都是**内联属性**，CSS 同属性覆盖是允许且优先的（实测读回 24×24），
  但 SVG 是 inline 替换元素、带字体基线偏移 —— 不加 `display:block` 时
  flex 居中靠的是行盒而非盒子，放大后上下会差 1~2px。实测 `中心差y = 0.0`。
- `.playbar` 高度 80→84：`padding: 30px 14px 12px` + 40px 按钮。`--ub-h`（影院 48）未动。
- 未改 `.ctl.ctl-sq` 与 `body.touch` 触屏档（`body.touch .ctl.ctl-sq{width:36px}` 特异性低于 `.playbar .ctl`，无冲突）。
- 验证：无头 Chrome 跑临时探针（`--window-size=1500,1000`）→ `.playbar` 内
  `pause/retry/volico/fullscreen` 全部 `btn=40x40 svg=24x24 中心差y=0.0`，
  classic 与影院两种布局一致；闸门三闸全绿（TOKENS / B-VISUAL / ICONS）。
