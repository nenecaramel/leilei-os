import SwiftUI
import UIKit

/// Hosts the real message surface and samples the real scroll view once per
/// frame while a turn starts, ends, and while the keyboard leaves.
@MainActor @Observable final class TurnInputs {
    var pending: NativeLivePendingOperation?
    var olderCursor: String?
    var bottomInset: CGFloat = 100
}

/// The composer lays out every frame while it follows the keyboard, so the
/// list's free area changes step by step.
struct LaidOutHeight: ViewModifier, Animatable {
    var height: CGFloat
    var animatableData: CGFloat { get { height } set { height = newValue } }
    func body(content: Content) -> some View { content.frame(height: height) }
}

@MainActor struct TurnHost: View {
    let inputs: TurnInputs
    let theme: ChatTheme
    var body: some View {
        NativeLiveMessageSurface(
            snapshot: .init(conversationId: "c", title: "Fixture", currentHeadMessageId: "m0", updatedAt: "2026-10-05T00:00:00Z",
                syncToken: "s", truncated: false, olderCursor: inputs.olderCursor, resetRequired: false, messages: []),
            historySnapshot: nil, syncState: .ready, isAuthenticated: true, hasActiveConversation: true,
            isTurnInFlight: inputs.pending != nil, pendingOperation: inputs.pending, runtimeSurface: nil,
            onResolveRuntimeInteraction: { _, _ in }, onRefresh: {}, onLoadOlder: {}, onEditMessage: { _ in })
        .safeAreaInset(edge: .bottom, spacing: 0) { Color.clear.modifier(LaidOutHeight(height: inputs.bottomInset)) }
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
    static func row(_ index: Int, lines: Int) -> NativeLiveConversationRowPresentation {
        let id = "m\(index)"
        let message = NativeLiveCurrentPathMessage(id: id, conversationId: "c", parentMessageId: nil, role: "user", status: "completed",
            createdAt: "2026-10-05T00:00:00Z", completedAt: nil,
            blocks: [.init(id: id + "-text", ordinal: 0, kind: "text", rawType: "text", text: Array(repeating: "Message \(index)", count: lines).joined(separator: "\n\n"), payload: nil, createdAt: "2026-10-05T00:00:00Z")])
        return .init(id: id, user: NativeLiveMessagePresentationProjector.project(.canonical(message)), userBacking: message, assistant: nil)
    }
    /// Which part of the free area above the composer shows something: the
    /// first painted line, as its distance from the top, or nil for none.
    /// Scroll offsets cannot tell, they look right while no row is painted.
    static func firstPaintedLine(_ list: UIScrollView) -> Double? {
        guard let window = list.window else { return nil }
        let format = UIGraphicsImageRendererFormat(); format.scale = 1
        let image = UIGraphicsImageRenderer(size: window.bounds.size, format: format).image { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: false)
        }
        guard let picture = image.cgImage else { return nil }
        let width = picture.width, height = picture.height
        var pixels = [UInt8](repeating: 0, count: width * height)
        CGContext(data: &pixels, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width,
            space: CGColorSpaceCreateDeviceGray(), bitmapInfo: 0)!
            .draw(picture, in: CGRect(x: 0, y: 0, width: width, height: height))
        let area = list.convert(list.bounds, to: window)
        let top = Int(area.minY + list.adjustedContentInset.top), bottom = Int(area.maxY - list.adjustedContentInset.bottom)
        // The right edge holds the scroll bar.
        return (top..<bottom).first { y in
            let line = pixels[(y * width)..<(y * width + width - 12)]
            return Int(line.max()!) - Int(line.min()!) > 25
        }.map { Double($0 - top) }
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
        withAnimation(.snappy) { inputs.bottomInset = 390 }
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

    /// The first turn of an empty conversation grows from the top down.
    static func first(_ scene: UIWindowScene, _ theme: ChatTheme) async {
        let inputs = TurnInputs(), model = AppModel()
        inputs.pending = send()
        model.nativeLiveConversationRows = [row(0)]
        let host = UIHostingController(rootView: TurnHost(inputs: inputs, theme: theme).environmentObject(model))
        let window = UIWindow(windowScene: scene)
        window.rootViewController = host; window.makeKeyAndVisible()
        await pause(0.5)
        guard let list = TurnRecorder.list(in: host.view) else { return expect(false, "\(theme): first turn exists") }
        let start = firstPaintedLine(list)
        for lines in [1, 2, 4, 6, 7] {
            model.nativeLiveConversationRows = [row(0), row(1, lines: lines)]
            await pause(0.3)
            let now = firstPaintedLine(list)
            expect(start != nil && now != nil && abs(now! - start!) < 2,
                "\(theme): the first message stays at the top at \(lines) lines: \(start ?? -1) -> \(now ?? -1)")
        }
        inputs.pending = nil
        window.isHidden = true
    }

    /// The keyboard goes down after sending; the message may arrive before,
    /// while or after it moves. It always comes down with it.
    static func sends(_ scene: UIWindowScene, _ theme: ChatTheme) async {
        let inputs = TurnInputs(), model = AppModel()
        model.nativeLiveConversationRows = (0..<30).map { row($0, lines: [1, 9, 2, 24, 3][$0 % 5]) }
        let host = UIHostingController(rootView: TurnHost(inputs: inputs, theme: theme).environmentObject(model))
        let window = UIWindow(windowScene: scene)
        window.rootViewController = host; window.makeKeyAndVisible()
        await pause(0.8)
        guard let list = TurnRecorder.list(in: host.view) else { return expect(false, "\(theme): list to send in exists") }
        func gap() -> Double { list.contentSize.height + list.adjustedContentInset.bottom - list.bounds.height - list.contentOffset.y }
        var off: [String] = []
        var next = 200
        func notify(_ name: Notification.Name) { NotificationCenter.default.post(name: name, object: nil) }
        func move(to inset: CGFloat) async {
            let from = inputs.bottomInset
            for step in 1...16 { inputs.bottomInset = from + (inset - from) * CGFloat(step) / 16; await pause(0.016) }
        }
        // The keyboard may leave before it ever was fully up.
        for (fullyUp, arrives) in [(true, 0), (true, 8), (false, 0), (true, -1), (true, 20), (false, 8), (true, 0)] {
            notify(UIResponder.keyboardWillShowNotification)
            await move(to: 390)
            if fullyUp { notify(UIResponder.keyboardDidShowNotification); await pause(0.2) }
            // A longer text makes the composer higher; sending empties it.
            inputs.bottomInset = 470; await pause(0.1)
            func arrive() { inputs.pending = send(); model.nativeLiveConversationRows += [row(next, lines: 3)]; next += 1 }
            if arrives < 0 { arrive(); await pause(0.1) }
            inputs.bottomInset = 390
            if arrives == 0 { arrive() }
            notify(UIResponder.keyboardWillHideNotification)
            await pause(0.03)
            async let moved: Void = move(to: 100)
            if arrives > 0 { await pause(Double(arrives) * 0.016); arrive() }
            await moved
            notify(UIResponder.keyboardDidHideNotification)
            await pause(0.3)
            if abs(gap()) > 12 { off.append("fully up \(fullyUp), arrives \(arrives): \(Int(gap()))") }
            inputs.pending = nil; await pause(0.1)
        }
        expect(off.isEmpty, "\(theme): a sent message comes down with the keyboard; off: \(off)")
        window.isHidden = true
    }

    /// The system lays the page out inside its own animation, as it does when
    /// the keyboard leaves. Rows are drawn where they belong from the start: an
    /// animated one flies in from the top of the conversation.
    static func lands(_ scene: UIWindowScene, _ theme: ChatTheme) async {
        let inputs = TurnInputs(), model = AppModel()
        model.nativeLiveConversationRows = (0..<30).map { row($0, lines: [1, 9, 2, 24, 3][$0 % 5]) }
        inputs.bottomInset = 390
        let host = UIHostingController(rootView: TurnHost(inputs: inputs, theme: theme).environmentObject(model))
        let window = UIWindow(windowScene: scene)
        window.rootViewController = host; window.makeKeyAndVisible()
        await pause(0.8)
        guard let list = TurnRecorder.list(in: host.view) else { return expect(false, "\(theme): list to land in exists") }
        var away: [String] = [], seen = 0
        func look(_ name: String) async {
            for _ in 0..<20 {
                await pause(0.016)
                let drawnTop = list.layer.presentation()?.bounds.minY ?? list.bounds.minY
                for view in list.subviews where view.frame.width == list.bounds.width && !(view is UIRefreshControl) && view.frame.intersects(list.bounds) {
                    guard let drawn = view.layer.presentation() else { continue }
                    seen += 1
                    let distance = (drawn.frame.minY - drawnTop) - (view.frame.minY - list.bounds.minY)
                    if abs(distance) > 1 || abs(drawn.bounds.height - view.bounds.height) > 1 { away.append("\(name): \(Int(distance))") }
                }
            }
        }
        func animated(_ change: () -> Void) {
            UIView.animate(withDuration: 0.3) { change(); host.view.setNeedsLayout(); host.view.layoutIfNeeded() }
        }
        animated { inputs.pending = send(); model.nativeLiveConversationRows.append(row(400, lines: 3)) }
        await look("a message is sent")
        animated { inputs.bottomInset = 100 }
        await look("the keyboard leaves")
        animated { model.nativeLiveConversationRows[30] = row(400, lines: 12) }
        await look("a row grows")
        list.setContentOffset(CGPoint(x: 0, y: list.contentOffset.y - 1500), animated: false)
        await pause(0.3)
        animated { inputs.pending = nil; model.nativeLiveConversationRows.append(row(401, lines: 2)) }
        animated { inputs.pending = send() }
        await look("sent from further up")
        expect(seen > 100, "\(theme): rows were looked at: \(seen)")
        expect(away.isEmpty, "\(theme): rows are drawn where they belong; away: \(away.count) \(away.prefix(6))")
        window.isHidden = true
    }

    /// Reading further up: whatever happens around the message being read, it
    /// stays where it is on the screen. Measured on the painted row itself.
    static func reads(_ scene: UIWindowScene, _ theme: ChatTheme) async {
        let inputs = TurnInputs(), model = AppModel()
        let all = (0..<60).map { row($0, lines: [1, 9, 2, 24, 3][$0 % 5]) }
        inputs.olderCursor = "m20"
        model.nativeLiveConversationRows = Array(all[20..<50])
        let host = UIHostingController(rootView: TurnHost(inputs: inputs, theme: theme).environmentObject(model))
        let window = UIWindow(windowScene: scene)
        window.rootViewController = host; window.makeKeyAndVisible()
        await pause(0.8)
        guard let list = TurnRecorder.list(in: host.view) else { return expect(false, "\(theme): list to read in exists") }
        /// The free area, without the scroll bar and the button to the latest
        /// message, which rides on the keyboard.
        func picture() -> Data? {
            guard let window = list.window else { return nil }
            let format = UIGraphicsImageRendererFormat(); format.scale = 1
            let area = CGRect(x: 0, y: list.adjustedContentInset.top + 40, width: window.bounds.width - 12, height: 250)
            return UIGraphicsImageRenderer(bounds: area, format: format).image { _ in
                window.drawHierarchy(in: window.bounds, afterScreenUpdates: false)
            }.pngData()
        }
        // To the top, where the button that loads older messages is.
        list.setContentOffset(CGPoint(x: 0, y: -list.adjustedContentInset.top), animated: false)
        await pause(0.4)
        var before = picture()
        var changed: [String] = []
        func check(_ name: String) async { await pause(0.4); if picture() != before { changed.append(name) } }
        inputs.olderCursor = nil
        model.nativeLiveConversationRows = Array(all[0..<50]); await check("older messages arrive")
        model.nativeLiveConversationRows.append(row(300, lines: 24)); await check("a reply arrives")
        model.nativeLiveConversationRows[30] = row(30, lines: 40); await check("a row below grows")
        model.nativeLiveConversationRows[5] = row(5, lines: 40); await check("a row above grows")
        inputs.bottomInset = 390; await check("the keyboard comes up")
        inputs.bottomInset = 100; await check("the keyboard leaves")
        // Further up by the system: VoiceOver, a dragged scroll bar.
        list.setContentOffset(CGPoint(x: 0, y: list.contentOffset.y - 900), animated: false)
        await pause(0.4)
        before = picture()
        model.nativeLiveConversationRows.append(row(301)); await check("a place the system scrolled to")
        expect(changed.isEmpty, "\(theme): the message being read never moves; moved when: \(changed)")
        inputs.pending = send()
        model.nativeLiveConversationRows.append(row(302)); await pause(0.5)
        let gap = list.contentSize.height + list.adjustedContentInset.bottom - list.bounds.height - list.contentOffset.y
        expect(abs(gap) < 2, "\(theme): sending goes to the latest message from anywhere: \(gap)")
        window.isHidden = true
    }

    /// Many rows coming or going at once never leave the screen empty.
    static func jumps(_ scene: UIWindowScene, _ theme: ChatTheme) async {
        let inputs = TurnInputs(), model = AppModel()
        let all = (0..<60).map { row($0, lines: [1, 1, 9, 2, 1, 24, 3][$0 % 7]) }
        model.nativeLiveConversationRows = all
        let host = UIHostingController(rootView: TurnHost(inputs: inputs, theme: theme).environmentObject(model))
        let window = UIWindow(windowScene: scene)
        window.rootViewController = host; window.makeKeyAndVisible()
        await pause(0.8)
        guard let list = TurnRecorder.list(in: host.view) else { return expect(false, "\(theme): long list exists") }
        var empty: [String] = [], beyond: [String] = []
        for round in 0..<12 {
            // Ends on a different row each time, and comes back with the rest.
            let end = 60 - round % 5
            for (name, rows) in [("fewer", Array(all[(end - 8)..<end])), ("all", Array(all[0..<end]))] {
                model.nativeLiveConversationRows = rows
                await pause(0.45)
                if firstPaintedLine(list) == nil { empty.append("\(round) \(name)") }
                let past = list.contentOffset.y - max(-list.adjustedContentInset.top, list.contentSize.height + list.adjustedContentInset.bottom - list.bounds.height)
                if past > 2 { beyond.append("\(round) \(name): \(Int(past))") }
            }
        }
        expect(empty.isEmpty, "\(theme): messages always show after many come or go; empty: \(empty)")
        expect(beyond.isEmpty, "\(theme): the list never rests beyond its end; beyond: \(beyond)")
        window.isHidden = true
    }
}

final class TurnSceneDelegate: NSObject, UIWindowSceneDelegate {
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        Task { @MainActor in
            await TurnChecks.pause(0.5)
            for theme in [ChatTheme.original, .iMessage] {
                await TurnChecks.run(scene, theme)
                await TurnChecks.short(scene, theme)
                await TurnChecks.first(scene, theme)
                await TurnChecks.sends(scene, theme)
                await TurnChecks.lands(scene, theme)
                await TurnChecks.reads(scene, theme)
                await TurnChecks.jumps(scene, theme)
            }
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
