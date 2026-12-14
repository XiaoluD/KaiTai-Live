#!/usr/bin/env python3
"""把央视/CGTN 台标批量转成「浅色主题可用」的墨色版。

背景（2026-12-14 实测）：fanmingming/live 那套台标是为**压在视频画面上**画的，
透明底 + 白色主体占 79%，红块只占 7%。放在近白的侧栏底（#eeeff2）上，
白字等于消失，48×32 里只剩一个小红点。画面角标用白字是对的，侧栏用白字一定坏。

所以同一张图出两份：画面角标继续用远程原图，侧栏用这里产出的墨色版。
换算规则见 cctv-logos/make-variants.py：白 → #181a1f，红保留，alpha 不动。

用法：python3 make-ink-logos.py <源目录> <输出目录>
"""
import os
import sys
from PIL import Image

INK = (0x18, 0x1A, 0x1F)
RED = (0xDC, 0x1F, 0x16)


def to_ink(im):
    w, h = im.size
    out = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    src_px, dst_px = im.load(), out.load()
    for y in range(h):
        for x in range(w):
            r, g, b, a = src_px[x, y]
            if a == 0:
                continue
            # 红块判定与 cctv-logos 那份一致，保证两个产物看着是同一种处理
            is_red = r > 150 and g < 100 and b < 100
            dst_px[x, y] = (*(RED if is_red else INK), a)
    return out


def main():
    src_dir, dst_dir = sys.argv[1], sys.argv[2]
    os.makedirs(dst_dir, exist_ok=True)
    done = []
    for name in sorted(os.listdir(src_dir)):
        if not name.lower().endswith(".png"):
            continue
        im = Image.open(os.path.join(src_dir, name)).convert("RGBA")
        to_ink(im).save(os.path.join(dst_dir, name), optimize=True)
        done.append(f"{name} {im.size[0]}×{im.size[1]}")
    print(f"{len(done)} 个：")
    for d in done:
        print("  " + d)


if __name__ == "__main__":
    main()
