import Foundation

// MARK: - 央视频「换票中继」
//
// 为什么要中继：央视频的直播清单是「一次性票据 + 短时效分片目录」。播放器拿着清单里的
// 分片地址去拉，票一换目录就变，旧地址直接 403 —— 表现是每隔十几秒掉一次画。
// 光靠重试解决不了（那些片在 CDN 上根本还没写完），必须在中间做三件事：
//
//   ① 把分片地址改写成 /seg/<频道>/<sid>.ts —— 对播放器稳定，换票也不变
//   ② 换票时替播放器预取「最新一片」，取不到就从清单里删掉（别让它去撞 403）
//   ③ 分片取不到时先换 CDN 边（主机名加/去 bk），全灭再补一张票换 CDN 家族
//
// 三条缺一条就会掉画，这是 spike（spike/ysp-relay）逐条实测出来的，不是推测：
//   · 只换票不代理分片 → 旧目录 403
//   · 只重试不剔除     → 3 轮重试反而更差（23.2fps，因为片根本没写完）
//   · 不做补票换家族   → 整家 CDN 抖动时无解（实测同片 A侧403 / A-bk侧200 / 另一家族200）
//
// 预算：官方限每个出口 IP 20 张票/分钟。实测稳定在 9~10 张/分钟，所以票池设 18 张/分钟的
// 硬上限（留 2 张余量）。多频道并发时共用同一个池，不能每频道各算各的。

final class YspRelay {

    static let shared = YspRelay()

    // MARK: 对外响应

    struct Response {
        let status: Int
        let headers: [String: String]
        let body: Data

        static func m3u8(_ text: String) -> Response {
            Response(status: 200,
                     headers: ["Content-Type": "application/vnd.apple.mpegurl"],
                     body: Data(text.utf8))
        }

        static func ts(_ data: Data) -> Response {
            // Content-Length 由统一响应拼装层（main.swift respond）按 body.count 写入，
            // 这里再写一份会产出重复 Content-Length 头——curl 能忍，Node 等严格客户端直接断开（2026-12-02 实锤）
            Response(status: 200,
                     headers: ["Content-Type": "video/mp2t"],
                     body: data)
        }

        static func text(_ status: Int, _ message: String) -> Response {
            Response(status: status,
                     headers: ["Content-Type": "text/plain; charset=utf-8"],
                     body: Data(message.utf8))
        }

        /// 临时转向远程中继（mpv/ffmpeg 会跟随 302）。
        /// 远程清单里的分片是绝对上游地址，播放器直连 CDN 拉分片即可。
        static func redirect(_ location: String) -> Response {
            Response(status: 302,
                     headers: ["Location": location,
                               "Content-Type": "text/plain; charset=utf-8"],
                     body: Data("redirecting".utf8))
        }
    }

    // MARK: 参数（与 spike v4 对齐，别随手调）

    /// 两次换票的最小间隔。官方清单一个窗口 3 片、每片约 5 秒，4.5 秒足够新
    private let minTicketGap: TimeInterval = 4.5
    /// 换票连续失败时，最多拿多久以内的旧清单顶着
    private let staleLimit: TimeInterval = 30
    /// 票池硬上限（官方 20 张/分钟）
    private let ticketBudget = 18
    /// 一个频道最多保留多少个 sid → 真实地址的映射
    private let sidMapLimit = 200

    // MARK: 状态

    private final class Slot {
        let cond = NSCondition()
        var refreshing = false
        var manifest = ""
        var manifestAt = Date.distantPast
        var dir = ""                 // 票根目录，分片就挂在这下面
        var streamID = ""            // 分片文件名前缀，如 2024078203
        var sidMap: [String: (url: String, at: Date)] = [:]
        var sidKeys: [String] = []
        var via = ""                 // 上一份清单是从哪个入口拿到的
        var prefer = ""              // 最近一次分片成功的主机 —— 下一片优先走它
        var prefetchedSid = ""
        var prefetched: Data?
        var lastError = ""
        // 计数，只用于日志
        var tickets = 0, ok = 0, fail = 0, reticket = 0
        var segOk = 0, seg403 = 0, segTries = 0, preHit = 0, preMiss = 0
    }

    private let queue = DispatchQueue(label: "iptv.ysp.relay", qos: .userInitiated,
                                      attributes: .concurrent)
    private let stateLock = NSLock()
    private var slots: [String: Slot] = [:]

