import Foundation
import CryptoKit

// MARK: - 源更新器的原生部分
//
// 只做两件原生才能做的事：下载远程列表、写入可写目录。
// 「哪些频道真能播」的判断放在前端用 <video> 实测——原因有两个：
//   1. video 元素反映的是真实解码能力，比 HTTP 探活准（FLV 能 200 但播不了）。
//   2. 探活必须走 WebKit（<video>），下载走 URLSession。
//
// 下载地址支持 http 与 https（2026-12-01 放开：IPTV 列表大量是 http 明文地址，
// 且 Info.plist 已配置 NSAppTransportSecurity / NSAllowsArbitraryLoads=true，
// URLSession 请求 http 不会被 ATS 拦截。此前硬编码 https-only 是历史遗留，
// 与 ATS 配置自相矛盾——用户添加 http 自定义源直接被拒）。

enum Updater {

    static let userAgent =
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 "
        + "(KHTML, like Gecko) Version/17.0 Safari/605.1.15"

    enum UpdateError: LocalizedError {
        case badScheme
        case badStatus(Int)
        case empty

        var errorDescription: String? {
            switch self {
            case .badScheme: return "列表地址只支持 http:// 或 https://"
            case .badStatus(let c): return "HTTP \(c)"
            case .empty: return "拉到的内容是空的"
            }
        }
    }

    /// 下载一段文本（m3u 列表），上限 4 MB
    static func download(_ raw: String, limit: Int = 4 * 1024 * 1024,
                         timeout: TimeInterval = 30) async throws -> String {
        guard let url = URL(string: raw),
              let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else {
            throw Updater.UpdateError.badScheme
        }

        var req = URLRequest(url: url, timeoutInterval: timeout)
        req.setValue(userAgent, forHTTPHeaderField: "User-Agent")
        req.cachePolicy = .reloadIgnoringLocalCacheData

        let (data, resp) = try await URLSession.shared.data(for: req)
        if let http = resp as? HTTPURLResponse, http.statusCode >= 400 {
            throw Updater.UpdateError.badStatus(http.statusCode)
        }
        guard !data.isEmpty else { throw Updater.UpdateError.empty }
        let body = data.count > limit ? data.prefix(limit) : data
        return String(decoding: body, as: UTF8.self)
    }

    /// 文件的 SHA-256（小写 hex）。
    ///
    /// 分块喂给 hasher 而不是 `Data(contentsOf:)`：安装包 60–100 MB，整包读进内存
    /// 只是为了让 hasher 过一遍，峰值内存没必要翻倍（这条与下载改用 downloadTask
    /// 是同一个理由，见 `ProgressDownloader`）。
    static func sha256(of file: URL) throws -> String {
        let fh = try FileHandle(forReadingFrom: file)
        defer { try? fh.close() }
        var hasher = SHA256()
        while let chunk = try fh.read(upToCount: 1 << 20), !chunk.isEmpty {
            hasher.update(data: chunk)
        }
        return hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }

    /// 写到可写的 playlists 目录，返回落盘路径
    @discardableResult
    static func save(file: String, content: String, playlistsDir: URL) throws -> String {
        var name = file
        if name.hasPrefix("playlists/") {
            name = String(name.dropFirst("playlists/".count))
        }
        // 只允许写到 playlists 目录下的扁平文件名，挡掉 ../ 之类的路径穿越
        name = (name as NSString).lastPathComponent
        try FileManager.default.createDirectory(at: playlistsDir, withIntermediateDirectories: true)
        let target = playlistsDir.appendingPathComponent(name)
        try content.write(to: target, atomically: true, encoding: .utf8)
        return target.path
    }
}

