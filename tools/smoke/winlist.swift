// 列出屏幕上的窗口（L4「窗口真的上屏」判据）。
// 用法：swift tools/smoke/winlist.swift [关键字]
// 为什么不用 osascript：System Events 需要「辅助功能」授权，多数机器上给不了（实测 -10004）；
// CGWindowListCopyWindowInfo 只要「屏幕录制」授权，而截图本来就需要它。
import CoreGraphics
import Foundation

let needle = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : ""
let opts: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
let list = (CGWindowListCopyWindowInfo(opts, kCGNullWindowID) as? [[String: Any]]) ?? []

var hits = 0
for w in list {
    let owner = (w[kCGWindowOwnerName as String] as? String) ?? "?"
    let name = (w[kCGWindowName as String] as? String) ?? ""
    let layer = (w[kCGWindowLayer as String] as? Int) ?? -1
    let num = (w[kCGWindowNumber as String] as? Int) ?? 0
    let b = (w[kCGWindowBounds as String] as? [String: Any]) ?? [:]
    let width = (b["Width"] as? Double) ?? 0
    let height = (b["Height"] as? Double) ?? 0
    if !needle.isEmpty && !owner.contains(needle) && !name.contains(needle) { continue }
    hits += 1
    print("id=\(num) owner=\(owner) name=\(name.isEmpty ? "-" : name) layer=\(layer) size=\(Int(width))x\(Int(height))")
}
if hits == 0 { print("（没有匹配的窗口）") }