    private let budgetLock = NSLock()
    private var ticketTimes: [Date] = []
    private var cdnRequests: [Date] = []

    private let session: URLSession = {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.httpMaximumConnectionsPerHost = 4
        cfg.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        cfg.timeoutIntervalForRequest = 12
        cfg.timeoutIntervalForResource = 20
        // 央视频是大陆限定服务：URLSession 默认跟随系统代理，用户开着 Clash 类全局/规则代理时，
        // 取票和分片流量会从境外节点出去——被上游按地域拒票（iretcode 非 0）、分片 403、
        // 或分到远端边缘拖到超时，表现就是「源明明有效、过会儿自己又好了」的间歇性失败
        // （2026-12-02 实测：订阅白名单里只有 cctv.com 没有 cctv.cn，MATCH 落进香港节点）。
        // 显式关掉 HTTP/HTTPS/SOCKS 代理，中继上游永远直连。
        cfg.connectionProxyDictionary = [
            kCFNetworkProxiesHTTPEnable as String: false,
            kCFNetworkProxiesHTTPSEnable as String: false,
            kCFNetworkProxiesSOCKSEnable as String: false,
        ]
        return URLSession(configuration: cfg)
    }()

    private func slot(_ id: String) -> Slot {
        stateLock.lock()
        defer { stateLock.unlock() }
        if let existing = slots[id] { return existing }
        let created = Slot()
        slots[id] = created
        return created
    }

    // MARK: 路由

    /// 处理 /ysp/<频道>.m3u8 与 /seg/<频道>/<sid>.ts，其余路径返回 false 交给静态文件服务
    func handle(path: String, completion: @escaping (Response) -> Void) -> Bool {
        // 中继支持哪些频道：网页侧拿去判断「这条 ysp 地址能不能本地接管」，
        // 免得在 JS 里再抄一份 63 个频道的名单，两边永远对不上
        if path == "/ysp/index.json" {
            let ids = YspChannels.all.map { $0.id }
            let body = (try? JSONSerialization.data(withJSONObject: ids)) ?? Data("[]".utf8)
            completion(Response(status: 200,
                                headers: ["Content-Type": "application/json"],
                                body: body))
            return true
        }

        let parts = path.split(separator: "/").map(String.init)

        if parts.count == 2, parts[0] == "ysp", parts[1].hasSuffix(".m3u8") {
            let id = String(parts[1].dropLast(".m3u8".count))
            queue.async { [weak self] in
                guard let self else { return }
                completion(self.manifestResponse(id: id))
            }
            return true
        }

        if parts.count == 3, parts[0] == "seg", parts[2].hasSuffix(".ts") {
            let id = parts[1]
            let sid = String(parts[2].dropLast(".ts".count))
            queue.async { [weak self] in
                guard let self else { return }
                completion(self.segmentResponse(id: id, sid: sid))
            }
            return true
        }

        return false
    }

    // MARK: 清单

    private func manifestResponse(id: String) -> Response {
        guard let channel = YspChannels.byId[id] else {
            return .text(404, "unknown channel: \(id)")
        }
        let st = slot(id)

        st.cond.lock()
        if !st.manifest.isEmpty, Date().timeIntervalSince(st.manifestAt) < minTicketGap {
            let cached = st.manifest
            st.cond.unlock()
            return .m3u8(cached)                      // 播放器常在一秒内连打两三次清单
        }
        if st.refreshing {
            // 并发合流：这一次换票已经在跑，等它完就行，别自己再取一张票
            st.cond.wait(until: Date().addingTimeInterval(10))
            st.cond.unlock()
        } else {
            st.refreshing = true
            st.cond.unlock()
            let started = Date()
            let ok = refresh(id: id, channel: channel)
            st.cond.lock()
            st.refreshing = false
            st.cond.broadcast()
            st.cond.unlock()
            NSLog("[YSP] 清单 %@ 换票%@ %.0fms 票#%d 预算%d/分",
                  id, ok ? "成功" : "失败", Date().timeIntervalSince(started) * 1000,
                  st.tickets, recentTickets())
        }

        st.cond.lock()
        let fresh = !st.manifest.isEmpty && Date().timeIntervalSince(st.manifestAt) < staleLimit
        let body = st.manifest
        let error = st.lastError
        st.cond.unlock()

        if fresh { return .m3u8(body) }
        // 本地取票被上游拒（实测 2026-12-03：本机出口签的票被 CDN 按 token 拒 403，
        // 分片却照拿——典型的上游 WAF 抽风，与本机代码无关）时，别死磕，
        // 302 到远程中继把节目先播起来。远程清单的分片是绝对上游地址，播放器直连即可。
        if let remote = remoteRelayURL(id: id) { return .redirect(remote) }
        return .text(502, "上游不可用：" + error)
    }

