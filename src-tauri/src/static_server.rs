//! 本地静态站点服务（只绑 127.0.0.1，进程退出即消失）。
//!
//! 为什么 Tauri 版还要留一个 HTTP 服务，而不是直接用 `tauri://localhost` 的资源协议：
//!
//! 1. **origin 稳定**是设置能不能存住的前提。设置全在 localStorage，origin 一变
//!    整片回默认（Swift 版 2026-11-30 踩过）。资源协议在 macOS/Windows 上的 scheme
//!    与 host 不一致，等于每换一个平台就换一个 origin。
//! 2. 央视频中继（`/ysp` `/seg`）与 EPG 代理（`/epgrelay`）本来就要一个能改
//!    `Access-Control-Allow-Origin` 的 HTTP 端点，资源协议给不了。
//! 3. 网页层一行都不用改 —— 38 个 js 文件里的相对路径全部照旧。
//!
//! 代价是必须守好两件事：只绑 loopback、路径不许跳出根目录（`paths::safe_join`）。

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

/// 固定端口优先。理由见模块注释第 1 条：端口变 = origin 变 = 设置丢。
pub const PREFERRED_PORT: u16 = 39107;

pub struct StaticServer {
    pub port: u16,
    /// 实际绑定的回环地址（正常是 `127.0.0.1`；被本机软件干扰时见 `open_listener`）。
    pub host: String,
}

struct Ctx {
    root: PathBuf,
    overlay: PathBuf,
    /// 仅用于「探针回传」写 tick.log（`/__probe?m=…`），不参与静态文件服务。
    app: tauri::AppHandle,
}

/// 起服务。返回实际端口（固定端口被占时退回随机端口，功能照常，只是设置重新开始记）。
pub fn start(root: PathBuf, overlay: PathBuf, app: tauri::AppHandle) -> std::io::Result<StaticServer> {
    let ctx = Arc::new(Ctx { root, overlay, app });

    let (listener, host) = open_listener()?;
    let port = listener.local_addr()?.port();
    log(&format!("静态服务 {host}:{port} root={:?}", ctx.root));

    std::thread::Builder::new()
        .name("nemo.http".into())
        .spawn(move || {
            for conn in listener.incoming() {
                match conn {
                    Ok(c) => {
                        let ctx = Arc::clone(&ctx);
                        std::thread::spawn(move || {
                            if let Err(e) = handle(c, &ctx) {
                                log(&format!("连接处理失败: {e}"));
                            }
                        });
                    }
                    Err(e) => log(&format!("accept 失败: {e}")),
                }
            }
        })?;

    Ok(StaticServer { port, host })
}

/// 选择回环监听地址。
///
/// 非 Windows 与原先完全一致（127.0.0.1 固定端口）。Windows 多一步「回环 HTTP 自检」，
/// 因为 2026-12-17 在真机上踩到：
///
/// 这台 Windows 装了 AdGuard（WFP 过滤驱动在跑），发往 `127.0.0.1` 的 HTTP 连接会被它
/// 随机接管 —— 请求能到我们的服务、服务端 write 也全部成功（日志无任何错误），但约
/// 两成连接的回程被重置（裸 socket 实测 80 次里 18 次 ConnectionResetError，
/// 换 `127.0.0.2`（或 `[::1]`）同样 80 次 0 失败；`[::1]` 不列入候选是因为能力白名单的 URL 模式不接受 IPv6 字面量；与端口、与我们的进程都无关）。
/// 在浏览器里症状就是 `fetch()` 随机 `Failed to fetch`、若干 script 标签加载失败：
/// 60 个脚本里随便挂一两个（比如 20-pwa-boot.js、b-drawers.js），页面就停在启动遮罩上，
/// 看起来是「白屏」，很容易误判成前端或 IPC 的问题。
///
/// 所以 Windows 上按 `127.0.0.1 → 127.0.0.2` 依次试：绑上之后对自己的端口连续发
/// 24 次真实 HTTP 请求，全须收到 `nemo-ok` 才算通过（24 次全过时，两成失效率的假通过
/// 概率只有 0.78^24 ≈ 0.3%）。正常机器第一次就过，origin 仍是 `127.0.0.1:39107`；
/// 只有本机回环被干扰时才换地址，页面、能力白名单、mpv 拿到的中继地址都跟着用新地址。
#[cfg(windows)]
const LOOPBACK_CANDIDATES: &[&str] = &["127.0.0.1", "127.0.0.2"];

#[cfg(windows)]
const SELFCHECK_ROUNDS: u32 = 24;

