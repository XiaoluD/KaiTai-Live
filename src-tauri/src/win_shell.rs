//! Windows 桌面集成：系统托盘图标（含完整应用菜单）+ 媒体键（`WM_APPCOMMAND`）。
//!
//! 两件事都只影响 Windows，整体 `#![cfg(windows)]`；macOS 有系统菜单栏与
//! `hotkeys.rs` 的本地监视器，不走这里。
//!
//! ## 托盘（默认不改变关闭行为）
//!   · 左键单击 / 双击：显示主窗口（取消最小化 + 置前）；
//!   · 右键菜单：**与 macOS 菜单栏同一棵树** —— 显示主窗口 + 小丑鱼 / 播放 / 任务 /
//!     外观 / 高级 / 关于 六个顶层组，由 `menu::rebuild` 在每次 `uistate` 变化时重建，
//!     经 `set_tray_menu()` 挂上来（见 menu.rs 的 `build_menu`）。菜单项 id 与网页顶栏
//!     「菜单」弹出的那份完全一致，点击事件统一走 main.rs 的全局 `on_menu_event`
//!     （原生项进 `menu::handle_native`，其余发 `menu` 事件给网页），这里**不再单独
//!     挂 on_menu_event**（挂了也是同一次点击收到两遍）；
//!   · 「暂停 / 继续」在原生侧直切内核（`handle_menu_event`，与媒体键同路，原因见下）；
//!   · 点主窗口关闭按钮**不直接退出**：`CloseRequested` 在 main.rs 拦下后交给 `win_close.rs`，
//!     弹「隐藏到托盘 / 退出小丑鱼」确认（可勾选记住；见 win_close.rs 头注释）。
//!     托盘/弹窗菜单里的「退出小丑鱼」（`win-quit` / `tray-quit`）是显式退出，不弹确认；
//!   · 退出（菜单或关闭确认选「退出应用」）前先把窗口几何落盘（与主窗口 CloseRequested 同一条
//!     `win_rect::save`），否则从托盘退出会丢窗口位置。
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

use tauri::menu::Menu;
use tauri::{AppHandle, Emitter, Manager, Wry};

use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CallWindowProcW, DefWindowProcW, SetWindowLongPtrW, GWLP_WNDPROC, SC_MINIMIZE, WM_ACTIVATE,
    WM_APPCOMMAND, WM_MOVE, WM_SHOWWINDOW, WM_SIZE, WM_SYSCOMMAND, WM_WINDOWPOSCHANGED,
};

/// 主窗口的 Tauri 句柄（媒体键子类过程要用它给网页发 `menu` 事件）。
static APP: OnceLock<AppHandle> = OnceLock::new();
/// 被我们换下来的原窗口过程地址。
static OLD_PROC: AtomicIsize = AtomicIsize::new(0);
/// 托盘还没建时先攒着的托盘菜单（正常顺序是 `win_shell::setup` 先建托盘、`menu::install`
/// 后建菜单，走不到这里；留着是防以后有人把两行对调 —— 菜单第一次建好时托盘不存在，
/// 下一次 `uistate` 之前右键会没有菜单）。
static PENDING_TRAY_MENU: std::sync::Mutex<Option<Menu<Wry>>> = std::sync::Mutex::new(None);

/// 启动入口：装初始图标 + 托盘 + 挂媒体键子类。`main_hwnd` 是主窗口 HWND（`win.hwnd().0`）。
pub fn setup(app: &AppHandle, main_hwnd: isize) {
    let _ = APP.set(app.clone());
    // 先把主窗口 / 窗口类图标换成 Windows 图标栅格渲染的默认图稿（g1 浅色，与打包 ico
    // 同源），托盘创建时直接取同一套渲染好的 SM_CXSMICON 小图标。随后网页冷启动必发
    // 一次 `theme`，按用户设置覆盖。
    crate::win_icon::init(app, main_hwnd);
    setup_tray(app);
    install_media_keys(app, main_hwnd);
    // 缩略图/还原动画的「不透明海报」子窗口：要赶在第一次最小化之前就位
    crate::win_poster::install(app, main_hwnd);
}

/// 菜单重建（`menu::rebuild`）时把最新的完整应用菜单挂到托盘右键菜单上。
/// 托盘还没建就先存着，`setup_tray` 创建时取走。
pub fn set_tray_menu(app: &AppHandle, menu: Menu<Wry>) {
    if let Some(tray) = app.tray_by_id("nemo-tray") {
        match tray.set_menu(Some(menu)) {
            // 留一行：托盘右键菜单是「点开才知道有没有」的地方，出问题时先看这行有没有出现。
            Ok(()) => log(app, "[tray] 托盘右键菜单已挂载（完整应用菜单）"),
            Err(e) => log(app, &format!("[tray] 更新托盘菜单失败：{e}")),
        }
        return;
    }
    *PENDING_TRAY_MENU.lock().unwrap() = Some(menu);
}

/// 显示主窗口：取消最小化 + 显示 + 置前（托盘左键 / 菜单「显示主窗口」）。
pub fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// 菜单「隐藏小丑鱼」：把主窗口藏到托盘。mpv 宿主弹窗由 `view_win` 的 `sync()`
/// 跟着藏（它每次都看 `IsIconic / IsWindowVisible`），不会留在桌面上。
pub fn hide_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.hide();
    }
    log(app, "[win] 隐藏主窗口（托盘 / 菜单 / 关闭确认）");
}

