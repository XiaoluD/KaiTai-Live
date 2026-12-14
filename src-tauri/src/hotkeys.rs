//! 进程内键盘兜底（对齐 Swift 版 `installKeyFallback`，2026-12-13 补）。
//!
//! ## 为什么必须有这一层
//!
//! 1. **菜单项的 keyEquivalent 在真机上不派发**。Swift 版 2026-11-30 就实测过：
//!    菜单里的 `⌃⌘F` 只负责在菜单上"显示"提示，按下去没人接。这一版同样复现
//!    （2026-12-13 用户实测：⌃⌘F 完全没反应，其它 ⌘ 组合也时灵时不灵）。
//!    原版的做法是**在进程内拦 keyDown**，按 keyCode + 修饰键精确匹配，再自己执行。
//!    所以这里不是"加个快捷键"，是把原版唯一生效的那条路补回来。
//!
//! 2. **⌘C/⌘V/⌘X/⌘A 在 macOS 上走的是菜单栏动作**（copy:/paste: 由 responder chain 派发）。
//!    用户 2026-12-13 明确要求删掉「编辑」菜单，删完 ⌘V 就废了（实测确认）。
//!    原版没有编辑菜单却能用，靠的是 `EditingWebView.performKeyEquivalent` 手动转发
//!    NSText 动作 —— wry 创建的 WKWebView 拿不到那个子类，只能在这里等价实现：
//!    拦截 → `[NSApp sendAction:to:nil from:nil]`，落点仍是 first responder（WKWebView）。
//!
//! 3. **裸键**（空格/方向键/数字/f m r e）原版也是这一层转给网页的，
//!    因为输入法激活时 WebKit 可能整段吞键（`e.key` 变 "Process"，甚至不发 keydown）。
//!
//! ## 判据（验收怎么算过）
//! tick.log 里出现 `[hotkey] …` 行：按一个键就该有一行，且动作名对得上。
//! 网页是否真的执行了，看它自己的日志/界面变化。

#![cfg(target_os = "macos")]

use std::ffi::{c_char, c_void, CString};

use block2::RcBlock;
use tauri::{Manager, WebviewWindow};

// NSEventModifierFlags
const SHIFT: u64 = 1 << 17;
const CONTROL: u64 = 1 << 18;
const OPTION: u64 = 1 << 19;
const COMMAND: u64 = 1 << 20;
/// NSEventMaskKeyDown
const MASK_KEY_DOWN: u64 = 1 << 10;

/// 一条 ⌘ 组合键。**逐字照搬** `main.swift` 的 `cmdKeys`（19 条）。
///
/// 为什么用 keyCode 而不是字符：真机按键的 `charactersIgnoringModifiers` 带 Shift 时是大写，
/// 且输入法可能把它改成别的字符 —— 原版 2026-11-30 实测「⇧⌘D 永远不会命中」就是这么来的。
/// keyCode 是物理键位，不受布局与输入法影响。
///
/// `chars` 不参与匹配，只用于自检造事件与日志可读。放这里而不是另起一张 code→名字的表：
/// 两张表就有两处会忘记同步，而自检日志恰好是判断"哪条键没通"的唯一依据。
struct CmdKey {
    code: u16,
    chars: &'static str,
    shift: bool,
    control: bool,
    act: &'static str,
}

