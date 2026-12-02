# 开台直播 · 验证地图（Validation Map）

> 改了什么，最低成本跑什么。原则：**先跑最便宜的能证明改动的验证，再谈更贵的**。
> 所有脚本默认从仓库根目录执行。

## 0. 通用前置

```bash
# JS 语法（改任何 web/*.js 后第一件事，1 秒）
node --check web/app.js

# 构建产物核对（构建后必做，防误装旧包）
./mac-app/build.sh && ls -la mac-app/build/
# ⚠️ 禁止 `./mac-app/build.sh | grep xxx` —— 管道吞退出码，构建失败也会"成功"
```

## 1. 改动 → 验证对照表

| 改动范围 | 必跑 | 补充 |
|---|---|---|
| web/*.js 任何改动 | `node --check` + 构建 + 无头 Chrome 冒烟（§2.1） | |
| 顶栏 / 控制条 / header 布局 | §2.2 按钮可点性 | 确认 `sendHeaderControls` 仍覆盖新按钮 |
| 频道列表 / EPG 渲染 | §2.1 + 人工看一眼列表渲染 | 大清单（5k+ 频道）滚动流畅性 |
| 一起看 watch | §2.3 双端链路 9 断言 + §2.6 音频链路 3 断言 | 依赖 ECS LiveKit/watch-svc 存活（`curl http://101.132.78.110:7882/healthz`） |
| 抽屉（新增/改动） | §2.2 + 手检：打开时 mpv 画面层收起、关闭恢复 | 抽屉同构见 docs/ui-contract.md |
| 快捷键 / 菜单 | `IPTV_MENU_ACT=1` 自检（§2.4） | 三步法缺一即静默失效（docs/architecture.md §3） |
| mac-app/*.swift | 构建（编译即验证）+ §2.2 + 相关功能手检 | Swift 编译错误 build.sh 会报，看 exit code |
| 发版前 | §2.5 冒烟全量 + 双 tag + release 资产核对 | |

## 2. 冒烟脚本（tools/smoke/）

### 2.1 页面健康检查（最快，无头 Chrome 一次跑完）

```bash
node tools/smoke/health.js
```

断言：页面标题 / `hasLivekit` SDK 加载 / 频道列表元素存在 / 无 JS pageerror。**改动 web 层后跑这个 + 构建，就是最低成本闭环。**

### 2.2 按钮可点性（顶栏穿透回归）

```bash
node tools/smoke/buttons.js
```

断言：bookBtn 点击 → bookScrim 打开。背景：DragStripView 曾吃掉整条顶栏点击（2026-12-02）。浏览器端只能验 JS 层；原生 hitTest 穿透靠 App 内人工点一下预约/录制确认。

### 2.3 一起看双端链路

```bash
node tools/smoke/watch-pair.js
```

断言 9 项：建房（6位码）/ 加入成员互见 / B→A 聊天 / A→B 聊天 / 房主切台跟随 / 房主离开成员自动回大厅 / 进房自动开播（成员 hello 握手 → 房主应答当前频道+线路，成员自动跟上）/ 手动选线不被房主广播打回（同台多线路时）/ 关自动跟随只提示 + 「跟上」手动同步。需要外网可达 ECS。

### 2.4 菜单端到端自检（App 内，人工配合）
```bash
IPTV_MENU_ACT=1 /Applications/开台直播.app/Contents/MacOS/KaiTai
```

判定标准：网页状态真的变了（不是菜单能点）。

### 2.5 发版全量清单

1. `node tools/smoke/health.js && node tools/smoke/buttons.js`
2. `node tools/smoke/watch-pair.js && node tools/smoke/watch-audio.js`（若动了 watch 或桥）
3. 构建 + 核对 mtime + 装包人工冒烟（播放一个频道 / 开一次抽屉）
4. 双 tag → CI 绿 → release 双资产齐全 → `gh release edit <tag> --latest` 确认

### 2.6 一起看音频链路

```bash
node tools/smoke/watch-audio.js
```

断言 3 项：A 开麦本地发布 / B 订阅到 A 音轨且 `attachedElements>0`（真实挂载出声通道）/ B 开麦 A 侧同理。双端 fake 麦克风（`--use-fake-device-for-media-stream`），无需真人操作。需要外网可达 ECS。

## 3. 已知坑位（验证时要特别盯的）

- **build.sh 管道吞退出码**：`| grep` 后 grep 匹配 error 也返回 0 → 必须核对产物 mtime
- **版本号取 git describe**：不打 tag 构建出的版本号是旧的，自更新不会命中
- **watch 模块**：`watchState` 是 const 不挂 window，DOM 断言用 `#watchRoom.hidden` 等
- **无头 Chrome 里 stageTop/REC 按钮 hidden**：REC_SUPPORT=false，recBtn 点击无反应是正常现象，别误判为回归
- **双端测试房服务器残留**：watch-svc 有 cleanup 自动清理，测试房间码无需手工删
- **网页端访问密码门**：演示/冒烟脚本先 `localStorage.setItem('kaitai-auth-ok','ok')` 再 reload 绕过（密码 8800，App 内免密）
- **中继重复响应头（2026-12-02 已修）**：YspRelay 的 `.ts`/`.m3u8` 曾自带 Content-Length/Cache-Control，与 main.swift respond 统一拼装层重复——curl 能忍但 Node 等严格客户端直接 `Parse Error` 断开。已改为只在响应体构造层写 Content-Type，长度与缓存头一律由拼装层出
- **无头截图黑画面**：Chrome CDP 截图不含视频合成层，且 4K 台多为 HEVC 无法解码（videoWidth=0）；要真实画面用 H.264 台（如湖南卫视 /ysp 中继线）+ canvas drawImage 抓帧
- **连麦无声根因（2026-12-02 已修）**：LiveKit SDK 订阅远端音轨后**不会自动挂载** `<audio>` 元素（`attachedElements` 为空），订阅成功≠能出声。必须监听 `trackSubscribed` 显式 `track.attach()`。验证音频链路看 `attachedElements.length`，别数 DOM 里的 `<audio>`——attach 的元素不进 DOM 也能出声。WKWebView 侧另需 `mediaTypesRequiringUserActionForPlayback = []` 放开有声 autoplay

## 4. 维护规则

新增功能交付时**顺手补一行对照表 + 一个断言**（如果适用）——这就是验证地图的生长方式。验证脚本坏了要修，不许注释掉断言让它"绿"。
