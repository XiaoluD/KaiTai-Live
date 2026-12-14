---
area: ui
type: fix
since: v1.9.12
---

删掉播放画面右上角的频道台标。

- 用户原话：「播放界面右上角，你自作聪明加什么频道台标，直接删除好了。」
  判断是对的：直播画面本来就有电视台烧录的台标，再贴一张只是视觉上重复一遍，
  而且它是 T 形 / 圆形构图，压在 16:9 的角落上永远格格不入。
  原版 `main.swift:634` 那个 `case "logo"` 从头到尾没有调用方，作者自己也放弃了，
  移植时把它当成"漏掉的待办"补上属于过度解读。
- 删掉的东西：`web/js/11-overlay.js` 里的 `ovEnsureLogo` / `ovLoadImage` /
  `ovApplyLogoVisible` / `ovHideLogo` / `setChanLogo` / `ovLogoToken`；
  `40-playback.js` 的调用；`10-mpv-pip.js` 停止播放时的 `ovHideLogo()`；
  主题源里的 `.chan-logo` / `.chan-logo[hidden]` / `#screen.has-logo .screen-chip` /
  `#screen.pip-on .chan-logo`，以及随之失去用途的 `has-logo` 状态类。
- **没删**（容易被误伤的两处"台标"）：`.screen-chip` 频道名文字角标
  （全屏时 nowbar 隐藏，频道名只靠它显示，是功能不是装饰）；
  侧栏列表的高清台标与 iOS 锁屏封面（走 `premiumLogo()`，与这份叠加层无关）。
- 同段 CSS 里的 `.mute-badge` 与 `#screen.pip-on .mute-badge` 保留。
