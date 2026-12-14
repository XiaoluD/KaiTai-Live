---
area: ui
type: change
since: v1.9.12
---

影院模式下底栏高度砍半（96 → 48px），并把节目清单入口收回到信息条里。

- `--ub-h` 96 → 48。这是个**单一出口**变量，六个消费方（`.screen` 的 margin-bottom、
  `.stage::after` 高度、`.stage::before` 的 bottom、`.nowbar` 高度、`.rail` 的 bottom、
  `.rb-railbar` 的 padding-bottom）全走 calc / 变量，所以减半只需要改这一行。
- 为什么是 48 而不是"能塞下就行的 40"：图标轨的 `.rb` 是 44×44，`.rb-railbar` 的
  `padding-bottom` 算的是 `(ub-h - 44) / 2`，低于 44 会算出负数、内边距被判无效掉回 0，
  最底下那颗设置键直接贴到窗口最低一行。48 是 44 之上最近的一档。
- 带子里的内容跟着收一档（这些是**内容**，不是几何）：`.nowbar` 内边距 `0 28 0 24`→`0 20 0 18`、
  `gap` 18→14、台名字号 22→18、台名后的竖分隔线 28→20、`flex-wrap` 补 `nowrap`
  （基础样式是 wrap，48px 下换行就溢到画面上）。`--text-brand` = 18 仍在闸门档内。
- 节目清单图标：原来影院把**两个**入口都藏了（图标轨的 `#rb-epg` 与信息条的 `#epgBtn`）。
  这次只恢复信息条那颗，图标轨那颗继续隐藏 —— 64px 竖列里不再挤第二颗，
  且入口落在底栏里，跟"底栏窄一半"是同一条要求的一部分。
- 那颗图标的颜色单独提亮：基础档 `--color-ink-3` 在 classic 的浅色面板上够灰，
  在影院的近黑带子上不够亮。影院带子的底色与主题无关、永远是深色，所以前景也不该
  跟着 `--color-ink` 走（浅色主题下它是近黑，混出来只有 oklab L≈0.53，反而更暗）。
  改成从 `--kt-on-dark` 派生 58% 白，与图标轨那条竖列的 `--kt-on-dark-2` 同一档。
- 去掉最右侧的「用外部播放器打开」（`#player`）。只 `display:none` 这一颗，**不整块藏**
  `.controls` —— 里面还装着 iOS 的 VLC / Infuse（`#openVlc` / `#openInfuse`），
  它们只在 IS_IOS 时解除 hidden，iPad 横屏也能是影院布局，整块藏掉等于把那两个出口
  一起断了。也**不能从 DOM 删**：`35-source-panel-ui.js::setupExternalButton()`
  要读 `$('player')` 写 title / aria-label 并挂 click，节点没了就是 null 崩。

实测（同源 iframe 探针，影院 + mac + 深色）：`--ub-h`=48px、`.nowbar` height=48px、
padding=`0 20 0 18`、gap=14px、nowrap、`.now`=18px/650、`::after`=20px、
`#screen` margin-bottom=48px、`.rail` bottom=62px（=48+14）、`.rb-railbar` padding=58px/2px、
`#epgBtn` display=grid 且 color=`color(srgb 1 1 1 / 0.58)`、`#player` display=none、
`#openVlc` display=none、`#rb-epg` display=none。
