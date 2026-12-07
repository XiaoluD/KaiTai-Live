#!/usr/bin/env bash
# 单测入口：node --test 跑 tools/test 下所有 *.test.js
# 不依赖任何 npm 包，node >= 22 直接可用。发版前与 smoke 一起跑。
set -uo pipefail
cd "$(dirname "$0")/../.."
node --test tools/test/*.test.js
