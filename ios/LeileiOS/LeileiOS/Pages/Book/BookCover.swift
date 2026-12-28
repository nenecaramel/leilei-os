import ImageIO
import SwiftUI
import UIKit

nonisolated enum BookCoverError: LocalizedError {
    case invalidImage

    var errorDescription: String? { "The selected photo could not be opened." }
}

nonisolated enum BookCoverProcessor {
    private static let storedPixels = 900
    private static let sampleSide = 32

    /// Shrinks the photo for storage and reads the spine colors from it.
    static func draft(from data: Data) async throws -> BookCoverDraft {
        try await Task.detached(priority: .userInitiated) {
            guard let source = CGImageSourceCreateWithData(data as CFData, nil),
                  let photo = thumbnail(source, maxPixels: storedPixels),
                  let cover = render(photo, width: photo.width, height: photo.height)?.makeImage(),
                  let jpeg = UIImage(cgImage: cover).jpegData(compressionQuality: 0.85),
                  let sample = render(cover, width: sampleSide, height: sampleSide),
                  let palette = BookPalette(rgba: pixels(sample))
            else {
                throw BookCoverError.invalidImage
            }
            return BookCoverDraft(jpeg: jpeg, palette: palette)
        }.value
    }

    static func image(at url: URL, maxPixels: Int) async -> UIImage? {
        await Task.detached(priority: .userInitiated) {
            guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
            return thumbnail(source, maxPixels: maxPixels).map { UIImage(cgImage: $0) }
        }.value
    }

    private static func thumbnail(_ source: CGImageSource, maxPixels: Int) -> CGImage? {
        CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixels,
        ] as CFDictionary)
    }

    private static func pixels(_ context: CGContext) -> [UInt8] {
        // The context owns the memory being copied.
        withExtendedLifetime(context) {
            guard let data = context.data else { return [] }
            return Array(
                UnsafeRawBufferPointer(start: data, count: context.bytesPerRow * context.height)
            )
        }
    }

    /// Draws on white, so a transparent image does not turn black as a JPEG.
    private static func render(_ image: CGImage, width: Int, height: Int) -> CGContext? {
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(
                  data: nil,
                  width: width,
                  height: height,
                  bitsPerComponent: 8,
                  bytesPerRow: width * 4,
                  space: space,
                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
              )
        else { return nil }
        let bounds = CGRect(x: 0, y: 0, width: width, height: height)
        context.setFillColor(red: 1, green: 1, blue: 1, alpha: 1)
        context.fill(bounds)
        context.interpolationQuality = .high
        context.draw(image, in: bounds)
        return context
    }
}

extension BookColor {
    var color: Color { Color(.sRGB, red: red, green: green, blue: blue) }
}

/// Loads a stored cover off the main thread and keeps recent ones in memory.
/// Cover files are never rewritten in place, so the URL identifies the image.
struct BookCoverImage: View {
    private static let cache: NSCache<NSURL, UIImage> = {
        let cache = NSCache<NSURL, UIImage>()
        cache.countLimit = 150
        return cache
    }()

    let url: URL

    @State private var loaded: UIImage?

    var body: some View {
        let image = Self.cache.object(forKey: url as NSURL) ?? loaded
        ZStack {
            if let image {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFill()
            }
        }
        .task(id: url) {
            guard Self.cache.object(forKey: url as NSURL) == nil else { return }
            guard let image = await BookCoverProcessor.image(at: url, maxPixels: 600),
                  !Task.isCancelled
            else { return }
            Self.cache.setObject(image, forKey: url as NSURL)
            loaded = image
        }
    }
}

/// The front of a book: its real cover, or one drawn from the spine palette.
struct BookCoverView: View {
    let book: Book
    let coverURL: URL?

    var body: some View {
        let spine = BookSpine(book)
        Color.clear
            .aspectRatio(0.69, contentMode: .fit)
            .overlay {
                if let coverURL {
                    BookCoverImage(url: coverURL)
                } else {
                    generated(spine)
                }
            }
            .background(spine.palette.main.color)
            .clipShape(.rect(cornerRadius: 4))
            // Clipping hides the rest of the cover but leaves it tappable.
            .contentShape([.interaction, .accessibility], .rect)
            .overlay {
                RoundedRectangle(cornerRadius: 4)
                    .strokeBorder(.primary.opacity(0.08), lineWidth: 0.5)
            }
            .shadow(color: .black.opacity(0.14), radius: 5, y: 3)
            .accessibilityHidden(true)
    }

    private func generated(_ spine: BookSpine) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(book.title)
                .font(.system(size: 15, weight: .semibold, design: .serif))
                .lineLimit(5)
                .minimumScaleFactor(0.7)
            Text(book.author)
                .font(.system(size: 10))
                .opacity(0.8)
                .lineLimit(2)
            Spacer(minLength: 0)
            Rectangle()
                .fill(spine.palette.accent.color)
                .frame(width: 26, height: 3)
        }
        .foregroundStyle(spine.ink.color)
        .padding(11)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}
