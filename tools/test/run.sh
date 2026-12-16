#!/usr/bin/env bash
# 单测入口：node --test 跑 tools/test 下所有 *.test.js，再跑静态接线检查。
# 不依赖任何 npm 包，node >= 22 直接可用。发版前与 smoke 一起跑。
set -uo pipefail
cd "$(dirname "$0")/../.."

FAIL=0

# 时区固定为 Asia/Shanghai（2026-12-08）：产品面向中国用户，EPG XMLTV 时间戳常带 +0800，
# catchup 回看参数也按北京时间拼。GitHub Actions runner 默认 UTC。
# ⚠️ 但**不要依赖这个变量**：2026-12-09 实测 Windows runner 上 `export TZ` 对 node 不生效，
# 两例涉时区的用例照样红。测试本身必须与 TZ 无关（断墙钟字段/本地格式化，不写死某个时区的
# 期望串），这里设它只是让本地跑起来与产品环境一致。
export TZ=Asia/Shanghai

# 1) 纯函数与分层契约
#    其中 livekit-token.test.js 会动态 import server 侧的 ESM（worker.mjs）跑签发契约
node --test tools/test/*.test.js || FAIL=1

# 2) 菜单接线：menu.rs 的每个菜单动作都要有 cmds.on 登记（或由 handle_native 处理）。
#    漏了不会报错，只会「菜单能点、什么都不发生」，只能靠静态比对发现。
echo
echo "== 文件级耦合（双向依赖应为 0 对）"
node tools/test/coupling.js || FAIL=1
echo
echo "== 函数级调用环（只允许白名单）"
node tools/test/fn-coupling.js || FAIL=1
echo
echo "== 菜单接线（menu.rs ↔ web/js 命令登记）"
node tools/test/menu-wiring.js || FAIL=1
echo
echo "== 原生编辑菜单（macOS ⌘C/⌘V/⌘X/⌘A 走菜单栏动作，缺了输入框粘不进去）"
node tools/test/menu-native.js || FAIL=1
echo
echo "== 词汇表静态闸门（DESIGN.md 档位 ratchet）"
node tools/test/tokens.lint.js || FAIL=1

# 3) B 版（web-next）：同一份档位，扫 .vue 里的 Tailwind 任意值
echo
echo "== B 版词汇表闸门（web-next/src）"
node tools/test/b-visual.lint.js || FAIL=1
echo
echo "== 图标字形闸门（字符不许当图标用）"
node tools/test/icons.lint.js || FAIL=1

exit $FAIL
