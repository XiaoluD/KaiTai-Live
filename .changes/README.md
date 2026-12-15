# .changes · 发布笔记

> 每个用户可见改动一份笔记，**在改动落盘的当次交付里写**（上下文最新鲜时）。
> 发版时 `node tools/release/build-notes.mjs` 汇总生成 CHANGELOG.md 段落 + GitHub Release 正文。
> （约定学自 IPTVnator release-pipeline：笔记在 PR 时写、发版时扇出。）

## 文件名

`<area>-<slug>.md`，area 取小写领域词：`watch` / `ui` / `playback` / `rec` / `book` / `ai` / `epg` / `release` / `build`

## 格式

```markdown
---
area: watch
type: feature        # feature | fix | perf | change | docs
since: v1.6.6        # 预计随哪个版本发布（发版脚本按此分组）
# skip: true         # 可选：不进用户更新日志（调研记录 / 已撤回的试制 / 内部流程），文件仍留档
---

一句话摘要（用户视角，不超过一行）。

- 细节 1（可选，面向 changelog 读者）
- 细节 2
```

## 规则

1. 纯内部重构/文档/CI 改动**不写**笔记（不扇出给用户）
2. 笔记禁止出现内部术语（action 名、函数名）——读者是用户
3. **摘要那行不要自带 `**` 加粗**：发版脚本会把整行包进 `**…**`，套两层会生成
   `- **摘要：**原生**…` 这种破格式（2026-12-12 实际踩到）
4. 发版脚本把 since 相同的笔记按 type 分组（feature/fix/perf/change）拼进 CHANGELOG 与 Release 正文，然后**不删除**笔记文件（我们存档，与 IPTVnator 删除策略不同——单人仓库留痕更值钱）
5. 计划中的版本没发就并进下一个版本时（v2.0.0 就把 v1.9.11/v1.9.12 并了），把那批笔记的 `since` 改成实际发布的版本号——`since` 是「随哪个版本发」不是「写于哪个版本」
6. 不进用户日志的笔记（规则 1 的例外情况、试制后撤回的、纯调研）加 `skip: true`，脚本会跳过