const CMD_KEYS: &[CmdKey] = &[
    CmdKey { code: 35, chars: "p", shift: false, control: false, act: "pause" }, // ⌘P 暂停/继续
    CmdKey { code: 35, chars: "P", shift: true, control: false, act: "pip" }, // ⇧⌘P 画中画
    CmdKey { code: 15, chars: "r", shift: false, control: false, act: "reload" }, // ⌘R
    CmdKey { code: 15, chars: "R", shift: true, control: false, act: "retry" }, // ⇧⌘R 重试
    CmdKey { code: 2, chars: "D", shift: true, control: false, act: "fav" }, // ⇧⌘D 收藏
    CmdKey { code: 24, chars: "=", shift: false, control: false, act: "volup" }, // ⌘= 音量+
    CmdKey { code: 27, chars: "-", shift: false, control: false, act: "voldown" }, // ⌘- 音量−
    CmdKey { code: 8, chars: "C", shift: true, control: false, act: "copy" }, // ⇧⌘C 复制直链
    CmdKey { code: 3, chars: "f", shift: false, control: false, act: "search" }, // ⌘F 搜索
    CmdKey { code: 32, chars: "u", shift: false, control: false, act: "checkupd" }, // ⌘U 检查更新
    CmdKey { code: 32, chars: "U", shift: true, control: false, act: "update" }, // ⇧⌘U 更新清单
    CmdKey { code: 43, chars: ",", shift: false, control: false, act: "settings" }, // ⌘, 设置
    CmdKey { code: 31, chars: "O", shift: true, control: false, act: "openbrowser" }, // ⇧⌘O
    CmdKey { code: 17, chars: "T", shift: true, control: false, act: "rec" }, // ⇧⌘T 录制任务
    CmdKey { code: 0, chars: "A", shift: true, control: false, act: "ai" }, // ⇧⌘A（⌘A 是全选，别混）
    CmdKey { code: 11, chars: "B", shift: true, control: false, act: "book" }, // ⇧⌘B 预约
    CmdKey { code: 13, chars: "W", shift: true, control: false, act: "watch" }, // ⇧⌘W 一起看
    CmdKey { code: 7, chars: "G", shift: true, control: false, act: "epggrid" }, // ⇧⌘G 节目指南
    CmdKey { code: 3, chars: "f", shift: false, control: true, act: "fullscreen" }, // ⌃⌘F
];

/// 自检时要跳过的两条（同原版 `skipInTest` 的思路）：跑一次就回不来的动作。
///   reload     —— 页面重载，网页状态清零，自检后面几条全在空白页上跑
///   openbrowser—— 把 Safari/Chrome 拽到前台，抢走焦点，后面的键就都不进本 App 了
/// `fullscreen` 曾经也在这里，2026-12-13 放出来了：它是用户第一条反馈（⌃⌘F），
/// 不直接验等于核心项没验。改成垫底 + 进出各投一次，就不会干扰别人。
fn skip_in_test(act: &str) -> bool {
    matches!(act, "reload" | "openbrowser")
}

/// 最近一次认领的动作名。自检靠它判定「事件有没有走完拦截层」。
///
/// 用 `String` 而不是 `&'static str`：⌘C/⌘V/⌘X/⌘A 那条转发支路不在键表里，
/// 得现场拼出 `paste:接住了` / `paste:无人接` 这种带状态的串才验得了。
static LAST_ACT: std::sync::Mutex<String> = std::sync::Mutex::new(String::new());

/// keyCode → 网页约定的键名。**只列快捷键用得到的键**，其余返回 None 表示放行。
/// 逐字照搬 `main.swift` 的 `shortcutKey(for:)`。
fn bare_key(code: u16) -> Option<&'static str> {
    Some(match code {
        49 => " ",
        53 => "Escape",
        123 => "ArrowLeft",
        124 => "ArrowRight",
        125 => "ArrowDown",
        126 => "ArrowUp",
        18 => "1",
        19 => "2",
        20 => "3",
        21 => "4",
        23 => "5",
        22 => "6",
        26 => "7",
        28 => "8",
        25 => "9",
        3 => "f",
        46 => "m",
        15 => "r",
        14 => "e",
        _ => return None,
    })
}

#[link(name = "objc")]
extern "C" {
    fn objc_getClass(name: *const c_char) -> *mut c_void;
    fn sel_registerName(name: *const c_char) -> *mut c_void;
    fn objc_msgSend();
}

unsafe fn cls(name: &str) -> *mut c_void {
    let c = CString::new(name).unwrap();
    objc_getClass(c.as_ptr())
}

unsafe fn sel(name: &str) -> *mut c_void {
    let c = CString::new(name).unwrap();
    sel_registerName(c.as_ptr())
}

unsafe fn call0<R>(obj: *mut c_void, s: *mut c_void) -> R {
    let f: extern "C" fn(*mut c_void, *mut c_void) -> R =
        std::mem::transmute(objc_msgSend as *const ());
    f(obj, s)
}

