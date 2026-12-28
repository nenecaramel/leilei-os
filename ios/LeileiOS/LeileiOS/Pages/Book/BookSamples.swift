import Foundation

/// Optional books for trying out the shelf. They keep fixed IDs, so adding
/// them twice is harmless and their spines always look the same.
nonisolated enum BookSamples {
    static func books(now: Date = .now) -> [Book] {
        entries.enumerated().map { index, entry in
            let finishedAt = entry.status == .finished
                ? Calendar.current.date(byAdding: .month, value: -index * 2, to: now)
                : nil
            return Book(
                id: identifier(index),
                title: entry.title,
                author: entry.author,
                pageCount: entry.pages,
                status: entry.status,
                finishedAt: finishedAt,
                addedAt: now.addingTimeInterval(Double(-index) * 86_400),
                isSample: true
            )
        }
    }

    // Spread the bytes that BookSpine reads, so neighbors look different.
    private static func identifier(_ index: Int) -> UUID {
        let height = UInt8(truncatingIfNeeded: index * 97 + 40)
        let palette = UInt8(truncatingIfNeeded: index * 5 + 1)
        let pattern = UInt8(truncatingIfNeeded: index * 2 + index / 3)
        return UUID(uuid: (height, palette, pattern, UInt8(index), 0, 0, 0x40, 0, 0x80, 0, 0, 0, 0, 0, 0, 0xB0))
    }

    private static let entries: [(title: String, author: String, pages: Int, status: BookStatus)] = [
        ("活着", "余华", 191, .finished),
        ("百年孤独", "加西亚·马尔克斯", 360, .finished),
        ("The Trial", "Franz Kafka", 255, .finished),
        ("人类简史：从动物到上帝", "尤瓦尔·赫拉利", 440, .finished),
        ("挪威的森林", "村上春树", 380, .finished),
        ("局外人", "加缪", 130, .finished),
        ("围城", "钱锺书", 359, .finished),
        ("1984", "George Orwell", 328, .finished),
        ("霍乱时期的爱情", "加西亚·马尔克斯", 401, .finished),
        ("小王子", "圣埃克苏佩里", 97, .finished),
        ("三体 2", "刘慈欣", 470, .reading),
        ("我的天才女友", "埃莱娜·费兰特", 335, .reading),
        ("看不见的城市", "卡尔维诺", 168, .reading),
        ("人的境况", "汉娜·阿伦特", 380, .want),
        ("红楼梦", "曹雪芹", 1600, .want),
        ("To the Lighthouse", "Virginia Woolf", 209, .want),
        ("悉达多", "黑塞", 150, .want),
        ("卡拉马佐夫兄弟", "陀思妥耶夫斯基", 940, .want),
    ]
}
