import PhotosUI
import SwiftUI
import UIKit

/// Adds a book, or edits the details of an existing one.
struct BookEditorSheet: View {
    @Environment(\.dismiss) private var dismiss

    private let original: Book?
    private let library = BookLibrary.shared

    @State private var draft: Book
    @State private var pages: String
    @State private var cover: BookCoverDraft?
    /// Temporary copy of a newly chosen cover, shown until the book is saved.
    @State private var previewURL: URL?
    @State private var photo: PhotosPickerItem?
    @State private var loadingPhoto = false
    @State private var errorMessage: String?

    init(book: Book?) {
        original = book
        let draft = book ?? Book(title: "")
        _draft = State(initialValue: draft)
        _pages = State(initialValue: draft.pageCount.map(String.init) ?? "")
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    preview
                        .frame(maxWidth: .infinity)
                        .listRowBackground(Color.clear)
                }

                Section {
                    TextField("Title", text: $draft.title)
                    TextField("Author", text: $draft.author)
                    TextField("Pages", text: $pages)
                        .keyboardType(.numberPad)
                }

                Section {
                    Picker(
                        "Status",
                        selection: Binding(
                            get: { draft.status },
                            set: { draft.setStatus($0) }
                        )
                    ) {
                        ForEach(BookStatus.allCases) { status in
                            Text(status.title).tag(status)
                        }
                    }
                    if draft.status == .finished {
                        Toggle("No Date", isOn: Binding(
                            get: { draft.finishedAt == nil },
                            set: { draft.finishedAt = $0 ? nil : original?.finishedAt ?? .now }
                        ))
                        if let finishedAt = draft.finishedAt {
                            DatePicker(
                                "Finished on",
                                selection: Binding(
                                    get: { finishedAt },
                                    set: { draft.finishedAt = $0 }
                                ),
                                in: ...Date.now,
                                displayedComponents: .date
                            )
                        }
                    }
                }

