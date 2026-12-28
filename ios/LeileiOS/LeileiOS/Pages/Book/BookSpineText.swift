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
    static let sidewaysAdvance = 0.6
    static let sidewaysPadding = 0.35

    private static let smallestSize = 7.5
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
            case .sideways(let word): total + Double(word.count) * sidewaysAdvance + sidewaysPadding
            }
        }
    }

    static func fit(_ text: String, width: Double, height: Double) -> Fit {
        let preferred = min(max(width * 0.52, smallestSize), largestSize)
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
            if !short.isEmpty, size(short) >= smallestSize {
                return Fit(tokens: short, fontSize: size(short))
            }
        }
        if size(full) >= smallestSize {
            return Fit(tokens: full, fontSize: size(full))
        }
        return Fit(tokens: truncated(full, length: height / smallestSize), fontSize: smallestSize)
    }

    /// The full name when it fits, otherwise the first author's surname.
    static func author(_ name: String, height: Double) -> String {
        guard length(tokens(name)) * smallestSize > height else { return name }
        let first = name.split { ",，、;；/&".contains($0) }.first.map(String.init) ?? name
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
                let count = Int(room / sidewaysAdvance)
                if count > 0 {
                    let part = word.prefix(count).trimmingCharacters(in: .whitespaces)
                    if !part.isEmpty { kept.append(.sideways(part)) }
                }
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
