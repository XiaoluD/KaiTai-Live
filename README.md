# 开台直播 · KaiTai Live

内置 libmpv 播放内核的网络电视直播客户端（macOS / Windows）。点开频道就出画面，无广告、无依赖、关窗即释放资源。

**下载**：[GitHub Releases · latest](https://github.com/XiaoluD/KaiTai-Live/releases/latest)

| 平台 | 文件 | 大小 |
|---|---|---|
| macOS arm64 | `kaitai-full-arm64.zip` | 约 28 MB |
| Windows 10/11 x64 | `kaitai-windows-x64.zip` | 约 116 MB |

## 特性

- **双视图**：频道视图（同名频道聚合，一键换线路）与播放源视图，设置里切换
- **分类导航**：央视频道 / 卫视频道 / 港澳台 / 其他；央视按台号排序，卫视按热度排序
- **内嵌 libmpv**：HLS / FLV / RTMP / MPEG-TS 全格式直连，视频流直连源站
- **同名线路聚合**：同一频道的多条线路（含不同清晰度变体）聚合为一条，一键切换
- **源自动同步**：清单在服务端更新后，App 启动静默比对并落盘，无需重新打包
- **画质增强**：可选的高质量缩放 + 去色带（mpv 渲染参数，可随时开关）
- **播放器交互**：点画面暂停/播放、点音量图标一键静音（再点恢复静音前的实际音量）、全屏、快捷键齐全
- **收藏与最近观看**：写入本地用户数据目录，重装或升级 App 不丢失
- **原生菜单栏**：复制/打开当前频道直链、更新播放源、检查更新（支持应用内自动更新）

## 快捷键

| 键 | 功能 |
|---|---|
| `空格` | 暂停 / 播放 |
| `↑` / `↓` | 切换频道 |
| `←` / `→` | 音量 - / + |
| `M` | 静音 |
| `F` | 全屏 |
| `R` | 重试当前频道 |

菜单栏：设置 `⌘,`、检查更新 `⌘U`、更新播放源 `⇧⌘U`、复制直链 `⇧⌘C`、浏览器打开 `⇧⌘O`。

## 构建

```bash
brew install mpv dylibbundler          # libmpv 内核 + 依赖收拢工具
./mac-app/build.sh                     # 产出 mac-app/build/开台直播.app（版本号取最近 v* tag）
APP_VERSION=1.0.12 ./mac-app/build.sh  # 手工指定版本号
```

版本号不写时按 `git describe --tags --abbrev=0 --match 'v*'` 取最近 tag，保证本地构建与线上同版本——自更新只比较版本大小，版本错位会导致检查更新误判。

libmpv 位置由 `MPV_PREFIX` 变量控制（默认 `~/.kaitai/mpv`），换库不用改源码。

## 打包与发布

| 方式 | 命令 | 说明 |
|---|---|---|
| CI（推荐） | `git tag v1.0.12 && git push origin v1.0.12` | Actions 在 macos-15 上构建并发 Release |
| CI（Windows） | `git tag windows-1.0.12 && git push origin windows-1.0.12` | tag 映射成 `v1.0.12`，资产并入**同一个** Release |
| 本地备用 | `./scripts/release.sh [版本]` | 产物 `dist/kaitai-full-arm64.zip` |

两条硬约束：

1. **资产名固定** `kaitai-full-arm64.zip`——自更新按 `kaitai-{variant}-arm64.zip` 拼地址，改名会让所有客户端更新 404；
2. **两个平台的资产必须同属一个 Release**——App 用 `releases/latest` 的 302 跳转取 tag，latest 只有一条。

## 未签名说明

App 未签名未公证，首次打开：右键 →「打开」，或

```bash
xattr -dr com.apple.quarantine "/Applications/开台直播.app"
```

Windows 版解压后运行 `KaiTai.exe`；建议避开 `C:\Program Files`（本地静态服务需要写 `web/playlists`）。

## 数据存放

前端页面一律从 App 包内的 `web/` 加载，与二进制同版本发布，装完即生效。

用户数据单独存放，不受升级影响：

| 平台 | 位置 |
|---|---|
| macOS | `~/Library/Application Support/IPTVWeb/playlists/` |
| Windows | 程序目录下的 `web/playlists/` |

其中 `user-prefs.json` 保存收藏与最近观看，其余为下载的频道清单。

## 更新机制

两条独立通道：

| 通道 | 触发 | 行为 |
|---|---|---|
| 应用本体 | 设置 → 关于 → 检查更新，或启动静默检查 | 比对 `releases/latest` 的 tag 与 `CFBundleShortVersionString`，命中则下载 zip、换包、重启 |
| 频道清单 | App 启动 / 菜单「更新播放源」 | 静默比对服务端清单，按频道集合 diff（仅注释差异不写盘），有变化落盘并提示 |

## 目录结构

```
web/                ← 界面层（WKWebView / WebView2 加载）
mac-app/            ← macOS 原生壳：main.swift、MpvPlayer.swift、Updater.swift、build.sh
windows-app/KaiTai/ ← Windows 原生壳：.NET 8 WinForms + WebView2 + libmpv
scripts/            ← 本地出包脚本
deploy/             ← 服务端部署脚本（本地留用，不含任何凭据）
.github/workflows/  ← release.yml、windows-build.yml
```

## 已知限制

- 频道可播性依赖上游，失效属 IPTV 固有属性；App 内「更新播放源」可重新拉取清单
- 合规：清单为公开网络收集，个人自用，不得商用或对外分发
