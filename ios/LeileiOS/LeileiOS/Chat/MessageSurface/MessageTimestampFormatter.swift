import Foundation

enum MessageTimestampFormatter {
    // Creating a formatter is slow and every visible row asks for one per
    // update, which stalled the slide back into a chat. DateFormatter is safe
    // to share between threads once configured.
    nonisolated(unsafe) private static let localFormatter = makeFormatter(.autoupdatingCurrent)
    // ISO8601DateFormatter resets itself on every call; this style does not.
    private static let fractionalStyle = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
    private static let standardStyle = Date.ISO8601FormatStyle()

    static func string(
        from iso8601: String,
        timeZoneIdentifier: String? = nil
    ) -> String {
        guard let date = parse(iso8601) else {
            return ""
        }

        let formatter = timeZoneIdentifier
            .flatMap(TimeZone.init(identifier:))
            .map(makeFormatter) ?? localFormatter
        return formatter.string(from: date)
    }

    private static func parse(_ value: String) -> Date? {
        (try? fractionalStyle.parse(value)) ?? (try? standardStyle.parse(value))
    }

    private static func makeFormatter(_ timeZone: TimeZone) -> DateFormatter {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = timeZone
        formatter.dateFormat = "MM-dd HH:mm"
        return formatter
    }
}
