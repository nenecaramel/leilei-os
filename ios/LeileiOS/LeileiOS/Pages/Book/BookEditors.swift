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
                        DatePicker(
                            "Finished on",
                            selection: Binding(
                                get: { draft.finishedAt ?? .now },
                                set: { draft.finishedAt = $0 }
                            ),
                            in: ...Date.now,
                            displayedComponents: .date
                        )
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
            BookSpineView(book: book, coverURL: coverURL)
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

struct BookHighlightSheet: View {
    @State private var draft: BookHighlight
    @State private var page: String
    private let onSave: (BookHighlight) throws -> Void

    init(highlight: BookHighlight?, onSave: @escaping (BookHighlight) throws -> Void) {
        let draft = highlight ?? BookHighlight(text: "")
        _draft = State(initialValue: draft)
        _page = State(initialValue: draft.page.map(String.init) ?? "")
        self.onSave = onSave
    }

    var body: some View {
        BookTextSheet(title: "Highlight", canSave: !text.isEmpty) {
            var saved = draft
            saved.text = text
            saved.page = Int(page).flatMap { $0 > 0 ? $0 : nil }
            try onSave(saved)
        } content: {
            Form {
                TextField("Text", text: $draft.text, axis: .vertical)
                    .lineLimit(5...)
                TextField("Page", text: $page)
                    .keyboardType(.numberPad)
            }
        }
        .interactiveDismissDisabled(!text.isEmpty)
    }

    private var text: String {
        draft.text.trimmingCharacters(in: .whitespacesAndNewlines)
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
