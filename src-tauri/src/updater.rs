//! 应用自更新：查版本 → 下载 → 校验 → 解包 → 换包重启。
//!
//! 三条底线原样继承，不要照直觉改：
//!
//! 1. **只在远端版本更高时才更新**，用数值比较而不是字符串不等。字符串比法会把
//!    「本地自建版本」判成需要更新，本地版本更高时还会**降级覆盖**。
//! 2. **校验值缺失即拒绝（fail-closed）**。否则「删掉 .sha256 资产」就成了绕过校验的开关。
//! 3. **不自动降级、不换非 OSS 源**（2.1.4 起）：任何候选地址必须是阿里云 OSS 域名，
//!    否则丢弃。
//!
//! 与 Swift 版的差异：Swift 用 URLSession.downloadTask + delegate 拿进度；
//! 这里用 ureq 的 `into_reader` 自己数字节，进度语义一致（total < 0 表示服务端没给
//! Content-Length）。
//!
//! **2026-12-19（v2.1.4）起更新链路只走阿里云 OSS，不再访问 GitHub**（对齐 mac 2.1.4）：
//!   - 查版本只 GET manifest（8 秒超时），拿不到 / 解析不了就报「检查失败」，不再回退 GitHub；
//!   - 下载候选只保留 OSS 域名下的地址（manifest 的 `url` / `mirrors` 与前端传来的
//!     `primary` 里非 OSS 地址一律丢弃）；
//!   - 下载不设总超时：连接 10s + 空闲读 30s，同一源内断线用 `Range` 断点续传（最多 3 次）。
//!   - 平台分工：macOS 读 `latest.json`、资产 `nemo-{variant}-arm64.zip`；Windows 读
//!     `latest-win.json`、资产 `nemo-{variant}-x64.zip`（两个平台包体与 sha256 不同，
//!     不能共用一份 manifest）。两份 manifest 都由发版脚本上传到同一个桶。

// Windows 编译时 mac 专属函数会有一批 dead_code / unused_imports，统一在这里放行，
// 避免淹没真正的告警。
#![cfg_attr(not(target_os = "macos"), allow(dead_code, unused_imports))]

use serde_json::json;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// 国内更新源（阿里云 OSS · 华东2 上海，公共读，默认域名免备案）。
/// 发版时由 `tools/release/upload-oss.py`（macOS）/ `tools/release/upload-oss-win.py`
/// （Windows）写入：`releases/{tag}/nemo-full-{arm64|x64}.zip` + `.sha256`，最后覆盖 manifest。
/// 换桶 / 换地域只改这一行（脚本侧用 `--bucket`/`--endpoint` 或环境变量对齐）。
pub const OSS_BASE: &str = "https://xiaochouyu-nemo.oss-cn-shanghai.aliyuncs.com";

/// 单个源内最多尝试几次（每次都从断点续传，不是从头重下）。
const ATTEMPTS_PER_SOURCE: u32 = 3;

/// 平台对应的 manifest 文件名：macOS `latest.json`（mac 客户端既有契约，不能动）；
/// Windows `latest-win.json`（独立一份，避免两个平台的包互相顶掉）。
fn manifest_name() -> &'static str {
    if cfg!(windows) {
        "latest-win.json"
    } else {
        "latest.json"
    }
}

fn manifest_url() -> String {
    format!("{OSS_BASE}/{}", manifest_name())
}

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

/// OSS 上 manifest（`latest.json` / `latest-win.json`）的解析结果（只留真被用到的字段；
/// `size`、`version`、`pub_date` 是给人和别的客户端看的，这里不读）。
#[derive(Debug, Clone, PartialEq)]
pub struct Manifest {
    /// 统一带 `v` 前缀（`v2.2.0`）
    pub tag: String,
    pub sha256: String,
    pub url: String,
    /// 备用下载源（**只收阿里云 OSS 域名**；发版脚本现在写空数组，第三方地址一律丢弃）
    pub mirrors: Vec<String>,
}

/// 把 `2.2.0` / `v2.2.0` 统一成带 `v` 前缀的写法。
fn normalize_tag(t: &str) -> String {
    let t = t.trim();
    if t.starts_with('v') {
        t.to_string()
    } else {
        format!("v{t}")
    }
}

