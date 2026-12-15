# 影院模式「讲清功能与用法」四件套（2026-12-15）

用户确认原型后落地。四个方案共用一份键位数据（core 的 `KT_SHORTCUTS`），
避免"说明写 R、实际按 R 没反应"。

## ① 底栏 ? 快捷键浮层
- 新模块 `web/js/19z-cinema-help.js` 命令式创建 `#kbdHelpBtn`（进 `.nowbar .controls`）
  与 `<dialog id="kbdHelpDlg">`（惰性创建，点 ? 或按 ? 打开，Esc/点遮罩关闭）。
- 浮层 10 行键位、3 分组（播放/频道/窗口），来自 core 的 `KT_SHORTCUTS`。
- 用原生 `<dialog>`：自带 Esc、焦点圈禁、`::backdrop`，不手写这些。

## ② 键名印在控件上
- 模块启动时给 pause/retry/volico/fullscreen/epgBtn 等补 `title`（带键名）+ `data-kt-key`。
- 自绘 `.kt-tip` tooltip（原生 title 在 macOS 要等 ~1.5s，太慢）；CSS 类切换，不在
  mousemove 里写 style，避免每帧重排。

## ③ 首启一次性提示
- `.kt-first` 浮卡，4 条最常用键 + "看全部"暗示；"知道了/别再提示"写 localStorage
  `kt.cinema.helpSeen`（'never' 永久关），8s 无操作自动消失。
- MutationObserver 盯 `data-layout=cinema`，不轮询。

## ④ 空状态说明书（含切台空画面）
- `00-core.js::setOverlay(title, sub, bad, link, keys)` 加第 5 参 `keys`：
  true 时追加 `.ov-keys`（`KT_EMPTY_KEYS` 4 键：数字/↑↓/E/R）+ 一行"点 ? 看更多"。
- 应用点：切台"正在连接…"（`40-playback.js`）、播放结束（`10-mpv-pip.js`）、
  "这个源播不了"（`40-playback.js`）、首帧空态（`Screen.vue` 静态标记）。
- 短暂自动过渡态（正在重试/自动换线/中继重连）**不加**——1.5s 内就消失，加键位只晃眼。

## 键位真值
19 条 ⌘ 表 + ⌘V/C/X/A 转发支路，工程自检 `KAITAI_SMOKE_HOTKEY=1` 实测 21/21 通过、0 失败。
空态只放"找台+重试"4 键（数字/↑↓/E/R），⌘F 作次要提示，空格/M/F/⌫ 不放（空态无意义或进阶）。

## 分层约定
- Vue 组件（Screen/NowBar）刻意全静态、被旧代码命令式写很深；四件套全命令式挂载，
  不引入响应式数据、不改节点结构，避免 re-render 抹掉内容。
- `bindCinemaHelp()` 由 `99-boot.js` 在 `bindAll()` 后调用，try/catch 包住——增强层失败不拖垮启动。

## 闸门
tokens / b-visual / icons 三闸全绿。键帽圆角走 `var(--radius-btn)`（档位 10/14/16）；
关闭图标用 `icon('close')` 而非 ✕ 字符；颜色全用 var/rgba，无裸 hex。
