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

    @EnvironmentObject private var appModel: AppModel
    @Environment(\.chatTheme) private var chatTheme
    @Environment(\.iMessageWallpaperVisible) private var iMessageWallpaperVisible
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.scenePhase) private var scenePhase
    @State private var latestRequest = ChatLatestRequest()
    @State private var isLatestVisible = true
    @State private var copiedMessageID: String?
    @State private var copyFeedbackText: String?
    @State private var copyFeedbackToken = UUID()
    @State private var isLoadingOlderMessages = false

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
        GeometryReader { geometry in
            ChatTranscript(
                source: TranscriptSource(
                    rows: appModel.nativeLiveConversationRows,
                    currentHeadMessageID: snapshot?.currentHeadMessageId,
                    copiedMessageID: copiedMessageID,
                    hasOlder: snapshot?.olderCursor != nil,
                    isLoadingOlder: isLoadingOlderMessages,
                    isTurnInFlight: isTurnInFlight
                ),
                rows: Self.transcriptRows,
                loaderID: TranscriptRow.loaderID,
                surroundings: RowSurroundings(
                    chatTheme: chatTheme,
                    isWallpaperVisible: iMessageWallpaperVisible,
                    colorScheme: colorScheme,
                    scenePhase: scenePhase
                ),
                conversationID: conversationID,
                latestRequest: latestRequest,
                spacing: chatTheme == .iMessage ? ChatPresentationLayout.iMessageTurnSpacing : ChatPresentationLayout.turnSpacing,
                verticalInset: ChatPresentationLayout.messageVerticalInset,
                insets: geometry.safeAreaInsets,
                onLatestVisible: { isLatestVisible = $0 },
                onRefresh: {
                    guard !isTurnInFlight else { return }
                    await onRefresh()
                }
            ) { row in
                transcriptRow(row)
                    .padding(.horizontal, ChatPresentationLayout.messageGutter)
                    .environmentObject(appModel)
                    .environment(\.chatTheme, chatTheme)
                    .environment(\.iMessageWallpaperVisible, iMessageWallpaperVisible)
                    .environment(\.colorScheme, colorScheme)
                    .environment(\.scenePhase, scenePhase)
                    .environment(\.nativeLiveCopyFeedback) { showCopyFeedback($0) }
            }
            .ignoresSafeArea(edges: .vertical)
        }
            // Read before the composer, as it is seen.
            .accessibilitySortPriority(1)
            .onChange(of:pendingOperation?.id) { _, _ in
                if pendingOperation?.isSend == true { latestRequest.show(gliding: false) }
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
                if !isLatestVisible {
                    Button {
                        latestRequest.show(gliding: true)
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

    /// A conversation being written for the first time has no snapshot yet.
    private var conversationID: String? { snapshot?.conversationId ?? historySnapshot?.conversationId }

    private static func transcriptRows(_ source: TranscriptSource) -> [TranscriptRow] {
        let older = source.hasOlder
            ? [TranscriptRow.older(isLoading: source.isLoadingOlder, isLocked: source.isTurnInFlight)] : []
        var result = source.rows.contains(where: \.isHistoryDivider) ? [] : older
        let times = NativeLiveTimeGap.labels(source.rows.map {
            .init(id: $0.id, start: $0.startedAt, end: $0.endedAt, timeZone: $0.historyTimeZone)
        })
        for row in source.rows {
            if let time = times[row.id] { result.append(.time(time, above: row.id)) }
            result.append(.message(
                row,
                isCurrentHead: row.assistant?.canonicalMessageID == source.currentHeadMessageID,
                isCopied: source.copiedMessageID == row.id,
                // Only an editable message offers what a running turn forbids.
                isLocked: row.userBacking != nil && source.isTurnInFlight
            ))
            if row.isHistoryDivider { result += older }
        }
        return result
    }

    @ViewBuilder
    private func transcriptRow(_ row: TranscriptRow) -> some View {
        switch row {
        case let .message(message, isCurrentHead, isCopied, isLocked):
            NativeLiveMessageRow(
                row: message,
                isCurrentHead: isCurrentHead,
                isTurnInFlight: isLocked,
                isCopied: isCopied,
                onCopyMessage: { copyMessage($0, messageID: message.id) },
                onEditMessage: onEditMessage,
                onResolveInteraction: onResolveRuntimeInteraction
            )
        case let .time(text, _):
            NativeLiveTimeGapLabel(text: text)
        case .older:
            loadOlderButton
        }
    }

    private var loadOlderButton: some View {
        Button {
            guard !isLoadingOlderMessages,
                  !isTurnInFlight else {
                return
            }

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
}

private enum TranscriptRow: Identifiable, Equatable {
    case message(NativeLiveConversationRowPresentation, isCurrentHead: Bool, isCopied: Bool, isLocked: Bool)
    case time(String, above: String)
    case older(isLoading: Bool, isLocked: Bool)

    static let loaderID = "native-live-load-older"

    var id: String {
        switch self {
        case let .message(row, _, _, _): row.id
        case let .time(_, id): "time:\(id)"
        case .older: Self.loaderID
        }
    }
}

private struct TranscriptSource: Equatable {
    let rows: [NativeLiveConversationRowPresentation]
    let currentHeadMessageID: String?
    let copiedMessageID: String?
    let hasOlder: Bool
    let isLoadingOlder: Bool
    let isTurnInFlight: Bool
    /// After midnight, today's times are yesterday's.
    let today = Calendar.current.startOfDay(for: .now)
}

/// What a row's look depends on besides the row.
private struct RowSurroundings: Equatable {
    let chatTheme: ChatTheme
    let isWallpaperVisible: Bool
    let colorScheme: ColorScheme
    let scenePhase: ScenePhase
}
