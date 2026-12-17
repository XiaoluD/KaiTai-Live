//! 应用自更新：查版本 → 下载 → 校验 → 解包 → 换包重启。
//!
//! 三个「踩过的坑」原样继承，不要照直觉改：
//!
//! 1. **不用 api.github.com 查版本**。匿名 60 次/小时/IP，代理出口极易被打爆
//!    （2026-11-21 实测）。主路径改成 HEAD `releases/latest` 跟随重定向，从最终 URL
//!    里抠 `/tag/vX.Y.Z`——github.com 的页面重定向没有这个限流。
//! 2. **只在远端版本更高时才更新**，用数值比较而不是字符串不等。字符串比法会把
//!    「本地自建版本」判成需要更新，本地版本更高时还会**降级覆盖**。
//! 3. **校验值缺失即拒绝（fail-closed）**。否则「删掉 .sha256 资产」就成了绕过校验的开关。
//!
//! 与 Swift 版的差异：Swift 用 URLSession.downloadTask + delegate 拿进度；
//! 这里用 ureq 的 `into_reader` 自己数字节，进度语义一致（total < 0 表示服务端没给
//! Content-Length）。

// Windows（阶段 1）不做应用内更新：check/install 在上面直接返回，查版本/下载/换包
// 这一整套 mac 逻辑仍原样保留在文件里（红线：不破坏 macOS），Windows 编译时会有
// 一批 dead_code / unused_imports，统一在这里放行，避免淹没真正的告警。
#![cfg_attr(not(target_os = "macos"), allow(dead_code, unused_imports))]

use serde_json::json;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const REPO: &str = "XiaoluD/Nemo";

/// 打包变体。Tauri 版按「有没有把 libmpv 打进包」区分，与 Swift 版 `-D EMBEDDED` 同义。
pub fn variant() -> &'static str {
    if crate::mpv::available() {
        "full"
    } else {
        "lite"
    }
}

pub fn user_agent() -> String {
    format!("Nemo/{} (tauri)", env!("CARGO_PKG_VERSION"))
}

/// 拉一段文本，带上限（默认 16 MB，播放列表上万条时 4 MB 不够）。超限即报错，
/// 防止误把安装包当文本读进内存。
///
/// **地址协议双向回退**：源站经常只开其中一个协议 —— 只开 http 的站点用 https 去连，
/// 拿到的不是 404 而是 `received corrupt message of type InvalidContentType`（服务端拿
/// 明文 HTTP 回了 TLS ClientHello）。反过来只开 https 的站点用 http 连会拿到 301/403。
/// 这两种情况对用户来说都表现为「我明明填对了链接」，所以这里换另一种协议再试一次，
/// 并把真正的原因翻成人话。
pub fn download_text(url: &str, limit: usize) -> Result<String, String> {
    let first = fetch_text(url, limit);
    match first {
        Ok(t) => Ok(t),
        Err(e) if e.retry_other_scheme => match flip_scheme(url) {
            Some(alt) => match fetch_text(&alt, limit) {
                Ok(t) => Ok(t),
                Err(_) => Err(e.readable(url)),
            },
            None => Err(e.readable(url)),
        },
        Err(e) => Err(e.readable(url)),
    }
}

enum FetchKind {
    /// 连接/握手层失败（多半是协议不对或主机不可达）
    Transport,
    Status(u16, String),
    TooLarge(usize),
    Read,
}

struct FetchErr {
    kind: FetchKind,
    retry_other_scheme: bool,
}

impl FetchErr {
    fn readable(&self, url: &str) -> String {
        match &self.kind {
            FetchKind::Status(403, _) => format!(
                "{url}：服务器拒绝（403）。这个地址通常需要鉴权 —— 确认它是不是「带用户名密码」的专用链接，或需要特定来源/UA。"
            ),
            FetchKind::Status(404, _) => format!("{url}：地址不存在（404），检查路径是否拼错。"),
            FetchKind::Status(code, body) => {
                let tail: String = body.chars().take(120).collect();
                if tail.trim().is_empty() {
                    format!("{url}：服务器返回 HTTP {code}。")
                } else {
                    format!("{url}：服务器返回 HTTP {code}（{tail}）。")
                }
            }
            FetchKind::TooLarge(limit) => {
                format!("{url}：清单超过 {} MB 上限，换个精简点的源。", limit / 1024 / 1024)
            }
            FetchKind::Transport => format!(
                "{url}：连不上（http 与 https 都试过了）。可能原因：地址只在内网可达 / 端口不通 / 服务端 TLS 配置异常。"
            ),
            FetchKind::Read => format!("{url}：连接建立后读取失败，多半是服务端提前断流。"),
        }
    }
}

