---
area: player
type: change
since: v2.0.0
skip: true
---

【试制】窗口缩放时让视频视图「也慢一帧」+ overscan 盖边：关掉视频视图的 autoresizingMask，
拖动期间由 `apply_rect_resizing` 排队到下一轮 + 右/上外扩 16pt，停下后网页回补精确矩形。

用户：「按你这个方式试试 —— 让视频视图也慢一帧，再用 overscan 遮住因此新露出的边。
这属于布局模型改动（要关掉 autoresizingMask、由 apply_rect 接管）。」

- **背景**（已实测，见 `mpv/mod.rs` render_loop 注释）：窗口放大时原生视频层先于
  WebKit 远程图层到新尺寸（网页 r2f −1~0ms，chrome 不掉队；是 WKWebView 远程图层的
  固有提交延迟），观感是「画面比界面先长出去」；缩小看不出来。
- **反方向**：`view.rs::attach` 里 `setAutoresizingMask: 2|16` → `0`；`apply_insets`
  加 `pad` 参数（只扩**右、上**两条边：AppKit 未翻转坐标系锚定左下，窗口变大时旧
  frame 缺的正是右边一条和上边一条；扩左/下只会在影院左栏的圆角外漏边）。
- **慢一帧**：`main.rs` 的 `WindowEvent::Resized` 改调 `p.apply_rect_resizing("窗口缩放", 16.0)`，
  `apply_rect_opts` 在 `defer=true` 时即使已在主线程也走 `run_on_main_thread`（下一
  runloop 轮次 = 下一帧提交）。外扩 16pt ≈ 1000pt/s 拖动一帧的位移。
- **收回外扩**：`web/js/10-mpv-pip.js` 的 `startMpvRectWatch` 挂 `resize` →
  `onMpvResizeEnd`（200ms 防抖）→ 清 `mpvLastRect` 强发一次 rect →
  原生 `set_rect` → `apply_rect`（pad=0）精确矩形。静止时画面构图与改前逐像素一致
  （外扩只在拖动期间生效，不永久裁画面）。
- **画中画**：autoresizing 关掉后 PiP 窗口缩放没人管，`Resized` 里 `label=="pip"` 调
  `p.fit_host()`（`view.rs::fit_host` 按 host bounds 铺满）。
- **验证（真机 1440×900，新二进制 7183232 B）**：
  - 启动：`[rect] 内缩 l296 t52 r0 b60 pad0 → 已落地（网页报点位）`、
    `首帧已上屏 … frame=(296,60 1144x788) host=1440x900 mask=0 onscreen=yes`；
  - `axresize` 连续改宽 1440→1700→1440：拖动期间每条 `[rect] … pad16 → 已落地（窗口缩放）`，
    停下 ~200ms 后 `[rect] … pad0 → 已落地（网页报点位）`；窗口回 1440×900。
  - 拖动中窗口截图（宽 1570）：视频右缘铺满窗口，无漏底条带、无错位。
- **回退**：`view.rs::attach` 那一行恢复 `2 | 16`，`main.rs` 恢复 `p.apply_rect("窗口缩放")`，
  JS 的 `onMpvResizeEnd` 监听可留可删；overscan 只在 `apply_rect_resizing` 传 pad>0 时生效。
- ⚠️ 观感（是否真的不「先长出去」）需要用户拖动窗口用眼睛验；日志与静态截图只能证明
  几何对了、没有漏底。
- ⚠️ **已被取代（2026-12-15 第二轮）**：这套「慢一帧 + overscan」在用户复验「视频仍快于界面」后撤除。
  原因：原生按实时窗口尺寸摆、网页层按旧页面拉伸，两边不是同一坐标系，拖慢一侧治不了相对位移。
  现方案见 `perf-live-resize-web-stretch.md`（原生几何改从同一份「已提交页面尺寸 C」派生，
  `pad`/`ApplyMode`/`RESIZE_OVERSCAN_NATIVE` 均已移除）。
