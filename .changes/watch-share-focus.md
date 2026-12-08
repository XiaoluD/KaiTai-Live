# 一起看：共享画面交互与通话条收敛（v1.9.0 第一轮）

## 共享画面（web/js/80-watch.js）
- 共享 tile 点击放大（.watch-focus 覆盖主屏），再点收回
- 共享自动切换：成员收到 screen_share → 自动放大 + 暂停本机节目 + 6 秒可撤回 toast「返回跟随」；停止共享自动恢复播放
- 共享优先入口：房主共享按钮三选一（本应用/窗口/桌面），本应用抓不到自动回退窗口选择器
- 停止共享自动恢复（watchUndoToast/watchUndoAutoFocus）

## 通话条与浮窗
- 新增 #watchBar 底部常驻通话条（开麦/摄像头/共享/成员/邀请/面板/离开），sync 函数 watchSyncBar（含房主标签去重）
- 摄像头 tile 进 #watchFloat 可拖拽 PiP 小窗（watchMakeDraggable）

## 音频体验
- 说话降背景音：activeSpeakers → 远端有人说话时本机节目音量降到 30%（mpv 与 <video> 双路），停说 2 秒恢复；音量滑杆 input 时按避让比例重算
- 跟随模式回声消除：开麦强制 AEC/降噪/自动增益（不静音本机节目）

## 邀请链接
- ?watch=房间码&key=密钥 免密自动进房，失败回退手动面板
- watchCopyInvite() 复制带密钥链接；/api/rotate 撤销旧链接（服务端校验 key）

## 布局/样式（web/styles.css / index.html）
- 一起看抽屉改模式卡片发起（#watchModeFollow/#watchModeShare）
- 抽屉瘦身：设备/共享按钮收敛到通话条，留房间码 + 撤销链接 + 离开
- 新增 .watch-focus/.watch-undo/#watchBar/.wb-btn/#watchFloat/.watch-mode-card/.watch-room-sub 及全屏适配

## 冒烟
- tools/smoke/watch-audio.js：9 断言全绿（模式卡片/开麦/双向订阅/回声消除/摄像头 PiP/共享自动切换/点击放大/通话条布局）
