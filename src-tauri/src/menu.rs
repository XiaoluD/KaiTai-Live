//! 原生菜单栏。
//!
//! 与 Swift 版的分工完全一样：菜单只负责**发一个 action 字符串**出去，
//! 网页的 `15-menu.js` 收到后走 `cmds.run(action)`。所以加菜单项仍然是两步
//! （这里加 id + 网页 `cmds.on` 登记），不会在 Rust 侧长出一套业务判断。
//!
//! 差异：Swift 是「建一次菜单 + 逐个 setState 改勾选」；这里**整棵重建**。
//! 菜单项不到 40 个，重建成本可以忽略，而「勾选状态跟着 uistate 走」这件事
//! 少一套可变句柄就少一类状态不同步的 bug。
//!
//! ---
//!
//! **2026-12-13 按原版重排**（用户对照 Swift 版截图指出「目录和子菜单都和原版不同」）。
//! 迁移时这棵树是照「凭印象整理」写的，结果顶层从 6 个变成 7 个、命名换了三处、
//! 子菜单全被摊平。现在的原则只有一条：**以 `mac-app/main.swift` 的 `buildMenu()`
//! 为准，逐项对齐**（顶层顺序、标题、子菜单层级、文案、快捷键）。逐条对照见下面注释。
//!
//! 顶层顺序（原版）：〔应用菜单〕/ 播放 / 频道 / 显示 / 高级 / 关于 —— **完全一致**。
//! （迁移时曾多出一个「编辑」组，2026-12-13 用户要求删掉，理由与代价见下方注释。）
//! （也曾多出一个「窗口」组，我注释里还写过"原版是 7 个"—— 那是凭印象，原版就是 6 个。
//! 2026-12-13 同日删除。这两次都是同一个病因：**拿"一般 macOS 应用该有什么"代替读源码**。）
//!
//! 唯一与原版不同的地方：**画质增强三档带勾**（原版不带）。用户 2026-12-13 指定，
//! 为此网页 `pushUiState()` 也跟着多推了一个 `hq`（原版推不出当前档位，所以干脆不画勾）。
//!
//! 原生自己处理的四项不进网页命令表（Swift 侧同样是 native selector）：
//! `reload` / `fullscreen` / `recfolder` / `openurl`，见 `handle_native()`。

use serde_json::Value;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Manager};

struct Flags {
    theme: String,
    density: String,
    fav_only: bool,
    resume: bool,
    hwdec: bool,
    /// 画质增强当前档位：off / std / sharp（网页 `pushUiState()` 推上来的）。
    hq: String,
}

fn flags(state: &Value) -> Flags {
    let get = |k: &str| state.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();
    let flag = |k: &str, d: bool| state.get(k).and_then(|v| v.as_bool()).unwrap_or(d);
    Flags {
        // 原版 `refreshMenuStates()` 的默认值就是 light / normal（不是 system），
        // 这里照抄 —— 它决定「菜单第一次打开时哪个档位带勾」。
        theme: {
            let t = get("theme");
            if t.is_empty() { "light".into() } else { t }
        },
        density: {
            let d = get("density");
            if d.is_empty() { "normal".into() } else { d }
        },
        fav_only: flag("favOnly", false),
        resume: flag("resume", false),
        hwdec: flag("hwdec", false),
        // 网页 `01-settings.js` 的默认值就是 off，这里照抄（第一次打开菜单时的勾位）
        hq: {
            let h = get("hq");
            if h.is_empty() { "off".into() } else { h }
        },
    }
}

