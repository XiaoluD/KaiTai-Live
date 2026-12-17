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
//!
//! **2026-12-17 起双源（国内主源 = 阿里云 OSS，GitHub 永远兜底）**：
//!   - 查版本：先 GET `{OSS_BASE}/latest.json`（几百字节，国内毫秒级）；拿不到 / 解析
//!     不了才落回上面第 1 条那两个 GitHub 链路（原逻辑一行未动）。manifest 一旦能解析
//!     **就信它**——包括「它说已是最新」→ 直接返回，不再去问慢吞吞的 GitHub。
//!     代价：发版必须把 `latest.json` 一起更新（`tools/release/upload-oss.py`，CI 里
//!     缺密钥/失败会直接标红，不允许「Release 发了但 manifest 没动」）。
//!   - 下载：按 `[OSS, 其它, GitHub]` 候选顺序重试，单源内失败从断点续传（Range）；
//!     校验失败也换下一个源重下。sha256 优先取 manifest 里的，取不到才按老规矩拉
//!     `{zip}.sha256`；**校验值缺失或格式非法一律拒绝（fail-closed 不变）**。
//!   - 下载不再用 300s 总超时：40.9 MB 平均 <136 KB/s 就在 300 秒整包作废，国内直连
//!     GitHub 常年摸不到这条线。改成「连接 10s + 空闲读 30s」——只杀卡死的连接，慢但
//!     在动的可以一直下完（见 `download_agent`）。

use serde_json::json;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const REPO: &str = "XiaoluD/Nemo";

/// 国内更新主源（阿里云 OSS · 华东2 上海，公共读，默认域名免备案）。
/// 发版时 `release.yml` 调 `tools/release/upload-oss.py` 写入：
///   `releases/{tag}/nemo-full-arm64.zip` + `.sha256`，最后覆盖 `latest.json`。
/// 换桶 / 换地域只改这一行（脚本侧用 `--bucket`/`--endpoint` 或环境变量对齐）。
pub const OSS_BASE: &str = "https://xiaochouyu-nemo.oss-cn-shanghai.aliyuncs.com";

/// 单个源内最多尝试几次（每次都从断点续传，不是从头重下）。
const ATTEMPTS_PER_SOURCE: u32 = 3;

fn manifest_url() -> String {
    format!("{OSS_BASE}/latest.json")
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

/// OSS 上 `latest.json` 的解析结果（只留真被用到的字段；`size`、`version`、`pub_date`
/// 是给人和别的客户端看的，这里不读）。
#[derive(Debug, Clone, PartialEq)]
pub struct Manifest {
    /// 统一带 `v` 前缀（`v2.2.0`）
    pub tag: String,
    pub sha256: String,
    pub url: String,
    /// 备用下载源（只收 https，发版脚本目前填空数组——GitHub 地址是写死在客户端的）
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

/// 解析 `latest.json`，**宁缺毋滥**：缺 tag / sha 不是 64 位 hex / url 不是 https，
/// 一律返回 None —— 调用方据此当「manifest 不存在」落回 GitHub。半个 manifest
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
    if !url.starts_with("https://") {
        return None;
    }
    let mirrors = v
        .get("mirrors")
        .and_then(|m| m.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|x| x.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| s.starts_with("https://"))
                .collect()
        })
        .unwrap_or_default();
    Some(Manifest { tag: normalize_tag(tag_raw), sha256, url, mirrors })
}

/// 拉 OSS 上的 `latest.json`。**8 秒总超时**：主源挂了不能把「检查更新」拖成 30 秒，
/// 超时立刻落回 GitHub。
fn fetch_manifest() -> Result<Manifest, String> {
    let resp = ureq::get(&manifest_url())
        .timeout(Duration::from_secs(8))
        .set("User-Agent", &user_agent())
        .call()
        .map_err(|e| e.to_string())?;
    let text = resp.into_string().map_err(|e| e.to_string())?;
    parse_manifest(&text).ok_or_else(|| "latest.json 内容不完整".to_string())
}

fn github_zip_url(variant: &str, tag: &str) -> String {
    format!("https://github.com/{REPO}/releases/download/{tag}/nemo-{variant}-arm64.zip")
}

fn oss_zip_url(variant: &str, tag: &str) -> String {
    format!("{OSS_BASE}/releases/{tag}/nemo-{variant}-arm64.zip")
}

