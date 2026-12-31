import SwiftUI

struct SidebarSection: View {
    @Environment(\.sidebarLayout) private var layout

    let title: String?
    let pages: [AppPage]

    @Binding var selectedPage: AppPage

    let onSelect: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: layout.rowSpacing) {
            if let title {
                Text(title)
                    .font(.caption)
                    .fontWeight(.semibold)
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, layout.sectionLabelHorizontalInset)
                    .offset(y: layout.rowTextPaintOffset.height)
            }

            ForEach(pages) { page in
                Button {
                    selectedPage = page
                    onSelect()
                } label: {
                    HStack(spacing: 10) {
                        Image(systemName: page.sidebarSystemImage)
                            .font(.system(size: 16, weight: .regular))
                            .frame(width: 18, alignment: .center)

                        Text(page.rawValue)
                            .font(.system(size: 17.5, weight: .regular))

                        Spacer()
                    }
                    .offset(layout.rowTextPaintOffset)
                    .foregroundStyle(.primary)
                    .padding(.horizontal, layout.rowHorizontalInset)
                    .frame(maxWidth: .infinity, minHeight: layout.rowMinimumHeight, alignment: .leading)
                    .contentShape(Rectangle())
                    .background {
                        if selectedPage == page {
                            SidebarSelectionBackground()
                        }
                    }
                }
                .buttonStyle(.plain)
            }
        }
    }
}

private extension AppPage {
    var sidebarSystemImage: String {
        switch self {
        case .daySpace:
            return "calendar"
        case .universe:
            return "sparkles"
        default:
            return "circle"
        }
    }
}
