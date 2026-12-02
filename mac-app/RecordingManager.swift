// 录制任务管理器（仅内嵌版参与编译）
//
// 设计要点：
//   1. 观看与录制彻底分离——每个录制任务是独立的 headless libmpv 实例
//     （vo=null / ao=null），不占画面不占声卡，与主播放完全解耦。
//   2. 零转码流拷贝：--stream-record 把网络流原样落盘为 .ts，CPU 近乎为零，
//     这是「5 路并发 + 观看互不干扰」的基石。选 mp4 时录完用 AVFoundation
//     passthrough 无损转封装，失败则保留 .ts 并明示。
//   3. 任务持久化到 Application Support/recordings.json，重启后能恢复
//     「计划中」任务的定时启动；录制中任务重启后标为中断。
//   4. 软上限 5 路并发 + 磁盘余量 10GB 拦截，超限给明确文案。

#if EMBEDDED

import AppKit
import AVFoundation
import UserNotifications

// MARK: - 任务模型

struct RecTask: Codable {
    var id: String
    var channel: String            // 频道显示名
    var title: String              // 节目标题（无 EPG 时=频道名）
    var url: String                // 播放地址（央视频为 /ysp/… 绝对地址）
    var format: String             // "ts" | "mp4"
    var status: String             // queued | recording | remuxing | done | failed
    var startAt: Double            // 计划开始（epoch ms；0=立即）
    var startedAt: Double          // 实际开始
    var endedAt: Double
    var stopAfter: Double          // 计划时长秒（0=无限到手停）
    var file: String               // 最终产物路径
    var size: Int64                // 当前文件字节数
    var error: String
    var compress: Bool?            // true = 录完 HEVC 硬件压缩（可选，缺省 false）
}

// MARK: - 单路录制器（一个 headless mpv）

final class Recorder {
    let task: RecTask
    private var mpv: OpaquePointer?
    private var stopWork: DispatchWorkItem?
    private let onEvent: (_ taskID: String, _ ev: RecorderEvent) -> Void

    enum RecorderEvent { case started, finished(ok: Bool, message: String) }

    init(task: RecTask, onEvent: @escaping (_: String, _: RecorderEvent) -> Void) {
        self.task = task
        self.onEvent = onEvent
    }

