//! 窗口 live resize 期间的「网页层呈现补偿」（2026-12-15）
//!
//! ## 治什么
//!
//! 用户报：「缩放的时候，下面的黑框会先于界面变大，而且这个界面收放很死板、不够丝滑」。
//!
//! 根因不是我们的几何契约，而是 **stock WebKit 的已知缺陷**（WebKit Bug 323132 /
//! PR 72971，Tauri 可复现）：macOS 上拖窗口边框时，AppKit 同步改窗口与 WKWebView 的
//! bounds，但 WebContent 进程是**异步**布局并提交远程图层树的。两次提交之间，UI 进程
//! 里已经提交的那棵页面图层树（`frame clipping`）还停在旧尺寸：
//!
//! ```text
//! 窗口 1000×700 ── AppKit（同帧） ─────────────→ WKWebView.bounds 立刻是新的
//! WebContent 布局+提交 ── 异步，晚 1~N 帧 ─────→ frame clipping.bounds 还是 700×500
//! 结果：右边/下边多出来的那一圈没有任何网页像素 → 露出下面原生的视频/底板（黑框）
//! ```
//!
//! 也就是说用户看到的「黑框先长大、界面后跳过去」，是网页层**没盖住**新窗口区域，
//! 不是原生层抢跑。改原生（overscan、慢一帧、统一几何出口）解决不了这一圈。
//!
//! ## 怎么做
//!
//! 照上游 PR 72971 的思路，在 UI 进程里给已提交的页面图层加一层**纯呈现级**的缩放
//! 补偿（不动 WebKit、不改页面布局）：
//!
//! ```text
//! 每次窗口 Resized（主线程）
//!   V = WKWebView.layer.bounds（当前窗口尺寸，AppKit 已同步）
//!   C = frame clipping.bounds（已提交的页面尺寸，可能落后）
//!   C ≠ V → 在这两层上设 transform = scale(V/C)（左上角为锚点，anchorPoint 已是 0,0）
//!          旧内容被等比「拉」到新窗口大小，黑缝消失，界面跟着窗口走
//! 后台观察线程（8ms）每次回到主线程复查
//!   C 追上 V（新图层树提交到了）→ transform 复位为 identity
//!   拖太久迟迟不追上（600ms 兜底）→ 也复位，绝不让界面长期保持拉伸态
//! ```
//!
//! 作用的两层（名字来自运行时图层树探测，见 `/tmp/wklayerdump.swift` 的结论）：
//!   · `frame clipping`  主框架裁剪层 —— 真正的页面内容都在它下面，缺了它新露出的边就是空的
//!   · `overhang areas`  页面底色层（同尺寸的兄弟层）—— 它不拉伸的话拉出来的内容下面仍是黑的
//!
//! ## 为什么不是「把原生的视频也拖慢」
//!
//! 试过（慢一帧 + overscan，见 `mpv/mod.rs`）：原生慢下来以后，黑缝换成网页层在等，
//! 但网页层本身没有盖住新区域 —— 观感只是「黑框从先变大变成后变大」，界面依然是跳的。
//! 真正缺的那一块在网页侧，只能从网页侧补。原生几何那套（`apply_geometry` +
//! overscan）保持原样不动：它管的是「视频和 #screen 对齐」，与本模块正交。
//!
//! ## 边界与兜底
//!
//!   · 只在窗口 Resized 的**同一个主线程回调**里设 transform：和 AppKit 改窗口同帧，
//!     不会慢一拍；整段包在 `CATransaction`（disableActions）里，不加隐式动画。
//!   · 图层按**名字**在 `WKWebView.layer` 子树里现找（每次重找，不缓存指针 ——
//!     导航/刷新会重建图层树）；找不到就安静退出 = 回到补丁前的行为，不会崩。
//!   · 只碰 `main` 窗口；PiP 没有 #screen 内缩模型，不掺和。
//!   · 急停开关：`/tmp/kt-no-web-stretch` 文件存在（或环境变量 `KT_NO_WEB_STRETCH=1`）
//!     时整个模块空转，一键回到未打补丁的行为。
//!   · transform 复位有两条路：提交追上（正常，通常几十毫秒内）或 600ms 兜底超时。

