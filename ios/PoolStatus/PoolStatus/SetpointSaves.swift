import Foundation
import Observation
import PoolStatusCore
import UIKit

/// Serializes setpoint writes made after leaving a temperature page.
@Observable
final class SetpointSaves {
    static let shared = SetpointSaves()

    struct Key: Hashable {
        let water: WaterBody
        let device: HeatingDevice
    }

    private struct Entry {
        let id = UUID()
        let store: StatusStore
        let key: Key
        var degrees: Int
        let token: String?
    }

    private var active: Entry?
    private var waiting: [Entry] = []
    @ObservationIgnored private var running = false

    func pending(store: StatusStore, device: HeatingDevice, water: WaterBody) -> Int? {
        let key = Key(water: water, device: device)
        let all = (active.map { [$0] } ?? []) + waiting
        return all.last { $0.store === store && $0.key == key }?.degrees
    }

    func value(store: StatusStore, device: HeatingDevice, water: WaterBody) -> Int? {
        pending(store: store, device: device, water: water) ?? store.heating?.setpoint(device, for: water)
    }

    func isPending(store: StatusStore, water: WaterBody) -> Bool {
        HeatingDevice.allCases.contains { pending(store: store, device: $0, water: water) != nil }
    }

    func submit(_ changes: [Key: Int], store: StatusStore, token: String?) {
        guard store.auth.canControl, let token, store.auth.credentials?.token == token else { return }
        // Stable order: water bodies as listed, heater before heat pump.
        for device in HeatingDevice.allCases {
            for water in WaterBody.allCases {
                let key = Key(water: water, device: device)
                guard let degrees = changes[key],
                      value(store: store, device: device, water: water) != degrees else { continue }
                if let index = waiting.firstIndex(where: { $0.store === store && $0.key == key && $0.token == token }) {
                    waiting[index].degrees = degrees
                } else {
                    waiting.append(Entry(store: store, key: key, degrees: degrees, token: token))
                }
            }
        }
        guard !running, !waiting.isEmpty else { return }
        running = true
        Task { await run() }
    }

    private func run() async {
        var background = UIBackgroundTaskIdentifier.invalid
        background = UIApplication.shared.beginBackgroundTask(withName: "Save setpoints") {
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

        var errors: [String] = []
        while !waiting.isEmpty {
            let entry = waiting.removeFirst()
            guard entry.store.auth.canControl,
                  entry.store.auth.credentials?.token == entry.token else { continue }
            active = entry
            do {
                try await entry.store.setSetpoints([entry.key.water: entry.degrees], device: entry.key.device)
            } catch {
                if !error.isCancellation && !errors.contains(error.localizedDescription) {
                    errors.append(error.localizedDescription)
                }
            }
            active = nil
        }
        if !errors.isEmpty {
            showErrors(errors)
        }
    }

    private func showErrors(_ errors: [String]) {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let windows = scenes.flatMap(\.windows)
        guard var controller = (windows.first(where: \.isKeyWindow) ?? windows.first)?.rootViewController else { return }
        while let presented = controller.presentedViewController {
            controller = presented
        }
        let alert = UIAlertController(
            title: String(localized: "Couldn’t save the setpoint"),
            message: errors.joined(separator: "\n"),
            preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: String(localized: "OK"), style: .default))
        controller.present(alert, animated: true)
    }
}

/// Holds the edits made during one visit, so leaving the page saves the latest values once.
@Observable
final class SetpointDrafts {
    var values: [SetpointSaves.Key: Int] = [:]
    @ObservationIgnored private var store: StatusStore?
    @ObservationIgnored private var token: String?

    func set(_ degrees: Int, device: HeatingDevice, water: WaterBody, store: StatusStore) {
        guard store.auth.canControl else { return }
        if values.isEmpty {
            self.store = store
            token = store.auth.credentials?.token
        }
        values[SetpointSaves.Key(water: water, device: device)] = degrees
    }

    func value(store: StatusStore, device: HeatingDevice, water: WaterBody) -> Int? {
        values[SetpointSaves.Key(water: water, device: device)]
            ?? SetpointSaves.shared.value(store: store, device: device, water: water)
    }

    func commit() {
        guard !values.isEmpty, let store else { return }
        let changes = values
        values = [:]
        self.store = nil
        SetpointSaves.shared.submit(changes, store: store, token: token)
    }
}
