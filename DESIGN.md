---
version: alpha
name: KaiTai Day Glass
description: 开台直播（网络电视直播）的产品化设计系统。浅色为默认（Apple 风格），深色可选、可跟随系统；橙粉渐变品牌色（继承应用图标）。
---

## 设计理念

参考 APTV / iPlayTV / TiviMate 三款现代 IPTV 应用：**播放器是唯一主角**，频道区是「可扫读的卡片墙」而不是密集列表。整体深色 + 单一渐变强调色，所有控件只在与内容对比时浮现。

## Colors

```yaml
colors:
  bg: "#0E1014"            # 页面底色：近黑冷灰
  surface: "#151A21"       # 卡片/侧栏面板
  surfaceElevated: "#1C2230"
  line: "rgba(255,255,255,0.08)"
  ink: "#E9ECF0"           # 主文字
  ink2: "#98A2B3"          # 次级文字
  ink3: "#5D6676"          # 弱化文字/占位
  accentFrom: "#FF9F45"    # 品牌渐变起点（图标橙）
  accentTo: "#FF4E6B"      # 品牌渐变终点（图标粉）
  accent: "#FF7A54"        # 渐变中值，用于文字强调
  accentSoft: "rgba(255,122,84,0.14)"
  ok: "#3DD68C"
  warn: "#F5B94B"
  danger: "#FF5C5C"
  scrim: "rgba(6,8,11,0.62)"
```

## Typography

系统字体栈，不引入外部字体。**双端显式锁定**（2026-12-11）：

```css
--font-sans: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI",
  "PingFang SC", "Microsoft YaHei UI", "Microsoft YaHei", "Hiragino Sans GB",
  "Noto Sans CJK SC", system-ui, sans-serif;
```

顺序的规则是**拉丁优先、中文兜底**：前四个是拉丁族（Mac 的 SF、Windows 的 Segoe），
`Segoe UI` 排在中文族前面 —— 它没有汉字，逐字回退后中文自然落到苹方/雅黑。

改之前用的栈是 `-apple-system, "PingFang SC", "SF Pro Text", "Helvetica Neue", sans-serif`，
**里面没有一个 Windows 字体**：Windows 上三个 Apple 字体全部落空，掉进 `sans-serif`
（拉丁多半变 Arial、中文变雅黑），同一个 App 两端不是一套观感。

> 实测（2026-12-11，canvas 量宽）：Chrome 里 `-apple-system` **不生效**（量出的宽度等于
> 兜底值），所以旧栈在 Chrome 上其实是"苹方排所有字"；`BlinkMacSystemFont` 才落到真 SF
> （137.19 vs 137.75，0.4% 差）。新栈把第二条给了它，Chrome 版这才和 WKWebView 内一致。
> 这也是这次重采视觉基线时几处文字宽度变化 4–5% 的唯一原因（`·` 从苹方的全角间距
> 变成 SF 的半角间距）。

正文 14px/1.5 拆开写（`font-family` / `font-size` / `line-height` 三条），
不用 `font:` 简写 —— 简写的 family 段不能混 `var()`，一改栈就得回来改这行。

**八档，分三层**（2026-12-10 加 18/22）。为什么必须分层：原先最大字号 17，
任何两个元素最多差 2px，视觉上等于只有一级信息 —— 这是「信息平铺、看着累」的结构性原因，
不是字重或颜色能救的。密档内部每 1px 一档是对的（标签/正文/元信息需要细调），
但**密档到标题档之间必须有 ≥3px 的跳跃**，否则层级不成立。