unsafe fn call1<R, A>(obj: *mut c_void, s: *mut c_void, a: A) -> R {
    let f: extern "C" fn(*mut c_void, *mut c_void, A) -> R =
        std::mem::transmute(objc_msgSend as *const ());
    f(obj, s, a)
}

unsafe fn call2<R, A, B>(obj: *mut c_void, s: *mut c_void, a: A, b: B) -> R {
    let f: extern "C" fn(*mut c_void, *mut c_void, A, B) -> R =
        std::mem::transmute(objc_msgSend as *const ());
    f(obj, s, a, b)
}

unsafe fn call3<R, A, B, C>(obj: *mut c_void, s: *mut c_void, a: A, b: B, c: C) -> R {
    let f: extern "C" fn(*mut c_void, *mut c_void, A, B, C) -> R =
        std::mem::transmute(objc_msgSend as *const ());
    f(obj, s, a, b, c)
}

/// 装监视器。整个进程只装一次。
pub fn install(app: tauri::AppHandle, web: WebviewWindow) {
    let Ok(ns_window) = web.ns_window() else {
        crate::bridge::append_line(&app, "[hotkey] 拿不到 NSWindow，键盘兜底未装");
        return;
    };
    let ns_window = ns_window as *mut c_void;

    let app_c = app.clone();
    let web_c = web.clone();

    let block = RcBlock::new(move |ev: *mut c_void| -> *mut c_void {
        unsafe {
            if ev.is_null() {
                return ev;
            }
            // 只处理主窗口的事件：将来若加 PiP / 会议窗，它们不该被主窗口的快捷键劫走。
            let win: *mut c_void = call0(ev, sel("window"));
            if !win.is_null() && win != ns_window {
                return ev;
            }

            let flags: u64 = call0(ev, sel("modifierFlags"));
            let m = flags & (SHIFT | CONTROL | OPTION | COMMAND);
            let command = m & COMMAND != 0;
            let option = m & OPTION != 0;
            let shift = m & SHIFT != 0;
            let control = m & CONTROL != 0;
            let code: u16 = call0(ev, sel("keyCode"));

            // ① ⌘ 系列。**进入条件只有 `command`，不带 `!option`**（2026-12-13 自查修）：
            //    原版是 `if flags.contains(.command) { guard let act = cmdShortcut(...) else { return ev } }`，
            //    带 Option 的组合在 `cmdShortcut` 里就返回 nil → 记一行日志 → 放行。
            //    我起初把 `!option` 写在进入条件里，结果是 ⌥⌘F 直接跳过整个 ⌘ 分支、
            //    掉进下面的裸键逻辑：keyCode 3 命中 `f`，被当成裸键吞掉。多按一个 ⌥ 反而触发了全屏。
            if command {
                let hit = if option {
                    None // ⌥ 参与的组合一律不认领（原版 `!m.contains(.option)` 那条 guard）
                } else {
                    CMD_KEYS
                        .iter()
                        .find(|k| k.code == code && k.shift == shift && k.control == control)
                };
                if let Some(k) = hit {
                    run_action(&app_c, &web_c, k.act);
                    return std::ptr::null_mut(); // 吞掉：网页不会收到第二次，不存在双触发
                }
                // ⌘C/⌘V/⌘X/⌘A：转发标准动作（原版 EditingWebView.performKeyEquivalent 的等价物）
                if !option && !shift && !control {
                    let s = match code {
                        8 => Some("copy:"),
                        9 => Some("paste:"),
                        7 => Some("cut:"),
                        0 => Some("selectAll:"),
                        _ => None,
                    };
                    if let Some(name) = s {
                        let nsapp: *mut c_void =
                            call0(cls("NSApplication"), sel("sharedApplication"));
                        let ok: i8 = call3(
                            nsapp,
                            sel("sendAction:to:from:"),
                            sel(name),
                            std::ptr::null_mut::<c_void>(),
                            std::ptr::null_mut::<c_void>(),
                        );
                        // 有人接就吞掉；没人接（焦点不在输入框）就放行，交给 WebKit 默认行为。
                        crate::bridge::append_line(
                            &app_c,
                            &format!("[hotkey] ⌘{name} 转发 → {}", if ok != 0 { "已接" } else { "无人接，放行" }),
                        );
                        // 记进 LAST_ACT，好让自检能验到这条支路 —— 用户报的「⌘V 无效」
                        // 就落在这一段，而它不在 CMD_KEYS 里，光靠键表自检验不到。
                        // 两种结果都算"走到了转发"：自检时焦点不在输入框，无人接是预期的。
                        if let Ok(mut g) = LAST_ACT.lock() {
                            *g = format!("{name}{}", if ok != 0 { "接住" } else { "无人接" });
                        }
                        if ok != 0 {
                            return std::ptr::null_mut();
                        }
                    }
                }
                // 无人认领。**这行日志是「按了没反应」这个反馈的唯一分诊依据**（原版同名日志）：
                //   有这行 = 事件确实进了 App，只是表里没这个组合（该加键）
                //   没这行 = 事件根本没进来（App 不在前台 / 被输入法或系统吃掉 → 去查别的）
                // 没有它，「⌃⌘F 没反应」就分不清是表里缺键、还是压根收不到键。
                crate::bridge::append_line(
                    &app_c,
                    &format!("[hotkey] ⌘ 键无人认领 key={code} shift={shift} ctrl={control} opt={option}"),
                );
                return ev; // 其余 ⌘ 组合（⌘Q/⌘H/⌘M…）一律放行
            }

            // 裸键：网页在输入时全部放行，否则拼音字母会被当快捷键吞掉
            let editing = app_c
                .state::<crate::bridge::AppState>()
                .editing
                .load(std::sync::atomic::Ordering::Relaxed);
            if editing {
                return ev;
            }
            if let Some(k) = bare_key(code) {
                let _ = web_c.eval(&format!(
                    "window.__kaitaiKey && window.__kaitaiKey({k:?});"
                ));
                crate::bridge::append_line(&app_c, &format!("[hotkey] 裸键 {k}"));
                return std::ptr::null_mut();
            }
            ev
        }
    });

    unsafe {
        let nevent = cls("NSEvent");
        let _monitor: *mut c_void = call2(
            nevent,
            sel("addLocalMonitorForEventsMatchingMask:handler:"),
            MASK_KEY_DOWN,
            &*block as *const _ as *mut c_void,
        );
        // block 一旦释放，AppKit 手里就是野指针 —— 进程内只装一次，直接泄漏掉最省事。
        std::mem::forget(block);
    }
    crate::bridge::append_line(&app, "[hotkey] 键盘兜底已装（⌘ 表 19 条 + 裸键 19 条）");
}

