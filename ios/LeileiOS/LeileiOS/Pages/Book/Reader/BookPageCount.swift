import Foundation

/// How many pages a book file would have on paper. Unlike screens, this does
/// not change with the text size.
nonisolated struct BookPageCount {
    /// Typical of a paperback. Latin letters are counted without spaces.
    private static let wideCharactersPerPage = 500.0
    private static let narrowCharactersPerPage = 1500.0

    /// Known from the paper edition; wins over the estimate.
    private let printed: Int?
    private var estimate = 0

    /// - Parameters:
    ///   - stated: The page count the book gives for itself.
    ///   - labels: Names of the printed pages marked in the book.
    init(stated: Int?, labels: [String]) {
        let numbers = labels.compactMap { Int($0.trimmingCharacters(in: .whitespacesAndNewlines)) }
        printed = [stated, numbers.max()].compactMap(\.self).first { $0 > 0 }
    }

    var total: Int { max(printed ?? estimate, 1) }
    var needsText: Bool { printed == nil }

    /// Adds one file of the book. Each starts on a new page, as chapters do.
    mutating func add(_ html: Data) {
        var wide = 0.0
        var narrow = 0.0
        let start = html.range(of: Data("<body".utf8))?.lowerBound ?? html.startIndex
        html[start...].withUnsafeBytes { bytes in
            var isTag = false
            var index = 0
            while index < bytes.count {
                let byte = bytes[index]
                switch byte {
                case UInt8(ascii: "<"): isTag = true
                case UInt8(ascii: ">"): isTag = false
                // Spaces, and the rest of a character already counted.
                case _ where isTag, 0...0x20, 0x80..<0xC0: break
                // The full-width space that indents Chinese paragraphs.
                case 0xE3 where bytes[index...].starts(with: [0xE3, 0x80, 0x80]): break
                case 0xE3...: wide += 1
                default: narrow += 1
                }
                index += 1
            }
        }
        let pages = wide / Self.wideCharactersPerPage + narrow / Self.narrowCharactersPerPage
        estimate += max(Int(pages.rounded(.up)), 1)
    }
}
