import Foundation

nonisolated struct BookShelfSection: Identifiable, Equatable {
    let title: String
    let books: [Book]

    var id: String { title }
}

nonisolated enum BookShelf {
    /// Reading first, then the wish list, then finished books.
    static func sections(_ books: [Book], filter: BookStatus?) -> [BookShelfSection] {
        BookStatus.allCases
            .filter { filter == nil || filter == $0 }
            .map { status in
                BookShelfSection(
                    title: status.title,
                    books: books
                        .filter { $0.status == status }
                        .sorted { order(of: $0) > order(of: $1) }
                )
            }
            .filter { !$0.books.isEmpty }
    }

    /// Latest first: finished books by finish date, all others by when they came.
    private static func order(of book: Book) -> (Date, Date) {
        (book.status == .finished ? book.finishedAt ?? .distantPast : book.addedAt, book.addedAt)
    }

    static let leaningAngle = 6.0

    /// How far from its neighbor the last book stands when it leans on it.
    /// Nil when it has none, or no room to lean.
    static func leaningGap(sizes: [CGSize], available: Double, spacing: Double) -> Double? {
        guard sizes.count > 1, let last = sizes.last else { return nil }
        let angle = leaningAngle * .pi / 180
        let neighbor = sizes[sizes.count - 2].height
        let gap = last.height * cos(angle) <= neighbor
            ? last.height * sin(angle)
            : neighbor * tan(angle)
        let others = sizes.dropLast()
        let used = others.reduce(0) { $0 + $1.width } + spacing * Double(others.count - 1)
        return used + gap + last.width * cos(angle) <= available ? gap : nil
    }

    /// Fills one shelf after another without splitting or dropping a book.
    static func rows(widths: [Double], available: Double, spacing: Double) -> [Range<Int>] {
        var rows: [Range<Int>] = []
        var start = 0
        var used = 0.0
        for (index, width) in widths.enumerated() {
            let next = index == start ? width : used + spacing + width
            if index > start, next > available {
                rows.append(start..<index)
                start = index
                used = width
            } else {
                used = next
            }
        }
        if start < widths.count {
            rows.append(start..<widths.count)
        }
        return rows
    }
}
