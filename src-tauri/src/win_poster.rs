//! Windows 缩略图/还原「不透明海报」：把主窗口自己的画面在窗口表面里垫实。
//!
//! ## 为什么需要（2026-12-18 用户报障）
//!   * Alt+Tab / 任务栏缩略图里小丑鱼是「空白页面」；
//!   * 点缩略图还原的那一瞬间会漏出窗口后面的桌面 / 其它窗口。
//!
//! 两个症状同一根因：主窗口是 `DwmEnableBlurBehindWindow` 逐像素透明窗，网页层
//! （WebView2）在画面区是**透明洞**，视频由另一个顶层弹窗 `NemoMpvHost` 垫在主窗口
//! 正下方（见 `mpv/view_win.rs` 头注释）。DWM 给 Alt+Tab / 任务栏 / 最小化还原动画
//! 供图的来源是**主窗口自己的合成表面**，只含主窗口里的东西：
//!   · 洞里是 alpha 0 → 缩略图里那片「什么都没有」（任务切换器底板的 `#f9f9f9`）；
//!   · 最小化还原动画画的是最小化那一刻的表面快照 → 洞仍是洞，动画里透出后面的窗口。
//!
//! ## 做法：主窗口的「子窗口海报」
//! 主窗口里放一块**子窗口**（`WS_CHILD`，非分层，GDI 自绘 32bpp 位图），在**不可见/
//! 被完全挡住**时把它提到 WebView2 子窗口之上、铺满主窗口客户区，画的是「进入该状态前
//! 抓到的最后一帧客户区画面」（窗口可见且无遮挡时每 ~0.7s 用屏幕 DC 刷新缓存）。
//! 它是不透明 GDI 子窗口，属于主窗口自己的合成表面 → 缩略图、还原动画、Peek 拿到的
//! 都是「页面 UI + 画面」的完整不透明快照；主窗口被盖住期间视频其实还在下面照常播。
//!
//! 什么时候盖海报（`concealed`）：
//!   * 主窗口最小化（`IsIconic`）或隐藏到托盘（`IsWindowVisible == 0`）；
//!   * 任务切换器 / 任务视图开着（后台线程每 25ms 读 `GetAsyncKeyState`：Alt 或 Win 按住
//!     且期间按过 Tab，修饰键一松即结束）。DWM 在切换器打开的那一刻就抓缩略图，所以不
//!     赌切换器窗口「算不算遮挡」（它可能带分层/工具窗样式被过滤），独立判一条按键路径；
//!   * 主窗口被别的窗口**完全盖住**（z 序在它之上、未隐身、非分层/非点击穿透的窗口
//!     矩形并集盖满客户区）——这时窗口在后台，盖上也不影响用户；
//!   * `WM_SYSCOMMAND / SC_MINIMIZE` 到达时**先**盖海报并现抓一帧（此时窗口还可见），
//!     随后最小化快照里就有画面；
//!   * 从最小化/隐藏恢复后的「过渡期」内继续盖着：至少盖满 `HOLD`（盖过系统还原动画），
//!     并且要等播放器宿主窗口（`mpv/view_win.rs` 的 `NemoMpvHost`）重新回到屏上、再留
//!     `SETTLE` 让它把第一帧合成出来，才撤海报露出实时画面（上限 `HOLD_MAX` 兜底）。
//!     过渡期结束前宿主的画面洞是空的（宿主要么被藏、要么还没出帧），提前撤就是透桌面。
//! 什么时候不盖：窗口可见且没被完全盖住（并排看视频、失焦但露着）—— 视频照常实时播。
//!
//! 为什么不用网页层（DOM 海报 / 事件）：主窗口在后台时 WebView2 的脚本执行会被压后
//! （见 `win_shell.rs` 头注释），而最小化快照要求「最小化之前」已经画进表面；GDI 子
//! 窗口由本进程同步绘制，不依赖网页那一侧任何时序。
//!
//! 边界：画中画（宿主跟随 pip 窗口）期间主窗口没有画面洞，不参与；窗口只被**部分**
//! 遮住时不算 concealed（遮一半时海报没有意义）。
//!
//! 本文件整体 `#![cfg(windows)]`。

#![cfg(windows)]

