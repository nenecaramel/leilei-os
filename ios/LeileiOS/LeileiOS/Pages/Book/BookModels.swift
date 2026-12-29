import Foundation

nonisolated enum BookStatus: String, Codable, CaseIterable, Identifiable, Sendable {
    // Listed in this order wherever a status is chosen, as on the shelf.
    case reading
    case want
    case finished

    var id: String { rawValue }

    var title: String {
        switch self {
        case .reading: "Reading"
        case .finished: "Finished"
        case .want: "Want to Read"
        }
    }
}

nonisolated struct BookHighlight: Codable, Identifiable, Equatable, Sendable {
    var id = UUID()
    var text: String
    var page: Int?
    var createdAt = Date.now
    var notes: [BookNote] = []
    var color: BookHighlightColor?
    /// Where the text sits in the book. Hand-written highlights have none.
    var anchor: BookAnchor?

    /// As it is stored: no blank notes, and the rest by day.
    var tidied: BookHighlight {
        var highlight = self
        highlight.notes = notes
            .map { note in
                var note = note
                note.text = note.text.trimmingCharacters(in: .whitespacesAndNewlines)
                return note
            }
            .filter { !$0.text.isEmpty }
            .sorted { $0.createdAt < $1.createdAt }
        return highlight
    }
}

nonisolated extension BookHighlight {
    private enum OlderKeys: String, CodingKey { case note }

    /// Older shelves lack some of the keys, or hold a single note as plain
    /// text. That one was hers, from the day of the highlight.
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(UUID.self, forKey: .id)
        text = try values.decode(String.self, forKey: .text)
        page = try values.decodeIfPresent(Int.self, forKey: .page)
        createdAt = try values.decode(Date.self, forKey: .createdAt)
        color = try values.decodeIfPresent(BookHighlightColor.self, forKey: .color)
        anchor = try values.decodeIfPresent(BookAnchor.self, forKey: .anchor)
        if let notes = try values.decodeIfPresent([BookNote].self, forKey: .notes) {
            self.notes = notes
        } else if let note = try decoder.container(keyedBy: OlderKeys.self).decodeIfPresent(String.self, forKey: .note) {
            notes = [BookNote(id: id, author: .leilei, text: note, createdAt: createdAt)]
        }
    }
}

/// Signed like diary comments.
nonisolated enum BookNoteAuthor: String, Codable, CaseIterable, Identifiable, Sendable {
    case leilei = "L"
    case claude = "C"

    var id: String { rawValue }
}

nonisolated struct BookNote: Codable, Identifiable, Equatable, Sendable {
    var id = UUID()
    var author: BookNoteAuthor
    var text: String
    var createdAt = Date.now
}

nonisolated enum BookHighlightColor: String, Codable, CaseIterable, Identifiable, Sendable {
    case yellow
    case green
    case blue
    case pink

    var id: String { rawValue }
}

nonisolated struct BookAnchor: Codable, Equatable, Sendable {
    /// The reader's own location format, kept as it was given.
    var locator: String
    var chapter: String?
    /// Position in the whole book, from 0 to 1.
    var progress: Double?
}

/// The book file and how far it has been read.
nonisolated struct BookReading: Codable, Equatable, Sendable {
    var filename: String
    var locator: String?
    var progress = 0.0

    /// Reaches 100 only on the last page.
    var percent: Int { Int(progress * 100) }
}

