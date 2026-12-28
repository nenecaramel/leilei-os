import Foundation

@main
struct Check {
    static func main() {
        let tokyo = "Asia/Tokyo"
        func expect(_ value: String, _ zone: String?, _ wanted: String) {
            let got = MessageTimestampFormatter.string(from: value, timeZoneIdentifier: zone)
            precondition(got == wanted, "\(value) in \(zone ?? "local"): \(got)")
        }
        for _ in 0..<2 {
            expect("2026-12-28T10:05:06.789Z", tokyo, "12-28 19:05")
            expect("2026-12-28T10:05:06.123456Z", tokyo, "12-28 19:05")
            expect("2026-12-28T10:05:06Z", tokyo, "12-28 19:05")
            expect("2026-12-28T18:05:06+08:00", tokyo, "12-28 19:05")
            expect("2026-12-28T18:05:06.5+08:00", tokyo, "12-28 19:05")
            // One zone must not leak into the next row or into the shared one.
            expect("2026-12-28T10:05:06Z", "UTC", "12-28 10:05")
            expect("not a date", tokyo, "")
            expect("", nil, "")
        }
        let local = DateFormatter()
        local.locale = Locale(identifier: "en_US_POSIX")
        local.dateFormat = "MM-dd HH:mm"
        let date = Date(timeIntervalSince1970: 1_798_452_306)
        expect(date.ISO8601Format(), nil, local.string(from: date))
        print("Message timestamp PASS")
    }
}
