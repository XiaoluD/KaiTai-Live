# 节目指南改名+移位 & 节目单横向时间轴 & 面板加宽 & 排版学对齐

日期: 2026-12-02
类型: ui

## 动机

用户反馈（截图+文字）：节目报按钮埋在控制条不显眼；节目单想要"横轴滑动"；面板太窄（760px），排版不如 iptvnator 好看；希望列表里带录制/预约快捷方式。

## 改动

### 1. 节目指南按钮移顶栏（改名）

- 控制条删除 gridBtn，顶栏 stageTop 加"节目指南"按钮（录制右侧），快捷键 ⇧⌘G 不变
- 抽屉标题"节目报"→"节目指南"
- mac 菜单同步：高级菜单"节目指南…"（shift+g），cmdShortcut (7,true)→epggrid
- web/js/10-mpv-pip.js __kaitaiMenu 补 case 'epggrid'

### 2. 节目单顶部横向时间轴（epg-mini）

- web/js/30-sources.js 新增 epgMiniHtml/epgMiniBind：winStart=now-30min、winEnd=now+270min、3px/min、整点刻度 eg-tick、past/now/next 块、eg-nowline 当前时刻线
- mini 点击委托：past→回看（canReplay）、next→bookQuick 预约、now→滚动定位到列表当前卡片
- renderEpg 在日期导航下方插入 mini 时间轴，卡片列表保留（上半横轴看趋势，下半列表看详情）

### 3. 面板加宽（CSS 提权坑）

- **坑**：styles.css 全局 `.settings { width:760px }`（预约/录制抽屉用）同 specificity 后定义，把 `.epg-grid-panel` 的 `min(96vw,1440px)` 覆盖掉了，实测面板 760px
- **修**：`#epgGridScrim .settings.epg-grid-panel` id 选择器提权 + `overflow:hidden`（滚动全交给 .eg-scroll）
- 探针复验 panelWidth = 1228.8px ✓

### 4. 排版学（对齐 iptvnator）

- 节目报频道列加序号 eg-no（1-60，点击频道名切台）
- now 块加红徽标"● 正在播放" eg-live（块宽>96px 才显示，now 块 padding-right:76px 防遮挡）
- 打开面板自动选中当前节目：renderEpgGrid 尾部找第一个 .eg-block.now 调 egShowDetail
- EG_PX 缩放档 [3,6]（原 2/4），窗口 now-10min 起

### 5. EPG 相关小修

- web/js/60-rec-book.js hideAllDrawers 补 epgGridScrim
- web/js/40-playback.js playChannel 挂 loadEpg fire（配合 8c1dd02 缓存跟源修复）

## 验证

playwright 探针（系统 Chrome）：topGridBtn=true / ctlGridBtn=false / mini 11 块+nowline+10 刻度 / panelWidth=1228.8px / 23 行 / 10 个 liveBadges / 详情条自动选中"回家吃饭 CCTV2财经 15:30–16:00" / 零 pageerror
