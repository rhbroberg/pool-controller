import PoolStatusCore
import SwiftUI

/// The server's own log, for administrators, newest entries first.
struct ServerLogsView: View {
    @Environment(StatusStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @State private var model = ServerLogsModel()
    @State private var search = ""
    @State private var showingRotation = false

    private var identity: String {
        "\(store.serverAddress)\n\(store.auth.isAdmin)\n\(store.auth.credentials?.token ?? "")"
    }

    private struct FollowKey: Equatable {
        let following: Bool
        let active: Bool
    }

    var body: some View {
        Group {
            if model.canView(store: store) {
                content
            } else {
                ContentUnavailableView("Administrator Access Required", systemImage: "lock.fill",
                                       description: Text("Only an administrator can view or manage server logs."))
            }
        }
        .navigationTitle("Server Logs")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if model.canView(store: store) {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    Button {
                        Task { await model.reload(store: store) }
                    } label: {
                        Label("Refresh", systemImage: "arrow.clockwise")
                    }
                    Button("Log Rotation") {
                        showingRotation = true
                    }
                }
            }
        }
        .sheet(isPresented: $showingRotation) {
            NavigationStack {
                ServerLogRotationView(model: model)
            }
        }
        .task(id: identity) {
            await model.open(store: store)
        }
        .task(id: search) {
            guard search != model.search else { return }
            do {
                try await Task.sleep(for: .milliseconds(300))
            } catch {
                return
            }
            await model.setSearch(search, store: store)
        }
        .task(id: FollowKey(following: model.following, active: scenePhase == .active)) {
            if model.following && scenePhase == .active {
                await model.runFollowing(store: store)
            }
        }
        .onDisappear {
            if !showingRotation {
                model.close()
            }
        }
    }

    private var content: some View {
        ScrollViewReader { proxy in
            List {
                controls
                    .id("server-logs-top")

                Section {
                    ForEach(model.entries) { entry in
                        row(entry)
                            .onAppear {
                                if entry.id == model.entries.last?.id, !model.following,
                                   model.next != nil, !model.loading, model.errorMessage == nil {
                                    Task { await model.loadOlder(store: store) }
                                }
                            }
                    }
                    end
                } header: {
                    Text("Newest First")
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .refreshable {
                await model.reload(store: store)
            }
            .onChange(of: model.entries.first?.id) { _, _ in
                if model.following {
                    proxy.scrollTo("server-logs-top", anchor: .top)
                }
            }
            .simultaneousGesture(
                DragGesture(minimumDistance: 20).onChanged { value in
                    if model.following && value.translation.height < -20 &&
                        abs(value.translation.height) > abs(value.translation.width) {
                        model.setFollowing(false, store: store)
                    }
                }
            )
        }
    }

    private var controls: some View {
        Section {
            HStack {
                Image(systemName: "magnifyingglass")
                    .foregroundStyle(.secondary)
                TextField("Search server logs", text: $search)
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)
                    .submitLabel(.search)
                    .accessibilityIdentifier("server-logs-search")
                    .onSubmit {
                        Task { await model.setSearch(search, store: store) }
                    }
                    .onChange(of: search) { _, value in
                        if value.utf16.count > 500 {
                            search = String(value.prefix(250))
                        }
                    }
                if !search.isEmpty {
                    Button {
                        search = ""
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .foregroundStyle(.secondary)
                    }
                    .buttonStyle(.borderless)
                    .accessibilityLabel("Clear Search")
                }
            }

            Menu {
                Button("All Levels") {
                    Task { await model.setLevels([], store: store) }
                }
                ForEach(ServerLogLevel.allCases) { level in
                    Toggle(level.title, isOn: Binding(
                        get: { model.levels.contains(level) },
                        set: { on in
                            var selected = model.levels
                            if on {
                                selected.insert(level)
                            } else {
                                selected.remove(level)
                            }
                            Task { await model.setLevels(selected, store: store) }
                        }))
                }
            } label: {
                LabeledContent("Log Levels", value: levelSummary)
            }
            .accessibilityIdentifier("server-logs-levels")
            .menuActionDismissBehavior(.disabled)

            Toggle("Color Code Log Levels", isOn: $model.colored)
                .accessibilityIdentifier("server-logs-colors")
            Toggle("Follow", isOn: Binding(
                get: { model.following },
                set: { model.setFollowing($0, store: store) }))
                .accessibilityIdentifier("server-logs-follow")
        }
    }

    private var levelSummary: String {
        if model.levels.isEmpty {
            return "All Levels"
        }
        return ServerLogLevel.allCases.filter { model.levels.contains($0) }.map(\.title).joined(separator: ", ")
    }

    private func row(_ entry: ServerLogEntry) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(entry.level.uppercased())
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(model.colored ? color(entry.level) : Color.primary)
                    .accessibilityIdentifier("server-log-level-\(entry.id)")
                    .accessibilityValue(model.colored ? "Color coded" : "Plain")
                Spacer()
                Text(entry.timestamp, format: .dateTime.month(.abbreviated).day().hour().minute().second())
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Text(verbatim: entry.message)
                .font(.system(.footnote, design: .monospaced))
                .textSelection(.enabled)
        }
        .padding(.vertical, 2)
    }

    private func color(_ level: String) -> Color {
        switch level {
        case "trace", "debug": .secondary
        case "info": .blue
        case "warn": .orange
        case "error": .red
        case "fatal": .purple
        default: .primary
        }
    }

    @ViewBuilder
    private var end: some View {
        if let error = model.errorMessage {
            Label(error, systemImage: "exclamationmark.triangle.fill")
                .foregroundStyle(.orange)
            if model.next == nil {
                Button("Retry") {
                    Task { await model.reload(store: store) }
                }
            }
        }
        if model.loading && !model.following {
            ProgressView()
                .frame(maxWidth: .infinity)
        }
        if !model.loading && model.entries.isEmpty && model.errorMessage == nil {
            Text(model.next == nil ? "No server logs match." : "No matching entries in this batch.")
                .foregroundStyle(.secondary)
        }
        if model.next != nil {
            Button("Load Older Logs") {
                Task { await model.loadOlder(store: store) }
            }
            .disabled(model.loading)
        } else if !model.loading && !model.entries.isEmpty {
            Text("Beginning of retained logs.")
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
    }
}

