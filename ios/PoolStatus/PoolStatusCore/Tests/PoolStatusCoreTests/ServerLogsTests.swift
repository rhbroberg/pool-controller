import Foundation
import Testing
@testable import PoolStatusCore

@Suite("Server logs")
struct ServerLogsTests {
    private nonisolated static let rotation = #"{"maxSizeMB":5,"maxFiles":5,"minimumSizeMB":1,"maximumSizeMB":100,"minimumFiles":1,"maximumFiles":20}"#

    private nonisolated static func page(_ ids: [Int], next: String? = nil, follow: String = "20",
                             hasMore: Bool = false, reset: Bool = false) -> String {
        let entries = ids.map {
            #"{"id":"\#($0)","timestamp":"2026-12-27T12:00:00.000Z","level":"warn","message":"Pump \#($0)"}"#
        }.joined(separator: ",")
        let cursor = next.map { "\"\($0)\"" } ?? "null"
        return #"{"entries":[\#(entries)],"next":\#(cursor),"follow":"\#(follow)","hasMore":\#(hasMore),"reset":\#(reset)}"#
    }

    private func store(_ server: StubServer, role: AccountRole? = .admin) -> StatusStore {
        server.makeStore(credentials: InMemoryCredentialStore(role.map { Credentials(name: "owner", token: "token", role: $0) }))
    }

    @Test("loads batches, goes backward, searches and filters by level")
    func browsing() async throws {
        let queries = Shared([[String: String]]())
        let server = StubServer { method, path, query in
            switch (method, path) {
            case ("GET", "maintenance/logs"):
                queries.modify { $0.append(query) }
                if query["before"] != nil {
                    return .ok(Self.page([10, 9]))
                }
                return .ok(Self.page([20, 19], next: "19"))
            case ("GET", "maintenance/logs/rotation"):
                return .ok(Self.rotation)
            default:
                return .status(404)
            }
        }
        let store = store(server)
        let model = ServerLogsModel()
        await model.open(store: store)
        #expect(model.entries.map(\.id) == ["20", "19"])
        #expect(queries.value.count == 1)
        #expect(queries.value[0] == ["limit": "50"])
        #expect(!model.colored)
        #expect(!model.following)

        await model.loadOlder(store: store)
        #expect(model.entries.map(\.id) == ["20", "19", "10", "9"])
        #expect(queries.value.last?["before"] == "19")
        #expect(model.next == nil)
        await model.loadOlder(store: store)
        #expect(queries.value.count == 2)

        await model.setSearch("pump + filter & heater", store: store)
        await model.setLevels([.error, .warn], store: store)
        #expect(model.entries.map(\.id) == ["20", "19"])
        #expect(queries.value.last?["search"] == "pump + filter & heater")
        #expect(queries.value.last?["levels"] == "warn,error")
        #expect(queries.value.last?["before"] == nil)

        let url = try server.client.url(for: "maintenance/logs", query: [URLQueryItem(name: "search", value: "a+b")])
        #expect(url.absoluteString.contains("search=a%2Bb"))
        let filtered = try server.client.url(for: "maintenance/logs", query: [URLQueryItem(name: "levels", value: "warn,error")])
        #expect(filtered.absoluteString.contains("levels=warn%2Cerror"))
    }

    @Test("continues past an empty filtered batch")
    func emptyBatch() async {
        let server = StubServer { _, path, query in
            if path == "maintenance/logs" {
                return query["before"] == nil ? .ok(Self.page([], next: "100")) : .ok(Self.page([5]))
            }
            return .ok(Self.rotation)
        }
        let store = store(server)
        let model = ServerLogsModel()
        await model.open(store: store)
        #expect(model.entries.isEmpty)
        #expect(model.next == "100")
        await model.loadOlder(store: store)
        #expect(model.entries.map(\.id) == ["5"])
    }

    @Test("follows new entries, resets stale cursors and keeps following while loading older logs")
    func following() async {
        let mode = Shared("new")
        let server = StubServer { _, path, query in
            switch path {
            case "maintenance/logs":
                if query["after"] != nil {
                    if mode.value == "reset" {
                        return .ok(Self.page([], reset: true))
                    }
                    return .ok(Self.page([22, 21, 20], follow: "22", hasMore: true))
                }
                if query["before"] != nil {
                    return .ok(Self.page([1]))
                }
                return .ok(Self.page([20], next: "20"))
            default:
                return .ok(Self.rotation)
            }
        }
        let store = store(server)
        let model = ServerLogsModel(sleep: { _ in throw CancellationError() })
        await model.open(store: store)
        await model.poll(store: store)
        #expect(model.entries.map(\.id) == ["20"])

        model.setFollowing(true, store: store)
        await model.runFollowing(store: store)
        #expect(model.entries.map(\.id) == ["22", "21", "20"])
        #expect(model.followCursor == "22")
        #expect(model.next == "20")

        await model.loadOlder(store: store)
        #expect(model.following)
        #expect(model.entries.last?.id == "1")

        mode.value = "reset"
        model.setFollowing(true, store: store)
        await model.poll(store: store)
        #expect(model.entries.map(\.id) == ["20"])
        #expect(model.followCursor == "20")
        model.close()
        #expect(!model.following)
        #expect(model.entries.isEmpty)
    }