    /// 本地中继全灭时的远程回退地址。akira 中继（用户自建于 ECS，域名走 wusi321.top），
    /// 频道 id 与本机一致（ysp-<id>.m3u8）。不在名单里的频道没有回退，照旧报 502。
    private func remoteRelayURL(id: String) -> String? {
        guard YspChannels.byId[id] != nil else { return nil }
        return "https://iptv.wusi321.top/akira/relay/ysp-\(id).m3u8"
    }

    /// 取票 → 取清单 → 改写分片地址 → 预取最新一片
    @discardableResult
    private func refresh(id: String, channel: YspChannel) -> Bool {
        let st = slot(id)
        st.tickets += 1

        guard acquireTicket() else {
            st.fail += 1
            st.lastError = "票池已满（每分钟上限 \(ticketBudget) 张）"
            return false
        }
        let ticket = requestPlayURLs(channel: channel)
        guard !ticket.urls.isEmpty else {
            st.fail += 1
            st.lastError = ticket.error
            return false
        }
        let urls = ticket.urls

        var lastError = ""
        for url in urls {
            guard let (data, response) = fetch(url, timeout: 6) else { lastError = "连接失败"; continue }
            guard response.statusCode == 200 else { lastError = "清单 HTTP \(response.statusCode)"; continue }
            guard let text = String(data: data, encoding: .utf8),
                  text.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("#EXTM3U") else {
                lastError = "响应不是 HLS 清单"
                continue
            }

            let base = response.url?.absoluteString ?? url
            st.dir = base.components(separatedBy: "/").dropLast().joined(separator: "/")
            st.via = URL(string: base)?.host ?? ""

            // streamID 要从**改写前**的原始清单里取：改写后分片行已经变成 /seg/… 了
            st.streamID = text.components(separatedBy: "\n")
                .map { $0.trimmingCharacters(in: .whitespaces) }
                .first { !$0.isEmpty && !$0.hasPrefix("#") }
                .flatMap { segmentID(from: $0) }
                .map { String($0.prefix(while: { $0 != "-" })) } ?? st.streamID

            var manifest = rewrite(text, base: base, id: id, slot: st)

            // 替播放器先试一次「最新一片」：官方清单的最后一片常是预公告，地址有了内容还没写完，
            // 播放器不会等，它只会拿个 403 然后卡一下。取不到就直接从清单里删掉。
            if let lastSid = lastSidIn(manifest, id: id) {
                if let buf = fetchSegment(id: id, sid: lastSid, rounds: 2) {
                    st.prefetchedSid = lastSid
                    st.prefetched = buf
                    st.preHit += 1
                } else {
                    manifest = trimLastSegment(manifest)
                    st.preMiss += 1
                    NSLog("[YSP] %@ 最新片 %@ 未就绪 → 已从清单剔除", id, lastSid)
                }
            }

            st.manifest = manifest
            st.manifestAt = Date()
            st.ok += 1
            return true
        }

        st.fail += 1
        st.lastError = lastError.isEmpty ? "无可用入口" : lastError
        return false
    }

    /// 清单里的分片是相对路径（2024078203-1786869480.ts?from=player&…），
    /// 统一改写成本地稳定地址 /seg/<频道>/<sid>.ts，同时把真实绝对地址记进 sidMap
    private func rewrite(_ text: String, base: String, id: String, slot st: Slot) -> String {
        var lines = text.components(separatedBy: "\n")
        for i in lines.indices {
            let trimmed = lines[i].trimmingCharacters(in: .whitespaces)
            if trimmed.isEmpty { continue }

            if trimmed.hasPrefix("#") {
                // 加密/初始化段的 URI 也要补成绝对地址，否则播放器按清单地址去解析会落空
                if trimmed.hasPrefix("#EXT-X-KEY") || trimmed.hasPrefix("#EXT-X-MAP") {
                    lines[i] = absolutizeURI(in: lines[i], base: base)
                }
                continue
            }

            guard let sid = segmentID(from: trimmed) else { continue }
            let absolute = URL(string: trimmed, relativeTo: URL(string: base))?.absoluteString ?? trimmed
            if st.sidMap[sid] == nil { st.sidKeys.append(sid) }
            st.sidMap[sid] = (absolute, Date())
            lines[i] = "/seg/\(id)/\(sid).ts"
        }

        // 只留最近 200 个，长时间播放不至于无限涨
        while st.sidKeys.count > sidMapLimit {
            let oldest = st.sidKeys.removeFirst()
            st.sidMap.removeValue(forKey: oldest)
        }
        return lines.joined(separator: "\n")
    }