fn open_listener() -> std::io::Result<(TcpListener, String)> {
    #[cfg(not(windows))]
    {
        match TcpListener::bind(("127.0.0.1", PREFERRED_PORT)) {
            Ok(l) => Ok((l, "127.0.0.1".to_string())),
            Err(e) => {
                log(&format!("固定端口 {PREFERRED_PORT} 不可用（{e}），退回随机端口"));
                Ok((TcpListener::bind(("127.0.0.1", 0))?, "127.0.0.1".to_string()))
            }
        }
    }
    #[cfg(windows)]
    {
        for &h in LOOPBACK_CANDIDATES {
            let l = match TcpListener::bind((h, PREFERRED_PORT)) {
                Ok(l) => l,
                Err(e) => {
                    log(&format!("{h}:{PREFERRED_PORT} 绑定失败（{e}），试下一个回环地址"));
                    continue;
                }
            };
            let port = match l.local_addr() {
                Ok(a) => a.port(),
                Err(_) => continue,
            };
            if loopback_ok(&l, h, port, SELFCHECK_ROUNDS) {
                if h != "127.0.0.1" {
                    log(&format!(
                        "127.0.0.1 的回环 HTTP 被本机软件随机重置（自检 {SELFCHECK_ROUNDS} 次有失败），改用 {h}:{port}"
                    ));
                }
                return Ok((l, h.to_string()));
            }
            log(&format!("{h}:{port} 回环自检不过（响应被重置/改写），换下一个地址"));
        }
        log("回环地址全部自检不过，退回 127.0.0.1 随机端口");
        Ok((TcpListener::bind(("127.0.0.1", 0))?, "127.0.0.1".to_string()))
    }
}

/// 对自己刚绑定的 `host:port` 连续发 `rounds` 次 `GET /__selfcheck`，每次都要亲脚收到
/// `nemo-ok`。用非阻塞 accept + 轮询，自检期间不启 accept 线程，连接不会漏给别处。
#[cfg(windows)]
fn loopback_ok(listener: &TcpListener, host: &str, port: u16, rounds: u32) -> bool {
    use std::sync::mpsc;
    use std::time::Instant;

    let _ = listener.set_nonblocking(true);
    let mut all_ok = true;
    for _ in 0..rounds {
        let (tx, rx) = mpsc::channel::<bool>();
        let h = host.to_string();
        std::thread::spawn(move || {
            let mut good = false;
            if let Ok(mut s) = TcpStream::connect((h.as_str(), port)) {
                let _ = s.set_write_timeout(Some(Duration::from_millis(500)));
                let _ = s.set_read_timeout(Some(Duration::from_millis(600)));
                let req = format!("GET /__selfcheck HTTP/1.1\r\nHost: {h}\r\nConnection: close\r\n\r\n");
                if s.write_all(req.as_bytes()).is_ok() {
                    let mut buf = [0u8; 128];
                    let mut total = 0usize;
                    while total < buf.len() {
                        match s.read(&mut buf[total..]) {
                            Ok(0) => break,
                            Ok(n) => {
                                total += n;
                                if buf[..total].windows(7).any(|w| w == b"nemo-ok") {
                                    good = true;
                                    break;
                                }
                            }
                            Err(_) => break,
                        }
                    }
                }
            }
            let _ = tx.send(good);
        });

        let deadline = Instant::now() + Duration::from_millis(900);
        let mut served = false;
        while Instant::now() < deadline {
            match listener.accept() {
                Ok((mut c, _)) => {
                    let _ = c.set_nonblocking(false);
                    let _ = c.set_read_timeout(Some(Duration::from_millis(300)));
                    let _ = c.set_write_timeout(Some(Duration::from_millis(300)));
                    let mut req = [0u8; 160];
                    let n = c.read(&mut req).unwrap_or(0);
                    if n > 0 && req[..n].starts_with(b"GET /__selfcheck ") {
                        let _ = c.write_all(
                            b"HTTP/1.1 200 OK\r\nContent-Length: 7\r\nConnection: close\r\n\r\nnemo-ok",
                        );
                        let _ = c.flush();
                        served = true;
                        break;
                    }
                    // 被动过的连接会先发它自己的探测请求：忽略，接着等自己的那次
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(3))
                }
                Err(_) => break,
            }
        }
        let client_ok = rx.recv_timeout(Duration::from_millis(700)).unwrap_or(false);
        if !(served && client_ok) {
            all_ok = false;
            break;
        }
    }
    let _ = listener.set_nonblocking(false);
    all_ok
}

fn log(msg: &str) {
    eprintln!("[http] {msg}");
}

/// 逐请求日志开关（`NEMO_HTTP_LOG=1`）。读一次缓存住，别每个请求都去查环境变量。
fn http_log_on() -> bool {
    static ON: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *ON.get_or_init(|| std::env::var_os("NEMO_HTTP_LOG").is_some_and(|v| v != "0"))
}

