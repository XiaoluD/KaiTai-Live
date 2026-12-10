<script setup>
/* 设置面板（B 版迁移 P4，2026-12-09）
 *
 * 本组件的模板是**从 web/index.html 原样抽出来的**，一个字符都没改：
 * class / id / hidden 初值 / 行内 style 全是旧代码按 id 取值在用的契约
 * （工具/单测：tools/smoke/drawers-shape.js 与基线 tools/test/fixtures/drawers.json
 *   逐节点比对，372 个元素全等才算过）。
 *
 * 为什么全静态、不引 ref：
 *   - scrim 的 hidden 由 00-core.js 的 openDrawer/closeDrawer 翻转，不是数据驱动；
 *   - 抽屉内十余个容器（#srcList / #recList / #ruleChannel / #egGrid / #watchMembers /
 *     #aiMsgs / #aiPresets …）由旧代码 innerHTML='' 重造；
 *   - 控件状态（.seg 的 .on、.switch 的 aria-checked、滑杆文案）由旧代码逐个改写。
 * 只要模板里出现响应式数据，一次 re-render 就会把这些命令式写入抹回初始值。
 *
 * 挂载方式：index.html 保留 <div class="settings-scrim" id="settingsScrim" hidden></div> 作为
 * 挂载点，本组件只渲染它的**子节点**。外壳节点连同 id/class/hidden 完全由 HTML 持有，
 * 因此 openDrawer 那句 el.hidden = false 作用的对象与迁移前是同一个。
 */
</script>

<template>
  <div class="settings" role="dialog" aria-label="设置">
    <div class="settings-head">
      <span class="settings-title">设置</span>
      <button class="iconbtn" id="settingsClose" aria-label="关闭">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
      </button>
    </div>

    <div class="settings-body">
      <div class="settings-section">
        <div class="section-label">外观</div>
        <div class="row">
          <div class="row-label">主题<em>浅色为默认，可选跟随系统</em></div>
          <div class="seg" id="setTheme">
            <button data-v="light">浅色</button>
            <button data-v="dark">深色</button>
            <button data-v="system">跟随系统</button>
          </div>
        </div>
        <div class="row">
          <div class="row-label">频道列表密度</div>
          <div class="seg" id="setDensity">
            <button data-v="normal">标准</button>
            <button data-v="compact">紧凑</button>
          </div>
        </div>
      </div>

      <div class="settings-section">
        <div class="section-label">通用</div>
        <div class="row">
          <div class="row-label">启动时恢复上次频道</div>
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
            <span><span class="kbd">1</span>–<span class="kbd">9</span>直接切台</span>
            <span><span class="kbd">←</span><span class="kbd">→</span>音量 ±5</span>
            <span><span class="kbd">M</span>静音</span>
            <span><span class="kbd">F</span>全屏</span>
            <span><span class="kbd">R</span>重试</span>
            <span><span class="kbd">1-9</span><span class="kbd">0</span>切台（连按 = 台号，如 1+3 → CCTV13）</span>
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

      <div class="settings-section">
        <div class="section-label">更新</div>
        <div class="row">
          <div class="row-label">更新播放源<em>重新拉取频道清单并实测，剔除播不了的频道</em></div>
          <button class="btn" id="setUpdateSources">立即更新</button>
        </div>
        <div class="row">
          <div class="row-label">启动时自动检查更新</div>
          <button class="switch" id="setAutoCheck" role="switch" aria-checked="true"><span></span></button>
        </div>
        <div class="row">
          <div class="row-label">自动下载并安装更新<em>下载完成后自动换包重启，无需手动确认</em></div>
          <button class="switch" id="setAutoInstall" role="switch" aria-checked="true"><span></span></button>
        </div>
      </div>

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
</template>

<!-- 外壳不在本模板里：id="settingsScrim" 那个 div.settings-scrim 由 index.html 持有（见头注释）。 -->