use std::ffi::c_void;
use std::ptr;
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU32, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};
use windows_sys::core::BOOL;
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows_sys::Win32::Graphics::Dwm::{DwmFlush, DwmGetWindowAttribute, DWMWA_CLOAKED};
use windows_sys::Win32::Graphics::Gdi::{
    BeginPaint, BitBlt, ClientToScreen, CreateCompatibleDC, CreateDIBSection, CreateSolidBrush,
    DeleteDC, DeleteObject, EndPaint, FillRect, GetDC, InvalidateRect, RedrawWindow, ReleaseDC,
    SelectObject, SetStretchBltMode, StretchDIBits, BITMAPINFO, BITMAPINFOHEADER, DIB_RGB_COLORS,
    HALFTONE, PAINTSTRUCT, RDW_ALLCHILDREN, RDW_INVALIDATE, RDW_UPDATENOW, SRCCOPY,
};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, VK_LMENU, VK_LWIN, VK_RMENU, VK_RWIN, VK_TAB,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, EnumWindows, GetClassNameW, GetClientRect, GetForegroundWindow,
    GetWindowLongPtrW,
    GetWindowRect, GetWindowThreadProcessId, IsIconic, IsWindow, IsWindowVisible, PostMessageW,
    RegisterClassExW, SetWindowPos, ShowWindow, GWL_EXSTYLE, HWND_TOP, SWP_NOACTIVATE,
    SWP_SHOWWINDOW, SW_HIDE, WM_APP, WM_ERASEBKGND, WM_PAINT, WM_SYSCOMMAND, WNDCLASSEXW, WS_CHILD,
    WS_CLIPSIBLINGS, WS_EX_LAYERED, WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT,
};

/// 投递给主窗口窗口过程的「刷新」消息（poller 线程 → UI 线程）。
pub const WM_POSTER_TICK: u32 = WM_APP + 0x51;

const POSTER_CLASS: &str = "NemoPosterWin";
/// 恢复/从托盘显示后继续盖住海报的**最短**时长（盖过系统还原动画；第 4 轮真机逐帧实测：
/// 还原后 +95ms 动画还在走、+201ms 未落定、+303ms 已落定 → 取 450ms 留余量）。
const HOLD: Duration = Duration::from_millis(450);
/// 过渡期继续盖的最长时间上限：宿主异常/长时间不上屏时的兜底，不能一直冻着画面。
const HOLD_MAX: Duration = Duration::from_millis(2500);
/// 过渡期里看到宿主重新上屏之后再多盖一会儿，等它把第一帧真正合成出来。
const SETTLE: Duration = Duration::from_millis(140);
/// `SC_MINIMIZE` 被取消（没真最小化）时海报最多再撑多久。
const PIN: Duration = Duration::from_millis(1500);
/// 缓存刷新间隔（窗口可见且无遮挡时重新抓客户区）。
const GRAB_EVERY: Duration = Duration::from_millis(700);
/// 遮挡判定轮询间隔。
const POLL: Duration = Duration::from_millis(110);
/// 按键（任务切换器）轮询间隔：比遮挡判定密，Alt+Tab 一按就要盖上海报。
const KEY_POLL: Duration = Duration::from_millis(25);
/// 遮挡网格（覆盖判定用）。
const GX: usize = 24;
const GY: usize = 16;

static MAIN: AtomicIsize = AtomicIsize::new(0);
static POSTER: AtomicIsize = AtomicIsize::new(0);
/// poller 算出来的「主窗口此刻被完全盖住」。
static OCCLUDED: AtomicBool = AtomicBool::new(false);
/// poller 算出来的「主窗口此刻完全没被任何窗口盖住」（缓存抓帧的前提）。
static CLEAR: AtomicBool = AtomicBool::new(false);
/// 任务切换器 / 任务视图（Alt(+Shift)+Tab、Win+Tab）此刻开着（修饰键按住且按过 Tab）。
/// 单独判按键而不是只看「是否被窗口盖住」：切换器那扇窗按类名/扩展样式过滤可能被跳过，
/// 而它一开 DWM 就抓缩略图，必须不依赖那条路径也能把海报盖上。
static SWITCHER: AtomicBool = AtomicBool::new(false);
static APP: OnceLock<AppHandle> = OnceLock::new();
/// 最近一次成功抓帧的毫秒时间戳（`Instant` 起点不可跨线程存，用 since-start 毫秒）。
static LAST_GRAB_MS: AtomicU32 = AtomicU32::new(0);
/// 诊断日志（抓帧跳过 / 抓帧失败）的节流时间戳。
static SKIP_LOG_MS: AtomicU32 = AtomicU32::new(0);
/// 抓帧异常日志（失败 / 跳过）的最小间隔：被挡住期间每 0.7s 轮询一次，不能每次都写。
const SKIP_LOG_GAP: u32 = 10_000;
static T0: OnceLock<Instant> = OnceLock::new();

