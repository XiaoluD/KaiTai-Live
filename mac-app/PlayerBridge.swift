// 外部播放器适配层（从 main.swift 拆出，2026-12-07）
// 只依赖 AppKit；通过 bundle id / URL scheme 找已安装的播放器。
import AppKit

// MARK: - 外部播放器适配层
//
// app 内的 WKWebView 只能播 HLS / MP4；FLV、RTMP、组播这些必须交给原生播放器。
// 不绑死某一个：按 IINA → VLC → mpv 的顺序找第一个装了的，都没有就如实告诉前端。
// 迁移到新机器时，装其中任意一个即可，不用改代码。

struct ExternalPlayer {
    let name: String
    let bundleID: String
    /// IINA 支持 iina://weblink?url= 这种 scheme，比传命令行参数可靠
    let urlScheme: String?
}

enum PlayerBridge {
    static let candidates: [ExternalPlayer] = [
        ExternalPlayer(name: "IINA", bundleID: "com.colliderli.iina", urlScheme: "iina"),
        ExternalPlayer(name: "VLC", bundleID: "org.videolan.vlc", urlScheme: nil),
        ExternalPlayer(name: "mpv", bundleID: "io.mpv", urlScheme: nil),
    ]

    static func installed() -> [ExternalPlayer] {
        candidates.filter {
            NSWorkspace.shared.urlForApplication(withBundleIdentifier: $0.bundleID) != nil
        }
    }

    /// 返回实际使用的播放器名；找不到可用的返回 nil
    @discardableResult
    static func open(_ raw: String) -> String? {
        // 只校验能不能构成 URL，不做绑定：下面各分支都用原始字符串，绑定出来的 url 用不上
        guard !raw.isEmpty, URL(string: raw) != nil else { return nil }

        for p in installed() {
            if let scheme = p.urlScheme,
               let enc = raw.addingPercentEncoding(withAllowedCharacters: .alphanumerics),
               let deep = URL(string: "\(scheme)://weblink?url=\(enc)") {
                NSWorkspace.shared.open(deep)
                return p.name
            }
            if let appURL = NSWorkspace.shared.urlForApplication(withBundleIdentifier: p.bundleID) {
                let cfg = NSWorkspace.OpenConfiguration()
                cfg.arguments = [raw]
                NSWorkspace.shared.openApplication(at: appURL, configuration: cfg) { _, err in
                    if let err { NSLog("[IPTV] 启动播放器失败: %@", err.localizedDescription) }
                }
                return p.name
            }
        }
        return nil
    }
}
