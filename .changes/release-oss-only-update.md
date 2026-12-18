---
area: release
type: fix
since: v2.1.4
---

应用内更新改为只走阿里云 OSS，不再访问 GitHub，并补上断点续传。

- 检查更新只读阿里云 OSS 上的版本清单（Windows 用独立的 `latest-win.json`），清单缺失或内容不完整直接报「检查失败」，不再回退 GitHub 慢速源。
- 安装包下载只接受阿里云 OSS 域名（清单里混入的第三方地址一律丢弃）；断线后从已下字节续传（最多重试 3 次），不再整包重下。
- 校验值只认清单里与版本对得上的 sha256 / 同目录 `.sha256` 的第一列，缺失或不合法一律拒绝安装。
- 发版链路：Windows 打包脚本额外产出 `dist/nemo-full-x64.zip` + `.sha256`（应用内更新包），推 `v*` 标签时由 Windows 工作流上传到阿里云 OSS 并更新 `latest-win.json`。