fn now_ms() -> u32 {
    T0.get_or_init(Instant::now).elapsed().as_millis() as u32
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// 某虚拟键此刻是否按着（读全局按键状态，不注入输入、不要求焦点）。
fn key_down(vk: u16) -> bool {
    unsafe { (GetAsyncKeyState(vk as i32) as u16 & 0x8000) != 0 }
}

fn hwnd_of(v: isize) -> HWND {
    v as HWND
}

/// 32bpp 自上而下的一张客户区快照（BGRA，alpha 恒 255）。
struct Shot {
    w: i32,
    h: i32,
    px: Vec<u8>,
}

struct Ui {
    /// 海报子窗口当前是否显示。
    shown: bool,
    /// 上一次刷新时主窗口是否处于「最小化或隐藏」。
    down: bool,
    /// 上一次刷新时是否 concealed。
    concealed: bool,
    /// 过渡期（还原后继续盖）的最短截止时刻；None = 不在过渡期。
    hold_until: Option<Instant>,
    /// 过渡期的硬上限截止时刻（兜底，防止宿主一直不上屏把画面冻住）。
    hold_cap: Option<Instant>,
    /// 过渡期内第一次看到宿主重新上屏的时刻（None = 还没上屏）。
    host_ok_at: Option<Instant>,
    pin_until: Option<Instant>,
    /// 上一次铺到客户区的尺寸（几何没变就不强制重绘，只把 z 序提到最上）。
    last_w: i32,
    last_h: i32,
    /// 最近一次绘制用的帧序号（抓到新帧后 +1，绘制时对比 → 决定要不要重画）。
    painted_seq: u32,
}

static UI: OnceLock<Mutex<Ui>> = OnceLock::new();
static SHOT: OnceLock<Mutex<Option<Shot>>> = OnceLock::new();

/// 无帧可画时的兜底底色刷（#141414）。单独放静态量：绘制过程里不能再去锁 `ui()`。
static BG_BRUSH: OnceLock<isize> = OnceLock::new();

fn bg_brush() -> isize {
    *BG_BRUSH.get_or_init(|| unsafe { CreateSolidBrush(0x0014_1414) } as isize)
}

/// 帧序号：每抓到一张新帧 +1；海报绘制时把它记进 `Ui::painted_seq`，据此判断要不要重画。
static FRAME_SEQ: AtomicU32 = AtomicU32::new(0);

fn ui() -> &'static Mutex<Ui> {
    UI.get_or_init(|| {
        Mutex::new(Ui {
            shown: false,
            down: false,
            concealed: false,
            hold_until: None,
            hold_cap: None,
            host_ok_at: None,
            pin_until: None,
            last_w: 0,
            last_h: 0,
            painted_seq: 0,
        })
    })
}

fn shot() -> &'static Mutex<Option<Shot>> {
    SHOT.get_or_init(|| Mutex::new(None))
}

fn log(line: &str) {
    if let Some(app) = APP.get() {
        crate::bridge::append_line(app, line);
    }
}

// ---------------------------------------------------------------------------
// 海报子窗口：GDI 自绘缓存位图（按当前客户区尺寸拉伸铺满）
// ---------------------------------------------------------------------------

unsafe extern "system" fn poster_proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    if msg == WM_ERASEBKGND {
        return 1; // 全部在 WM_PAINT 里画
    }
    if msg == WM_PAINT {
        let mut ps: PAINTSTRUCT = std::mem::zeroed();
        let hdc = BeginPaint(hwnd, &mut ps);
        let mut info = String::new();
        if !hdc.is_null() {
            let mut rc: RECT = std::mem::zeroed();
            GetClientRect(hwnd, &mut rc);
            let cw = (rc.right - rc.left).max(1);
            let ch = (rc.bottom - rc.top).max(1);
            let mut drew = false;
            if let Some(s) = shot().lock().unwrap().as_ref() {
                if s.w > 0 && s.h > 0 && !s.px.is_empty() {
                    let mut hdr: BITMAPINFO = std::mem::zeroed();
                    hdr.bmiHeader = BITMAPINFOHEADER {
                        biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                        biWidth: s.w,
                        biHeight: -s.h, // 自上而下
                        biPlanes: 1,
                        biBitCount: 32,
                        biCompression: 0,
                        biSizeImage: 0,
                        biXPelsPerMeter: 0,
                        biYPelsPerMeter: 0,
                        biClrUsed: 0,
                        biClrImportant: 0,
                    };
                    SetStretchBltMode(hdc, HALFTONE);
                    let n = StretchDIBits(
                        hdc,
                        0,
                        0,
                        cw,
                        ch,
                        0,
                        0,
                        s.w,
                        s.h,
                        s.px.as_ptr() as *const c_void,
                        &hdr,
                        DIB_RGB_COLORS,
                        SRCCOPY,
                    );
                    // 32bpp BI_RGB + StretchDIBits：GDI 直接把位图（含已置 255 的 alpha）
                    // 拷进重定向表面 → DWM 合成出来是不透明的（DwmRegisterThumbnail 验证过）
                    drew = n > 0;
                }
            }
            if !drew {
                FillRect(hdc, &rc, bg_brush() as *mut c_void);
                info = format!("[poster] 海报无帧可画→兜底底色 {}x{}", cw, ch);
            }
            EndPaint(hwnd, &ps);
        }
        if !info.is_empty() {
            log(&info);
        }
        return 0;
    }
    DefWindowProcW(hwnd, msg, wp, lp)
}

