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
        try {
          if (typeof nativeBridge !== 'undefined' && nativeBridge && nativeBridge.postMessage) {
            nativeBridge.postMessage({ action: 'jslog', msg: 'bus:' + event + ': ' + e.message });
          }
        } catch (_) {}
      }
    }
    return fired;
  }

  /** 诊断用：某个事件当前有几个订阅者 */
  function listeners(event) {
    return map.has(event) ? map.get(event).size : 0;
  }

  return { on, off, once, emit, listeners };
})();

/* 事件名常量：避免字面量散落（改一个事件名不再靠全局搜字符串） */
const EV = {
  channelChanged: 'channel:changed',   // 切台完成（{name, url, group}）
  playbackStarted: 'playback:started', // 首帧出现
  playbackFailed: 'playback:failed',   // 拉流失败
  playbackStopped: 'playback:stopped',
  sourcesReloaded: 'sources:reloaded', // 清单重载完成（{reason}）→ 界面重画分类/频道/源列表
  prefsChanged: 'prefs:changed',       // 收藏或历史变化（{from}）→ 界面重画分类/频道
  settingsChanged: 'settings:changed', // 任意设置项变化
  uiToast: 'ui:toast',                 // 下层请求一条轻提示（{text}）
};
