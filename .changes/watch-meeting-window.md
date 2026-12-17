# 一起看：共享模式独立会议窗口 + 房间模式权威化

## 服务端 watch-svc（已部署 ECS，备份 .bak-20261204b）
- `/api/create` 存并返回房间 `mode`（follow/share），`/api/join` 回传房间 mode
- 新增 `/api/resume`：房主凭邀请密钥回接（发房主 token）
- 新增 `/api/mode`：房主切换房间模式（跟随 ⇄ 共享）
- 新增 `/api/meeting`：会议窗口心跳（3s）；`/api/room?code=` 查询模式+心跳时间戳
- 冒烟：create(mode=share)→room→meeting open→resume(对/错 key)→meeting close 全过

## 新页面 web/meeting.html（独立「一起看」窗口，原型屏4 腾讯会议式浅窗）
- 参数 code/token/ws/nick/host/key，直连 LiveKit（复用主程序 token，不重复签证）
- 布局：顶栏（房间码点击复制邀请）/ 主区（共享画面优先，⇄ 切宫格）/ 右侧参会者+聊天 / 底部控制条（开麦·AEC / 摄像头 / 共享三选一 / 邀请 / 离开）
- 共享走 getDisplayMedia（窗口/桌面带 displaySurface 偏好；「小丑鱼窗口」=选择器里选它）
- 心跳 3s；pagehide 发 open:false；离开广播 bye 并请求原生关窗
- 冒烟 tools/smoke/watch-meeting.js：5 断言全绿（进房+心跳/访客链接进房/双向聊天/关窗归零），零 pageerror

## mac-app/main.swift
- 新增 MeetingWindowController：第二 NSWindow（titled/1100x720/位置记忆）+ EditingWebView
  + MediaPermissionUIDelegate + 专用 Bridge（只收 watch-win close）
- JSBridge 新增 `watch-win` action 与 watchWinHandler，AppDelegate.handleWatchWin 落点

## 主页面（80-watch.js / index.html）
- 房间模式以服务端为权威：进房存 mode，「成员（…）」文案跟随模式切换
- 选「共享我的屏幕」建房 → 原生弹会议窗口并托管：本机断开房间连接继续播节目，
  通话条变「🖥 会议窗口接管中」；跟随房房主点通话条「共享」=无缝升级共享模式
- 轮询 /api/room：窗口关闭或心跳超时 10s → /api/resume 自动以房主身份回接
- 离开房间连会议窗口一起关；openWatchDrawer 在托管态不再跳回大厅

## 注意
- 托管期间房主在主程序切台不会广播（连接在窗口里）；成员看到的是共享画面，无影响
- 网页版（无原生桥）行为不变：应用内共享兜底

## 钢人修正（同日）
- 防提权：/api/resume 除校验密钥外还要求昵称=建房房主（否则链接持有者可自助领房主 admin token）
- 托管期间禁止撤销邀请链接（密钥换了回接会 403 死循环）；轮询遇到密钥失效/房间过期主动放弃并提示，不再无限重试

## 视频渲染重写 + 扁平化图标（用户实测反馈后，同日第二轮）
- 根因：旧渲染对聚焦轨 track.detach() 把宫格里的 <video> 销毁 → 宫格/停共享后黑屏；
  非主画面轨只挂在隐藏的宫格里 → 共享时摄像头无处可看
- 新模型「一轨一元素」：track.attach() 只调一次，.cell 单元格用 appendChild 在
  主画面槽 / 浮动缩略图条(#mThumbs) / 宫格(#mGrid) 之间移动，不重建不停播
- 主画面优先级：远端屏幕共享 > 远端摄像头 > 本地摄像头；本地共享不本地预览（避免回环），
  以「共享中」角标（左下角，避让主画面姓名标签与窗口按钮）+ 空态文案代替
- 控制条重设计：圆形扁平按钮 + stroke 风格内联 SVG（麦/摄像头/共享/链接/聊天/挂断），
  激活蓝、共享红、挂断红底；参会者列表同步换 SVG 小图标
- 新增可视化 E2E tools/smoke/watch-meeting-visual.js（假摄像头/假共享流，逐步截图断言）：
  A 摄像头进主槽 / B 共享中摄像头可见 / C 宫格两格在播 / D 停共享恢复 /
  E 远端摄像头进主槽+本地进缩略图 / F 远端共享优先+停止恢复 —— 6 步全绿
- 回归：audio 9/9、meeting 5/5、delegate 4/4、visual 6/6，零 pageerror

## 第三轮：WKWebView 黑屏根治（真机实测反馈后）
- 根因（真机截图定位）：WebKit 对「游离 DOM 或在节点间移动的 video」会停画——
  ① 本地共享被排除在主画面外、cell 从未挂进 DOM → 宫格里永久黑屏；
  ② 主槽↔宫格之间 appendChild 移动 video → 再次切换后连摄像头也黑
- 根治：所有 .cell 永久挂在 #cells 容器里（addTile 即入 DOM），主画面/缩略图/宫格
  只切 CSS class（.is-main）与行内定位，DOM 零移动；布局变化后 play() 踢醒暂停视频
- 行为对齐腾讯会议：本地共享也进主画面本地预览（不再"本地不预览"）；
  主画面优先级=任何屏幕共享 > 远端摄像头 > 本地摄像头；无共享时单摄像头占主画面（同腾讯会议）
- 主画面姓名标签移到左上角，「共享中」角标左下角上移避让，不再遮挡画面内容与窗口按钮
- watch-meeting-visual.js 断言同步更新（B 步改为 共享进主槽+摄像头缩略图），6/6 全绿
