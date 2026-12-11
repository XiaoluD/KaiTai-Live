#!/usr/bin/env python3
"""真机截图：把 README 用的界面图重新拍一遍（App 内，含真实播放画面）。

为什么必须用真机而不是无头浏览器
--------------------------------
网页版没有内嵌播放内核、没有 AI 入口、EPG 也拉不到 —— 首屏只有「选一个频道开始」。
README 的主图要的是「真的在播」，只能从 App 里截。

机制
----
1. 用 `IPTV_BRIDGE_TEST=1 IPTV_EVAL=…` 启动 App：它在 2.5s 后于 WKWebView 内跑一段 JS，
   跑完 3s 就退出。
2. 让那段 JS **设置好界面状态后 await 一个 30s 的 Promise** —— 退出被推迟，我们就有
   30 秒的稳定窗口去截屏。
3. `screencapture -x -R x,y,w,h` 按窗口矩形截屏幕区域。
   ⚠️ 不能用 `-l <windowId>`：WKWebView + mpv 图层会报 could not create image from window。
4. 每张截完用 PIL 验一次「不是空白」（颜色多样性 / 亮度方差）。**这个项目的 AI 读不了图**，
   所以「图里有没有东西」只能靠量：整图近乎单一颜色就说明没渲染出来，那张不写盘。

用法:
    python3 tools/release/shots-app.py             # 截全套到 docs/shots/
    python3 tools/release/shots-app.py main        # 只截指定的几张（按名字前缀）
"""
import os
import subprocess
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
APP = os.path.join(ROOT, "mac-app", "build", "开台直播.app", "Contents", "MacOS", "KaiTai")
OUT = os.path.join(ROOT, "docs", "shots")
SWIFT = os.path.join(ROOT, "tools", "release", "winbounds.swift")

# 公共前缀：点第一个频道开始播，并确保皮肤/主题是我们指定的
PLAY = "var c=document.querySelectorAll('.chan'); if(c[0]) c[0].click();"

# (文件名, 设状态的 JS, 备注)
SHOTS = [
    ("main.png",
     PLAY + " saveSettings({skin:'default'}); document.documentElement.dataset.theme='light';",
     "主界面 · 默认皮肤 · 浅色 · 正在播"),
    ("main-dark.png",
     PLAY + " saveSettings({skin:'default'}); document.documentElement.dataset.theme='dark';",
     "主界面 · 深色"),
    ("skin-graphite.png",
     PLAY + " saveSettings({skin:'graphite'}); document.documentElement.dataset.theme='light';",
     "石墨皮肤（浅色）"),
    ("skin-paper.png",
     PLAY + " saveSettings({skin:'paper'}); document.documentElement.dataset.theme='light';",
     "宣纸皮肤（浅色）"),
    ("settings-appearance.png",
     "saveSettings({skin:'default'}); document.documentElement.dataset.theme='dark';"
     " setSettingsOpen(true); showSettingsTab('appearance');",
     "设置 · 外观（明暗 + 三档皮肤入口）"),
    ("upd-progress.png",
     "saveSettings({skin:'default'}); document.documentElement.dataset.theme='light';"
     " setSettingsOpen(true); showSettingsTab('about');"
     " window.__upd('download', 44*1048576, 104*1048576);",
     "设置 · 关于 + 更新进度（十八改）"),
    ("notify.png",
     PLAY + " saveSettings({skin:'default'}); document.documentElement.dataset.theme='light';"
     " openNotifyDrawer('rec');",
     "提醒浮层（预约 + 录制清单，十五改）"),
    # ai.png 不在自动重截范围内：抽屉里的内容取决于用户自己的接口配置（没配就是一张
    # 引导页，配了才是对话）。截图工具没法判断"这张到底好不好看"，留着历史那张。
    ("epg-timeline.png",
     PLAY + " saveSettings({skin:'default'}); document.documentElement.dataset.theme='light';"
     " var epg=document.getElementById('epg'); epg.hidden=false;"
     " if(document.querySelectorAll('#epg .epg-row').length<3)"
     " throw new Error('EPG 没有数据，保留旧图');",
     "节目单面板"),
    ("rec.png",
     "saveSettings({skin:'default'}); document.documentElement.dataset.theme='light';"
     " setSettingsOpen(true); showSettingsTab('rec');",
     "设置 · 录制"),
    ("book.png",
     "saveSettings({skin:'default'}); document.documentElement.dataset.theme='light';"
     " setSettingsOpen(true); showSettingsTab('book');",
     "设置 · 预约"),
]

HOLD = 30  # JS 把退出推迟多久（秒）

# 截图会把皮肤/明暗写进 user-prefs.json（saveSettings），跑完必须还原 ——
# 否则用户第二天打开 App 发现配色被换成了截图用的那一档。
RESTORE = ("saveSettings({skin:'paper'});"
           " document.documentElement.dataset.theme='dark';")


def run(cmd, **kw):
    return subprocess.run(cmd, capture_output=True, text=True, **kw)


def window_rect():
    r = run(["swift", SWIFT])
    parts = (r.stdout or "").split()
    if len(parts) < 5 or parts[0] == "-1":
        return None
    return [int(p) for p in parts[1:5]]


