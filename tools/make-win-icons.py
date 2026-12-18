#!/usr/bin/env python3
"""Windows 打包图标 `src-tauri/icons/win/icon.ico` 生成脚本。

为什么单独一份、不直接把 `icons/icon.ico` 换掉：macOS 的图标栅格是「主体 824/1024 ≈ 80.5%、
四边各 100px 透明」，`icons/icon.ico` 和 `icon.icns`/`icon.png` 都是从同一张 mac 栅格稿出的。
Windows 任务栏 / 资源管理器 / Alt-Tab 的图标向来按近满格设计，80.5% 的稿子放进 Windows
任务栏会比旁边所有应用小一圈。所以 Windows 另出一份：裁到主体、放大到画布 93.75%
（= `src-tauri/src/win_icon.rs` 的 `WIN_FILL`，运行期切换图标渲染任务栏/托盘/关于时用同一比例），
再逐档缩出 16/20/24/32/40/48/64/256 的 ICO 帧。macOS 的图标文件一个字节都不动。

素材：`icons/dock/g1-light.png`（默认组 g1「满屏大鱼」浅色，与 `icons/icon.png` 同稿；
`web/js/01-settings.js` 的默认 `appIconLight: 'g1-light'`）。

用法：
  python tools/make-win-icons.py          # 重新生成 src-tauri/icons/win/icon.ico
  python tools/make-win-icons.py --check  # 只校验现有 ico 的档位与主体占比
"""
import os
import sys

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "src-tauri", "icons", "dock", "g1-light.png")
OUT_DIR = os.path.join(ROOT, "src-tauri", "icons", "win")
OUT = os.path.join(OUT_DIR, "icon.ico")

# 与 win_icon.rs 的 WIN_FILL 保持一致
WIN_FILL = 0.9375
# Windows 常用图标档位：16 托盘/小图标、20/24/32/40/48 任务栏与资源管理器各 DPI、64、256 大图标
SIZES = [16, 20, 24, 32, 40, 48, 64, 256]


def render_body(art: Image.Image, size: int) -> Image.Image:
    """把主体（已裁到 alpha 包围盒）按 Windows 栅格缩到 size 画布：主体占 WIN_FILL、居中、透明底。"""
    body = max(1, round(size * WIN_FILL))
    # 预乘 alpha 再缩放：直通 alpha 缩放时透明像素的 RGB 会沿滤波核渗进边缘，小尺寸一圈黑毛边
    src = art.convert("RGBA")
    px = src.load()
    pm = Image.new("RGBA", src.size, (0, 0, 0, 0))
    pmp = pm.load()
    for y in range(src.size[1]):
        for x in range(src.size[0]):
            r, g, b, a = px[x, y]
            pmp[x, y] = (round(r * a / 255), round(g * a / 255), round(b * a / 255), a)
    small = pm.resize((body, body), Image.Resampling.LANCZOS)
    sp = small.load()
    for y in range(body):
        for x in range(body):
            r, g, b, a = sp[x, y]
            if a:
                sp[x, y] = (min(255, round(r * 255 / a)), min(255, round(g * 255 / a)), min(255, round(b * 255 / a)), a)
            else:
                sp[x, y] = (0, 0, 0, 0)
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    off = (size - body) // 2
    canvas.paste(small, (off, off))
    return canvas


def build_frames():
    src = Image.open(SRC).convert("RGBA")
    bbox = src.split()[3].getbbox()
    art = src.crop(bbox)
    print(f"素材 {os.path.relpath(SRC, ROOT)}：{src.size[0]}×{src.size[1]}，主体 {bbox[2]-bbox[0]}×{bbox[3]-bbox[1]}（{bbox}）")
    return {s: render_body(art, s) for s in SIZES}


def main():
    if "--check" in sys.argv:
        if not os.path.exists(OUT):
            print("❌ 缺少", os.path.relpath(OUT, ROOT))
            return 1
        ico = Image.open(OUT)
        got = sorted(s[0] for s in ico.ico.sizes())
        ok = True
        if got != SIZES:
            print("❌ ico 档位不对：", got, "期望", SIZES)
            ok = False
        for s in SIZES:
            ico.size = (s, s)
            ico.load()
            frame = ico.copy().convert("RGBA")
            bbox = frame.split()[3].getbbox()
            frac = (bbox[2] - bbox[0]) / s if bbox else 0
            good = abs(frac - WIN_FILL) <= 0.06 or s <= 24  # 小尺寸取整误差放宽
            print(f"  {s:>3}px 主体 {bbox[2]-bbox[0]:>3}px = {frac:.3f} {'ok' if good else '❌'}")
            ok = ok and good
        print("✅ icons/win/icon.ico 校验通过" if ok else "❌ icons/win/icon.ico 校验未通过")
        return 0 if ok else 1

    frames = build_frames()
    os.makedirs(OUT_DIR, exist_ok=True)
    # Pillow 的 ICO 保存：以最大帧为底图 + append_images 提供其余各档（逐档用我们自己渲染的帧，
    # 不让它从单张图再缩一遍）；sizes 列表决定写出的档位与顺序。
    base = frames[256]
    rest = [frames[s] for s in SIZES if s != 256]
    base.save(OUT, format="ICO", sizes=[(s, s) for s in SIZES], append_images=rest)
    print(f"已生成 {os.path.relpath(OUT, ROOT)}：{os.path.getsize(OUT)} 字节，档位 {SIZES}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
