---
area: playback
type: chore
since: v2.1.2
---

央视频分片请求预算再紧一档：正常路径 2 轮 × ≤4 候选 → **1 轮 × 2 候选**（用户 12-18 17 时裁定）。

- `SEG_CAND_LIMIT`: 4 → 2；新增 `SEG_ROUNDS = 1`，`segment()` 主路径改用 `(SEG_ROUNDS, SEG_CAND_LIMIT)`。
  坏片单次 `fetch_segment` 上限 5 发 → 2 发；之后仍是「换票重刷 + 1 候选」一次，再往后每片 1×1、两片后 `seg_unhealthy` 零请求。
- 候选本来就只对应主/备两家 CDN（原地址 / 目录拼接 / 去 `bk` 换边），第 3、4 个是别名；第 2 轮「等 700 ms 再试首位」对整段 403/502 无效。`rounds > 1` 的参数位保留。
- 单测 `segment_candidates_respects_request_budget` 改为断言 `SEG_ROUNDS=1`、`SEG_CAND_LIMIT=2`、候选数 2/2/1。
- 文档 `docs/ysp-upstream-policy.md` §4/§6 同步。
