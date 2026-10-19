import AppKit
import WebKit

/* ============ 软件内下载（2026-10-19，对齐 Windows 版 main.js 的 will-download 契约）============
 * 网页（index.html updDl）经原生桥发 {cmd:'download', url, mirror, name}，进度按
 * window.__onNativeDl(msg) 回推，字段与 Win 版完全一致，前端零平台分支：
 *   {phase:'start',    name, total, path:''}
 *   {phase:'progress', received, total, speed}          ← 500ms 节流
 *   {phase:'retry'}                                      ← 直连中断，已自动换镜像重来
 *   {phase:'done', state:'completed'|'error'|'cancelled'|'interrupted', path}
 * 对应 Win 版行为：落「下载」目录、重名自动 (2)、中断换 mirror 重试一次。
 * Mac 差异点：URLSessionDownloadTask（系统接管磁盘 IO），落盘后才搬到最终文件名 ——
 *   所以「重名 +2」在 didFinish 里做，Progress 回调里的 received/total 用响应头。 */
final class JpDownloadManager: NSObject, URLSessionDownloadDelegate {
    static let shared = JpDownloadManager()
    private var session: URLSession!
    private var task: URLSessionDownloadTask?
    private weak var webView: WKWebView?
    private var urlStr = ""
    private var mirrorStr = ""
    private var displayName = "JavPaco"
    private var triedMirror = false
    private var userCancelled = false
    private var finished = false
    /* 速度采样：上次上报的字节/时刻 */
    private var lastEmitAt = Date.distantPast
    private var lastBytes: Int64 = 0
    private var speedBps: Int64 = 0
    private var cbId = 0

    /// 与 AppDelegate.debugLog 同一份 /tmp/javpaco-mac-debug.log（排障要能对上时间线）
    private func debugLog(_ s: String) {
        let line = "[\(Date())] [dl] \(s)\n"
        print(line)
        if let h = FileHandle(forWritingAtPath: "/tmp/javpaco-mac-debug.log") {
            h.seekToEndOfFile(); h.write(line.data(using: .utf8)!); h.closeFile()
        }
    }

    override private init() {
        super.init()
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForResource = 3600
        cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
        session = URLSession(configuration: cfg, delegate: self, delegateQueue: nil)
    }

    /// 开始下载；返回 false = 参数不合法（回执错误给网页）
    func start(urlStr: String, mirrorStr: String, name: String, webView: WKWebView, cbId: Int) -> Bool {
        guard let u = URL(string: urlStr), let sch = u.scheme?.lowercased(), sch == "http" || sch == "https" else { return false }
        cancelInternal(quiet: true)
        self.webView = webView
        self.urlStr = urlStr
        self.mirrorStr = mirrorStr
        self.displayName = name.isEmpty ? "JavPaco" : name
        self.triedMirror = false
        self.cbId = cbId
        begin(urlStr: urlStr)
        return true
    }

    private func begin(urlStr: String) {
        guard let u = URL(string: urlStr) else { return }
        userCancelled = false
        finished = false
        lastBytes = 0
        speedBps = 0
        lastEmitAt = Date.distantPast
        let t = session.downloadTask(with: u)
        task = t
        t.resume()
    }

    /// 网页点「取消」
    func cancel() { cancelInternal(quiet: false) }
    private func cancelInternal(quiet: Bool) {
        userCancelled = true
        task?.cancel()
        task = nil
        if !quiet { emit(["phase": "done", "state": "cancelled"]) }
    }

    /* ---- JS 回推 ---- */
    private func emit(_ payload: [String: Any]) {
        guard let wv = webView,
              let d = try? JSONSerialization.data(withJSONObject: payload),
              let s = String(data: d, encoding: .utf8) else { return }
        DispatchQueue.main.async {
            wv.evaluateJavaScript("window.__onNativeDl && __onNativeDl(\(s))") { _, e in
                if let e { print("[dl] 回推失败: \(e.localizedDescription)") }
            }
        }
    }

    /* ---- 落盘目标：~/下载，重名自动 (2)(3)…（与 Win 版一致）---- */
    private func pickDest(suggested: String) -> URL {
        let dir = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
            ?? URL(fileURLWithPath: NSHomeDirectory() + "/Downloads")
        var base = displayName
        if suggested.isEmpty == false, suggested.hasSuffix(".dmg") || suggested.hasSuffix(".exe") || suggested.hasSuffix(".zip") {
            base = suggested            // 服务器给了更准确的文件名（带版本号）就优先
        }
        var candidate = dir.appendingPathComponent(base)
        var n = 2
        let ext = candidate.pathExtension
        let stem = candidate.deletingPathExtension().lastPathComponent
        while FileManager.default.fileExists(atPath: candidate.path) {
            candidate = dir.appendingPathComponent(ext.isEmpty ? "\(stem)(\(n))" : "\(stem)(\(n)).\(ext)")
            n += 1
        }
        return candidate
    }

    /* ---- URLSessionDownloadDelegate ---- */
    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64, totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        let now = Date()
        guard now.timeIntervalSince(lastEmitAt) >= 0.5 else { return }
        let dt = now.timeIntervalSince(lastEmitAt)
        if dt > 0 { speedBps = Int64(Double(totalBytesWritten - lastBytes) / dt) }
        lastBytes = totalBytesWritten
        lastEmitAt = now
        emit(["phase": "progress", "received": totalBytesWritten, "total": totalBytesExpectedToWrite, "speed": speedBps])
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        let suggested = downloadTask.response?.suggestedFilename ?? ""
        let dest = pickDest(suggested: suggested)
        do {
            try? FileManager.default.removeItem(at: dest)      // 竞态兜底：pickDest 之后又被占上
            try FileManager.default.moveItem(at: location, to: dest)
            finished = true
            debugLog("下载完成 → \(dest.path)")
            emit(["phase": "done", "state": "completed", "path": dest.path,
                  "received": FileManager.default.fileSize(atPath: dest.path) ?? 0])
        } catch {
            debugLog("下载落盘失败: \(error.localizedDescription)")
            emit(["phase": "done", "state": "error", "path": "", "error": "落盘失败：" + error.localizedDescription])
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        if finished { return }                                  // 成功路径已经收尾
        if error == nil { return }                              // 正常结束但没有文件（少见），按中断算
        let ns = error! as NSError
        if userCancelled || ns.code == NSURLErrorCancelled {
            emit(["phase": "done", "state": "cancelled"])
            return
        }
        /* 直连断了 → 换镜像重试一次（国内直连 github.com 典型断流；Win 版同一策略） */
        if !triedMirror, !mirrorStr.isEmpty,
           let mu = URL(string: mirrorStr), let sch = mu.scheme?.lowercased(), sch == "http" || sch == "https" {
            triedMirror = true
            debugLog("下载中断（\(ns.code)），换镜像重试: \(mirrorStr)")
            emit(["phase": "retry"])
            begin(urlStr: mirrorStr)
            return
        }
        debugLog("下载失败: \(ns.code) \(ns.localizedDescription)")
        emit(["phase": "done", "state": "interrupted", "error": ns.localizedDescription])
    }
}

/* 文件大小小工具（completed 回执里给个真实字节数） */
extension FileManager {
    func fileSize(atPath p: String) -> Int64? {
        let st = try? attributesOfItem(atPath: p)
        return st?[.size] as? Int64
    }
}
