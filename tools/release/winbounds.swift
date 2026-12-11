// 读 App 主窗口的 CGWindow 编号与屏幕矩形（点）。
// 用途：真机截图。`screencapture -l <id>` 对 WKWebView + mpv 图层会失败
// （could not create image from window），所以改用「按窗口矩形截屏幕区域」。
// 输出: <windowId> <x> <y> <w> <h>（找不到时输出 -1 0 0 0 0）
import CoreGraphics
import Foundation

let opts: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
var found = false
if let list = CGWindowListCopyWindowInfo(opts, kCGNullWindowID) as? [[String: Any]] {
    for w in list {
        let owner = w[kCGWindowOwnerName as String] as? String ?? "?"
        guard owner == "开台直播" || owner.contains("KaiTai") else { continue }
        let layer = w[kCGWindowLayer as String] as? Int ?? -1
        guard layer == 0 else { continue }          // 只要主窗口层，跳过面板/悬浮层
        let num = w[kCGWindowNumber as String] as? Int ?? -1
        let b = w[kCGWindowBounds as String] as? [String: Any] ?? [:]
        let x = b["X"] as? Double ?? 0, y = b["Y"] as? Double ?? 0
        let wd = b["Width"] as? Double ?? 0, ht = b["Height"] as? Double ?? 0
        print("\(num) \(Int(x)) \(Int(y)) \(Int(wd)) \(Int(ht))")
        found = true
        break
    }
}
if !found { print("-1 0 0 0 0") }
