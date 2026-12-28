import SwiftUI
import UIKit

struct PageContainer: View {
    @EnvironmentObject private var appModel: AppModel

    // The fixed iMessage wallpaper is painted exactly once by AppShell.
    // Do not place a keyboard-sized image behind this NavigationStack.
    @Environment(\.iMessageWallpaperVisible) private var iMessageWallpaperVisible

    @State private var renameTitle = ""
    @State private var showingRenameAlert = false
    @State private var renameErrorMessage: String?
    @State private var showingDeleteConfirmation = false
    @State private var deleteErrorMessage: String?
    @State private var showingContext = false
    @State private var showingClaudeUsage = false
    @State private var showingClaudeSessions = false
    @State private var showingTasks = false
    @State private var isSystemKeyboardVisible = false

    let selectedPage: AppPage
    /// Home-indicator room when the shell itself ignores the safe area.
    var bottomSafeAreaInset: CGFloat = 0
    let diaryTarget: DiaryNavigationTarget?
    let daySpaceTarget: DaySpaceNavigationTarget?
    let universeTargetNodeID: String?
    let isDraftConversation: Bool
    let draftConversationID: UUID
    let onSelectPage: (AppPage) -> Void
    let onDraftCommitted: () -> Void
    let onMenu: (() -> Void)?
    let onOpenConversation: () -> Void
    let onOpenDiary: (DiaryNavigationTarget) -> Void
    let onDiaryTargetConsumed: () -> Void
    let onOpenDaySpace: (DaySpaceNavigationTarget) -> Void
    let onDaySpaceTargetConsumed: () -> Void
    let onOpenUniverseNode: (String) -> Void
    let onUniverseTargetConsumed: () -> Void

    var body: some View {
        // The bar floats over pages of constant size. Each page makes room for
        // it: resizing the chat's container while the keyboard opens would
        // throw its transcript to another position.
        ZStack(alignment: .bottom) {
            pages

            if showsBottomBar {
                BottomBar(selectedPage: selectedPage, onSelect: onSelectPage)
                    .padding(.bottom, bottomSafeAreaInset)
                    .background { pageEdgeFade }
                    .transition(.identity)
            }
        }
        // Without animation: this container shrinks with the keyboard, so a
        // bar fading out would ride up over the transcript.
        .onReceive(
            NotificationCenter.default.publisher(
                for: UIResponder.keyboardWillShowNotification
            )
        ) { _ in
            isSystemKeyboardVisible = true
        }
        .onReceive(
            NotificationCenter.default.publisher(
                for: UIResponder.keyboardWillHideNotification
            )
        ) { _ in
            isSystemKeyboardVisible = false
        }
        // Leave the navigation container transparent when the shell owns the
        // wallpaper. Every other page and the Original chat keep their prior
        // system background.
        .background {
            if !iMessageWallpaperVisible {
                pageBackground(for: selectedPage).ignoresSafeArea()
            }
        }
        .sheet(isPresented: $showingContext) {
            ContextOverviewSheet()
        }
        .sheet(isPresented: $showingTasks) {
            if let taskPrepareID { NativeLiveTasksSheet(prepareID: taskPrepareID) }
        }
        .sheet(isPresented: $showingClaudeUsage) {
            ClaudeUsageSheet(api: appModel.api)
        }
        .sheet(isPresented: $showingClaudeSessions) {
            ClaudeSessionForkSheet {
                onDraftCommitted()
                onOpenConversation()
            }
        }
        .alert(
            "Rename",
            isPresented: $showingRenameAlert
        ) {
            TextField("New name", text: $renameTitle)
                .textInputAutocapitalization(.sentences)

            Button("Cancel", role: .cancel) {
            }

            Button("Save") {
                let title = renameTitle.trimmingCharacters(
                    in: .whitespacesAndNewlines
                )
                Task { @MainActor in
                    do {
                        try await appModel
                            .renameActiveNativeLiveConversation(title)
                    } catch {
                        renameErrorMessage = error.localizedDescription
                    }
                }
            }
            .disabled(!canRename)
        } message: {
            Text("Enter a new name")
        }
        .appFailureAlert(
            message: renameErrorMessage ?? "The conversation could not be renamed.",
            isPresented: Binding(
                get: { renameErrorMessage != nil },
                set: { isPresented in
                    if !isPresented {
                        renameErrorMessage = nil
                    }
                }
            )
        )
        .appConfirmationAlert(
            title: "Delete conversation?",
            message: "This conversation will be permanently deleted. This can’t be undone.",
            actionTitle: "Delete",
            actionRole: .destructive,
            isPresented: $showingDeleteConfirmation
        ) {
            Task { @MainActor in
                do {
                    try await appModel.deleteActiveNativeLiveConversation()
                } catch {
                    deleteErrorMessage = error.localizedDescription
                }
            }
        }
        .appFailureAlert(
            message: deleteErrorMessage ?? "The conversation could not be deleted.",
            isPresented: Binding(
                get: { deleteErrorMessage != nil },
                set: { isPresented in
                    if !isPresented {
                        deleteErrorMessage = nil
                    }
                }
            )
        )
    }

