import CoreGraphics

@main
struct HoldChecks {
    static func main() {
        // The button sits at the bottom right; the cancel area floats above it.
        var hold = ComposerVoiceHold()
        hold.button = CGRect(x: 300, y: 50, width: 36, height: 36)

        // Before the area is on screen nothing can be cancelled.
        hold.move(to: CGPoint(x: 18, y: -200))
        precondition(!hold.willCancel)
        precondition(!hold.end(), "a hold without a cancel area must release normally")

        hold.cancelArea = CGRect(x: 0, y: -62, width: 340, height: 52)
        hold.move(to: CGPoint(x: 18, y: 18))
        precondition(!hold.willCancel, "a finger resting on the button sends")
        hold.move(to: CGPoint(x: -60, y: -40))
        precondition(!hold.willCancel, "the gap below the area still sends")
        precondition(!hold.end())

        hold.move(to: CGPoint(x: -60, y: -80))
        precondition(hold.willCancel, "inside the area cancels")
        precondition(hold.end())
        precondition(!hold.willCancel, "the next hold starts clean")
        precondition(!hold.end())

        hold.move(to: CGPoint(x: -60, y: -400))
        precondition(hold.willCancel, "a fast swipe past the area cancels too")
        hold.move(to: CGPoint(x: 18, y: 10))
        precondition(!hold.end(), "sliding back out sends again")

        // Recording ended by itself (error, app left) while the finger was inside.
        hold.move(to: CGPoint(x: -60, y: -80))
        hold.cancelArea = nil
        precondition(!hold.willCancel)
        precondition(!hold.end())
        print("voice hold PASS")
    }
}
