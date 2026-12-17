//! Windows 桌面集成：系统托盘图标 + 媒体键（`WM_APPCOMMAND`）。
//!
//! 两件事都只影响 Windows，整体 `#![cfg(windows)]`；macOS 有系统菜单栏与
//! `hotkeys.rs` 的本地监视器，不走这里。
//!
//! ## 托盘（默认不改变关闭行为）
//!   · 左键单击 / 双击：显示主窗口（取消最小化 + 置前）；
//!   · 右键菜单：显示主窗口 / 暂停·继续 / 退出；
//!   · **默认不做「关闭即最小化到托盘」**——点窗口右上角关闭仍然是退出（与 macOS
//!     一致），托盘只是多一个入口，不想用的人可以完全无视它。
//!   · 退出前先把窗口几何落盘（与主窗口 CloseRequested 同一条 `win_rect::save`），
//!     否则从托盘退出会丢窗口位置。
//!
//! ## 媒体键
//!   键盘上的 播放/暂停、上一曲、下一曲 在 Windows 上以 `WM_APPCOMMAND` 发给
//!   前台窗口。这里给主窗口挂一个 `GWLP_WNDPROC` 子类过程：
//!     · `APPCOMMAND_MEDIA_PLAY_PAUSE` → 暂停/继续（**原生直接切内核**，见下）；
//!     · `APPCOMMAND_MEDIA_NEXTTRACK`  → `menu {id:"next"}`（下一台）；
//!     · `APPCOMMAND_MEDIA_PREVIOUSTRACK` → `menu {id:"prev"}`；
//!     · `APPCOMMAND_MEDIA_STOP` → 暂停；其余交回原窗口过程。
//!
//!   暂停/继续为什么不走 `menu` → 网页 click → bridge：主窗口在后台/失焦时 WebView2
//!   会把网页脚本执行压后几十秒（实测 40 秒以上才到），按键看起来就是没反应。
//!   播放状态本来就在核心里，原生直接翻转 `Player::toggle_paused()` 立刻生效，
//!   再用 `mpv ["paused", "true"/"false"]` 把网页按钮的图标对齐回去（等窗口回到前台
//!   网页恢复执行时收到）。
//!   子类只用 `SetWindowLongPtrW` 换过程、链式调用旧过程，不注册全局钩子、不装驱动。
//!   `WM_APPCOMMAND` 一律返回 1（已处理），避免 DefWindowProc 再开系统媒体播放器。

#![cfg(windows)]

use std::sync::atomic::{AtomicIsize, Ordering};
use std::sync::OnceLock;

use tauri::{AppHandle, Emitter, Manager};

use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CallWindowProcW, DefWindowProcW, SetWindowLongPtrW, GWLP_WNDPROC, WM_ACTIVATE, WM_APPCOMMAND,
    WM_MOVE, WM_SHOWWINDOW, WM_SIZE, WM_WINDOWPOSCHANGED,
};

/// 主窗口的 Tauri 句柄（媒体键子类过程要用它给网页发 `menu` 事件）。
static APP: OnceLock<AppHandle> = OnceLock::new();
/// 被我们换下来的原窗口过程地址。
static OLD_PROC: AtomicIsize = AtomicIsize::new(0);

