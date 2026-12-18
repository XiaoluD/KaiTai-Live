//! 内嵌播放内核：libmpv + 软件渲染 + layer.contents 上屏。
//!
//! 与 Swift 版（`mac-app/MpvPlayer.swift`，911 行）的对应关系，一处一处说清楚：
//!
//! | Swift                                  | 这里                                   |
//! |----------------------------------------|----------------------------------------|
//! | `setupMPV()` 一串 set_option_string    | `Player::setup()` 同一份选项，逐条保留 |
//! | `setupGPURenderContext`（离屏 GL+FBO） | `mpv/gl.rs`（2026-12-14 落地；失败自动回退 SW） |
//! | `setupSWRenderContext` + `renderFrame`  | `render_loop()`                        |
//! | `makeImage()` / `present()`             | `MpvView::set_pixels()`（CFData→CGImage）|
//! | `startEventLoop` + `pushMediaInfo`      | `event_loop()` + `push_media_info()`   |
//! | `onFirstFrame/onFailed/onEnded/onMediaInfo` | 统一走 `notify(kind, text)` → 网页 `window.__mpv` |
//!
//! **GPU 渲染（2026-12-14 已落地，原「先不迁」注记已过期）**：`mpv/gl.rs` 用
//! OpenGL 3.2 core 离屏上下文 + FBO 走 GPU renderer，让 `scale`/`deband`/`sharpen`
//! 画质档位真正生效；`render_loop()` 启动时优先 GPU，创建/出帧失败自动回退软件渲染。
//! 软件回退路径的画质档位由 `ffi.rs` 的 `sws-scaler` + `lavfi`（deband / unsharp）等效实现。
//! 详见 `docs/tauri2-migration.md` §6 与 `docs/nemo-legacy-audit.md`。
//!
//! 软件渲染的格式契约（别改）：`rgb0` = 每像素 4 字节 R,G,B,X，
//! CGImage 侧按 `noneSkipLast | byteOrder32Big` 解释。

pub mod ffi;
#[cfg(target_os = "macos")]
pub mod gl;
pub mod view;

use ffi::*;
use serde_json::{Map, Value};
use std::ffi::{c_void, CStr};
use std::os::raw::c_int;
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::AppHandle;

/// 内嵌内核是否可用（找不到 libmpv 就是 false，应用退化成外部播放器形态）
pub fn available() -> bool {
    ffi::load().is_some()
}

/// 出图方式：
///   · **默认 = A 路（2026-12-18 拍板）**：mpv render API（`vo=libmpv`）渲进
///     IOSurface 支撑的 FBO → `layer.contents = IOSurface` 零拷贝上屏。IINA / Jellyfin /
///     Zoggyfin 同属「render API + 宿主自己 GL + 系统合成」这条主流路线，不引入
///     Vulkan/MoltenVK，也没有第二扇窗。回读只留在首帧黑帧检查与诊断开关上。
///   · `NEMO_RENDER=wid` = 方案 B（gpu-next + macvk + MoltenVK + 双窗合一），
///     2026-12-18 存档在分支 feat/mpv-vo-wid 的 ec04764，环境变量留作对照，不再默认。
pub fn use_mpv_vo() -> bool {
    std::env::var("NEMO_RENDER")
        .map(|v| matches!(v.trim(), "wid" | "vo" | "gpu-next"))
        .unwrap_or(false)
}

/// 当前线程是不是主线程（macOS 上即 AppKit 那条）。
///
/// 为什么需要它：`AppHandle::run_on_main_thread` 是**投递**语义 —— 即使调用方
/// 本来就在主线程，它也会把闭包丢进队列、等下一个 runloop 轮次再执行。播放视图
/// 的 frame 必须和窗口 resize 在同一轮里落地，白等一轮就是画面比窗口慢一帧
/// （2026-12-14 晚「缩放不跟手」的一半原因）。
///
/// `pthread_main_np()` 在 libSystem 里，macOS 上总是已链接，不需要额外 framework。
#[cfg(target_os = "macos")]
pub fn on_main_thread() -> bool {
    extern "C" {
        fn pthread_main_np() -> c_int;
    }
    unsafe { pthread_main_np() != 0 }
}

#[cfg(not(target_os = "macos"))]
pub fn on_main_thread() -> bool {
    true
}

/// 窗口 resize 事件停止多久后做一次「静止精确落地」（毫秒）。
/// 拖动期间每次 Resized 都按「已提交页面尺寸 C」（网页层有延迟则带拉伸比）同步落地；
/// 这里只是停下后再补一次实时几何，保证绝不会停在拉伸坐标系上（正常也已是幂等空转）。
const RESIZE_SETTLE_MS: u64 = 180;

type Notify = Box<dyn Fn(&str, String) + Send + Sync>;

/// 【2026-12-15 模块化】视频几何的**单一契约状态**。
///
/// 以前同一件事散在三处：`insets`（四边内缩）、`host_wh`（兜底视口）、以及散在
/// main.rs/view.rs 的 overscan 与 autoresizingMask 策略。现在收敛成一个结构：
/// （overscan 已于第二轮撤除 —— 见 apply_geometry_with）
///   · `insets` = 网页唯一能改的东西（#screen 内容区相对视口的四边内缩）
///   · `host_wh` = 网页报内缩那一刻的视口，仅供宿主还没进视图树时兜底
///   · `epoch`  = 契约版本号，网页每次布局形状变化 +1；纯窗口缩放不变
///
/// 不变式（网页与原生共同遵守，见 web/js/video-geometry.js）：
///   - 窗口单纯缩放时 insets/epoch 都不变 → 原生自己 Resized 跟手，零跨桥；
///   - 布局形状变了（影院/侧栏/全屏）→ 网页 publish 新 insets + epoch+1。
#[derive(Clone, Copy)]
struct Geometry {
    insets: Option<(f64, f64, f64, f64)>,
    host_wh: (f64, f64),
    epoch: u64,
    /// 窗口 resize 事件的序号：每来一次 +1，debounce 到点后比对，
    /// 只让"最后一次 resize"触发 pad=0 精确落地。
    resize_seq: u64,
}

// （原先的 `ApplyMode { Settled, Interactive }` 已撤：落地只有一条路 —— 见
//  `apply_geometry_with`。拖动/静止的区别不再由这里分支，而是由「网页层此刻是不是
//  被呈现同步拉着」决定：`web_stretch::presentation_size()`。）

struct Shared {
    app: AppHandle,
    notify: Notify,
    view: Arc<view::MpvView>,
    playing: AtomicBool,
    /// 出过第一帧没有。之前视图是隐藏的，让网页的「正在连接…」盖着。
    got_first: AtomicBool,
    /// 第几次 loadfile。「12 秒没首帧」的计时器靠它作废自己 ——
    /// 换台后旧计时器必须失效，否则会在新台播得好好的时候跳出来喊没画面。
    load_seq: AtomicU64,
    /// 最近一次 loadfile 的时刻（epoch ms）。只用于把「首帧耗时」写进 tick.log。
    load_started_ms: AtomicI64,
    /// 新文件是否已经「开始加载」（等 MPV_EVENT_START_FILE）。
    /// 换台后渲染线程还会收到上一台的残留帧，`首帧` 判定必须等这条事件。
    await_start: AtomicBool,
    /// 本次加载期间 mpv 是否报过 TLS/SSL 类错误。
    /// 用途：END_FILE 只给一个笼统的 "loading failed"，而「证书/协议版本不被接受」
    /// 与「源站 404」需要完全不同的处置（前者可以换 http 再试一次）—— 这个标记
    /// 把 log message 里的真原因带到 fail 文案上。play() 里清零。
    tls_hint: AtomicBool,
    /// 推送去重用的已报尺寸。**只在推送路径生效**，换台/重配置时清零。
    last_w: AtomicI64,
    last_h: AtomicI64,
    buf: Mutex<Vec<u8>>,
    /// 渲染器是不是 GPU（OpenGL 离屏 FBO）。
    ///
    /// 由渲染线程在建上下文时写死，之后只读。两处要用：
    ///   · `set_option("hwdec")` —— GPU 下必须保持 `videotoolbox`（零拷贝进显存），
    ///     SW 下必须改成 `videotoolbox-copy`，映射反了就是「有声音没画面」；
    ///   · 网页 `applyVideoQuality()` —— GPU 下画质档走 mpv 原生着色器参数，
    ///     SW 下才用 lavfi 滤镜（见 bridge 的 op=render）。
    pub gpu: AtomicBool,
    /// 画面矩形：**相对宿主（窗口 contentView）的四边内缩量**，单位 CSS px。
    /// `None` = 网页还没报过，别去摆视图（见 `apply_rect` 的早退）。
    ///
    /// 2026-12-14 晚从「绝对 x/y/w/h」改过来，动因与换算见 `view.rs::apply_insets`。
    /// 一句话：内缩量在窗口缩放时是不变量，所以窗口单纯变大变小不需要任何同步。
    /// 视频几何单一契约（insets + 兜底视口 + epoch）。见 Geometry 定义。
    geometry: Mutex<Geometry>,
    /// 上一次成功下发的 `setopt`（键 → 值）。用来跳过「值没变」的重复下发。
    ///
    /// 动因（2026-12-13 用户报「切台比 Swift 版慢太多」）：网页 `mpvPlay()` 每次换台
    /// 都会重发整套画质档位（`applyVideoQuality()`，7~9 条 `setopt`），而 `hwdec` /
    /// `scale` / `cscale` / `dscale` / `deband` 每设一次都会让 mpv **重建视频链**
    /// （关解码器 → 关 vo → 重新协商格式）。这批命令正好插在 `loadfile` 之后最贵的
    /// 一千多毫秒里，是无谓的额外抖动。
    ///
    /// 不能整段跳过：换台后 mpv 会让部分属性回落，回落后的值与这里记的不同，
    /// 自然还会下发。所以去重只对「真实变化」让路。
    applied_options: Mutex<std::collections::HashMap<String, String>>,
    /// 上屏帧的交接槽（最新帧优先，理由见 `FrameSlot`）。
    frames: FrameSlot,
    /// 「首帧」这条事实是否还等着上报。单独用一个标记而不是跟着帧走 ——
    /// 首帧那一格可能在主线程接手之前就被更新的帧覆盖掉，标记丢了就等于
    /// 画面永远不揭盖（视图停在 hidden）。
    pending_first: AtomicBool,
}

/// 一次「要上屏」的帧。宽高都是渲染目标尺寸（A 路 GPU 下 = 视频视图的物理像素，
/// 软件回退下 = 被钳到 1080p 的渲染尺寸），不是视频原始尺寸。
enum FrameJob {
    /// 软件渲染 / 诊断读回：一整块 CPU 像素（rgb0）。
    Pixels {
        w: usize,
        h: usize,
        stride: usize,
        data: Vec<u8>,
    },
    /// A 路 GPU：GPU 显存里的 IOSurface 指针（零拷贝，主线程只管塞给 layer.contents）。
    Surface {
        ios: *mut c_void,
        w: usize,
        h: usize,
    },
}

// IOSurface 指针只在「渲染线程写 → 主线程读」之间移交给 CA，CA 持有的是那块显存
// 引用（引用计数语义），不经过 Rust 内存模型，按裸句柄跨线程传递是安全的。
unsafe impl Send for FrameJob {}

/// 渲染线程 → 主线程的交接槽：**只保留最新一帧**。
///
/// 为什么不是「每帧一个闭包往主线程丢」（2026-12-14 改这里的原因）：
/// 原来是每渲染出一帧就 `run_on_main_thread` 一个持 8.3MB `Vec` 的闭包。主线程一旦
/// 跟不上 —— 换台那一千多毫秒正是它最忙的时候（拆流、重建视频链、每帧造 CGImage）——
/// 闭包就在队列里堆起来。而 WKWebView 的 JS 也跑在主线程上，于是排队的是"渲染帧"，
/// 被饿死的是"换台命令"。真机 tick.log 抓到过两次：
///   · 点击 → `[mpv] stop` 之间 **1230ms**（`stop` 排在一堆过期帧后面）
///   · `[mpv] 首帧` → `[mpv] 首帧已上屏` 之间 **1015ms**（常态是 6~9ms）
/// 视频渲染器本来就不该把过期帧画出来：队列只需要一格，新的直接盖掉旧的。
///
/// 顺带把 8MB 的分配/释放去掉了（`recycle` 收回来的缓冲直接复用）——
/// 25fps 下那是 200MB/s 的抖动，而这块内存的用途完全固定。
struct FrameSlot {
    pending: Mutex<Option<FrameJob>>,
    /// 已经有一个主线程回调在途（保证同一时刻最多一个）。
    dispatched: AtomicBool,
    spare: Mutex<Vec<Vec<u8>>>,
}

