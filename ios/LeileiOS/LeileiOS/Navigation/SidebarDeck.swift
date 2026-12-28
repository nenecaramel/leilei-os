import SwiftUI
import UIKit

/// Opens and closes the iPhone sidebar. It talks to the deck directly, so the
/// pages are not re-evaluated when the card starts to move.
@MainActor
final class SidebarDeckControl {
    fileprivate weak var controller: SidebarDeckMoving?

    func toggle() { controller?.setOpen(!(controller?.isOpen ?? false), completion: nil) }

    func close(completion: (() -> Void)? = nil) {
        guard let controller else {
            completion?()
            return
        }
        controller.setOpen(false, completion: completion)
    }
}

@MainActor
private protocol SidebarDeckMoving: AnyObject {
    var isOpen: Bool { get }
    func setOpen(_ open: Bool, completion: (() -> Void)?)
}

/// The sidebar with the current page as one card on top of it.
///
/// Wallpaper, transcript, composer and navigation bar mix SwiftUI and UIKit
/// drawing. Moved by SwiftUI they animate separately and drift apart. Here one
/// layer carries all of them, and Core Animation moves that layer.
///
/// Both sides start with a fresh environment; the owner hands over what they
/// need. Copying the whole one (`\.self`) empties their accessibility tree.
struct SidebarDeck<Sidebar: View, Card: View>: UIViewControllerRepresentable {
    let control: SidebarDeckControl
    @ViewBuilder let sidebar: Sidebar
    @ViewBuilder let card: Card

    func makeUIViewController(context: Context) -> SidebarDeckController {
        let controller = SidebarDeckController()
        update(controller)
        control.controller = controller
        return controller
    }

    func updateUIViewController(_ controller: SidebarDeckController, context: Context) {
        update(controller)
        control.controller = controller
    }

    private func update(_ controller: SidebarDeckController) {
        controller.sidebarHost.rootView = AnyView(sidebar)
        controller.cardHost.rootView = AnyView(card)
    }
}

final class SidebarDeckController: UIViewController, UIGestureRecognizerDelegate, SidebarDeckMoving {
    let sidebarHost = UIHostingController(rootView: AnyView(EmptyView()))
    let cardHost = UIHostingController(rootView: AnyView(EmptyView()))

    private(set) var isOpen = false

    // The shadow needs an unclipped layer around the clipped one.
    private let cardView = UIView()
    private let clipView = UIView()
    private let closeArea = UIControl()
    private lazy var pan = UIPanGestureRecognizer(target: self, action: #selector(panned))
    private var offsetAtTouch: CGFloat = 0
    private var animator: UIViewPropertyAnimator?

    private static let edgeWidth: CGFloat = 28
    private static let cornerRadius: CGFloat = 50

    private var revealWidth: CGFloat { min(view.bounds.width * 0.77, 330) }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .clear

        addChild(sidebarHost)
        sidebarHost.view.backgroundColor = .clear
        view.addSubview(sidebarHost.view)
        sidebarHost.didMove(toParent: self)

        cardView.layer.shadowColor = UIColor.black.cgColor
        cardView.layer.shadowRadius = 12
        cardView.layer.shadowOffset = CGSize(width: -2, height: 4)
        view.addSubview(cardView)

        clipView.layer.cornerCurve = .continuous
        clipView.clipsToBounds = true
        cardView.addSubview(clipView)

        addChild(cardHost)
        cardHost.view.backgroundColor = .clear
        clipView.addSubview(cardHost.view)
        cardHost.didMove(toParent: self)

        closeArea.isHidden = true
        closeArea.accessibilityLabel = "Close Sidebar"
        closeArea.isAccessibilityElement = true
        closeArea.addAction(UIAction { [weak self] _ in
            self?.setOpen(false, completion: nil)
        }, for: .touchUpInside)
        clipView.addSubview(closeArea)

        pan.delegate = self
        pan.maximumNumberOfTouches = 1
        view.addGestureRecognizer(pan)
        exposeFrontToAccessibility()
    }