fn fetch_text(url: &str, limit: usize) -> Result<String, FetchErr> {
    let resp = match ureq::get(url)
        .timeout(Duration::from_secs(30))
        .set("User-Agent", &user_agent())
        .call()
    {
        Ok(r) => r,
        // 4xx/5xx 在 ureq 里是 Err(Status)：状态码本身有诊断价值，不能当「连接失败」丢掉
        Err(ureq::Error::Status(code, resp)) => {
            let body = resp.into_string().unwrap_or_default();
            return Err(FetchErr {
                kind: FetchKind::Status(code, body),
                // 5xx/408 换协议没意义；403/404 有可能是「另一个协议才对」
                retry_other_scheme: code == 403 || code == 404,
            });
        }
        Err(ureq::Error::Transport(t)) => {
            let msg = t.to_string();
            return Err(FetchErr {
                // TLS 握手失败、连接被重置都属于「可能换协议就好」
                kind: FetchKind::Transport,
                retry_other_scheme: msg.contains("tls")
                    || msg.contains("TLS")
                    || msg.contains("handshake")
                    || msg.contains("corrupt message")
                    || msg.contains("connection"),
            });
        }
    };

    let mut buf = Vec::new();
    if resp
        .into_reader()
        .take(limit as u64 + 1)
        .read_to_end(&mut buf)
        .is_err()
    {
        return Err(FetchErr {
            kind: FetchKind::Read,
            retry_other_scheme: false,
        });
    }
    if buf.len() > limit {
        return Err(FetchErr {
            kind: FetchKind::TooLarge(limit),
            retry_other_scheme: false,
        });
    }
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

fn flip_scheme(url: &str) -> Option<String> {
    if let Some(rest) = url.strip_prefix("https://") {
        Some(format!("http://{rest}"))
    } else {
        url.strip_prefix("http://").map(|rest| format!("https://{rest}"))
    }
}

/// 落盘网页传来的播放列表 / 配置文件。
///
/// 规则**照抄** Swift 版 `Updater.save`（mac-app/Updater.swift:74），不是照意思重写：
///   ① 前端传的是 `playlists/custom-<id>.m3u`，先去掉这个前缀；
///   ② 再取最后一段路径（lastPathComponent）—— 一律摊平成扁平文件名，
///      于是 `../x` 退化成 `x`，写不出 playlists 目录。
///
/// 2026-12-13 事故：移植时把①丢掉、把②改成「带斜杠就拒」，结果**每一次保存自定义源
/// 都报「文件名非法」**（添加源、刷新源、写 sources-local.json 全挂）。安全目标一致，
/// 但「规范化」和「校验」是两回事 —— 校验把合法输入也一起拒了。
pub fn save(file: &str, content: &str, playlists_dir: &Path) -> Result<String, String> {
    let raw = file.trim();
    let raw = raw.strip_prefix("playlists/").unwrap_or(raw);
    // 两种分隔符都算：Windows 侧同一个入口也会被调到
    let name = raw.rsplit(['/', '\\']).next().unwrap_or(raw).trim();
    if name.is_empty() || name == "." || name == ".." {
        return Err("文件名非法".into());
    }
    std::fs::create_dir_all(playlists_dir).map_err(|e| e.to_string())?;
    let path = playlists_dir.join(name);
    std::fs::write(&path, content).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

fn version_segments(v: &str) -> Vec<u64> {
    v.trim_start_matches('v')
        .split(['.', '-', '+'])
        .map(|s| s.parse::<u64>().unwrap_or(0))
        .collect()
}

pub fn is_newer(remote: &str, local: &str) -> bool {
    let (r, l) = (version_segments(remote), version_segments(local));
    let n = r.len().max(l.len());
    for i in 0..n {
        let a = r.get(i).copied().unwrap_or(0);
        let b = l.get(i).copied().unwrap_or(0);
        if a != b {
            return a > b;
        }
    }
    false
}

/// HEAD `releases/latest` 跟随重定向，从最终 URL 抠 tag。
fn latest_tag_via_redirect() -> Result<String, String> {
    let url = format!("https://github.com/{REPO}/releases/latest");
    let resp = ureq::head(&url)
        .timeout(Duration::from_secs(15))
        .set("User-Agent", &user_agent())
        .call()
        .map_err(|e| e.to_string())?;
    // ureq 会把重定向跟到底，get_url() 就是落地地址
    let final_url = resp.get_url().to_string();
    final_url
        .find("/tag/")
        .map(|i| final_url[i + 5..].trim_end_matches('/').to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "没有匹配本机的安装包".to_string())
}

fn latest_tag_via_api() -> Result<String, String> {
    let text = download_text(&format!("https://api.github.com/repos/{REPO}/releases/latest"), 1 << 20)?;
    let v: serde_json::Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    v.get("tag_name")
        .and_then(|t| t.as_str())
        .map(str::to_string)
        .ok_or_else(|| "响应异常".to_string())
}

/// 查最新版本；没有更新返回 Ok(None)。
///
/// Windows：与 macOS 同一套「HEAD releases/latest 抠 tag」；资产换成本平台的
/// `nemo-{full|lite}-x64.zip`（由 .github/workflows/windows.yml 上传），绝不把 mac 包
/// 当升级源。远端版本更高但还没有 Windows 资产时返回 Err 带一句人话，而不是骗网页
/// 「已是最新」。
pub fn check(local_version: &str) -> Result<Option<serde_json::Value>, String> {
    // Windows：查版本与 mac 同一套（HEAD releases/latest 抠 tag），资产换成
    // `nemo-{full|lite}-x64.zip`（由 .github/workflows/windows.yml 上传）。
    // 远端版本更高但还没有 Windows 资产时给一句人话，而不是把网页骗成「已是最新」。
    #[cfg(windows)]
    {
        let tag = match latest_tag_via_redirect() {
            Ok(t) => t,
            Err(_) => latest_tag_via_api()?,
        };
        if !is_newer(&tag, local_version) {
            return Ok(None);
        }
        let zip_url = format!(
            "https://github.com/{REPO}/releases/download/{tag}/nemo-{}-x64.zip",
            variant()
        );
        match ureq::head(&zip_url)
            .timeout(Duration::from_secs(20))
            .set("User-Agent", &user_agent())
            .call()
        {
            Ok(_) => {}
            Err(ureq::Error::Status(404, _)) => {
                return Err(format!(
                    "{tag} 还没有发布 Windows 安装包（nemo-{}-x64.zip），请到 Releases 页面查看",
                    variant()
                ));
            }
            Err(e) => return Err(format!("无法确认 Windows 安装包：{e}")),
        }
        return Ok(Some(json!({
            "tag": tag,
            "zipURL": zip_url,
            "version": tag.trim_start_matches('v'),
        })));
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = local_version;
        return Ok(None);
    }
    #[cfg(target_os = "macos")]
    {
        let tag = match latest_tag_via_redirect() {
            Ok(t) => t,
            Err(_) => latest_tag_via_api()?,
        };
        if !is_newer(&tag, local_version) {
            return Ok(None);
        }
        // 资产名固定 ASCII：GitHub 上传中文资产名会丢前缀（v1.0.2 实测）
        // 改名「小丑鱼 / Nemo」后主资产叫 nemo-full-arm64.zip；同一个 Release 里还放着
        // 两份同内容的旧名兼容包（moyutai-full-arm64.zip、kaitai-full-arm64.zip），
        // 给还没升级的旧客户端用（旧版 updater 按旧名拼 URL），别删。
        let zip_url = format!(
            "https://github.com/{REPO}/releases/download/{tag}/nemo-{}-arm64.zip",
            variant()
        );
        Ok(Some(json!({ "tag": tag, "zipURL": zip_url, "version": tag.trim_start_matches('v') })))
    }
}

/// `codesign --verify --deep --strict <app>`（与 Swift 版 `Updater.swift::verifySignature` 同参）。
///
/// 为什么哈希之外还要这一道：`.sha256` 挡的是**传输**污染，挡不住解包后 / 落盘后被改的包。
/// adhoc 签名下它只证「包内自洽」（Swift 版注释已说明），但「解包出来的东西不是当初签名的那份」
/// 正是在这一步暴露。失败时把 codesign 的末行原文带出来——它通常直接指出是哪个文件不匹配。
#[cfg(target_os = "macos")]
fn verify_signature(app: &Path) -> Result<(), String> {
    let out = std::process::Command::new("/usr/bin/codesign")
        .args(["--verify", "--deep", "--strict"])
        .arg(app)
        .output()
        .map_err(|_| "无法调用 codesign，已中止安装。".to_string())?;
    if out.status.success() {
        return Ok(());
    }
    let stderr = String::from_utf8_lossy(&out.stderr);
    let detail = stderr
        .lines()
        .rev()
        .find(|l| !l.trim().is_empty())
        .map(|l| l.trim().to_string())
        .unwrap_or_else(|| format!("codesign 退出码 {}", out.status.code().unwrap_or(-1)));
    Err(format!(
        "安装包签名校验未通过，已中止安装（{detail}）。请到 Releases 页面手动下载安装包"
    ))
}

/// 非 macOS：没有 codesign，签名为空操作（当前只有 macOS 发版）。
#[cfg(not(target_os = "macos"))]
fn verify_signature(_app: &Path) -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "macos")]
fn sha256_of(path: &Path) -> Result<String, String> {
    // 不引 sha2 crate：直接用系统 shasum。
    let out = std::process::Command::new("shasum")
        .args(["-a", "256"])
        .arg(path)
        .output()
        .map_err(|e| e.to_string())?;

    let text = String::from_utf8_lossy(&out.stdout).to_lowercase();
    let hex: String = text
        .chars()
        .filter(|c| c.is_ascii_hexdigit())
        .collect();
    if hex.len() < 64 {
        return Err("无法计算校验值（找不到 shasum）".into());
    }
    Ok(hex[hex.len() - 64..].to_string())
}