impl FrameSlot {
    fn new() -> Self {
        FrameSlot {
            pending: Mutex::new(None),
            dispatched: AtomicBool::new(false),
            spare: Mutex::new(Vec::new()),
        }
    }

    /// 放一帧像素进去。返回 true 表示调用方需要派发主线程回调（槽位之前是空的）。
    fn stage(&self, w: usize, h: usize, stride: usize, src: &[u8]) -> bool {
        let mut slot = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        match slot.as_mut() {
            Some(FrameJob::Pixels { w: pw, h: ph, stride: ps, data }) => {
                // 已有一帧没被取走：它是过期的，直接覆盖
                if data.len() < src.len() {
                    data.resize(src.len(), 0);
                }
                data.truncate(src.len());
                data.copy_from_slice(src);
                *pw = w;
                *ph = h;
                *ps = stride;
                false
            }
            Some(_) => {
                // 槽里是上一轮的 Surface 帧：直接换成像素帧（缓冲从 spare 里拿）
                let mut data = self.spare.lock().unwrap_or_else(|e| e.into_inner()).pop().unwrap_or_default();
                data.clear();
                data.extend_from_slice(src);
                *slot = Some(FrameJob::Pixels { w, h, stride, data });
                false
            }
            None => {
                let mut data = self.spare.lock().unwrap_or_else(|e| e.into_inner()).pop().unwrap_or_default();
                data.clear();
                data.extend_from_slice(src);
                *slot = Some(FrameJob::Pixels { w, h, stride, data });
                true
            }
        }
    }

    /// 【A 路】放一帧 IOSurface 进去（最新优先）。返回 true 表示需要派发主线程回调。
    fn stage_surface(&self, ios: *mut c_void, w: usize, h: usize) -> bool {
        let mut slot = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        match slot.as_mut() {
            Some(p) => {
                // 槽里若原本是像素帧，把它的缓冲还回池子，再覆盖成 Surface 帧
                let old = std::mem::replace(p, FrameJob::Surface { ios, w, h });
                if let FrameJob::Pixels { data, .. } = old {
                    self.recycle(data);
                }
                false
            }
            None => {
                *slot = Some(FrameJob::Surface { ios, w, h });
                true
            }
        }
    }

    fn take(&self) -> Option<FrameJob> {
        self.pending.lock().unwrap_or_else(|e| e.into_inner()).take()
    }

    fn recycle(&self, data: Vec<u8>) {
        self.spare.lock().unwrap_or_else(|e| e.into_inner()).push(data);
    }

    /// 主线程回调进门第一件事：先放旗再干活。上屏本身要几毫秒到几十毫秒，这期间
    /// 新帧必须能重新派发，否则「画完一帧才允许下一帧进门」会把渲染节奏锁死在主线程速度上。
    fn release(&self) {
        self.dispatched.store(false, Ordering::SeqCst);
    }

    /// 抢派发权。true = 由本线程派发；false = 已有回调在途，它会顺手画掉新帧。
    fn claim(&self) -> bool {
        !self.dispatched.swap(true, Ordering::SeqCst)
    }
}

impl Shared {
    fn emit(&self, kind: &str, text: String) {
        (self.notify)(kind, text);
    }
}

pub struct Player {
    handle: usize, // *mut c_void，存 usize 是为了 Send
    shared: Arc<Shared>,
}

unsafe impl Send for Player {}
unsafe impl Sync for Player {}

/// 【2026-12-15 第二轮 · 呈现同步】几何落地的唯一出口。
/// 所有调用方（网页发布契约 / 窗口缩放 / 缩放停止 / 网页新提交）走同一条路：
///
///   1. 问 `web_stretch::presentation_size()`：网页层此刻是否正被「呈现同步」按
///      `窗口 / 已提交页面 C` 的缩放比拉着？
///        · `Some(C)` → 原生用**同一份 C** 换算内缩量（view.rs::apply_geometry 的
///          `presentation` 参数），视频落在被拉伸的网页透明洞里，与 chrome 严丝合缝；
///        · `None`    → 按实时窗口尺寸直接落地（静止 / 网页层已对齐 / 补偿关闭）。
///   2. 在主线程上就**同步**落地：和 AppKit 改窗口、网页层 transform 在同一个
///      runloop 轮次里，同一次 CA 提交上屏。不在主线程（网页 bridge 线程调 publish）
///      才排队到主线程。
///
/// 以前的「慢一帧 + overscan」（原生按实时尺寸摆、故意排队晚一轮、右/上外扩 16pt）已撤：
/// 只要两边还在用不同的坐标系（实时窗口 vs 旧页面），就永远差一拍；现在网页层和原生
/// 都从同一份已提交尺寸 C 派生，C 一变 `web_stretch::tick_main` 立刻叫这边按新 C 重算。
fn apply_geometry_with(shared: &Arc<Shared>, why: &str) {
    let (l, t, right, b, fw, fh, epoch) = {
        let g = shared.geometry.lock().unwrap();
        match g.insets {
            Some((l, t, right, b)) => (l, t, right, b, g.host_wh.0, g.host_wh.1, g.epoch),
            // 网页还没发布过契约（起播前）：视图隐藏，硬摆没有意义。
            None => return,
        }
    };
    #[cfg(target_os = "macos")]
    let presentation = crate::web_stretch::presentation_size();
    #[cfg(not(target_os = "macos"))]
    let presentation: Option<(f64, f64)> = None;
    let view = Arc::clone(&shared.view);
    let app = shared.app.clone();
    let log_app = shared.app.clone();
    let why = why.to_string();
    let run = move || {
        if view.apply_geometry(l, t, right, b, fw, fh, presentation) {
            let pres = match presentation {
                Some((cw, ch)) => format!("已提交 {cw:.0}×{ch:.0}（拉伸换算）"),
                None => "实时".to_string(),
            };
            crate::bridge::append_line(
                &log_app,
                &format!(
                    "[geom] epoch{epoch} 内缩 l{l:.0} t{t:.0} r{right:.0} b{b:.0} {pres} → 落地（{why}）"
                ),
            );
        }
    };
    if on_main_thread() {
        run();
    } else {
        let _ = app.run_on_main_thread(run);
    }
}

/// 网页层提交了一版新的布局（`web_stretch::tick_main` 发现 C 变了 / 对齐了 / 收摊）：
/// 原生几何跟着同一份 C 重算。只在主线程调用（tick_main 就在主线程）。
#[cfg(target_os = "macos")]
pub fn reapply_presentation(app: &AppHandle) {
    use tauri::Manager;
    let st = app.state::<crate::bridge::AppState>();
    let guard = st.player.lock();
    if let Ok(g) = guard {
        if let Some(p) = g.as_ref() {
            apply_geometry_with(&p.shared, "网页新提交");
        }
    }
}

impl Player {
    /// 建内核并把视图挂到 webview 下面。返回 None 表示内核不可用。
    pub fn new(app: AppHandle, ns_window: *mut c_void, notify: Notify) -> Option<Player> {
        let lib = ffi::load()?;

        // ---- 视图 ----
        #[cfg(target_os = "macos")]
        let (host, webview) = view::MpvView::split_host_and_webview(ns_window);
        #[cfg(not(target_os = "macos"))]
        let (host, webview) = (std::ptr::null_mut(), std::ptr::null_mut());
        let mpv_view = Arc::new(view::MpvView::attach(host, webview)?);

        // ---- 内核 ----
        let h = unsafe { (lib.mpv_create)() };
        if h.is_null() {
            eprintln!("[mpv] mpv_create 失败");
            return None;
        }
        // 方案 B（默认）：把视频视图的 NSView 指针作为 wid 交给 mpv，让它自己出图。
        let wid_mode = use_mpv_vo();
        #[cfg(target_os = "macos")]
        let wid_ptr = if wid_mode { Some(mpv_view.raw_ptr()) } else { None };
        #[cfg(not(target_os = "macos"))]
        let wid_ptr: Option<usize> = None;
        unsafe { Self::apply_options(lib, h, wid_ptr) };
        let rc = unsafe { (lib.mpv_initialize)(h) };
        if rc < 0 {
            eprintln!("[mpv] mpv_initialize 失败: {}", err_str(lib, rc));
            unsafe { (lib.mpv_terminate_destroy)(h) };
            return None;
        }
        // 只订阅 width：height 必然同时变，一次事件里两个值一起读，省一半回调。
        unsafe { (lib.mpv_observe_property)(h, 1, ffi::cstr("width").as_ptr(), MPV_FORMAT_NONE) };
        // 日志：END_FILE 只说「结束了」，说不清「为什么结束」。真正的原因
        // （HTTP 403 / 不支持的编码 / 清单解析失败 / 连接被拒）只在 log message 里。
        // 默认级别 warn：info 会把每一片分片都打一遍，噪声太大。
        // 默认只要 warn。存在 /tmp/kt-mpv-log.flag 时升到 info —— 起播那几秒到底
        // 卡在 ffmpeg 的哪一步（打开清单 / 读分片 / 探测），只有它自己的日志说得清。
        let log_lv = if std::path::Path::new("/tmp/kt-mpv-log.flag").exists() {
            "v"
        } else {
            "warn"
        };
        unsafe { (lib.mpv_request_log_messages)(h, ffi::cstr(log_lv).as_ptr()) };

        // ---- 渲染上下文（在渲染线程里建，见 render_loop）----
        //
        // ⚠️ 不能在这里建。mpv 的 **OpenGL** 渲染上下文要求「创建线程 == 渲染线程」，
        // 在这里（主线程）建出来、跑到渲染线程去用，会在 mpv 建内部纹理时报
        // INVALID_FRAMEBUFFER_OPERATION（原版 MpvPlayer.swift 的注释里写着这条，
        // 它是用 renderQueue.sync 把创建和渲染钉在同一条队列上解决的）。
        // 软件渲染上下文没有这个约束，但两条路统一在渲染线程里建，省得分叉。

        let shared = Arc::new(Shared {
            app,
            notify,
            view: Arc::clone(&mpv_view),
            playing: AtomicBool::new(false),
            got_first: AtomicBool::new(false),
            load_seq: AtomicU64::new(0),
            load_started_ms: AtomicI64::new(0),
            await_start: AtomicBool::new(false),
            tls_hint: AtomicBool::new(false),
            last_w: AtomicI64::new(0),
            last_h: AtomicI64::new(0),
            buf: Mutex::new(Vec::new()),
            gpu: AtomicBool::new(wid_mode),
            geometry: Mutex::new(Geometry {
                insets: None, host_wh: (0.0, 0.0), epoch: 0, resize_seq: 0,
            }),
            applied_options: Mutex::new(std::collections::HashMap::new()),
            frames: FrameSlot::new(),
            pending_first: AtomicBool::new(false),
        });

        let player = Player { handle: h as usize, shared: Arc::clone(&shared) };

        // 事件线程
        {
            let shared = Arc::clone(&shared);
            let handle = player.handle;
            std::thread::Builder::new()
                .name("nemo.mpv.events".into())
                .spawn(move || event_loop(handle, shared))
                .ok();
        }
        if wid_mode {
            // B 路：mpv 每次起播/换台都可能新建一个 NSWindow；没有回调可挂，100ms 轮询一次，
            // 让 view::sync_mpv_window 把它收编成主窗口的子窗口并摆到视频区（双窗合一）。
            {
                let shared = Arc::clone(&shared);
                std::thread::Builder::new()
                    .name("nemo.mpv.surface".into())
                    .spawn(move || {
                        let enabled = std::env::var("NEMO_NO_SYNC").is_err();
                        loop {
                            std::thread::sleep(Duration::from_millis(100));
                            if !enabled {
                                continue;
                            }
                            let view = Arc::clone(&shared.view);
                            let app = shared.app.clone();
                            let _ = app.run_on_main_thread(move || {
                                view.sync_mpv_window();
                            });
                        }
                    })
                    .ok();
            }
            crate::bridge::append_line(
                &shared.app,
                "[mpv] 出图方式 = mpv 原生 VO（vo=gpu-next / gpu-context=macvk / wid=视频视图）· 离屏渲染线程不启动",
            );
        } else {
            // 渲染线程（旧路：render API + 离屏 GL + 读回 + set_pixels）
            let shared = Arc::clone(&shared);
            let handle = player.handle;
            std::thread::Builder::new()
                .name("nemo.mpv.render".into())
                .spawn(move || render_loop(handle, shared))
                .ok();
        }

        Some(player)
    }

