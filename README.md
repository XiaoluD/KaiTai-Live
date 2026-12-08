# 开台直播 · KaiTai Live

![version](https://img.shields.io/github/v/release/XiaoluD/KaiTai-Live) ![platform](https://img.shields.io/badge/platform-macOS%20%7C%20Windows-lightgrey) ![license](https://img.shields.io/badge/license-GPL--2.0-green)

内置 libmpv 播放内核的网络电视直播客户端。点开频道就出画面——无广告、无依赖、关窗即释放资源。

<p align="center"><img src="docs/shots/main.png" width="820" alt="开台直播主界面"></p>

## ✨ 特性

| | |
|---|---|
| 🎬 **全格式直连** | 内嵌 libmpv，HLS / FLV / RTMP / MPEG-TS 直连源站，VideoToolbox 硬解 |
| 🤖 **AI 节目管家** | 接入任意 OpenAI 兼容接口（DeepSeek / GLM 等），结合全量节目单推荐；对话一句话创建录制（⏺）或预约（⏰），点按钮即生效 |
| ⏺ **定时录制** | 按节目单对齐（±2 分钟掐头去尾），四种重复模式；字节级流拷贝零转码，可选 HEVC 硬压；已开播自动补录 |
| ⏰ **预约播放** | 甘特时间线预约节目，到点自动切台；冲突最新优先，已完结自动清理 |
| 🔍 **节目搜索** | 同时搜频道名与节目名，命中标注「正在播 / 即将播」 |
| 🖥 **一起看** | 房间码邀请好友同看：跟随切台（房主换台全员自动跟上，可关自动跟随手动跟）、视频通话与连麦、屏幕共享（桌面 / 窗口 / 应用），可弹出独立会议窗；多线路频道成员可自选线路（2/3 号线同样能看） |
| 🚀 **播放体验** | 画面内控制条（暂停/音量/重试/画质/画中画/全屏，自动淡出）、双击全屏、同名线路聚合一键换线、央视台号自然排序、收藏置顶、画质增强、应用内自动更新；央视频线路瞬时故障自动换票重连，失败时透出中继真实原因 |

## 📺 节目单（EPG）

**三源自动合并**：fanmingming + 老张 EPG + 112114 同时加载、按频道互补去重——开箱即覆盖央视全系、各省卫视、凤凰、CHC 等主流频道，单源失效自动兜底。

<p align="center"><img src="docs/shots/epg-timeline.png" width="820" alt="节目单 · 全天横向时间轴"></p>

- **节目单**：单频道全天横向时间轴，过去回看 / 正在播切台 / 未来一键预约，悬停块上出快捷图标
- **节目指南**（⇧⌘G）：多频道时间轴总览，红色"正在播放"线贯穿全表，台标 + 序号一目了然

<p align="center"><img src="docs/shots/epg-guide.png" width="820" alt="节目指南 · 多频道时间轴"></p>

## 🤖 AI 管家

接入任意 OpenAI 兼容接口（DeepSeek / GLM 等），结合全量节目单做推荐。对话里一句话就能干活：「今晚有什么好看的」「帮我把 XX 台的 XX 预约一下」——AI 返回的预约（⏰）/ 录制（⏺）卡片**点一下按钮即生效**，不用去抽屉里手填。

<p align="center"><img src="docs/shots/ai.png" width="640" alt="AI 节目管家"></p>

## ⏰ 预约播放

甘特时间线（白天 9–21 时 / 夜间双轴）纵览一天预约，到点自动切台；支持仅一次 / 每天 / 工作日 / 周末四种重复，同一时段可叠多条，冲突最新优先，已完结 4 小时自动清理。

## ⏺ 定时录制

按节目单对齐（±2 分钟掐头去尾），四种重复模式随选；**字节级流拷贝零转码**，录多久写多久，可选 HEVC 硬压；到点已开播会自动补录剩余时长。列表直观管理每条任务。

<p align="center"><img src="docs/shots/book.png" width="640" alt="预约播放 · 甘特时间线"></p>
<p align="center"><img src="docs/shots/rec.png" width="640" alt="定时录制"></p>

## ⌨️ 快捷键

`空格` 暂停 · `↑↓` 切台 · `←→` 音量 · `M` 静音 · `F` 全屏（或双击画面）· `R` 重试 · `Esc` 关抽屉/退全屏 · `⇧⌘B` 预约 · `⇧⌘T` 录制 · `⇧⌘G` 节目指南 · `⇧⌘A` AI 管家 · `⌘,` 设置

## 📦 安装

到 [Releases](https://github.com/XiaoluD/KaiTai-Live/releases/latest) 下载对应平台压缩包，解压即用。应用内「设置 → 关于」支持检查更新与静默升级。

## 🛠 构建与发版

```bash
# 正常发版：打 tag 推送即触发 GitHub Actions 自动构建并发布 Release
git tag v1.9.1 && git push origin v1.9.1          # macOS → kaitai-full-arm64.zip
git tag windows-1.9.1 && git push origin windows-1.9.1   # Windows 用独立 tag

# 本地构建（产出 mac-app/build/开台直播.app）
./mac-app/build.sh
APP_VERSION=9.9.9 ./mac-app/build.sh   # 本地验证用：版本压过线上，防 App 自更新回滚旧包

# 离线手工出包（CI 不可用时备用）：./scripts/release.sh
```

测试：

```bash
bash tools/test/run.sh        # 单测 + 分层耦合闸门（已固定 TZ=Asia/Shanghai）
bash tools/smoke/run-all.sh   # 页面冒烟：health / buttons / perf
```

## 📚 文档

| 文档 | 内容 |
|---|---|
| [docs/HANDBOOK.html](docs/HANDBOOK.html) | **完整手册**：架构 + UI 契约 + 验证地图 + 代码说明四合一 |
| [docs/CODEMAP.html](docs/CODEMAP.html) | 代码说明：32 个脚本逐文件批注、关键机制、二次开发注意事项 |
| [docs/architecture.md](docs/architecture.md) | 架构契约：前端分层、JSBridge、构建与版本 |
| [docs/ui-contract.md](docs/ui-contract.md) | UI 契约：抽屉、主题、对比度基线 |
| [docs/validation-map.md](docs/validation-map.md) | 验证地图：测试清单、发版清单、已知坑位 |

## 🗂 数据与更新

- 用户数据：macOS `~/Library/Application Support/IPTVWeb/playlists/`，Windows 在程序目录 `web/playlists/`；收藏 / 最近观看存 `user-prefs.json`，升级不受影响
- 频道清单走服务端静默同步（启动或菜单「更新播放源」按频道集合 diff 落盘）
- 「一起看」服务地址在 设置 › 服务端点 填写（源码零硬编码，留空则该功能停用；也支持部署时注入）

## ⚠️ 已知限制

- 频道可播性依赖上游，失效属 IPTV 固有属性；「更新播放源」可重新拉取清单
- Windows 版基于 WebView2，连麦麦克风权限暂未开放
- 合规：清单为公开网络收集，仅供个人自用，不得商用或对外分发

## License

[GPL-2.0](LICENSE-GPL-2.0.txt)
