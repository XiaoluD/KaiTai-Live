#!/usr/bin/env bash
# 单测入口：node --test 跑 tools/test 下所有 *.test.js，再跑静态接线检查。
# 不依赖任何 npm 包，node >= 22 直接可用。发版前与 smoke 一起跑。
set -uo pipefail
cd "$(dirname "$0")/../.."

FAIL=0

# 时区固定为 Asia/Shanghai（2026-12-08）：产品面向中国用户，EPG XMLTV 时间戳常带 +0800，
# catchup 回看参数也按北京时间拼。GitHub Actions runner 默认 UTC，不固定会让 epgTime/catchupUrl
# 两例在 CI 上差 8 小时（本地 Asia/Shanghai 恰好过、CI 挂）——测试环境对齐产品环境。
export TZ=Asia/Shanghai

# 1) 纯函数与分层契约
#    其中 livekit-token.test.js 会动态 import server 侧的 ESM（worker.mjs）跑签发契约
node --test tools/test/*.test.js || FAIL=1

# 2) 菜单接线：main.swift 的每个菜单动作都要有 cmds.on 登记。
#    漏了不会报错，只会「菜单能点、什么都不发生」，只能靠静态比对发现。
echo
echo "== 文件级耦合（双向依赖应为 0 对）"
node tools/test/coupling.js || FAIL=1
echo
echo "== 函数级调用环（只允许白名单）"
node tools/test/fn-coupling.js || FAIL=1
echo
echo "== 菜单接线（main.swift ↔ web/js 命令登记）"
node tools/test/menu-wiring.js || FAIL=1
echo
echo "== 词汇表静态闸门（DESIGN.md 档位 ratchet）"
node tools/test/tokens.lint.js || FAIL=1

exit $FAIL
