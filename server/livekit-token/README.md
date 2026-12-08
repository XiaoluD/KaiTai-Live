# 一起看 · token 签发服务

把「签 LiveKit token」从一台常驻 ECS 挪到 Serverless。装完之后 **不再需要为一起看维护服务器**，
而且服务端点自带 HTTPS —— 原先 `http://<IP>:7882` 明文传 token 的问题顺带解决。

> 只管发门票，不碰媒体。音视频走 LiveKit 的 SFU，这里只签一个能进指定房间的 JWT。

## 它做什么

| 接口 | 请求 | 响应 |
|---|---|---|
| `POST /api/create` | `{ name }` | `{ wsUrl, token, isHost:true, code, hostKey }` |
| `POST /api/join` | `{ name, code, hostKey? }` | `{ wsUrl, token, isHost, code }` |

房间码 6 位、去掉 `0/O/1/I` 等易混字符。房间记录存 12 小时，令牌 2 小时。

`hostKey` 是 `HMAC(API_SECRET, "host:" + code)` 的前 16 位，**不落盘、可随时重算**：
房主断线重连时带回来证明自己是房主，别人拿到房间码也只能以成员身份进场。

## 部署四步

### 1. 拿 LiveKit 的钥匙

去 <https://cloud.livekit.io> 建一个项目，在 **Project Settings → Keys** 里拿到：

- `LIVEKIT_API_KEY`
- `LIVEKIT_API_SECRET`
- `LIVEKIT_URL`（形如 `wss://abcdefghijkl.livekit.cloud`）

免费 Build 档：**5,000 WebRTC 分钟/月、并发 100、下行 50GB**。
换算一下：4 人 × 90 分钟 = 360 分钟/场 → 每月约 13 场。超了再升 Ship（$50/月，15 万分钟）。

### 2. 建 KV（存房间码）

```bash
cd server/livekit-token
npx wrangler kv namespace create ROOMS
# 输出里的 id 填进 wrangler.toml 的 [[kv_namespaces]] id
```

### 3. 填配置 + 存密钥

```bash
# wrangler.toml 里改 LIVEKIT_URL 和 ALLOWED_ORIGINS
npx wrangler secret put LIVEKIT_API_KEY
npx wrangler secret put LIVEKIT_API_SECRET
```

### 4. 部署

```bash
npx wrangler deploy
# 记下输出里的地址，形如 https://kaitai-livekit-token.<你的子域>.workers.dev
```

## 回填到客户端

客户端源码里**没有任何硬编码地址**（`web/js/00-config.js` 是唯一入口，空值即禁用一起看）。

三种填法，按优先级：

**A. 设置面板（用户自用首选，2026-12-08 补）** — 打开 App → 设置 → **服务端点** →
「一起看服务地址」→ 粘贴 Worker 地址 → 保存。立即生效，不用重启；面板会显示当前用的是
「自己填的地址」还是「部署默认值」。点「清除」= 删掉自己填的，回落到部署默认值。
没有这个入口时，第一版只留了改源码 / 改存储的口子——用户根本没地方填，功能等于不可用。

**B. 部署时注入（多机统一下发时用）** — 新建 `web/config.js`（已在 `.gitignore`，别提交）：

```js
window.KAITAI_ENDPOINTS = {
  watchApi: 'https://kaitai-livekit-token.xxx.workers.dev',
};
```

再在 `web/index.html` 的 `00-config.js` **之前**加一行：

```html
<script src="./config.js"></script>
```

**C. 临时调试** — 浏览器控制台或 App 的 WebView 里：

```js
localStorage.setItem('kaitai-endpoints', JSON.stringify({ watchApi: 'https://...workers.dev' }));
```

没配置时点「一起看」会提示缺哪个端点，不会静默失败、也不会回落到某个写死的 IP。

## 换掉 ECS 之后还剩什么

| 原来的角色 | 现在 |
|---|---|
| `watch-svc:7882` 签 token | 本 Worker（自带 HTTPS） |
| ECS 上自建 LiveKit SFU | LiveKit Cloud |
| nginx + 源同步脚本 | **不变**（那是源站，和一起看无关） |

## 边界与注意

- **媒体出境**：LiveKit Cloud 没有中国大陆 region，媒体会走新加坡/日本等节点，延迟通常 +100~200ms。
  几个朋友自用没问题；若将来对外运营，需另评估数据出境与许可问题。
- **免费额度是硬上限**：超出后新请求失败而不是扣费（Build 档特性），表现为「突然建不了房间」。
- **KV 写上限**：免费 1,000 写/天，每次建房一次写，够用；读上限 10 万/天。
- **CORS 别写 `*`**：那等于任何站点都能用你的额度签票。填具体来源。
- 日志：`npx wrangler tail` 实时看错误；签票失败最常见原因是 secret 没设或 URL 写错。

## 本地自测（不部署也能验）

```bash
npx wrangler dev          # 本地起在 http://127.0.0.1:8787
curl -s -X POST http://127.0.0.1:8787/api/create \
  -H 'Content-Type: application/json' -d '{"name":"测试"}' | head -c 300
```

成功会返回带 `token` 的 JSON；把该 token 贴进 <https://jwt.io> 能看到 `video.room` 等 claims
（注意：jwt.io 会把 token 发给第三方，仅用于本地验证假数据）。
