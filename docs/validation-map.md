# 开台直播 · 验证地图（Validation Map）

> 改了什么，最低成本跑什么。原则：**先跑最便宜的能证明改动的验证，再谈更贵的**。
> 所有脚本默认从仓库根目录执行。

## 0. 通用前置

```bash
# JS 语法（改任何 web/js/*.js 后第一件事，1 秒）
# 2026-12-08 订正：早期的 web/app.js 早已拆成 32 个脚本，这个文件不存在了。
for f in web/js/*.js; do node --check "$f" || break; done
# 只查改动的那个也行：node --check web/js/<改动文件>.js

# 构建产物核对（构建后必做，防误装旧包）
APP_VERSION=9.9.9 ./mac-app/build.sh   # 本地验证必须显式版本号，否则自更新回滚（见 §3）
diff -r web mac-app/build/开台直播.app/Contents/Resources/web
# ⚠️ 禁止 `./mac-app/build.sh | grep xxx` —— 管道吞退出码，构建失败也会"成功"
```

## 1. 改动 → 验证对照表

| 改动范围 | 必跑 | 补充 |
|---|---|---|
| web/*.js 任何改动 | `node --check` + `bash tools/test/run.sh` + 构建 + 无头 Chrome 冒烟（§2.1） | |
| 顶栏 / 控制条 / header 布局 | §2.2 按钮可点性 | 确认 `sendHeaderControls` 仍覆盖新按钮 |
| 频道列表 / EPG 渲染 | §2.1 + 人工看一眼列表渲染 | 大清单（5k+ 频道）滚动流畅性 |
| 一起看 watch | §2.3 双端链路 6 断言 | 依赖 ECS LiveKit/watch-svc 存活（`curl http://101.132.78.110:7882/healthz`） |
| 抽屉（新增/改动） | §2.2 + 手检：打开时 mpv 画面层收起、关闭恢复 | 抽屉同构见 docs/ui-contract.md |
| 快捷键 / 菜单 | `IPTV_MENU_ACT=1` 自检（§2.4） | 三步法缺一即静默失效（docs/architecture.md §3） |
| 源/收藏/EPG 逻辑（30/32/33/34 domain、31/35/36 UI） | §2.5 分层契约 + §2.6 事件链路 | 越层调用 `render*` 会被静态测试直接拦下 |
| 新增/改菜单项 | §2.5 `menu-wiring.js` + `IPTV_MENU_ACT=1` 端到端 | 漏登记 `cmds.on` 的表现是「菜单能点、什么都不发生」，不报错 |
| 跨文件挪动公用函数 | §2.5 全部 + `node tools/test/coupling.js` | 闸门是「双向依赖 = 0 对」，出现任何一对都会红 |
| 抽屉开关 / 录制规则 tick / 预约写盘 | §2.5 `drawer-probe.js` + 手检：开抽屉时画面层收起、关抽屉恢复 | 浏览器下无原生桥，覆盖层恢复要手检 |
| 拆文件 / 挪函数（再平衡） | §2.5 全部 + `coupling.js` + `fn-coupling.js` | 文件级要 0 对；函数级环要在白名单里且写明原因 |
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

断言（5 条）：bookBtn 点击 → bookScrim 打开；watchBtn → watchScrim 打开（已配端点）；
未配端点 → 不开面板（提示而非空抽屉）；**在设置面板填地址 → 保存 → 立即能开；
清除 → 重新不可用**。后两条 2026-12-08 补：第一版只做了底层配置层，界面上无处可填，
「底层能力有了、用户够不到」于是被这条断言钉住。背景：DragStripView 曾吃掉整条顶栏点击（2026-12-02）。
浏览器端只能验 JS 层；原生 hitTest 穿透靠 App 内人工点一下预约/录制确认。

### 2.3 一起看双端链路

```bash
node tools/smoke/watch-pair.js
```

断言 6 项：建房（6位码）/ 加入成员互见 / B→A 聊天 / A→B 聊天 / 房主切台跟随 / 房主离开成员自动回大厅。

2026-12-08 起有两条服务端路径，跑之前先确认端点填的是哪条：
- **ECS 自建**（`watch-svc:7882` + 自建 LiveKit SFU）：需要外网可达；原探针 `curl http://101.132.78.110:7882/healthz`
- **LiveKit Cloud + Worker**（`server/livekit-token/`，推荐）：端点填 Worker 的 `https://…workers.dev`，无需 ECS。
  免费 Build 档超额是硬失败（不是扣费），验双端前先看 `npx wrangler tail` 有没有签票错误

端点由「设置 › 服务端点」或部署注入提供，源码里没有硬编码地址；未配置时脚本会如实失败而不是连旧地址。

### 2.4 菜单端到端自检（App 内，人工配合）

```bash
IPTV_MENU_ACT=1 /Applications/开台直播.app/Contents/MacOS/KaiTai
```

判定标准：网页状态真的变了（不是菜单能点）。

### 2.5 纯函数单测（node --test，秒级，不用起 App）

```bash
bash tools/test/run.sh
```

`tools/test/harness.js` 用 `vm` 造最小浏览器环境，**加载 web/js 下的真实源码**（不是另抄一份副本），
因此测的就是 App 实际跑的那份代码。当前 64 例：频道名归一化 / EPG 别名 / 清单解析与回写 /
token 签发契约（`livekit-token.test.js` 直接加载 `server/livekit-token/src/worker.mjs`，
签名用 `node:crypto` 独立复算，房主凭证伪造、房间不存在、未配密钥各有断言）/
端点配置层契约（`endpoints.test.js` 单独跑 `00-config.js`：两层都空则禁用 / 脏值与坏 JSON 安全退化 /
**用户显式设置压过部署注入** / `save` 立刻改内存值 / 清除回落注入 / 拒写时 `persisted=false`）/
回看 URL / 存储层 / 事件总线 / 设置写入口 / 分层契约 / 文件级零环 / 加载顺序 / 函数级环白名单 /
命令登记数（运行期口径）/ 底层组不引用上层。

**加载顺序的唯一真相来源是 `web/index.html`**：`harness.js` 解析 html 得到脚本顺序，
原先那串手写的 `DEFAULT_FILES` 已经删掉。`00-core` 顶层就调 `store.json(...)` 和
`bus.setLogger(...)`，顺序一错单测立刻炸——而不再靠人工比对两个文件。
`99-boot.js` 顶层就一句 `boot()`，加载它等于跑完整启动流程，单测默认跳过；
它的完整性由「index.html 恰好引入全部脚本」那条断言守。

分层契约（`tools/test/layers.test.js`）是静态扫描 + 运行期订阅数断言：domain 层不许出现
`$()`、不许调 `render*`/`toast`、两层的函数不许重名、`epgListFor` 只能定义一次、
**文件级双向依赖必须为 0 对**（2026-12-07 清零：此前最后一对 `60-rec-book ↔ 70-epg-ai`
已按职责搬正，`60 → 70` 引用归零，`70 → 60` 剩 9 个单向依赖）。白名单现在是空数组——
出现新的环当场修，不要往白名单里塞名字。
这类约束靠人工评审会漏，交给测试守。

耦合统计可以单独跑，看谁在跟谁互相引用：

```bash
node tools/test/coupling.js      # 文件级：32 个文件 / 173 条边 / 0 对双向 / 0 个环
node tools/test/fn-coupling.js   # 函数级：找 2~6 节点的调用环（白名单外的会红）
```

两个工具都只报告、不做判定，闸门在 `layers.test.js`——CLI 若按「环数 > 0」退出非零，
白名单里的已知环会让 CI 永远红。

菜单接线单独跑（静态比对 main.swift 与 `cmds.on` 登记）：

```bash
node tools/test/menu-wiring.js
```

### 2.6 分层事件链路（domain emit → UI 重画）

```bash
node tools/smoke/layer-probe.js
```

断言 16 项，覆盖 `sources:reloaded` / `prefs:changed` / `ui:toast` 三条链路真的驱动了界面：
收藏后分类行计数变化、停用源后聚合条目与列表 DOM 同步减少、轻提示真的弹出。

**取全局符号的坑**：`state` / `bus` / `EV` / `store` 都是顶层 `const`，落在全局词法环境而不是
`window` 上。`page.evaluate` 会把字符串包进函数里的 `eval`（局部作用域），**看不见这些绑定**；
必须用 `addScriptTag` 注入 `<script>`（脚本级作用域）把符号桥到 `window.__L`。

### 2.7 发版全量清单

1. `bash tools/test/run.sh`（单测 + 分层契约 + 耦合上限 + 菜单接线，秒级）
2. `bash tools/smoke/run-all.sh`（健康 + 按钮 + 分层链路 + 抽屉/规则 tick，一次跑完）
3. `node tools/smoke/watch-pair.js`（若动了 watch 或桥）
4. 构建 + 核对产物 js 清单与 mtime + 装包人工冒烟（播放一个频道 / 开一次抽屉）
5. 双 tag → CI 绿 → release 双资产齐全 → `gh release edit <tag> --latest` 确认

## 3. 已知坑位（验证时要特别盯的）

- **build.sh 管道吞退出码**：`| grep` 后 grep 匹配 error 也返回 0 → 必须核对产物 mtime
- **⚠️ 本地构建版本号陷阱（2026-12-07 踩了两小时）**：`APP_VERSION` 不显式传就取 `git describe`
  （当前是 1.6.9），低于线上最新 release（1.9.0）。App **启动后静默调 `appupdate check`**，
  `settings.autoInstall` 默认开着 → **15–20 秒后自动下载并 install，把整个 .app 换回 release 旧快照**
  （解压保留原 mtime，症状是 `Resources/web/js` 自己变回十几个文件）。
  表现极像"前端改动不生效"，极易误判成 `cp -R` 嵌套或缓存。
  **本地验证一律 `APP_VERSION=9.9.9 ./mac-app/build.sh`**；验收时确认 `Resources/web/js` 文件数符合预期。
- **取全局符号**：`state`/`bus`/`EV`/`store`/`watchState` 都是顶层 `const`，不挂 `window`。
  `page.evaluate` 看不见它们（局部 eval），要用 `addScriptTag` 注入 `<script>` 桥接（见 §2.6）
- **⚠️ 耦合分析器的正则口径坑（2026-12-07 修）**：`coupling.js` 的 `strip()` 原先只认识 `' " ` 三种字符串，
  遇到正则字面量（如 `00-core.js` 的 `/[&<>"']/g`）会把里面的引号当成字符串起点一路吞到下一行，
  连带丢掉中间的花括号 → 顶层声明的 `{}` 深度从此错位，该文件后半段函数全都不在册。
  症状是「明明在引用，边里却没这个符号」，等于给双向依赖开漏报口子。已补正则识别（含 `[...]` 字符类）；
  修好后当场多查出 `00-core ↔ 05-bus` 一个真环（`bus` 日志写死 `nativeBridge`），已用 `bus.setLogger` 注入解掉。
  **教训：耦合数字变小先怀疑工具，别急着庆祝。**
- **无头 Chrome 里 stageTop/REC 按钮 hidden**：REC_SUPPORT=false，recBtn 点击无反应是正常现象，别误判为回归
- **双端测试房服务器残留**：watch-svc 有 cleanup 自动清理，测试房间码无需手工删

## 4. 维护规则

新增功能交付时**顺手补一行对照表 + 一个断言**（如果适用）——这就是验证地图的生长方式。验证脚本坏了要修，不许注释掉断言让它"绿"。

重构类改动（拆文件、挪函数、加事件）交付时**跑一次 `node tools/test/coupling.js`**：
双向依赖必须是 0 对。出现新环先按「谁的东西放错了位置」去查——近两次的真实病因都是
「A 文件里躺着 B 的东西」或「最底层引用了另一个最底层」，加事件往往只是掩盖，不是修复。
