---
area: internal
type: refactor
since: v1.9.1
---

无用户可见变化（纯内部重构）。这轮补的是上一轮没做完的部分：文件级已无环，
但「单测只覆盖 40% 文件」「加载顺序靠手抄」「一个文件塞四件事」还没解决。

## 单测覆盖从 6/15 文件扩到全部（跳过启动器）

- `harness.js` 的加载顺序改成**解析 `web/index.html`**，不再是一串手写死的数组。
  `00-core` 顶层就要 `store.json(...)` / `bus.setLogger(...)`，顺序错了单测当场炸，
  而不是等线上白屏。
- 补齐假 DOM（`matchMedia` / `getElementById` 返回持久壳 / `append` 等），
  原来卡在 `20-pwa-boot` 的 `window.matchMedia` 就停了，60/70 从来没被单测加载过。
- 定时器改成「只登记不执行」：`99-boot` 顶层一句 `boot()`，真定时器会把进程挂住。
- 用例 37 → 41。

## 拆掉 60-rec-book.js（1282 行，四块职责）

| 新文件 | 内容 |
|---|---|
| `55-epg-picker.js` | 频道下拉 + 今日节目预览（录制抽屉与预约抽屉共用，不属于任何一方） |
| `60-rec.js` | 录制任务引擎 + EPG 定时规则 + 完成提醒 + 录制抽屉 |
| `62-book.js` | 预约时间线引擎 + 甘特图 + 预约抽屉 |

共用件 `esc` / `REC_DAYS_LABEL` / `ruleDayMatch` / `hideAllDrawers` 下沉 `00-core.js`。
拆分后文件级仍是 **0 对双向依赖**（17 个文件 / 72 条边），`60 → 55 ← 62` 单向。

## 函数级调用环：修掉 2 个，如实登记 4 个

文件级看不见「同一文件内 A 调 B、B 又调 A」。新增 `tools/test/fn-coupling.js`
找 2~6 节点的环。

修掉的：
- `refreshRecDrawer ↔ renderRecList` 实为**三节点环**（`renderRecList → deleteRuleById →
  refreshRecDrawer → renderRecList`），改成 `rec:tasksChanged` 事件广播后单向。
- `playChannel ↔ renderSrcSwitch` 改成订阅 `channel:switched`。

留下的 4 条都是**业务上真实的回流**，写进白名单并注明理由：
- 播放失败重试链 3 条（要拿返回值判断还有没有下一条线路，包成事件会丢返回值且把同步变隐式）
- 预约弹层 1 条（甘特点开详情 → 确认后重画列表 → 列表重建甘特）

## 验证

单测 41/41；菜单接线 34↔34；`RUN-ALL: OK`；
`drawer-probe` 13 项（含 55 填充 61 个频道、62 预约写盘往返 seq 递增）。