// MARK: - 应用自更新（GitHub Releases）
//
// 机制：App 启动后前端点「检查更新」→ 拉 releases/latest 比对版本 →
// 下载 `<zip>` 与随包发布的 `<zip>.sha256` → **哈希比对** → 解压 →
// **codesign 完整性校验** → 用一段延迟脚本「备份 → 换包 → 失败回滚」重启。
// 脚本在本进程退出后才动手，避免「自己删自己」。
//
// ⚠️ 完整性校验的边界（别把这两道当成"发布链路已被信任"）：
//   * `.sha256` 与 zip 同源（同一个 Release），挡的是**传输污染**：下载截断、
//     代理/CDN 返回错误内容、磁盘写坏。挡不了「Release 资产被整体替换」——
//     那种攻击者改 zip 的同时也会改 .sha256。
//   * `codesign --verify` 在 adhoc 签名下只证明**包内自洽**（CodeResources 没被
//     改动/截断），同样不构成来源信任：攻击者可以重新 adhoc 签名。
//   * 真正对抗「GitHub 账号或 Release 被控」需要来源信任：Developer ID 签名 +
//     公证（`spctl` 判据），或客户端内置离线公钥验签。当前两者都未启用，
//     见 docs/architecture.md「发布与更新」一节的待办。
// 这两道仍然值得做：它们把「静默装上一个坏包/被中间人换过的包」从可能变成不可能，
// 且成本是一次哈希 + 一次本地进程调用。

enum AppUpdate {

    /// 发布仓库；build.sh 会在 Info.plist 里写 GitHubRepo，这里读它，读不到用默认
    static var repo: String {
        (Bundle.main.infoDictionary?["GitHubRepo"] as? String) ?? "XiaoluD/KaiTai-Live"
    }

