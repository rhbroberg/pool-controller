import Foundation
import Observation

public nonisolated struct DatabaseBackup: Decodable, Identifiable, Equatable, Sendable {
    public let id: String
    public let createdAt: Date
    public let kind: String
    public let sizeBytes: Int

    public var kindTitle: String { kind == "scheduled" ? "Scheduled" : "Manual" }
    public var sizeTitle: String { ByteCountFormatter.string(fromByteCount: Int64(sizeBytes), countStyle: .file) }
}

public nonisolated struct DatabaseBackupSettings: Decodable, Equatable, Sendable {
    public let scheduled: Bool
    public let time: String
    public let keep: Int
    public let timeZone: String
    public let minimumKeep: Int
    public let maximumKeep: Int
}

public nonisolated struct DatabaseBackupStatus: Decodable, Equatable, Sendable {
    public let settings: DatabaseBackupSettings
    public let nextRunAt: Date?
    public let running: String?
    public let lastError: String?
    public let backups: [DatabaseBackup]
}

public nonisolated struct DatabaseBackupCreated: Decodable, Sendable {
    public let backup: DatabaseBackup
    public let removed: [String]
}

public nonisolated struct DatabaseRestoreResult: Decodable, Sendable {
    public let restored: String
    public let signInRequired: Bool
}

public nonisolated enum DatabaseBackupError: LocalizedError {
    case adminRequired
    case emptyFile

    public var errorDescription: String? {
        switch self {
        case .adminRequired: "Only an administrator can manage database backups."
        case .emptyFile: "The selected backup file is empty."
        }
    }
}

public nonisolated enum DatabaseRestoreSource: String, CaseIterable, Identifiable, Sendable {
    case server, file
    public var id: String { rawValue }
    public var title: String {
        switch self {
        case .server: "On the Server"
        case .file: "On This Device"
        }
    }
}

extension StatusStore {
    func databaseBackupRequest<Result>(_ request: (StatusClient, String) async throws -> Result) async throws -> Result {
        guard auth.isAdmin else {
            throw DatabaseBackupError.adminRequired
        }
        do {
            return try await auth.authorized(.configureServer, request)
        } catch AuthError.forbidden, AuthError.expired, AuthError.signedOut {
            throw DatabaseBackupError.adminRequired
        }
    }
}

@Observable
public final class DatabaseBackupsModel {
    public private(set) var status: DatabaseBackupStatus?
    public var source: DatabaseRestoreSource = .server
    public var selectedID: String?
    public private(set) var localFile: URL?
    public private(set) var localFileName: String?
    public var scheduled = true
    public var time = "04:00"
    public var keep = "14"
    public private(set) var working: String?
    public private(set) var errorMessage: String?
    public private(set) var message: String?
    public private(set) var denied = false
    public private(set) var restoredAndSignedOut = false
    public private(set) var downloadedFile: URL?

    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var identity: String?

    public init() {}

    private func identityOf(_ store: StatusStore) -> String {
        "\(store.serverAddress)\n\(store.auth.isAdmin)\n\(store.auth.credentials?.token ?? "")"
    }

    public func canView(store: StatusStore) -> Bool {
        store.auth.isAdmin && !denied
    }

    public var selectedBackup: DatabaseBackup? {
        status?.backups.first { $0.id == selectedID }
    }

    public var canRestore: Bool {
        guard working == nil, status != nil else { return false }
        return source == .server ? selectedBackup != nil : localFile != nil
    }

    public var settingsValid: Bool {
        guard let settings = status?.settings else { return false }
        let parts = time.split(separator: ":", omittingEmptySubsequences: false)
        guard parts.count == 2, parts[0].count == 2, parts[1].count == 2,
              let hour = Int(parts[0]), let minute = Int(parts[1]),
              (0...23).contains(hour), (0...59).contains(minute),
              let count = Int(keep.trimmingCharacters(in: .whitespaces)) else {
            return false
        }
        return (settings.minimumKeep...settings.maximumKeep).contains(count)
    }

    public var deletesBackups: Bool {
        guard let status, let count = Int(keep.trimmingCharacters(in: .whitespaces)) else { return false }
        return count < status.backups.count
    }

    public func formatted(_ date: Date) -> String {
        let formatter = DateFormatter()
        formatter.dateStyle = .medium
        formatter.timeStyle = .medium
        if let zone = status?.settings.timeZone, let timeZone = TimeZone(identifier: zone) {
            formatter.timeZone = timeZone
        }
        return formatter.string(from: date)
    }

    public func open(store: StatusStore) async {
        let current = identityOf(store)
        if restoredAndSignedOut && !store.auth.isAdmin {
            return
        }
        clear()
        denied = false
        restoredAndSignedOut = false
        identity = current
        await load(store: store)
    }

    public func clear() {
        generation += 1
        status = nil
        source = .server
        selectedID = nil
        removeLocalFile()
        if let downloadedFile {
            try? FileManager.default.removeItem(at: downloadedFile.deletingLastPathComponent())
        }
        downloadedFile = nil
        working = nil
        errorMessage = nil
        message = nil
    }

    public func report(_ error: Error) {
        if !error.isCancellation {
            errorMessage = error.localizedDescription
        }
    }

