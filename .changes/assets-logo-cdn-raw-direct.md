---
area: assets
type: fix
since: v1.9.12
---

远程台标基地址换成 `raw.githubusercontent.com` 直连（原来那个「镜像」只发 301）。

用户：「为什么除了…的图标还显示，其他频道图标都没了。」

## 实测

```
$ curl -sI https://fastly.jsdelivr.net/gh/fanmingming/live@master/tv/CCTV1.png
HTTP/2 301
location: https://raw.githubusercontent.com/fanmingming/live/master/tv/CCTV1.png
```

那个地址**并不出图**，它只是 301 把请求转回 GitHub —— 每张台标多一跳，而
`raw.githubusercontent.com` 在部分网络下正是被拦得最狠的域。

| 候选 | 结果 |
|---|---|
| `fastly.jsdelivr.net` | 301 → raw.githubusercontent（多一跳） |
| `cdn.jsdelivr.net` | code=000，4.9s 超时 |
| `gcore.jsdelivr.net` | 200，但 **7.0s** |
| `raw.githubusercontent.com` | **200 / 1.29s / 10923 字节** |

## 为什么这条线只影响"部分"台标

台标有两套来源（见 `web-next/src/lib/ink.js`）：

- **浅色主题** → 侧栏列表与网格卡片走**随包**的 `./logo/ink/*.png`，完全不联网。
  探针实测 30 个频道 **30/30 loaded**（`nat=640×320`，`complete=true`）。
- **暗色主题 / 画面右上角角标** → 走远程 `PREMIUM_LOGO_BASE`。
  这条线一断，暗色主题下整列台标会同时变空白。

所以"其他频道图标都没了"的现象与"浅色主题"不符，**与本条改动无关的可能仍然存在**
（比如用户当时在暗色主题下，或者看的是画面角标而不是侧栏）。这条只保证远程那条线
少一跳、没有会失败的重定向。

⚠️ 这个地址是**暗色主题的命门**，不要再换成"看着更短"的镜像域名。
如果暗色下仍然空，下一步应该是给 `<img>` 加 `@error` 回退到**文字占位**
（不能用 ink 版 —— 黑色台标在 `#12151b` 上看不见）。
