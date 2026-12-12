#!/usr/bin/env bash
# 冒烟全量入口（发版前必跑，见 docs/validation-map.md §2.5）
# 用法: bash tools/smoke/run-all.sh [--with-watch]
#
# 连真 App（127.0.0.1:39107），覆盖依赖原生能力的用例。**不需要真 App** 的纯前端契约
# 另有一份可在任意机器与 CI 上跑的清单：bash tools/smoke/run-web.sh（见 validation-map §2.0）。
# 两份清单刻意不合并：合了就等于让 CI 去测它测不了的原生能力。
set -uo pipefail
cd "$(dirname "$0")/../.."

BASE="http://127.0.0.1:39107"
FAIL=0

echo "== smoke/health.js"
node tools/smoke/health.js "$BASE" || FAIL=1
# 应用自更新的进度显示（2026-12-13 十八改）：进度条 / 可见按钮 / 版本详情行三处联动 + 失败还原。
# 它守的是"写了但没人看得见"这类缺陷 —— health 只查元素在不在，face-style 的基线在空闲态采样。
echo "== smoke/app-update.js（更新进度：进度条 / 按钮文案 / 失败还原）"
node tools/smoke/app-update.js "$BASE" || FAIL=1
echo "== smoke/update-dialog.js（更新对话框：四段映射 / 失败态 / 收起后顶栏条）"
node tools/smoke/update-dialog.js "$BASE" || FAIL=1
echo "== smoke/drawer-hidden.js（五个抽屉 + 更新对话框：启动态 / 点 × / 删掉全局兜底后仍藏得住）"
node tools/smoke/drawer-hidden.js "$BASE" || FAIL=1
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
# 频道卡片的三条可见契约（2026-12-12）：台标垫底必须浅色、直播胶囊与收藏星不相交、
# 网格形态也有台标。这三条**快照守不住**——快照只比「值搬得对不对」，不知道
# rgb(16,18,22) 在浅色主题下就是一块近黑方块。所以按相对亮度 + 矩形相交单独量一次。
echo "== smoke/chan-card.js（频道卡：台标底色 / 胶囊与收藏星不遮挡 / 网格台标）"
node tools/smoke/chan-card.js "$BASE" || FAIL=1
# 侧栏管理（2026-12-12 四改）：这一轮唯一的新功能。没有既有快照可回退、也没有既有
# 断言会红 —— 拖不动、宽度没记住、收起后顶栏留空档，都只能靠这一条发现。
echo "== smoke/rail-manage.js（侧栏到顶同色 / 拖拽跟手 / 收边 / 收起记忆）"
node tools/smoke/rail-manage.js "$BASE" || FAIL=1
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
