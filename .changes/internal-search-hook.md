---
area: internal
type: refactor
since: v1.9.2
---

无用户可见变化。为 B 版（Vite + Vue）迁移先把搜索输入的处理抽成具名入口 `onSearchInput()`，
`bindAll()` 里只做 `$('q').addEventListener('input', onSearchInput)`。

为什么现在动：旧前端的监听都写在 boot 的匿名函数里，一旦 Vue 接管顶栏换掉 `#q` 这个节点，
旧监听会**静默失效**（不报错、搜索就是不灵），是最难查的一类回归。抽成具名函数后，
渲染输入框的一方负责调它，逻辑只有一份、两个使用者。

配套 `docs/B-MIGRATION.md` 记下这条迁移铁律：**每个面迁移时，先把该面的监听抽成具名函数，
再让 Vue 去渲染 DOM**；并且同一时刻不允许两套 DOM 同时存在（Vue 渲染一份 + 旧代码再渲染一份）。
