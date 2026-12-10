# 开台直播 · UI 契约（网页层）

> 改 UI 前必读。规则分"必须"与"禁止"，违反的典型症状附在每条后面。

## 1. 抽屉同构（Drawer Pattern）

所有居中弹层抽屉复用同一结构，**不引入第二种弹层写法**：

```html
<div class="settings-scrim" id="xxxScrim" hidden>
  <div class="settings" role="dialog" aria-label="…">
    <div class="settings-head">
      <span class="settings-title">…</span>
      <button class="iconbtn" id="xxxClose" aria-label="关闭">✕</button>
    </div>
    <div class="settings-body">…</div>
  </div>
</div>
```

**必须：**
- 打开函数：`$('xxxScrim').hidden = false;`——层级翻转后网页盖在 mpv 之上，抽屉天然可见，不再需要 `mpvCall('overlay')` 收画面层（该机制已整体退役）
- 关闭一律走 `closeDrawer('xxxScrim')`（它负责 emit `ui:drawerClosed`），不许手写 `hidden = true`
- 新抽屉 id **必须加入 `00-core` 的 `DRAWER_IDS` 数组**（`hideAllDrawers` / `closeTopDrawer` / `anyDrawerOpen` 共用同一清单），漏加的症状：到点切台后抽屉还挂着

现有抽屉共 **6 个**，全部在 `DRAWER_IDS` 里：`recScrim`（录制）/ `bookScrim`（预约）/
`aiScrim`（AI 管家）/ `watchScrim`（一起看）/ `epgGridScrim`（节目单九宫格）/ `settingsScrim`（设置）。

> 2026-12-08 订正：本节原清单漏了 `epgGridScrim`，且把设置面板写成无 id 的
> `settings`「独立实现」——照着旧文案核对，会让 `settingsScrim` 看起来不归本条管，
> 它就是这样漏出 `hideAllDrawers` 的（唯一的漏网者）。
> 实际情况：6 个抽屉都是 `.settings-scrim` 结构；**打开**设置面板走 `setSettingsOpen(true)`
> （额外同步按钮态与持久化），**关闭**走 `closeDrawer('settingsScrim')` 与之等价，
> 因此统一收抽屉时可以把它当普通抽屉处理，不会反向依赖 `17-settings-ui.js`。

## 2. 选中态配方（全局唯一）

- 列表/按钮激活态：`.on` / `.ctl.on`——accent 底 + 亮字；**禁止**新增左侧色条、描边框等第二套选中语言
- 状态高亮色统一走 CSS 变量（`--accent` 等），**禁止在组件里硬编码十六进制色**（暗色主题下会瞎）
- 频道行 `.chan.on`、源切换 `.src.on` 同理
- 分类区（2026-12-11）：`.qbtn.on`（收藏 / 最近观看）、`.vbtn.on`（列表 / 网格）走**同一配方**——
  brand-soft 底 + brand 字；本身有边框的控件（`.qbtn`）同时把边框转成 brand，与 `.chan.on` 一致。
  不许给它们另造第三套选中语言（左侧色条 / 实心块 / 加粗下划线）
- **实心底上的文字必须用 `--on-accent` / `--on-danger`，不许写 `color: #fff`**：
  两套主题的 accent 明暗相反（亮色 `#C94A08` 深、暗色 `#FF7A54` 亮），
  写死白字会让暗色下变成 2.57:1，几乎读不出（2026-12-08 实测）。

### 对比度基线（2026-12-08 量化，改色前先算）

| 组合 | 比值 | 判定 |
|---|---|---|
| 白字 on 亮色 accent `#C94A08` | 4.70:1 | ✅ AA |
| 深字 `#0E1014` on 暗色 accent `#FF7A54` | 7.40:1 | ✅ AA |
| 深字 on 暗色 danger `#FF5C5C` | 6.29:1 | ✅ AA |
| `--ink-3` 亮 `#737378` on 白 | 4.72:1 | ✅ AA |
| `--ink-3` 暗 `#7E8798` on `#171B22` | 4.77:1 | ✅ AA |
| 白字 on 亮色 danger `#E5484D` | 3.91:1 | ⚠️ 仅大字；只用于图标/短标签 |
| 白字 on `.ctl.primary` 渐变 | 1.9–3.3:1 | ❌ 已知未达标，改动会变品牌识别，待定 |