use std::ffi::c_void;
use std::sync::Mutex;
use std::time::Duration;

use tauri::AppHandle;

use crate::mpv::view::sys;

/// 主框架裁剪层：页面内容（含 #screen 透明洞）全部在它下面。
/// 名字来自 WebKit 远程图层树（`RemoteLayerTreeHost` 里 MainFrame clip layer 的 debug 名）。
const LAYER_CLIP: &str = "frame clipping";
/// 页面底色层（overhang，body 背景铺满视口的那一层）。
const LAYER_OVERHANG: &str = "overhang areas";

/// 尺寸差小于它就算「已对齐」（AppKit/CSS px 可能有 0.x 的舍入）。
const EPS: f64 = 0.5;
/// 观察线程的复查间隔。8ms 比一帧（16.6ms）密一倍：提交一到就能及时复位，
/// 复位越早，用户看到「拉伸态」的时间越短。每次复查只是一次主线程上的几次消息调用。
const TICK_MS: u64 = 8;
/// 兜底超时：最后一次 Resized 之后这么久还没等到提交，就强行复位。
/// 正常路径远比这个短（提交在拖动的下一两帧就到了）；这个数只在 WebKit 卡死时兜底。
const IDLE_FORCE_CLEAR_MS: f64 = 600.0;

/// 模块状态。只在主线程读写（`on_window_resized` 与观察线程投递回来的 `tick_main`），
/// 锁只是为了让观察线程能看到 `watcher_running` 这个生命周期标志。
struct State {
    /// 当前是否已经给页面层设了缩放补偿。
    active: bool,
    /// 观察线程是否在跑（同一时刻只允许一个）。
    watcher_running: bool,
    /// 最后一次窗口 Resized 的时刻（`bridge::now_ms`，毫秒）。
    last_resize_ms: f64,
    /// `WKWebView.layer`（不缓存深层的 clip 层 —— 它可能被重建；这个根层不会）。
    wv_layer: usize,
    /// 上一次「开/关」日志的时刻。拖一次边框会来回开关十几次（每次提交追上再落后
    /// 就是一轮），全记下来只是把日志刷满 —— 400ms 之内只留一条。
    last_log_ms: f64,
}

static ST: Mutex<State> = Mutex::new(State {
    active: false,
    watcher_running: false,
    last_resize_ms: 0.0,
    wv_layer: 0,
    last_log_ms: 0.0,
});

fn now_ms() -> f64 {
    crate::bridge::now_ms()
}

/// 急停开关（见模块头注释）。
fn disabled() -> bool {
    if std::env::var("KT_NO_WEB_STRETCH").map(|v| v == "1" || v == "true").unwrap_or(false) {
        return true;
    }
    std::path::Path::new("/tmp/kt-no-web-stretch").exists()
}

/// 窗口的 WKWebView 视图的 layer（`NSViewBackingLayer`，bounds 与视图同步）。
///
/// 取法与会话里其它地方一致：`contentView.subviews.lastObject` 是 wry 的 webview，
/// 见 `mpv::view::MpvView::split_host_and_webview`。
unsafe fn webview_layer(ns_window: *mut c_void) -> *mut c_void {
    if ns_window.is_null() {
        return std::ptr::null_mut();
    }
    let (_host, webview) = crate::mpv::view::MpvView::split_host_and_webview(ns_window);
    if webview.is_null() {
        return std::ptr::null_mut();
    }
    sys::msg_0(webview, "layer")
}

