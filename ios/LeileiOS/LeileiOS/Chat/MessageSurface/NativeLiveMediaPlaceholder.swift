import Foundation
import CoreGraphics

// A placeholder takes the frame its loaded image will take, so a row's height
// does not change when the image arrives (the lazy list would jump).
enum NativeLiveStickerLayout {
    static let side = 220.0
    static func size(aspectRatio: Double?) -> CGSize {
        guard let ratio = aspectRatio, ratio.isFinite, ratio > 0 else { return CGSize(width:side,height:side) }
        return ratio >= 1 ? CGSize(width:side,height:side/ratio) : CGSize(width:side*ratio,height:side)
    }
}

enum NativeLiveImagePlaceholder {
    // Only states that can still produce an image hold the image's frame; the
    // rest keep the file row with its status and actions.
    static func keepsImageFrame(kind: NativeLiveMediaKind, state: NativeLiveMediaState, failed: Bool) -> Bool {
        kind == .bitmap && !failed && (state == .ready || state == .loading || state == .loaded)
    }
}

// Remembers each image's shape by content, across launches, so a sticker's
// first frame already has its loaded size. Bounded; the oldest shape goes first.
nonisolated final class NativeLiveImageAspectMemory: @unchecked Sendable {
    static let shared = NativeLiveImageAspectMemory(defaults:.standard)
    private struct Entry: Codable { let key: String; let ratio: Double }
    private let defaults: UserDefaults
    private let limit: Int
    private let storageKey = "nativeLive.imageAspectRatios.v1"
    private let lock = NSLock()
    private var entries: [Entry]
    private var ratios: [String: Double]

    init(defaults: UserDefaults, limit: Int = 2000) {
        self.defaults = defaults
        self.limit = max(1,limit)
        let stored = defaults.data(forKey:storageKey).flatMap { try? JSONDecoder().decode([Entry].self,from:$0) } ?? []
        entries = Array(stored.filter { $0.ratio.isFinite && $0.ratio > 0 }.suffix(self.limit))
        ratios = Dictionary(entries.map { ($0.key,$0.ratio) },uniquingKeysWith:{ _, last in last })
    }

    func aspectRatio(for input: NativeLiveAttachmentPresentationInput) -> Double? {
        guard let key = Self.key(input) else { return nil }
        lock.lock(); defer { lock.unlock() }
        return ratios[key]
    }

    func record(_ ratio: Double, for input: NativeLiveAttachmentPresentationInput) {
        guard ratio.isFinite, ratio > 0, let key = Self.key(input) else { return }
        lock.lock(); defer { lock.unlock() }
        if let known = ratios[key], abs(known - ratio) < 0.001 { return }
        entries.removeAll { $0.key == key }
        entries.append(.init(key:key,ratio:ratio))
        if entries.count > limit { entries.removeFirst(entries.count - limit) }
        ratios = Dictionary(entries.map { ($0.key,$0.ratio) },uniquingKeysWith:{ _, last in last })
        if let data = try? JSONEncoder().encode(entries) { defaults.set(data,forKey:storageKey) }
    }

    private static func key(_ input: NativeLiveAttachmentPresentationInput) -> String? {
        if let sha = input.sha256, !sha.isEmpty { return "sha:\(sha)" }
        if let id = input.entityID, !id.isEmpty { return "id:\(id)" }
        return nil
    }
}