pub fn rebuild(app: &AppHandle, state: &Value) -> tauri::Result<()> {
    let f = flags(state);

    // ---- 〔应用菜单〕----
    // 原版只有三项：设置 / 隐藏 / 退出。「关于」和「检查更新」2026-12-02 就被挪到
    // 一级「关于」菜单里了（见 main.swift 的注释），迁移时却又塞回这里，是错的。
    let app_menu = Submenu::with_items(
        app,
        "开台直播",
        true,
        &[
            &MenuItem::with_id(app, "settings", "设置…", true, Some("CmdOrCtrl+,"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, Some("隐藏开台直播"))?,
            &PredefinedMenuItem::quit(app, Some("退出开台直播"))?,
        ],
    )?;

    // ---- 编辑（2026-12-13 用户明确要求：不要这组，与原版保持一致）----
    //
    // ⚠️ 代价要记住：macOS 上 ⌘C/⌘V/⌘X/⌘A 走的是**菜单栏动作**（copy:/paste: 由
    // responder chain 派发）。删掉这组后，网页输入框里的 ⌘V 粘贴会失效
    // （之前「添加源对话框粘不进去」就是这个原因造成的，那次是漏建、这次是刻意不留）。
    // Swift 版没有编辑菜单却能用，是因为它拿 `EditingWebView.performKeyEquivalent`
    // 自己把按键转成了标准动作 —— Tauri 的 WKWebView 由 wry 创建，拿不到那个子类。
    // 真需要恢复：把下面这段 `let edit = ...` 取消注释，并加回 `Menu::with_items` 里。

    // ---- 播放 ----
    // 原版顺序：暂停/重试/画中画 → 画质增强▸ → 收藏 → 音量± → 睡眠定时▸ →
    //             复制直链/浏览器打开 → 硬件解码。
    // 迁移时把「画质增强」提成了一级菜单、把上一/下一频道塞进来、把音量±顺序写反、
    // 丢了睡眠定时与两条直链操作 —— 这里全部按原版还原。
    //
    // 画质增强：原版这三档是**普通项**（`refreshMenuStates` 里没有 hq-* 分支，
    // 因为网页只推 theme/density/favOnly/resume/hwdec，推不出当前档位）。
    // 2026-12-13 用户要求「带勾」：于是两端各补一处 —— 网页 `pushUiState()` 多推一个
    // `hq`，这里换成 CheckMenuItem。勾就是「现在真的在用的那一档」。
    let hq = Submenu::with_items(
        app,
        "画质增强",
        true,
        &[
            &CheckMenuItem::with_id(app, "hq-off", "关", true, f.hq == "off", None::<&str>)?,
            &CheckMenuItem::with_id(app, "hq-std", "标准", true, f.hq == "std", None::<&str>)?,
            &CheckMenuItem::with_id(app, "hq-sharp", "锐化", true, f.hq == "sharp", None::<&str>)?,
        ],
    )?;

    // 睡眠定时：2026-11-30 从「显示」挪到「播放」（属播放控制）。
    // 原版同样不带勾（refresh 里没有 sleep-* 分支）。
    let sleep = Submenu::with_items(
        app,
        "睡眠定时",
        true,
        &[
            &MenuItem::with_id(app, "sleep-off", "关闭定时", true, None::<&str>)?,
            &MenuItem::with_id(app, "sleep-30", "30 分钟后暂停", true, None::<&str>)?,
            &MenuItem::with_id(app, "sleep-60", "60 分钟后暂停", true, None::<&str>)?,
            &MenuItem::with_id(app, "sleep-90", "90 分钟后暂停", true, None::<&str>)?,
        ],
    )?;

    let play = Submenu::with_items(
        app,
        "播放",
        true,
        &[
            &MenuItem::with_id(app, "pause", "暂停 / 继续", true, Some("CmdOrCtrl+P"))?,
            &MenuItem::with_id(app, "retry", "重试当前频道", true, Some("Shift+CmdOrCtrl+R"))?,
            // 画中画：⇧⌘P 进出，双击面板顶条返回主窗口
            &MenuItem::with_id(app, "pip", "画中画", true, Some("Shift+CmdOrCtrl+P"))?,
            &PredefinedMenuItem::separator(app)?,
            &hq,
            &MenuItem::with_id(
                app,
                "fav",
                "收藏 / 取消收藏当前频道",
                true,
                Some("Shift+CmdOrCtrl+D"),
            )?,
            &PredefinedMenuItem::separator(app)?,
            // 原版就是「音量 +」在前、「音量 −」在后，别按直觉排
            &MenuItem::with_id(app, "volup", "音量 +", true, Some("CmdOrCtrl+="))?,
            &MenuItem::with_id(app, "voldown", "音量 −", true, Some("CmdOrCtrl+-"))?,
            &PredefinedMenuItem::separator(app)?,
            &sleep,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "copy", "复制当前频道直链", true, Some("Shift+CmdOrCtrl+C"))?,
            &MenuItem::with_id(
                app,
                "openurl",
                "在浏览器打开当前直链",
                true,
                Some("Shift+CmdOrCtrl+O"),
            )?,
            &PredefinedMenuItem::separator(app)?,
            &CheckMenuItem::with_id(
                app,
                "hwdec",
                "硬件解码（VideoToolbox）",
                true,
                f.hwdec,
                None::<&str>,
            )?,
        ],
    )?;

    // ---- 频道（**迁移时整组丢过**）----
    // 原版是独立一级菜单：切台 / 搜索 / 只看收藏 / 更新清单 / 源管理。
    // 迁移时这些被拆散塞进「播放」和「工具」，顶层就少了一整组。
    let ch = Submenu::with_items(
        app,
        "频道",
        true,
        &[
            &MenuItem::with_id(app, "prev", "上一频道", true, None::<&str>)?,
            &MenuItem::with_id(app, "next", "下一频道", true, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "search", "搜索频道", true, Some("CmdOrCtrl+F"))?,
            &PredefinedMenuItem::separator(app)?,
            &CheckMenuItem::with_id(app, "favonly", "只看收藏", true, f.fav_only, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(
                app,
                "update",
                "更新播放清单",
                true,
                Some("Shift+CmdOrCtrl+U"),
            )?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "sources", "源管理…", true, None::<&str>)?,
        ],
    )?;

    // ---- 显示 ----
    // 原版：主题▸ / 频道列表密度▸ / 启动时恢复上次频道 → 重新载入 → 全屏。
    // 迁移时把两个子菜单摊平成 5 个平级项，还多出一个 AppKit 自动注入的
    // 「Enter Full Screen」——那项在 Swift 里是被 stripSystemItems 主动删掉的。
    let theme = Submenu::with_items(
        app,
        "主题",
        true,
        &[
            &CheckMenuItem::with_id(app, "theme-light", "浅色", true, f.theme == "light", None::<&str>)?,
            &CheckMenuItem::with_id(app, "theme-dark", "深色", true, f.theme == "dark", None::<&str>)?,
            &CheckMenuItem::with_id(
                app,
                "theme-system",
                "跟随系统",
                true,
                f.theme == "system",
                None::<&str>,
            )?,
        ],
    )?;

    let density = Submenu::with_items(
        app,
        "频道列表密度",
        true,
        &[
            &CheckMenuItem::with_id(
                app,
                "density-normal",
                "标准",
                true,
                f.density == "normal",
                None::<&str>,
            )?,
            &CheckMenuItem::with_id(
                app,
                "density-compact",
                "紧凑",
                true,
                f.density == "compact",
                None::<&str>,
            )?,
        ],
    )?;

    let view = Submenu::with_items(
        app,
        "显示",
        true,
        &[
            &theme,
            &density,
            &CheckMenuItem::with_id(
                app,
                "resume",
                "启动时恢复上次频道",
                true,
                f.resume,
                None::<&str>,
            )?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "reload", "重新载入", true, Some("CmdOrCtrl+R"))?,
            &PredefinedMenuItem::separator(app)?,
            // 全屏用 Ctrl+Cmd+F（原版是 .control + .command）。
            // 注意：不能指望 AppKit 的 toggleFullScreen: —— 它会把这个项「收养」成
            // 系统项并把修饰键改成 .function，菜单里就显示不出 ⌃⌘F（Swift 2026-11-30 实测）。
            // 所以这一项走我们自己的 native 处理（handle_native），Menu 不认领它。
            &MenuItem::with_id(app, "fullscreen", "全屏", true, Some("Ctrl+CmdOrCtrl+F"))?,
        ],
    )?;

    // ---- 高级 ----
    // 原版叫「高级」（2026-12-01 由「任务」改名），排在「显示」后面。
    // 迁移时改名成了「工具」，还把 搜索/源管理/设置 混进来（那几项各有归属）。
    let adv = Submenu::with_items(
        app,
        "高级",
        true,
        &[
            &MenuItem::with_id(app, "book", "预约节目…", true, Some("Shift+CmdOrCtrl+B"))?,
            &MenuItem::with_id(app, "rec", "录制任务…", true, Some("Shift+CmdOrCtrl+T"))?,
            &MenuItem::with_id(app, "ai", "AI 节目管家…", true, Some("Shift+CmdOrCtrl+A"))?,
            &MenuItem::with_id(app, "watch", "一起看…", true, Some("Shift+CmdOrCtrl+W"))?,
            &MenuItem::with_id(app, "epggrid", "节目指南…", true, Some("Shift+CmdOrCtrl+G"))?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "recfolder", "打开录制文件夹", true, None::<&str>)?,
        ],
    )?;

    // ---- 关于 ----
    // 原版是独立一级菜单（2026-12-02 用户指定，放在「显示」右边一档）。
    let about = Submenu::with_items(
        app,
        "关于",
        true,
        &[
            // 用系统标准关于面板，不自己造窗口（Swift 也是 orderFrontStandardAboutPanel）
            &PredefinedMenuItem::about(app, Some("关于开台直播"), None)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "checkupd", "检查更新", true, Some("CmdOrCtrl+U"))?,
        ],
    )?;

    // 顶层 6 个，与 `main.swift` 的 `buildMenu()` 一一对应。
    //
    // 2026-12-13 更正：这里一度多过一个「窗口」组，我当时在注释里写「原版是 7 个」——
    // **那是凭印象写的，原版就是 6 个**（重读 buildMenu() 逐项数过：应用/播放/频道/
    // 显示/高级/关于，没有窗口菜单）。判断依据不该是"macOS 应用通常有窗口菜单"，
    // 而是那一行的源码。已删。
    //
    // 代价说清楚：删掉之后 ⌘M 最小化也不响了 —— 原版本来就没有，这是**对齐**不是退步。
    // 若哪天想要 ⌘M，正确做法是加进 hotkeys.rs 的 CMD_KEYS（那里才是真机生效的入口），
    // 而不是靠菜单的 keyEquivalent —— 它在这台机器上根本不派发。
    let menu = Menu::with_items(app, &[&app_menu, &play, &ch, &view, &adv, &about])?;
    app.set_menu(menu)?;
    // 每次重建都把「这一轮按哪套勾位建的」记一行（2026-12-14）。
    //
    // 起因：`log_top_titles()` 只在 `install()` 里调，「✓关」那行是**开机时**的，
    // 之后 uistate 一到就会重建，但日志里再也看不到 —— 于是「菜单显示关、内核跑标准」
    // 这个结论被一条陈旧的日志撑着，真假分不清。勾位和内核档位是否一致（画质三档那次
    // 翻过车）必须每次都能查，所以这里无条件记一行：
    //   `[menu] 勾位 theme=… density=… hq=… hwdec=… favOnly=… resume=…`
    crate::bridge::append_line(
        app,
        &format!(
            "[menu] 勾位 theme={} density={} hq={} hwdec={} favOnly={} resume={}",
            f.theme, f.density, f.hq, f.hwdec, f.fav_only, f.resume
        ),
    );
    Ok(())
}