fn class_ready() -> bool {
    static READY: OnceLock<bool> = OnceLock::new();
    *READY.get_or_init(|| {
        let name = wide(POSTER_CLASS);
        let wc = WNDCLASSEXW {
            cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
            style: 0,
            lpfnWndProc: Some(poster_proc),
            cbClsExtra: 0,
            cbWndExtra: 0,
            hInstance: unsafe { GetModuleHandleW(ptr::null()) },
            hIcon: ptr::null_mut(),
            hCursor: ptr::null_mut(),
            hbrBackground: ptr::null_mut(),
            lpszMenuName: ptr::null(),
            lpszClassName: name.as_ptr(),
            hIconSm: ptr::null_mut(),
        };
        let ok = unsafe { RegisterClassExW(&wc) } != 0;
        if !ok {
            log(&format!(
                "[poster] 注册海报窗口类失败（{}）",
                std::io::Error::last_os_error()
            ));
        }
        ok
    })
}

// ---------------------------------------------------------------------------
// 抓帧：屏幕 DC 把主窗口客户区 BitBlt 进 32bpp DIB
// ---------------------------------------------------------------------------

/// 抓主窗口客户区当前屏幕画面。`(ox, oy, cw, ch)` 为客户区屏幕矩形（物理 px）。
fn grab(cx: i32, cy: i32, cw: i32, ch: i32) -> Option<Shot> {
    if cw <= 0 || ch <= 0 || cw > 8192 || ch > 8192 {
        return None;
    }
    unsafe {
        let screen = GetDC(ptr::null_mut());
        if screen.is_null() {
            return None;
        }
        let mem = CreateCompatibleDC(screen);
        if mem.is_null() {
            ReleaseDC(ptr::null_mut(), screen);
            return None;
        }
        let mut hdr: BITMAPINFO = std::mem::zeroed();
        hdr.bmiHeader = BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: cw,
            biHeight: -ch, // 自上而下
            biPlanes: 1,
            biBitCount: 32,
            biCompression: 0,
            biSizeImage: 0,
            biXPelsPerMeter: 0,
            biYPelsPerMeter: 0,
            biClrUsed: 0,
            biClrImportant: 0,
        };
        let mut bits: *mut c_void = ptr::null_mut();
        let hbm = CreateDIBSection(mem, &hdr, DIB_RGB_COLORS, &mut bits, ptr::null_mut(), 0);
        let mut out: Option<Shot> = None;
        if !hbm.is_null() && !bits.is_null() {
            let old = SelectObject(mem, hbm as *mut c_void);
            let ok = BitBlt(mem, 0, 0, cw, ch, screen, cx, cy, SRCCOPY) != 0;
            SelectObject(mem, old);
            if ok {
                let n = (cw as usize) * (ch as usize) * 4;
                // DIB 里 alpha 字节按约定可能为 0（GDI 不填 alpha）；置 255，屏幕 DC 之前
                // 的 alpha 无意义，置满确保任何按 alpha 走的路径都当它不透明。
                let mut px = vec![0u8; n];
                ptr::copy_nonoverlapping(bits as *const u8, px.as_mut_ptr(), n);
                let mut i = 3;
                while i < px.len() {
                    px[i] = 255;
                    i += 4;
                }
                out = Some(Shot { w: cw, h: ch, px });
            }
            DeleteObject(hbm as *mut c_void);
        }
        DeleteDC(mem);
        ReleaseDC(ptr::null_mut(), screen);
        out
    }
}

/// 主窗口客户区屏幕矩形 (x, y, w, h)。
fn client_screen_rect(main: HWND) -> Option<(i32, i32, i32, i32)> {
    unsafe {
        let mut rc: RECT = std::mem::zeroed();
        if GetClientRect(main, &mut rc) == 0 {
            return None;
        }
        let w = rc.right - rc.left;
        let h = rc.bottom - rc.top;
        if w <= 0 || h <= 0 {
            return None;
        }
        let mut pt = POINT { x: 0, y: 0 };
        if ClientToScreen(main, &mut pt) == 0 {
            return None;
        }
        Some((pt.x, pt.y, w, h))
    }
}

// ---------------------------------------------------------------------------
// 遮挡判定：z 序在主窗口之上的顶层窗口并集是否盖满主窗口客户区
// ---------------------------------------------------------------------------

