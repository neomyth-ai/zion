#!/usr/bin/swift
import Foundation
import CryptoKit

// ==============================================================================
// scripts/sign-appcast.swift — Sparkle 2-Compatible EdDSA (Ed25519) Appcast Tool
//
// Commands:
//   swift scripts/sign-appcast.swift keygen
//   swift scripts/sign-appcast.swift sign <archive.zip> <privateKeyBase64>
//   swift scripts/sign-appcast.swift appcast \
//     --version <4.1.1> --channel <stable|beta> --url <https://.../Zion.zip> \
//     --zip <archive.zip> --private-key <base64> --notes <text> --output <appcast.xml>
// ==============================================================================

enum SignError: Error, CustomStringConvertible {
    case message(String)
    var description: String {
        switch self { case .message(let s): return s }
    }
}

func xmlEscape(_ s: String) -> String {
    return s
        .replacingOccurrences(of: "&", with: "&amp;")
        .replacingOccurrences(of: "<", with: "&lt;")
        .replacingOccurrences(of: ">", with: "&gt;")
        .replacingOccurrences(of: "\"", with: "&quot;")
}

func getArg(_ args: [String], _ flag: String) -> String? {
    guard let idx = args.firstIndex(of: flag), idx + 1 < args.count else { return nil }
    return args[idx + 1]
}

do {
    let all = Array(CommandLine.arguments.dropFirst())
    let cmd = all.first ?? "help"
    let rest = Array(all.dropFirst())

    switch cmd {
    case "keygen":
        let priv = Curve25519.Signing.PrivateKey()
        let pub = priv.publicKey
        let out: [String: String] = [
            "privateKeyBase64": priv.rawRepresentation.base64EncodedString(),
            "publicKeyBase64": pub.rawRepresentation.base64EncodedString()
        ]
        let data = try JSONSerialization.data(withJSONObject: out, options: [.prettyPrinted, .sortedKeys])
        print(String(data: data, encoding: .utf8)!)

    case "sign":
        guard rest.count >= 2 else {
            throw SignError.message("Usage: sign-appcast.swift sign <archive.zip> <privateKeyBase64>")
        }
        let zipData = try Data(contentsOf: URL(fileURLWithPath: rest[0]))
        guard let privRaw = Data(base64Encoded: rest[1]) else {
            throw SignError.message("Invalid base64 private key")
        }
        let priv = try Curve25519.Signing.PrivateKey(rawRepresentation: privRaw)
        let sig = try priv.signature(for: zipData)
        let out: [String: Any] = [
            "edSignature": sig.base64EncodedString(),
            "length": zipData.count,
            "publicKeyBase64": priv.publicKey.rawRepresentation.base64EncodedString()
        ]
        let data = try JSONSerialization.data(withJSONObject: out, options: [.prettyPrinted, .sortedKeys])
        print(String(data: data, encoding: .utf8)!)

    case "appcast":
        guard let version = getArg(rest, "--version"),
              let enclosureUrl = getArg(rest, "--url"),
              let zipPath = getArg(rest, "--zip"),
              let privB64 = getArg(rest, "--private-key"),
              let outputXml = getArg(rest, "--output") else {
            throw SignError.message("Missing required flags: --version --url --zip --private-key --output")
        }
        let channel = (getArg(rest, "--channel") ?? "stable").lowercased()
        let notes = getArg(rest, "--notes") ?? "Zion \(version) update."
        let buildNum = getArg(rest, "--build") ?? version

        let zipData = try Data(contentsOf: URL(fileURLWithPath: zipPath))
        guard let privRaw = Data(base64Encoded: privB64) else {
            throw SignError.message("Invalid base64 private key")
        }
        let priv = try Curve25519.Signing.PrivateKey(rawRepresentation: privRaw)
        let sigB64 = try priv.signature(for: zipData).base64EncodedString()

        let rfcFmt = DateFormatter()
        rfcFmt.locale = Locale(identifier: "en_US_POSIX")
        rfcFmt.timeZone = TimeZone(secondsFromGMT: 0)
        rfcFmt.dateFormat = "EEE, dd MMM yyyy HH:mm:ss 'GMT'"
        let pubDate = rfcFmt.string(from: Date())

        let channelTag = channel == "beta" ? "\n      <sparkle:channel>beta</sparkle:channel>" : ""
        let xml = """
        <?xml version="1.0" encoding="utf-8"?>
        <rss version="2.0" xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle" xmlns:dc="http://purl.org/dc/elements/1.1/">
          <channel>
            <title>Zion Releases</title>
            <description>Zion 3D Cinema Camera &amp; Previz Lab Updates</description>
            <language>en</language>
            <item>
              <title>Zion \(xmlEscape(version))</title>\(channelTag)
              <pubDate>\(pubDate)</pubDate>
              <sparkle:version>\(xmlEscape(buildNum))</sparkle:version>
              <sparkle:shortVersionString>\(xmlEscape(version))</sparkle:shortVersionString>
              <sparkle:minimumSystemVersion>13.0</sparkle:minimumSystemVersion>
              <description><![CDATA[\(notes)]]></description>
              <enclosure url="\(xmlEscape(enclosureUrl))"
                         sparkle:version="\(xmlEscape(buildNum))"
                         sparkle:shortVersionString="\(xmlEscape(version))"
                         sparkle:edSignature="\(sigB64)"
                         length="\(zipData.count)"
                         type="application/octet-stream" />
            </item>
          </channel>
        </rss>
        """
        try xml.write(toFile: outputXml, atomically: true, encoding: .utf8)
        let summary: [String: Any] = [
            "ok": true,
            "version": version,
            "channel": channel,
            "length": zipData.count,
            "edSignature": sigB64,
            "publicKeyBase64": priv.publicKey.rawRepresentation.base64EncodedString(),
            "outputPath": outputXml
        ]
        let sData = try JSONSerialization.data(withJSONObject: summary, options: [])
        print(String(data: sData, encoding: .utf8)!)

    default:
        print("Usage: sign-appcast.swift <keygen|sign|appcast> ...")
    }
} catch {
    fputs("sign-appcast error: \(error)\n", stderr)
    exit(1)
}
