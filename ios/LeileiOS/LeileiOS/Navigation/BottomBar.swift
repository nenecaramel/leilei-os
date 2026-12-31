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

    // A photo behind the glass needs darker icons than a plain page.
    @Environment(\.iMessageWallpaperVisible) private var iMessageWallpaperVisible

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
        // Behind the icons, not around them: glass recolors its own content,
        // and the selection changed shade whenever the page stopped moving.
        .background {
            Color.clear.glassEffect(.regular, in: Capsule())
        }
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
                .foregroundStyle(.primary.opacity(
                    isSelected ? 1 : iMessageWallpaperVisible ? 0.75 : 0.5
                ))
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

private struct BottomBarTopKey: EnvironmentKey {
    static let defaultValue: CGFloat = 0
}

private struct SystemBottomInsetKey: EnvironmentKey {
    static let defaultValue: CGFloat = 0
}

private struct PageIsSelectedKey: EnvironmentKey {
    static let defaultValue = true
}

extension EnvironmentValues {
    /// The bar's upper edge above the screen's bottom; zero without a bar.
    var bottomBarTop: CGFloat {
        get { self[BottomBarTopKey.self] }
        set { self[BottomBarTopKey.self] = newValue }
    }

    /// The system's bottom safe area without the keyboard. It shrinks while a
    /// keyboard lower than the home indicator is on its way out.
    var systemBottomInset: CGFloat {
        get { self[SystemBottomInsetKey.self] }
        set { self[SystemBottomInsetKey.self] = newValue }
    }

    /// False while a bottom-bar page stays alive behind another page.
    var pageIsSelected: Bool {
        get { self[PageIsSelectedKey.self] }
        set { self[PageIsSelectedKey.self] = newValue }
    }
}

/// The home indicator's room as the window has it, which no keyboard changes.
struct HomeInsetReader: UIViewRepresentable {
    /// Set once the page is on screen. Do not read the window while building
    /// a view: the shell then stopped updating its card.
    @Binding var inset: CGFloat?

    func makeUIView(context: Context) -> ReaderView { ReaderView() }

    func updateUIView(_ view: ReaderView, context: Context) {
        view.onChange = { if inset != $0 { inset = $0 } }
    }

    final class ReaderView: UIView {
        var onChange: ((CGFloat) -> Void)?

        override func didMoveToWindow() {
            super.didMoveToWindow()
            isUserInteractionEnabled = false
            setNeedsLayout()
        }

        override func safeAreaInsetsDidChange() {
            super.safeAreaInsetsDidChange()
            setNeedsLayout()
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            if let window { onChange?(window.safeAreaInsets.bottom) }
        }
    }
}

/// Dissolves scrolling content instead of cutting it at a line. The curve
/// leaves and arrives flat, so neither end of the fade is visible.
struct SoftBottomEdge: View {
    var fade: CGFloat = 56
    /// Room at the very bottom where nothing shows.
    var empty: CGFloat = 0

    var body: some View {
        VStack(spacing: 0) {
            Color.black
            LinearGradient(
                stops: (0...8).map { step in
                    let x = Double(step) / 8
                    return .init(
                        color: .black.opacity(1 - x * x * (3 - 2 * x)),
                        location: x
                    )
                },
                startPoint: .top,
                endPoint: .bottom
            )
            .frame(height: fade)
            Color.clear.frame(height: empty)
        }
    }
}

extension View {
    /// Fades a list behind the search field that rests on the bottom bar. The
    /// iPad has that field at the top, so its lists end like any other page.
    func dissolvesBehindSearchField() -> some View {
        modifier(SearchFieldDissolve())
    }

    /// Fades a page without a search field just above the bottom bar, and lets
    /// its last line scroll clear of the fade.
    func dissolvesAboveBottomBar(fade: CGFloat = 56) -> some View {
        modifier(PageBottomDissolve(
            fade: fade,
            empty: BottomBar.systemToolbarMargin - BottomBar.contentGap,
            endMargin: fade - BottomBar.contentGap
        ))
    }
}

private struct SearchFieldDissolve: ViewModifier {
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass

    func body(content: Content) -> some View {
        if horizontalSizeClass == .regular {
            content.dissolvesAboveBottomBar()
        } else {
            content.modifier(PageBottomDissolve(empty: BottomBar.systemToolbarMargin))
        }
    }
}

private struct PageBottomDissolve: ViewModifier {
    @Environment(\.bottomBarTop) private var bottomBarTop

    private var bottomBarIsShown: Bool { bottomBarTop > 0 }

    var fade: CGFloat = 56
    let empty: CGFloat
    var endMargin: CGFloat = 0

    func body(content: Content) -> some View {
        content
            .contentMargins(
                .bottom,
                bottomBarIsShown ? endMargin : 0,
                for: .scrollContent
            )
            // Plain lists otherwise end at a ruled line under the title.
            .scrollEdgeEffectStyle(.soft, for: .top)
            .mask {
                SoftBottomEdge(
                    fade: bottomBarIsShown ? fade : 0,
                    empty: bottomBarIsShown ? empty : 0
                )
                .ignoresSafeArea()
            }
    }
}

/// Reduces the system tab container to page storage. Its opaque backgrounds
/// are cleared: PageContainer paints the page color, and AppShell the one chat
/// wallpaper, behind it. Its own bar is hidden as soon as a page is mounted;
/// SwiftUI's preference alone arrives after the first layout, which showed an
/// empty bar at launch and on the way back from a sidebar page.
struct BareTabContainer: UIViewRepresentable {
    func makeUIView(context: Context) -> UIView { ContainerView() }
    func updateUIView(_ view: UIView, context: Context) {}

    private final class ContainerView: UIView {
        override func didMoveToWindow() {
            super.didMoveToWindow()
            isUserInteractionEnabled = false
            guard window != nil else { return }
            var responder: UIResponder? = self
            while let current = responder {
                (current as? UIView)?.backgroundColor = .clear
                if let container = current as? UITabBarController {
                    container.view.backgroundColor = .clear
                    container.setTabBarHidden(true, animated: false)
                    return
                }
                responder = current.next
            }
        }
    }
}
