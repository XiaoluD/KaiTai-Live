# 视频几何模块化落地记录（2026-12-15）

对应方案页：`tools/video-geometry-module-plan.html`。
这一步解决两件事：

1. **现有问题**：放大窗口时黑色底板先放大、WKWebView 界面约 0.5s 后才跟上；
   拖动时画面追上一帧的界面位置，停下来构图还会永久偏 1~2%。
2. **隐藏耦合**：网页侧原来用 `ResizeObserver(#screen)` + `window.resize`
   + `window.scroll` + `setInterval(500)` + `resize` 尾部 200ms 回补共五路触发
   去追同一个矩形；以后改侧栏/影院/全屏，漏掉任一路就静默不同步。

## 契约（网页 ↔ 原生唯一接口）

网页只发一份几何契约：

```js
nativeBridge.postMessage({
  action: 'mpv',
  op: 'geometry',
  l, t, r, b,        // #screen 相对视口的四边内缩（CSS px，左上原点）
  vw, vh,            // 仅原生在宿主未入树时兜底
  epoch              // 布局形状版本号，单调递增
})
```

- **纯窗口缩放**：`l/t/r/b` 不变 → 网页不发消息；原生 `Resized` 自己跟手。
- **布局形状变化**（影院/收侧栏/nowbar/全屏/PiP 归位）：`epoch+1`，原生精确落地。
- **拖动 vs 静止**：`ApplyMode::Interactive` → `pad=16` 外扩、慢一帧；
  `ApplyMode::Settled` → `pad=0` 精确落地。模式只由原生窗口事件决定。

## 分层边界

| 层 | 文件 | 职责 |
|---|---|---|
| 网页测量/发布 | `web/js/10a-video-geometry.js` | **唯一** `ResizeObserver(#screen)`；rAF 合帧；按整数内缩量去重；发 `geometry + epoch`；PiP `suspend/resume` |
| 网页调用点 | `web/js/10-mpv-pip.js` | 只留 `syncMpvRect/startMpvRectWatch/stopMpvRectWatch` 三个薄封装；删掉 resize/scroll/500ms/200ms 四路回补与 `mpvLastRect` |
| 脚本装配 | `web/index.html` | `10a` 必须排在 `10-mpv-pip.js` 之前 |
| 桥接 | `src-tauri/src/bridge.rs` | `geometry` 走 `publish(epoch)`；无 epoch 的旧 `rect` 仍走 `set_rect` 兼容路径 |
| 原生状态 | `src-tauri/src/mpv/mod.rs` | `Geometry { insets, host_wh, epoch, resize_seq }`；`publish/set_rect/apply_geometry/on_window_resized` |
| 原生落地 | `src-tauri/src/mpv/view.rs` | `MpvView` 持有底板；底板 `autoresizingMask=0`；底板与视频在**同一个 CATransaction** 落地 |
| 窗口事件 | `src-tauri/src/main.rs` | `Resized` 只调 `on_window_resized()`，不再传 pad 常量 |

## 回归中发现并补掉的一个坑

网页去掉 resize 尾部回补后，第一次真机日志只有：

```text
[geom] epoch1 ... pad16 → 落地（窗口缩放）
```

没有 `pad0` 收口 —— 静止画面会永久外扩 16pt。旧实现是**网页**在 resize 停 200ms 后
补发精确矩形，网页收敛后这条依赖被切断了。

修复：原生侧自己 debounce。`on_window_resized()` 给 `resize_seq += 1`，投递一次
`Interactive` 后起 180ms 定时器；到点若 `resize_seq` 仍是最后一个，就走
`apply_geometry_with(..., Settled, "缩放停止")`。拖动中旧线程全部作废。
`apply_geometry` 抽成自由函数，debounce 线程只持有 `Arc<Shared>`，不 clone `Player`。

## 验证

- `bash tools/test/run.sh`：**103/103 通过**，文件级双向依赖 0、函数级环仍只有 40-playback 的 3 条白名单；tokens / b-visual / icons 三闸全绿。
- 新增 `tools/test/video-geometry.test.js`（5 条）：锁住脚本顺序、旧四路触发不复活、单一观察器、消息带 epoch、原生自己收 overscan；运行期假桥验证首份立即发、布局不变不发、PiP 归位只发一份。
- `cargo check` 0 报错；`cargo build --release` 成功（50.81s），新二进制已 `cp` 进
  `src-tauri/target/release/bundle/macos/开台直播.app/Contents/MacOS/kaitai` 并重启 App
  （**没有**重签，重签会让 mpv 渲染异常）。
- 真机日志：
  ```text
  [geom] epoch1 内缩 l0 t0 r0 b48 pad0  → 落地（网页发布契约）   # 起播
  [geom] epoch1 ... pad16 → 落地（窗口缩放）                     # 拖动中多条
  [geom] epoch1 ... pad0  → 落地（缩放停止）                     # 停止 180ms 后
  ```
  全程 epoch 仍是 1 → 证明纯窗口缩放没有跨桥发布。
- AX 模拟拖边框 1440→1600→1440（20 步、16ms/步）；缩放稳定后截图检查：
  画面内容区无黑色块漏底，左侧图标轨、底栏 `?`、24px 控制图标位置正常。
  画面中央"这个源播不了"是 CCTV6 中继 403/502 的网络态，不是几何回归。

## 以后改界面要遵守

- 视频区域语义不变：只要 `#screen` 还是"视频该填满的那块内容区"，改侧栏宽度、
  加按钮、切影院/全屏都不用碰几何模块，观察器会自动量到新内缩并 `epoch+1`。
- 不要恢复 `window.resize` / `scroll` / `setInterval` 同步；那不是"更稳"，而是把
  "窗口缩放"和"布局变化"两件事重新混在一起。
- 不要给底板或视频视图加回 `autoresizingMask`；两条几何必须在
  `view.rs::apply_geometry` 的同一事务里落地。
- 兼容路径 `op=rect`（无 epoch）保留给旧 web 资源，但新代码只应发 `op=geometry`。

回退：`git revert <本次提交>`；若只回网页层，撤掉 `web/index.html` 的 `10a` 引用并恢复 `10-mpv-pip.js` 即可，原生兼容路径仍认旧 `rect`。
