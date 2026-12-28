import SwiftUI

struct BookSpineView: View {
    let book: Book

    var body: some View {
        let spine = BookSpine(book)

        VStack(spacing: 0) {
            if spine.pattern == .band {
                banded(spine)
            } else {
                plain(spine)
            }
        }
        .frame(width: spine.width, height: spine.height)
        .background(spine.palette.main.color)
        .overlay { SpineShading() }
        .clipShape(.rect(cornerRadius: 1.5))
        .background(alignment: .top) { flags(spine) }
        .contentShape([.interaction, .accessibility], .rect)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(book.author.isEmpty ? book.title : "\(book.title), \(book.author)")
    }

    /// The author stands on a band in the second color.
    @ViewBuilder
    private func banded(_ spine: BookSpine) -> some View {
        let insets = (top: 9.0, middle: 5.0, foot: 7.0)
        let room = spine.height - insets.top - insets.middle - insets.foot * 2
        let authorHeight = authorHeight(spine, room: room)
        let footHeight = max(authorHeight, room * 0.25) + insets.foot * 2

        title(spine, height: room - max(authorHeight, room * 0.25))
            .padding(.top, insets.top)
            .frame(width: spine.width, height: spine.height - footHeight, alignment: .top)
            .foregroundStyle(spine.ink.color)
        author(spine, height: authorHeight)
            .frame(width: spine.width, height: footHeight)
            .foregroundStyle(spine.bandInk.color)
            .background(spine.palette.accent.color)
    }

    private func plain(_ spine: BookSpine) -> some View {
        let hasRules = spine.pattern == .rules
        let inset = hasRules ? 18.0 : 10.0
        let room = spine.height - inset * 2 - 8
        let authorHeight = authorHeight(spine, room: room)

        return VStack(spacing: 0) {
            title(spine, height: room - authorHeight)
            Spacer(minLength: 0)
            author(spine, height: authorHeight)
                .opacity(0.85)
        }
        .padding(.vertical, inset)
        .foregroundStyle(spine.ink.color)
        .overlay {
            if hasRules {
                VStack {
                    rule(spine)
                    Spacer()
                    rule(spine)
                }
                .padding(.vertical, 8)
            }
        }
    }

    private func authorHeight(_ spine: BookSpine, room: Double) -> Double {
        BookSpineText.authorHeight(title: book.title, author: book.author, width: spine.width, height: room)
    }

    private func title(_ spine: BookSpine, height: Double) -> some View {
        VerticalBookText(text: book.title, width: spine.width, height: height, weight: .semibold)
    }

    private func author(_ spine: BookSpine, height: Double) -> some View {
        VerticalBookText(
            text: BookSpineText.author(book.author, height: height),
            width: spine.width * 0.75,
            height: height,
            weight: .regular
        )
    }

    private func flags(_ spine: BookSpine) -> some View {
        HStack(spacing: BookSpine.flagGap) {
            ForEach(Array(BookSpine.flags(for: book, width: spine.width).enumerated()), id: \.offset) { _, color in
                Rectangle()
                    .fill(Color(uiColor: color.uiColor))
                    .frame(width: BookSpine.flagWidth, height: 10)
            }
        }
        // The rest is behind the spine, between the pages.
        .offset(y: -5)
    }

    private func rule(_ spine: BookSpine) -> some View {
        VStack(spacing: 2) {
            Rectangle().frame(height: 1.5)
            Rectangle().frame(height: 0.5)
        }
        .foregroundStyle(spine.palette.accent.color)
    }
}

/// Rounds the spine: light along the left edge, shade toward the right.
private struct SpineShading: View {
    var body: some View {
        LinearGradient(
            stops: [
                .init(color: .black.opacity(0.16), location: 0),
                .init(color: .white.opacity(0.18), location: 0.14),
                .init(color: .clear, location: 0.4),
                .init(color: .black.opacity(0.18), location: 1),
            ],
            startPoint: .leading,
            endPoint: .trailing
        )
        .allowsHitTesting(false)
    }
}

private struct VerticalBookText: View {
    let text: String
    let width: Double
    let height: Double
    let weight: Font.Weight

    var body: some View {
        let fit = BookSpineText.fit(text, width: width, height: height)
        VStack(spacing: 0) {
            ForEach(Array(fit.tokens.enumerated()), id: \.offset) { _, token in
                switch token {
                case .upright(let character):
                    Text(character)
                        .frame(height: fit.fontSize * BookSpineText.uprightAdvance)
                case .sideways(let word):
                    SidewaysLayout {
                        Text(word)
                            .rotationEffect(.degrees(90))
                    }
                    .padding(.vertical, fit.fontSize * BookSpineText.sidewaysPadding / 2)
                }
            }
        }
        .font(.system(size: fit.fontSize, weight: weight))
        .lineLimit(1)
        .fixedSize()
        .frame(height: max(height, 0), alignment: .top)
    }
}

/// Gives a view rotated by 90° the space it covers after the rotation.
private struct SidewaysLayout: Layout {
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let size = subviews.first?.sizeThatFits(.unspecified) ?? .zero
        return CGSize(width: size.height, height: size.width)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(
            at: CGPoint(x: bounds.midX, y: bounds.midY),
            anchor: .center,
            proposal: .unspecified
        )
    }
}