/// 原生自己处理、**不进网页命令表**的菜单项（对应 Swift 的 native selector）。
///
/// 返回 `true` 表示已经处理掉了，调用方不要再往网页发（否则网页会提示
/// 「未登记的命令」——因为这几项本来就没有 `cmds.on`）。
///
/// 为什么这几项不交给网页：
///   * `reload` / `fullscreen` 是**壳**的能力，网页里没有对应 API；
///   * `recfolder` 要开 Finder，网页更没有权限；
///   * `openurl` 要先从网页取当前直链、再交给系统浏览器（WKWebView 不响应 target=_blank）。
pub fn handle_native(app: &AppHandle, id: &str) -> bool {
    match id {
        "reload" => {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.eval("location.reload()");
            }
            true
        }
        "fullscreen" => {
            if let Some(w) = app.get_webview_window("main") {
                let now = w.is_fullscreen().unwrap_or(false);
                if let Err(e) = w.set_fullscreen(!now) {
                    eprintln!("[menu] 切换全屏失败: {e}");
                }
            }
            true
        }
        "recfolder" => {
            if let Err(e) = crate::recording::open_root(app) {
                crate::bridge::append_line(app, &format!("[menu] 打开录制文件夹失败: {e}"));
            }
            true
        }
        "openurl" => {
            // 取直链必须问网页（当前频道只有它知道）。回传走已有的桥：
            // 网页 `__kaitaiCurrentURL()` → postMessage {action:'openurl'} → bridge 里开浏览器。
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.eval(
                    "(function(){try{var u=window.__kaitaiCurrentURL?window.__kaitaiCurrentURL():'';\
                     if(!u)return;var h=window.webkit&&window.webkit.messageHandlers&&\
                     window.webkit.messageHandlers.iptv;if(h)h.postMessage({action:'openurl',url:u});\
                     }catch(e){}})()",
                );
            }
            true
        }
        _ => false,
    }
}

