import Foundation
import Observation

nonisolated struct BookCoverDraft: Equatable, Sendable {
    let jpeg: Data
    let palette: BookPalette
}

/// The books on this device. Nothing here is uploaded: the shelf is one JSON
/// file plus cover images and book files in Application Support.
@MainActor
@Observable
final class BookLibrary {
    enum State: Equatable {
        case idle
        case ready
        case failed
    }

    enum LibraryError: LocalizedError {
        case unavailable

        var errorDescription: String? {
            "The bookshelf file could not be read, so nothing was changed."
        }
    }

    private(set) var books: [Book] = []
    private(set) var state: State = .idle

    private let directory: URL

    init(directory: URL) {
        self.directory = directory
    }

    var hasSamples: Bool { books.contains(where: \.isSample) }

    func book(_ id: UUID) -> Book? {
        books.first { $0.id == id }
    }

    func coverURL(for book: Book) -> URL? {
        book.coverFilename.map(coversDirectory.appendingPathComponent)
    }

    func epubURL(for book: Book) -> URL? {
        (book.reading?.filename).map(filesDirectory.appendingPathComponent)
    }

    /// A book listed by hand that a file with this title belongs to.
    func bookWithoutFile(titled title: String) -> Book? {
        books.first { !$0.isSample && $0.reading == nil && $0.title == title }
    }

    func load() {
        guard state != .ready else { return }
        guard FileManager.default.fileExists(atPath: fileURL.path) else {
            state = .ready
            return
        }
        do {
            let archive = try JSONDecoder().decode(Archive.self, from: Data(contentsOf: fileURL))
            books = archive.books
            state = .ready
        } catch {
            state = .failed
        }
    }

    /// Adds the book or replaces the stored one. A cover draft replaces the
    /// current cover; clearing `coverFilename` removes it. A book file is
    /// copied in and read from the start; clearing `reading` removes it.
    func save(_ book: Book, cover: BookCoverDraft?, epub: URL? = nil) throws {
        guard state == .ready else { throw LibraryError.unavailable }
        var saved = book
        var added: [URL] = []
        do {
            if let cover {
                let filename = UUID().uuidString + ".jpg"
                try FileManager.default.createDirectory(at: coversDirectory, withIntermediateDirectories: true)
                let url = coversDirectory.appendingPathComponent(filename)
                try cover.jpeg.write(to: url, options: .atomic)
                added.append(url)
                saved.coverFilename = filename
                saved.palette = cover.palette
            } else if saved.coverFilename == nil {
                saved.palette = nil
            }
            if let epub {
                let filename = UUID().uuidString + ".epub"
                try FileManager.default.createDirectory(at: filesDirectory, withIntermediateDirectories: true)
                let url = filesDirectory.appendingPathComponent(filename)
                added.append(url)
                try FileManager.default.copyItem(at: epub, to: url)
                saved.reading = BookReading(filename: filename)
            }

            var next = books
            if let index = next.firstIndex(where: { $0.id == saved.id }) {
                next[index] = saved
            } else {
                next.append(saved)
            }
            try commit(next)
        } catch {
            added.forEach(removeFile)
            throw error
        }
    }

    func update(_ id: UUID, _ change: (inout Book) -> Void) throws {
        guard var book = book(id) else { return }
        change(&book)
        // An edited sample belongs to the owner and outlives the others.
        book.isSample = false
        try save(book, cover: nil)
    }

    func remove(_ id: UUID) throws {
        try commit(books.filter { $0.id != id })
    }

    func addSamples() throws {
        let known = Set(books.map(\.id))
        try commit(books + BookSamples.books().filter { !known.contains($0.id) })
    }

    func removeSamples() throws {
        try commit(books.filter { !$0.isSample })
    }

    /// The file is written first, so a failed write changes nothing on screen.
    private func commit(_ next: [Book]) throws {
        guard state == .ready else { throw LibraryError.unavailable }
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try JSONEncoder().encode(Archive(books: next)).write(to: fileURL, options: .atomic)
        let kept = Set(next.flatMap(storedFiles))
        let dropped = books.flatMap(storedFiles).filter { !kept.contains($0) }
        books = next
        dropped.forEach(removeFile)
    }

    private func storedFiles(of book: Book) -> [URL] {
        [coverURL(for: book), epubURL(for: book)].compactMap(\.self)
    }

    private func removeFile(_ url: URL) {
        try? FileManager.default.removeItem(at: url)
    }

    private var fileURL: URL { directory.appendingPathComponent("library.json") }
    private var coversDirectory: URL { directory.appendingPathComponent("covers", isDirectory: true) }
    private var filesDirectory: URL { directory.appendingPathComponent("files", isDirectory: true) }

    private nonisolated struct Archive: Codable {
        var version = 1
        var books: [Book]
    }
}
