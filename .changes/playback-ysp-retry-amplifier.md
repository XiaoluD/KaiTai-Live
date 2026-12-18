---
area: playback
type: fix
since: v2.1.2
---

央视频中继坏台切换的「重试放大器」封堵：不再把一次上游拒绝撞成持续拒绝。

真机 2026-12-18 13:42–13:47 会话：7 个中继台 4 成 3 败，`分片 502` 22 次、`预取未就绪` 12 次、
看门狗 `15 秒无首帧` 5 次 → 自动重载 4 次、`远程非 HLS` 7 次，但**只买了 4 张票**（票池满 0 次）。
告的是分片请求扇出，不是票池；而放大链条每一环都是我们自己的代码：

- 清单入库预取最新片：2 轮 × ≤4 候选 = 最多 8 发上游 GET
- mpv 要一片：`fetch_segment` 再 2 轮 × ≤4 = 最多 8 发 → 换票闸门一过又「新票 + 清单 + 预取 + 2×4」
- 分片全灭后 45 s 走远程，远程回非 HLS → 代码**仍回过期清单 200** → mpv 死磕已失效分片
- 本地刚失败且远程也失败时也**回过期清单 200** → mpv 去要死分片 → 15 s 无首帧 → 前端
  `yspRelayHeal` 探到 200 判「好了」→ 再 `loadfile` 整轮重来

改动（`src-tauri/src/relay/ysp.rs`）：

- 死片负缓存 `SID_DEAD_HOLD = 20 s`（表上限 32）：同一 sid 再来零上游请求直接 502
- `fetch_segment(rounds, max_cand)`：第 2 轮起只重试首位候选；单次上限 4+1=5 发（原 8）
- 降级预算：`seg_fail_streak > 0` 后每片只 1 轮 × 1 候选且不再换票；分片不通窗口内 `segment()` 零请求
- 预取降为 1 轮 × ≤2 候选；`seg_fail_streak > 0 / 分片不通 / 换票重刷中` 整段跳过
- `manifest()`：本地失败/熔断/分片不通且远程也失败 → **502 + 本地与远程双方原因**，不再回过期清单 200；
  `MANIFEST_FAIL_BACKOFF = 12 s` 内同台再来直接复述同一个 502（零上游请求；12 s < heal 20 s 补探）
- 单测 4 条新增：`sid_dead_cache_blocks_same_segment_and_expires`、`sid_dead_cache_is_bounded`、
  `manifest_backoff_window_is_short_but_covers_auto_heal_gap`、`segment_candidates_respects_request_budget`

顺带：`web/js/10-mpv-pip.js` 画质标准档 `cscale: 'ewa_lanczossoft'` → `'ewa_lanczos'`
（随包 mpv 不认 soft 变体，每次启动刷 7 条报错）。