    func start() {
        guard let h = mpv_create() else {
            onEvent(task.id, .finished(ok: false, message: "播放内核创建失败"))
            return
        }
        mpv = h
        // 调试开关：KAITAI_REC_LOG=1 时输出 mpv 全量日志（排查录制问题用）
        let dbg = ProcessInfo.processInfo.environment["KAITAI_REC_LOG"] == "1"
        // 录制专用配置：无画面无声音，其余网络参数与主播放一致
        mpv_set_option_string(h, "terminal", dbg ? "yes" : "no")
        mpv_set_option_string(h, "msg-level", dbg ? "all=v" : "all=no")
        mpv_set_option_string(h, "vo", "null")
        mpv_set_option_string(h, "ao", "null")
        mpv_set_option_string(h, "ao", "null")
        mpv_set_option_string(h, "terminal", "no")
        mpv_set_option_string(h, "idle", "no")
        mpv_set_option_string(h, "keep-open", "no")
        mpv_set_option_string(h, "cache", "yes")
        mpv_set_option_string(h, "demuxer-max-bytes", "32MiB")
        mpv_set_option_string(h, "network-timeout", "15")
        mpv_set_option_string(h, "ytdl", "no")
        mpv_set_option_string(
            h, "demuxer-lavf-o",
            "reconnect_streamed=1,reconnect_delay_max=3,http_multiple=1")
        mpv_set_option_string(
            h, "user-agent",
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 "
                + "(KHTML, like Gecko) Version/17.0 Safari/605.1.15")
        // stream-record：网络流字节级拷贝。必须在 mpv_initialize 之前设置——
        // 初始化后选项冻结，set_option_string 会静默失败（实测 0 字节教训）。
        // 一个录制任务独占一个 mpv 实例，全局选项等价 per-file。
        mpv_set_option_string(h, "stream-record", task.file)
        let rc = mpv_initialize(h)
        guard rc >= 0 else {
            onEvent(task.id, .finished(ok: false, message: "内核初始化失败"))
            return
        }
        mpv_request_log_messages(h, "warn")

        // 事件线程：等 END_FILE（错误/手动停/EOF 都在这里收口）
        Thread.detachNewThread { [weak self] in
            guard let self, let h = self.mpv else { return }
            while self.mpv != nil {
                guard let evPtr = mpv_wait_event(h, -1) else { break }
                let ev = evPtr.pointee
                if ev.event_id == MPV_EVENT_NONE { continue }
                if ev.event_id == MPV_EVENT_END_FILE {
                    var ok = true
                    var msg = ""
                    if let raw = ev.data {
                        let ef = raw.assumingMemoryBound(to: mpv_event_end_file.self).pointee
                        if ef.reason == MPV_END_FILE_REASON_ERROR {
                            ok = false
                            msg = String(cString: mpv_error_string(ef.error))
                        }
                    }
                    self.onEvent(self.task.id, .finished(ok: ok, message: msg))
                    break
                }
                if ev.event_id == MPV_EVENT_SHUTDOWN { break }
            }
        }

        // loadfile（stream-record 已作为全局选项挂上）
        let owned: [UnsafeMutablePointer<CChar>?] = [strdup("loadfile"), strdup(task.url), strdup("replace")]
        defer { for p in owned { if let p { free(p) } } }
        var cargs: [UnsafePointer<CChar>?] = owned.map { $0.map { UnsafePointer($0) } }
        cargs.append(nil)
        let lrc = mpv_command(h, &cargs)
        guard lrc >= 0 else {
            onEvent(task.id, .finished(ok: false, message: "loadfile 失败"))
            return
        }
        onEvent(task.id, .started)
    }

    func stop() {
        guard let h = mpv else { return }
        let owned: [UnsafeMutablePointer<CChar>?] = [strdup("stop")]
        defer { for p in owned { if let p { free(p) } } }
        var cargs: [UnsafePointer<CChar>?] = owned.map { $0.map { UnsafePointer($0) } }
        cargs.append(nil)
        mpv_command(h, &cargs)
    }

    func destroy() {
        stopWork?.cancel()
        if let h = mpv {
            mpv = nil          // 先置空让事件线程退出
            mpv_terminate_destroy(h)
        }
    }
}

// MARK: - 管理器

final class RecordingManager {
    static let shared = RecordingManager()
    static let maxConcurrent = 5
    static let minFreeBytes: Int64 = 10 * 1024 * 1024 * 1024   // 10GB

