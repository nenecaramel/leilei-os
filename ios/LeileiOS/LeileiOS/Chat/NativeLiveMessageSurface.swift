import Combine
import SwiftUI
import QuickLook
import CryptoKit
import UIKit

struct NativeLiveMessageSurface: View {
    let snapshot: NativeLiveCurrentPathSnapshot?
    let historySnapshot: NativeLiveConversationHistorySnapshot?
    let syncState: AppModel.ChatSyncState
    let isAuthenticated: Bool
    let hasActiveConversation: Bool
    let isTurnInFlight: Bool
    let pendingOperation: NativeLivePendingOperation?
    let runtimeSurface: NativeLiveRuntimeSurfaceState?
    let onResolveRuntimeInteraction:
        (
            NativeLiveRuntimeInteractionSnapshot,
            [String: NativeLiveJSONValue]
        ) async throws -> Void
    let onRefresh: () async -> Void
    let onLoadOlder: () async -> Void
    let onEditMessage: (NativeLiveCurrentPathMessage) -> Void
    var isComposerFocused = false

    @EnvironmentObject private var appModel: AppModel
    @Environment(\.chatTheme) private var chatTheme
    private let bottomAnchorID = "native-live-chat-bottom"
    @State private var scrollState = NativeLiveConversationScrollState()
    @State private var scrollPosition = ScrollPosition()
    @State private var rowFrames: [String:CGRect] = [:]
    @State private var anchorReplacementID: String?
    @State private var preservedAnchor: NativeLiveConversationScrollState.Anchor?
    @State private var contentOffset: Double = 0
    @State private var contentTop: Double = 0
    @State private var viewportHeight: Double = 0
    @State private var isLeavingEmptySpace = false
    @State private var copiedMessageID: String?
    @State private var copyFeedbackText: String?
    @State private var copyFeedbackToken = UUID()
    @State private var isLoadingOlderMessages = false
    @State private var keyboard = NativeLiveKeyboardPhase.hidden
    @State private var isAtEnd = false
    @State private var isAtTop = true
    @State private var fitsScreen = false