    /// VoiceOver reads the card, or the open sidebar and the way back.
    private func exposeFrontToAccessibility() {
        view.accessibilityElements = isOpen
            ? [sidebarHost.view as Any, closeArea]
            : [cardHost.view as Any]
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        sidebarHost.view.frame = view.bounds
        // bounds and center: a frame is meaningless while transformed.
        cardView.bounds = CGRect(origin: .zero, size: view.bounds.size)
        cardView.center = CGPoint(x: view.bounds.midX, y: view.bounds.midY)
        clipView.frame = cardView.bounds
        cardHost.view.frame = clipView.bounds
        closeArea.frame = clipView.bounds
        cardView.layer.shadowPath = UIBezierPath(
            roundedRect: cardView.bounds,
            cornerRadius: Self.cornerRadius
        ).cgPath
        if animator == nil, pan.state == .possible { move(to: isOpen ? revealWidth : 0) }
    }

    func setOpen(_ open: Bool, completion: (() -> Void)?) {
        settle(open: open, velocity: 0, completion: completion)
    }

    private func move(to offset: CGFloat) {
        cardView.transform = CGAffineTransform(translationX: offset, y: 0)
        clipView.layer.cornerRadius =
            Self.cornerRadius * min(max(offset / max(revealWidth, 1), 0), 1)
    }

    private func settle(open: Bool, velocity: CGFloat, completion: (() -> Void)?) {
        if open { view.window?.endEditing(true) }
        isOpen = open
        closeArea.isHidden = !open
        exposeFrontToAccessibility()
        cardView.layer.shadowOpacity = 0.08

        let target = open ? revealWidth : 0
        let distance = target - freeze()
        guard abs(distance) > 0.5 else {
            move(to: target)
            finish(completion)
            return
        }

        // A critically damped spring that starts at the finger's own speed.
        let spring = UISpringTimingParameters(
            mass: 1,
            stiffness: 320,
            damping: 2 * CGFloat(320).squareRoot(),
            initialVelocity: CGVector(dx: velocity / distance, dy: 0)
        )
        let animator = UIViewPropertyAnimator(duration: 0, timingParameters: spring)
        animator.addAnimations { self.move(to: target) }
        animator.addCompletion { [weak self] _ in
            guard let self, self.animator === animator else { return }
            self.animator = nil
            self.finish(completion)
        }
        self.animator = animator
        animator.startAnimation()
    }

    private func finish(_ completion: (() -> Void)?) {
        if !isOpen { cardView.layer.shadowOpacity = 0 }
        completion?()
    }

    /// Stops a running animation where it is on screen and returns that offset.
    private func freeze() -> CGFloat {
        guard let animator else { return cardView.transform.tx }
        let offset = cardView.layer.presentation()?.affineTransform().tx ?? cardView.transform.tx
        self.animator = nil
        animator.stopAnimation(true)
        move(to: offset)
        return offset
    }

    @objc private func panned(_ pan: UIPanGestureRecognizer) {
        switch pan.state {
        case .began:
            offsetAtTouch = freeze()
            cardView.layer.shadowOpacity = 0.08
        case .changed:
            let raw = offsetAtTouch + pan.translation(in: view).x
            move(to: min(max(raw, 0), revealWidth))
        case .ended, .cancelled, .failed:
            // Where the flick would come to rest decides, not where it ended.
            let velocity = pan.velocity(in: view).x
            let landing = cardView.transform.tx + velocity * 0.15
            settle(open: landing > revealWidth / 2, velocity: velocity, completion: nil)
        default:
            break
        }
    }

    // MARK: Gesture arbitration

    func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
        guard recognizer === pan else { return true }
        let velocity = pan.velocity(in: view)
        guard abs(velocity.x) > abs(velocity.y) else { return false }
        if isOpen || animator != nil { return true }
        return velocity.x > 0
            && pan.location(in: view).x - pan.translation(in: view).x <= Self.edgeWidth
            && !showsPushedPage(in: cardHost)
    }

    /// On a pushed page the same edge swipe means "back".
    private func showsPushedPage(in controller: UIViewController) -> Bool {
        if let navigation = controller as? UINavigationController,
           navigation.viewControllers.count > 1,
           navigation.viewIfLoaded?.window != nil {
            return true
        }
        return controller.children.contains { showsPushedPage(in: $0) }
    }

    func gestureRecognizer(
        _ recognizer: UIGestureRecognizer,
        shouldBeRequiredToFailBy other: UIGestureRecognizer
    ) -> Bool {
        // Scrolling waits until the deck has declined the touch.
        recognizer === pan && other is UIPanGestureRecognizer
    }
}
