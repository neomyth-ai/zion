import Cocoa
import WebKit

final class ZionAppDelegate: NSObject, NSApplicationDelegate, WKUIDelegate, WKNavigationDelegate, WKDownloadDelegate {
    private var window: NSWindow!
    private var acknowledgementsWindow: NSWindow?
    private var webView: WKWebView!
    private var ownedServerProcess: Process?
    private var updateCheckTimer: Timer?
    private var stableChannelMenuItem: NSMenuItem?
    private var betaChannelMenuItem: NSMenuItem?
    private var updateCancelRequested = false
    private lazy var apiToken: String = resolveOrCreateApiToken()
    private var pendingDownloadDestinations: [ObjectIdentifier: URL] = [:]

    private func resolveActivePort() -> Int {
        let rtFile = (zionAppSupportDirectory() as NSString).appendingPathComponent("runtime.json")
        if let data = FileManager.default.contents(atPath: rtFile),
           let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let port = json["activePort"] as? Int, port > 0 {
            return port
        }
        return 5179
    }

    private func currentStudioURL() -> URL {
        let port = resolveActivePort()
        var comps = URLComponents(string: "http://127.0.0.1:\(port)/")!
        comps.queryItems = [URLQueryItem(name: "token", value: apiToken)]
        return comps.url!
    }

    private func currentHealthURL() -> URL {
        let port = resolveActivePort()
        return URL(string: "http://127.0.0.1:\(port)/api/agent/catalog")!
    }

    private func resolveOrCreateApiToken() -> String {
        let supportDir = zionAppSupportDirectory()
        let tokenFile = (supportDir as NSString).appendingPathComponent(".api_token")
        if let raw = try? String(contentsOfFile: tokenFile, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines),
           raw.count >= 32 {
            return raw
        }

        // Check macOS Keychain
        let findProc = Process()
        findProc.executableURL = URL(fileURLWithPath: "/usr/bin/security")
        findProc.arguments = ["find-generic-password", "-s", "ai.neomyth.zion", "-a", "local-api-token", "-w"]
        let outPipe = Pipe()
        findProc.standardOutput = outPipe
        findProc.standardError = Pipe()
        if (try? findProc.run()) != nil {
            findProc.waitUntilExit()
            if findProc.terminationStatus == 0 {
                let data = outPipe.fileHandleForReading.readDataToEndOfFile()
                if let kc = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
                   kc.count >= 32 {
                    try? kc.appending("\n").write(toFile: tokenFile, atomically: true, encoding: .utf8)
                    try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: tokenFile)
                    return kc
                }
            }
        }

        // Generate cryptographically secure 256-bit hex token
        var bytes = [UInt8](repeating: 0, count: 32)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        let generated = bytes.map { String(format: "%02x", $0) }.joined()

        let saveProc = Process()
        saveProc.executableURL = URL(fileURLWithPath: "/usr/bin/security")
        saveProc.arguments = ["add-generic-password", "-U", "-s", "ai.neomyth.zion", "-a", "local-api-token", "-w", generated]
        saveProc.standardOutput = Pipe()
        saveProc.standardError = Pipe()
        try? saveProc.run()
        saveProc.waitUntilExit()

