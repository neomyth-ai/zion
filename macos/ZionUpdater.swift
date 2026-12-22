import Cocoa
import CryptoKit
import Foundation

// ==============================================================================
// ZionUpdater — Sparkle 2-Compatible EdDSA (Ed25519) Appcast Auto-Updater (A0.5)
// Supports `stable` and `beta` channels, launch + 24h checks, release notes UI,
// user-space zero-admin atomic `.app` swap, and mid-export relaunch blocking.
// ==============================================================================

struct ZionAppcastItem {
    var title: String = ""
    var version: String = ""
    var shortVersion: String = ""
    var channel: String = "stable"
    var releaseNotes: String = ""
    var pubDate: String = ""
    var downloadURL: String = ""
    var edSignature: String = ""
    var expectedLength: Int = 0

    var effectiveShortVersion: String {
        return shortVersion.isEmpty ? version : shortVersion
    }
}

final class ZionAppcastXMLParser: NSObject, XMLParserDelegate {
    private(set) var items: [ZionAppcastItem] = []
    private var insideItem = false
    private var currentItem = ZionAppcastItem()
    private var currentElement = ""
    private var textBuffer = ""

    static func parse(data: Data) throws -> [ZionAppcastItem] {
        let delegate = ZionAppcastXMLParser()
        let parser = XMLParser(data: data)
        parser.shouldProcessNamespaces = false
        parser.delegate = delegate
        guard parser.parse() else {
            let err = parser.parserError?.localizedDescription ?? "Malformed appcast XML"
            throw NSError(domain: "ZionUpdater", code: 10, userInfo: [NSLocalizedDescriptionKey: err])
        }
        return delegate.items
    }

    func parser(
        _ parser: XMLParser,
        didStartElement elementName: String,
        namespaceURI: String?,
        qualifiedName qName: String?,
        attributes attributeDict: [String: String] = [:]
    ) {
        let name = qName ?? elementName
        if name == "item" {
            insideItem = true
            currentItem = ZionAppcastItem()
            currentElement = ""
            textBuffer = ""
            return
        }
        guard insideItem else { return }
        currentElement = name
        textBuffer = ""

        if name == "enclosure" {
            if let url = attributeDict["url"] {
                currentItem.downloadURL = url
            }
            if let sig = attributeDict["sparkle:edSignature"] ?? attributeDict["edSignature"] {
                currentItem.edSignature = sig
            }
            if let lenStr = attributeDict["length"], let len = Int(lenStr) {
                currentItem.expectedLength = len
            }
            if let v = attributeDict["sparkle:version"], currentItem.version.isEmpty {
                currentItem.version = v
            }
            if let sv = attributeDict["sparkle:shortVersionString"], currentItem.shortVersion.isEmpty {
                currentItem.shortVersion = sv
            }
        }
    }

    func parser(_ parser: XMLParser, foundCharacters string: String) {
        guard insideItem else { return }
        textBuffer.append(string)
    }

    func parser(_ parser: XMLParser, foundCDATA CDATABlock: Data) {
        guard insideItem, let s = String(data: CDATABlock, encoding: .utf8) else { return }
        textBuffer.append(s)
    }

    func parser(
        _ parser: XMLParser,
        didEndElement elementName: String,
        namespaceURI: String?,
        qualifiedName qName: String?
    ) {
        let name = qName ?? elementName
        if name == "item" {
            insideItem = false
            if !currentItem.downloadURL.isEmpty && !currentItem.effectiveShortVersion.isEmpty {
                items.append(currentItem)
            }
            return
        }
        guard insideItem else { return }
        let trimmed = textBuffer.trimmingCharacters(in: .whitespacesAndNewlines)
        switch name {
        case "title":
            currentItem.title = trimmed
        case "sparkle:version":
            if !trimmed.isEmpty { currentItem.version = trimmed }
        case "sparkle:shortVersionString":
            if !trimmed.isEmpty { currentItem.shortVersion = trimmed }
        case "sparkle:channel":
            if !trimmed.isEmpty { currentItem.channel = trimmed.lowercased() }
        case "description":
            currentItem.releaseNotes = trimmed
        case "pubDate":
            currentItem.pubDate = trimmed
        default:
            break
        }
        currentElement = ""
        textBuffer = ""
    }
}

