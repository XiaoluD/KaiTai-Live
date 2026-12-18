//! 应用图标的 8 张图稿（4 组 × 浅/深）—— macOS Dock 与 Windows 运行期图标共用。
//!
//! 为什么单独一个模块而不是留在 `dock.rs`：`dock.rs` 是 `#![cfg(target_os = "macos")]`
//! （走 objc 改 `NSApplication.applicationIconImage`），Windows 版要拿同一批字节做
//! 任务栏 / 托盘 / 关于对话框图标（`win_icon.rs`）。图稿表放这里，两边 `include_bytes!`
//! 的是同一份文件、同一个下标；**素材本身按 macOS 824/1024 栅格统一留边**
//! （见 tools/normalize-dock-icons.py），Windows 用的时候由 `win_icon.rs` 自己换成
//! Windows 图标栅格，不改素材、不互相将就。
//!
//! 定稿与说明见工作区 nemo-final-8.html（组 0 浅色在 2026-12-15 换成了「18 水波」底，
//! 落在 icons/dock-light.png，tools/make-dock-dark.py 指向的 dock-dark.png 未动）。

/// 4 组 × (浅色, 深色)。索引 = 设置里的 appIcon（g0..g3），越界兜到 [`DEFAULT_PICK`]。
/// 组 0 的两张沿用 icons/dock-light.png / dock-dark.png；
/// 组 1..3 放 icons/dock/gX-{light,dark}.png。
pub static SETS: [(&[u8], &[u8]); 4] = [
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
/// 与 web 侧 `web/js/01-settings.js` 的 `appIconLight: 'g1-light'`、`appIconDark: 'g1-dark'`
/// 以及 `17-settings-ui.js` 的兜底必须一致；`icons/icon.png` / `icons/win/icon.ico`
/// 的静态打包图也是从 g1-light 出的。
pub const DEFAULT_PICK: usize = 1;

/// 组名（只进日志；图标是「改了但看不见」的高危区，日志是唯一能自证下发过的现场）。
pub const PICK_NAMES: [&str; 4] = ["g0 经典", "g1 满屏大鱼", "g2 像素小丑鱼", "g3 06×13 夜空"];

/// 取图稿：`pick` 越界兜回默认组，`dark` 选深色还是浅色图。返回 `(实际组下标, PNG 字节)`。
pub fn pick_bytes(dark: bool, pick: usize) -> (usize, &'static [u8]) {
    let pick = if pick < SETS.len() { pick } else { DEFAULT_PICK };
    let (light, dark_bytes) = SETS[pick];
    (pick, if dark { dark_bytes } else { light })
}
