# 小丑鱼 · Nemo

![version](https://img.shields.io/github/v/release/XiaoluD/Nemo) ![platform](https://img.shields.io/badge/platform-macOS-lightgrey) ![license](https://img.shields.io/badge/license-GPL--2.0-green)

内置 libmpv 播放内核的网络电视直播客户端。点开频道就出画面——无广告、无依赖、关窗即释放资源。2.0 起外壳为 Tauri 2（Rust + 系统 WebView），并新增启动页、画面右上角台标与画中画浮窗。

> 2026-12-16 起更名为「小丑鱼 / Nemo」（曾用名：摸鱼台 MoYuTai、开台直播 KaiTai）。仓库地址改为 `XiaoluD/Nemo`，应用内更新主资产改为 `nemo-full-arm64.zip`；bundle id 由 `top.wusi321.kaitai` 换为 `top.wusi321.nemo`。设置、收藏、观看记录、预约与自定义源原样沿用 —— 首次启动自动复制旧版应用数据与 WebView 存储（只拷不删）；录制默认目录改为 `~/Movies/小丑鱼`（旧目录 `~/Movies/摸鱼台` / `~/Movies/KaiTai` 存在则沿用）。安装包里另附旧名兼容副本（`moyutai-full-arm64.zip`、`kaitai-full-arm64.zip`）供尚未升级的旧客户端自更新。

<p align="center"><img src="docs/shots/main.png" width="880" alt="小丑鱼主界面：侧栏频道列表 + 正在播放的画面"></p>

## ✨ 特性

| | |
|---|---|
| 🎬 **全格式直连** | 内嵌 libmpv，HLS / FLV / RTMP / MPEG-TS 直连源站，VideoToolbox 硬解 |
| 🤖 **AI 节目管家** | 接入任意 OpenAI 兼容接口（DeepSeek / GLM 等），结合全量节目单推荐；对话一句话创建录制（⏺）或预约（⏰），点按钮即生效 |
| ⏺ **定时录制** | 按节目单对齐（±2 分钟掐头去尾），四种重复模式；字节级流拷贝零转码，可选 HEVC 硬压；已开播自动补录 |
| ⏰ **预约播放** | 甘特时间线预约节目，到点自动切台；冲突最新优先，已完结自动清理 |
| 🔍 **节目搜索** | 同时搜频道名与节目名，命中标注「正在播 / 即将播」 |
| 🖥 **一起看** | 房间码邀请好友同看：跟随切台（房主换台全员自动跟上）、视频通话与连麦、屏幕共享（桌面 / 窗口 / 应用），可弹出独立会议窗；多线路频道成员可自选线路 |
| 📊 **流信息面板** | 画面右上角一枚图标，点开看这一路流的封装协议、播放内核、分辨率 / 编码 / 位深 / 帧率 / 码率、已播与缓冲时长、是否经中继，以及可复制的完整播放地址 |
| 🎨 **四档主题 × 五套配色 × 明暗 × 图标** | 主题（原生 / 深色 / 影院 / TV，切整个应用的骨架）× 配色（默认 / 石墨 / 宣纸 / 青瓷 / 靛蓝，切色相）× 明暗（浅色 / 深色 / 跟随系统）三条轴**正交**组合；深浅两套各自校准对比度。Dock 图标浅色 / 深色两行各 8 张图稿任选，随当前明暗切换 |
| 🧭 **双轨导航** | 日常布局在左侧常驻一条 64px 图标轨（频道库 ｜ 收藏 · 最近 ｜ 指南 · 一起看 · 提醒，设置钉在底边），与频道栏并排；频道栏可钉住（不钉住时点空白自动收起） |
| ⬆️ **更新进度可见** | 检查更新、下载、解压、替换全程有反馈：窗口顶部一条进度条 +「下载中 42% · 44.0 MB / 104.0 MB · 3.2 MB/s」，失败说明原因并复原按钮；安装包先校验哈希与签名再替换，换包失败自动回滚到原版本 |
| 🚀 **播放体验** | 画面内控制条（暂停 / 音量 / 重试 / 画质 / 画中画 / 全屏，自动淡出）、双击全屏、同名线路聚合一键换线、央视台号自然排序、收藏置顶、画质增强；央视频线路瞬时故障自动换票重连，失败时透出中继真实原因 |

## 🎨 外观

外观有三条互相独立的轴（在 设置 › 外观）：

- **主题**：`原生` / `深色` / `影院` / `TV` —— 换的是整个应用的骨架。原生＝双轨导航；深色＝石墨深色 + 图标轨 + 频道库浮层抽屉；影院＝画面铺满整窗、固定暗色；TV＝十尺大预览台（左侧频道卡列 + 右侧大预览窗，遥控五键 ↑↓←→ / 回车 / Esc 就能用，按 M 弹主题面板切回其他主题，首页 Esc 先确认再退出；收起顶栏与侧栏）。后三档需要窗口宽度 ≥ 961px（窄窗自动退回原生）。（旧版的「沉浸」「卡片」两档已移除，旧配置自动落回原生。）
- **配色**：`默认` / `石墨` / `宣纸` / `青瓷` / `靛蓝`。
- **明暗**：`浅色` / `深色` / `跟随系统`；选「跟随系统」时系统切深色会自动换成所选配色对应的深色版，皮肤不用重选（深色 / 影院 / TV 固定暗色，这一行自动隐藏）。
- **Dock 图标**（高级设置里）：4 套设计 × 浅 / 深共 8 张图稿，浅色、深色两行各选各的。

选择写进配置文件，重开应用还在。

| 默认 · 浅色 | 默认 · 深色 |
|---|---|
| <img src="docs/shots/main.png" width="430" alt="默认皮肤 · 浅色"> | <img src="docs/shots/main-dark.png" width="430" alt="默认皮肤 · 深色"> |
| **石墨 · 浅色** | **宣纸 · 浅色** |
| <img src="docs/shots/skin-graphite.png" width="430" alt="石墨皮肤 · 冷灰、层次更硬"> | <img src="docs/shots/skin-paper.png" width="430" alt="宣纸皮肤 · 米黄纸感、赭红品牌色"> |

## 📺 节目单（EPG）

**三源自动合并**：fanmingming + 老张 EPG + 112114 同时加载、按频道互补去重——开箱即覆盖央视全系、各省卫视、凤凰、CHC 等主流频道，单源失效自动兜底。

<p align="center"><img src="docs/shots/epg-timeline.png" width="860" alt="节目单 · 全天横向时间轴"></p>

- **节目单**：单频道全天横向时间轴，过去回看 / 正在播切台 / 未来一键预约，悬停块上出快捷图标
- **节目指南**（⇧⌘G）：工作区形态（顶栏与频道栏原地不动，视频继续播），左侧 AI 管家常驻栏（可折叠成 30px 展开竖条、可拖宽 240–680px）+ 中间多频道时间轴（红色「正在播放」线贯穿全表）+ 底部独立「预约节目表」；节目块「时间前置」（宽块左起 11px 起播时间 + 标题，当前节目底边一条 2px 播放进度），点选节目在左下角弹出详情条（正在播 → 切台 + 录制；未开播 → 预约 + 录制；已播完 → 回看），再点同一档收起；头部左上角「返回播放」一键回播放界面

<p align="center"><img src="docs/shots/epg-guide.png" width="860" alt="节目指南 · 多频道时间轴"></p>

## 🤖 AI 管家

接入任意 OpenAI 兼容接口（DeepSeek / GLM 等），结合全量节目单做推荐。对话里一句话就能干活：「今晚有什么好看的」「帮我把 XX 台的 XX 预约一下」——AI 返回的预约（⏰）/ 录制（⏺）/ 切台卡片**点一下按钮即生效**，不用去别处手填。入口在**节目指南左侧的 AI 管家栏**（⇧⌘A 也可以；侧栏搜索框右边不再有 AI 键）。

<p align="center"><img src="docs/shots/ai.png" width="720" alt="AI 节目管家"></p>

## ⏰ 预约播放

甘特时间线（白天 9–21 时 / 夜间双轴）纵览一天预约，到点自动切台；支持仅一次 / 每天 / 工作日 / 周末四种重复，同一时段可叠多条，冲突最新优先，已完结 4 小时自动清理。预约清单与「＋ 新建预约」都在侧栏铃铛的**「我的任务」**视图里；设置 › 录制与预约 只放默认值（开播前提醒 不提醒 / 3 / 5 分钟等）。

<p align="center"><img src="docs/shots/book.png" width="860" alt="设置 · 预约播放（甘特时间线）"></p>

## ⏺ 定时录制

按节目单对齐（±2 分钟掐头去尾），四种重复模式随选；**字节级流拷贝零转码**，录多久写多久，可选 HEVC 硬压；到点已开播会自动补录剩余时长。录制任务清单、进度与「停止」在侧栏铃铛的**「我的任务」**视图里（含「＋ 新建录制」：立即录制 / 定时录制）；设置 › 录制与预约 只放默认值（保存格式、默认时长、保存位置、录制后压缩）。

<p align="center"><img src="docs/shots/rec.png" width="860" alt="设置 · 定时录制"></p>

## 🔔 我的任务（铃铛）

点侧栏的铃铛，打开贴着图标弹出的 400×600 **「我的任务」**视图（左上角「返回播放」）：上半是预约清单（待播预约：标题 / 频道 / 时段 / 状态 / 是否被覆盖 + 折叠的「＋ 新建预约」），下半是录制清单（进行中任务的进度 / 时长 / 停止 + 「＋ 新建录制」里的立即录制与定时录制），历史录制搜索也在这里。铃铛右上角的红色数字就是待处理条数。

<p align="center"><img src="docs/shots/notify.png" width="860" alt="我的任务 · 预约与录制清单"></p>

## 🎛 设置

七个分类（SET-V2）：**外观 / 播放与频道 / 录制与预约 / 智能 / 快捷键 / 数据与更新 / 关于**。面板头有搜索框，输入关键词直接筛出设置项；低频项收进「高级设置」折叠，破坏性操作集中到红色「危险区」（导入覆盖 / 清除一起看地址 / 恢复全部默认，均需二次确认）；每行可单独恢复默认，底栏常驻「已改动 N 项 · 全部恢复默认」。设置与收藏写在同一份 `user-prefs.json` 里，可以导出备份、换机导入；升级只替换程序本身，不碰这份配置。

<p align="center"><img src="docs/shots/settings-appearance.png" width="860" alt="设置 · 外观（主题 / 五档配色 / 明暗 / 应用图标）"></p>

## ⬆️ 应用内更新

入口在「设置 › 数据与更新」的检查更新，结果显示在「关于」页的版本详情里。下载时窗口顶部出现进度条（`#updStrip`），按钮变成「下载中 42%」，下一行是体积与速度（`44.0 MB / 104.0 MB · 3.2 MB/s`）；下完依次切到「正在解压…」「即将重启…」。失败说清原因并把按钮复原（重试 / 关闭）；安装包边下边写盘，不再整包读进内存。

<p align="center"><img src="docs/shots/upd-progress.png" width="860" alt="设置 · 关于 与下载进度"></p>

### 双源链路（v2.1.2 起）

国内主源是**阿里云 OSS（华东2 上海）**，GitHub Releases 永远是兜底。客户端常量 `src-tauri/src/updater.rs::OSS_BASE = https://xiaochouyu-nemo.oss-cn-shanghai.aliyuncs.com`。**双源只对 v2.1.2 及以后的客户端生效** —— ≤2.1.1 的 updater 不认识 OSS，仍按 GitHub 老链路走。

**① 查版本**（`updater.rs::check`，按顺序、前者成功即停）

| 顺序 | 源 | 请求 | 超时 | 说明 |
|---|---|---|---|---|
| 1 | 阿里云 OSS | `GET {OSS_BASE}/latest.json` | 8s 总超时 | 几百字节；**能解析就信它**（它说「已是最新」也直接返回，不再问 GitHub） |
| 2 | GitHub 重定向 | `HEAD github.com/XiaoluD/Nemo/releases/latest`，跟 302 抠 `/tag/vX.Y.Z` | 30s | 不走 `api.github.com`（匿名 60 次/小时/IP 易被打爆） |
| 3 | GitHub API | `GET api.github.com/repos/XiaoluD/Nemo/releases/latest` | 30s | 最后兜底 |

`latest.json` 由 `tools/release/upload-oss.py` 生成：`tag`（`v2.1.2`）、`version`、`pub_date`、`sha256`、`size`、`url`（主下载地址）、`mirrors`（备用源，目前写 GitHub 直链）。客户端解析**宁缺毋滥** —— 缺 `tag`、`sha256` 不是 64 位十六进制、`url` 不是 `https://`，整份 manifest 当不存在，落回 GitHub；`mirrors` 里只收 https 链接。

**② 下载**（`updater.rs::install`）：候选源按 `[OSS releases/{tag}/nemo-full-arm64.zip, manifest.url, mirrors…, GitHub Releases]` 去重排序。就算版本是 GitHub 兜底查到的，下载仍先试 OSS（该 tag 在 OSS 上就直接高速下完，404 也只浪费不到 1 秒）。

- **不设总超时**：连接 10s + 空闲读 30s + 写 30s。慢但还在动的连接可以一直下完；30 秒一个字节都没来才断开续传
- **断点续传**：单源内最多试 3 次（间隔 0.8s），每次都带 `Range: bytes=N-` 续传（206 续写 / 200 从头 / 416 清空重来）；连接提前闭合也算可恢复失败，不拿去校验
- **换源语义**：403 / 404 立刻换下一个源；408 / 429 / 5xx 与断流算可重试；换源前清掉残片，不跨源拼字节
- 校验不过也换源重下；全部候选源都失败才报错，错误信息带最后那个源的失败原因

**③ 安装闸门**（顺序固定，任一步不过即中止）：

1. **版本只升不降**（SemVer 数值比较，不用字符串不等）
2. **sha256**：manifest 有且 `tag` 对得上就用 manifest 的 `sha256`（省一次请求），否则拉 `{zip}.sha256`；缺失或格式非法 → **fail-closed 拒装**
3. **解包** `ditto -x -k`（保住符号链接与权限位）
4. **签名** `codesign --verify --deep --strict`，失败即拒装并清理临时目录
5. **换包**：交给独立 `/bin/sh` 脚本（运行中的 .app 不能自己替换自己）—— 等父进程退出 → 旧包 `mv` 备份到 `~/Library/Application Support/top.wusi321.nemo/app-backup.app` → 换入 → 重启；任一步失败**自动回滚**原版本。旧名时期的包会落到「小丑鱼.app」并清理旧名 .app

> 边界：哈希 + 签名挡的是**传输与落盘污染**，不挡「Release 整体被替换」。后者的信任由 Developer ID + 公证（条件启用）提供；当前公开发布仍是 adhoc 签名。

**本地核对 OSS 源**（不用装应用）：

```bash
curl -s https://xiaochouyu-nemo.oss-cn-shanghai.aliyuncs.com/latest.json
curl -sI https://xiaochouyu-nemo.oss-cn-shanghai.aliyuncs.com/releases/v2.1.2/nemo-full-arm64.zip   # Content-Length 应等于 manifest 的 size
```

## ⌨️ 快捷键

`空格` 暂停 · `↑↓` 切台 · `←→` 音量 · `M` 静音 · `F` 全屏（或双击画面）· `R` 重试 · `E` 节目单 · `Esc` 关抽屉/退全屏 · `⇧⌘B` 预约 · `⇧⌘T` 录制 · `⇧⌘G` 节目指南 · `⇧⌘A` AI 管家 · `⇧⌘D` 收藏 · `⇧⌘P` 画中画 · `⇧⌘W` 一起看 · `⌘,` 设置

## 📦 安装

到 [Releases](https://github.com/XiaoluD/Nemo/releases/latest) 下载对应平台压缩包，解压即用。应用内「设置 → 数据与更新」支持检查更新与自动升级（v2.1.2 起国内走阿里云 OSS 主源、GitHub 兜底）。手动下载也可用国内直链：`https://xiaochouyu-nemo.oss-cn-shanghai.aliyuncs.com/releases/{tag}/nemo-full-arm64.zip`（`{tag}` 换成版本号，如 `v2.1.2`）。

> **⚠️ macOS 首次打开会被系统拦一次。** 安装包用的是 adhoc 签名（本仓库未购买 Apple 付费开发者
> 证书），系统会提示「无法验证开发者」。处理方式任选其一，**做一次就够**：
>
> - 在「应用程序」里**右键点图标 → 打开 → 再点「打开」**；
> - 或终端执行 `xattr -dr com.apple.quarantine "/Applications/小丑鱼.app"`。
>
> 这是签名问题，不是包坏了。签名与公证的接入点已经做好（配上证书与密钥即自动走 Developer ID +
> 硬化运行时 + 公证，无需改代码），边界见 `docs/architecture.md`「构建与发布」一节。

## 🛠 构建与发版

macOS 2.0.0 起由 Tauri 2 外壳（`src-tauri/`）打包，发版脚本统一为 `scripts/package-macos.sh`；旧 Swift 壳 `mac-app/` 已于 2026-12-16 随 Windows C# 壳一并移除（见 `scripts/setup-mpv-local.py`、`src-tauri/entitlements.plist` 承接其仍被构建链使用的两项资产）。

### 发版：一个 tag 走完全部

```bash
# 正常发版：推 tag → GitHub Actions 自动构建 → GitHub Release → 上传阿里云 OSS
git tag -a v2.1.2 -m "v2.1.2 —— …" && git push origin v2.1.2

# 本地出包（版本号 = tag = tauri.conf.json = Cargo.toml，脚本会校验）
bash scripts/package-macos.sh 2.1.2                      # 构建 → 收拢 libmpv → 签名 → 打包，产物在 dist/
./scripts/release.sh                                     # 版本号取 tauri.conf.json，等价于上一行

# 可选：有 Developer ID 证书时自动硬化运行时 + 公证
SIGN_IDENTITY="Developer ID Application: …" NOTARY_APPLE_ID=… NOTARY_TEAM_ID=… NOTARY_PASSWORD=… \
  bash scripts/package-macos.sh 2.1.2
```

`release.yml` 在原生 arm64 macOS runner 上按顺序做：

| 步骤 | 做什么 |
|---|---|
| 单测 | `node --test` |
| 构建 + 打包 | `scripts/package-macos.sh`：Tauri 构建 → 收拢 libmpv → 签名（配了证书走 Developer ID + 公证，否则 adhoc）→ `dist/nemo-full-arm64.zip` + `.sha256`，另附同内容旧名兼容副本 `moyutai-full-arm64.zip`、`kaitai-full-arm64.zip` + 各自 `.sha256` |
| 出厂自检 | 资产齐全、版本号与 tag 一致 |
| 发布 Release | `softprops/action-gh-release` 上传 `dist/*.zip` 与 `dist/*.sha256`（6 个资产，国内兜底链路） |
| **上传 OSS** | `setup-python@v5` + `oss2==2.19.1` → `python3 tools/release/upload-oss.py "${GITHUB_REF_NAME}"` |

### 国内更新主源（阿里云 OSS）

**Bucket 与权限**（一次性配置，换桶时照抄）：

- Bucket `xiaochouyu-nemo`，华东2（上海），标准存储；**读写权限「公共读」** —— 客户端没有 AK，匿名 GET；写权限只属于下面的 RAM 子账号
- 默认域名 `https://xiaochouyu-nemo.oss-cn-shanghai.aliyuncs.com`，免备案。官方文档写明默认域名「仅建议测试、不保证 SLA」，自用小工具够用；要长期稳定可备案一个域名挂 CDN
- RAM 子账号 `xiaochouyu` + 自定义策略 `NemoOssUpload`（只授这一个桶的读写）：

```json
{
  "Version": "1",
  "Statement": [{
    "Effect": "Allow",
    "Action": ["oss:PutObject", "oss:AbortMultipartUpload", "oss:ListParts", "oss:GetObject"],
    "Resource": ["acs:oss:*:*:xiaochouyu-nemo", "acs:oss:*:*:xiaochouyu-nemo/*"]
  }]
}
```

- GitHub 仓库 **Repository secrets**：`ALIYUN_OSS_AK`、`ALIYUN_OSS_SK`（该 RAM 子账号的 AccessKey，勿与别处复用）
- 客户端常量 `src-tauri/src/updater.rs::OSS_BASE`；换桶 / 换地域只改这一行，脚本侧用 `--bucket` / `--endpoint` 或环境变量 `OSS_BUCKET` / `OSS_ENDPOINT` / `OSS_BASE_URL` 对齐

**上传脚本 `tools/release/upload-oss.py`**：

- 先校验本地 `dist/nemo-full-arm64.zip` 与 `.sha256` 一致，再按固定顺序传：`releases/{tag}/nemo-full-arm64.zip` → `releases/{tag}/nemo-full-arm64.zip.sha256` → **最后** `latest.json`。`latest.json` 落地前客户端看不到新版本，不会出现「manifest 指向一个还不存在的包」
- 每个对象 PUT 完立刻 HEAD 核对字节数，最后回读 `latest.json` 与写入内容逐字段比对；全部幂等，重跑同 tag 只是覆盖同名对象
- 只传 `nemo` 主资产：旧名兼容副本只留在 GitHub Release，不往 OSS 传（它们只服务还没升级、也还不认识 OSS 的旧客户端）
- `Cache-Control`：包与 `.sha256` 一年 `immutable`（tag 不可变），`latest.json` 为 `no-cache`
- **缺密钥或上传失败，CI 直接标红**，不静默跳过 —— `latest.json` 没更新的发布会让已升级客户端一直显示「已是最新」

**本地补传 / 预演**：

```bash
python3 tools/release/upload-oss.py v2.1.2 --dry-run     # 只校验本地包并打印计划，不连 OSS
python3 -m pip install 'oss2==2.19.1'                     # 本机补传需要（CI 已自动装）
ALIYUN_OSS_AK=… ALIYUN_OSS_SK=… python3 tools/release/upload-oss.py v2.1.2
```

本地没打包的话，从 GitHub Release 下载 `nemo-full-arm64.zip` + `.sha256` 放到 `dist/` 再跑（脚本会核对两者一致）。

**上传 / 读取排障**（v2.1.2 发版时实际踩过的坑）：

| 现象 | 原因 | 处理 |
|---|---|---|
| CI：`缺少 ALIYUN_OSS_AK / ALIYUN_OSS_SK` | secret 没建、建成了 **Variables**、或值为空 | Settings → Secrets and variables → **Actions → Repository secrets** 补齐两条并确认有值 |
| CI：`AccessDenied … because of bucket acl`（HTTP 403，EC `0003-00000001`） | 自定义策略的 Resource 桶名写错（如还写着示例桶名 `nemo-updates`），或策略没授给该 RAM 用户 | 策略 JSON 的 Resource 必须是 `acs:oss:*:*:xiaochouyu-nemo` 与 `acs:oss:*:*:xiaochouyu-nemo/*`；确认 `xiaochouyu` 用户的已授权列表里有 `NemoOssUpload` |
| 匿名 `GET latest.json` 403 `Anonymous user has no right to access this bucket` | Bucket 读写权限还是「私有」 | Bucket → 权限控制 → 读写权限 → 公共读 |
| 匿名 `GET latest.json` 404 `NoSuchKey` | 读权限通了，但还没上传过（新桶正常） | 发一版或本地补传即可 |
| 上传成功但客户端仍显示「已是最新」且版本没跳 | 客户端本地版本 ≥ 远端 / 推的是旧 tag | 对照 `latest.json` 的 `tag` 与「关于」页本地版本 |
| 终端 `gh run rerun` 报错 / 403 | 本机 gh token 缺 Actions 写权限 | 到 Actions run 页面点 **Re-run failed jobs**（会重跑整个 build job） |

**费用**（阿里云官网价，2026-12 查）：标准存储约 0.12 元/GB/月；外网下行 **0.50 元/GB**（闲时 00:00–08:00 0.25 元/GB）；上传与请求费忽略不计。一次更新 41 MB ≈ **2 分钱**；1,000 次 ≈ 41 GB ≈ **20.5 元**；存 10 个历史版本 ≈ 410 MB ≈ 0.05 元/月。

**回退**：`git revert <commit>` 即恢复纯 GitHub 链路（老链路一行没动，永远兜底）；OSS 侧删掉 `releases/` 与 `latest.json` 即下线（客户端 manifest 404 → 自动落回 GitHub）。

测试（三层闸门：单测 → 页面冒烟 → 视觉体检）：

```bash
bash tools/test/run.sh                       # 单测 + 分层耦合闸门（已固定 TZ=Asia/Shanghai）
npm i --no-save playwright-core              # 仅首次（页面冒烟依赖）
bash tools/smoke/run-web.sh                  # 纯前端契约冒烟（无需真机，CI 同款）
bash tools/smoke/run-all.sh                  # 需先启动 App（127.0.0.1:39107）：health / buttons / 六面计算样式 / 对比度 / 响应式
node tools/audit/visual-metrics.js --deep    # 六项视觉指标 → docs/audit/visual-metrics.html
```

## 📚 文档

| 文档 | 内容 |
|---|---|
| [docs/nemo-user-manual.md](docs/nemo-user-manual.md) | **用户手册**（v2.1.2）：安装、界面、快捷键、源/EPG、预约录制、AI、一起看、设置、外观、更新、排障 |
| [docs/nemo-test-cases.md](docs/nemo-test-cases.md) | **测试用例集**：按 L0a 静态 / L0b 单测 / L1 冒烟 / L2 真机 / L3 人工分层（v2.1.2 口径） |
| [docs/verify-nemo.mjs](docs/verify-nemo.mjs) | 静态契约 + 单测层自检脚本（`node docs/verify-nemo.mjs`，约 2 秒） |
| [docs/architecture.md](docs/architecture.md) | 架构契约（Tauri 2）：进程与视图层级、JS→Rust 桥、菜单/快捷键、构建与发布、前端分层 |
| [docs/ui-contract.md](docs/ui-contract.md) | UI 契约：抽屉、主题、图标表、更新进度、对比度基线 |
| [docs/validation-map.md](docs/validation-map.md) | 验证地图：改动 → 验证对照、冒烟清单、发版清单、已知坑位 |
| [docs/tauri2-migration.md](docs/tauri2-migration.md) | Tauri 2 迁移记录：外壳替换、能力对照、差异与遗留 |
| [docs/HANDBOOK.html](docs/HANDBOOK.html) | 完整开发手册（架构 + UI 契约 + 验证地图 + 代码说明合一）· Swift 壳时期快照，部分章节已过时 |
| [docs/CODEMAP.html](docs/CODEMAP.html) | 代码说明：32 个脚本逐文件批注、关键机制、二次开发注意事项 · Swift 壳时期快照 |
| [docs/B-MIGRATION.md](docs/B-MIGRATION.md) | B 版前端（Vite + Vue）迁移存档（v1.9.3 已收口） |
| [CHANGELOG.md](CHANGELOG.md) | 逐版更新日志（面向使用者的说法，不写内部术语） |

## 🗂 数据与更新

- 用户数据：macOS `~/Library/Application Support/top.wusi321.nemo/playlists/`（改名后首次启动自动把旧标识 `top.wusi321.kaitai` 名下的应用数据与 WebView 存储**只拷不删**复制过来；更早的 Swift 版旧目录 `~/Library/Application Support/IPTVWeb/playlists/` 里的收藏、设置与记录也会沿用）；收藏 / 最近观看 / 设置 / 上次观看存 `user-prefs.json`，升级不受影响
- 频道清单走服务端静默同步（启动或菜单「更新播放源」按频道集合 diff 落盘）
- 「一起看」服务地址在 设置 › 连接 填写（源码零硬编码，留空则该功能停用；也支持部署时注入）

## ⚠️ 已知限制

- 频道可播性依赖上游，失效属 IPTV 固有属性；「更新播放源」可重新拉取清单
- Windows 版：**已停止支持**。原 C# WebView2 壳已于 2026-12-16 移除，同日决定不再支持 Windows，Windows 专属代码分支、`windows-latest` CI 与 Windows 图标资产一并清除；最后可用版本为 v1.9.7
- 应用内更新闸门：版本号只升不降 → 主源阿里云 OSS、GitHub Releases 兜底 → 安装包 `sha256`（哈希优先取 OSS `latest.json`，取不到才拉 `<zip>.sha256`；缺失或格式非法即拒装）→ 解包 `ditto -x -k` → `codesign --verify --deep --strict`（与 Swift 版同参，失败即拒装并清理临时目录）；adhoc 签名下这道校验只证「包内自洽」，不挡「Release 整体被替换」，后者的信任由 Developer ID + 公证条件启用提供
- 合规：清单为公开网络收集，仅供个人自用，不得商用或对外分发

## License

[GPL-2.0](LICENSE-GPL-2.0.txt)