final class ZionUpdater {
    static func compareVersions(_ a: String, _ b: String) -> Int {
        let cleanA = a.split(separator: "-").first.map(String.init) ?? a
        let cleanB = b.split(separator: "-").first.map(String.init) ?? b
        let partsA = cleanA.split(separator: ".").map { Int($0) ?? 0 }
        let partsB = cleanB.split(separator: ".").map { Int($0) ?? 0 }
        let count = max(partsA.count, partsB.count)
        for i in 0..<count {
            let va = i < partsA.count ? partsA[i] : 0
            let vb = i < partsB.count ? partsB[i] : 0
            if va != vb { return va > vb ? 1 : -1 }
        }
        return 0
    }

    static func isItemEligible(_ item: ZionAppcastItem, forChannel channel: String) -> Bool {
        let ch = channel.lowercased()
        let itemCh = item.channel.lowercased()
        if ch == "beta" {
            return itemCh == "stable" || itemCh == "beta" || itemCh.isEmpty
        }
        return itemCh == "stable" || itemCh.isEmpty
    }

    static func fetchDataSynchronously(url: URL, headers: [String: String] = [:], timeout: TimeInterval = 15.0) throws -> Data {
        var req = URLRequest(url: url)
        req.cachePolicy = .reloadIgnoringLocalCacheData
        req.timeoutInterval = timeout
        for (k, v) in headers {
            req.setValue(v, forHTTPHeaderField: k)
        }

        let sem = DispatchSemaphore(value: 0)
        var outData: Data?
        var outErr: Error?
        var statusCode = 0

        URLSession.shared.dataTask(with: req) { data, resp, err in
            outData = data
            outErr = err
            statusCode = (resp as? HTTPURLResponse)?.statusCode ?? (url.isFileURL ? 200 : 0)
            sem.signal()
        }.resume()
        sem.wait()

        if let err = outErr {
            throw err
        }
        guard (200...299).contains(statusCode), let data = outData else {
            throw NSError(
                domain: "ZionUpdater",
                code: statusCode,
                userInfo: [NSLocalizedDescriptionKey: "HTTP \(statusCode) fetching \(url.absoluteString)"]
            )
        }
        return data
    }

