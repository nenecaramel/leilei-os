enum NativeLiveConversationLoadPresentation: Equatable {
    case content, quietLoading, empty, unavailable
    static func project(hasSnapshot: Bool, hasRows: Bool, ready: Bool, failed: Bool) -> Self {
        if hasRows { return .content }
        if ready { return .empty }
        if hasSnapshot { return .content }
        if failed { return .unavailable }
        return .quietLoading
    }
}
