#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 Dock 运行期图标归一成 macOS 标准 app 图标栅格（主体 824 / 画布 1024，四边 100px 透明）。

2026-12-15 用户：「应用图标比标准 macdock 图标大了一点，你核对下 macos dock 图标的标准大小，
然后调整下。4 套图标都调整下。」

标准怎么定的（不凭印象，实测对过）：
  · macOS 11+ 的 app 图标模板是 1024×1024 画布，中间 824×824 圆角方形，四边各留 100px
    （824/1024 ≈ 0.805）。
  · 用 `iconutil -c iconset` 拆系统自带的 App Store / 计算器 / 备忘录的 AppIcon.icns，
    128@2x（256px）那档的纯色体边缘在 26..229 ≈ 206/256 ≈ 0.805，三条一致。
  · Dock 把整张画布缩进贴图格：主体占画布越大，图标在 Dock 上看起来越大。
  · 12-14 那轮「dock 栏的黑色图标可以大一点」把 g0 暗色放大到 912，属于当时的临时口径；
    本轮按用户新要求统一回标准栅格。

归一前实测（alpha 包围盒，1024 画布）：
  g0-light  100..924 = 824  （已是标准，不动）
  g0-dark    56..968 = 912  （12-14 放大过；改由 make-dock-dark.py 按矢量重出）
  g1 亮/暗   32..992 = 960
  g2 亮/暗    0..1024 = 1024（满画布）
  g3 亮/暗   32..992 = 960
归一后全部 100..924 = 824。g0-dark 优先用 tools/make-dock-dark.py 按矢量重出（NEW_MARGIN=100），
本脚本兜底处理其余位图；重复跑是幂等的（已标准就跳过）。

用法：
  python3 tools/normalize-dock-icons.py          # 归一并写回
  python3 tools/normalize-dock-icons.py --check  # 只量不写，全部标准才返回 0
"""
import os
import sys

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)

CANVAS = 1024
BODY = 824
MARGIN = (CANVAS - BODY) // 2          # 100
STD_BBOX = (MARGIN, MARGIN, CANVAS - MARGIN, CANVAS - MARGIN)   # (100,100,924,924)

# 运行期进 Dock 的 8 张（g0 两张在 icons/ 根上，g1..g3 在 icons/dock/）
FILES = [
    'src-tauri/icons/dock-light.png',
    'src-tauri/icons/dock-dark.png',
    'src-tauri/icons/dock/g1-light.png',
    'src-tauri/icons/dock/g1-dark.png',
    'src-tauri/icons/dock/g2-light.png',
    'src-tauri/icons/dock/g2-dark.png',
    'src-tauri/icons/dock/g3-light.png',
    'src-tauri/icons/dock/g3-dark.png',
]


def bbox_of(im):
    """alpha > 0 的包围盒（右/下为开区间）。"""
    return im.split()[-1].getbbox()


def rel(p):
    return os.path.relpath(p, ROOT)


def main():
    check = '--check' in sys.argv[1:]
    bad = 0
    for rp in FILES:
        p = os.path.join(ROOT, rp)
        im = Image.open(p).convert('RGBA')
        if im.size != (CANVAS, CANVAS):
            print(f'✗ {rel(p)} 画布 {im.size} ≠ {(CANVAS, CANVAS)}')
            bad += 1
            continue
        bb = bbox_of(im)
        w, h = bb[2] - bb[0], bb[3] - bb[1]
        if bb == STD_BBOX:
            print(f'= {rel(p)}  主体 {w}×{h}  bbox={bb}  已标准')
            continue
        if check:
            print(f'✗ {rel(p)}  主体 {w}×{h}  bbox={bb}  ← 非标准（应 {BODY}）')
            bad += 1
            continue
        # 裁到主体 → 等比缩到 824（不拉变形）→ 居中贴回透明 1024 画布
        crop = im.crop(bb)
        s = BODY / max(w, h)
        nw, nh = max(1, round(w * s)), max(1, round(h * s))
        crop = crop.resize((nw, nh), Image.LANCZOS)
        out = Image.new('RGBA', (CANVAS, CANVAS), (0, 0, 0, 0))
        out.paste(crop, ((CANVAS - nw) // 2, (CANVAS - nh) // 2))
        out.save(p, optimize=True)
        nb = bbox_of(out)
        print(f'✓ {rel(p)}  主体 {w}×{h} → {nw}×{nh}  bbox {bb} → {nb}')
        if nb != STD_BBOX:
            print(f'  ⚠️ 归一后 bbox {nb} ≠ {STD_BBOX}（舍入误差？）')
            bad += 1
    if check and bad:
        sys.exit(1)


if __name__ == '__main__':
    main()
