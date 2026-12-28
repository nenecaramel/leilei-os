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