/// 地址是不是阿里云 OSS 桶下的资源：必须严格以 `OSS_BASE + "/"` 开头
/// （`...aliyuncs.com.evil.example/` 这种前缀伪装不算）。
fn is_oss_asset_url(url: &str) -> bool {
    url.strip_prefix(OSS_BASE)
        .map(|rest| rest.starts_with('/'))
        .unwrap_or(false)
}

/// 解析 manifest，**宁缺毋滥**：缺 tag / sha 不是 64 位 hex / url 不是阿里云 OSS 地址，
/// 一律返回 None —— 调用方据此判定「检查失败」，不再回退任何非 OSS 源。半个 manifest
/// 比没有更糟：sha 是空串时若继续用，就会变成「校验值缺失仍安装」，把 fail-closed 拆了。
pub fn parse_manifest(text: &str) -> Option<Manifest> {
    let v: serde_json::Value = serde_json::from_str(text).ok()?;
    let tag_raw = v.get("tag").and_then(|t| t.as_str())?.trim();
    if tag_raw.is_empty() {
        return None;
    }
    let sha256 = v
        .get("sha256")
        .and_then(|s| s.as_str())
        .unwrap_or("")
        .trim()
        .to_lowercase();
    if sha256.len() != 64 || !sha256.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let url = v.get("url").and_then(|s| s.as_str()).unwrap_or("").trim().to_string();
    if !is_oss_asset_url(&url) {
        return None;
    }
    let mirrors = v
        .get("mirrors")
        .and_then(|m| m.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|x| x.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| is_oss_asset_url(s))
                .collect()
        })
        .unwrap_or_default();
    Some(Manifest { tag: normalize_tag(tag_raw), sha256, url, mirrors })
}

/// 拉 OSS 上的 manifest。**8 秒总超时**：挂了不能把「检查更新」拖成 30 秒，
/// 超时直接报检查失败（不再回退 GitHub）。
fn fetch_manifest() -> Result<Manifest, String> {
    let resp = ureq::get(&manifest_url())
        .timeout(Duration::from_secs(8))
        .set("User-Agent", &user_agent())
        .call()
        .map_err(|e| e.to_string())?;
    let text = resp.into_string().map_err(|e| e.to_string())?;
    parse_manifest(&text).ok_or_else(|| format!("{} 内容不完整", manifest_name()))
}

/// 本平台资产的 OSS 地址：macOS `nemo-{variant}-arm64.zip`，Windows `nemo-{variant}-x64.zip`。
fn oss_zip_url(variant: &str, tag: &str) -> String {
    let arch = if cfg!(windows) { "x64" } else { "arm64" };
    format!("{OSS_BASE}/releases/{tag}/nemo-{variant}-{arch}.zip")
}

/// 安装包候选源（去重，**仅阿里云 OSS**）：第一个永远是按本机变体拼出的 OSS 地址，
/// 其余来自 manifest 的 `url`/`mirrors` 或前端缓存的 `primary` —— 但只有 OSS 域名下的
/// 地址才收，第三方地址一律丢弃，防止「OSS 一出问题就悄悄退回慢速源」。
fn update_candidates(variant: &str, tag: &str, primary: &str, mirrors: &[String]) -> Vec<String> {
    let mut v: Vec<String> = Vec::new();
    let mut push = |u: String| {
        if is_oss_asset_url(&u) && !v.contains(&u) {
            v.push(u);
        }
    };
    push(oss_zip_url(variant, tag));
    push(primary.to_string());
    for m in mirrors {
        push(m.clone());
    }
    v
}

/// 查最新版本；没有更新返回 Ok(None)。
///
/// **只读阿里云 OSS 上的 manifest**（Windows 为 `latest-win.json`）：读不到 / 解析不了
/// 就返回 Err（界面显示「检查失败」），不再回退 GitHub HEAD / api.github.com。
/// manifest 能解析就以它为准（说没更新就是 None）。
pub fn check(local_version: &str) -> Result<Option<serde_json::Value>, String> {
    let m = fetch_manifest().map_err(|e| format!("更新源（阿里云 OSS）不可用：{e}"))?;
    if !is_newer(&m.tag, local_version) {
        return Ok(None);
    }
    Ok(Some(json!({
        "tag": m.tag,
        "zipURL": m.url,
        "version": m.tag.trim_start_matches('v'),
        "sha256": m.sha256,
    })))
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
        "安装包签名校验未通过，已中止安装（{detail}）。请到发布页手动下载安装包"
    ))
}

