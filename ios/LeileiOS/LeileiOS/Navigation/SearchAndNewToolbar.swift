import SwiftUI

/// A page's search field and its "new" button, side by side. On iPhone they
/// rest above the bottom bar. On iPad the system keeps the search field in the
/// top bar, so the button joins it there: alone at the bottom it sat in the
/// middle of the page, or behind the bottom bar.
struct SearchAndNewToolbar<NewButton: View>: ToolbarContent {
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass

    @ViewBuilder let newButton: NewButton

    var body: some ToolbarContent {
        if horizontalSizeClass == .regular {
            ToolbarItem(placement: .topBarTrailing) { newButton }
            ToolbarSpacer(.fixed, placement: .topBarTrailing)
        } else {
            DefaultToolbarItem(kind: .search, placement: .bottomBar)
            ToolbarSpacer(.fixed, placement: .bottomBar)
            ToolbarItem(placement: .bottomBar) { newButton }
        }
    }
}