/// uistate 变了就重建一次菜单。
pub fn apply_state(app: &AppHandle, state: &Value) {
    if let Err(e) = rebuild(app, state) {
        eprintln!("[menu] 重建失败: {e}");
    }
}

/// 首次安装菜单（此时还没有 uistate，用默认勾选）。
pub fn install(app: &AppHandle) {
    let empty = Value::Null;
    match rebuild(app, &empty) {
        Ok(()) => log_top_titles(app),
        Err(e) => eprintln!("[menu] 安装失败: {e}"),
    }
    schedule_strip_system_items(app.clone());
}

/// 启动后几个时间点各清一次 AppKit 注入的系统项（详见 `mpv::view::strip_menu_junk`）。
///
/// 为什么是几个**绝对**时间点而不是按固定间隔轮询：注入只发生在窗口激活那一刻
/// （Swift 版实测落在启动后 1~3 秒），之后不会再长出来。扫多了纯属浪费。
fn schedule_strip_system_items(app: AppHandle) {
    {
        let a0 = app.clone();
        let _ = a0.clone().run_on_main_thread(move || {
            // 第一次立刻扫：有些注入在建菜单那一刻就完成了。
            // 这一次**无论有没有都记一行** —— 0 条也是一条证据（说明清理跑了、且这次没注入），
            // 否则「日志里没有这行」到底是没跑还是没注入，事后分不清。
            let n = crate::mpv::view::strip_menu_junk();
            crate::bridge::append_line(&a0, &format!("[menu] AppKit 注入项首次扫描：清掉 {n} 条"));
        });
    }
    std::thread::spawn(move || {
        for wait in [1200u64, 1800, 3000, 9000] {
            std::thread::sleep(std::time::Duration::from_millis(wait));
            let a = app.clone();
            let _ = a.clone().run_on_main_thread(move || {
                let n = crate::mpv::view::strip_menu_junk();
                if n > 0 {
                    crate::bridge::append_line(&a, &format!("[menu] 清掉 AppKit 注入项 {n} 条"));
                }
            });
        }
    });
}

