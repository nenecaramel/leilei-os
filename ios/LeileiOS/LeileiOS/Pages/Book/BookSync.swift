import Foundation

/// Every highlight on this phone, for the server that lets Claude read them
/// and write notes. Book files, covers and reviews stay on the phone.
nonisolated struct BookSyncRequest: Encodable, Equatable, Sendable {
    struct Source: Encodable, Equatable, Sendable {
        var id: UUID
        var title: String
        var author: String
    }

    struct Note: Encodable, Equatable, Sendable {
        var id: UUID
        var author: BookNoteAuthor
        var text: String
        var notedAt: Date
    }

    struct Highlight: Encodable, Equatable, Sendable {
        var id: UUID
        var book: Source
        var text: String
        var place: String?
        var color: BookHighlightColor
        var highlightedAt: Date
        var notes: [Note]
    }

    var highlights: [Highlight]
    /// Notes that arrived, even if they were deleted again since.
    var received: [UUID]

    init(books: [Book], received: [UUID]) {
        self.received = received
        highlights = books.filter { !$0.isSample }.flatMap { book in
            // One blank text would make the server refuse all of them.
            book.highlights.map(\.tidied).filter { !$0.text.allSatisfy(\.isWhitespace) }.map { highlight in
                Highlight(
                    id: highlight.id,
                    book: Source(id: book.id, title: book.title, author: book.author),
                    text: highlight.text,
                    place: book.place(of: highlight),
                    color: highlight.color ?? .yellow,
                    highlightedAt: highlight.createdAt,
                    notes: highlight.notes.map {
                        Note(id: $0.id, author: $0.author, text: $0.text, notedAt: $0.createdAt)
                    }
                )
            }
        }
    }

    func json() throws -> Data {
        let encoder = JSONEncoder()
        encoder.keyEncodingStrategy = .convertToSnakeCase
        encoder.dateEncodingStrategy = .custom { date, encoder in
            var container = encoder.singleValueContainer()
            try container.encode(date.formatted(BookSyncResponse.dateFormat))
        }
        return try encoder.encode(self)
    }
}

/// Notes the phone does not have yet.
nonisolated struct BookSyncResponse: Decodable, Sendable {
    struct Note: Decodable, Sendable {
        var id: UUID
        var highlightId: UUID
        var author: BookNoteAuthor
        var text: String
        var notedAt: Date
    }

    var notes: [Note]

    static let dateFormat = Date.ISO8601FormatStyle(includingFractionalSeconds: true)

    init(json: Data) throws {
        struct Envelope: Decodable { var data: BookSyncResponse }
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        decoder.dateDecodingStrategy = .custom { decoder in
            try Self.dateFormat.parse(decoder.singleValueContainer().decode(String.self))
        }
        self = try decoder.decode(Envelope.self, from: json).data
    }
}

/// Kept with the shelf, so a restart neither repeats nor forgets a note.
nonisolated struct BookSyncState: Codable, Equatable, Sendable {
    /// Arrived here, but the server has not heard of it yet.
    var received: [UUID] = []
    /// Until then an empty shelf is a new phone, not a cleared one.
    var hasSent = false
}
