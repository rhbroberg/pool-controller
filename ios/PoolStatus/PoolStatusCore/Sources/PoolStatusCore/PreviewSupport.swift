#if DEBUG
import Foundation

/// Keeps a sign-in in memory instead of in the keychain, for previews and tests.
public final class InMemoryCredentialStore: CredentialStore {
    public private(set) var saved: Credentials?

    public init(_ saved: Credentials? = nil) {
        self.saved = saved
    }

    public func load() -> Credentials? { saved }
    public func save(_ credentials: Credentials) { saved = credentials }
    public func delete() { saved = nil }
}

extension StatusStore {
    /// A store whose server answers from canned data, so previews show a working dashboard.
    public static func preview(role: AccountRole? = .user) -> StatusStore {
        StatusStore(serverAddress: "preview.local:3000",
                    defaults: UserDefaults(suiteName: "PoolStatusPreviews") ?? .standard,
                    session: previewSession,
                    credentials: InMemoryCredentialStore(role.map { Credentials(name: "preview", token: "preview", role: $0) }))
    }

    /// Requests through this reach a pretend pool server at any host but `PreviewServer.unreachableHost`:
    /// for previews, and for the UI tests, which can't count on a real server.
    public static var previewSession: URLSession { PreviewURLProtocol.session }
}

/// How the pretend server behaves, for tests that drive the app through it.
public nonisolated enum PreviewServer {
    /// Any account signs in with this password; any other is refused.
    public static let password = "secret"
    /// A token the server has stopped accepting, as after a password change elsewhere.
    public static let expiredToken = "expired"
    /// A host that never answers.
    public static let unreachableHost = "offline.test"

    /// The token signing in as `name` gets.
    public static func token(for name: String) -> String { "token-\(name)" }

    /// The guest in the pretend account list, whose link lets it in with `guestCode`.
    public static let guestName = "sunny-otter"
    public static let guestCode = "preview-guest-code"
    /// The link in that guest's QR code, at the pretend server `host`.
    public static func guestLink(host: String = "home.test:3000") -> String {
        "http://\(host)/join?name=\(guestName)&code=\(guestCode)"
    }

    /// Sets a task as PUT /tasks/{task} would, so a test can start from it.
    public static func setTask(_ task: String, on: Bool, readyAt: Date? = nil) {
        PreviewTasks.set(task, on: on, readyAt: readyAt)
    }
}

/// The pretend server's tasks, which PUT /tasks/{task} changes: a spa preheat starts at once
/// unless it's asked to be ready more than an hour from now, when it waits.
private nonisolated enum PreviewTasks {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var on = ["pool": false, "spaPreheat": false, "spaParty": false]
    nonisolated(unsafe) private static var readyAt: Date?
    private static let lead: TimeInterval = 3600

    static func set(_ task: String, on value: Bool, readyAt: Date?) {
        lock.withLock {
            switch (task, value) {
            case ("spaPreheat", true) where (readyAt?.timeIntervalSinceNow ?? 0) > lead:
                self.readyAt = readyAt
            case ("spaPreheat", false), ("spaParty", false):
                on["spaPreheat"] = false
                on["spaParty"] = false
                self.readyAt = nil
            case ("spaParty", true):
                on["spaPreheat"] = true
                on["spaParty"] = true
                self.readyAt = nil
            default:
                on[task] = value
                if task == "spaPreheat" {
                    self.readyAt = nil
                }
            }
        }
    }

    static func json() -> String {
        lock.withLock {
            let iso = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
            let scheduled = readyAt.map {
                #"{"readyAt":"\#(iso.format($0))","startAt":"\#(iso.format($0.addingTimeInterval(-lead)))","leadMinutes":60,"leadFrom":"rule","fromTemperature":82,"setpoint":102,"requestedBy":"preview"}"#
            } ?? "null"
            return #"{"pool":{"on":\#(on["pool"] ?? false)},"spaPreheat":{"on":\#(on["spaPreheat"] ?? false),"scheduled":\#(scheduled)},"spaParty":{"on":\#(on["spaParty"] ?? false)},"dark":true}"#
        }
    }
}

