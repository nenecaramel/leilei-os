import SwiftUI
import UIKit

/// The transcript's scroll view. It lays out its rows itself, because SwiftUI's
/// lazy stack only estimates the rows it has not shown, and any position in it
/// then needs correcting after the fact.
struct ChatTranscript<Source: Equatable, Row: Identifiable & Equatable, Surroundings: Equatable, Content: View>: UIViewRepresentable where Row.ID == String {
    /// What the rows are made from. They are made again only when it changes,
    /// not for every frame of the keyboard.
    let source: Source
    let rows: (Source) -> [Row]
    /// The row that loads older messages, if there is one.
    let loaderID: String
    /// Everything besides a row itself that changes how all of them look.
    let surroundings: Surroundings
    /// A change of conversation starts at its latest message.
    let conversationID: String?
    /// Every new value shows the latest message: at once, or gliding there.
    let latestRequest: ChatLatestRequest
    let spacing: CGFloat
    let verticalInset: CGFloat
    /// The bar above and the composer, with the keyboard, below.
    let insets: EdgeInsets
    let onLatestVisible: (Bool) -> Void
    let onRefresh: () async -> Void
    @ViewBuilder let content: (Row) -> Content

    func makeCoordinator() -> Coordinator { Coordinator() }
    func makeUIView(context: Context) -> ChatTranscriptView<Row, Surroundings> { ChatTranscriptView() }

    final class Coordinator {
        var source: Source?
        var surroundings: Surroundings?
        var conversationID: String?
    }

    func updateUIView(_ view: ChatTranscriptView<Row, Surroundings>, context: Context) {
        view.onLatestVisible = onLatestVisible
        view.onRefresh = onRefresh
        view.configuration = { [content, weak view] row in
            UIHostingConfiguration {
                content(row)
                    .id(row.id)
                    // Inside a configuration, labels are spaced as in a list.
                    .labelIconToTitleSpacing(8)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity)
                    .onGeometryChange(for: CGSize.self) { $0.size } action: { view?.rowChanged(row.id, size: $0) }
                    .frame(maxHeight: .infinity, alignment: .top)
            }
            .margins(.all, 0)
        }
        view.setLoader(loaderID)
        view.setLayout(spacing: spacing, verticalInset: verticalInset, top: insets.top, bottom: insets.bottom)
        let coordinator = context.coordinator
        if coordinator.conversationID != conversationID {
            coordinator.conversationID = conversationID
            view.showLatest()
        }
        if coordinator.source != source || coordinator.surroundings != surroundings {
            coordinator.source = source
            coordinator.surroundings = surroundings
            view.setRows(rows(source), surroundings: surroundings)
        }
        view.follow(latestRequest)
    }
}

struct ChatLatestRequest: Equatable {
    private(set) var number = 0
    private(set) var glides = false
    mutating func show(gliding: Bool) { number += 1; glides = gliding }
}

final class ChatTranscriptView<Row: Identifiable & Equatable, Surroundings: Equatable>: UIScrollView, UIScrollViewDelegate where Row.ID == String {
    private final class Host: UIView {
        let content: UIView & UIContentView
        var row: Row
        var surroundings: Surroundings

        init(_ row: Row, _ surroundings: Surroundings, _ configuration: any UIContentConfiguration) {
            self.row = row
            self.surroundings = surroundings
            content = configuration.makeContentView()
            super.init(frame: .zero)
            content.backgroundColor = .clear
            content.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            addSubview(content)
        }

        @available(*, unavailable) required init?(coder: NSCoder) { nil }

        /// A row passes under the bars; it does not make room for them.
        override var safeAreaInsets: UIEdgeInsets { .zero }

        func fittingHeight(for width: CGFloat) -> CGFloat {
            content.systemLayoutSizeFitting(
                CGSize(width: width, height: UIView.layoutFittingCompressedSize.height),
                withHorizontalFittingPriority: .required,
                verticalFittingPriority: .fittingSizeLevel
            ).height
        }
    }