    // The system container only keeps each bottom-bar page alive, so drafts and
    // scroll positions survive a switch. BottomBar paints the visible control.
    private var pages: some View {
        TabView(selection: .constant(PageSlot(selectedPage))) {
            ForEach(AppPage.bottomBarPages) { page in
                Tab(value: PageSlot.bottomBar(page)) {
                    navigationPage(page)
                        .environment(\.pageIsSelected, page == selectedPage)
                        .environment(\.bottomBarClearance, BottomBar.height)
                        .padding(.bottom, pageBottomPadding(page))
                        .background { BareTabContainer() }
                        .toolbarVisibility(.hidden, for: .tabBar)
                }
            }

            Tab(value: PageSlot.sidebar) {
                // Never empty: an empty tab loses the hidden-bar preference and
                // the system bar comes back while the next page appears.
                ZStack {
                    Color.clear

                    if !selectedPage.isBottomBarPage {
                        navigationPage(selectedPage)
                    }
                }
                .background { BareTabContainer() }
                .toolbarVisibility(.hidden, for: .tabBar)
            }
        }
    }

    // Scrolling content fades out just above the bar, below the composer or
    // search field. A wallpaper has no color to fade to; ChatView clips there.
    @ViewBuilder
    private var pageEdgeFade: some View {
        if !iMessageWallpaperVisible {
            let background = pageBackground(for: selectedPage)
            VStack(spacing: 0) {
                LinearGradient(
                    stops: [
                        .init(color: background.opacity(0), location: 0),
                        .init(color: background, location: 0.6),
                    ],
                    startPoint: .top,
                    endPoint: .bottom
                )
                .frame(height: BottomBar.contentGap)
                background
            }
            .padding(.top, -BottomBar.contentGap)
            .allowsHitTesting(false)
        }
    }

    // The chat's own composer inset makes its room. The other pages end above
    // the bar so that their system search toolbar rests on it.
    private func pageBottomPadding(_ page: AppPage) -> CGFloat {
        guard page != .chat, !isSystemKeyboardVisible else { return 0 }
        return BottomBar.height + BottomBar.contentGap - BottomBar.systemToolbarMargin
    }

    private var showsBottomBar: Bool {
        selectedPage.isBottomBarPage && !isSystemKeyboardVisible
    }

