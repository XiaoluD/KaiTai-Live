---
area: ui
type: fix
since: v1.9.12
---

影院模式三件：窗口可以拖动；底栏向左加宽 1/4；底栏上沿压到画面上做模糊。

- **影院拖动窗口**：影院布局把 `#topbar`（classic 唯一挂 `data-tauri-drag-region` 的元素）整个
  `display:none`，而 wry/Tauri 的 drag.js 只在 `composedPath[0]` 带属性时触发 `start_dragging`
  → 影院下没有任何拖动命中目标。现在由 `web/js/00-tauri-bridge.js` 的 `markDragRegion()`
  追加一条透明 `div#ktDragStrip[data-tauri-drag-region]`，CSS 只在影院显示（`position:fixed; top:0;
  left:max(var(--rail-w),64px); right:0; height:52px; z-index:3`），`body.fs-mode` 隐藏。
  classic 下 `display:none`，仍走顶栏。
- **底栏加宽 1/4**：`html[data-layout=cinema]` 新增
  `--ub-left: max(0px, calc(max(var(--rail-w),64px) - (100vw - max(var(--rail-w),64px)) * 0.25))`；
  三处消费方（`.stage::after` 底带、`.stage::before` 氛围光、`.nowbar` 内容）统一改读 `var(--ub-left)`。
  实测 1380×935、rail 296：左界 25px、宽 1355（原 296/1084 → 加宽 271 = 1084×25%）；收起侧栏
  （`--rail-w:0` → max=64）同样按公式外扩。
- **上沿模糊**：`.nowbar::before` 向上探出 28px（`top:-28px; height:calc(100% + 28px)`）压到视频下沿，
  `-webkit-backdrop-filter/backdrop-filter: blur(16px) saturate(1.15)`，`mask-image` 从顶透明渐入
  （0%→42%）到全强度；`z-index:-1` 在 `.nowbar` 栈内不挡内容。上一版只盖 nowbar 自己 48px
  （背后是纯色底板）等于没糊，这一版才真正糊到下方的原生视频层（WKWebView 的 backdrop-filter
  可采样其下方原生 NSView 画面，已用独立实验 `/tmp/blurtest.swift` 验证：清晰条纹区 r=42..255，
  模糊区 r=152 恒定）。
- **验证**：`bash tools/test/run.sh` 全绿；用独立 WKWebView 加载真实页面（stub `__TAURI_INTERNALS__`、
  切 `layout=cinema`）实测计算样式：`#ktDragStrip` display=block/fixed/z=3/rect=(296,0,1084,52)、
  `elementFromPoint(838,26)` 栈顶即 `#ktDragStrip`；classic 下 display=none 且 `#topbar` 照旧带属性；
  底栏 `--ub-left`/`.nowbar`/`::after`/`::before`/`::before` 计算值全部如上。
  ⚠️ 真机拖动与肉眼观感待解锁后确认（验证期间系统锁屏）。