/// 在图层子树里按 `name` 找第一层（深度上限 8 —— 我们的页面结构实测 6 层以内）。
unsafe fn find_layer(root: *mut c_void, name: &str) -> *mut c_void {
    fn rec(layer: *mut c_void, name: &str, depth: usize) -> *mut c_void {
        if layer.is_null() || depth > 8 {
            return std::ptr::null_mut();
        }
        unsafe {
            if sys::msg_str_get(layer, "name") == name {
                return layer;
            }
            let subs = sys::msg_0(layer, "sublayers");
            if subs.is_null() {
                return std::ptr::null_mut();
            }
            let n = sys::msg_usize(subs, "count");
            for i in 0..n.min(64) {
                let child = sys::msg_usize_obj(subs, "objectAtIndex:", i);
                let hit = rec(child, name, depth + 1);
                if !hit.is_null() {
                    return hit;
                }
            }
        }
        std::ptr::null_mut()
    }
    rec(root, name, 0)
}

/// `CALayer.bounds.size`（点，float — 这里取 double 精度，CALayer 内部是 CGFloat）。
unsafe fn layer_size(layer: *mut c_void) -> (f64, f64) {
    let r = sys::msg_rect_get(layer, "bounds");
    (r.size.width, r.size.height)
}

fn aligned(a: (f64, f64), b: (f64, f64)) -> bool {
    (a.0 - b.0).abs() <= EPS && (a.1 - b.1).abs() <= EPS
}

/// 把两层一起设成 `scale(view / committed)`（或在 `identity=true` 时复位为单位阵）。
///
/// 整段包在一个 `CATransaction` 里且关掉隐式动作：两层的 transform 在同一次提交里
/// 生效，不会出现「底色缩放了、内容还没缩放」的一帧；也不会触发 CALayer 默认的
/// 0.25s 隐式动画（那会让补偿本身变成拖影）。
unsafe fn set_scale(clip: *mut c_void, over: *mut c_void, t: sys::CATransform3D) {
    let ct = sys::class("CATransaction");
    let has_ct = !ct.is_null();
    if has_ct {
        sys::msg_void(ct, "begin");
        sys::msg_void_bool(ct, "setDisableActions:", true);
    }
    sys::msg_transform(clip, "setTransform:", t);
    if !over.is_null() {
        sys::msg_transform(over, "setTransform:", t);
    }
    if has_ct {
        sys::msg_void(ct, "commit");
    }
}

/// 取当前补偿所需的变换；尺寸已对齐时返回 None（该复位了）。
unsafe fn desired_transform(clip: *mut c_void, view: (f64, f64)) -> Option<sys::CATransform3D> {
    let c = layer_size(clip);
    if view.0 <= 0.0 || view.1 <= 0.0 || c.0 <= 0.0 || c.1 <= 0.0 {
        return None;
    }
    if aligned(c, view) {
        return None;
    }
    let sx = view.0 / c.0;
    let sy = view.1 / c.1;
    // 比例闸：正常拖动只在 1 附近小幅波动（实测落后 4~30pt）。超出这个范围说明
    // 拿到的不是「同一页面的旧提交」（比如页面刚切走、图层还没第一次提交、
    // 进出全屏的过渡瞬间 C 还是 0/1 的占位尺寸）—— 宁可这帧不补，也不能把
    // 1×1 的内容放大 1000 倍糊满屏。
    if !sx.is_finite() || !sy.is_finite() || !(0.2..=5.0).contains(&sx) || !(0.2..=5.0).contains(&sy) {
        return None;
    }
    Some(sys::CATransform3D::scale(sx, sy))
}

