import SwiftUI
import UIKit

struct ChatComposer: View {
    @Environment(\.chatTheme) private var chatTheme
    @ScaledMetric(relativeTo: .body) private var iMessageTextMaxHeight: CGFloat = 132
    @State private var iMessageInputWidth: CGFloat = 240
    @State private var voiceHold = ComposerVoiceHold()
    @Binding var text: String
    @Binding var model: NativeLiveClaudeModel
    @Binding var thinking: NativeLiveThinkingMode
    @Binding var effort: NativeLiveEffortLevel
    @Binding var voiceLanguage: VoiceInputLanguage
    var isFocused: FocusState<Bool>.Binding
    var isSending = false
    var isRuntimeTurnActive = false
    var isRuntimeControlInFlight = false
    var interruptRequested = false
    var isEditing = false
    var attachments: [NativeLiveComposerAttachmentDraft] = []
    var onCancelEdit: (() -> Void)? = nil
    var onPickPhoto: (() -> Void)? = nil
    var onTakePhoto: (() -> Void)? = nil
    var onPickFile: (() -> Void)? = nil
    var canStartVoiceCall = false
    var onStartVoiceCall: (() -> Void)? = nil
    var onRemoveAttachment: ((UUID) -> Void)? = nil
    var onRetryAttachment: ((UUID) -> Void)? = nil
    var onInterrupt: (() -> Void)? = nil
    var onMidTurnInput: ((String) -> Void)? = nil
    var voiceEnabled = false
    var voiceStatus: String? = nil
    var voicePhase: VoiceInputController.Phase = .idle
    var onVoiceInteractionBegin: (() -> Void)? = nil
    var onVoicePress: (() -> Void)? = nil
    var onVoiceRelease: (() -> Void)? = nil
    var onVoiceCancel: (() -> Void)? = nil
    var onSend: (() -> Void)? = nil


    // Both shells initially use exactly the original paint. Subsequent work
    // replaces only the iMessage branch, keeping bindings and actions shared.
    var body: some View {
        themedContent
            // Over the messages, so showing it moves nothing.
            .overlay(alignment: .top) {
                voiceCancelArea
                    .alignmentGuide(.top) { $0[.bottom] + 10 }
            }
            .coordinateSpace(.named(ComposerVoiceHold.space))
            .onChange(of: voicePhase) { _, phase in
                if phase != .recording { voiceHold.cancelArea = nil }
            }
            .sensoryFeedback(.impact, trigger: voiceHold.willCancel)
    }

    @ViewBuilder
    private var themedContent: some View {
        switch chatTheme {
        case .original:
            sharedComposerContent
        case .iMessage:
            iMessageComposerContent
        }
    }

    @ViewBuilder
    private var voiceCancelArea: some View {
        if voicePhase == .recording {
            ComposerVoiceCancelArea(willCancel: voiceHold.willCancel)
                .onGeometryChange(for: CGRect.self) { geometry in
                    geometry.frame(in: .named(ComposerVoiceHold.space))
                } action: { frame in
                    voiceHold.cancelArea = frame
                }
        }
    }

    private var shownVoiceStatus: String? {
        voiceHold.willCancel ? "Release to cancel" : voiceStatus
    }

    private var sharedComposerContent: some View {
        VStack(alignment: .leading, spacing: ChatPresentationLayout.composerSectionSpacing) {
            ComposerStatusArea(
                voiceStatus: shownVoiceStatus,
                isEditing: isEditing,
                onCancelEdit: onCancelEdit
            )

            if !attachments.isEmpty {
                ComposerAttachmentStrip(
                    attachments: attachments,
                    onRemoveAttachment: onRemoveAttachment,
                    onRetryAttachment: onRetryAttachment
                )
                .transition(.opacity)
            }

            NativeLiveComposerTextInput(
                text: $text,
                textSnapshot: text,
                isFocused: isFocused,
                focusSnapshot: isFocused.wrappedValue
            )
            .equatable()

            controlRow
        }
        .padding(.horizontal, ChatPresentationLayout.composerHorizontalInset)
        .padding(.top, ChatPresentationLayout.composerTopInset)
        .padding(.bottom, ChatPresentationLayout.composerBottomInset)
        .glassEffect(
            .regular,
            in: RoundedRectangle(
                cornerRadius: LeileiUI.Radius.composer,
                style: .continuous
            )
        )
        .overlay {
            RoundedRectangle(
                cornerRadius: LeileiUI.Radius.composer,
                style: .continuous
            )
            .stroke(Color.primary.opacity(0.08), lineWidth: 0.6)
        }
    }

