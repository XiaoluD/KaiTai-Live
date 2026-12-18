//! Windows 画面视图：开一块**顶层弹窗**当 mpv 的 `wid` 宿主，让透明主窗口的「洞」透出画面。
//!
//! 与 macOS 的 `view.rs` 是两条完全不同的渲染路线，别混：
//!   * macOS：mpv 走 render API（GPU 离屏 FBO / 软件 rgb0 回读）→ `CALayer.contents` 上屏；
//!   * Windows：**不需要** offscreen 渲染，也不需要回读像素。mpv 的 `vo=gpu-next` +
//!     `wid=<hwnd>` 自己在窗口里建 D3D11 swapchain 并出画面。我们只负责：
//!     ① 建宿主窗口；② 把它按网页报的**四边内缩量**摆到正确位置；③ 永远压在主窗口下面。
//!
//! ## 为什么宿主是**顶层弹窗**而不是主窗口的子窗口（2026-12-17 真机定案）
//!
//! 一开始按 macOS 的思路做成 `WS_CHILD` 子窗口，再让 Tauri 的 `.transparent(true)`
//! 透明 WebView2 盖在上面。真机上网页层确实全透明了（`#screen` 计算样式
//! `rgba(0,0,0,0)`、`html.native .screen{background:0 0}` 命中），但屏幕上是**一片
//! 均匀的暗色 `#0C0C0C`**，看不到 mpv 画面；把 WebView2 容器 `ShowWindow(SW_HIDE)`
//! 立刻露出彩条 —— 说明被盖住了。
//!
//! 原因：tao 在 Windows 上实现 `transparent(true)` 是给**顶层窗口**挂
//! `DwmEnableBlurBehindWindow`（空 blur 区），DWM 做 alpha 合成的对象是「顶层窗口
//! 背后的东西」（桌面 / z 序在它下面的其它顶层窗口）；**同进程的兄弟子窗口不在
//! 合成链里**（WebView2 走 DirectComposition，透明处直接透到顶层窗口之后）。
//! 实测：清空 `document.body` 并让根元素透明后，窗口区域像素与「把窗口最小化后
//! 同一屏幕坐标」的背景完全一致 —— 透出的是背后的桌面，不是兄弟子窗口。
//!
//! 所以宿主改成**无激活、无任务栏按钮的顶层弹窗**，靠 `SetWindowPos(host, target, ..)`
//! 把自己插在主窗口（或画中画窗口）**正下方**的 z 序位置：
//!
//! ```text
//!   桌面 / 其它窗口 → [mpv 宿主弹窗（本文件，顶层）] → [Tauri 主窗口（透明洞）] → 网页 UI
//! ```
//!
//! 跟随与遮挡的几条规矩：
//!   * 主窗口移动 / 缩放 / 激活 / 还原：`win_shell.rs` 在主窗口的窗口过程里转发消息，
//!     这里 `sync()` 重算屏幕矩形并重新插回 target 正下方（`GetWindow(target, GW_HWNDNEXT)
//!     == host` 时跳过，幂等）。
//!   * 主窗口最小化 / 隐藏：宿主跟着藏；还原时再按 `visible`（逻辑可见性，首帧后为真）显示。
//!   * 画中画：`pip` 窗口是 `always_on_top` 的顶层窗口，宿主插在它正下方并同步拿
//!     `TOPMOST` 属性；退出画中画只需把 target 换回主窗口，**不用 `SetParent`**，
//!     mpv 的 swapchain 绑的是宿主 HWND，句柄始终不变、渲染不中断。
//!
//! 坐标系：网页报的 `l/t/r/b` 与 `vw/vh` 都是 **CSS px**（左上原点、相对网页视口）；
//! 宿主要的是**物理像素**、屏幕坐标（= target 客户区原点 + 内缩量）。
//! 换算是 `× scale_factor`，scale 取 `GetDpiForWindow(target)`（125% → 1.25、
//! 150% → 1.5），每次落地现读，跨屏拖动触发 `WM_DPICHANGED` → 主程序调
//! `on_window_resized()` / 窗口过程调 `sync()`，自然跟上新的 DPI。

use std::ffi::c_void;
use std::ptr;
use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
use std::sync::{Mutex, OnceLock};

