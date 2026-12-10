// The windows macOS shows on screen for one app, front to back, with their bounds in points:
// the order a person sees, which Zotero itself can't report (a notice never takes the focus).
//   swift windows.swift Zotero  ->  [{"layer":0,"x":20,"y":57,"w":984,"h":625}, ...]
import CoreGraphics
import Foundation

let owner = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "Zotero"
let info =
  CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
  as? [[String: Any]] ?? []
var out: [[String: Int]] = []
for w in info where (w[kCGWindowOwnerName as String] as? String) == owner {
  let b = w[kCGWindowBounds as String] as? [String: Any] ?? [:]
  func n(_ k: String) -> Int { Int((b[k] as? NSNumber)?.doubleValue ?? -1) }
  out.append([
    "layer": (w[kCGWindowLayer as String] as? NSNumber)?.intValue ?? 0,
    "x": n("X"), "y": n("Y"), "w": n("Width"), "h": n("Height"),
  ])
}
let data = try JSONSerialization.data(withJSONObject: out)
print(String(data: data, encoding: .utf8) ?? "[]")