fn handle(stream: TcpStream, ctx: &Ctx) -> std::io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(10)))?;
    stream.set_write_timeout(Some(Duration::from_secs(30)))?;

    let mut reader = BufReader::new(stream.try_clone()?);
    // 只读到请求头结束：站点没有 POST 体，读多了会卡住。
    let mut head = String::new();
    loop {
        let mut line = String::new();
        let n = reader.read_line(&mut line)?;
        if n == 0 || line == "\r\n" || line == "\n" {
            break;
        }
        head.push_str(&line);
        if head.len() > 16 * 1024 {
            return respond(stream, 431, "text/plain", b"header too large", false);
        }
    }

    let mut parts = head.lines().next().unwrap_or("").split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("/");
    let head_only = method == "HEAD";
    // 请求日志：排查「网页到底有没有加载」时唯一可靠的证据（WebView 里看不到网络面板）。
    // 默认关，`NEMO_HTTP_LOG=1` 打开（每个 js/css/图标都落一行，平时会把 tick.log 淹掉）。
    if http_log_on() {
        crate::bridge::append_line(&ctx.app, &format!("[http] {method} {target}"));
    }

    match method {
        "GET" | "HEAD" => {}
        _ => return respond(stream, 405, "text/plain", b"method not allowed", head_only),
    }

    // ---- 壳诊断信标：/__shell?t=tauri2|none ----
    // 网页自己看不见「我在哪个壳里」，但服务端看得到这次请求。
    // 排查「垫片没跑 / IPC 被 capability 拒」时，这是第一现场。
    // ---- 探针回传：网页把任意一行文本落进 tick.log（/__probe?m=…）----
    // 为什么需要这个口子：`w.eval` 里跑出来的 JS 拿不到页面垫片的 `window.webkit`
    // （执行上下文不同），所以「在真壳里验证一条假设」必须有一条不依赖 JS 桥的回传路径。
    // 走 HTTP 还有个额外好处：它能证明「网页 → 本地服务」这段本来就通，
    // 把「请求没发出去」和「响应被 ATS 拦」区分开。
    if let Some(rest) = target.strip_prefix("/__probe?m=") {
        let msg = percent_decode(rest);
        crate::bridge::append_line(&ctx.app, &format!("[probe] {msg}"));
        return respond(stream, 204, "text/plain", b"", head_only);
    }

    if target.starts_with("/__shell") {
        if http_log_on() {
            crate::bridge::append_line(&ctx.app, &format!("[http] shell-probe {target}"));
        }
        return respond(stream, 204, "text/plain", b"", head_only);
    }

    // ---- EPG 代理：绕 CORS ----
    // 频道表里的 EPG 地址多为 http 且不带 CORS 头，网页直接 fetch 会被拦。
    if let Some(rest) = target.strip_prefix("/epgrelay?u=") {
        let raw = percent_decode(rest);
        match fetch_text(&raw) {
            Ok(body) => return respond_cors(stream, 200, "text/plain; charset=utf-8", body.as_bytes(), head_only),
            Err(e) => {
                log(&format!("epgrelay 失败 {raw}: {e}"));
                return respond_cors(stream, 502, "text/plain; charset=utf-8", e.as_bytes(), head_only);
            }
        }
    }

    // ---- 央视频中继：/ysp（清单）与 /seg（分片）----
    // 形状合法的路径由 `relay::route` 认领，认领不到的落 404（真的没这个路由）。
    // 上一版这里是 501「迁移未完成」，中继接上之后 501 的含义已经消失 —— 继续留着
    // 会让 404 与「还记得那件事但没做」混在一起，反而不好排查。
    if target.starts_with("/ysp") || target.starts_with("/seg") {
        match crate::relay::handle(target) {
            Some(resp) => return respond(stream, resp.status, &resp.content_type, &resp.body, head_only),
            None => {
                return respond(stream, 404, "text/plain; charset=utf-8", b"not found", head_only)
            }
        }
    }

    // ---- 静态文件 ----
    let (path_part, query) = match target.split_once('?') {
        Some((p, q)) => (p, Some(q)),
        None => (target, None),
    };
    let _ = query;
    let rel = percent_decode(path_part);
    let rel = if rel == "/" || rel.is_empty() { "/index.html".to_string() } else { rel };

    // 覆盖层优先：`/playlists/xxx.json` 在用户目录里更新过就用新的。
    let mut file: Option<PathBuf> = None;
    if let Some(rest) = rel.strip_prefix("/playlists/") {
        if let Some(p) = crate::paths::safe_join(&ctx.overlay, rest) {
            if p.is_file() {
                file = Some(p);
            }
        }
    }
    let file = match file.or_else(|| crate::paths::safe_join(&ctx.root, &rel).filter(|p| p.is_file())) {
        Some(f) => f,
        None => return respond(stream, 404, "text/plain; charset=utf-8", b"not found", head_only),
    };

    let mut body = Vec::new();
    std::fs::File::open(&file)?.read_to_end(&mut body)?;
    let mime = mime_of(&file);
    respond(stream, 200, mime, &body, head_only)
}

