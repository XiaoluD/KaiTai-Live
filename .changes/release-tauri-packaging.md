---
area: release
type: change
since: v2.0.0
---

2.0.0 起安装包由 Tauri 2 新外壳构建，播放内核 libmpv 及其依赖整体内置在应用包里，下载即用。

- **产物体积不变、文件结构变简单**：新包只有 `Contents/MacOS/kaitai`、`Contents/Frameworks/`（libmpv 与 49 个依赖库）、
  `Contents/Resources/`（台标等前端资源已嵌进二进制）。不再带一份 Swift 壳的 `Resources/web` 拷贝。
- **为什么还要内置 libmpv**：外壳虽然改成运行时动态加载（没装 mpv 的机器也能启动，只是退化成外部播放器形态），
  但发行包必须是「全功能」那一档 —— 自更新按 `kaitai-full-arm64.zip` 取名，`full` 的判据就是 `Contents/Frameworks` 里有没有 libmpv。
- **打包链路统一**：`scripts/package-macos.sh` 一份脚本负责 构建 → 收拢依赖（dylibbundler，改写为 `@executable_path/../Frameworks/…`）
  → 签名（adhoc 或 Developer ID）→ 公证/装订（配了 secrets 时）→ `dist/kaitai-full-arm64.zip` + `.sha256`；
  `release.yml` 在推 `v*` tag 时调它，本地 `scripts/release.sh` 也调它，两条路产物一致。
- **校验清单**：`.sha256` 仍是「一个资产一份清单」（`kaitai-full-arm64.zip.sha256`，内容只有哈希一行），不产出共用 SHA256SUMS。
- **许可证随包**：接入 GPL 构建的 libmpv 后，`Contents/Resources/` 随附 `LICENSE-GPL-2.0.txt` 与 `THIRD-PARTY.txt`。
- 仍沿用 macOS 11+ 最低系统要求；未签名包在新机上首次打开需右键 → 打开。