use windows_sys::Win32::Foundation::{HWND, LRESULT, POINT, RECT, WPARAM};
use windows_sys::Win32::Graphics::Gdi::ClientToScreen;
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::HiDpi::GetDpiForWindow;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, GetClientRect, GetWindow, IsIconic, IsWindow,
    IsWindowVisible, RegisterClassExW, SetWindowPos, ShowWindow, GW_HWNDNEXT, HWND_NOTOPMOST,
    HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW, SW_HIDE, WM_ERASEBKGND,
    WNDCLASSEXW, WS_CLIPCHILDREN, WS_CLIPSIBLINGS, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_POPUP,
};

/// 自注册窗口类名（`STATIC` 是给子窗口用的，顶层 `WS_POPUP` + `STATIC` 会带对话框底色
/// 与 `WM_NCHITTEST` 的额外语义；自己注册一个只回 `DefWindowProcW` 的空类最干净）。
const HOST_CLASS: &str = "NemoMpvHost";

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn hwnd_of(v: isize) -> HWND {
    v as HWND
}

/// 宿主窗口过程：不画背景（避免起播前闪一下系统底色），其余全部默认。
unsafe extern "system" fn host_proc(
    hwnd: HWND,
    msg: u32,
    wp: WPARAM,
    lp: LRESULT,
) -> LRESULT {
    if msg == WM_ERASEBKGND {
        return 1;
    }
    DefWindowProcW(hwnd, msg, wp, lp)
}

/// 注册一次窗口类（进程内幂等）。
fn class_ready() -> bool {
    static READY: OnceLock<bool> = OnceLock::new();
    *READY.get_or_init(|| {
        let cls_name = wide(HOST_CLASS);
        let wc = WNDCLASSEXW {
            cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
            style: 0,
            lpfnWndProc: Some(host_proc),
            cbClsExtra: 0,
            cbWndExtra: 0,
            hInstance: unsafe { GetModuleHandleW(ptr::null()) },
            hIcon: ptr::null_mut(),
            hCursor: ptr::null_mut(),
            hbrBackground: ptr::null_mut(),
            lpszMenuName: ptr::null(),
            lpszClassName: cls_name.as_ptr(),
            hIconSm: ptr::null_mut(),
        };
        let ok = unsafe { RegisterClassExW(&wc) } != 0;
        if !ok {
            eprintln!(
                "[mpv] 注册宿主窗口类失败（{}）",
                std::io::Error::last_os_error()
            );
        }
        ok
    })
}

pub struct WinView {
    /// 宿主顶层弹窗（mpv 的 `wid` 就是它）。0 = 没建起来。
    host: AtomicIsize,
    /// 被跟随的顶层窗口（Tauri 主窗口 / 画中画窗口）的 HWND。宿主永远插在它正下方。
    target: AtomicIsize,
    /// 逻辑可见性：起播首帧前隐藏、首帧后显示、流结束隐藏（与 macOS 的 `set_hidden` 同语义）。
    /// 实际是否在屏上还取决于 target 是否最小化/隐藏（见 `sync`）。
    visible: AtomicBool,
    /// 网页报的四边内缩量（CSS px：l,t,r,b）；`None` = 铺满 target 客户区（画中画 / 兜底）。
    insets: Mutex<Option<(f64, f64, f64, f64)>>,
    /// 上一次落地的屏幕矩形（物理 px：x,y,w,h），用于幂等去重。
    rect: Mutex<(i32, i32, i32, i32)>,
    /// 视图是否被搬到了画中画窗口（`set_target` 到非主窗口时为真）。
    /// 画中画期间主窗口的 Resized / 网页契约仍在往 `apply_geometry` 送内缩量，
    /// 那些坐标是相对主窗口网页视口的，不能拿去摆画中画里的宿主——一律改成铺满新 target。
    pip: AtomicBool,
}

