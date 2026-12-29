import Observation
import ReadiumNavigator
import ReadiumShared
import SwiftUI
import UIKit

struct BookChapter: Identifiable, Equatable {
    let id: Int
    let title: String
    let depth: Int
}

/// One open book: turns the reading engine's events into saved positions and
/// highlights, and the reader's controls into engine calls.
@Observable
final class BookReaderSession {
    enum State {
        case opening
        case ready(UIViewController)
        case failed(String)
    }

    enum Panel: Identifiable {
        case contents
        case highlight(BookHighlight)

        var id: String {
            switch self {
            case .contents: "contents"
            case .highlight(let highlight): highlight.id.uuidString
            }
        }
    }

    private enum Jump {
        /// A footnote or a highlight: reading stays where it was.
        case lookUp
        /// A chosen chapter: reading goes on there.
        case choice
        /// Back from either, or to the same place in a new layout.
        case back
    }

    let bookID: Book.ID
    var book: Book? { library.book(bookID) }

    private(set) var state: State = .opening
    private(set) var chapters: [BookChapter] = []
    private(set) var currentChapter: BookChapter.ID?
    private(set) var chapterTitle: String?
    /// Nil until the first page is up.
    private(set) var progress: Double?
    private(set) var detour: BookDetour?
    private var isDark = false
    var controlsVisible = true
    var settingsPresented = false {
        didSet {
            if settingsPresented, resizeAnchor == nil { resizeAnchor = navigator?.currentLocation }
        }
    }
    var panel: Panel?
    var errorMessage: String?
    var settings = BookReaderSettings.load() {
        didSet {
            guard settings != oldValue else { return }
            settings.save()
            navigator?.submitPreferences(preferences)
            if settings.fontScale != oldValue.fontScale || settings.scrolls != oldValue.scrolls {
                returnToAnchor()
            }
        }
    }

    @ObservationIgnored private let library = BookLibrary.shared
    @ObservationIgnored private let target: BookHighlight?
    @ObservationIgnored private var navigator: EPUBNavigatorViewController?
    @ObservationIgnored private var pageTurns: DirectionalNavigationAdapter?
    @ObservationIgnored private var chapterLinks: [ReadiumShared.Link] = []
    /// Index in the reading order for each chapter.
    @ObservationIgnored private var chapterOrder: [Int?] = []
    @ObservationIgnored private var readingOrder: [String] = []
    @ObservationIgnored private var hasLanded = false
    /// The place held while the text size changes. Each new layout starts at
    /// the top of its page, so going on from there would drift back.
    @ObservationIgnored private var resizeAnchor: Locator?
    @ObservationIgnored private var resizeTask: Task<Void, Never>?
    /// False while looking something up: the saved page must not move.
    @ObservationIgnored private var savesPosition = true
    @ObservationIgnored private var jump = Jump.lookUp

    private static let highlightGroup = "highlights"

    init(bookID: Book.ID, highlight: BookHighlight?) {
        self.bookID = bookID
        target = highlight
    }

    // MARK: - Opening

