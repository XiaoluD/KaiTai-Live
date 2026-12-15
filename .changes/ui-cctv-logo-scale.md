---
area: ui
type: fix
since: v1.9.12
---

侧栏里的央视台标缩小一档（用户：「央视的图标太大」），卫视尺寸不动。

- 原因：CCTV 官方原版整幅是 640×320（2:1，带下部频道名），按 46px 高 / max-width 84 显示
  会被拉成 84×42；网格里更是约 97×48。相比方形卫视（46×46 / 56×56）宽度大近一半、高度相当，
  一列看下去央视一组明显压过卫视。
- `web-next/src/lib/ink.js` 新增 `isWideMark(url)`：只认随包白名单里 `CCTV*` 那 22 张
  （CCTV1..17 + CCTV5+ / CCTV4K + 风云/第一/怀旧剧场，正好都是 640×320）；CGTN（3.74:1
  被 max-width 收住只有 22 高）、CETV1 / 国学频道（1.67:1）不缩。
- `ChanLogo.vue` 按 `isWideMark` 给 `<img>` 绑 `.wide`；`theme.css` 新增三条：
  列表 60×30（上下 margin 8 补回 46 占位，行高仍 64 不变）/ 紧凑 44×22（margin 6）/ 网格 68×34。
  其余 `.chan img` 规则（46 / 34 / 56）原样保留。
- 真机实测：列表 CCTV1 图形 59×26（原 84×42），行高 64 未变；`logo-local.test.js` 新增第 7 条
  钉死 22 张名单、非 CCTV 不命中、三条 CSS 存在；main 面 smoke 全绿（仅既有 stage / rail-manage 红）。
