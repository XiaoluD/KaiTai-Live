---
area: internal
type: refactor
since: v1.9.7
---

`80-watch.js` 拆成五个文件，顺带删掉两处死代码（含一个被同名函数覆盖的「停止共享」）。

- 拆分依据是**函数级依赖矩阵**，不是行数：`80`（状态/会话/成员/跟随/模式）→ `81`（画面层）→
  `82`（房间层）→ `83`（共享与设备）→ `84`（装配），加上挪出去的 `76-topbar-hittest`。
  文件数 32 → 37，最大文件 1,482 → 378 行，双向依赖仍 0 对、强连通分量 0、2–6 节点环 0。
- 拆之前先清了两处死代码，否则同名覆盖会变成「靠加载顺序决定谁生效」：
  - `watchStartShare`（61 行，mpv 渲染帧 → canvas → LiveKit 那条链）零调用 ——
    正是 `docs/B-MIGRATION.md` 里点名的「293 个顶层函数中唯一零引用的一个」。
  - `watchStopShare` 有两个同名实现（一个停播放器画面共享、一个停屏幕共享），后者覆盖前者，
    导致 `WATCH.sharing` 恒为 false、`participantConnected` 里那句广播条件永远不成立。
  合计删除 80 行。
- 两条约束写进了 `architecture.md`：`watchConnect` 与 `watchPollMeeting` 必须同文件（否则
  文件级双向依赖），`84` 必须最后加载（入口调用是立即执行的顶层语句，声明提升救不了它）。
- 验证：92 条单测 + 全部静态闸门 + 23 项前端冒烟 + 真机（WKWebView）health/topbar/buttons/
  drawer-hidden 全绿。
