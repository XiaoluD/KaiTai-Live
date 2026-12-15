'use strict';
/* ============================================================================
 * VideoGeometry · 视频几何单一发布模块（2026-12-15）
 * ============================================================================
 *
 * 这个模块只做一件事：把 #screen 的**内容区矩形**作为一份"几何契约"发布给原生。
 *
 * ## 契约（与原生 src-tauri/src/mpv/mod.rs::Geometry 一一对应）
 *   - 四边内缩 l/t/r/b（#screen 相对视口，CSS px，左上原点）
 *   - 视口尺寸 vw/vh（仅原生在宿主还没进视图树时兜底用）
 *   - epoch：契约版本号，布局形状每变一次 +1
 *
 * ## 三条铁律（改界面不会有隐藏影响的关键）
 *   1. **单一触发**：只有一个 ResizeObserver(#screen) + 布局类变化入口。
 *      不再监听 window resize / scroll，也没有 setInterval 轮询 —— 那些是
 *      "窗口在缩放"的信号，而窗口缩放归原生 Resized 自己跟手（零跨桥）。
 *   2. **单一出口**：所有发布都走 publish()，它负责量一次、去重、带 epoch。
 *   3. **布局无关**：本模块不认识"窗口 resize"这回事，只看 #screen。
 *      开发者改侧栏宽度 / 加按钮 / 切影院 / 切全屏 —— 只要 #screen 语义还是
 *      "视频该填满的那块内容区"，契约自动更新，不需要碰这里，也不会漏同步。
 *
 * ## 谁调用（调用点都在 10-mpv-pip.js，那里保留薄封装名以兼容旧链路）
 *   - start()：mpvPlay 起播后；内部立刻 publish(true) 发第一份契约
 *   - stop()：mpvStop / fail / ended（断开观察器并清去重缓存）
 *   - suspend()：进入画中画（画面在悬浮窗，主窗口不再驱动，观察器保留）
 *   - resume()：画中画返回；确保观察器在，并且只强发一次契约
 *   - forcePublish()： PiP 归位等需要跳过去重、立刻落地一次的场景
 *
 * 与旧实现的关系：10-mpv-pip.js 的 syncMpvRect / startMpvRectWatch /
 * stopMpvRectWatch 保留为薄封装（那里有 PiP 链路的调用点），内部委托给本模块。
 * ============================================================================ */

const VideoGeometry = (function () {
  let observer = null;
  let raf = 0;
  let enabled = false;
  let epoch = 0;
  let lastKey = '';        // 去重：只有内缩量真的变了才跨桥
  let lastPublished = null;

  /* 量一次 #screen → 发布一份契约。
   * requestAnimationFrame 合帧：ResizeObserver 一帧可能来好几条，合并成一次
   * getBoundingClientRect（强制布局，频道列表六百多项时是实打实的毫秒）。 */
  function measure() {
    if (!enabled) return null;
    const el = document.getElementById('screen');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    if (r.width < 8 || r.height < 8 || vw <= 0 || vh <= 0) return null;
    return {
      l: Math.round(r.left),
      t: Math.round(r.top),
      r: Math.round(vw - r.right),
      b: Math.round(vh - r.bottom),
      vw: vw,
      vh: vh
    };
  }

  /* 唯一的跨桥出口。force=true 时跳过去重（PiP 归位要强发）。 */
  function publish(force) {
    if (!enabled) return;
    const g = measure();
    if (!g) return;
    const key = g.l + ',' + g.t + ',' + g.r + ',' + g.b;
    if (!force && key === lastKey) return;   // 内缩量没变：纯窗口缩放，不打扰原生
    lastKey = key;
    lastPublished = g;
    epoch += 1;
    // op=geometry：原生 bridge.rs 的新契约入口（带 epoch，能丢弃迟到消息）。
    // 老版本原生只认 op=rect——它读不到 epoch 会走兼容路径，行为等价。
    if (typeof nativeBridge !== 'undefined' && nativeBridge) {
      nativeBridge.postMessage({
        action: 'mpv',
        op: 'geometry',
        l: g.l, t: g.t, r: g.r, b: g.b,
        vw: g.vw, vh: g.vh,
        epoch: epoch
      }).catch(function () {});
    }
  }

  function soon() {
    if (raf) return;
    raf = requestAnimationFrame(function () {
      raf = 0;
      publish(false);
    });
  }

  /* silent=true 供 resume() 用：先确保观察器在，再由 resume 统一强发一次，
   * 避免「新建观察器发一次 + 归位又发一次」产生两个连续 epoch。 */
  function startObserver(silent) {
    enabled = true;
    if (observer) return false;
    const el = document.getElementById('screen');
    if (!el) return false;
    observer = new ResizeObserver(soon);
    observer.observe(el);
    if (!silent) publish(true);   // 起播立刻发一份，不等 ResizeObserver 第一帧
    return true;
  }

  return {
    start: function () { startObserver(false); },
    stop: function () {
      enabled = false;
      if (observer) { try { observer.disconnect(); } catch (e) {} observer = null; }
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      lastKey = '';
      lastPublished = null;
    },
    /* 画中画归位：视图从悬浮窗搬回 #screen，必须强发一次（跳过去重）。 */
    forcePublish: function () { publish(true); },
    /* 画中画期间：暂停发布，但保留观察器，返回时不用重新绑 #screen。 */
    suspend: function () {
      enabled = false;
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
    },
    /* 画中画返回：恢复观察器 + 恰好发一份契约。 */
    resume: function () {
      startObserver(true);
      publish(true);
    },
    epoch: function () { return epoch; },
    last: function () { return lastPublished; }
  };
})();
