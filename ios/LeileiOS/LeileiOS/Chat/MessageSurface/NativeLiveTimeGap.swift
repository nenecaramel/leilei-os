import Foundation

/// A time between two messages that are far apart, whoever wrote them.
nonisolated enum NativeLiveTimeGap {
    struct Message {
        let id: String
        let start: String?
        /// A long reply ends much later than it starts; the silence counts from there.
        let end: String?
        /// Where the message was written, if that is known.
        var timeZone: String?
    }

    static let threshold: TimeInterval = 30 * 60

    /// The text above each message that follows a silence, by the message's ID.
    /// The first message has none: what came before it may not be loaded.
    static func labels(_ messages: [Message], now: Date = .now, timeZone: TimeZone = .autoupdatingCurrent) -> [String: String] {
        var labels: [String: String] = [:]
        var previousEnd: Date?
        for message in messages {
            guard let start = message.start.flatMap(MessageTimestampFormatter.date) else { continue }
            if let previousEnd, start.timeIntervalSince(previousEnd) >= threshold {
                labels[message.id] = MessageTimestampFormatter.relativeString(
                    from: start, now: now, timeZone: message.timeZone.flatMap(TimeZone.init(identifier:)) ?? timeZone
                )
            }
            // Never back in time: a late reply may end after the next message.
            previousEnd = [previousEnd, start, message.end.flatMap(MessageTimestampFormatter.date)].compactMap { $0 }.max()
        }
        return labels
    }
}
