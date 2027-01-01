import SwiftUI

/// The line that shows a `NativeLiveTimeGap`.
struct NativeLiveTimeGapLabel: View {
    @Environment(\.chatTheme) private var chatTheme
    @Environment(\.iMessageWallpaperVisible) private var iMessageWallpaperVisible

    let text: String

    var body: some View {
        Text(text)
            .font(.system(size: 12, weight: .medium))
            .monospacedDigit()
            .foregroundStyle(iMessageWallpaperVisible ? Color.white : Color.secondary)
            .shadow(
                color: iMessageWallpaperVisible ? Color.black.opacity(0.75) : .clear,
                radius: iMessageWallpaperVisible ? 2 : 0,
                y: iMessageWallpaperVisible ? 1 : 0
            )
            .frame(maxWidth: .infinity)
            .padding(.top, chatTheme == .iMessage ? 20 : 12)
            .padding(.bottom, chatTheme == .iMessage ? 6 : 0)
    }
}