/// 窗口位置/大小记忆：直接交给 AppKit 的 frame autosave，与原版
/// `setFrameAutosaveName("KaiTaiMainWindow")`（main.swift:859）是同一个 API、同一个名字。
///
/// 为什么不用 `tauri-plugin-window-state`：那要加一个依赖、要 JS 侧配合、
/// 还要自己管一份 store 文件（谁清理、谁迁移、多屏换了怎么办）；而原版这一行就够 ——
/// AppKit 把 frame 写进 user defaults，下次启动自己恢复，连文件都不用我们碰。
/// 迁移期最该守的原则是"少引入变量"，能一行对齐的就别换方案。
///
/// 返回 BOOL 表示是否被采纳：窗口如果已经有 autosave name 会失败（这里是首次，正常为真）。
pub fn autosave_frame(win: &WebviewWindow, name: &str) {
    let app = win.app_handle().clone();
    let Ok(ns_window) = win.ns_window() else {
        crate::bridge::append_line(&app, "[window] 拿不到 NSWindow，位置记忆未启用");
        return;
    };
    unsafe {
        let cs = CString::new(name).unwrap_or_default();
        let ns: *mut c_void = call1(cls("NSString"), sel("stringWithUTF8String:"), cs.as_ptr());
        let ok: i8 = call1(ns_window, sel("setFrameAutosaveName:"), ns);
        crate::bridge::append_line(
            &app,
            &format!(
                "[window] setFrameAutosaveName(\"{name}\") → {}",
                if ok != 0 { "已启用" } else { "未采纳（可能已存在同名）" }
            ),
        );
    }
}

