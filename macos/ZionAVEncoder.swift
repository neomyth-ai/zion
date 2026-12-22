import Foundation
import AVFoundation
import CoreMedia
import CoreVideo
import CoreGraphics
import ImageIO
import CryptoKit

// ==============================================================================
// ZionAVEncoder — Licence-Clean Native macOS AVFoundation / VideoToolbox Encoder
// Replaces GPL FFmpeg/libx264 for deterministic frame-stepped H.264 (.mp4) and
// Apple ProRes 422 (.mov) previz, control-pass, and HUD-badged animatic exports.
// ==============================================================================

struct ConcatSegmentSpec: Decodable {
    let videoPath: String
    let badgePngPath: String?
}

struct ConcatManifestSpec: Decodable {
    let fps: Int?
    let segments: [ConcatSegmentSpec]
}

enum EncoderError: Error, CustomStringConvertible {
    case message(String)
    var description: String {
        switch self {
        case .message(let s): return s
        }
    }
}

/// Splits a concatenated MJPEG stream (back-to-back JPEG files) into individual JPEG `Data` slices
/// by walking JPEG marker headers so embedded EXIF thumbnails (`FF D9`) never split prematurely.
func splitConcatenatedJpegFrames(_ stream: Data) -> [Data] {
    var frames: [Data] = []
    let count = stream.count
    if count < 4 { return frames }

    stream.withUnsafeBytes { rawBuf in
        guard let base = rawBuf.bindMemory(to: UInt8.self).baseAddress else { return }
        var i = 0

        while i + 3 < count {
            // Find SOI (FF D8)
            while i + 1 < count && !(base[i] == 0xFF && base[i + 1] == 0xD8) {
                i += 1
            }
            if i + 1 >= count { break }
            let frameStart = i
            i += 2 // past FF D8

            var inScan = false
            var frameEnd: Int? = nil

            while i < count {
                if !inScan {
                    // Advance to 0xFF marker prefix
                    while i < count && base[i] != 0xFF {
                        i += 1
                    }
                    // Skip fill 0xFF bytes
                    while i < count && base[i] == 0xFF {
                        i += 1
                    }
                    if i >= count { break }
                    let marker = base[i]
                    i += 1

                    if marker == 0xD9 {
                        // EOI
                        frameEnd = i
                        break
                    } else if marker == 0xD8 || marker == 0x01 || (marker >= 0xD0 && marker <= 0xD7) || marker == 0x00 {
                        // Standalone marker without length
                        continue
                    } else {
                        if i + 1 >= count { break }
                        let segLen = (Int(base[i]) << 8) | Int(base[i + 1])
                        if segLen < 2 || i + segLen > count { break }
                        i += segLen
                        if marker == 0xDA {
                            // Start of Scan (SOS): entropy-coded data follows until unstuffed FF D9
                            inScan = true
                        }
                    }
                } else {
                    // Inside entropy-coded scan data: fast-scan for 0xFF
                    if base[i] != 0xFF {
                        i += 1
                        continue
                    }
                    while i < count && base[i] == 0xFF {
                        i += 1
                    }
                    if i >= count { break }
                    let marker = base[i]
                    i += 1
                    if marker == 0x00 || (marker >= 0xD0 && marker <= 0xD7) {
                        // Stuffed 0xFF 0x00 byte or RSTn marker inside scan
                        continue
                    } else if marker == 0xD9 {
                        // True outer EOI!
                        frameEnd = i
                        break
                    } else {
                        // Unexpected marker exits scan mode; step back to process marker
                        inScan = false
                        i -= 1
                    }
                }
            }

            if let endIdx = frameEnd, endIdx > frameStart {
                frames.append(stream.subdata(in: frameStart..<endIdx))
                i = endIdx
            } else {
                break
            }
        }
    }

    return frames
}

func decodeCGImage(from data: Data) throws -> CGImage {
    guard let src = CGImageSourceCreateWithData(data as CFData, nil),
          let img = CGImageSourceCreateImageAtIndex(src, 0, nil) else {
        throw EncoderError.message("Failed to decode image data (\(data.count) bytes)")
    }
    return img
}

