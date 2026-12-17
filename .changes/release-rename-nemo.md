---
area: release
type: change
since: v2.1.0
---

应用更名为「小丑鱼 / Nemo」（曾用名：摸鱼台 MoYuTai、开台直播 KaiTai），功能与图标不变。

- **名字全换**：应用名、窗口标题、菜单栏、通知、「关于」、一起看窗口与共享画面名称统一切成「小丑鱼 / Nemo」；导出的配置默认叫「小丑鱼-配置.json」；仓库地址改为 `github.com/XiaoluD/Nemo`。
- **设置与数据全部沿用**：bundle id 由 `top.wusi321.kaitai` 换为 `top.wusi321.nemo`，首次启动自动把旧版应用数据与网页存储复制到新目录（只拷不删，旧版可回退）；收藏、观看记录、预约、AI 配置、自定义源都不用重新配。
- **录制保存位置**：默认目录改为 `~/Movies/小丑鱼`；以前就在默认目录 `~/Movies/摸鱼台` 或 `~/Movies/KaiTai` 录过的用户继续沿用旧目录，旧录像仍在原处。
- **安装包改名**：macOS 主资产叫 `nemo-full-arm64.zip`。同一个 Release 里仍保留两份同内容的旧名兼容包（`moyutai-full-arm64.zip` 与 `kaitai-full-arm64.zip`），旧版客户端与旧下载链接照常可用。
- **「关于」标识**：设置 › 关于 的首字徽记由「摸」改为「鱼」，功能一览同步更新。
