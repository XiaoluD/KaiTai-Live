<script setup>
/* 设置面板（B 版迁移 P4，2026-12-09；2026-12-12 十改改成「左侧分类栏 + 右侧内容」）
 *
 * 用户：「我想把设置节目按照标准应用程序进行设计…设置内容按照选项卡进行分类」
 * 原型定稿 docs/proto/settings.html（方案 A：左侧分类栏，860 = 172 栏 + 688 内容），
 * 之后又要求「设置界面去掉预约列表和录制任务，都迁移到边栏」—— 于是：
 *   - 预约整个分类消失（它没有一项是配置，全是状态 + 操作）；
 *   - 录制只剩三行真正的配置（保存格式 / 保存位置 / 录制后压缩），
 *     任务列表与「立即录制 / 定时录制」搬进侧栏铃铛（见 NotifyDrawer.vue）。
 * 2026-12-13 十五改又把它加回来了，并把线重新划清：
 *   - **配置**（预约：添加表单 + 时间线；录制：三行设置 + 立即录制 + 定时录制）= 设置面板；
 *   - **状态**（待播预约、录制任务两份清单）= 侧栏「提醒」浮层（400×600，只列清单）。
 *   两条都成立的原因是「用户抱怨的是两件不同的事」：面板太挤（所以要拆）
 *   与配置找不到了（所以要有落点）。拆的时候把配置一起搬走，才出现了后一条。
 *
 * 本组件的模板**绝大多数从 web/index.html 原样抽出来的**，一个字符都没改：
 * class / id / hidden 初值 / 行内 style 全是旧代码按 id 取值在用的契约
 * （工具/单测：tools/smoke/drawers-shape.js 与基线 tools/test/fixtures/drawers.json
 *   逐节点比对）。
 *
 * 为什么全静态、不引 ref：
 *   - scrim 的 hidden 由 00-core.js 的 openDrawer/closeDrawer 翻转，不是数据驱动；
 *   - 抽屉内的容器（#srcList / #aiPresets …）由旧代码 innerHTML='' 重造；
 *   - 控件状态（.seg 的 .on、.switch 的 aria-checked）由旧代码逐个改写。
 * 只要模板里出现响应式数据，一次 re-render 就会把这些命令式写入抹回初始值。
 * **分类切换也因此不用 Vue**：它在 17-settings-ui.js 的 setupSettingsTabs() 里，
 * 只翻 .on 与 hidden 两个类/属性，和上面那批命令式写入是同一套语言。
 *
 * 为什么导航栏没有图标（原型里有）：本 bundle 排在 js/00-core.js **之前**，
 * mount 那一刻全局 icon() 还不存在；Vue 静态模板只渲染一次，没有第二次机会补上。
 * 唯一能出图的办法是把 SVG path 抄进模板 —— 那就是第二份图标表，改了 core 不改这里
 * 会「一处变一处不变」。宁可这排只有文字。
 *
 * 挂载方式：index.html 保留 <div class="settings-scrim" id="settingsScrim" hidden></div> 作为
 * 挂载点，本组件只渲染它的**子节点**。外壳节点连同 id/class/hidden 完全由 HTML 持有，
 * 因此 openDrawer 那句 el.hidden = false 作用的对象与迁移前是同一个。
 */
</script>