    func open(isDark: Bool) async {
        guard case .opening = state else { return }
        self.isDark = isDark
        guard let book = library.book(bookID), let url = library.epubURL(for: book) else {
            state = .failed("The book file is missing.")
            return
        }
        do {
            let publication = try await BookFile.open(url)
            let links = (try? await publication.tableOfContents().get()) ?? []
            readingOrder = publication.readingOrder.map { Self.resource($0.href) }
            addChapters(links, depth: 0)

            let saved = book.reading?.locator
            let sought = target?.anchor?.locator
            if sought != nil, let saved {
                leavePlace(saved, progress: book.reading?.progress ?? 0, keeps: true)
            }
            let navigator = try EPUBNavigatorViewController(
                publication: publication,
                initialLocation: (sought ?? saved).flatMap { try? Locator(jsonString: $0) },
                config: .init(
                    preferences: preferences,
                    editingActions: [
                        EditingAction(title: "Highlight", action: #selector(BookPageController.highlightSelection)),
                        EditingAction(title: "Note", action: #selector(BookPageController.noteSelection)),
                    ] + EditingAction.defaultActions
                )
            )
            navigator.delegate = self
            self.navigator = navigator
            observeTaps(navigator)
            observeHighlights(navigator)
            drawHighlights()
            state = .ready(BookPageController(navigator: navigator) { [weak self] addsNote in
                self?.markSelection(addsNote: addsNote)
            })
            saving { try library.update(bookID) { $0.startReading() } }
        } catch {
            state = .failed(error.localizedDescription)
        }
    }

    private func addChapters(_ links: [ReadiumShared.Link], depth: Int) {
        for link in links {
            let title = link.title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            if !title.isEmpty {
                chapters.append(BookChapter(id: chapters.count, title: title, depth: depth))
                chapterLinks.append(link)
                chapterOrder.append(readingOrder.firstIndex(of: Self.resource(link.href)))
            }
            addChapters(link.children, depth: depth + 1)
        }
    }

    /// The file part of a link, without the place inside it.
    private static func resource(_ href: String) -> String {
        String(href.prefix { $0 != "#" })
    }

    // MARK: - Appearance

    func setSystemDark(_ value: Bool) {
        guard value != isDark else { return }
        isDark = value
        if settings.theme == .auto { navigator?.submitPreferences(preferences) }
    }

    var pageColor: SwiftUI.Color { SwiftUI.Color(uiColor: theme.backgroundColor.uiColor) }

    private var theme: ReadiumNavigator.Theme {
        switch settings.theme {
        case .auto: isDark ? .dark : .light
        case .light: .light
        case .sepia: .sepia
        case .dark: .dark
        }
    }

    private var preferences: EPUBPreferences {
        EPUBPreferences(
            fontSize: settings.fontScale,
            scroll: settings.scrolls,
            theme: theme
        )
    }

    private func returnToAnchor() {
        guard let anchor = resizeAnchor else { return }
        resizeTask?.cancel()
        resizeTask = Task {
            // The page needs a moment to flow at the new size.
            try? await Task.sleep(for: .milliseconds(250))
            guard !Task.isCancelled else { return }
            jump = .back
            _ = await navigator?.go(to: anchor, options: NavigatorGoOptions())
            jump = .lookUp
        }
    }

    // MARK: - Moving around

    private func observeTaps(_ navigator: EPUBNavigatorViewController) {
        // Edges turn pages; anything the page did not use shows the controls.
        let pageTurns = DirectionalNavigationAdapter(animatedTransition: true)
        pageTurns.bind(to: navigator)
        self.pageTurns = pageTurns
        navigator.addObserver(.tap { [weak self] _ in
            self?.controlsVisible.toggle()
            return true
        })
    }

    func open(_ chapter: BookChapter) {
        panel = nil
        let link = chapterLinks[chapter.id]
        jump = .choice
        Task {
            _ = await navigator?.go(to: link, options: NavigatorGoOptions())
            jump = .lookUp
        }
    }

    func endDetour() {
        guard let detour, let locator = try? Locator(jsonString: detour.locator) else { return }
        self.detour = nil
        savesPosition = true
        jump = .back
        Task {
            _ = await navigator?.go(to: locator, options: NavigatorGoOptions())
            jump = .lookUp
        }
    }

    private func leavePlace(_ locator: String, progress: Double, keeps: Bool) {
        savesPosition = !keeps
        if detour == nil {
            detour = BookDetour(locator: locator, progress: progress)
        }
    }

    // MARK: - Highlights

    private func observeHighlights(_ navigator: EPUBNavigatorViewController) {
        navigator.observeDecorationInteractions(inGroup: Self.highlightGroup) { [weak self] event in
            MainActor.assumeIsolated {
                guard let self,
                      let highlight = self.library.book(self.bookID)?.highlights
                          .first(where: { $0.id.uuidString == event.decoration.id })
                else { return }
                self.panel = .highlight(highlight)
            }
        }
    }

    private func drawHighlights() {
        let decorations = (library.book(bookID)?.highlights ?? []).compactMap { highlight -> Decoration? in
            guard let anchor = highlight.anchor, let locator = try? Locator(jsonString: anchor.locator) else {
                return nil
            }
            return Decoration(
                id: highlight.id.uuidString,
                locator: locator,
                style: .highlight(tint: (highlight.color ?? .yellow).uiColor)
            )
        }
        navigator?.apply(decorations: decorations, in: Self.highlightGroup)
    }

    private func markSelection(addsNote: Bool) {
        guard let navigator, let selection = navigator.currentSelection,
              let text = selection.locator.text.highlight?.trimmingCharacters(in: .whitespacesAndNewlines),
              !text.isEmpty,
              let locator = try? selection.locator.jsonString()
        else { return }
        let highlight = BookHighlight(
            text: text,
            color: settings.highlightColor,
            anchor: BookAnchor(
                locator: locator,
                chapter: chapterTitle,
                progress: selection.locator.locations.totalProgression
                    ?? navigator.currentLocation?.locations.totalProgression
            )
        )
        navigator.clearSelection()
        guard saving({ try saveHighlight(highlight) }), addsNote else { return }
        panel = .highlight(highlight)
    }

    /// The color chosen last is used for the next highlight.
    func saveHighlight(_ highlight: BookHighlight, editedFrom original: BookHighlight? = nil) throws {
        try library.update(bookID) { $0.saveHighlight(highlight, editedFrom: original) }
        if let color = highlight.color { settings.highlightColor = color }
        drawHighlights()
    }

    func deleteHighlight(_ id: BookHighlight.ID) throws {
        try library.update(bookID) { book in
            book.highlights.removeAll { $0.id == id }
        }
        drawHighlights()
    }

    @discardableResult
    private func saving(_ change: () throws -> Void) -> Bool {
        do {
            try change()
            return true
        } catch {
            errorMessage = error.localizedDescription
            return false
        }
    }
}

extension BookReaderSession: EPUBNavigatorDelegate {
    func navigator(_ navigator: Navigator, locationDidChange locator: Locator) {
        // The reported position is the top of the page, which never gets to 1.
        let isEnd = (self.navigator?.viewport?.progression.upperBound ?? 0) > 0.9999
        let progress = isEnd ? 1 : (locator.locations.totalProgression ?? 0)
        self.progress = progress
        showChapter(at: locator)

        if hasLanded, !settingsPresented, panel == nil {
            controlsVisible = false
            resizeAnchor = nil
        }
        hasLanded = true

        if detour?.moved() == true {
            detour = nil
            savesPosition = true
        }
        guard savesPosition, let json = try? locator.jsonString() else { return }
        saving { try library.update(bookID) { $0.recordPosition(json, progress: progress) } }
    }

    func navigator(_ navigator: Navigator, didJumpTo locator: Locator) {
        // Also reached by links inside the book, such as footnotes.
        guard jump != .back,
              let reading = library.book(bookID)?.reading, let place = reading.locator
        else { return }
        leavePlace(place, progress: reading.progress, keeps: jump == .lookUp)
    }

    func navigator(_ navigator: Navigator, presentError error: NavigatorError) {
        errorMessage = "This book does not allow copying."
    }

    func navigatorContentInset(_ navigator: VisualNavigator) -> UIEdgeInsets? {
        // Fixed margins: the page must not move when the controls appear.
        let safeArea = navigator.view.window?.safeAreaInsets ?? .zero
        return UIEdgeInsets(top: safeArea.top + 12, left: 0, bottom: safeArea.bottom + 28, right: 0)
    }

    private func showChapter(at locator: Locator) {
        guard let order = readingOrder.firstIndex(of: Self.resource(locator.href.string)) else { return }
        let index = chapterOrder.firstIndex { $0 == order }
            ?? chapterOrder.lastIndex { $0.map { $0 < order } ?? false }
        currentChapter = index
        chapterTitle = index.map { chapters[$0].title }
    }
}

/// Holds the page view and answers the text selection menu.
private final class BookPageController: UIViewController {
    private let navigator: UIViewController
    private let onMark: (_ addsNote: Bool) -> Void

    init(navigator: UIViewController, onMark: @escaping (_ addsNote: Bool) -> Void) {
        self.navigator = navigator
        self.onMark = onMark
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func viewDidLoad() {
        super.viewDidLoad()
        addChild(navigator)
        navigator.view.frame = view.bounds
        navigator.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(navigator.view)
        navigator.didMove(toParent: self)
    }

    @objc func highlightSelection() { onMark(false) }
    @objc func noteSelection() { onMark(true) }
}
