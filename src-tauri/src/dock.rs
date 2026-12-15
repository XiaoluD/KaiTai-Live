//! Dock 图标跟随明暗主题 + 可自选图标组（2026-12-14 夜立，2026-12-15 扩成 4 组）。
//!
//! 2026-12-15（用户：「设置——外观里面加一个选项，支持用户自定义选择应用图标。默认选择
//! 浅色：20 浅水气泡 + 左上柔光；深色：03 松石墨绿 + 左上柔光」）：
//! 原来只有「亮 / 暗」两张（A12b / A11）。现在 4 组 × 浅深 = 8 张 1024×1024 PNG，
//! 由 `apply(dark, pick)` 一起决定取哪一张；`pick` 来自网页设置里的 `appIcon`（g0..g3），
//! 经 bridge.rs 的 `"theme"` 动作带过来。**默认组 = 1（满屏大鱼）**，见 `DEFAULT_PICK`。
//!   g0 = 原有（浅 A12b 18 水波 / 深 A11）   —— 文件还是 icons/dock-{light,dark}.png
//!   g1 = 满屏大鱼（浅 20 浅水气泡 / 深 03 松石墨绿） ← 默认
//!   g2 = 像素小丑鱼·耳机（浅 20 浅水气泡 / 深 13 深海微光）
//!   g3 = 06 耳机 × 13 夜空（浅 20 浅水气泡 / 深 06×13 组合稿）
//! 定稿与说明见工作区 moyutai-final-8.html（组 0 浅色在 2026-12-15 换成了「18 水波」底，
//! 落在 icons/dock-light.png，tools/make-dock-dark.py 指向的 dock-dark.png 未动）。
//! 只作用于 macOS Dock 的**运行期**图标；.icns/.ico 仍是打包期单张（不在本次范围）。
//!
//! 为什么要原生：Tauri 2 的 `Window::set_icon` 只对 Windows / Linux 生效，
//! macOS 的 Dock 图标是 `NSApplication.applicationIconImage`，没有跨平台入口。
//! （查过 tauri 2.13.0 源码：`menu`/`tray`/`window` 各有 `set_icon`，
//!  `AppHandle` 上没有。所以只能走 Objective-C 运行时。）
//!
//! 这里不 `use crate::mpv::view::sys`：那个 mod 是私有的，且它声明的 selector
//! 全是 mpv 画面用的。为了 4 个 selector 把整个 sys 提成 pub(crate)，
//! 等于让 Dock 图标和播放内核耦合在一起 —— 各写各的，各自只声明用得到的。
//!
//! ⚠️ **必须在主线程调用**。AppKit 的 UI 对象不保证线程安全，
//! 从 Tauri 命令线程直接调 `setApplicationIconImage:` 属于未定义行为
//! （轻则不生效，重则崩在 objc_msgSend 里）。调用方用
//! `AppHandle::run_on_main_thread` 派发，见 bridge.rs 的 `"theme"` 分支。

#![cfg(target_os = "macos")]

use std::ffi::{c_char, c_void, CString};

#[link(name = "objc")]
extern "C" {
    fn objc_getClass(name: *const c_char) -> *mut c_void;
    fn sel_registerName(name: *const c_char) -> *mut c_void;
    fn objc_msgSend();
}

/// 4 组 × (浅色, 深色)。索引 = 设置里的 appIcon（g0..g3），越界兜到 DEFAULT_PICK。
/// 组 0 的两张沿用 icons/dock-light.png（已是 g0-light「18 水波」）/ dock-dark.png（A11）；
/// 组 1..3 是 2026-12-15 新增，放 icons/dock/gX-{light,dark}.png。
static SETS: [(&[u8], &[u8]); 4] = [
    (
        include_bytes!("../icons/dock-light.png"),
        include_bytes!("../icons/dock-dark.png"),
    ),
    (
        include_bytes!("../icons/dock/g1-light.png"),
        include_bytes!("../icons/dock/g1-dark.png"),
    ),
    (
        include_bytes!("../icons/dock/g2-light.png"),
        include_bytes!("../icons/dock/g2-dark.png"),
    ),
    (
        include_bytes!("../icons/dock/g3-light.png"),
        include_bytes!("../icons/dock/g3-dark.png"),
    ),
];
/// 默认组 = g1 满屏大鱼（浅 20 浅水气泡 / 深 03 松石墨绿）——2026-12-15 用户指定。
/// 与 web 侧 `web/js/01-settings.js` 的 `appIcon: 'g1'`、`17-settings-ui.js` 的兜底必须一致。
pub const DEFAULT_PICK: usize = 1;
/// 组名（只进日志；「这一版到底下发过没有」在 Dock 这种截不到图的地方只能靠日志认）
const PICK_NAMES: [&str; 4] = ["g0 经典", "g1 满屏大鱼", "g2 像素小丑鱼", "g3 06×13 夜空"];

fn sel(name: &str) -> *mut c_void {
    let c = CString::new(name).unwrap();
    unsafe { sel_registerName(c.as_ptr()) }
}

fn class(name: &str) -> *mut c_void {
    let c = CString::new(name).unwrap();
    unsafe { objc_getClass(c.as_ptr()) }
}

/// 无参、返回 id
unsafe fn msg_0(obj: *mut c_void, s: &str) -> *mut c_void {
    let f: extern "C" fn(*mut c_void, *mut c_void) -> *mut c_void =
        std::mem::transmute(objc_msgSend as *const ());
    f(obj, sel(s))
}