    /// Copies a file chosen in the document picker while the app has access to it.
    public func selectFile(_ url: URL, store: StatusStore) {
        guard canView(store: store), working == nil else { return }
        let access = url.startAccessingSecurityScopedResource()
        defer {
            if access {
                url.stopAccessingSecurityScopedResource()
            }
        }
        do {
            let directory = FileManager.default.temporaryDirectory
                .appendingPathComponent(UUID().uuidString, isDirectory: true)
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            let copy = directory.appendingPathComponent(url.lastPathComponent)
            do {
                try FileManager.default.copyItem(at: url, to: copy)
                let size = try copy.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
                if size == 0 {
                    throw DatabaseBackupError.emptyFile
                }
            } catch {
                try? FileManager.default.removeItem(at: directory)
                throw error
            }
            removeLocalFile()
            localFile = copy
            localFileName = url.lastPathComponent
            source = .file
            errorMessage = nil
        } catch {
            report(error)
        }
    }

    private func removeLocalFile() {
        if let localFile {
            try? FileManager.default.removeItem(at: localFile.deletingLastPathComponent())
        }
        localFile = nil
        localFileName = nil
    }

    private func apply(_ result: DatabaseBackupStatus, resetDrafts: Bool) {
        status = result
        if resetDrafts {
            scheduled = result.settings.scheduled
            time = result.settings.time
            keep = String(result.settings.keep)
        }
        if !result.backups.contains(where: { $0.id == selectedID }) {
            selectedID = result.backups.first?.id
        }
    }

    private func current(_ started: Int, _ store: StatusStore) -> Bool {
        started == generation && identity == identityOf(store) && canView(store: store)
    }

    private func run(store: StatusStore, label: String,
                     _ action: () async throws -> Void) async {
        guard canView(store: store), working == nil else { return }
        if identity != identityOf(store) {
            clear()
            identity = identityOf(store)
        }
        let started = generation
        working = label
        errorMessage = nil
        message = nil
        defer {
            if started == generation {
                working = nil
            }
        }
        do {
            try await action()
        } catch DatabaseBackupError.adminRequired {
            if started == generation {
                clear()
                denied = true
            }
        } catch {
            if started == generation {
                report(error)
            }
        }
    }

    public func load(store: StatusStore) async {
        await run(store: store, label: "Loading…") {
            let started = generation
            let result = try await store.databaseBackupRequest { client, token in
                try await client.fetchDatabaseBackups(token: token)
            }
            guard current(started, store) else { return }
            apply(result, resetDrafts: true)
        }
    }

    public func backupNow(store: StatusStore) async {
        await run(store: store, label: "Creating backup…") {
            let started = generation
            let (created, result) = try await store.databaseBackupRequest { client, token in
                let created = try await client.createDatabaseBackup(token: token)
                return (created, try await client.fetchDatabaseBackups(token: token))
            }
            guard current(started, store) else { return }
            apply(result, resetDrafts: false)
            selectedID = created.backup.id
            message = created.removed.isEmpty
                ? "Backup created."
                : "Backup created. Removed \(created.removed.count) old backup\(created.removed.count == 1 ? "" : "s")."
        }
    }

    public func restoreNow(store: StatusStore) async {
        guard canRestore else { return }
        let chosenSource = source
        let chosenID = selectedID
        let chosenFile = localFile
        await run(store: store, label: "Restoring database…") {
            let started = generation
            let result = try await store.databaseBackupRequest { client, token in
                if chosenSource == .file, let chosenFile {
                    return try await client.restoreUploadedDatabaseBackup(file: chosenFile, token: token)
                }
                return try await client.restoreDatabaseBackup(id: chosenID ?? "", token: token)
            }
            guard started == generation else { return }
            if result.signInRequired {
                clear()
                restoredAndSignedOut = true
                store.auth.forget()
                return
            }
            guard current(started, store) else { return }
            removeLocalFile()
            message = "Database restored."
            let refreshed = try await store.databaseBackupRequest { client, token in
                try await client.fetchDatabaseBackups(token: token)
            }
            guard current(started, store) else { return }
            apply(refreshed, resetDrafts: true)
            await store.refresh()
        }
    }

    public func saveSettings(store: StatusStore) async {
        guard canView(store: store), working == nil else { return }
        guard settingsValid, let count = Int(keep.trimmingCharacters(in: .whitespaces)) else {
            errorMessage = "Enter a daily time and a whole number of backups from 1 to 365."
            return
        }
        let enabled = scheduled
        let daily = time
        await run(store: store, label: "Saving settings…") {
            let started = generation
            let result = try await store.databaseBackupRequest { client, token in
                try await client.updateDatabaseBackupSettings(scheduled: enabled, time: daily, keep: count, token: token)
            }
            guard current(started, store) else { return }
            apply(result, resetDrafts: true)
            message = "Backup settings saved."
        }
    }

    public func download(_ backup: DatabaseBackup, store: StatusStore) async {
        await run(store: store, label: "Downloading backup…") {
            let started = generation
            let file = try await store.databaseBackupRequest { client, token in
                try await client.downloadDatabaseBackup(id: backup.id, token: token)
            }
            guard current(started, store) else {
                try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
                return
            }
            if let downloadedFile {
                try? FileManager.default.removeItem(at: downloadedFile.deletingLastPathComponent())
            }
            downloadedFile = file
        }
    }
}