func loadCGImage(atPath path: String) -> CGImage? {
    let url = URL(fileURLWithPath: path)
    guard let src = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
    return CGImageSourceCreateImageAtIndex(src, 0, nil)
}

func computeTargetBitrateBps(width: Int, height: Int, fps: Int, passName: String) -> Int {
    let pixels = Double(width * height)
    let fpsScale = max(0.75, Double(fps) / 24.0)
    // Tuned bits-per-pixel so 1080p depth gradients & crisp 1px lineart have zero visible banding
    // while keeping MP4 file sizes compact (within 1x-1.6x of CRF 17).
    let bpp: Double
    switch passName.lowercased() {
    case "depth", "normal":
        bpp = 0.22
    case "lineart", "skeleton":
        bpp = 0.18
    default:
        bpp = 0.20
    }
    let raw = Int(pixels * Double(fps) * bpp * (1.0 / fpsScale) * fpsScale)
    return max(900_000, min(22_000_000, raw))
}

func buildVideoOutputSettings(
    codec: String,
    width: Int,
    height: Int,
    fps: Int,
    passName: String,
    explicitBitrate: Int?
) -> (AVFileType, [String: Any]) {
    if codec.lowercased() == "prores422" {
        return (
            .mov,
            [
                AVVideoCodecKey: AVVideoCodecType.proRes422,
                AVVideoWidthKey: width,
                AVVideoHeightKey: height
            ]
        )
    }

    let bitrate = explicitBitrate ?? computeTargetBitrateBps(
        width: width,
        height: height,
        fps: fps,
        passName: passName
    )
    let keyframeInterval = max(12, fps)
    let compression: [String: Any] = [
        AVVideoAverageBitRateKey: bitrate,
        AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
        AVVideoAllowFrameReorderingKey: false,
        AVVideoMaxKeyFrameIntervalKey: keyframeInterval,
        AVVideoExpectedSourceFrameRateKey: fps
    ]
    let settings: [String: Any] = [
        AVVideoCodecKey: AVVideoCodecType.h264,
        AVVideoWidthKey: width,
        AVVideoHeightKey: height,
        AVVideoColorPropertiesKey: [
            AVVideoColorPrimariesKey: AVVideoColorPrimaries_ITU_R_709_2,
            AVVideoTransferFunctionKey: AVVideoTransferFunction_ITU_R_709_2,
            AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_709_2
        ],
        AVVideoCompressionPropertiesKey: compression
    ]
    return (.mp4, settings)
}

