---
area: watch
type: fix
since: v1.7.1
---

修复一起看连麦「麦克风权限有、也开着，但听不到对方声音」：LiveKit SDK 订阅远端音轨成功后不会自动挂载 `<audio>` 元素，必须显式 `track.attach()`，否则完全没有声音输出通道。

- 订阅到远端音轨时显式 `track.attach()`，attach 内部自带 play，有声 autoplay 被拦截时走既有的「点面板恢复」提示兜底
- WKWebView 侧放开有声自动播放策略（`mediaTypesRequiringUserActionForPlayback = []`），远端音轨可即时出声
- 开/关麦克风后顺手恢复可能被拦截的远端声音（`room.startAudio()`，用户手势上下文内生效）
- 新增音频链路冒烟 `tools/smoke/watch-audio.js`：双端 fake 麦克风互验发布/订阅/挂载三断言