    @Test("reads, validates and saves log rotation")
    func rotationSettings() async {
        let saves = Shared(0)
        let server = StubServer { method, path, _ in
            switch (method, path) {
            case ("GET", "maintenance/logs"):
                return .ok(Self.page([1]))
            case ("GET", "maintenance/logs/rotation"):
                return .ok(Self.rotation)
            case ("PUT", "maintenance/logs/rotation"):
                saves.modify { $0 += 1 }
                return .ok(#"{"maxSizeMB":2,"maxFiles":3,"minimumSizeMB":1,"maximumSizeMB":100,"minimumFiles":1,"maximumFiles":20}"#)
            default:
                return .status(404)
            }
        }
        let store = store(server)
        let model = ServerLogsModel()
        await model.open(store: store)
        #expect(model.rotation?.maxSizeMB == 5)
        #expect(model.filesDraft == "5")

        model.sizeDraft = "101"
        #expect(!model.rotationValid)
        await model.saveRotation(store: store)
        #expect(saves.value == 0)
        #expect(model.rotationError != nil)

        model.sizeDraft = "2"
        model.filesDraft = "3"
        #expect(model.rotationValid)
        #expect(model.reducesRetention)
        await model.saveRotation(store: store)
        #expect(saves.value == 1)
        #expect(model.rotation?.maxFiles == 3)
        #expect(model.rotationSaved)
    }

    @Test("refuses every log action to non-administrators", arguments: [AccountRole.user, .viewer])
    func nonAdmin(role: AccountRole) async {
        let server = StubServer { _, _, _ in .ok(Self.page([1])) }
        let store = store(server, role: role)
        let model = ServerLogsModel()
        await model.open(store: store)
        await model.reload(store: store)
        await model.loadOlder(store: store)
        model.setFollowing(true, store: store)
        await model.poll(store: store)
        await model.loadRotation(store: store)
        await model.saveRotation(store: store)
        #expect(!model.canView(store: store))
        #expect(!model.following)
        #expect(model.entries.isEmpty)
        await #expect(throws: ServerLogError.self) { try await store.serverLogs() }
        await #expect(throws: ServerLogError.self) { try await store.serverLogRotation() }
        await #expect(throws: ServerLogError.self) { try await store.updateServerLogRotation(maxSizeMB: 1, maxFiles: 1) }
        #expect(server.requests.isEmpty)
    }

    @Test("clears logs when the server refuses access and reports other errors")
    func errors() async {
        let failure = Shared(0)
        let server = StubServer { _, path, _ in
            if path == "users/me" {
                return .ok(#"{"email":"owner","role":"viewer"}"#)
            }
            if failure.value != 0 {
                return .status(failure.value, message: "unavailable")
            }
            return path == "maintenance/logs" ? .ok(Self.page([3], next: "3")) : .ok(Self.rotation)
        }
        let store = store(server)
        let model = ServerLogsModel()
        await model.open(store: store)
        failure.value = 503
        await model.loadOlder(store: store)
        #expect(model.errorMessage == "Unavailable")
        #expect(model.entries.count == 1)

        failure.value = 403
        model.setFollowing(true, store: store)
        await model.poll(store: store)
        #expect(model.entries.isEmpty)
        #expect(model.rotation == nil)
        #expect(!model.following)
        #expect(!model.canView(store: store))
    }

    @Test("discards displayed logs after signing out")
    func signOut() async {
        let server = StubServer { _, path, _ in
            path == "maintenance/logs" ? .ok(Self.page([3], next: "3")) : .ok(Self.rotation)
        }
        let store = store(server)
        let model = ServerLogsModel()
        await model.open(store: store)
        #expect(model.entries.count == 1)
        store.auth.signOut()
        await model.loadOlder(store: store)
        #expect(model.entries.isEmpty)
        #expect(!model.canView(store: store))
    }
}
