#!/usr/bin/env bash
# 摸鱼台 IPTV 网页部署到服务器（标准入口）
#
# 主机地址与站点网址从环境变量读取，不写进仓库：
#   KAITAI_HOST=user@host KAITAI_SITE=https://example.com ./deploy/sync.sh
#
# 权限坑: Mac 生成的文件常是 600，经 rsync -a 带过去后 nginx(worker) 读不了 → 部署后远端统一 chmod
# （Mac 自带 rsync 是 openrsync，不支持 --chmod=D755,F644 语法，所以用远端 chmod 方案）
set -e
: "${KAITAI_HOST:?请先设置 KAITAI_HOST，例如 KAITAI_HOST=user@host ./deploy/sync.sh}"
REMOTE_DIR="${KAITAI_REMOTE_DIR:-/var/www/iptv}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
rsync -av --delete --exclude '.DS_Store' --no-owner --no-group \
  "$ROOT/web/" "$KAITAI_HOST:$REMOTE_DIR/"
ssh "$KAITAI_HOST" "chmod -R u+rwX,go+rX $REMOTE_DIR"
echo "部署完成${KAITAI_SITE:+: $KAITAI_SITE}"
