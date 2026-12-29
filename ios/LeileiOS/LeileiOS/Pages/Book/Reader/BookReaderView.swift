import SwiftUI
import UIKit

struct BookReaderView: View {
    @Environment(\.dismiss) private var dismiss

    /// The app's own appearance. In here the environment follows the page.
    let systemScheme: ColorScheme

    @State private var session: BookReaderSession

    init(bookID: Book.ID, highlight: BookHighlight?, systemScheme: ColorScheme) {
        self.systemScheme = systemScheme
        _session = State(initialValue: BookReaderSession(bookID: bookID, highlight: highlight))
    }

    var body: some View {
        NavigationStack {
            pages
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { controls }
                .toolbarVisibility(showsControls ? .visible : .hidden, for: .navigationBar)
        }
        .statusBarHidden(!showsControls)
        .preferredColorScheme(pageScheme)
        .animation(LeileiUI.Motion.layout, value: showsControls)
        .task { await session.open(isDark: systemScheme == .dark) }
        .onChange(of: systemScheme) { _, scheme in
            session.setSystemDark(scheme == .dark)
        }
        .sheet(item: $session.panel) { panel in
            switch panel {
            case .contents:
                BookContentsSheet(session: session)
            case .highlight(let highlight):
                BookHighlightSheet(book: session.book, highlight: highlight) { saved in
                    try session.saveHighlight(saved, editedFrom: highlight)
                } onDelete: {
                    try session.deleteHighlight(highlight.id)
                }
                .presentationDetents([.medium, .large])
            }
        }
        .appFailureAlert(
            message: session.errorMessage ?? "The changes could not be saved.",
            isPresented: Binding(
                get: { session.errorMessage != nil },
                set: { if !$0 { session.errorMessage = nil } }
            )
        )
    }

    /// Always explicit: going back to no preference would keep the last one.
    private var pageScheme: ColorScheme {
        session.settings.theme.colorScheme ?? systemScheme
    }

    /// The way out stays on screen until there is a page to tap.
    private var showsControls: Bool {
        if case .ready = session.state { return session.controlsVisible }
        return true
    }

    @ViewBuilder
    private var pages: some View {
        switch session.state {
        case .opening:
            ProgressView()
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        case .failed(let message):
            AppStateSurface(title: message)
        case .ready(let controller):
            BookPages(controller: controller)
                .ignoresSafeArea()
                .overlay(alignment: .top) {
                    // Scrolling text would otherwise run under the clock.
                    if session.settings.scrolls {
                        session.pageColor
                            .frame(height: 0)
                            .background(session.pageColor.ignoresSafeArea(edges: .top))
                    }
                }
                .overlay(alignment: .bottom) { footer }
        }
    }

    private var footer: some View {
        HStack {
            if let detour = session.detour {
                // Takes the title's place, so it never covers the text.
                Button { session.endDetour() } label: {
                    Label("Back to \(session.book?.place(at: detour.progress) ?? "")", systemImage: "arrow.uturn.backward")
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(Color.primary)
                        .padding(12)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .padding(-12)
            } else {
                Text(session.chapterTitle ?? "")
                    .lineLimit(1)
            }
            Spacer(minLength: 16)
            if let book = session.book, let progress = session.progress {
                if let page = book.page(at: progress), let pages = book.pageCount {
                    Text("\(page) / \(pages)")
                        .monospacedDigit()
                        .accessibilityLabel("Page \(page) of \(pages)")
                } else {
                    Text(book.place(at: progress))
                        .monospacedDigit()
                }
            }
        }
        .font(.system(size: 11))
        .foregroundStyle(.secondary)
        .padding(.horizontal, LeileiUI.Gutter.canvas)
        .padding(.top, 6)
        .padding(.bottom, 4)
        .background(session.pageColor.ignoresSafeArea(edges: .bottom))
    }

    @ToolbarContentBuilder
    private var controls: some ToolbarContent {
        ToolbarItem(placement: .topBarLeading) {
            Button { dismiss() } label: {
                Image(systemName: "xmark")
            }
            .accessibilityLabel("Close Book")
        }
        ToolbarItemGroup(placement: .topBarTrailing) {
            Button { session.panel = .contents } label: {
                Image(systemName: "list.bullet")
            }
            .accessibilityLabel("Contents")
            .disabled(session.chapters.isEmpty)

            Button { session.settingsPresented = true } label: {
                Image(systemName: "textformat.size")
            }
            .accessibilityLabel("Text Settings")
            .popover(isPresented: $session.settingsPresented) {
                BookReaderSettingsPanel(settings: $session.settings)
                    .presentationCompactAdaptation(.popover)
                    .preferredColorScheme(pageScheme)
            }
        }
    }
}

private struct BookPages: UIViewControllerRepresentable {
    let controller: UIViewController

    func makeUIViewController(context: Context) -> UIViewController { controller }
    func updateUIViewController(_ controller: UIViewController, context: Context) {}
}

private struct BookContentsSheet: View {
    @Environment(\.dismiss) private var dismiss

    let session: BookReaderSession

    var body: some View {
        NavigationStack {
            ScrollViewReader { proxy in
                List(session.chapters) { chapter in
                    let isCurrent = chapter.id == session.currentChapter
                    Button {
                        session.open(chapter)
                    } label: {
                        Text(chapter.title)
                            .fontWeight(isCurrent ? .semibold : .regular)
                            .foregroundStyle(isCurrent ? .primary : .secondary)
                            .padding(.leading, CGFloat(chapter.depth) * 16)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(isCurrent ? .isSelected : [])
                    .listRowBackground(Color.clear)
                }
                .listStyle(.plain)
                .scrollContentBackground(.hidden)
                .onAppear {
                    if let current = session.currentChapter {
                        proxy.scrollTo(current, anchor: .center)
                    }
                }
            }
            .navigationTitle("Contents")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { dismiss() }
                }
            }
        }
    }
}

private struct BookReaderSettingsPanel: View {
    @Binding var settings: BookReaderSettings

    var body: some View {
        VStack(spacing: 16) {
            HStack {
                sizeButton("Smaller Text", size: 15, isEnabled: settings.canShrink) { settings.shrink() }
                Text(settings.fontScale, format: .percent.precision(.fractionLength(0)))
                    .font(.subheadline)
                    .monospacedDigit()
                    .foregroundStyle(.secondary)
                    .frame(minWidth: 56)
                sizeButton("Larger Text", size: 22, isEnabled: settings.canEnlarge) { settings.enlarge() }
            }

            Picker("Theme", selection: $settings.theme) {
                ForEach(BookReaderSettings.Theme.allCases) { Text($0.title).tag($0) }
            }
            .pickerStyle(.segmented)

            Toggle("Scroll", isOn: $settings.scrolls)
                .font(.subheadline)
                // The app tint is white in the dark, like the switch itself.
                .tint(.green)
        }
        .padding(20)
        .frame(width: 300)
    }

    private func sizeButton(
        _ label: String,
        size: CGFloat,
        isEnabled: Bool,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Text("A")
                .font(.system(size: size))
                .frame(maxWidth: .infinity)
                .frame(height: 44)
                .background(LeileiUI.Color.softFill, in: .capsule)
                .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .disabled(!isEnabled)
        .opacity(isEnabled ? 1 : 0.4)
        .accessibilityLabel(label)
    }
}

private extension BookReaderSettings.Theme {
    var colorScheme: ColorScheme? {
        switch self {
        case .auto: nil
        case .light, .sepia: .light
        case .dark: .dark
        }
    }
}