    static var currentVersion: String {
        (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "0.0.0"
    }

    static var variant: String {
        #if EMBEDDED
        return "full"
        #else
        return "lite"
        #endif
    }

    struct Info {
        let tag: String
        let zipURL: String
    }

    enum AppUpdateError: LocalizedError {
        case noMatchingAsset
        case checksumMissing
        case checksumMismatch(expected: String, actual: String)
        case signatureInvalid(String)

        var errorDescription: String? {
            switch self {
            case .noMatchingAsset:
                return "Release 里没有适配本机（\(AppUpdate.variant) / arm64）的安装包"
            case .checksumMissing:
                // fail-closed：宁可让用户手动装一次，也不装一个没有校验值的包。
                // 否则「删掉 .sha256 资产」就成了绕过校验的开关。
                return "发布包缺少校验清单（.sha256），已拒绝安装。"
                    + "请到 Releases 页面手动下载安装包"
            case .checksumMismatch:
                return "安装包校验值不一致，已中止安装（下载被截断或被中间人改写）。"
                    + "重试一次；仍失败请到 Releases 页面手动下载"
            case .signatureInvalid(let detail):
                return "安装包签名完整性校验未通过（\(detail)），已中止安装。"
                    + "请到 Releases 页面手动下载安装包"
            }
        }
    }

    /// 查最新版本；有更新返回 Info，无更新返回 nil
    ///
    /// 主路径不走 api.github.com（匿名 60 次/小时/IP，代理出口 IP 极易被打爆，
    /// 2026-11-21 实测踩坑）：用 releases/latest 页面的 302 Location 拿 tag。
    /// github.com 的页面重定向没有这个限流，直连和代理都通。
    /// Location 拿不到（被墙改写/网络异常）时回退 API。
    static func check() async throws -> Info? {
        let tag: String
        if let viaRedirect = try? await latestTagViaRedirect() {
            tag = viaRedirect
        } else {
            let text = try await Updater.download(
                "https://api.github.com/repos/\(repo)/releases/latest", limit: 1 << 20)
            guard let data = text.data(using: .utf8),
                  let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let t = obj["tag_name"] as? String else { return nil }
            tag = t
        }

        // 只有远端版本「更高」才算更新。
        // 旧实现用字符串 != 判断：本地自构建版本与线上不一致就提示更新，
        // 本地版本更高时还会被降级覆盖（2026-11-24 前用「本地版本号手工对齐线上」规避）。
        guard isNewer(tag, than: currentVersion) else { return nil }

        // 资产名固定 ASCII（GitHub 上传中文资产名会丢前缀，v1.0.2 实测踩坑）
        let zipURL = "https://github.com/\(repo)/releases/download/\(tag)/kaitai-\(variant)-arm64.zip"
        return Info(tag: tag, zipURL: zipURL)
    }

    /// HEAD 请求 releases/latest，跟随重定向到最终 tag 页，从最终 URL 提取 /tag/vX.Y.Z。
    /// 注意不能用「阻止重定向的 delegate」拿 302 Location：delegate 返回 nil 后
    /// async data(for:) 会以 NSURLErrorCancelled 收尾（v1.0.4 实测踩坑），任务直接失败。
    /// HEAD 跟随重定向 body 为空，最终 resp.url 即 /releases/tag/<tag>。
    static func latestTagViaRedirect() async throws -> String {
        guard let url = URL(string: "https://github.com/\(repo)/releases/latest") else {
            throw AppUpdateError.noMatchingAsset
        }
        var req = URLRequest(url: url, timeoutInterval: 15)
        req.httpMethod = "HEAD"
        req.cachePolicy = .reloadIgnoringLocalCacheData
        let (_, resp) = try await URLSession.shared.data(for: req)
        guard let http = resp as? HTTPURLResponse, http.statusCode == 200,
              let finalURL = resp.url?.absoluteString,
              let range = finalURL.range(of: "/tag/") else {
            throw AppUpdateError.noMatchingAsset
        }
        let tag = String(finalURL[range.upperBound...])
        guard tag.hasPrefix("v"), tag.count <= 32,
              tag.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "." || $0 == "-" || $0 == "_" }) else {
            throw AppUpdateError.noMatchingAsset
        }
        return tag
    }

    /// 取发布包附带的一次性校验值：`<zipURL>.sha256`，内容是一行 hex
    /// （CI 里由 `shasum -a 256 | awk '{print $1}'` 生成，见 .github/workflows/release.yml）。
    ///
    /// 为什么用「随资产走的 .sha256」而不是单一 `SHA256SUMS`：macOS 与 Windows 两个
    /// workflow 各自往**同一个** Release 追加资产（这样 releases/latest 才不会指向
    /// 错误的那一半）。共用一个清单文件时，后跑的 job 会把先跑的清单覆盖掉，
    /// 而覆盖是静默的 —— 客户端只会看到「校验值对不上」，排查起来像乱码。
    static func expectedSHA256(for zipURL: String) async throws -> String {
        let text: String
        do {
            text = try await Updater.download(zipURL + ".sha256", limit: 4096, timeout: 20)
        } catch {
            throw AppUpdateError.checksumMissing
        }
        guard let line = text.split(whereSeparator: { $0 == "\n" || $0 == "\r" }).first else {
            throw AppUpdateError.checksumMissing
        }
        // 兼容 `hash`（只有值）与 `hash  filename`（shasum 原样输出）两种写法
        let hex = String(line.split(whereSeparator: { $0 == " " || $0 == "\t" }).first ?? "")
            .lowercased()
        // 只认 64 位 hex：拿到 HTML 报错页、空文件、被截断的半行都归到「缺清单」
        guard hex.count == 64, hex.allSatisfy({ $0.isHexDigit }) else {
            throw AppUpdateError.checksumMissing
        }
        return hex
    }

    /// 更新阶段：网页据此决定文案（download 给百分比，unzip / swap 只能给不确定态）
    enum Stage: String {
        case download, unzip, swap
    }

    /// 进度回调（在后台队列回调，调用方自己跳主线程）：
    /// 阶段 + 已下字节 + 总字节（**<0 表示服务端没给 Content-Length**，此时只能显示已下量）
    typealias ProgressHandler = (Stage, Int64, Int64) -> Void

    /// 下载并换包重启；返回后 App 会自行退出
    ///
    /// 2026-12-13（十八改）：下载从 `URLSession.data(for:)` 换成 `downloadTask` + delegate。
    /// 两个理由：
    ///   1. **进度**：`data(for:)` 只在结束时返回一次，中间没有任何回调 —— 界面上除了
    ///      「更新中，即将重启…」写不出第二个字。60–100 MB 的包在慢网下要几分钟，
    ///      界面一动不动，用户只能认定卡死（这就是"补上进度"这件事的根因）。
    ///   2. **内存**：`data(for:)` 把整包读进 `Data`，峰值等于包体大小；downloadTask
    ///      边下边写盘，峰值只有一块缓冲。
    static func install(_ info: Info,
                        onProgress: @escaping ProgressHandler = { _, _, _ in }) async throws {
        let fm = FileManager.default
        let tmp = fm.temporaryDirectory
            .appendingPathComponent("kaitai-update-\(info.tag)", isDirectory: true)
        try? fm.removeItem(at: tmp)
        try fm.createDirectory(at: tmp, withIntermediateDirectories: true)

        // 二进制下载（Updater.download 是文本上限 4MB，这里不适用）
        var req = URLRequest(url: URL(string: info.zipURL)!, timeoutInterval: 300)
        req.setValue(Updater.userAgent, forHTTPHeaderField: "User-Agent")
        onProgress(.download, 0, -1)   // 先推一次：网页据此把按钮切成「准备下载」
        let fetched = try await ProgressDownloader { done, total in
            onProgress(.download, done, total)
        }.download(req)
        let zip = tmp.appendingPathComponent("app.zip")
        try? fm.removeItem(at: zip)
        try fm.moveItem(at: fetched, to: zip)

        // ① 包体哈希比对（在解压前做：下错了就不必再花几秒解压 100 MB）
        //    失败不自动降级重试 —— 同一台机器同一网络下重试大概率还是同一个坏包，
        //    而"自动重试直到成功"恰好会把一次中间人攻击变成一次成功安装。
        let expected = try await expectedSHA256(for: info.zipURL)
        let actual = try Updater.sha256(of: zip)
        guard actual == expected else {
            NSLog("[IPTV] update checksum mismatch: expected=%@ actual=%@ zip=%@",
                  expected, actual, info.zipURL)
            throw AppUpdateError.checksumMismatch(expected: expected, actual: actual)
        }
        NSLog("[IPTV] update checksum ok: %@", actual)

        // 解压没有逐块进度可报（这是黑盒进程），只推阶段 —— 网页那边切不确定态
        //
        // ⚠️ 必须用 `ditto -x -k`，不能用 `unzip`（2026-12-12 实测踩坑）：
        //    CI 端用 `ditto -c -k` 打的 zip 里，凡带 xattr 的文件（每个 dylib 与主二进制
        //    都有系统自动加的 `com.apple.provenance`，`xattr -cr` 删不掉）都会附一份
        //    AppleDouble 伴随文件。`unzip` 不认识 AppleDouble，把它解成真实的 `._xxx`
        //    文件 —— 90 个垃圾文件落在 .app 里，**且它们不在 CodeResources 清单内**，
        //    于是 `codesign --verify` 必然报 `a sealed resource is missing or invalid`。
        //    也就是说：旧实现每装一次更新，都在用户机器上换出一个「签名已损坏」的包。
        //    `ditto -x -k` 会把 AppleDouble 合并回 xattr，解完 0 个 `._` 文件、签名校验通过
        //    （实测：同一 zip，unzip → 89 个 `._` + verify 失败；ditto → 0 个 + verify 通过）。
        onProgress(.unzip, 0, -1)
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/ditto")
        p.arguments = ["-x", "-k", zip.path, tmp.path]
        try p.run(); p.waitUntilExit()
        guard p.terminationStatus == 0 else { throw Updater.UpdateError.badStatus(-2) }

        let entries = try fm.contentsOfDirectory(atPath: tmp.path).filter { $0.hasSuffix(".app") }
        guard let appName = entries.first else { throw AppUpdateError.noMatchingAsset }
        let newPath = tmp.appendingPathComponent(appName).path
        let curPath = Bundle.main.bundlePath

        // ② 解出来的 .app 做一次签名完整性校验。
        //    判据：adhoc 签名也带 _CodeSignature/CodeResources，包内任一文件被替换、
        //    截断、多塞一个文件，`--deep --strict` 都会失败。所以它证明的是
        //    「解压得到的东西和打 zip 时一致」，不是「这是官方发布的」——
        //    后者要 Developer ID（见文件头注释的边界说明）。
        //    这一道比哈希多拦一类情况：zip 完好但 unzip 过程中落盘损坏、或 tmp 里
        //    残留了上一次失败的旧 .app（`contentsOfDirectory` 会把两者都列出来）。
        try verifySignature(newPath)
        NSLog("[IPTV] update signature ok: %@", appName)

        onProgress(.swap, 0, -1)
        let scriptPath = tmp.appendingPathComponent("swap.sh")
        let script = swapScript(curPath: curPath, newPath: newPath,
                                backupPath: curPath + ".old-" + info.tag)
        try script.write(to: scriptPath, atomically: true, encoding: .utf8)

        let sh = Process()
        sh.executableURL = URL(fileURLWithPath: "/bin/bash")
        sh.arguments = [scriptPath.path]
        try sh.run()
        exit(0)
    }

    /// 换包脚本（纯字符串，便于单测与人工核对）。
    ///
    /// 换包必须可回滚。旧实现是「rm -rf 旧的 → ditto 新的 → open」，三个致命点：
    ///   1. rm 之后进程已死、没有第二个人能修，ditto 一旦失败（磁盘满、权限、
    ///      iCloud/杀毒占用）用户就同时失去新旧两版，只能手动重装；
    ///   2. 没有中间态校验：ditto 也可能"成功退出但结果不完整"；
    ///   3. 没有告知：脚本在后台跑，失败与成功对用户都是「App 没起来」。
    /// 现在：同卷 `mv` 做原子备份 → ditto → 校验可执行文件存在且可执行 →
    /// 成功才删备份，任一步失败都把备份 mv 回来并弹通知说明发生了什么。
    static func swapScript(curPath: String, newPath: String, backupPath: String) -> String {
        """
        #!/bin/bash
        # 由 AppUpdate.install 生成，本进程退出后才执行（避免自己删自己）
        sleep 1
        /usr/bin/pkill -x KaiTai
        sleep 1
        CUR="\(curPath)"
        NEW="\(newPath)"
        BAK="\(backupPath)"
        rollback() {
          /bin/rm -rf "$CUR"
          if [ -d "$BAK" ]; then /bin/mv "$BAK" "$CUR"; fi
          /usr/bin/osascript -e 'display notification "'"$1"'" with title "开台直播"' >/dev/null 2>&1
          /usr/bin/open "$CUR"
          exit 1
        }
        /bin/rm -rf "$BAK"
        if [ -d "$CUR" ]; then
          /bin/mv "$CUR" "$BAK" || { /usr/bin/open "$CUR"; exit 1; }
        fi
        /usr/bin/ditto "$NEW" "$CUR" || rollback "更新失败（文件替换未完成），已回滚到原版本"
        [ -x "$CUR/Contents/MacOS/KaiTai" ] || rollback "更新包不完整，已回滚到原版本"
        /bin/rm -rf "$BAK"
        /usr/bin/open "$CUR"
        """
    }

    /// `codesign --verify --deep --strict`；失败时把 codesign 的最后一行原文带出来
    /// （它通常直接指出是哪个文件不匹配，比"签名无效"四个字有用得多）。
    private static func verifySignature(_ appPath: String) throws {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/codesign")
        p.arguments = ["--verify", "--deep", "--strict", appPath]
        let errPipe = Pipe()
        p.standardError = errPipe
        p.standardOutput = Pipe()
        do {
            try p.run()
        } catch {
            throw AppUpdateError.signatureInvalid("无法调用 codesign")
        }
        let errData = errPipe.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        guard p.terminationStatus == 0 else {
            let detail = String(decoding: errData, as: UTF8.self)
                .split(whereSeparator: { $0 == "\n" })
                .last.map { $0.trimmingCharacters(in: .whitespaces) }
                ?? "codesign 退出码 \(p.terminationStatus)"
            NSLog("[IPTV] update signature invalid: %@", detail)
            throw AppUpdateError.signatureInvalid(
                detail.isEmpty ? "codesign 退出码 \(p.terminationStatus)" : detail)
        }
    }

    /// 远端版本是否严格高于本地：按数字段逐位比较，缺位补 0。
    /// 例：1.0.10 > 1.0.9，1.0.10 == 1.0.10，1.0.10 < 1.1。
    /// 非数字段（-beta、_rc1）不参与比较，按 0 处理。
    static func isNewer(_ remote: String, than local: String) -> Bool {
        let a = versionSegments(remote)
        let b = versionSegments(local)
        for i in 0..<max(a.count, b.count) {
            let x = i < a.count ? a[i] : 0
            let y = i < b.count ? b[i] : 0
            if x != y { return x > y }
        }
        return false
    }

    private static func versionSegments(_ v: String) -> [Int] {
        let core = v.lowercased().hasPrefix("v") ? v.dropFirst() : v[...]
        return core.split(separator: ".").map { Int($0.prefix(while: { $0.isNumber })) ?? 0 }
    }
}

