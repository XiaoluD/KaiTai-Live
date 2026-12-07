// 一起看·共享播放器画面的帧总线（从 main.swift 拆出，2026-12-07）
// 只依赖 Foundation/ImageIO；不认识 AppKit、WebKit 与任何 UI。
import Foundation
import CoreGraphics
import ImageIO

// MARK: - 一起看·共享播放器画面的帧总线
//
// mpv 画面在原生 NSView 的 layer.contents 上，WKWebView 里的 JS 完全看不到——
// getDisplayMedia 共享的是「整个屏幕/窗口」，还要系统录屏授权，不是玩家想看的
// 「房主正在播的那一路画面」。所以在 mpv 每帧渲染完的当口把像素编码成 JPEG，
// 由 127.0.0.1 的本地静态服务暴露成 /watchframe.jpg，WebView 侧用 <img> 拉帧
// 画到 canvas，再 captureStream() 交给 LiveKit 发布。
//
// 只绑 127.0.0.1，且只有本机前端能读；帧是直播画面，不落盘、不留历史。
final class WatchFrameBus {
    static let shared = WatchFrameBus()

    private let lock = NSLock()
    private var latest: Data?
    private var seq: UInt64 = 0
    private var lastPublish = Date.distantPast
    private var enabled = false

    /// 共享开关：关掉后 mpv 侧直接跳过编码，正常播放零额外开销。
    var isEnabled: Bool {
        get { lock.lock(); defer { lock.unlock() }; return enabled }
        set {
            lock.lock()
            enabled = newValue
            if !newValue { latest = nil }
            lock.unlock()
        }
    }

    /// 限流到 ~10fps：直播画面再高帧率意义不大，CPU 和带宽都省一半。
    private let minInterval: TimeInterval = 0.1

    /// mpv 渲染线程调用：有共享才编码。quality 0.55 / 原分辨率，1080p 一帧约 60–90KB。
    func publish(pixel mem: UnsafeMutableRawPointer, width: Int, height: Int, stride: Int) {
        let now = Date()
        lock.lock()
        guard enabled, now.timeIntervalSince(lastPublish) >= minInterval else {
            lock.unlock(); return
        }
        lastPublish = now
        lock.unlock()

        let bitmapInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue
            | CGBitmapInfo.byteOrder32Big.rawValue)
        guard let provider = CGDataProvider(dataInfo: nil, data: mem, size: stride * height,
                                            releaseData: { _, _, _ in }),
              let img = CGImage(width: width, height: height, bitsPerComponent: 8,
                                bitsPerPixel: 32, bytesPerRow: stride,
                                space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: bitmapInfo,
                                provider: provider, decode: nil, shouldInterpolate: true,
                                intent: .defaultIntent)
        else { return }
        let dest = NSMutableData()
        guard let jpeg = CGImageDestinationCreateWithData(dest as CFMutableData,
                                                          "public.jpeg" as CFString, 1, nil)
        else { return }
        CGImageDestinationAddImage(jpeg, img,
                                   [kCGImageDestinationLossyCompressionQuality: 0.55] as CFDictionary)
        guard CGImageDestinationFinalize(jpeg) else { return }

        lock.lock()
        self.latest = dest as Data
        self.seq &+= 1
        lock.unlock()
    }

    /// 本地 HTTP 服务调用：返回最近一帧 + 序号（前端据此判断是否新帧）。
    func snapshot() -> (Data, UInt64)? {
        lock.lock(); defer { lock.unlock() }
        guard let d = latest else { return nil }
        return (d, seq)
    }

    /// 停播 / 断流时清掉旧帧，避免成员看到上一任频道的定格画面。
    func clear() {
        lock.lock(); latest = nil; lock.unlock()
    }
}
