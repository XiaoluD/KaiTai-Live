//! 窗口 live resize 期间的「呈现同步」（2026-12-15，第二轮）
//!
//! ## 治什么
//!
//! 用户两轮报障：
//!   1. 「缩放的时候，下面的黑框会先于界面变大，界面收放很死板、不够丝滑」
//!   2. 「原生模式，放大缩小，还是应用口和视频窗口动作不同步。**视频窗口变化快于应用窗口**」
//!
//! 根因是 **stock WebKit 的固有提交延迟**（WebKit Bug 323132 / PR 72971，wry/Tauri 可复现）：
//! macOS 上拖窗口边框时，AppKit 同步改窗口与 WKWebView 的 bounds（原生视频视图也在同一轮
//! 里跟到新尺寸、画面管线 60fps 连续出帧），但 WebContent 进程是**异步**布局并提交远程
//! 图层树的。两次提交之间，UI 进程里已经提交的页面图层树（`frame clipping`）还停在旧尺寸
//! （实测拖动中落后 2~30pt，快拖时更多）。于是：
//!
//! ```text
//! 窗口 1000×700 ── AppKit（同帧） ──────────────→ WKWebView.bounds 立刻是新的
//! 原生视频/底板 ── 同一轮 Resized 回调 ─────────→ 立刻按 1000×700 摆好
//! WebContent 布局+提交 ── 异步，晚 1~N 帧 ──────→ frame clipping.bounds 还是 700×500
//! 结果：视频跟得飞快（60fps、清晰），网页 chrome 慢一拍（且新露出的边露出底板/黑框）
//! ```
//!
//! ## 怎么做：让两边落在**同一个已提交坐标系**里
//!
//! 单靠「把旧页面等比拉满窗口」不够 —— 页面拉大了，原生视频还是按实时尺寸摆的，两者的
//! 内缩量对不上（拉大的侧栏 = 296×sx，视频左边界 = 固定 296）：网页提交一到就跳，
//! 拖动期间两者各走各的。这一轮把原生也纳进同一份「已提交页面」坐标系：
//!
//! ```text
//! 每次 Resized（主线程、同一轮 runloop）
//!   V = WKWebView.layer.bounds（窗口新尺寸）   C = frame clipping.bounds（已提交页面尺寸）
//!   ① 网页层：clip.transform = scale(V/C)（左上为锚点）——旧页面被等比拉到新窗口
//!   ② 原生：把 C 写进 PRESENTATION；mpv 的几何落地按 (l,t,r,b)×(V/C) 换算内缩量
//!      （见 view.rs::apply_geometry 的 presentation 参数）→ 视频落在被拉伸的透明洞里
//! 观察线程（8ms）回到主线程复查
//!   WebContent 新提交到达（C 变了）→ ①② 一起按新 C 重算（网页跳成新布局、视频同帧跟上）
//!   C == V（对齐）→ transform 复位 identity、PRESENTATION 清空，两边一起回到实时几何
//!   拖太久迟迟不追上（600ms 兜底）→ 同样复位，绝不让界面长期停在拉伸态
//! ```
//!
//! 这样任何一帧里，屏幕上看到的都是「同一份已提交页面」：chrome 与视频之间不会再有相对
//! 位移；提交一到，两边同时跳成新布局。视频内容本身不受拉伸影响（mpv 只改视图 frame，
//! layer.contents 用 resizeAspect 等比适配，比例变化只在拖动瞬间、幅度 = 提交延迟那一两帧）。
//!
//! ## 为什么不是「只补网页层」，也不是「原生慢一帧 + overscan」
//!
//!   · 只补网页层（上一轮）：黑缝没了，但视频依然是实时几何，和内缩量被等比拉大的拉伸
//!     页面错位 —— 用户看到的就是「视频快、界面慢」。
//!   · 原生慢一帧 + overscan（更早的试制）：原生被拖慢之后，黑缝换成网页层在等；且 overscan
//!     只在右/上两边补，缩小时另外两条边照样露底。两条路都只在「自己那一侧」使劲，
//!     没有统一坐标系，所以永远差一拍。
//!   · 这一轮的坐标系 = **WebContent 已提交的那一版布局**（C）：网页几何、原生几何都从它
//!     派生，提交一变两边同帧重算。overscan 由此退出历史舞台（`presentation` 下带 1.5pt
//!     亚像素余量，见 view.rs）。
//!
//! ## 边界与兜底
//!
//!   · 只在窗口 Resized 的**同一个主线程回调**里设 transform：和 AppKit 改窗口同帧，
//!     不会慢一拍；整段包在 `CATransaction`（disableActions）里，不加隐式动画。
//!   · 图层按**名字**在 `WKWebView.layer` 子树里现找（每次重找，不缓存指针 ——
//!     导航/刷新会重建图层树）；找不到就安静退出 = 回到未打补丁的行为，不会崩。
//!   · 只碰 `main` 窗口；PiP 没有 #screen 内缩模型，不掺和。
//!   · 急停开关：`/tmp/kt-no-web-stretch` 文件存在（或环境变量 `KT_NO_WEB_STRETCH=1`）
//!     时整个模块空转（PRESENTATION 恒为 None），一键回到未打补丁的行为。
//!   · 诊断开关：`/tmp/kt-resize-diag` 存在时每 150ms 记一条 `[resize-diag]`，
//!     每 500ms 把图层树 dump 到 `/tmp/kt-layers.txt`。
//!
//! 实测运行时图层树（真实 wry 透明 webview，2026-12-15 dump）：只有 `frame clipping`
//! 这一层承载页面；上下游文档里提过的 `overhang areas` 在透明 `drawsBackground=false`
//! 的 wry webview 里**不存在**（那是独立非透明 WKWebView 才有的兄弟层），所以代码里
//! 对它做了「有就一起设、没有就跳过」的兼容，不依赖它。