    var configuration: (Row) -> any UIContentConfiguration = { _ in UIListContentConfiguration.cell() }
    var onLatestVisible: (Bool) -> Void = { _ in }
    var onRefresh: () async -> Void = {}

    private var geometry = ChatTranscriptGeometry()
    private var anchor = ChatTranscriptGeometry.Anchor.latest
    private var rows: [Row] = []
    private var surroundings: Surroundings?
    private var request = ChatLatestRequest()
    private var hosts: [String: Host] = [:]
    private var measuredWidth: CGFloat = 0
    private var pageInsets = UIEdgeInsets.zero
    /// Where this view last put the offset, and the layout it did so for.
    private var ownOffset: CGFloat = 0
    private var ownLayout: [CGFloat] = []
    private var currentLayout: [CGFloat] {
        [bounds.width, bounds.height, adjustedContentInset.top, adjustedContentInset.bottom, contentSize.height]
    }
    /// Still to go to the anchor: where the glide started and when.
    private var glide: (distance: CGFloat, start: CFTimeInterval, link: CADisplayLink)?
    private var isLatestVisible = true

    init() {
        super.init(frame: .zero)
        delegate = self
        backgroundColor = .clear
        alwaysBounceVertical = true
        contentInsetAdjustmentBehavior = .never
        automaticallyAdjustsScrollIndicatorInsets = false
        keyboardDismissMode = .interactive
        let refresh = UIRefreshControl()
        refresh.addAction(UIAction { [weak self, weak refresh] _ in
            Task { @MainActor in
                await self?.onRefresh()
                refresh?.endRefreshing()
                if let self, !self.isMoving { self.glide(to: self.anchor) }
            }
        }, for: .valueChanged)
        refreshControl = refresh
        registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) { (view: Self, _) in
            view.measuredWidth = 0
            view.setNeedsLayout()
        }
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    // MARK: - What the page hands over

    func setLoader(_ id: String) { geometry.loaderID = id }

    func setLayout(spacing: CGFloat, verticalInset: CGFloat, top: CGFloat, bottom: CGFloat) {
        if (geometry.spacing, geometry.leading) != (spacing, verticalInset) {
            geometry.spacing = spacing
            geometry.leading = verticalInset
            geometry.trailing = spacing + verticalInset + 1
            geometry.layOut()
            setNeedsLayout()
        }
        let insets = UIEdgeInsets(top: top, left: 0, bottom: bottom, right: 0)
        if pageInsets != insets {
            // Changed by the difference: a refresh in progress adds its own.
            UIView.performWithoutAnimation {
                contentInset.top += insets.top - pageInsets.top
                contentInset.bottom += insets.bottom - pageInsets.bottom
                verticalScrollIndicatorInsets = insets
            }
            pageInsets = insets
            setNeedsLayout()
        }
    }

    func showLatest() {
        stopMoving()
        anchor = .latest
        setNeedsLayout()
    }

    func setRows(_ new: [Row], surroundings newSurroundings: Surroundings) {
        surroundings = newSurroundings
        let ids = new.map(\.id)
        rows = new
        if geometry.ids != ids {
            if isMoving { keepingVisibleRow { anchor = geometry.setRows(ids, keeping: $0) } }
            else { anchor = geometry.setRows(ids, keeping: anchor) }
        }
        var measured: [String: CGFloat] = [:]
        for row in new {
            guard let host = hosts[row.id], host.surroundings != newSurroundings || host.row != row else { continue }
            host.row = row
            host.surroundings = newSurroundings
            host.content.configuration = configuration(row)
            if measuredWidth > 0 { measured[row.id] = toPixel(host.fittingHeight(for: measuredWidth)) }
        }
        apply(measured)
        setNeedsLayout()
    }

    func follow(_ new: ChatLatestRequest) {
        guard request != new else { return }
        request = new
        if new.glides { glide(to: .latest) } else { showLatest() }
    }