/// 菜单「退出小丑鱼」：先把窗口几何落盘（与主窗口 CloseRequested 同一条 `win_rect::save`），
/// 再 `app.exit(0)`。不能用 muda 的 `PredefinedMenuItem::quit` —— 它在 Windows 上只是
/// `PostQuitMessage(0)`：不发 MenuEvent、不存窗口几何、也不走 Tauri 的退出清理。
pub fn quit_app(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        crate::win_rect::save(app, &w);
    }
    log(app, "[menu] 退出（托盘/弹窗菜单）");
    app.exit(0);
}

/// 菜单项点击（托盘右键菜单与网页顶栏弹窗菜单同源）在 Windows 上的原生处理。
/// 返回 `true` = 已处理，调用方（main.rs 的全局 `on_menu_event`）不要再往下发。
///
/// 目前只有「暂停 / 继续」（id 仍是 `pause`，与 mac 菜单栏 / 网页命令表同一项）：与媒体键
/// 同路原生直切内核，再发 `mpv ["paused", …]` 让网页按钮随事件对齐 —— 托盘菜单常在窗口
/// 隐藏 / 后台时被点，那时 WebView2 会把网页脚本压后几十秒（docs 坑 15），走网页链路
/// 就会「点了没反应」。内核还没就绪（`toggle_paused_native` 返回 None）时返回 false，
/// 退回原来的网页 `menu` 事件路径。
pub fn handle_menu_event(app: &AppHandle, id: &str) -> bool {
    if id == "pause" {
        return pause_native(app, "菜单");
    }
    false
}

fn setup_tray(app: &AppHandle) {
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

    // 托盘菜单 = menu.rs 建的完整应用菜单（显示主窗口 + 小丑鱼/播放/任务/外观/高级/关于）。
    // 菜单项的点击事件不在这里挂回调：Tauri 会把每个 MenuEvent 派给全局 on_menu_event
    // （main.rs），与网页顶栏弹出的菜单走同一条路。
    let pending = PENDING_TRAY_MENU.lock().unwrap().take();
    let has_menu = pending.is_some();

    let mut b = TrayIconBuilder::with_id("nemo-tray")
        .tooltip("小丑鱼")
        // 左键直接显示主窗口（不进菜单），右键才弹菜单
        .show_menu_on_left_click(false)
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
    if let Some(menu) = pending {
        b = b.menu(&menu);
    }
    // 托盘图标：win_icon 按 SM_CXSMICON 渲染好的小丑鱼（Windows 图标栅格、近满格）。
    // tray-icon 在 Windows 上不缩放图片（原始尺寸直接 CreateIcon），所以不能拿 32px 的
    // default_window_icon 喂给 16px 的托盘槽 —— 那会被系统压糊、看起来更小。
    if let Some(icon) = crate::win_icon::current_tray_image() {
        b = b.icon(icon);
    } else if let Some(icon) = app.default_window_icon() {
        b = b.icon(icon.clone());
    }
    match b.build(app) {
        Ok(_) => log(
            app,
            if has_menu {
                "[tray] 托盘图标已创建（右键菜单=完整应用菜单）"
            } else {
                "[tray] 托盘图标已创建（右键菜单待 menu::install 挂载）"
            },
        ),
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
    // ---- 缩略图海报（win_poster.rs）----
    // ① 轮询线程投递的刷新节拍：在主线程里重新判定「要不要盖海报」。
    if msg == crate::win_poster::WM_POSTER_TICK {
        crate::win_poster::on_tick();
        return 0;
    }
    // ② 最小化命令：**先**把海报盖上并现抓一帧（此刻窗口还在屏上），再放行给旧过程。
    //    这样最小化快照 / 还原动画拿到的就是「页面 UI + 画面」的不透明海报，而不是透明洞。
    if msg == WM_SYSCOMMAND && (wp as u32 & 0xFFF0) == SC_MINIMIZE {
        crate::win_poster::before_minimize();
    }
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
        // 宿主贴回去之后再刷海报（撤海报 = 露出宿主画面，顺序不能反）
        crate::win_poster::on_window_msg(msg);
    }
    ret
}

/// 把媒体键的动作交给播放器或网页。
///
/// 暂停/继续在原生侧直接翻转内核（原因见文件头注释），其余动作仍旧发 `menu` 事件
/// 由网页的 `__nemoMenu` 执行。
fn dispatch(app: &AppHandle, id: &str, from: &str) {
    if id == "pause" && pause_native(app, from) {
        return;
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

/// 原生直切暂停/继续：翻转内核 + 发 `mpv ["paused", …]` 对齐网页按钮。内核未就绪返回 false。
fn pause_native(app: &AppHandle, from: &str) -> bool {
    let Some(paused) = toggle_paused_native(app) else {
        return false;
    };
    let state = if paused { "true" } else { "false" };
    let _ = app.emit("mpv", serde_json::json!(["paused", state]));
    log(
        app,
        &format!("[mpv] pause={paused}（{from}原生直切，网页按钮随事件同步）"),
    );
    true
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
