---
area: internal
type: refactor
since: v1.9.3
---

无用户可见变化（B 版迁移 P5b：视觉接管第二、三、四步）。

P5a 把顶栏这一面试通了，P5b 用同一套方法一次搬完剩下三面：**侧栏 57 条 + 控制条/信息条 43 条 +
六个抽屉 242 条 + 增量补漏 18 条 = 360 条规则**，`web/styles.css` 从 1954 行瘦到 793 行。

做了什么：

- 三面外观搬进 `web-next/src/theme/theme.css`（→ `web/vendor/b-theme.css`，51.65KB / gzip 9.83KB），
  数值一字未改，只把 `var(--accent)` 这类 A 版旧名换成 `var(--color-brand)`
- 补齐三面要用的 token：`--color-logo-bg` / `--color-warn` / `--color-ink-inv` / `--color-on-danger` /
  `--color-bg-deep` / `--color-danger-weak-{from,to}`；间距 `--sp-*`、层级 `--z-*`、时长 `--dur-*`
  与 A 版同名同值（**不进 `@theme`**，那是 Tailwind 的命名空间，塞进去会被当成要生成工具类）
- `styles.css` 只剩布局（`.topbar`/`.stage`）、reset、画面契约（`.screen`/`.overlay`）、
  壳层（`.scrim`/`.toast`/`#authGate`/`#chanOsd`）、画面下方 `#epg` 面板、一起看浮层
- 跨面共用的 `.epg-day-label`（`#epg` 面板头部与 EPG 网格抽屉的 `#egDayLabel` 同一个 class）
  也归主题层——留在 A 版会在 P5c 清理 `#epg` 词汇时把抽屉的日期胶囊一起带走

验证（硬证据，不靠眼睛）：

- **2323 个元素 × 浅色/深色两轮 = 4646 个位形**，计算样式与改造前（`3aabd7a`）**0 处差异**
  （侧栏 274 / 信息条 25 + 控制条 27 / 六个抽屉 182+127+91+28+1514+55）
- `topbar-style.js` 通用化为 `tools/smoke/face-style.js`（`--face rail|now|drawers`，一面多步骤），
  基线由「改造前代码的 worktree」采，所以证明的是「P5b 前后零变化」而不是「自己和自己比」
- 做了一次 **P5c 预演**：临时注释掉 A 版 `:root` 的 `--surface-2` / `--accent-weak` / `--warn`，
  三面重跑仍 0 处差异 → 证明这几面已完全不靠 A 版兜底
- `tools/test/theme-wiring.test.js` 6 → **8 例**：新增「`theme.css` 不许引用 A 版 token 名」，
  退场断言从顶栏扩到三面根类（约 60 个）
- `tools/smoke/run-all.sh` 接入三面快照；`bash tools/test/run.sh` 77 例全绿、`b-visual.lint.js` 裸 hex 归零

踩到的坑（都是「闸门抓出来的」，不是眼睛看出来的）：

1. 搬完忘了 `npm run build:theme` → 2998 处差异（`catTitle.height 34.5 → 21`）
2. `var(--accent, #4084ff)` 这种「旧名 + 写死 fallback」最阴：A 版 `:root` 还在，fallback 不生效，
   视觉和闸门都是绿的；等 P5c 删掉旧 token 才会静悄悄回落成写死的蓝（一起看抽屉建房后邀请码从橙变蓝）。
   搬抽屉时一共留了 14 处，`b-visual.lint.js` 的「裸 hex」断言抓到 → 全换新名 + 加断言防复发
3. EPG 时间轴按「现在」排布，两次测量隔几分钟就漂几像素（2010 个元素刷出上千条假红）→
   `page.clock.setFixedTime()` 冻住 `Date.now()`；但**不能用 `clock.install()`**，那会连 `setTimeout`
   一起冻住，渲染轮询不跑、闸门空转