// 字段全是原子量 / 互斥量 / 整数句柄，天然 Send+Sync；`MpvView` 外面已有 unsafe impl。
impl WinView {
    /// 建宿主顶层弹窗并开始跟随 `target`（Tauri 主窗口 HWND）。`_below` 只为与 macOS 的
    /// `attach(host, below)` 保持同一签名，Windows 上不用（z 序靠 `SetWindowPos`）。
    pub fn attach(target: *mut c_void, _below: *mut c_void) -> Option<WinView> {
        if target.is_null() {
            return None;
        }
        if !class_ready() {
            return None;
        }
        let cls = wide(HOST_CLASS);
        // 无父窗口的顶层弹窗：WS_EX_TOOLWINDOW 不进任务栏/Alt-Tab，WS_EX_NOACTIVATE 不抢焦点
        // （焦点必须留给 WebView2，否则键盘全被宿主吃掉）。
        let hwnd = unsafe {
            CreateWindowExW(
                WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                cls.as_ptr(),
                ptr::null(),
                WS_POPUP | WS_CLIPSIBLINGS | WS_CLIPCHILDREN,
                0,
                0,
                1,
                1,
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null(),
            )
        };
        if hwnd.is_null() {
            eprintln!(
                "[mpv] 建 mpv 宿主窗口失败（get_last_error={}）",
                std::io::Error::last_os_error()
            );
            return None;
        }
        let v = WinView {
            host: AtomicIsize::new(hwnd as isize),
            target: AtomicIsize::new(target as isize),
            visible: AtomicBool::new(false),
            insets: Mutex::new(None),
            rect: Mutex::new((0, 0, 0, 0)),
            pip: AtomicBool::new(false),
        };
        // 初始先按 target 客户区把宿主**尺寸**摆好（不显示：没有 SWP_SHOWWINDOW）：
        // 态放的 mpv 子窗口是按父窗口客户区建的，1×1 起手会让 D3D swapchain 也按 1×1 建，
        // 等首帧再放大就得重建交换链。网页的几何契约（#screen 四边内缩）要等起播后
        // 由前端 VideoGeometry 发过来，那之前（以及纯原生起播的冒烟路径）宿主铺满 target。
        v.size_only();
        Some(v)
    }

    /// 交给 mpv 的 `wid` 用（Player::new 里 `apply_options` 之前取）。
    pub fn host_hwnd(&self) -> isize {
        self.host.load(Ordering::SeqCst)
    }

    /// 宿主当前跟随的顶层窗口 HWND（主窗口或画中画窗口）。
    /// `win_poster.rs` 用来判断画面此刻是否挂在主窗口上（画中画期间不是）。
    pub fn target_hwnd(&self) -> usize {
        self.target.load(Ordering::SeqCst) as usize
    }

    /// 画面宿主此刻是否已经回到屏上（逻辑可见 + 窗口真实可见）。
    ///
    /// `win_poster.rs` 在「最小化/隐藏 → 还原」的过渡期继续盖着海报：宿主被 `sync`
    /// 用 `SW_HIDE` 藏起来后要等窗口重新显示、mpv 重新出帧，画面洞才不再是洞；在那之前
    /// 撤海报 = 透出后面的窗口。`visible == false`（网页主动收起画面 / 还没起播）视为
    /// 「没有画面要等」。
    pub fn host_live(&self) -> bool {
        if !self.visible.load(Ordering::SeqCst) {
            return true;
        }
        let host = self.host.load(Ordering::SeqCst);
        if host == 0 {
            return true;
        }
        let hh = hwnd_of(host);
        unsafe { IsWindow(hh) != 0 && IsWindowVisible(hh) != 0 }
    }

    fn scale(&self) -> f64 {
        let t = self.target.load(Ordering::SeqCst);
        if t == 0 {
            return 1.0;
        }
        let dpi = unsafe { GetDpiForWindow(hwnd_of(t)) };
        if dpi == 0 {
            1.0
        } else {
            dpi as f64 / 96.0
        }
    }

    /// target 客户区在**屏幕坐标**里的 (x, y, w, h)。
    fn target_client(&self) -> Option<(i32, i32, i32, i32)> {
        let t = self.target.load(Ordering::SeqCst);
        if t == 0 {
            return None;
        }
        let mut r = RECT { left: 0, top: 0, right: 0, bottom: 0 };
        let ok = unsafe { GetClientRect(hwnd_of(t), &mut r) };
        if ok == 0 {
            return None;
        }
        let cw = r.right - r.left;
        let ch = r.bottom - r.top;
        if cw <= 0 || ch <= 0 {
            return None;
        }
        let mut pt = POINT { x: 0, y: 0 };
        if unsafe { ClientToScreen(hwnd_of(t), &mut pt) } == 0 {
            return None;
        }
        Some((pt.x, pt.y, cw, ch))
    }

