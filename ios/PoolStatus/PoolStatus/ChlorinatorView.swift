import Foundation
import Observation
import PoolStatusCore
import SwiftUI
import UIKit

/// Saves the chlorinator setpoint after the user leaves its sheet.
@Observable
final class ChlorinatorSaves {
    static let shared = ChlorinatorSaves()

    private struct Entry {
        let store: StatusStore
        let percent: Int
        let token: String
    }

    private var active: Entry?
    private var waiting: [Entry] = []
    @ObservationIgnored private var running = false

    func pending(store: StatusStore) -> Int? {
        if let next = waiting.last(where: { $0.store === store }) {
            return next.percent
        }
        if let active, active.store === store {
            return active.percent
        }
        return nil
    }

    func value(store: StatusStore) -> Int? {
        pending(store: store) ?? store.chlorinator?.setpoint
    }

    func submit(_ percent: Int, store: StatusStore, token: String?) {
        guard store.auth.isAdmin, let token, store.auth.credentials?.token == token,
              value(store: store) != percent else { return }
        waiting.removeAll { $0.store === store }
        waiting.append(Entry(store: store, percent: percent, token: token))
        guard !running else { return }
        running = true
        Task { await run() }
    }

    private func run() async {
        var background = UIBackgroundTaskIdentifier.invalid
        background = UIApplication.shared.beginBackgroundTask(withName: "Save chlorinator setpoint") {
            if background != .invalid {
                UIApplication.shared.endBackgroundTask(background)
                background = .invalid
            }
        }
        defer {
            running = false
            if background != .invalid {
                UIApplication.shared.endBackgroundTask(background)
                background = .invalid
            }
        }

        while !waiting.isEmpty {
            let entry = waiting.removeFirst()
            guard entry.store.auth.isAdmin,
                  entry.store.auth.credentials?.token == entry.token else { continue }
            active = entry
            do {
                try await entry.store.setChlorinator(entry.percent)
            } catch {
                await entry.store.refresh()
                if !error.isCancellation {
                    showError(error.localizedDescription)
                }
            }
            active = nil
        }
    }

    private func showError(_ message: String) {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let windows = scenes.flatMap(\.windows)
        guard var controller = (windows.first(where: \.isKeyWindow) ?? windows.first)?.rootViewController else { return }
        while let presented = controller.presentedViewController {
            controller = presented
        }
        let alert = UIAlertController(
            title: String(localized: "Couldn’t save the chlorinator setpoint"),
            message: message,
            preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: String(localized: "OK"), style: .default))
        // The save starts when the sheet closes; wait until that sheet has finished dismissing.
        if controller.isBeingDismissed || controller.transitionCoordinator != nil {
            if let coordinator = controller.transitionCoordinator,
               coordinator.animate(alongsideTransition: nil, completion: { [weak self] _ in
                   self?.showError(message)
               }) {
                return
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in
                self?.showError(message)
            }
            return
        }
        controller.present(alert, animated: true)
    }
}

@Observable
final class ChlorinatorDraft {
    var value: Int?
    @ObservationIgnored private var store: StatusStore?
    @ObservationIgnored private var token: String?

    func set(_ percent: Int, store: StatusStore) {
        guard store.auth.isAdmin else { return }
        if value == nil {
            self.store = store
            token = store.auth.credentials?.token
        }
        value = min(100, max(0, Int((Double(percent) / 5).rounded()) * 5))
    }

    func commit() {
        guard let value, let store else { return }
        self.value = nil
        self.store = nil
        ChlorinatorSaves.shared.submit(value, store: store, token: token)
    }
}

struct ChlorinatorView: View {
    @Environment(StatusStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var draft = ChlorinatorDraft()

    private var current: Int? {
        draft.value ?? ChlorinatorSaves.shared.value(store: store)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    if let current {
                        Stepper(value: Binding(get: { self.current ?? current },
                                               set: { draft.set($0, store: store) }),
                                in: 0...100, step: 5) {
                            LabeledContent("Pool Chlorinator") {
                                Text("\(current)%")
                                    .monospacedDigit()
                                    .foregroundStyle(.primary)
                            }
                        }
                        .disabled(!store.auth.isAdmin)
                        Slider(value: Binding(get: { Double(self.current ?? current) },
                                              set: { draft.set(Int($0.rounded()), store: store) }),
                               in: 0...100, step: 5)
                            .tint(.teal)
                            .disabled(!store.auth.isAdmin)
                            .accessibilityLabel("Chlorinator output")
                            .accessibilityValue("\(current)%")
                    } else {
                        LabeledContent("Pool Chlorinator", value: "—")
                        if store.auth.isAdmin {
                            Slider(value: Binding(get: { Double(self.current ?? 0) },
                                                  set: { draft.set(Int($0.rounded()), store: store) }),
                                   in: 0...100, step: 5)
                                .tint(.teal)
                                .accessibilityLabel("Chlorinator output")
                        }
                    }
                } footer: {
                    Text(explanation)
                }
            }
            .navigationTitle("Chlorinator Setpoint")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") {
                        draft.commit()
                        dismiss()
                    }
                }
            }
        }
        .presentationDetents([.medium, .large])
        .onDisappear {
            draft.commit()
        }
    }

    private var explanation: String {
        var parts = [String(localized: "The pool chlorinator’s normal output. Super Chlorinate runs at full output until its cycle ends.")]
        if current == nil {
            parts.append(store.chlorinator?.reachesController == true
                ? String(localized: "The server hasn’t read the chlorinator setpoint from the controller yet.")
                : String(localized: "No chlorinator setpoint has been set."))
        }
        if store.auth.isAdmin {
            parts.append(String(localized: "Changes are saved when you close this sheet."))
        }
        if store.chlorinator?.reachesController == false {
            parts.append(String(localized: "For now the server keeps this setpoint itself; it isn’t read from or sent to the controller yet."))
        } else {
            parts.append(String(localized: "Saving writes the value through the controller’s Settings menu and can take up to a minute."))
        }
        if !store.auth.isAdmin {
            parts.append(String(localized: "Only an administrator can change the chlorinator setpoint."))
        }
        return parts.joined(separator: " ")
    }
}
