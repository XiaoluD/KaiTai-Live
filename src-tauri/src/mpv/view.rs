//! mpv 画面视图：一块挂进 NSWindow 视图树的裸 NSView，画面通过 `layer.contents` 呈现。
//!
//! 为什么是「layer.contents」而不是「NSOpenGLView 直接显示」：WKWebView 是
//! layer-backed 的，把 NSOpenGLView 叠在上面会黑屏（Swift 版 2026-12-02 实测）。
//! 现在的链路是：mpv 渲到内存 → 包成 CGImage → 塞进 CALayer.contents。
//! 视图层级因此完全不动，网页层的透明区只要不画东西就能透出画面。
//!
//! 这里不用 objc2 / cocoa crate，直接声明 `objc_msgSend`：
//! count 只有十来个 selector，手写比适配三个 crate 版本还稳。代价是全部 unsafe。

#![allow(clippy::too_many_arguments)]

use std::ffi::{c_char, c_int, c_void, CString};

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct CGPoint {
    pub x: f64,
    pub y: f64,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct CGSize {
    pub width: f64,
    pub height: f64,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct CGRect {
    pub origin: CGPoint,
    pub size: CGSize,
}

impl CGRect {
    pub fn new(x: f64, y: f64, w: f64, h: f64) -> Self {
        CGRect { origin: CGPoint { x, y }, size: CGSize { width: w, height: h } }
    }
}

#[cfg(target_os = "macos")]
mod sys {
    use super::*;

    #[link(name = "objc")]
    extern "C" {
        pub fn objc_getClass(name: *const c_char) -> *mut c_void;
        pub fn sel_registerName(name: *const c_char) -> *mut c_void;
        pub fn objc_msgSend();
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        pub fn CGColorSpaceCreateDeviceRGB() -> *mut c_void;
        pub fn CGColorSpaceRelease(cs: *mut c_void);
        pub fn CGColorCreateGenericRGB(r: f64, g: f64, b: f64, a: f64) -> *mut c_void;
        pub fn CGColorRelease(c: *mut c_void);
        pub fn CGDataProviderCreateWithCFData(data: *mut c_void) -> *mut c_void;
        pub fn CGDataProviderRelease(p: *mut c_void);
        pub fn CGImageCreate(
            width: usize,
            height: usize,
            bits_per_component: usize,
            bits_per_pixel: usize,
            bytes_per_row: usize,
            space: *mut c_void,
            bitmap_info: u32,
            provider: *mut c_void,
            decode: *const f64,
            should_interpolate: bool,
            intent: c_int,
        ) -> *mut c_void;
        pub fn CGImageRelease(img: *mut c_void);
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        pub fn CFDataCreate(alloc: *const c_void, bytes: *const u8, length: isize) -> *mut c_void;
        pub fn CFRelease(cf: *mut c_void);
        pub fn CFURLCreateFromFileSystemRepresentation(
            alloc: *const c_void,
            path: *const u8,
            len: isize,
            is_dir: bool,
        ) -> *mut c_void;
        pub fn CFStringCreateWithCString(
            alloc: *const c_void,
            s: *const c_char,
            encoding: u32,
        ) -> *mut c_void;
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        pub fn CGBitmapContextCreate(
            data: *mut c_void,
            width: usize,
            height: usize,
            bits_per_component: usize,
            bytes_per_row: usize,
            space: *mut c_void,
            bitmap_info: u32,
        ) -> *mut c_void;
        pub fn CGBitmapContextCreateImage(ctx: *mut c_void) -> *mut c_void;
        pub fn CGContextRelease(ctx: *mut c_void);
        pub fn CGContextScaleCTM(ctx: *mut c_void, sx: f64, sy: f64);
    }

    #[link(name = "ImageIO", kind = "framework")]
    extern "C" {
        pub fn CGImageDestinationCreateWithURL(
            url: *mut c_void,
            ty: *mut c_void,
            count: usize,
            opts: *mut c_void,
        ) -> *mut c_void;
        pub fn CGImageDestinationAddImage(dst: *mut c_void, img: *mut c_void, props: *mut c_void);
        pub fn CGImageDestinationFinalize(dst: *mut c_void) -> bool;
    }

    /// `-[CALayer renderInContext:]`：把一整棵图层树（含各层的 `contents` 图像）
    /// 画进一个 CGContext。比 `cacheDisplayInRect:` 可靠 —— 后者只走 NSView 的
    /// drawRect 路径，layer.contents 里那帧视频不一定被画进去。
    pub unsafe fn layer_render_in_context(layer: *mut c_void, ctx: *mut c_void) {
        let f: extern "C" fn(*mut c_void, *mut c_void, *mut c_void) =
            std::mem::transmute(objc_msgSend as *const ());
        f(layer, sel("renderInContext:"), ctx);
    }

    pub unsafe fn msg_f64_get(obj: *mut c_void, s: &str) -> f64 {
        let f: extern "C" fn(*mut c_void, *mut c_void) -> f64 =
            std::mem::transmute(objc_msgSend as *const ());
        f(obj, sel(s))
    }

    /// 取 NSUInteger 型返回值（`-[NSArray count]`）
    pub unsafe fn msg_usize(obj: *mut c_void, s: &str) -> usize {
        let f: extern "C" fn(*mut c_void, *mut c_void) -> usize =
            std::mem::transmute(objc_msgSend as *const ());
        f(obj, sel(s))
    }

    /// `-objectAtIndex:`（参数是 NSUInteger）
    pub unsafe fn msg_usize_obj(obj: *mut c_void, s: &str, i: usize) -> *mut c_void {
        let f: extern "C" fn(*mut c_void, *mut c_void, usize) -> *mut c_void =
            std::mem::transmute(objc_msgSend as *const ());
        f(obj, sel(s), i)
    }

    /// 无参、返回 void 的消息（`+[CATransaction begin]` / `commit`）
    pub unsafe fn msg_void(obj: *mut c_void, s: &str) {
        let f: extern "C" fn(*mut c_void, *mut c_void) =
            std::mem::transmute(objc_msgSend as *const ());
        f(obj, sel(s))
    }

    /// 带一个 BOOL、返回 void 的消息（`+[CATransaction setDisableActions:]`）
    pub unsafe fn msg_void_bool(obj: *mut c_void, s: &str, v: bool) {
        let f: extern "C" fn(*mut c_void, *mut c_void, bool) =
            std::mem::transmute(objc_msgSend as *const ());
        f(obj, sel(s), v)
    }

    pub fn sel(name: &str) -> *mut c_void {
        let c = CString::new(name).unwrap();
        unsafe { sel_registerName(c.as_ptr()) }
    }

    pub fn class(name: &str) -> *mut c_void {
        let c = CString::new(name).unwrap();
        unsafe { objc_getClass(c.as_ptr()) }
    }

    // objc_msgSend 必须按真实签名 transmute 调用；x86_64 与 arm64 的
    // 调用约定都由 Rust 的 extern "C" 负责，objc_msgSend 本身在 Darwin 上
    // 就是 C 调用约定（没有 variadic ABI 差异来做 float 特例，这里也不传 float）。
    pub unsafe fn msg_0(obj: *mut c_void, s: &str) -> *mut c_void {
        let f: extern "C" fn(*mut c_void, *mut c_void) -> *mut c_void =
            std::mem::transmute(objc_msgSend as *const ());
        f(obj, sel(s))
    }

    pub unsafe fn msg_obj(obj: *mut c_void, s: &str, a: *mut c_void) -> *mut c_void {
        let f: extern "C" fn(*mut c_void, *mut c_void, *mut c_void) -> *mut c_void =
            std::mem::transmute(objc_msgSend as *const ());
        f(obj, sel(s), a)
    }


    pub unsafe fn msg_bool(obj: *mut c_void, s: &str, v: bool) {
        let f: extern "C" fn(*mut c_void, *mut c_void, bool) =
            std::mem::transmute(objc_msgSend as *const ());
        f(obj, sel(s), v)
    }

    pub unsafe fn msg_f64(obj: *mut c_void, s: &str, v: f64) {
        let f: extern "C" fn(*mut c_void, *mut c_void, f64) =
            std::mem::transmute(objc_msgSend as *const ());
        f(obj, sel(s), v)
    }

    pub unsafe fn msg_rect(obj: *mut c_void, s: &str, r: CGRect) {
        let f: extern "C" fn(*mut c_void, *mut c_void, CGRect) =
            std::mem::transmute(objc_msgSend as *const ());
        f(obj, sel(s), r)
    }

    /// 取 BOOL 型返回值（`-isHidden` / `-isFlipped` 这类）。
    ///
    /// 注意：ObjC 的 BOOL 是 signed char（1 字节），Rust 的 `bool` 也是 1 字节，
    /// 但**只有 0/1 两个值算合法**。AppKit 的 getter 只会返回 YES/NO，所以直接
    /// transmute 成 bool 是安全的；这也是 objc2 之外最常见的写法。
    pub unsafe fn msg_bool_get(obj: *mut c_void, s: &str) -> bool {
        let f: extern "C" fn(*mut c_void, *mut c_void) -> bool =
            std::mem::transmute(objc_msgSend as *const ());
        f(obj, sel(s))
    }

    /// 取 CGRect 型返回值（`-frame` / `-bounds`）。
    ///
    /// x86_64 的 ABI 与 arm64 不同：CGRect 是 32 字节，超过 16 字节的结构体返回值
    /// 在 x86_64 Darwin 上必须走 `objc_msgSend_stret`（隐式第一参数是指向返回区的
    /// 指针）。arm64 直接按值返回。写错这一处不会报错，只会读到垃圾坐标 —— 所以
    /// 按架构分开写，而不是赌本机是哪个。
    #[cfg(target_arch = "x86_64")]
    pub unsafe fn msg_rect_get(obj: *mut c_void, s: &str) -> CGRect {
        extern "C" {
            fn objc_msgSend_stret();
        }
        let mut r = CGRect::default();
        let f: extern "C" fn(*mut CGRect, *mut c_void, *mut c_void) =
            std::mem::transmute(objc_msgSend_stret as *const ());
        f(&mut r, obj, sel(s));
        r
    }

    #[cfg(not(target_arch = "x86_64"))]
    pub unsafe fn msg_rect_get(obj: *mut c_void, s: &str) -> CGRect {
        let f: extern "C" fn(*mut c_void, *mut c_void) -> CGRect =
            std::mem::transmute(objc_msgSend as *const ());
        f(obj, sel(s))
    }

    /// `-addSubview:positioned:relativeTo:`（NSWindowOrderingMode: Above=1 / Below=-1）
    pub unsafe fn msg_insert(obj: *mut c_void, s: &str, child: *mut c_void, mode: isize, rel: *mut c_void) {
        let f: extern "C" fn(*mut c_void, *mut c_void, *mut c_void, isize, *mut c_void) =
            std::mem::transmute(objc_msgSend as *const ());
        f(obj, sel(s), child, mode, rel)
    }

    pub unsafe fn nsstring(s: &str) -> *mut c_void {
        let c = CString::new(s).unwrap();
        // +[NSString stringWithUTF8String:]
        let cls = class("NSString");
        let f: extern "C" fn(*mut c_void, *mut c_void, *const c_char) -> *mut c_void =
            std::mem::transmute(objc_msgSend as *const ());
        f(cls, sel("stringWithUTF8String:"), c.as_ptr())
    }

    /// 取 NSString 型属性并转成 Rust String（`-[NSMenuItem title]` 这类）。
    pub unsafe fn msg_str_get(obj: *mut c_void, s: &str) -> String {
        let ns = msg_0(obj, s);
        if ns.is_null() {
            return String::new();
        }
        let p = msg_0(ns, "UTF8String") as *const c_char;
        if p.is_null() {
            return String::new();
        }
        std::ffi::CStr::from_ptr(p).to_string_lossy().into_owned()
    }
}

/// 窗口是否落在某块屏幕的可见区里；不在就挪回主屏中间。
///
/// 为什么需要：Tauri 2 不像 Swift 版那样 `setFrameUsingName` + 自己校验，
/// 多显示器拔插之后窗口可能整块跑到已消失的坐标上（本机实测过
/// `(-1920, -155)` 这种一半在屏幕外的位置）。用户看到的直接后果是
/// **「应用起来了、有声音、窗口找不到」**，而它跟播放内核一点关系都没有。
///
/// 判据用「窗口中心点是否落在某块屏的 visibleFrame 内」，比算交集简单，
/// 也不会因为 dock/菜单栏遮挡而误判。必须在主线程调用。
#[cfg(target_os = "macos")]
pub fn ensure_window_visible(ns_window: *mut c_void) -> String {
    use sys::*;
    if ns_window.is_null() {
        return "窗口为空".into();
    }
    unsafe {
        let f = msg_rect_get(ns_window, "frame");
        let cx = f.origin.x + f.size.width / 2.0;
        let cy = f.origin.y + f.size.height / 2.0;
        let screens = msg_0(class("NSScreen"), "screens");
        if screens.is_null() {
            return "取不到屏幕列表".into();
        }
        let n = msg_usize(screens, "count");
        let mut inside = false;
        for i in 0..n {
            let s = msg_usize_obj(screens, "objectAtIndex:", i);
            if s.is_null() {
                continue;
            }
            let v = msg_rect_get(s, "visibleFrame");
            if cx >= v.origin.x && cx <= v.origin.x + v.size.width
                && cy >= v.origin.y && cy <= v.origin.y + v.size.height
            {
                inside = true;
                break;
            }
        }
        if inside {
            return format!("窗口中心 ({cx:.0},{cy:.0}) 在可见区内");
        }
        // 不在任何屏内：挂到主屏正中。`-center` 是 AppKit 的标准做法，
        // 它自己处理标题栏高度与 visibleFrame 的差别。
        msg_0(ns_window, "center");
        let nf = msg_rect_get(ns_window, "frame");
        format!(
            "窗口原本在 ({:.0},{:.0})，不在任何屏幕可见区内 → 已居中到 ({:.0},{:.0})",
            f.origin.x, f.origin.y, nf.origin.x, nf.origin.y
        )
    }
}

#[cfg(not(target_os = "macos"))]
pub fn ensure_window_visible(_ns_window: *mut c_void) -> String {
    "非 macOS 平台".into()
}

/// 把窗口 contentView 的子树打成一行：`类名[tag] frame`，最多三层。
///
/// 为什么需要它（2026-12-14）：`set_effects` 的返回值**证明不了任何事** —
/// Tauri 内部对 `apply_vibrancy` 的返回值直接丢弃（`macos.rs` 末尾是
/// `apply_vibrancy(...);`），失败只走 `log::error!`，而本程序没装 logger，
/// 于是"材质没上"和"材质上了但被挡住"在日志里一模一样，界面上也一模一样
/// （都是看不到毛玻璃）。唯一可信的判据是：窗口视图树里到底有没有那个 view。
///
/// 认两个类名：`NSGlassEffectView`（macOS 26+ 液态玻璃）与
/// `NSVisualEffectView`（旧系统回退）。两者都没有 = 真没上。
#[cfg(target_os = "macos")]
pub fn describe_view_tree(ns_window: *mut c_void) -> String {
    use sys::*;
    if ns_window.is_null() {
        return "窗口为空".into();
    }
    extern "C" {
        fn object_getClassName(obj: *mut c_void) -> *const c_char;
    }
    unsafe fn name_of(obj: *mut c_void) -> String {
        let p = object_getClassName(obj);
        if p.is_null() {
            return "?".into();
        }
        std::ffi::CStr::from_ptr(p).to_string_lossy().into_owned()
    }
    unsafe fn walk(view: *mut c_void, depth: usize, out: &mut Vec<String>) {
        if depth > 2 {
            return;
        }
        let subs = msg_0(view, "subviews");
        if subs.is_null() {
            return;
        }
        let n = msg_usize(subs, "count");
        for i in 0..n {
            let v = msg_usize_obj(subs, "objectAtIndex:", i);
            if v.is_null() {
                continue;
            }
            let r = msg_rect_get(v, "frame");
            let tag = msg_usize(v, "tag");
            out.push(format!(
                "{}{}[{}] {:.0}x{:.0}+{:.0}+{:.0}",
                "  ".repeat(depth),
                name_of(v),
                tag,
                r.size.width,
                r.size.height,
                r.origin.x,
                r.origin.y
            ));
            walk(v, depth + 1, out);
        }
    }
    unsafe {
        let cv = msg_0(ns_window, "contentView");
        if cv.is_null() {
            return "没有 contentView".into();
        }
        let mut out = Vec::new();
        walk(cv, 0, &mut out);
        if out.is_empty() {
            return "contentView 没有任何子视图".into();
        }
        out.join(" | ")
    }
}

#[cfg(not(target_os = "macos"))]
pub fn describe_view_tree(_ns_window: *mut c_void) -> String {
    "非 macOS 平台".into()
}

/// 把整条标题栏连同三枚红绿灯往下挪 `dy` 点，与网页顶栏对齐（P2，2026-12-14 从 Swift 版移植）。
///
/// 为什么必须挪**整条 NSTitlebarView**而不是三枚按钮自己：
/// 按钮高 16pt，下移 12 后 `origin.y` 变 -5，底部 5pt 落在父视图 bounds 之外，
/// 而 AppKit 的 hitTest 对 bounds 外一律不命中 —— 那 5pt 会变成点不动的死区
/// （Swift 版当时用探针 B 方案实测过就是这个结果）。titlebar view 自己不裁子视图
/// （`masksToBounds = false`），挪它按钮就完整留在 bounds 内、热区完整。
///
/// 写**绝对值**而不是 `-= dy`：进出全屏、改窗口尺寸时系统会把标题栏归位成 0，
/// 所以每次事件都重摆一次。调十次和调一次结果相同（幂等）—— 这一点很重要，
/// 因为 Resized 事件一次拖动会来几十下。
///
/// 偏移量的由来（Swift 版实测，1280×840）：`.fullSizeContentView` 下标题栏高 28，
/// 三枚按钮 frame = (x, 6, 14, 16)，灯心距窗口顶 14px；而 `.topbar` 高 52、
/// 搜索胶囊垂直居中 → 胶囊中心距顶 26px。差 12px。
///
/// 返回一行读数给调用方落盘：挪没挪、挪到哪。这类"看起来没生效"的改动，
/// 没有读数就只能靠肉眼猜。
#[cfg(target_os = "macos")]
pub fn lower_traffic_lights(ns_window: *mut c_void, dy: f64) -> String {
    use sys::*;
    if ns_window.is_null() {
        return "窗口为空".into();
    }
    /// NSWindowStyleMaskFullScreen = 1 << 14
    const MASK_FULL_SCREEN: usize = 1 << 14;
    unsafe {
        if msg_usize(ns_window, "styleMask") & MASK_FULL_SCREEN != 0 {
            return "全屏中，交给系统排".into();
        }
        // 0 = NSWindowCloseButton。三枚按钮同属一个 NSTitlebarView，拿哪枚都能到。
        let btn = msg_usize_obj(ns_window, "standardWindowButton:", 0);
        if btn.is_null() {
            return "没有关闭按钮（不是 titled 窗口？）".into();
        }
        let bar = msg_0(btn, "superview");
        if bar.is_null() {
            return "按钮没有父视图".into();
        }
        let container = msg_0(bar, "superview");
        if container.is_null() {
            return "标题栏没有父视图".into();
        }
        let box_h = msg_rect_get(container, "bounds").size.height;
        // orderFront 那一刻标题栏还没 layout，容器高是 0 —— 此时算出来是负值，
        // 强行 setFrame 会把按钮塞到窗口外。直接返回，等下一次事件再来。
        if box_h <= 0.0 {
            return format!("标题栏还没布局（容器高 {box_h:.0}），等下一次");
        }
        let mut f = msg_rect_get(bar, "frame");
        let y = box_h - f.size.height - dy;
        if (f.origin.y - y).abs() < 0.5 {
            return format!("红绿灯已在位（y={:.0}）", f.origin.y);
        }
        let before = f.origin.y;
        f.origin.y = y;
        msg_rect(bar, "setFrame:", f);
        format!("红绿灯下移 {dy:.0}pt：标题栏 y {before:.0} → {y:.0}（容器高 {box_h:.0}）")
    }
}

#[cfg(not(target_os = "macos"))]
pub fn lower_traffic_lights(_ns_window: *mut c_void, _dy: f64) -> String {
    "非 macOS 平台".into()
}


pub struct MpvView {
    #[cfg(target_os = "macos")]
    raw: *mut c_void,
    #[cfg(not(target_os = "macos"))]
    _priv: (),
}

unsafe impl Send for MpvView {}
unsafe impl Sync for MpvView {}

impl MpvView {
    /// 在宿主视图（窗口 contentView）里建视图，并插到 `below` 之下。
    ///
    /// `below` 就是 Wry 的 webview 视图：画面必须在网页层**下面**，
    /// 网页层是透明的（`drawsBackground=false` / `transparent:true`），
    /// 这样网页的按钮、字幕、提示都能压住画面。
    #[cfg(target_os = "macos")]
    pub fn attach(host: *mut c_void, below: *mut c_void) -> Option<MpvView> {
        use sys::*;
        if host.is_null() {
            return None;
        }
        unsafe {
            let cls = class("NSView");
            if cls.is_null() {
                return None;
            }
            // [[NSView alloc] initWithFrame:]
            let alloc = msg_0(cls, "alloc");
            let f: extern "C" fn(*mut c_void, *mut c_void, CGRect) -> *mut c_void =
                std::mem::transmute(objc_msgSend as *const ());
            let view = f(alloc, sel("initWithFrame:"), CGRect::new(0.0, 0.0, 960.0, 540.0));

            msg_bool(view, "setWantsLayer:", true);
            let layer = msg_0(view, "layer");
            if !layer.is_null() {
                // 未起播/失败时兜底纯黑，不会透出窗口底色
                let black = CGColorCreateGenericRGB(0.0, 0.0, 0.0, 1.0);
                msg_obj(layer, "setBackgroundColor:", black);
                CGColorRelease(black);
                // 直角（2026-12-14 用户反馈「播放器边角还是圆角，有点突兀」）。
                //
                // 这行原本是 `setCornerRadius: 12`，注释写的是「与网页 .screen 的圆角对齐」——
                // 那个前提早就没了：网页侧在 12-09 的沉浸化改造里把 .screen 的
                // border-radius 改成了 0（去圆角去投影，画面贴边全幅），只剩原生这一层还留着
                // 12pt。于是屏幕上看到的是「画面四角被削掉一块」，而它周围既不是同一层的
                // 圆角卡片、也不是窗口圆角 —— 就是一处没人对齐的残留。
                //
                // 保留 masksToBounds：它和圆角无关，作用是别让图层内容画到自己框外面
                // （画面比框大时 resizeAspect 已经留边，这层是最后一道保险）。
                msg_f64(layer, "setCornerRadius:", 0.0);
                msg_bool(layer, "setMasksToBounds:", true);
                // 画面比例：**不能用 resize**。
                //
                // `resize` 是把图片硬拉成 label 的框 —— 而我们交给图层的图是「视频自己的
                // 宽高比」（1920x1080），网页给 #screen 的框却不一定是 16:9（实测
                // 1019x728 ≈ 1.4:1，因为 .screen 在竖排布局里是 flex:1 撑满）。
                // 两者一拉，画面就被纵向压扁 —— 用户看到的「比例不对」就是这个。
                //
                // Swift 版没这问题不是因为它设了 resizeAspect，而是它按**视图尺寸**向
                // mpv 要帧（`bounds.width*scale`），由 mpv 自己按视频比例做黑边填充，
                // 出来的图本来就是「视图比例 + 内部黑边」，再 resize 也看不出来。
                //
                // 这里保持「按视频分辨率出帧」，改成让图层按比例适配：
                // 16:9 进 1.4:1 的框就上下留黑边，4:3 台则左右留边，任何比例都不会变形。
                msg_obj(layer, "setContentsGravity:", nsstring("resizeAspect"));
                msg_obj(layer, "setMinificationFilter:", nsstring("linear"));
                msg_obj(layer, "setMagnificationFilter:", nsstring("linear"));
            }
            msg_bool(view, "setHidden:", true);
            // 诊断窗口：/tmp/kt-view-on-top 存在时把画面视图插到网页**上面**。
            // 用来一条命令分清「网页层不透明，压住了画面」和「画面本身没上去」：
            //   插到上面后看得见 → 是网页层不透明（WKWebView 的 drawsBackground 没关掉）
            //   插到上面后还是黑 → 画面确实没进图层
            let on_top = std::path::Path::new("/tmp/kt-view-on-top").exists();
            if on_top {
                // Above = 1
                msg_insert(host, "addSubview:positioned:relativeTo:", view, 1, below);
            } else {
                // positioned: Below(-1) relativeTo: webview
                msg_insert(host, "addSubview:positioned:relativeTo:", view, -1, below);
            }
            let _ = on_top;
            Some(MpvView { raw: view })
        }
    }

    #[cfg(not(target_os = "macos"))]
    pub fn attach(_host: *mut c_void, _below: *mut c_void) -> Option<MpvView> {
        None
    }

    /// 位置同步：网页报上来的是 CSS 像素（左上原点），这里翻成 AppKit 坐标。
    ///
    /// 返回「几何确实变了」——调用方据此决定要不要落一行日志。
    ///
    /// ⚠️ **「有声音没画面」的根因就在这里**（2026-12-13 第二次报障后才挖出来）：
    /// 移植时把 Swift 版「从 `host.bounds.height` 现量宿主高度」改成了「让网页把
    /// 宿主高度一起传上来」（多了一个 `hostH` 字段）。但网页从头到尾**没有传过**
    /// 这个字段（`web/js/10-mpv-pip.js` 的 syncMpvRect 只发 x/y/w/h），
    /// `bridge.rs` 的 `f()` 取不到就默认 **0.0**，于是：
    ///
    ///     flipped_y = host_h - y - h = 0 - 60 - 600 = -660
    ///
    /// 视图被放到内容视图**下方**（y 为负、整块在可视区外）——
    /// mpv 在正常解码、正常出帧、正常往 layer.contents 塞图，音频也在走，
    /// 但视图本身根本不在窗口里，界面上就是「有声音没画面」，且日志一行不报。
    ///
    /// 修法照抄 Swift（`mac-app/main.swift:605`）：**宿主几何由原生自己量**。
    /// 网页传来的一律不参与计算 —— 它也量不准：CSS 像素不等于 AppKit 点（HiDPI），
    /// 窗口缩放时两边还会有一帧的时差。
    #[cfg(target_os = "macos")]
    pub fn set_frame(&self, x: f64, y: f64, w: f64, h: f64, fallback_host_h: f64) -> bool {
        use sys::*;
        unsafe {
            let host = msg_0(self.raw, "superview");
            // 宿主高度与坐标系方向：Swift 版同样两项都现量（isFlipped 为真是自上而下）
            let (host_h, flipped) = if !host.is_null() {
                (msg_rect_get(host, "bounds").size.height, msg_bool_get(host, "isFlipped"))
            } else {
                // 还没插进视图树。退回到调用方给的估计值；给不出就先别动，
                // 免得把视图摆到一个更离谱的位置上（等下一次 rect 再来）。
                (fallback_host_h, false)
            };
            if host_h <= 0.0 || w <= 0.0 || h <= 0.0 {
                return false;
            }
            let fy = flip_y(host_h, y, h, flipped);
            let old = msg_rect_get(self.raw, "frame");
            let moved = (old.origin.x - x).abs() > 1.0
                || (old.origin.y - fy).abs() > 1.0
                || (old.size.width - w).abs() > 1.0
                || (old.size.height - h).abs() > 1.0;
            if !moved {
                return false;
            }
            msg_rect(self.raw, "setFrame:", CGRect::new(x, fy, w, h));
            true
        }
    }

    #[cfg(not(target_os = "macos"))]
    pub fn set_frame(&self, _x: f64, _y: f64, _w: f64, _h: f64, _host_h: f64) -> bool {
        false
    }

    #[cfg(target_os = "macos")]
    pub fn set_hidden(&self, hidden: bool) {
        unsafe { sys::msg_bool(self.raw, "setHidden:", hidden) }
    }

    /// 把画面视图搬到另一个宿主（画中画 / 归还主窗口）。
    ///
    /// 这就是 PiP 的全部原生工作量。Swift 版做的是同一件事，`main.swift:738` 的注释
    /// 写得很清楚：`contentHost` 是「播放视图在主窗口的宿主容器（PiP 归还时要挂回去）」。
    ///
    /// 三条约束，每条都对应一个已经踩过的坏形态：
    ///
    /// 1. **先 `removeFromSuperview`**。NSView 只允许一个 superview，直接 addSubview
    ///    到新宿主虽然也会自动摘掉旧的，但旧宿主的 subviews 里会短暂留一个悬空引用。
    ///    显式摘掉更安全，也让「搬家」这个语义在代码里看得见。
    /// 2. **压到最底层，而不是 `positioned:below relativeTo:webview`**。pip 窗口刚
    ///    build 出来时 wry 的 webview 可能还没进视图树，`split_host_and_webview`
    ///    会取到 null，此时 below 没有对象可选。`sendSubviewToBack` 与加入顺序无关。
    /// 3. **frame 铺满新宿主**。`set_frame` 是按 `superview.bounds` **现量**坐标系算的
    ///    （见上面那段长注释），搬家后若沿用旧 frame，视图会落到窗口外面 ——
    ///    症状正是「有声音没画面」，而且日志一行不报。
    #[cfg(target_os = "macos")]
    pub fn reattach(&self, host: *mut c_void, below: *mut c_void) -> bool {
        use sys::*;
        if host.is_null() || self.raw.is_null() {
            return false;
        }
        unsafe {
            msg_void(self.raw, "removeFromSuperview");
            if below.is_null() {
                msg_obj(host, "addSubview:", self.raw);
            } else {
                msg_insert(host, "addSubview:positioned:relativeTo:", self.raw, -1, below);
            }
            let b = msg_rect_get(host, "bounds");
            if b.size.width > 0.0 && b.size.height > 0.0 {
                msg_rect(self.raw, "setFrame:", b);
            }
            msg_bool(self.raw, "setHidden:", false);
        }
        true
    }

    #[cfg(not(target_os = "macos"))]
    pub fn reattach(&self, _host: *mut c_void, _below: *mut c_void) -> bool {
        false
    }

    #[cfg(not(target_os = "macos"))]
    pub fn set_hidden(&self, _hidden: bool) {}

    /// 一次性自述：视图到底可不可见、有没有 layer、在不在宿主可视区内、多大。
    ///
    /// 为什么需要：`set_pixels` 遇到「没有 layer」是**静默返回**的，界面上就是
    /// 「有声音没画面」，日志里一行都没有（2026-12-13 用户连着报了两次）。宁可在
    /// 首帧那一刻把这几件事写进 tick.log，也不要再靠猜。
    ///
    /// `onscreen` 那一项是重点：视图存在、有 layer、也不 hidden，但矩形整体落在
    /// 宿主 bounds 之外时，界面照样什么都没有 —— 这正是 2026-12-13 的实际故障。
    #[cfg(target_os = "macos")]
    pub fn debug_state(&self) -> String {
        use sys::*;
        unsafe {
            let hidden = msg_bool_get(self.raw, "isHidden");
            let layer = msg_0(self.raw, "layer");
            let win = msg_0(self.raw, "window");
            let sup = msg_0(self.raw, "superview");
            let f = msg_rect_get(self.raw, "frame");
            let hb = if sup.is_null() {
                CGRect::new(0.0, 0.0, 0.0, 0.0)
            } else {
                msg_rect_get(sup, "bounds")
            };
            let inter_w = (f.origin.x + f.size.width).min(hb.size.width) - f.origin.x.max(0.0);
            let inter_h = (f.origin.y + f.size.height).min(hb.size.height) - f.origin.y.max(0.0);
            let onscreen = inter_w > 1.0 && inter_h > 1.0;
            format!(
                "hidden={hidden} layer={} window={} superview={} frame=({:.0},{:.0} {:.0}x{:.0}) host={:.0}x{:.0} onscreen={}",
                if layer.is_null() { "null" } else { "ok" },
                if win.is_null() { "null" } else { "ok" },
                if sup.is_null() { "null" } else { "ok" },
                f.origin.x,
                f.origin.y,
                f.size.width,
                f.size.height,
                hb.size.width,
                hb.size.height,
                if onscreen { "yes" } else { "NO" }
            )
        }
    }

    #[cfg(not(target_os = "macos"))]
    pub fn debug_state(&self) -> String {
        "（非 macOS 平台无原生视图）".into()
    }

    /// 把窗口内容（含 mpv 图层）渲成一张 PNG。
    ///
    /// 为什么要有这个：本轮「有声音没画面」排查里，外部截图完全不可信 ——
    /// 窗口在多显示器拼接的负坐标区、screencapture 拿回来的还是缓存帧。既然看不见，
    /// 就让应用自己把**它认为已经上屏的东西**画出来。看这张图就能分清两类故障：
    ///   · 图里有画面 → 管线是通的，问题在窗口没被用户看见（被遮/在别的屏/别的桌面）
    ///   · 图里是黑的 → 画面确实没上屏，继续查 layer.contents 与几何
    ///
    /// 走 `CALayer.renderInContext:` 而不是 `cacheDisplayInRect:toBitmapImageRep:`：
    /// 后者走 NSView 的 drawRect，而我们这帧视频是塞在 `layer.contents` 里的图像，
    /// drawRect 一个像素都不会画（这也是很多人截出来全黑的原因）。
    ///
    /// 必须在主线程调用。
    #[cfg(target_os = "macos")]
    pub fn snapshot_to(&self, path: &str) -> Result<String, String> {
        use sys::*;
        unsafe {
            let win = msg_0(self.raw, "window");
            if win.is_null() {
                return Err("窗口不在（视图没挂上）".into());
            }
            let content = msg_0(win, "contentView");
            if content.is_null() {
                return Err("没有 contentView".into());
            }
            let layer = msg_0(content, "layer");
            if layer.is_null() {
                return Err("contentView 没有 layer".into());
            }
            let b = msg_rect_get(content, "bounds");
            let scale = msg_f64_get(win, "backingScaleFactor").max(1.0);
            let pw = (b.size.width * scale) as usize;
            let ph = (b.size.height * scale) as usize;
            if pw < 8 || ph < 8 {
                return Err(format!("内容视图太小：{pw}x{ph}"));
            }
            let cs = CGColorSpaceCreateDeviceRGB();
            // premultipliedFirst + byteOrder32Little → 每像素 BGRA，macOS 的常规排布
            let ctx = CGBitmapContextCreate(
                std::ptr::null_mut(),
                pw,
                ph,
                8,
                pw * 4,
                cs,
                2 | (2 << 12),
            );
            if ctx.is_null() {
                CGColorSpaceRelease(cs);
                return Err("建不出位图上下文".into());
            }
            CGContextScaleCTM(ctx, scale, scale);
            layer_render_in_context(layer, ctx);
            let img = CGBitmapContextCreateImage(ctx);
            let mut done = false;
            if !img.is_null() {
                let cpath = CString::new(path).unwrap();
                let url = CFURLCreateFromFileSystemRepresentation(
                    std::ptr::null(),
                    cpath.as_ptr() as *const u8,
                    cpath.as_bytes().len() as isize,
                    false,
                );
                let ty = CFStringCreateWithCString(
                    std::ptr::null(),
                    c"public.png".as_ptr(),
                    0x0800_0100, // kCFStringEncodingUTF8
                );
                if !url.is_null() && !ty.is_null() {
                    let dst = CGImageDestinationCreateWithURL(url, ty, 1, std::ptr::null_mut());
                    if !dst.is_null() {
                        CGImageDestinationAddImage(dst, img, std::ptr::null_mut());
                        done = CGImageDestinationFinalize(dst);
                        CFRelease(dst);
                    }
                }
                if !ty.is_null() {
                    CFRelease(ty);
                }
                if !url.is_null() {
                    CFRelease(url);
                }
                CGImageRelease(img);
            }
            CGContextRelease(ctx);
            CGColorSpaceRelease(cs);
            if done {
                Ok(format!("{pw}x{ph} → {path}"))
            } else {
                Err("写 PNG 失败".into())
            }
        }
    }

    #[cfg(not(target_os = "macos"))]
    pub fn snapshot_to(&self, _path: &str) -> Result<String, String> {
        Err("非 macOS 平台无原生视图".into())
    }

    /// 把一帧 RGB0 像素塞进 layer.contents。
    ///
    /// 每帧都新建 CGImage（CFData 复制一份字节，由 CoreFoundation 释放）：
    /// CALayer 按图像**对象身份**缓存纹理，复用同一块内存原地改写会让画面
    /// 冻在上一任频道的帧上（Swift 版实测）。多一次 8 MB 拷贝换正确性，值得。
    #[cfg(target_os = "macos")]
    pub fn set_pixels(&self, w: usize, h: usize, stride: usize, data: &[u8]) {
        use sys::*;
        if w == 0 || h == 0 || data.len() < stride * h {
            return;
        }
        unsafe {
            let layer = msg_0(self.raw, "layer");
            if layer.is_null() {
                return;
            }
            let cf = CFDataCreate(std::ptr::null(), data.as_ptr(), data.len() as isize);
            if cf.is_null() {
                return;
            }
            let provider = CGDataProviderCreateWithCFData(cf);
            if provider.is_null() {
                CFRelease(cf);
                return;
            }
            let cs = CGColorSpaceCreateDeviceRGB();
            // mpv 的 "rgb0" 内存序是 R,G,B,X → noneSkipLast(5) | byteOrder32Big
            //
            // ⚠️ 大端 32 位是 **4 << 12**，不是 1 << 12。CG 的四个常量依次是：
            //      kCGBitmapByteOrder16Little = 1 << 12
            //      kCGBitmapByteOrder32Little = 2 << 12
            //      kCGBitmapByteOrder16Big    = 3 << 12
            //      kCGBitmapByteOrder32Big    = 4 << 12
            // 这里原来写成 1 << 12（16 位小端），与 32bpp + noneSkipLast 组合非法，
            // `CGImageCreate` 直接返回 NULL。而下面 `if !img.is_null()` 是静默跳过 ——
            // 结果就是：解码正常、渲染正常、每帧都在 setContents 之前就 return，
            // 图层只剩 backgroundColor（黑），界面上「有声音没画面」，日志一行不报。
            let bitmap_info: u32 = RGB0_BITMAP_INFO;
            let img = CGImageCreate(
                w,
                h,
                8,
                32,
                stride,
                cs,
                bitmap_info,
                provider,
                std::ptr::null(),
                true,
                0,
            );
            if img.is_null() {
                // 建不出来就再也没有第二次机会 —— 但这条路上原来一行日志都没有，
                // 于是「黑屏」被误判成解码问题，白查了两轮。只报一次，别刷屏。
                static REPORTED: std::sync::atomic::AtomicBool =
                    std::sync::atomic::AtomicBool::new(false);
                if !REPORTED.swap(true, std::sync::atomic::Ordering::SeqCst) {
                    eprintln!(
                        "[view] CGImageCreate 失败（w={w} h={h} stride={stride} bitmap_info={bitmap_info}）"
                    );
                }
            }
            if !img.is_null() {
                // ⚠️ 必须关掉隐式动画再改 contents —— 这是「首帧之后画面就冻住/发黑」的根因。
                // CALayer 的 contents 是一个 animatable 属性：不关的话，每次赋值都会开一个
                // 默认 0.25 秒的隐式动画（从上一张图过渡到这一张）。25fps 下每 40ms 就重启
                // 一次动画，动画永远走不到终点 —— 屏幕上停在最初那张图上，或者干脆只剩
                // layer 的 backgroundColor（我们设成了黑），表现就是「黑屏但音频在走」。
                // Swift 版把它包在 CATransaction.setDisableActions(true) 里
                // （mac-app/MpvPlayer.swift:present），移植时漏了这一步。
                let txn = class("CATransaction");
                msg_void(txn, "begin");
                msg_void_bool(txn, "setDisableActions:", true);
                msg_obj(layer, "setContents:", img);
                msg_void(txn, "commit");
                CGImageRelease(img);
            }
            CGDataProviderRelease(provider);
            CFRelease(cf);
            CGColorSpaceRelease(cs);
        }
    }

    #[cfg(not(target_os = "macos"))]
    pub fn set_pixels(&self, _w: usize, _h: usize, _stride: usize, _data: &[u8]) {}

    /// 窗口的 contentView 与其上的 webview 视图。
    ///
    /// wry 把 webview 加在 contentView 的最后一个子视图；取 `subviews.lastObject`
    /// 比按类名找稳（WKWebView 外层还包了一层容器）。
    #[cfg(target_os = "macos")]
    pub fn split_host_and_webview(ns_window: *mut c_void) -> (*mut c_void, *mut c_void) {
        use sys::*;
        unsafe {
            if ns_window.is_null() {
                return (std::ptr::null_mut(), std::ptr::null_mut());
            }
            let content = msg_0(ns_window, "contentView");
            if content.is_null() {
                return (std::ptr::null_mut(), std::ptr::null_mut());
            }
            let subviews = msg_0(content, "subviews");
            let webview = if subviews.is_null() {
                std::ptr::null_mut()
            } else {
                msg_0(subviews, "lastObject")
            };
            (content, webview)
        }
    }

}

/// 把 AppKit 自动塞进菜单栏的系统项删掉，返回删掉的条数（0 表示本来就没有）。
///
/// 为什么需要（Swift 版 2026-11-30 实测，`stripSystemItems`）：窗口成为 key 之后，
/// AppKit 会往菜单里**注入**两类东西，注入时机晚于建菜单（启动后 1~3 秒都有可能）：
///   · 「显示」菜单里塞一个「全屏」/「Enter Full Screen」——它和自建的那项标题一模一样，
///     中文系统下按标题区分不出来，只能按 action 认（系统的那个是 `toggleFullScreen:`）；
///   · 「编辑」菜单里塞 AutoFill / 听写 / 表情符号 —— 直播软件用不上，纯噪音。
/// 不删的后果就是「菜单里出现两个全屏」这种肉眼可见的错。
///
/// 为什么用定时轮询而不是 NSMenuDelegate：Tauri 不暴露菜单的 delegate（那是 wry/muda
/// 内部对象），而 Swift 那边正是靠 `menuWillOpen` 兜的底。折中成「启动后几个时间点各扫一遍」
/// —— 注入是**一次性**的（窗口激活时），扫到就删掉，不会反复长出来。
///
/// 实测（2026-12-13）：把「编辑」菜单删掉之后，首次扫描是 **0 条** —— 之前清掉的那 6 条
/// 绝大部分就是编辑菜单里的 AutoFill / 听写 / 表情，「显示」菜单并没有被塞第二个全屏。
/// 这段仍然保留：成本是几微秒，兜住将来 AppKit 真往里注入的情况。
///
/// 必须在主线程调用。
#[cfg(target_os = "macos")]
pub fn strip_menu_junk() -> usize {
    use sys::*;
    unsafe fn strip(menu: *mut c_void, removed: &mut usize) {
        use sys::*;
        let arr = msg_0(menu, "itemArray");
        if arr.is_null() {
            return;
        }
        let n = msg_usize(arr, "count");
        // 倒着走：删元素会让后面的下标前移
        for i in (0..n).rev() {
            let it = msg_usize_obj(arr, "objectAtIndex:", i);
            if it.is_null() {
                continue;
            }
            if msg_bool_get(it, "isSeparatorItem") {
                continue;
            }
            // 1) 系统的全屏项：action 是 toggleFullScreen:（我们自建的走 muda 的 action）
            let action = msg_0(it, "action");
            if !action.is_null() && action == sel("toggleFullScreen:") {
                msg_obj(menu, "removeItem:", it);
                *removed += 1;
                continue;
            }
            // 2) 编辑菜单里的垃圾项：AutoFill / 听写 / 表情
            let title = msg_str_get(it, "title");
            if matches!(
                title.as_str(),
                "AutoFill" | "Start Dictation…" | "Start Dictation" | "Emoji & Symbols"
            ) {
                msg_obj(menu, "removeItem:", it);
                *removed += 1;
                continue;
            }
            // 子菜单继续往下扫（「主题」「画质增强」这些层级也得清）
            let sub = msg_0(it, "submenu");
            if !sub.is_null() {
                strip(sub, removed);
            }
        }
    }

    unsafe {
        let app = msg_0(class("NSApplication"), "sharedApplication");
        if app.is_null() {
            return 0;
        }
        let main = msg_0(app, "mainMenu");
        if main.is_null() {
            return 0;
        }
        let mut removed = 0usize;
        strip(main, &mut removed);
        removed
    }
}

#[cfg(not(target_os = "macos"))]
pub fn strip_menu_junk() -> usize {
    0
}

/// mpv `rgb0` 的 CGImage 位图信息：`kCGImageAlphaNoneSkipLast | kCGBitmapByteOrder32Big`。
/// 单独抽成常量是为了让它可被测试钉住 —— 这处笔误（`1 << 12` 当成 32Big）曾让
/// `CGImageCreate` 返回 NULL、`setContents` 从不执行，界面上就是「有声音没画面」
/// 且日志一行不报，两个人各查了一轮。
pub const RGB0_BITMAP_INFO: u32 = 5 | (4 << 12);

/// 网页给的是左上原点的 CSS 坐标，AppKit 默认是左下原点。
/// `flipped` 为真（宿主 view 覆写了 `isFlipped`）时两者一致，直接用。
pub fn flip_y(host_h: f64, y: f64, h: f64, flipped: bool) -> f64 {
    if flipped {
        y
    } else {
        host_h - y - h
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 位图信息必须是「无 alpha，跳过最后一个分量」+ **32 位大端**。
    /// CG 的四个字节序常量：16Little=1<<12、32Little=2<<12、16Big=3<<12、32Big=4<<12。
    #[test]
    fn rgb0_bitmap_info_is_none_skip_last_32big() {
        assert_eq!(RGB0_BITMAP_INFO & 0xFF, 5, "alpha 位必须是 noneSkipLast");
        assert_eq!(RGB0_BITMAP_INFO & 0xF000, 4 << 12, "字节序必须是 32Big");
        assert_ne!(RGB0_BITMAP_INFO, 5 | (1 << 12), "1<<12 是 16 位小端，组合非法");
    }

    /// 宿主高 840、网页报 y=52、高 728 → AppKit 里的 y 应该是 840-52-728 = 60。
    /// 这条是「有声音没画面」的根因断言：宿主高若按 0 算，y 会变成 -780，
    /// 视图整块落到窗口下方。
    #[test]
    fn frame_y_is_flipped_against_the_host_height() {
        assert_eq!(flip_y(840.0, 52.0, 728.0, false), 60.0);
        assert_eq!(flip_y(840.0, 52.0, 728.0, true), 52.0);
        // 宿主高缺失（网页侧从来没传过 hostH，默认 0）时的错误结果，留作对照
        assert_eq!(flip_y(0.0, 52.0, 728.0, false), -780.0);
    }
}