/// 非 macOS：没有 codesign，签名为空操作（Windows 的包体自洽由解包清单与 sha256 兜底）。
#[cfg(not(target_os = "macos"))]
fn verify_signature(_app: &Path) -> Result<(), String> {
    Ok(())
}

/// macOS：系统 `shasum -a 256`，**只取第一列**（64 位哈希）。
///
/// 绝不能对整个输出过滤 hex 字符再取末 64 位：`shasum -a 256 <path>` 的第二列是文件路径，
/// 路径里的 a-f / 0-9 也会被算进去，结果就会错位（v2.1.4 实测：包本身完全正确，却因
/// TMPDIR 路径里夹着若干 hex 字符而算出另一个值，每次安装都报「校验值不一致」）。
#[cfg(target_os = "macos")]
fn sha256_of(path: &Path) -> Result<String, String> {
    let out = std::process::Command::new("shasum")
        .args(["-a", "256"])
        .arg(path)
        .output()
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err("无法计算校验值（shasum 执行失败）".into());
    }
    let text = String::from_utf8_lossy(&out.stdout).to_lowercase();
    let first = text.split_whitespace().next().unwrap_or("");
    if first.len() != 64 || !first.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("无法计算校验值（shasum 输出异常）".into());
    }
    Ok(first.to_string())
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
    if !out.status.success() {
        return Err("无法计算校验值（certutil 执行失败）".into());
    }
    let text = String::from_utf8_lossy(&out.stdout);
    for line in text.lines() {
        let hex: String = line.chars().filter(|c| c.is_ascii_hexdigit()).collect();
        // certutil 把 64 位十六进制按空格分组输出（两行 32+32），这一行去掉空格正好 64 位
        if hex.len() == 64 {
            return Ok(hex.to_lowercase());
        }
    }
    Err(format!(
        "无法计算校验值（certutil 输出异常：{}）",
        text.lines().next().unwrap_or("").trim()
    ))
}

/// 下载/续传用的 agent：**不设总超时**，只有连接 10s + 空闲读 30s（ureq 的 `timeout_read`
/// 落到 socket 读超时：每次 read 必须在这段时间内返回数据）。
///
/// 为什么不用 `.timeout(300s)` 总超时：包体几十 MB 要在 300 秒内下完，平均得 ≥136 KB/s，
/// 慢一点就是「下到 90% 整包作废重来」。现在慢但还在动的连接可以一直下完，只有真正卡死
/// （30 秒一个字节都不来）才断开续传。
fn download_agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(10))
        .timeout_read(Duration::from_secs(30))
        .timeout_write(Duration::from_secs(30))
        .build()
}

/// 从 `Content-Range` 抠总长：`bytes 100-999/1000` → `Some(1000)`；`bytes 0-99/*` → None。
fn content_range_total(v: &str) -> Option<i64> {
    let (_, total) = v.rsplit_once('/')?;
    total.trim().parse::<i64>().ok().filter(|n| *n > 0)
}

/// 下载失败分两类：值得续传重试的（断流、超时、5xx），和「这个源就没有」的（403/404，
/// 换源比原样重试有意义）。
struct DlErr {
    msg: String,
    retryable: bool,
}

impl DlErr {
    fn retry(msg: impl Into<String>) -> Self {
        Self { msg: msg.into(), retryable: true }
    }
    fn fatal(msg: impl Into<String>) -> Self {
        Self { msg: msg.into(), retryable: false }
    }
}

fn dl_err_from_ureq(e: ureq::Error) -> DlErr {
    match e {
        ureq::Error::Status(code, _) => {
            // 408 超时 / 429 限流 / 5xx 可以再试；其余 4xx（403/404…）说明这个源上没有，换源
            let retryable = code == 408 || code == 429 || code >= 500;
            DlErr { msg: format!("HTTP {code}"), retryable }
        }
        ureq::Error::Transport(t) => DlErr::retry(format!("连接失败：{t}")),
    }
}