func renderCGImageIntoPixelBuffer(
    image: CGImage,
    badge: CGImage?,
    pool: CVPixelBufferPool?,
    width: Int,
    height: Int,
    colorSpace: CGColorSpace
) throws -> CVPixelBuffer {
    var pixelBufferOut: CVPixelBuffer?
    if let pool = pool {
        let status = CVPixelBufferPoolCreatePixelBuffer(kCFAllocatorDefault, pool, &pixelBufferOut)
        if status != kCVReturnSuccess {
            throw EncoderError.message("CVPixelBufferPoolCreatePixelBuffer failed (\(status))")
        }
    } else {
        let attrs: [CFString: Any] = [
            kCVPixelBufferCGImageCompatibilityKey: true,
            kCVPixelBufferCGBitmapContextCompatibilityKey: true,
            kCVPixelBufferIOSurfacePropertiesKey: [:]
        ]
        let status = CVPixelBufferCreate(
            kCFAllocatorDefault,
            width,
            height,
            kCVPixelFormatType_32BGRA,
            attrs as CFDictionary,
            &pixelBufferOut
        )
        if status != kCVReturnSuccess {
            throw EncoderError.message("CVPixelBufferCreate failed (\(status))")
        }
    }

    guard let px = pixelBufferOut else {
        throw EncoderError.message("Failed to allocate CVPixelBuffer")
    }

    CVPixelBufferLockBaseAddress(px, [])
    defer { CVPixelBufferUnlockBaseAddress(px, []) }

    guard let baseAddr = CVPixelBufferGetBaseAddress(px) else {
        throw EncoderError.message("CVPixelBuffer base address nil")
    }
    let bytesPerRow = CVPixelBufferGetBytesPerRow(px)
    let bitmapInfo = CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue

    guard let ctx = CGContext(
        data: baseAddr,
        width: width,
        height: height,
        bitsPerComponent: 8,
        bytesPerRow: bytesPerRow,
        space: colorSpace,
        bitmapInfo: bitmapInfo
    ) else {
        throw EncoderError.message("Failed to create CGContext for CVPixelBuffer")
    }

    ctx.interpolationQuality = .high
    ctx.setFillColor(CGColor(red: 0, green: 0, blue: 0, alpha: 1))
    ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))

    // Aspect-fit image if dimensions differ, otherwise exact 1:1
    let srcW = CGFloat(image.width)
    let srcH = CGFloat(image.height)
    let dstW = CGFloat(width)
    let dstH = CGFloat(height)
    if Int(srcW) == width && Int(srcH) == height {
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: dstW, height: dstH))
    } else {
        let scale = min(dstW / max(1, srcW), dstH / max(1, srcH))
        let drawW = round(srcW * scale)
        let drawH = round(srcH * scale)
        let drawX = floor((dstW - drawW) * 0.5)
        let drawY = floor((dstH - drawH) * 0.5)
        ctx.draw(image, in: CGRect(x: drawX, y: drawY, width: drawW, height: drawH))
    }

    // Optional top-left (16, 16) HUD badge overlay (CoreGraphics origin is bottom-left)
    if let badge = badge {
        let bw = CGFloat(badge.width)
        let bh = CGFloat(badge.height)
        let bx: CGFloat = 16
        let by: CGFloat = max(0, dstH - 16 - bh)
        ctx.draw(badge, in: CGRect(x: bx, y: by, width: bw, height: bh))
    }

    return px
}

func finishWriterSynchronously(_ writer: AVAssetWriter) throws {
    let sem = DispatchSemaphore(value: 0)
    writer.finishWriting {
        sem.signal()
    }
    sem.wait()
    if writer.status != .completed {
        let errText = writer.error?.localizedDescription ?? "unknown AVAssetWriter error"
        throw EncoderError.message("AVAssetWriter failed (\(writer.status.rawValue)): \(errText)")
    }
}

