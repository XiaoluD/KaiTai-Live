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
- 打开函数：`$('xxxScrim').hidden = false; mpvCall('overlay', { hidden: true });`——不收 mpv 画面层的症状：只见背景模糊、面板"弹不出来"（mpv 视图在网页之上）
- 关闭一律走 `closeDrawer('xxxScrim')`（它负责恢复 mpv 层），不许手写 `hidden = true`
- 新抽屉 id **必须加入 `hideAllDrawers` 数组**（预约到点等场景会统一收抽屉），漏加的症状：到点切台后抽屉还挂着

现有抽屉共 **6 个**，全部在 `hideAllDrawers` 数组里：`recScrim`（录制）/ `bookScrim`（预约）/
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