fn run_action(app: &tauri::AppHandle, web: &WebviewWindow, act: &'static str) {
    // 自检读这一条判定「按键有没有走完拦截层」（原版 lastShortcutAction 的同款用途）。
    // 必须在任何分支之前写：全屏失败、网页没接住，都仍然是"认领了"。
    if let Ok(mut g) = LAST_ACT.lock() {
        *g = act.to_string();
    }
    crate::bridge::append_line(app, &format!("[hotkey] ⌘ 动作 {act}"));
    match act {
        // 这三个必须原生做：网页没有窗口/重载/交给系统浏览器的权限
        "fullscreen" => {
            let now = web.is_fullscreen().unwrap_or(false);
            if let Err(e) = web.set_fullscreen(!now) {
                crate::bridge::append_line(app, &format!("[hotkey] 全屏失败：{e}"));
            }
        }
        "reload" => {
            let _ = web.eval("location.reload()");
        }
        "openbrowser" => {
            // 多绕了一层（eval 读 URL → 回 bridge 的 `openurl`）。为什么不像原版那样
            // 直接在原生侧拿：`w.eval` 没有返回值通道，Rust 里取不到 `__kaitaiCurrentURL()`
            // 的结果，只能让网页把值捎回来。好在 `openurl` 分支本来就存在（菜单那条路在用）。
            //
            // 取不到 URL 时**必须留痕**：原版这里会 NSLog 一句"当前没有可打开的直链"，
            // 少这一句就成了"按了 ⇧⌘O 什么都不发生、日志也干净"——正是最该避免的形态。
            let _ = web.eval(
                "(function(){try{\
                   var u=window.__kaitaiCurrentURL?window.__kaitaiCurrentURL():'';\
                   var h=window.webkit&&window.webkit.messageHandlers&&window.webkit.messageHandlers.iptv;\
                   if(!h)return;\
                   if(!u){h.postMessage({action:'jslog',msg:'[hotkey] openbrowser 失败：当前没有可打开的直链'});return;}\
                   h.postMessage({action:'openurl',url:u});\
                 }catch(e){}})()",
            );
        }
        // 其余全部转发网页，和菜单点选走同一套实现（cmds.run）
        other => {
            let _ = web.eval(&format!(
                "window.__kaitaiMenu && window.__kaitaiMenu({other:?});"
            ));
        }
    }
}

// ---------------------------------------------------------------------------
// 自检：造事件、看认领。等价于原版 `runHotkeyTest()`。
//
// 为什么非要这么测：用户报「⌃⌘F 没反应」时，要先分辨两件事 ——
//   ① 事件根本没进这个进程（App 不在前台 / 输入法吞了 / wry 没把 keyDown 交回来）
//   ② 事件进来了，只是表里没这个组合（加一条即可）
// 手工按键区分不了这两者，造事件可以：如果造出来的事件也不被认领，
// 病根就在①，把键表改烂也没用；如果造出来认领了、手按却不灵，病根才在①的事件来源。
//
// 投递必须在主线程（`postEvent` 只是入队，派发要等主线程跑事件循环），
// 所以下面用 `run_on_main_thread` 投、在后台线程 sleep 后读 `LAST_ACT`。
// ---------------------------------------------------------------------------

/// NSPoint/CGPoint：两个 double。arm64 上按 HFA 用 d0/d1 传递，
/// 交给 Rust 的 `extern "C"` 自动处理比手工拼寄存器可靠。
#[repr(C)]
struct NSPoint {
    x: f64,
    y: f64,
}