/// Normalizes wall-clock timestamps in ISO BMFF (`mvhd`, `tkhd`, `mdhd`) headers and replaces
/// Apple VideoToolbox's per-session unregistered SEI UUID telemetry NAL (`47564adc-5c4c-433f-94ef-c5113cd143a8`)
/// in-place with standard H.264 `filler_data` (`nal_unit_type = 12`) of identical byte length so
/// `stsz`/`stco` remain untouched and repeated exports of identical frames are 100% SHA-256 byte-identical.
func normalizeDeterministicContainer(atPath path: String) {
    guard var data = try? Data(contentsOf: URL(fileURLWithPath: path)), data.count > 32 else {
        return
    }

    let containerTypes: Set<String> = ["moov", "trak", "mdia", "minf", "stbl", "edts", "udta", "dinf"]
    let headerTimestampBoxes: Set<String> = ["mvhd", "tkhd", "mdhd"]
    let vtUuid: [UInt8] = [
        0x47, 0x56, 0x4A, 0xDC, 0x5C, 0x4C, 0x43, 0x3F,
        0x94, 0xEF, 0xC5, 0x11, 0x3C, 0xD1, 0x43, 0xA8
    ]

    func readU32BE(_ buf: UnsafeMutablePointer<UInt8>, _ offset: Int) -> Int {
        return (Int(buf[offset]) << 24)
            | (Int(buf[offset + 1]) << 16)
            | (Int(buf[offset + 2]) << 8)
            | Int(buf[offset + 3])
    }

    func readU64BE(_ buf: UnsafeMutablePointer<UInt8>, _ offset: Int) -> Int {
        let hi = readU32BE(buf, offset)
        let lo = readU32BE(buf, offset + 4)
        return (hi << 32) | (lo & 0xFFFFFFFF)
    }

    var mutated = false
    data.withUnsafeMutableBytes { raw in
        guard let base = raw.bindMemory(to: UInt8.self).baseAddress else { return }
        let total = raw.count

        func walkBoxes(_ start: Int, _ end: Int) {
            var pos = start
            while pos + 8 <= end {
                let rawSize = readU32BE(base, pos)
                let typeBytes = [base[pos + 4], base[pos + 5], base[pos + 6], base[pos + 7]]
                guard let boxType = String(bytes: typeBytes, encoding: .isoLatin1) else { break }

                var headerLen = 8
                var boxLen = rawSize
                if rawSize == 1 {
                    if pos + 16 > end { break }
                    boxLen = readU64BE(base, pos + 8)
                    headerLen = 16
                } else if rawSize == 0 {
                    boxLen = end - pos
                }
                if boxLen < headerLen || pos + boxLen > end { break }

                if headerTimestampBoxes.contains(boxType) {
                    let versionOffset = pos + headerLen
                    if versionOffset + 12 <= pos + boxLen {
                        let version = base[versionOffset]
                        let tsStart = versionOffset + 4
                        let tsBytes = (version == 1) ? 16 : 8
                        if tsStart + tsBytes <= pos + boxLen {
                            for k in 0..<tsBytes {
                                if base[tsStart + k] != 0 {
                                    base[tsStart + k] = 0
                                    mutated = true
                                }
                            }
                        }
                    }
                } else if containerTypes.contains(boxType) {
                    walkBoxes(pos + headerLen, pos + boxLen)
                } else if boxType == "mdat" {
                    // Inspect leading AVCC length-prefixed NAL units at start of mdat for VT SEI UUID
                    var nalCursor = pos + headerLen
                    let scanLimit = min(pos + boxLen, nalCursor + 4096)
                    while nalCursor + 24 <= scanLimit {
                        let nalLen = readU32BE(base, nalCursor)
                        if nalLen <= 0 || nalCursor + 4 + nalLen > pos + boxLen { break }
                        let nalHdr = base[nalCursor + 4]
                        let nalType = nalHdr & 0x1F
                        if nalType == 6 && nalLen >= 19 && base[nalCursor + 5] == 0x05 {
                            // SEI user_data_unregistered: payloadSize at +6, UUID at +7..+22
                            let uuidStart = nalCursor + 7
                            if uuidStart + 16 <= nalCursor + 4 + nalLen {
                                var matches = true
                                for u in 0..<16 where base[uuidStart + u] != vtUuid[u] {
                                    matches = false
                                    break
                                }
                                if matches {
                                    // Replace in-place with ISO 14496-10 filler_data NAL (type 12 = 0x0C)
                                    base[nalCursor + 4] = 0x0C
                                    if nalLen >= 2 {
                                        for f in 1..<(nalLen - 1) {
                                            base[nalCursor + 4 + f] = 0xFF
                                        }
                                        base[nalCursor + 4 + nalLen - 1] = 0x80
                                    }
                                    mutated = true
                                }
                            }
                        } else if nalType == 1 || nalType == 5 {
                            // Reached coded slice; stop scanning initial header NALs
                            break
                        }
                        nalCursor += 4 + nalLen
                    }
                }

                pos += boxLen
            }
        }

        walkBoxes(0, total)
    }

    if mutated {
        try? data.write(to: URL(fileURLWithPath: path), options: .atomic)
    }
}

func appendPixelBufferBlocking(
    input: AVAssetWriterInput,
    adaptor: AVAssetWriterInputPixelBufferAdaptor,
    pixelBuffer: CVPixelBuffer,
    pts: CMTime
) throws {
    var spins = 0
    while !input.isReadyForMoreMediaData {
        Thread.sleep(forTimeInterval: 0.001)
        spins += 1
        if spins > 15_000 {
            throw EncoderError.message("Timed out waiting for AVAssetWriterInput readiness")
        }
    }
    if !adaptor.append(pixelBuffer, withPresentationTime: pts) {
        throw EncoderError.message("AVAssetWriterInputPixelBufferAdaptor.append failed at PTS \(pts.value)/\(pts.timescale)")
    }
}

