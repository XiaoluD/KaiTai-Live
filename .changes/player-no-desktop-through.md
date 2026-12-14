---
area: player
type: fix
since: v1.9.12
---

切台时窗口「镂空」透出桌面：在 contentView 里给视频视图垫一层不透明底板。

用户：「现在切台的时候，为什么会镂空显示应用后面的内容？」

## 机制（这条链上每一层都是刻意透明的）

```
NSWindow.transparent(true)          ← main.rs
  └ WKWebView drawsBackground=false  ← 同上，为了露出下面的视频层
      └ mpv NSView（黑底 + 画面）    ← mpv/view.rs
```

影院布局下 `#screen` 的 background-color 实测是 `rgba(0,0,0,0)`，`html`/`body`/`.stage`
也全是透明。所以**任何一层缺席，用户直接看到桌面壁纸**。

而"缺席"不是异常路径：`set_hidden(true)` 在**切台失败 / 放完 / 首帧未到**都会走
（`mpv/mod.rs` 的 `end-file` 分支，`action != Silent` 才隐藏）。央视频中继 403 那阵子，
每一次切台都必然走一遍 —— 屏幕上就是"原来那张画面被抠掉、露出桌面"。

## 修法：一块不参与显隐的底板

`MpvView::attach` 里额外建一个 `wantsLayer` 的 NSView，
`layer.backgroundColor = #12151b`，插在**视频视图之下**、webview 之下。
它不参与任何显隐逻辑，所以不可能"忘记显示"。

两个容易做错的地方：

- **初始 frame 必须取 host 的 bounds**，不能像视频视图那样写 `960×540`。
  视频视图有人管（`apply_rect` / `apply_insets` 每次按网页报的点位重设），
  底板没人管，而 `setAutoresizingMask` 只在 superview 尺寸变化时重算 ——
  attach 时 contentView 已经是最终尺寸的话，960×540 会永远停在左上角。
- **插入顺序不能反**：先把视频视图插到 webview 下方，再把底板插到视频视图下方。
  反过来会让底板停在 webview 与视频之间，把画面整个盖住（现象：画面全黑、声音正常）。

颜色取 `#12151b` 而不是纯黑：影院带子（`--kt-rail-2` = `#000000a6`）与暗色侧栏
都是这个色系，切台那一瞬不会看到一块比周围更黑的方块。

## 撤除：窗口自己的 backgroundColor 这条走不通

中途还试过第二条路 —— 用 `NSWindow.setBackgroundColor:` 把窗口底色从 clear 换成
同一个近黑（意图是"窗口本身不是洞"，比底板更根本）。**这条有毒，已撤**：

加上它之后，整个 `#[cfg(target_os = "macos")]` 块后半段（`lower_traffic_lights`、
`setFrameAutosaveName`）**全部不再执行**，`[mpv] 渲染器就绪` 消失，网页侧 `render` op
退回 SW —— 也就是 `Player` 根本没建起来。而同一个二进制在命令行直跑时
`libmpv` 加载是成功的（`[mpv] 已加载 ~/.kaitai/mpv/Cellar/mpv/0.42.0_1/lib/libmpv.dylib`），
所以不是库的问题。撤掉之后三条日志立刻都回来。

推测是 `setBackgroundColor:` 在 Tauri 的 transparent 窗口上触发了 AppKit 异常，
被 Tauri 内部吞掉、只留下"后续不执行"这个症状。**没有继续深挖**：底板的收益已经覆盖
这条需求，而 NSWindow 的 background 语义属于"改错方向会让整条启动链静默断掉"的高危区。
谁要重试，先用 `eprintln!` 逐步定位（小程序 stderr 在命令行直跑时可见），别改完就打包。

## 未在真机目视确认

修完时屏幕已锁（`screencapture` 只能拍到锁屏），无法在切台瞬间取样。
代码路径与日志（`[mpv] 首帧已上屏 · 视图 hidden=false … superview=ok`）都对得上，
但**这一条需要用户切一次台确认**：失败时应该看到一块近黑底，而不是桌面。
