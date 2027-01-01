import Foundation

nonisolated enum MessageTimestampFormatter {
    // Creating a formatter is slow and every visible row asks for one per
    // update, which stalled the slide back into a chat. DateFormatter is safe
    // to share between threads once configured.
    private static let localFormatter = makeFormatter(.autoupdatingCurrent)
    // ISO8601DateFormatter resets itself on every call; this style does not.
    private static let fractionalStyle = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
    private static let standardStyle = Date.ISO8601FormatStyle()
    // Safe to share between threads.
    nonisolated(unsafe) private static let dates = NSCache<NSString, NSDate>()

    static func string(
        from iso8601: String,
        timeZoneIdentifier: String? = nil
    ) -> String {
        guard let date = date(iso8601) else {
            return ""
        }

        let formatter = timeZoneIdentifier
            .flatMap(TimeZone.init(identifier:))
            .map(makeFormatter) ?? localFormatter
        return formatter.string(from: date)
    }

    /// Every message's time is read again for each step of a reply.
    static func date(_ value: String) -> Date? {
        if let known = dates.object(forKey: value as NSString) { return known as Date }
        guard let date = (try? fractionalStyle.parse(value)) ?? (try? standardStyle.parse(value)) else { return nil }
        dates.setObject(date as NSDate, forKey: value as NSString)
        return date
    }

    /// Today's times stand alone; older ones say which day.
    static func relativeString(from date: Date, now: Date, timeZone: TimeZone) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let parts = calendar.dateComponents([.month, .day, .hour, .minute], from: date)
        let time = String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: date), to: calendar.startOfDay(for: now)).day
        switch days {
        case 0: return time
        case 1: return "Yesterday \(time)"
        default: return String(format: "%02d-%02d ", parts.month ?? 0, parts.day ?? 0) + time
        }
    }

    private static func makeFormatter(_ timeZone: TimeZone) -> DateFormatter {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = timeZone
        formatter.dateFormat = "MM-dd HH:mm"
        return formatter
    }
}
