import Foundation

nonisolated struct BookShelfSection: Identifiable, Equatable {
    let title: String
    let books: [Book]

    var id: String { title }
}

nonisolated enum BookShelf {
    /// Reading first, then the wish list, then finished books by year.
    static func sections(
        _ books: [Book],
        filter: BookStatus?,
        calendar: Calendar = .current
    ) -> [BookShelfSection] {
        func added(_ status: BookStatus) -> [Book] {
            books
                .filter { $0.status == status }
                .sorted { $0.addedAt > $1.addedAt }
        }

        var sections: [BookShelfSection] = []
        if filter == nil || filter == .reading {
            sections.append(.init(title: BookStatus.reading.title, books: added(.reading)))
        }
        if filter == nil || filter == .want {
            sections.append(.init(title: BookStatus.want.title, books: added(.want)))
        }
        if filter == nil || filter == .finished {
            let finished = books.filter { $0.status == .finished }
            let years = Dictionary(grouping: finished) { book in
                book.finishedAt.map { calendar.component(.year, from: $0) }
            }
            for year in years.keys.compactMap({ $0 }).sorted(by: >) {
                let shelf = years[year, default: []].sorted {
                    ($0.finishedAt ?? .distantPast) > ($1.finishedAt ?? .distantPast)
                }
                sections.append(.init(title: String(year), books: shelf))
            }
            sections.append(
                .init(
                    title: BookStatus.finished.title,
                    books: added(.finished).filter { $0.finishedAt == nil }
                )
            )
        }
        return sections.filter { !$0.books.isEmpty }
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
