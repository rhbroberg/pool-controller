import PoolStatusCore
import SwiftUI
import UniformTypeIdentifiers

/// Administrator controls for backing up and restoring the server's database.
struct DatabaseBackupsView: View {
    @Environment(StatusStore.self) private var store
    @State private var model = DatabaseBackupsModel()
    @State private var importing = false
    @State private var confirmingRestore = false
    @State private var confirmingRetention = false
    @FocusState private var editingKeep: Bool

    private var identity: String {
        "\(store.serverAddress)\n\(store.auth.isAdmin)\n\(store.auth.credentials?.token ?? "")"
    }

    var body: some View {
        Group {
            if model.restoredAndSignedOut {
                ContentUnavailableView("Database Restored", systemImage: "checkmark.circle",
                                       description: Text("Sign in with an account from the restored backup."))
            } else if model.canView(store: store) {
                content
            } else {
                ContentUnavailableView("Administrator Access Required", systemImage: "lock.fill",
                                       description: Text("Only an administrator can manage database backups."))
            }
        }
        .navigationTitle("Database Backups")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if model.canView(store: store) {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        Task { await model.load(store: store) }
                    } label: {
                        Label("Refresh", systemImage: "arrow.clockwise")
                    }
                    .disabled(model.working != nil)
                }
            }
            ToolbarItemGroup(placement: .keyboard) {
                Spacer()
                Button("Done") { editingKeep = false }
            }
        }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.data], allowsMultipleSelection: false) { result in
            switch result {
            case .success(let urls):
                if let url = urls.first {
                    model.selectFile(url, store: store)
                }
            case .failure(let error):
                model.report(error)
            }
        }
        .confirmationDialog("Restore the database?", isPresented: $confirmingRestore, titleVisibility: .visible) {
            Button("Restore Now", role: .destructive) {
                Task { await model.restoreNow(store: store) }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("This replaces all current history, settings and accounts with \(restoreLabel). You may need to sign in again.")
        }
        .confirmationDialog("Keep fewer backups?", isPresented: $confirmingRetention, titleVisibility: .visible) {
            Button("Save", role: .destructive) {
                Task { await model.saveSettings(store: store) }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("The server will delete the oldest backups beyond the new limit.")
        }
        .task(id: identity) {
            await model.open(store: store)
        }
        .onDisappear {
            if !importing && model.working == nil {
                model.clear()
            }
        }
    }

    private var restoreLabel: String {
        if model.source == .file {
            return model.localFileName ?? "the selected file"
        }
        return model.selectedBackup.map { "the backup from \(model.formatted($0.createdAt))" } ?? "the selected backup"
    }

    private var content: some View {
        Form {
            if model.working != nil || model.message != nil || model.errorMessage != nil {
                Section {
                    if let working = model.working {
                        HStack {
                            ProgressView()
                            Text(working)
                        }
                    }
                    if let message = model.message {
                        Text(message)
                            .accessibilityIdentifier("database-backups-message")
                    }
                    if let error = model.errorMessage {
                        Label(error, systemImage: "exclamationmark.triangle.fill")
                            .foregroundStyle(.orange)
                        if model.status == nil {
                            Button("Retry") {
                                Task { await model.load(store: store) }
                            }
                        }
                    }
                }
            }

            if let status = model.status {
                Section {
                    Button {
                        Task { await model.backupNow(store: store) }
                    } label: {
                        Label("Backup Now", systemImage: "externaldrive.badge.plus")
                    }
                    .accessibilityIdentifier("database-backup-now")
                    if let lastError = status.lastError {
                        Label(lastError, systemImage: "exclamationmark.triangle.fill")
                            .foregroundStyle(.orange)
                    }
                } header: {
                    Text("Backup")
                } footer: {
                    Text("Backs up all history, settings and accounts on the server.")
                }
                .disabled(model.working != nil)

                Section {
                    Picker("Restore From", selection: $model.source) {
                        ForEach(DatabaseRestoreSource.allCases) { source in
                            Text(source.title).tag(source)
                        }
                    }
                    .accessibilityIdentifier("database-restore-source")

                    if model.source == .server {
                        if status.backups.isEmpty {
                            Text("No backups on the server.")
                                .foregroundStyle(.secondary)
                        } else {
                            Picker("Backup", selection: $model.selectedID) {
                                ForEach(status.backups) { backup in
                                    Text(model.formatted(backup.createdAt))
                                        .tag(Optional(backup.id))
                                }
                            }
                            .accessibilityIdentifier("database-restore-backup")
                        }
                    } else {
                        Button {
                            #if DEBUG
                            if ProcessInfo.processInfo.arguments.contains("-uiTestBackupFile") {
                                let url = FileManager.default.temporaryDirectory.appendingPathComponent("ui-test-backup.ndjson.gz")
                                try? Data("ui test backup".utf8).write(to: url)
                                model.selectFile(url, store: store)
                                return
                            }
                            #endif
                            importing = true
                        } label: {
                            Label(model.localFileName ?? "Choose Backup File", systemImage: "folder")
                        }
                        .accessibilityIdentifier("database-restore-file")
                    }

                    Button("Restore Now", role: .destructive) {
                        confirmingRestore = true
                    }
                    .disabled(!model.canRestore)
                    .accessibilityIdentifier("database-restore-now")
                } header: {
                    Text("Restore")
                } footer: {
                    Text("Restoring replaces the current database.")
                }
                .disabled(model.working != nil)

                Section {
                    Toggle("Back Up Daily", isOn: $model.scheduled)
                        .accessibilityIdentifier("database-backup-scheduled")
                    DatePicker("Daily Time", selection: timeBinding, displayedComponents: .hourAndMinute)
                        .disabled(!model.scheduled)
                        .accessibilityIdentifier("database-backup-time")
                    LabeledContent("Backups to Keep") {
                        TextField("Backups to Keep", text: $model.keep)
                            .keyboardType(.numberPad)
                            .multilineTextAlignment(.trailing)
                            .focused($editingKeep)
                            .accessibilityIdentifier("database-backup-keep")
                    }
                    LabeledContent("Next Backup", value: status.nextRunAt.map(model.formatted) ?? "Off")
                    Button("Save Backup Settings") {
                        editingKeep = false
                        if model.deletesBackups {
                            confirmingRetention = true
                        } else {
                            Task { await model.saveSettings(store: store) }
                        }
                    }
                    .disabled(!model.settingsValid)
                    .accessibilityIdentifier("database-backup-save")
                } header: {
                    Text("Schedule and Retention")
                } footer: {
                    Text("Daily backups use the server’s time zone (\(status.settings.timeZone)). Keep \(status.settings.minimumKeep)–\(status.settings.maximumKeep) backups; the oldest are deleted beyond that number.")
                }
                .disabled(model.working != nil)

                Section {
                    if status.backups.isEmpty {
                        Text("No backups yet.")
                            .foregroundStyle(.secondary)
                    }
                    ForEach(status.backups) { backup in
                        HStack {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(model.formatted(backup.createdAt))
                                Text("\(backup.kindTitle) · \(backup.sizeTitle)")
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                            }
                            Spacer()
                            Button {
                                Task { await model.download(backup, store: store) }
                            } label: {
                                Image(systemName: "arrow.down.circle")
                            }
                            .buttonStyle(.borderless)
                            .accessibilityLabel("Download backup from \(model.formatted(backup.createdAt))")
                        }
                    }
                    if let file = model.downloadedFile {
                        ShareLink(item: file) {
                            Label("Save or Share Downloaded Backup", systemImage: "square.and.arrow.up")
                        }
                    }
                } header: {
                    Text("Saved Backups (\(status.backups.count))")
                } footer: {
                    Text("Downloaded backups contain account information; store them securely.")
                }
                .disabled(model.working != nil)
            }
        }
        .scrollDismissesKeyboard(.interactively)
        .refreshable {
            await model.load(store: store)
        }
    }

    /// The picker shows the server's wall-clock time, independent of the phone's time zone.
    private var timeBinding: Binding<Date> {
        Binding(
            get: {
                let parts = model.time.split(separator: ":").compactMap { Int($0) }
                var components = DateComponents()
                components.year = 2026
                components.month = 1
                components.day = 1
                components.hour = parts.count == 2 ? parts[0] : 4
                components.minute = parts.count == 2 ? parts[1] : 0
                return Calendar.current.date(from: components) ?? Date()
            },
            set: { date in
                let components = Calendar.current.dateComponents([.hour, .minute], from: date)
                model.time = String(format: "%02d:%02d", components.hour ?? 4, components.minute ?? 0)
            }
        )
    }
}
