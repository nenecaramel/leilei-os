import Foundation
import ReadiumNavigator
import ReadiumShared
import ReadiumStreamer
import UIKit

enum BookFileError: LocalizedError {
    case unreadable
    case protected

    var errorDescription: String? {
        switch self {
        case .unreadable: "This file could not be opened as an EPUB."
        case .protected: "This EPUB is protected and can only be opened in the app it came from."
        }
    }
}

enum BookFile {
    private static let retriever = AssetRetriever(httpClient: DefaultHTTPClient())
    private static let opener = PublicationOpener(parser: EPUBParser())

    static func open(_ url: URL) async throws -> Publication {
        guard let file = FileURL(url: url),
              case .success(let asset) = await retriever.retrieve(url: file),
              case .success(let publication) = await opener.open(asset: asset, allowUserInteraction: false)
        else { throw BookFileError.unreadable }
        guard !publication.isRestricted else { throw BookFileError.protected }
        return publication
    }

    /// Nil when it was interrupted, so that no half count is kept.
    @concurrent
    nonisolated static func pageCount(of publication: Publication) async -> Int? {
        let isFixed = publication.metadata.layout == .fixed
        var count = BookPageCount(
            stated: publication.metadata.numberOfPages ?? (isFixed ? publication.readingOrder.count : nil),
            labels: publication.pageList.compactMap(\.title)
        )
        if count.needsText {
            for link in publication.readingOrder {
                guard !Task.isCancelled else { return nil }
                count.add((try? await publication.get(link)?.read().get()) ?? Data())
            }
        }
        return Task.isCancelled ? nil : count.total
    }
}

extension BookLibrary {
    /// Copies an EPUB onto the shelf. Without a given book it goes to the one
    /// already listed under the same title, or to a new one.
    func importEPUB(from url: URL, into id: Book.ID? = nil) async throws {
        let isScoped = url.startAccessingSecurityScopedResource()
        defer { if isScoped { url.stopAccessingSecurityScopedResource() } }

        let publication = try await BookFile.open(url)
        let title = publication.metadata.title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let authors = publication.metadata.authors.map(\.name).joined(separator: ", ")
        // A book is still worth reading when its cover cannot be used.
        var cover: BookCoverDraft?
        if case .success(let image?) = await publication.coverFitting(maxSize: CGSize(width: 1800, height: 1800)),
           let data = image.pngData() {
            cover = try? await BookCoverProcessor.draft(from: data)
        }

        let name = title.isEmpty ? url.deletingPathExtension().lastPathComponent : title
        var entry = id.flatMap(book) ?? bookWithoutFile(titled: name) ?? Book(title: name)
        if entry.author.isEmpty { entry.author = authors }
        if entry.pageCount == nil { entry.pageCount = await BookFile.pageCount(of: publication) }
        entry.isSample = false
        try save(entry, cover: entry.coverFilename == nil ? cover : nil, epub: url)
    }

    /// For books imported before pages were counted, or with the number cleared.
    func countMissingPages() async {
        for book in books where book.needsPageCount {
            guard let url = epubURL(for: book),
                  let publication = try? await BookFile.open(url),
                  let count = await BookFile.pageCount(of: publication)
            else { continue }
            try? update(book.id) {
                if $0.needsPageCount { $0.pageCount = count }
            }
        }
    }
}
