import Foundation
import Testing
@testable import PoolStatusCore

@Suite("Chlorinator")
struct ChlorinatorTests {
    private nonisolated static func json(_ value: Int?) -> String {
        #"{"setpoint":\#(value.map(String.init) ?? "null"),"minimum":0,"maximum":100,"step":5,"reachesController":true}"#
    }

    private static func admin() -> InMemoryCredentialStore {
        InMemoryCredentialStore(Credentials(name: "admin", token: "token", role: .admin))
    }

    @Test("only administrators can change the chlorinator", arguments: [AccountRole.user, .viewer])
    func nonAdministratorsCannotWrite(role: AccountRole) async {
        let server = StubServer { _, path, _ in
            switch path {
            case "status": .ok("[]")
            case "chlorinator": .ok(Self.json(70))
            default: .status(404)
            }
        }
        let store = server.makeStore(credentials: InMemoryCredentialStore(
            Credentials(name: "tester", token: "token", role: role)))
        await store.refresh()
        #expect(store.chlorinator?.setpoint == 70)
        do {
            try await store.setChlorinator(50)
            Issue.record("a non-administrator changed the chlorinator")
        } catch {
            #expect(error as? AuthError == .forbidden(.changeSetpoints))
        }
        #expect(server.requests.filter { $0.hasPrefix("PUT ") }.isEmpty)
    }

    @Test("reads, writes and receives live chlorinator values", arguments: [0, 5, 65, 100])
    func readAndWrite(percent: Int) async throws {
        let value = Shared<Int?>(70)
        let server = StubServer { method, path, _ in
            if path == "status" { return .ok("[]") }
            if method == "GET", path == "chlorinator" { return .ok(Self.json(value.value)) }
            if method == "PUT", path.hasPrefix("chlorinator/setpoint/") {
                value.value = Int(path.split(separator: "/").last ?? "")
                return .ok(Self.json(value.value))
            }
            return .status(404)
        }
        let store = server.makeStore(credentials: Self.admin())
        await store.refresh()
        #expect(store.chlorinator?.setpoint == 70)
        #expect(store.chlorinator?.minimum == 0)
        #expect(store.chlorinator?.maximum == 100)
        #expect(store.chlorinator?.step == 5)

        try await store.setChlorinator(percent)
        #expect(store.chlorinator?.setpoint == percent)
        #expect(server.requests.filter { $0.hasPrefix("PUT ") } == ["PUT chlorinator/setpoint/\(percent)"])

        let update = try #require(LiveUpdate(name: "chlorinator", payload: Data(Self.json(35).utf8)))
        await MainActor.run { store.apply(update) }
        #expect(store.chlorinator?.setpoint == 35)
    }

    @Test("distinguishes an unknown value from an older server")
    func unknownAndUnsupported() async {
        let supported = Shared(true)
        let server = StubServer { _, path, _ in
            switch path {
            case "status": .ok("[]")
            case "chlorinator": supported.value ? .ok(Self.json(nil)) : .status(404)
            default: .status(404)
            }
        }
        let store = server.makeStore(credentials: Self.admin())
        await store.refresh()
        #expect(store.chlorinator != nil)
        #expect(store.chlorinator?.setpoint == nil)

        supported.value = false
        await store.refresh()
        #expect(store.chlorinator == nil)
        #expect(store.connection == .connected)
        #expect(LiveUpdate(name: "chlorinator", payload: Data("{}".utf8)) == nil)
    }

    @Test("a failed write leaves the previous value and reports the error")
    func failedWrite() async {
        let server = StubServer { method, path, _ in
            switch (method, path) {
            case ("GET", "status"): .ok("[]")
            case ("GET", "chlorinator"): .ok(Self.json(70))
            case ("PUT", _): .status(503, message: "panel silent")
            default: .status(404)
            }
        }
        let store = server.makeStore(credentials: Self.admin())
        await store.refresh()
        await #expect(throws: (any Error).self) {
            try await store.setChlorinator(50)
        }
        #expect(store.chlorinator?.setpoint == 70)
    }
}
