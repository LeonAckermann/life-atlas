// photo-tool: the macOS half of Life Atlas. Compiled automatically by pipeline/build.py.
//
//   photo-tool scan <folder>    one JSON line per image: path, title, taken, offset, lat, lon, alt
//   photo-tool classify         reads image paths from stdin, one JSON line of Vision labels per image
//   photo-tool identifiers      every label Vision's classifier knows
//   photo-tool thumbs           reads "source<TAB>target.jpg<TAB>max pixels" lines from stdin,
//                               writes a JPEG preview for each and answers "ok" or "err" per line
//
// It never modifies, moves or uploads a photo: previews are new files in the
// cache. Classification runs on-device with Apple's Vision framework.

import Foundation
import ImageIO
import Vision

let imageExtensions: Set<String> = [
    "jpg", "jpeg", "heic", "heif", "png", "tif", "tiff", "webp",
    "dng", "cr2", "cr3", "nef", "arw", "raf", "orf", "rw2",
]

func emit(_ object: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]),
          let line = String(data: data, encoding: .utf8) else { return }
    print(line)
}

func scan(_ root: String) {
    let fm = FileManager.default
    let rootURL = URL(fileURLWithPath: root)
    // Packages (e.g. a .photoslibrary) are skipped: they hold thumbnails and derivatives too.
    guard let walker = fm.enumerator(at: rootURL, includingPropertiesForKeys: [.isRegularFileKey],
                                     options: [.skipsHiddenFiles, .skipsPackageDescendants]) else {
        FileHandle.standardError.write("Cannot read folder \(root)\n".data(using: .utf8)!)
        exit(1)
    }
    for case let url as URL in walker {
        guard imageExtensions.contains(url.pathExtension.lowercased()) else { continue }
        autoreleasepool {
            var rec: [String: Any] = ["path": url.path, "title": url.lastPathComponent]
            if let source = CGImageSourceCreateWithURL(url as CFURL, nil),
               let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any] {
                if let exif = props[kCGImagePropertyExifDictionary] as? [CFString: Any] {
                    if let taken = exif[kCGImagePropertyExifDateTimeOriginal] as? String { rec["taken"] = taken }
                    if let offset = exif[kCGImagePropertyExifOffsetTimeOriginal] as? String { rec["offset"] = offset }
                }
                if rec["taken"] == nil, let tiff = props[kCGImagePropertyTIFFDictionary] as? [CFString: Any],
                   let taken = tiff[kCGImagePropertyTIFFDateTime] as? String {
                    rec["taken"] = taken
                }
                if let gps = props[kCGImagePropertyGPSDictionary] as? [CFString: Any],
                   var lat = gps[kCGImagePropertyGPSLatitude] as? Double,
                   var lon = gps[kCGImagePropertyGPSLongitude] as? Double {
                    if (gps[kCGImagePropertyGPSLatitudeRef] as? String) == "S" { lat = -lat }
                    if (gps[kCGImagePropertyGPSLongitudeRef] as? String) == "W" { lon = -lon }
                    rec["lat"] = lat
                    rec["lon"] = lon
                    if var alt = gps[kCGImagePropertyGPSAltitude] as? Double {
                        if let ref = gps[kCGImagePropertyGPSAltitudeRef] as? Int, ref == 1 { alt = -alt }
                        rec["alt"] = alt
                    }
                }
            }
            if rec["taken"] == nil, let attrs = try? fm.attributesOfItem(atPath: url.path),
               let modified = attrs[.modificationDate] as? Date {
                rec["mtime"] = modified.timeIntervalSince1970
            }
            emit(rec)
        }
    }
}

func classify() {
    while let raw = readLine() {
        let path = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if path.isEmpty { continue }
        autoreleasepool {
            var out: [String: Any] = ["path": path]
            let request = VNClassifyImageRequest()
            let handler = VNImageRequestHandler(url: URL(fileURLWithPath: path), options: [:])
            do {
                try handler.perform([request])
                let results = (request.results ?? []).filter { $0.confidence >= 0.1 }.prefix(25)
                out["labels"] = results.map { obs -> [Any] in
                    // Apple's recommended high-precision filter, when the label has a PR curve.
                    let precise = obs.hasPrecisionRecallCurve && obs.hasMinimumRecall(0.01, forPrecision: 0.9)
                    return [obs.identifier, (Double(obs.confidence) * 1000).rounded() / 1000, precise]
                }
            } catch {
                out["error"] = "\(error.localizedDescription)"
            }
            emit(out)
            fflush(stdout)
        }
    }
}

/// A JPEG preview, rotated upright, at most `size` pixels on its long side.
func makeThumb(_ src: String, _ dst: String, _ size: Int) -> Bool {
    guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: src) as CFURL, nil) else { return false }
    let options: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceThumbnailMaxPixelSize: size,
        kCGImageSourceShouldCacheImmediately: true,
    ]
    guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return false }
    let target = URL(fileURLWithPath: dst)
    try? FileManager.default.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
    let partial = URL(fileURLWithPath: dst + ".part")
    guard let out = CGImageDestinationCreateWithURL(partial as CFURL, "public.jpeg" as CFString, 1, nil) else { return false }
    CGImageDestinationAddImage(out, image, [kCGImageDestinationLossyCompressionQuality: 0.82] as CFDictionary)
    guard CGImageDestinationFinalize(out) else { return false }
    _ = try? FileManager.default.removeItem(at: target)
    return (try? FileManager.default.moveItem(at: partial, to: target)) != nil
}

func thumbs() {
    while let line = readLine() {
        let parts = line.components(separatedBy: "\t")
        let ok = parts.count == 3 && Int(parts[2]) != nil && autoreleasepool { makeThumb(parts[0], parts[1], Int(parts[2])!) }
        print(ok ? "ok" : "err")
        fflush(stdout)
    }
}

func identifiers() {
    let request = VNClassifyImageRequest()
    if let ids = try? request.supportedIdentifiers() {
        for id in ids { print(id) }
    }
}

let args = CommandLine.arguments
switch args.count > 1 ? args[1] : "" {
case "scan" where args.count > 2:
    scan(args[2])
case "classify":
    classify()
case "identifiers":
    identifiers()
case "thumbs":
    thumbs()
default:
    FileHandle.standardError.write("usage: photo-tool scan <folder> | classify < paths.txt | thumbs < jobs.tsv | identifiers\n".data(using: .utf8)!)
    exit(2)
}