    /// 软件渲染上下文能用的 hwdec。
    ///
    /// **这是本轮「有声音没画面」的根因**：网页每次开播都会发 `setopt hwdec=videotoolbox`，
    /// 而我们的渲染路径是 `vo=libmpv` + **软件** render context（`MPV_RENDER_API_TYPE_SW`）。
    /// 纯 `videotoolbox` 解出来的帧在 GPU 显存里，软件上下文取不到 —— 运行中把 hwdec
    /// 改成它，视频链当场废掉，音频继续走，表现就是「有声音没画面」。
    ///
    /// 实测（2026-12-13，湖南卫视 4K HEVC 25fps，同一路流，12 秒窗口）：
    ///   hwdec=videotoolbox       → hwdec-current=no，154 帧（≈13fps，纯软解）
    ///   hwdec=videotoolbox-copy  → hwdec-current=videotoolbox-copy，268 帧（≈22fps）
    /// copy-back 模式会把帧下载回系统内存，软件上下文才吃得下。
    ///
    /// `no` / 空 原样保留（用户主动关硬解的调试场景）；未知值不动，交回 mpv 判断。
    /// Swift 版没有这个映射，是因为它的渲染上下文是 GPU（NSOpenGL + FBO），
    /// videotoolbox 帧本来就放得进去 —— 移植到软件渲染后必须补这一步。
    fn sw_render_hwdec(v: &str) -> &str {
        match v.trim() {
            "videotoolbox" | "auto" | "auto-safe" | "auto-copy" => "videotoolbox-copy",
            other => other,
        }
    }