    var body: some View {
        Group {
            if !isAuthenticated {
                Self.scrollableState { AppStateSurface(title: "Sign in") }
            } else if showsTranscript {
                messageList(snapshot)
            } else if !hasActiveConversation {
                Self.scrollableState { AppStateSurface(title: "Nothing here") }
            } else {
                switch loadPresentation {
                case .content, .quietLoading: Self.scrollableState { Color.clear }
                case .empty: Self.scrollableState { AppStateSurface(title:"Nothing here") }
                case .unavailable:
                    Self.scrollableState {
                        AppStateSurface(title:"Unavailable",actionTitle:"Retry") { Task { await onRefresh() } }
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        // The iMessage wallpaper is owned by ChatView behind this scroll
        // surface; Original retains its opaque system background.
        .background(chatTheme == .iMessage ? Color.clear : Color(.systemBackground))
        .environment(\.nativeLiveCopyFeedback) { text in
            showCopyFeedback(text)
        }
    }

    /// The single condition for the message list. Building it from two branches
    /// gives it two identities: SwiftUI then replaces the whole list, and its
    /// scroll position, when a turn starts or ends.
    private var showsTranscript: Bool {
        pendingOperation != nil || (hasActiveConversation && loadPresentation == .content)
    }

    private var loadPresentation: NativeLiveConversationLoadPresentation {
        NativeLiveConversationLoadPresentation.project(
            hasSnapshot:snapshot != nil || historySnapshot != nil,
            hasRows:appModel.nativeLiveConversationRows.contains { !$0.isHistoryDivider },
            ready:syncState == .ready,failed:syncUnavailable)
    }

    private var syncUnavailable: Bool {
        if case .unavailable = syncState { return true }
        return false
    }

    static func scrollableState<Content: View>(
        @ViewBuilder content: @escaping () -> Content
    ) -> some View {
        GeometryReader { geometry in
            ScrollView {
                content()
                    .frame(maxWidth: .infinity, minHeight: geometry.size.height)
            }
            .scrollDismissesKeyboard(.interactively)
            .scrollBounceBehavior(.always)
        }
    }

    private func messageList(
        _ snapshot: NativeLiveCurrentPathSnapshot?
    ) -> some View {
        let rows = appModel.nativeLiveConversationRows
        return ScrollViewReader { proxy in
            ScrollView {
                nativeLiveMessageList(
                    rows: rows,
                    currentHeadMessageID: snapshot?.currentHeadMessageId,
                    isTurnInFlight: isTurnInFlight,
                    copiedMessageID: copiedMessageID,
                    bottomAnchorID: bottomAnchorID,
                    onCopyMessage: { copyMessage($0, messageID: $1) },
                    onEditMessage: onEditMessage,
                    onResolveRuntimeInteraction: onResolveRuntimeInteraction,
                    rowSpacing: rowSpacing,
                    pagination: { loadOlderButton(snapshot) }
                )
            }
            // Scroll observation and lifecycle: order and owner intentionally unchanged.
            .scrollDismissesKeyboard(.interactively)
            .scrollBounceBehavior(.always)
            // iMessage's composer is a translucent separate safe-area inset.
            // Do not let oversized transcript content paint underneath it.
            // Original preserves its existing unclipped scrolling surface.
            .scrollClipDisabled(chatTheme != .iMessage)
            .defaultScrollAnchor(.bottom, for: .initialOffset)
            .defaultScrollAnchor(.top, for: .alignment)
            // Move the latest message together with the keyboard, both ways.
            // Only then: streamed or replaced content must not move the viewport.
            .defaultScrollAnchor(
                isKeyboardMoving && scrollState.shouldFollowContent
                    ? .bottom : nil,
                for: .sizeChanges
            )
            // The anchor only holds a transcript that was positioned at its edge.
            // One already there needs no move: animating it would lag the keyboard.
            .onChange(of: isComposerFocused) {
                guard scrollState.shouldFollowContent, !fitsScreen else { return }
                if isAtEnd { scrollPosition.scrollTo(edge: .bottom) }
                else { withAnimation(.snappy) { scrollToEnd(proxy) } }
            }
            .onReceive(NativeLiveKeyboardPhase.changes) { keyboard = $0 }
            .refreshable {
                guard !isTurnInFlight else { return }
                await onRefresh()
            }
            .coordinateSpace(name:"native-live-viewport")
            .scrollPosition($scrollPosition)
            .onPreferenceChange(NativeLiveRowFramesKey.self) { frames in
                if let operation = pendingOperation, !operation.isSend { captureReplacementAnchor(operation) }
                rowFrames = frames
                preservedAnchor = scrollState.preservedAnchor(before:preservedAnchor,survivingIDs:Set(rows.map(\.id)),replacementID:anchorReplacementID)
                if let anchor = preservedAnchor, let frame = frames[anchor.stableID] {
                    preservedAnchor = nil; anchorReplacementID = nil
                    scrollPosition.scrollTo(y:max(0,contentOffset + frame.minY - anchor.relativeOffset))
                }
                leaveEmptySpace(proxy)
            }
            .onScrollGeometryChange(for:NativeLiveScrollMetrics.self) { geometry in
                .init(geometry)
            } action: { old, metrics in
                contentOffset = metrics.offset
                contentTop = metrics.top
                viewportHeight = metrics.viewport
                isAtEnd = metrics.atEnd
                isAtTop = metrics.atTop
                fitsScreen = metrics.fits
                scrollState.geometryChanged(isNearBottom:metrics.nearBottom)
                // Follow genuinely appended content only when the prior viewport was
                // already at its bottom. Shrinking/replacing a provisional turn
                // must not issue another scroll command and amplify the handoff,
                // unless it leaves the viewport beyond the end.
                if metrics.height > old.height && old.nearBottom && scrollState.shouldFollowContent && preservedAnchor == nil { scrollToBottom(proxy) }
                leaveEmptySpace(proxy, mayRestBeyondEnd: metrics.height < old.height || metrics.viewport > old.viewport)
            }
            .onScrollPhaseChange { _, phase in
                let interacting = phase == .tracking || phase == .interacting || phase == .decelerating
                if interacting { preservedAnchor = nil; anchorReplacementID = nil }
                scrollState.interactionChanged(interacting)
            }
            .onChange(of:snapshot?.conversationId) { old, new in
                guard old != new, pendingOperation?.isSend != true else { return }
                scrollState = .init(); preservedAnchor = nil
            }
            .onChange(of:pendingOperation?.id) { _, _ in
                if pendingOperation?.isSend == true { scrollState.sentNewMessage(); scrollToBottom(proxy) }
                else if let operation = pendingOperation { captureReplacementAnchor(operation) }
            }
            // Surface overlays: visibility and actions remain owned here.
            .overlay(alignment: .top) {
                if let copyFeedbackText {
                    NativeLiveCopyFeedbackBanner(text: copyFeedbackText)
                    .transition(
                        .move(edge: .top)
                            .combined(with: .opacity)
                    )
                }
            }
            .overlay(alignment: .bottom) {
                if scrollState.shouldShowReturnToBottom {
                    Button {
                        scrollState.returnToBottom()
                        withAnimation(.snappy) { scrollToEnd(proxy) }
                    } label: {
                        NativeLiveReturnToBottomGlyph()
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Scroll to latest")
                    // Pin inside the visible transcript above the composer.
                    // The old +22pt paint offset pushed the button into the
                    // iMessage input when the keyboard shortened the viewport.
                    // Original retains the previous visual position.
                    .padding(.bottom, chatTheme == .iMessage ? 12 : 0)
                    .offset(y: chatTheme == .iMessage ? 0 : ChatPresentationLayout.scrollActionPaintOffset)
                    .transition(
                        .scale(scale: 0.9)
                            .combined(with: .opacity)
                    )
                }
            }
        }
    }

    @ViewBuilder
    private func loadOlderButton(
        _ snapshot: NativeLiveCurrentPathSnapshot?
    ) -> some View {
        if snapshot?.olderCursor != nil {
            Button {
                guard !isLoadingOlderMessages,
                      !isTurnInFlight else {
                    return
                }

                captureAnchor()
                isLoadingOlderMessages = true
                Task {
                    await onLoadOlder()
                    await MainActor.run {
                        isLoadingOlderMessages = false
                    }
                }
            } label: {
                NativeLivePaginationLabel(isLoadingOlderMessages: isLoadingOlderMessages)
            }
            .buttonStyle(.plain)
            .disabled(
                isLoadingOlderMessages
                    || isTurnInFlight
            )
            .id("native-live-load-older")
        }
    }

    private func captureReplacementAnchor(_ operation: NativeLivePendingOperation) {
        guard scrollState.beginReplacement(operation.id) else { return }
        captureAnchor()
        anchorReplacementID = appModel.nativeLivePresentationAssembler.pendingIDs(operation,snapshot:snapshot,identities:appModel.nativeLiveTurnIdentities).assistant
    }

    private func captureAnchor() {
        guard !scrollState.followLatest,
              let first = rowFrames.filter({ $0.value.maxY > 0 }).min(by:{ $0.value.minY < $1.value.minY }) else { return }
        preservedAnchor = .init(stableID:first.key,relativeOffset:first.value.minY)
    }

    private func copyMessage(
        _ text: String,
        messageID: String
    ) {
        UIPasteboard.general.string = text
        showCopyFeedback(
            "Message copied",
            messageID: messageID
        )
    }

    private func showCopyFeedback(
        _ text: String,
        messageID: String? = nil
    ) {
        let token = UUID()
        copyFeedbackToken = token

        withAnimation(.easeInOut(duration: 0.16)) {
            copyFeedbackText = text
            copiedMessageID = messageID
        }

        Task { @MainActor in
            try? await Task.sleep(for: .seconds(2))
            guard copyFeedbackToken == token else { return }

            withAnimation(.easeInOut(duration: 0.16)) {
                copyFeedbackText = nil
                copiedMessageID = nil
            }
        }
    }

    private func scrollToBottom(_ proxy: ScrollViewProxy) {
        Task { @MainActor in
            await Task.yield()
            guard scrollState.shouldFollowContent else { return }
            scrollToEnd(proxy)
        }
    }

    /// Goes to the last row, never to the edge: rows that were not on screen yet
    /// only have an estimated height, so the edge can lie where there is no row.
    ///
    /// A chat that fits the screen belongs at the top and has nothing to scroll.
    /// Asked to all the same, the system adds the top bar's height once more and
    /// leaves that much empty above the first message.
    private func scrollToEnd(_ proxy: ScrollViewProxy) {
        if fitsScreen {
            if !isAtTop { scrollPosition.scrollTo(edge: .top) }
        } else {
            proxy.scrollTo(bottomAnchorID, anchor: .bottom)
            // Only a list positioned at its edge comes along with the keyboard.
            if isKeyboardMoving { scrollPosition.scrollTo(edge: .bottom) }
        }
    }

    /// Focus changes first, the keyboard follows. One that leaves before it was
    /// fully up never reports that it was.
    private var isKeyboardMoving: Bool {
        keyboard != (isComposerFocused ? .shown : .hidden)
    }

    /// When many rows come or go at once, the system may itself leave the list
    /// where it shows none, or beyond its end. Only a touch would bring it back.
    private func leaveEmptySpace(_ proxy: ScrollViewProxy, mayRestBeyondEnd: Bool = false) {
        guard showsNoRow || mayRestBeyondEnd, !isLeavingEmptySpace else { return }
        isLeavingEmptySpace = true
        Task { @MainActor in
            defer { isLeavingEmptySpace = false }
            for step in [0.5, 1, 2, 4, 8, 100] {
                // A frame or two, in which the rows usually appear by themselves.
                // A list on its way with the keyboard arrives by itself as well.
                var viewport: Double
                repeat {
                    viewport = viewportHeight
                    try? await Task.sleep(for: .milliseconds(30))
                } while viewport != viewportHeight && !showsNoRow
                guard !scrollState.userIsInteracting else { return }
                // Asking again for the row it believes to be at does nothing.
                if showsNoRow {
                    // Move up first, as a finger would, further each time.
                    scrollPosition.scrollTo(y: max(0, contentOffset - viewportHeight * step))
                    try? await Task.sleep(for: .milliseconds(20))
                    guard !scrollState.userIsInteracting else { return }
                    scrollToEnd(proxy)
                } else if spaceBelowEnd > 1 {
                    scrollPosition.scrollTo(y: max(0, contentTop - spaceBelowEnd))
                } else {
                    return
                }
            }
        }
    }

    private var showsNoRow: Bool {
        viewportHeight > 0 && !scrollState.userIsInteracting && !appModel.nativeLiveConversationRows.isEmpty
            && !rowFrames.values.contains { $0.maxY > 0 && $0.minY < viewportHeight }
    }

    /// How far the list rests beyond its end. Read from the last row itself:
    /// of two height changes in one frame, the system reports only the first.
    private var spaceBelowEnd: Double {
        let rows = appModel.nativeLiveConversationRows
        guard contentTop > 1, let last = rows.last.flatMap({ rowFrames[$0.id] }) else { return 0 }
        return viewportHeight - last.maxY - rowSpacing - ChatPresentationLayout.messageVerticalInset - 1
    }

    private var rowSpacing: CGFloat {
        chatTheme == .iMessage ? ChatPresentationLayout.iMessageTurnSpacing : ChatPresentationLayout.turnSpacing
    }
}

private struct NativeLiveScrollMetrics: Equatable {
    let nearBottom: Bool, atEnd: Bool, atTop: Bool, fits: Bool
    let offset: Double, top: Double, height: Double, viewport: Double

    init(_ geometry: ScrollGeometry) {
        // The container is what bar and composer leave free; the offset starts
        // behind the bar.
        offset = geometry.contentOffset.y
        height = geometry.contentSize.height
        viewport = geometry.containerSize.height
        top = offset + geometry.contentInsets.top
        nearBottom = geometry.visibleRect.maxY >= height - 12
        atEnd = top + viewport >= height - 1
        atTop = abs(top) <= 1
        fits = height <= viewport
    }
}

/// Where the system's keyboard is, as it announces it.
private enum NativeLiveKeyboardPhase {
    case hidden, rising, shown, leaving

    static let changes: AnyPublisher<Self, Never> = {
        let phases: [(Notification.Name, Self)] = [
            (UIResponder.keyboardWillShowNotification, .rising),
            (UIResponder.keyboardDidShowNotification, .shown),
            (UIResponder.keyboardWillHideNotification, .leaving),
            (UIResponder.keyboardDidHideNotification, .hidden)
        ]
        return Publishers.MergeMany(phases.map { name, phase in
            NotificationCenter.default.publisher(for: name).map { _ in phase }
        }).eraseToAnyPublisher()
    }()
}