    /// 由 target 客户区矩形 + 内缩量算出宿主的屏幕矩形。
    ///
    /// 画中画期间一律铺满 target（画中画窗口里没有网页 UI 内缩）；主窗口的内缩量
    /// 留着不动，退出画中画一换回 target 就还是原来 `#screen` 的位置。
    fn compute_rect(&self, cx: i32, cy: i32, cw: i32, ch: i32) -> (i32, i32, i32, i32) {
        if self.pip.load(Ordering::SeqCst) {
            return (cx, cy, cw, ch);
        }
        let insets = *self.insets.lock().unwrap();
        let Some((l, t, r, b)) = insets else {
            return (cx, cy, cw, ch);
        };
        let s = self.scale();
        let x = (l.max(0.0) * s).round() as i32;
        let y = (t.max(0.0) * s).round() as i32;
        let w = ((cw as f64) - (l.max(0.0) + r.max(0.0)) * s).round() as i32;
        let h = ((ch as f64) - (t.max(0.0) + b.max(0.0)) * s).round() as i32;
        if w < 1 || h < 1 {
            return (cx, cy, cw, ch);
        }
        // 不能越出 target 客户区（网页层偶发的迟到契约可能带旧尺寸）
        let x = x.clamp(0, (cw - 1).max(0));
        let y = y.clamp(0, (ch - 1).max(0));
        let w = w.min(cw - x).max(1);
        let h = h.min(ch - y).max(1);
        (cx + x, cy + y, w, h)
    }

    /// 只定尺寸、不显示（attach 时用）。
    fn size_only(&self) {
        let host = self.host.load(Ordering::SeqCst);
        let target = self.target.load(Ordering::SeqCst);
        if host == 0 || target == 0 {
            return;
        }
        let Some((cx, cy, cw, ch)) = self.target_client() else {
            return;
        };
        let (x, y, w, h) = self.compute_rect(cx, cy, cw, ch);
        // 不带 SWP_SHOWWINDOW：此时宿主还没有 WS_VISIBLE，只定尺寸不显形
        unsafe { SetWindowPos(hwnd_of(host), hwnd_of(target), x, y, w, h, SWP_NOACTIVATE) };
        *self.rect.lock().unwrap() = (x, y, w, h);
    }

    /// 跟住 target：算屏幕矩形、插到 target 正下方、按需显示/隐藏。
    ///
    /// 幂等：矩形没变、宿主已可见、且 `GetWindow(target, GW_HWNDNEXT) == host`
    /// （恰好压在 target 下面）时什么都不做。返回「这次真的动了窗口」。
    pub fn sync(&self) -> bool {
        let host = self.host.load(Ordering::SeqCst);
        let target = self.target.load(Ordering::SeqCst);
        if host == 0 || target == 0 {
            return false;
        }
        let hh = hwnd_of(host);
        if unsafe { IsWindow(hh) } == 0 {
            return false;
        }
        // target 最小化 / 隐藏 / 宿主逻辑上不可见 → 宿主藏起来（不丢 rect 记录，
        // 恢复时同一矩形再摆一次即可）。
        let target_hidden = unsafe {
            IsIconic(hwnd_of(target)) != 0 || IsWindowVisible(hwnd_of(target)) == 0
        };
        if !self.visible.load(Ordering::SeqCst) || target_hidden {
            if unsafe { IsWindowVisible(hh) } != 0 {
                unsafe { ShowWindow(hh, SW_HIDE) };
            }
            return false;
        }
        let Some((cx, cy, cw, ch)) = self.target_client() else {
            return false;
        };
        let (x, y, w, h) = self.compute_rect(cx, cy, cw, ch);
        let same = *self.rect.lock().unwrap() == (x, y, w, h);
        let below_ok = unsafe { GetWindow(hwnd_of(target), GW_HWNDNEXT) == hh };
        let shown = unsafe { IsWindowVisible(hh) } != 0;
        if same && below_ok && shown {
            return false;
        }
        let pip = self.pip.load(Ordering::SeqCst);
        let flags = SWP_NOACTIVATE | SWP_SHOWWINDOW;
        // 画中画窗口是 TOPMOST 的，宿主必须跟着 TOPMOST；回主窗口时先摘掉 TOPMOST，
        // 否则它会浮在别的应用上面。
        let topmost_cmd = if pip { HWND_TOPMOST } else { HWND_NOTOPMOST };
        unsafe {
            SetWindowPos(
                hh,
                topmost_cmd,
                0,
                0,
                0,
                0,
                SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE,
            );
        }
        let ok = unsafe {
            SetWindowPos(hh, hwnd_of(target), x, y, w, h, flags) != 0
        };
        if ok {
            *self.rect.lock().unwrap() = (x, y, w, h);
        } else {
            *self.rect.lock().unwrap() = (0, 0, 0, 0);
            eprintln!(
                "[mpv] SetWindowPos 失败 host={host:#x} target={target:#x} ({x},{y},{w},{h}) ({})",
                std::io::Error::last_os_error()
            );
        }
        ok
    }

