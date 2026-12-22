import Cocoa
import WebKit

// Renders an SVG file via WebKit with true RGBA transparency at 1024x1024,
// both at full-bleed (1024x1024) and Apple HIG macOS Dock scale (824x824 centered in 1024x1024 with soft drop shadow).

final class SVGRasterizer: NSObject, WKNavigationDelegate {
    private var webView: WKWebView!
    private var done = false
    private var outputURL: URL!
    private var targetPx: Int = 1024

    func render(svgURL: URL, outPNG: URL, sizePx: Int, dockInset: Bool) throws {
        self.outputURL = outPNG
        self.targetPx = sizePx
        self.done = false

        let svgText = try String(contentsOf: svgURL, encoding: .utf8)
        let padPct = dockInset ? "9.765625%" : "0%" // 100 / 1024 = 9.765625% -> 824x824 Apple HIG Dock squircle
        let dockShadow = dockInset ? "filter: drop-shadow(0px 12px 16px rgba(0,0,0,0.36));" : ""

        let html = """
        <!doctype html>
        <html>
        <head>
        <meta charset="utf-8">
        <style>
          * { margin: 0; padding: 0; box-sizing: border-box; }
          html, body {
            width: \(sizePx)px;
            height: \(sizePx)px;
            background: transparent !important;
            overflow: hidden;
          }
          .wrap {
            width: 100%;
            height: 100%;
            padding: \(padPct);
            display: flex;
            align-items: center;
            justify-content: center;
          }
          .wrap svg {
            width: 100%;
            height: 100%;
            display: block;
            \(dockShadow)
          }
        </style>
        </head>
        <body><div class="wrap">\(svgText)</div></body>
        </html>
        """

        let config = WKWebViewConfiguration()
        // Use 1x point = 1px by scaling snapshotConfiguration
        webView = WKWebView(frame: NSRect(x: 0, y: 0, width: sizePx, height: sizePx), configuration: config)
        webView.navigationDelegate = self
        webView.setValue(false, forKey: "drawsBackground")
        webView.loadHTMLString(html, baseURL: svgURL.deletingLastPathComponent())

        let deadline = Date().addingTimeInterval(10.0)
        while !done && Date() < deadline {
            RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.02))
        }
        if !done {
            throw NSError(domain: "SVGRasterizer", code: 1, userInfo: [NSLocalizedDescriptionKey: "Timed out rendering \(svgURL.path)"])
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) {
            let snap = WKSnapshotConfiguration()
            snap.rect = NSRect(x: 0, y: 0, width: self.targetPx, height: self.targetPx)
            snap.snapshotWidth = NSNumber(value: self.targetPx)
            if #available(macOS 10.15, *) {
                snap.afterScreenUpdates = true
            }
            webView.takeSnapshot(with: snap) { image, err in
                defer { self.done = true }
                guard let img = image, err == nil else {
                    fputs("Snapshot error: \(String(describing: err))\n", stderr)
                    return
                }
                // Force exact pixel dimensions targetPx x targetPx RGBA
                guard let rep = NSBitmapImageRep(
                    bitmapDataPlanes: nil,
                    pixelsWide: self.targetPx,
                    pixelsHigh: self.targetPx,
                    bitsPerSample: 8,
                    samplesPerPixel: 4,
                    hasAlpha: true,
                    isPlanar: false,
                    colorSpaceName: .deviceRGB,
                    bytesPerRow: 0,
                    bitsPerPixel: 0
                ) else { return }

                NSGraphicsContext.saveGraphicsState()
                NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
                NSColor.clear.set()
                NSRect(x: 0, y: 0, width: self.targetPx, height: self.targetPx).fill()
                img.draw(in: NSRect(x: 0, y: 0, width: self.targetPx, height: self.targetPx))
                NSGraphicsContext.restoreGraphicsState()

                if let png = rep.representation(using: .png, properties: [:]) {
                    try? png.write(to: self.outputURL)
                }
            }
        }
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)

let args = CommandLine.arguments
guard args.count >= 4 else {
    fputs("Usage: build-app-icons.swift <input.svg> <output.png> <size> [--dock-inset]\n", stderr)
    exit(1)
}
let svgURL = URL(fileURLWithPath: args[1])
let outURL = URL(fileURLWithPath: args[2])
let size = Int(args[3]) ?? 1024
let dockInset = args.contains("--dock-inset")

let r = SVGRasterizer()
do {
    try r.render(svgURL: svgURL, outPNG: outURL, sizePx: size, dockInset: dockInset)
} catch {
    fputs("Error: \(error)\n", stderr)
    exit(1)
}