private struct ServerLogRotationView: View {
    @Environment(StatusStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Bindable var model: ServerLogsModel
    @State private var confirming = false

    var body: some View {
        Form {
            if !model.canView(store: store) {
                Text("Only an administrator can view or manage server logs.")
            } else {
                if let rotation = model.rotation {
                    Section {
                        LabeledContent("Maximum Size (MB)") {
                            TextField("Maximum Size (MB)", text: $model.sizeDraft)
                                .keyboardType(.numberPad)
                                .multilineTextAlignment(.trailing)
                                .accessibilityIdentifier("server-logs-size")
                        }
                        LabeledContent("Log Files to Keep") {
                            TextField("Log Files to Keep", text: $model.filesDraft)
                                .keyboardType(.numberPad)
                                .multilineTextAlignment(.trailing)
                                .accessibilityIdentifier("server-logs-files")
                        }
                    } footer: {
                        Text("The server starts a new log when the current one reaches this size (\(rotation.minimumSizeMB)–\(rotation.maximumSizeMB) MB). It keeps \(rotation.minimumFiles)–\(rotation.maximumFiles) logs, including the current one, and deletes older ones.")
                    }
                    .disabled(model.savingRotation)

                    Section {
                        Button(model.savingRotation ? "Saving…" : "Save Rotation") {
                            if model.reducesRetention {
                                confirming = true
                            } else {
                                Task { await model.saveRotation(store: store) }
                            }
                        }
                        .disabled(model.savingRotation || !model.rotationValid)
                        if model.rotationSaved {
                            Text("Log rotation saved.")
                                .foregroundStyle(.secondary)
                        }
                    }
                } else if model.rotationError == nil {
                    ProgressView()
                }

                if let error = model.rotationError {
                    Section {
                        Label(error, systemImage: "exclamationmark.triangle.fill")
                            .foregroundStyle(.orange)
                        if model.rotation == nil {
                            Button("Retry") {
                                Task { await model.loadRotation(store: store) }
                            }
                        }
                    }
                }
            }
        }
        .navigationTitle("Log Rotation")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("Done") { dismiss() }
            }
        }
        .confirmationDialog("Keep fewer log files?", isPresented: $confirming, titleVisibility: .visible) {
            Button("Save", role: .destructive) {
                Task { await model.saveRotation(store: store) }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("The server will delete the oldest log files beyond the new limit.")
        }
    }
}