use std::ffi::c_void;
use std::sync::Mutex;
use std::time::Duration;

use tauri::AppHandle;

use crate::mpv::view::sys;

/// 主框架裁剪层：页面内容（含 #screen 透明洞）全部在它下面。
/// 名字来自 WebKit 远程图层树（`RemoteLayerTreeHost` 里 MainFrame clip layer 的 debug 名）。
const LAYER_CLIP: &str = "frame clipping";
/// 页面底色层（老版 WebKit / 非透明 webview 才有的兄弟层；真实 wry 下找不到，兼容用）。
const LAYER_OVERHANG: &str = "overhang areas";

/// 尺寸差小于它就算「已对齐」（AppKit/CSS px 可能有 0.x 的舍入）。
const EPS: f64 = 0.5;
/// 观察线程的复查间隔。8ms 比一帧（16.6ms）密一倍：提交一到就能及时跟上，
/// 拉伸/错位态持续的时间越短。每次复查只是一次主线程上的几次消息调用。
const TICK_MS: u64 = 8;
/// 兜底超时：最后一次 Resized 之后这么久还没等到提交，就强行复位。
/// 正常路径远比这个短（提交在拖动的下一两帧就到）；这个数只在 WebKit 卡死时兜底。
const IDLE_FORCE_CLEAR_MS: f64 = 600.0;

/// 当前正在起作用的「已提交页面尺寸」C（被拉伸页面自己的坐标系，单位点）。
/// `(0, 0)` = 没有拉伸（页面层已与窗口同尺寸），原生按实时内缩量落地。
///
/// 单独一把锁（不放进 `ST`）：`mpv::apply_geometry_with` 在主线程读它时，
/// `ST` 可能正被 `on_window_resized` / `tick_main` 持有 —— 两把锁分开就不会互相等。
static PRESENTATION: Mutex<(f64, f64)> = Mutex::new((0.0, 0.0));

/// 给原生几何（`mpv/mod.rs` + `view.rs::apply_geometry`）问：「现在要不要按已提交页面换算？」
pub fn presentation_size() -> Option<(f64, f64)> {
    let p = *PRESENTATION.lock().unwrap();
    if p.0 > 0.0 && p.1 > 0.0 {
        Some(p)
    } else {
        None
    }
}

/// 写入当前已提交页面尺寸；返回是否真的变了（变了才需要叫原生重算几何）。
fn set_presentation(c: (f64, f64)) -> bool {
    let mut p = PRESENTATION.lock().unwrap();
    let changed = (p.0 - c.0).abs() > 0.01 || (p.1 - c.1).abs() > 0.01;
    if changed {
        *p = c;
    }
    changed
}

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
    /// 上一次「开/关」日志的时刻。拖一次边框会来回开关十几次，全记下来只是把日志刷满
    /// —— 400ms 之内只留一条。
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

static LAST_DIAG_MS: Mutex<f64> = Mutex::new(0.0);
static LAST_TREE_MS: Mutex<f64> = Mutex::new(0.0);
fn diag_enabled() -> bool {
    std::path::Path::new("/tmp/kt-resize-diag").exists()
}

unsafe fn dump_tree(layer: *mut c_void, depth: usize, max: usize, out: &mut String) {
    if layer.is_null() || depth > max {
        return;
    }
    let name = sys::msg_str_get(layer, "name");
    let b = sys::msg_rect_get(layer, "bounds");
    let subs = sys::msg_0(layer, "sublayers");
    let n = if subs.is_null() { 0 } else { sys::msg_usize(subs, "count") };
    out.push_str(&format!(
        "{}{} {}x{} sub={}\n",
        "  ".repeat(depth),
        if name.is_empty() { "-" } else { name.as_str() },
        b.size.width.round() as i64,
        b.size.height.round() as i64,
        n
    ));
    if depth < max && n > 0 {
        for i in 0..n.min(24) {
            let child = sys::msg_usize_obj(subs, "objectAtIndex:", i);
            dump_tree(child, depth + 1, max, out);
        }
    }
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
/// 生效；也不会触发 CALayer 默认的 0.25s 隐式动画（那会让补偿本身变成拖影）。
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
    // 比例闸：正常拖动只在 1 附近小幅波动（实测落后 2~30pt）。超出这个范围说明
    // 拿到的不是「同一页面的旧提交」（比如页面刚切走、图层还没第一次提交、
    // 进出全屏的过渡瞬间 C 还是 0/1 的占位尺寸）—— 宁可这帧不补，也不能把
    // 1×1 的内容放大 1000 倍糊满屏。
    if !sx.is_finite() || !sy.is_finite() || !(0.2..=5.0).contains(&sx) || !(0.2..=5.0).contains(&sy) {
        return None;
    }
    Some(sys::CATransform3D::scale(sx, sy))
}