/// 安装包候选源（去重）：**OSS 永远排第一**（快），传进来的 `primary` 其次，再 manifest
/// 的 mirrors，最后 GitHub 兜底。即使 check 是走 GitHub 兜底查出来的（manifest 不可用），
/// 下载仍先试 OSS —— 那个 tag 在 OSS 上存在就直接高速下完；404 也就浪费不到 1 秒。
fn update_candidates(variant: &str, tag: &str, primary: &str, mirrors: &[String]) -> Vec<String> {
    let mut v: Vec<String> = Vec::new();
    let mut push = |u: String| {
        if !u.is_empty() && !v.contains(&u) {
            v.push(u);
        }
    };
    push(oss_zip_url(variant, tag));
    push(primary.to_string());
    for m in mirrors {
        push(m.clone());
    }
    push(github_zip_url(variant, tag));
    v
}

/// 查最新版本；没有更新返回 Ok(None)。
///
/// 顺序：OSS `latest.json` → GitHub HEAD 302 → api.github.com。
/// manifest 能解析就以它为准（说没更新就直接 None，不再多问 GitHub）。
pub fn check(local_version: &str) -> Result<Option<serde_json::Value>, String> {
    if let Ok(m) = fetch_manifest() {
        if !is_newer(&m.tag, local_version) {
            return Ok(None);
        }
        return Ok(Some(json!({
            "tag": m.tag,
            "zipURL": m.url,
            "version": m.tag.trim_start_matches('v'),
            "sha256": m.sha256,
        })));
    }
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
    let zip_url = github_zip_url(variant(), &tag);
    Ok(Some(json!({ "tag": tag, "zipURL": zip_url, "version": tag.trim_start_matches('v') })))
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

fn sha256_of(path: &Path) -> Result<String, String> {
    // 不引 sha2 crate：直接用系统 shasum（仅 macOS 发版，2026-12-16 删 Windows certutil 分支）。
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

/// 下载/续传用的 agent：**不设总超时**，只有连接 10s + 空闲读 30s（ureq 的 `timeout_read`
/// 落到 socket 读超时：每次 read 必须在这段时间内返回数据）。
///
/// 为什么改掉老的 `.timeout(300s)` 总超时：40.9 MB 要在 300 秒内下完，平均得 ≥136 KB/s，
/// 国内直连 GitHub 经常摸不到这条线，慢一点就是「下到 90% 整包作废重来」。
/// 现在慢但还在动的连接可以一直下完，只有真正卡死（30 秒一个字节都不来）才断开续传。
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
        "发布包缺少校验清单（.sha256），已拒绝安装。请到 Releases 页面手动下载安装包".to_string()
    })?;
    let hex = text.split_whitespace().next().unwrap_or("").trim().to_lowercase();
    if hex.len() != 64 || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("校验清单格式非法（不是 64 位 sha256），已拒绝安装。".into());
    }
    Ok(hex)
}

