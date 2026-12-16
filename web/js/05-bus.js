'use strict';
/* ===== 事件总线 =====
   项目原先是「A 文件直接调 B 文件的全局函数」，1603 次跨文件引用、32 对双向依赖。
   总线的作用不是消灭调用，而是给「跨层通知」一条单向通道：
   底层（播放/源/EPG）只 emit 事实，上层（一起看/AI/界面）自己订阅，
   底层从此不需要认识上层是谁。

   约束：
   - 只允许「下层 → 上层」的事实广播，不拿总线做请求-响应（那会退化成隐式耦合）。
   - 订阅回调异常必须隔离，一个订阅者抛错不能影响其它订阅者，更不能冒泡到 emit 调用方
     （否则播放链路会被一起看的 bug 带崩）。
   - 同步派发：调用 emit 返回时订阅者已全部执行完，行为与直接调用一致，便于逐处替换。 */
const bus = (() => {
  const map = new Map();   // event -> Set<handler>
  /* 诊断日志出口：原先写死成 nativeBridge.postMessage，可 nativeBridge 定义在 00-core，
     于是最底层的总线反过来依赖了另一个底层文件，形成 core ↔ bus 的环。
     改成由启动层注入（core 定义完 nativeBridge 后调 bus.setLogger），总线保持零依赖。 */
  let logger = null;

  function setLogger(fn) { logger = typeof fn === 'function' ? fn : null; }

  /* 对外写日志（2026-12-12 十九改）：低层的 00-core 需要写诊断日志，
     但它不能认识 nativeBridge（00 ↔ 03 会成环，layers.test.js 立刻红）。
     走这里：能力由 03-bridge 用 setLogger 递下来，调用方零依赖。 */
  function log(msg) {
    if (!logger) return;
    try { logger(String(msg)); } catch (e) { /* 日志通道本身不许抛 */ }
  }

  function on(event, handler) {
    if (typeof handler !== 'function') return () => {};
    let set = map.get(event);
    if (!set) { set = new Set(); map.set(event, set); }
    set.add(handler);
    return () => off(event, handler);   // 返回取消订阅函数，便于成对管理
  }

  function off(event, handler) {
    const set = map.get(event);
    if (!set) return;
    set.delete(handler);
    if (!set.size) map.delete(event);
  }

  function once(event, handler) {
    const un = on(event, (payload) => { un(); handler(payload); });
    return un;
  }

  function emit(event, payload) {
    const set = map.get(event);
    if (!set || !set.size) return 0;
    // 复制一份再遍历：订阅者在回调里退订自己是合法用法
    const handlers = Array.from(set);
    let fired = 0;
    for (const h of handlers) {
      try { h(payload); fired += 1; } catch (e) {
        // 订阅者自己的问题自己消化；这里只记日志，不打断其它订阅者
        try { if (logger) logger('bus:' + event + ': ' + e.message); } catch (_) {}
      }
    }
    return fired;
  }

  /** 诊断用：某个事件当前有几个订阅者 */
  function listeners(event) {
    return map.has(event) ? map.get(event).size : 0;
  }

  return { on, off, once, emit, listeners, setLogger, log };
})();