/// 窗口尺寸变了（主线程、每次 `WindowEvent::Resized` 调用）。
///
/// 注意这里**不是**「排队等下一帧」：拖边框时 AppKit 已经同步把窗口和 WKWebView 改了，
/// 这个回调在同一轮 runloop 里，此时就地改 transform 才能跟窗口同帧上屏。
pub fn on_window_resized(app: &AppHandle, ns_window: *mut c_void) {
    if disabled() {
        return;
    }
    unsafe {
        let wv_layer = webview_layer(ns_window);
        if wv_layer.is_null() {
            return;
        }
        let clip = find_layer(wv_layer, LAYER_CLIP);
        if clip.is_null() {
            return;
        }
        let over = find_layer(wv_layer, LAYER_OVERHANG);
        let view = layer_size(wv_layer);

        let mut st = ST.lock().unwrap();
        st.wv_layer = wv_layer as usize;
        st.last_resize_ms = now_ms();

        match desired_transform(clip, view) {
            Some(t) => {
                set_scale(clip, over, t);
                if !st.active {
                    st.active = true;
                    if now_ms() - st.last_log_ms > 400.0 {
                        st.last_log_ms = now_ms();
                        let c = layer_size(clip);
                        crate::bridge::append_line(
                            app,
                            &format!(
                                "[resize] 网页层拉伸补偿 开（已提交 {}×{} → 窗口 {}×{}）",
                                c.0.round() as i64, c.1.round() as i64,
                                view.0.round() as i64, view.1.round() as i64
                            ),
                        );
                    }
                }
                if !st.watcher_running {
                    st.watcher_running = true;
                    let app2 = app.clone();
                    drop(st);
                    spawn_watcher(app2);
                }
            }
            None => {
                // 已提交尺寸就是窗口尺寸：没什么要补的（正常静止态 / 提交已追上）。
                if st.active {
                    set_scale(clip, over, sys::CATransform3D::identity());
                    st.active = false;
                    if now_ms() - st.last_log_ms > 400.0 {
                        st.last_log_ms = now_ms();
                        crate::bridge::append_line(app, "[resize] 网页层拉伸补偿 关（已对齐）");
                    }
                }
            }
        }
    }
}

/// 观察线程：每 `TICK_MS` 请主线程复查一次，直到补偿被复位。
/// 线程只负责「叫醒」；所有 ObjC 调用都在主线程的 `tick_main` 里做。
fn spawn_watcher(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(TICK_MS));
        let still = { ST.lock().unwrap().watcher_running };
        if !still {
            break;
        }
        let a = app.clone();
        let _ = a.clone().run_on_main_thread(move || tick_main(&a));
    });
}

/// 主线程复查（由观察线程投递）。
fn tick_main(app: &AppHandle) {
    let mut st = ST.lock().unwrap();
    if !st.active {
        st.watcher_running = false;
        return;
    }
    let wv_layer = st.wv_layer as *mut c_void;
    if wv_layer.is_null() {
        st.active = false;
        st.watcher_running = false;
        return;
    }
    unsafe {
        let clip = find_layer(wv_layer, LAYER_CLIP);
        if clip.is_null() {
            // 图层树被重建/页面切走了：补偿已经无处可落，收摊。
            st.active = false;
            st.watcher_running = false;
            return;
        }
        let over = find_layer(wv_layer, LAYER_OVERHANG);
        let view = layer_size(wv_layer);

        if let Some(t) = desired_transform(clip, view) {
            // 还在拖（或提交还是旧的）：按最新尺寸持续重算比例。
            let idle = now_ms() - st.last_resize_ms > IDLE_FORCE_CLEAR_MS;
            if idle {
                set_scale(clip, over, sys::CATransform3D::identity());
                st.active = false;
                st.watcher_running = false;
                crate::bridge::append_line(app, "[resize] 网页层拉伸补偿 关（超时兜底）");
            } else {
                set_scale(clip, over, t);
            }
        } else {
            set_scale(clip, over, sys::CATransform3D::identity());
            st.active = false;
            st.watcher_running = false;
            if now_ms() - st.last_log_ms > 400.0 {
                st.last_log_ms = now_ms();
                crate::bridge::append_line(app, "[resize] 网页层拉伸补偿 关（已对齐）");
            }
        }
    }
}
