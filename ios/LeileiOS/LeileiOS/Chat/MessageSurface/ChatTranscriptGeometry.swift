import CoreGraphics

/// Where every row of the transcript lies, and where the viewport rests.
///
/// The viewport never has a position of its own: it is derived from an anchor,
/// so whatever changes, rows, heights, composer or keyboard, it is right after
/// the same layout. Positions are measured from the start of the content to the
/// top of the free area.
nonisolated struct ChatTranscriptGeometry {
    enum Anchor: Equatable {
        /// The end of the content, where the latest message is.
        case latest
        /// A row, and how far below the top of the free area it starts.
        case row(String, CGFloat)
    }

    var spacing: CGFloat = 0
    var leading: CGFloat = 0
    var trailing: CGFloat = 0
    /// The row that loads older messages. It never marks a place: what it loads
    /// goes between it and the message being read.
    var loaderID: String?
    /// What bar and composer leave free.
    var viewport: CGFloat = 0

    private(set) var ids: [String] = []
    private var heights: [String: CGFloat] = [:]
    private var indexes: [String: Int] = [:]
    private var tops: [CGFloat] = []
    private(set) var contentHeight: CGFloat = 0

    /// How close to the end still counts as being there.
    static let reach: CGFloat = 12

    var end: CGFloat { max(0, contentHeight - viewport) }

    func index(of id: String) -> Int? { indexes[id] }
    func top(of index: Int) -> CGFloat { tops[index] }
    func height(of index: Int) -> CGFloat { heights[ids[index]] ?? estimate }
    func isMeasured(_ id: String) -> Bool { heights[id] != nil }

    /// A row that was never on screen counts as an average one. That never
    /// shows: it is measured before it appears, and the anchor does not move.
    /// Whole points, so that no row ends up between two pixels.
    private var estimate: CGFloat = 80

    mutating func setHeights(_ measured: [String: CGFloat]) {
        heights.merge(measured) { $1 }
        layOut()
    }

    mutating func forgetHeights() {
        heights = [:]
        layOut()
    }

    /// Takes new rows. An anchor whose row is gone moves to the nearest older
    /// row that stays, or else to the nearest newer one.
    mutating func setRows(_ new: [String], keeping anchor: Anchor) -> Anchor {
        let staying = Set(new)
        var kept = anchor
        if case let .row(id, distance) = anchor, !staying.contains(id) {
            kept = .latest
            if let index = indexes[id],
               let heir = ids[..<index].lastIndex(where: staying.contains)
                ?? ids[index...].firstIndex(where: staying.contains) {
                kept = .row(ids[heir], distance + tops[heir] - tops[index])
            }
        }
        ids = new
        heights = heights.filter { staying.contains($0.key) }
        indexes = Dictionary(new.enumerated().map { ($1, $0) }, uniquingKeysWith: { first, _ in first })
        layOut()
        return kept
    }

    mutating func layOut() {
        if !heights.isEmpty { estimate = (heights.values.reduce(0, +) / CGFloat(heights.count)).rounded() }
        var next = leading
        tops = ids.enumerated().map { index, id in
            if index > 0 { next += spacing }
            defer { next += heights[id] ?? estimate }
            return next
        }
        contentHeight = ids.isEmpty ? 0 : next + trailing
    }

    func position(of anchor: Anchor) -> CGFloat {
        guard case let .row(id, distance) = anchor, let index = indexes[id] else { return end }
        return min(max(0, tops[index] - distance), end)
    }

    /// The start of the content is a place of its own. An anchor beyond it
    /// relied on a row above that turned out smaller than estimated, and would
    /// move once something is added there.
    func settled(_ anchor: Anchor) -> Anchor {
        guard case let .row(id, distance) = anchor, let index = indexes[id], tops[index] < distance else { return anchor }
        return row(at: 0)
    }

    /// The anchor that describes a position: the topmost row still visible.
    func anchor(at position: CGFloat, followingWithin reach: CGFloat = reach) -> Anchor {
        if position >= end - reach { return .latest }
        return row(at: position)
    }

    func row(at position: CGFloat) -> Anchor {
        guard !ids.isEmpty else { return .latest }
        var index = rows(from: position, to: position).lowerBound
        if ids[index] == loaderID, index + 1 < ids.count { index += 1 }
        return .row(ids[index], tops[index] - position)
    }

    /// The rows that touch a stretch of the content.
    func rows(from start: CGFloat, to stop: CGFloat) -> Range<Int> {
        guard !ids.isEmpty else { return 0..<0 }
        // The first row that ends below the start.
        var low = 0, high = ids.count - 1
        while low < high {
            let middle = (low + high) / 2
            if tops[middle] + height(of: middle) > start { high = middle } else { low = middle + 1 }
        }
        var last = low
        while last + 1 < ids.count, tops[last + 1] < stop { last += 1 }
        return low..<(last + 1)
    }
}