    /// 选项逐条对齐 Swift 的 `setupMPV()`。注释保留，因为每一条都对应一次实测故障。
    unsafe fn apply_options(lib: &'static Lib, h: *mut c_void, wid_ptr: Option<usize>) {
        let set = |k: &str, v: &str| {
            let (ck, cv) = (ffi::cstr(k), ffi::cstr(v));
            let rc = unsafe { (lib.mpv_set_option_string)(h, ck.as_ptr(), cv.as_ptr()) };
            if rc < 0 {
                eprintln!("[mpv] set_option {k}={v} 失败: {}", err_str(lib, rc));
            }
        };
        match wid_ptr {
            // 方案 B：mpv 自己往我们的视频 NSView 里出图（Metal 层由 macvk 建在视图里）。
            // wid 在 macOS 上就是 NSView 指针；必须在 mpv_initialize 之前设好。
            Some(ptr) => {
                // mpv 0.42 的 vo=gpu 已是 gpu-next 的别名，且只认 vulkan 后端（macOS 靠
                // MoltenVK 提供 ICD）。gpu-context=macvk 是它的 Metal 上下文。
                // 注意：mpv 的 macOS VO 不读 wid，照样自建独立窗口；由 view::sync_mpv_window
                // 把那个窗口收编成主窗口的子窗口（双窗合一，2026-12-18）。
                set("vo", "gpu-next");
                set("gpu-context", "macvk");
                set("wid", &ptr.to_string());
                // 固定标题当识别标记 + 不要 mpv 自己的标题栏/圆角
                set("title", "小丑鱼·画面");
                set("border", "no");
            }
            // 方案 A（旧路）：vo=libmpv 是 render API 的前提
            None => set("vo", "libmpv"),
        }
        // idle=yes 让 END_FILE 之后句柄还活着，可以继续 loadfile 下一个台，不用重建内核。
        set("idle", "yes");
        set("keep-open", "no");
        set("terminal", "no");
        // 环境变量 NEMO_HWDEC=no 可强制软解（调试 interop 问题时用）
        let hwdec = std::env::var("NEMO_HWDEC").unwrap_or_else(|_| "videotoolbox".into());
        // 先按「GPU 渲染」的原样写进去（videotoolbox = 零拷贝进显存，原版就是这么设的）。
        // 万一 GPU 上下文建不起来，渲染线程会立刻改成 copy-back —— 那件事必须发生在
        // 任何一条流被加载之前，所以它紧跟上下文初始化，不等到第一次 play。
        // 见 `render_loop` 里 `gpu == false` 的兜底分支。
        set("hwdec", &hwdec);
        set("audio-client-name", "小丑鱼");
        set("cache", "yes");
        set("demuxer-max-bytes", "48MiB");
        set("network-timeout", "15");
        // 咪咕 GSLB 会 302 到多个边缘节点，部分边缘是死的（404/无响应）——
        // 一次请求撞上就整场失败。开 ffmpeg 层自动重连，让播放器自己换边重试。
        //
        // 【`live_start_index=-1` 试过又撤了，2026-12-14】留个记录，别再来一遍：
        //   现象：ffmpeg 的 HLS demuxer 默认从倒数第三片起播，抓 http 访问日志看是
        //        默认拉 3 个分片、`-1` 只拉 1 个 —— 看上去像白等两片。
        //   于是用真机同一条 4K 流（浙江卫视4K，3.5MB/片）做了限速 A/B
        //   （`probe_live_edge`，服务端记实际发送字节）：
        //        · 默认 → 读走 5.0MB（s2 部分 + s3 部分）  首帧中位 211ms
        //        · -2   → 读走 4.5MB                      首帧中位 225ms
        //        · -1   → 读走 3.7MB（整片）               首帧中位 198ms
        //   字节确实少了 26%，首帧只快 **13ms（6%）**。原因：多出来的那一片是
        //   `http_multiple=1` **并发预取**的，根本不在首帧的关键路径上。
        //   代价倒是实的：`-1` 从最后一整片起播 = 前向缓冲为零，且第三方直链的
        //   末片有可能是还在写的半成品。收益 13ms 换这两个风险不值，故撤回默认值。
        set(
            "demuxer-lavf-o",
            &format!(
                "reconnect_streamed=1,reconnect_delay_max=3,http_multiple=1{}",
                // 诊断开关（2026-12-14）：`NEMO_LIVE_INDEX=-1` 让 ffmpeg 从**最后一片**
                // 起播而不是默认的倒数第三片。真机观察：芒果 4K 首次切台稳定 5.5 秒，
                // 而同一个台回切只要 0.5 秒 —— 怀疑就是这几片的前向下载。
                // 之前用本地限速服务测过「只省 13ms」，但那是带宽不受限的场景，
                // 真实 CDN 上每一片要走 3.4MB，值得在这个开关下重测一次。
                std::env::var("NEMO_LIVE_INDEX")
                    .ok()
                    .map(|v| format!(",live_start_index={}", v.trim()))
                    .unwrap_or_default()
            ),
        );
        // 不少 IPTV 源站按 UA 挑人，装成常见播放器更稳
        set("ytdl", "no");
        set(
            "user-agent",
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 \
             (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
        );
    }

    pub fn play(&self, url: &str) {
        let lib = match ffi::load() {
            Some(l) => l,
            None => return,
        };
        let h = self.handle as *mut c_void;
        // 换台：清去重，等第一帧再替换画面（不再先隐藏，见下方注释）
        self.shared.playing.store(true, Ordering::SeqCst);
        self.shared.got_first.store(false, Ordering::SeqCst);
        // 上一台还没来得及上屏的那一格首帧要一并作废（2026-12-14 加「最新帧优先」时补）：
        // 留着它，新台的第一帧会被当成「已经揭过盖」，视图就一直 hidden。
        self.shared.pending_first.store(false, Ordering::SeqCst);
        self.shared
            .load_started_ms
            .store(crate::bridge::now_ms() as i64, Ordering::SeqCst);
        self.shared.tls_hint.store(false, Ordering::SeqCst);
        self.shared.await_start.store(true, Ordering::SeqCst);
        self.shared.last_w.store(0, Ordering::SeqCst);
        self.shared.last_h.store(0, Ordering::SeqCst);
        // 【2026-12-14 改：换台不再先把画面抠掉】
        // 原来这里立刻 `set_hidden(true)`，等新台首帧再亮出来 —— 那几百毫秒就是用户
        // 说的「切换瞬间闪黑」。现在保留上一台最后一帧，由网页的「正在连接…」角标
        // 表示正在换，新首帧到了直接替换画面（硬切，和原版换台的观感一致）。
        // 真失败（END_FILE 非 STOP）那条路仍然会隐藏，见 `action != Silent` 分支。

        // 把真正交给 mpv 的地址记下来：界面上「播不了」时，第一个要回答的问题就是
        // 「它到底拿到了什么地址」——相对路径 / 被改写的 /ysp / 带错协议，只有这里看得见。
        crate::bridge::append_line(&self.shared.app, &format!("[mpv] loadfile {url}"));

        let (a, b, c) = (ffi::cstr("loadfile"), ffi::cstr(url), ffi::cstr("replace"));
        let argv: [*const std::ffi::c_char; 4] = [a.as_ptr(), b.as_ptr(), c.as_ptr(), std::ptr::null()];
        let rc = unsafe { (lib.mpv_command)(h, argv.as_ptr()) };
        if rc < 0 {
            let msg = err_str(lib, rc);
            eprintln!("[mpv] loadfile 失败: {msg}");
            self.shared.emit("fail", msg);
            return;
        }
        self.arm_load_timeout();
    }

    /// 15 秒没有首帧就报一次失败。
    ///
    /// Swift 版有这件事（`MpvPlayer.swift` 的 `loadTimeout`，12 秒），移植时漏了。漏掉的代价：
    /// 一条连得上但一直不上画面的源，会让网页的「正在连接…」永远挂着 —— 用户拿不到
    /// 任何可行动的反馈，只能自己猜是网、是源、还是应用坏了。
    ///
    /// 与 Swift 版的两处**刻意不同**：
    ///   1. 12 秒 → 15 秒。实测央视频中继某次冷启动 10.8 秒才出首帧（2026-12-13 真机日志），
    ///      12 秒只留 1.2 秒余量，会把「慢但能播」的台误判成失败。
    ///   2. 超时**不掐播放**（不置 playing=false、不隐藏视图）。Swift 版超时会 `stop`，
    ///      这里如果照做，一条 16 秒才出画面的台会被自己掐死；现在的做法是只报事实，
    ///      真出画面时 `firstframe` 会把提示清掉 —— 误判可以自愈。
    fn arm_load_timeout(&self) {
        let seq = self.shared.load_seq.fetch_add(1, Ordering::SeqCst) + 1;
        let shared = Arc::clone(&self.shared);
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(15));
            if shared.load_seq.load(Ordering::SeqCst) != seq {
                return; // 又换台了，这次等待作废
            }
            if shared.got_first.load(Ordering::SeqCst) {
                return; // 已经出画面了
            }
            crate::bridge::append_line(
                &shared.app,
                &format!("[mpv] loadfile 后 15 秒没有首帧（load_seq={seq}），报失败但不掐流"),
            );
            shared.emit(
                "fail",
                "15 秒内没有出画面——源站可能已下线、限速，或这条线路当前拥堵。".to_string(),
            );
        });
    }

    pub fn stop(&self) {
        self.shared.playing.store(false, Ordering::SeqCst);
        // 落一行：`stop` 是「播放中 → 变黑」最快的路径（网页 resetPlayer / 切外部播放器都走它），
        // 而它会顺手把 render_loop 停摆。没有这一行时，「开机自动播的那个台一直黑」
        // 在 tick.log 里看不出任何痕迹 —— 只有一条 loadfile，然后什么都没有。
        crate::bridge::append_line(&self.shared.app, "[mpv] stop（渲染随之停摆）");
        self.command(&["stop"]);
    }

    pub fn set_paused(&self, paused: bool) {
        let lib = match ffi::load() {
            Some(l) => l,
            None => return,
        };
        let v = ffi::cstr(if paused { "yes" } else { "no" });
        unsafe { (lib.mpv_set_property_string)(self.handle as *mut c_void, ffi::cstr("pause").as_ptr(), v.as_ptr()) };
    }

    pub fn set_volume(&self, volume: f64) {
        let lib = match ffi::load() {
            Some(l) => l,
            None => return,
        };
        let v = ffi::cstr(&format!("{volume:.1}"));
        unsafe {
            (lib.mpv_set_property_string)(self.handle as *mut c_void, ffi::cstr("volume").as_ptr(), v.as_ptr())
        };
    }

    /// 渲染器是不是 GPU。
    ///
    /// 网页要用它决定画质档怎么下发（2026-12-14）：
    ///   · GPU → mpv 原生参数（`deband` / `scale` / `sigmoid-upscaling` / `sharpen`），
    ///     那是**着色器**，跑在缩放之后、在显卡上，和原版一模一样，几乎不花时间；
    ///   · 软件 → 仍然是 `vf=lavfi=[deband…]`，CPU 上按 2160p 处理，约 48ms/帧。
    /// 让网页猜（比如「有内嵌内核就是 GPU」）会猜错：GPU 上下文可能建不起来而回退。
    pub fn is_gpu(&self) -> bool {
        self.shared.gpu.load(Ordering::SeqCst)
    }

    /// 画质档位的落地口：网页 `setopt` 传什么就设什么。
    /// key 只允许字母/数字/连字符 —— 防止网页侧拼出注入式的属性名。
    ///
    /// **值没变就不下发**（2026-12-13）。网页每次换台都会把整套画质档位重发一遍
    /// （`mpvPlay()` 里的 `applyVideoQuality()`），一次 7~9 条。其中 `hwdec`、
    /// `scale`/`cscale`/`dscale`、`deband` 这些每设一次都会让 mpv **重建视频链**
    /// （关解码器 → 关 vo → 重新协商格式）。插播在刚 loadfile 之后，正好压在最贵的
    /// 那段时间上，等于给每次换台额外加了几百毫秒的抖动。
    ///
    /// 换台后 mpv 确实会把部分属性回落（网页注释里写了这一点），所以不能整段跳过；
    /// 只跳过「值与我们上次成功下发的完全一致」的那些 —— 回落了的属性值必然不同。
    pub fn set_option(&self, key: &str, value: &str) -> Result<(), String> {
        if key.is_empty() || !key.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
            return Err("bad key".into());
        }
        let lib = ffi::load().ok_or("内核不可用")?;
        // 网页按「GPU 渲染内核」的习惯发 hwdec=videotoolbox：
        //   · GPU 上下文里原样可以，显存零拷贝，画质档的着色器才吃得到帧；
        //   · 软件上下文里必须落到 copy-back，否则视频链会被改死（见 sw_render_hwdec）。
        // 判据是渲染线程写好的 `shared.gpu`，不是猜。
        let gpu = self.shared.gpu.load(Ordering::SeqCst);
        let value = if key == "hwdec" && !gpu { Self::sw_render_hwdec(value) } else { value };
        {
            let mut applied = self.shared.applied_options.lock().unwrap();
            if applied.get(key).map(String::as_str) == Some(value) {
                return Ok(());
            }
            applied.insert(key.to_string(), value.to_string());
        }
        let (ck, cv) = (ffi::cstr(key), ffi::cstr(value));
        let rc = unsafe {
            (lib.mpv_set_property_string)(self.handle as *mut c_void, ck.as_ptr(), cv.as_ptr())
        };
        if rc < 0 {
            return Err(err_str(lib, rc));
        }
        Ok(())
    }

    /// 画面视图搬家（画中画 / 归还主窗口）。
    ///
    /// 参数是裸指针转成的 `usize`：`*mut c_void` 不是 Send，进不了
    /// `run_on_main_thread` 的闭包。指针本身由 bridge 在**主线程已有的**
    /// 窗口对象上取到，这里只负责把它送到主线程执行（NSView 操作必须主线程）。
    pub fn reattach_view(&self, host_ptr: usize, below: usize) {
        let view = Arc::clone(&self.shared.view);
        let app = self.shared.app.clone();
        let log_app = app.clone();
        let _ = app.run_on_main_thread(move || {
            let ok = view.reattach(
                host_ptr as *mut std::ffi::c_void,
                below as *mut std::ffi::c_void,
            );
            crate::bridge::append_line(&log_app, &format!("[pip] 视图搬家落地 ok={ok}"));
        });
    }

    /// 【契约入口 · 网页唯一能调的几何接口】发布一份新几何。
    ///
    /// 网页只在**布局形状变化**时调（#screen 尺寸变：影院/侧栏/全屏/画中画归位）。
    /// 纯窗口缩放不会调这里——原生 Resized 自己跟手（见 main.rs），零跨桥、零延迟。
    /// `epoch` 由网页单调递增；收到旧 epoch 直接丢弃（乱序的迟到消息不能覆盖新布局）。
    pub fn publish(&self, l: f64, t: f64, right: f64, b: f64, host_w: f64, host_h: f64, epoch: u64) {
        {
            let mut g = self.shared.geometry.lock().unwrap();
            if epoch < g.epoch {
                // 迟到的旧契约：布局已经往前走了，忽略。
                return;
            }
            g.insets = Some((l, t, right, b));
            g.host_wh = (host_w, host_h);
            g.epoch = epoch;
        }
        // 布局形状变化 = 几何真的换了 → 精确落地（presentation 由当前网页层状态决定）。
        self.apply_geometry("网页发布契约");
    }

    /// 兼容旧桥接：不带 epoch 的 rect 消息当作 epoch+1 处理。
    /// 新网页请用 publish；保留它是为了不破坏还没升级的 web 资源。
    pub fn set_rect(&self, l: f64, t: f64, right: f64, b: f64, host_w: f64, host_h: f64) {
        let epoch = self.shared.geometry.lock().unwrap().epoch + 1;
        self.publish(l, t, right, b, host_w, host_h, epoch);
    }

    /// 【落地出口 · 原生唯一几何出口】把当前契约落到视图上。
    ///
    /// 没有模式分支：是否按「已提交页面尺寸 C」换算由 `apply_geometry_with` 里问
    /// `web_stretch::presentation_size()` 决定（网页层被拉伸时用 C，否则用实时窗口）。
    /// 底板与视频在 `view::apply_geometry` 里用同一个 CATransaction 落地——
    /// 这是"黑块不再抢跑"的结构性保证，不再依赖任何一处 autoresizingMask。
    fn apply_geometry(&self, why: &str) {
        apply_geometry_with(&self.shared, why);
    }

    /// 窗口缩放事件入口（main.rs 调）：拖动期间按「网页已提交的那一版布局」同步落地 ——
    /// 网页层被拉伸成什么样，视频就按同一个拉伸比落进它的透明洞里（见 web_stretch.rs）。
    /// 停止后由原生自己 debounce 180ms 再补一次实时几何（幂等兜底，防停在拉伸态）。
    pub fn on_window_resized(&self) {
        let seq = {
            let mut g = self.shared.geometry.lock().unwrap();
            g.resize_seq = g.resize_seq.wrapping_add(1);
            g.resize_seq
        };
        self.apply_geometry("窗口缩放");

        let shared = Arc::clone(&self.shared);
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(RESIZE_SETTLE_MS));
            // 只有"最后一次 resize"才收尾；拖动中来的那些线程自动作废。
            let latest = shared.geometry.lock().unwrap().resize_seq;
            if latest == seq {
                apply_geometry_with(&shared, "缩放停止");
            }
        });
    }

    /// 画中画窗口缩放：铺满宿主。reason 同上 —— 视频视图不再有 autoresizingMask，
    /// 画中画那边没有内缩量可依，只能按 host bounds 直接铺。
    pub fn fit_host(&self) {
        let view = Arc::clone(&self.shared.view);
        let app = self.shared.app.clone();
        let log_app = self.shared.app.clone();
        let run = move || {
            if view.fit_host() {
                crate::bridge::append_line(&log_app, "[rect] 画中画窗口缩放 → 铺满宿主");
            }
        };
        let _ = app.run_on_main_thread(run);
    }

    /// 面板打开时主动要一次快照（**不去重**）。
    ///
    /// 为什么不能只靠推送：换台时网页会把 `window.__mpvMedia` 清空，而 mpv 对
    /// **相同分辨率**的新流不会再发 width 变化通知 —— 推送链一断，面板就永远
    /// 写着「等待流解析…」（2026-12-13 用户实测报障的根因）。
    pub fn send_media_snapshot(&self) {
        let info = self.read_media_info().unwrap_or_default();
        self.shared.emit("media", serde_json::to_string(&info).unwrap_or_else(|_| "{}".into()));
    }

    fn command(&self, args: &[&str]) {
        let lib = match ffi::load() {
            Some(l) => l,
            None => return,
        };
        let owned: Vec<_> = args.iter().map(|s| ffi::cstr(s)).collect();
        let mut argv: Vec<*const std::ffi::c_char> = owned.iter().map(|c| c.as_ptr()).collect();
        argv.push(std::ptr::null());
        unsafe { (lib.mpv_command)(self.handle as *mut c_void, argv.as_ptr()) };
    }

    // ---------------- 读数 ----------------

    fn prop_i64(&self, name: &str) -> Option<i64> {
        let lib = ffi::load()?;
        let mut v: i64 = 0;
        let rc = unsafe {
            (lib.mpv_get_property)(
                self.handle as *mut c_void,
                ffi::cstr(name).as_ptr(),
                MPV_FORMAT_INT64,
                &mut v as *mut i64 as *mut c_void,
            )
        };
        (rc >= 0).then_some(v)
    }

    fn prop_f64(&self, name: &str) -> Option<f64> {
        let lib = ffi::load()?;
        let mut v: f64 = 0.0;
        let rc = unsafe {
            (lib.mpv_get_property)(
                self.handle as *mut c_void,
                ffi::cstr(name).as_ptr(),
                MPV_FORMAT_DOUBLE,
                &mut v as *mut f64 as *mut c_void,
            )
        };
        (rc >= 0).then_some(v)
    }

    /// 读一个 mpv 属性/选项的当前值。给冒烟探针用。
    ///
    /// 为什么需要"读"而不是只"写"：写进去不报错，不等于它被采纳。
    /// 画质三档那次翻车就是这类 —— `scale`/`deband` 写进去 rc=0，软件渲染器压根不读，
    /// 界面上什么都不会说。判据必须能回读，才能分清"设成功了"和"生效了"。
    pub fn get_option(&self, key: &str) -> Option<String> {
        self.prop_string(key)
    }

    fn prop_string(&self, name: &str) -> Option<String> {
        let lib = ffi::load()?;
        let p = unsafe {
            (lib.mpv_get_property_string)(self.handle as *mut c_void, ffi::cstr(name).as_ptr())
        };
        if p.is_null() {
            return None;
        }
        let s = unsafe { CStr::from_ptr(p) }.to_string_lossy().into_owned();
        unsafe { (lib.mpv_free)(p as *mut c_void) };
        Some(s)
    }

    /// 画面参数：mpv 渲在自己的图层里，网页的 `videoWidth` 恒为 0，
    /// 流信息面板的读数只能从这里送回去。
    fn read_media_info(&self) -> Option<Map<String, Value>> {
        let w = self.prop_i64("width").filter(|v| *v > 0)?;
        let h = self.prop_i64("height").filter(|v| *v > 0)?;
        let mut info = Map::new();
        info.insert("w".into(), Value::from(w));
        info.insert("h".into(), Value::from(h));
        if let Some(fmt) = self.prop_string("video-format") {
            info.insert("fmt".into(), Value::from(fmt));
        }
        if let Some(pix) = self.prop_string("video-params/pixelformat") {
            info.insert("pix".into(), Value::from(pix));
        }
        // container-fps 优先，缺失时退到 estimated-vf-fps（部分直播流只有后者）
        if let Some(f) = self.prop_f64("container-fps").or_else(|| self.prop_f64("estimated-vf-fps")) {
            if f.is_finite() && f > 0.0 {
                info.insert("fps".into(), Value::from((f * 100.0).round() / 100.0));
            }
        }
        if let Some(b) = self.prop_f64("video-bitrate") {
            if b.is_finite() && b > 0.0 {
                info.insert("kbps".into(), Value::from((b / 1000.0).round() as i64));
            }
        }
        let pos = self.prop_f64("time-pos").filter(|v| v.is_finite() && *v >= 0.0);
        if let Some(p) = pos {
            info.insert("pos".into(), Value::from(p));
        }
        if let Some(d) = self.prop_f64("duration") {
            if d.is_finite() && d > 0.0 {
                info.insert("dur".into(), Value::from(d));
            }
        }
        // buf = demuxer-cache-time − time-pos（与网页侧的「缓冲」语义一致）
        if let (Some(ct), Some(p)) = (self.prop_f64("demuxer-cache-time"), pos) {
            let ahead = ct - p;
            if ahead.is_finite() && ahead >= 0.0 {
                info.insert("buf".into(), Value::from(ahead));
            }
        }
        Some(info)
    }

}