    /// A row that grew or shrank by itself: a section opened, a picture loaded.
    func rowChanged(_ id: String, size: CGSize) {
        // A row that is not placed, or not any more, has no width to go by.
        guard abs(size.width - measuredWidth) < 1,
              let index = geometry.index(of: id), geometry.isMeasured(id) else { return }
        let height = toPixel(size.height)
        guard abs(geometry.height(of: index) - height) > 0.5 else { return }
        apply([id: height])
        setNeedsLayout()
    }

    // MARK: - Layout

    private var position: CGFloat { contentOffset.y + adjustedContentInset.top }
    private var isMoving: Bool { isTracking || isDragging || isDecelerating }

    private func apply(_ heights: [String: CGFloat]) {
        guard !heights.isEmpty else { return }
        if isMoving { keepingVisibleRow { _ in geometry.setHeights(heights) } }
        else { geometry.setHeights(heights) }
    }

    /// For changes under a finger, or the momentum it left: it keeps its own
    /// way, and only what happens above the topmost visible row is taken out.
    private func keepingVisibleRow(_ change: (ChatTranscriptGeometry.Anchor) -> Void) {
        let visible = geometry.row(at: position)
        change(visible)
        if case let .row(id, distance) = visible, let index = geometry.index(of: id) {
            move(to: geometry.top(of: index) - distance)
        }
    }

    private func move(to position: CGFloat) {
        let y = position - adjustedContentInset.top
        if abs(contentOffset.y - y) > 0.1 { UIView.performWithoutAnimation { contentOffset.y = y } }
        ownOffset = contentOffset.y
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard bounds.width > 0, bounds.height > 0 else { return }
        // The system may be inside an animation of its own, such as the
        // keyboard's. Every pass is exact for its frame: animated as well, a
        // new row would fly in from the top of the conversation.
        UIView.performWithoutAnimation { layOutRows() }
    }

    private func layOutRows() {
        if measuredWidth != bounds.width {
            measuredWidth = bounds.width
            geometry.forgetHeights()
        }
        geometry.viewport = bounds.height - adjustedContentInset.top - adjustedContentInset.bottom
        // A finger, or its momentum, decides where the transcript rests next.
        // So do VoiceOver and a dragged scroll bar: in an unchanged layout, an
        // offset that did not come from here.
        let isMovedBySystem = glide == nil && currentLayout == ownLayout && abs(contentOffset.y - ownOffset) > 0.5
        if isMoving || isMovedBySystem { anchor = geometry.anchor(at: position, followingWithin: 0) }
        // Measuring a row can bring another one into view. It settles at once:
        // every pass measures at least one more row.
        while true {
            if !isMoving { rest() }
            let measured = measureRows()
            if measured.isEmpty { break }
            apply(measured)
        }
        if contentSize != CGSize(width: bounds.width, height: geometry.contentHeight) {
            contentSize = CGSize(width: bounds.width, height: geometry.contentHeight)
            if !isMoving { rest() }
        }
        if glide == nil { anchor = geometry.settled(anchor) }
        ownLayout = currentLayout
        placeRows()
        reportLatest()
    }

    private func toPixel(_ length: CGFloat) -> CGFloat {
        let scale = max(1, traitCollection.displayScale)
        return (length * scale).rounded(.up) / scale
    }

    private func rest() { move(to: geometry.position(of: anchor) - remainingGlide) }

    /// Rows in reach of the screen, a little beyond it on both sides.
    private func rowsNearby(_ margin: CGFloat) -> Range<Int> {
        let start = contentOffset.y, stop = start + bounds.height
        let more = bounds.height * margin + abs(glide?.distance ?? 0)
        return geometry.rows(from: start - more, to: stop + more)
    }