/// 启动入口：装托盘 + 挂媒体键子类。`main_hwnd` 是主窗口 HWND（`win.hwnd().0`）。
pub fn setup(app: &AppHandle, main_hwnd: isize) {
    let _ = APP.set(app.clone());
    setup_tray(app);
    install_media_keys(app, main_hwnd);
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn setup_tray(app: &AppHandle) {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

    let show = match MenuItem::with_id(app, "tray-show", "显示主窗口", true, None::<&str>) {
        Ok(i) => i,
        Err(e) => {
            log(app, &format!("[tray] 建菜单项失败：{e}"));
            return;
        }
    };
    let pause = match MenuItem::with_id(app, "tray-pause", "暂停 / 继续", true, None::<&str>) {
        Ok(i) => i,
        Err(e) => {
            log(app, &format!("[tray] 建菜单项失败：{e}"));
            return;
        }
    };
    let exit = match MenuItem::with_id(app, "tray-exit", "退出", true, None::<&str>) {
        Ok(i) => i,
        Err(e) => {
            log(app, &format!("[tray] 建菜单项失败：{e}"));
            return;
        }
    };
    let sep = match PredefinedMenuItem::separator(app) {
        Ok(i) => i,
        Err(e) => {
            log(app, &format!("[tray] 建分隔线失败：{e}"));
            return;
        }
    };
    let menu = match Menu::with_items(app, &[&show, &pause, &sep, &exit]) {
        Ok(m) => m,
        Err(e) => {
            log(app, &format!("[tray] 建托盘菜单失败：{e}"));
            return;
        }
    };

    let mut b = TrayIconBuilder::with_id("nemo-tray")
        .tooltip("小丑鱼")
        .menu(&menu)
        // 左键直接显示主窗口（不进菜单），右键才弹菜单
        .show_menu_on_left_click(false)
        .on_menu_event(|app, ev| match ev.id().as_ref() {
            "tray-show" => show_main(app),
            "tray-pause" => dispatch(app, "pause", "托盘"),
            "tray-exit" => {
                if let Some(w) = app.get_webview_window("main") {
                    crate::win_rect::save(app, &w);
                }
                log(app, "[tray] 退出");
                app.exit(0);
            }
            other => log(app, &format!("[tray] 未处理的菜单项 {other}")),
        })
        .on_tray_icon_event(|tray, ev| {
            let app = tray.app_handle();
            match ev {
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
                | TrayIconEvent::DoubleClick {
                    button: MouseButton::Left,
                    ..
                } => show_main(app),
                _ => {}
            }
        });
    // 图标用窗口图标（由 tauri-build 从 icons/icon.ico 打进 exe 资源）—— 与任务栏/Alt-Tab 同一枚小丑鱼
    if let Some(icon) = app.default_window_icon() {
        b = b.icon(icon.clone());
    }
    match b.build(app) {
        Ok(_) => log(app, "[tray] 托盘图标已创建"),
        Err(e) => log(app, &format!("[tray] 创建托盘图标失败：{e}")),
    }
}

/// `APPCOMMAND_*` 值（windows-sys 的 Win32_UI_Shell 里也有同名常量，这里写死数值避免再多开 feature，
/// 含义见 Windows SDK `winuser.h` 的 `APPCOMMAND_MEDIA_*` 一组）。
const APPCOMMAND_MEDIA_PREVIOUSTRACK: u32 = 12;
const APPCOMMAND_MEDIA_STOP: u32 = 13;
const APPCOMMAND_MEDIA_PLAY_PAUSE: u32 = 14;
const APPCOMMAND_MEDIA_NEXTTRACK: u32 = 11;

fn install_media_keys(app: &AppHandle, hwnd: isize) {
    if hwnd == 0 {
        log(app, "[media] 主窗口句柄为空，媒体键未安装");
        return;
    }
    let old = unsafe {
        SetWindowLongPtrW(hwnd as HWND, GWLP_WNDPROC, wnd_proc as *const () as usize as isize)
    };
    if old == 0 {
        log(
            app,
            &format!(
                "[media] 子类化主窗口失败（{}），媒体键不可用",
                std::io::Error::last_os_error()
            ),
        );
        return;
    }
    OLD_PROC.store(old, Ordering::SeqCst);
    log(app, "[media] 媒体键已挂钩（播放/暂停、上一台、下一台）");
}

/// 子类过程：拦 `WM_APPCOMMAND` 里的媒体键；其余消息原样交回 Tauri/tao 的窗口过程，
/// 并在**移动 / 缩放 / 换 z 序 / 激活 / 显隐**之后让 mpv 宿主弹窗重新贴到主窗口正下方。
///
/// 为什么同步要放在窗口过程里而不是只靠 Tauri 的 Moved/Resized 事件：
///   · 拖动/缩放边框时系统跑的是模态循环，Tauri 事件经事件循环代理转一手，落到
///     `run_on_main_thread` 时已经晚了几帧；窗口过程里的 `WM_WINDOWPOSCHANGED`
///     是系统同步发出的，能跟手。
///   · 点一下别的应用再点回主窗口，主窗口被抬到 z 序最前，而宿主弹窗还留在原位
///     （它现在压在那个应用下面）—— 只看 Moved/Resized 永远发现不了，必须看
///     `WM_ACTIVATE` / `WM_WINDOWPOSCHANGED` 才能把它重新插回主窗口正下方。
extern "system" fn wnd_proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    if msg == WM_APPCOMMAND {
        // GET_APPCOMMAND_LPARAM(lp) = HIWORD(lp) & 0x0FFF
        let cmd = ((lp as u32) >> 16) & 0x0FFF;
        let id = match cmd {
            APPCOMMAND_MEDIA_PLAY_PAUSE | APPCOMMAND_MEDIA_STOP => Some("pause"),
            APPCOMMAND_MEDIA_NEXTTRACK => Some("next"),
            APPCOMMAND_MEDIA_PREVIOUSTRACK => Some("prev"),
            _ => None,
        };
        if let Some(app) = APP.get() {
            match id {
                Some(id) => dispatch(app, id, "媒体键"),
                None => {
                    log(app, &format!("[media] 收到未映射的 APPCOMMAND cmd={cmd}，忽略"));
                }
            }
        }
        // 一律返回 1（已吃掉）：避免 DefWindowProc 再唤起系统自带媒体播放器
        return 1;
    }
    let old = OLD_PROC.load(Ordering::SeqCst);
    let ret = if old != 0 {
        let f: unsafe extern "system" fn(HWND, u32, WPARAM, LPARAM) -> LRESULT =
            unsafe { std::mem::transmute(old) };
        unsafe { CallWindowProcW(Some(f), hwnd, msg, wp, lp) }
    } else {
        unsafe { DefWindowProcW(hwnd, msg, wp, lp) }
    };
    if matches!(
        msg,
        WM_WINDOWPOSCHANGED | WM_MOVE | WM_SIZE | WM_SHOWWINDOW | WM_ACTIVATE
    ) {
        sync_mpv_host();
    }
    ret
}

