---
area: internal
type: refactor
since: v1.9.3
---

无用户可见变化（画面、控制条、信息条的长相 / 位置 / 尺寸 / 交互全部一致）。
B 版迁移第三步：`#screen` 的 8 个子节点归 `web-next/src/components/Screen.vue`，
`.nowbar` 三段归 `NowBar.vue`，一个产物 `web/vendor/b-stage.js`（5.05KB / gzip 1.93KB）同时挂两个点。

**这一版组件刻意做成全静态**：不引 `ref`、不绑任何响应式数据，Vue 挂载一次后永不 patch。
这一片被旧代码命令式写得太深——`#now` 26 处、`#video` 27 处、`#pause` 17 处，
`setOverlay()` 与 `renderSrcSwitch()` 还会 `innerHTML=''` 重造内部，`50-bindings.js` 甚至往
`#screen` 里 `appendChild` 一个 OSD。模板里一旦有响应式数据，任何一次 re-render 都会把这些写入
抹掉（文案闪回初始值 / OSD 消失 / 按钮状态错乱）。

最要命的一条：**`#screen` 不能被重建**。mpv 层的位置由它决定——`10-mpv-pip.js` 的
`startMpvRectWatch()` 把 `ResizeObserver` 绑在 `#screen` 上，节点一换观察器就盯着脱离文档的旧对象，
画面不再跟窗口（现网表现就是半截 / 错位）。静态组件天然满足「挂载一次、节点不变」。

守门：

- 新增 `tools/smoke/stage.js`（24 条，已挂 `run-all.sh`）：8 子节点顺序、`#screen` **节点身份**
  启动前后一致、控制条 8 id / 信息条 6 控件各自唯一且初始态正确、点全屏真进 `body.fs-mode`、
  `setPauseUI` 双向可写、以及「旧代码写的 `#now` / `#srcSwitch` / `#volico` 跑完重算后仍存活」。
- `layers.test.js` 新增一条：`#screen` 与 `.nowbar` 必须是空挂载点，26 个播放区 id 不许再出现在
  `index.html`（防双 DOM 回潮）。
- 真机（App 9.9.9）：起播后画面区「在动」占比 0.79（上下半 0.76/0.82，说明 mpv 层完整覆盖
  `#screen`），未起播基线 0.0000，顶栏 / 侧栏 / 信息条三条带的画面变化均为 0.0000（无溢出）。
- 画中画回归（`IPTV_PIP_AT=8`）：进画中画主窗 0.0000，返回后 0.81（上下半 0.83/0.80）——
  **不半截**，这是 P3 最担心的一项。

两个指标上的教训（都写进了 `docs/validation-map.md §2.6c`）：

- 「非黑像素占比」区分不出在播没播——空状态浮层本身就是浅色，没起播也有 0.99。改成**画面是否在动**
  （间隔 1.2s 两张截图差分），PiP 半截的指纹是「上半高、下半≈0」。工具 `tools/smoke/measure_screen.py`。
- 首屏耗时的 120ms 基线是**单次采样**，不是分布。P3 首次量到 151ms（看似 +26%），把 P2 的 `web/`
  用 `git worktree` 单独拉出来跑 5 次是 140/122/128/131/134（中位 131），P3 中位 136 —— 实际 +3.8%。
  以后这类闸门统一按「同机 median-of-5」对比。