struct CovCtx {
    target: HWND,
    pid: u32,
    rect: RECT,
    gx: usize,
    gy: usize,
    cells: [u16; GX * GY],
}

unsafe extern "system" fn cover_cb(hwnd: HWND, lp: LPARAM) -> BOOL {
    let ctx = &mut *(lp as *mut CovCtx);
    if hwnd == ctx.target {
        return 0; // 走到目标自己：下面的窗口都不算「盖在它上面」
    }
    let mut pid: u32 = 0;
    GetWindowThreadProcessId(hwnd, &mut pid);
    if pid == ctx.pid {
        return 1; // 自家其它窗口（宿主/画中画/提示）不算遮挡
    }
    if IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 {
        return 1;
    }
    // 被 DWM 隐身的窗口（UWP 挂起后的幽灵窗等）不可见，不能算遮挡
    let mut cloaked: u32 = 0;
    if DwmGetWindowAttribute(
        hwnd,
        DWMWA_CLOAKED as u32,
        &mut cloaked as *mut u32 as *mut c_void,
        std::mem::size_of::<u32>() as u32,
    ) == 0
        && cloaked != 0
    {
        return 1;
    }
    let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
    if ex & (WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW) != 0 {
        return 1; // 分层/点击穿透/工具窗（浮标、提示、Overlay）不参与遮挡判定
    }
    let mut cls = [0u16; 64];
    let n = GetClassNameW(hwnd, cls.as_mut_ptr(), cls.len() as i32);
    if n > 0 {
        let name = String::from_utf16_lossy(&cls[..n as usize]);
        if matches!(
            name.as_str(),
            "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd" | "Button"
        ) {
            return 1; // 桌面 / 任务栏 永远不算「盖住」
        }
    }
    let mut r: RECT = std::mem::zeroed();
    if GetWindowRect(hwnd, &mut r) == 0 {
        return 1;
    }
    if r.right <= r.left || r.bottom <= r.top {
        return 1;
    }
    if r.right <= ctx.rect.left || r.left >= ctx.rect.right || r.bottom <= ctx.rect.top || r.top >= ctx.rect.bottom {
        return 1; // 不相交
    }
    let cw = (ctx.rect.right - ctx.rect.left) as f64;
    let ch = (ctx.rect.bottom - ctx.rect.top) as f64;
    for j in 0..ctx.gy {
        let cy = ctx.rect.top as f64 + (j as f64 + 0.5) * ch / ctx.gy as f64;
        if cy < r.top as f64 || cy > r.bottom as f64 {
            continue;
        }
        for i in 0..ctx.gx {
            let cx = ctx.rect.left as f64 + (i as f64 + 0.5) * cw / ctx.gx as f64;
            if cx >= r.left as f64 && cx <= r.right as f64 {
                ctx.cells[j * ctx.gx + i] = ctx.cells[j * ctx.gx + i].saturating_add(1);
            }
        }
    }
    1
}

/// 返回 (盖住的格子数, 总格子数)。0 = 完全没被盖住。
fn coverage(main: HWND) -> (usize, usize) {
    let Some((cx, cy, cw, ch)) = client_screen_rect(main) else {
        return (0, 1);
    };
    let pid = unsafe {
        let mut p: u32 = 0;
        GetWindowThreadProcessId(main, &mut p);
        p
    };
    let total = GX * GY;
    let ctx = CovCtx {
        target: main,
        pid,
        rect: RECT { left: cx, top: cy, right: cx + cw, bottom: cy + ch },
        gx: GX,
        gy: GY,
        cells: [0; GX * GY],
    };
    // 用 Box 把上下文钉在堆上，回调期间地址不变
    let mut boxed = Box::new(ctx);
    unsafe {
        EnumWindows(Some(cover_cb), &mut *boxed as *mut CovCtx as LPARAM);
    }
    let hit = boxed.cells.iter().filter(|c| **c > 0).count();
    (hit, total)
}

// ---------------------------------------------------------------------------
// 状态刷新（只在 UI 线程跑：wnd_proc / 投递的 WM_POSTER_TICK）
// ---------------------------------------------------------------------------

fn view_on_main(main: HWND) -> bool {
    // 播放器还没建 / 拿不到锁：按「没切到画中画」处理（此时画面洞可能还不存在，海报只是保险）
    let Some(app) = APP.get() else { return true };
    let st = app.state::<crate::bridge::AppState>();
    if let Ok(g) = st.player.try_lock() {
        if let Some(p) = g.as_ref() {
            return p.view_target_hwnd() == main as usize;
        }
    }
    true
}