    /// 把清单最后一片（连同配套的 #EXT-* 标签块）切掉
    private func trimLastSegment(_ text: String) -> String {
        var lines = text.components(separatedBy: "\n")
        var i = lines.count - 1
        while i >= 0 && lines[i].trimmingCharacters(in: .whitespaces).isEmpty { i -= 1 }
        guard i >= 0 else { return text }
        lines.remove(at: i)
        var j = lines.count - 1
        while j >= 0 && lines[j].trimmingCharacters(in: .whitespaces).hasPrefix("#") {
            lines.remove(at: j)
            j -= 1
        }
        return lines.joined(separator: "\n")
    }

    private func lastSidIn(_ manifest: String, id: String) -> String? {
        let prefix = "/seg/\(id)/"
        return manifest.components(separatedBy: "\n")
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { $0.hasPrefix(prefix) }
            .last
            .map { String($0.dropFirst(prefix.count).dropLast(".ts".count)) }
    }

    // MARK: 分片

    private func segmentResponse(id: String, sid: String) -> Response {
        let st = slot(id)
        guard YspChannels.byId[id] != nil else { return .text(404, "unknown channel") }

        st.segTries += 1
        var data = fetchSegment(id: id, sid: sid, rounds: 2)

        if data == nil, let channel = YspChannels.byId[id] {
            // 两轮全灭：这张票所在的 CDN 家族这一侧都不给这片。换一张票会落到另一家 CDN
            // （实测票面会在 live-dtocnc / hlsliveali 之间换），目录 hash 也跟着变 ——
            // 这是唯一能拿到「另一家那份拷贝」的办法
            st.reticket += 1
            _ = refresh(id: id, channel: channel)
            data = fetchSegment(id: id, sid: sid, rounds: 2)
        }

        if let data {
            st.segOk += 1
            return .ts(data)
        }

        st.seg403 += 1
        NSLog("[YSP] 分片 %@/%@ 失败（403 累计 %d）", id, sid, st.seg403)
        return .text(502, "segment unavailable")
    }

    /// 取一片分片。轮次间隔递增：第 1 轮靠换 CDN 边解决节点抖动，第 2 轮靠等时间解决「还没写完」
    private func fetchSegment(id: String, sid: String, rounds: Int) -> Data? {
        let st = slot(id)
        if st.prefetchedSid == sid, let buf = st.prefetched { return buf }

        let urls = segmentCandidates(id: id, sid: sid)
        guard !urls.isEmpty else { return nil }

        for round in 0..<rounds {
            if round > 0 { Thread.sleep(forTimeInterval: 0.7 * Double(round)) }
            for url in urls {
                countCDNRequest()
                guard let (data, response) = fetch(url, timeout: 12) else { continue }
                if response.statusCode == 200 {
                    // 上游偶尔给「200 + 半截 body」，比 content-length 短就换下一个候选，
                    // 否则播放器拿到截断 TS（表现为 Packet corrupt）
                    if let lengthText = response.value(forHTTPHeaderField: "Content-Length"),
                       let length = Int(lengthText), length != data.count {
                        continue
                    }
                    st.prefer = URL(string: url)?.host ?? st.prefer
                    return data
                }
                if response.statusCode != 403 && response.statusCode != 404 { return nil }
            }
        }
        return nil
    }

    /// 候选分片地址：已知绝对地址 → 用当前目录拼 → 各自换 CDN 边；上一片成功过的主机排前面
    private func segmentCandidates(id: String, sid: String) -> [String] {
        let st = slot(id)
        var list: [String] = []
        if let hit = st.sidMap[sid]?.url { list.append(hit) }
        if !st.dir.isEmpty && !st.streamID.isEmpty {
            list.append("\(st.dir)/\(st.streamID)-\(sid).ts")
        }
        for url in list {
            if let flipped = flipHost(url), !list.contains(flipped) { list.append(flipped) }
        }

        var unique: [String] = []
        for url in list where !unique.contains(url) { unique.append(url) }
        unique = Array(unique.prefix(4))

        if !st.prefer.isEmpty {
            unique.sort { a, b in
                let ha = URL(string: a)?.host == st.prefer
                let hb = URL(string: b)?.host == st.prefer
                return (ha ? 0 : 1) < (hb ? 0 : 1)
            }
        }
        return unique
    }