/// 启动时把顶层菜单标题写一行进 tick.log。
///
/// 为什么值得写：macOS 上 ⌘C/⌘V/⌘X/⌘A 走**菜单栏动作**，网页侧收不到任何事件、
/// 控制台也不报错。迁移时漏掉编辑组，症状是「输入框里粘贴不了」，而唯一的现场
/// 就是「菜单里到底有没有编辑」。有这一行，`grep 顶层= tick.log` 就能自证，
/// 不必靠人把界面点一遍 —— 脚本化按键需要辅助功能授权，多数机器上给不了。
fn log_top_titles(app: &AppHandle) {
    let Some(menu) = app.menu() else { return };
    let mut titles: Vec<String> = Vec::new();
    for item in menu.items().unwrap_or_default() {
        if let tauri::menu::MenuItemKind::Submenu(s) = item {
            titles.push(s.text().unwrap_or_default());
        }
    }
    crate::bridge::append_line(app, &format!("[menu] 顶层={}", titles.join("/")));
    // 结构自述（2026-12-13）：用户对照 Swift 版指出「目录和子菜单都不同」。
    // 「像不像原版」不能靠人一眼一眼对 —— 把整棵树的层级压成一行落盘，
    // 拿 `main.swift buildMenu()` 的清单逐段比就行，脚本也能断言。
    // 形如：播放{暂停 / 继续,重试当前频道,画中画,画质增强{关,标准,锐化},…}
    crate::bridge::append_line(app, &format!("[menu] 结构={}", describe_menu(&menu)));
}

/// 把菜单树压成一行：`标题{子项,子项}`，分隔符用 `,`，子菜单用 `{}` 嵌套。
fn describe_menu(menu: &Menu<tauri::Wry>) -> String {
    fn walk(items: &[tauri::menu::MenuItemKind<tauri::Wry>]) -> String {
        let mut out: Vec<String> = Vec::new();
        for it in items {
            match it {
                tauri::menu::MenuItemKind::Submenu(s) => {
                    out.push(format!(
                        "{}{{{}}}",
                        s.text().unwrap_or_default(),
                        walk(&s.items().unwrap_or_default())
                    ));
                }
                tauri::menu::MenuItemKind::Predefined(p) => {
                    // 只留「真有标题」的分隔线之外的东西：分隔线记作 —
                    let t = p.text().unwrap_or_default();
                    out.push(if t.trim().is_empty() { "—".into() } else { t });
                }
                // 勾选项前面加 ✓：这样「画质增强当前是哪一档」也能从日志里自证，
                // 不必靠人开菜单看一眼（冒烟脚本据此断言）。
                tauri::menu::MenuItemKind::Check(c) => out.push(format!(
                    "{}{}",
                    if c.is_checked().unwrap_or(false) { "✓" } else { "" },
                    c.text().unwrap_or_default()
                )),
                tauri::menu::MenuItemKind::Icon(i) => out.push(i.text().unwrap_or_default()),
                tauri::menu::MenuItemKind::MenuItem(m) => out.push(m.text().unwrap_or_default()),
            }
        }
        out.join(",")
    }
    walk(&menu.items().unwrap_or_default())
}