// MARK: - 带进度的下载（URLSessionDownloadTask）

/// `URLSession.data(for:)` 只在结束时给一次结果；进度条需要中间值，于是这里把 delegate 的
/// 三个回调折成「一条 async 接口 + 一个字节回调」。
///
/// ⚠️ 回调跑在 session 自己的 delegate 队列（后台线程）：调用方要自己跳回主线程再碰 UI。
/// ⚠️ `didFinishDownloadingTo` 给的 `location` 在**本次回调返回后即被系统删除**，
///    必须当场搬走 —— 搬晚了拿到的是一个不存在的路径（表现为解压报 0 字节）。
private final class ProgressDownloader: NSObject, URLSessionDownloadDelegate {

    private let onBytes: (Int64, Int64) -> Void
    private var cont: CheckedContinuation<URL, Error>?
    private var session: URLSession?

    init(onBytes: @escaping (Int64, Int64) -> Void) {
        self.onBytes = onBytes
        super.init()
    }

    /// 下载到临时文件并返回该路径（调用方负责搬走）。
    /// 返回时进度必然已到 100%，但**不要**据此判断成功 —— 404 也有 100%，成功判据是状态码。
    func download(_ req: URLRequest) async throws -> URL {
        let cfg = URLSessionConfiguration.default
        cfg.timeoutIntervalForRequest = req.timeoutInterval
        cfg.timeoutIntervalForResource = req.timeoutInterval
        let s = URLSession(configuration: cfg, delegate: self, delegateQueue: nil)
        session = s
        return try await withCheckedThrowingContinuation { c in
            cont = c
            s.downloadTask(with: req).resume()
        }
    }

