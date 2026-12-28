import Foundation
import Observation

public nonisolated enum ServerLogLevel: String, CaseIterable, Identifiable, Sendable {
    case trace, debug, info, warn, error, fatal

    public var id: String { rawValue }
    public var title: String { rawValue.uppercased() }
}

public nonisolated struct ServerLogQuery: Sendable {
    public var limit = 50
    public var before: String?
    public var after: String?
    public var search = ""
    public var levels: Set<ServerLogLevel> = []

    public init(limit: Int = 50, before: String? = nil, after: String? = nil, search: String = "",
                levels: Set<ServerLogLevel> = []) {
        self.limit = limit
        self.before = before
        self.after = after
        self.search = search
        self.levels = levels
    }
}

public nonisolated struct ServerLogEntry: Decodable, Identifiable, Equatable, Sendable {
    public let id: String
    public let timestamp: Date
    public let level: String
    public let message: String
}

public nonisolated struct ServerLogPage: Decodable, Sendable {
    public let entries: [ServerLogEntry]
    public let next: String?
    public let follow: String
    public let hasMore: Bool
    public let reset: Bool
}

public nonisolated struct ServerLogRotation: Decodable, Equatable, Sendable {
    public let maxSizeMB: Int
    public let maxFiles: Int
    public let minimumSizeMB: Int
    public let maximumSizeMB: Int
    public let minimumFiles: Int
    public let maximumFiles: Int

    public func accepts(size: String, files: String) -> Bool {
        guard let size = Int(size.trimmingCharacters(in: .whitespaces)),
              let files = Int(files.trimmingCharacters(in: .whitespaces)) else {
            return false
        }
        return (minimumSizeMB...maximumSizeMB).contains(size) && (minimumFiles...maximumFiles).contains(files)
    }
}

public nonisolated enum ServerLogError: LocalizedError {
    case adminRequired

    public var errorDescription: String? {
        "Only an administrator can view or manage server logs."
    }
}

extension StatusStore {
    private func serverLogRequest<Result>(_ request: (StatusClient, String) async throws -> Result) async throws -> Result {
        guard auth.isAdmin else {
            throw ServerLogError.adminRequired
        }
        do {
            return try await auth.authorized(.configureServer, request)
        } catch AuthError.forbidden, AuthError.expired, AuthError.signedOut {
            throw ServerLogError.adminRequired
        }
    }

    public func serverLogs(_ query: ServerLogQuery = ServerLogQuery()) async throws -> ServerLogPage {
        try await serverLogRequest { client, token in
            try await client.fetchServerLogs(query, token: token)
        }
    }

    public func serverLogRotation() async throws -> ServerLogRotation {
        try await serverLogRequest { client, token in
            try await client.fetchServerLogRotation(token: token)
        }
    }

    public func updateServerLogRotation(maxSizeMB: Int, maxFiles: Int) async throws -> ServerLogRotation {
        try await serverLogRequest { client, token in
            try await client.updateServerLogRotation(maxSizeMB: maxSizeMB, maxFiles: maxFiles, token: token)
        }
    }

    var serverLogIdentity: String {
        "\(serverAddress)\n\(auth.isAdmin)\n\(auth.credentials?.token ?? "")"
    }
}

/// The Server Logs screen: batches of entries, newest first, with search, levels, following and rotation.
@Observable
public final class ServerLogsModel {
    public static let pageSize = 50
    public static let maximumDisplayed = 500

    public private(set) var entries: [ServerLogEntry] = []
    public private(set) var next: String?
    public private(set) var followCursor: String?
    public private(set) var search = ""
    public private(set) var levels: Set<ServerLogLevel> = []
    public var colored = false
    public private(set) var following = false
    public private(set) var loading = false
    public private(set) var errorMessage: String?
    public private(set) var denied = false

