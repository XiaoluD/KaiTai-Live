---
area: ui
type: fix
since: v1.9.12
---

拖窗口边框放大缩小时，播放画面和界面是同一帧跟手的，不再"慢半拍拖过去"。

- 根因不是某一跳慢，而是整条链路都是异步的：`getBoundingClientRect` → `postMessage`
  （跨进程 + JSON）→ bridge 分支 → `run_on_main_thread`（再排一次队）→ `setFrame:`。
  网页每帧报新矩形，原生每帧追**上一帧**的位置；再叠上 `>1.0` 的阈值丢掉亚像素，
  原生视图等于一格一格跳。
- 改法一（主修）：给画面视图设 `autoresizingMask = WidthSizable|HeightSizable`
  （四边距固定、宽高吸收）。窗口 resize 时 AppKit 在**它自己那次 layout 里**重排视图，
  零跨进程、零排队，和标题栏、网页同一帧落地。运行时 `mask=18` 已在 tick.log 里核实。
- 改法二：网页改报**四边内缩量**而不是绝对矩形。内缩量在窗口缩放时是不变量
  （实测 640→1280 宽度下恒为 l296 t52 r0 b60），所以拖边框期间一次 `postMessage`
  都不用发；原生拿内缩量换算时**现量宿主尺寸**，即使收到上一帧的消息也算得对。
- 改法三：`on_main_thread()`（`pthread_main_np`）—— 网页命令进来才排队，
  已经在主线程（窗口 resize 回调）就直接落地，省掉那一轮 runloop 等待。
- 另外两处：`setFrame:` 包进 `CATransaction` 关掉隐式动画（默认 0.25s 会让画面"滑"过去，
  和窗口硬切完全不搭）；resize / ResizeObserver 全部 rAF 合帧，一次拖动只量一次
  `getBoundingClientRect`。阈值 1.0 → 0.5。
- 窗口 resize 时仍保留一条补正（内缩量真的变了：窄屏断点上 nowbar 换行、侧栏收条）。
  它平时是空转、不落日志，一旦落日志就说明 autoresizing 没兜住，是有用的信号。