    // Single navigation and edge-background owner for each main page.
    // Universe extends its map beneath the transparent navigation bar.
    private func navigationPage(_ page: AppPage) -> some View {
        NavigationStack {
            pageContent(page)
            // NavigationStack has its own container surface. Clearing just
            // .background below it is insufficient: the navigation canvas
            // can hide the one wallpaper painted by AppShell.
            .containerBackground(
                iMessageWallpaperVisible ? Color.clear : pageBackground(for: page),
                for: .navigation
            )
            .navigationTitle(page == .chat || page == .universe ? "" : title(for: page))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    if let onMenu {
                        Button(action: onMenu) {
                            CompactMenuIcon()
                        }
                        .reportingFloatingControlCenter(
                            FloatingControlCenter.menu
                        )
                    }
                }

                if page == .universe {
                    ToolbarItem(placement: .principal) {
                        Text(title(for: page))
                            .font(.headline)
                    }
                }

                if page == .chat {
                    ToolbarItem(placement: .topBarTrailing) {
                        conversationMenu
                    }
                }
            }
            .toolbarBackground(.hidden, for: .navigationBar)
        }
    }

    private var conversationMenu: some View {
        Menu {
            conversationMenuContent
        } label: {
            Image(systemName: "ellipsis")
                .font(.system(size: 18, weight: .medium))
        }
        .accessibilityLabel("Conversation menu")
    }

    private var taskPrepareID: String? {
        guard !isDraftConversation, let conversationID = appModel.activeNativeLiveConversationID else { return nil }
        if let surface = appModel.nativeLiveRuntimeSurface, surface.conversationID == conversationID {
            return surface.prepareID
        }
        guard let path = appModel.nativeLiveCurrentPath, UUID(uuidString: path.conversationId) == conversationID else { return nil }
        return path.messages.reversed().compactMap { $0.activity?.prepareId }.first
    }

    @ViewBuilder
    private var conversationMenuContent: some View {
        Button {
            showingTasks = true
        } label: {
            Label("Tasks", systemImage: "list.bullet")
        }
        .disabled(taskPrepareID == nil)

        Button {
            showingClaudeUsage = true
        } label: {
            Label("Claude Usage", systemImage: "gauge.with.dots.needle.50percent")
        }

        Button {
            showingContext = true
        } label: {
            Label("Context", systemImage: "chart.bar")
        }

        Button {
            showingClaudeSessions = true
        } label: {
            Label(
                "Fork Session",
                systemImage: "arrow.triangle.branch"
            )
        }
        .disabled(
            !appModel.isAuthenticated
                || appModel.chatSendState == .sending
        )

        Button {
            guard appModel.activeNativeLiveConversationID != nil else {
                return
            }
            renameTitle = activeConversationEditableTitle
            showingRenameAlert = true
        } label: {
            Label("Rename", systemImage: "pencil")
        }
        .disabled(appModel.activeNativeLiveConversationID == nil)

        Divider()

        Button(role: .destructive) {
            showingDeleteConfirmation = true
        } label: {
            Label {
                Text("Delete")
                    .foregroundStyle(.red)
            } icon: {
                destructiveTrashIcon
            }
        }
        .disabled(
            appModel.activeNativeLiveConversationID == nil
                || appModel.chatSendState == .sending
        )
    }

    private var destructiveTrashIcon: Image {
        let image =
            UIImage(systemName: "trash")?
                .withTintColor(
                    .systemRed,
                    renderingMode: .alwaysOriginal
                )
            ?? UIImage()
        return Image(uiImage: image)
    }

    @ViewBuilder
    private func pageContent(_ page: AppPage) -> some View {
        switch page {
        case .chat:
            ChatView(
                isDraftConversation: isDraftConversation,
                draftConversationID: draftConversationID,
                onDraftCommitted: onDraftCommitted
            )

        case .globalSearch:
            GlobalSearchView(
                service: LeileiGlobalSearchService(api: appModel.api),
                onOpenDiary: onOpenDiary,
                onOpenDaySpace: onOpenDaySpace,
                onOpenUniverseNode: onOpenUniverseNode
            )

        case .diary:
            DiaryView(
                target: diaryTarget,
                onTargetConsumed: onDiaryTargetConsumed
            )

        case .daySpace:
            DaySpaceView(
                target: daySpaceTarget,
                onTargetConsumed: onDaySpaceTargetConsumed
            )

        case .mind:
            MindView()

        case .book:
            BookView()

        case .universe:
            UniverseView(
                targetNodeID: universeTargetNodeID,
                onTargetConsumed: onUniverseTargetConsumed
            )

        case .conversations:
            ConversationsView(
                onOpenConversation: onOpenConversation
            )
        }
    }

    private func pageBackground(for page: AppPage) -> Color {
        if page == .universe {
            return UniversePalette.background
        }

        return LeileiUI.Color.pageBackground
    }

    private func title(for page: AppPage) -> String {
        guard page == .chat else {
            return page.rawValue
        }
        return activeConversationTitle
    }

    private var activeConversationEditableTitle: String {
        if let activeConversationID = appModel.activeNativeLiveConversationID,
           let conversation = appModel.nativeLiveConversations.first(where: {
               guard let id = UUID(uuidString: $0.id) else { return false }
               return id == activeConversationID
           }),
           let title = normalizedTitle(conversation.title) {
            return title
        }

        if let title = normalizedTitle(appModel.nativeLiveCurrentPath?.title) {
            return title
        }

        return ""
    }

    private var canRename: Bool {
        let normalized = renameTitle.trimmingCharacters(
            in: .whitespacesAndNewlines
        )
        return !normalized.isEmpty && normalized.count <= 200
    }

    private var activeConversationTitle: String {
        if let activeConversationID = appModel.activeNativeLiveConversationID,
           let conversation = appModel.nativeLiveConversations.first(where: {
               guard let id = UUID(uuidString: $0.id) else { return false }
               return id == activeConversationID
           }),
           let title = normalizedTitle(conversation.title) {
            return title
        }

        if let title = normalizedTitle(appModel.nativeLiveCurrentPath?.title) {
            return title
        }

        return "New Conversation"
    }

    private func normalizedTitle(_ title: String?) -> String? {
        guard let title else { return nil }
        let normalized = title.trimmingCharacters(in: .whitespacesAndNewlines)
        return normalized.isEmpty ? nil : normalized
    }
}

/// Bottom-bar pages keep their own slot. Sidebar pages share one and are
/// rebuilt when opened, as before.
private enum PageSlot: Hashable {
    case bottomBar(AppPage)
    case sidebar

    init(_ page: AppPage) {
        self = page.isBottomBarPage ? .bottomBar(page) : .sidebar
    }
}

private struct CompactMenuIcon: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            line(width: 17)
            line(width: 17)
            line(width: 10)
        }
        .frame(width: 17, height: 14, alignment: .leading)
        .accessibilityLabel("Menu")
    }

    private func line(width: CGFloat) -> some View {
        Capsule()
            .fill(Color.primary)
            .frame(width: width, height: 2)
    }
}
