//! Windows 画面视图：在宿主 HWND 里开一块**子窗口**，把它的句柄喂给 libmpv 的 `wid`。
//!
//! 与 macOS 的 `view.rs` 是两条完全不同的渲染路线，别混：
//!   * macOS：mpv 走 render API（GPU 离屏 FBO / 软件 rgb0 回读）→ `CALayer.contents` 上屏；
//!     WKWebView 是 layer-backed 的，直接贴 NSOpenGLView 会黑屏（见 view.rs 头注释）。
//!   * Windows：**不需要** offscreen 渲染，也不需要回读像素。mpv 的 `vo=gpu-next` +
//!     `wid=<hwnd>` 自己在子窗口里建 D3D11 swapchain 并出画面。我们只负责：
//!     ① 建子窗口；② 把它按网页报的**四边内缩量**摆到正确位置；③ 永远压在 WebView2 下面。
//!
//! z 序（自下而上）：
//!   `宿主 HWND` → `本文件的 mpv 子窗口（mpv 自渲染）` → `透明 WebView2` → `网页 UI`
//!
//! 为什么子窗口必须 `HWND_BOTTOM`：mpv 的子窗口与 WebView2 的窗口是**兄弟**关系，
//! 谁后建谁在上面。后建的是 WebView2（先建窗口、再建内核），可一旦窗口 Resized / 显示，
//! z 序可能被系统重排；每次 `SetWindowPos(host, HWND_BOTTOM, ..)` 都显式压底，
//! 这样鼠标点击永远落在 WebView2 上（网页层拿到点击 → 再经桥控制 mpv），
//! 视频上盖着的那层透明网页依旧能收到滚轮 / 双击 / 右键。
//!
//! 坐标系：网页报的 `l/t/r/b` 与 `vw/vh` 都是 **CSS px**（左上原点、相对网页视口）；
//! 子窗口要的是**物理像素**、相对宿主客户区。换算是 `× scale_factor`，
//! scale 取 `GetDpiForWindow(宿主)`（125% → 1.25、150% → 1.5），每落一次几何现读，
//! 跨屏拖动触发 `WM_DPICHANGED` → Tauri `ScaleFactorChanged` → 主程序再调
//! `player.on_window_resized()`，自然跟上新的 DPI。

use std::ffi::c_void;
use std::ptr;
use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
use std::sync::Mutex;

use windows_sys::Win32::Foundation::{HWND, RECT};
use windows_sys::Win32::UI::HiDpi::GetDpiForWindow;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DestroyWindow, GetClientRect, IsWindow, SetWindowPos, ShowWindow, HWND_BOTTOM,
    SWP_NOACTIVATE, SW_HIDE, SW_SHOWNA, WS_CHILD, WS_CLIPCHILDREN, WS_CLIPSIBLINGS,
};

/// 给 `CreateWindowExW` 用的类名。用系统自带的 `STATIC`（不注册自定义窗口类、不需要
/// `RegisterClassExW` 与 WndProc）—— 这块窗口只当 mpv 的「画布底座」，mpv 自己会在它
/// 里面再建子窗口，`STATIC` 的默认行为（不画东西、不抢焦点）正合适。
const HOST_CLASS: &str = "STATIC";

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn hwnd_of(v: isize) -> HWND {
    v as HWND
}

pub struct WinView {
    /// 我们自己建的那块子窗口（mpv 的 `wid` 就是它）。0 = 没建起来。
    host: AtomicIsize,
    /// 宿主窗口（Tauri 主窗的 HWND），只读。
    parent: AtomicIsize,
    /// 逻辑可见性：起播首帧前隐藏、首帧后显示、流结束隐藏（与 macOS 的 `set_hidden` 同语义）。
    visible: AtomicBool,
    /// 上一次落地的子窗口矩形（物理 px：x,y,w,h），用于幂等去重。
    rect: Mutex<(i32, i32, i32, i32)>,
}

// 字段全是原子量 / 互斥量 / 整数句柄，天然 Send+Sync；`MpvView` 外面已有 unsafe impl。
impl WinView {
    /// 在 `parent`（宿主 HWND）里建子窗口。`_below` 只为与 macOS 的
    /// `attach(host, below)` 保持同一签名，Windows 上不用（z 序靠 HWND_BOTTOM）。
    pub fn attach(parent: *mut c_void, _below: *mut c_void) -> Option<WinView> {
        if parent.is_null() {
            return None;
        }
        let cls = wide(HOST_CLASS);
        let hwnd = unsafe {
            CreateWindowExW(
                0,
                cls.as_ptr(),
                ptr::null(),
                WS_CHILD | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
                0,
                0,
                1,
                1,
                parent as HWND,
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null(),
            )
        };
        if hwnd.is_null() {
            eprintln!("[mpv] 建 mpv 子窗口失败（get_last_error={}）", std::io::Error::last_os_error());
            return None;
        }
        // 先压到最底并保持隐藏：等首帧 / 第一次几何落地再显示，避免起播前露一块黑。
        unsafe {
            SetWindowPos(hwnd, HWND_BOTTOM, 0, 0, 1, 1, SWP_NOACTIVATE);
        }
        Some(WinView {
            host: AtomicIsize::new(hwnd as isize),
            parent: AtomicIsize::new(parent as isize),
            visible: AtomicBool::new(false),
            rect: Mutex::new((0, 0, 0, 0)),
        })
    }

    /// 交给 mpv 的 `wid` 用（Player::new 里 `apply_options` 之前取）。
    pub fn host_hwnd(&self) -> isize {
        self.host.load(Ordering::SeqCst)
    }

