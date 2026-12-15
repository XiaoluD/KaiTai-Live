//! 路径解析：把 Swift 里散落的 `FileManager` 调用收成一处。
//!
//! 三类目录要分清，混淆会出两类事故：
//!   * **root（只读站点）**：打包后在 `Contents/Resources/web`，改不了。
//!   * **overlay（可写覆盖层）**：`~/Library/Application Support/KaiTai/playlists`，
//!     静态服务对 `/playlists/*` 先查这里 —— 更新下来的列表才有地方落。
//!   * **recording（录制产物）**：用户可改，默认落在 Movies/摸鱼台（老用户沿用 Movies/KaiTai）。

use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

/// 应用数据根目录（macOS: ~/Library/Application Support/KaiTai）。
pub fn data_root(app: &AppHandle) -> PathBuf {
    if let Ok(dir) = app.path().app_data_dir() {
        return dir;
    }
    // 极端情况下（没有 HOME）退到临时目录，宁可设置存不住也不要 panic。
    std::env::temp_dir().join("KaiTai")
}

/// 可写覆盖层：`/playlists/*` 优先从这里读。
pub fn playlists_dir(app: &AppHandle) -> PathBuf {
    let d = data_root(app).join("playlists");
    let _ = std::fs::create_dir_all(&d);
    d
}

/// 录制根目录，默认 `~/Movies/摸鱼台`；`rec-dir` 可以把偏好写到 prefs 里。
pub fn recording_root(app: &AppHandle) -> PathBuf {
    let custom = crate::prefs::get(app, "recRootDir")
        .and_then(|v| v.as_str().map(|s| s.to_string()))
        .filter(|s| !s.is_empty());
    let dir = match custom {
        Some(p) => PathBuf::from(p),
        None => default_recording_root(),
    };
    let _ = std::fs::create_dir_all(&dir);
    dir
}

/// 默认录制根目录：2.0.0 改名「摸鱼台」后是 `~/Movies/摸鱼台`。
///
/// 改名兼容：老版本默认目录 `~/Movies/KaiTai` 已经存在、而新目录还没建时继续沿用旧目录 ——
/// 否则升级后设置里显示的保存位置一变，用户会以为以前录的东西「没了」。
/// 新装的机器（旧目录不存在）直接用新名字。
pub fn default_recording_root() -> PathBuf {
    let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(std::env::temp_dir);
    let new = home.join("Movies").join("摸鱼台");
    let old = home.join("Movies").join("KaiTai");
    if !new.exists() && old.exists() {
        return old;
    }
    new
}

/// 站点根目录。开发态是仓库里的 `web/`，打包后是 `Contents/Resources/web`。
///
/// 判据用「有没有 index.html」而不是「是不是 debug 构建」：`cargo run` 与
/// `tauri build` 的产物都要能自己找到站点，且仓库里跑 `cargo run` 时
/// 不能去读资源目录（那里还没有东西）。
pub fn web_root(app: &AppHandle) -> PathBuf {
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Ok(res) = app.path().resource_dir() {
        candidates.push(res.join("web"));
        candidates.push(res.join("_up_").join("web"));
    }
    // 开发态：CARGO_MANIFEST_DIR = src-tauri，站点在兄弟目录 web/
    candidates.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../web"));
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("web"));
            candidates.push(dir.join("../../../web"));
        }
    }

    for c in candidates.iter() {
        if c.join("index.html").is_file() {
            return c.canonicalize().unwrap_or_else(|_| c.clone());
        }
    }
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../web")
}

/// 静态服务不许跳出根目录：拒绝 `..`、拒绝绝对路径注入。
pub fn safe_join(root: &Path, rel: &str) -> Option<PathBuf> {
    if rel.contains("..") || rel.contains('\0') {
        return None;
    }
    let trimmed = rel.trim_start_matches('/');
    let p = root.join(trimmed);
    if p.starts_with(root) {
        Some(p)
    } else {
        None
    }
}

/// 一次性接管 Swift 版（Tauri 迁移之前）的用户数据。
///
/// 为什么需要：Swift 版把用户数据写在 `~/Library/Application Support/IPTVWeb/playlists`，
/// Tauri 版按 bundle 标识走 `app_data_dir()` → `…/top.wusi321.kaitai/playlists`。
/// 目录一换，**自定义源、收藏、历史、设置在新版里就全部「凭空消失」**——用户看到的
/// 是「我的源没了、收藏没了」，而不是「换了个外壳」（2026-12-13 实锤：旧目录里躺着
/// 3 个自定义源 + 6KB 偏好，新目录只有 1.6KB）。
///
/// 边界（刻意收窄）：
///   * 只在**新目录还没有任何用户数据**时动手（判据：没有 user-prefs.json 且没有
///     sources-local.json）。用户已经在新版里用起来了就不覆盖、不合并 —— 合并两份
///     收藏/历史必然扯出「谁覆盖谁」的问题，不如不碰。
///   * 只拷不删：旧目录原样保留，用户回退到 Swift 版不受影响。
///   * 有任何一步失败都不影响启动（返回值只用于落一行日志）。
pub fn adopt_legacy_playlists(app: &AppHandle) -> Option<String> {
    let dst = playlists_dir(app);
    // 接管过就留个记号：用户后来把源全删了，不该在下次启动时又冒出来。
    let marker = dst.join(".legacy-adopted");
    if marker.exists() {
        return None;
    }
    if dst.join("user-prefs.json").exists() || dst.join("sources-local.json").exists() {
        let _ = std::fs::write(&marker, "skipped: 新目录已有用户数据\n");
        return None;
    }
    let home = std::env::var_os("HOME").map(PathBuf::from)?;
    let src = home
        .join("Library")
        .join("Application Support")
        .join("IPTVWeb")
        .join("playlists");
    let entries = std::fs::read_dir(&src).ok()?;

    let mut copied = 0usize;
    for e in entries.flatten() {
        let p = e.path();
        // 只认这三类：偏好快照、源元数据、清单本体。其它东西（日志/临时文件）不要。
        let name = match p.file_name().and_then(|s| s.to_str()) {
            Some(n) => n,
            None => continue,
        };
        let wanted = name == "user-prefs.json"
            || name == "sources-local.json"
            || (name.starts_with("custom-") && name.ends_with(".m3u"))
            || (name.starts_with("kaitai-") && name.ends_with(".m3u"));
        if !wanted {
            continue;
        }
        if !p.is_file() {
            continue;
        }
        if std::fs::copy(&p, dst.join(name)).is_ok() {
            copied += 1;
        }
    }
    if copied == 0 {
        return None;
    }
    let _ = std::fs::write(&marker, format!("adopted {copied} files from {}\n", src.display()));
    Some(format!("[paths] 已接管 Swift 版用户数据 {copied} 个文件（源：{}）", src.display()))
}