/// Windows：系统自带 `certutil -hashfile <file> SHA256`，不引 sha2 crate。
#[cfg(windows)]
fn sha256_of(path: &Path) -> Result<String, String> {
    let out = std::process::Command::new("certutil")
        .args(["-hashfile"])
        .arg(path)
        .args(["SHA256"])
        .output()
        .map_err(|e| format!("无法运行 certutil 计算校验值：{e}"))?;
    let text = String::from_utf8_lossy(&out.stdout);
    for line in text.lines() {
        let hex: String = line.chars().filter(|c| c.is_ascii_hexdigit()).collect();
        // certutil 把 64 位十六进制按空格分组输出（两行 32+32），这一行去掉空格正好 64 位
        if hex.len() == 64 && hex.chars().filter(|c| c.is_ascii_hexdigit()).count() == 64 {
            return Ok(hex.to_lowercase());
        }
    }
    Err(format!(
        "无法计算校验值（certutil 输出异常：{}）",
        text.lines().next().unwrap_or("").trim()
    ))
}

/// 下载到指定文件，边下边回报进度。
///
/// `total < 0` 表示服务端没给 Content-Length，此时界面只能显示已下量。
pub fn download_with_progress(
    url: &str,
    dest: &Path,
    mut on_progress: impl FnMut(i64, i64),
) -> Result<(), String> {
    let resp = ureq::get(url)
        .timeout(Duration::from_secs(300))
        .set("User-Agent", &user_agent())
        .call()
        .map_err(|e| e.to_string())?;
    let total: i64 = resp
        .header("Content-Length")
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(-1);

    if let Some(dir) = dest.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let mut file = std::fs::File::create(dest).map_err(|e| e.to_string())?;
    let mut reader = resp.into_reader();
    let mut buf = vec![0u8; 256 * 1024];
    let mut done: i64 = 0;
    on_progress(0, total);
    loop {
        let n = reader.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        file.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        done += n as i64;
        on_progress(done, total);
    }
    file.flush().map_err(|e| e.to_string())?;
    Ok(())
}

