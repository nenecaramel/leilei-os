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
        try reading()
        try olderShelf()
        try readerSettings()
        detours()
        pageCounts()
        try syncing()
        try notes()
        print("Book shelf PASS")
    }

    static func sections() throws {
        let books = [
            book("want", .want),
            book("old", .finished, finished: "2025-03-01"),
            book("new", .finished, finished: "2026-02-01"),
            book("newest", .finished, finished: "2026-11-01"),
            book("undated", .finished),
            book("now", .reading),
        ]
        let all = BookShelf.sections(books, filter: nil)
        check(all.map(\.title) == ["Reading", "Want to Read", "Finished"], "section order")
        check(BookStatus.allCases == [.reading, .want, .finished], "filters follow the shelf")
        check(all[2].books.map(\.title) == ["newest", "new", "old", "undated"], "latest finish first, undated last")
        let finished = BookShelf.sections(books, filter: .finished)
        check(finished.map(\.title) == ["Finished"] && finished[0].books.count == 4, "filter")
        check(BookShelf.sections([], filter: nil).isEmpty, "no empty sections")

        // Going back and forth between statuses must not lose the date.
        var moved = book("moved", .finished, finished: "2025-03-01")
        moved.setStatus(.reading, now: day("2026-05-05"))
        moved.setStatus(.finished, now: day("2026-05-05"))
        check(moved.finishedAt == day("2025-03-01"), "keeps finish date")
        var first = book("first", .reading)
        first.setStatus(.finished, now: day("2026-05-05"))
        check(first.finishedAt == day("2026-05-05"), "stamps finish date")
        // Choosing Finished again must not date a book whose day is forgotten.
        first.finishedAt = nil
        first.setStatus(.finished, now: day("2026-05-05"))
        check(first.finishedAt == nil, "stays undated")
    }

    static func packing() {
        check(BookShelf.rows(widths: [40, 40, 40], available: 84, spacing: 2) == [0..<2, 2..<3], "wraps")
        check(BookShelf.rows(widths: [40, 40], available: 82, spacing: 2) == [0..<2], "exact fit")
        check(BookShelf.rows(widths: [500, 10], available: 100, spacing: 2) == [0..<1, 1..<2], "oversized book")
        check(BookShelf.rows(widths: [], available: 100, spacing: 2).isEmpty, "empty")
        check(BookShelf.rows(widths: [10], available: 0, spacing: 2) == [0..<1], "before layout")

        // The last book leans when it has a neighbor and room to do so.
        func gap(_ sizes: [(Double, Double)], _ available: Double = 300) -> Double? {
            BookShelf.leaningGap(
                sizes: sizes.map { CGSize(width: $0.0, height: $0.1) }, available: available, spacing: 2
            )
        }
        check(gap([(20, 150)]) == nil && gap([]) == nil, "nothing to lean on")
        let angle = BookShelf.leaningAngle * .pi / 180
        // The corner that touches the neighbor sits exactly on its side.
        check(abs(gap([(20, 160), (20, 150)])! - 150 * sin(angle)) < 0.001, "top corner touches")
        check(abs(gap([(20, 100), (20, 150)])! - 100 * tan(angle)) < 0.001, "rests on a shorter book")
        let needed = 20 + 150 * sin(angle) + 20 * cos(angle)
        check(gap([(20, 160), (20, 150)], needed + 0.01) != nil, "just enough room")
        check(gap([(20, 160), (20, 150)], needed - 0.01) == nil, "a full board stays upright")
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
        }

        // One flag for each highlight, spread over the book when they do not all fit.
        var marked = book("marked", .finished)
        check(BookSpine.flags(for: marked, width: 46).isEmpty, "no highlights, no flags")
        let colors: [BookHighlightColor?] = [.blue, nil, .pink, .green, .pink, .blue, .green, .yellow, .pink]
        for (index, color) in colors.enumerated().reversed() {
            marked.saveHighlight(BookHighlight(
                text: "t", color: color, anchor: BookAnchor(locator: "", progress: Double(index) / 10)
            ))
        }
        let wide = BookSpine.flags(for: marked, width: 46)
        check(wide.count == 5 && wide.first == .blue && wide.last == .pink, "from first to last")
        for width in [16.0, 23, 46] {
            let count = Double(BookSpine.flags(for: marked, width: width).count)
            check(count >= 1 && count * (BookSpine.flagWidth + BookSpine.flagGap) <= width, "flags fit \(width)")
        }
        marked.highlights = Array(marked.highlights.suffix(2))
        check(BookSpine.flags(for: marked, width: 46) == [.blue, .yellow], "in the order of the book")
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
        check(BookSpineText.author("Max Brod, Franz Kafka", height: 40) == "Max Brod", "first author in full")
        // These put the surname first or have no shorter form.
        for name in ["陀思妥耶夫斯基", "村上 春树 春树", "Dostoyevsky", "", "·"] {
            check(BookSpineText.author(name, height: 20) == name, "keeps \(name)")
        }

        // Title and author share the spine so that neither is cut without need.
        for (title, author, shown, width, height) in [
            ("卡拉马佐夫兄弟", "陀思妥耶夫斯基", "陀思妥耶夫斯基", 40.0, 114.0),
            ("地下室手记", "陀思妥耶夫斯基", "陀思妥耶夫斯基", 22, 114),
            ("Notes from Underground", "Fyodor Dostoevsky", "Dostoevsky", 18.7, 122),
            ("存在主义是一种人道主义", "萨特", "萨特", 18, 125),
            ("我们时代的神经症人格", "卡伦·霍尼", "霍尼", 23, 114),
            ("放学后", "东野圭吾", "东野圭吾", 22, 114),
        ] {
            let room = BookSpineText.authorHeight(title: title, author: author, width: width, height: height)
            let titleFit = BookSpineText.fit(title, width: width, height: height - room)
            check(titleFit.tokens == BookSpineText.tokens(title), "whole title \(title)")
            let name = BookSpineText.author(author, height: room)
            check(name.hasSuffix(shown), "whole name \(name)")
            let nameFit = BookSpineText.fit(name, width: width * 0.8, height: room)
            check(nameFit.tokens == BookSpineText.tokens(name), "name uncut \(name)")
            check(nameFit.fontSize >= 5.8 && titleFit.fontSize >= 5.8, "legible \(title)")
        }
        let crowded = BookSpineText.authorHeight(
            title: String(repeating: "长", count: 80), author: "陀思妥耶夫斯基", width: 20, height: 114
        )
        check(crowded > 0 && crowded < 57, "a very long title keeps the larger part")
        check(BookSpineText.authorHeight(title: "a", author: " ", width: 20, height: 114) == 0, "no author")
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

    static func reading() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("reading-\(UUID())")
        defer { try? FileManager.default.removeItem(at: root) }
        let files = root.appendingPathComponent("files")
        func fileCount() -> Int { (try? FileManager.default.contentsOfDirectory(atPath: files.path).count) ?? 0 }
        func staged(_ text: String) throws -> URL {
            let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID()).epub")
            try Data(text.utf8).write(to: url)
            return url
        }

        let library = BookLibrary(directory: root)
        library.load()
        let entry = book("活着", .want)
        let first = try staged("one")
        try library.save(entry, cover: nil, epub: first)
        check(FileManager.default.fileExists(atPath: first.path), "the source file is copied, not moved")
        let url = library.epubURL(for: library.books[0])!
        try check(Data(contentsOf: url) == Data("one".utf8), "file stored")
        check(library.books[0].reading?.percent == 0, "starts at zero")

        try library.update(entry.id) { $0.startReading() }
        check(library.books[0].status == .reading, "opening a wished book starts it")
        try library.update(entry.id) { $0.recordPosition("{\"a\":1}", progress: 0.327) }
        let reopened = BookLibrary(directory: root)
        reopened.load()
        check(reopened.books[0].reading?.locator == "{\"a\":1}" && reopened.books[0].reading?.percent == 32, "position survives")

        // Only the real end is 100, and reading can move back.
        var done = reopened.books[0]
        done.recordPosition("x", progress: 0.9999)
        check(done.reading?.percent == 99, "almost done is not done")
        done.recordPosition("x", progress: 1)
        check(done.reading?.percent == 100, "end")
        done.recordPosition("x", progress: .nan)
        check(done.reading?.percent == 100, "ignores an unusable value")
        done.setStatus(.finished, now: day("2026-05-05"))
        done.startReading()
        check(done.status == .finished, "opening a finished book keeps it finished")

        // A book without a file has no position to keep.
        var paper = book("paper", .reading)
        paper.recordPosition("x", progress: 0.5)
        check(paper.reading == nil, "no file, no position")

        // Replacing the file starts over and drops the old one; notes stay.
        try library.update(entry.id) {
            $0.saveHighlight(BookHighlight(text: "b", anchor: BookAnchor(locator: "2", chapter: nil, progress: 0.6)))
        }
        try library.save(library.books[0], cover: nil, epub: staged("two"))
        check(fileCount() == 1 && library.books[0].reading?.percent == 0, "replaced file")
        check(library.books[0].highlights.count == 1, "highlights stay")
        try library.update(entry.id) { $0.reading = nil }
        check(fileCount() == 0 && library.epubURL(for: library.books[0]) == nil, "removed file")
        try library.save(library.books[0], cover: nil, epub: staged("three"))
        try library.remove(entry.id)
        check(fileCount() == 0, "deleting the book removes its file")

        // An import finds the book already listed under its title.
        var sample = book("围城", .want)
        sample.isSample = true
        try library.save(sample, cover: nil)
        check(library.bookWithoutFile(titled: "围城") == nil, "samples stay samples")
        try library.save(book("围城", .finished), cover: nil)
        check(library.bookWithoutFile(titled: "围城")?.status == .finished, "found by title")
        try library.save(library.bookWithoutFile(titled: "围城")!, cover: nil, epub: staged("four"))
        check(library.bookWithoutFile(titled: "围城") == nil, "a book with a file is taken")
        for stored in library.books { try library.remove(stored.id) }

        // The shelf shows progress only for books being read.
        var shown = book("shown", .reading)
        check(shown.shelfPercent == nil, "no file, no percent")
        shown.reading = BookReading(filename: "x")
        shown.recordPosition("x", progress: 0.5)
        check(shown.shelfPercent == 50, "percent on the shelf")
        shown.setStatus(.finished)
        check(shown.shelfPercent == nil, "finished books need none")

        // A missing source leaves the shelf alone.
        do {
            try library.save(book("x", .want), cover: nil, epub: URL(fileURLWithPath: "/nowhere.epub"))
            check(false, "copy should fail")
        } catch {}
        check(library.books.isEmpty && fileCount() == 0, "failed copy rolls back")

        // Highlights follow the book; hand-written ones come last.
        var ordered = book("ordered", .reading)
        ordered.saveHighlight(BookHighlight(text: "hand", createdAt: day("2026-01-01")))
        ordered.saveHighlight(BookHighlight(text: "late", createdAt: day("2026-01-02"), anchor: BookAnchor(locator: "9", chapter: "Two", progress: 0.9)))
        var early = BookHighlight(text: "early", createdAt: day("2026-01-03"), anchor: BookAnchor(locator: "1", chapter: "One", progress: 0.1))
        ordered.saveHighlight(early)
        check(ordered.highlightsInReadingOrder.map(\.text) == ["early", "late", "hand"], "reading order")
        early.notes = [BookNote(author: .claude, text: "mine")]
        early.color = .blue
        ordered.saveHighlight(early)
        check(ordered.highlights.count == 3 && ordered.highlightsInReadingOrder[0].notes.map(\.text) == ["mine"], "edits in place")
    }

    /// The exact shape written before books could be read in the app.
    static func olderShelf() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("older-\(UUID())")
        defer { try? FileManager.default.removeItem(at: root) }
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let json = """
        {"version":1,"books":[{"id":"28010000-0000-4000-8000-0000000000B0","title":"活着","author":"余华","pageCount":191,\
        "status":"finished","finishedAt":820158030.8,"addedAt":820158030.8,"review":"r","isSample":false,\
        "highlights":[{"id":"5AD90BB5-0B57-47DF-B852-C8B2BAF01674","text":"t","page":12,"createdAt":820158094.1}]}]}
        """
        try Data(json.utf8).write(to: root.appendingPathComponent("library.json"))
        let library = BookLibrary(directory: root)
        library.load()
        check(library.state == .ready && library.books.count == 1, "older shelf opens")
        check(library.books[0].highlights[0].page == 12 && library.books[0].reading == nil, "older shelf keeps its data")
        check(library.books[0].highlights[0].notes.isEmpty, "no note, no notes")
    }

    /// A highlight used to hold one note without an author or a date.
    static func notes() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("notes-\(UUID())")
        defer { try? FileManager.default.removeItem(at: root) }
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let json = """
        {"version":1,"books":[{"id":"28010000-0000-4000-8000-0000000000B0","title":"地下室手记","author":"陀思妥耶夫斯基",\
        "status":"reading","addedAt":820158030.8,"review":"","isSample":false,"pageCount":218,\
        "highlights":[{"id":"5AD90BB5-0B57-47DF-B852-C8B2BAF01674","text":"意识太过丰富，这是一种病","color":"pink",\
        "note":"旧的","createdAt":820158094.1,"anchor":{"locator":"{}","chapter":"地下室","progress":0.04}}]}]}
        """
        let file = root.appendingPathComponent("library.json")
        try Data(json.utf8).write(to: file)
        let library = BookLibrary(directory: root)
        library.load()
        check(library.state == .ready, "shelf with an old note opens")
        var highlight = library.books[0].highlights[0]
        check(highlight.color == .pink && highlight.anchor?.chapter == "地下室", "the rest is kept")
        check(highlight.notes.map(\.text) == ["旧的"], "old note carried over")
        check(highlight.notes[0].author == .leilei && highlight.notes[0].createdAt == highlight.createdAt, "hers, from that day")

        // More notes, each with its own author and day, survive a restart.
        highlight.notes.append(BookNote(author: .claude, text: "不算病", createdAt: day("2026-12-30")))
        try library.update(library.books[0].id) { $0.saveHighlight(highlight) }
        let reopened = BookLibrary(directory: root)
        reopened.load()
        check(reopened.books[0].highlights[0].notes == highlight.notes, "notes survive")
        let stored = try String(contentsOf: file, encoding: .utf8)
        check(!stored.contains("\"note\":"), "stored in one place only")

        // Blank notes are not kept, and an earlier day moves a note up.
        highlight.notes.append(BookNote(author: .leilei, text: " \n", createdAt: day("2026-12-31")))
        highlight.notes.append(BookNote(author: .leilei, text: " 早 ", createdAt: day("2020-01-01")))
        check(highlight.tidied.notes.map(\.text) == ["早", "旧的", "不算病"], "tidied")

        // Copied with everything needed to know where it is from.
        var book = reopened.books[0]
        let noon = Calendar.current.date(from: DateComponents(year: 2026, month: 12, day: 30, hour: 12))!
        book.highlights[0].notes = [BookNote(author: .claude, text: "不算病", createdAt: noon)]
        check(book.quote(book.highlights[0]) == """
        “意识太过丰富，这是一种病”
        — 地下室手记, 陀思妥耶夫斯基 · 地下室 · p. 9

        C · 2026-12-30
        不算病
        """, "quote with source and notes")
        book.author = ""
        check(book.quote(BookHighlight(text: "t", page: 3)) == "“t”\n— 地下室手记 · p. 3", "written by hand")
        check(book.quote(BookHighlight(text: "t")) == "“t”\n— 地下室手记", "no place known")
    }

    static func readerSettings() throws {
        let name = "reader-\(UUID())"
        let defaults = UserDefaults(suiteName: name)!
        defer { defaults.removePersistentDomain(forName: name) }
        check(BookReaderSettings.load(from: defaults) == BookReaderSettings(), "defaults")
        var settings = BookReaderSettings()
        settings.theme = .sepia
        settings.scrolls = true
        settings.enlarge()
        settings.save(to: defaults)
        check(BookReaderSettings.load(from: defaults) == settings, "settings survive")
        for _ in 0..<60 { settings.enlarge() }
        check(!settings.canEnlarge && settings.fontScale == BookReaderSettings.scales.upperBound, "largest")
        for _ in 0..<60 { settings.shrink() }
        check(!settings.canShrink && settings.fontScale == BookReaderSettings.scales.lowerBound, "smallest")
        settings.enlarge()
        check(settings.canShrink, "back from the smallest")
        defaults.set(Data("junk".utf8), forKey: BookReaderSettings.key)
        check(BookReaderSettings.load(from: defaults) == BookReaderSettings(), "unreadable settings fall back")
    }

    /// Looking up a highlight keeps the page being read until reading goes on there.
    static func detours() {
        var detour = BookDetour(locator: "page", progress: 0.32)
        check(!detour.moved(), "landing")
        check(!detour.moved() && !detour.moved(), "a look around")
        check(detour.moved(), "reading went on")
        check(detour.progress == 0.32, "remembers the page it returns to")
    }

    /// Highlights go out whole; notes written elsewhere come in once.
    static func syncing() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("sync-\(UUID())")
        defer { try? FileManager.default.removeItem(at: root) }
        let library = BookLibrary(directory: root)
        check(library.syncRequest == nil, "nothing before the shelf is read")
        library.load()
        check(library.syncRequest == nil, "a new phone does not report an empty shelf")

        var entry = book("地下室手记", .reading, pages: 200)
        entry.id = UUID(uuidString: "28010000-0000-4000-8000-0000000000B0")!
        entry.author = "陀思妥耶夫斯基"
        let hers = BookNote(author: .leilei, text: "说的就是我", createdAt: day("2026-12-28"))
        let pink = BookHighlight(
            text: "意识太过丰富这是一种病", createdAt: day("2026-12-28"), notes: [hers], color: .pink,
            anchor: BookAnchor(locator: "{}", chapter: "第二章", progress: 0.1)
        )
        entry.saveHighlight(pink)
        try library.save(entry, cover: nil)
        var sample = book("sample", .finished)
        sample.isSample = true
        sample.saveHighlight(BookHighlight(text: "not hers"))
        try library.save(sample, cover: nil)

        let first = library.syncRequest!
        check(first.highlights.map(\.id) == [pink.id] && first.received.isEmpty, "her highlights only")

        func answer(_ id: UUID, on highlight: UUID, _ text: String) throws -> BookSyncResponse {
            try BookSyncResponse(json: Data("""
            {"success":true,"data":{"notes":[{"id":"\(id.uuidString.lowercased())","author":"C","text":"\(text)",\
            "noted_at":"2026-12-29T05:06:07.089Z","highlight_id":"\(highlight.uuidString.lowercased())"}]}}
            """.utf8))
        }
        let none = try BookSyncResponse(json: Data(#"{"success":true,"data":{"notes":[]}}"#.utf8))
        let mine = UUID()
        func notes() -> [BookNote] { library.book(entry.id)!.highlights[0].notes }

        // Arrives while her note is being edited: saving that keeps both.
        try library.finishSync(first, with: answer(mine, on: pink.id, "有我接着"))
        check(notes().map(\.text) == ["说的就是我", "有我接着"] && notes()[1].author == .claude, "note arrived")
        check(abs(notes()[1].createdAt.timeIntervalSince(day("2026-12-29")) + 24_832.911) < 0.001, "with its time")
        var edited = pink
        edited.notes[0].text = "就是我"
        try library.update(entry.id) { $0.saveHighlight(edited, editedFrom: pink) }
        check(notes().map(\.text) == ["就是我", "有我接着"], "saving an open sheet keeps what arrived")

        // The same answer again, as after a lost connection, adds nothing.
        try library.finishSync(first, with: answer(mine, on: pink.id, "有我接着"))
        check(notes().count == 2, "once")
        let second = library.syncRequest!
        check(second.received == [mine] && second.highlights[0].notes.count == 2, "reports it")
        print("SYNC " + String(decoding: try second.json(), as: UTF8.self))

        // Deleted before the report went out: the report survives a restart.
        try library.update(entry.id) { $0.highlights[0].notes.removeLast() }
        let reopened = BookLibrary(directory: root)
        reopened.load()
        check(reopened.syncRequest?.received == [mine], "still reports it")
        try reopened.finishSync(first, with: answer(mine, on: pink.id, "有我接着"))
        check(reopened.book(entry.id)!.highlights[0].notes.count == 1, "a deleted note stays deleted")
        try reopened.finishSync(reopened.syncRequest!, with: none)
        check(reopened.syncRequest!.received.isEmpty, "reported once")

        // A note for a highlight that is gone is left alone.
        try reopened.finishSync(reopened.syncRequest!, with: answer(UUID(), on: UUID(), "lost"))
        check(reopened.syncRequest!.received.isEmpty, "not received")

        // Deleting the last highlight is still worth telling.
        try reopened.update(entry.id) { $0.highlights = [] }
        check(reopened.syncRequest?.highlights.isEmpty == true, "an emptied shelf is reported")

        // An unreadable shelf must not look like an empty one.
        try Data("junk".utf8).write(to: root.appendingPathComponent("library.json"))
        let broken = BookLibrary(directory: root)
        broken.load()
        check(broken.syncRequest == nil, "unreadable shelf stays silent")

        // Saving a new highlight, or one edited here alone, changes nothing else.
        var alone = book("alone", .reading)
        alone.saveHighlight(pink)
        var without = pink
        without.notes = []
        alone.saveHighlight(without, editedFrom: pink)
        check(alone.highlights[0].notes.isEmpty, "a note deleted in the sheet is deleted")
    }

    static func pageCounts() {
        func pages(_ files: [String], labels: [String] = [], stated: Int? = nil) -> Int {
            var count = BookPageCount(stated: stated, labels: labels)
            files.forEach { count.add(Data($0.utf8)) }
            return count.total
        }
        func html(_ text: String) -> String {
            "<html><head><title>\(text)</title></head><body class=\"b\"><p>\(text)</p></body></html>"
        }
        let chinese = String(repeating: "雨", count: 5000)
        let english = String(repeating: "rain ", count: 3000)
        check(pages([html(chinese)]) == 10, "Chinese text")
        check(pages([html(english)]) == 8, "English text")
        // Neither markup nor indents take up a page.
        check(pages([html(String(repeating: "<span class=\"kindle-long-name\">\u{3000}\u{3000}雨</span>\n", count: 5000))]) == 10, "markup")
        // Covers, pictures and chapters each start on a page of their own.
        check(pages([html(""), html("<img src=\"a.jpg\"/>"), html("短")]) == 3, "a page each")
        check(pages([]) == 1, "never none")

        // The paper edition's own numbers win over an estimate.
        check(pages([html(chinese)], labels: ["i", "ii", "1", "2", "191", "Cover"]) == 191, "printed page numbers")
        check(pages([html(chinese)], labels: ["i", "ii"]) == 10, "no usable numbers")
        check(pages([html(chinese)], labels: ["190"], stated: 200) == 200, "stated by the book")
        check(pages([html(chinese)], stated: 0) == 10, "nothing stated")

        // Pages and percent describe the same place.
        var entry = book("活着", .reading, pages: 191)
        check(entry.page(at: 0) == 1 && entry.page(at: 0.5) == 96, "page from progress")
        check(entry.page(at: 0.9999) == 191 && entry.page(at: 1) == 191, "last page")
        check(entry.place(at: 0.5) == "p. 96", "named by page")
        entry.pageCount = nil
        check(entry.page(at: 0.5) == nil && entry.place(at: 0.5) == "50%", "named by percent")

        // Only books with a file and no number yet are counted.
        check(!entry.needsPageCount, "no file")
        entry.reading = BookReading(filename: "x")
        check(entry.needsPageCount, "imported before pages were counted")
        entry.pageCount = 191
        check(!entry.needsPageCount, "a number typed in stays")
    }
}