nonisolated struct Book: Codable, Identifiable, Equatable, Sendable {
    var id = UUID()
    var title: String
    var author = ""
    var pageCount: Int?
    var status: BookStatus = .want
    /// Kept when the status moves away from finished, so an accidental tap
    /// does not lose the date. Only finished books show it; nil on one of
    /// those means the day is forgotten.
    var finishedAt: Date?
    var addedAt = Date.now
    var review = ""
    var highlights: [BookHighlight] = []
    var coverFilename: String?
    /// Colors taken from the cover. Books without one get a built-in palette.
    var palette: BookPalette?
    var isSample = false
    /// Nil for a book without a file. Optional for older shelves, as above.
    var reading: BookReading?

    /// Opening a book from the wish list means reading has begun.
    mutating func startReading() {
        if status == .want { status = .reading }
    }

    mutating func recordPosition(_ locator: String, progress: Double) {
        guard progress.isFinite else { return }
        reading?.locator = locator
        reading?.progress = min(max(progress, 0), 1)
    }

    /// Imported, but nobody has said how long it is.
    var needsPageCount: Bool { reading != nil && pageCount == nil }

    /// The page at a position in the book, from 0 to 1.
    func page(at progress: Double) -> Int? {
        pageCount.map { min(Int(progress * Double($0)) + 1, $0) }
    }

    /// A position in words: its page, or a percent while pages are unknown.
    func place(at progress: Double) -> String {
        page(at: progress).map { "p. \($0)" } ?? "\(Int(progress * 100))%"
    }

    /// Where a highlight is from: its chapter and page, as far as known.
    func place(of highlight: BookHighlight) -> String? {
        if let page = highlight.page { return "p. \(page)" }
        guard let anchor = highlight.anchor else { return nil }
        return [anchor.chapter, anchor.progress.map { place(at: $0) }].compactMap(\.self).joined(separator: " · ")
    }

    /// A highlight with its source and notes, to be read outside the app.
    func quote(_ highlight: BookHighlight) -> String {
        let name = author.isEmpty ? title : "\(title), \(author)"
        let source = [name, place(of: highlight) ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")
        let day = Date.ISO8601FormatStyle(timeZone: .current).year().month().day()
        let notes = highlight.notes.map { "\n\n\($0.author.rawValue) · \($0.createdAt.formatted(day))\n\($0.text)" }
        return "“\(highlight.text)”\n— \(source)" + notes.joined()
    }

    /// Pass the highlight as it was when editing began, so that notes which
    /// arrived in the meantime are not taken for deleted ones.
    mutating func saveHighlight(_ highlight: BookHighlight, editedFrom original: BookHighlight? = nil) {
        if let index = highlights.firstIndex(where: { $0.id == highlight.id }) {
            var saved = highlight
            if let original {
                let known = Set((original.notes + highlight.notes).map(\.id))
                saved.notes += highlights[index].notes.filter { !known.contains($0.id) }
                saved = saved.tidied
            }
            highlights[index] = saved
        } else {
            highlights.append(highlight)
        }
    }

    /// Shown on the shelf while the book is being read in the app.
    var shelfPercent: Int? { status == .reading ? reading?.percent : nil }

    /// Follows the book; highlights without a place in it come last.
    var highlightsInReadingOrder: [BookHighlight] {
        highlights.sorted {
            ($0.anchor?.progress ?? 2, $0.createdAt) < ($1.anchor?.progress ?? 2, $1.createdAt)
        }
    }

    mutating func setStatus(_ next: BookStatus, now: Date = .now) {
        // Not when it is finished already: that one has no date on purpose.
        if next == .finished, status != .finished, finishedAt == nil {
            finishedAt = now
        }
        status = next
    }
}

nonisolated struct BookColor: Codable, Equatable, Sendable {
    var red: Double
    var green: Double
    var blue: Double

    init(red: Double, green: Double, blue: Double) {
        self.red = red
        self.green = green
        self.blue = blue
    }

    init(hex: Int) {
        red = Double((hex >> 16) & 0xFF) / 255
        green = Double((hex >> 8) & 0xFF) / 255
        blue = Double(hex & 0xFF) / 255
    }

    static let paper = BookColor(hex: 0xFFFFFF)
    /// Dark enough that paper or print always reaches 4.5:1 on any color.
    static let print = BookColor(hex: 0x050505)

    /// WCAG relative luminance.
    var luminance: Double {
        func linear(_ value: Double) -> Double {
            value <= 0.04045 ? value / 12.92 : pow((value + 0.055) / 1.055, 2.4)
        }
        return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue)
    }

    var saturation: Double {
        let high = max(red, green, blue)
        return high == 0 ? 0 : (high - min(red, green, blue)) / high
    }

    func contrast(with other: BookColor) -> Double {
        let (a, b) = (luminance, other.luminance)
        return (max(a, b) + 0.05) / (min(a, b) + 0.05)
    }

    func distance(to other: BookColor) -> Double {
        let (r, g, b) = (red - other.red, green - other.green, blue - other.blue)
        return (r * r + g * g + b * b).squareRoot()
    }

    func mixed(with other: BookColor, amount: Double) -> BookColor {
        BookColor(
            red: red + (other.red - red) * amount,
            green: green + (other.green - green) * amount,
            blue: blue + (other.blue - blue) * amount
        )
    }

    /// The preferred ink when it is legible here, otherwise black or white.
    func ink(preferring preferred: BookColor? = nil) -> BookColor {
        if let preferred, preferred.contrast(with: self) >= 4.5 {
            return preferred
        }
        return Self.paper.contrast(with: self) >= Self.print.contrast(with: self)
            ? .paper
            : .print
    }
}

nonisolated struct BookPalette: Codable, Equatable, Sendable {
    var main: BookColor
    var accent: BookColor

    init(main: BookColor, accent: BookColor) {
        self.main = main
        self.accent = accent
    }

    /// Picks the two colors that stand for a cover from its RGBA pixels.
    init?(rgba: [UInt8]) {
        struct Bucket {
            var count = 0.0
            var red = 0.0
            var green = 0.0
            var blue = 0.0

            var color: BookColor {
                BookColor(red: red / count / 255, green: green / count / 255, blue: blue / count / 255)
            }
            // Vivid colors carry a cover more than their area suggests.
            var weight: Double { count * (0.35 + color.saturation) }
        }

        var buckets: [Int: Bucket] = [:]
        for offset in stride(from: 0, to: rgba.count - rgba.count % 4, by: 4) {
            let (r, g, b) = (rgba[offset], rgba[offset + 1], rgba[offset + 2])
            let key = Int(r >> 5) << 6 | Int(g >> 5) << 3 | Int(b >> 5)
            var bucket = buckets[key] ?? Bucket()
            bucket.count += 1
            bucket.red += Double(r)
            bucket.green += Double(g)
            bucket.blue += Double(b)
            buckets[key] = bucket
        }

        let ranked = buckets
            .sorted { ($0.value.weight, $0.key) > ($1.value.weight, $1.key) }
            .map(\.value.color)
        guard let first = ranked.first else { return nil }
        main = first
        accent = ranked.first { $0.distance(to: first) > 0.35 }
            ?? first.mixed(with: first.ink(), amount: 0.35)
    }
}
