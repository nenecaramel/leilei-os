import Foundation

struct Offline: Error {}

@main struct Check {
    static func run(_ answers: [String?]) async throws -> (String, Int) {
        var reads = 0
        let last = try await ContextCompactWait.finish(
            "pending",
            isDone: { $0 != "pending" && $0 != "reserved" },
            pause: {},
            read: { _ in
                defer { reads += 1 }
                guard let answer = answers[min(reads, answers.count - 1)] else { throw Offline() }
                return answer
            }
        )
        return (last, reads)
    }

    static func main() async throws {
        // Five minutes of one-second reads used to end at forty seconds.
        let long = try await run(Array(repeating: "reserved", count: 300) + ["completed"])
        precondition(long == ("completed", 301))
        let blips = try await run([nil, "reserved", nil, nil, "failed"])
        precondition(blips == ("failed", 5))
        do {
            _ = try await run([nil])
            preconditionFailure("a phone that stays offline must say so")
        } catch is Offline {}
        print("Compact wait PASS")
    }
}
