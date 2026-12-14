#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""重出 Dock 暗色图标（dock-dark.png），把整个图形按同一比例放大。

背景（2026-12-14 夜，用户第三条）：「dock 栏的黑色图标可以大一点」。

为什么它看起来小 —— 两个版本画布一样、底板包围盒也一样（100..923，824/1024 = 80.5%），
所以**不是**几何上的差异，是三件事叠起来：
  1. 亮色版底板是米白 #FFFDF8，在 Dock 上是一块完整的 824 方块；
     暗色版底板 #1A1D22 跟深色 Dock 的底几乎同色，那一圈边界读不出来，
     剩下的可见轮廓只有中间那 448 宽的三根条 —— 视觉尺寸直接掉到一半。
  2. 亮色版右上角有那颗 r=34 的圆点，把构图顶高了；A11 没有（用户此前没要求补）。
  3. 最左那根条 #8E2E05 压在 #1A1D22 上，对比度约 1.9:1，几乎融进底板。

能做的只有第 1 条里我们控制得住的部分：**整体放大**。底板边距 100 → 56，
824 → 912（占画布 89%），图形同比缩放（k = 912/824 = 1.1068），
色值一律不动 —— 用户只说「大一点」，没说要改配色。

⚠️ 只动暗色版。亮色版是用户上一轮刚点头的 A12 加粗圆点版，不在这次授权范围内；
代价是切主题时 Dock 图标会大 ~11%，如果用户觉得跳，再把亮色版一起放大（改 MARGIN 即可）。
"""
import os
import subprocess

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
# 源稿是 A11 的矢量原图，从设计种子目录拷了一份进仓库（tools/dock-dark-source.svg）：
# 种子目录在上一个会话的工作区里，随时可能被清掉，指过去等于让这个脚本下次就跑不起来。
SEED = os.path.join(HERE, 'dock-dark-source.svg')
OUT = os.path.join(ROOT, 'src-tauri', 'icons', 'dock-dark.png')
TMP_HTML = os.path.join(HERE, '_dock_dark.html')
CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
TILE = 1024

OLD_MARGIN = 100          # A11 原稿：底板 100..923
NEW_MARGIN = 56           # 放大后：56..967
OLD_PLATE = TILE - 2 * OLD_MARGIN
NEW_PLATE = TILE - 2 * NEW_MARGIN
K = NEW_PLATE / OLD_PLATE


def scaled_svg():
    with open(SEED, encoding='utf-8') as f:
        svg = f.read()
    # 去掉最外层 <svg> 的 width/height，保留 viewBox，套进外层 svg 里当 1024 画布
    inner = svg.split('>', 1)[1].rsplit('</svg>', 1)[0]
    c = TILE / 2
    return ('<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" '
            'viewBox="0 0 1024 1024">'
            f'<g transform="translate({c},{c}) scale({K:.6f}) translate({-c},{-c})">'
            f'{inner}</g></svg>')


def main():
    svg = scaled_svg()
    html = ('<!doctype html><meta charset="utf-8"><style>'
            'html,body{margin:0;background:transparent}'
            f'svg{{display:block;width:{TILE}px;height:{TILE}px}}'
            '</style>' + svg)
    with open(TMP_HTML, 'w', encoding='utf-8') as f:
        f.write(html)
    raw = '/tmp/dock-dark-raw.png'
    subprocess.run([CHROME, '--headless', '--disable-gpu', '--no-sandbox',
                    '--hide-scrollbars', f'--window-size={TILE},{TILE}',
                    '--default-background-color=00000000',
                    f'--screenshot={raw}', f'file://{TMP_HTML}'],
                   check=True, capture_output=True)
    im = Image.open(raw).convert('RGBA')
    assert im.size == (TILE, TILE), f'栅格尺寸 {im.size} ≠ {(TILE, TILE)}'
    im.save(OUT, optimize=True)

    # 核对：不透明像素的包围盒应该落在 (NEW_MARGIN, NEW_MARGIN, 1024-NEW_MARGIN)
    a = im.split()[3].load()
    minx = miny = TILE
    maxx = maxy = -1
    opaque = 0
    for y in range(0, TILE, 2):
        for x in range(0, TILE, 2):
            if a[x, y] > 0:
                opaque += 1
                minx = min(minx, x); maxx = max(maxx, x)
                miny = min(miny, y); maxy = max(maxy, y)
    print(f'k={K:.4f}  底板 {OLD_PLATE} → {NEW_PLATE}  边距 {OLD_MARGIN} → {NEW_MARGIN}')
    print(f'不透明采样点 {opaque}  bbox={(minx, miny, maxx, maxy)}'
          f'  （期望约 {NEW_MARGIN}..{TILE - NEW_MARGIN}）')
    print(f'写入 {OUT} {os.path.getsize(OUT)} B')
    os.remove(TMP_HTML)


if __name__ == '__main__':
    main()
