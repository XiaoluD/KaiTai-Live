// 本地静态文件服务 + 进程内中继（从 main.swift 拆出，2026-12-07）
// 只依赖 Network/Foundation；/watchframe.jpg 是唯一与业务相关的路由。
import Foundation
import Network

// MARK: - 极简静态文件服务（只绑 127.0.0.1，进程退出即消失）

final class StaticServer {
    private let queue = DispatchQueue(label: "iptv.static.server")
    private var listener: NWListener?
    private let root: URL
    /// 覆盖目录：/playlists/ 下的文件优先从这里读。
    /// app 打包后 Resources 是只读的，更新下来的列表只能写到用户目录，
    /// 用覆盖层就不用把整个站点复制出去。
    private let overlay: URL?
    private(set) var port: UInt16 = 0

    init(root: URL, overlay: URL? = nil) {
        self.root = root
        self.overlay = overlay
    }

    func start() throws -> UInt16 {
        // 固定端口优先：WebView 的 origin 是 http://127.0.0.1:<port>，端口一变 origin 就变，
        // localStorage 里的设置（主题、画质档、密度、只看收藏…）会整片失效 ——
        // 表现为「改过的设置重启就回默认」。这个是实测踩到的（2026-11-30）。
        // 端口被别的程序占用时退回随机端口：功能照常，只是设置重新开始记。
        if let p = try? listen(fixedPort: StaticServer.preferredPort) { return p }
        NSLog("[IPTV] 固定端口 \(StaticServer.preferredPort) 不可用，退回随机端口")
        return try listen(fixedPort: nil)
    }

    /// 39107 是随手挑的高位端口，避开常用服务
    private static let preferredPort: UInt16 = 39107

    private func listen(fixedPort: UInt16?) throws -> UInt16 {
        let params = NWParameters.tcp
        params.allowLocalEndpointReuse = true
        let endpointPort: NWEndpoint.Port = fixedPort.flatMap { NWEndpoint.Port(rawValue: $0) } ?? .any
        params.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: endpointPort)

        let listener = try NWListener(using: params)
        let ready = DispatchSemaphore(value: 0)
        var bound: UInt16 = 0

        listener.stateUpdateHandler = { state in
            switch state {
            case .ready:
                if let p = listener.port { bound = p.rawValue }
                ready.signal()
            case .failed, .cancelled:
                ready.signal()
            default:
                break
            }
        }
        listener.newConnectionHandler = { [weak self] conn in
            self?.handle(conn)
        }
        listener.start(queue: queue)
        _ = ready.wait(timeout: .now() + 3)