    private var tasks: [RecTask] = []
    private var procs: [String: Recorder] = [:]
    private var timers: [String: DispatchWorkItem] = [:]
    private let persistURL: URL = {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("KaiTai", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent("recordings.json")
    }()
    /// 录制根目录：默认 ~/Downloads/Movies/开台录制；用户可在设置里改
    /// （UserDefaults recRootDir 持久化，目录不存在时回退默认）
    static let defaultRootDir: URL = {
        let base = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Movies", isDirectory: true)
            .appendingPathComponent("开台录制", isDirectory: true)
        try? FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
        return base
    }()
    var rootDir: URL {
        if let p = UserDefaults.standard.string(forKey: "recRootDir"),
           !p.isEmpty, FileManager.default.fileExists(atPath: p) {
            return URL(fileURLWithPath: p, isDirectory: true)
        }
        return Self.defaultRootDir
    }

    private init() {}

    /// 启动恢复：计划中的定时任务重新挂表；录制中的标为中断
    func bootstrap() {
        load()
        let now = Date().timeIntervalSince1970 * 1000
        for i in tasks.indices {
            switch tasks[i].status {
            case "recording", "remuxing":
                tasks[i].status = "failed"
                tasks[i].error = "App 重启，录制中断"
                tasks[i].endedAt = now
            case "queued":
                if tasks[i].startAt > now {
                    scheduleStart(taskID: tasks[i].id)
                } else {
                    tasks[i].status = "failed"
                    tasks[i].error = "计划时间已过（App 未运行）"
                }
            default:
                break
            }
        }
        save()
        pruneNotificationAuth()
        startDiskWatch()
    }

    // MARK: 磁盘余量自动保护（2026-12-01）
    // 剩余 <10% 时自动停止最早开始的那一路录制（文件保留），通知用户；
    // 每分钟复查一次，仍低则逐路继续停，直到不再触线。
    private var diskTimer: Timer?

    private func startDiskWatch() {
        diskTimer?.invalidate()
        let t = Timer(timeInterval: 60, repeats: true) { [weak self] _ in
            self?.checkDiskPressure()
        }
        RunLoop.main.add(t, forMode: .common)
        diskTimer = t
    }

    private func totalCapacity() -> Int64? {
        let vals = try? rootDir.resourceValues(forKeys: [.volumeTotalCapacityKey])
        return vals?.volumeTotalCapacity.map { Int64($0) }
    }

    private func checkDiskPressure() {
        guard let free = freeSpace(), let total = totalCapacity(), total > 0 else { return }
        guard Double(free) / Double(total) < 0.10 else { return }
        guard let victim = tasks
            .enumerated().filter({ $0.element.status == "recording" })
            .min(by: { $0.element.startedAt < $1.element.startedAt }) else { return }
        let i = victim.offset
        tasks[i].error = "磁盘剩余不足 10%，自动停止（已录部分已保留）"
        if let rec = procs[tasks[i].id] {
            rec.stop()   // END_FILE 事件收口：有数据则正常转封装为 done
        }
        notify(title: "磁盘空间不足",
               body: "剩余不足 10%，已自动停止最早的录制：\(tasks[i].title)")
        save()
    }

    // MARK: 对前端接口

    func list() -> [[String: Any]] {
        queueHousekeeping()
        return tasks.map { t in
            var d: [String: Any] = [
                "id": t.id, "channel": t.channel, "title": t.title,
                "format": t.format, "status": t.status,
                "startAt": t.startAt, "startedAt": t.startedAt,
                "endedAt": t.endedAt, "stopAfter": t.stopAfter,
                "file": t.file, "size": t.size, "error": t.error,
            ]
            if procs[t.id] != nil { d["live"] = true }
            return d
        }
    }

    @discardableResult
    func create(url: String, channel: String, title: String, format: String,
                startAt: Double, stopAfter: Double, compress: Bool = false) -> (String, String?) {
        // 并发与磁盘两道闸
        let active = tasks.filter { $0.status == "queued" || $0.status == "recording" || $0.status == "remuxing" }
        if active.count >= Self.maxConcurrent {
            return ("", "已达 \(Self.maxConcurrent) 路并发录制上限（含排队）")
        }
        if let free = freeSpace(), free < Self.minFreeBytes {
            return ("", String(format: "磁盘剩余空间不足 10GB（当前 %.1fGB）", Double(free) / 1e9))
        }

        let now = Date().timeIntervalSince1970 * 1000
        let task = RecTask(
            id: UUID().uuidString.prefix(8) + "-" + String(Int(now / 1000)),
            channel: channel, title: title, url: url,
            format: (format == "ts" ? "ts" : "mp4"),
            status: "queued",
            startAt: startAt, startedAt: 0, endedAt: 0,
            stopAfter: stopAfter, file: "", size: 0, error: "",
            compress: compress)
        tasks.append(task)
        save()
        if startAt > now {
            scheduleStart(taskID: task.id)
        } else {
            beginRecording(taskID: task.id)
        }
        notify(title: "已创建录制任务", body: "\(channel) · \(title)")
        return (task.id, nil)
    }

    func stop(id: String) -> String? {
        guard let idx = tasks.firstIndex(where: { $0.id == id }) else { return "任务不存在" }
        if procs[id] != nil {
            procs[id]?.stop()          // END_FILE 事件收口
        } else if tasks[idx].status == "queued" {
            timers[id]?.cancel()
            timers[id] = nil
            tasks[idx].status = "failed"
            tasks[idx].error = "已手动取消（未开始）"
            tasks[idx].endedAt = Date().timeIntervalSince1970 * 1000
            save()
        }
        return nil
    }

    /// 删除任务记录；deleteFile=true 连产物一起删
    @discardableResult
    func remove(id: String, deleteFile: Bool) -> String? {
        guard let idx = tasks.firstIndex(where: { $0.id == id }) else { return "任务不存在" }
        if tasks[idx].status == "recording" || tasks[idx].status == "remuxing" {
            return "录制中，先停止再删除"
        }
        if deleteFile, !tasks[idx].file.isEmpty {
            try? FileManager.default.removeItem(atPath: tasks[idx].file)
            // 连同名 mp4 一起清
            let mp4 = (tasks[idx].file as NSString).deletingPathExtension + ".mp4"
            try? FileManager.default.removeItem(atPath: mp4)
        }
        tasks.remove(at: idx)
        save()
        return nil
    }

    func reveal(id: String) -> String? {
        guard let t = tasks.first(where: { $0.id == id }) else { return "任务不存在" }
        let path = t.file.isEmpty ? rootDir.path : t.file
        NSWorkspace.shared.selectFile(path, inFileViewerRootedAtPath: rootDir.path)
        return nil
    }

    func open(id: String) -> String? {
        guard let t = tasks.first(where: { $0.id == id }) else { return "任务不存在" }
        let path = t.file.isEmpty ? "" : t.file
        guard !path.isEmpty, FileManager.default.fileExists(atPath: path) else {
            return "还没有产物文件"
        }
        NSWorkspace.shared.open(URL(fileURLWithPath: path))
        return nil
    }

    /// 打开录制根目录（Finder）
    func openRoot() -> String? {
        NSWorkspace.shared.open(rootDir)
        return nil
    }

    // MARK: 内部流程

    private func scheduleStart(taskID: String) {
        guard let idx = tasks.firstIndex(where: { $0.id == taskID }) else { return }
        let delay = max(0.2, (tasks[idx].startAt - Date().timeIntervalSince1970 * 1000) / 1000)
        let work = DispatchWorkItem { [weak self] in
            guard let self else { return }
            self.timers[taskID] = nil
            // 到点时再核一遍并发（期间可能排满）
            let active = self.tasks.filter { $0.status == "recording" }.count
            if active >= Self.maxConcurrent {
                self.fail(taskID: taskID, message: "到点时并发已满，未开始")
                return
            }
            self.beginRecording(taskID: taskID)
        }
        timers[taskID] = work
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    }

    private func beginRecording(taskID: String) {
        guard let idx = tasks.firstIndex(where: { $0.id == taskID }) else { return }
        var t = tasks[idx]
        // 目录：根/频道名/，文件：标题_yyyyMMdd_HHmm.ts
        let chanDir = rootDir.appendingPathComponent(sanitize(t.channel), isDirectory: true)
        try? FileManager.default.createDirectory(at: chanDir, withIntermediateDirectories: true)
        let df = DateFormatter()
        df.dateFormat = "yyyyMMdd_HHmm"
        let stem = sanitize(t.title) + "_" + df.string(from: Date())
        let fileURL = chanDir.appendingPathComponent(stem + ".ts")
        t.file = fileURL.path
        t.status = "recording"
        t.startedAt = Date().timeIntervalSince1970 * 1000
        tasks[idx] = t
        save()

        let rec = Recorder(task: t) { [weak self] taskID, ev in
            DispatchQueue.main.async { self?.handleEvent(taskID: taskID, ev: ev) }
        }
        procs[taskID] = rec
        rec.start()

        // 时长限制
        if t.stopAfter > 0 {
            let work = DispatchWorkItem { [weak self] in _ = self?.stop(id: taskID) }
            timers[taskID + ":dur"] = work
            DispatchQueue.main.asyncAfter(deadline: .now() + t.stopAfter, execute: work)
        }
        // 体积轮询
        startSizePolling(taskID: taskID)
    }

    private func startSizePolling(taskID: String) {
        DispatchQueue.global().async { [weak self] in
            while true {
                Thread.sleep(forTimeInterval: 10)
                guard let self else { return }
                var stop = false
                var size: Int64 = 0
                DispatchQueue.main.sync {
                    guard let t = self.tasks.first(where: { $0.id == taskID }),
                          t.status == "recording" else { stop = true; return }
                    if let attr = try? FileManager.default.attributesOfItem(atPath: t.file),
                       let s = attr[.size] as? Int64 { size = s }
                    if let idx = self.tasks.firstIndex(where: { $0.id == taskID }) {
                        self.tasks[idx].size = size
                    }
                }
                if stop { return }
            }
        }
    }

    private func handleEvent(taskID: String, ev: Recorder.RecorderEvent) {
        guard let idx = tasks.firstIndex(where: { $0.id == taskID }) else { return }
        switch ev {
        case .started:
            break
        case .finished(let ok, let msg):
            procs[taskID] = nil
            timers[taskID + ":dur"]?.cancel()
            timers[taskID + ":dur"] = nil
            tasks[idx].endedAt = Date().timeIntervalSince1970 * 1000
            if let attr = try? FileManager.default.attributesOfItem(atPath: tasks[idx].file),
               let s = attr[.size] as? Int64 { tasks[idx].size = s }
            if !ok && tasks[idx].size < 64 * 1024 {
                // 基本没录到东西：直接失败
                tasks[idx].status = "failed"
                tasks[idx].error = msg.isEmpty ? "源没有数据" : msg
                notify(title: "录制失败", body: "\(tasks[idx].channel) · \(tasks[idx].title)：\(tasks[idx].error)")
                save()
                return
            }
            if tasks[idx].format == "mp4" {
                tasks[idx].status = "remuxing"
                save()
                remuxToMP4(taskID: taskID)
            } else {
                tasks[idx].status = ok ? "done" : "failed"
                if !ok { tasks[idx].error = msg }
                tasks[idx].endedAt = Date().timeIntervalSince1970 * 1000
                notify(title: ok ? "录制完成" : "录制结束（有错误）",
                       body: "\(tasks[idx].channel) · \(tasks[idx].title)")
                save()
            }
        }
    }

    /// TS → MP4：默认 passthrough 无损转封装；task.compress=true 时走
    /// HEVC 1080p 硬件重编码（VideoToolbox，体积约减半，耗时与画质代价换）。
    /// 任一失败都保留 .ts 并明示。
    private func remuxToMP4(taskID: String) {
        guard let idx = tasks.firstIndex(where: { $0.id == taskID }) else { return }
        let tsPath = tasks[idx].file
        let mp4Path = (tsPath as NSString).deletingPathExtension + ".mp4"
        let useHEVC = tasks[idx].compress == true
        let asset = AVAsset(url: URL(fileURLWithPath: tsPath))
        guard let export = AVAssetExportSession(
            asset: asset,
            presetName: useHEVC ? AVAssetExportPresetHEVC1920x1080 : AVAssetExportPresetPassthrough) else {
            tasks[idx].status = "done"
            tasks[idx].error = "mp4 转封装不可用，保留 .ts"
            save()
            return
        }
        export.outputURL = URL(fileURLWithPath: mp4Path)
        export.outputFileType = .mp4
        export.shouldOptimizeForNetworkUse = true
        export.exportAsynchronously {
            DispatchQueue.main.async { [weak self] in
                guard let self,
                      let i = self.tasks.firstIndex(where: { $0.id == taskID }) else { return }
                if export.status == .completed,
                   FileManager.default.fileExists(atPath: mp4Path) {
                    try? FileManager.default.removeItem(atPath: tsPath)
                    self.tasks[i].file = mp4Path
                    if let attr = try? FileManager.default.attributesOfItem(atPath: mp4Path),
                       let s = attr[.size] as? Int64 { self.tasks[i].size = s }
                } else {
                    self.tasks[i].error = useHEVC
                        ? "HEVC 压缩失败，保留未压缩 .ts"
                        : "mp4 转封装失败，保留 .ts"
                }
                self.tasks[i].status = "done"
                self.notify(title: "录制完成",
                            body: "\(self.tasks[i].channel) · \(self.tasks[i].title)")
                self.save()
            }
        }
    }

    private func fail(taskID: String, message: String) {
        guard let idx = tasks.firstIndex(where: { $0.id == taskID }) else { return }
        tasks[idx].status = "failed"
        tasks[idx].error = message
        tasks[idx].endedAt = Date().timeIntervalSince1970 * 1000
        save()
    }

    /// 清理僵尸态（如 remuxing 卡死超过 30 分钟）
    private func queueHousekeeping() {
        let now = Date().timeIntervalSince1970 * 1000
        var dirty = false
        for i in tasks.indices where tasks[i].status == "remuxing" {
            if now - tasks[i].endedAt > 30 * 60 * 1000 {
                tasks[i].status = "done"
                tasks[i].error = "转封装超时，保留 .ts"
                dirty = true
            }
        }
        if dirty { save() }
    }

    private func freeSpace() -> Int64? {
        let vals = try? rootDir.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
        return vals?.volumeAvailableCapacityForImportantUsage
    }

    private func sanitize(_ s: String) -> String {
        let bad = CharacterSet(charactersIn: "/:*?\"<>|.\n\r")
        let clean = s.components(separatedBy: bad).joined(separator: " ")
            .trimmingCharacters(in: .whitespaces)
        return clean.isEmpty ? "未命名" : String(clean.prefix(60))
    }

    // MARK: 持久化

    private func load() {
        guard let data = try? Data(contentsOf: persistURL),
              let arr = try? JSONDecoder().decode([RecTask].self, from: data) else { return }
        tasks = arr
    }

    private func save() {
        if let data = try? JSONEncoder().encode(tasks) {
            try? data.write(to: persistURL, options: .atomic)
        }
    }

    // MARK: 通知

    private func pruneNotificationAuth() {
        let c = UNUserNotificationCenter.current()
        c.requestAuthorization(options: [.alert, .sound]) { _, _ in }
    }

    /// 通知授权状态（authorized/provisional = 可送达；denied/notDetermined = 会「哑」）
    func notificationStatus(completion: @escaping (String) -> Void) {
        UNUserNotificationCenter.current().getNotificationSettings { s in
            DispatchQueue.main.async {
                switch s.authorizationStatus {
                case .authorized, .provisional: completion("granted")
                case .denied: completion("denied")
                default: completion("undetermined")
                }
            }
        }
    }

    /// 发一条测试通知，让用户当场验证链路（权限被拒时系统会静默丢弃，所以要看授权状态）
    func sendTestNotification() {
        pruneNotificationAuth()
        notify(title: "测试通知 · 开台直播",
               body: "录制完成会在这里提醒你。如果看不到这条横幅，请到 系统设置 → 通知 → 开台直播 里开启「允许通知」。")
    }

    private func notify(title: String, body: String) {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = UNNotificationSound.default
        let req = UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)
        UNUserNotificationCenter.current().add(req)
    }
}

// URL 扩展：暂未用到（磁盘闸走 rootDir 的 volumeAvailableCapacity），
// 保留一个最小占位避免空 extension 告警

#endif
