#!/usr/bin/env python3
"""量 App 里的播放画面 —— 判断 mpv 层有没有盖到 #screen、PiP 返回后是不是半截。

为什么不能用「非黑像素占比」：App 的空状态浮层本身就是浅色，没起播也是高占比，
这个指标区分不出「在播」和「没播」，把人骗过好几次。能稳定分辨的只有**画面在动**：
  - 在播：间隔 1s 的两张截图，采样框里变化的像素占比很高（直播每秒都在变）
  - 没起播 / mpv 没盖上：画面是静止的 UI，变化占比接近 0
  - PiP 返回半截：只有一半在变 —— 上半变化高、下半接近 0，这是最典型的指纹

用法：
  measure_screen.py ratio <png> [--rect x,y,w,h] [--inset 0.06]
  measure_screen.py diff  <a.png> <b.png> [--rect ...] [--inset ...] [--rows 2] [--cols 1]
    diff 会先给整体变化占比，再按 rows×cols 切成格子分别给，用来判断「是不是只有一半在动」。

rect 用**图像像素**坐标（截图是 retina 2x 就按 2x 填），不传则整图。
inset 是内缩比例，避开控制条 / 角标这些固定 UI。
"""
import sys
from PIL import Image

# 缩到这么大再统计：够看出变化，又不至于在 Python 里数几百万像素
SAMPLE_W = 160


def parse(argv):
    mode = argv[1]
    rest, rect, inset, rows, cols = [], None, 0.06, 2, 1
    i = 2
    while i < len(argv):
        a = argv[i]
        if a == '--rect':
            rect = [int(v) for v in argv[i + 1].split(',')]
            i += 2
        elif a == '--inset':
            inset = float(argv[i + 1]); i += 2
        elif a == '--rows':
            rows = int(argv[i + 1]); i += 2
        elif a == '--cols':
            cols = int(argv[i + 1]); i += 2
        else:
            rest.append(a); i += 1
    return mode, rest, rect, inset, rows, cols


def prep(path, rect, inset):
    img = Image.open(path).convert('L')
    W, H = img.size
    x, y, w, h = rect if rect else (0, 0, W, H)
    dx, dy = int(w * inset), int(h * inset)
    box = (x + dx, y + dy, x + w - dx, y + h - dy)
    crop = img.crop(box)
    scale = SAMPLE_W / float(crop.width)
    small = crop.resize((SAMPLE_W, max(1, int(crop.height * scale))), Image.BILINEAR)
    return small, box


def main():
    mode, files, rect, inset, rows, cols = parse(sys.argv)
    if mode == 'ratio':
        img, box = prep(files[0], rect, inset)
        px = list(img.getdata())
        lit = sum(1 for v in px if v > 18)
        print('%.4f' % (lit / len(px)))
        print('  采样 %dx%d（框 %s）' % (img.width, img.height, box), file=sys.stderr)
        return

    a, box = prep(files[0], rect, inset)
    b, _ = prep(files[1], rect, inset)
    if a.size != b.size:
        print('尺寸不一致：%s vs %s' % (a.size, b.size)); sys.exit(2)
    pa, pb = list(a.getdata()), list(b.getdata())
    diff = [abs(x - y) for x, y in zip(pa, pb)]
    # 阈值 12：编码噪声 / 轻微抖动不算变化，节目画面切换一定超过它
    changed = sum(1 for d in diff if d > 12)
    print('%.4f' % (changed / len(diff)))
    print('  采样 %dx%d（框 %s）阈值 12' % (a.width, a.height, box), file=sys.stderr)

    # 分格：判断「是不是只有一部分在动」（PiP 返回半截的指纹）
    w, h = a.width, a.height
    for r in range(rows):
        line = []
        for c in range(cols):
            x0, x1 = c * w // cols, (c + 1) * w // cols
            y0, y1 = r * h // rows, (r + 1) * h // rows
            tot = (x1 - x0) * (y1 - y0)
            n = 0
            for yy in range(y0, y1):
                base = yy * w
                for xx in range(x0, x1):
                    if diff[base + xx] > 12:
                        n += 1
            line.append('%.3f' % (n / tot if tot else 0))
        print('  row%d: %s' % (r, ' '.join(line)))


if __name__ == '__main__':
    main()
