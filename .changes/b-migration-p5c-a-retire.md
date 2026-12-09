---
area: internal
type: refactor
since: v1.9.3
---

无用户可见变化之外，**修掉一处一直没人发现的配色失效**（B 版迁移 P5c：A 版词汇表退场）。

做了什么：

- `web/styles.css` 从 793 行降到 **263 行**：147 条顶层规则里 104 条外观规则整块搬进
  `web-next/src/theme/theme.css`（按钮 / 画面浮层 / 访问门 / toast / 节目单面板 / 一起看浮层 /
  数字键 OSD），连同两个 `@keyframes`；A 版 `:root` 那 95 行 token 定义**整段删除**
- 38 个 token 全局改名（`var(--bg)` → `var(--color-bg)`、`var(--tx2)` → `var(--color-ink-3)`、
  `var(--fs-brand)` → `var(--text-brand)`…），脚本按名字长度降序替换，遇到未登记的 `var()` 直接
  退出——宁可中断，不许猜
- 留下的只有 reset、布局与窗口契约（`.topbar` 拖拽区 / `.screen` 是 mpv 观察器的绑定点 /
  `html.native` 层级翻转）、全部 `@media`、`body.touch` / safe-area / `body.fs-mode`、
  `[hidden]` 兜底、`.stage-top` 的 no-drag
- 新增两个快照面：`stage`（画面区浮层 42 元素）、`chrome`（访问门 / 通话条 / 节目单面板 / toast）
- `tokens.lint.js` 从只扫 `styles.css` 改成**两个文件都扫**：外观搬到新家以后只看旧家，
  字号六档 / 圆角三档 / 动效 180ms 这些 ratchet 全部会漏
- `theme-wiring.test.js` 重写 9 例：A 版 `:root` 没了，「逐值对照」失去对照物，`PAIRS` 改成
  **旧名黑名单**；新增「浅色词表齐全」「深色块只许换颜色」「`styles.css` 不许定义 token + 行数 ≤ 300」

**修的配色失效**：A 版 `:root` 里写着 `--danger: var(--danger)`——CSS 变量自引用，等于无效值。
后果不报错，而是浅色下所有 `var(--danger)` 静默失效：

- 控制条顶缘的**直播红线根本不显示**（`border-top: 2px solid var(--danger)` 整条无效）
- 「正在播」节目格文字不红、进度条不红、录制角标不红、删除确认不红、访问门报错文字不红

P5b 为了「等价搬迁」照抄了这个没值，P5c 补上真值 `#d93025`（白底上作文字 / 作底配白字都是
4.83:1，过 AA；深色沿用原 `#ff5c5c`）。**这是 P5 全程唯一一处有意改视觉的地方**，差异清单
已逐条核对只落在 danger 使用点，深色面 0 处差异。

验证（硬证据）：

- 搬迁本身：与改造前 commit 的 worktree A/B 比，顶栏 + 五面 **0 处差异**
- 五面快照新基线：rail 274 / now 25+27 / drawers 1997 / stage 42 / chrome 49 = **2414 元素 ×
  浅色深色 = 4828 位形，0 处差异**（`--face rail|now|drawers|stage|chrome`）
- 冒烟全量 **158 条 OK**；单测 **78 例全绿**；`b-theme.css` 63.9KB / gzip 11.86KB
- 真机 WKWebView：顶栏 452 项 0 差异、24 个颜色 token 逐值正确、浅色/深色 danger
  `#d93025 / #ff5c5c`

踩到的坑：

1. `playbar` 的**高度会跟着 `border-top` 变**（76 → 78，y 765 → 763）：直播红线从「不显示」变成
   2px 后 `box-sizing: border-box` 让内容区少了 2px。这是合理连带，不是布局塌了。
2. `@keyframes` 要跟着使用者一起搬：`authShake` / `recPulse` 搬晚了，`.shake .auth-card` 会引用
   一个不存在的动画，表现是「不抖」，不报错。
3. 节目单面板的内容是 `36-epg-ui.js` 按真实 EPG 生成的，冒烟环境没有 EPG → 默认空壳。
   只采到 1 个元素时，那 40 条 `.tl-*` 规则等于一条都没验；改为在 `pre` 里注入**同构标记**，
   两个版本注入同一段 HTML，比的仍是同一批选择器的计算样式。