fn respond(
    mut stream: TcpStream,
    status: u16,
    mime: &str,
    body: &[u8],
    head_only: bool,
) -> std::io::Result<()> {
    write_resp(&mut stream, status, mime, body, head_only, false)
}

fn respond_cors(
    mut stream: TcpStream,
    status: u16,
    mime: &str,
    body: &[u8],
    head_only: bool,
) -> std::io::Result<()> {
    write_resp(&mut stream, status, mime, body, head_only, true)
}

fn write_resp(
    stream: &mut TcpStream,
    status: u16,
    mime: &str,
    body: &[u8],
    head_only: bool,
    cors: bool,
) -> std::io::Result<()> {
    let reason = match status {
        200 => "OK",
        404 => "Not Found",
        405 => "Method Not Allowed",
        431 => "Request Header Fields Too Large",
        501 => "Not Implemented",
        502 => "Bad Gateway",
        _ => "OK",
    };
    let mut head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {mime}\r\nContent-Length: {}\r\n\
         Cache-Control: no-store\r\nConnection: close\r\n",
        body.len()
    );
    if cors {
        head.push_str("Access-Control-Allow-Origin: *\r\n");
    }
    head.push_str("\r\n");
    // 响应头 + 响应体合并成**一次** write 发出去。真机定位到的坑（2026-12-17）：
    // 本机回环上若先 write(头) 再隔一点时间 write(体)，超过 64KB 的响应会卡死在
    // 65535 字节（裸 socket 复现：gap=0 正常、gap≥1ms 卡住）。页面的大包
    // （vue 115KB / b-theme.css 206KB / livekit 401KB）因此「请求到了、响应回不去」，
    // 解析器停在第一个大 script 上，现象就是启动遮罩一直不摘的「白屏」。
    // 合并成单次 write 后实测 450KB 在 0.01s 内完整送达。
    let mut out = Vec::with_capacity(head.len() + if head_only { 0 } else { body.len() });
    out.extend_from_slice(head.as_bytes());
    if !head_only {
        out.extend_from_slice(body);
    }
    match stream.write_all(&out) {
        Ok(()) => {}
        Err(e) => {
            log(&format!("写响应失败（{} 字节）: {e}", out.len()));
            return Err(e);
        }
    }
    stream.flush()
}

fn fetch_text(url: &str) -> Result<String, String> {
    let resp = ureq::get(url)
        .timeout(Duration::from_secs(20))
        .call()
        .map_err(|e| e.to_string())?;
    resp.into_string().map_err(|e| e.to_string())
}

fn mime_of(p: &std::path::Path) -> &'static str {
    match p.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase().as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "webmanifest" => "application/json; charset=utf-8",
        "m3u" | "m3u8" => "application/vnd.apple.mpegurl",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "wasm" => "application/wasm",
        "mp4" => "video/mp4",
        "txt" | "log" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

/// 只解码 %XX 与 `+`。站点路径里不会出现需要多字节处理的场景，
/// 但中文文件名（台标、配置导出）会出现，所以按字节解出来再交给 UTF-8。
pub fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'%' if i + 2 < bytes.len() => {
                let hi = (bytes[i + 1] as char).to_digit(16);
                let lo = (bytes[i + 2] as char).to_digit(16);
                if let (Some(h), Some(l)) = (hi, lo) {
                    out.push((h * 16 + l) as u8);
                    i += 3;
                    continue;
                }
                out.push(bytes[i]);
                i += 1;
            }
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decode_cn() {
        assert_eq!(percent_decode("/a/%E5%8F%B0%E6%A0%87.png"), "/a/台标.png");
        assert_eq!(percent_decode("/a+b"), "/a b");
        // 截断的百分号不能 panic，也不能吞字符
        assert_eq!(percent_decode("/a%2"), "/a%2");
        assert_eq!(percent_decode("/100%"), "/100%");
    }

    #[test]
    fn mime() {
        assert_eq!(mime_of(std::path::Path::new("a.m3u8")), "application/vnd.apple.mpegurl");
        assert_eq!(mime_of(std::path::Path::new("a.JS")), "text/javascript; charset=utf-8");
    }
}
