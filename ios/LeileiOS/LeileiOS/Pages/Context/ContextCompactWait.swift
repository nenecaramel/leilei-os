import Foundation

/// Waits for a compaction for as long as Claude needs: minutes on a long chat.
/// The server ends every request itself, so there is no time limit here.
enum ContextCompactWait {
    static let toleratedFailedReads = 10

    static func finish<Request>(
        _ created: Request,
        isDone: (Request) -> Bool,
        pause: () async throws -> Void,
        read: (Request) async throws -> Request
    ) async throws -> Request {
        var request = created
        var failedReads = 0
        while !isDone(request) {
            try await pause()
            do {
                request = try await read(request)
                failedReads = 0
            } catch {
                // One lost read says nothing about the Mac's work.
                failedReads += 1
                if failedReads >= toleratedFailedReads { throw error }
            }
        }
        return request
    }
}
