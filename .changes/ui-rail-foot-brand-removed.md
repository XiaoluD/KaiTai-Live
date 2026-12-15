---
area: ui
type: change
since: v1.9.12
---

侧边栏页脚最左的 32px 品牌小图标删掉了，「显示 N / M 个频道」读数直接贴左。

- 删的是 `.rail-foot .foot-row` 里那颗 `.brand-logo`（`./icons/icon-192.png`）与配套 CSS；
  `#count` 成为这一行第一个子元素，文字左移约 40px，并多出一点宽度给读数。
- 页脚只剩「读数 + 一起看 / 设置两颗工具键」；窄侧栏（≤960）原来靠隐藏 logo 让位的规则一并撤销。
- 品牌名仍在窗口标题与菜单里，页脚不再放品牌图形（不要再加回来）。
- 同步更新 docs/ui-contract.md 的页脚说明与工具抽屉结构基线 tools/test/fixtures/drawers.json
  （新增了外观页的「应用图标」一行）。