/// 单次 HTTP 下载（带断点续传）。`dest` 已有 N 字节就发 `Range: bytes=N-`：
///   - 206 → 追加到已有字节后面（总长从 Content-Range 拿）；
///   - 200 → 服务端不认 Range（或本来就没残片），清空从头写；
///   - 416 → 残片比远端对象还长 / 范围非法：删掉残片，下次从头下。
/// 返回 Err 时 `dest` **保留已下完的部分**，下一次调用接着续，不重下已下的字节。
fn download_once(
    agent: &ureq::Agent,
    url: &str,
    dest: &Path,
    on_progress: &mut dyn FnMut(i64, i64),
) -> Result<(), DlErr> {
    let have = std::fs::metadata(dest).map(|m| m.len()).unwrap_or(0);
    let mut req = agent.get(url).set("User-Agent", &user_agent());
    if have > 0 {
        req = req.set("Range", &format!("bytes={have}-"));
    }
    let resp = match req.call() {
        Ok(r) => r,
        Err(ureq::Error::Status(416, _)) if have > 0 => {
            let _ = std::fs::remove_file(dest);
            return Err(DlErr::retry("HTTP 416（续传范围无效），下次从头下载"));
        }
        Err(e) => return Err(dl_err_from_ureq(e)),
    };
    let status = resp.status();
    let clen: Option<i64> = resp.header("Content-Length").and_then(|s| s.parse().ok());
    let (mut file, mut done, total): (std::fs::File, i64, i64) = if status == 206 && have > 0 {
        let total = resp
            .header("Content-Range")
            .and_then(content_range_total)
            .or_else(|| clen.map(|c| have as i64 + c))
            .unwrap_or(-1);
        let f = std::fs::OpenOptions::new()
            .append(true)
            .open(dest)
            .map_err(|e| DlErr::fatal(e.to_string()))?;
        (f, have as i64, total)
    } else {
        let f = std::fs::File::create(dest).map_err(|e| DlErr::fatal(e.to_string()))?;
        (f, 0, clen.unwrap_or(-1))
    };
    on_progress(done, total);
    let mut reader = resp.into_reader();
    let mut buf = vec![0u8; 256 * 1024];
    loop {
        let n = match reader.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) => return Err(DlErr::retry(format!("读取中断（已下 {done} 字节）：{e}"))),
        };
        file.write_all(&buf[..n]).map_err(|e| DlErr::fatal(e.to_string()))?;
        done += n as i64;
        on_progress(done, total);
    }
    file.flush().map_err(|e| DlErr::fatal(e.to_string()))?;
    // 服务端给了总长但连接提前闭合：算失败，交给外层续传。不能当「下完了」送去校验 ——
    // 那只会得到一句「校验不一致」，把可恢复的断流误报成包被改写。
    if total > 0 && done < total {
        return Err(DlErr::retry(format!("连接提前断开（{done}/{total} 字节）")));
    }
    Ok(())
}

/// 从单个源下载到 `dest`，边下边回报进度（`total < 0` 表示服务端没给 Content-Length，
/// 此时界面只能显示已下量）。
///
/// 可恢复的失败（断流 / 超时 / 5xx）自动**从断点续传**，最多 `ATTEMPTS_PER_SOURCE` 次；
/// 不可恢复的（403/404 等）立刻返回，让 `install` 换下一个源。
fn download_from_source(
    agent: &ureq::Agent,
    url: &str,
    dest: &Path,
    mut on_progress: impl FnMut(i64, i64),
) -> Result<(), String> {
    let mut last = String::new();
    for attempt in 1..=ATTEMPTS_PER_SOURCE {
        if attempt > 1 {
            std::thread::sleep(Duration::from_millis(800));
        }
        match download_once(agent, url, dest, &mut on_progress) {
            Ok(()) => return Ok(()),
            Err(e) if !e.retryable => return Err(e.msg),
            Err(e) => last = e.msg,
        }
    }
    Err(format!("{last}（已尝试 {ATTEMPTS_PER_SOURCE} 次）"))
}

/// 校验清单：manifest 里有（且 tag 对得上）就用 manifest 的，不再多打一次请求；
/// 否则按老规矩拉 `{zip_url}.sha256`（跟 zip 同源）。
/// 任何一步拿不到合法的 64 位十六进制值 → Err（fail-closed 不放松）。
fn expected_sha256(zip_url: &str, manifest: Option<&Manifest>, tag: &str) -> Result<String, String> {
    if let Some(m) = manifest {
        if m.tag == tag {
            return Ok(m.sha256.clone());
        }
    }
    let text = download_text(&format!("{zip_url}.sha256"), 1 << 16).map_err(|_| {
        "发布包缺少校验清单（.sha256），已拒绝安装。请到发布页手动下载安装包".to_string()
    })?;
    let hex = text.split_whitespace().next().unwrap_or("").trim().to_lowercase();
    if hex.len() != 64 || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("校验清单格式非法（不是 64 位 sha256），已拒绝安装。".into());
    }
    Ok(hex)
}

