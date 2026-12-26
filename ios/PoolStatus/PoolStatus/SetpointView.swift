import PoolStatusCore
import SwiftUI

/// The pool and spa setpoints for the heater or the heat pump.
struct SetpointView: View {
    let device: HeatingDevice

    @Environment(StatusStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var drafts = SetpointDrafts()

    private var heating: HeatingStatus? { store.heating }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    ForEach(WaterBody.allCases) { water in
                        Stepper(value: binding(for: water), in: heating?.range ?? 65...104) {
                            LabeledContent {
                                Text("\(binding(for: water).wrappedValue)°F")
                                    .monospacedDigit()
                                    .foregroundStyle(.primary)
                            } label: {
                                Text(water.title)
                                if water == heating?.target {
                                    Text("Water is flowing here now")
                                }
                            }
                        }
                    }
                } footer: {
                    Text(explanation)
                }
                .disabled(!store.auth.canControl)
            }
            .navigationTitle("\(device.title) Setpoints")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") {
                        drafts.commit()
                        dismiss()
                    }
                }
            }
        }
        .presentationDetents([.medium, .large])
        .onDisappear {
            drafts.commit()
        }
    }

    private var explanation: String {
        var parts = [device == .heater1
            ? String(localized: "The heater heats the spa while the spa filter runs, and otherwise the pool while the filter runs in Pool or Spillover flow. Once that water reaches its setpoint it stops, and starts again when the water cools below it.")
            : String(localized: "The heat pump heats the spa while the spa filter runs, and otherwise the pool while the filter runs in Pool or Spillover flow. Once that water reaches its setpoint it stops, and starts again when the water cools below it.")]
        if store.auth.canControl {
            parts.append(String(localized: "Changes are saved when you close this sheet."))
        }
        if heating?.setpointsReachController == false {
            parts.append(String(localized: "For now the server keeps these setpoints itself; they aren’t read from or sent to the controller yet."))
        } else {
            parts.append(String(localized: "Saving writes each value through the controller’s Settings menu and can take up to a minute per body."))
        }
        if !store.auth.canControl {
            parts.append(String(localized: "Your account can see the setpoints but not change them."))
        }
        return parts.joined(separator: " ")
    }

    private func binding(for water: WaterBody) -> Binding<Int> {
        Binding(get: { drafts.value(store: store, device: device, water: water) ?? 80 },
                set: { drafts.set($0, device: device, water: water, store: store) })
    }
}
