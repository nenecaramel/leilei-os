import SwiftUI

struct BookSpineView: View {
    let book: Book
    let coverURL: URL?

    var body: some View {
        let spine = BookSpine(book)
        let isArt = spine.pattern == .art && coverURL != nil
        let isBand = spine.pattern == .band
        // The foot holds the cover strip or the author's band.
        let footHeight = spine.height * (isArt ? 0.38 : isBand ? 0.3 : 0)
        let bodyHeight = spine.height - footHeight

        VStack(spacing: 0) {
            face(spine, height: bodyHeight, showsAuthor: !isArt && !isBand)
                .frame(width: spine.width, height: bodyHeight)
                .background(spine.palette.main.color)

            if isArt, let coverURL {
                // The left edge of a cover is what wraps around a real spine.
                Color.clear
                    .overlay(alignment: .leading) {
                        BookCoverImage(url: coverURL)
                            .frame(width: spine.height * 0.69, height: footHeight)
                    }
                    .frame(width: spine.width, height: footHeight)
                    .clipped()
            } else if isBand {
                VerticalBookText(
                    text: BookSpineText.author(book.author, height: footHeight - 14),
                    width: spine.width * 0.8,
                    height: footHeight - 14,
                    weight: .regular
                )
                .foregroundStyle(spine.bandInk.color)
                .frame(width: spine.width, height: footHeight)
                .background(spine.palette.accent.color)
            }
        }
        .overlay { SpineShading() }
        .clipShape(.rect(cornerRadius: 1.5))
        // Clipping hides the rest of the cover but leaves it tappable.
        .contentShape([.interaction, .accessibility], .rect)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(book.author.isEmpty ? book.title : "\(book.title), \(book.author)")
    }

    private func face(_ spine: BookSpine, height: Double, showsAuthor: Bool) -> some View {
        let hasRules = spine.pattern == .rules
        let inset = hasRules ? 18.0 : 10.0
        let room = height - inset * 2
        let authorHeight = showsAuthor && !book.author.isEmpty ? room * 0.3 : 0

        return VStack(spacing: 0) {
            VerticalBookText(
                text: book.title,
                width: spine.width,
                height: room - authorHeight - (authorHeight > 0 ? 8 : 0),
                weight: .semibold
            )
            Spacer(minLength: 0)
            if authorHeight > 0 {
                VerticalBookText(
                    text: BookSpineText.author(book.author, height: authorHeight),
                    width: spine.width * 0.7,
                    height: authorHeight,
                    weight: .regular
                )
                .opacity(0.85)
            }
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