    private func measureRows() -> [String: CGFloat] {
        var measured: [String: CGFloat] = [:]
        for index in rowsNearby(0.25) {
            let id = geometry.ids[index]
            if hosts[id] == nil, let surroundings {
                let row = rows[index], host = Host(row, surroundings, configuration(row))
                hosts[id] = host
                addSubview(host)
            } else if geometry.isMeasured(id) {
                continue
            }
            measured[id] = hosts[id].map { toPixel($0.fittingHeight(for: measuredWidth)) }
        }
        return measured
    }

    private func placeRows() {
        let kept = rowsNearby(1)
        // A sheet or a gallery belongs to the row that opened it.
        let isCovered = window?.rootViewController?.presentedViewController != nil
        for (id, host) in hosts {
            guard let index = geometry.index(of: id), isCovered || kept.contains(index) else {
                host.removeFromSuperview()
                hosts[id] = nil
                continue
            }
            let frame = CGRect(x: 0, y: geometry.top(of: index), width: measuredWidth, height: geometry.height(of: index))
            if host.frame != frame {
                host.frame = frame
                host.layoutIfNeeded()
            }
            // Later rows over earlier ones, as in a stack: glass shows what is
            // under it. All below what the system adds, the blur under the bar.
            host.layer.zPosition = CGFloat(index - rows.count)
        }
    }

    private func reportLatest() {
        let visible = position >= geometry.end - ChatTranscriptGeometry.reach
        guard visible != isLatestVisible else { return }
        isLatestVisible = visible
        // Not while SwiftUI is updating this view.
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            onLatestVisible(isLatestVisible)
        }
    }

    // MARK: - Movement

    private static var glideDuration: CFTimeInterval { 0.35 }

    private var remainingGlide: CGFloat {
        guard let glide else { return 0 }
        let rest = 1 - min(1, max(0, (CACurrentMediaTime() - glide.start) / Self.glideDuration))
        return glide.distance * rest * rest * rest
    }

    private func stopMoving() {
        endGlide()
        if isMoving { setContentOffset(contentOffset, animated: false) }
    }

    private func endGlide() {
        glide?.link.invalidate()
        glide = nil
    }

    /// Only the distance to the anchor shrinks, so rows that are measured on
    /// the way cannot throw it off. It never covers more than a screen and a
    /// half: the rows in between were never shown.
    private func glide(to target: ChatTranscriptGeometry.Anchor) {
        let limit = bounds.height * 1.5
        let distance = geometry.position(of: target) - position
        stopMoving()
        anchor = target
        setNeedsLayout()
        guard abs(distance) > 1, window != nil else { return }
        let link = CADisplayLink(target: GlideStep { [weak self] in self?.glideStep() }, selector: #selector(GlideStep.run))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
        glide = (min(max(distance, -limit), limit), CACurrentMediaTime(), link)
        // The rows on the way are made first, and do not eat up the time.
        layoutIfNeeded()
        glide?.start = CACurrentMediaTime()
        link.add(to: .main, forMode: .common)
    }

    private func glideStep() {
        setNeedsLayout()
        guard let glide else { return }
        if isMoving || window == nil { return endGlide() }
        guard CACurrentMediaTime() - glide.start >= Self.glideDuration else { return }
        endGlide()
    }

    private func settle() {
        guard !isMoving else { return }
        anchor = geometry.anchor(at: position)
        if anchor == .latest { glide(to: .latest) }
    }

    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate: Bool) {
        // The flags still describe the drag that is ending.
        if !willDecelerate { DispatchQueue.main.async { [weak self] in self?.settle() } }
    }

    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) {
        DispatchQueue.main.async { [weak self] in self?.settle() }
    }

    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) { endGlide() }

    func scrollViewShouldScrollToTop(_ scrollView: UIScrollView) -> Bool {
        glide(to: geometry.row(at: 0))
        return false
    }
}

/// A display link keeps its target alive, so it gets this and not the view.
private final class GlideStep: NSObject {
    private let step: () -> Void
    init(_ step: @escaping () -> Void) { self.step = step }
    @objc func run() { step() }
}
