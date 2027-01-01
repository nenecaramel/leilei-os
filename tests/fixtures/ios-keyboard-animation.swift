import Foundation
import QuartzCore
import SwiftUI

// Drives the real keyboard animation the way SwiftUI does: on the main thread
// and, for some frames, on its own render thread.

nonisolated final class Box<T>: @unchecked Sendable { var value: T; init(_ value: T) { self.value = value } }

func expect(_ condition: Bool, _ message: String) {
    print("\(condition ? "ok" : "FAIL") \(message)")
    fflush(stdout)
    if !condition { exit(1) }
}

nonisolated func frame(_ animation: SystemKeyboardAnimation, time: TimeInterval = 0.1) -> Double? {
    // SwiftUI keeps the initializer to itself; the animation ignores it.
    let context = UnsafeMutablePointer<AnimationContext<Double>>.allocate(capacity: 1)
    memset(context, 0, MemoryLayout<AnimationContext<Double>>.size)
    return animation.animate(value: 100.0, time: time, context: &context.pointee)
}

func onRenderThread(_ animation: SystemKeyboardAnimation) -> Double? {
    let result = Box<Double?>(nil), done = DispatchSemaphore(value: 0)
    Thread.detachNewThread { result.value = frame(animation); done.signal() }
    done.wait()
    return result.value
}

func moving(since begin: CFTimeInterval, duration: TimeInterval = 1) -> (CALayer, SystemKeyboardClock) {
    let layer = CALayer(), move = CABasicAnimation(keyPath: "position.y")
    move.duration = duration
    move.beginTime = begin
    layer.add(move, forKey: "move")
    return (layer, SystemKeyboardClock(layer: layer, key: "move")!)
}

/// Where a one second move stands, for the frame that is shown next.
func place(since begin: CFTimeInterval) -> Double {
    100 * UnitCurve.easeInOut.value(at: min(CACurrentMediaTime() - begin + 1 / 60, 1))
}

let begin = CACurrentMediaTime() - 0.5
let (_, seen) = moving(since: begin)
let known = SystemKeyboardAnimation(clock: seen)
expect(abs(frame(known)! - place(since: begin)) < 3, "the main thread follows the system's clock")
expect(abs(onRenderThread(known)! - place(since: begin)) < 3, "the render thread follows the same clock")

// The render thread asks first: it gets an answer at once, and the exact one
// as soon as the main thread has read the layer.
let earlier = CACurrentMediaTime() - 0.5
let (_, unseen) = moving(since: earlier)
let first = SystemKeyboardAnimation(clock: unseen)
expect(onRenderThread(first) != nil, "the render thread may ask first")
RunLoop.main.run(until: Date().addingTimeInterval(0.05))
expect(abs(onRenderThread(first)! - place(since: earlier)) < 3, "and then follows the system's clock")

// Before Core Animation has committed the move there is no progress yet.
let (layer, waiting) = moving(since: 0)
expect(frame(SystemKeyboardAnimation(clock: waiting)) == 0, "nothing moves before the system does")
layer.removeAllAnimations()
expect(frame(SystemKeyboardAnimation(clock: waiting))! > 0, "a replaced move still ends")

MainActor.assumeIsolated { seen.finish() }
expect(onRenderThread(known) == 100, "a finished move is at its end")
expect(frame(known, time: 1) == nil, "the animation ends")
print("Keyboard animation PASS")