    public private(set) var rotation: ServerLogRotation?
    public var sizeDraft = ""
    public var filesDraft = ""
    public private(set) var savingRotation = false
    public private(set) var rotationError: String?
    public private(set) var rotationSaved = false

    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var rotationGeneration = 0
    @ObservationIgnored private var identity: String?
    @ObservationIgnored private var followingRequest = false
    @ObservationIgnored private var loadedOlder = false
    @ObservationIgnored private let sleep: StatusStore.Sleep

    public init(sleep: @escaping StatusStore.Sleep = StatusStore.clockSleep) {
        self.sleep = sleep
    }

    public func canView(store: StatusStore) -> Bool {
        store.auth.isAdmin && !denied
    }

    public var rotationValid: Bool {
        rotation?.accepts(size: sizeDraft, files: filesDraft) ?? false
    }

    public var reducesRetention: Bool {
        guard let rotation, let files = Int(filesDraft.trimmingCharacters(in: .whitespaces)) else {
            return false
        }
        return files < rotation.maxFiles
    }

    /// Starts over for the current account and server.
    public func open(store: StatusStore) async {
        clear()
        denied = false
        following = false
        identity = store.serverLogIdentity
        guard canView(store: store) else {
            return
        }
        async let logs: Void = reload(store: store)
        async let settings: Void = loadRotation(store: store)
        _ = await (logs, settings)
    }

    /// Drops everything shown and ignores answers still on their way.
    public func clear() {
        generation += 1
        rotationGeneration += 1
        entries = []
        next = nil
        followCursor = nil
        loading = false
        followingRequest = false
        errorMessage = nil
        rotation = nil
        sizeDraft = ""
        filesDraft = ""
        savingRotation = false
        rotationError = nil
        rotationSaved = false
    }

    public func close() {
        following = false
        clear()
    }

    private func synchronize(_ store: StatusStore) {
        let current = store.serverLogIdentity
        if let identity, identity != current {
            clear()
            following = false
            denied = false
        }
        identity = current
    }

    private func current(_ started: Int, _ store: StatusStore) -> Bool {
        started == generation && canView(store: store) && identity == store.serverLogIdentity
    }

    private func query(before: String? = nil, after: String? = nil) -> ServerLogQuery {
        ServerLogQuery(limit: Self.pageSize, before: before, after: after, search: search, levels: levels)
    }

    private func fail(_ error: Error, rotation failedRotation: Bool = false) {
        if error is ServerLogError {
            clear()
            denied = true
            following = false
            return
        }
        if error.isCancellation {
            return
        }
        if failedRotation {
            rotationError = error.localizedDescription
        } else {
            errorMessage = error.localizedDescription
        }
    }

    public func reload(store: StatusStore) async {
        synchronize(store)
        generation += 1
        entries = []
        next = nil
        followCursor = nil
        errorMessage = nil
        loading = false
        followingRequest = false
        guard canView(store: store) else {
            return
        }
        let started = generation
        loading = true
        defer {
            if started == generation {
                loading = false
            }
        }
        do {
            let page = try await store.serverLogs(query())
            guard current(started, store) else { return }
            entries = page.entries
            loadedOlder = false
            next = page.next
            followCursor = page.follow
        } catch {
            if started == generation && (identity == store.serverLogIdentity || error is ServerLogError) {
                fail(error)
            }
        }
    }

    public func setSearch(_ text: String, store: StatusStore) async {
        guard text != search else { return }
        search = text
        await reload(store: store)
    }

    public func setLevels(_ selected: Set<ServerLogLevel>, store: StatusStore) async {
        guard selected != levels else { return }
        levels = selected
        await reload(store: store)
    }

    public func loadOlder(store: StatusStore) async {
        synchronize(store)
        guard canView(store: store), next != nil else { return }
        let initial = generation
        while loading && followingRequest {
            do {
                try await Task.sleep(for: .milliseconds(50))
            } catch {
                return
            }
            guard initial == generation else { return }
        }
        guard canView(store: store), let cursor = next else { return }
        guard !loading else { return }
        let started = generation
        loading = true
        defer {
            if started == generation {
                loading = false
            }
        }
        do {
            let page = try await store.serverLogs(query(before: cursor))
            guard current(started, store) else { return }
            let known = Set(entries.map(\.id))
            entries += page.entries.filter { !known.contains($0.id) }
            loadedOlder = true
            next = page.next
            errorMessage = nil
        } catch {
            if started == generation && (identity == store.serverLogIdentity || error is ServerLogError) {
                fail(error)
            }
        }
    }