<template>
  <div class="settings settings-tabbed" role="dialog" aria-label="设置">
    <div class="settings-head">
      <span class="settings-title">设置</span>
      <button class="iconbtn" id="settingsClose" aria-label="关闭">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
      </button>
    </div>

    <div class="set-shell">
      <!-- 左侧分类栏。role=tablist + aria-selected 是这类导航的无障碍口径（读屏报「设置分类」）。 -->
      <nav class="set-nav" id="setNav" role="tablist" aria-label="设置分类">
        <button type="button" class="on" data-stab="general" role="tab" aria-selected="true">通用</button>
        <button type="button" data-stab="appearance" role="tab" aria-selected="false">外观</button>
        <button type="button" data-stab="play" role="tab" aria-selected="false">播放</button>
        <button type="button" data-stab="book" role="tab" aria-selected="false">预约</button>
        <button type="button" data-stab="rec" role="tab" aria-selected="false">录制</button>
        <button type="button" data-stab="conn" role="tab" aria-selected="false">连接</button>
        <button type="button" data-stab="about" role="tab" aria-selected="false">关于</button>
      </nav>

      <div class="settings-body">

        <!-- ══ 通用 ═══════════════════════════════════════════════════════ -->
        <div class="spane" data-spane="general">
          <div class="settings-section">
            <div class="section-label">通用</div>
            <div class="row">
              <div class="row-label">启动时自动打开上次观看的节目<em>记得「上一次播的是哪个台」，下次打开直接续播</em></div>
              <button class="switch" id="setResume" role="switch" aria-checked="true"><span></span></button>
            </div>
            <div class="row">
              <div class="row-label">只看收藏<em>开启后所有分类都只显示已收藏的台</em></div>
              <button class="switch" id="setFavOnly" role="switch" aria-checked="false"><span></span></button>
            </div>
            <div class="row">
              <div class="row-label">频道按名称排序<em>默认保持清单原始顺序；开启后列表按频道名排序方便查找</em></div>
              <button class="switch" id="setNameSort" role="switch" aria-checked="false"><span></span></button>
            </div>
            <div class="row">
              <div class="row-label">启用键盘快捷键<em>输入框聚焦时不生效，不影响打字和搜索</em></div>
              <button class="switch" id="setHotkeys" role="switch" aria-checked="true"><span></span></button>
            </div>
            <div class="row">
              <!-- 只列高频键。完整列表以菜单栏为准（播放 / 频道 / 显示 三个菜单里都标了快捷键），
                   这里再加会挤成一团。⌘ 系列实际由原生 cmdShortcut 拦截，不依赖网页 keydown。 -->
              <div class="row-label kbd-help">
                <span><span class="kbd">空格</span>暂停 / 继续</span>
                <span><span class="kbd">↑</span><span class="kbd">↓</span>换台</span>
                <span><span class="kbd">1</span>–<span class="kbd">9</span><span class="kbd">0</span>切台（连按 = 台号，如 1+3 → CCTV13）</span>
                <span><span class="kbd">←</span><span class="kbd">→</span>音量 ±5</span>
                <span><span class="kbd">M</span>静音</span>
                <span><span class="kbd">F</span>全屏</span>
                <span><span class="kbd">R</span>重试</span>
                <span><span class="kbd">⌘F</span>搜索</span>
                <span><span class="kbd">⌘P</span>暂停 / 继续</span>
                <span><span class="kbd">⇧⌘P</span>画中画</span>
                <span><span class="kbd">⇧⌘D</span>收藏当前</span>
                <span><span class="kbd">⇧⌘T</span>录制任务</span>
                <span><span class="kbd">⇧⌘A</span>AI 管家</span>
                <span><span class="kbd">⇧⌘W</span>一起看</span>
                <span><span class="kbd">⇧⌘G</span>节目指南</span>
                <span><span class="kbd">⌘=</span><span class="kbd">⌘-</span>音量 ±5</span>
              </div>
            </div>
          </div>

          <!-- 配置文件（2026-12-12 十四改）。用户要求「设置内容要可以保存为配置文件，
               更新应用后配置仍然保存」：真正的持久化在 32-prefs-domain（写
               ~/Library/Application Support/IPTVWeb/playlists/user-prefs.json，
               那个目录是 App 明确声明的用户数据区，更新只换包内前端、不碰它），
               这里给的是「看得见 + 能带走」的两个出口：
                 导出… → 系统「存储为」面板，存一份 json 备份（换机器 / 留底）
                 导入… → 系统「打开」面板，读回来覆盖当前配置
               路径那一行是只读展示，让用户知道文件到底在哪（比只给按钮可信）。
               ⚠️ 路径那一行由 17-settings-ui 的 syncConfigPath() 填，不在这里写死 ——
               网页版没有原生桥，那里要显式说明「仅在 App 内可用」。 -->
          <div class="settings-section">
            <div class="section-label">配置文件</div>
            <!-- 一行装完（2026-12-12 十四改）：路径 + 三个动作。分两行时「通用」页比固定
                 高度多出 10px、非滚不可；而这一页本来就是一串开关清单，插两行反而打断节奏。
                 路径走 ellipsis（title 里是全路径），按钮用 .btn 的紧凑档 28px。 -->
            <div class="row">
              <div class="row-label">配置文件<em>设置与收藏都存在这里，更新应用不会覆盖</em></div>
              <div class="cfg-actions">
                <span class="cfg-path" id="cfgPath">—</span>
                <button class="btn" id="cfgExport" type="button">导出…</button>
                <button class="btn" id="cfgImport" type="button">导入…</button>
                <button class="btn" id="cfgReveal" type="button">显示位置</button>
              </div>
            </div>
          </div>
        </div>

        <!-- ══ 外观 ═══════════════════════════════════════════════════════ -->
        <div class="spane" data-spane="appearance" hidden>
          <div class="settings-section">
            <div class="section-label">外观</div>
            <div class="row">
              <!-- 2026-12-13 十五改：配色（皮肤）与明暗是**两条正交的轴** ——
                   皮肤 = 默认/石墨/宣纸（决定色相与冷暖），明暗 = 浅色/深色/跟随系统。
                   合成一档六个值的话，「跟随系统」就会问「系统切深色时用哪个皮肤」，
                   这个问题无解。落地见 theme.css 的 html[data-skin=...] 两段。 -->
              <div class="row-label">配色<em>默认＝中性灰；石墨＝冷灰、层次更硬；宣纸＝米黄纸感、赭红点缀</em></div>
              <div class="seg" id="setSkin">
                <button data-v="default">默认</button>
                <button data-v="graphite">石墨</button>
                <button data-v="paper">宣纸</button>
              </div>
            </div>
            <div class="row">
              <div class="row-label">明暗<em>浅色为默认，可选跟随系统</em></div>
              <div class="seg" id="setTheme">
                <button data-v="light">浅色</button>
                <button data-v="dark">深色</button>
                <button data-v="system">跟随系统</button>
              </div>
            </div>
            <div class="row">
              <div class="row-label">频道列表密度<em>紧凑时行高更小，一屏能多看几行</em></div>
              <div class="seg" id="setDensity">
                <button data-v="normal">标准</button>
                <button data-v="compact">紧凑</button>
              </div>
            </div>
            <!-- 应用图标（2026-12-15 自选，用户：「在设置——外观里面加一个选项，支持用户自定义
                 选择应用图标。默认选择浅色：20 浅水气泡 + 左上柔光；深色：03 松石墨绿 + 左上柔光」。
                 同日三改，用户：「应用图标的选择其实是可以同时设置的，没必要在浅色和深色之间去做切换」）：
                 从「4 格 + 缩略图跟主题换图 + 浅深共用 appIcon」改成**浅/深两行同屏、各选各的**：
                 浅色行绑 settings.appIconLight、深色行绑 settings.appIconDark（01-settings.js）。
                 当前明暗那一行的选择即时下发原生换 Dock 图标（17-settings-ui.js 的 pushDockTheme →
                 原生 setApplicationIconImage:）；另一行先存着，切到那个明暗时生效。
                 8 张 1024 PNG 在原生侧（src-tauri/icons/dock/，见 dock.rs 的 SETS），缩略图是
                 web/icons/dock/gX-{light,dark}.png（128px）。两行默认都选 g1（满屏大鱼）。
                 ⚠️ img 不写 src：静态 src 会被 Vite 当模块解析（同 Sidebar.vue 以前 brandIcon 的坑），
                 由 17-settings-ui.js 的 syncAppIconThumbs() 运行期按 data-icon 填 ./icons/dock/<stem>.png。 -->
            <div class="row">
              <div class="row-label">应用图标 · 浅色<em>浅色界面下 Dock 显示的图标（默认「满屏大鱼」：20 浅水气泡 + 左上柔光）</em></div>
              <div class="seg icon-seg" id="setAppIconLight">
                <button type="button" data-v="g0" title="浅色 · 经典：18 水波 + 三竖条"><img data-icon="g0-light" alt=""><span>经典</span></button>
                <button type="button" data-v="g1" title="浅色 · 满屏大鱼：20 浅水气泡 + 左上柔光（默认）"><img data-icon="g1-light" alt=""><span>满屏大鱼</span></button>
                <button type="button" data-v="g2" title="浅色 · 像素小丑鱼：20 浅水气泡 + 耳机"><img data-icon="g2-light" alt=""><span>像素小丑鱼</span></button>
                <button type="button" data-v="g3" title="浅色 · 06×13 夜空：06 耳机 + 20 浅水气泡"><img data-icon="g3-light" alt=""><span>06×13 夜空</span></button>
              </div>
            </div>
            <div class="row">
              <div class="row-label">应用图标 · 深色<em>深色界面下 Dock 显示的图标（默认「满屏大鱼」：03 松石墨绿 + 左上柔光）</em></div>
              <div class="seg icon-seg" id="setAppIconDark">
                <button type="button" data-v="g0" title="深色 · 经典：A11"><img data-icon="g0-dark" alt=""><span>经典</span></button>
                <button type="button" data-v="g1" title="深色 · 满屏大鱼：03 松石墨绿 + 左上柔光（默认）"><img data-icon="g1-dark" alt=""><span>满屏大鱼</span></button>
                <button type="button" data-v="g2" title="深色 · 像素小丑鱼：13 深海微光 · 耳机"><img data-icon="g2-dark" alt=""><span>像素小丑鱼</span></button>
                <button type="button" data-v="g3" title="深色 · 06×13 夜空：06×13 组合稿"><img data-icon="g3-dark" alt=""><span>06×13 夜空</span></button>
              </div>
            </div>
          </div>
        </div>

        <!-- ══ 播放 ═══════════════════════════════════════════════════════ -->
        <div class="spane" data-spane="play" hidden>
          <div class="settings-section" id="setPlaySection">
            <div class="section-label">播放（内嵌内核）</div>
            <div class="row">
              <div class="row-label">硬件解码<em>VideoToolbox，关掉可规避个别源的解码崩溃</em></div>
              <button class="switch" id="setHwdec" role="switch" aria-checked="true"><span></span></button>
            </div>
            <div class="row">
              <div class="row-label">画质增强<em>标准＝高质量缩放＋去色带；锐化＝再加边缘锐化，更利落但低码率下可能放大块效应</em></div>
              <div class="seg" id="setHq">
                <button data-v="off">关</button>
                <button data-v="std">标准</button>
                <button data-v="sharp">锐化</button>
              </div>
            </div>
          </div>

          <div class="settings-section" id="setSrcSection">
            <div class="section-label">播放源</div>
            <!-- 源列表由 app.js 的 renderSourceList() 动态生成：每行是「名称 + 内置/自定义标签 +
                 频道数 + 启用开关」，自定义源多一个删除键（两次点击确认，见源码注释） -->
            <div class="src-list" id="srcList"></div>
            <div class="row src-add-row">
              <div class="row-label">自定义源<em>粘贴 m3u 链接即可，分类按清单里的 group-title 走，排序靠前</em></div>
              <button class="btn" id="srcAddToggle">＋ 添加自定义源</button>
            </div>
            <div class="src-form" id="srcForm" hidden>
              <input id="srcName" aria-label="源名称" class="src-input" type="text" maxlength="24" autocomplete="off"
                     placeholder="源名称，例如「我的地方台」">
              <input id="srcUrl" aria-label="m3u 链接地址" class="src-input" type="url" autocomplete="off" spellcheck="false"
                     placeholder="m3u 链接，http:// 或 https:// 开头">
              <div class="src-form-foot">
                <span class="src-msg" id="srcMsg"></span>
                <button class="btn" id="srcCancel">取消</button>
                <button class="btn ok" id="srcSubmit">添加</button>
              </div>
            </div>
            <div class="row">
              <div class="row-label">更新播放源<em>重新拉取频道清单并实测，剔除播不了的频道。侧栏「频道」行头那颗键是同一个动作，状态共用一份</em></div>
              <button class="btn" id="setUpdateSources">立即更新</button>
            </div>
          </div>
        </div>

        <!-- ══ 预约 ═══════════════════════════════════════════════════════ -->
        <!-- 2026-12-13 十五改：这一页是新补回来的（用户：「设置里面预约的配置清单怎么没了？」）。
             十改把整个预约面板并进侧栏「提醒」时，连「怎么添加一条预约」也一起搬走了 ——
             录制那边还留着三行配置，预约这边连入口都没有，看着就是「功能丢了」。
             现在按配置/状态分开：**配置**（添加表单 + 时间线）留在设置页，
             **状态**（待播清单）留在提醒浮层。两边共用同一批 id，见下方注释。 -->
        <div class="spane" data-spane="book" hidden>
          <div class="settings-section">
            <div class="section-label">预约设置</div>
            <div class="row">
              <div class="row-label">预约清单<em>在侧栏顶部的「提醒」里（到点自动切台；已播放/已跳过/已错过的条目 4 小时后自动清理）</em></div>
              <button class="btn" id="bookOpenList">打开提醒</button>
            </div>
          </div>
          <div class="settings-section">
            <div class="section-label">添加预约</div>
            <!-- ⚠️ #bookChannel / #bookDays / #bookTime / #bookAddBtn / #bookEpg 一个都不能改名：
                 62-book.js 的 setupBooking() 按 id 取值绑定，改名 = 静默死键。
                 外面包 .set-form 只为补 16px 内衬（这套控件原来长在抽屉里，靠
                 #notifyScrim 那层 margin 兜着，挪进设置面板就贴边了）。 -->
            <div class="set-form">
              <div class="rec-rule-add">
                <select id="bookChannel" class="src-input" title="选频道"></select>
                <select id="bookDays" class="src-input" title="重复方式">
                  <option value="once" selected>仅一次</option>
                  <option value="all">每天</option>
                  <option value="weekday">仅工作日</option>
                  <option value="weekend">仅周末</option>
                </select>
                <input id="bookTime" aria-label="预约播放时间" type="time" class="src-input" value="20:00">
                <button class="btn" id="bookAddBtn">添加</button>
              </div>
              <div class="rule-epg" id="bookEpg" hidden></div>
              <div class="ai-test-status">点节目行自动填开播时间（含节目名与时长）。同时段可并存多条预约，到点播「最新添加」的那条，其余标记已跳过，可一键切过去。</div>
            </div>
          </div>
          <div class="settings-section">
            <div class="section-label">预约时间线</div>
            <div class="set-form">
              <!-- 甘特留在这一页而不是提醒浮层：块最小 56–144px、按 12 小时轴画，
                   400px 宽会叠成一团。浮层那边用紧凑清单（#bookList）代替。 -->
              <div class="book-gantt" id="bookGantt" hidden></div>
            </div>
          </div>
        </div>

        <!-- ══ 录制 ═══════════════════════════════════════════════════════ -->
        <!-- 2026-12-12 十改：这一块整块从录制抽屉搬来（用户：「在设置界面去掉预约列表和
             录制任务，都迁移到边栏」）。搬的是**配置**三行，任务列表留在提醒面板。
             2026-12-13 十五改：把「立即录制」「定时录制」两组表单也搬回来 —— 提醒浮层
             只留清单，操作入口必须有地方落，否则「立即录制」这个功能等于消失。
             ⚠️ #recFormat / #recDirLabel / #recPickDirBtn / #recDirResetBtn / #recCompress /
             #recDurRange / #recDurGo / #recDurLabel / #ruleChannel / #ruleDays / #ruleTime /
             #ruleDur / #ruleAddBtn / #ruleEpg 一个都不能改：60-rec.js 的 setupRecording()
             按 id 取值绑定，改名就是那颗键静默失效（被自己的 try/catch 吞掉，控制台干净）。 -->
        <div class="spane" data-spane="rec" hidden>
          <div class="settings-section">
            <div class="section-label">录制设置</div>
            <div class="row">
              <div class="row-label">保存格式<em>mp4 无损转封装；ts 原样流拷贝，零 CPU</em></div>
              <div class="seg" id="recFormat">
                <button data-v="mp4">mp4</button>
                <button data-v="ts">ts</button>
              </div>
            </div>
            <div class="row">
              <div class="row-label">保存位置<em id="recDirLabel">~/Downloads/Movies/开台录制/按频道分目录</em></div>
              <div class="ai-test-row">
                <button class="btn" id="recPickDirBtn">更改…</button>
                <button class="btn" id="recDirResetBtn" hidden>恢复默认</button>
              </div>
            </div>
            <div class="row">
              <div class="row-label">录制后压缩<em>HEVC 1080p 硬件转码，体积约减半；需等转码完成，画质略有折损</em></div>
              <button class="switch" id="recCompress" role="switch" aria-checked="false"><span></span></button>
            </div>
            <!-- 「清单在提醒里」这行原来是独立的一节（section-label + row ≈ 74px），
                 把录制页顶到 639 > 622，非滚不可；改成节内一行说明只占 24px。
                 这句话不能删：用户正是在这一页问「预约清单怎么没了」的，得先告诉他东西在哪。 -->
            <div class="set-note">任务清单在侧栏顶部的「提醒」里（有任务时图标带红标）。这里只管「什么时候录、录成什么、存哪儿」。</div>
          </div>
          <div class="settings-section">
            <div class="section-label">立即录制</div>
            <div class="set-form">
              <div class="rec-quick">
                <input type="range" id="recDurRange" aria-label="录制时长档位" min="0" max="11" step="1" value="0">
                <div class="rec-dur-row">
                  <span class="rec-dur-label" id="recDurLabel">当前台 · 不限时长（点「停止」结束）</span>
                  <button class="btn ok" id="recDurGo">开始录制</button>
                </div>
                <div class="rec-dur-scale"><span>不限</span><span>30分</span><span>1时</span><span>2时</span><span>4时</span><span>8时</span><span>12时</span></div>
              </div>
            </div>
          </div>
          <div class="settings-section">
            <div class="section-label">定时录制（按节目单）</div>
            <div class="set-form">
              <div class="rec-rule-add">
                <select id="ruleChannel" class="src-input" title="选频道"></select>
                <select id="ruleDays" class="src-input" title="重复方式">
                  <option value="once" selected>仅一次</option>
                  <option value="all">每天</option>
                  <option value="weekday">仅工作日</option>
                  <option value="weekend">仅周末</option>
                </select>
                <input id="ruleTime" aria-label="定时录制开始时间" type="time" class="src-input" value="20:00">
                <input id="ruleDur" aria-label="录制时长（分钟）" type="number" class="src-input" min="5" max="600" value="30" title="录制时长（分钟）">
                <span class="rec-rule-unit">分钟</span>
                <button class="btn" id="ruleAddBtn">添加</button>
              </div>
              <div class="rule-epg" id="ruleEpg" hidden></div>
              <div class="ai-test-status">点节目行自动填开播时间；每天到点对齐节目单（±2 分钟掐头去尾）。需 App 开播前处于运行状态。</div>
            </div>
          </div>
        </div>

        <!-- ══ 连接 ═══════════════════════════════════════════════════════ -->
        <div class="spane" data-spane="conn" hidden>
          <div class="settings-section" id="setAiSection" hidden>
            <div class="section-label">AI 节目管家</div>
            <div class="row">
              <div class="row-label">服务商预设<em>选中自动填地址和默认模型，可再手改</em></div>
              <div class="ai-presets" id="aiPresets"></div>
            </div>
            <div class="row">
              <div class="row-label">接口地址<em>OpenAI 兼容接口，如 https://api.example.com/v1</em></div>
              <input id="aiUrl" aria-label="AI 接口地址" class="src-input" type="url" autocomplete="off" spellcheck="false"
                     placeholder="https://…/v1" style="max-width:220px">
            </div>
            <div class="row">
              <div class="row-label">API Key</div>
              <input id="aiKey" aria-label="AI 接口密钥" class="src-input" type="password" autocomplete="off"
                     placeholder="sk-…" style="max-width:220px">
            </div>
            <div class="row">
              <div class="row-label">模型名<em>会结合全量节目单回答，并可一键创建录制任务</em></div>
              <input id="aiModel" aria-label="AI 模型名称" class="src-input" type="text" autocomplete="off"
                     placeholder="如 deepseek-chat / glm-4-flash" style="max-width:220px">
            </div>
            <div class="row">
              <div class="row-label">连通性<em>发一条测试消息验证地址/Key/模型是否可用</em></div>
              <div class="ai-test-row">
                <button class="btn" id="aiTestBtn">测试连接</button>
                <button class="btn ok" id="aiSaveBtn">保存</button>
              </div>
              <div class="ai-test-status" id="aiTestStatus"></div>
            </div>
          </div>

          <div class="settings-section" id="setEndpointSection">
            <div class="section-label">服务端点</div>
            <!-- 2026-12-08：这些地址因机而异，不能写进源码（也进不了 git）。
                 设置面板是唯一入口 —— 上一版只留了「改源码 / 改 localStorage」的口子，
                 界面无处可填，用户点「一起看」只看到一句「未配置」，等于功能不可用。
                 改完立即生效，不需要重启 App。 -->
            <div class="row">
              <div class="row-label">一起看服务地址
                <em>token 签发 / 房间服务地址；可填自建 watch-svc（http://host:7882）或 LiveKit Cloud 的 Worker（https://…workers.dev）。留空＝该功能停用</em>
              </div>
            </div>
            <div class="src-form" id="epForm">
              <input id="epWatchApi" aria-label="一起看服务地址" class="src-input" type="url"
                     autocomplete="off" spellcheck="false" placeholder="http://… 或 https://…">
              <div class="src-form-foot">
                <span class="src-msg" id="epMsg" role="status" aria-live="polite"></span>
                <button class="btn" id="epClear">清除</button>
                <button class="btn ok" id="epSave">保存</button>
              </div>
            </div>
          </div>
        </div>

        <!-- ══ 关于 ═══════════════════════════════════════════════════════ -->
        <div class="spane" data-spane="about" hidden>
          <div class="settings-section">
            <div class="section-label">更新</div>
            <div class="row">
              <div class="row-label">启动时自动检查更新</div>
              <button class="switch" id="setAutoCheck" role="switch" aria-checked="true"><span></span></button>
            </div>
            <div class="row">
              <div class="row-label">自动下载并安装更新<em>下载完成后自动换包重启，无需手动确认</em></div>
              <button class="switch" id="setAutoInstall" role="switch" aria-checked="true"><span></span></button>
            </div>
          </div>

          <div class="settings-section">
            <div class="section-label">关于</div>
            <div class="row">
              <div class="row-label">功能一览<em>全格式直播播放（libmpv 硬解） · AI 节目管家（对话式推荐，一句话创建录制/预约任务） · 按节目单定时录制（零转码） · 预约播放（到点自动切台，甘特时间线） · 频道与节目搜索</em></div>
            </div>
            <div class="row">
              <div class="row-label">当前版本</div>
              <button class="btn" id="setCheckUpdate">检查更新</button>
            </div>
            <div class="row">
              <div class="row-label">版本详情<em id="aboutVersionDetail">—</em></div>
            </div>
          </div>
        </div>

      </div>
    </div>
  </div>
</template>

<!-- 外壳不在本模板里：id="settingsScrim" 那个 div.settings-scrim 由 index.html 持有（见头注释）。 -->
