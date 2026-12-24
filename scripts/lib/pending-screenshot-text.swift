// Local macOS acceptance only. Read the actual PNG pixels independently of Electron.
import Foundation
import Vision

let texts = try CommandLine.arguments.dropFirst().map { file -> String in
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    // Avoid Vision accelerator errors on some Apple Silicon hosts.
    request.usesCPUOnly = true
    request.recognitionLanguages = ["en-US"]
    request.usesLanguageCorrection = false
    try VNImageRequestHandler(url: URL(fileURLWithPath: file), options: [:]).perform([request])
    return (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: " ")
}
FileHandle.standardOutput.write(try JSONEncoder().encode(texts))
