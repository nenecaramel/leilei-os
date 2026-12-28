import SwiftUI

extension AppPage {
    /// Pages reached from the bottom bar, in display order. Every other page
    /// is opened from the sidebar or Global Search.
    static let bottomBarPages: [AppPage] = [.chat, .mind, .book, .diary]

    var isBottomBarPage: Bool {
        Self.bottomBarPages.contains(self)
    }

    fileprivate func bottomBarSystemImage(selected: Bool) -> String {
        let name = switch self {
        case .mind: "circle.dotted.circle"
        case .book: "books.vertical"
        case .diary: "book.closed"
        default: "bubble.left.and.bubble.right"
        }
        return selected ? name + ".fill" : name
    }
}

/// Icon-only page switcher painted by the app instead of the system tab bar.
struct BottomBar: View {
    static let height: CGFloat = 44
    /// Between the bar and the composer or search field above it.
    static let contentGap: CGFloat = 8
    /// What the system leaves below a bottom toolbar away from the screen edge.
    static let systemToolbarMargin: CGFloat = 28

    let selectedPage: AppPage
    let onSelect: (AppPage) -> Void

    @Namespace private var selection

    var body: some View {
        HStack(spacing: 0) {
            ForEach(AppPage.bottomBarPages) { page in
                item(page)
            }
        }
        .animation(.snappy(duration: 0.28), value: selectedPage)
        .glassEffect(.regular, in: Capsule())
        .frame(maxWidth: 420)
        .padding(.horizontal, 20)
        .frame(maxWidth: .infinity)
        .frame(height: Self.height)
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isTabBar)
    }

    private func item(_ page: AppPage) -> some View {
        let isSelected = page == selectedPage

        return Button {
            onSelect(page)
        } label: {
            Image(systemName: page.bottomBarSystemImage(selected: isSelected))
                .font(.system(size: 20, weight: .regular))
                .foregroundStyle(isSelected ? .primary : .secondary)
                .frame(maxWidth: .infinity, minHeight: Self.height)
                .background {
                    if isSelected {
                        Capsule()
                            .fill(.primary.opacity(0.06))
                            .frame(maxWidth: 68)
                            .matchedGeometryEffect(id: "selection", in: selection)
                    }
                }
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(page.rawValue)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }
}

extension Animation {
    /// Moves alongside the system keyboard, so that trading the bar's room for
    /// the keyboard never pushes the composer the other way first.
    static func keyboard(_ notification: Notification) -> Animation {
        let duration = notification.userInfo?[
            UIResponder.keyboardAnimationDurationUserInfoKey
        ] as? Double
        return .smooth(duration: duration ?? 0.25)
    }
}

private struct BottomBarClearanceKey: EnvironmentKey {
    static let defaultValue: CGFloat = 0
}

private struct PageIsSelectedKey: EnvironmentKey {
    static let defaultValue = true
}

extension EnvironmentValues {
    /// Room the chat composer leaves for the bar while the keyboard is hidden.
    var bottomBarClearance: CGFloat {
        get { self[BottomBarClearanceKey.self] }
        set { self[BottomBarClearanceKey.self] = newValue }
    }

    /// False while a bottom-bar page stays alive behind another page.
    var pageIsSelected: Bool {
        get { self[PageIsSelectedKey.self] }
        set { self[PageIsSelectedKey.self] = newValue }
    }
}

/// Clears the opaque backgrounds the system tab container puts behind a page.
/// PageContainer paints the page color, and AppShell the one chat wallpaper,
/// behind that container.
struct TransparentTabContainer: UIViewRepresentable {
    func makeUIView(context: Context) -> UIView { ClearingView() }
    func updateUIView(_ view: UIView, context: Context) {}

    private final class ClearingView: UIView {
        override func didMoveToWindow() {
            super.didMoveToWindow()
            isUserInteractionEnabled = false
            guard window != nil else { return }
            var responder: UIResponder? = self
            while let current = responder {
                (current as? UIView)?.backgroundColor = .clear
                if let container = current as? UITabBarController {
                    container.view.backgroundColor = .clear
                    return
                }
                responder = current.next
            }
        }
    }
}
