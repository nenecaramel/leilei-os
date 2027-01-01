import CoreGraphics

/// One press on the voice button: where the button and the cancel area are,
/// and whether letting go now throws the recording away.
struct ComposerVoiceHold: Equatable {
    /// Both frames are measured in the composer's own coordinate space.
    static let space = "composer.voiceHold"

    var button: CGRect = .zero
    /// Nil unless the area is on screen, which is only while recording.
    var cancelArea: CGRect? {
        didSet {
            if cancelArea == nil { willCancel = false }
        }
    }
    private(set) var willCancel = false

    /// `finger` is measured from the button's top left corner.
    mutating func move(to finger: CGPoint) {
        guard let cancelArea else { return }
        // Past the area counts too: a fast swipe rarely stops inside it.
        willCancel = button.minY + finger.y <= cancelArea.maxY
    }

    /// Ends the press and returns whether to cancel instead of sending.
    mutating func end() -> Bool {
        defer { willCancel = false }
        return willCancel
    }
}