func runEncodeCommand(args: [String]) throws {
    var fps = 24
    var codec = "h264"
    var passName = "clay"
    var explicitBitrate: Int? = nil
    var outputPath = ""

    var idx = 0
    while idx < args.count {
        let flag = args[idx]
        switch flag {
        case "--fps":
            idx += 1
            if idx < args.count, let v = Int(args[idx]) { fps = max(1, min(120, v)) }
        case "--codec":
            idx += 1
            if idx < args.count { codec = args[idx] }
        case "--pass":
            idx += 1
            if idx < args.count { passName = args[idx] }
        case "--bitrate":
            idx += 1
            if idx < args.count, let v = Int(args[idx]) { explicitBitrate = v }
        case "--output":
            idx += 1
            if idx < args.count { outputPath = args[idx] }
        default:
            break
        }
        idx += 1
    }

    if outputPath.isEmpty {
        throw EncoderError.message("Missing --output <path>")
    }

    let rawStdin = FileHandle.standardInput.readDataToEndOfFile()
    if rawStdin.isEmpty {
        throw EncoderError.message("No MJPEG frame bytes received on stdin")
    }

    let digest = SHA256.hash(data: rawStdin)
    let rawFramesSha256 = digest.map { String(format: "%02x", $0) }.joined()

    let jpegFrames = splitConcatenatedJpegFrames(rawStdin)
    if jpegFrames.isEmpty {
        throw EncoderError.message("No valid JPEG SOI..EOI frames found in stdin (\(rawStdin.count) bytes)")
    }

    let firstImage = try decodeCGImage(from: jpegFrames[0])
    let width = max(2, firstImage.width & ~1)
    let height = max(2, firstImage.height & ~1)

    let outURL = URL(fileURLWithPath: outputPath)
    try? FileManager.default.createDirectory(
        at: outURL.deletingLastPathComponent(),
        withIntermediateDirectories: true
    )
    try? FileManager.default.removeItem(at: outURL)

    let (fileType, videoSettings) = buildVideoOutputSettings(
        codec: codec,
        width: width,
        height: height,
        fps: fps,
        passName: passName,
        explicitBitrate: explicitBitrate
    )

    let writer = try AVAssetWriter(outputURL: outURL, fileType: fileType)
    writer.shouldOptimizeForNetworkUse = true

    let input = AVAssetWriterInput(mediaType: .video, outputSettings: videoSettings)
    input.expectsMediaDataInRealTime = false

    let sourceAttrs: [String: Any] = [
        kCVPixelBufferPixelFormatTypeKey as String: Int(kCVPixelFormatType_32BGRA),
        kCVPixelBufferWidthKey as String: width,
        kCVPixelBufferHeightKey as String: height,
        kCVPixelBufferCGImageCompatibilityKey as String: true,
        kCVPixelBufferCGBitmapContextCompatibilityKey as String: true
    ]
    let adaptor = AVAssetWriterInputPixelBufferAdaptor(
        assetWriterInput: input,
        sourcePixelBufferAttributes: sourceAttrs
    )

    guard writer.canAdd(input) else {
        throw EncoderError.message("AVAssetWriter cannot add video input for codec \(codec)")
    }
    writer.add(input)

    guard writer.startWriting() else {
        throw EncoderError.message("AVAssetWriter.startWriting failed: \(writer.error?.localizedDescription ?? "unknown")")
    }
    writer.startSession(atSourceTime: .zero)

    let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()

    for (frameIdx, frameData) in jpegFrames.enumerated() {
        try autoreleasepool {
            let cgImg = frameIdx == 0 ? firstImage : try decodeCGImage(from: frameData)
            let px = try renderCGImageIntoPixelBuffer(
                image: cgImg,
                badge: nil,
                pool: adaptor.pixelBufferPool,
                width: width,
                height: height,
                colorSpace: colorSpace
            )
            let pts = CMTime(value: CMTimeValue(frameIdx), timescale: CMTimeScale(fps))
            try appendPixelBufferBlocking(input: input, adaptor: adaptor, pixelBuffer: px, pts: pts)
        }
    }

    input.markAsFinished()
    try finishWriterSynchronously(writer)
    normalizeDeterministicContainer(atPath: outputPath)

    let result: [String: Any] = [
        "ok": true,
        "encoder": "Apple AVFoundation / VideoToolbox",
        "codec": codec.lowercased() == "prores422" ? "prores422" : "h264",
        "frames": jpegFrames.count,
        "fps": fps,
        "width": width,
        "height": height,
        "rawFramesSha256": rawFramesSha256,
        "outputPath": outputPath
    ]
    let jsonData = try JSONSerialization.data(withJSONObject: result, options: [])
    if let jsonStr = String(data: jsonData, encoding: .utf8) {
        print(jsonStr)
    }
}

