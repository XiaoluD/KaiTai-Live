---
area: ui
type: fix
since: v1.9.12
---

页脚应用图标放大到 32px；影院布局去掉侧栏玻璃、并把顶栏整个隐藏。

- `.brand-logo` 26 → 32（用户「底栏最左侧的应用图标大一点」）。上一轮刚把外圈描边与
  投影去掉，26px 在 13px 文案旁边压不住左侧。32 是这一行的上限：再大就要挤占
  `#count`（本来就在走省略号），而且 `.rail-foot` 每高 6px，`.chans` 就矮 6px。
- 影院布局侧栏去玻璃：底色从 `color-mix(--color-bg 92%/96%, transparent)` 改成
  不透明 `--color-bg`，`backdrop-filter: blur(26px) saturate(1.4)` 删除。
  原来那 4–8% 透明度会让视频从侧栏里透出来（读起来像脏玻璃）；而且 `backdrop-filter`
  每帧要对侧栏区域做一次离屏重绘，影院布局下它就压在原生视频层上，窗口放大时
  面积变大、成本线性上升 —— 这是「放大比缩小不顺手」的一半原因。
- 影院布局顶栏 `display: none`。三条前提都查过：顶栏里只剩 `#railExpand`（回程键）；
  回程键有等价物（图标轨「频道列表」走 `clickEl('#railToggle')`，收起态元素仍在、
  `.click()` 照常派发）；拖窗口靠原生 DragStripView，不靠顶栏。
  随之作废的一整套「顶栏做成压在画面上的渐隐浮层」规则（absolute + 渐变 + ::after +
  hover 提亮 + mac 补 84px）一并删除。