/// 造一个 keyDown 事件塞进 NSApp 队列。照搬原版 `postKey(code:chars:flags:)`。
unsafe fn post_key(ns_window: *mut c_void, code: u16, chars: &str, flags: u64) {
    let cs = CString::new(chars).unwrap_or_default();
    let ns: *mut c_void =
        call1(cls("NSString"), sel("stringWithUTF8String:"), cs.as_ptr());
    let win_num: i64 = call0(ns_window, sel("windowNumber"));

    type KeyEventFn = extern "C" fn(
        *mut c_void, // NSEvent 类对象
        *mut c_void, // selector
        u64,         // NSEventType
        NSPoint,     // location
        u64,         // modifierFlags
        f64,         // timestamp
        i64,         // windowNumber
        *mut c_void, // context
        *mut c_void, // characters
        *mut c_void, // charactersIgnoringModifiers
        i8,          // isARepeat
        u16,         // keyCode
    ) -> *mut c_void;
    let mk: KeyEventFn = std::mem::transmute(objc_msgSend as *const ());
    let ev = mk(
        cls("NSEvent"),
        sel("keyEventWithType:location:modifierFlags:timestamp:windowNumber:context:characters:charactersIgnoringModifiers:isARepeat:keyCode:"),
        10, // NSEventTypeKeyDown
        NSPoint { x: 0.0, y: 0.0 },
        flags,
        0.0, // timestamp：只用于排序，监视器不读
        win_num,
        std::ptr::null_mut(),
        ns,
        ns,
        0,
        code,
    );
    if ev.is_null() {
        return;
    }
    let nsapp: *mut c_void = call0(cls("NSApplication"), sel("sharedApplication"));
    let _: () = call2(nsapp, sel("postEvent:atStart:"), ev, 0i8);
}

/// 投一条键，轮询等它被认领，回读 `LAST_ACT`（空串 = 到点仍没人接）。
///
/// **必须轮询，不能用固定 sleep**（2026-12-13 实测教训）：跑到后段界面已积压了
/// 五六个抽屉，主线程排一次版能让事件派发延迟到 900ms，固定 600ms 的判定就会把
/// 已经连通的两条（⇧⌘G / ⌃⌘F）判成红的。日志里能直接看出是假失败 ——
/// 「失败」行比「[hotkey] ⌘ 动作 xxx」行早 1 秒出现。
/// 轮询的额外好处是通了就立刻返回，整轮自检反而更快。
fn fire(app: &tauri::AppHandle, ns_window: *mut c_void, k: &CmdKey) -> String {
    // 上限 6s，不是 3s。实测延迟在 55ms ~ 2900ms 之间跳：全屏退出动画、五六个抽屉同时排版
    // 都能把派发推后两秒多，3s 太贴边（已经因此红过一次）。
    // 放宽没有代价 —— 轮询是"通了立刻返回"，正常路径一点都不多等。
    fire_wait(app, ns_window, k, 6000)
}

/// 同上，可指定上限。垫底那几条给更宽余量。
fn fire_wait(app: &tauri::AppHandle, ns_window: *mut c_void, k: &CmdKey, max_ms: u64) -> String {
    let mut flags = COMMAND;
    if k.shift {
        flags |= SHIFT;
    }
    if k.control {
        flags |= CONTROL;
    }
    if let Ok(mut g) = LAST_ACT.lock() {
        g.clear();
    }
    let (code, chars) = (k.code, k.chars);
    let win_ptr = ns_window as usize;
    let _ = app.run_on_main_thread(move || unsafe {
        post_key(win_ptr as *mut c_void, code, chars, flags);
    });
    let mut waited = 0u64;
    while waited < max_ms {
        std::thread::sleep(std::time::Duration::from_millis(50));
        waited += 50;
        let cur = LAST_ACT.lock().map(|g| g.to_string()).unwrap_or_default();
        if !cur.is_empty() {
            return cur;
        }
    }
    String::new()
}

/// 判定一次投递的结果。`None` = 通过；`Some(描述)` = 失败，直接拼进总结行。
///
/// 抽出来是因为「跑一轮 → 判定一条 → 记结果」这段在正文、垫底 1、垫底 2 各有一份，
/// 复制三遍必然有一遍的文案或条件会走样。
fn judge(
    app: &tauri::AppHandle,
    label: &str,
    expect: &str,
    got: &str,
    note: &str,
) -> Option<String> {
    if got == expect {
        crate::bridge::append_line(
            app,
            &format!("[hotkey-test] 通过 {label} → {expect}{note}"),
        );
        None
    } else {
        let shown = if got.is_empty() { "（无，事件没人接）" } else { got };
        crate::bridge::append_line(
            app,
            &format!("[hotkey-test] 失败 {label} 期望={expect} 实得={shown}"),
        );
        Some(format!("{label}→{shown}"))
    }
}

