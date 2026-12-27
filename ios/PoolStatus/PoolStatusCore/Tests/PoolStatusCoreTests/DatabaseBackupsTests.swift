import Foundation
import Testing
@testable import PoolStatusCore

@Suite("Database backups")
struct DatabaseBackupsTests {
    private nonisolated struct State: Sendable {
        var scheduled = true
        var time = "04:00"
        var keep = 14
        var ids = ["two", "one"]
        var failure = 0
        var signInRequired = false
    }

    private nonisolated static func entry(_ id: String) -> String {
        #"{"id":"\#(id)","createdAt":"2026-12-27T09:00:00.000Z","kind":"manual","sizeBytes":2048}"#
    }

    private nonisolated static func status(_ state: State) -> String {
        let next = state.scheduled ? #""2026-12-28T09:00:00.000Z""# : "null"
        return #"{"settings":{"scheduled":\#(state.scheduled),"time":"\#(state.time)","keep":\#(state.keep),"timeZone":"America/New_York","minimumKeep":1,"maximumKeep":365},"nextRunAt":\#(next),"running":null,"lastError":null,"backups":[\#(state.ids.map(entry).joined(separator: ","))]}"#
    }

    private func make(_ state: Shared<State>, role: AccountRole? = .admin) -> (StubServer, StatusStore) {
        let server = StubServer { method, path, _ in
            if path == "users/me" {
                return .ok(#"{"email":"owner","role":"viewer"}"#)
            }
            if state.value.failure != 0 && path.hasPrefix("maintenance/backups") {
                return .status(state.value.failure, message: "unavailable")
            }
            switch (method, path) {
            case ("GET", "maintenance/backups"):
                return .ok(Self.status(state.value))
            case ("POST", "maintenance/backups"):
                state.modify { $0.ids.insert("three", at: 0) }
                return .ok(#"{"backup":\#(Self.entry("three")),"removed":[]}"#)
            case ("PUT", "maintenance/backups/settings"):
                state.modify {
                    $0.scheduled = false
                    $0.time = "05:30"
                    $0.keep = 1
                    $0.ids = Array($0.ids.prefix(1))
                }
                return .ok(Self.status(state.value))
            case ("POST", "maintenance/backups/restore"), ("POST", "maintenance/backups/upload"):
                let restored = path.hasSuffix("upload") ? "uploaded backup" : "one"
                return .ok(#"{"restored":"\#(restored)","signInRequired":\#(state.value.signInRequired)}"#)
            default:
                if path.hasSuffix("/download") {
                    return .ok("backup contents")
                }
                return .status(404)
            }
        }
        let store = server.makeStore(credentials: InMemoryCredentialStore(role.map { Credentials(name: "owner", token: "token", role: $0) }))
        return (server, store)
    }

    private func file(_ contents: String = "backup") throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).ndjson.gz")
        try Data(contents.utf8).write(to: url)
        return url
    }

    @Test("loads backups, creates one and downloads it")
    func createAndDownload() async throws {
        let state = Shared(State())
        let (server, store) = make(state)
        let model = DatabaseBackupsModel()
        await model.open(store: store)
        #expect(model.status?.backups.map(\.id) == ["two", "one"])
        #expect(model.scheduled)
        #expect(model.time == "04:00")
        #expect(model.keep == "14")

        await model.backupNow(store: store)
        #expect(model.status?.backups.map(\.id) == ["three", "two", "one"])
        #expect(model.selectedID == "three")
        #expect(model.message == "Backup created.")

        let backup = try #require(model.selectedBackup)
        await model.download(backup, store: store)
        let downloaded = try #require(model.downloadedFile)
        #expect(try String(contentsOf: downloaded, encoding: .utf8) == "backup contents")
        #expect(server.requests.contains("GET maintenance/backups/three/download"))
        model.clear()
        #expect(!FileManager.default.fileExists(atPath: downloaded.path))
    }

    @Test("restores a selected server backup")
    func restoreServer() async {
        let (server, store) = make(Shared(State()))
        let model = DatabaseBackupsModel()
        await model.open(store: store)
        model.selectedID = "one"
        #expect(model.canRestore)
        await model.restoreNow(store: store)
        #expect(server.requests.contains("POST maintenance/backups/restore"))
        #expect(model.message == "Database restored.")
        #expect(store.auth.isAdmin)
    }

    @Test("restores a file from this device and signs out when required")
    func restoreFile() async throws {
        let state = Shared(State())
        state.modify { $0.ids = [] }
        let (server, store) = make(state)
        let model = DatabaseBackupsModel()
        await model.open(store: store)
        #expect(!model.canRestore)

        let empty = try file("")
        defer { try? FileManager.default.removeItem(at: empty) }
        model.selectFile(empty, store: store)
        #expect(model.localFile == nil)
        #expect(model.errorMessage != nil)

        let selected = try file()
        defer { try? FileManager.default.removeItem(at: selected) }
        model.selectFile(selected, store: store)
        #expect(model.source == .file)
        #expect(model.localFileName == selected.lastPathComponent)
        #expect(model.canRestore)
        await model.restoreNow(store: store)
        #expect(server.requests.contains("POST maintenance/backups/upload"))
        #expect(model.message == "Database restored.")
        #expect(model.localFile == nil)

        state.modify { $0.signInRequired = true }
        model.selectFile(selected, store: store)
        await model.restoreNow(store: store)
        #expect(model.restoredAndSignedOut)
        #expect(store.auth.credentials == nil)
        #expect(model.status == nil)
    }

    @Test("validates and saves the schedule and retention")
    func settings() async {
        let (server, store) = make(Shared(State()))
        let model = DatabaseBackupsModel()
        await model.open(store: store)
        model.keep = "0"
        #expect(!model.settingsValid)
        await model.saveSettings(store: store)
        #expect(!server.requests.contains("PUT maintenance/backups/settings"))
        model.keep = "366"
        #expect(!model.settingsValid)
        model.keep = "1"
        model.time = "25:00"
        #expect(!model.settingsValid)

        model.scheduled = false
        model.time = "05:30"
        #expect(model.settingsValid)
        #expect(model.deletesBackups)
        await model.saveSettings(store: store)
        #expect(server.requests.contains("PUT maintenance/backups/settings"))
        #expect(model.status?.backups.count == 1)
        #expect(model.status?.nextRunAt == nil)
        #expect(model.message == "Backup settings saved.")
    }

    @Test("refuses every backup action to non-administrators", arguments: [AccountRole.user, .viewer])
    func nonAdmin(role: AccountRole) async throws {
        let (server, store) = make(Shared(State()), role: role)
        let model = DatabaseBackupsModel()
        await model.open(store: store)
        await model.backupNow(store: store)
        await model.restoreNow(store: store)
        await model.saveSettings(store: store)
        let selected = try file()
        defer { try? FileManager.default.removeItem(at: selected) }
        model.selectFile(selected, store: store)
        #expect(!model.canView(store: store))
        #expect(model.localFile == nil)
        await #expect(throws: DatabaseBackupError.self) {
            try await store.databaseBackupRequest { client, token in
                try await client.createDatabaseBackup(token: token)
            }
        }
        #expect(server.requests.isEmpty)
    }

    @Test("reports errors and clears backups when access is refused")
    func errors() async {
        let state = Shared(State())
        let (_, store) = make(state)
        let model = DatabaseBackupsModel()
        await model.open(store: store)
        state.modify { $0.failure = 503 }
        await model.backupNow(store: store)
        #expect(model.errorMessage == "Unavailable")
        #expect(model.status != nil)

        state.modify { $0.failure = 403 }
        await model.restoreNow(store: store)
        #expect(model.status == nil)
        #expect(!model.canView(store: store))
    }

    @Test("sends backup transfer headers and reports transfer failures")
    func transfers() async throws {
        let state = Shared(State())
        let (server, _) = make(state)
        let selected = try file()
        defer { try? FileManager.default.removeItem(at: selected) }
        state.modify { $0.failure = 400 }
        await #expect(throws: StatusClientError.self) {
            try await server.client.restoreUploadedDatabaseBackup(file: selected, token: "token")
        }
        await #expect(throws: StatusClientError.self) {
            try await server.client.downloadDatabaseBackup(id: "one", token: "token")
        }
    }
}