private nonisolated enum PreviewChlorinator {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var value = 70

    static func reply(setting percent: Int? = nil) -> (Int, String) {
        lock.withLock {
            if ProcessInfo.processInfo.arguments.contains("-uiTestChlorinatorFailure"), percent != nil {
                return (503, #"{"code":503,"message":"The controller did not save the chlorinator setpoint."}"#)
            }
            if let percent {
                guard (0...100).contains(percent), percent % 5 == 0 else {
                    return (400, #"{"code":400,"message":"invalid chlorinator setpoint"}"#)
                }
                value = percent
            }
            return (200, #"{"setpoint":\#(value),"minimum":0,"maximum":100,"step":5,"reachesController":true}"#)
        }
    }
}

private nonisolated enum PreviewServerLogs {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var size = 5
    nonisolated(unsafe) private static var files = 5
    nonisolated(unsafe) private static var latest = 120

    static func reply(method: String, path: String, query: [URLQueryItem], sent: Data?) -> (Int, String) {
        lock.withLock {
            func json(_ value: [String: Any]) -> (Int, String) {
                let data = (try? JSONSerialization.data(withJSONObject: value)) ?? Data()
                return (200, String(decoding: data, as: UTF8.self))
            }
            if path == "maintenance/logs/rotation" {
                if method == "PUT", let sent,
                   let fields = (try? JSONSerialization.jsonObject(with: sent)) as? [String: Int] {
                    size = fields["maxSizeMB"] ?? size
                    files = fields["maxFiles"] ?? files
                }
                return json(["maxSizeMB": size, "maxFiles": files, "minimumSizeMB": 1, "maximumSizeMB": 100,
                             "minimumFiles": 1, "maximumFiles": 20])
            }
            func value(_ name: String) -> String? { query.first { $0.name == name }?.value }
            let limit = value("limit").flatMap(Int.init) ?? 50
            let search = value("search")?.lowercased() ?? ""
            let levels = value("levels").map { Set($0.split(separator: ",").map(String.init)) } ?? []
            func entry(_ id: Int) -> [String: Any] {
                if id > 120 {
                    return ["id": String(id), "timestamp": "2026-12-27T12:00:00.000Z", "level": "info",
                            "message": "New server log \(id)"]
                }
                return ["id": String(id), "timestamp": "2026-12-27T11:00:00.000Z",
                        "level": id % 10 == 0 ? "error" : "info",
                        "message": id % 10 == 0 ? "Heater failure \(id)" : "Pump cycle \(id)"]
            }
            func matches(_ id: Int) -> Bool {
                let item = entry(id)
                let message = item["message"] as? String ?? ""
                let level = item["level"] as? String ?? ""
                return (search.isEmpty || message.lowercased().contains(search)) && (levels.isEmpty || levels.contains(level))
            }
            if let after = value("after").flatMap(Int.init) {
                if latest == 120 {
                    latest += 1
                }
                let found = (1...latest).filter { $0 > after && matches($0) }
                return json(["entries": found.reversed().map(entry), "next": NSNull(), "follow": String(latest),
                             "hasMore": false, "reset": false])
            }
            let before = value("before").flatMap(Int.init) ?? (latest + 1)
            let found = (1...latest).reversed().filter { $0 < before && matches($0) }
            let page = Array(found.prefix(limit))
            let next: Any = found.count > limit ? String(page[page.count - 1]) as Any : NSNull()
            return json(["entries": page.map(entry), "next": next, "follow": String(latest),
                         "hasMore": false, "reset": false])
        }
    }
}

private nonisolated enum PreviewDatabaseBackups {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var scheduled = true
    nonisolated(unsafe) private static var time = "04:00"
    nonisolated(unsafe) private static var keep = 14
    nonisolated(unsafe) private static var sequence = 2
    nonisolated(unsafe) private static var backups: [[String: Any]] = [entry(2), entry(1)]

    private static func entry(_ number: Int) -> [String: Any] {
        let day = String(format: "%02d", 20 + min(number, 9))
        let suffix = String(format: "%08x", number)
        return [
            "id": "pool-backup-202612\(day)T090000000Z-manual-\(suffix).ndjson.gz",
            "createdAt": "2026-12-\(day)T09:00:00.000Z",
            "kind": number == 2 ? "scheduled" : "manual",
            "sizeBytes": 2048 * number
        ]
    }

    static func reply(method: String, path: String, sent: Data?) -> (Int, String) {
        lock.withLock {
            func json(_ value: [String: Any], _ status: Int = 200) -> (Int, String) {
                let data = (try? JSONSerialization.data(withJSONObject: value)) ?? Data()
                return (status, String(decoding: data, as: UTF8.self))
            }
            let fields = sent.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any] ?? [:]
            func status() -> (Int, String) {
                json([
                    "settings": ["scheduled": scheduled, "time": time, "keep": keep,
                                 "timeZone": "America/New_York", "minimumKeep": 1, "maximumKeep": 365],
                    "nextRunAt": scheduled ? "2026-12-28T09:00:00.000Z" as Any : NSNull(),
                    "running": NSNull(), "lastError": NSNull(), "backups": backups
                ])
            }
            switch (method, path) {
            case ("GET", "maintenance/backups"):
                return status()
            case ("POST", "maintenance/backups"):
                sequence += 1
                let created = entry(sequence)
                backups.insert(created, at: 0)
                let removed = backups.dropFirst(keep).compactMap { $0["id"] as? String }
                backups = Array(backups.prefix(keep))
                return json(["backup": created, "removed": removed])
            case ("PUT", "maintenance/backups/settings"):
                scheduled = fields["scheduled"] as? Bool ?? scheduled
                time = fields["time"] as? String ?? time
                keep = fields["keep"] as? Int ?? keep
                backups = Array(backups.prefix(keep))
                return status()
            case ("POST", "maintenance/backups/restore"):
                return json(["restored": fields["id"] as? String ?? "", "signInRequired": false])
            case ("POST", "maintenance/backups/upload"):
                return json(["restored": "uploaded backup", "signInRequired": false])
            default:
                if path.hasSuffix("/download") {
                    return (200, "preview backup")
                }
                return json(["message": "not found"], 404)
            }
        }
    }
}

/// The pretend server's accounts: an admin, a guest yet to use its link, an operator, and an
/// archived guest; adding a guest or deleting the archived ones changes them.
private nonisolated enum PreviewAccounts {
    private static let lock = NSLock()
    private static let iso = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
    nonisolated(unsafe) private static var accounts: [String] = initial()
    nonisolated(unsafe) private static var guests = 0

    private static func at(_ days: Double) -> String { #""\#(iso.format(.now.addingTimeInterval(days * 86400)))""# }

    private static func initial() -> [String] {
        [
            #"{"email":"tester","role":"admin","methods":["password"],"guest":false,"createdAt":\#(at(-90)),"firstSignInAt":\#(at(-90)),"lastSignInAt":\#(at(0)),"expiresAt":null,"archivedAt":null}"#,
            #"{"email":"\#(PreviewServer.guestName)","role":"user","mustChangeCredentials":true,"methods":[],"guest":true,"setupCode":"\#(PreviewServer.guestCode)","createdAt":\#(at(-1)),"firstSignInAt":null,"lastSignInAt":null,"expiresAt":\#(at(6)),"archivedAt":null}"#,
            #"{"email":"neighbor","role":"viewer","methods":["password"],"guest":false,"createdAt":\#(at(-20)),"firstSignInAt":\#(at(-19)),"lastSignInAt":\#(at(-2)),"expiresAt":\#(at(30)),"archivedAt":null}"#,
            #"{"email":"brave-heron","role":"user","methods":["password"],"guest":true,"createdAt":\#(at(-14)),"firstSignInAt":\#(at(-13)),"lastSignInAt":\#(at(-8)),"expiresAt":\#(at(-7)),"archivedAt":\#(at(-7))}"#
        ]
    }

    static func list() -> String {
        lock.withLock { "[\(accounts.joined(separator: ","))]" }
    }

    static func addGuest() -> String {
        lock.withLock {
            guests += 1
            let guest = #"{"email":"cheerful-dolphin\#(guests == 1 ? "" : "-\(guests)")","role":"user","mustChangeCredentials":true,"methods":[],"guest":true,"setupCode":"new-guest-code","createdAt":\#(at(0)),"firstSignInAt":null,"lastSignInAt":null,"expiresAt":\#(at(7)),"archivedAt":null}"#
            accounts.append(guest)
            return guest
        }
    }

    static func deleteArchived() {
        lock.withLock {
            accounts.removeAll { !$0.contains(#""archivedAt":null"#) }
        }
    }
}

/// Answers the API's GET routes with plausible readings for an evening with the filter running
/// and the heater warming the pool, and signs anyone in with `PreviewServer.password`.
private nonisolated final class PreviewURLProtocol: URLProtocol, @unchecked Sendable {
    static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [PreviewURLProtocol.self]
        return URLSession(configuration: configuration)
    }()

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        guard let url = request.url else {
            return
        }
        guard url.host() != PreviewServer.unreachableHost else {
            client?.urlProtocol(self, didFailWithError: URLError(.cannotConnectToHost))
            return
        }
        let path = url.path().replacingOccurrences(of: "/\(StatusClient.apiPath)/", with: "")
        let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let (status, body) = Self.reply(method: request.httpMethod ?? "GET", path: path, query: query,
                                        token: request.value(forHTTPHeaderField: "x-auth"), sent: requestBody)
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil,
                                       headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    /// A URL loading system hands a protocol the body as a stream.
    private var requestBody: Data? {
        if let body = request.httpBody {
            return body
        }
        guard let stream = request.httpBodyStream else {
            return nil
        }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let count = stream.read(&buffer, maxLength: buffer.count)
            guard count > 0 else {
                break
            }
            data.append(buffer, count: count)
        }
        return data
    }

    private static let ok = #"{"message":"ok"}"#

    private static func reply(method: String, path: String, query: [URLQueryItem], token: String?,
                              sent: Data?) -> (Int, String) {
        if path == "maintenance/backups" || path.hasPrefix("maintenance/backups/") {
            let args = ProcessInfo.processInfo.arguments
            if args.contains("-uiTestViewer") || args.contains("-uiTestOperator") {
                return (403, #"{"message":"only an administrator can manage database backups"}"#)
            }
            return PreviewDatabaseBackups.reply(method: method, path: path, sent: sent)
        }
        if path == "maintenance/logs" || path == "maintenance/logs/rotation" {
            let args = ProcessInfo.processInfo.arguments
            if args.contains("-uiTestViewer") || args.contains("-uiTestOperator") {
                return (403, #"{"message":"only an administrator can view or manage server logs"}"#)
            }
            return PreviewServerLogs.reply(method: method, path: path, query: query, sent: sent)
        }
        switch (method, path) {
        case ("POST", "users/login"):
            let fields = sent.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: String] ?? [:]
            let name = fields["email"] ?? ""
            guard fields["password"] == PreviewServer.password else {
                return (401, #"{"message":"incorrect name or password"}"#)
            }
            return (200, #"{"email":"\#(name)","token":"\#(PreviewServer.token(for: name))","role":"admin"}"#)
        case ("GET", "users/me"):
            guard let token, token != PreviewServer.expiredToken else {
                return (401, #"{"message":"sign in again"}"#)
            }
            let name = token.hasPrefix("token-") ? String(token.dropFirst("token-".count)) : "preview"
            let role = ProcessInfo.processInfo.arguments.contains("-uiTestViewer") ? "viewer"
                : ProcessInfo.processInfo.arguments.contains("-uiTestOperator") ? "user"
                : name == PreviewServer.guestName ? "user" : "admin"
            return (200, #"{"email":"\#(name)","role":"\#(role)"}"#)
        case ("POST", "users/login/guest"):
            let fields = sent.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: String] ?? [:]
            guard fields["email"] == PreviewServer.guestName, fields["code"] == PreviewServer.guestCode else {
                return (401, #"{"message":"that guest link isn’t valid"}"#)
            }
            return (200, #"{"email":"\#(PreviewServer.guestName)","token":"setup-\#(PreviewServer.guestName)","role":"user","mustChangeCredentials":true,"methods":[]}"#)
        case ("PUT", "users/me/credentials"):
            let fields = sent.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: String] ?? [:]
            let name = fields["email"] ?? ""
            let role = name == PreviewServer.guestName ? "user" : "admin"
            return (200, #"{"email":"\#(name)","token":"\#(PreviewServer.token(for: name))","role":"\#(role)","methods":["password"]}"#)
        case ("GET", "users"):
            return (200, PreviewAccounts.list())
        case ("POST", "users/guests"):
            return (200, PreviewAccounts.addGuest())
        case ("DELETE", "users/archived"):
            PreviewAccounts.deleteArchived()
            return (200, ok)
        case ("GET", "chlorinator"):
            return PreviewChlorinator.reply()
        case ("PUT", _) where path.hasPrefix("chlorinator/setpoint/"):
            guard let percent = Int(path.dropFirst("chlorinator/setpoint/".count)) else {
                return (400, #"{"code":400,"message":"invalid chlorinator setpoint"}"#)
            }
            return PreviewChlorinator.reply(setting: percent)
        case ("GET", "tasks"):
            return (200, PreviewTasks.json())
        case ("PUT", _) where path.hasPrefix("tasks/"):
            let fields = sent.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any] ?? [:]
            let readyAt = (fields["readyAt"] as? String).flatMap { try? iso.parse($0) }
            PreviewTasks.set(String(path.dropFirst("tasks/".count)), on: fields["on"] as? Bool ?? false, readyAt: readyAt)
            return (200, PreviewTasks.json())
        case ("GET", _):
            return body(for: path, query: query).map { (200, $0) } ?? (404, #"{"message":"not in the preview"}"#)
        default:
            return (200, ok)
        }
    }

    private static let iso = Date.ISO8601FormatStyle(includingFractionalSeconds: true)

    private static func body(for path: String, query: [URLQueryItem]) -> String? {
        let now = iso.format(.now)
        switch path {
        case "auth/providers":
            // public; how the app finds a pool server once /system/info needs a signed-in account
            return #"{"passwordSignIn":true,"providers":[]}"#
        case "system/info":
            return #"{"service":"pool-controller","version":"1.0.0","apiVersion":"1.0.0","commit":"preview","startedAt":"\#(now)"}"#
        case "status":
            let readings: [(String, String, Double)] = [
                ("filter", "status", 1), ("pool", "status", 1), ("spa", "status", 0), ("spillover", "status", 0),
                ("aux14", "status", 0), ("heater1", "status", 1), ("heater1 mode", "status", 1),
                ("valve4", "status", 0), ("lights", "status", 1), ("aux3", "status", 0), ("aux5", "status", 0),
                ("superchlorinate", "status", 0), ("check system", "status", 0),
                ("pool temp", "info", 81), ("spa temp", "info", 97), ("ambient", "info", 64), ("salt", "info", 3200)
            ]
            let entries = readings.map { #"{"name":"\#($0.0)","category":"\#($0.1)","value":\#($0.2),"timestamp":"\#(now)"}"# }
            return "[\(entries.joined(separator: ","))]"
        case "heating":
            return """
            {"target":"pool","minimum":65,"maximum":104,"setpointsReachController":true,
             "setpoints":{"pool":{"heater1":84,"heatpump":82},"spa":{"heater1":102,"heatpump":100}},
             "devices":{"heater1":{"enabled":true,"heating":true,"callingForHeat":true,"body":"pool","setpoint":84,"temperature":81},
                        "heatpump":{"enabled":false,"heating":false,"callingForHeat":false,"body":"pool","setpoint":82,"temperature":81}}}
            """
        case "weather":
            return """
            {"configured":true,"location":{"zipCode":"32801","placeName":"Orlando, FL"},
             "today":{"date":"2026-11-09","high":84,"low":68,"condition":"partly-cloudy","weatherCode":2,"precipitationProbability":20,
                      "sunrise":"\(now)","sunset":"\(now)"},
             "fetchedAt":"\(now)","stale":false}
            """
        case "panel/display":
            return #"{"lines":["  Pool Temp  81°F   ","  Heater1 Auto Ctrl "],"blinking":[[],[]],"timestamp":"\#(now)"}"#
        case "events/users":
            return #"["preview"]"#
        case "events":
            let events = [("1", "action", "preview", "Turned the lights on"),
                          ("2", "status", nil, "Heater1 on"),
                          ("3", "status", nil, "Filter on")]
            let entries = events.enumerated().map { index, event in
                let time = iso.format(.now.addingTimeInterval(Double(-index) * 600))
                let user = event.2.map { "\"\($0)\"" } ?? "null"
                return #"{"id":"\#(event.0)","timestamp":"\#(time)","type":"\#(event.1)","user":\#(user),"summary":"\#(event.3)"}"#
            }
            return #"{"events":[\#(entries.joined(separator: ","))],"next":null}"#
        case "history":
            return history(query)
        case "history/availability":
            // every day of the last two months but a few
            let calendar = Calendar.current
            let days = (0..<60).filter { $0 % 9 != 4 }.compactMap { offset -> String? in
                guard let day = calendar.date(byAdding: .day, value: -offset, to: .now) else {
                    return nil
                }
                let parts = calendar.dateComponents([.year, .month, .day], from: day)
                return String(format: #"{"date":"%04d-%02d-%02d","readings":40}"#, parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
            }
            return #"{"timeZone":"\#(TimeZone.current.identifier)","earliest":null,"days":[\#(days.joined(separator: ","))]}"#
        case "system/settings":
            return #"{"timeZone":"\#(TimeZone.current.identifier)","timeZoneSource":"system","detectedTimeZone":"\#(TimeZone.current.identifier)","rawRetentionDays":365,"minimumRetentionDays":7,"maximumRetentionDays":3650,"heatingEstimateDisplay":"remaining","heatingRules":{"pool":{"heater":1,"heatPump":0.5},"spa":{"heater":20,"heatPump":4}},"preheatMarginMinutes":15}"#
        case "heating/model":
            // the pool learned, except the heater; the spa without enough windows
            return #"{"model":{"id":"preview","createdAt":"\#(now)","createdBy":"preview","range":{"from":"2019-06-06T17:34:18.937Z","to":"2026-01-01T00:00:00.000Z"},"timeZone":"\#(TimeZone.current.identifier)","bodies":{"pool":{"available":true,"heater":null,"heatPump":{"base":0.55,"slope":0,"referenceAirTemperature":60,"minimumAirTemperature":null},"loss":0.012,"solar":0.41,"windows":{"heater":3,"heatpump":404,"both":60,"cooling":1061,"total":1528},"rSquared":0.45,"rmse":0.34,"notes":["the windows with the heater on show no warming from it, so how fast it heats is not known"]},"spa":{"available":false,"reason":"needs at least 5 windows; has 1","windows":{"heater":0,"heatpump":0,"both":1,"cooling":0,"total":1}}}},"defaultRange":{"from":"2019-06-06T17:34:18.937Z","to":"2026-01-01T00:00:00.000Z"}}"#
        case "system/jobs":
            let finished = iso.format(.now.addingTimeInterval(-240))
            return """
            [{"name":"rollups","description":"summarizes history","intervalSeconds":300,"scheduled":true,"running":false,"nextRunAt":null,
              "lastStartedAt":"\(finished)","lastFinishedAt":"\(finished)","lastDurationMs":412,"lastResult":"ok","lastError":null,
              "lastSummary":"rolled up 1 hours and 0 days","runs":12},
             {"name":"retention","description":"removes old raw history","intervalSeconds":21600,"scheduled":true,"running":false,"nextRunAt":null,
              "lastStartedAt":"\(finished)","lastFinishedAt":"\(finished)","lastDurationMs":38,"lastResult":"ok","lastError":null,
              "lastSummary":"removed 0 events","runs":2}]
            """
        default:
            return nil
        }
    }

    /// Smooth made-up series across the window asked for.
    private static func history(_ query: [URLQueryItem]) -> String? {
        func value(_ name: String) -> String? { query.first { $0.name == name }?.value }
        guard let names = value("names")?.split(separator: ","), let fromText = value("from"), let toText = value("to"),
              let from = try? iso.parse(fromText), let to = try? iso.parse(toText) else {
            return nil
        }
        let step = max(3600, to.timeIntervalSince(from) / 200)
        let times = stride(from: from.timeIntervalSinceReferenceDate, through: to.timeIntervalSinceReferenceDate, by: step)
            .map { Date(timeIntervalSinceReferenceDate: $0) }
        let series = names.map { name -> String in
            let points = times.compactMap { time -> String? in
                let hour = Calendar.current.component(.hour, from: time)
                let wave = sin(Double(hour) / 24 * 2 * .pi)
                let v: Double? = switch name {
                case "pool temp": 80 + 2 * wave
                case "spa temp": 98 + wave
                case "ambient": 62 + 8 * wave
                case "salt": 3200 + 50 * wave
                case "filter": (8..<20).contains(hour) ? 1 : 0
                case "heater1", "heating:pool:heater1": (17..<20).contains(hour) ? 1 : 0
                case "heating:pool:valve4": (12..<15).contains(hour) ? 1 : 0
                case "aux14": (19..<21).contains(hour) ? 1 : 0
                default: nil
                }
                return v.map { #"{"t":"\#(iso.format(time))","v":\#($0)}"# }
            }
            return #"{"name":"\#(name)","before":null,"points":[\#(points.joined(separator: ","))]}"#
        }
        return #"{"from":"\#(fromText)","to":"\#(toText)","earliest":"\#(fromText)","series":[\#(series.joined(separator: ","))]}"#
    }
}
#endif