/// 跑一遍 ⌘ 表。由 `KAITAI_SMOKE_HOTKEY=1` 触发（见 main.rs）。
pub fn self_test(app: tauri::AppHandle, web: WebviewWindow) {
    std::thread::spawn(move || {
        use std::time::Duration;
        // 等窗口真的成为 key window。太早投递事件会被直接丢弃，
        // 结果就是"整张表全红"这种假警报 —— 比不测更坏。
        std::thread::sleep(Duration::from_secs(5));
        let Ok(ns_window) = web.ns_window() else {
            crate::bridge::append_line(&app, "[hotkey-test] 拿不到 NSWindow，自检放弃");
            return;
        };
        let ns_window = ns_window as *mut c_void;
        let win_num: i64 = unsafe { call0(ns_window, sel("windowNumber")) };
        let is_key: i8 = unsafe { call0(ns_window, sel("isKeyWindow")) };
        crate::bridge::append_line(
            &app,
            &format!(
                "[hotkey-test] 开始 窗口#{win_num} key={} ⌘表 {} 条",
                is_key != 0,
                CMD_KEYS.len()
            ),
        );
        if is_key == 0 {
            crate::bridge::append_line(
                &app,
                "[hotkey-test] ⚠ 窗口不是 key window：造出来的事件会被直接丢弃，本次结果不可信",
            );
        }

        let (mut pass, mut skipped, mut fails) = (0usize, 0usize, Vec::<String>::new());
        let label_of = |k: &CmdKey| {
            format!(
                "{}{}⌘{}({})",
                if k.control { "⌃" } else { "" },
                if k.shift { "⇧" } else { "" },
                k.chars,
                k.code
            )
        };

        // ---- 先验 ⌃⌘F（用户 2026-12-13 反馈的第一条就是它）----
        // **放在最前，不是垫底**。为什么改：全套进出全屏会切换 space，而切换 space
        // 会把事件队列里排着的东西一起丢掉 —— 垫底时它正好把 checkupd 的伪造事件吃掉，
        // 同一个二进制三次跑出"绿/红/红"三种结果。那种随机红比没有测试更坏：
        // 它会训练人忽略红灯。挪到最前，后面每条都在「没有全屏历史」的环境里验。
        //
        // 投两次：第一次判定，第二次只负责把窗口复原（不判定）。
        // 为什么必须真投它而不是"同机制已验证过"：它是唯一带 Control 的组合，
        // 也是唯一走原生 set_fullscreen 的一条 —— 别的键通不代表这条通。
        if let Some(k) = CMD_KEYS.iter().find(|k| k.act == "fullscreen") {
            let label = label_of(k);
            let got = fire(&app, ns_window, k);
            match judge(&app, &label, k.act, &got, "") {
                None => pass += 1,
                Some(d) => fails.push(d),
            }
            std::thread::sleep(Duration::from_millis(1500)); // 等全屏动画落定
            let _ = fire(&app, ns_window, k); // 复原，不判定
            crate::bridge::append_line(&app, "[hotkey-test] 已补投一次 ⌃⌘F 把窗口复原");
            // 切 space 的余波比动画长：留足时间再往下跑，否则后半段会被"队列里的
            // 残留事件顺序错乱"污染（这一条是实测出来的，不是保险起见）。
            std::thread::sleep(Duration::from_millis(2500));
        }

        // 跑「不影响后续」的那些。checkupd 单独垫底（它会把主线程占住，见下）。
        for k in CMD_KEYS
            .iter()
            .filter(|k| k.act != "checkupd" && k.act != "fullscreen")
        {
            if skip_in_test(k.act) {
                skipped += 1;
                crate::bridge::append_line(&app, &format!("[hotkey-test] 跳过 {}（有副作用）", k.act));
                continue;
            }
            let label = label_of(k);
            let got = fire(&app, ns_window, k);
            match judge(&app, &label, k.act, &got, "") {
                None => pass += 1,
                Some(d) => fails.push(d),
            }
        }

        // ---- ⌘C / ⌘V / ⌘X / ⌘A 的转发支路 ----
        // 用户 2026-12-13 反馈的第二条就是「⌘V 无效」。这四条**不在 CMD_KEYS 里**
        // （它们走 `[NSApp sendAction:to:nil from:nil]`，靠 responder chain 派发），
        // 所以只验键表永远验不到它们 —— 必须单独投。
        //
        // 判据只能是「转发这段被走到了」：自检时焦点不在输入框，sendAction 返回 NO 属正常，
        // 所以 `paste:无人接` 也算通过。真正的剪贴板行为要人手动试一次（见交付说明）。
        for (code, name, label) in [
            (9u16, "paste:", "⌘V"),
            (8u16, "copy:", "⌘C"),
            (7u16, "cut:", "⌘X"),
            (0u16, "selectAll:", "⌘A"),
        ] {
            let probe = CmdKey {
                code,
                chars: "",
                shift: false,
                control: false,
                act: "",
            };
            let got = fire(&app, ns_window, &probe);
            if got.starts_with(name) {
                pass += 1;
                crate::bridge::append_line(
                    &app,
                    &format!("[hotkey-test] 通过 {label} 转发支路 → {got}"),
                );
            } else {
                let shown = if got.is_empty() { "（无，事件没人接）" } else { &got };
                crate::bridge::append_line(
                    &app,
                    &format!("[hotkey-test] 失败 {label} 期望={name}* 实得={shown}"),
                );
                fails.push(format!("{label}→{shown}"));
            }
        }

        // ---- 垫底 2：⌘U checkupd ----
        // 第一轮实测：它执行之后**再没有任何 `[hotkey]` 行**（连"无人认领"都没有），
        // 也就是事件只是排队、主线程不再派发。排在中间会把后面 7 条全打成红的假警报。
        //
        // 投之前先自证窗口还是 key：投给非 key window 的 keyDown 会被系统直接丢弃，
        // 日志里什么都不会有，最容易误判成"键表缺了这一条"。
        if let Some(k) = CMD_KEYS.iter().find(|k| k.act == "checkupd") {
            let key_now: i8 = unsafe { call0(ns_window, sel("isKeyWindow")) };
            crate::bridge::append_line(
                &app,
                &format!("[hotkey-test] 投 ⌘U 前：窗口 key={}", key_now != 0),
            );
            if key_now == 0 {
                // **必须回主线程调**：makeKeyAndOrderFront: 会走 AppKit 的布局/焦点链，
                // 在后台线程直接 objc_msgSend 就是死锁（2026-12-13 自己踩到：
                // 自检卡在"投 ⌘U 前 key=false"之后再无输出，60s 超时）。
                // 读 isKeyWindow 无所谓，改窗口状态一律回主线程。
                let win_ptr = ns_window as usize;
                let _ = app.run_on_main_thread(move || unsafe {
                    let _: () = call1(
                        win_ptr as *mut c_void,
                        sel("makeKeyAndOrderFront:"),
                        std::ptr::null_mut::<c_void>(),
                    );
                });
                std::thread::sleep(Duration::from_millis(500));
                crate::bridge::append_line(&app, "[hotkey-test] 已把窗口拉回 key 再投 ⌘U");
            }
            let label = label_of(k);
            let got = fire(&app, ns_window, k);
            // 只判它自己认没认领，不管它之后死没死 —— 那正是它垫底的原因。
            match judge(&app, &label, k.act, &got, "（垫底，其后不再判定）") {
                None => pass += 1,
                Some(d) => fails.push(d),
            }
        }

        let tail = if fails.is_empty() {
            "（全绿）".to_string()
        } else {
            format!("：{}", fails.join(" / "))
        };
        // 不写分母：验的条数 = 17 条键表 + 4 条转发支路，跟 CMD_KEYS.len() 对不上，
        // 硬凑一个「21/19」只会让人以为算错了。
        crate::bridge::append_line(
            &app,
            &format!(
                "[hotkey-test] 总结 通过 {pass} 条 跳过 {skipped} 失败 {}{tail}",
                fails.len()
            ),
        );
        crate::bridge::append_line(
            &app,
            if fails.is_empty() {
                "[hotkey-test] RESULT=PASS"
            } else {
                "[hotkey-test] RESULT=FAIL"
            },
        );
    });
}
