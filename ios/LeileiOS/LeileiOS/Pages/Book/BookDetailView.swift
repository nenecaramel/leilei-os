import SwiftUI
import UIKit
import UniformTypeIdentifiers

struct BookDetailView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var colorScheme

    let bookID: Book.ID

    @State private var sheet: DetailSheet?
    @State private var deletePresented = false
    @State private var errorMessage: String?
    @State private var reader: ReaderEntry?
    @State private var finishPresented = false
    @State private var importPresented = false
    @State private var isImporting = false
    @State private var removeFilePresented = false

    private let library = BookLibrary.shared

    private struct ReaderEntry: Identifiable {
        let id = UUID()
        var highlight: BookHighlight?
    }

    private enum DetailSheet: Identifiable {
        case book
        case review
        case highlight(BookHighlight?)

        var id: String {
            switch self {
            case .book: "book"
            case .review: "review"
            case .highlight(let highlight): highlight?.id.uuidString ?? "highlight"
            }
        }
    }

    var body: some View {
        Group {
            if let book = library.book(bookID) {
                detail(book)
            } else {
                Color.clear
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    let hasFile = library.book(bookID)?.reading != nil
                    Button("Edit", systemImage: "pencil") { sheet = .book }
                    Button(hasFile ? "Replace EPUB" : "Add EPUB", systemImage: "book") {
                        importPresented = true
                    }
                    .disabled(isImporting)
                    if hasFile {
                        Button("Remove EPUB", systemImage: "minus.circle") {
                            removeFilePresented = true
                        }
                    }
                    Button("Delete", systemImage: "trash", role: .destructive) {
                        deletePresented = true
                    }
                } label: {
                    Image(systemName: "ellipsis")
                }
                .accessibilityLabel("Book menu")
            }
        }
        .sheet(item: $sheet) { sheet in
            switch sheet {
            case .book:
                BookEditorSheet(book: library.book(bookID))
            case .review:
                BookReviewSheet(text: library.book(bookID)?.review ?? "") { review in
                    try library.update(bookID) { $0.review = review }
                }
            case .highlight(let highlight):
                BookHighlightSheet(book: library.book(bookID), highlight: highlight) { saved in
                    try library.update(bookID) { $0.saveHighlight(saved, editedFrom: highlight) }
                }
            }
        }
        // The shelf behind does not notice a number cleared from here.
        .task(id: library.book(bookID)?.needsPageCount) {
            await library.countMissingPages()
        }
        .fullScreenCover(item: $reader, onDismiss: offerFinish) { entry in
            BookReaderView(bookID: bookID, highlight: entry.highlight, systemScheme: colorScheme)
        }
        .fileImporter(isPresented: $importPresented, allowedContentTypes: [.epub]) { result in
            addFile(result)
        }
        .appConfirmationAlert(
            title: "Finished this book?",
            message: "You reached the last page.",
            actionTitle: "Mark as Finished",
            cancelTitle: "Not Yet",
            isPresented: $finishPresented
        ) {
            perform { try library.update(bookID) { $0.setStatus(.finished) } }
        }
        .appConfirmationAlert(
            title: "Remove EPUB?",
            message: "Your place in the book will be forgotten. The book, its review and highlights stay.",
            actionTitle: "Remove",
            actionRole: .destructive,
            isPresented: $removeFilePresented
        ) {
            perform { try library.update(bookID) { $0.reading = nil } }
        }
        .appConfirmationAlert(
            title: "Delete book?",
            message: "Its review and highlights will also be deleted. This can’t be undone.",
            actionTitle: "Delete",
            actionRole: .destructive,
            isPresented: $deletePresented
        ) {
            if perform({ try library.remove(bookID) }) {
                dismiss()
            }
        }
        .appFailureAlert(
            message: errorMessage ?? "The book could not be saved.",
            isPresented: Binding(
                get: { errorMessage != nil },
                set: { if !$0 { errorMessage = nil } }
            )
        )
    }

    private func detail(_ book: Book) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 32) {
                header(book)
                if let reading = book.reading { readButton(reading) }
                review(book)
                highlights(book)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, LeileiUI.Gutter.reader)
            .padding(.top, 12)
            .padding(.bottom, 48)
        }
        .dissolvesAboveBottomBar(fade: 24)
    }

    private func header(_ book: Book) -> some View {
        HStack(alignment: .top, spacing: 18) {
            BookCoverView(book: book, coverURL: library.coverURL(for: book))
                .frame(width: 112)

            VStack(alignment: .leading, spacing: 8) {
                Text(book.title)
                    .font(.title3.weight(.semibold))
                    .textSelection(.enabled)
                if !book.author.isEmpty {
                    Text(book.author)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
                if let pages = book.pageCount {
                    Text("\(pages) pages")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }

                Picker(
                    "Status",
                    selection: Binding(
                        get: { book.status },
                        set: { status in
                            perform { try library.update(book.id) { $0.setStatus(status) } }
                        }
                    )
                ) {
                    ForEach(BookStatus.allCases) { status in
                        Text(status.title).tag(status)
                    }
                }
                .pickerStyle(.menu)
                .labelsHidden()
                .tint(.primary)
                .background(LeileiUI.Color.softFill, in: .capsule)

                if book.status == .finished {
                    FinishDateButton(date: book.finishedAt) { date in
                        perform { try library.update(book.id) { $0.finishedAt = date } }
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func readButton(_ reading: BookReading) -> some View {
        Button { reader = ReaderEntry() } label: {
            HStack(spacing: 6) {
                Text(reading.locator == nil ? "Read" : "Continue Reading")
                    .fontWeight(.medium)
                if reading.locator != nil {
                    Text("\(reading.percent)%")
                        .monospacedDigit()
                        .opacity(0.6)
                }
            }
            .frame(maxWidth: .infinity)
            .frame(height: LeileiUI.ControlGeometry.standard)
            .foregroundStyle(Color(uiColor: .systemBackground))
            .background(.primary, in: .capsule)
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
    }

    private func review(_ book: Book) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            sectionHeader("Review", action: book.review.isEmpty ? "Write" : "Edit") {
                sheet = .review
            }
            if book.review.isEmpty {
                placeholder("What stayed with you?")
            } else {
                Text(book.review)
                    .lineSpacing(5)
                    .textSelection(.enabled)
            }
        }
    }

    private func highlights(_ book: Book) -> some View {
        VStack(alignment: .leading, spacing: 22) {
            sectionHeader("Highlights", action: "Add") {
                sheet = .highlight(nil)
            }
            if book.highlights.isEmpty {
                placeholder("Lines you want to keep")
            }
            ForEach(book.highlightsInReadingOrder) { highlight in
                let opensBook = book.reading != nil && highlight.anchor != nil
                VStack(alignment: .leading, spacing: 5) {
                    Text(marked(highlight))
                        .lineSpacing(6)
                    if let place = book.place(of: highlight) {
                        Text(place)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    ForEach(highlight.notes) { note in
                        VStack(alignment: .leading, spacing: 3) {
                            HStack(spacing: 5) {
                                Text(note.author.rawValue)
                                    .fontWeight(.medium)
                                Text("·")
                                    .foregroundStyle(.tertiary)
                                Text(note.createdAt, format: .dateTime.year().month().day())
                                    .foregroundStyle(.secondary)
                            }
                            .font(.caption)
                            Text(note.text)
                                .font(.subheadline)
                                .lineSpacing(4)
                        }
                        .padding(.top, 6)
                        .accessibilityElement(children: .combine)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(.rect)
                .onTapGesture {
                    if opensBook { reader = ReaderEntry(highlight: highlight) }
                }
                .accessibilityAddTraits(opensBook ? .isButton : [])
                .contextMenu {
                    Button("Edit", systemImage: "pencil") { sheet = .highlight(highlight) }
                    Button("Copy", systemImage: "doc.on.doc") {
                        UIPasteboard.general.string = book.quote(highlight)
                    }
                    Button("Delete", systemImage: "trash", role: .destructive) {
                        perform {
                            try library.update(book.id) { book in
                                book.highlights.removeAll { $0.id == highlight.id }
                            }
                        }
                    }
                }
            }
        }
    }

    private func marked(_ highlight: BookHighlight) -> AttributedString {
        var marked = AttributedString(highlight.text)
        marked.backgroundColor = Color(uiColor: (highlight.color ?? .yellow).uiColor).opacity(0.32)
        return marked
    }

    private func offerFinish() {
        guard let book = library.book(bookID) else { return }
        finishPresented = book.status != .finished && book.reading?.percent == 100
    }

    private func addFile(_ result: Result<URL, Error>) {
        isImporting = true
        Task {
            defer { isImporting = false }
            do {
                try await library.importEPUB(from: result.get(), into: bookID)
            } catch {
                errorMessage = error.localizedDescription
            }
        }
    }

    private func sectionHeader(
        _ title: String,
        action: String,
        perform: @escaping () -> Void
    ) -> some View {
        HStack {
            Text(title)
                .font(.headline)
            Spacer()
            Button(action, action: perform)
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .accessibilityLabel("\(action) \(title)")
        }
    }

    private func placeholder(_ text: String) -> some View {
        Text(text)
            .font(.subheadline)
            .foregroundStyle(.tertiary)
    }

    @discardableResult
    private func perform(_ change: () throws -> Void) -> Bool {
        do {
            try change()
            return true
        } catch {
            errorMessage = error.localizedDescription
            return false
        }
    }
}

/// With Bold Text on, the system's compact date picker first draws a shorter
/// date on the right and corrects itself only after the page has opened.
private struct FinishDateButton: View {
    /// Nil when the day is forgotten.
    let date: Date?
    let onChange: (Date?) -> Void

    @State private var pickerPresented = false
    /// Brought back when "No Date" is turned off again.
    @State private var clearedDate: Date?

    var body: some View {
        Button {
            pickerPresented = true
        } label: {
            Text(formattedDate)
                .padding(.horizontal, 12)
                .frame(height: 34)
                .background(LeileiUI.Color.softFill, in: .capsule)
                .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Finished on")
        .accessibilityValue(formattedDate)
        .popover(isPresented: $pickerPresented) {
            VStack(spacing: 12) {
                Toggle("No Date", isOn: Binding(
                    get: { date == nil },
                    set: { noDate in
                        if noDate { clearedDate = date }
                        onChange(noDate ? nil : clearedDate ?? .now)
                    }
                ))
                // Stays without a date too, or the popover would shrink and jump.
                DatePicker(
                    "Finished on",
                    selection: Binding(get: { date ?? clearedDate ?? .now }, set: { onChange($0) }),
                    in: ...Date.now,
                    displayedComponents: .date
                )
                .datePickerStyle(.graphical)
                .labelsHidden()
                .disabled(date == nil)
                .opacity(date == nil ? 0.3 : 1)
            }
            .frame(width: 320)
            .padding()
            .presentationCompactAdaptation(.popover)
        }
    }

    private var formattedDate: String {
        date?.formatted(date: .abbreviated, time: .omitted) ?? "No Date"
    }
}