/// 把托盘 / 媒体键的动作交给播放器或网页。
///
/// 暂停/继续在原生侧直接翻转内核（原因见文件头注释），其余动作仍旧发 `menu` 事件
/// 由网页的 `__nemoMenu` 执行。
fn dispatch(app: &AppHandle, id: &str, from: &str) {
    if id == "pause" {
        if let Some(paused) = toggle_paused_native(app) {
            let state = if paused { "true" } else { "false" };
            let _ = app.emit("mpv", serde_json::json!(["paused", state]));
            log(
                app,
                &format!("[mpv] pause={paused}（{from}原生直切，网页按钮随事件同步）"),
            );
            return;
        }
    }
    let r = app.emit("menu", serde_json::json!({ "id": id }));
    log(
        app,
        &format!(
            "[media] {from} → menu {id} {}",
            match &r {
                Ok(()) => "已下发".to_string(),
                Err(e) => format!("下发失败：{e}"),
            }
        ),
    );
}

/// 直接翻转内核暂停态；内核还没就绪时返回 `None`，由调用方退回 `menu` 事件。
fn toggle_paused_native(app: &AppHandle) -> Option<bool> {
    let st = app.state::<crate::bridge::AppState>();
    let g = st.player.try_lock().ok()?;
    let p = g.as_ref()?;
    Some(p.toggle_paused())
}

/// 让 mpv 宿主弹窗重新贴到主窗口正下方（`try_lock`：窗口过程里绝不阻塞消息循环；
/// 万一播放器锁正被别的线程拿着，下一条移动/缩放消息会补上）。
fn sync_mpv_host() {
    let Some(app) = APP.get() else { return };
    let st = app.state::<crate::bridge::AppState>();
    if let Ok(g) = st.player.try_lock() {
        if let Some(p) = g.as_ref() {
            p.sync_view();
        }
    };
}

fn log(app: &AppHandle, line: &str) {
    crate::bridge::append_line(app, line);
}