fn err_str(lib: &'static Lib, rc: i32) -> String {
    unsafe {
        let p = (lib.mpv_error_string)(rc);
        if p.is_null() {
            format!("rc={rc}")
        } else {
            CStr::from_ptr(p).to_string_lossy().into_owned()
        }
    }
}

// ---------------- 事件线程 ----------------

/// END_FILE 之后该往网页发什么。
///
/// 抽成纯函数 + 单测，是因为这条判断错了**不会报错**：只是给正在播的画面
/// 盖一层「播放已结束」，或者在换台时把刚亮起的视图重新隐藏。靠人眼发现
/// 的代价是一次发版（2026-12-13 就是这么发现的）。
#[derive(Debug, PartialEq, Eq)]
enum EndAction {
    /// 真失败（reason=ERROR），要把 mpv 的错误串送到网页
    Failed,
    /// 流真的放完了（reason=EOF）
    Ended,
    /// 我们自己停的 / 退出 / 清单展开 —— 什么都不说
    Silent,
}

fn classify_end(reason: c_int) -> EndAction {
    match reason {
        MPV_END_FILE_REASON_ERROR => EndAction::Failed,
        MPV_END_FILE_REASON_EOF => EndAction::Ended,
        // STOP / QUIT / REDIRECT，以及将来新增的未知值：一律当「不是播完了」。
        // 未知值向静默侧兜底 —— 宁可少报一次「已结束」，也不能误报一次。
        _ => EndAction::Silent,
    }
}

fn end_reason_label(reason: c_int) -> &'static str {
    match reason {
        MPV_END_FILE_REASON_EOF => "EOF",
        MPV_END_FILE_REASON_STOP => "STOP(自己停/换台)",
        MPV_END_FILE_REASON_QUIT => "QUIT(退出)",
        MPV_END_FILE_REASON_ERROR => "ERROR",
        MPV_END_FILE_REASON_REDIRECT => "REDIRECT(清单展开)",
        _ => "UNKNOWN",
    }
}

/// 读一个 mpv 给的 C 字符串。空指针返回空串 —— 日志字段允许为空。
unsafe fn cstr_string(p: *const std::os::raw::c_char) -> String {
    if p.is_null() {
        return String::new();
    }
    unsafe { std::ffi::CStr::from_ptr(p) }.to_string_lossy().into_owned()
}

fn event_loop(handle: usize, shared: Arc<Shared>) {
    let Some(lib) = ffi::load() else { return };
    let h = handle as *mut c_void;
    // 这里没有 Player 句柄，读属性用一份临时视图
    let reader = RawProps { h, lib };

    loop {
        let ev = unsafe { (lib.mpv_wait_event)(h, -1.0) };
        if ev.is_null() {
            break;
        }
        let ev = unsafe { &*ev };
        match ev.event_id {
            MPV_EVENT_NONE => continue,
            MPV_EVENT_SHUTDOWN => break,
            MPV_EVENT_LOG_MESSAGE => {
                // 「点了没画面」的唯一现场。落进 tick.log，因为 .app 的 stderr 没人看得到。
                if !ev.data.is_null() {
                    let lm = unsafe { &*(ev.data as *const ffi::MpvEventLogMessage) };
                    let text = unsafe { cstr_string(lm.text) };
                    let level = unsafe { cstr_string(lm.level) };
                    let text = text.trim();
                    if !text.is_empty() {
                        // TLS/证书类失败留痕：END_FILE 那边只会说 "loading failed"，
                        // 真原因（SSL connect error / certificate）只有 log message 有。
                        let low = text.to_ascii_lowercase();
                        if low.contains("ssl") || low.contains("tls") || low.contains("certificate") {
                            shared.tls_hint.store(true, Ordering::SeqCst);
                        }
                        crate::bridge::append_line(
                            &shared.app,
                            &format!("[mpv/{}] {}", if level.is_empty() { "?" } else { level.trim() }, text),
                        );
                    }
                }
            }
            MPV_EVENT_START_FILE => {
                shared.await_start.store(false, Ordering::SeqCst);
                // 换台耗时三段里的第一段：loadfile 命令发出 → mpv 开始打开文件。
                // 正常情况下十几毫秒，超过 100ms 说明事件循环或线程被占住了。
                let since = crate::bridge::now_ms() - shared.load_started_ms.load(Ordering::SeqCst) as f64;
                crate::bridge::append_line(&shared.app, &format!("[mpv] start-file +{since:.0}ms"));
            }
            MPV_EVENT_FILE_LOADED => {
                // 第二段：START_FILE → 解复用器就绪（HLS 的清单 + 首个分片已经吃到）。
                // 这一段基本就是**网络 + 中继**：冷启动一个台，/ysp 要去央视频取清单，
                // 实测 0.5~0.75 秒。切台慢的账要对在这里，不能算到解码头上。
                let since = crate::bridge::now_ms() - shared.load_started_ms.load(Ordering::SeqCst) as f64;
                crate::bridge::append_line(&shared.app, &format!("[mpv] file-loaded +{since:.0}ms"));
            }
            MPV_EVENT_END_FILE => {
                let (reason, code) = unsafe {
                    if ev.data.is_null() {
                        (-1, 0)
                    } else {
                        let ef = &*(ev.data as *const MpvEventEndFile);
                        (ef.reason as c_int, ef.error)
                    }
                };
                let action = classify_end(reason);
                // 每条 END_FILE 都落盘：换台黑屏、「播放已结束」误报、真断流，
                // 这三件事在这一行的 reason 上直接分得清。.app 的 stderr 没人看得见，
                // tick.log 是唯一现场。
                crate::bridge::append_line(
                    &shared.app,
                    &format!(
                        "[mpv] end-file reason={}{}",
                        end_reason_label(reason),
                        if action == EndAction::Failed {
                            format!(" err={}", err_str(lib, code))
                        } else {
                            String::new()
                        }
                    ),
                );
                // 只有「真放完了」和「真失败」才动状态。
                // STOP 是 loadfile 换台 / stop 命令触发的，QUIT 是退出，
                // REDIRECT 是 m3u 清单被摊平 —— 都不是「这个台没数据了」。
                // 2026-12-13 回归事故：这里原先「只要不是 ERROR 就发 ended」，
                // 于是每次换台都会给新台盖一层「播放已结束」，并把刚亮起来的
                // 画面重新隐藏（播放视图 hidden=true，一帧都不上新台）。
                if action != EndAction::Silent {
                    shared.playing.store(false, Ordering::SeqCst);
                    let view = Arc::clone(&shared.view);
                    let app = shared.app.clone();
                    let _ = app.run_on_main_thread(move || view.set_hidden(true));
                    if action == EndAction::Ended {
                        shared.emit("ended", String::new());
                    } else if shared.tls_hint.load(Ordering::SeqCst) {
                        // 文案里必须出现 SSL/TLS 字样：网页侧靠它决定「换 http 再试一次」。
                        crate::bridge::append_line(&shared.app, "[mpv] fail: SSL/TLS 握手失败");
                        shared.emit(
                            "fail",
                            "SSL/TLS 握手失败：这条 https 线路的证书或协议版本不被接受。".to_string(),
                        );
                    } else {
                        let msg = err_str(lib, code);
                        crate::bridge::append_line(&shared.app, &format!("[mpv] fail: {msg}"));
                        shared.emit("fail", msg);
                    }
                }
            }
            MPV_EVENT_VIDEO_RECONFIG => {
                if let Some(info) = reader.media_info() {
                    let w = info.get("w").and_then(|v| v.as_i64()).unwrap_or(0);
                    let hh = info.get("h").and_then(|v| v.as_i64()).unwrap_or(0);
                    if w != shared.last_w.load(Ordering::SeqCst)
                        || hh != shared.last_h.load(Ordering::SeqCst)
                    {
                        shared.last_w.store(w, Ordering::SeqCst);
                        shared.last_h.store(hh, Ordering::SeqCst);
                        shared.emit(
                            "media",
                            serde_json::to_string(&info).unwrap_or_else(|_| "{}".into()),
                        );
                    }
                }
                // 方案 B（mpv 原生 VO）：没有渲染线程去「看第一帧像素」，首帧时刻取
                // 「VO 已配置 + 有画面尺寸 + START_FILE 已过」这个组合。
                if use_mpv_vo()
                    && shared.playing.load(Ordering::SeqCst)
                    && !shared.await_start.load(Ordering::SeqCst)
                    && !shared.got_first.load(Ordering::SeqCst)
                    && reader.string("vo-configured").as_deref() == Some("yes")
                    && reader.i64("width").unwrap_or(0) > 0
                {
                    shared.got_first.store(true, Ordering::SeqCst);
                    let since = crate::bridge::now_ms()
                        - shared.load_started_ms.load(Ordering::SeqCst) as f64;
                    let hwd = reader.string("hwdec-current").unwrap_or_else(|| "?".into());
                    let interop = reader.string("hwdec-interop").unwrap_or_default();
                    crate::bridge::append_line(
                        &shared.app,
                        &format!(
                            "[mpv] 首帧（mpv 原生 VO） loadfile 后 {since}ms · hwdec={hwd} interop={interop}"
                        ),
                    );
                    let view = Arc::clone(&shared.view);
                    let app = shared.app.clone();
                    let _ = app.clone().run_on_main_thread(move || {
                        view.set_hidden(false);
                        crate::bridge::append_line(
                            &app,
                            &format!("[mpv] 首帧已上屏（mpv VO） · 视图 {}", view.debug_state()),
                        );
                    });
                    shared.emit("firstframe", String::new());
                }
            }
            MPV_EVENT_PROPERTY_CHANGE => {
                if let Some(info) = reader.media_info() {
                    let w = info.get("w").and_then(|v| v.as_i64()).unwrap_or(0);
                    let hh = info.get("h").and_then(|v| v.as_i64()).unwrap_or(0);
                    if w != shared.last_w.load(Ordering::SeqCst)
                        || hh != shared.last_h.load(Ordering::SeqCst)
                    {
                        shared.last_w.store(w, Ordering::SeqCst);
                        shared.last_h.store(hh, Ordering::SeqCst);
                        shared.emit(
                            "media",
                            serde_json::to_string(&info).unwrap_or_else(|_| "{}".into()),
                        );
                    }
                }
            }
            _ => {}
        }
    }
}

/// 事件线程里读属性用的极简句柄（Player 不可 Clone，但接口只有这几条）。
struct RawProps {
    h: *mut c_void,
    lib: &'static Lib,
}

impl RawProps {
    fn f64(&self, name: &str) -> Option<f64> {
        let mut v: f64 = 0.0;
        let rc = unsafe {
            (self.lib.mpv_get_property)(
                self.h,
                ffi::cstr(name).as_ptr(),
                MPV_FORMAT_DOUBLE,
                &mut v as *mut f64 as *mut c_void,
            )
        };
        (rc >= 0).then_some(v)
    }

    fn i64(&self, name: &str) -> Option<i64> {
        let mut v: i64 = 0;
        let rc = unsafe {
            (self.lib.mpv_get_property)(
                self.h,
                ffi::cstr(name).as_ptr(),
                MPV_FORMAT_INT64,
                &mut v as *mut i64 as *mut c_void,
            )
        };
        (rc >= 0).then_some(v)
    }

    fn string(&self, name: &str) -> Option<String> {
        let p = unsafe { (self.lib.mpv_get_property_string)(self.h, ffi::cstr(name).as_ptr()) };
        if p.is_null() {
            return None;
        }
        let s = unsafe { CStr::from_ptr(p) }.to_string_lossy().into_owned();
        unsafe { (self.lib.mpv_free)(p as *mut c_void) };
        Some(s)
    }

    fn media_info(&self) -> Option<Map<String, Value>> {
        let w = self.i64("width").filter(|v| *v > 0)?;
        let h = self.i64("height").filter(|v| *v > 0)?;
        let mut info = Map::new();
        info.insert("w".into(), Value::from(w));
        info.insert("h".into(), Value::from(h));
        if let Some(f) = self.string("video-format") {
            info.insert("fmt".into(), Value::from(f));
        }
        if let Some(f) = self.f64("container-fps").or_else(|| self.f64("estimated-vf-fps")) {
            if f.is_finite() && f > 0.0 {
                info.insert("fps".into(), Value::from((f * 100.0).round() / 100.0));
            }
        }
        Some(info)
    }
}

// ---------------- 渲染线程 ----------------

