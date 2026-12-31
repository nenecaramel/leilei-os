import SwiftUI
import UIKit

/// Hosts the real message surface and samples the real scroll view once per
/// frame while a turn starts, ends, and while the keyboard leaves.
@MainActor @Observable final class TurnInputs {
    var pending: NativeLivePendingOperation?
    var focused = false
    var bottomInset: CGFloat = 100
}

@MainActor struct TurnHost: View {
    let inputs: TurnInputs
    let theme: ChatTheme
    var body: some View {
        NativeLiveMessageSurface(
            snapshot: .init(conversationId: "c", title: "Fixture", currentHeadMessageId: "m0", updatedAt: "2026-10-05T00:00:00Z",
                syncToken: "s", truncated: false, olderCursor: nil, resetRequired: false, messages: []),
            historySnapshot: nil, syncState: .ready, isAuthenticated: true, hasActiveConversation: true,
            isTurnInFlight: inputs.pending != nil, pendingOperation: inputs.pending, runtimeSurface: nil,
            onResolveRuntimeInteraction: { _, _ in }, onRefresh: {}, onLoadOlder: {}, onEditMessage: { _ in },
            isComposerFocused: inputs.focused)
        .safeAreaInset(edge: .bottom, spacing: 0) { Color.clear.frame(height: inputs.bottomInset) }
        .environment(\.chatTheme, theme)
    }
}

