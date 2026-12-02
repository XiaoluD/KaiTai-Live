---
area: player
type: feature
since: v1.6.9
---

画质增强改为 GPU 渲染，按钮从"假开关"变成真实生效

之前画质按钮三档（关/标准/锐化）切换正常，但画面纹丝不动。根因是软件渲染器（MPV_RENDER_API_TYPE_SW）不读 scale/cscale/deband/sharpen 这些 GPU renderer 选项——参数写进了 mpv 却无人消费。

现在改为 GPU 优先渲染：
- 离屏 OpenGL 3.2 context + FBO，mpv 用 API_TYPE=opengl 渲染，画质参数真实生效
- 视图层级不动（仍是 layer-backed NSView + layer.contents），规避 NSOpenGLView 叠在 WKWebView 上黑屏的老坑
- GPU 建不起来时自动回退软件渲染，老机器仍能播（只是画质按钮无效）
- 锐化档强度从 0.35 提到 2.0（mpv 官方建议可见范围 2–4）：同帧实测 PSNR 0.35 档 48.5dB 几乎无差异、2.0 档 30.1dB 肉眼可见
- 标准档保持温和（高质量缩放 + 去色带，不锐化），两档定位区分清楚：想要干净选标准、想要锐利选锐化
