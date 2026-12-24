import CoreGraphics
import Foundation
// One line per change: time (ms), whose (own / Dock), layer, how clear, how many ordinary windows lie under it. No names.
let pid = Int(CommandLine.arguments[1])!, end = Date().addingTimeInterval(Double(CommandLine.arguments[2])!)
func all() -> [[String: Any]] { CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? [] }
let old = Set(all().compactMap { $0[kCGWindowNumber as String] as? Int })
var last: [Int: String] = [:]
while Date() < end && kill(pid_t(pid), 0) == 0 {
  let l = all(); var now: [Int: String] = [:]
  for (i, w) in l.enumerated() {
    let id = w[kCGWindowNumber as String] as? Int ?? 0, own = (w[kCGWindowOwnerPID as String] as? Int) == pid
    if !own && !((w[kCGWindowOwnerName as String] as? String) == "Dock" && !old.contains(id)) { continue }
    let under = l[(i+1)...].filter { ($0[kCGWindowLayer as String] as? Int) == 0 }.count
    now[id] = "\(own ? "own" : "Dock") \(id) layer \(w[kCGWindowLayer as String] ?? "?") alpha \(w[kCGWindowAlpha as String] ?? "?") over \(under)"
  }
  let t = Int(Date().timeIntervalSince1970 * 1000)
  for (id, s) in now where last[id] != s { print(t, s) }
  for id in last.keys where now[id] == nil { print(t, "gone", id) }
  last = now; fflush(stdout); usleep(3000)
}