        guard bound > 0 else {
            listener.cancel()
            throw NSError(domain: "iptv", code: 1,
                          userInfo: [NSLocalizedDescriptionKey: "无法监听 127.0.0.1"])
        }
        self.listener = listener
        self.port = bound
        return bound
    }

    func stop() {
        listener?.cancel()
        listener = nil
        port = 0
    }

    private func handle(_ conn: NWConnection) {
        conn.start(queue: queue)
        conn.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, _, _ in
            guard let self else { conn.cancel(); return }
            guard let data, let text = String(data: data, encoding: .utf8) else {
                conn.cancel(); return
            }

            // 解析请求行 "GET /path HTTP/1.1"：只取路径、去掉 query。
            // 目录穿越（..）一律退回首页 —— 这个服务只绑 127.0.0.1，但仍不该能读到站点外的文件。
            // 注意顺序：先解码 %2e%2e 再判断，否则 "../" 编码后能绕过检查。
            let requestLine = text.split(separator: "\r\n").first.map(String.init) ?? ""
            var path = requestLine.split(separator: " ").dropFirst().first.map(String.init) ?? "/"

            // EPG 中继代理：/epgrelay?u=<encoded url> —— http EPG 源（如老张
            // epg.51zmt.top，无 CORS 头）在 WebView 里 fetch 会被拦，App 进程内
            // URLSession 没有这个限制，代拉回写并补 CORS 头。
            if path.hasPrefix("/epgrelay?u=") {
                let enc = String(path.dropFirst("/epgrelay?u=".count))
                if let target = URL(string: enc.removingPercentEncoding ?? enc), let host = target.host {
                    // 通用规则：只放行公网地址。私网/回环一律拒绝——本服务绑
                    // 127.0.0.1，不能被网页当跳板探测内网（SSRF）。用户自定义源
                    // 清单头的 EPG host 不可预知，硬编码白名单会漏（2026-12-02
                    // WUSI321 的 http 裸 IP 就漏了，导致全没节目单），改黑名单私网。
                    let privatePattern = "^(localhost|127\\.|10\\.|192\\.168\\.|169\\.254\\.|0\\.0\\.0\\.0|\\[?::1\\]?|172\\.(1[6-9]|2[0-9]|3[01])\\.|[fF][cCdD])"
                    let isPrivate = host.range(of: privatePattern, options: .regularExpression) != nil
                    if !isPrivate {
                        Task {
                            do {
                                var req = URLRequest(url: target)
                                req.timeoutInterval = 60
                                let (data, _) = try await URLSession.shared.data(for: req)
                                Self.respond(conn, response: YspRelay.Response(
                                    status: 200,
                                    headers: ["Content-Type": "text/xml; charset=utf-8",
                                              "Cache-Control": "no-store",
                                              "Access-Control-Allow-Origin": "*"],
                                    body: data))
                            } catch {
                                Self.respond(conn, response: YspRelay.Response(
                                    status: 502,
                                    headers: ["Content-Type": "text/plain"],
                                    body: Data("epg relay error".utf8)))
                            }
                        }
                        return
                    }
                }
            }

            // 一起看·共享画面：/watchframe.jpg?seq=<前端上一帧序号>
            // 没有新帧时挂住最多 2 秒再答 204，前端收到就立刻再拉——比定时轮询
            // 省流量，且切台/停播时不会一直传同一张旧 JPEG。
            if path.hasPrefix("/watchframe.jpg") {
                let q = path.split(separator: "?", maxSplits: 1).dropFirst().first.map(String.init) ?? ""
                let lastSeq = UInt64(q.split(separator: "=").dropFirst().first ?? "0") ?? 0
                let deadline = Date().addingTimeInterval(2)
                var shot = WatchFrameBus.shared.snapshot()
                while shot == nil || shot!.1 == lastSeq, Date() < deadline {
                    Thread.sleep(forTimeInterval: 0.05)
                    shot = WatchFrameBus.shared.snapshot()
                }
                if let (data, seq) = shot, seq != lastSeq {
                    Self.respond(conn, response: YspRelay.Response(
                        status: 200,
                        headers: ["Content-Type": "image/jpeg",
                                  "X-Frame-Seq": String(seq),
                                  "Cache-Control": "no-store",
                                  "Access-Control-Allow-Origin": "*"],
                        body: data))
                } else {
                    Self.respond(conn, response: YspRelay.Response(
                        status: 204,
                        headers: ["Cache-Control": "no-store"],
                        body: Data()))
                }
                return
            }

            if let q = path.firstIndex(of: "?") { path = String(path[path.startIndex..<q]) }
            if path == "/" { path = "/index.html" }
            path = path.removingPercentEncoding ?? path
            if path.contains("..") { path = "/index.html" }

            // 央视频中继：/ysp/<频道>.m3u8 与 /seg/<频道>/<sid>.ts 由进程内中继直接答，
            // 不落文件。它要发上游请求，所以响应在回调里回写；返回 true 表示这条路已经
            // 被接管，不能再往下走静态文件分支（否则会去磁盘找一个不存在的文件）。
            if YspRelay.shared.handle(path: path, completion: { response in
                Self.respond(conn, response: response)
            }) {
                return
            }

            let rel = String(path.dropFirst())
            var fileURL = self.root.appendingPathComponent(rel)
            // 更新下来的列表放用户目录，优先命中
            if rel.hasPrefix("playlists/"), let overlay = self.overlay {
                let candidate = overlay.appendingPathComponent(rel)
                if FileManager.default.fileExists(atPath: candidate.path) {
                    fileURL = candidate
                }
            }
            let exists = FileManager.default.fileExists(atPath: fileURL.path)

            let status = exists ? "200 OK" : "404 Not Found"
            let body = exists ? ((try? Data(contentsOf: fileURL)) ?? Data()) : Data("not found".utf8)

            let header = [
                "HTTP/1.1 \(status)",
                "Content-Type: \(Self.mimeType(fileURL.pathExtension))",
                "Content-Length: \(body.count)",
                "Cache-Control: no-store",
                "Access-Control-Allow-Origin: *",
                "Connection: close",
                "", ""
            ].joined(separator: "\r\n")

            var out = Data(header.utf8)
            out.append(body)

            conn.send(content: out, completion: .contentProcessed { _ in conn.cancel() })
        }
    }

    /// 统一回写：静态文件与中继共用同一套响应头
    private static func respond(_ conn: NWConnection, response: YspRelay.Response) {
        var lines = [
            "HTTP/1.1 \(response.status) \(response.status == 200 ? "OK" : "Error")",
            "Content-Length: \(response.body.count)",
            "Cache-Control: no-store",
            "Access-Control-Allow-Origin: *",
            "Connection: close",
        ]
        for (key, value) in response.headers {
            lines.append("\(key): \(value)")
        }
        lines.append("")
        lines.append("")

        var out = Data(lines.joined(separator: "\r\n").utf8)
        out.append(response.body)
        conn.send(content: out, completion: .contentProcessed { _ in conn.cancel() })
    }

    private static func mimeType(_ ext: String) -> String {
        switch ext.lowercased() {
        case "html", "htm": return "text/html; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "js", "mjs": return "application/javascript; charset=utf-8"
        case "json": return "application/json; charset=utf-8"
        case "m3u", "m3u8": return "application/vnd.apple.mpegurl"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "svg": return "image/svg+xml"
        case "ico": return "image/x-icon"
        default: return "application/octet-stream"
        }
    }
}