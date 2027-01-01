import SwiftUI

/// Floats above the composer while a voice message is held. The finger still
/// belongs to the voice button, so this only shows where letting go cancels.
struct ComposerVoiceCancelArea: View {
    let willCancel: Bool

    var body: some View {
        Label("Cancel", systemImage: "xmark")
            .font(.system(size: 15, weight: .medium))
            .foregroundStyle(willCancel ? Color.white : Color.primary)
            .frame(maxWidth: .infinity)
            .frame(height: 56)
            .glassEffect(
                willCancel ? .regular.tint(.red) : .regular,
                in: RoundedRectangle(cornerRadius: 22, style: .continuous)
            )
            .animation(.easeOut(duration: 0.15), value: willCancel)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }
}