@MainActor final class TurnRecorder: NSObject {
    let root: UIView
    var lists = Set<ObjectIdentifier>()
    var offsets: [Double] = []
    private var kept: [UIScrollView] = []
    private var link: CADisplayLink?
    init(_ root: UIView) { self.root = root }
    static func list(in view: UIView) -> UIScrollView? {
        if let scroll = view as? UIScrollView { return scroll }
        return view.subviews.lazy.compactMap { list(in: $0) }.first
    }
    func start() { link = CADisplayLink(target: self, selector: #selector(sample)); link?.add(to: .main, forMode: .common); sample() }
    func stop() { link?.invalidate() }
    @objc private func sample() {
        guard let scroll = Self.list(in: root) else { return }
        // Kept alive so a replacement can never reuse the identifier.
        if lists.insert(ObjectIdentifier(scroll)).inserted { kept.append(scroll) }
        offsets.append(scroll.contentOffset.y)
    }
}

@MainActor enum TurnChecks {
    static var failures: [String] = []
    static func expect(_ condition: Bool, _ message: String) {
        print("\(condition ? "ok" : "FAIL") \(message)")
        if !condition { failures.append(message) }
    }
    static func row(_ index: Int) -> NativeLiveConversationRowPresentation {
        let id = "m\(index)"
        let message = NativeLiveCurrentPathMessage(id: id, conversationId: "c", parentMessageId: nil, role: "user", status: "completed",
            createdAt: "2026-10-05T00:00:00Z", completedAt: nil,
            blocks: [.init(id: id + "-text", ordinal: 0, kind: "text", rawType: "text", text: "Message \(index)", payload: nil, createdAt: "2026-10-05T00:00:00Z")])
        return .init(id: id, user: NativeLiveMessagePresentationProjector.project(.canonical(message)), userBacking: message, assistant: nil)
    }
    static func send() -> NativeLivePendingOperation {
        .init(kind: .send(text: "Next"), baselineSyncToken: "s", presentationAttachments: [])
    }
    static func pause(_ seconds: Double) async { try? await Task.sleep(for: .seconds(seconds)) }

    static func run(_ scene: UIWindowScene, _ theme: ChatTheme) async {
        let inputs = TurnInputs(), model = AppModel()
        model.nativeLiveConversationRows = (0..<30).map(row)
        let host = UIHostingController(rootView: TurnHost(inputs: inputs, theme: theme).environmentObject(model))
        let window = UIWindow(windowScene: scene)
        window.rootViewController = host; window.makeKeyAndVisible()
        await pause(0.8)
        guard let list = TurnRecorder.list(in: host.view) else { return expect(false, "\(theme): list exists") }
        func furthest() -> Double { list.contentSize.height + list.adjustedContentInset.bottom - list.bounds.height }

        // A turn starts, its rows arrive, and it ends.
        inputs.pending = send()
        model.nativeLiveConversationRows += [row(30), row(31)]
        await pause(0.6)
        expect(furthest() - list.contentOffset.y < 12, "\(theme): a sent message is followed to the end")
        // The reply grows. Following it never steps back.
        for index in 100..<104 {
            let growing = TurnRecorder(host.view)
            growing.start(); model.nativeLiveConversationRows.append(row(index)); await pause(0.25); growing.stop()
            expect(furthest() - list.contentOffset.y < 12, "\(theme): new content is followed")
            expect(zip(growing.offsets, growing.offsets.dropFirst()).allSatisfy { $1 - $0 > -0.5 }, "\(theme): following never steps back")
        }
        let ending = TurnRecorder(host.view), settled = list.contentOffset.y
        ending.start(); inputs.pending = nil; await pause(0.6); ending.stop()
        expect(ending.lists == [ObjectIdentifier(list)], "\(theme): the list outlives the turn")
        expect(ending.offsets.allSatisfy { abs($0 - settled) < 0.5 },
            "\(theme): the list stays still when the turn ends: \(settled) -> \(ending.offsets.min()!)...\(ending.offsets.max()!)")

        // The keyboard is up; sending drops it while the new rows arrive.
        guard ending.lists == [ObjectIdentifier(list)] else { window.isHidden = true; return }
        inputs.focused = true; withAnimation(.snappy) { inputs.bottomInset = 390 }
        await pause(0.4)
        NotificationCenter.default.post(name: UIResponder.keyboardDidShowNotification, object: nil)
        await pause(0.4)
        for index in 104..<107 {
            let growing = TurnRecorder(host.view)
            growing.start(); model.nativeLiveConversationRows.append(row(index)); await pause(0.25); growing.stop()
            expect(furthest() - list.contentOffset.y < 12, "\(theme): new content is followed above the keyboard")
            expect(zip(growing.offsets, growing.offsets.dropFirst()).allSatisfy { $1 - $0 > -0.5 }, "\(theme): following above the keyboard never steps back")
        }
        inputs.pending = send()
        model.nativeLiveConversationRows += [row(32), row(33)]
        inputs.focused = false
        await pause(0.05)
        withAnimation(.snappy) { inputs.bottomInset = 100 }
        await pause(0.8)
        let gap = furthest() - list.contentOffset.y
        expect(abs(gap) < 12, "\(theme): a sent message rides down with the keyboard: \(gap) from the end")
        NotificationCenter.default.post(name: UIResponder.keyboardDidHideNotification, object: nil)

        // Reading further up when the turn ends.
        list.setContentOffset(CGPoint(x: 0, y: 40), animated: false)
        await pause(0.3)
        let reading = TurnRecorder(host.view), place = list.contentOffset.y
        reading.start(); inputs.pending = nil; await pause(0.6); reading.stop()
        expect(reading.offsets.allSatisfy { abs($0 - place) < 0.5 }, "\(theme): a place further up is kept when the turn ends")
        window.isHidden = true
        await short(scene, theme)
    }

    /// A conversation shorter than the screen stays at the top.
    static func short(_ scene: UIWindowScene, _ theme: ChatTheme) async {
        let inputs = TurnInputs(), model = AppModel()
        model.nativeLiveConversationRows = [row(0)]
        let host = UIHostingController(rootView: TurnHost(inputs: inputs, theme: theme).environmentObject(model))
        let window = UIWindow(windowScene: scene)
        window.rootViewController = host; window.makeKeyAndVisible()
        await pause(0.5)
        guard let list = TurnRecorder.list(in: host.view) else { return expect(false, "\(theme): short list exists") }
        let top = list.contentOffset.y
        inputs.pending = send(); model.nativeLiveConversationRows.append(row(1)); await pause(0.4)
        inputs.pending = nil; await pause(0.4)
        expect(abs(list.contentOffset.y - top) < 0.5, "\(theme): a short conversation stays at the top")
        window.isHidden = true
    }
}

final class TurnSceneDelegate: NSObject, UIWindowSceneDelegate {
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        Task { @MainActor in
            await TurnChecks.pause(0.5)
            for theme in [ChatTheme.original, .iMessage] { await TurnChecks.run(scene, theme) }
            print(TurnChecks.failures.isEmpty ? "Chat turn position PASS" : "Chat turn position FAIL")
            fflush(stdout); exit(TurnChecks.failures.isEmpty ? 0 : 1)
        }
    }
}
final class TurnAppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: "Tests", sessionRole: session.role)
        configuration.delegateClass = TurnSceneDelegate.self
        return configuration
    }
}
@main struct TurnApp {
    static func main() { UIApplicationMain(CommandLine.argc, CommandLine.unsafeArgv, nil, NSStringFromClass(TurnAppDelegate.self)) }
}