fn render_loop(handle: usize, shared: Arc<Shared>) {
    let Some(lib) = ffi::load() else { return };
    let h = handle as *mut c_void;
    let reader = RawProps { h, lib };

    // ---------------- 渲染上下文：GPU 优先，软件兜底 ----------------
    //
    // 必须在这条线程上建（见 `Player::new` 里的长注释）。顺序也和原版一致：
    // 先试 GPU，失败再退软件 —— 老机器上照样能播，只是画质档用不上。
    //
    // 一键回退：`NEMO_RENDER=sw` 强制走软件渲染。万一 GPU 路径在某台机器上有
    // 花屏/黑屏，改这一个环境变量就能退回改动前的行为，不用重编译。
    let force_sw = std::env::var("NEMO_RENDER").map(|v| v.trim() == "sw").unwrap_or(false);

    #[cfg(target_os = "macos")]
    let mut glctx = if force_sw { None } else { gl::GlCtx::new() };
    #[cfg(not(target_os = "macos"))]
    let mut glctx: Option<()> = None;

    let mut ctx: *mut c_void = std::ptr::null_mut();

    #[cfg(target_os = "macos")]
    if glctx.is_some() {
        let init = MpvOpenGlInitParams {
            get_proc_address: Some(gl::get_proc_address),
            get_proc_address_ctx: std::ptr::null_mut(),
        };
        let api = ffi::cstr("opengl");
        let mut params = [
            MpvRenderParam::new(MPV_RENDER_PARAM_API_TYPE, api.as_ptr() as *mut c_void),
            MpvRenderParam::new(
                MPV_RENDER_PARAM_OPENGL_INIT_PARAMS,
                &init as *const MpvOpenGlInitParams as *mut c_void,
            ),
            MpvRenderParam::end(),
        ];
        let rc = unsafe { (lib.mpv_render_context_create)(&mut ctx, h, params.as_mut_ptr()) };
        if rc < 0 || ctx.is_null() {
            crate::bridge::append_line(
                &shared.app,
                &format!(
                    "[mpv] GPU 渲染上下文创建失败（{}）→ 回退软件渲染",
                    err_str(lib, rc)
                ),
            );
            ctx = std::ptr::null_mut();
            // 释放 GL 上下文：留着不用的 OpenGL 上下文会白占一块显存
            glctx = None;
        }
    }

    let gpu = !ctx.is_null();
    if !gpu {
        let api = ffi::cstr("sw");
        let mut params = [
            MpvRenderParam::new(MPV_RENDER_PARAM_API_TYPE, api.as_ptr() as *mut c_void),
            MpvRenderParam::end(),
        ];
        let rc = unsafe { (lib.mpv_render_context_create)(&mut ctx, h, params.as_mut_ptr()) };
        if rc < 0 || ctx.is_null() {
            crate::bridge::append_line(
                &shared.app,
                &format!("[mpv] 渲染上下文创建失败（连软件渲染都不行）：{}", err_str(lib, rc)),
            );
            return;
        }
        // 软件上下文吃不下纯 GPU 帧，hwdec 必须落回 copy-back。
        // 这一步必须赶在任何一条流被加载之前 —— 运行中改 hwdec 会把视频链改死，
        // 现场就是「有声音没画面」（见 sw_render_hwdec 的注释与实测数字）。
        let want = std::env::var("NEMO_HWDEC").unwrap_or_else(|_| "videotoolbox".into());
        let mapped = Player::sw_render_hwdec(&want).to_string();
        let (ck, cv) = (ffi::cstr("hwdec"), ffi::cstr(&mapped));
        unsafe {
            (lib.mpv_set_property_string)(h, ck.as_ptr(), cv.as_ptr());
        }
        crate::bridge::append_line(&shared.app, "[mpv] 渲染器就绪（软件渲染 · 画质增强走 lavfi，代价见 §10）");
    } else {
        crate::bridge::append_line(
            &shared.app,
            "[mpv] 渲染器就绪（A 路 GPU / OpenGL render API + IOSurface 零拷贝上屏 · 画质增强为着色器，缩放与 deband 不上 CPU）",
        );
    }
    shared.gpu.store(gpu, Ordering::SeqCst);

    let fmt = ffi::cstr("rgb0");
    let mut first_black_checked = false;
    // 「有声音没画面」的现场：mpv 在放（音频还在走），但渲染线程拿不到新帧。
    // 这种情况界面上什么都不动，用户只能描述成「没画面」。给它一条落盘的事实。
    let mut last_frame_at = crate::bridge::now_ms();
    let mut stall_reported = false;
    // 诊断开关（一次性排查用，见下面「帧亮度」那段）
    let snap_dbg = std::path::Path::new("/tmp/kt-snap.flag").exists();
    let mut last_bright_at = crate::bridge::now_ms();
    let mut frames_since = 0u32;
    // 诊断（存在 /tmp/kt-render-stats.flag 时）：把「渲染」和「GL 读回」分开计时。
    // 为什么需要分开：4K/50fps 源下只看到总帧率掉到一半，无法判断是着色器贵
    // 还是 glReadPixels 的同步贵 —— 两者的修法完全不同。默认不开，不污染日志。
    // ⚠️ 必须声明在 loop 外：写在循环里 = 每帧清零，判断永远不成立（本轮踩过）。
    let stats = std::path::Path::new("/tmp/kt-render-stats.flag").exists();
    let mut stat_n = 0u32;
    let mut stat_render = Duration::ZERO;
    let mut stat_read = Duration::ZERO;
    let mut stat_at = crate::bridge::now_ms();

    loop {
        if !shared.playing.load(Ordering::SeqCst) {
            // 停播期间不算「停帧」：没有流在放，天然不会有新帧。
            last_frame_at = crate::bridge::now_ms();
            std::thread::sleep(Duration::from_millis(30));
            continue;
        }
        // 放着的流 3 秒没有新帧 = 画面停了（音频可能照常在走）。
        // 只在「已经在播」之后报，避免把首帧之前的正常等待误判成停滞。
        if !stall_reported
            && shared.got_first.load(Ordering::SeqCst)
            && (crate::bridge::now_ms() - last_frame_at) > 3000.0
            // 暂停是「本来就不出帧」，不是故障
            && reader.string("pause").as_deref() != Some("yes")
        {
            stall_reported = true;
            crate::bridge::append_line(
                &shared.app,
                "[mpv] 3 秒没有新帧：音频可能在走、画面已停（解码或渲染跟不上）",
            );
        }
        // update 返回位掩码，1 = 有新帧
        let flags = unsafe { (lib.mpv_render_context_update)(ctx) };
        if flags & 1 == 0 {
            std::thread::sleep(Duration::from_millis(4));
            continue;
        }

        // ---- 这里曾经有一整段「拖动窗口期间不上屏」的干预，2026-12-15 撤除 ----
        //
        // 来历：用户报「放大时视频播放界面的放大动作快于界面，缩小时不会」。
        // 当时的假设是渲染线程（每帧 glReadPixels 8.3MB + 主线程上造 CGImage）
        // 在抢主线程，于是做了三档实验，用网页自报的 rAF 间隔做对照：
        //
        //   档位              间隔 avg      p95
        //   不干预            16.6~17.0ms   18~24     ← 已经是满帧 60Hz
        //   拖动时停渲染      19.8ms        35
        //   拖动时限帧 15fps  19.1ms        32
        //
        // 两种干预都比不干预**更差**，假设被否掉。原因也不是"停得不够彻底"：
        // 停掉之后这个线程反而会以 `update → 判断 → sleep` 的节奏空转，
        // 每次都要进 mpv 的渲染上下文锁，把解码/视频输出线程一起拖住。
        //
        // 同一次测量里 r2f（resize 事件 → 下一帧 rAF 的延迟）是 **-1~0ms**，
        // 也就是说网页在**同一帧里**就完成了重排与绘制，chrome 这一侧没有
        // 掉队的余地。所以那 1 帧差既不在网页、也不在渲染线程，而在
        // WKWebView 远程图层的固有提交延迟：窗口 resize 那一帧，原生视频层
        // 已按新尺寸合成，WebKit 的图层纹理还停在上一帧。
        //
        // 结论：这是结构性的，调帧率治不了。真要动只能反方向 —— 让视频视图
        // 也慢一帧，再用 overscan 遮住因此新露出的边。那属于布局模型的改动
        // （要关掉 autoresizingMask、由 apply_rect 接管），不在这一处，需单独评估。
        //
        // 【2026-12-15 已按这条路落地，当日第二轮收尾】：view.rs::attach 关了
        // autoresizingMask，窗口缩放由原生几何出口接管。「慢一帧 + overscan」试制后
        // 用户仍报「视频窗口快于应用界面」—— 因为原生和网页层各用各的坐标系；
        // 第二轮改成「呈现同步」：网页层被等比拉伸到新窗口时，原生也按同一份
        // 「已提交页面尺寸 C」换算内缩量（见 apply_geometry_with / web_stretch.rs），
        // 两边从同一份 C 派生、同帧落地。

        let Some(src_w) = reader.i64("width").filter(|v| *v > 0) else {
            std::thread::sleep(Duration::from_millis(4));
            continue;
        };
        let Some(src_h) = reader.i64("height").filter(|v| *v > 0) else {
            std::thread::sleep(Duration::from_millis(4));
            continue;
        };
        #[cfg(target_os = "macos")]
        let gpu_path = gpu && glctx.is_some();
        #[cfg(not(target_os = "macos"))]
        let gpu_path = false;

        // ---- 渲染目标尺寸 ----
        // A 路 GPU（2026-12-18）：按**视频视图的物理像素**出图 —— mpv 在 FBO 里做缩放
        // 与黑边填充，IOSurface 的尺寸 == 图层要显示的像素数，层上 1:1。
        // 4K 源不再被旧的 1080p 回读硬顶压扁（那道上限是为 glReadPixels 8~33MB/帧设的）。
        // 视图还没摆好（0）时退回视频源分辨率；上限 4K（再大没有意义）。
        // 软件回退：照旧钳 1080p（buf 在 CPU 上，4K 会把主线程压死）。
        let (w, hh) = if gpu_path {
            let (vw, vh) = view::pixel_dims();
            let (rw, rh) = if vw >= 16 && vh >= 16 {
                (vw, vh)
            } else {
                (src_w as usize, src_h as usize)
            };
            clamp_render_size(rw, rh, MAX_RENDER_W, MAX_RENDER_H)
        } else {
            clamp_render_size(src_w as usize, src_h as usize, MAX_SW_W, MAX_SW_H)
        };
        // stride 按 64 字节对齐（Swift 版同款）。不对齐时 mpv 可能回一个更大的 stride，
        // 下面「stride_v > stride 就跳过」的判断会把每一帧都跳掉 —— 表现是纯黑但解码正常。
        let stride = (w * 4 + 63) & !63;
        let need = stride * hh;

        // 这一帧要不要读回像素：
        //   · 软件渲染：buf 就是画布，每帧都在写
        //   · A 路 GPU：只有「首帧黑帧检查」（每台一次）与诊断开关才读，其余帧零回读
        // 换台后 1~2 帧是上一台的残留画面：等 START_FILE，或者等过 1.2 秒
        // （万一某些源不发这条事件）—— 两种条件任一满足才算「新流的帧」。
        let awaiting = shared.await_start.load(Ordering::SeqCst)
            && (crate::bridge::now_ms() - shared.load_started_ms.load(Ordering::SeqCst) as f64) < 1200.0;
        let show_first = !awaiting && !shared.got_first.load(Ordering::SeqCst);
        let need_black_check = show_first && !first_black_checked;
        let need_pixels = !gpu_path || need_black_check || snap_dbg;

        let mut rendered = false;
        let mut surface: *mut c_void = std::ptr::null_mut();
        let mut px_buf: Option<std::sync::MutexGuard<'_, Vec<u8>>> = None;

        if gpu_path {
            #[cfg(target_os = "macos")]
            if let Some(g) = glctx.as_mut() {
                // A 路：渲进 IOSurface 支撑的环形 FBO（GPU 着色器完成缩放 / deband /
                // sharpen），渲染完只 glFlush —— 画面以 IOSurface 直接交给 layer.contents。
                g.make_current();
                let (fbo, fw, fh) = g.fbo_for(w as i32, hh as i32);
                let mut fbo_p = MpvOpenGlFbo { fbo, w: fw, h: fh, internal_format: 0x8058 };
                let mut block: c_int = 0;
                let mut params = [
                    MpvRenderParam::new(
                        MPV_RENDER_PARAM_OPENGL_FBO,
                        &mut fbo_p as *mut MpvOpenGlFbo as *mut c_void,
                    ),
                    MpvRenderParam::new(
                        MPV_RENDER_PARAM_BLOCK_FOR_TARGET_TIME,
                        &mut block as *mut c_int as *mut c_void,
                    ),
                    MpvRenderParam::end(),
                ];
                let t0 = std::time::Instant::now();
                let rc = unsafe { (lib.mpv_render_context_render)(ctx, params.as_mut_ptr()) };
                let t1 = std::time::Instant::now();
                if rc < 0 {
                    eprintln!("[mpv] GPU render 失败: {}", err_str(lib, rc));
                } else {
                    g.flush();
                    surface = g.surface();
                    if !surface.is_null() {
                        if need_pixels {
                            let mut buf = shared.buf.lock().unwrap();
                            if buf.len() < need {
                                buf.resize(need, 0);
                            }
                            g.read_pixels(w as i32, hh as i32, stride, &mut buf[..need]);
                            px_buf = Some(buf);
                            if stats {
                                stat_read += t1.elapsed();
                            }
                        }
                        if stats {
                            stat_render += t1 - t0;
                            stat_n += 1;
                        }
                        rendered = true;
                    }
                }
            }
        } else {
            // 软件渲染：buf 就是画布，渲染前先把锁拿到手
            let mut buf = shared.buf.lock().unwrap();
            if buf.len() < need {
                buf.resize(need, 0);
            }
            // ⚠️ 两个类型陷阱，都是 Swift 版踩过之后写在注释里的：
            //   · SW_SIZE 要的是 int[2]（32 位），不是 int64[2] —— 传 64 位会被判 INVALID_PARAMETER
            //   · SW_POINTER 要的是**画布指针本身**（void*），不是 void**。
            //     传 &mut ptr 会让 mpv 把「指针变量的栈地址」当画布，直接往栈上写（Swift 版注释原话）
            let mut size: [i32; 2] = [w as i32, hh as i32];
            let mut stride_v: usize = stride;
            let mut params = [
                MpvRenderParam::new(MPV_RENDER_PARAM_SW_SIZE, size.as_mut_ptr() as *mut c_void),
                MpvRenderParam::new(MPV_RENDER_PARAM_SW_FORMAT, fmt.as_ptr() as *mut c_void),
                MpvRenderParam::new(
                    MPV_RENDER_PARAM_SW_STRIDE,
                    &mut stride_v as *mut usize as *mut c_void,
                ),
                MpvRenderParam::new(MPV_RENDER_PARAM_SW_POINTER, buf.as_mut_ptr() as *mut c_void),
                MpvRenderParam::end(),
            ];
            let rc = unsafe { (lib.mpv_render_context_render)(ctx, params.as_mut_ptr()) };
            if rc < 0 {
                eprintln!("[mpv] render 失败: {}", err_str(lib, rc));
                std::thread::sleep(Duration::from_millis(50));
                continue;
            }
            // stride 可能与 w*4 不同（mpv 可能按 32/64 对齐）；这里已按 w*4 申请，
            // 若 mpv 报回更大的 stride，跳过这一帧比读越界好。
            if stride_v > stride {
                continue;
            }
            px_buf = Some(buf);
            rendered = true;
        }
        if !rendered {
            std::thread::sleep(Duration::from_millis(4));
            continue;
        }

        frames_since += 1;
        if stats && (crate::bridge::now_ms() - stat_at) >= 2000.0 {
            let el = (crate::bridge::now_ms() - stat_at) / 1000.0;
            let n = stat_n.max(1) as f64;
            crate::bridge::append_line(
                &shared.app,
                &format!(
                    "[mpv] 渲染耗时 {:.1} 帧/秒 · render {:.1}ms · readback {:.1}ms（{}x{}，共 {} 帧）",
                    stat_n as f64 / el.max(0.1),
                    stat_render.as_secs_f64() * 1000.0 / n,
                    stat_read.as_secs_f64() * 1000.0 / n,
                    w,
                    hh,
                    stat_n
                ),
            );
            // 循环累加器的清零：下一次读之前还会再写，编译器据此报 unused_assignments
            #[allow(unused_assignments)]
            {
                stat_n = 0;
                stat_render = Duration::ZERO;
                stat_read = Duration::ZERO;
                stat_at = crate::bridge::now_ms();
            }
        }
        let view = Arc::clone(&shared.view);
        // 诊断：每 2 秒报一次「mpv 交给图层的那块内存」平均亮度。
        // 这一步把「画面黑」拆成两种互斥的可能，也是本轮唯一分得清的做法：
        //   内存里有内容 → 黑在上屏那一段（CALayer / 合成器）
        //   内存里就是黑 → 黑在 mpv 输出（渲染上下文 / 像素格式 / 尺寸）
        // 只在 /tmp/kt-snap.flag 存在时打，避免污染正常日志。
        if snap_dbg && (crate::bridge::now_ms() - last_bright_at) > 2000.0 {
            last_bright_at = crate::bridge::now_ms();
            let b = px_buf.as_deref().map(|v| &v[..]).unwrap_or(&[]);
            let mut sum: u64 = 0;
            let mut cnt: u64 = 0;
            let mut i = 0usize;
            while i + 2 < need && i + 2 < b.len() {
                sum += (b[i] as u64 + b[i + 1] as u64 + b[i + 2] as u64) / 3;
                cnt += 1;
                i += 997;
            }
            let secs = (crate::bridge::now_ms()
                - (last_bright_at - 2000.0))
                / 1000.0;
            crate::bridge::append_line(
                &shared.app,
                &format!(
                    "[mpv] 帧亮度 {} · {:.1} fps（{w}x{hh} stride={stride}）",
                    sum / cnt.max(1),
                    frames_since as f64 / secs.max(0.1)
                ),
            );
            frames_since = 0;
        }
        // 死源失败前 mpv 也会送一帧过来，不能拿纯黑帧当「出画面」，
        // 否则网页的「正在连接…」会提前消失。（A 路 GPU 下这一帧是唯一读回像素的帧）
        let skip_black = show_first
            && !first_black_checked
            && !frame_has_content(px_buf.as_deref().map(|v| &v[..]).unwrap_or(&[]));
        // ⚠️ 顺序不能颠倒：跳过的帧**不许进槽**。先进槽再跳过的话，槽位空→有的那一次
        // 已经返回了 need_dispatch=true，可这一轮直接 continue 没派发；之后的帧又都走
        // 「槽位非空 → 覆盖、不用派发」的分支 —— 结果是没有主线程回调被派出过，
        // 画面永远停在上一台（或全黑）。2026-12-14 写这一版时就踩了一次。
        if skip_black {
            drop(px_buf);
            std::thread::sleep(Duration::from_millis(4));
            continue;
        }
        // ---- 交给「最新帧优先」的槽位 ----
        // 槽位里已经有帧就直接覆盖：那是还没被主线程取走的过期帧，画出来也没有意义，
        // 留着只会把换台命令继续往后顶。A 路 GPU 交的是 IOSurface 句柄（零拷贝），
        // 软件回退交的仍是像素缓冲（从 spare 里复用，不每帧新分配 8MB）。
        let need_dispatch = if gpu_path {
            shared.frames.stage_surface(surface, w, hh)
        } else {
            let b = px_buf.as_deref().map(|v| &v[..]).unwrap_or(&[]);
            shared.frames.stage(w, hh, stride, &b[..need])
        };
        drop(px_buf);
        last_frame_at = crate::bridge::now_ms();
        if stall_reported {
            stall_reported = false;
            crate::bridge::append_line(&shared.app, "[mpv] 画面恢复");
        }
        if show_first {
            first_black_checked = true;
            shared.got_first.store(true, Ordering::SeqCst);
            // 首帧这一格可能被更新的帧覆盖掉，所以「要揭盖」这件事单独记在
            // pending_first 上，由主线程接手时消费 —— 跟着帧走会把它弄丢。
            shared.pending_first.store(true, Ordering::SeqCst);
            // 首帧尺寸 + 时刻落盘：和上一行 `[mpv] loadfile` 的时间戳一减，
            // 就是「这个源要几秒才出画面」。4K 源和 1080p 源的差别在这里最直观。
            //
            // 换台后 0.2 秒内到的这一帧通常是**上一个文件**的残留帧（mpv 换文件要几十毫秒，
            // 期间渲染线程拿到的还是旧画面），照实标出来，免得把 4K 台的「首帧耗时」
            // 记成 35ms 这种假数据。
            let since = crate::bridge::now_ms() - shared.load_started_ms.load(Ordering::SeqCst) as f64;
            let note = if since < 200.0 { "（可能是上一台的残留帧）" } else { "" };
            // 把内核**实际生效**的解码器一起记下来（2026-12-14）。
            // 为什么非要读 hwdec-current：`hwdec=videotoolbox` 只是「允许」，不是「用上了」。
            // 在我们自己的 GL 上下文里零拷贝可能静默失败退回软解 —— 那样 4K HEVC 的首帧
            // 和每帧成本都会翻几倍，而日志上什么都看不出来，只能靠这一栏分得清。
            let hwd = reader.string("hwdec-current").unwrap_or_else(|| "?".into());
            crate::bridge::append_line(
                &shared.app,
                &format!("[mpv] 首帧 渲染{w}x{hh}（源 {src_w}x{src_h}） stride={stride}，loadfile 后 {since}ms{note} · hwdec={hwd}"),
            );
        }

        // 同一时刻只允许一个主线程回调在途；已经有一个就让它顺手把新帧画掉。
        if need_dispatch && shared.frames.claim() {
            let app = shared.app.clone();
            let view = Arc::clone(&view);
            let sh = Arc::clone(&shared);
            let _ = app.clone().run_on_main_thread(move || {
                sh.frames.release();
                loop {
                    let job = sh.frames.take();
                    let Some(job) = job else { break };
                    // 上屏：A 路 GPU 是 IOSurface 零拷贝塞进 layer.contents；
                    // 软件回退仍是像素 → CGImage。
                    let recycled = match job {
                        FrameJob::Pixels { w, h, stride, data } => {
                            view.set_pixels(w, h, stride, &data);
                            Some(data)
                        }
                        FrameJob::Surface { ios, w, h } => {
                            view.set_surface(ios, w, h);
                            None
                        }
                    };
                    let first = sh.pending_first.swap(false, Ordering::SeqCst);
                    if first {
                        view.set_hidden(false);
                        // 首帧落屏那一刻把视图的真实状态记一行。这一行是「有声音没画面」
                        // 这类故障的唯一现场：解码/渲染/上屏三步都成功时界面依然可能什么都没有，
                        // 差别只在视图是否 hidden、是否在窗口可视区内。不记就等于瞎猜。
                        crate::bridge::append_line(
                            &app,
                            &format!("[mpv] 首帧已上屏 · 视图 {}", view.debug_state()),
                        );
                        // 首帧后自拍一张窗口内容（仅诊断开关打开时）。
                        // 它是「画面到底有没有上屏」唯一不依赖外部截图工具的判据 —— 排查
                        // 「有声音没画面」时，外部 screencapture 在本机多显示器负坐标区拿回
                        // 的是缓存帧，全靠这张自拍才定位到 bitmap_info 那处笔误。
                        // 默认关闭：每帧 PNG 编码会给换台加几十毫秒。
                        if std::path::Path::new("/tmp/kt-snap.flag").exists() {
                            let shot = crate::paths::data_root(&app).join("firstframe.png");
                            match view.snapshot_to(&shot.to_string_lossy()) {
                                Ok(note) => {
                                    crate::bridge::append_line(&app, &format!("[mpv] 窗口自拍 {note}"))
                                }
                                Err(why) => crate::bridge::append_line(
                                    &app,
                                    &format!("[mpv] 窗口自拍失败：{why}"),
                                ),
                            }
                        }
                        // 连拍三张（0 / 2 / 4 秒）。只在 `/tmp/kt-snap.flag` 存在时做 —— 它是
                        // 「区分内容没更新 vs 合成器没刷新」的唯一手段：
                        //   三张里有差异 → 图层内容在动，屏幕却冻着 → 问题在合成/上屏，不在解码
                        //   三张全同     → 内容确实停住了 → 问题在 mpv → layer.contents 这一段
                        if std::path::Path::new("/tmp/kt-snap.flag").exists() {
                            let app_shots = app.clone();
                            let view_shots = Arc::clone(&view);
                            std::thread::spawn(move || {
                                for i in 1..3 {
                                    std::thread::sleep(Duration::from_secs(2));
                                    let app2 = app_shots.clone();
                                    let v2 = Arc::clone(&view_shots);
                                    let path = crate::paths::data_root(&app_shots)
                                        .join(format!("snap-{i}.png"));
                                    let p = path.to_string_lossy().into_owned();
                                    let _ = app2.clone().run_on_main_thread(move || {
                                        let note = match v2.snapshot_to(&p) {
                                            Ok(n) => n,
                                            Err(e) => format!("失败 {e}"),
                                        };
                                        crate::bridge::append_line(
                                            &app2,
                                            &format!("[mpv] 连拍{i} {note}"),
                                        );
                                    });
                                }
                            });
                        }
                    }
                    // 缓冲还回池子：25fps 下每帧 8MB 的分配/释放是 200MB/s 的抖动，
                    // 而这块内存的用途完全固定，复用它没有任何代价。（Surface 帧没有缓冲）
                    if let Some(data) = recycled {
                        sh.frames.recycle(data);
                    }
                }
            });
        }
        if show_first {
            shared.emit("firstframe", String::new());
        }
    }
}

