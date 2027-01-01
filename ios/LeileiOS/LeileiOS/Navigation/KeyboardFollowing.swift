import SwiftUI
import UIKit

/// How far the keyboard, or without one the home indicator, reaches up.
///
/// An object, not an environment value: a new environment value makes every
/// row of the transcript check its environment, for each step of the keyboard.
@Observable
private final class KeyboardReach {
    var height: CGFloat = 0
}

/// A chat page that follows the keyboard frame by frame.
///
/// The system applies its keyboard inset inside its own UIKit animation. A
/// transcript then lays out the end state at once and only its picture moves:
/// messages that are still on screen are already gone, and the latest one may
/// stay behind the composer. So the page is hidden from that inset. Its own
/// measurement drives one value, which only `ComposerKeyboardGap` reads.
struct KeyboardFollowing<Content: View>: View {
    /// Stored, so that a moving keyboard does not re-evaluate the page.
    let content: Content

    @State private var reach = KeyboardReach()

    var body: some View {
        content
            .environment(reach)
            .ignoresSafeArea(.keyboard)
            .background {
                GeometryReader { geometry in
                    KeyboardSensor(reach: geometry.safeAreaInsets.bottom) { newReach, animation in
                        withAnimation(animation) { reach.height = newReach }
                    }
                }
            }
    }
}

/// Passes on the system's inset together with the curve the system moves its
/// keyboard with; there is none while a finger drags the keyboard.
///
/// The inset arrives inside the system's UIKit animation block. A probe moved
/// there receives the same Core Animation, whose parameters can be read.
private struct KeyboardSensor: UIViewRepresentable {
    let reach: CGFloat
    let onChange: (CGFloat, Animation?) -> Void

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> UIView {
        let view = UIView()
        view.isUserInteractionEnabled = false
        view.isHidden = true
        view.addSubview(context.coordinator.probe)
        return view
    }

    func updateUIView(_ view: UIView, context: Context) {
        let coordinator = context.coordinator
        guard coordinator.reported != reach else { return }
        coordinator.reported = reach
        coordinator.probe.layer.removeAllAnimations()
        coordinator.probe.center.y = reach
        let clock = coordinator.probe.layer.animationKeys()?.first
            .flatMap { SystemKeyboardClock(layer: coordinator.probe.layer, key: $0) }
        coordinator.follow(clock)
        let animation = clock.map { Animation(SystemKeyboardAnimation(clock: $0)) }
        // Leaves the system's animation block first, see above.
        DispatchQueue.main.async { [onChange, reach] in
            onChange(reach, animation)
        }
    }

    final class Coordinator {
        let probe = UIView()
        var reported: CGFloat?
        private var running: [SystemKeyboardClock] = []

        /// SwiftUI adds a running animation on top of a change without one,
        /// which would leave the composer that far off its new place.
        func follow(_ clock: SystemKeyboardClock?) {
            if let clock {
                running = running.suffix(3) + [clock]
            } else {
                running.forEach { $0.finish() }
                running = []
            }
        }
    }
}

/// Keeps the composer above whichever reaches higher, the bar or the keyboard.
struct ComposerKeyboardGap: ViewModifier {
    @Environment(KeyboardReach.self) private var keyboardReach: KeyboardReach?
    @Environment(\.bottomBarTop) private var bottomBarTop
    @Environment(\.systemBottomInset) private var systemBottomInset

    let aboveBar: CGFloat
    let aboveKeyboard: CGFloat

    func body(content: Content) -> some View {
        content.modifier(LaidOutPadding(bottom: max(
            bottomBarTop + aboveBar,
            (keyboardReach?.height ?? 0) + aboveKeyboard
        ) - systemBottomInset))
    }
}

/// Animates by laying out every frame.
private struct LaidOutPadding: ViewModifier, Animatable {
    var bottom: CGFloat

    var animatableData: CGFloat {
        get { bottom }
        set { bottom = newValue }
    }

    func body(content: Content) -> some View {
        content.padding(.bottom, bottom)
    }
}
