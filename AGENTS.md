# AGENTS.md · AI 协作入口

> 任何 AI（或新会话的你）在这个仓库动手前，先按下面的顺序读文档、跑验证。
> 本文件是"岗前培训包"的索引；细节都在 docs/ 里，不要凭通用经验改这个仓库。

## 改动前必读（按改动类型路由）

| 你要改的东西 | 必读 | 关键禁令 |
|---|---|---|
| web/（网页 UI/逻辑） | docs/ui-contract.md | 新抽屉必须 settings-scrim 同构 + 关闭走 closeDrawer + hideAllDrawers 登记；禁止第二套选中态；禁止硬编码色 |
| mac-app/（Swift 原生） | docs/architecture.md | 快捷键三步法缺一静默失效；桥 action 新登记写 docs/bridge-actions.json（run.sh 三方比对） |
| 一起看 / 桥消息 | docs/architecture.md §2 | mpv 视图在网页之上——弹层必须收 overlay |
| 构建与发版 | docs/validation-map.md | 禁止 build.sh 管道 grep 吞退出码；版本号取 git describe 不打 tag 就不对 |

## 改动后必跑

```bash
for f in web/js/*.js; do node --check "$f" || break; done   # JS 语法（1 秒；app.js 早已拆成 32 个脚本）
bash tools/smoke/run-all.sh      # 冒烟（health + buttons + perf）
node tools/smoke/watch-pair.js   # 动了 watch/桥消息时追加
```

构建后核对产物 mtime（防管道吞退出码误装旧包）。

## 交付纪律

1. 每个用户可见改动写一份 `.changes/<area>-<slug>.md`（格式见 .changes/README.md）
2. 结论/踩坑追加到工作日志（MEMORY 约定：文件比记忆可靠）
3. 新踩的坑**必须**回写 docs/ 对应文档的坑位清单——坑只许踩一次
4. 提交信息：**英文类型前缀 + 中文标题（单行）+ 正文分点讲「为什么」**
   - 前缀只用这 7 个：`feat:` 新功能 / `fix:` 修 bug / `docs:` 文档 / `refactor:` 重构（拆分·解耦·改名） / `perf:` 性能 / `test:` 测试 / `chore:` 构建·工具·依赖·配置
   - 一次提交混了多种类型时，取**影响面最大**的那个（例：修 bug 顺带补文档 → `fix:`）
   - 标题写「改了什么」，正文写「根因 + 修复方式 + 验证怎么过的」——根因比结论值钱
   - 生效点：`937d448` 之后的新提交开始带前缀；历史提交不追改，**不 rewrite history**

## 仓库速览

- `web/`：全部 UI（经典 script 非 module，顶层 const/function 跨文件共享全局词法作用域，加载顺序见 index.html）
- `mac-app/`：Swift 壳（WKWebView + libmpv + JSBridge + 菜单/快捷键），build.sh 产出 .app
- `tools/smoke/`：验证脚本（pw-launch.js 说明为何用系统 Chrome）
- `tools/release/build-notes.mjs`：发版笔记 → CHANGELOG + Release 正文
- ECS 服务端（一起看）：LiveKit 7880/7892 + watch-svc 7882，ssh alias `aliyun101-root`
