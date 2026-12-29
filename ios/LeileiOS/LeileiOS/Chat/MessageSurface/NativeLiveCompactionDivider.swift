import SwiftUI

/// Marks where the context was compacted. Tapping it opens the summary.
struct NativeLiveCompactionDivider: View {
    @Environment(\.iMessageWallpaperVisible) private var iMessageWallpaperVisible
    @State private var isShowingSummary = false

    let compaction: NativeLiveMessageCompaction

    var body: some View {
        Button {
            isShowingSummary = true
        } label: {
            HStack(spacing: 10) {
                line
                Text("Compacted")
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(iMessageWallpaperVisible ? Color.white : Color.secondary)
                    .shadow(
                        color: iMessageWallpaperVisible ? Color.black.opacity(0.75) : .clear,
                        radius: iMessageWallpaperVisible ? 2 : 0,
                        y: iMessageWallpaperVisible ? 1 : 0
                    )
                    .fixedSize()
                line
            }
            .padding(.vertical, 6)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Compacted")
        .accessibilityHint("Opens the summary")
        .sheet(isPresented: $isShowingSummary) {
            NativeLiveCompactionSheet(compaction: compaction)
        }
    }

    private var line: some View {
        Rectangle()
            .fill(iMessageWallpaperVisible ? Color.white.opacity(0.5) : Color.secondary.opacity(0.18))
            .frame(height: 0.5)
    }
}

struct NativeLiveCompactionSheet: View {
    private let nodes: [NativeLiveVisualNode]

    init(compaction: NativeLiveMessageCompaction) {
        nodes = NativeLiveMessagePresentationProjector.project(
            .init(
                messageID: "compaction",
                role: "assistant",
                blocks: [.init(
                    id: "compaction:text", ordinal: 0, kind: "text", rawType: "text",
                    text: compaction.summary, payload: nil, createdAt: compaction.compactedAt
                )],
                phase: .canonical
            )
        ).renderNodes
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                NativeLiveVisualNodesView(nodes: nodes, role: "assistant")
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 20)
                    .padding(.vertical, 18)
            }
            .navigationTitle("Summary")
            .navigationBarTitleDisplayMode(.inline)
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }
}
