---
area: internal
type: refactor
since: v1.9.2
---

无用户可见变化（B 版迁移 P5a：视觉接管第一步）。

背景：P5 原计划是「删 `web/js` 里没人调用的渲染函数」，先盘了一遍数据——293 个顶层函数里
零引用的只有 1 个，`styles.css` 那 118 个「孤儿 class」基本都是 JS 字符串生成的假阳性。
所以 P5 的真身是**视觉接管**：把 A 版的手写 CSS 词汇逐面换成 B 版的 token 词汇。P5a 做顶栏。

做了什么：

- 新增主题层 `web-next/src/theme/theme.css` → 构建成 `web/vendor/b-theme.css`（17.09KB / gzip 3.65KB，
  与 `b-*.js` 同样**入库**：`web/` 必须零构建可双击打开，主题只能「构建期定稿、运行期只读」）
- token 用 `--color-*` / `--radius-*` / `--text-*` / `--shadow-*`，与 A 版 `--bg` / `--r-*` / `--fs-*`
  **逐值相同**（浅色 25 条、深色 14 条），先等价搬迁，换皮留给 P5c
- 顶栏四组规则（品牌 / 搜索胶囊 / 工具按钮 / 录制角标）的**外观**搬进主题层，
  数值一字未改；`.topbar` / `.brand` / `.stage-top` 这些布局与窗口拖拽规则留在 `styles.css`
- **不引 Tailwind preflight**：只引 `utilities` + `@theme`，`styles.css` 的 `* { margin:0; padding:0 }`
  继续当唯一 reset（两份 reset 互覆盖的症状是「某个面突然塌了」）
- `b-theme.css` 在 `index.html` 里排在 `styles.css` **之前**：两者都是无层样式，后者覆盖前者，
  窄屏那条 `.top-search-wrap` 整行铺满的媒体查询还在 `styles.css` 里

验证（硬证据，不靠眼睛）：

- 顶栏 **29 个元素 × 浅色/深色两轮 = 58 个位形**，计算样式与改造前（`af73bb9`）**0 处差异**
  （颜色/字号/字重/字距/行高/字体栈/圆角/阴影/透明度/定位/对齐严格相等，rect 与间距给 ±1px 容差）
- 新增 `tools/test/theme-wiring.test.js`（6 例）：引用顺序 / 浅色 token / 深色 token /
  A 版退场（`styles.css` 不许再定义顶栏外观）/ 产物新鲜 / 无 preflight
- 新增 `tools/smoke/topbar-style.js`：计算样式快照闸门，`--write` 采基线、`--against` 跨版本比
- `mac-app/build.sh` 加 vendor 清单比对：`b-theme.css` 漏打包不会报错，只会让颜色字号悄悄退回默认值

踩到的坑：品牌名按 token 名字近义选了 `--text-brand`（17px），而 A 版是字面 14px
（`--fs-brand` 是设置面板标题用的）——比对当场报 18 处差异，`brand` 宽 86.56 → 98.69。
**token 名字像不等于语义相同。**
