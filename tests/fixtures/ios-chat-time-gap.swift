import Foundation

@main
struct TimeGapCheck {
    static func main() {
        let utc = TimeZone(identifier: "UTC")!
        let now = MessageTimestampFormatter.date("2027-01-02T15:00:00Z")!
        typealias Message = NativeLiveTimeGap.Message
        func check(_ name: String, _ messages: [Message], _ wanted: [String: String], now day: Date? = nil) {
            let got = NativeLiveTimeGap.labels(messages, now: day ?? now, timeZone: utc)
            precondition(got == wanted, "\(name): \(got)")
        }
        func at(_ id: String, _ start: String?, _ end: String? = nil, zone: String? = nil) -> Message {
            Message(id: id, start: start.map { "2027-01-02T\($0)Z" }, end: end.map { "2027-01-02T\($0)Z" }, timeZone: zone)
        }
        check("nothing", [], [:])
        check("the first message has none", [at("a", "10:00:00")], [:])
        check("close together", [at("a", "10:00:00"), at("b", "10:29:59")], [:])
        check("half an hour", [at("a", "10:00:00"), at("b", "10:30:00.000")], ["b": "10:30"])
        check("counted from the message right before", [at("a", "10:00:00"), at("b", "10:20:00"), at("c", "10:40:00")], [:])
        check("a long reply is no silence", [at("a", "10:00:00", "10:50:00"), at("b", "11:00:00")], [:])
        check("the silence starts where the reply ended", [at("a", "10:00:00", "10:50:00"), at("b", "11:20:00")], ["b": "11:20"])
        check("an end before its start", [at("a", "10:00:00", "09:00:00"), at("b", "10:10:00")], [:])
        check("lines without a time do not interrupt", [at("a", "10:00:00"), at("line", nil), at("b", "10:10:00"), at("line2", nil), at("c", "12:00:00")], ["c": "12:00"])
        check("an unreadable time is passed over", [at("a", "10:00:00"), at("x", "soon"), at("b", "10:45:00")], ["b": "10:45"])
        check("a clock that runs behind", [at("a", "10:00:00"), at("b", "09:00:00")], [:])
        check("no way back in time", [at("a", "10:00:00"), at("b", "09:00:00"), at("c", "10:10:00")], [:])
        check("a reply that outlasts the next message", [at("a", "10:00:00", "11:00:00"), at("b", "10:05:00"), at("c", "11:10:00")], [:])
        check("where it was written", [at("a", "10:00:00"), at("b", "11:00:00", zone: "Asia/Tokyo")], ["b": "Yesterday 20:00"])

        let days = [
            Message(id: "a", start: "2026-12-30T08:00:00Z", end: nil),
            Message(id: "b", start: "2026-12-31T09:05:00Z", end: nil),
            Message(id: "c", start: "2027-01-01T23:59:00Z", end: nil),
            Message(id: "d", start: "2027-01-02T09:05:00Z", end: nil),
        ]
        check("which day", days, ["b": "12-31 09:05", "c": "Yesterday 23:59", "d": "09:05"])
        check("after midnight", days, ["b": "12-31 09:05", "c": "01-01 23:59", "d": "Yesterday 09:05"], now: MessageTimestampFormatter.date("2027-01-03T00:00:01Z")!)
        print("Chat time gap PASS")
    }
}
