import Foundation

/// The generated look of one book. It depends only on the book itself, so a
/// spine never changes between launches.
nonisolated struct BookSpine: Equatable {
    enum Pattern: Equatable {
        case plain
        case band
        case rules
        /// The lower part shows a strip of the real cover.
        case art
    }

    static let widthRange = 16.0...46.0
    static let heightRange = 142.0...172.0

    let width: Double
    let height: Double
    let pattern: Pattern
    let palette: BookPalette
    /// Title color on the main color.
    let ink: BookColor
    /// Author color on the accent band.
    let bandInk: BookColor

    init(_ book: Book) {
        let bytes = book.id.uuid
        let pages = Double(book.pageCount ?? 260)
        width = min(max(12 + pages * 0.045, Self.widthRange.lowerBound), Self.widthRange.upperBound)
        let span = Self.heightRange.upperBound - Self.heightRange.lowerBound
        height = (Self.heightRange.lowerBound + span * Double(bytes.0) / 255).rounded()
        palette = book.palette ?? Self.palettes[Int(bytes.1) % Self.palettes.count]

        let patterns: [Pattern] = book.coverFilename == nil
            ? [.plain, .band, .rules]
            : [.art, .plain, .art, .band]
        pattern = patterns[Int(bytes.2) % patterns.count]
        ink = palette.main.ink(preferring: palette.accent)
        bandInk = palette.accent.ink(preferring: palette.main)
    }

    private static let palettes: [BookPalette] = [
        (0x1F3A5F, 0xE8D8B4), (0xB5382A, 0xF6E7CF), (0xF2EDE2, 0x2F2B28),
        (0x2E5E4E, 0xE9C46A), (0xCBB2D6, 0x3B2A4A), (0x202124, 0xD9A441),
        (0xE9A23B, 0x3A2415), (0x8FB8DE, 0x16324F), (0xF7D9D9, 0x9C2F3F),
        (0x5B2333, 0xF1DAC4), (0xBFD8B8, 0x24452E), (0xFFFFFF, 0xC8402F),
        (0x3F4E8C, 0xF4F1DE), (0xF6DC7A, 0x37342A), (0x6B7F82, 0xF7F3E8),
        (0xD96C4F, 0x2B1B17),
    ].map { BookPalette(main: BookColor(hex: $0.0), accent: BookColor(hex: $0.1)) }
}