```yaml
typography:
  # ── 密档（UI 密集区）──
  micro:      { fontSize: 11px, fontWeight: 500, color: ink3 }   # 计数、角标、键位提示
  meta:       { fontSize: 12px, fontWeight: 400, color: ink2 }   # 说明文字、次要信息
  pageTitle:  { fontSize: 13px, fontWeight: 600, color: ink2 }   # 区块标签、分组名、频道名
  channelName:{ fontSize: 14px, fontWeight: 600, color: ink }
  nowPlaying: { fontSize: 15px, fontWeight: 600 }                # 当前节目名
  # ── 标题档（2026-12-10 新增）──
  brand:      { fontSize: 18px, fontWeight: 700, letterSpacing: 0.01em }  # 抽屉标题、品牌名
  title:      { fontSize: 22px, fontWeight: 600 }                # 空状态/浮层的主文案（展示级）
```
> 参照 IPTVNator（同为 IPTV 桌面客户端）：`11/12/13/14/15 → 18/22 → 28/36/48`，
> 层与层之间跳 3–6px。我们只取到 22 为止 —— 桌面窗口里再大的字号只会挤掉内容。

## Geometry

```yaml
radius:
  card: 14px
  button: 10px
  pill: 999px
  player: 16px
spacing: [4, 8, 12, 16, 20, 28]      # 主档；另有 2/6/10/14/18 半步（见下）
elevation:            # 四档，一层一值（2026-12-10 收敛，原先 31 种写法）
  card:    0 1px 2px rgba(0,0,0,.05), 0 4px 14px rgba(0,0,0,.05)      # 贴地：静态卡片、按钮、图标键
  hover:   0 2px 6px rgba(0,0,0,.08), 0 10px 26px rgba(0,0,0,.09)     # 抬起：悬停
  overlay: 0 12px 34px rgba(0,0,0,.26), 0 2px 8px rgba(0,0,0,.10)     # 浮层：抽屉、气泡、提示条
  player:  0 24px 60px rgba(30,34,45,.18), 0 4px 14px rgba(30,34,45,.10)  # 画面：播放器、共享画面块
```

### 间距：一律落在 2px 网格

主档是 `4 / 8 / 12 / 16 / 20 / 28`（节奏），半步是 `2 / 6 / 10 / 14 / 18`（紧凑控件的内衬，
如 18px 高的小胶囊、24px 高的行内按钮）。**允许的只有偶数**；`1px` 仅限视觉微调
（如 11px 小字的上下内衬）。

为什么是 2 而不是 4：4 基数会让所有紧凑控件被迫二选一（要么 4px 太挤、要么 8px 太松），
实际界面里 6/10/14 这些半步是必需的；把它们算成"违规"只会逼出一堆 7px、9px 这种
两头不靠的奇数。参照 IPTVNator 的 `_scales.scss`，它同样是 2px 步长。

2026-12-10 一次性收口：主题层曾有 **28 处奇数间距**（3/5/7/9/11/13px），体检 M2 在顶栏
75%、侧栏 88%、画面区 66%、EPG 54%，收口后全部 100%。判据与自检在
`tools/audit/visual-metrics.js`（`--inject tools/audit/sabotage.css` 可验闸门会变红）。

**分组靠空白，不靠装饰**：有卡片的表单里，组与组之间的间隔要**大于**行内衬（现为区块 24 /
行 14），"空白比内衬宽"这层对比就足以读出分组；间距不够时才需要加分割线或换底色，而那样
只会让层次更难读。节目指南这类时间轴网格不受此约束——网格天然铺满。

## 组件规则
1. **顶栏**：左侧品牌（图标字标），中间搜索（圆角胶囊、聚焦时 accent 边框，居中于**窗口**而非内容区——绝对定位，不受左侧红绿灯避让的 84px 影响），右侧「预约 / 录制 / 节目指南」。
2. **源轨道**：左侧竖向 rail，当前选中项为 accentSoft 底 + accent 左侧 3px 指示条；未选中透明。
3. **频道卡片**：CSS Grid（minmax(150px,1fr)）；卡片 = logo（48px，无 logo 用首字方块）+ 频道名 + 分组 micro；hover 抬升 2px + 边框 accent；当前播放卡片带 accent 描边与「正在播放」角标。
4. **播放器**：**贴边全幅**（full-bleed：画面直接顶到侧栏与窗口边缘，无圆角、无投影，与全屏同构）；底部控制条走渐变 scrim + 反白胶囊按钮，只放悬浮控制（播放/暂停、音量、重试、画质、画中画、全屏），常驻信息交给画面下方的 nowbar。
   - 原生壳例外：不能对画面层用 backdrop-filter（网页层采不到自身下方的原生 mpv 层，只会糊成一块死色），一律用半透明白 + 渐变压暗。