/// 带一个 id 参数、返回 id
unsafe fn msg_obj(obj: *mut c_void, s: &str, a: *mut c_void) -> *mut c_void {
    let f: extern "C" fn(*mut c_void, *mut c_void, *mut c_void) -> *mut c_void =
        std::mem::transmute(objc_msgSend as *const ());
    f(obj, sel(s), a)
}

/// 带一个 id 参数、返回 void（`setApplicationIconImage:`）
unsafe fn msg_void_obj(obj: *mut c_void, s: &str, a: *mut c_void) {
    let f: extern "C" fn(*mut c_void, *mut c_void, *mut c_void) =
        std::mem::transmute(objc_msgSend as *const ());
    f(obj, sel(s), a)
}

/// 无参、返回 void（`drain`）
unsafe fn msg_void(obj: *mut c_void, s: &str) {
    let f: extern "C" fn(*mut c_void, *mut c_void) =
        std::mem::transmute(objc_msgSend as *const ());
    f(obj, sel(s))
}

/// 无参、返回 BOOL（`-isValid`）
unsafe fn msg_bool_get(obj: *mut c_void, s: &str) -> bool {
    let f: extern "C" fn(*mut c_void, *mut c_void) -> bool =
        std::mem::transmute(objc_msgSend as *const ());
    f(obj, sel(s))
}

/// `+[NSData dataWithBytes:length:]`
unsafe fn msg_bytes(cls: *mut c_void, s: &str, p: *const u8, len: usize) -> *mut c_void {
    let f: extern "C" fn(*mut c_void, *mut c_void, *const u8, usize) -> *mut c_void =
        std::mem::transmute(objc_msgSend as *const ());
    f(cls, sel(s), p, len)
}

/// 换 Dock 图标。`dark` 选浅/深，`pick` 选组（0..3，越界兜到 `DEFAULT_PICK`）；
/// 8 张图都是 1024×1024 透明底 PNG，**主体统一占 824×824 居中、四边各 100px 透明**
/// （macOS 11+ app 图标标准栅格 824/1024 ≈ 80.5%，与系统 App 的 Dock 观感同大）。
/// 2026-12-15 用户反馈「比标准 macdock 图标大了一点」后，四套统一归一到这个栅格：
/// 原先 g0-dark 912 / g1·g3 960 / g2 满画布 1024 都偏大；归一脚本见
/// `tools/normalize-dock-icons.py`（g0 暗色由 `tools/make-dock-dark.py` 按矢量重出）。
/// 归一的是**素材**、不是运行时 — Dock 把整张画布缩进贴图格，所以改 `apply` 里的
/// NSImage 尺寸也没用（何况下面说了不碰 NSSize）；以后换图要再跑一遍 `--check`。
///
/// 不用 `-[NSImage setSize:]` 把逻辑尺寸压到 512：NSSize 是 16 字节的结构体，
/// 按值传进 objc_msgSend 要赌 ABI（arm64 走 d0/d1、x86_64 走 xmm0/xmm1）。
/// 省这一步的代价只是 Dock 拿一张 1024 "点"的图缩到 ~128 的贴图格 ——
/// 缩放是它本来就要做的，视觉上没有区别，反而是 2× 的余量。
pub fn apply(dark: bool, pick: usize) {
    let pick = if pick < SETS.len() { pick } else { DEFAULT_PICK };
    // 留一行：Dock 图标是「改了但看不见」的高危区 —— 它不在窗口里，截图截不到，
    // 出问题时既没法量像素也没有 DOM 可查。至少能证明「这一版到底下发过没有」。
    eprintln!(
        "[dock] 应用图标 → 组 {}（{}）· {}",
        pick,
        PICK_NAMES[pick],
        if dark { "深色" } else { "浅色" }
    );
    let (light, dark_bytes) = SETS[pick];
    let bytes = if dark { dark_bytes } else { light };
    unsafe {
        // 手工开的对象（NSImage 的 alloc/init）必须挂在自动释放池里，
        // 否则每次切主题漏两个对象。切主题频率低，漏也不致命，
        // 但这是两行的事，没必要省。
        let pool = msg_0(class("NSAutoreleasePool"), "alloc");
        let pool = msg_0(pool, "init");

        let data = msg_bytes(
            class("NSData"),
            "dataWithBytes:length:",
            bytes.as_ptr(),
            bytes.len(),
        );
        if data.is_null() {
            msg_void(pool, "drain");
            return;
        }
        let img = msg_obj(msg_0(class("NSImage"), "alloc"), "initWithData:", data);
        if img.is_null() {
            eprintln!("[dock] NSImage 创建失败（PNG 解不开？）");
            msg_void(pool, "drain");
            return;
        }
        // 问一句「你到底有没有解出可用图像」再交出去。
        // 记这一项的理由很实际：NSImage 是个空壳也照样能传给
        // setApplicationIconImage，Dock 会画成灰白占位符 —— 而这条路径没有 DOM、
        // 也截不到图，出问题时完全没有线索。isValid 返回 BOOL，不走结构体 ABI，
        // 比读 `-size`（NSSize 是 16 字节结构体，x86_64 还要 sret）安全得多。
        let valid = msg_bool_get(img, "isValid");
        let app = msg_0(class("NSApplication"), "sharedApplication");
        if !app.is_null() {
            msg_void_obj(app, "setApplicationIconImage:", img);
        }
        eprintln!("[dock] NSImage valid={valid}（{} 字节 PNG）", bytes.len());
        msg_void(pool, "drain");
    }
}