/// 抽样判断这一帧有没有内容（每 4000 字节取一点，凑够 8 个亮点就认）。
fn frame_has_content(buf: &[u8]) -> bool {
    let mut hits = 0;
    let mut i = 0;
    while i + 2 < buf.len() {
        if buf[i] > 12 || buf[i + 1] > 12 || buf[i + 2] > 12 {
            hits += 1;
            if hits > 8 {
                return true;
            }
        }
        i += 4000;
    }
    false
}

/// 软件渲染的像素上限。Swift 版把每帧渲染尺寸钳在 1080p（`maxW = 1920, maxH = 1080`），
/// 理由写在那边注释里：「再高的分辨率也不值得每帧多写一倍内存」。这条是**硬约束**：
/// 4K 台不钳就会把主线程压死，看上去像「这个台播不了」。
const MAX_RENDER_W: usize = 3840;
const MAX_RENDER_H: usize = 2160;
/// 软件回退（CPU 画布）的上限：4K 会把主线程压死，维持原 1080p 钳制。
const MAX_SW_W: usize = 1920;
const MAX_SW_H: usize = 1080;

/// 等比缩到上限内，最小 8px（mpv 会拒绝 0）。
fn clamp_render_size(w: usize, h: usize, max_w: usize, max_h: usize) -> (usize, usize) {
    if w == 0 || h == 0 {
        return (8, 8);
    }
    if w <= max_w && h <= max_h {
        return (w, h);
    }
    let k = (max_w as f64 / w as f64).min(max_h as f64 / h as f64);
    (((w as f64 * k) as usize).max(8), ((h as f64 * k) as usize).max(8))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 换台（loadfile replace）→ END_FILE(STOP)。这条是本次回归的核心：
    /// 曾把 STOP 当「播完了」发给网页，于是每次换台都盖一层「播放已结束」。
    #[test]
    fn switching_channels_is_not_a_finished_stream() {
        assert_eq!(classify_end(MPV_END_FILE_REASON_STOP), EndAction::Silent);
    }

    #[test]
    fn quitting_is_not_a_finished_stream() {
        assert_eq!(classify_end(MPV_END_FILE_REASON_QUIT), EndAction::Silent);
    }

    /// m3u/pls 清单会被 mpv 摊平成多个条目，每摊一次发一条 REDIRECT。
    /// 用户自建源里 .m3u 很常见，误报一次就是满屏「播放已结束」。
    #[test]
    fn playlist_expansion_is_not_a_finished_stream() {
        assert_eq!(classify_end(MPV_END_FILE_REASON_REDIRECT), EndAction::Silent);
    }

    #[test]
    fn eof_is_the_only_finished_stream() {
        assert_eq!(classify_end(MPV_END_FILE_REASON_EOF), EndAction::Ended);
    }

    #[test]
    fn error_is_a_failure_not_an_ending() {
        assert_eq!(classify_end(MPV_END_FILE_REASON_ERROR), EndAction::Failed);
    }

    /// 未来 mpv 加新 reason（client.h 里就写着「Unknown values should be
    /// treated as unknown」）：静默侧兜底，绝不冒充「播完了」。
    #[test]
    fn unknown_reason_falls_back_to_silence() {
        assert_eq!(classify_end(99), EndAction::Silent);
        assert_eq!(classify_end(-1), EndAction::Silent);
    }

    /// 日志里的标签必须是每个 reason 都能认出来的样子 —— tick.log 是唯一现场，
    /// 写出「UNKNOWN」等于把现场毁了。
    #[test]
    fn every_known_reason_has_its_own_label() {
        for r in [
            MPV_END_FILE_REASON_EOF,
            MPV_END_FILE_REASON_STOP,
            MPV_END_FILE_REASON_QUIT,
            MPV_END_FILE_REASON_ERROR,
            MPV_END_FILE_REASON_REDIRECT,
        ] {
            assert_ne!(end_reason_label(r), "UNKNOWN", "reason={r}");
        }
    }

    /// 4K 必须被钳到 1080p：这是 Swift 版的 `maxW/maxH`，漏了就等于 4K 台播不动。
    #[test]
    fn render_size_is_capped_at_1080p() {
        // 软件回退（CPU 画布）仍然钳在 1080p：4K 会把主线程压死。
        assert_eq!(clamp_render_size(3840, 2160, MAX_SW_W, MAX_SW_H), (1920, 1080));
        // 21:9 的 4K：按宽度钳，高度跟着缩
        assert_eq!(clamp_render_size(3840, 1600, MAX_SW_W, MAX_SW_H), (1920, 800));
        // 已经在上限内的一律不动（1080p 以下的台不该被放大）
        assert_eq!(clamp_render_size(1920, 1080, MAX_SW_W, MAX_SW_H), (1920, 1080));
        assert_eq!(clamp_render_size(1280, 720, MAX_SW_W, MAX_SW_H), (1280, 720));
        assert_eq!(clamp_render_size(720, 576, MAX_SW_W, MAX_SW_H), (720, 576));
        // 竖屏 / 超窄：按更严的那条钳，且不得为 0（2160 * 1080/3840 = 607.5，向下取整）
        assert_eq!(clamp_render_size(2160, 3840, MAX_SW_W, MAX_SW_H), (607, 1080));
        assert_eq!(clamp_render_size(0, 0, MAX_SW_W, MAX_SW_H), (8, 8));
        // A 路 GPU（IOSurface 零拷贝）：上限放到 4K —— 4K 源不再被 1080p 硬顶压扁
        assert_eq!(clamp_render_size(3840, 2160, MAX_RENDER_W, MAX_RENDER_H), (3840, 2160));
        assert_eq!(clamp_render_size(5120, 2880, MAX_RENDER_W, MAX_RENDER_H), (3840, 2160));
        assert_eq!(clamp_render_size(2000, 1125, MAX_RENDER_W, MAX_RENDER_H), (2000, 1125));
    }

    /// stride 必须 64 字节对齐：不对齐时 mpv 可能回更大的 stride，
    /// 渲染循环会把每一帧都跳过 —— 解码正常但画面全黑。
    #[test]
    fn stride_is_64_byte_aligned() {
        for w in [1280usize, 1920, 1600, 1000, 608, 8] {
            let stride = (w * 4 + 63) & !63;
            assert_eq!(stride % 64, 0, "w={w} stride={stride}");
            assert!(stride >= w * 4, "w={w} stride={stride} 写不下这一行");
        }
    }

    // MARK: 上屏帧交接槽（最新帧优先）

    fn pixels(job: FrameJob) -> (usize, usize, usize, Vec<u8>) {
        match job {
            FrameJob::Pixels { w, h, stride, data } => (w, h, stride, data),
            _ => panic!("应当是像素帧"),
        }
    }

    /// 主线程跟不上时，槽位里只能留最新那一帧。留旧帧等于让用户多等一整轮，
    /// 而画面本来就要被新的覆盖 —— 这是「连续切台」那一千多毫秒的直接来源。
    #[test]
    fn only_the_newest_frame_survives() {
        let slot = FrameSlot::new();
        // 第一帧：槽位原来是空的 → 需要派发
        assert!(slot.stage(2, 1, 8, &[1, 1, 1, 1, 0, 0, 0, 0]));
        // 后面的帧在主线程还没来得及取走时到达 → 覆盖，不需要再派发
        assert!(!slot.stage(2, 1, 8, &[2, 2, 2, 2, 0, 0, 0, 0]));
        assert!(!slot.stage(2, 1, 8, &[9, 9, 9, 9, 0, 0, 0, 0]));

        let (w, _h, stride, data) = pixels(slot.take().expect("应当拿到一帧"));
        assert_eq!(data[0], 9, "应当是最新那一帧，不是最早那一帧");
        assert_eq!(w, 2);
        assert_eq!(stride, 8);
        // 取走之后槽位空了，下一帧要重新派发
        assert!(slot.take().is_none());
        assert!(slot.stage(2, 1, 8, &[3, 3, 3, 3, 0, 0, 0, 0]));
    }

    /// 不同尺寸的帧覆盖同一格时不能越界，也不能留下上一帧的尾巴。
    #[test]
    fn staging_a_larger_frame_resizes_safely() {
        let slot = FrameSlot::new();
        assert!(slot.stage(2, 1, 8, &[7; 8]));
        let big = vec![5u8; 64];
        assert!(!slot.stage(4, 2, 16, &big));
        let (_, _, stride, data) = pixels(slot.take().unwrap());
        assert_eq!(data.len(), 64, "长度必须跟着新帧走");
        assert_eq!(stride, 16);
        assert!(data.iter().all(|b| *b == 5));
    }

    /// 归还的缓冲要真的被复用：25fps 下每帧新分配 8MB 是 200MB/s 的抖动。
    #[test]
    fn recycled_buffer_is_reused() {
        let slot = FrameSlot::new();
        assert!(slot.stage(2, 1, 8, &[1; 8]));
        let (_, _, _, data) = pixels(slot.take().unwrap());
        let cap = data.capacity();
        slot.recycle(data);
        assert!(slot.stage(2, 1, 8, &[2; 8]), "归还后槽位是空的，应当要派发");
        let (_, _, _, again) = pixels(slot.take().unwrap());
        assert_eq!(again.capacity(), cap, "应当复用同一块缓冲，不该重新分配");
    }

    /// 【A 路】Surface 帧：同样「最新优先」，且槽里是像素帧时覆盖它要把缓冲还回池子。
    #[test]
    fn surface_frames_are_latest_wins_and_recycle_pixels() {
        let slot = FrameSlot::new();
        let a = 0x1000 as *mut c_void;
        let b = 0x2000 as *mut c_void;
        assert!(slot.stage_surface(a, 2144, 1206), "空槽 → 需要派发");
        assert!(!slot.stage_surface(b, 2144, 1206), "非空 → 覆盖，不重复派发");
        match slot.take().unwrap() {
            FrameJob::Surface { ios, .. } => assert_eq!(ios, b, "应当是最新那块 IOSurface"),
            _ => panic!("应当是 Surface 帧"),
        }
        // 槽里已有像素帧 → Surface 覆盖它，像素缓冲应当回收（再 stage 像素帧能复用）
        assert!(slot.stage(2, 1, 8, &[1; 8]));
        let (_, _, _, data) = pixels(slot.take().unwrap());
        let cap = data.capacity();
        slot.recycle(data);
        // 直接 stage_surface 覆盖一个待取的像素帧
        assert!(slot.stage(2, 1, 8, &[1; 8]));
        assert!(!slot.stage_surface(a, 2144, 1206));
        assert!(matches!(slot.take().unwrap(), FrameJob::Surface { .. }));
        // 池子里还留着那块缓冲 → 下一次像素帧复用它
        assert!(slot.stage(2, 1, 8, &[4; 8]));
        let (_, _, _, d2) = pixels(slot.take().unwrap());
        assert_eq!(d2.capacity(), cap);
    }

    /// 在途回调最多一个：抢到派发权的那个负责画，其余的只是覆盖槽位。
    #[test]
    fn dispatch_is_exclusive() {
        let slot = FrameSlot::new();
        assert!(slot.claim(), "第一次应当抢到");
        assert!(!slot.claim(), "已有回调在途时不该再派发");
        slot.release();
        assert!(slot.claim(), "回调结束后必须能重新抢");
    }
}