    // iMessage shell: same draft, focus, actions and runtime guards as Original.
    // Only the native SwiftUI arrangement changes.
    private var iMessageComposerContent: some View {
        VStack(alignment: .leading, spacing: 8) {
            ComposerStatusArea(
                voiceStatus: shownVoiceStatus,
                isEditing: isEditing,
                onCancelEdit: onCancelEdit,
                isIMessage: true,
                voicePhase: voicePhase
            )

            if !attachments.isEmpty {
                ComposerAttachmentStrip(
                    attachments: attachments,
                    onRemoveAttachment: onRemoveAttachment,
                    onRetryAttachment: onRetryAttachment
                )
            }

            HStack(alignment: .bottom, spacing: 10) {
                iMessagePlusMenu

                HStack(alignment: .bottom, spacing: 8) {
                    TextField(
                        "",
                        text: $text,
                        prompt: Text("Message")
                            .foregroundStyle(Color.primary.opacity(0.35)),
                        axis: .vertical
                    )
                    .focused(isFocused)
                    .font(.body)
                    .foregroundStyle(.primary)
                    .lineLimit(1...6)
                    // Use an explicit content-derived height. A flexible maxHeight
                    // still allows an empty vertical TextField to fill the entire
                    // safe-area proposal and inflate the glass container.
                    .frame(height: iMessageInputHeight, alignment: .topLeading)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .onGeometryChange(for: CGFloat.self) { geometry in
                        geometry.size.width
                    } action: { width in
                        iMessageInputWidth = width
                    }
                    .padding(.vertical, 9)
                    .padding(.leading, 14)

                    primaryActionButton
                        .padding(.trailing, 4)
                        .padding(.bottom, 3)
                }
                .frame(minHeight: 42)
                .glassEffect(.regular, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
            }
        }
    }

    // Measure the text against its actual on-screen width, not the HStack's
    // unconstrained height proposal. Empty drafts are always exactly one
    // line; wrapped text can grow to six lines before scrolling internally.
    private var iMessageInputHeight: CGFloat {
        let font = UIFont.preferredFont(forTextStyle: .body)
        let content = (text.isEmpty ? " " : text + "\u{200B}") as NSString
        let measured = content.boundingRect(
            with: CGSize(
                width: max(1, iMessageInputWidth - 2),
                height: .greatestFiniteMagnitude
            ),
            options: [.usesLineFragmentOrigin, .usesFontLeading],
            attributes: [.font: font],
            context: nil
        )
        let minimum = ceil(font.lineHeight)
        let maximum = min(iMessageTextMaxHeight, ceil(font.lineHeight * 6))
        return min(max(ceil(measured.height), minimum), maximum)
    }

    private var iMessagePlusMenu: some View {
        Menu {
            Button {
                onPickPhoto?()
            } label: {
                Label("Photo", systemImage: "photo")
            }
            .disabled(!canAttachFromIMessage)

            Button {
                onTakePhoto?()
            } label: {
                Label("Camera", systemImage: "camera")
            }
            .disabled(!canAttachFromIMessage)

            Button {
                onPickFile?()
            } label: {
                Label("File", systemImage: "doc")
            }
            .disabled(!canAttachFromIMessage)

            Divider()

            Button {
                onStartVoiceCall?()
            } label: {
                Label("Call Claude", systemImage: "phone.fill")
            }
            .disabled(!canStartVoiceCall)

            Divider()

            Menu {
                Section("Model") {
                    Picker("Model", selection: modelSelection) {
                        ForEach(Array(NativeLiveClaudeModel.allCases.reversed())) { option in
                            Text(option.displayName).tag(option)
                        }
                    }
                }

                Section("Effort") {
                    Picker("Effort", selection: $effort) {
                        ForEach(availableEffortLevels) { option in
                            Text(option.displayName).tag(option)
                        }
                    }
                }
            } label: {
                Label("Model Settings", systemImage: "slider.horizontal.3")
            }

            if isFocused.wrappedValue {
                Divider()

                Button {
                    isFocused.wrappedValue = false
                } label: {
                    Label("Dismiss Keyboard", systemImage: "keyboard.chevron.compact.down")
                }
            }
        } label: {
            Image(systemName: "plus")
                .font(.system(size: 19, weight: .medium))
                .foregroundStyle(.primary)
                .frame(width: 42, height: 42)
                .glassEffect(.regular, in: Circle())
                .contentShape(Circle())
        }
        .accessibilityLabel("Attachments and model settings")
    }

    private var canAttachFromIMessage: Bool {
        !isRuntimeTurnActive && !isSending && attachments.count < 8
    }

    private var controlRow: some View {
        HStack(spacing: ChatPresentationLayout.composerRowSpacing) {
            ComposerAttachmentMenu(
                onPickPhoto: onPickPhoto,
                onTakePhoto: onTakePhoto,
                onPickFile: onPickFile,
                canAttach: !isRuntimeTurnActive
                    && !isSending
                    && attachments.count < 8,
                onStartVoiceCall: onStartVoiceCall,
                canStartVoiceCall: canStartVoiceCall
            )

            ComposerModelMenu(
                model: model,
                effort: $effort,
                modelSelection: modelSelection,
                modelOptions: Array(NativeLiveClaudeModel.allCases.reversed()),
                availableEffortLevels: availableEffortLevels
            )

            Spacer(minLength: 0)

            Button {
                isFocused.wrappedValue = false
            } label: {
                ComposerCircleButton(
                    systemName: "chevron.down"
                )
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Dismiss keyboard")

            primaryActionButton
        }
    }

    @ViewBuilder private var primaryActionButton: some View {
        if isVoiceActionMode {
            voiceActionButton
        } else {
            Button {
                let normalized = text.trimmingCharacters(
                    in: .whitespacesAndNewlines
                )

                if isRuntimeTurnActive {
                    guard !isRuntimeControlInFlight else {
                        return
                    }

                    if normalized.isEmpty {
                        guard !interruptRequested else {
                            return
                        }
                        onInterrupt?()
                    } else {
                        onMidTurnInput?(normalized)
                    }
                    return
                }

                guard hasSendableContent,
                      attachmentsReady,
                      !isSending else {
                    return
                }
                onSend?()
            } label: {
                composerActionLabel
            }
            .buttonStyle(
                ComposerPrimaryActionButtonStyle(
                    isVisuallyDimmed:
                        actionPresentation.isDimmed
                )
            )
            .disabled(
                isRuntimeControlInFlight
                    || (
                        isSending
                        && !isRuntimeTurnActive
                    )
                    || (
                        !isRuntimeTurnActive
                        && (
                            !hasSendableContent
                            || !attachmentsReady
                        )
                    )
            )
        }
    }

    // Read-only paint derivation. Action dispatch and disabled guards here
    // continue to use the original inputs and callbacks.
    private var actionPresentation: ComposerPrimaryActionPresentation {
        ComposerPrimaryActionPresentation(
            hasText: !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
            hasAttachments: !attachments.isEmpty,
            attachmentsReady: attachmentsReady,
            isRuntimeTurnActive: isRuntimeTurnActive,
            isRuntimeControlInFlight: isRuntimeControlInFlight,
            interruptRequested: interruptRequested,
            isSending: isSending
        )
    }

    private var isVoiceActionMode: Bool {
        actionPresentation.mode == .voice
    }

    @ViewBuilder
    private var composerActionLabel: some View {
        if chatTheme == .iMessage {
            iMessageActionLabel
        } else {
            ComposerPrimaryActionLabel(presentation: actionPresentation)
        }
    }

    // Apple-native SF Symbols and dynamic accent tint; only the paint differs.
    // Button dispatch, the voice gesture bridge and disabled guards are shared.
    @ViewBuilder
    private var iMessageActionLabel: some View {
        switch actionPresentation.mode {
        case .voice:
            Image(systemName: "waveform")
                .font(.system(size: 18, weight: .medium))
                .foregroundStyle(.primary)
                .frame(
                    width: LeileiUI.ControlGeometry.compact,
                    height: LeileiUI.ControlGeometry.compact
                )

        case .interruptPending:
            ProgressView()
                .controlSize(.small)
                .tint(.primary)
                .frame(
                    width: LeileiUI.ControlGeometry.compact,
                    height: LeileiUI.ControlGeometry.compact
                )

        case .interrupt:
            Image(systemName: "stop.fill")
                .font(.system(size: 17, weight: .semibold))
                .foregroundStyle(.primary)
                .frame(
                    width: LeileiUI.ControlGeometry.compact,
                    height: LeileiUI.ControlGeometry.compact
                )

        case .send, .midTurnSend, .disabledSend:
            Image(systemName: "arrow.up")
                .font(.system(size: 17, weight: .semibold))
                .foregroundStyle(.white)
                .frame(width: 32, height: 32)
                .background(.tint, in: Circle())
                .frame(
                    width: LeileiUI.ControlGeometry.compact,
                    height: LeileiUI.ControlGeometry.compact
                )
        }
    }

    private var voiceActionButton: some View {
        ZStack {
            composerActionLabel

            NativeLiveVoiceActionControl(
                voiceLanguage: $voiceLanguage,
                isEnabled: voiceEnabled,
                onInteractionBegin: {
                    onVoiceInteractionBegin?()
                },
                onVoicePress: {
                    onVoicePress?()
                },
                onVoiceMove: { finger in
                    var next = voiceHold
                    next.move(to: finger)
                    if next != voiceHold { voiceHold = next }
                },
                onVoiceRelease: {
                    if voiceHold.end() {
                        onVoiceCancel?()
                    } else {
                        onVoiceRelease?()
                    }
                }
            )
        }
        .frame(width: LeileiUI.ControlGeometry.compact, height: LeileiUI.ControlGeometry.compact)
        .onGeometryChange(for: CGRect.self) { geometry in
            geometry.frame(in: .named(ComposerVoiceHold.space))
        } action: { frame in
            voiceHold.button = frame
        }
        .opacity(voiceEnabled ? 1 : 0.35)
    }

    private var hasSendableContent: Bool {
        !text.trimmingCharacters(
            in: .whitespacesAndNewlines
        ).isEmpty
            || !attachments.isEmpty
    }

    private var attachmentsReady: Bool {
        attachments.allSatisfy(\.isReady)
    }

    private func selectModel(
        _ selection: NativeLiveClaudeModel
    ) {
        model = selection

        if !selection.supportedThinkingModes.contains(thinking) {
            thinking = selection.supportedThinkingModes[0]
        }

        let allowedEfforts = selection.supportedEffortLevels(
            thinking: thinking
        )
        if !allowedEfforts.contains(effort) {
            effort = allowedEfforts.contains(.high)
                ? .high
                : allowedEfforts[0]
        }
    }

    private var availableEffortLevels: [NativeLiveEffortLevel] {
        model.supportedEffortLevels(thinking: thinking)
    }

    private var modelSelection: Binding<NativeLiveClaudeModel> {
        Binding(
            get: { model },
            set: { selectModel($0) }
        )
    }
}
