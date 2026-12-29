import SwiftUI

extension LeileiAPIClient {
    func syncBooks(_ request: BookSyncRequest) async throws -> BookSyncResponse {
        try BookSyncResponse(
            json: await rawRequest(
                path: "/api/v1/books/highlights",
                method: "PUT",
                body: request.json(),
                contentType: "application/json"
            )
        )
    }
}

/// Syncs highlights whenever they change, the app comes back, or the Book page
/// opens or closes. It sits in the shell: a line marked just before leaving
/// the page still goes out. A failed sync is made up for by the next one.
struct BookSyncing: ViewModifier {
    let api: LeileiAPIClient
    let isActive: Bool
    let isBookPage: Bool

    private let library = BookLibrary.shared

    init(api: LeileiAPIClient, isActive: Bool, isBookPage: Bool) {
        self.api = api
        self.isActive = isActive
        self.isBookPage = isBookPage
    }

    private struct Trigger: Equatable {
        let isActive: Bool
        let isBookPage: Bool
        let highlights: [BookSyncRequest.Highlight]?
    }

    func body(content: Content) -> some View {
        let trigger = Trigger(
            isActive: isActive,
            isBookPage: isBookPage,
            highlights: isActive ? library.syncRequest?.highlights : nil
        )
        content.task(id: trigger) {
            guard isActive else { return }
            library.load()
            // Several edits in a row go out together.
            try? await Task.sleep(for: .seconds(1))
            guard !Task.isCancelled, let request = library.syncRequest,
                  let response = try? await api.syncBooks(request)
            else { return }
            try? library.finishSync(request, with: response)
        }
    }
}
