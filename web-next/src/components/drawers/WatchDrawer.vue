<script setup>
/* 一起看抽屉（B 版迁移 P4，2026-12-09）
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
 * 挂载方式：index.html 保留 <div class="settings-scrim" id="watchScrim" hidden></div> 作为
 * 挂载点，本组件只渲染它的**子节点**。外壳节点连同 id/class/hidden 完全由 HTML 持有，
 * 因此 openDrawer 那句 el.hidden = false 作用的对象与迁移前是同一个。
 */
</script>

<template>
  <div class="settings" role="dialog" aria-label="一起看">
    <div class="settings-head">
      <!-- WATCH-VIEW（2026-12-17）：同 TASK-VIEW —— 停靠视图 + 左上角「返回播放」胶囊。 -->
      <button type="button" class="btn settings-back" id="watchBack" aria-label="返回播放">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>
        返回播放
      </button>
      <span class="settings-title">一起看</span>
      <button class="iconbtn" id="watchClose" aria-label="关闭">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
      </button>
    </div>
    <div class="settings-body">
      <!-- 未加入态：原型第 2 屏——两种模式二选一（默认跟随） -->
      <div id="watchLobby">
        <div class="watch-sec">发起一起看</div>
        <div class="watch-mode-card sel" id="watchModeFollow">
          <b>① 一起跟随看 <span class="tag-g">好友装了小丑鱼 App 时推荐</span></b>
          <p>朋友各自用自己的小丑鱼拉流，你换台他自动跟随，可语音聊天。朋友需要装有小丑鱼 App。</p>
        </div>
        <div class="watch-mode-card" id="watchModeShare">
          <b>② 共享我的屏幕 <span class="tag-o">好友没装 App / 用 iPad 时推荐</span></b>
          <p>把你的画面（小丑鱼窗口 / 其他窗口 / 桌面）直接推给朋友，朋友用浏览器链接就能看，无需装 App。</p>
        </div>
        <div class="watch-row" style="margin-top:10px">
          <input id="watchNick" aria-label="昵称" class="src-input" placeholder="你的昵称" maxlength="16" autocomplete="off">
          <button class="btn ok" id="watchCreate">创建房间并邀请</button>
        </div>
        <div class="watch-sec" style="margin-top:16px">或加入房间（输入 6 位房间码）</div>
        <div class="watch-row">
          <input id="watchCode" aria-label="房间码" class="src-input" placeholder="房间码，如 CAAT8S" maxlength="6" autocomplete="off" style="text-transform:uppercase">
          <button class="btn ok" id="watchJoin">加入</button>
        </div>
        <div class="ai-hint" id="watchHint"></div>
        <div class="ai-test-status" style="margin-top:10px">房间最多 8 人。语音连麦建议戴耳机，避免回声。文字聊天与切台同步走服务器中继。</div>
      </div>
      <!-- 已加入态（原型第 3 屏）：控制全在底部通话条，抽屉只留信息区——
          房间码小字 + 撤销链接 / 成员 / 跟随 / 聊天；摄像头在 PiP 小窗、共享在通话条 -->
      <div id="watchRoom" hidden>
        <div class="watch-room-sub">
          房间 <b id="watchCodeBig">—</b>
          <button class="btn" id="watchRotate" title="撤销旧邀请链接（已发出去的链接会失效）" hidden>撤销链接</button>
          <button class="btn danger" id="watchLeave">离开房间</button>
        </div>
        <!-- 屏幕共享画面区（整宽，点它放大到主屏）；摄像头画面浮在主界面 PiP 小窗 -->
        <div class="watch-stage" id="watchStage" hidden></div>
        <div class="watch-sec" id="watchModeSub">成员（房主切台，全员跟随）</div>
        <div class="watch-members" id="watchMembers"></div>
        <!-- 跟随区：成员可见。显示房主在看什么、可手动跟上、可关自动跟随、同台多线路自选 -->
        <div class="watch-sec" id="watchFollowSec" hidden style="margin-top:12px">跟随房主</div>
        <div class="watch-follow" id="watchFollow" hidden>
          <div class="watch-follow-name" id="watchFollowName">—</div>
          <button class="btn ok" id="watchFollowGo">跟上</button>
          <button class="btn" id="watchFollowAuto">自动跟随：开</button>
        </div>
        <div class="watch-routes" id="watchRoutes" hidden></div>
        <div class="watch-sec" style="margin-top:12px">聊天</div>
        <div class="watch-chat" id="watchChat"></div>
        <div class="watch-row" style="margin-top:8px">
          <textarea id="watchMsg" aria-label="聊天消息" class="src-input" rows="3" placeholder="说点什么…（Enter 发送，Shift+Enter 换行）" maxlength="200"></textarea>
          <button class="btn ok" id="watchSend">发送</button>
        </div>
      </div>
      <!-- 设备测试：进房前先验麦克风和摄像头，两种状态（大厅/已进房）下都可用 -->
      <div id="watchTest">
        <div class="watch-sec" style="margin-top:14px">设备测试</div>
        <div class="watch-test-row">
          <button class="btn" id="watchTestMic">测试麦克风</button>
          <div class="watch-meter"><div class="watch-meter-fill" id="watchTestLevel"></div></div>
        </div>
        <div class="watch-test-row" style="margin-top:8px">
          <button class="btn" id="watchTestCam">测试摄像头</button>
        </div>
        <video id="watchTestPreview" class="watch-test-preview" hidden playsinline muted></video>
      </div>
    </div>
  </div>
</template>

<!-- 外壳不在本模板里：id="watchScrim" 那个 div.settings-scrim 由 index.html 持有（见头注释）。 -->