    /// 网页报的四边内缩量（CSS px）→ 宿主屏幕矩形并落地。
    ///
    /// `host_w/host_h` 是网页视口（CSS px），只做兜底校验；**宿主几何永远由原生现量**
    /// （与 macOS `apply_geometry` 同一条规矩：网页量不准 CSS px 与物理 px 的换算）。
    pub fn apply_geometry(
        &self,
        l: f64,
        t: f64,
        right: f64,
        b: f64,
        _host_w: f64,
        _host_h: f64,
        _presentation: Option<(f64, f64)>,
    ) -> bool {
        // 明显不合法的契约（负数 / NaN）不让它把画面挤没
        if !(l.is_finite() && t.is_finite() && right.is_finite() && b.is_finite())
            || l < 0.0
            || t < 0.0
            || right < 0.0
            || b < 0.0
        {
            return false;
        }
        if self.pip.load(Ordering::SeqCst) {
            // 画中画期间网页的几何契约是相对主窗口视口量的，不能拿去摆画中画宿主；
            // 也不覆盖已存的「主窗口内缩量」—— 退出画中画时要原样用回来。
            return self.sync();
        }
        if self.target_client().is_none() {
            return false;
        }
        *self.insets.lock().unwrap() = Some((l, t, right, b));
        self.sync()
    }

    /// 让宿主铺满 target 客户区（画中画窗口缩放 / 兜底）。
    ///
    /// 只同步、不清主窗口内缩量：`pip` 模式下 `compute_rect` 本来就返回整块客户区；
    /// 若这里把 `insets` 抹成 `None`，退出画中画回主窗口时宿主会先铺满整窗
    /// （盖到网页 UI 底下）直到网页再发一份契约。
    pub fn fit_host(&self) -> bool {
        self.sync()
    }

    /// 把画面视图改挂到另一个顶层窗口（画中画 / 归还主窗口）。
    ///
    /// 宿主是顶层弹窗，**不用重建窗口、也不用 `SetParent`**：只换 target 句柄，
    /// mpv 的 swapchain 绑的是宿主 HWND，句柄没变、渲染不中断。
    /// 进画中画：铺满画中画客户区；回主窗口：**沿用上次的主窗口内缩量**直接落回
    /// `#screen`，不必等网页重发契约（网页的 `restoreGeometry` 与这里谁先到都行）。
    pub fn set_target(&self, new_target: isize, pip: bool) -> bool {
        if new_target == 0 || self.host.load(Ordering::SeqCst) == 0 {
            return false;
        }
        self.target.store(new_target, Ordering::SeqCst);
        self.pip.store(pip, Ordering::SeqCst);
        *self.rect.lock().unwrap() = (0, 0, 0, 0);
        if self.visible.load(Ordering::SeqCst) {
            self.sync();
        }
        true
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
        } else if !prev || unsafe { IsWindowVisible(hwnd_of(host)) } == 0 {
            // 显示但不抢激活/焦点（SWP_NOACTIVATE + SWP_SHOWWINDOW），并插回 target 正下方
            *self.rect.lock().unwrap() = (0, 0, 0, 0);
            self.sync();
        }
    }

    /// 自述：写进 `[mpv] 首帧已上屏 · 视图 …`（Windows 版）。
    pub fn debug_state(&self) -> String {
        let host = self.host.load(Ordering::SeqCst);
        let target = self.target.load(Ordering::SeqCst);
        let r = *self.rect.lock().unwrap();
        let ins = self.insets.lock().unwrap().map(|(l, t, rr, b)| {
            format!("({l:.0},{t:.0},{rr:.0},{b:.0})")
        });
        format!(
            "win host={host:#x} target={target:#x} visible={} shown={} rect=({},{},{},{}) insets={} scale={:.2}",
            self.visible.load(Ordering::SeqCst),
            unsafe { IsWindowVisible(hwnd_of(host)) != 0 },
            r.0,
            r.1,
            r.2,
            r.3,
            ins.unwrap_or_else(|| "full".into()),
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