- 正文级文字 **≥ 4.5:1**；≥18.66px 粗体或 ≥24px 可放宽到 3:1。改配色后用同一公式复算，别凭眼睛看。
- `--ink-3` 是**最弱一级文字**，不要再拿它当"装饰色"随手用——它承载元信息（时间、说明），
  低于 4.5 就是真读不清。层次靠字号/字重区分，不靠把颜色调得更淡。

#### 已知未清理项（2026-12-08 盘点：15 处硬编码 `color:#…`，其中 9 处 `#fff`）

上面的规则是**目标状态**，不是「已经全面达标」的声明。`web/styles.css` 里仍有以下落差，
改到相关区域时顺手收编，别把它们当范例照抄：

| 类别 | 行号 | 选择器 | 现值 | 处理建议 |
|---|---|---|---|---|
| 实心底白字 | 331 / 344 / 362 / 436 / 967 / 1616 | 全屏按钮、失败浮层标题、控制条等 | `#fff` | 换成 `--on-accent` / `--on-danger`；底色恒深的可保留但要写明 |
| 实心底白字 | 438 | `.ctl.primary:hover` | `#fff` | 与 `.ctl.primary` 渐变的已知未达标（见上表）一起处理，别单改按钮 |
| 实心底白字 | 1534 | `.book-block:hover` | `#fff` | hover 底是 `var(--accent)` → 应换 `--on-accent` |
| 实心底白字 | 1655 | `.watch-room-head .btn.on` | `#fff`（底还有 fallback `#4084ff`） | 换 `--on-accent`，并去掉硬编码 fallback |
| 语义色 | 1201 / 1208 | 错误提示类 | `#d33` / `#ff8a8d` | 收敛到 `var(--danger)` |
| 语义色 | 1322 / 1448 | `.rec-err` / `.ai-test-status.bad` | `#E5484D` | 收敛到 `var(--danger)` |
| 语义色 | 1447 | `.ai-test-status.good` | `#2DA44E` | 收敛到成功色 token（当前尚无 `--ok`，先加再说） |
| 语义色 | 1266 | `.fav.on` | `#f5a623` | 收藏星标是品牌色语义，若保留请在本节注明理由 |

> 统计口径：`grep -nE 'color: *#[0-9A-Fa-f]{3,8}' web/styles.css`。
> 清理后把这张表删掉并可删这条注记；**在删之前，新代码仍必须遵守上面的目标规则**，
> 不能拿「反正已有 15 处」当豁免。

## 3. 顶栏与穿透（headerrects）

- `<header class="topbar">` 高 52px，处于原生 DragStripView 覆盖区（x≥80）
- 顶栏内**所有**可交互元素（button/input/select/[role=button]/.volwrap）会被 `sendHeaderControls` 收集上报——新加控件无需登记，但**必须**是可见状态（hidden/offsetParent=null 的元素不上报）
- 隐藏类切换（全屏 fs-mode/fs-idle）由 body class MutationObserver 自动重发；**如果**你新增了其他方式动态显隐顶栏控件，必须在显隐后调 `sendHeaderControlsSoon()`

## 4. 快捷键与菜单

见 docs/architecture.md §3 三步法。网页快捷键说明区块（index.html 快捷键面板）是第四处——**用户可见的快捷键要同步更新文案**。

## 5. 响应式降级（频道行，学自 IPTVnator 规范）

频道行按容器宽度递减降级，但**频道名/当前节目/进度条永不消失**：
- 窄侧栏：依次隐藏 结束时间 → logo → 开始时间
- 实现基准：行高 68px（EPG 启用时）、logo 壳 44×44、文本列 `min-width:0` + 省略号、logo/操作按钮 `flex-shrink:0`

## 6. 桥与日志

- 任何 setup 函数（setupXxx）必须有 try-catch + `jslog` 上报——网页 JS 静默挂掉时这是唯一线索
- 前端调桥：`nativeBridge.postMessage({action:...}).catch(()=>{})`（浏览器/精简版无 nativeBridge，先判空）

## 7. 状态指示与文案

- toast 用于操作反馈（成功/失败都报），失败 toast 必须带原因（`e.message`）
- 时间格式统一 `hm(ts)`（`02-channels.js`，输出 `HH:MM`；需要 `HHMMSS` 串用 `stamp(ts)`）；
  台名规范化统一 `normName()`（数字切台前缀匹配依赖它）
  > 2026-12-08 更正：本节原写作 `timeHM()`，项目里从来没有这个函数——
  > `timeHM` 是录制/预约条目上的**数据字段**（`'19:30'` 这种字符串），不是格式化函数。
  > 照着旧文案找函数会找不到。