5. **状态色**：失败红、成功绿只用于文字与 8px 圆点，不做大面积色块。
6. **动效**：三档时长（120 / 150 / 180ms）+ 单一曲线 `--ease-out: cubic-bezier(.2,0,0,1)`。
   只动 transform / opacity / 颜色类属性，禁止宽度/高度动画（进度条除外）。
   - 为什么只留 ease-out：界面里 90% 的过渡是"东西已经到了，正在停稳"（按钮变色、
     抽屉滑入、按下回弹），ease 会在收尾时再"蹭"一下，观感是"黏"。原来 31 处过渡里
     有 4 种曲线（不写 = ease、ease、ease-out、linear）加 1 处 ease-in-out，单看每处
     都不明显，累积起来就是"整块界面不够利落"。
   - `linear` 仅两处进度条（音量 80ms、节目进度 180ms）：进度是匀速的，套 ease-out
     会变成"越走越慢"的假动画。
   - 闸门：`tools/test/tokens.lint.js` 第 6 条 —— 曲线必须是 `var(--ease-out)`、时长必须
     来自三档 token，`linear` 只许出现在 width/height 上。@keyframes 不在此列
     （关键帧的手感由帧间值决定，`authShake` 左右往复天然需要 ease-in-out）。
7. **键盘焦点**：一律品牌色 2px 环 + 2px 间隙（`outline-offset: 2px`）。三处输入框（顶栏搜索、源地址、访问密码）用「边框变品牌色」表达，不再套外环；贴着滚动容器边缘的列表行改用**内缩环**（`-2px`），否则会被裁成半个。判据是 `tools/smoke/focus-ring.js`（Tab 真走一遍，含六个抽屉）。
8. **深色的层次不用黑影**：黑底上的黑投影等于没有。深色卡片靠「1px 内高光（受光面）+ 极淡微投影」，层次主要由 surface / surface-2 / border 三档色阶承担。
9. **图标**：线性，24 网格、描边 **1.8**、`currentColor`、圆角端点。A 版用
   `icon('name')`（表在 `web/js/00-core.js` 的 `ICON_PATHS`），Vue 模板里内联
   `<svg class="ico" …>`。
   - **不许拿字符当图标**（★ ✕ ✓ ● ↺ ▶ ⏸ ■ ⇤ ⇥ ✦ ☰ ↻ ✗ ✘ 与 emoji）。理由不是好不好看，
     是不可控：字形跟着字体走（Windows 上 emoji 还变彩色、不吃 `color`）、`font-size`
     不能当尺寸用（13px 字里的 ✕ 笔画与 1px 边框同粗）、带 U+FE0F 的 emoji 少一个字符
     就退化成黑白字形。闸门 `tools/test/icons.lint.js`（注释不计）。
   - 1.8 而不是 2：2px 描边在 16px 图标上占 12.5% 边长，圆角处会糊成实心；1.8 在 2x 屏
     取整到 2 个物理像素，浅色底上更接近 macOS 原生控件。全部 round 端点，1.8px 下的
     90° 尖角会比旁边 1px 的边框更"硬"。
   - 例外：`starFill`（已收藏）与 `stop`（停止共享）用实心 —— 这两个需要"按下去了"的重量。
10. **空态**：三层固定结构 —— 图标（28px、`opacity .55` 压低）+ 标题（13px/600、ink-2）
    + 说明（12px、ink-3）。`class="rec-empty empty-block"`。
    - 为什么结构化：原来是"一句话 + `<br>` 硬换行"，换行位置由容器宽度决定，窄一点就把
      "标题"折成两行、说明只剩半句；三处的行数/语气/缩进还各不相同。
    - 图标压到 `.55` 是刻意的：空态是"这里本来该有东西"的空间占位，不该比真实内容抢眼。
    - 标题与说明只差 1px，层级靠**字重 + 色阶**，不靠字号。

