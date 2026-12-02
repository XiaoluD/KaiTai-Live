---
area: player
type: fix
since: v1.6.9
---
修复 GPU 渲染模式下直播画面上下颠倒

GPU 渲染刚上线时部分频道画面倒置（人物、台标、字幕全反）。根因是读回像素后又做了一次逐行翻转——mpv 的 GPU renderer 渲染到 FBO 时已按正常图像方向写入，glReadPixels 读回即是 CGImage 期望的顺序，再翻一次就倒过来了。已去掉多余翻转，真实直播源（CCTV2 财经）实测画面方向正常。