func extractCGImage(from sampleBuffer: CMSampleBuffer, colorSpace: CGColorSpace) throws -> CGImage {
    guard let imageBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else {
        throw EncoderError.message("CMSampleBuffer missing CVImageBuffer")
    }
    CVPixelBufferLockBaseAddress(imageBuffer, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(imageBuffer, .readOnly) }

    guard let baseAddr = CVPixelBufferGetBaseAddress(imageBuffer) else {
        throw EncoderError.message("Reader CVImageBuffer base address nil")
    }
    let w = CVPixelBufferGetWidth(imageBuffer)
    let h = CVPixelBufferGetHeight(imageBuffer)
    let bpr = CVPixelBufferGetBytesPerRow(imageBuffer)
    let bitmapInfo = CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue

    guard let ctx = CGContext(
        data: baseAddr,
        width: w,
        height: h,
        bitsPerComponent: 8,
        bytesPerRow: bpr,
        space: colorSpace,
        bitmapInfo: bitmapInfo
    ), let img = ctx.makeImage() else {
        throw EncoderError.message("Failed to create CGImage from decoded video frame")
    }
    return img
}

func runConcatCommand(args: [String]) throws {
    var manifestPath = ""
    var codec = "h264"
    var outputPath = ""

    var idx = 0
    while idx < args.count {
        switch args[idx] {
        case "--manifest":
            idx += 1
            if idx < args.count { manifestPath = args[idx] }
        case "--codec":
            idx += 1
            if idx < args.count { codec = args[idx] }
        case "--output":
            idx += 1
            if idx < args.count { outputPath = args[idx] }
        default:
            break
        }
        idx += 1
    }

    if manifestPath.isEmpty || outputPath.isEmpty {
        throw EncoderError.message("Usage: ZionAVEncoder concat --manifest <json> [--codec h264|prores422] --output <path>")
    }

    let manifestData = try Data(contentsOf: URL(fileURLWithPath: manifestPath))
    let manifest = try JSONDecoder().decode(ConcatManifestSpec.self, from: manifestData)
    if manifest.segments.isEmpty {
        throw EncoderError.message("Concat manifest has zero segments")
    }

    let firstAsset = AVURLAsset(url: URL(fileURLWithPath: manifest.segments[0].videoPath))
    let sem = DispatchSemaphore(value: 0)
    var firstTracks: [AVAssetTrack] = []
    var loadedNatSize: CGSize = .zero
    var loadedTransform: CGAffineTransform = .identity
    var loadedFps: Float = 24.0
    Task {
        if let tr = try? await firstAsset.loadTracks(withMediaType: .video),
           let t0 = tr.first {
            firstTracks = tr
            loadedNatSize = (try? await t0.load(.naturalSize)) ?? .zero
            loadedTransform = (try? await t0.load(.preferredTransform)) ?? .identity
            loadedFps = (try? await t0.load(.nominalFrameRate)) ?? 24.0
        }
        sem.signal()
    }
    sem.wait()

    guard firstTracks.first != nil else {
        throw EncoderError.message("First segment has no video track: \(manifest.segments[0].videoPath)")
    }

    let natSize = loadedNatSize.applying(loadedTransform)
    let width = max(2, Int(abs(round(natSize.width))) & ~1)
    let height = max(2, Int(abs(round(natSize.height))) & ~1)
    let detectedFps = Int(round(loadedFps))
    let fps = max(12, min(60, manifest.fps ?? (detectedFps > 0 ? detectedFps : 24)))

    let outURL = URL(fileURLWithPath: outputPath)
    try? FileManager.default.createDirectory(
        at: outURL.deletingLastPathComponent(),
        withIntermediateDirectories: true
    )
    try? FileManager.default.removeItem(at: outURL)

    let (fileType, videoSettings) = buildVideoOutputSettings(
        codec: codec,
        width: width,
        height: height,
        fps: fps,
        passName: "clay",
        explicitBitrate: nil
    )

    let writer = try AVAssetWriter(outputURL: outURL, fileType: fileType)
    writer.shouldOptimizeForNetworkUse = true

    let input = AVAssetWriterInput(mediaType: .video, outputSettings: videoSettings)
    input.expectsMediaDataInRealTime = false

    let sourceAttrs: [String: Any] = [
        kCVPixelBufferPixelFormatTypeKey as String: Int(kCVPixelFormatType_32BGRA),
        kCVPixelBufferWidthKey as String: width,
        kCVPixelBufferHeightKey as String: height,
        kCVPixelBufferCGImageCompatibilityKey as String: true,
        kCVPixelBufferCGBitmapContextCompatibilityKey as String: true
    ]
    let adaptor = AVAssetWriterInputPixelBufferAdaptor(
        assetWriterInput: input,
        sourcePixelBufferAttributes: sourceAttrs
    )
    guard writer.canAdd(input) else {
        throw EncoderError.message("AVAssetWriter cannot add video input for concat")
    }
    writer.add(input)
    guard writer.startWriting() else {
        throw EncoderError.message("AVAssetWriter.startWriting failed: \(writer.error?.localizedDescription ?? "unknown")")
    }
    writer.startSession(atSourceTime: .zero)

    let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
    var totalOutFrames = 0

    for seg in manifest.segments {
        let asset = AVURLAsset(url: URL(fileURLWithPath: seg.videoPath))
        var tracks: [AVAssetTrack] = []
        let tSem = DispatchSemaphore(value: 0)
        Task {
            if let tr = try? await asset.loadTracks(withMediaType: .video) {
                tracks = tr
            }
            tSem.signal()
        }
        tSem.wait()

        guard let vTrack = tracks.first else {
            throw EncoderError.message("Segment missing video track: \(seg.videoPath)")
        }

        let badgeImg: CGImage? = {
            guard let bp = seg.badgePngPath, !bp.isEmpty else { return nil }
            return loadCGImage(atPath: bp)
        }()

        let reader = try AVAssetReader(asset: asset)
        let readerSettings: [String: Any] = [
            kCVPixelBufferPixelFormatTypeKey as String: Int(kCVPixelFormatType_32BGRA)
        ]
        let readerOutput = AVAssetReaderTrackOutput(track: vTrack, outputSettings: readerSettings)
        readerOutput.alwaysCopiesSampleData = false
        guard reader.canAdd(readerOutput) else {
            throw EncoderError.message("Cannot attach AVAssetReaderTrackOutput for \(seg.videoPath)")
        }
        reader.add(readerOutput)
        guard reader.startReading() else {
            throw EncoderError.message("AVAssetReader failed on \(seg.videoPath): \(reader.error?.localizedDescription ?? "unknown")")
        }

        while let sample = readerOutput.copyNextSampleBuffer() {
            try autoreleasepool {
                let frameImg = try extractCGImage(from: sample, colorSpace: colorSpace)
                let px = try renderCGImageIntoPixelBuffer(
                    image: frameImg,
                    badge: badgeImg,
                    pool: adaptor.pixelBufferPool,
                    width: width,
                    height: height,
                    colorSpace: colorSpace
                )
                let pts = CMTime(value: CMTimeValue(totalOutFrames), timescale: CMTimeScale(fps))
                try appendPixelBufferBlocking(input: input, adaptor: adaptor, pixelBuffer: px, pts: pts)
                totalOutFrames += 1
            }
        }

        if reader.status == .failed {
            throw EncoderError.message("AVAssetReader failed mid-stream on \(seg.videoPath): \(reader.error?.localizedDescription ?? "unknown")")
        }
    }

    input.markAsFinished()
    try finishWriterSynchronously(writer)
    normalizeDeterministicContainer(atPath: outputPath)

    let result: [String: Any] = [
        "ok": true,
        "encoder": "Apple AVFoundation / VideoToolbox",
        "codec": codec.lowercased() == "prores422" ? "prores422" : "h264",
        "segments": manifest.segments.count,
        "frames": totalOutFrames,
        "fps": fps,
        "width": width,
        "height": height,
        "outputPath": outputPath
    ]
    let jsonData = try JSONSerialization.data(withJSONObject: result, options: [])
    if let jsonStr = String(data: jsonData, encoding: .utf8) {
        print(jsonStr)
    }
}

