import Foundation

/// Vertical typesetting for spines: CJK characters stand upright and stack,
/// Latin words lie on their side.
nonisolated enum BookSpineText {
    enum Token: Hashable {
        case upright(String)
        case sideways(String)
    }

    struct Fit: Equatable {
        let tokens: [Token]
        let fontSize: Double
    }

    static let uprightAdvance = 1.1
    static let sidewaysPadding = 0.35

    private static let comfortableSize = 7.5
    private static let largestSize = 15.0

    static func tokens(_ text: String) -> [Token] {
        var tokens: [Token] = []
        var run = ""

        func flush() {
            let word = run.trimmingCharacters(in: .whitespaces)
            run = ""
            guard !word.isEmpty else { return }
            // One or two digits read better upright, as on printed spines.
            let isShortNumber = word.count <= 2 && word.allSatisfy(\.isNumber)
            tokens.append(isShortNumber ? .upright(word) : .sideways(word))
        }

        for character in text {
            if standsUpright(character) {
                flush()
                if !character.isWhitespace {
                    tokens.append(.upright(verticalForms[character] ?? String(character)))
                }
            } else {
                run.append(character)
            }
        }
        flush()
        return tokens
    }

    /// Length along the spine, in multiples of the font size.
    static func length(_ tokens: [Token]) -> Double {
        tokens.reduce(0) { total, token in
            switch token {
            case .upright: total + uprightAdvance
            case .sideways(let word): total + advance(word) + sidewaysPadding
            }
        }
    }

    /// Chinese characters need more room to stay legible than letters do.
    private static func smallestSize(_ tokens: [Token]) -> Double {
        tokens.contains { if case .upright = $0 { true } else { false } } ? 6.5 : 5.8
    }

    /// Wide enough for the system font at spine sizes with bold text turned on.
    private static func advance(_ word: some StringProtocol) -> Double {
        word.reduce(0) { total, character in
            switch character {
            case "i", "j", "l", "I", " ", ".", ",", "'", "’", ":", ";", "!", "|": total + 0.34
            case "f", "r", "t", "-", "(", ")", "[", "]": total + 0.45
            case "m", "w", "M", "W", "@": total + 0.95
            case _ where character.isUppercase || character.isNumber: total + 0.74
            default: total + 0.66
            }
        }
    }

    static func fit(_ text: String, width: Double, height: Double) -> Fit {
        let preferred = min(max(width * 0.52, comfortableSize), largestSize)
        let full = tokens(text)

        func size(_ tokens: [Token]) -> Double {
            tokens.isEmpty ? preferred : min(preferred, height / length(tokens))
        }

        if size(full) >= preferred * 0.75 {
            return Fit(tokens: full, fontSize: size(full))
        }
        // A long subtitle would make the title itself unreadable.
        if let end = text.firstIndex(where: { "：:（(——".contains($0) }) {
            let short = tokens(String(text[..<end]))
            if !short.isEmpty, size(short) >= smallestSize(short) {
                return Fit(tokens: short, fontSize: size(short))
            }
        }
        let smallest = smallestSize(full)
        if size(full) >= smallest {
            return Fit(tokens: full, fontSize: size(full))
        }
        return Fit(tokens: truncated(full, length: height / smallest), fontSize: smallest)
    }

    /// The part of `height` that goes to the author. The title keeps most of
    /// it; both get smaller before either is cut.
    static func authorHeight(title: String, author: String, width: Double, height: Double) -> Double {
        guard !tokens(author).isEmpty else { return 0 }
        let least = height * 0.25
        let titleTokens = fit(title, width: width, height: height - least).tokens
        for name in shorterNames(author).map(tokens) {
            let size = min(comfortableSize, height / (length(titleTokens) + length(name)))
            if size >= max(smallestSize(titleTokens), smallestSize(name)) {
                return max(least, length(name) * size)
            }
        }
        return least
    }

    /// The longest form of the name that fits.
    static func author(_ name: String, height: Double) -> String {
        let names = shorterNames(name)
        // Dividing a height and multiplying it back can lose a hair.
        return names.first { name in
            let tokens = tokens(name)
            return length(tokens) * smallestSize(tokens) <= height + 0.001
        } ?? names[names.count - 1]
    }

    /// All authors, the first one, and the first one's surname.
    private static func shorterNames(_ name: String) -> [String] {
        let first = name.split { ",，、;；/&".contains($0) }.first.map(String.init) ?? name
        return [name, first.trimmingCharacters(in: .whitespaces), surname(of: first)]
    }

    private static func surname(of first: String) -> String {
        let parts = first.split { "·・•".contains($0) }
        if parts.count > 1, let surname = parts.last {
            return surname.trimmingCharacters(in: .whitespaces)
        }
        // Undotted CJK names already start with the surname.
        guard !first.contains(where: standsUpright),
              let surname = first.split(whereSeparator: \.isWhitespace).last
        else { return first.trimmingCharacters(in: .whitespaces) }
        return String(surname)
    }

    private static func truncated(_ tokens: [Token], length limit: Double) -> [Token] {
        let ellipsis = Token.upright("︙")
        var kept: [Token] = []
        for token in tokens {
            if length(kept + [token, ellipsis]) <= limit {
                kept.append(token)
                continue
            }
            if case .sideways(let word) = token {
                let room = limit - length(kept) - uprightAdvance - sidewaysPadding
                var part = word[...]
                while advance(part) > room { part.removeLast() }
                let shown = part.trimmingCharacters(in: .whitespaces)
                if !shown.isEmpty { kept.append(.sideways(shown)) }
            }
            break
        }
        return kept + [ellipsis]
    }

    private static func standsUpright(_ character: Character) -> Bool {
        guard let scalar = character.unicodeScalars.first else { return false }
        switch scalar.value {
        case 0x1100...0x11FF, 0x2E80...0x9FFF, 0xAC00...0xD7AF, 0xF900...0xFAFF,
             0xFE30...0xFE4F, 0xFF00...0xFFEF, 0x1F000...0x3FFFF:
            return true
        default:
            return verticalForms[character] != nil
        }
    }

    private static let verticalForms: [Character: String] = [
        "《": "︽", "》": "︾", "〈": "︿", "〉": "﹀", "（": "︵", "）": "︶",
        "「": "﹁", "」": "﹂", "『": "﹃", "』": "﹄", "【": "︻", "】": "︼",
        "—": "︱", "ー": "︱", "…": "︙", "·": "·",
    ]
}