/// 画面宿主此刻是否已在主窗口里上屏。`None` = 拿不到播放器状态（按「还没好」算，
/// 下一拍再问）；`Some(true)` = 宿主可见，或者没有画面要等（没起播 / 不在主窗口）。
fn host_live(main: HWND) -> Option<bool> {
    let app = APP.get()?;
    let st = app.state::<crate::bridge::AppState>();
    let Ok(g) = st.player.try_lock() else {
        return None;
    };
    let Some(p) = g.as_ref() else {
        return Some(true);
    };
    if p.view_target_hwnd() != main as usize {
        return Some(true);
    }
    Some(p.view_host_live())
}

/// 主窗口窗口过程在移动/缩放/显隐/激活/最小化拦截之后调；`grab_now` = 强制现抓一帧。
pub fn refresh(grab_now: bool, why: &str) {
    let main = hwnd_of(MAIN.load(Ordering::SeqCst));
    if main.is_null() || unsafe { IsWindow(main) } == 0 {
        return;
    }
    let poster = hwnd_of(POSTER.load(Ordering::SeqCst));
    if poster.is_null() {
        return;
    }
    let hidden = unsafe { IsWindowVisible(main) } == 0;
    let iconic = unsafe { IsIconic(main) } != 0;
    let down = hidden || iconic;
    let fg_main = unsafe { GetForegroundWindow() } == main;
    // 画中画期间主窗口没有画面洞：撤掉海报不参与
    let on_main = view_on_main(main);
    // 前台窗口必在 z 序最上、不可能被完全遮挡：自己同步算一遍，盖掉 poller 最多 110ms 的
    // 滞后，免得「点回窗口后海报还多挂一帧」。非前台时用 poller 的结果（不增加 EnumWindows 频次）。
    let (occluded, clear) = if !iconic && !hidden && fg_main {
        let (hit, total) = coverage(main);
        (hit >= total, hit == 0)
    } else {
        (OCCLUDED.load(Ordering::SeqCst), CLEAR.load(Ordering::SeqCst))
    };
    // 任务切换器/任务视图开着 = 等同被全屏盖住（缩略图此刻正在被 DWM 抓）。
    // 此时屏幕上是切换器本身，绝不能去抓帧（会把切换器/别的窗口缩略图抓进海报），
    // 所以 `clear` 也必须跟着清掉；`key_down(VK_TAB)` 兜住「按下 Tab 到 poller 置位」
    // 之间 ≤25ms 的竞态窗口。
    let switcher = SWITCHER.load(Ordering::SeqCst) || key_down(VK_TAB);
    let occluded = occluded || switcher;
    let clear = clear && !occluded;

    let mut g = ui().lock().unwrap();
    let now = Instant::now();

    if !on_main {
        if g.shown {
            unsafe { ShowWindow(poster, SW_HIDE) };
            g.shown = false;
        }
        g.concealed = false;
        g.down = down;
        g.hold_until = None;
        g.hold_cap = None;
        g.host_ok_at = None;
        g.pin_until = None;
        return;
    }

    // ---- 状态机第一步：记 down、布置过渡期 ----
    // 【坑，第 4 轮真机验收抓到的】最小化期间 `GetClientRect` 会返回 0×0；旧写法在函数开头
    // 拿 `client_screen_rect` 失败就直接 return，`g.down` 永远停在 false → 还原时
    // 「g.down && !down」不成立，HOLD 一次都没生效，海报只撑到 PIN 过期，正好卡在还原
    // 动画中间被撤掉 → 画面洞又透出后面的窗口。所以状态机绝不因矩形缺失提前退出，
    // 矩形只用于抓帧与海报尺寸。
    let hold_begin = g.down && !down;
    if hold_begin {
        g.hold_until = Some(now + HOLD);
        g.hold_cap = Some(now + HOLD_MAX);
        g.host_ok_at = None;
    }
    g.down = down;

    let pinned = g.pin_until.map(|t| now < t).unwrap_or(false);
    if !pinned {
        g.pin_until = None;
    }
    // ---- 状态机第二步：过渡期（还原后继续盖）----
    // 继续盖的条件（满足其一，且未到硬上限）：
    //   · 还没盖满 HOLD（系统还原动画在走，动画画的正是主窗口表面 = 要看到海报）；
    //   · 宿主还没回到屏上（画面洞是空的，撤海报就透桌面）；
    //   · 宿主刚上屏不满 SETTLE（等它把第一帧合成出来）。
    let mut holding = g.hold_until.map(|t| now < t).unwrap_or(false);
    if !down && (holding || g.host_ok_at.is_some()) {
        match host_live(main) {
            Some(true) => {
                if g.host_ok_at.is_none() {
                    g.host_ok_at = Some(now);
                    log(&format!(
                        "[poster] 过渡期：宿主已上屏（{}ms 后撤海报，最短盖到 {}ms）",
                        SETTLE.as_millis(),
                        HOLD.as_millis()
                    ));
                }
            }
            _ => g.host_ok_at = None,
        }
    }
    if g.host_ok_at.map(|t| now < t + SETTLE).unwrap_or(false) {
        holding = true;
    }
    if let Some(cap) = g.hold_cap {
        if now >= cap {
            holding = false;
        }
    }
    if !holding {
        g.hold_until = None;
        g.hold_cap = None;
        g.host_ok_at = None;
    }
    let concealed = down || occluded || pinned || holding;

    let rect = client_screen_rect(main);

    // 缓存刷新：窗口可见、完全没被盖住、且不在「自己拿海报盖着」的状态时重抓（顺带作为当前帧）。
    // 被遮挡 / 切换器开着时屏幕上不是窗口本身；过渡期/钉住时屏幕上正是海报自己；
    // 宿主还没上屏时画面洞是空的（抓到的会是后面的桌面）—— 这些一律不抓，免得污染缓存。
    let since = now_ms().wrapping_sub(LAST_GRAB_MS.load(Ordering::SeqCst));
    let want_grab = grab_now || since >= GRAB_EVERY.as_millis() as u32;
    let mut fresh = false;
    if want_grab && !down && !holding && (!pinned || grab_now) {
        let host_ok = matches!(host_live(main), Some(true));
        if clear && host_ok {
            if let Some((cx, cy, cw, ch)) = rect {
                match grab(cx, cy, cw, ch) {
                    Some(s) => {
                        *shot().lock().unwrap() = Some(s);
                        FRAME_SEQ.fetch_add(1, Ordering::SeqCst);
                        LAST_GRAB_MS.store(now_ms(), Ordering::SeqCst);
                        fresh = true;
                    }
                    None => {
                        if now_ms().wrapping_sub(SKIP_LOG_MS.load(Ordering::Relaxed)) >= SKIP_LOG_GAP {
                            SKIP_LOG_MS.store(now_ms(), Ordering::Relaxed);
                            log(&format!(
                                "[poster] 抓帧失败（BitBlt/DIBSection 返回空）客户区={}x{}",
                                cw, ch
                            ));
                        }
                    }
                }
            }
        } else if now_ms().wrapping_sub(SKIP_LOG_MS.load(Ordering::Relaxed)) >= SKIP_LOG_GAP {
            SKIP_LOG_MS.store(now_ms(), Ordering::Relaxed);
            log(&format!(
                "[poster] 抓帧跳过：clear={} 宿主上屏={}（fg主窗={} occluded={} switcher={} hidden={} iconic={}）",
                clear, host_ok, fg_main, occluded, switcher, hidden, iconic
            ));
        }
    }

    if concealed {
        let (cw, ch) = rect.map(|r| (r.2, r.3)).unwrap_or((0, 0));
        // 最小化/隐藏期间客户区矩形不可信（`GetClientRect` 会返回 0×0 或 215x26 这类残值）：
        // 沿用上次铺好的尺寸，不能拿残值去 resize 海报，否则快照里只剩一小条。
        let (pw, ph) = if down || cw < 64 || ch < 64 {
            if g.last_w >= 64 && g.last_h >= 64 {
                (g.last_w, g.last_h)
            } else {
                (cw.max(1), ch.max(1))
            }
        } else {
            (cw, ch)
        };
        // 进入/维持：海报铺满客户区并提到 WebView2 子窗口之上
        let seq = FRAME_SEQ.load(Ordering::SeqCst);
        let repaint = !g.shown || g.last_w != pw || g.last_h != ph || g.painted_seq != seq;
        let ok = unsafe {
            SetWindowPos(
                poster,
                HWND_TOP,
                0,
                0,
                pw,
                ph,
                SWP_NOACTIVATE | SWP_SHOWWINDOW,
            )
        } != 0;
        if repaint {
            // 同步重绘：调用方返回后（紧接着的最小化/让出）表面里已经是海报
            unsafe {
                RedrawWindow(
                    poster,
                    ptr::null(),
                    ptr::null_mut(),
                    RDW_INVALIDATE | RDW_UPDATENOW | RDW_ALLCHILDREN,
                );
            }
            g.painted_seq = seq;
        }
        if !g.shown || !g.concealed {
            log(&format!(
                "[poster] 盖上（{why}{}{}{}{}）{}x{} 新帧={} 帧序号={} poster_ok={}",
                if iconic { " 最小化" } else { "" },
                if hidden { " 隐藏" } else { "" },
                if occluded && !down { " 被完全遮挡" } else { "" },
                if holding { " 还原过渡" } else { "" },
                pw,
                ph,
                fresh,
                seq,
                ok
            ));
        }
        g.shown = true;
        g.concealed = true;
        g.last_w = pw;
        g.last_h = ph;
    } else if g.shown || g.concealed {
        // 撤掉：宿主此时已在主窗口正下方（wnd_proc 里先 sync 再 refresh）
        unsafe {
            ShowWindow(poster, SW_HIDE);
            InvalidateRect(main, ptr::null(), 0);
        }
        log(&format!(
            "[poster] 撤下（{why}）down={} pinned={} hidden={} iconic={} 宿主上屏={}",
            down,
            pinned,
            hidden,
            iconic,
            matches!(host_live(main), Some(true))
        ));
        g.shown = false;
        g.concealed = false;
        g.last_w = 0;
        g.last_h = 0;
    }
}