def looks_blank(path):
    """整图近乎单一颜色 = 没渲染出来。返回 (blank, 说明)。"""
    try:
        from PIL import Image
    except ImportError:
        return False, "无 PIL，跳过空白检查"
    im = Image.open(path).convert("RGB")
    small = im.resize((120, 76))
    data = small.tobytes()                 # RGB 三字节一组，比 getdata() 快且不告警
    px = [data[i:i + 3] for i in range(0, len(data), 3)]
    uniq = len(set(px))
    # 相邻像素差的均值：纯色图 ≈ 0，正常界面远大于 1
    diffs = 0
    for i in range(0, len(px) - 1):
        a, b = px[i], px[i + 1]
        diffs += abs(a[0] - b[0]) + abs(a[1] - b[1]) + abs(a[2] - b[2])
    avg = diffs / max(1, len(px) - 1)
    return (uniq < 40 or avg < 1.0), f"uniq={uniq} delta={avg:.2f}"


def shrink(path, width=1280):
    """截屏是 2x（3420 宽、5MB+），README 里按 820 宽显示 —— 缩到 1280 宽即可，
    体积从 5–6MB 降到几百 KB。仓库里存 2x 原图没有意义（没人看得到那层细节）。"""
    from PIL import Image
    im = Image.open(path).convert("RGB")
    if im.width > width:
        h = round(im.height * width / im.width)
        im = im.resize((width, h), Image.LANCZOS)
    im.save(path, format="PNG", optimize=True)


def wait_window(min_w=1000, tries=24):
    """等到窗口出现并「稳定」为止。

    ⚠️ 只 sleep 固定秒数会踩到一个坑：pkill 之后上一个实例的窗口还在退场动画里，
    CGWindowList 仍然能查到它 —— 截出来是一张 284×166 的小图（本次实拍踩过，
    抓到的就是正在关闭的那个窗口）。所以要求「宽度够大」且「连续两次采样一致」。
    """
    prev = None
    for _ in range(tries):
        rect = window_rect()
        if rect and rect[2] >= min_w:
            if prev == rect:
                return rect
            prev = rect
        else:
            prev = None
        time.sleep(0.5)
    return prev


def take(name, js, note):
    subprocess.run(["pkill", "-x", "KaiTai"], capture_output=True)
    # 等进程真的消失，别让旧窗口混进下一张
    for _ in range(20):
        if subprocess.run(["pgrep", "-x", "KaiTai"], capture_output=True).returncode != 0:
            break
        time.sleep(0.3)
    time.sleep(0.5)
    env = dict(os.environ)
    env["IPTV_BRIDGE_TEST"] = "1"
    env["IPTV_EVAL"] = js + f" return await new Promise(function(r){{setTimeout(r,{HOLD*1000})}});"
    log = f"/tmp/kt-shot-{name}.log"
    proc = subprocess.Popen([APP], env=env, stdout=subprocess.DEVNULL,
                            stderr=open(log, "w"))
    try:
        time.sleep(4.0)                    # 2.5s 注入延迟 + 播放起帧 + 切页动画
        rect = wait_window()
        if not rect:
            print(f"FAIL {name}: 等不到稳定窗口")
            return False
        x, y, w, h = rect
        path = os.path.join(OUT, name)
        tmp = path + ".tmp"
        r = run(["screencapture", "-x", f"-R{x},{y},{w},{h}", tmp]); path = tmp
        if r.returncode != 0 or not os.path.exists(path):
            print(f"FAIL {name}: screencapture {r.stderr.strip()}")
            return False
        # 前置条件写在那段 JS 里：不满足就 throw，App 打「桥自检失败」。
        # 这样「这一页到底有没有内容」由页面自己回答，不靠事后猜。
        text = open(log, errors="ignore").read()
        if "桥自检失败" in text:
            os.remove(tmp)
            print(f"FAIL {name}: 前置条件不满足（{text.split('桥自检失败')[-1][:90].strip()}）")
            return False
        blank, why = looks_blank(tmp)
        if blank:
            os.remove(tmp)                 # 空白图不留在仓库里
            print(f"FAIL {name}: 疑似空白（{why}），已删除")
            return False
        shrink(tmp)
        os.replace(tmp, path)          # 只有过了校验才覆盖仓库里那张
        size = os.path.getsize(path) // 1024
        print(f"OK   {name}  {w}x{h}pt → {size}KB  {why}  —— {note}")
        return True
    finally:
        proc.terminate()
        time.sleep(1.0)
        subprocess.run(["pkill", "-x", "KaiTai"], capture_output=True)


def restore():
    """把用户的配色还回去，并把 App 正常启动一次（截图过程都是 BRIDGE_TEST 模式，跑完自退）。"""
    env = dict(os.environ)
    env["IPTV_BRIDGE_TEST"] = "1"
    env["IPTV_EVAL"] = RESTORE
    subprocess.run(["pkill", "-x", "KaiTai"], capture_output=True)
    time.sleep(1.0)
    subprocess.run([APP], env=env, stdout=subprocess.DEVNULL,
                   stderr=subprocess.DEVNULL, timeout=20)
    time.sleep(0.5)
    subprocess.run(["open", APP], capture_output=True)
    print("已还原配色并重新启动 App")


def main():
    only = [a for a in sys.argv[1:] if not a.startswith("-")]
    os.makedirs(OUT, exist_ok=True)
    if not os.path.exists(APP):
        print(f"找不到 App：{APP}\n先跑 APP_VERSION=9.9.9 ./mac-app/build.sh")
        sys.exit(2)
    ok = bad = 0
    for name, js, note in SHOTS:
        if only and not any(name.startswith(p) for p in only):
            continue
        if take(name, js, note):
            ok += 1
        else:
            bad += 1
    if not only:
        restore()
    print(f"\n截图完成：{ok} 张成功，{bad} 张失败")
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
