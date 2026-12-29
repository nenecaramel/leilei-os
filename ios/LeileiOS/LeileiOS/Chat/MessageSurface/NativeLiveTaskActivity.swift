import SwiftUI
import Foundation

// Compact Tool-list glass for task headings and status/history sub-rows.
// Original keeps plain rows; child cards remain separate.
enum NativeLiveActivityGlassText {
    // Glass turns dark in dark mode, so its text has to turn light.
    static let primaryColor = color(light: UIColor(red: 0.17, green: 0.20, blue: 0.23, alpha: 1), darkOpacity: 0.92)
    static let secondaryColor = color(light: .black.withAlphaComponent(0.64), darkOpacity: 0.64)
    static let tertiaryColor = color(light: .black.withAlphaComponent(0.48), darkOpacity: 0.48)

    private static func color(light: UIColor, darkOpacity: CGFloat) -> Color {
        let dark = UIColor.white.withAlphaComponent(darkOpacity)
        return Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? dark : light })
    }

    static func primary(_ enabled: Bool) -> AnyShapeStyle {
        enabled ? AnyShapeStyle(primaryColor) : AnyShapeStyle(HierarchicalShapeStyle.primary)
    }

    static func secondary(_ enabled: Bool) -> AnyShapeStyle {
        enabled ? AnyShapeStyle(secondaryColor) : AnyShapeStyle(HierarchicalShapeStyle.secondary)
    }

    static func tertiary(_ enabled: Bool) -> AnyShapeStyle {
        enabled ? AnyShapeStyle(tertiaryColor) : AnyShapeStyle(HierarchicalShapeStyle.tertiary)
    }
}

struct NativeLiveActivityGlassRow: ViewModifier {
    @Environment(\.iMessageGlassCards) private var iMessageGlassCards

    @ViewBuilder
    func body(content: Content) -> some View {
        if iMessageGlassCards {
            content
                .padding(.horizontal, 11)
                .padding(.vertical, 9)
                .frame(maxWidth: .infinity, alignment: .leading)
                .glassEffect(
                    .regular,
                    in: RoundedRectangle(cornerRadius: 11, style: .continuous)
                )
        } else {
            content
        }
    }
}

struct NativeLiveLifecycleActivityRow: View {
    @Environment(\.iMessageGlassCards) private var iMessageGlassCards
    let lifecycle:
        NativeLiveTurnActivityProjection.LifecycleActivity

    var body: some View {
        HStack(spacing: 8) {
            if lifecycle.kind == "api_retry" {
                if iMessageGlassCards {
                    ProgressView()
                        .controlSize(.mini)
                        .tint(NativeLiveActivityGlassText.primaryColor)
                } else {
                    ProgressView()
                        .controlSize(.mini)
                }
            } else {
                Image(systemName: "clock")
                    .font(.system(size: 12.5))
                    .foregroundStyle(NativeLiveActivityGlassText.secondary(iMessageGlassCards))
            }

            Text(lifecycle.title)
                .font(.system(size: 13.5, weight: .medium))
                .foregroundStyle(NativeLiveActivityGlassText.primary(iMessageGlassCards))
                .lineLimit(1)

            Spacer(minLength: 8)

            if let detail = lifecycle.detail,
               !detail.isEmpty {
                Text(detail)
                    .font(.caption)
                    .foregroundStyle(NativeLiveActivityGlassText.secondary(iMessageGlassCards))
            }
        }
        .padding(.horizontal, iMessageGlassCards ? 0 : 5)
        .modifier(NativeLiveActivityGlassRow())
    }
}

struct NativeLiveTaskActivityRow: View {
    @Environment(\.iMessageGlassCards) private var iMessageGlassCards
    let task: NativeLiveTurnActivityProjection.TaskActivity
    var prepareID: String? = nil
    @State private var showingTasks = false
    let childTools:
        [NativeLiveTurnActivityProjection.ToolActivity]
    let childQuestions:
        [NativeLiveTurnActivityProjection.QuestionActivity]
    let permissionInteractions:
        (NativeLiveTurnActivityProjection.ToolActivity)
            -> [NativeLiveRuntimeInteractionSnapshot]
    let turnIsActive: Bool
    let onResolveInteraction:
        ((
            NativeLiveRuntimeInteractionSnapshot,
            [String: NativeLiveJSONValue]
        ) async throws -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 8) {
                taskIcon
                    .frame(width: 15, height: 18)

                VStack(alignment: .leading, spacing: 3) {
                    Text(task.displayTitle)
                        .font(.system(
                            size: 13.5,
                            weight: .medium
                        ))
                        .foregroundStyle(NativeLiveActivityGlassText.primary(iMessageGlassCards))
                        .lineLimit(2)

                    HStack(spacing: 6) {
                        if let subagentType = task.subagentType,
                           !subagentType.isEmpty {
                            Text(subagentType)
                        }

                        if task.isBackgrounded == true {
                            Text("Background")
                        }

                        if let status = task.status,
                           !status.isEmpty {
                            Text(status.capitalized)
                        } else if let phase = task.phase,
                                  !phase.isEmpty {
                            Text(phase.replacingOccurrences(
                                of: "_",
                                with: " "
                            ).capitalized)
                        }
                    }
                    .font(.caption)
                    .foregroundStyle(NativeLiveActivityGlassText.secondary(iMessageGlassCards))
                }

                Spacer(minLength: 0)
            }
            // Only the task header gets glass. Nested Tool, Question and
            // Resources keep their own independent surfaces and tap targets.
            .contentShape(Rectangle())
            .onTapGesture { if prepareID != nil { showingTasks = true } }
            .accessibilityAddTraits(.isButton)
            .accessibilityAction { if prepareID != nil { showingTasks = true } }
            .sheet(isPresented: $showingTasks) {
                if let prepareID { NativeLiveTasksSheet(prepareID: prepareID) }
            }
            .modifier(NativeLiveActivityGlassRow())

