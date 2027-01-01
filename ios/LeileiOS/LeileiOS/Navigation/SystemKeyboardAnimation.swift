import os
import QuartzCore
import SwiftUI

/// The curve of a running system animation and the moment it really began,
/// which Core Animation fills in when it commits the frame.
///
/// SwiftUI may compute frames on its own render thread, so progress can be
/// asked for anywhere. The layer is only ever read on the main thread.
nonisolated final class SystemKeyboardClock: Sendable {
    private struct State {
        var begin: CFTimeInterval?
        var isFinished = false
    }

    @MainActor private let layer: CALayer
    private let key: String
    private let curve: @Sendable (TimeInterval) -> Double
    private let created = CACurrentMediaTime()
    private let state = OSAllocatedUnfairLock(initialState: State())

    @MainActor
    init?(layer: CALayer, key: String) {
        guard let animation = layer.animation(forKey: key) else { return nil }
        self.layer = layer
        self.key = key
        if let system = animation as? CASpringAnimation {
            let spring = Spring(
                mass: system.mass,
                stiffness: system.stiffness,
                damping: system.damping
            )
            curve = { spring.value(target: 1.0, time: $0) }
        } else {
            // Letting go of a dragged keyboard uses a short plain curve.
            let duration = max(animation.duration, 0.001)
            curve = { UnitCurve.easeInOut.value(at: min($0 / duration, 1)) }
        }
    }

    func finish() { state.withLock { $0.isFinished = true } }

    /// How far the keyboard has come when the frame being built is visible.
    func progress(displayDelay: TimeInterval) -> Double {
        var now = state.withLock { $0 }
        if now.isFinished { return 1 }
        if now.begin == nil {
            if Thread.isMainThread {
                MainActor.assumeIsolated { readBegin() }
                now = state.withLock { $0 }
                if now.begin == nil { return 0 }
            } else {
                DispatchQueue.main.async { self.readBegin() }
            }
        }
        // Until the main thread has looked, the moment of creation is at most
        // a frame off.
        return curve(max(0, CACurrentMediaTime() - (now.begin ?? created) + displayDelay))
    }

    @MainActor
    private func readBegin() {
        let begin: CFTimeInterval?
        if let animation = layer.animation(forKey: key) {
            begin = animation.beginTime > 0 ? animation.beginTime : nil
        } else {
            // Replaced by the next keyboard move before it was committed.
            begin = created
        }
        state.withLock { if $0.begin == nil { $0.begin = begin } }
    }
}

/// Follows the system's clock instead of SwiftUI's. The keyboard is already
/// moving when SwiftUI draws its first frame, and frames may drop; either
/// would leave the composer behind it.
nonisolated struct SystemKeyboardAnimation: CustomAnimation {
    let clock: SystemKeyboardClock

    func animate<V: VectorArithmetic>(
        value: V,
        time: TimeInterval,
        context: inout AnimationContext<V>
    ) -> V? {
        guard time < 0.8 else { return nil }
        return value.scaled(by: clock.progress(displayDelay: 1 / 60))
    }

    static func == (lhs: Self, rhs: Self) -> Bool { lhs.clock === rhs.clock }

    func hash(into hasher: inout Hasher) { hasher.combine(ObjectIdentifier(clock)) }
}
