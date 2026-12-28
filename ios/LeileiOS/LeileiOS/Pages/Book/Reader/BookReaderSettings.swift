import Foundation

/// How pages look. One choice for every book on this device.
nonisolated struct BookReaderSettings: Codable, Equatable, Sendable {
    enum Theme: String, Codable, CaseIterable, Identifiable, Sendable {
        case auto
        case light
        case sepia
        case dark

        var id: String { rawValue }
        var title: String { rawValue.capitalized }
    }

    static let key = "book.reader.settings"
    static let scales = 0.7...2.5

    var theme: Theme = .auto
    private(set) var fontScale = 1.0
    var scrolls = false
    /// The color for the next highlight.
    var highlightColor: BookHighlightColor = .yellow

    var canEnlarge: Bool { fontScale < Self.scales.upperBound }
    var canShrink: Bool { fontScale > Self.scales.lowerBound }

    mutating func enlarge() { setScale(fontScale + 0.1) }
    mutating func shrink() { setScale(fontScale - 0.1) }

    private mutating func setScale(_ value: Double) {
        // Whole tenths, so repeated steps do not drift.
        let rounded = (value * 10).rounded() / 10
        fontScale = min(max(rounded, Self.scales.lowerBound), Self.scales.upperBound)
    }

    static func load(from defaults: UserDefaults = .standard) -> BookReaderSettings {
        defaults.data(forKey: key)
            .flatMap { try? JSONDecoder().decode(BookReaderSettings.self, from: $0) }
            ?? BookReaderSettings()
    }

    func save(to defaults: UserDefaults = .standard) {
        defaults.set(try? JSONEncoder().encode(self), forKey: Self.key)
    }
}

/// A look at a highlight elsewhere in the book. The page being read stays the
/// saved one until reading clearly goes on at the new place.
nonisolated struct BookDetour: Equatable, Sendable {
    let locator: String
    let progress: Double
    private var moves = 0

    init(locator: String, progress: Double) {
        self.locator = locator
        self.progress = progress
    }

    var percent: Int { Int(progress * 100) }

    /// Counts the landing and each page after it. True once it is no detour.
    mutating func moved() -> Bool {
        moves += 1
        return moves > 3
    }
}
