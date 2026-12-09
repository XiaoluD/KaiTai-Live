---
area: ui
type: fix
since: v1.9.2
---

Dock 里的应用图标和界面顶栏的 logo 一直是上下颠倒的（LIVE 徽章却是正的，一眼就看出歪）。

**根因**

`mac-app/icon/make-badge.swift` 画底图前先做了一次 `translate(0,H) + scale(1,-1)`，注释写着「用翻转坐标，保持正向」。但 `CGBitmapContext` 本来就是 y-up，`CGImage` 直接 `draw` 进去已经是正的——这一翻把整块底图上下颠倒；而徽章文字是在 `restoreGState()` 之后按 y-up 画的，所以字是正的，凸出来看就是「倒着的 logo 挂一个正的 LIVE」。

**修复**

- 去掉那两次变换，注释写清「这里不能翻」。
- 重生成 `icon-live-1024.png` / `icon-live.iconset`（含 @2x 全套）/ `icon-live.icns`，以及 `web/icons/icon-192.png`、`icon-512.png`——顶栏 brand 和授权页 logo 用的就是这两个网页图标，之前也是倒的。

**怎么验证的（没靠眼睛）**

拿母版 `icon-1024.png` 做基准算像素差：

| 对比 | 修前 | 修后 |
|---|---|---|
| `icon-live-1024` vs 母版 | 21.62 | **6.23**（残差只剩右下角徽章那块面积） |
| 包内 `Resources/icon.icns` 首帧 vs 母版 | 21.62 | **6.23** |
| 母版 `icon.icns` vs `icon-1024` | — | 0.00 |

最后一行是关键反证：没走角标流水线的那份 icns 与母版完全一致，说明母版本来是正的，翻只翻在角标脚本里。

系统图标有缓存，装完新版本如果 Dock 仍是旧图，`killall Dock` 一下。
