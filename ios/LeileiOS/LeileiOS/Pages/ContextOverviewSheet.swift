import SwiftUI

struct ContextOverviewSheet: View {
    @Environment(\.dismiss) private var dismiss
    @EnvironmentObject private var appModel: AppModel
    // Kept on this phone, so the same words are used until they are changed.
    @AppStorage("nativeLive.compactInstructions")
    private var compactInstructions = ""
    @State private var isCompacting = false
    @State private var compactError: String?
    @State private var hasLoadedRuntimeMetadata = false

    var body: some View {
        NavigationStack {
            Form {
                    ContextUsageSection(metadata: metadata)


                    Section("Manual Compact") {
                        TextField(
                            "What the summary should keep (optional)",
                            text: $compactInstructions,
                            axis: .vertical
                        )
                        .lineLimit(1...8)
                        .disabled(isCompacting)

                        Button {
                            Task {
                                await compactContext()
                            }
                        } label: {
                            HStack(spacing: 10) {
                                if isCompacting {
                                    ProgressView()
                                        .controlSize(.small)
                                }
                                Text(
                                    isCompacting
                                        ? "Compacting…"
                                        : "Compact Context"
                                )
                            }
                        }
                        .disabled(
                            isCompacting
                            || appModel.chatSendState != .idle
                            || appModel.activeNativeLiveConversationID == nil
                        )

                        Text(
                            isCompacting
                                ? "Long chats can take a few minutes. Messages you send meanwhile are answered right after."
                                : "Compresses the current Claude context without changing canonical chat history."
                        )
                        .font(.footnote)
                        .foregroundStyle(.secondary)

                        if let compactError {
                            Text(compactError)
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                                .textSelection(.enabled)
                        }
                    }

                    ContextEnvironmentSection(
                        metadata: metadata,
                        hasLoadedRuntimeMetadata: hasLoadedRuntimeMetadata
                    )


                    if let readbackError =
                        ContextOverviewFormat.normalized(
                            metadata?.execution?.readbackError
                        ) {
                        Section("Execution Readback") {
                            Text(readbackError)
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                                .textSelection(.enabled)
                        }
                    }
            }
            .formStyle(.grouped)
            .scrollContentBackground(.hidden)
            .scrollDismissesKeyboard(.interactively)
            .background(Color.settingsBackground)
            .navigationTitle("Context")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") {
                        dismiss()
                    }
                }
            }
        }
        .background(Color.settingsBackground)
        .task {
            hasLoadedRuntimeMetadata =
                await appModel.refreshActiveNativeLiveRuntimeMetadata()
        }
    }

    @MainActor
    private func compactContext() async {
        guard !isCompacting,
              let conversationID =
                appModel.activeNativeLiveConversationID else {
            return
        }

        isCompacting = true
        compactError = nil
        defer {
            isCompacting = false
        }

        do {
            let created =
                try await appModel.api.createNativeLiveManualCompact(
                    conversationID: conversationID,
                    instructions: compactInstructions
                )
            let request = try await ContextCompactWait.finish(
                created,
                isDone: {
                    $0.status != .pending && $0.status != .reserved
                },
                pause: { try await Task.sleep(for: .seconds(1)) },
                read: {
                    try await appModel.api.nativeLiveManualCompact(
                        requestID: $0.id
                    )
                }
            )

            switch request.status {
            case .completed:
                await appModel
                    .refreshActiveNativeLiveRuntimeMetadata()
                // Shows the line with the new summary in the chat.
                await appModel.refreshNativeLiveCurrentPath(force: true)
            case .failed:
                compactError =
                    request.failureCode
                    ?? manualCompactStatusText(request.status)
            case .stale, .expired, .pending, .reserved:
                compactError =
                    manualCompactStatusText(request.status)
            }
        } catch {
            compactError = error.localizedDescription
        }
    }

    private func manualCompactStatusText(
        _ status: NativeLiveManualCompactStatus
    ) -> String {
        switch status {
        case .failed:
            return "Manual compact failed."
        case .stale:
            return "Conversation changed before compact could be saved."
        case .expired:
            return "Manual compact expired before the Mac runtime reserved it."
        case .pending, .reserved, .completed:
            return "Manual compact did not complete."
        }
    }

    private var metadata: NativeLiveRuntimeMetadata? {
        appModel.nativeLiveRuntimeMetadata
    }

}