/// 下载 + 校验 + 解包 + 写换包脚本并退出应用。
///
/// 换包必须离开本进程做：正在运行的 `.app` / `nemo.exe` 都不能自己替换自己。
///   · macOS：与 Swift 版 `swapScript` 同构（codesign / ditto / `/bin/sh` 换包脚本：
///     等父进程退出 → 备份旧包 → 换入 → 重启 → 失败回滚）；
///   · Windows：`install_windows`（下载 zip → 校验 `.sha256` → `tar.exe` 解包 →
///     写 `cmd.exe` 换包脚本，等本进程退出后 robocopy 覆盖安装目录并重启）。
pub fn install(
    info: &serde_json::Value,
    on_progress: impl FnMut(&'static str, i64, i64),
) -> Result<(), String> {
    #[cfg(windows)]
    {
        install_windows(info, on_progress)
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = (info, on_progress);
        Err("当前平台不支持应用内更新（请手动下载新版安装包）".into())
    }
    #[cfg(target_os = "macos")]
    {
        install_macos(info, on_progress)
    }
}

/// Windows 自更新：下载 `nemo-{full|lite}-x64.zip` → 校验 `.sha256` → `tar.exe` 解包 →
/// 写一个替换脚本（等本进程退出后 robocopy 覆盖安装目录、删临时目录、重启）。
///
/// 为什么换包必须离开本进程：正在运行的 exe / mpv-2.dll 被系统锁着不能覆盖，
/// 只能由一个外部 `cmd.exe` 在进程退出后动手（与 macOS 的 swap.sh 同一个思路）。
/// 包内布局与 `scripts/package-windows.ps1` 打出的 `nemo-full-x64.zip` 一致：
/// 根目录下 `nemo.exe`、`mpv-2.dll`、`LICENSE-GPL-2.0.txt`、`web/`。
#[cfg(windows)]
fn install_windows(
    info: &serde_json::Value,
    on_progress: impl FnMut(&'static str, i64, i64),
) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    let mut on_progress = on_progress;
    let tag = info.get("tag").and_then(|v| v.as_str()).ok_or("缺少 tag")?;
    let zip_url = info.get("zipURL").and_then(|v| v.as_str()).ok_or("缺少 zipURL")?;

    let cur_exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let install_dir = cur_exe
        .parent()
        .ok_or("取不到安装目录")?
        .to_path_buf();
    let exe_name = cur_exe
        .file_name()
        .ok_or("取不到当前 exe 名")?
        .to_string_lossy()
        .to_string();
    let local = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .ok_or("系统没有 LOCALAPPDATA，无法更新")?;
    let update_root = local.join("Nemo").join("update");
    let tmp = update_root.join(format!("v{}", tag.trim_start_matches('v')));
    let _ = std::fs::remove_dir_all(&tmp);
    let pkg = tmp.join("pkg");
    std::fs::create_dir_all(&pkg).map_err(|e| format!("创建更新目录失败：{e}"))?;
    let zip = tmp.join("nemo.zip");

    on_progress("download", 0, -1);
    download_with_progress(zip_url, &zip, |d, t| on_progress("download", d, t))?;

    on_progress("unzip", 0, -1);
    // 校验：先要 .sha256 资产，拿不到就拒绝（fail-closed）
    let expected = download_text(&format!("{zip_url}.sha256"), 1 << 16)
        .map_err(|_| {
            "发布包缺少校验清单（.sha256），已拒绝安装。请到 Releases 页面手动下载安装包".to_string()
        })?
        .split_whitespace()
        .next()
        .unwrap_or("")
        .to_lowercase();
    let actual = sha256_of(&zip)?;
    if expected.len() != 64 || expected != actual {
        let _ = std::fs::remove_dir_all(&tmp);
        return Err("安装包校验值不一致，已中止安装（下载被截断或被中间人改写）。".into());
    }

    // 解包：系统自带的 bsdtar（System32	ar.exe）能解 zip，不依赖外部工具
    let status = std::process::Command::new(tar_exe())
        .arg("-xf")
        .arg(&zip)
        .arg("-C")
        .arg(&pkg)
        .status()
        .map_err(|e| format!("无法调用 tar.exe 解包：{e}"))?;
    if !status.success() {
        let _ = std::fs::remove_dir_all(&tmp);
        return Err("解包失败（tar.exe 退出码非 0）".into());
    }
    // 解包自检：包里得有 exe 与网页资源，缺一样都当坏包
    let has_web = pkg.join("web").join("index.html").is_file();
    let new_exe = pkg.join(&exe_name);
    let pkg_exe = if new_exe.is_file() {
        new_exe
    } else if pkg.join("nemo.exe").is_file() {
        pkg.join("nemo.exe")
    } else {
        let _ = std::fs::remove_dir_all(&tmp);
        return Err("更新包里找不到主程序 exe，已中止".into());
    };
    if !has_web {
        let _ = std::fs::remove_dir_all(&tmp);
        return Err("更新包里缺少 web/index.html，已中止".into());
    }

    on_progress("swap", 0, -1);
    let pid = std::process::id();
    let script = swap_cmd(pid, &pkg, &install_dir, &pkg_exe, &exe_name, &tmp);
    let script_path = update_root.join(format!("apply-v{}.cmd", tag.trim_start_matches('v')));
    std::fs::write(&script_path, script).map_err(|e| format!("写替换脚本失败：{e}"))?;
    // DETACHED_PROCESS 0x8 | CREATE_NEW_PROCESS_GROUP 0x200：不继承本进程控制台，
    // 本进程退出也不会把它带走。
    std::process::Command::new("cmd.exe")
        .raw_arg(format!("/C \"\"{}\"\"", script_path.display()))
        .creation_flags(0x0000_0008 | 0x0000_0200)
        .spawn()
        .map_err(|e| format!("拉起替换脚本失败：{e}"))?;
    Ok(())
}

#[cfg(windows)]
fn tar_exe() -> PathBuf {
    let root = std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
    let p = root.join("System32").join("tar.exe");
    if p.is_file() {
        p
    } else {
        PathBuf::from("tar.exe")
    }
}

/// 生成替换脚本（纯函数，单测钉住关键行）。逐行注释见 `install_windows`。
#[cfg(windows)]
fn swap_cmd(pid: u32, pkg: &Path, dir: &Path, pkg_exe: &Path, exe_name: &str, tmp: &Path) -> String {
    format!(
        "@echo off\r\n\
         chcp 65001 >nul\r\n\
         :wait\r\n\
         tasklist /FI \"PID eq {pid}\" 2>nul | find \"{pid}\" >nul\r\n\
         if not errorlevel 1 (\r\n\
         \x20 ping -n 1 -w 400 127.0.0.1 >nul\r\n\
         \x20 goto wait\r\n\
         )\r\n\
         robocopy \"{pkg}\" \"{dir}\" /E /IS /IT /NFL /NDL /NJH /NJS /NP >nul\r\n\
         if errorlevel 8 xcopy \"{pkg}\\*\" \"{dir}\\\" /E /Y /I >nul\r\n\
         if not exist \"{exe}\" copy /Y \"{src}\" \"{exe}\" >nul\r\n\
         rd /s /q \"{tmp}\" >nul 2>nul\r\n\
         start \"\" \"{exe}\"\r\n",
        pkg = pkg.display(),
        dir = dir.display(),
        exe = dir.join(exe_name).display(),
        src = pkg_exe.display(),
        tmp = tmp.display(),
    )
}

#[cfg(target_os = "macos")]
fn install_macos(
    info: &serde_json::Value,
    on_progress: impl FnMut(&'static str, i64, i64),
) -> Result<(), String> {
    let mut on_progress = on_progress;
    let tag = info.get("tag").and_then(|v| v.as_str()).ok_or("缺少 tag")?;
    let zip_url = info.get("zipURL").and_then(|v| v.as_str()).ok_or("缺少 zipURL")?;

    let tmp = std::env::temp_dir().join(format!("nemo-update-{tag}"));
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
    let zip = tmp.join("app.zip");

    on_progress("download", 0, -1);
    download_with_progress(zip_url, &zip, |d, t| on_progress("download", d, t))?;

    // 校验：先要 .sha256 资产，拿不到就拒绝（fail-closed）
    on_progress("unzip", 0, -1);
    let expected = download_text(&format!("{zip_url}.sha256"), 1 << 16)
        .map_err(|_| {
            "发布包缺少校验清单（.sha256），已拒绝安装。请到 Releases 页面手动下载安装包".to_string()
        })?
        .split_whitespace()
        .next()
        .unwrap_or("")
        .to_lowercase();
    let actual = sha256_of(&zip)?;
    if expected != actual {
        return Err("安装包校验值不一致，已中止安装（下载被截断或被中间人改写）。".into());
    }

    // 解包：macOS 用 ditto（保住符号链接与权限位），其它平台退到 unzip
    #[cfg(target_os = "macos")]
    let status = std::process::Command::new("ditto").args(["-x", "-k"]).arg(&zip).arg(&tmp).status();
    #[cfg(not(target_os = "macos"))]
    let status = std::process::Command::new("unzip").arg("-q").arg(&zip).arg("-d").arg(&tmp).status();
    status.map_err(|e| e.to_string())?.success().then_some(()).ok_or("解包失败")?;

    let new_app = find_app_bundle(&tmp).ok_or("解包后找不到 .app")?;
    // 解包后、换包前：包体自洽校验（Swift 版在同一步做 codesign --verify）。
    // 失败清掉临时目录——别把未通过校验的解包产物留在盘上。
    if let Err(e) = verify_signature(&new_app) {
        let _ = std::fs::remove_dir_all(&tmp);
        return Err(e);
    }
    let cur = current_app_bundle().ok_or("不在 .app 里运行，无法自更新")?;

    on_progress("swap", 0, -1);
    let script = swap_script(&cur, &new_app);
    let script_path = tmp.join("swap.sh");
    std::fs::write(&script_path, script).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&script_path, std::fs::Permissions::from_mode(0o755));
    }
    std::process::Command::new("/bin/sh")
        .arg(&script_path)
        .spawn()
        .map_err(|e| e.to_string())?;

    // 交给脚本，进程退出由调用方（main）负责
    Ok(())
}