    public func setFollowing(_ on: Bool, store: StatusStore) {
        synchronize(store)
        if on {
            loadedOlder = false
            following = canView(store: store)
        } else {
            stopFollowing()
        }
    }

    private func stopFollowing() {
        following = false
        if loading && followingRequest {
            generation += 1
            loading = false
            followingRequest = false
        }
    }

    /// Reads one batch of newer entries; true when more are already waiting.
    @discardableResult
    public func poll(store: StatusStore) async -> Bool {
        synchronize(store)
        guard following, canView(store: store), !loading else { return false }
        guard let cursor = followCursor else {
            await reload(store: store)
            return false
        }
        let started = generation
        loading = true
        followingRequest = true
        defer {
            if started == generation {
                loading = false
                followingRequest = false
            }
        }
        do {
            let page = try await store.serverLogs(query(after: cursor))
            guard current(started, store), following else { return false }
            if page.reset {
                loading = false
                followingRequest = false
                await reload(store: store)
                return false
            }
            let known = Set(entries.map(\.id))
            let added = page.entries.filter { !known.contains($0.id) }
            if !added.isEmpty {
                entries = added + entries
            }
            if entries.count > Self.maximumDisplayed && !loadedOlder {
                entries = Array(entries.prefix(Self.maximumDisplayed))
                next = entries.last?.id
            }
            followCursor = page.follow
            errorMessage = nil
            return page.hasMore
        } catch {
            if started == generation && (identity == store.serverLogIdentity || error is ServerLogError) {
                fail(error)
            }
            return false
        }
    }

    /// Follows until the user stops or the screen goes away.
    public func runFollowing(store: StatusStore) async {
        while following && canView(store: store) && !Task.isCancelled {
            let more = await poll(store: store)
            guard following && !Task.isCancelled else { return }
            do {
                try await sleep(more ? .milliseconds(100) : .seconds(2))
            } catch {
                return
            }
        }
    }

    public func loadRotation(store: StatusStore) async {
        synchronize(store)
        guard canView(store: store) else { return }
        let started = rotationGeneration
        do {
            let result = try await store.serverLogRotation()
            guard started == rotationGeneration, canView(store: store), identity == store.serverLogIdentity else { return }
            show(result)
        } catch {
            if started == rotationGeneration && (identity == store.serverLogIdentity || error is ServerLogError) {
                fail(error, rotation: true)
            }
        }
    }

    @discardableResult
    public func saveRotation(store: StatusStore) async -> Bool {
        synchronize(store)
        guard canView(store: store), !savingRotation else { return false }
        guard rotationValid,
              let size = Int(sizeDraft.trimmingCharacters(in: .whitespaces)),
              let files = Int(filesDraft.trimmingCharacters(in: .whitespaces)) else {
            rotationError = "Enter a size from 1 to 100 MB and 1 to 20 log files."
            return false
        }
        let started = rotationGeneration
        savingRotation = true
        rotationError = nil
        rotationSaved = false
        defer {
            if started == rotationGeneration {
                savingRotation = false
            }
        }
        do {
            let result = try await store.updateServerLogRotation(maxSizeMB: size, maxFiles: files)
            guard started == rotationGeneration, canView(store: store), identity == store.serverLogIdentity else { return false }
            show(result)
            rotationSaved = true
            await reload(store: store)
            return started == rotationGeneration
        } catch {
            if started == rotationGeneration && (identity == store.serverLogIdentity || error is ServerLogError) {
                fail(error, rotation: true)
            }
        }
        return false
    }

    private func show(_ result: ServerLogRotation) {
        rotation = result
        sizeDraft = String(result.maxSizeMB)
        filesDraft = String(result.maxFiles)
        rotationError = nil
    }
}
