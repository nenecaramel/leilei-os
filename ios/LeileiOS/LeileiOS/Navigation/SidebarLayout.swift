import SwiftUI

/// Sidebar geometry, independent of the ordinary page gutter. The default
/// values are the iPhone's: its paint offsets intentionally preserve the
/// main@71904b00 visual positions, and replacing them with insets would also
/// change stack sizing and hit frames.
struct SidebarLayout {
    static let floatingControlDiameter: CGFloat = 44

    var scrollTopInset: CGFloat = 18
    var contentHorizontalInset: CGFloat = 22
    var scrollBottomClearance: CGFloat = 92
    var sectionSpacing: CGFloat = 28
    var rowSpacing: CGFloat = 6

    var titleTopInset: CGFloat = 18
    var titlePaintOffset = CGSize(width: -15, height: 20)
    var navigationPaintOffsetY: CGFloat = 9
    var sectionsPaintOffsetY: CGFloat = 7

    var rowHorizontalInset: CGFloat = 12
    var rowMinimumHeight: CGFloat = 44
    var rowTextPaintOffset = CGSize(width: -22, height: 2)
    var sectionLabelHorizontalInset: CGFloat = 10
    var recentLabelPaintOffset = CGSize(width: -24, height: 2)
    var viewAllMinimumHeight: CGFloat = 36

    // Selection paint is wider than its layout row in the iPhone design.
    // It does not own row size or hit testing.
    var selectionLeadingInset: CGFloat = -26
    var selectionTrailingInset: CGFloat = 3
    var selectionPaintOffsetY: CGFloat = 2
    var selectionRadius: CGFloat = 12

    var trailingFloatingControlCenterInset: CGFloat = 52
    var searchFallbackCenterY: CGFloat = 22
    var footerLeadingInset: CGFloat = 16
    var footerBottomInset: CGFloat = 16
    var footerTrailingInset: CGFloat {
        trailingFloatingControlCenterInset - Self.floatingControlDiameter / 2
    }

    static let phone = SidebarLayout()

    /// The iPad column has no card to slide under and starts at the screen's
    /// edge: text, selection and buttons keep a real margin, the title shares
    /// the search button's line, and the footer that of the bottom bar.
    static let pad = SidebarLayout(
        scrollTopInset: 0,
        contentHorizontalInset: 14,
        sectionSpacing: 24,
        titleTopInset: 9,
        titlePaintOffset: CGSize(width: 14, height: 0),
        navigationPaintOffsetY: 0,
        sectionsPaintOffsetY: 0,
        rowHorizontalInset: 14,
        rowTextPaintOffset: .zero,
        sectionLabelHorizontalInset: 14,
        recentLabelPaintOffset: .zero,
        selectionLeadingInset: 0,
        selectionTrailingInset: 0,
        selectionPaintOffsetY: 0,
        trailingFloatingControlCenterInset: 46,
        footerLeadingInset: 24,
        footerBottomInset: 0
    )
}

private struct SidebarLayoutKey: EnvironmentKey {
    static let defaultValue = SidebarLayout.phone
}

extension EnvironmentValues {
    var sidebarLayout: SidebarLayout {
        get { self[SidebarLayoutKey.self] }
        set { self[SidebarLayoutKey.self] = newValue }
    }
}

/// The identical decoration used by navigation and recent-conversation rows.
/// Keep modifier order: negative inset expands paint before translation.
struct SidebarSelectionBackground: View {
    @Environment(\.sidebarLayout) private var layout

    var body: some View {
        RoundedRectangle(cornerRadius: layout.selectionRadius)
            .fill(.primary.opacity(0.05))
            .padding(.leading, layout.selectionLeadingInset)
            .padding(.trailing, layout.selectionTrailingInset)
            .offset(y: layout.selectionPaintOffsetY)
    }
}