/// `WM_SYSCOMMAND / SC_MINIMIZE` 到达时（旧过程处理之前）：立刻盖海报并现抓一帧。
pub fn before_minimize() {
    let main = hwnd_of(MAIN.load(Ordering::SeqCst));
    if main.is_null() || unsafe { IsWindow(main) } == 0 {
        return;
    }
    {
        let mut g = ui().lock().unwrap();
        g.pin_until = Some(Instant::now() + PIN);
    }
    refresh(true, "最小化前");
    // 等一次合成：确保海报已经进主窗口的合成表面，随后系统抓的最小化快照/动画才带画面
    unsafe {
        DwmFlush();
    }
}

/// 窗口消息后置钩子（win_shell 的 wnd_proc 调）。
pub fn on_window_msg(msg: u32) {
    if msg == WM_SYSCOMMAND {
        return;
    }
    // 先让宿主持平（wnd_proc 已经 sync 过），再刷海报
    refresh(false, "窗口消息");
}

/// poller 投递的 WM_POSTER_TICK：UI 线程里刷一次。
pub fn on_tick() {
    refresh(false, "轮询");
}

// ---------------------------------------------------------------------------
// 安装 + 轮询线程
// ---------------------------------------------------------------------------

pub fn install(app: &AppHandle, main_hwnd: isize) {
    if main_hwnd == 0 {
        log("[poster] 主窗口句柄为空，海报机制未安装");
        return;
    }
    let _ = APP.set(app.clone());
    MAIN.store(main_hwnd, Ordering::SeqCst);
    if !class_ready() {
        return;
    }
    let name = wide(POSTER_CLASS);
    let hwnd = unsafe {
        CreateWindowExW(
            0,
            name.as_ptr(),
            ptr::null(),
            WS_CHILD | WS_CLIPSIBLINGS,
            0,
            0,
            1,
            1,
            hwnd_of(main_hwnd),
            ptr::null_mut(),
            GetModuleHandleW(ptr::null()),
            ptr::null(),
        )
    };
    if hwnd.is_null() {
        log(&format!(
            "[poster] 创建海报子窗口失败（{}）",
            std::io::Error::last_os_error()
        ));
        return;
    }
    POSTER.store(hwnd as isize, Ordering::SeqCst);
    log("[poster] 海报子窗口已创建（缩略图/还原动画兜底）");

    let main = main_hwnd as usize;
    std::thread::Builder::new()
        .name("nemo-poster-poll".into())
        .spawn(move || {
            let mut last_cov: Option<Instant> = None;
            let mut tab_seen = false;
            let mut sw_prev = false;
            loop {
                std::thread::sleep(KEY_POLL);
                let h = main as HWND;
                if unsafe { IsWindow(h) } == 0 {
                    break;
                }
                // ---- 任务切换器 / 任务视图：Alt 或 Win 按住，且期间按过 Tab；修饰键一松即结束 ----
                // GetAsyncKeyState 读全局按键状态，不要求本进程有焦点，也不注入任何输入。
                let mod_down =
                    key_down(VK_LMENU) || key_down(VK_RMENU) || key_down(VK_LWIN) || key_down(VK_RWIN);
                if !mod_down {
                    tab_seen = false;
                } else if key_down(VK_TAB) {
                    tab_seen = true;
                }
                let sw = mod_down && tab_seen;
                if sw != sw_prev {
                    SWITCHER.store(sw, Ordering::SeqCst);
                    sw_prev = sw;
                }
                // ---- 遮挡网格（按 POLL 节流）----
                if last_cov.map(|t| t.elapsed() >= POLL).unwrap_or(true) {
                    let (hit, total) = coverage(h);
                    OCCLUDED.store(hit >= total, Ordering::SeqCst);
                    CLEAR.store(hit == 0, Ordering::SeqCst);
                    last_cov = Some(Instant::now());
                }
                unsafe {
                    PostMessageW(h, WM_POSTER_TICK, 0, 0);
                }
            }
        })
        .ok();
}
