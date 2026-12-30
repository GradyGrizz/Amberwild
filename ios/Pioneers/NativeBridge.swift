import AVFoundation
import Foundation
import UIKit
import WebKit

final class NativeBridge: NSObject, WKScriptMessageHandlerWithReply {
    private static let saveKeys: Set<String> = [
        "pioneers.preferences.v1", "pioneers.match.v1", "pioneers.history.v1",
        "pioneers.online-room.v1", "pioneers.custom-maps.v1", "pioneers.terrain-survey.v1", "pioneers.dev-tools.v1"
    ]
    private static let sounds: Set<String> = [
        "bandit", "card", "dice-1", "dice-2", "harvest", "piece-1", "piece-2",
        "theft", "trade", "turn-call", "victory"
    ]
    private let page: URL
    private let soundFolder: URL
    private let storeFile: URL
    private var values: [String: String]
    private var voices: [AVAudioPlayer] = []

    init(page: URL, soundFolder: URL) throws {
        self.page = page
        self.soundFolder = soundFolder
        let fileManager = FileManager.default
        let support = try fileManager.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        let folder = support.appendingPathComponent("Pioneers", isDirectory: true)
        try fileManager.createDirectory(at: folder, withIntermediateDirectories: true)
        let storeFile = folder.appendingPathComponent("game-data.json")
        self.storeFile = storeFile
        if fileManager.fileExists(atPath: storeFile.path) {
            values = try JSONDecoder().decode([String: String].self, from: Data(contentsOf: storeFile))
        } else {
            values = [:]
        }
        super.init()
        try? AVAudioSession.sharedInstance().setCategory(.ambient)
    }

    func bootstrapScript() throws -> String {
        guard let script = Bundle.main.url(forResource: "NativeBridge", withExtension: "js") else {
            throw CocoaError(.fileNoSuchFile)
        }
        let source = try String(contentsOf: script, encoding: .utf8)
        let snapshot = try JSONEncoder().encode(values).base64EncodedString()
        let roomHost = Bundle.main.object(forInfoDictionaryKey: "PioneersRoomHost") as? String ?? ""
        let host = Data(roomHost.utf8).base64EncodedString()
        return "(\(source))('\(snapshot)', '\(host)');"
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        let origin = message.frameInfo.request.url
        guard message.frameInfo.isMainFrame, origin?.isFileURL == true,
              origin?.standardizedFileURL.path == page.standardizedFileURL.path,
              let payload = message.body as? [String: Any] else {
            replyHandler(nil, "Unrecognized game message.")
            return
        }
        switch message.name {
        case "pioneersSave":
            guard let key = payload["key"] as? String, Self.saveKeys.contains(key),
                  let value = payload["value"] as? String, value.utf8.count <= 2_000_000 else {
                replyHandler(nil, "Invalid save data.")
                return
            }

            // Keep all keys in one atomic save. Retry pending changes on the next write.
            values[key] = value
            do {
                let data = try JSONEncoder().encode(values)
                try data.write(to: storeFile, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
                replyHandler(true, nil)
            } catch {
                replyHandler(nil, "Couldn’t write the save file.")
            }
        case "pioneersAudio":
            if let name = payload["name"] as? String, Self.sounds.contains(name),
               let volume = payload["volume"] as? Double, volume.isFinite {
                play(name, volume: Float(min(1, max(0, volume))))
            }
            replyHandler(true, nil)
        case "pioneersCopyRoomCode":
            guard let code = payload["code"] as? String, code.range(of: "^[2-9A-HJ-NP-Z]{6}$", options: .regularExpression) != nil else {
                replyHandler(nil, "Invalid room code.")
                return
            }
            UIPasteboard.general.string = code
            replyHandler(true, nil)
        default:
            replyHandler(nil, "Unrecognized game message.")
        }
    }

    private func play(_ name: String, volume: Float) {
        voices.removeAll { !$0.isPlaying }
        guard let player = try? AVAudioPlayer(contentsOf: soundFolder.appendingPathComponent(name + ".mp3")) else { return }
        player.volume = volume
        if player.play() { voices.append(player) }
    }
}