/* 事件名常量：避免字面量散落（改一个事件名不再靠全局搜字符串） */
const EV = {
  channelChanged: 'channel:changed',   // 切台开始（{name, url, group}）→ 一起看/AI 跟随
  channelSwitched: 'channel:switched', // 切台后界面收尾（{name, url, group}）→ 节目单刷新/锁屏信息/收抽屉
  playRequested: 'play:requested',     // 非播放层请求播放（{ch, src}）→ 播放层执行
  playbackFailed: 'playback:failed',   // 拉流失败（{detail}）
  firstFrame: 'play:firstframe',       // 原生首帧渲染完成 → 控制条开始淡出倒计时（10 只报事实，50 订阅）
  /* 画面参数到达（2026-12-13）：原生侧从 mpv 读出宽高/编码/帧率/码率/已播/缓冲后，
     经 __mpv('media') 送过来。可能是推送（换台、分辨率变化），也可能是面板主动要的
     快照（openStreamInfo → mpvCall('media')）。10 只负责存进 window.__mpvMedia 并广播
     事实；「面板开着才重画」由 53-streaminfo 判断（分层约束：10 不认识界面）。 */
  mpvMedia: 'play:mpvMedia',
  sourcesReloaded: 'sources:reloaded', // 清单重载完成（{reason}）→ 界面重画分类/频道/源列表
  epgUpdated: 'epg:updated',           // 节目单拉到/刷新完 → 信息条节目名、EPG 面板重算
  prefsChanged: 'prefs:changed',       // 收藏或历史变化（{from}）→ 界面重画分类/频道
  settingsChanged: 'settings:changed', // 设置项变化（patch）→ 启动/界面层应用主题·画质·菜单勾选
  uiToast: 'ui:toast',                 // 下层请求一条轻提示（{text}）
  uiCount: 'ui:count',                 // 下层要求临时改写侧栏计数行（{text}：聚合中/未解锁/失败）
                                       // 2026-12-09：计数行归 Vue 渲染后，直写 textContent 会被下一次 patch 覆盖，
                                       // 改成广播事实、由 31-sources-ui 记下来交给模型
  drawerClosed: 'ui:drawerClosed',     // 任一抽屉收起（抽屉 id）；原「恢复画面覆盖层」订阅已退役
  /* 打开提醒面板（2026-12-12 十改）。原先是 recScrim / bookScrim 两个抽屉各开各的，
     现在合并成一个「预约 + 录制」的分段面板，打开时带上是哪一段。 */
  notifyOpened: 'ui:notifyOpened',     // 提醒面板打开（pane: 'book' | 'rec'）
  /* 设置面板换分类（2026-12-13 十五改）。存在的唯一理由：预约页里那条甘特由
     62-book 的 renderBookList() 画，而它只在本域需要时重画（30 秒 tick / 数据变 /
     浮层打开）。不在这儿补一刀，切到预约页看到的是「上次画完就再没动过」的时间线。
     广播事实而不是直接调 renderBookList —— 17-settings-ui 不认识预约域。 */
  settingsTabChanged: 'ui:settingsTabChanged',   // 设置面板切换分类（stab 名）
  recTasksChanged: 'rec:tasksChanged', // 录制任务/定时规则有变（增删改、tick 派发后）→ 录制抽屉重画
  bookChanged: 'book:changed',         // 预约有变（弹层里删掉一条）→ 预约列表重画
};

/* ===== 命令注册表 =====
   原生菜单、画中画窗口、快捷键都要能触发「别的模块的动作」。
   原先这些入口是直接调函数（`case 'watch': openWatchDrawer()`），结果入口文件
   跟每个功能都连成了双向依赖——10-mpv-pip.js 一度同时被 5 个文件引用又反向引用它们。
   改成名字登记：功能文件自己 `cmds.on('watch', openWatchDrawer)`，
   入口只管 `cmds.run('watch')`，入口不再认识任何具体模块。

   约束：
   - 命令名全局唯一，重复登记直接抛错。宁可加载就炸，也不要静默覆盖成别人的行为。
   - run 未登记返回 false，由调用方决定怎么吵（菜单入口会写日志，不静默）。
   - 只用于「无返回值的用户动作」。要结果的数据请求走函数调用，别塞进命令表。 */
const cmds = (() => {
  const map = new Map();

  function on(name, fn) {
    if (!name || typeof name !== 'string') throw new TypeError('cmds.on: 命令名必须是非空字符串');
    if (typeof fn !== 'function') throw new TypeError('cmds.on(' + name + '): 需要函数');
    if (map.has(name)) throw new Error('命令重复登记：' + name);
    map.set(name, fn);
  }

  function run(name, ...args) {
    const fn = map.get(name);
    if (!fn) return false;
    fn(...args);
    return true;
  }

  function has(name) { return map.has(name); }
  function names() { return Array.from(map.keys()).sort(); }
  /** 诊断用：已登记数量 */
  function size() { return map.size; }

  return { on, run, has, names, size };
})();