    fn scale(&self) -> f64 {
        let p = self.parent.load(Ordering::SeqCst);
        if p == 0 {
            return 1.0;
        }
        let dpi = unsafe { GetDpiForWindow(hwnd_of(p)) };
        if dpi == 0 {
            1.0
        } else {
            dpi as f64 / 96.0
        }
    }

    fn parent_client(&self) -> (i32, i32) {
        let p = self.parent.load(Ordering::SeqCst);
        if p == 0 {
            return (0, 0);
        }
        let mut r = RECT { left: 0, top: 0, right: 0, bottom: 0 };
        let ok = unsafe { GetClientRect(hwnd_of(p), &mut r) };
        if ok == 0 || r.right <= r.left || r.bottom <= r.top {
            return (0, 0);
        }
        (r.right - r.left, r.bottom - r.top)
    }

    /// 摆位并落地（幂等）：矩形没变就不碰窗口。
    fn place(&self, x: i32, y: i32, w: i32, h: i32) -> bool {
        let host = self.host.load(Ordering::SeqCst);
        if host == 0 {
            return false;
        }
        let w = w.max(1);
        let h = h.max(1);
        {
            let mut last = self.rect.lock().unwrap();
            if *last == (x, y, w, h) {
                return false;
            }
            *last = (x, y, w, h);
        }
        let ok = unsafe {
            SetWindowPos(hwnd_of(host), HWND_BOTTOM, x, y, w, h, SWP_NOACTIVATE) != 0
        };
        if !ok {
            // 没落地就把去重记录清掉，下次还试
            *self.rect.lock().unwrap() = (0, 0, 0, 0);
            eprintln!("[mpv] SetWindowPos 失败 host={host:#x} ({x},{y},{w},{h})");
        }
        ok
    }

    /// 网页报的四边内缩量（CSS px）→ 子窗口物理矩形。
    ///
    /// `host_w/host_h` 是网页视口（CSS px）。网页层还没报过尺寸（0）时用宿主客户区
    /// 物理尺寸 ÷ scale 兜底；两者都拿不到就返回 false（不摆）。
    pub fn apply_geometry(
        &self,
        l: f64,
        t: f64,
        right: f64,
        b: f64,
        host_w: f64,
        host_h: f64,
        _presentation: Option<(f64, f64)>,
    ) -> bool {
        let s = self.scale();
        let (cw, ch) = self.parent_client();
        if cw <= 0 || ch <= 0 {
            return false;
        }
        let vw = if host_w > 0.0 { host_w } else { cw as f64 / s };
        let vh = if host_h > 0.0 { host_h } else { ch as f64 / s };
        let x = (l * s).round() as i32;
        let y = (t * s).round() as i32;
        let w = ((vw - l - right) * s).round() as i32;
        let h = ((vh - t - b) * s).round() as i32;
        if w < 1 || h < 1 {
            return false;
        }
        // 子窗口不能越出宿主客户区（网页层偶发的迟到契约可能带旧尺寸）
        let x = x.clamp(0, (cw - 1).max(0));
        let y = y.clamp(0, (ch - 1).max(0));
        let w = w.min(cw - x).max(1);
        let h = h.min(ch - y).max(1);
        self.place(x, y, w, h)
    }

    /// 铺满宿主客户区（画中画 / 兜底）。
    pub fn fit_host(&self) -> bool {
        let (cw, ch) = self.parent_client();
        if cw <= 0 || ch <= 0 {
            return false;
        }
        self.place(0, 0, cw, ch)
    }

    pub fn set_hidden(&self, hidden: bool) {
        let host = self.host.load(Ordering::SeqCst);
        if host == 0 {
            return;
        }
        let prev = self.visible.swap(!hidden, Ordering::SeqCst);
        if hidden {
            if prev {
                unsafe { ShowWindow(hwnd_of(host), SW_HIDE) };
            }
        } else {
            // SW_SHOWNA：显示但不抢激活/焦点 —— 焦点必须留给 WebView2，否则键盘全被
            // mpv 子窗口吃掉（input-vo-keyboard=no 也挡不住窗口级激活切换）。
            unsafe {
                ShowWindow(hwnd_of(host), SW_SHOWNA);
            }
            // 刚显示出来会被系统放到兄弟最上面，再压一次底
            let r = *self.rect.lock().unwrap();
            unsafe {
                SetWindowPos(hwnd_of(host), HWND_BOTTOM, r.0, r.1, r.2.max(1), r.3.max(1), SWP_NOACTIVATE);
            }
        }
    }

    /// 自述：写进 `[mpv] 首帧已上屏 · 视图 …`（Windows 版）。
    pub fn debug_state(&self) -> String {
        let host = self.host.load(Ordering::SeqCst);
        let parent = self.parent.load(Ordering::SeqCst);
        let r = *self.rect.lock().unwrap();
        format!(
            "win host={host:#x} parent={parent:#x} visible={} rect=({},{},{},{}) scale={:.2}",
            self.visible.load(Ordering::SeqCst),
            r.0,
            r.1,
            r.2,
            r.3,
            self.scale()
        )
    }

    pub fn is_alive(&self) -> bool {
        let host = self.host.load(Ordering::SeqCst);
        host != 0 && unsafe { IsWindow(hwnd_of(host)) } != 0
    }

    pub fn destroy(&self) {
        let host = self.host.load(Ordering::SeqCst);
        if host != 0 && unsafe { IsWindow(hwnd_of(host)) } != 0 {
            unsafe { DestroyWindow(hwnd_of(host)) };
        }
        self.host.store(0, Ordering::SeqCst);
    }
}