        try? generated.appending("\n").write(toFile: tokenFile, atomically: true, encoding: .utf8)
        try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: tokenFile)
        return generated
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.appearance = NSAppearance(named: .darkAqua)
        syncPortableAgentToolsToAppSupport()
        buildMainMenu()
        buildMainWindow()
        bootServerIfNeededAndLoad()
        scheduleAutomaticUpdateChecks()
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !flag {
            window?.makeKeyAndOrderFront(nil)
        }
        return true
    }

    func applicationWillTerminate(_ notification: Notification) {
        updateCheckTimer?.invalidate()
        if let proc = ownedServerProcess, proc.isRunning {
            proc.terminate()
        }
    }

    // MARK: - Window & WebKit View Setup
    private func buildMainWindow() {
        let screenRect = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1512, height: 940)
        let w = min(1500, max(1180, screenRect.width * 0.92))
        let h = min(940, max(760, screenRect.height * 0.92))
        let rect = NSRect(
            x: screenRect.midX - w / 2,
            y: screenRect.midY - h / 2,
            width: w,
            height: h
        )

        window = NSWindow(
            contentRect: rect,
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        window.title = "ZION — 3D Cinema Camera & Previz Lab"
        window.minSize = NSSize(width: 1080, height: 700)
        window.backgroundColor = NSColor(calibratedRed: 0.043, green: 0.055, blue: 0.086, alpha: 1.0)
        window.titlebarAppearsTransparent = false
        window.isReleasedWhenClosed = false

        let config = WKWebViewConfiguration()
        config.applicationNameForUserAgent = "ZionMacApp/4.1"
        config.mediaTypesRequiringUserActionForPlayback = []
        config.preferences.setValue(true, forKey: "allowFileAccessFromFileURLs")

        let tokenInjection = WKUserScript(
            source: "window.__ZION_API_TOKEN__ = \"\(apiToken)\";",
            injectionTime: .atDocumentStart,
            forMainFrameOnly: false
        )
        config.userContentController.addUserScript(tokenInjection)

        webView = WKWebView(frame: window.contentView!.bounds, configuration: config)
        webView.autoresizingMask = [.width, .height]
        webView.uiDelegate = self
        webView.navigationDelegate = self
        webView.setValue(false, forKey: "drawsBackground")

        window.contentView?.addSubview(webView)
        window.makeKeyAndOrderFront(nil)
    }

    // MARK: - Embedded Production Server Boot
    private func isServerHealthy(completion: @escaping (Bool) -> Void) {
        var req = URLRequest(url: currentHealthURL())
        req.timeoutInterval = 1.0
        req.setValue(apiToken, forHTTPHeaderField: "X-Zion-Token")
        URLSession.shared.dataTask(with: req) { _, resp, _ in
            if let http = resp as? HTTPURLResponse, (200...299).contains(http.statusCode) {
                completion(true)
            } else {
                completion(false)
            }
        }.resume()
    }

    private func resolveNodeBinary() -> String? {
        let candidates = [
            "/usr/local/bin/node",
            "/opt/homebrew/bin/node",
            "/usr/bin/node"
        ]
        for c in candidates where FileManager.default.isExecutableFile(atPath: c) {
            return c
        }
        return nil
    }

    private func bootServerIfNeededAndLoad() {
        isServerHealthy { [weak self] alive in
            guard let self = self else { return }
            if alive {
                DispatchQueue.main.async {
                    self.webView.load(URLRequest(url: self.currentStudioURL()))
                }
                return
            }

            DispatchQueue.main.async {
                self.startEmbeddedNodeServer()
            }
        }
    }

    private func startEmbeddedNodeServer() {
        guard let nodeBin = resolveNodeBinary() else {
            let alert = NSAlert()
            alert.messageText = "Node.js Runtime Required"
            alert.informativeText = "Zion requires Node.js (/usr/local/bin/node or /opt/homebrew/bin/node) to run its local studio server. Video encoding uses native macOS AVFoundation / VideoToolbox (no FFmpeg required).\n\nInstall via Homebrew:\nbrew install node"
            alert.alertStyle = .warning
            alert.runModal()
            return
        }

        let resPath = Bundle.main.resourcePath ?? ""
        let serverScript = (resPath as NSString).appendingPathComponent("app/server.mjs")

        guard FileManager.default.fileExists(atPath: serverScript) else {
            let alert = NSAlert()
            alert.messageText = "Zion Bundle Incomplete"
            alert.informativeText = "Embedded server not found at \(serverScript)."
            alert.alertStyle = .critical
            alert.runModal()
            return
        }

        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: nodeBin)
        proc.arguments = [serverScript]

        var env = ProcessInfo.processInfo.environment
        env["PATH"] = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
        env["ZION_API_TOKEN"] = apiToken
        proc.environment = env

        let logDir = (NSHomeDirectory() as NSString).appendingPathComponent("Library/Logs")
        try? FileManager.default.createDirectory(atPath: logDir, withIntermediateDirectories: true)
        let logFile = (logDir as NSString).appendingPathComponent("ZionCameraLab.log")
        FileManager.default.createFile(atPath: logFile, contents: nil)
        if let fh = FileHandle(forWritingAtPath: logFile) {
            fh.seekToEndOfFile()
            proc.standardOutput = fh
            proc.standardError = fh
        }

        do {
            try proc.run()
            self.ownedServerProcess = proc
            pollUntilReady(attemptsLeft: 30)
        } catch {
            let alert = NSAlert()
            alert.messageText = "Failed to Start Zion Server"
            alert.informativeText = error.localizedDescription
            alert.runModal()
        }
    }

    private func pollUntilReady(attemptsLeft: Int) {
        isServerHealthy { [weak self] alive in
            guard let self = self else { return }
            if alive {
                DispatchQueue.main.async {
                    self.webView.load(URLRequest(url: self.currentStudioURL()))
                }
            } else if attemptsLeft > 0 {
                DispatchQueue.global().asyncAfter(deadline: .now() + 0.25) {
                    self.pollUntilReady(attemptsLeft: attemptsLeft - 1)
                }
            } else {
                DispatchQueue.main.async {
                    self.webView.load(URLRequest(url: self.currentStudioURL()))
                }
            }
        }
    }

    // MARK: - WKUIDelegate (Native File Upload Sheet & Alerts)
    func webView(
        _ webView: WKWebView,
        runOpenPanelWith parameters: WKOpenPanelParameters,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping ([URL]?) -> Void
    ) {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.prompt = "Import into Zion"
        panel.beginSheetModal(for: window) { response in
            if response == .OK {
                completionHandler(panel.urls)
            } else {
                completionHandler(nil)
            }
        }
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptAlertPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping () -> Void
    ) {
        let alert = NSAlert()
        alert.messageText = "Zion"
        alert.informativeText = message
        alert.beginSheetModal(for: window) { _ in completionHandler() }
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (Bool) -> Void
    ) {
        let alert = NSAlert()
        alert.messageText = "Confirm"
        alert.informativeText = message
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Cancel")
        alert.beginSheetModal(for: window) { resp in
            completionHandler(resp == .alertFirstButtonReturn)
        }
    }

    // MARK: - WKNavigationDelegate & WKDownloadDelegate (Save As for Sandbox MP4 / .zion.json)
    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        preferences: WKWebpagePreferences,
        decisionHandler: @escaping (WKNavigationActionPolicy, WKWebpagePreferences) -> Void
    ) {
        if navigationAction.shouldPerformDownload {
            decisionHandler(.download, preferences)
            return
        }
        decisionHandler(.allow, preferences)
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationResponse: WKNavigationResponse,
        decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
    ) {
        if !navigationResponse.canShowMIMEType {
            decisionHandler(.download)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(
        _ download: WKDownload,
        decideDestinationUsing response: URLResponse,
        suggestedFilename: String,
        completionHandler: @escaping (URL?) -> Void
    ) {
        let savePanel = NSSavePanel()
        savePanel.nameFieldStringValue = suggestedFilename
        savePanel.canCreateDirectories = true
        savePanel.beginSheetModal(for: window) { res in
            if res == .OK, let dest = savePanel.url {
                try? FileManager.default.removeItem(at: dest)
                self.pendingDownloadDestinations[ObjectIdentifier(download)] = dest
                completionHandler(dest)
            } else {
                completionHandler(nil)
            }
        }
    }

    func downloadDidFinish(_ download: WKDownload) {
        if let dest = pendingDownloadDestinations.removeValue(forKey: ObjectIdentifier(download)) {
            NSWorkspace.shared.activateFileViewerSelecting([dest])
        }
    }

    // MARK: - Menu Actions
    @objc private func reloadStudio() {
        webView.reload()
    }

    @objc private func openInExternalBrowser() {
        NSWorkspace.shared.open(currentStudioURL())
    }

    private func zionAppSupportDirectory() -> String {
        let dir = (NSHomeDirectory() as NSString).appendingPathComponent("Library/Application Support/Zion")
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        return dir
    }

    private struct WorkspaceResolution {
        let workspaceRoot: String
        let projectsRoot: String
        let source: String
        let missingSavedRoot: String?
    }

    private func deriveProjectsRoot(from rawDir: String) -> (workspace: String, projects: String) {
        let fm = FileManager.default
        let dir = (rawDir as NSString).standardizingPath
        if (dir as NSString).lastPathComponent == "projects" {
            let parent = (dir as NSString).deletingLastPathComponent
            if fm.fileExists(atPath: (parent as NSString).appendingPathComponent("package.json")) {
                return (parent, dir)
            }
        }
        let projSub = (dir as NSString).appendingPathComponent("projects")
        if fm.fileExists(atPath: projSub) || fm.fileExists(atPath: (dir as NSString).appendingPathComponent("package.json")) {
            return (dir, projSub)
        }
        return (dir, dir)
    }

    private func resolveWorkspaceResolution() -> WorkspaceResolution {
        let fm = FileManager.default
        let env = ProcessInfo.processInfo.environment

        // 1. ZION_HOME env var
        if let zHome = env["ZION_HOME"]?.trimmingCharacters(in: .whitespacesAndNewlines), !zHome.isEmpty {
            let expanded = (zHome as NSString).expandingTildeInPath
            if !fm.fileExists(atPath: expanded) {
                return WorkspaceResolution(
                    workspaceRoot: expanded,
                    projectsRoot: (expanded as NSString).appendingPathComponent("projects"),
                    source: "ZION_HOME (missing)",
                    missingSavedRoot: expanded
                )
            }
            let derived = deriveProjectsRoot(from: expanded)
            return WorkspaceResolution(workspaceRoot: derived.workspace, projectsRoot: derived.projects, source: "ZION_HOME", missingSavedRoot: nil)
        }

        // 2. Saved workspaceRoot in ~/Library/Application Support/Zion/config.json (or legacy settings.json)
        let supportDir = zionAppSupportDirectory()
        for (fileName, label) in [("config.json", "config.json"), ("settings.json", "settings.json")] {
            let cfgPath = (supportDir as NSString).appendingPathComponent(fileName)
            if let data = fm.contents(atPath: cfgPath),
               let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                let rawSaved = (json["workspaceRoot"] as? String) ?? (json["projectsRoot"] as? String)
                if let configured = rawSaved?.trimmingCharacters(in: .whitespacesAndNewlines), !configured.isEmpty {
                    let expanded = (configured as NSString).expandingTildeInPath
                    if !fm.fileExists(atPath: expanded) {
                        return WorkspaceResolution(
                            workspaceRoot: expanded,
                            projectsRoot: expanded,
                            source: "\(label) (missing)",
                            missingSavedRoot: expanded
                        )
                    }
                    let derived = deriveProjectsRoot(from: expanded)
                    return WorkspaceResolution(workspaceRoot: derived.workspace, projectsRoot: derived.projects, source: label, missingSavedRoot: nil)
                }
            }
        }

        // 3. Google Drive All Repos/Zion
        let cloudDir = (NSHomeDirectory() as NSString).appendingPathComponent("Library/CloudStorage")
        if let entries = try? fm.contentsOfDirectory(atPath: cloudDir).sorted() {
            let gdrives = entries.filter { $0.hasPrefix("GoogleDrive-") }
            for gd in gdrives {
                let allRepos = (((cloudDir as NSString).appendingPathComponent(gd) as NSString).appendingPathComponent("My Drive/NeoMyth.ai/All Repos/Zion"))
                if fm.fileExists(atPath: allRepos) {
                    let derived = deriveProjectsRoot(from: allRepos)
                    return WorkspaceResolution(workspaceRoot: derived.workspace, projectsRoot: derived.projects, source: "default (All Repos/Zion)", missingSavedRoot: nil)
                }
            }
        }

        // 5. Fallback ~/Movies/Zion Camera Lab
        let defaultMovies = (NSHomeDirectory() as NSString).appendingPathComponent("Movies/Zion Camera Lab")
        try? fm.createDirectory(atPath: defaultMovies, withIntermediateDirectories: true)
        return WorkspaceResolution(workspaceRoot: defaultMovies, projectsRoot: defaultMovies, source: "default (~/Movies/Zion Camera Lab)", missingSavedRoot: nil)
    }

    private func resolveActiveProjectsFolder() -> String {
        let res = resolveWorkspaceResolution()
        if res.missingSavedRoot == nil {
            try? FileManager.default.createDirectory(atPath: res.projectsRoot, withIntermediateDirectories: true)
        }
        return res.projectsRoot
    }

    private func syncPortableAgentToolsToAppSupport() {
        let fm = FileManager.default
        let supportDir = zionAppSupportDirectory()
        guard let resPath = Bundle.main.resourcePath else { return }

        let cliDir = (supportDir as NSString).appendingPathComponent("cli")
        let mcpDir = (supportDir as NSString).appendingPathComponent("mcp")
        let sharedDir = (supportDir as NSString).appendingPathComponent("src/shared")
        try? fm.createDirectory(atPath: cliDir, withIntermediateDirectories: true)
        try? fm.createDirectory(atPath: mcpDir, withIntermediateDirectories: true)
        try? fm.createDirectory(atPath: sharedDir, withIntermediateDirectories: true)

        let copies: [(String, String, Bool)] = [
            ((resPath as NSString).appendingPathComponent("app/cli/zion.mjs"), (cliDir as NSString).appendingPathComponent("zion.mjs"), true),
            ((resPath as NSString).appendingPathComponent("app/mcp/zion-mcp-server.mjs"), (mcpDir as NSString).appendingPathComponent("zion-mcp-server.mjs"), true),
            ((resPath as NSString).appendingPathComponent("app/src/shared/crowdVariance.mjs"), (sharedDir as NSString).appendingPathComponent("crowdVariance.mjs"), false),
            ((resPath as NSString).appendingPathComponent("app/docs/AGENT_GUIDE.md"), (supportDir as NSString).appendingPathComponent("AGENT_GUIDE.md"), false)
        ]

        for (src, dst, executable) in copies where fm.fileExists(atPath: src) {
            try? fm.removeItem(atPath: dst)
            try? fm.copyItem(atPath: src, toPath: dst)
            if executable {
                try? fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: dst)
            }
        }

        let runtimeMeta: [String: Any] = [
            "appResourcesDir": resPath,
            "updatedAt": ISO8601DateFormatter().string(from: Date())
        ]
        if let rtData = try? JSONSerialization.data(withJSONObject: runtimeMeta, options: [.prettyPrinted]) {
            let rtFile = (supportDir as NSString).appendingPathComponent("runtime.json")
            try? rtData.write(to: URL(fileURLWithPath: rtFile))
        }
    }

    @objc private func openProjectsFolderInFinder() {
        let res = resolveWorkspaceResolution()
        if let missing = res.missingSavedRoot {
            let alert = NSAlert()
            alert.alertStyle = .warning
            alert.messageText = "Saved Workspace Folder Not Found"
            alert.informativeText = "Zion's saved workspace folder is missing on disk:\n\(missing)\n\nChoose your Zion workspace or projects folder so existing productions stay visible."
            alert.addButton(withTitle: "Choose Folder…")
            alert.addButton(withTitle: "Cancel")
            alert.beginSheetModal(for: window) { [weak self] resp in
                if resp == .alertFirstButtonReturn {
                    self?.chooseProjectsFolder()
                }
            }
            return
        }
        let target = resolveActiveProjectsFolder()
        NSWorkspace.shared.open(URL(fileURLWithPath: target))
    }

    @objc private func chooseProjectsFolder() {
        let panel = NSOpenPanel()
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.canCreateDirectories = true
        panel.allowsMultipleSelection = false
        let currentRes = resolveWorkspaceResolution()
        if currentRes.missingSavedRoot == nil && FileManager.default.fileExists(atPath: currentRes.workspaceRoot) {
            panel.directoryURL = URL(fileURLWithPath: currentRes.workspaceRoot)
        } else {
            panel.directoryURL = URL(fileURLWithPath: NSHomeDirectory())
        }
        panel.prompt = "Set Workspace Folder"
        panel.beginSheetModal(for: window) { [weak self] resp in
            guard let self = self, resp == .OK, let url = panel.url else { return }
            let supportDir = self.zionAppSupportDirectory()
            let configFile = (supportDir as NSString).appendingPathComponent("config.json")
            let settingsFile = (supportDir as NSString).appendingPathComponent("settings.json")
            var obj: [String: Any] = [:]
            for existingPath in [settingsFile, configFile] {
                if let existing = FileManager.default.contents(atPath: existingPath),
                   let parsed = try? JSONSerialization.jsonObject(with: existing) as? [String: Any] {
                    for (k, v) in parsed { obj[k] = v }
                }
            }
            let derived = self.deriveProjectsRoot(from: url.path)
            obj["workspaceRoot"] = derived.workspace
            obj["projectsRoot"] = derived.projects
            obj["updatedAt"] = ISO8601DateFormatter().string(from: Date())
            if let out = try? JSONSerialization.data(withJSONObject: obj, options: [.prettyPrinted]) {
                try? out.write(to: URL(fileURLWithPath: configFile))
                try? out.write(to: URL(fileURLWithPath: settingsFile))
            }
            self.webView.reload()
        }
    }

    @objc private func installCommandLineTool() {
        syncPortableAgentToolsToAppSupport()
        let cliPath = (zionAppSupportDirectory() as NSString).appendingPathComponent("cli/zion.mjs")
        let usrLocalBin = "/usr/local/bin"
        let usrLocalTarget = "/usr/local/bin/zion"
        let fm = FileManager.default

        var installedPath: String? = nil
        if fm.isWritableFile(atPath: usrLocalBin) {
            try? fm.removeItem(atPath: usrLocalTarget)
            if (try? fm.createSymbolicLink(atPath: usrLocalTarget, withDestinationPath: cliPath)) != nil {
                installedPath = usrLocalTarget
            }
        }
        if installedPath == nil {
            let localBin = (NSHomeDirectory() as NSString).appendingPathComponent(".local/bin")
            try? fm.createDirectory(atPath: localBin, withIntermediateDirectories: true)
            let localTarget = (localBin as NSString).appendingPathComponent("zion")
            try? fm.removeItem(atPath: localTarget)
            if (try? fm.createSymbolicLink(atPath: localTarget, withDestinationPath: cliPath)) != nil {
                installedPath = localTarget
            }
        }

        let alert = NSAlert()
        alert.messageText = "Zion Command-Line Tool Installed"
        if installedPath == usrLocalTarget {
            alert.informativeText = "Linked `zion` to:\n\(usrLocalTarget) → \(cliPath)\n\nRun `zion --help` in Terminal anytime."
        } else {
            let cmd = "sudo ln -sf \"\(cliPath)\" /usr/local/bin/zion"
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(cmd, forType: .string)
            alert.informativeText = "Installed CLI at:\n\(installedPath ?? cliPath)\n\nTo add `/usr/local/bin/zion` globally, a symlink command has been copied to your Clipboard:\n\(cmd)"
        }
        alert.beginSheetModal(for: window, completionHandler: nil)
    }

    @objc private func connectAiAgent() {
        syncPortableAgentToolsToAppSupport()
        let nodeBin = resolveNodeBinary() ?? "/opt/homebrew/bin/node"
        let mcpPath = (zionAppSupportDirectory() as NSString).appendingPathComponent("mcp/zion-mcp-server.mjs")

        let claudeDir = (NSHomeDirectory() as NSString).appendingPathComponent("Library/Application Support/Claude")
        try? FileManager.default.createDirectory(atPath: claudeDir, withIntermediateDirectories: true)
        let claudeConfigFile = (claudeDir as NSString).appendingPathComponent("claude_desktop_config.json")

        var rootObj: [String: Any] = [:]
        if let data = FileManager.default.contents(atPath: claudeConfigFile),
           let parsed = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            rootObj = parsed
        }
        var servers = (rootObj["mcpServers"] as? [String: Any]) ?? [:]
        let zionEntry: [String: Any] = [
            "command": nodeBin,
            "args": [mcpPath]
        ]
        servers["zion"] = zionEntry
        rootObj["mcpServers"] = servers

        if let outData = try? JSONSerialization.data(withJSONObject: rootObj, options: [.prettyPrinted, .sortedKeys]) {
            try? outData.write(to: URL(fileURLWithPath: claudeConfigFile))
        }

        let snippetObj: [String: Any] = ["mcpServers": ["zion": zionEntry]]
        let snippetStr: String
        if let sData = try? JSONSerialization.data(withJSONObject: snippetObj, options: [.prettyPrinted, .sortedKeys]),
           let str = String(data: sData, encoding: .utf8) {
            snippetStr = str
        } else {
            snippetStr = "{\"mcpServers\":{\"zion\":{\"command\":\"\(nodeBin)\",\"args\":[\"\(mcpPath)\"]}}}"
        }

        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(snippetStr, forType: .string)

        let alert = NSAlert()
        alert.messageText = "AI Agent Connected to Zion"
        alert.informativeText = "Registered Zion MCP server in Claude Desktop:\n\(claudeConfigFile)\n\nThe universal MCP JSON snippet has also been copied to your Clipboard for Claude Code, Cursor, or other MCP clients. Restart your AI client once to activate `zion` tools and the `zion://guide` resource."
        alert.beginSheetModal(for: window, completionHandler: nil)
    }

    @objc private func showAboutPanel() {
        let shortVer = (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "4.1.0"
        let buildVer = (Bundle.main.infoDictionary?["CFBundleVersion"] as? String) ?? shortVer
        let res = resolveWorkspaceResolution()
        let wsStatus = res.missingSavedRoot != nil ? "MISSING (\(res.workspaceRoot))" : res.workspaceRoot
        let credits = NSAttributedString(
            string: "3D Cinema Camera, Blocking & Previz Lab\nWorkspace: \(wsStatus) [\(res.source)]\nLicence-clean AVFoundation / VideoToolbox Engine · NeoMyth.ai",
            attributes: [
                .font: NSFont.systemFont(ofSize: 11.0),
                .foregroundColor: NSColor.secondaryLabelColor
            ]
        )
        NSApp.orderFrontStandardAboutPanel(options: [
            .applicationName: Bundle.main.infoDictionary?["CFBundleDisplayName"] as? String ?? "Zion",
            .applicationVersion: shortVer,
            .version: buildVer,
            .credits: credits
        ])
    }

    @objc private func showAcknowledgementsWindow() {
        if let existing = acknowledgementsWindow {
            existing.makeKeyAndOrderFront(nil)
            return
        }

        let resPath = Bundle.main.resourcePath ?? ""
        let candidates = [
            (resPath as NSString).appendingPathComponent("THIRD_PARTY.md"),
            (resPath as NSString).appendingPathComponent("app/THIRD_PARTY.md"),
            ((FileManager.default.currentDirectoryPath) as NSString).appendingPathComponent("THIRD_PARTY.md")
        ]
        var bodyText = "Zion — Third-Party Notices & Acknowledgements\n\nZion uses Apple macOS AVFoundation / VideoToolbox for licence-clean H.264 and ProRes 422 video encoding (zero GPL / zero libx264)."
        for path in candidates where FileManager.default.fileExists(atPath: path) {
            if let loaded = try? String(contentsOfFile: path, encoding: .utf8), !loaded.isEmpty {
                bodyText = loaded
                break
            }
        }

        let ackWin = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 720, height: 520),
            styleMask: [.titled, .closable, .resizable, .miniaturizable],
            backing: .buffered,
            defer: false
        )
        ackWin.title = "Zion — Third-Party Notices & Acknowledgements"
        ackWin.minSize = NSSize(width: 520, height: 360)
        ackWin.isReleasedWhenClosed = false
        ackWin.center()

        let scroll = NSScrollView(frame: ackWin.contentView!.bounds)
        scroll.autoresizingMask = [.width, .height]
        scroll.hasVerticalScroller = true
        scroll.borderType = .noBorder

        let textView = NSTextView(frame: scroll.bounds)
        textView.autoresizingMask = [.width]
        textView.isEditable = false
        textView.isSelectable = true
        textView.textContainerInset = NSSize(width: 20, height: 18)
        textView.backgroundColor = NSColor(calibratedRed: 0.055, green: 0.068, blue: 0.102, alpha: 1.0)
        textView.textColor = NSColor(calibratedWhite: 0.92, alpha: 1.0)
        textView.font = NSFont.monospacedSystemFont(ofSize: 12.0, weight: .regular)
        textView.string = bodyText

        scroll.documentView = textView
        ackWin.contentView?.addSubview(scroll)
        acknowledgementsWindow = ackWin
        ackWin.makeKeyAndOrderFront(nil)
    }

    // MARK: - EdDSA Appcast Auto-Updater (A0.5: Stable / Beta, Launch + 24h, Never Mid-Export)
    private func currentStateURL() -> URL {
        let port = resolveActivePort()
        return URL(string: "http://127.0.0.1:\(port)/api/agent/state")!
    }

    private func resolveUpdateChannel() -> String {
        if let envCh = ProcessInfo.processInfo.environment["ZION_UPDATE_CHANNEL"], !envCh.isEmpty {
            return envCh.lowercased() == "beta" ? "beta" : "stable"
        }
        let settingsFile = (zionAppSupportDirectory() as NSString).appendingPathComponent("settings.json")
        if let data = FileManager.default.contents(atPath: settingsFile),
           let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let ch = json["updateChannel"] as? String {
            return ch.lowercased() == "beta" ? "beta" : "stable"
        }
        let bundleId = Bundle.main.bundleIdentifier ?? ""
        return bundleId.hasSuffix(".test") ? "beta" : "stable"
    }

    private func persistUpdateChannel(_ channel: String) {
        let settingsFile = (zionAppSupportDirectory() as NSString).appendingPathComponent("settings.json")
        var obj: [String: Any] = [:]
        if let existing = FileManager.default.contents(atPath: settingsFile),
           let parsed = try? JSONSerialization.jsonObject(with: existing) as? [String: Any] {
            obj = parsed
        }
        obj["updateChannel"] = channel
        obj["updatedAt"] = ISO8601DateFormatter().string(from: Date())
        if let out = try? JSONSerialization.data(withJSONObject: obj, options: [.prettyPrinted]) {
            try? out.write(to: URL(fileURLWithPath: settingsFile))
        }
        refreshChannelMenuCheckmarks()
    }

    private func refreshChannelMenuCheckmarks() {
        let ch = resolveUpdateChannel()
        stableChannelMenuItem?.state = (ch == "stable") ? .on : .off
        betaChannelMenuItem?.state = (ch == "beta") ? .on : .off
    }

    @objc private func selectStableChannel() {
        persistUpdateChannel("stable")
    }

    @objc private func selectBetaChannel() {
        persistUpdateChannel("beta")
    }

    private func resolveAppcastFeedURL() -> URL? {
        if let envFeed = ProcessInfo.processInfo.environment["ZION_APPCAST_URL"],
           let u = URL(string: envFeed) {
            return u
        }
        let settingsFile = (zionAppSupportDirectory() as NSString).appendingPathComponent("settings.json")
        if let data = FileManager.default.contents(atPath: settingsFile),
           let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let custom = json["appcastUrl"] as? String,
           let u = URL(string: custom) {
            return u
        }
        if let plistFeed = Bundle.main.infoDictionary?["SUFeedURL"] as? String,
           let u = URL(string: plistFeed) {
            return u
        }
        return nil
    }

    private func resolveEdDSAPublicKey() -> String {
        if let envKey = ProcessInfo.processInfo.environment["ZION_EDDSA_PUBLIC_KEY"], !envKey.isEmpty {
            return envKey
        }
        return (Bundle.main.infoDictionary?["SUPublicEDKey"] as? String) ?? ""
    }

    private func scheduleAutomaticUpdateChecks() {
        // 1. Check shortly after launch (never mid-export)
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + 4.0) { [weak self] in
            self?.performUpdateCheck(userInitiated: false)
        }
        // 2. Check every 24 hours (86,400 s)
        updateCheckTimer = Timer.scheduledTimer(withTimeInterval: 86_400, repeats: true) { [weak self] _ in
            DispatchQueue.global(qos: .utility).async {
                self?.performUpdateCheck(userInitiated: false)
            }
        }
    }

    @objc private func checkForUpdatesMenuAction() {
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            self?.performUpdateCheck(userInitiated: true)
        }
    }

    private func performUpdateCheck(userInitiated: Bool) {
        if !userInitiated && ZionUpdater.isExportInProgress(stateURL: currentStateURL(), apiToken: apiToken) {
            return
        }
        guard let feedURL = resolveAppcastFeedURL() else { return }
        let currentVer = (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "4.1.0"
        let channel = resolveUpdateChannel()

        do {
            if let item = try ZionUpdater.findLatestUpdate(
                feedURL: feedURL,
                currentVersion: currentVer,
                channel: channel
            ) {
                DispatchQueue.main.async {
                    self.presentUpdateReleaseNotesSheet(item: item, currentVersion: currentVer)
                }
            } else if userInitiated {
                DispatchQueue.main.async {
                    let alert = NSAlert()
                    alert.messageText = "Zion \(currentVer) Is Up to Date"
                    alert.informativeText = "You are running the latest version on the \(channel) channel."
                    alert.beginSheetModal(for: self.window, completionHandler: nil)
                }
            }
        } catch {
            if userInitiated {
                DispatchQueue.main.async {
                    let alert = NSAlert()
                    alert.messageText = "Update Check Unavailable"
                    alert.informativeText = "Could not reach the update feed (\(feedURL.absoluteString)):\n\(error.localizedDescription)"
                    alert.beginSheetModal(for: self.window, completionHandler: nil)
                }
            }
        }
    }

    private func presentUpdateReleaseNotesSheet(item: ZionAppcastItem, currentVersion: String) {
        let alert = NSAlert()
        let badge = item.channel.uppercased()
        alert.messageText = "Zion \(item.effectiveShortVersion) Available (\(badge))"
        alert.informativeText = "Installed version: \(currentVersion)\n\nRelease Notes:"

        let scroll = NSScrollView(frame: NSRect(x: 0, y: 0, width: 440, height: 150))
        scroll.hasVerticalScroller = true
        scroll.borderType = .bezelBorder
        let notesView = NSTextView(frame: scroll.bounds)
        notesView.isEditable = false
        notesView.isSelectable = true
        notesView.font = NSFont.systemFont(ofSize: 12.0)
        notesView.textContainerInset = NSSize(width: 10, height: 8)
        notesView.string = item.releaseNotes.isEmpty ? "Bug fixes and improvements." : item.releaseNotes
        scroll.documentView = notesView
        alert.accessoryView = scroll

        alert.addButton(withTitle: "Install & Relaunch")
        alert.addButton(withTitle: "Later")

        alert.beginSheetModal(for: window) { [weak self] resp in
            guard let self = self, resp == .alertFirstButtonReturn else { return }
            self.startVerifiedUpdateInstall(item: item)
        }
    }

    private func startVerifiedUpdateInstall(item: ZionAppcastItem) {
        updateCancelRequested = false
        let pubKey = resolveEdDSAPublicKey()
        let supportDir = zionAppSupportDirectory()
        let stateURL = currentStateURL()
        let tok = apiToken
        let targetApp = Bundle.main.bundleURL

        let waitAlert = NSAlert()
        waitAlert.messageText = "Installing Zion \(item.effectiveShortVersion)…"
        waitAlert.informativeText = "Verifying EdDSA signature. If an export is currently running, Zion will wait for the export to finish before relaunching."
        waitAlert.addButton(withTitle: "Cancel Update")

        var sheetOpen = true
        waitAlert.beginSheetModal(for: window) { [weak self] _ in
            sheetOpen = false
            self?.updateCancelRequested = true
        }

        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self = self else { return }
            do {
                let result = try ZionUpdater.downloadVerifyAndInstall(
                    item: item,
                    publicKeyBase64: pubKey,
                    targetAppURL: targetApp,
                    supportDir: supportDir,
                    stateURL: stateURL,
                    apiToken: tok,
                    waitForExport: true,
                    isCancelled: { [weak self] in self?.updateCancelRequested ?? true }
                )
                DispatchQueue.main.async {
                    if sheetOpen, let sheetWin = waitAlert.window.sheetParent {
                        sheetWin.endSheet(waitAlert.window)
                    }
                    if (result["installed"] as? Bool) == true {
                        ZionUpdater.relaunchApplication(
                            at: targetApp,
                            currentPID: ProcessInfo.processInfo.processIdentifier
                        )
                    }
                }
            } catch {
                DispatchQueue.main.async {
                    if sheetOpen, let sheetWin = waitAlert.window.sheetParent {
                        sheetWin.endSheet(waitAlert.window)
                    }
                    let errAlert = NSAlert()
                    errAlert.messageText = "Update Verification Failed"
                    errAlert.informativeText = error.localizedDescription
                    errAlert.alertStyle = .warning
                    errAlert.beginSheetModal(for: self.window, completionHandler: nil)
                }
            }
        }
    }

    private func buildMainMenu() {
        let mainMenu = NSMenu()

        // 1. App Menu
        let appMenuItem = NSMenuItem()
        mainMenu.addItem(appMenuItem)
        let appMenu = NSMenu()
        let aboutItem = NSMenuItem(title: "About Zion", action: #selector(showAboutPanel), keyEquivalent: "")
        aboutItem.target = self
        appMenu.addItem(aboutItem)
        let ackItem = NSMenuItem(title: "Acknowledgements…", action: #selector(showAcknowledgementsWindow), keyEquivalent: "")
        ackItem.target = self
        appMenu.addItem(ackItem)
        let checkUpdatesItem = NSMenuItem(title: "Check for Updates…", action: #selector(checkForUpdatesMenuAction), keyEquivalent: "")
        checkUpdatesItem.target = self
        appMenu.addItem(checkUpdatesItem)

        let channelParent = NSMenuItem(title: "Update Channel", action: nil, keyEquivalent: "")
        let channelMenu = NSMenu(title: "Update Channel")
        let stableItem = NSMenuItem(title: "Stable", action: #selector(selectStableChannel), keyEquivalent: "")
        stableItem.target = self
        let betaItem = NSMenuItem(title: "Beta", action: #selector(selectBetaChannel), keyEquivalent: "")
        betaItem.target = self
        channelMenu.addItem(stableItem)
        channelMenu.addItem(betaItem)
        channelParent.submenu = channelMenu
        self.stableChannelMenuItem = stableItem
        self.betaChannelMenuItem = betaItem
        refreshChannelMenuCheckmarks()
        appMenu.addItem(channelParent)

        appMenu.addItem(NSMenuItem.separator())
        let openProjItem = NSMenuItem(title: "Open Projects Folder in Finder", action: #selector(openProjectsFolderInFinder), keyEquivalent: "o")
        openProjItem.target = self
        appMenu.addItem(openProjItem)
        let chooseProjItem = NSMenuItem(title: "Choose Projects Folder…", action: #selector(chooseProjectsFolder), keyEquivalent: "O")
        chooseProjItem.keyEquivalentModifierMask = [.command, .shift]
        chooseProjItem.target = self
        appMenu.addItem(chooseProjItem)
        appMenu.addItem(NSMenuItem.separator())
        let connectAgentItem = NSMenuItem(title: "Connect an AI Agent…", action: #selector(connectAiAgent), keyEquivalent: "")
        connectAgentItem.target = self
        appMenu.addItem(connectAgentItem)
        let installCliItem = NSMenuItem(title: "Install Command-Line Tool…", action: #selector(installCommandLineTool), keyEquivalent: "")
        installCliItem.target = self
        appMenu.addItem(installCliItem)
        appMenu.addItem(NSMenuItem.separator())
        let openBrowserItem = NSMenuItem(title: "Open in Chrome / Default Browser", action: #selector(openInExternalBrowser), keyEquivalent: "B")
        openBrowserItem.keyEquivalentModifierMask = [.command, .shift]
        openBrowserItem.target = self
        appMenu.addItem(openBrowserItem)
        appMenu.addItem(NSMenuItem.separator())
        appMenu.addItem(withTitle: "Hide Zion", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(NSMenuItem.separator())
        appMenu.addItem(withTitle: "Quit Zion", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appMenuItem.submenu = appMenu

        // 2. Edit Menu (Enables Cmd+C, Cmd+V, Cmd+X, Cmd+A, Cmd+Z inside inputs)
        let editMenuItem = NSMenuItem()
        mainMenu.addItem(editMenuItem)
        let editMenu = NSMenu(title: "Edit")
        editMenu.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        editMenu.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
        editMenu.addItem(NSMenuItem.separator())
        editMenu.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenuItem.submenu = editMenu

        // 3. View Menu
        let viewMenuItem = NSMenuItem()
        mainMenu.addItem(viewMenuItem)
        let viewMenu = NSMenu(title: "View")
        let reloadItem = NSMenuItem(title: "Reload Studio", action: #selector(reloadStudio), keyEquivalent: "r")
        reloadItem.target = self
        viewMenu.addItem(reloadItem)
        let fsItem = NSMenuItem(title: "Toggle Full Screen", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
        fsItem.keyEquivalentModifierMask = [.command, .control]
        viewMenu.addItem(fsItem)
        viewMenuItem.submenu = viewMenu

        // 4. Window Menu
        let winMenuItem = NSMenuItem()
        mainMenu.addItem(winMenuItem)
        let winMenu = NSMenu(title: "Window")
        winMenu.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        winMenu.addItem(withTitle: "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        winMenuItem.submenu = winMenu
        NSApp.windowsMenu = winMenu

        NSApp.mainMenu = mainMenu
    }
}

@main
enum ZionMain {
    static func main() {
        if CommandLine.arguments.contains("--updater-cli") {
            ZionUpdater.runCliAndExit(args: CommandLine.arguments)
        }

        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        let delegate = ZionAppDelegate()
        app.delegate = delegate
        app.run()
    }
}
