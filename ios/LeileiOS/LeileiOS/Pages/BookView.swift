import SwiftUI
import UIKit

extension BookLibrary {
    static let shared = BookLibrary(
        directory: URL.applicationSupportDirectory.appending(path: "Books", directoryHint: .isDirectory)
    )
}

struct BookView: View {
    @AppStorage("book.showsCovers") private var showsCovers = false

    @State private var filter: BookStatus?
    @State private var addPresented = false
    @State private var shelfWidth: CGFloat = 0
    @State private var errorMessage: String?

    private let library = BookLibrary.shared

    var body: some View {
        content
            .toolbar {
                ToolbarItem(placement: .principal) {
                    DiaryNavigationTitle(
                        title: "Book",
                        count: library.books.isEmpty ? nil : library.books.count
                    )
                }
                ToolbarItemGroup(placement: .topBarTrailing) {
                    Button {
                        showsCovers.toggle()
                    } label: {
                        Image(systemName: showsCovers ? "books.vertical" : "square.grid.2x2")
                    }
                    .accessibilityLabel(showsCovers ? "Show Spines" : "Show Covers")
                    .disabled(library.books.isEmpty)

                    Button {
                        addPresented = true
                    } label: {
                        Image(systemName: "plus")
                    }
                    .accessibilityLabel("New Book")
                    .disabled(library.state != .ready)
                }
            }
            .task { library.load() }
            .navigationDestination(for: Book.ID.self) { id in
                BookDetailView(bookID: id)
            }
            .sheet(isPresented: $addPresented) {
                BookEditorSheet(book: nil)
            }
            .appFailureAlert(
                message: errorMessage ?? "The bookshelf could not be saved.",
                isPresented: Binding(
                    get: { errorMessage != nil },
                    set: { if !$0 { errorMessage = nil } }
                )
            )
    }

    @ViewBuilder
    private var content: some View {
        switch library.state {
        case .idle:
            Color.clear
        case .failed:
            AppStateSurface(title: "Unavailable", actionTitle: "Retry") {
                library.load()
            }
        case .ready:
            if library.books.isEmpty {
                AppStateSurface(title: "No books yet", actionTitle: "Try Sample Books") {
                    perform { try library.addSamples() }
                }
            } else {
                shelves
            }
        }
    }

    private var shelves: some View {
        let sections = BookShelf.sections(library.books, filter: filter)

        return ScrollView {
            LazyVStack(alignment: .leading, spacing: 28) {
                filters

                if sections.isEmpty {
                    Text("Nothing here")
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity)
                        .padding(.top, 120)
                }

                ForEach(sections) { section in
                    VStack(alignment: .leading, spacing: 14) {
                        HStack(alignment: .firstTextBaseline, spacing: 5) {
                            Text(section.title)
                                .font(.headline)
                            Text("\(section.books.count)")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        .accessibilityElement(children: .combine)
                        .accessibilityAddTraits(.isHeader)

                        if showsCovers {
                            covers(section.books)
                        } else {
                            spines(section.books)
                        }
                    }
                }

                if library.hasSamples {
                    Button("Remove Sample Books") {
                        perform { try library.removeSamples() }
                    }
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity)
                }
            }
            .onGeometryChange(for: CGFloat.self) { proxy in
                proxy.size.width
            } action: { width in
                shelfWidth = width
            }
            .padding(.horizontal, LeileiUI.Gutter.page)
            .padding(.top, 8)
            .padding(.bottom, 40)
        }
        .dissolvesAboveBottomBar(fade: 24)
    }

    private var filters: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                filterChip("All", count: library.books.count, status: nil)
                ForEach(BookStatus.allCases) { status in
                    filterChip(
                        status.title,
                        count: library.books.count { $0.status == status },
                        status: status
                    )
                }
            }
        }
        .scrollIndicators(.hidden)
        .scrollClipDisabled()
    }

    private func filterChip(_ title: String, count: Int, status: BookStatus?) -> some View {
        let isSelected = filter == status

        return Button {
            withAnimation(LeileiUI.Motion.layout) { filter = status }
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                Text(title)
                    .font(.system(size: 14, weight: .medium))
                Text("\(count)")
                    .font(.system(size: 11))
                    .opacity(0.6)
            }
            .foregroundStyle(isSelected ? Color(uiColor: .systemBackground) : .primary)
            .padding(.horizontal, 14)
            .frame(height: 34)
            .background(isSelected ? Color.primary : LeileiUI.Color.softFill, in: .capsule)
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }

    private func spines(_ books: [Book]) -> some View {
        let spacing = 1.5
        // Nothing is placed before the first layout pass reports a width.
        let rows = shelfWidth > 0
            ? BookShelf.rows(
                widths: books.map { BookSpine($0).width },
                available: shelfWidth - 12,
                spacing: spacing
            )
            : []

        return VStack(spacing: 22) {
            ForEach(rows, id: \.lowerBound) { row in
                VStack(spacing: 0) {
                    HStack(alignment: .bottom, spacing: spacing) {
                        ForEach(books[row]) { book in
                            NavigationLink(value: book.id) {
                                BookSpineView(book: book, coverURL: library.coverURL(for: book))
                            }
                            .buttonStyle(PulledBookButtonStyle())
                        }
                    }
                    .padding(.horizontal, 6)
                    .frame(maxWidth: .infinity, alignment: .leading)

                    ShelfBoard()
                }
            }
        }
    }

    private func covers(_ books: [Book]) -> some View {
        LazyVGrid(
            columns: [GridItem(.adaptive(minimum: 96), spacing: 16)],
            alignment: .leading,
            spacing: 20
        ) {
            ForEach(books) { book in
                NavigationLink(value: book.id) {
                    BookCoverView(book: book, coverURL: library.coverURL(for: book))
                }
                .buttonStyle(PulledBookButtonStyle())
                .accessibilityLabel(book.title)
            }
        }
    }

    private func perform(_ change: () throws -> Void) {
        do {
            try change()
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}

private struct ShelfBoard: View {
    var body: some View {
        RoundedRectangle(cornerRadius: 1)
            .fill(Color(uiColor: .systemGray5))
            .frame(height: 5)
            .shadow(color: .black.opacity(0.12), radius: 3, y: 3)
    }
}

/// Lifts the book slightly while it is pressed.
private struct PulledBookButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .offset(y: configuration.isPressed ? -8 : 0)
            .animation(LeileiUI.Motion.layout, value: configuration.isPressed)
    }
}
