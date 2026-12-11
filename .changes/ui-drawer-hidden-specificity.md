---
area: ui
type: fix
since: v1.9.5
---

提醒浮层、通话条与画中画小窗的显隐不再依赖一条全局兜底规则。

- 三个容器（提醒浮层 `#notifyScrim`、一起看通话条 `#watchBar`、通话画中画容器 `#watchFloat`）用 id 写死了 `display`。id 选择器的特异性比 `[hidden]{display:none}` 高，所以「隐藏」这件事一直靠样式表最后那条全局 `[hidden]{display:none!important}` 撑着。
- 那条规则一旦没生效（增量样式、加载顺序变化、以后谁再写一条 id 规则），症状就正好是两件事：打开应用就看见提醒框，点右上角的 × 也关不掉——属性变了，画面没变。
- 现在把这三个容器的 `display` 单独挂到 `:not([hidden])` 上，其余属性留在原规则里。隐藏态的计算样式与改造前逐值相同，界面一个像素都没动。
- 新增闸门 `tools/smoke/drawer-hidden.js`：查的是**计算样式**而不是 `hidden` 属性，并且会把那条全局兜底规则从样式表里删掉再断言一遍——证明系统不靠兜底也能藏住。
