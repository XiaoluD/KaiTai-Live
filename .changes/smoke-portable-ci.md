---
area: internal
type: fix
since: v1.9.7
---

冒烟测试不再只能在作者那一台机器上跑：`tools/smoke/run-web.sh` 一条命令跑 23 项前端契约，
并接进了 CI。

- **原来跑不了。** 7 个脚本 `require` 的是旧工程目录 `.../2026-11-20-.../iptv-web/tools/smoke/pw-launch.js`
  的绝对路径，20 个脚本把 Chrome 路径写死成 `/Applications/Google Chrome.app/...`，
  `pw-launch.js` 只认本机 WorkBuddy 自带的 playwright-core，另有 2 处把截图目录写死在
  某次任务的路径里。换机器、删旧工程、上 CI，全是 ENOENT。
- 启动助手改为按序探测：`KAITAI_PW_CORE` → 仓库 `node_modules` → 全局 npm root → 本机历史位置；
  Chrome 走 `KAITAI_CHROME` → 平台默认安装位置。探到哪一个都往 stderr 打一行，
  「CI 上绿、本机红」时先看这行。
- 新增 `run-web.sh`：自起静态服务 + 无头 Chrome 跑 23 项（结构 / 计算样式 / 响应式 / 对比度 /
  焦点环 / 抽屉开关）。它与 `run-all.sh` **刻意分成两份清单**：后者连真 App，覆盖 `watch-*`、
  mpv 画面、录像、自更新装包这些静态环境测不了的东西。
- 新增 `.github/workflows/smoke-web.yml`，钉 `runs-on: macos-15`。平台不能换：
  `face-style` / `topbar-style` 是计算样式快照，Linux 与 macOS 的字体度量不同会让断言整片红。
- 两个踩过的坑写进了 `validation-map.md §2.0`：① 端口被别的服务占用时，根目录 `index.html`
  仍会 200 而子目录全 404，表现为「Vue 没加载、UI 全红」——脚本现在抽样子目录才认定服务就绪；
  ② 平台不能换，计算样式快照在 Linux 与 macOS 上会有系统性差异。
