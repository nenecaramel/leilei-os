import SwiftUI
import UIKit

struct AppShell: View {
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.colorScheme) private var inheritedColorScheme
    @Environment(\.scenePhase) private var scenePhase
    @EnvironmentObject private var appModel: AppModel

    // The iPhone shell is the final backdrop exposed by the system keyboard's
    // rounded top corners, outside PageContainer's clipped navigation card.
    @AppStorage(ChatTheme.storageKey) private var chatThemeRawValue =
        ChatTheme.original.rawValue
    @AppStorage(IMessageWallpaper.revisionKey) private var wallpaperRevision = ""
    @State private var shellWallpaperImage: UIImage?

    @State private var selectedPage: AppPage = .chat
    @State private var diaryTarget: DiaryNavigationTarget?
    @State private var daySpaceTarget: DaySpaceNavigationTarget?
    @State private var universeTargetNodeID: String?
    @State private var sidebarDeck = SidebarDeckControl()
    @State private var settingsPresented = false
    @State private var isDraftConversation = false
    @State private var draftConversationID = UUID()
    @State private var sidebarSearchCenterY: CGFloat?

    var body: some View {
        Group {
            if horizontalSizeClass == .regular {
                iPadLayout
                    .background { rootWallpaperBackdrop }
            } else {
                iPhoneLayout
            }
        }
        .modifier(shellEnvironment)
        .modifier(
            BookSyncing(
                api: appModel.api,
                isActive: appModel.isAuthenticated && scenePhase == .active,
                isBookPage: selectedPage == .book
            )
        )
        .task(id: wallpaperRevision) {
            shellWallpaperImage = IMessageWallpaper.load()
        }
        .sheet(isPresented: $settingsPresented) {
            SettingsSheetView(
                appModel: appModel,
                dataService: LeileiSettingsDataService(api: appModel.api)
            )
            .environment(
                \.colorScheme,
                inheritedColorScheme
            )
        }
    }

    private var shellEnvironment: ShellEnvironment {
        ShellEnvironment(
            appModel: appModel,
            scenePhase: scenePhase,
            colorScheme: shellColorScheme,
            wallpaperVisible: isWallpaperChatVisible
        )
    }

    // Shared by the iPhone card and the iPad background.
    private func wallpaperImage(_ image: UIImage, size: CGSize) -> some View {
        Image(uiImage: image)
            .resizable()
            .scaledToFill()
            .frame(width: size.width, height: size.height)
            .clipped()
            .accessibilityHidden(true)
            .allowsHitTesting(false)
    }

    @ViewBuilder
    private var rootWallpaperBackdrop: some View {
        if isWallpaperChatVisible, let shellWallpaperImage {
            GeometryReader { geometry in
                wallpaperImage(shellWallpaperImage, size: geometry.size)
            }
            .ignoresSafeArea(.all)
        }
    }

    private var isWallpaperChatVisible: Bool {
        selectedPage == .chat
            && chatThemeRawValue == ChatTheme.iMessage.rawValue
            && shellWallpaperImage != nil
    }

    private var isUniverseTheme: Bool {
        selectedPage == .universe
    }

    private var shellColorScheme: ColorScheme {
        isUniverseTheme ? .dark : inheritedColorScheme
    }

    private var universeBackground: Color {
        UniversePalette.background
    }

    private var sidebarBackground: Color {
        isUniverseTheme
            ? universeBackground
            : Color(
                red: 0.98,
                green: 0.98,
                blue: 0.98
            )
    }


    private func beginNewSession() {
        guard appModel.isAuthenticated else {
            return
        }

        draftConversationID = UUID()
        isDraftConversation = true
        selectedPage = .chat
    }

    private func openConversationFromSidebar(
        _ conversation: NativeLiveConversationSummary
    ) {
        guard let conversationID = UUID(uuidString: conversation.id) else {
            return
        }

        isDraftConversation = false

        // Returning to the chat that is already loaded only refreshes it. That
        // can wait until the card has come to rest.
        guard appModel.activeNativeLiveConversationID != conversationID else {
            sidebarDeck.close {
                Task { await appModel.openNativeLiveConversation(conversationID) }
            }
            return
        }

        Task { @MainActor in
            await appModel.openNativeLiveConversation(conversationID)
        }
    }

    // Device chrome owns reveal geometry and the Sidebar backdrop. The
    // PageContainer owns the main page/navigation background on both devices.
    private var iPhoneLayout: some View {
        SidebarDeck(control: sidebarDeck) {
            SidebarView(
                selectedPage: $selectedPage,
                menuButtonCenterY: sidebarSearchCenterY,
                onNewSession: {
                    beginNewSession()
                    sidebarDeck.close()
                },
                newSessionEnabled:
                    appModel.isAuthenticated,
                conversations: appModel.nativeLiveConversations,
                activeConversationID:
                    isDraftConversation
                        ? nil
                        : appModel.activeNativeLiveConversationID,
                onOpenConversation: openConversationFromSidebar,
                onSettings: {
                    settingsPresented = true
                },
                onSelect: {
                    sidebarDeck.close()
                }
            )
            .frame(width: 300)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
            .safeAreaPadding()
            .ignoresSafeArea(.container)
            .background { sidebarBackground.ignoresSafeArea() }
            .modifier(shellEnvironment)
        } card: {
            // One opaque card: the backdrop reaches under the keyboard's
            // rounded corners, and nothing of the sidebar shows through.
            ZStack {
                Color(.systemBackground).ignoresSafeArea()

                if isWallpaperChatVisible, let shellWallpaperImage {
                    GeometryReader { geometry in
                        wallpaperImage(shellWallpaperImage, size: geometry.size)
                    }
                    .ignoresSafeArea()
                }

                PageContainer(
                    selectedPage: selectedPage,
                    diaryTarget: diaryTarget,
                    daySpaceTarget: daySpaceTarget,
                    universeTargetNodeID: universeTargetNodeID,
                    isDraftConversation: isDraftConversation,
                    draftConversationID: draftConversationID,
                    onSelectPage: { page in
                        selectedPage = page
                    },
                    onDraftCommitted: {
                        isDraftConversation = false
                    },
                    onMenu: {
                        sidebarDeck.toggle()
                    },
                    onOpenConversation: {
                        selectedPage = .chat
                    },
                    onOpenDiary: { target in
                        diaryTarget = target
                        selectedPage = .diary
                    },
                    onDiaryTargetConsumed: {
                        diaryTarget = nil
                    },
                    onOpenDaySpace: { target in
                        daySpaceTarget = target
                        selectedPage = .daySpace
                    },
                    onDaySpaceTargetConsumed: {
                        daySpaceTarget = nil
                    },
                    onOpenUniverseNode: { nodeID in
                        universeTargetNodeID = nodeID
                        selectedPage = .universe
                    },
                    onUniverseTargetConsumed: {
                        universeTargetNodeID = nil
                    }
                )
                .onPreferenceChange(FloatingControlCenterPreferenceKey.self) { centers in
                    guard selectedPage == .chat,
                          let centerY = centers[FloatingControlCenter.menu]
                    else {
                        return
                    }

                    sidebarSearchCenterY = centerY
                }
            }
            .modifier(shellEnvironment)
        }
        .ignoresSafeArea()
    }

    private var iPadLayout: some View {
        HStack(spacing: 0) {
            SidebarView(
                selectedPage: $selectedPage,
                menuButtonCenterY: nil,
                onNewSession: {
                    beginNewSession()
                },
                newSessionEnabled:
                    appModel.isAuthenticated,
                conversations: appModel.nativeLiveConversations,
                activeConversationID:
                        isDraftConversation
                            ? nil
                            : appModel.activeNativeLiveConversationID,
                onOpenConversation: openConversationFromSidebar,
                onSettings: {
                    settingsPresented = true
                },
                onSelect: {}
            )
            .environment(\.sidebarLayout, .pad)
            .frame(width: 280)
            // Like the bottom bar, the footer stays put under a keyboard.
            .ignoresSafeArea(.keyboard)
            .background(sidebarBackground)

            // Opaque and full height: the window's white otherwise shows
            // through it beside the dark Universe page.
            Divider()
                .background(sidebarBackground)
                .ignoresSafeArea()

            PageContainer(
                selectedPage: selectedPage,
                diaryTarget: diaryTarget,
                daySpaceTarget: daySpaceTarget,
                universeTargetNodeID: universeTargetNodeID,
                isDraftConversation: isDraftConversation,
                draftConversationID: draftConversationID,
                onSelectPage: { page in
                    selectedPage = page
                },
                onDraftCommitted: {
                    isDraftConversation = false
                },
                onMenu: nil,
                onOpenConversation: {
                    selectedPage = .chat
                },
                onOpenDiary: { target in
                    diaryTarget = target
                    selectedPage = .diary
                },
                onDiaryTargetConsumed: {
                    diaryTarget = nil
                },
                onOpenDaySpace: { target in
                    daySpaceTarget = target
                    selectedPage = .daySpace
                },
                onDaySpaceTargetConsumed: {
                    daySpaceTarget = nil
                },
                onOpenUniverseNode: { nodeID in
                    universeTargetNodeID = nodeID
                    selectedPage = .universe
                },
                onUniverseTargetConsumed: {
                    universeTargetNodeID = nil
                }
            )
        }
    }
}

/// Everything pages and sidebar read from the shell, also across the UIKit
/// boundary of the iPhone's card.
private struct ShellEnvironment: ViewModifier {
    let appModel: AppModel
    let scenePhase: ScenePhase
    let colorScheme: ColorScheme
    let wallpaperVisible: Bool

    func body(content: Content) -> some View {
        content
            .environmentObject(appModel)
            .environment(\.scenePhase, scenePhase)
            .environment(\.colorScheme, colorScheme)
            .environment(\.iMessageWallpaperVisible, wallpaperVisible)
            .tint(.primary)
    }
}
