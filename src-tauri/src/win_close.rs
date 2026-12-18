//! Windows：主窗口关闭确认（隐藏到托盘 / 退出应用）。
//!
//! 2026-12-19 用户要求：「点击主界面关闭按钮，提示关闭应用还是隐藏应用，参考标准应用来做」。
//!
//! ## 行为（对齐迅雷 / 微信 / 网易云音乐这类常驻托盘的标准应用）
//!   · 点主窗口关闭按钮（网页 `#winClose` → `plugin:window|close`）、Alt+F4、任务栏「关闭窗口」
//!     都会发 Tauri 的 `CloseRequested`，统一在 `main.rs` 拦下来走这里；
//!   · 首次弹标准 `TaskDialogIndirect`：主指令「要关闭小丑鱼，还是隐藏到托盘？」+ 两颗按钮
//!     「隐藏到托盘」/「退出小丑鱼」+ 勾选框「记住我的选择，下次不再询问」；
//!     Esc / 标题栏 X = 取消，窗口保持打开；
//!   · 记住后写 `native-prefs.json` 的 `closeAction`（`"hide"` / `"quit"`），以后关闭不再弹框，
//!     按记住的动作直接执行（要恢复询问：删掉该键即可）；
//!   · 隐藏走 `win_shell::hide_main`（窗口藏到托盘、播放继续）；退出走 `win_shell::quit_app`
//!     （窗口几何落盘 + `app.exit(0)`）。**不经过** `prevent_close` 后再 `close()` 的原生关闭链，
//!     避免二次弹框；托盘菜单里的「退出小丑鱼」是显式退出，不弹确认。
//!
//! ## 为什么用 TaskDialog 而不是网页弹层
//!   · 关闭动作发生在壳层（Alt+F4 / 任务栏关闭不经过网页），只有原生拦截才能覆盖全部入口；
//!   · TaskDialog 是系统原生按钮 / 焦点环 / Esc 语义 / DPI 缩放（与 `win_icon::show_about` 同一套）。

#![cfg(windows)]

use tauri::{AppHandle, CloseRequestApi};
use windows_sys::core::BOOL;
use windows_sys::Win32::Foundation::HWND;
use windows_sys::Win32::UI::Controls::{
    TaskDialogIndirect, TASKDIALOGCONFIG, TASKDIALOG_BUTTON, TDF_ALLOW_DIALOG_CANCELLATION,
    TDF_POSITION_RELATIVE_TO_WINDOW, TDF_USE_HICON_MAIN,
};
use windows_sys::Win32::UI::WindowsAndMessaging::HICON;

/// native-prefs.json 的键：记住的关闭动作（`"hide"` / `"quit"`）；缺省 = 每次都问。
pub const PREF_KEY: &str = "closeAction";
const BTN_HIDE: i32 = 100;
const BTN_QUIT: i32 = 101;

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn log(app: &AppHandle, line: &str) {
    crate::bridge::append_line(app, line);
}

/// 弹确认框。返回 `(选择, 是否勾选记住)`：`Some(true)` = 隐藏到托盘、`Some(false)` = 退出应用、
/// `None` = 取消（Esc / X / 调用失败）。
fn ask(app: &AppHandle) -> (Option<bool>, bool) {
    let (hicon, _pick, _dark) = crate::win_icon::dialog_icon();
    let owner = crate::win_icon::visible_main_hwnd();
    let title = wide("关闭小丑鱼");
    let heading = wide("要关闭小丑鱼，还是隐藏到托盘？");
    let content = wide(
        "隐藏到托盘：继续在后台播放，单击托盘图标可再次打开。\n退出小丑鱼：停止播放并完全退出应用。",
    );
    let hide_text = wide("隐藏到托盘");
    let quit_text = wide("退出小丑鱼");
    let verify = wide("记住我的选择，下次不再询问");
    let buttons = [
        TASKDIALOG_BUTTON { nButtonID: BTN_HIDE, pszButtonText: hide_text.as_ptr() },
        TASKDIALOG_BUTTON { nButtonID: BTN_QUIT, pszButtonText: quit_text.as_ptr() },
    ];
    let mut cfg = TASKDIALOGCONFIG::default();
    cfg.cbSize = std::mem::size_of::<TASKDIALOGCONFIG>() as u32;
    cfg.hwndParent = owner as HWND;
    cfg.hInstance = std::ptr::null_mut();
    cfg.dwFlags = TDF_ALLOW_DIALOG_CANCELLATION
        | if hicon != 0 { TDF_USE_HICON_MAIN } else { 0 }
        | if owner != 0 { TDF_POSITION_RELATIVE_TO_WINDOW } else { 0 };
    cfg.pszWindowTitle = title.as_ptr();
    cfg.Anonymous1.hMainIcon = hicon as HICON;
    cfg.pszMainInstruction = heading.as_ptr();
    cfg.pszContent = content.as_ptr();
    cfg.cButtons = buttons.len() as u32;
    cfg.pButtons = buttons.as_ptr();
    cfg.nDefaultButton = BTN_HIDE;
    cfg.pszVerificationText = verify.as_ptr();
    let mut button = 0i32;
    let mut checked: BOOL = 0;
    let hr = unsafe {
        TaskDialogIndirect(&cfg, &mut button, std::ptr::null_mut(), &mut checked)
    };
    let choice = match button {
        BTN_HIDE => Some(true),
        BTN_QUIT => Some(false),
        _ => None,
    };
    log(
        app,
        &format!(
            "[close] 关闭确认框：按钮={button}（{}）· 记住={} · hr=0x{:08x}",
            match choice {
                Some(true) => "隐藏到托盘",
                Some(false) => "退出应用",
                None => "取消",
            },
            if checked != 0 { "是" } else { "否" },
            hr as u32
        ),
    );
    (choice, checked != 0)
}

/// 主窗口 `CloseRequested` 的统一处理：先 `prevent_close()` 拦下，再按「记住的选择 / 弹框结果」
/// 决定隐藏到托盘、退出应用，还是取消（窗口原样保留）。
pub fn on_close_requested(app: &AppHandle, api: &CloseRequestApi) {
    api.prevent_close();
    let remembered = crate::prefs::get(app, PREF_KEY)
        .and_then(|v| v.as_str().map(|s| s.to_string()))
        .unwrap_or_default();
    let (choice, remember) = match remembered.as_str() {
        "hide" => {
            log(app, "[close] 关闭按钮 → 已记住「隐藏到托盘」，不再询问");
            (Some(true), false)
        }
        "quit" => {
            log(app, "[close] 关闭按钮 → 已记住「退出应用」，不再询问");
            (Some(false), false)
        }
        _ => ask(app),
    };
    match choice {
        Some(hide) => {
            if remember {
                let v = if hide { "hide" } else { "quit" };
                crate::prefs::set(app, PREF_KEY, serde_json::Value::String(v.to_string()));
                log(app, &format!("[close] 已记住关闭选择：{v}（写入 prefs 键 {PREF_KEY}）"));
            }
            if hide {
                crate::win_shell::hide_main(app);
                log(app, "[close] 关闭按钮 → 隐藏到托盘（播放继续）");
            } else {
                crate::win_shell::quit_app(app);
                log(app, "[close] 关闭按钮 → 退出应用");
            }
        }
        None => log(app, "[close] 关闭按钮 → 已取消，窗口保持打开"),
    }
}
