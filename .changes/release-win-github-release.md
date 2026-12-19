---
area: release
type: fix
since: v2.1.4
---
Windows 安装包与更新包现在随版本一并上传到 GitHub Releases，供手动下载。

- 每次发布时 GitHub Release 页面都会附上 Windows 安装包 `nemo-full-x64-setup.exe`、应用内更新包 `nemo-full-x64.zip` 及各自的校验文件 `.sha256`；发布说明与 Mac 版同源汇总。
- 应用内更新仍只走阿里云 OSS，不会访问 GitHub。
