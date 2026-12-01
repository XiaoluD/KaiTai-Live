# 开台直播 · KaiTai Live

内置 libmpv 播放内核的网络电视直播客户端（macOS / Windows）。点开频道就出画面，无广告、无依赖、关窗即释放资源；带 **AI 节目管家**、**按节目单定时录制**（零转码）与**预约播放**（到点自动切台）。

**下载**：[GitHub Releases · latest](https://github.com/XiaoluD/KaiTai-Live/releases/latest)

| 平台 | 文件 | 大小 |
|---|---|---|
| macOS arm64 | `kaitai-full-arm64.zip` | 约 28 MB |
| Windows 10/11 x64 | `kaitai-windows-x64.zip` | 约 116 MB |

## 特性

- **全格式直连**：内嵌 libmpv，HLS / FLV / RTMP / MPEG-TS 直连源站，VideoToolbox 硬解
- **AI 节目管家**：接入任意 OpenAI 兼容接口（DeepSeek / GLM 等），结合全量节目单推荐；对话里一句话创建录制（⏺）或预约（⏰）任务，点按钮即生效
- **定时录制**：按节目单对齐（±2 分钟掐头去尾），四种重复模式；字节级流拷贝零转码，可选 HEVC 硬压；已开播自动补录剩余时长
- **预约播放**：甘特时间线（白天 9-21 时 / 夜间双轴）预约节目，到点自动切台；冲突时最新优先，已完结 4 小时自动清理
- **节目搜索**：搜索框同时搜频道名与节目名，命中标注「正在播 / 即将播」
- **播放体验**：同名线路聚合一键切换、央视台号自然排序、收藏置顶、画质增强（高质量缩放 + 去色带）、快捷键齐全、应用内自动更新

快捷键：`空格` 暂停 · `↑↓` 切台 · `←→` 音量 · `M` 静音 · `F` 全屏 · `R` 重试 · `⇧⌘B` 预约 · `⇧⌘T` 录制 · `⇧⌘A` AI 管家 · `⌘,` 设置。

## 发布

| 方式 | 命令 |
|---|---|
| CI（推荐） | `git tag v1.6.0 && git push origin v1.6.0` → Actions 构建 macOS 包发 Release |
| CI（Windows） | `git tag windows-1.6.0 && git push origin windows-1.6.0` → 资产并入同一个 Release |
| 本地备用 | `./scripts/release.sh [版本]` |

硬约束：资产名固定 `kaitai-full-arm64.zip`（自更新按此拼地址），两平台资产必须同属一个 Release（App 用 `releases/latest` 取 tag）。本地构建版本号按最近 `v*` tag 取（`APP_VERSION=1.6.0` 可手工指定），错位会导致自更新误判。

## 安装

App 未签名未公证，首次打开：右键 →「打开」，或 `xattr -dr com.apple.quarantine "/Applications/开台直播.app"`。Windows 解压后运行 `KaiTai.exe`，避开 `C:\Program Files`。

## 数据与更新

前端从 App 包内加载，与二进制同版本。用户数据不受升级影响：macOS `~/Library/Application Support/IPTVWeb/playlists/`，Windows 在程序目录 `web/playlists/`（收藏/最近观看存 `user-prefs.json`）。

频道清单走服务端静默同步：App 启动或菜单「更新播放源」时按频道集合 diff 落盘。App 本体走设置 → 关于 → 检查更新（或启动静默检查）。

## 已知限制

- 频道可播性依赖上游，失效属 IPTV 固有属性；「更新播放源」可重新拉取清单
- 合规：清单为公开网络收集，个人自用，不得商用或对外分发