                Section {
                    PhotosPicker(selection: $photo, matching: .images) {
                        Label(hasCover ? "Change Cover" : "Choose Cover", systemImage: "photo")
                    }
                    .disabled(loadingPhoto)
                    if hasCover {
                        Button("Remove Cover", systemImage: "trash", role: .destructive) {
                            cover = nil
                            previewURL = nil
                            draft.coverFilename = nil
                            draft.palette = nil
                        }
                    }
                } footer: {
                    Text("The spine takes its colors from the cover.")
                }
            }
            .navigationTitle(original == nil ? "New Book" : "Edit Book")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save", action: save)
                        .disabled(title.isEmpty || loadingPhoto)
                }
            }
            .onChange(of: photo) { _, item in
                guard let item else { return }
                Task { await loadCover(item) }
            }
            .appFailureAlert(
                message: errorMessage ?? "The book could not be saved.",
                isPresented: Binding(
                    get: { errorMessage != nil },
                    set: { if !$0 { errorMessage = nil } }
                )
            )
        }
    }

    private var preview: some View {
        let book = edited
        let coverURL = previewURL ?? library.coverURL(for: book)
        return HStack(alignment: .bottom, spacing: 24) {
            BookSpineView(book: book)
            BookCoverView(book: book, coverURL: coverURL)
                .frame(width: 110)
        }
    }

    private var title: String {
        draft.title.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var hasCover: Bool { cover != nil || draft.coverFilename != nil }

    private var edited: Book {
        var book = draft
        book.title = title
        book.author = draft.author.trimmingCharacters(in: .whitespacesAndNewlines)
        book.pageCount = Int(pages).flatMap { $0 > 0 ? $0 : nil }
        if let cover, let previewURL {
            book.coverFilename = previewURL.lastPathComponent
            book.palette = cover.palette
        }
        return book
    }

    private func save() {
        do {
            var book = edited
            book.isSample = false
            try library.save(book, cover: cover)
            dismiss()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func loadCover(_ item: PhotosPickerItem) async {
        loadingPhoto = true
        defer {
            loadingPhoto = false
            photo = nil
        }
        do {
            guard let data = try await item.loadTransferable(type: Data.self) else {
                throw BookCoverError.invalidImage
            }
            let chosen = try await BookCoverProcessor.draft(from: data)
            let url = FileManager.default.temporaryDirectory
                .appendingPathComponent(UUID().uuidString + ".jpg")
            try chosen.jpeg.write(to: url)
            cover = chosen
            previewURL = url
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}

struct BookReviewSheet: View {
    @State private var draft: String
    private let original: String
    private let onSave: (String) throws -> Void

    init(text: String, onSave: @escaping (String) throws -> Void) {
        original = text
        _draft = State(initialValue: text)
        self.onSave = onSave
    }

    var body: some View {
        BookTextSheet(title: "Review", canSave: draft != original) {
            try onSave(draft.trimmingCharacters(in: .whitespacesAndNewlines))
        } content: {
            TextEditor(text: $draft)
                .lineSpacing(5)
                .padding(.horizontal, 15)
        }
        .interactiveDismissDisabled(draft != original)
    }
}

/// A highlight made in the reader keeps the book's own words; only its notes
/// and color change here.
struct BookHighlightSheet: View {
    @Environment(\.dismiss) private var dismiss

    @State private var draft: BookHighlight
    @State private var page: String
    @State private var deleteFailure: String?
    @State private var isCopied = false
    @FocusState private var focusedNote: BookNote.ID?
    private let book: Book?
    private let original: BookHighlight?
    private let onSave: (BookHighlight) throws -> Void
    private let onDelete: (() throws -> Void)?

    init(
        book: Book?,
        highlight: BookHighlight?,
        onSave: @escaping (BookHighlight) throws -> Void,
        onDelete: (() throws -> Void)? = nil
    ) {
        var draft = highlight ?? BookHighlight(text: "")
        self.book = book
        original = highlight
        // Ready to write in; left blank, it is not saved.
        if draft.notes.isEmpty { draft.notes = [BookNote(author: .leilei, text: "")] }
        _draft = State(initialValue: draft)
        _page = State(initialValue: draft.page.map(String.init) ?? "")
        self.onSave = onSave
        self.onDelete = onDelete
    }

    var body: some View {
        BookTextSheet(title: "Highlight", canSave: !edited.text.isEmpty) {
            try onSave(edited)
        } content: {
            Form {
                Section {
                    if draft.anchor == nil {
                        TextField("Text", text: $draft.text, axis: .vertical)
                            .lineLimit(5...)
                        TextField("Page", text: $page)
                            .keyboardType(.numberPad)
                    } else {
                        Text(draft.text)
                            .lineSpacing(5)
                            .textSelection(.enabled)
                    }
                    HStack {
                        BookHighlightColorPicker(color: $draft.color)
                        Spacer()
                        if let book, !edited.text.isEmpty {
                            copyButton(book)
                        }
                    }
                }
                ForEach($draft.notes) { $note in
                    Section {
                        BookNoteHeader(note: $note) {
                            draft.notes.removeAll { $0.id == note.id }
                        }
                        TextField("Note", text: $note.text, axis: .vertical)
                            .lineLimit(2...)
                            .focused($focusedNote, equals: note.id)
                    }
                }
                Section {
                    Button("Add Note", systemImage: "plus") {
                        let note = BookNote(author: .leilei, text: "")
                        draft.notes.append(note)
                        focusedNote = note.id
                    }
                }
                if let onDelete {
                    Section {
                        Button("Delete Highlight", role: .destructive) {
                            do {
                                try onDelete()
                                dismiss()
                            } catch {
                                deleteFailure = error.localizedDescription
                            }
                        }
                    }
                }
            }
        }
        .interactiveDismissDisabled(edited != (original ?? BookHighlight(id: draft.id, text: "", createdAt: draft.createdAt)))
        .appFailureAlert(
            message: deleteFailure ?? "The highlight could not be deleted.",
            isPresented: Binding(
                get: { deleteFailure != nil },
                set: { if !$0 { deleteFailure = nil } }
            )
        )
    }

    private func copyButton(_ book: Book) -> some View {
        Button {
            UIPasteboard.general.string = book.quote(edited)
            isCopied = true
        } label: {
            Image(systemName: isCopied ? "checkmark" : "square.on.square")
                .frame(width: 44, height: 44)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .foregroundStyle(.secondary)
        .padding(.trailing, -12)
        .accessibilityLabel(isCopied ? "Copied" : "Copy")
        .task(id: isCopied) {
            guard isCopied else { return }
            try? await Task.sleep(for: .seconds(1.5))
            isCopied = false
        }
    }

    private var edited: BookHighlight {
        var highlight = draft.tidied
        if draft.anchor == nil {
            highlight.text = draft.text.trimmingCharacters(in: .whitespacesAndNewlines)
            highlight.page = Int(page).flatMap { $0 > 0 ? $0 : nil }
        }
        return highlight
    }
}

/// Who wrote a note and when. Both can be set, for notes brought in by hand.
private struct BookNoteHeader: View {
    @Binding var note: BookNote
    let onDelete: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            Picker("Author", selection: $note.author) {
                ForEach(BookNoteAuthor.allCases) { Text($0.rawValue).tag($0) }
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .frame(width: 88)

            DatePicker("Date", selection: $note.createdAt, in: ...Date.now, displayedComponents: .date)
                .labelsHidden()

            Spacer(minLength: 0)

            Button(action: onDelete) {
                Image(systemName: "trash")
                    .font(.footnote)
                    .frame(width: 44, height: 44)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .foregroundStyle(.secondary)
            .padding(.trailing, -12)
            .accessibilityLabel("Delete Note")
        }
    }
}

private struct BookHighlightColorPicker: View {
    @Binding var color: BookHighlightColor?

    var body: some View {
        HStack(spacing: 4) {
            ForEach(BookHighlightColor.allCases) { choice in
                let isSelected = (color ?? .yellow) == choice
                Button { color = choice } label: {
                    Circle()
                        .fill(Color(uiColor: choice.uiColor))
                        .frame(width: 24, height: 24)
                        .padding(4)
                        .overlay {
                            Circle().strokeBorder(isSelected ? Color.primary : .clear, lineWidth: 1.5)
                        }
                        .frame(width: 44, height: 44)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(choice.rawValue.capitalized)
                .accessibilityAddTraits(isSelected ? .isSelected : [])
            }
        }
        .padding(.leading, -10)
    }
}

/// Shared Cancel and Save frame. A failed save keeps the sheet and its text.
private struct BookTextSheet<Content: View>: View {
    @Environment(\.dismiss) private var dismiss

    let title: String
    let canSave: Bool
    let onSave: () throws -> Void
    @ViewBuilder let content: Content

    @State private var errorMessage: String?

    var body: some View {
        NavigationStack {
            content
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") { dismiss() }
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Save") {
                            do {
                                try onSave()
                                dismiss()
                            } catch {
                                errorMessage = error.localizedDescription
                            }
                        }
                        .disabled(!canSave)
                    }
                }
                .appFailureAlert(
                    message: errorMessage ?? "The changes could not be saved.",
                    isPresented: Binding(
                        get: { errorMessage != nil },
                        set: { if !$0 { errorMessage = nil } }
                    )
                )
        }
    }
}

extension BookHighlightColor {
    var uiColor: UIColor {
        switch self {
        case .yellow: .systemYellow
        case .green: .systemGreen
        case .blue: .systemBlue
        case .pink: .systemPink
        }
    }
}
