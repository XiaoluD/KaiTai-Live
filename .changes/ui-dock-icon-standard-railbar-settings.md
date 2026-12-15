---
area: ui
type: fix
since: v1.9.12
---

Dock 图标对齐 macOS 标准大小 + 影院图标轨「设置」上移（2026-12-15 五改）。

- **Dock 四套图标统一到 macOS 标准栅格**（用户：「应用图标比标准 macdock 图标大了一点，你核对下
  macos dock 图标的标准大小，然后调整下。4 套图标都调整下」）：
  标准是 1024×1024 画布、中间 824×824 圆角方形、四边各 100px 透明（824/1024 ≈ 0.805；实测系统自带
  的 App Store / 计算器 / 备忘录 AppIcon.icns 128@2x 档纯色体都是 206/256 ≈ 0.805）。原素材主体：
  g0 亮 824（已标准）／g0 暗 912（12-14「暗色大一点」放大过）／g1·g3 960／g2 满画布 1024 —— 都偏大。
  - 新增 `tools/normalize-dock-icons.py`：按 alpha 包围盒裁出主体 → 等比缩到 824 → 居中贴回透明
    1024 画布；幂等（已标准跳过），`--check` 只量不写。已归一并复跑 `--check` 全过（8 张均
    100..924）。
  - `tools/make-dock-dark.py`：`NEW_MARGIN` 56 → 100（放大已废止，K=1，只保留渐变减半），按矢量重出
    `dock-dark.png`（bbox 100..924）。
  - `dock.rs` 注释补标准栅格口径；`include_bytes!` 重新编译生效。
- **影院图标轨：设置挪到「一起看」正下方 + 图标缩一档匹配**（用户：「影院模式下，把设置图标提到
  一起看的下面吧，大小也做个匹配」）：
  - `web/js/19-railbar.js`：`RB_ITEMS` 里 `settings` 从列底（`{sp:true}` 弹性空隙之后）移到
    `watch` 之后；弹性空隙项与 `buildRailbar` 里的 sp 分支一起删掉。
  - `theme.css`：删掉 `.rb-sp{flex:1}` 与「设置贴底对播放键」的
    `padding-bottom: calc((var(--ub-h) - 44px)/2)`（不再有贴底元素）；新增
    `html[data-layout=cinema] .rb-railbar #rb-settings svg { width:16px; height:16px;
    stroke-width:2.25 }` —— gear 字形占满 24 视框的 22 单位（20px 时 ≈18.3px，邻居 users 17.3 /
    bell 17.2 / calGrid 17.2 → 14–15px），缩到 16px 盒后字形 ≈14.7px，描边补到 2.25 单位
    （渲染仍 1.5px，与其它 20px 图标一致）；侧栏页脚那颗 18px gear 不动。
  - `tools/smoke/stage.js` 两处注释更新（断言不变，仍守「设置键不与播放条相交」）。
- 验证：无头（1400×900）图标轨顺序 = list/epg/fav/recent/search/div/notify/watch/settings；
  `#rb-settings` top 413（watch 365+44+4），svg 盒 16×16，计算 stroke-width 2.25px（路径继承）；
  真机截取影院图标轨（窗 158,87 64×900@2x）亮带：watch y 761..787 / settings y 854..886（紧邻其下），
  字形宽高 32×32 物理像素与 epg/recent 同为 32 档（改前 gear 会是 36–37 档）；单测 109/110
  （仅既有 #108 overscan）；smoke-web 仅既有 stage / rail-manage 红（stage 里「设置 10…54
  y413…457 不在播放条矩形里」通过）；b-theme.css 106.94kB、b-drawers 35.75kB 未变；
  cargo release 56.0s，已复制进 bundle 并重启（PID 8836，1440×900 @158,87）。
