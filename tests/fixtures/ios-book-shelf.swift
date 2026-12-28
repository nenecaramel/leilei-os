import Foundation

@MainActor
func check(_ condition: @autoclosure () throws -> Bool, _ label: String) rethrows {
    guard try condition() else {
        print("FAIL \(label)")
        exit(1)
    }
}

func day(_ text: String) -> Date {
    ISO8601DateFormatter().date(from: text + "T12:00:00Z")!
}

func book(_ title: String, _ status: BookStatus, finished: String? = nil, added: String = "2026-01-01", pages: Int? = nil) -> Book {
    Book(title: title, pageCount: pages, status: status, finishedAt: finished.map(day), addedAt: day(added))
}

@main
@MainActor
struct Checks {
    static func main() throws {
        try sections()
        packing()
        spines()
        inks()
        spineText()
        palettes()
        try library()
        print("Book shelf PASS")
    }

    static func sections() throws {
        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = TimeZone(identifier: "UTC")!
        let books = [
            book("want", .want),
            book("old", .finished, finished: "2025-03-01"),
            book("new", .finished, finished: "2026-02-01"),
            book("newest", .finished, finished: "2026-11-01"),
            book("undated", .finished),
            book("now", .reading),
        ]
        let all = BookShelf.sections(books, filter: nil, calendar: utc)
        check(all.map(\.title) == ["Reading", "2026", "2025", "Finished", "Want to Read"], "section order")
        check(all[1].books.map(\.title) == ["newest", "new"], "latest finish first")
        let finished = BookShelf.sections(books, filter: .finished, calendar: utc)
        check(finished.flatMap(\.books).count == 4, "filter")
        check(BookShelf.sections([], filter: nil, calendar: utc).isEmpty, "no empty sections")

        // Going back and forth between statuses must not lose the date.
        var moved = book("moved", .finished, finished: "2025-03-01")
        moved.setStatus(.reading, now: day("2026-05-05"))
        moved.setStatus(.finished, now: day("2026-05-05"))
        check(moved.finishedAt == day("2025-03-01"), "keeps finish date")
        var first = book("first", .reading)
        first.setStatus(.finished, now: day("2026-05-05"))
        check(first.finishedAt == day("2026-05-05"), "stamps finish date")
    }

    static func packing() {
        check(BookShelf.rows(widths: [40, 40, 40], available: 84, spacing: 2) == [0..<2, 2..<3], "wraps")
        check(BookShelf.rows(widths: [40, 40], available: 82, spacing: 2) == [0..<2], "exact fit")
        check(BookShelf.rows(widths: [500, 10], available: 100, spacing: 2) == [0..<1, 1..<2], "oversized book")
        check(BookShelf.rows(widths: [], available: 100, spacing: 2).isEmpty, "empty")
        check(BookShelf.rows(widths: [10], available: 0, spacing: 2) == [0..<1], "before layout")
    }

    static func spines() {
        let thin = BookSpine(book("a", .want, pages: 90))
        let thick = BookSpine(book("a", .want, pages: 800))
        check(thin.width < thick.width, "pages set thickness")
        check(BookSpine(book("a", .want, pages: 90_000)).width <= BookSpine.widthRange.upperBound, "bounded")
        check(BookSpine(book("a", .want, pages: 1)).width >= BookSpine.widthRange.lowerBound, "readable")
        let same = book("a", .want)
        check(BookSpine(same) == BookSpine(same), "stable between launches")
        for _ in 0..<300 {
            let spine = BookSpine(book("a", .want))
            check(BookSpine.heightRange.contains(spine.height), "height range")
            check(spine.ink.contrast(with: spine.palette.main) >= 4.5, "title contrast")
            check(spine.bandInk.contrast(with: spine.palette.accent) >= 4.5, "band contrast")
            check(spine.pattern != .art, "art needs a cover")
        }
    }

    static func inks() {
        for red in stride(from: 0, through: 255, by: 15) {
            for green in stride(from: 0, through: 255, by: 15) {
                for blue in stride(from: 0, through: 255, by: 15) {
                    let color = BookColor(hex: red << 16 | green << 8 | blue)
                    check(color.ink().contrast(with: color) >= 4.5, "ink on any cover")
                }
            }
        }
    }