    /// 只许收尾一次（delegate 的完成回调与错误回调会各来一次）
    private func finish(_ result: Result<URL, Error>) {
        guard let c = cont else { return }
        cont = nil
        session?.finishTasksAndInvalidate()
        session = nil
        switch result {
        case .success(let url): c.resume(returning: url)
        case .failure(let err): c.resume(throwing: err)
        }
    }

    func urlSession(_ s: URLSession, downloadTask: URLSessionDownloadTask,
                    didWriteData bytesWritten: Int64, totalBytesWritten: Int64,
                    totalBytesExpectedToWrite: Int64) {
        onBytes(totalBytesWritten, totalBytesExpectedToWrite)
    }

    func urlSession(_ s: URLSession, downloadTask: URLSessionDownloadTask,
                    didFinishDownloadingTo location: URL) {
        guard let http = downloadTask.response as? HTTPURLResponse, http.statusCode == 200 else {
            finish(.failure(Updater.UpdateError.badStatus(
                (downloadTask.response as? HTTPURLResponse)?.statusCode ?? -1)))
            return
        }
        let keep = FileManager.default.temporaryDirectory
            .appendingPathComponent("kaitai-dl-\(UUID().uuidString).zip")
        do {
            try? FileManager.default.removeItem(at: keep)
            try FileManager.default.moveItem(at: location, to: keep)
            // 404 / 限流页也可能是 200 之外的短响应；沿用老代码那条 1KB 下限，
            // 免得把一个 HTML 错误页当安装包交给 unzip（它的报错看不出是"下错了"）
            let attrs = (try? FileManager.default.attributesOfItem(atPath: keep.path)) ?? [:]
            let size = (attrs[.size] as? NSNumber)?.int64Value ?? 0
            guard size > 1024 else {
                try? FileManager.default.removeItem(at: keep)
                finish(.failure(Updater.UpdateError.empty))
                return
            }
            finish(.success(keep))
        } catch {
            finish(.failure(error))
        }
    }

    func urlSession(_ s: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        // 正常完成时 cont 已被 didFinishDownloadingTo 取走，这里只处理真正的失败
        if let error { finish(.failure(error)) }
    }
}
