import Foundation

nonisolated enum BookStatus: String, Codable, CaseIterable, Identifiable, Sendable {
    case reading
    case finished
    case want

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
}

nonisolated struct Book: Codable, Identifiable, Equatable, Sendable {
    var id = UUID()
    var title: String
    var author = ""
    var pageCount: Int?
    var status: BookStatus = .want
    /// Kept when the status moves away from finished, so an accidental tap
    /// does not lose the date. Only finished books show it.
    var finishedAt: Date?
    var addedAt = Date.now
    var review = ""
    var highlights: [BookHighlight] = []
    var coverFilename: String?
    /// Colors taken from the cover. Books without one get a built-in palette.
    var palette: BookPalette?
    var isSample = false

    mutating func setStatus(_ next: BookStatus, now: Date = .now) {
        status = next
        if next == .finished, finishedAt == nil {
            finishedAt = now
        }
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