/// 下载 + 校验（Windows 与 macOS 共用）：候选只走阿里云 OSS，逐个试；
/// 一个候选下不下来或校验不过就换下一个，全部失败才报错（错误带最后那个候选的原因）。
fn download_verified(
    tag: &str,
    zip_url: &str,
    zip: &Path,
    on_progress: &mut dyn FnMut(&'static str, i64, i64),
) -> Result<(), String> {
    // manifest 在这里只用来拿 mirrors 与 sha256；拿不到就全靠各源的 `.sha256`（老规矩）。
    let manifest = fetch_manifest().ok();
    let mirrors: &[String] = match manifest.as_ref().filter(|m| m.tag == tag) {
        Some(m) => &m.mirrors,
        None => &[],
    };
    let candidates = update_candidates(variant(), tag, zip_url, mirrors);
    let agent = download_agent();

    let mut verified = false;
    let mut last_err = String::new();
    for url in &candidates {
        // 换源清掉残片：不同源的字节不拼在一起（哪怕校验最后会兜住）
        let _ = std::fs::remove_file(zip);
        on_progress("download", 0, -1);
        if let Err(e) =
            download_from_source(&agent, url, zip, |d, t| on_progress("download", d, t))
        {
            last_err = format!("{url}：{e}");
            continue;
        }
        // 校验：manifest / .sha256 拿不到就拒绝（fail-closed）
        let expected = match expected_sha256(url, manifest.as_ref(), tag) {
            Ok(s) => s,
            Err(e) => {
                last_err = format!("{url}：{e}");
                continue;
            }
        };
        let actual = sha256_of(zip)?;
        if expected != actual {
            last_err = format!(
                "{url}：安装包校验值不一致（期望 {}…，实得 {}…）",
                &expected[..16],
                &actual[..16]
            );
            continue;
        }
        verified = true;
        break;
    }
    if !verified {
        return Err(format!("安装包下载失败（仅阿里云 OSS 源）：{last_err}"));
    }
    Ok(())
}

/// 下载 + 校验 + 解包 + 写换包脚本并退出应用。
///
/// 换包必须离开本进程做：正在运行的 `.app` / `nemo.exe` 都不能自己替换自己。
///   · macOS：与 Swift 版 `swapScript` 同构（codesign / ditto / `/bin/sh` 换包脚本：
///     等父进程退出 → 备份旧包 → 换入 → 重启 → 失败回滚）；
///   · Windows：`install_windows`（下载 zip → 校验 → `tar.exe` 解包 →
///     写 `cmd.exe` 换包脚本，等本进程退出后 robocopy 覆盖安装目录并重启）。
pub fn install(
    info: &serde_json::Value,
    on_progress: impl FnMut(&'static str, i64, i64),
) -> Result<(), String> {
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = (info, on_progress);
        Err("当前平台不支持应用内更新（请手动下载新版安装包）".into())
    }
    #[cfg(windows)]
    {
        let mut on_progress = on_progress;
        let tag_raw = info.get("tag").and_then(|v| v.as_str()).ok_or("缺少 tag")?;
        let zip_url = info.get("zipURL").and_then(|v| v.as_str()).ok_or("缺少 zipURL")?;
        let tag = normalize_tag(tag_raw);
        install_windows(&tag, zip_url, &mut on_progress)
    }
    #[cfg(target_os = "macos")]
    {
        let mut on_progress = on_progress;
        let tag_raw = info.get("tag").and_then(|v| v.as_str()).ok_or("缺少 tag")?;
        let zip_url = info.get("zipURL").and_then(|v| v.as_str()).ok_or("缺少 zipURL")?;
        let tag = normalize_tag(tag_raw);
        install_macos(&tag, zip_url, &mut on_progress)
    }
}

/// Windows 自更新：从阿里云 OSS 下载 `nemo-{full|lite}-x64.zip` → 校验 → `tar.exe` 解包 →
/// 写一个替换脚本（等本进程退出后 robocopy 覆盖安装目录、删临时目录、重启）。
///
/// 为什么换包必须离开本进程：正在运行的 exe / mpv-2.dll 被系统锁着不能覆盖，
/// 只能由一个外部 `cmd.exe` 在进程退出后动手（与 macOS 的 swap.sh 同一个思路）。
/// 包内布局与 `scripts/package-windows.ps1` 打出的 `dist\nemo-full-x64.zip` 一致：
/// 根目录下 `nemo.exe`、`mpv-2.dll`、`LICENSE-GPL-2.0.txt`、`web/`（以及运行库 DLL）。
#[cfg(windows)]
fn install_windows(
    tag: &str,
    zip_url: &str,
    on_progress: &mut dyn FnMut(&'static str, i64, i64),
) -> Result<(), String> {
    use std::os::windows::process::CommandExt;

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
    if let Err(e) = download_verified(tag, zip_url, &zip, on_progress) {
        let _ = std::fs::remove_dir_all(&tmp);
        return Err(e);
    }

    on_progress("unzip", 0, -1);
    // 解包：系统自带的 bsdtar（System32\tar.exe）能解 zip，不依赖外部工具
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

/// macOS 自更新：OSS 下载 + 校验 → ditto 解包 → codesign 校验 → 换包脚本。
#[cfg(target_os = "macos")]
fn install_macos(
    tag: &str,
    zip_url: &str,
    on_progress: &mut dyn FnMut(&'static str, i64, i64),
) -> Result<(), String> {
    let tmp = std::env::temp_dir().join(format!("nemo-update-{tag}"));
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
    let zip = tmp.join("app.zip");

    on_progress("download", 0, -1);
    if let Err(e) = download_verified(tag, zip_url, &zip, on_progress) {
        let _ = std::fs::remove_dir_all(&tmp);
        return Err(e);
    }

    on_progress("unzip", 0, -1);
    // 解包：macOS 用 ditto（保住符号链接与权限位），其它平台退到 unzip
    let status = std::process::Command::new("ditto").args(["-x", "-k"]).arg(&zip).arg(&tmp).status();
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

    /// manifest 解析：好的认、残的拒。**半个 manifest 必须当成不存在**——
    /// 否则「sha 为空」会被当成「没填校验值」继续装，把 fail-closed 拆了。
    #[test]
    fn manifest_parse_is_strict() {
        let sha = "a".repeat(64);
        let oss_base = OSS_BASE;
        let good = format!(
            r#"{{
              "tag": "v2.2.0", "version": "2.2.0", "sha256": "{sha}", "size": 123,
              "url": "{oss_base}/releases/v2.2.0/nemo-full-x64.zip",
              "mirrors": ["https://github.com/XiaoluD/Nemo/releases/download/v2.2.0/nemo-full-x64.zip", "{oss_base}/releases/v2.2.0/nemo-full-arm64.zip", "http://insecure.example/x.zip"]
            }}"#
        );
        let m = parse_manifest(&good).expect("合法 manifest 必须能解析");
        assert_eq!(m.tag, "v2.2.0");
        assert_eq!(m.sha256, sha);
        assert!(m.url.contains("/releases/v2.2.0/nemo-full-x64.zip"));
        // mirrors 只留阿里云 OSS 域名下的地址（GitHub / http 一律丢掉）
        assert_eq!(
            m.mirrors,
            vec![format!("{oss_base}/releases/v2.2.0/nemo-full-arm64.zip")],
            "非 OSS 的 mirror 必须被丢掉：{:?}",
            m.mirrors
        );

        // tag 没写 v 前缀 → 统一补上
        let no_v = good.replace("\"tag\": \"v2.2.0\"", "\"tag\": \"2.2.0\"");
        assert_eq!(parse_manifest(&no_v).unwrap().tag, "v2.2.0");

        // 以下全都不合格 → None（调用方判定「检查失败」，不回退任何非 OSS 源）
        let good_oss_url = format!("{oss_base}/releases/v2.2.0/nemo-full-x64.zip");
        for (why, bad) in [
            ("不是 JSON", "not json".to_string()),
            ("缺 tag", good.replace("\"tag\": \"v2.2.0\",", "")),
            ("sha 截短", good.replace(&sha, &sha[..32])),
            ("sha 非 hex", good.replace(&sha, &"g".repeat(64))),
            ("url 非 https", good.replace("https://xiaochouyu", "http://xiaochouyu")),
            (
                "url 是 GitHub",
                good.replace(&good_oss_url, "https://github.com/XiaoluD/Nemo/releases/download/v2.2.0/nemo-full-x64.zip"),
            ),
            (
                "url 是 OSS 前缀伪装域",
                good.replace(&good_oss_url, &format!("{oss_base}.evil.example/releases/v2.2.0/nemo-full-x64.zip")),
            ),
            ("缺 url", good.replace(&format!("\"url\": \"{good_oss_url}\","), "")),
        ] {
            assert!(parse_manifest(&bad).is_none(), "{why} 的 manifest 不该被接受");
        }
    }

    /// 候选源只保留阿里云 OSS：前端缓存的 GitHub 地址、manifest 里的第三方 mirror 全部丢弃，
    /// 重复地址只留一个。
    #[test]
    fn update_candidates_only_keep_oss_sources() {
        let oss = oss_zip_url("full", "v2.2.0");
        let oss_lite = oss_zip_url("lite", "v2.2.0");
        let gh = "https://github.com/XiaoluD/Nemo/releases/download/v2.2.0/nemo-full-x64.zip".to_string();
        assert!(is_oss_asset_url(&oss), "{oss}");

        // 正常情况：候选就是 OSS 自身，不重复
        assert_eq!(update_candidates("full", "v2.2.0", &oss, &[]), vec![oss.clone()]);
        // 前端还传着旧 GitHub 地址：不收，只剩 OSS
        assert_eq!(update_candidates("full", "v2.2.0", &gh, &[gh.clone()]), vec![oss.clone()]);
        // OSS 域名下的其它路径（比如另一变体）收，但去重；GH / 伪装的 mirror 不收
        let mirrors = vec![
            "https://m.example/x.zip".to_string(),
            gh.clone(),
            oss_lite.clone(),
            format!("{OSS_BASE}.evil.example/x.zip"),
        ];
        assert_eq!(
            update_candidates("full", "v2.2.0", &oss, &mirrors),
            vec![oss.clone(), oss_lite.clone()]
        );
        // 无论传什么进去，候选里都不许出现非 OSS 地址
        for u in update_candidates("full", "v2.2.0", &gh, &mirrors) {
            assert!(is_oss_asset_url(&u), "混进了非 OSS 源：{u}");
        }
    }

    /// Windows 的资产名固定是 x64、manifest 固定是 latest-win.json（不是 mac 的 arm64 / latest.json）。
    #[cfg(windows)]
    #[test]
    fn windows_asset_and_manifest_are_platform_specific() {
        assert!(oss_zip_url("full", "v2.1.4").ends_with("/releases/v2.1.4/nemo-full-x64.zip"));
        assert!(manifest_url().ends_with("/latest-win.json"));
        assert!(is_oss_asset_url(&manifest_url()));
    }

    /// manifest 的 tag 对得上就直接用它的 sha256（不再多打一次 `.sha256` 请求）；
    /// tag 对不上才走下载——这里只验证前者（纯函数，不碰网）。
    #[test]
    fn expected_sha_uses_manifest_when_tag_matches() {
        let sha = "b".repeat(64);
        let m = Manifest {
            tag: "v2.2.0".into(),
            sha256: sha.clone(),
            url: format!("{OSS_BASE}/releases/v2.2.0/nemo-full-x64.zip"),
            mirrors: vec![],
        };
        let got = expected_sha256(&m.url, Some(&m), "v2.2.0").unwrap();
        assert_eq!(got, sha);
    }

    /// 哈希计算的路径污染回归：路径里带一堆 hex 字符（abcdef0123456789）不能影响结果。
    /// 旧实现把 `shasum -a 256 <path>` 整行过滤 hex 后取末 64 位，路径里的 hex 字符
    /// 会把哈希“挤”错位（v2.1.4 本机实测即是如此）。
    #[test]
    fn sha256_ignores_hex_chars_in_path() {
        let dir = std::env::temp_dir().join("nemo-sha-path-abcdef0123456789");
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("app.zip");
        std::fs::write(&p, b"abc").unwrap();
        let got = sha256_of(&p).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(
            got,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            "路径里的 hex 字符混进了哈希结果"
        );
    }

    /// Range 续传的总长解析：正常的取得到，通配 / 垃圾返回 None。
    #[test]
    fn content_range_total_parses() {
        assert_eq!(content_range_total("bytes 100-999/1000"), Some(1000));
        assert_eq!(content_range_total("bytes 0-0/40936062"), Some(40936062));
        assert_eq!(content_range_total("bytes 0-99/*"), None);
        assert_eq!(content_range_total("garbage"), None);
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