    /// 双 CDN 互备：官方票面给的主/备入口只差主机名前面一个 `bk`
    /// （live-dtocnc-cdn ↔ bklive-dtocnc-cdn），路径完全一样，换边是零成本字符串操作。
    /// 实测 403 是**节点级**的（同一刻主入口 200、备入口落地上海节点 403），不是 IP 封禁，
    /// 所以分片失败换一侧往往立刻好。
    private func flipHost(_ url: String) -> String? {
        guard var components = URLComponents(string: url), let host = components.host else { return nil }
        components.host = host.hasPrefix("bk") ? String(host.dropFirst(2)) : "bk" + host
        return components.url?.absoluteString
    }

    // MARK: 取票

    /// 调官方直播接口拿主/备两份播放地址。字段和顺序照客户端的真实请求，少一个都可能被拒。
    /// 空数组 + 可读的 error 文案返回，别在调用方丢掉 iretcode 的含义——
    /// 「节目已结束」(iretcode=8) 和「票池满」对用户是完全不同的两件事。
    private func requestPlayURLs(channel: YspChannel) -> (urls: [String], error: String) {
        let ticket = YspTicket.make(channelId: channel.cnlid)
        let capability = Data("H(30:1080,60:1080|30:1080,60:1080)".utf8).base64EncodedString()

        let params: [(String, String)] = [
            ("atime", "120"), ("livepid", channel.livePid), ("cnlid", channel.cnlid),
            ("appVer", YspTicket.appVersion), ("app_version", "300090"), ("caplv", "1"),
            ("cmd", "2"), ("defn", channel.defn), ("device", "iPhone"),
            ("encryptVer", "4.2"), ("getpreviewinfo", "0"), ("hevclv", "0"),
            ("lang", "zh-Hans_CN"), ("livequeue", "0"), ("logintype", "1"),
            ("nettype", "1"), ("newnettype", "1"),
            ("newplatform", String(YspTicket.platform)), ("platform", String(YspTicket.platform)),
            ("sdtfrom", "v3021"), ("spacode", "23"), ("spaudio", "1"), ("spdemuxer", "6"),
            ("spdrm", "2"), ("spdynamicrange", "1"), ("spflv", "1"), ("spflvaudio", "1"),
            ("sphdrfps", "60"), ("sphttps", "1"), ("spvcode", capability), ("spvideo", "4"),
            ("stream", "1"), ("system", "1"), ("sysver", "ios18.2.1"), ("uhd_flag", "0"),
            ("cKey", ticket.cKey), ("guid", ticket.guid), ("fntick", String(ticket.timestamp)),
            ("flowid", ticket.flowId), ("playbacktime", "0"),
        ]
        let query = params.map { "\($0.0)=\(percentEncode($0.1))" }.joined(separator: "&")
        guard let url = URL(string: "https://bkliveinfo.ysp.cctv.cn/?" + query) else {
            return ([], "接口地址拼装失败")
        }

        var request = URLRequest(url: url)
        request.timeoutInterval = 12
        request.setValue("qqlive", forHTTPHeaderField: "User-Agent")
        request.setValue("application/json", forHTTPHeaderField: "Accept")

        guard let (data, response) = perform(request, timeout: 12),
              response.statusCode == 200,
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return ([], "接口无响应或超时")
        }
        if let code = json["iretcode"] as? Int, code != 0 {
            let info = (json["errinfo"] as? String) ?? "未知原因"
            NSLog("[YSP] 取票被拒 %@ iretcode=%d %@", channel.id, code, info)
            // iretcode=8 是上游对该频道当前没有节目，属于「这个台此刻没播」，不是故障
            return ([], code == 8 ? "该频道当前没有节目（\(info)）" : "接口拒绝 \(code)：\(info)")
        }