            ForEach(childTools) { tool in
                NativeLiveToolActivityRow(
                    tool: tool,
                    permissionInteractions:
                        permissionInteractions(tool),
                    onResolveInteraction: onResolveInteraction
                )
                .padding(.leading, 23)
            }

            ForEach(childQuestions) { question in
                NativeLiveQuestionActivityRow(
                    question: question,
                    onResolveInteraction: onResolveInteraction
                )
                .padding(.leading, 23)
            }

            if !task.resourceLinks.isEmpty {
                NativeLiveTaskResourceRow(
                    task: task
                )
                .padding(.leading, 23)
            }
        }
        .padding(.leading, CGFloat(
            min(max(task.spawnDepth ?? 0, 0), 4)
        ) * 10)
    }

    @ViewBuilder
    private var taskIcon: some View {
        if task.isFailed {
            Image(systemName: "exclamationmark.circle")
                .font(.system(size: 12.5))
                .foregroundStyle(NativeLiveActivityGlassText.secondary(iMessageGlassCards))
        } else if task.isCancelled {
            Image(systemName: "xmark.circle")
                .font(.system(size: 12.5))
                .foregroundStyle(NativeLiveActivityGlassText.secondary(iMessageGlassCards))
        } else if task.isTerminal {
            Image(systemName: "checkmark.circle")
                .font(.system(size: 12.5))
                .foregroundStyle(NativeLiveActivityGlassText.secondary(iMessageGlassCards))
        } else if task.isCurrentlyActive,
                  turnIsActive
                    || task.isBackgrounded == true {
            if iMessageGlassCards {
                ProgressView()
                    .controlSize(.mini)
                    .tint(NativeLiveActivityGlassText.primaryColor)
            } else {
                ProgressView()
                    .controlSize(.mini)
            }
        } else {
            Image(systemName: "circle")
                .font(.system(size: 10.5))
                .foregroundStyle(NativeLiveActivityGlassText.secondary(iMessageGlassCards))
        }
    }
}

struct NativeLiveTaskResourceRow: View {
    @Environment(\.iMessageGlassCards) private var iMessageGlassCards
    let task: NativeLiveTurnActivityProjection.TaskActivity

    @State private var isShowingResources = false

    var body: some View {
        Button {
            isShowingResources = true
        } label: {
            HStack(spacing: 8) {
                Image(systemName: "link")
                    .font(.system(size: 12.5))
                    .foregroundStyle(NativeLiveActivityGlassText.secondary(iMessageGlassCards))

                Text("Resources")
                    .font(.system(
                        size: 13.5,
                        weight: .medium
                    ))
                    .foregroundStyle(NativeLiveActivityGlassText.primary(iMessageGlassCards))

                Spacer(minLength: 8)

                Text(String(task.resourceLinks.count))
                    .font(.caption)
                    .foregroundStyle(NativeLiveActivityGlassText.secondary(iMessageGlassCards))

                Image(systemName: "chevron.right")
                    .font(.system(
                        size: 10.5,
                        weight: .semibold
                    ))
                    .foregroundStyle(NativeLiveActivityGlassText.tertiary(iMessageGlassCards))
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .modifier(NativeLiveActivityGlassRow())
        .sheet(isPresented: $isShowingResources) {
            NativeLiveToolDetailSheet(
                title: task.displayTitle,
                status:
                    task.status?.capitalized
                    ?? task.phase?.replacingOccurrences(
                        of: "_",
                        with: " "
                    ).capitalized
                    ?? "Task",
                sectionTitle: "Resources",
                detail: nativeLiveJSONDetail(
                    .array(task.resourceLinks)
                )
            )
        }
    }
}
