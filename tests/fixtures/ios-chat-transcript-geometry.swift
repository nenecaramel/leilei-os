import CoreGraphics
import Foundation

typealias Geometry = ChatTranscriptGeometry
typealias Anchor = ChatTranscriptGeometry.Anchor

func expect(_ condition: @autoclosure () -> Bool, _ message: String) {
    guard !condition() else { return }
    print("FAIL \(message)"); exit(1)
}
func near(_ a: CGFloat, _ b: CGFloat) -> Bool { abs(a - b) < 0.01 }

struct Dice: RandomNumberGenerator {
    var state: UInt64
    mutating func next() -> UInt64 { state = state &* 6364136223846793005 &+ 1442695040888963407; return state ^ (state >> 33) }
}
var dice = Dice(state: 20270101)
func height() -> CGFloat { [18, 40, 62, 209, 790, 2600][Int.random(in: 0..<6, using: &dice)] }

func transcript(_ count: Int, measured: Bool = true) -> Geometry {
    var geometry = Geometry()
    geometry.spacing = 12; geometry.leading = 8; geometry.trailing = 21; geometry.viewport = 622
    _ = geometry.setRows((0..<count).map { "m\($0)" }, keeping: .latest)
    if measured { geometry.setHeights(Dictionary(uniqueKeysWithValues: geometry.ids.map { ($0, height()) })) }
    return geometry
}
/// Where a row stands on the screen.
func place(_ id: String, _ geometry: Geometry, _ anchor: Anchor) -> CGFloat {
    geometry.top(of: geometry.index(of: id)!) - geometry.position(of: anchor)
}

// At the latest message: whatever grows, comes or goes, the end stays in view.
do {
    var geometry = transcript(30), anchor = Anchor.latest
    for round in 0..<200 {
        switch round % 4 {
        case 0: geometry.setHeights([geometry.ids.randomElement(using: &dice)!: height()])
        case 1: anchor = geometry.setRows(geometry.ids + ["n\(round)"], keeping: anchor)
        case 2: geometry.viewport = [285, 420, 622][Int.random(in: 0..<3, using: &dice)]
        default: anchor = geometry.setRows(Array(geometry.ids.dropLast(Int.random(in: 0..<3, using: &dice))), keeping: anchor)
        }
        geometry.layOut()
        expect(anchor == .latest, "the latest message stays the anchor")
        expect(near(geometry.position(of: anchor), max(0, geometry.contentHeight - geometry.viewport)), "the end stays in view, round \(round)")
    }
}

// Anywhere else: the row being read does not move on the screen.
do {
    for round in 0..<200 {
        var geometry = transcript(40)
        let position = CGFloat.random(in: 0..<(geometry.end - 700), using: &dice)
        var anchor = geometry.anchor(at: position)
        guard case let .row(id, _) = anchor else { expect(false, "a place further up is not the end"); continue }
        expect(near(geometry.position(of: anchor), position), "an anchor describes its position")
        let before = place(id, geometry, anchor)
        // Older messages arrive above and were never measured; replies below.
        anchor = geometry.setRows((0..<25).map { "old\($0)" } + geometry.ids + ["n"], keeping: anchor)
        expect(near(place(id, geometry, anchor), before), "older messages above do not move it, round \(round)")
        for old in 0..<25 {
            geometry.setHeights(["old\(old)": height()])
            expect(near(place(id, geometry, anchor), before), "nor does measuring them")
        }
        geometry.setHeights([geometry.ids.last!: height(), "m39": 2600])
        geometry.viewport = 285
        expect(near(place(id, geometry, anchor), before), "nor do replies below and the keyboard")
    }
}

// The row being read goes away, as after an edit: the nearest older one holds.
do {
    var geometry = transcript(10)
    geometry.setHeights(Dictionary(uniqueKeysWithValues: geometry.ids.map { ($0, 300) }))
    let anchor = geometry.anchor(at: geometry.top(of: 6) + 40), before = place("m4", geometry, anchor)
    let held = geometry.setRows(["m0", "m1", "m2", "m3", "m4", "m8", "m9", "x", "y"], keeping: anchor)
    geometry.setHeights(["x": 900, "y": 900])
    expect(near(place("m4", geometry, held), before), "the nearest older row takes over where it stood")
    let younger = geometry.setRows(["y"], keeping: .row("m0", 5))
    guard case .row("y", _) = younger else { expect(false, "without one, the nearest newer row does"); exit(1) }
    expect(geometry.setRows(["z"], keeping: younger) == .latest, "with neither, the latest message")
}

// The button that loads older messages is not a place to hold.
do {
    var geometry = transcript(8)
    geometry.loaderID = "older"
    _ = geometry.setRows(["older"] + geometry.ids, keeping: .latest)
    geometry.setHeights(["older": 16])
    var anchor = geometry.anchor(at: 0)
    guard case .row("m0", _) = anchor else { expect(false, "the first message is the place, not the button"); exit(1) }
    let before = place("m0", geometry, anchor)
    anchor = geometry.setRows(["older"] + (0..<20).map { "old\($0)" } + geometry.ids.dropFirst(), keeping: anchor)
    expect(near(place("m0", geometry, anchor), before), "what it loads goes above the message being read")
}

// Going to the very top before anything there was measured.
do {
    var geometry = transcript(40, measured: false)
    geometry.loaderID = "older"
    _ = geometry.setRows(["older"] + geometry.ids, keeping: .latest)
    geometry.setHeights(["m39": 900, "m38": 700])
    var anchor = geometry.row(at: 0)
    geometry.setHeights(["older": 16, "m0": 40, "m1": 209, "m2": 790])
    anchor = geometry.settled(anchor)
    expect(geometry.position(of: anchor) == 0, "the top is the top")
    let before = place("m0", geometry, anchor)
    anchor = geometry.setRows(["older", "old"] + geometry.ids.dropFirst(), keeping: anchor)
    expect(near(place("m0", geometry, anchor), before), "and its first message is held when older ones arrive")
}

// A conversation shorter than the screen rests at the top and has one position.
do {
    var geometry = transcript(2)
    geometry.setHeights(["m0": 40, "m1": 60])
    expect(geometry.end == 0 && geometry.position(of: .latest) == 0, "a short conversation stays at the top")
    expect(geometry.anchor(at: 0) == .latest, "and shows its latest message")
    _ = geometry.setRows([], keeping: .latest)
    expect(geometry.end == 0 && geometry.rows(from: 0, to: 900).isEmpty && geometry.anchor(at: 0) == .latest, "an empty one is no special case")
}

// The rows in a stretch are exactly those that touch it.
for _ in 0..<300 {
    let geometry = transcript(Int.random(in: 1...60, using: &dice), measured: Bool.random(using: &dice))
    let start = CGFloat.random(in: -500..<(geometry.contentHeight + 500), using: &dice), stop = start + CGFloat.random(in: 1..<1500, using: &dice)
    let found = geometry.rows(from: start, to: stop)
    for index in geometry.ids.indices {
        let touches = geometry.top(of: index) < stop && geometry.top(of: index) + geometry.height(of: index) > start
        expect(!touches || found.contains(index), "no row on the screen is missed")
    }
}
print("Chat transcript geometry PASS")