fn find_app_bundle(dir: &Path) -> Option<PathBuf> {
    let rd = std::fs::read_dir(dir).ok()?;
    for e in rd.flatten() {
        let p = e.path();
        if p.extension().and_then(|s| s.to_str()) == Some("app") {
            return Some(p);
        }
        if p.is_dir() {
            if let Some(found) = find_app_bundle(&p) {
                return Some(found);
            }
        }
    }
    None
}

fn current_app_bundle() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    // .../Foo.app/Contents/MacOS/foo → 上溯三级
    let mut p = exe.as_path();
    for _ in 0..3 {
        p = p.parent()?;
    }
    if p.extension().and_then(|s| s.to_str()) == Some("app") {
        Some(p.to_path_buf())
    } else {
        None
    }
}

fn swap_script(cur: &Path, new: &Path) -> String {
    // 落点取「旧包所在目录 + 新包的 .app 名」：改名后旧用户机器上仍是旧名 .app
    // （摸鱼台.app，更早是 开台直播.app），新包是 小丑鱼.app。若照旧 `cp -R new cur`，内容换新了但
    // 名字永远卡在旧名上；改为换到新名字，旧包进备份，失败按原路径回滚。
    // 落点用「/」手拼而不是 Path::join：这脚本只给 macOS 的 /bin/sh 用，在 Windows 上编译/跑单测时
    // Path::join 会拼出反斜杠，把脚本内容改坏；手拼保证任何宿主上生成的脚本文本一致。
    let dest = match (cur.parent(), new.file_name()) {
        (Some(parent), Some(name)) => {
            PathBuf::from(format!("{}/{}", parent.display(), name.to_string_lossy()))
        }
        _ => cur.to_path_buf(),
    };
    let cur = cur.display();
    let new = new.display();
    let dest = dest.display();
    // 等待 → 备份 → 换入 → 重启；任一步失败就回滚，绝不留一个半换的包。
    format!(
        r#"#!/bin/sh
set -e
PID={pid}
while kill -0 "$PID" 2>/dev/null; do sleep 0.2; done
BACKUP="$HOME/Library/Application Support/top.wusi321.nemo/app-backup.app"
mkdir -p "$(dirname "$BACKUP")"
rm -rf "$BACKUP"
if [ -d "{cur}" ]; then mv "{cur}" "$BACKUP"; fi
if ! cp -R "{new}" "{dest}"; then
  rm -rf "{dest}"
  [ -d "$BACKUP" ] && mv "$BACKUP" "{cur}"
  exit 1
fi
xattr -dr com.apple.quarantine "{dest}" 2>/dev/null || true
open "{dest}"
"#,
        pid = std::process::id(),
        cur = cur,
        new = new,
        dest = dest
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 换包脚本落点：同名替换原地换；改名迁移（摸鱼台.app → 小丑鱼.app，更早的 开台直播.app 同理）时
    /// 旧包进备份、新包放到新名字路径并在新路径启动。
    #[test]
    fn swap_script_handles_renamed_bundle() {
        let cur = Path::new("/Applications/摸鱼台.app");
        let new = Path::new("/tmp/nemo-update-v2.1.0/小丑鱼.app");
        let s = swap_script(cur, new);
        assert!(s.contains("mkdir -p \"$(dirname \"$BACKUP\")\""), "{s}");
        assert!(s.contains("mv \"/Applications/摸鱼台.app\" \"$BACKUP\""), "{s}");
        assert!(
            s.contains("cp -R \"/tmp/nemo-update-v2.1.0/小丑鱼.app\" \"/Applications/小丑鱼.app\""),
            "{s}"
        );
        assert!(s.contains("open \"/Applications/小丑鱼.app\""), "{s}");
        assert!(!s.contains("open \"/Applications/摸鱼台.app\""), "{s}");

        let same = swap_script(
            Path::new("/Applications/小丑鱼.app"),
            Path::new("/tmp/nemo-update-v2.1.0/小丑鱼.app"),
        );
        assert!(
            same.contains("cp -R \"/tmp/nemo-update-v2.1.0/小丑鱼.app\" \"/Applications/小丑鱼.app\""),
            "{same}"
        );
    }

    #[test]
    fn version_compare() {
        assert!(is_newer("v1.9.11", "1.9.10"));
        assert!(is_newer("v1.10.0", "1.9.99"));
        assert!(!is_newer("v1.9.10", "1.9.10"));
        // 本地自建版本更高时不能判成需要更新（否则会降级覆盖）
        assert!(!is_newer("v1.9.9", "1.9.10"));
        assert!(!is_newer("v1.9", "1.9.0"));
    }

    /// 网页真正发过来的三种写法都必须落得下去 —— 这是用户点「添加源」时走的那条路。
    #[test]
    fn save_accepts_the_payloads_the_web_actually_sends() {
        let dir = std::env::temp_dir().join("nemo-test-save-ok");
        let _ = std::fs::remove_dir_all(&dir);
        // 添加自定义源：带前缀、带 id
        assert!(save("playlists/custom-l3f9a.m3u", "#EXTM3U\n", &dir).is_ok());
        // 自定义源元数据
        assert!(save("playlists/sources-local.json", "[]", &dir).is_ok());
        // 配置快照
        assert!(save("user-prefs.json", "{}", &dir).is_ok());
        for f in ["custom-l3f9a.m3u", "sources-local.json", "user-prefs.json"] {
            assert!(dir.join(f).exists(), "没写出来：{f}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 路径穿越要「摊平」而不是「报错」：与 Swift 的 lastPathComponent 一致，
    /// 安全目标（写不出 playlists 目录）不变，但合法输入不会被误伤。
    #[test]
    fn save_flattens_traversal_instead_of_rejecting() {
        let dir = std::env::temp_dir().join("nemo-test-save-flat");
        let _ = std::fs::remove_dir_all(&dir);
        let p = save("../etc/passwd", "x", &dir).expect("应摊平成 passwd");
        assert_eq!(
            std::path::Path::new(&p).parent().and_then(|d| d.file_name()),
            dir.file_name(),
            "写到了 playlists 目录之外：{p}"
        );
        assert!(dir.join("passwd").exists());
        // 只给目录本身 / 空串 才算非法
        assert!(save("", "x", &dir).is_err());
        assert!(save("..", "x", &dir).is_err());
        assert!(save("playlists/", "x", &dir).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 协议双向回退：只能换 scheme，不能动主机与路径。
    #[test]
    fn flip_scheme_swaps_only_the_protocol() {
        assert_eq!(
            flip_scheme("http://a.example/b.m3u?x=1").as_deref(),
            Some("https://a.example/b.m3u?x=1")
        );
        assert_eq!(
            flip_scheme("https://a.example/b.m3u?x=1").as_deref(),
            Some("http://a.example/b.m3u?x=1")
        );
        // 非 http(s) 一律不动：rtmp/udp 换协议没有意义
        assert_eq!(flip_scheme("rtmp://a.example/live"), None);
        assert_eq!(flip_scheme("/ysp/cctv1.m3u8"), None);
    }

    /// 错误文案必须能指导下一步动作 —— 加源失败时用户只看得到这行字。
    #[test]
    fn error_messages_are_actionable() {
        let e403 = FetchErr { kind: FetchKind::Status(403, String::new()), retry_other_scheme: true };
        let msg = e403.readable("http://a/b.m3u");
        assert!(msg.contains("403") && msg.contains("鉴权"), "实际：{msg}");

        let e404 = FetchErr { kind: FetchKind::Status(404, String::new()), retry_other_scheme: true };
        assert!(e404.readable("http://a/b.m3u").contains("404"));

        let big = FetchErr { kind: FetchKind::TooLarge(16 * 1024 * 1024), retry_other_scheme: false };
        assert!(big.readable("http://a/b.m3u").contains("16 MB"));

        let down = FetchErr { kind: FetchKind::Transport, retry_other_scheme: true };
        let m = down.readable("http://a/b.m3u");
        assert!(m.contains("http 与 https"), "实际：{m}");
    }

    /// Windows 替换脚本：必须等本进程退出、整目录覆盖、重启新 exe、删临时目录。
    #[cfg(windows)]
    #[test]
    fn swap_cmd_waits_replaces_and_restarts() {
        let s = swap_cmd(
            4242,
            Path::new(r"C:\Users\u\AppData\Local\Nemo\update\v2.2.0\pkg"),
            Path::new(r"C:\Users\u\AppData\Local\Nemo"),
            Path::new(r"C:\Users\u\AppData\Local\Nemo\update\v2.2.0\pkg\nemo.exe"),
            "nemo.exe",
            Path::new(r"C:\Users\u\AppData\Local\Nemo\update\v2.2.0"),
        );
        assert!(s.contains("PID eq 4242"), "必须等本进程退出：{s}");
        assert!(s.contains("robocopy") && s.contains("/E /IS /IT"), "必须整目录覆盖：{s}");
        assert!(s.contains("xcopy"), "robocopy 失败要有退路：{s}");
        assert!(s.contains(r#"start "" "C:\Users\u\AppData\Local\Nemo\nemo.exe""#), "必须重启：{s}");
        assert!(s.contains(r#"rd /s /q "C:\Users\u\AppData\Local\Nemo\update\v2.2.0""#), "应清理临时目录：{s}");
        assert!(s.starts_with("@echo off\r\n"), "批处理要 CRLF：{s}");
    }
}