/// 窗口尺寸变了（主线程、每次 `WindowEvent::Resized` 调用；**早于** mpv 的几何落地调用，
/// 见 main.rs —— mpv 要读这里写下的 `PRESENTATION`）。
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
            if diag_enabled() {
                crate::bridge::append_line(app, "[resize-diag] wv_layer=null");
            }
            return;
        }
        let clip = find_layer(wv_layer, LAYER_CLIP);
        let over = find_layer(wv_layer, LAYER_OVERHANG);
        let view = layer_size(wv_layer);
        if diag_enabled() {
            let mut lt = LAST_TREE_MS.lock().unwrap();
            if now_ms() - *lt > 500.0 {
                *lt = now_ms();
                drop(lt);
                let mut out = String::new();
                dump_tree(wv_layer, 0, 7, &mut out);
                let _ = std::fs::write("/tmp/kt-layers.txt", out);
            }
            let mut ld = LAST_DIAG_MS.lock().unwrap();
            if now_ms() - *ld > 150.0 {
                *ld = now_ms();
                drop(ld);
                let cs = if clip.is_null() {
                    "null".to_string()
                } else {
                    let c = layer_size(clip);
                    format!("{}x{}", c.0.round() as i64, c.1.round() as i64)
                };
                let os = if over.is_null() {
                    "null".to_string()
                } else {
                    let o = layer_size(over);
                    format!("{}x{}", o.0.round() as i64, o.1.round() as i64)
                };
                crate::bridge::append_line(
                    app,
                    &format!(
                        "[resize-diag] view={}x{} clip={} over={}",
                        view.0.round() as i64,
                        view.1.round() as i64,
                        cs,
                        os
                    ),
                );
            }
        }
        if clip.is_null() {
            return;
        }

        let mut st = ST.lock().unwrap();
        st.wv_layer = wv_layer as usize;
        st.last_resize_ms = now_ms();

        match desired_transform(clip, view) {
            Some(t) => {
                let c = layer_size(clip);
                set_scale(clip, over, t);
                // 原生也切到这一份「已提交页面」坐标系（main.rs 紧接着就会调
                // player.on_window_resized，那边读到的就是刚写进去的 C）。
                set_presentation(c);
                if !st.active {
                    st.active = true;
                    if now_ms() - st.last_log_ms > 400.0 {
                        st.last_log_ms = now_ms();
                        crate::bridge::append_line(
                            app,
                            &format!(
                                "[resize] 呈现同步 开（已提交 {}×{} → 窗口 {}×{}）",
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
                // 已提交尺寸就是窗口尺寸：两边都回到实时几何。
                set_presentation((0.0, 0.0));
                if st.active {
                    set_scale(clip, over, sys::CATransform3D::identity());
                    st.active = false;
                    if now_ms() - st.last_log_ms > 400.0 {
                        st.last_log_ms = now_ms();
                        crate::bridge::append_line(app, "[resize] 呈现同步 关（已对齐）");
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
        drop(st);
        if set_presentation((0.0, 0.0)) {
            crate::mpv::reapply_presentation(app);
        }
        return;
    }
    unsafe {
        let clip = find_layer(wv_layer, LAYER_CLIP);
        if clip.is_null() {
            // 图层树被重建/页面切走了：补偿已经无处可落，收摊。
            st.active = false;
            st.watcher_running = false;
            drop(st);
            if set_presentation((0.0, 0.0)) {
                crate::mpv::reapply_presentation(app);
            }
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
                drop(st);
                set_presentation((0.0, 0.0));
                crate::bridge::append_line(app, "[resize] 呈现同步 关（超时兜底）");
                crate::mpv::reapply_presentation(app);
                return;
            }
            let c = layer_size(clip);
            set_scale(clip, over, t);
            // 提交追上来了（或又换了一版）：C 变了 → 原生也得跟着这版 C 重新换算。
            let need_native = set_presentation(c);
            drop(st);
            if need_native {
                crate::mpv::reapply_presentation(app);
            }
        } else {
            set_scale(clip, over, sys::CATransform3D::identity());
            st.active = false;
            st.watcher_running = false;
            if now_ms() - st.last_log_ms > 400.0 {
                st.last_log_ms = now_ms();
                crate::bridge::append_line(app, "[resize] 呈现同步 关（已对齐）");
            }
            drop(st);
            set_presentation((0.0, 0.0));
            crate::mpv::reapply_presentation(app);
            return;
        }
    }
}