func runTrashCommand(args: [String]) throws {
    guard let targetPath = args.first, !targetPath.isEmpty else {
        throw EncoderError.message("Usage: ZionAVEncoder trash <folderOrFilePath>")
    }
    let fm = FileManager.default
    let srcURL = URL(fileURLWithPath: targetPath)
    guard fm.fileExists(atPath: srcURL.path) else {
        throw EncoderError.message("Target does not exist: \(srcURL.path)")
    }

    var finalTrashPath = ""
    var usedMethod = "FileManager.trashItem"
    var trashedURL: NSURL? = nil
    do {
        try fm.trashItem(at: srcURL, resultingItemURL: &trashedURL)
        finalTrashPath = (trashedURL as URL?)?.path ?? ""
    } catch {
        // Fallback for CloudStorage / network mounts where volume-level .Trashes is unsupported:
        // move non-destructively into the user's macOS Trash (~/.Trash)
        let userTrashDir = (NSHomeDirectory() as NSString).appendingPathComponent(".Trash")
        try fm.createDirectory(atPath: userTrashDir, withIntermediateDirectories: true)
        let baseName = srcURL.lastPathComponent
        var candidate = (userTrashDir as NSString).appendingPathComponent(baseName)
        if fm.fileExists(atPath: candidate) {
            let stamp = Int(Date().timeIntervalSince1970)
            candidate = (userTrashDir as NSString).appendingPathComponent("\(baseName)-\(stamp)")
        }
        try fm.moveItem(atPath: srcURL.path, toPath: candidate)
        finalTrashPath = candidate
        usedMethod = "UserTrashFallback"
    }

    let result: [String: Any] = [
        "ok": true,
        "originalPath": srcURL.path,
        "trashedPath": finalTrashPath,
        "trashPath": finalTrashPath,
        "method": usedMethod
    ]
    let jsonData = try JSONSerialization.data(withJSONObject: result, options: [])
    if let jsonStr = String(data: jsonData, encoding: .utf8) {
        print(jsonStr)
    }
}