/// 下载 + 校验 + 解包 + 写换包脚本并退出应用。
///
/// 换包必须离开本进程做：正在运行的 .app 不能自己替换自己。
/// 脚本逻辑与 Swift 版 `swapScript` 同构：等父进程退出 → 备份旧包 → 换入 → 重启 → 失败回滚。
///
/// 下载按 `[OSS, manifest.url, mirrors…, GitHub]` 顺序逐个试：一个源下不下来（或下完校验
/// 不过）就换下一个，全部失败才报错——错误信息里带最后那个源的失败原因。
pub fn install(
    info: &serde_json::Value,
    on_progress: impl FnMut(&'static str, i64, i64),
) -> Result<(), String> {
    let mut on_progress = on_progress;
    let tag_raw = info.get("tag").and_then(|v| v.as_str()).ok_or("缺少 tag")?;
    let zip_url = info.get("zipURL").and_then(|v| v.as_str()).ok_or("缺少 zipURL")?;
    let tag = normalize_tag(tag_raw);

    let tmp = std::env::temp_dir().join(format!("nemo-update-{tag}"));
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
    let zip = tmp.join("app.zip");

    // manifest 在这里只用来拿 mirrors 与 sha256；拿不到就全靠各源的 `.sha256`（老规矩）。
    let manifest = fetch_manifest().ok();
    let mirrors: &[String] = match manifest.as_ref().filter(|m| m.tag == tag) {
        Some(m) => &m.mirrors,
        None => &[],
    };
    let candidates = update_candidates(variant(), &tag, zip_url, mirrors);
    let agent = download_agent();

    let mut verified = false;
    let mut last_err = String::new();
    for url in &candidates {
        // 换源清掉残片：不同源的字节不拼在一起（哪怕校验最后会兜住）
        let _ = std::fs::remove_file(&zip);
        on_progress("download", 0, -1);
        if let Err(e) =
            download_from_source(&agent, url, &zip, |d, t| on_progress("download", d, t))
        {
            last_err = format!("{url}：{e}");
            continue;
        }
        // 校验：manifest / .sha256 拿不到就拒绝（fail-closed）
        let expected = match expected_sha256(url, manifest.as_ref(), &tag) {
            Ok(s) => s,
            Err(e) => {
                last_err = format!("{url}：{e}");
                continue;
            }
        };
        let actual = sha256_of(&zip)?;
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
        return Err(format!("安装包下载失败，所有源都试过：{last_err}"));
    }

    on_progress("unzip", 0, -1);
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
    let dest = match (cur.parent(), new.file_name()) {
        (Some(parent), Some(name)) => parent.join(name),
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
        let good = format!(
            r#"{{
              "tag": "v2.2.0", "version": "2.2.0", "sha256": "{sha}", "size": 123,
              "url": "https://xiaochouyu-nemo.oss-cn-shanghai.aliyuncs.com/releases/v2.2.0/nemo-full-arm64.zip",
              "mirrors": ["https://github.com/XiaoluD/Nemo/releases/download/v2.2.0/nemo-full-arm64.zip", "http://insecure.example/x.zip"]
            }}"#
        );
        let m = parse_manifest(&good).expect("合法 manifest 必须能解析");
        assert_eq!(m.tag, "v2.2.0");
        assert_eq!(m.sha256, sha);
        assert!(m.url.contains("/releases/v2.2.0/nemo-full-arm64.zip"));
        // mirrors 只留 https
        assert_eq!(m.mirrors.len(), 1, "非 https 的 mirror 必须被丢掉：{:?}", m.mirrors);

        // tag 没写 v 前缀 → 统一补上
        let no_v = good.replace("\"tag\": \"v2.2.0\"", "\"tag\": \"2.2.0\"");
        assert_eq!(parse_manifest(&no_v).unwrap().tag, "v2.2.0");

        // 以下全都不合格 → None（调用方落回 GitHub）
        for (why, bad) in [
            ("不是 JSON", "not json".to_string()),
            ("缺 tag", good.replace("\"tag\": \"v2.2.0\",", "")),
            ("sha 截短", good.replace(&sha, &sha[..32])),
            ("sha 非 hex", good.replace(&sha, &"g".repeat(64))),
            ("url 非 https", good.replace("https://xiaochouyu", "http://xiaochouyu")),
            ("缺 url", good.replace("\"url\": \"https://xiaochouyu-nemo.oss-cn-shanghai.aliyuncs.com/releases/v2.2.0/nemo-full-arm64.zip\",", "")),
        ] {
            assert!(parse_manifest(&bad).is_none(), "{why} 的 manifest 不该被接受");
        }
    }

    /// 候选源：OSS 永远第一、GitHub 永远最后、重复地址只留一个。
    #[test]
    fn update_candidates_put_oss_first_and_dedupe() {
        let oss = oss_zip_url("full", "v2.2.0");
        let gh = github_zip_url("full", "v2.2.0");
        assert!(oss.starts_with(OSS_BASE), "{oss}");

        // check 走 manifest 给的是 OSS 地址：候选 = [OSS, GitHub]
        assert_eq!(update_candidates("full", "v2.2.0", &oss, &[]), vec![oss.clone(), gh.clone()]);
        // check 走了 GitHub 兜底：下载仍先试 OSS，再 GitHub
        assert_eq!(update_candidates("full", "v2.2.0", &gh, &[]), vec![oss.clone(), gh.clone()]);
        // mirrors 插在 primary 与 GitHub 兜底之间，且不重复
        let mirrors = vec!["https://m.example/x.zip".to_string(), gh.clone()];
        assert_eq!(
            update_candidates("full", "v2.2.0", &oss, &mirrors),
            vec![oss.clone(), "https://m.example/x.zip".to_string(), gh.clone()]
        );
    }

    /// manifest 的 tag 对得上就直接用它的 sha256（不再多打一次 `.sha256` 请求）；
    /// tag 对不上才走下载——这里只验证前者（纯函数，不碰网）。
    #[test]
    fn expected_sha_uses_manifest_when_tag_matches() {
        let sha = "b".repeat(64);
        let m = Manifest {
            tag: "v2.2.0".into(),
            sha256: sha.clone(),
            url: "https://x/y.zip".into(),
            mirrors: vec![],
        };
        let got = expected_sha256("https://x/y.zip", Some(&m), "v2.2.0").unwrap();
        assert_eq!(got, sha);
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
}
