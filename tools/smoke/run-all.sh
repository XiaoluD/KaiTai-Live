#!/usr/bin/env bash
# 冒烟全量入口（发版前必跑，见 docs/validation-map.md §2.5）
# 用法: bash tools/smoke/run-all.sh [--with-watch]
set -uo pipefail
cd "$(dirname "$0")/../.."

BASE="http://127.0.0.1:39107"
FAIL=0

echo "== smoke/health.js"
node tools/smoke/health.js "$BASE" || FAIL=1
echo "== smoke/buttons.js"
node tools/smoke/buttons.js "$BASE" || FAIL=1
echo "== smoke/topbar.js（B 版 P1：顶栏归 Vue 后的契约）"
node tools/smoke/topbar.js "$BASE" || FAIL=1
echo "== smoke/topbar-style.js（B 版 P5a：顶栏外观搬进主题层后的计算样式快照）"
node tools/smoke/topbar-style.js "$BASE" || FAIL=1
# P5b/P5c 各面：侧栏 / 信息条+控制条 / 六个抽屉 / 画面浮层 / 壳层浮层。搬样式时标记一个不动，
# 结构快照看不见风险，判据只能是逐元素计算样式（口径见 docs/validation-map.md §2.6f）。
for FACE in rail now drawers stage chrome; do
  echo "== smoke/face-style.js --face $FACE"
  node tools/smoke/face-style.js --face "$FACE" "$BASE" || FAIL=1
done
# P6：换皮之后「更好看」可能等于「更看不清」。这条按每个文本节点**真实的底色**算 WCAG 比值，
# 与上面几个快照的分工：快照比「值搬得对不对」，这条比「值本身够不够看」。
echo "== smoke/contrast.js --deep（文字对比度审计，WCAG AA）"
node tools/smoke/contrast.js --deep "$BASE" || FAIL=1
echo "== smoke/sidebar.js（B 版 P2：侧栏分类 + 频道卡片归 Vue 后的契约）"
node tools/smoke/sidebar.js "$BASE" || FAIL=1
echo "== smoke/sidebar-race.js（P2：脚本顺序竞态，故意延迟 31/32 的加载）"
node tools/smoke/sidebar-race.js "$BASE" || FAIL=1
echo "== smoke/stage.js（B 版 P3：画面 / 控制条 / 信息条归 Vue 后的契约）"
node tools/smoke/stage.js "$BASE" || FAIL=1
echo "== smoke/layer-probe.js（domain 层 emit → UI 层重画）"
node tools/smoke/layer-probe.js "$BASE" || FAIL=1
echo "== smoke/drawer-probe.js（抽屉开关 + 规则引擎 tick）"
node tools/smoke/drawer-probe.js "$BASE" || FAIL=1
echo "== smoke/drawers-shape.js（B 版 P4：六个抽屉归 Vue 后的结构快照 + 开关契约）"
node tools/smoke/drawers-shape.js "$BASE" || FAIL=1
# P7：六面快照都在 1440×900 采，@media 里的规则一条都没进闸门。这条按五档宽度比布局几何。
echo "== smoke/responsive.js（五档宽度布局几何：1440/1080/960/700/390）"
node tools/smoke/responsive.js "$BASE" || FAIL=1
# 键盘焦点环：唯一「鼠标用户一辈子看不见、改了也不在截图里露出」的状态，
# 所以只能用 Tab 真走一遍（含六个抽屉，抽屉里控件最多）。
echo "== smoke/focus-ring.js --deep（焦点环：每个可聚焦元素都要有品牌色 2px 环且不被裁）"
node tools/smoke/focus-ring.js --deep "$BASE" || FAIL=1
echo "== smoke/perf.js"
node tools/smoke/perf.js "$BASE" || true   # 只记录不卡门禁

if [[ "${1:-}" == "--with-watch" ]]; then
  echo "== smoke/watch-pair.js（依赖 ECS LiveKit/watch-svc 可达）"
  node tools/smoke/watch-pair.js || FAIL=1
fi

if [[ $FAIL -ne 0 ]]; then
  echo "RUN-ALL: FAIL"; exit 1
fi
echo "RUN-ALL: OK"
