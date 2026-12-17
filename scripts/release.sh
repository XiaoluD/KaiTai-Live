#!/usr/bin/env bash
# 本地打分发包（离线备用）
#
# 正常发版不需要这个脚本：push 一个 v* tag，GitHub Actions 会自动构建并发 Release（见
# .github/workflows/release.yml）。这里只在没网/CI 不可用时手工出包 —— 与 CI 走同一份
# scripts/package-macos.sh（Tauri 2 外壳 + 内置 libmpv），产物一致。
#
# 两个硬约束（改之前先看 scripts/package-macos.sh 文件头）：
#   1. 主资产名固定 nemo-full-arm64.zip —— App 自更新按 variant 拼这个名字；
#      同目录还会产两份同内容的旧名兼容副本 moyutai-full-arm64.zip、kaitai-full-arm64.zip（给旧客户端）；
#   2. 版本号必须与 Info.plist / tag 一致（还要与 tauri.conf.json、Cargo.toml 一致，脚本会校）。
#
# 用法:
#   ./scripts/release.sh            # 版本号取 tauri.conf.json 的 version
#   ./scripts/release.sh 2.0.0      # 显式指定
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VER="${1:-}"
if [ -z "$VER" ]; then
  VER="$(python3 -c "import json;print(json.load(open('$ROOT/src-tauri/tauri.conf.json',encoding='utf-8'))['version'])")"
fi

exec bash "$ROOT/scripts/package-macos.sh" "$VER"