        // 主地址 + 备用列表，只认 https 且落在 cctv 域下的地址（防止上游把请求引到别处）
        var found: [String] = []
        if let play = json["playurl"] as? String { found.append(play) }
        let backups = json["backurl_list"] ?? json["backurlList"] ?? json["backurl"]
        if let list = backups as? [Any] {
            for item in list {
                if let text = item as? String { found.append(text) }
                else if let dict = item as? [String: Any] {
                    if let text = dict["url"] as? String { found.append(text) }
                    else if let text = dict["playurl"] as? String { found.append(text) }
                }
            }
        } else if let text = backups as? String {
            found.append(contentsOf: text.split(whereSeparator: { $0 == ";" || $0 == "," }).map(String.init))
        }

        var unique: [String] = []
        for raw in found {
            let value = raw.trimmingCharacters(in: .whitespaces)
            guard isOfficialMediaURL(value), !unique.contains(value) else { continue }
            unique.append(value)
        }
        return unique.isEmpty ? ([], "接口没给可用的 HLS 地址") : (unique, "")
    }

    private func isOfficialMediaURL(_ value: String) -> Bool {
        guard let url = URL(string: value), url.scheme == "https", let host = url.host else { return false }
        return host == "cctv.cn" || host.hasSuffix(".cctv.cn")
            || host == "cctv.com" || host.hasSuffix(".cctv.com")
    }

    // MARK: HTTP

    private func fetch(_ url: String, timeout: TimeInterval) -> (Data, HTTPURLResponse)? {
        guard let target = URL(string: url) else { return nil }
        var request = URLRequest(url: target)
        request.timeoutInterval = timeout
        request.setValue("application/vnd.apple.mpegurl,application/json,*/*",
                         forHTTPHeaderField: "Accept")
        request.setValue("https://live.cctv.cn/", forHTTPHeaderField: "Referer")
        request.setValue("qqlive", forHTTPHeaderField: "User-Agent")
        return perform(request, timeout: timeout)
    }

    /// 同步取一次 HTTP。调用方都在 relay 的并发队列上，阻塞在这里不会拖累别的频道。
    private func perform(_ request: URLRequest, timeout: TimeInterval) -> (Data, HTTPURLResponse)? {
        var result: (Data, HTTPURLResponse)?
        let semaphore = DispatchSemaphore(value: 0)
        let task = session.dataTask(with: request) { data, response, _ in
            if let data, let http = response as? HTTPURLResponse { result = (data, http) }
            semaphore.signal()
        }
        task.resume()
        if semaphore.wait(timeout: .now() + timeout + 1) == .timedOut {
            task.cancel()
            return nil
        }
        return result
    }

    // MARK: 预算

    private func acquireTicket() -> Bool {
        budgetLock.lock()
        defer { budgetLock.unlock() }
        let now = Date()
        ticketTimes = ticketTimes.filter { now.timeIntervalSince($0) < 60 }
        if ticketTimes.count >= ticketBudget { return false }
        ticketTimes.append(now)
        return true
    }

    private func recentTickets() -> Int {
        budgetLock.lock()
        defer { budgetLock.unlock() }
        let now = Date()
        ticketTimes = ticketTimes.filter { now.timeIntervalSince($0) < 60 }
        return ticketTimes.count
    }

    private func countCDNRequest() {
        budgetLock.lock()
        defer { budgetLock.unlock() }
        let now = Date()
        cdnRequests.append(now)
        cdnRequests.removeAll { now.timeIntervalSince($0) >= 60 }
    }

    // MARK: 小工具

    /// 从 "2024078203-1786870356.ts?from=player&…" 里取分片号 1786870356
    private func segmentID(from line: String) -> String? {
        guard let range = line.range(of: #"-(\d+)\.ts"#, options: .regularExpression) else { return nil }
        let matched = String(line[range])              // "-1786870356.ts"
        return String(matched.dropFirst().prefix(while: { $0 != "." }))
    }

    private func absolutizeURI(in line: String, base: String) -> String {
        guard let range = line.range(of: #"URI="([^"]+)""#, options: .regularExpression) else { return line }
        let matched = String(line[range])              // URI="…"
        let value = String(matched.dropFirst(5).dropLast(1))
        guard !value.hasPrefix("http") else { return line }
        let absolute = URL(string: value, relativeTo: URL(string: base))?.absoluteString ?? value
        return line.replacingOccurrences(of: matched, with: "URI=\"\(absolute)\"")
    }

    private func percentEncode(_ value: String) -> String {
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))
        return value.addingPercentEncoding(withAllowedCharacters: allowed) ?? value
    }
}