    static func spineText() {
        check(BookSpineText.tokens("活着") == [.upright("活"), .upright("着")], "cjk upright")
        check(BookSpineText.tokens("The Trial") == [.sideways("The Trial")], "latin sideways")
        check(BookSpineText.tokens("1984") == [.sideways("1984")], "long number sideways")
        check(BookSpineText.tokens("三体 2") == [.upright("三"), .upright("体"), .upright("2")], "short number upright")
        check(BookSpineText.tokens("《论语》").first == .upright("︽"), "vertical brackets")
        check(BookSpineText.tokens("C++ 入门") == [.sideways("C++"), .upright("入"), .upright("门")], "mixed")
        check(BookSpineText.tokens("  ").isEmpty, "blank")

        let short = BookSpineText.fit("活着", width: 28, height: 100)
        let long = BookSpineText.fit("百年孤独与霍乱时期的爱情", width: 28, height: 100)
        check(short.fontSize > long.fontSize, "shrinks to fit")
        for title in ["活着", String(repeating: "长", count: 200), String(repeating: "word ", count: 60), "人类简史：从动物到上帝的漫长历史", "A" + String(repeating: "书", count: 90)] {
            for width in [14.0, 28.0, 46.0] {
                let fit = BookSpineText.fit(title, width: width, height: 100)
                check(!fit.tokens.isEmpty, "keeps text")
                check(BookSpineText.length(fit.tokens) * fit.fontSize <= 100.01, "fits \(title.prefix(8)) \(width)")
            }
        }
        let subtitle = BookSpineText.fit("人类简史：从动物到上帝的漫长历史", width: 28, height: 100)
        check(subtitle.tokens == BookSpineText.tokens("人类简史"), "drops a long subtitle")

        // A full name stays when there is room, otherwise only the surname does.
        check(BookSpineText.author("加西亚·马尔克斯", height: 100) == "加西亚·马尔克斯", "full name fits")
        for (name, surname) in [
            ("加西亚·马尔克斯", "马尔克斯"), ("尤瓦尔・赫拉利", "赫拉利"), ("J·K·罗琳", "罗琳"),
            ("Franz Kafka", "Kafka"), ("Virginia Woolf ", "Woolf"), ("Franz Kafka, Max Brod", "Kafka"),
            ("加西亚·马尔克斯、尤瓦尔·赫拉利", "马尔克斯"),
        ] {
            check(BookSpineText.author(name, height: 34) == surname, "surname of \(name)")
        }
        // These put the surname first or have no shorter form.
        for name in ["陀思妥耶夫斯基", "村上 春树 春树", "Dostoyevsky", "", "·"] {
            check(BookSpineText.author(name, height: 20) == name, "keeps \(name)")
        }
    }

    static func palettes() {
        func pixels(_ parts: [(UInt8, UInt8, UInt8, Int)]) -> [UInt8] {
            parts.flatMap { part in Array(repeating: [part.0, part.1, part.2, 255], count: part.3).flatMap { $0 } }
        }
        let blue = BookPalette(rgba: pixels([(20, 60, 200, 700), (250, 210, 40, 300)]))!
        check(blue.main.blue > 0.7 && blue.main.red < 0.2, "dominant color")
        check(blue.accent.red > 0.9 && blue.accent.blue < 0.3, "second color")
        // A small red title on white paper: paper stays the main color.
        let white = BookPalette(rgba: pixels([(250, 250, 250, 950), (200, 20, 20, 50)]))!
        check(white.main.red > 0.9 && white.main.blue > 0.9, "white cover stays white")
        let flat = BookPalette(rgba: pixels([(128, 128, 128, 100)]))!
        check(flat.main != flat.accent, "flat cover still gets an accent")
        check(BookPalette(rgba: []) == nil, "no pixels")
    }

    static func library() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("books-\(UUID())")
        defer { try? FileManager.default.removeItem(at: root) }
        let covers = root.appendingPathComponent("covers")
        func coverFiles() -> Int { (try? FileManager.default.contentsOfDirectory(atPath: covers.path).count) ?? 0 }
        let file = root.appendingPathComponent("library.json")

        let first = BookLibrary(directory: root)
        first.load()
        check(first.state == .ready && first.books.isEmpty, "fresh library")
        let palette = BookPalette(main: BookColor(hex: 0x223344), accent: BookColor(hex: 0xEEDDCC))
        var entry = book("活着", .reading, pages: 191)
        try first.save(entry, cover: BookCoverDraft(jpeg: Data([1, 2]), palette: palette))
        try first.update(entry.id) {
            $0.review = "好看"
            $0.highlights.append(BookHighlight(text: "人是为活着本身而活着的", page: 3))
        }
        check(coverFiles() == 1, "cover stored")

        let second = BookLibrary(directory: root)
        second.load()
        check(second.books == first.books && second.books[0].palette == palette, "round trip")
        check(second.books[0].review == "好看" && second.books[0].highlights.count == 1, "notes survive")

        entry = second.books[0]
        try second.save(entry, cover: BookCoverDraft(jpeg: Data([3]), palette: palette))
        check(coverFiles() == 1, "replaced cover removed")
        try check(Data(contentsOf: second.coverURL(for: second.books[0])!) == Data([3]), "new cover kept")

        try second.addSamples()
        check(second.books.count > 10 && second.hasSamples, "samples")
        try second.addSamples()
        check(Set(second.books.map(\.id)).count == second.books.count, "samples added once")
        // A sample the owner wrote in is theirs now.
        let sample = second.books.first { $0.isSample }!
        try second.update(sample.id) { $0.review = "mine" }
        try second.removeSamples()
        check(Set(second.books.map(\.id)) == [entry.id, sample.id], "only untouched samples removed")
        try second.remove(sample.id)
        try second.remove(entry.id)
        check(second.books.isEmpty && coverFiles() == 0, "delete removes the cover")

        // An unreadable file must never be replaced by an empty shelf.
        try Data("{broken".utf8).write(to: file)
        let broken = BookLibrary(directory: root)
        broken.load()
        check(broken.state == .failed, "reports unreadable file")
        do {
            try broken.save(book("x", .want), cover: nil)
            check(false, "refuses to overwrite")
        } catch {}
        try check(Data(contentsOf: file) == Data("{broken".utf8), "file untouched")

        // A failed write leaves both the shelf and the covers as they were.
        try FileManager.default.removeItem(at: file)
        let blocked = BookLibrary(directory: root)
        blocked.load()
        try FileManager.default.createDirectory(at: file.appendingPathComponent("in-the-way"), withIntermediateDirectories: true)
        do {
            try blocked.save(book("x", .want), cover: BookCoverDraft(jpeg: Data([9]), palette: palette))
            check(false, "write should fail")
        } catch {}
        check(blocked.books.isEmpty && coverFiles() == 0, "failed write rolls back")
    }
}