func runInfoCommand() throws {
    let info: [String: Any] = [
        "ok": true,
        "encoder": "ZionAVEncoder",
        "backend": "Apple AVFoundation / VideoToolbox",
        "gpl": false,
        "libx264": false,
        "ffmpegBundled": false,
        "licence": "Apple macOS System Frameworks (AVFoundation, VideoToolbox, CoreMedia, CoreGraphics) — zero GPL / zero libx264",
        "codecs": ["h264", "prores422"]
    ]
    let jsonData = try JSONSerialization.data(withJSONObject: info, options: [.prettyPrinted, .sortedKeys])
    if let jsonStr = String(data: jsonData, encoding: .utf8) {
        print(jsonStr)
    }
}

do {
    let allArgs = Array(CommandLine.arguments.dropFirst())
    let subcmd = allArgs.first ?? "info"
    let rest = Array(allArgs.dropFirst())
    switch subcmd {
    case "encode":
        try runEncodeCommand(args: rest)
    case "concat":
        try runConcatCommand(args: rest)
    case "trash":
        try runTrashCommand(args: rest)
    case "info", "--buildconf", "-buildconf":
        try runInfoCommand()
    default:
        throw EncoderError.message("Unknown ZionAVEncoder subcommand: \(subcmd)")
    }
} catch {
    fputs("ZionAVEncoder error: \(error)\n", stderr)
    exit(1)
}