    static func isExportInProgress(stateURL: URL?, apiToken: String?) -> Bool {
        guard let stateURL = stateURL else { return false }
        var headers: [String: String] = [:]
        if let tok = apiToken, !tok.isEmpty {
            headers["X-Zion-Token"] = tok
        }
        guard let data = try? fetchDataSynchronously(url: stateURL, headers: headers, timeout: 1.5),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return false
        }
        if let active = json["exportInProgress"] as? Bool, active {
            return true
        }
        if let pending = json["pendingJobsCount"] as? Int, pending > 0 {
            return true
        }
        if let enc = json["activeEncoderCount"] as? Int, enc > 0 {
            return true
        }
        return false
    }

    static func findLatestUpdate(
        feedURL: URL,
        currentVersion: String,
        channel: String
    ) throws -> ZionAppcastItem? {
        let xmlData = try fetchDataSynchronously(url: feedURL)
        let allItems = try ZionAppcastXMLParser.parse(data: xmlData)
        let candidates = allItems.filter { item in
            isItemEligible(item, forChannel: channel) &&
            compareVersions(item.effectiveShortVersion, currentVersion) > 0
        }
        return candidates.sorted { a, b in
            compareVersions(a.effectiveShortVersion, b.effectiveShortVersion) > 0
        }.first
    }

    static func verifyEdDSASignature(
        archiveData: Data,
        signatureBase64: String,
        expectedLength: Int,
        publicKeyBase64: String
    ) throws {
        if expectedLength > 0 && archiveData.count != expectedLength {
            throw NSError(
                domain: "ZionUpdater",
                code: 21,
                userInfo: [NSLocalizedDescriptionKey: "Archive byte length mismatch: expected \(expectedLength), got \(archiveData.count)"]
            )
        }
        guard let pubRaw = Data(base64Encoded: publicKeyBase64.trimmingCharacters(in: .whitespacesAndNewlines)) else {
            throw NSError(
                domain: "ZionUpdater",
                code: 22,
                userInfo: [NSLocalizedDescriptionKey: "Invalid base64 EdDSA public key"]
            )
        }
        guard let sigRaw = Data(base64Encoded: signatureBase64.trimmingCharacters(in: .whitespacesAndNewlines)) else {
            throw NSError(
                domain: "ZionUpdater",
                code: 23,
                userInfo: [NSLocalizedDescriptionKey: "Missing or invalid base64 sparkle:edSignature"]
            )
        }
        let pubKey = try Curve25519.Signing.PublicKey(rawRepresentation: pubRaw)
        guard pubKey.isValidSignature(sigRaw, for: archiveData) else {
            throw NSError(
                domain: "ZionUpdater",
                code: 24,
                userInfo: [NSLocalizedDescriptionKey: "EdDSA (Ed25519) signature verification FAILED for update archive"]
            )
        }
    }

    static func readBundleShortVersion(appURL: URL) -> String? {
        let plistURL = appURL.appendingPathComponent("Contents/Info.plist")
        guard let dict = NSDictionary(contentsOf: plistURL) as? [String: Any] else { return nil }
        return dict["CFBundleShortVersionString"] as? String
    }

    /// Downloads, verifies Ed25519 signature, extracts `.app` in user space, verifies codesign,
    /// blocks while an export is active (until finished or cancelled), and atomically swaps `.app`.
    static func downloadVerifyAndInstall(
        item: ZionAppcastItem,
        publicKeyBase64: String,
        targetAppURL: URL,
        supportDir: String,
        stateURL: URL?,
        apiToken: String?,
        waitForExport: Bool,
        isCancelled: () -> Bool
    ) throws -> [String: Any] {
        guard let dlURL = URL(string: item.downloadURL) else {
            throw NSError(domain: "ZionUpdater", code: 30, userInfo: [NSLocalizedDescriptionKey: "Invalid enclosure URL"])
        }

        let archiveData = try fetchDataSynchronously(url: dlURL, timeout: 60.0)
        try verifyEdDSASignature(
            archiveData: archiveData,
            signatureBase64: item.edSignature,
            expectedLength: item.expectedLength,
            publicKeyBase64: publicKeyBase64
        )

        let fm = FileManager.default
        let updatesRoot = (supportDir as NSString).appendingPathComponent("updates")
        let stageDir = (updatesRoot as NSString).appendingPathComponent("stage-\(item.effectiveShortVersion)-\(UUID().uuidString.prefix(8))")
        let extractDir = (stageDir as NSString).appendingPathComponent("extracted")
        try fm.createDirectory(atPath: extractDir, withIntermediateDirectories: true)
        defer {
            try? fm.removeItem(atPath: stageDir)
        }

        let zipPath = (stageDir as NSString).appendingPathComponent("update.zip")
        try archiveData.write(to: URL(fileURLWithPath: zipPath), options: .atomic)

        let ditto = Process()
        ditto.executableURL = URL(fileURLWithPath: "/usr/bin/ditto")
        ditto.arguments = ["-x", "-k", zipPath, extractDir]
        ditto.standardOutput = Pipe()
        ditto.standardError = Pipe()
        try ditto.run()
        ditto.waitUntilExit()
        guard ditto.terminationStatus == 0 else {
            throw NSError(domain: "ZionUpdater", code: 31, userInfo: [NSLocalizedDescriptionKey: "Failed to unpack update archive via ditto"])
        }

        let extractedEntries = (try? fm.contentsOfDirectory(atPath: extractDir)) ?? []
        guard let appEntryName = extractedEntries.first(where: { $0.hasSuffix(".app") }) else {
            throw NSError(domain: "ZionUpdater", code: 32, userInfo: [NSLocalizedDescriptionKey: "Update archive did not contain a .app bundle"])
        }
        let stagedAppURL = URL(fileURLWithPath: (extractDir as NSString).appendingPathComponent(appEntryName))

        // Verify macOS code signature on extracted bundle before touching live app
        let cs = Process()
        cs.executableURL = URL(fileURLWithPath: "/usr/bin/codesign")
        cs.arguments = ["--verify", "--deep", "--strict", stagedAppURL.path]
        cs.standardOutput = Pipe()
        let csErrPipe = Pipe()
        cs.standardError = csErrPipe
        try cs.run()
        cs.waitUntilExit()
        guard cs.terminationStatus == 0 else {
            let errMsg = String(data: csErrPipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
            throw NSError(domain: "ZionUpdater", code: 33, userInfo: [NSLocalizedDescriptionKey: "Extracted update failed codesign verification: \(errMsg)"])
        }

        // Guardrail: NEVER swap/relaunch mid-export!
        var waitedForExport = false
        while isExportInProgress(stateURL: stateURL, apiToken: apiToken) {
            if isCancelled() {
                return [
                    "ok": false,
                    "cancelledDuringExport": true,
                    "waitedForExport": true,
                    "installed": false,
                    "reason": "USER_CANCELLED_WHILE_WAITING_FOR_EXPORT"
                ]
            }
            if !waitForExport {
                return [
                    "ok": true,
                    "installed": false,
                    "blockedByExport": true,
                    "reason": "EXPORT_IN_PROGRESS",
                    "stagedVersion": item.effectiveShortVersion
                ]
            }
            waitedForExport = true
            Thread.sleep(forTimeInterval: 0.25)
        }

        if isCancelled() {
            return [
                "ok": false,
                "cancelledDuringExport": true,
                "waitedForExport": waitedForExport,
                "installed": false,
                "reason": "USER_CANCELLED"
            ]
        }

        // Atomic user-space bundle replacement (zero admin / zero sudo required!)
        let parentDir = targetAppURL.deletingLastPathComponent()
        guard fm.isWritableFile(atPath: parentDir.path) else {
            throw NSError(
                domain: "ZionUpdater",
                code: 34,
                userInfo: [NSLocalizedDescriptionKey: "Target directory \(parentDir.path) is not user-writable"]
            )
        }

        _ = try fm.replaceItemAt(
            targetAppURL,
            withItemAt: stagedAppURL,
            backupItemName: nil,
            options: [.usingNewMetadataOnly]
        )

        let installedVer = readBundleShortVersion(appURL: targetAppURL) ?? item.effectiveShortVersion
        return [
            "ok": true,
            "installed": true,
            "blockedByExport": false,
            "waitedForExport": waitedForExport,
            "installedVersion": installedVer,
            "targetAppPath": targetAppURL.path,
            "releaseNotes": item.releaseNotes
        ]
    }

    static func relaunchApplication(at appURL: URL, currentPID: Int32) {
        let script = "while kill -0 \(currentPID) 2>/dev/null; do sleep 0.15; done; open \"\(appURL.path)\""
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/bin/sh")
        proc.arguments = ["-c", script]
        try? proc.run()
        NSApp.terminate(nil)
    }

    // Headless CLI entrypoint (`Zion --updater-cli ...`) for deterministic integration tests
    static func runCliAndExit(args: [String]) -> Never {
        func flag(_ name: String) -> String? {
            guard let i = args.firstIndex(of: name), i + 1 < args.count else { return nil }
            return args[i + 1]
        }

        do {
            let action = flag("--updater-cli") ?? "check"
            guard let feedStr = flag("--feed"), let feedURL = URL(string: feedStr) else {
                throw NSError(domain: "ZionUpdater", code: 40, userInfo: [NSLocalizedDescriptionKey: "Missing --feed <url>"])
            }
            let targetAppPath = flag("--target-app") ?? Bundle.main.bundlePath
            let targetAppURL = URL(fileURLWithPath: targetAppPath)
            let currentVersion = flag("--current-version")
                ?? readBundleShortVersion(appURL: targetAppURL)
                ?? (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String)
                ?? "4.1.0"
            let channel = flag("--channel")
                ?? ProcessInfo.processInfo.environment["ZION_UPDATE_CHANNEL"]
                ?? "stable"
            let pubKey = flag("--public-key")
                ?? ProcessInfo.processInfo.environment["ZION_EDDSA_PUBLIC_KEY"]
                ?? (Bundle.main.infoDictionary?["SUPublicEDKey"] as? String)
                ?? ""
            let supportDir = ProcessInfo.processInfo.environment["ZION_APP_SUPPORT_DIR"]
                ?? (NSHomeDirectory() as NSString).appendingPathComponent("Library/Application Support/Zion")
            let stateURL = flag("--state-url").flatMap { URL(string: $0) }
            let apiToken = flag("--api-token") ?? ProcessInfo.processInfo.environment["ZION_API_TOKEN"]
            let waitForExport = args.contains("--wait-for-export")
            let cancelFile = flag("--cancel-file")

            guard let latest = try findLatestUpdate(
                feedURL: feedURL,
                currentVersion: currentVersion,
                channel: channel
            ) else {
                let res: [String: Any] = [
                    "ok": true,
                    "updateAvailable": false,
                    "currentVersion": currentVersion,
                    "channel": channel
                ]
                let data = try JSONSerialization.data(withJSONObject: res, options: [])
                print(String(data: data, encoding: .utf8)!)
                exit(0)
            }

            if action == "check" {
                let res: [String: Any] = [
                    "ok": true,
                    "updateAvailable": true,
                    "currentVersion": currentVersion,
                    "channel": channel,
                    "latestVersion": latest.effectiveShortVersion,
                    "itemChannel": latest.channel,
                    "releaseNotes": latest.releaseNotes,
                    "downloadURL": latest.downloadURL
                ]
                let data = try JSONSerialization.data(withJSONObject: res, options: [])
                print(String(data: data, encoding: .utf8)!)
                exit(0)
            } else if action == "install" {
                let installRes = try downloadVerifyAndInstall(
                    item: latest,
                    publicKeyBase64: pubKey,
                    targetAppURL: targetAppURL,
                    supportDir: supportDir,
                    stateURL: stateURL,
                    apiToken: apiToken,
                    waitForExport: waitForExport,
                    isCancelled: {
                        if let cf = cancelFile, FileManager.default.fileExists(atPath: cf) {
                            return true
                        }
                        return false
                    }
                )
                let data = try JSONSerialization.data(withJSONObject: installRes, options: [])
                print(String(data: data, encoding: .utf8)!)
                let okFlag = (installRes["ok"] as? Bool) ?? false
                exit(okFlag ? 0 : 2)
            } else {
                throw NSError(domain: "ZionUpdater", code: 41, userInfo: [NSLocalizedDescriptionKey: "Unknown --updater-cli action: \(action)"])
            }
        } catch {
            let errObj: [String: Any] = [
                "ok": false,
                "error": error.localizedDescription
            ]
            if let data = try? JSONSerialization.data(withJSONObject: errObj, options: []),
               let str = String(data: data, encoding: .utf8) {
                print(str)
            } else {
                fputs("ZionUpdater error: \(error.localizedDescription)\n", stderr)
            }
            exit(1)
        }
    }
}
