import Foundation

public nonisolated enum StatusClientError: LocalizedError {
    case invalidAddress(String)
    case badResponse
    case unauthorized(message: String?)
    case server(code: Int, message: String?)

    public var errorDescription: String? {
        switch self {
        case .invalidAddress(let address): String(localized: "“\(address)” is not a valid server address.", bundle: .module)
        case .badResponse: String(localized: "The server sent a response that isn’t HTTP.", bundle: .module)
        case .unauthorized(let message): message?.capitalizingFirstLetter ?? String(localized: "The server wants you to sign in.", bundle: .module)
        case .server(let code, let message): message?.capitalizingFirstLetter ?? String(localized: "The server returned HTTP \(code).", bundle: .module)
        }
    }
}

nonisolated extension Error {
    /// The request was cancelled, as when the view that asked went away; not worth reporting.
    public var isCancellation: Bool {
        self is CancellationError || (self as? URLError)?.code == .cancelled
    }
}

/// How a server identifies itself; only a pool controller server says `poolService`.
public nonisolated struct SystemInfo: Decodable, Sendable {
    public static let poolService = "pool-controller"

    public let service: String
    public let version: String
    /// The REST API version; nil from a server too old to say.
    public let apiVersion: String?
    /// The short git commit the server was built from, ending in -dirty if it had uncommitted
    /// changes; nil from a server too old to say.
    public let commit: String?
    public let startedAt: Date

    /// The builds in use: this app, the pool server, and the API version it serves; a dash for
    /// any not known, as from a server that is down or too old to say.
    public static func aboutLine(appCommit: String?, server: SystemInfo?) -> String {
        let app = appCommit ?? "—"
        let commit = server?.commit ?? "—"
        let api = server?.apiVersion ?? "—"
        return String(localized: "App \(app) · Server \(commit) · API \(api)", bundle: .module)
    }
}

/// The pool server's REST API. Requests, and decoding their answers, run off the main actor.
public nonisolated struct StatusClient: Sendable {
    /// The server mounts every route under the Swagger `basePath`.
    public static let apiPath = "rhbroberg/pool-api/1.0.0"
    public static let defaultTimeout: TimeInterval = 10

    /// Reads the server's ISO 8601 dates, with or without fractional seconds; also epoch
    /// milliseconds/seconds, in case a live push serializes a Date as a number.
    public static let decoder: JSONDecoder = {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            let container = try decoder.singleValueContainer()
            if let text = try? container.decode(String.self) {
                if let date = try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(text) {
                    return date
                }
                return try Date.ISO8601FormatStyle().parse(text)
            }
            let value = try container.decode(Double.self)
            // JS Date / Mongo often use milliseconds; values below that threshold are seconds
            let seconds = value > 1_000_000_000_000 ? value / 1000 : value
            return Date(timeIntervalSince1970: seconds)
        }
        return decoder
    }()

    public let serverAddress: String
    public let session: URLSession
    /// Sent as `x-auth` on every request unless a method passes its own token. The store sets this
    /// from the signed-in account so reads and the live socket share one place for credentials.
    public let token: String?

    public init(serverAddress: String, session: URLSession = .shared, token: String? = nil) {
        self.serverAddress = serverAddress
        self.session = session
        self.token = token
    }

    // MARK: Status

    public func fetchStatus() async throws -> [StatusReading] {
        try await send(.get, "status")
    }

    /// Build and uptime; needs a signed-in account, like every other read.
    public func fetchSystemInfo(timeout: TimeInterval) async throws -> SystemInfo {
        try await send(.get, "system/info", timeout: timeout)
    }

    public func fetchHeating() async throws -> HeatingStatus {
        try await send(.get, "heating")
    }

    public func fetchChlorinator() async throws -> ChlorinatorStatus {
        try await send(.get, "chlorinator")
    }

    public func setChlorinator(_ percent: Int, token: String) async throws -> ChlorinatorStatus {
        try await send(.put, "chlorinator/setpoint/\(percent)", token: token, timeout: 150)
    }

    public func fetchWeather() async throws -> WeatherReport {
        try await send(.get, "weather")
    }

    public func fetchPanelDisplay() async throws -> PanelDisplay {
        try await send(.get, "panel/display")
    }

    /// Readings for each name from `from` up to `to`, plus each one's value as the window opens.
    /// A series with more than `maxPoints` readings comes back as buckets at least `resolution`
    /// seconds long.
    public func fetchHistory(names: [ReadingName], from: Date, to: Date, maxPoints: Int? = nil,
                             resolution: Int? = nil) async throws -> HistoryResponse {
        var query = [
            URLQueryItem(name: "names", value: names.map(\.rawValue).joined(separator: ",")),
            URLQueryItem(name: "from", value: Self.iso.format(from)),
            URLQueryItem(name: "to", value: Self.iso.format(to))
        ]
        if let maxPoints {
            query.append(URLQueryItem(name: "maxPoints", value: String(maxPoints)))
        }
        if let resolution {
            query.append(URLQueryItem(name: "resolution", value: String(resolution)))
        }
        return try await send(.get, "history", query: query)
    }

    /// Which days between `from` and `to` have the named readings, or any water temperature or
    /// salt reading when `names` is empty.
    public func fetchAvailability(from: Date, to: Date, names: [ReadingName] = []) async throws -> HistoryAvailability {
        var query = [
            URLQueryItem(name: "from", value: Self.iso.format(from)),
            URLQueryItem(name: "to", value: Self.iso.format(to))
        ]
        if !names.isEmpty {
            query.append(URLQueryItem(name: "names", value: names.map(\.rawValue).joined(separator: ",")))
        }
        return try await send(.get, "history/availability", query: query)
    }

    private static let iso = Date.ISO8601FormatStyle(includingFractionalSeconds: true)

    /// One page of the event log; pass the previous page's `next` as `cursor` for the following one.
    public func fetchEvents(types: [String], user: String?, cursor: String?, ascending: Bool, limit: Int) async throws -> EventPage {
        var query = [
            URLQueryItem(name: "types", value: types.joined(separator: ",")),
            URLQueryItem(name: "order", value: ascending ? "asc" : "desc"),
            URLQueryItem(name: "limit", value: String(limit))
        ]
        if let user {
            query.append(URLQueryItem(name: "user", value: user))
        }
        if let cursor {
            query.append(URLQueryItem(name: "cursor", value: cursor))
        }
        return try await send(.get, "events", query: query)
    }

    /// Every account with a recorded action.
    public func fetchEventUsers() async throws -> [String] {
        try await send(.get, "events/users")
    }

    // MARK: Control

    /// Asks the server to press the device's button if it isn't already in `on` state.
    /// The controller confirms the change on a later status frame.
    public func setDevice(_ name: ReadingName, on: Bool, token: String) async throws {
        try await perform(.put, "devices/\(Self.pathComponent(name.rawValue))/\(on)", token: token)
    }

    /// Asks the server to step the water flow to `mode`; it presses the spillover key until the
    /// controller reports that mode.
    public func setWaterMode(_ mode: WaterMode, token: String) async throws {
        try await perform(.put, "water/mode/\(mode.rawValue)", token: token)
    }

    /// Whether each task is on, and a spa preheat waiting for its time.
    public func fetchTasks() async throws -> TaskStatus {
        try await send(.get, "tasks")
    }

    /// Turns a task on or off; a spa preheat with `readyAt` waits until it must start to be
    /// ready by then. Answers with the tasks as they are once the switches are asked for.
    public func setTask(_ task: PoolTask, on: Bool, readyAt: Date? = nil, token: String) async throws -> TaskStatus {
        try await send(.put, "tasks/\(task.rawValue)", token: token, body: TaskChange(on: on, readyAt: readyAt))
    }

    /// Sets the temperature `device` drives `body` toward. A live panel walks the Settings menu,
    /// which often needs a minute; the default 10s timeout is too short for that.
    public func setSetpoint(_ degrees: Int, device: HeatingDevice, body: WaterBody, token: String) async throws {
        _ = try await fetchData(.put, "heating/setpoints/\(body.rawValue)/\(device.rawValue)/\(degrees)",
                                token: token, timeout: 150)
    }

    /// Queues one press of a panel key; the server sends it on the next controller ping.
    public func pressPanelKey(_ key: PanelKey, token: String) async throws {
        try await perform(.put, "panel/keys/\(key.rawValue)", token: token)
    }

    // MARK: Signing in

    public func signIn(name: String, password: String) async throws -> SignInResult {
        try await send(.post, "users/login", body: CredentialsBody(email: name, password: password))
    }

    /// Renames the signed-in account and sets its password; returns a new token, since the
    /// old one stops working.
    public func changeCredentials(name: String, password: String, token: String) async throws -> SignInResult {
        try await send(.put, "users/me/credentials", token: token, body: CredentialsBody(email: name, password: password))
    }

    /// The signed-in account and its current role.
    public func fetchAccount(token: String) async throws -> AccountInfo {
        try await send(.get, "users/me", token: token)
    }

    /// Ends this token's session on the server.
    public func signOut(token: String) async throws {
        try await perform(.delete, "users/me/token", token: token)
    }

    // MARK: Administration

    /// Every account, archived ones too, which an older server leaves out or doesn't have.
    public func listAccounts(token: String) async throws -> [AccountInfo] {
        try await send(.get, "users", query: [URLQueryItem(name: "archived", value: "include")], token: token)
    }

    public func createAccount(name: String, password: String, role: AccountRole, expiresAt: Date? = nil,
                              token: String) async throws -> AccountInfo {
        try await send(.post, "users", token: token,
                       body: NewAccountBody(email: name, password: password, role: role,
                                            expiresAt: expiresAt.flatMap { AccountExpiry.at($0).serverValue }))
    }

    /// An operator with a generated name and a one-time code for its link and QR code.
    public func createGuest(expiry: AccountExpiry, token: String) async throws -> AccountInfo {
        try await send(.post, "users/guests", token: token, body: GuestBody(expiresAt: expiry.serverValue))
    }

    /// Changes another account's role or expiry, resets its password, or any of them.
    public func updateAccount(_ name: String, role: AccountRole? = nil, password: String? = nil, expiry: AccountExpiry? = nil,
                              token: String) async throws -> AccountInfo {
        try await send(.put, "users/\(Self.pathComponent(name))", token: token,
                       body: AccountChanges(role: role, password: password, expiry: expiry))
    }

    public func deleteAccount(_ name: String, token: String) async throws {
        try await perform(.delete, "users/\(Self.pathComponent(name))", token: token)
    }

    /// Removes every archived account.
    public func deleteArchivedAccounts(token: String) async throws {
        try await perform(.delete, "users/archived", token: token)
    }

    /// Signs a guest in with the code from its link; the token is only good for choosing a
    /// password, which `changeCredentials` does.
    public func signInAsGuest(name: String, code: String) async throws -> SignInResult {
        try await send(.post, "users/login/guest", body: GuestCodeBody(email: name, code: code))
    }

    // MARK: Sign-in services

    /// What the sign-in form offers; needs no account. Also how LAN discovery finds a pool
    /// server once `/system/info` requires sign-in.
    public func fetchSignInChoices(timeout: TimeInterval = defaultTimeout) async throws -> SignInChoices {
        try await send(.get, "auth/providers", timeout: timeout)
    }

    /// Where a web authentication session starts signing in with a service; it ends at
    /// `poolstatus://signin`.
    public func signInURL(provider: String) throws -> URL {
        try url(for: "auth/\(Self.pathComponent(provider))/start", query: [URLQueryItem(name: "client", value: "ios")])
    }

    /// Trades the ticket a sign-in through a service came back with for a token.
    public func signIn(ticket: String) async throws -> SignInResult {
        try await send(.post, "users/login/external", body: TicketBody(ticket: ticket))
    }

    /// Where a web authentication session goes to add the service to the signed-in account.
    public func linkIdentityURL(provider: String, token: String) async throws -> URL {
        let link: LinkResponse = try await send(.post, "users/me/identities/\(Self.pathComponent(provider))", token: token,
                                                body: LinkBody(client: "ios"))
        guard let url = URL(string: link.url) else {
            throw StatusClientError.badResponse
        }
        return url
    }

    public func unlinkIdentity(provider: String, token: String) async throws -> AccountInfo {
        try await send(.delete, "users/me/identities/\(Self.pathComponent(provider))", token: token)
    }

    public func listRequests(token: String) async throws -> [AccessRequest] {
        try await send(.get, "users/requests", token: token)
    }

    /// Creates the person's account with `role`.
    public func approveRequest(_ id: String, role: AccountRole, token: String) async throws -> AccountInfo {
        try await send(.post, "users/requests/\(Self.pathComponent(id))/approve", token: token, body: ApprovalBody(role: role))
    }

    public func denyRequest(_ id: String, token: String) async throws -> AccessRequest {
        try await send(.post, "users/requests/\(Self.pathComponent(id))/deny", token: token)
    }

    /// Forgets a request, so a denied person may ask again.
    public func forgetRequest(_ id: String, token: String) async throws {
        try await perform(.delete, "users/requests/\(Self.pathComponent(id))", token: token)
    }

    public func listInvitations(token: String) async throws -> [Invitation] {
        try await send(.get, "users/invitations", token: token)
    }

    /// `provider` nil works with any service trusted for email addresses.
    public func createInvitation(email: String, role: AccountRole, provider: String?, token: String) async throws -> Invitation {
        try await send(.post, "users/invitations", token: token, body: InvitationBody(email: email, role: role, provider: provider))
    }

    public func deleteInvitation(_ id: String, token: String) async throws {
        try await perform(.delete, "users/invitations/\(Self.pathComponent(id))", token: token)
    }

    public func fetchSignInSettings(token: String) async throws -> SignInSettings {
        try await send(.get, "system/sign-in", token: token)
    }

    public func updateSignInSettings(_ changes: SignInSettings.Changes, token: String) async throws -> SignInSettings {
        try await send(.put, "system/sign-in", token: token, body: changes)
    }

    /// The server reads the issuer's discovery document before saving, so this can take a moment.
    public func createSignInService(_ service: SignInServiceChange, token: String) async throws -> SignInService {
        try await send(.post, "system/sign-in/providers", token: token, body: service, timeout: 20)
    }

    public func updateSignInService(_ id: String, _ changes: SignInServiceChange, token: String) async throws -> SignInService {
        try await send(.put, "system/sign-in/providers/\(Self.pathComponent(id))", token: token, body: changes, timeout: 20)
    }

    public func deleteSignInService(_ id: String, token: String) async throws {
        try await perform(.delete, "system/sign-in/providers/\(Self.pathComponent(id))", token: token)
    }

    /// Erases the server's history and accounts; returns the server's description of the result.
    public func factoryReset(token: String) async throws -> String {
        let data = try await fetchData(.post, "system/factory-reset", token: token)
        return (try? JSONDecoder().decode(ServerMessage.self, from: data))?.message ?? String(localized: "Factory reset complete.", bundle: .module)
    }

    /// Asks the server to exit; its container restart policy starts it again.
    public func restartServer(token: String) async throws {
        try await perform(.post, "system/restart", token: token)
    }

    public func fetchSettings(token: String) async throws -> ServerSettings {
        try await send(.get, "system/settings", token: token)
    }

    /// A new zip code is looked up by the server before it answers, so this allows it longer.
    public func updateSettings(_ changes: ServerSettings.Changes, token: String) async throws -> ServerSettings {
        try await send(.put, "system/settings", token: token, body: changes, timeout: 20)
    }

    public func fetchJobs(token: String) async throws -> [MaintenanceJob] {
        try await send(.get, "system/jobs", token: token)
    }

    /// Runs a maintenance job now; answers once it has finished.
    public func runJob(_ name: String, token: String) async throws -> MaintenanceJob {
        try await send(.post, "system/jobs/\(Self.pathComponent(name))/run", token: token, timeout: 120)
    }

    /// Starts reading stored frames again; answers at once with the run, which goes on in the server.
    public func startReprocess(_ request: ReprocessRequest, token: String) async throws -> ReprocessRun {
        try await send(.post, "system/reprocess", token: token, body: request)
    }

    /// The reprocessing run under way or the last one; nil when there hasn't been one since the
    /// server started.
    public func fetchReprocess(token: String) async throws -> ReprocessRun? {
        do {
            let run: ReprocessRun = try await send(.get, "system/reprocess", token: token)
            return run
        } catch StatusClientError.server(code: 404, _) {
            return nil
        }
    }

    // MARK: Server logs

    public func fetchServerLogs(_ request: ServerLogQuery = ServerLogQuery(), token: String) async throws -> ServerLogPage {
        var query = [URLQueryItem(name: "limit", value: String(request.limit))]
        if let before = request.before {
            query.append(URLQueryItem(name: "before", value: before))
        }
        if let after = request.after {
            query.append(URLQueryItem(name: "after", value: after))
        }
        if !request.search.isEmpty {
            query.append(URLQueryItem(name: "search", value: request.search))
        }
        if !request.levels.isEmpty {
            query.append(URLQueryItem(name: "levels", value: ServerLogLevel.allCases
                .filter { request.levels.contains($0) }.map(\.rawValue).joined(separator: ",")))
        }
        return try await send(.get, "maintenance/logs", query: query, token: token)
    }

    public func fetchServerLogRotation(token: String) async throws -> ServerLogRotation {
        try await send(.get, "maintenance/logs/rotation", token: token)
    }

    public func updateServerLogRotation(maxSizeMB: Int, maxFiles: Int, token: String) async throws -> ServerLogRotation {
        try await send(.put, "maintenance/logs/rotation", token: token,
                       body: ServerLogRotationChange(maxSizeMB: maxSizeMB, maxFiles: maxFiles))
    }

    private struct ServerLogRotationChange: Encodable {
        let maxSizeMB: Int
        let maxFiles: Int
    }

    // MARK: Database backups

    public func fetchDatabaseBackups(token: String) async throws -> DatabaseBackupStatus {
        try await send(.get, "maintenance/backups", token: token)
    }

    public func createDatabaseBackup(token: String) async throws -> DatabaseBackupCreated {
        try await send(.post, "maintenance/backups", token: token, timeout: 180)
    }

    public func updateDatabaseBackupSettings(scheduled: Bool, time: String, keep: Int, token: String) async throws -> DatabaseBackupStatus {
        try await send(.put, "maintenance/backups/settings", token: token,
                       body: DatabaseBackupChange(scheduled: scheduled, time: time, keep: keep))
    }

    public func restoreDatabaseBackup(id: String, token: String) async throws -> DatabaseRestoreResult {
        try await send(.post, "maintenance/backups/restore", token: token,
                       body: DatabaseRestoreRequest(id: id), timeout: 180)
    }

    public func restoreUploadedDatabaseBackup(file: URL, token: String) async throws -> DatabaseRestoreResult {
        var request = URLRequest(url: try url(for: "maintenance/backups/upload"))
        request.httpMethod = "POST"
        request.timeoutInterval = 180
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue(token, forHTTPHeaderField: "x-auth")
        let (data, response) = try await session.upload(for: request, fromFile: file)
        try Self.checkBackupResponse(data, response)
        return try Self.decoder.decode(DatabaseRestoreResult.self, from: data)
    }

    /// Downloads a backup into a temporary file that can be saved or shared.
    public func downloadDatabaseBackup(id: String, token: String) async throws -> URL {
        var request = URLRequest(url: try url(for: "maintenance/backups/\(Self.pathComponent(id))/download"))
        request.httpMethod = "GET"
        request.timeoutInterval = 180
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue(token, forHTTPHeaderField: "x-auth")
        let (temporary, response) = try await session.download(for: request)
        defer { try? FileManager.default.removeItem(at: temporary) }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if !(200..<300).contains(status) {
            let data = (try? Data(contentsOf: temporary)) ?? Data()
            try Self.checkBackupResponse(data, response)
        }
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let destination = directory.appendingPathComponent((id as NSString).lastPathComponent)
        try FileManager.default.moveItem(at: temporary, to: destination)
        return destination
    }

    private static func checkBackupResponse(_ data: Data, _ response: URLResponse) throws {
        guard let http = response as? HTTPURLResponse else {
            throw StatusClientError.badResponse
        }
        let message = (try? JSONDecoder().decode(ServerMessage.self, from: data))?.message
        switch http.statusCode {
        case 200..<300: return
        case 401: throw StatusClientError.unauthorized(message: message)
        default: throw StatusClientError.server(code: http.statusCode, message: message)
        }
    }

    private struct DatabaseBackupChange: Encodable {
        let scheduled: Bool
        let time: String
        let keep: Int
    }

    private struct DatabaseRestoreRequest: Encodable {
        let id: String
    }

    // MARK: Heating estimates

    /// The model every estimate comes from, and where a scan starts by default.
    public func fetchHeatingModel() async throws -> HeatingModelState {
        try await send(.get, "heating/model")
    }

    /// Starts looking through history for windows; answers at once with the scan, which goes on
    /// in the server.
    public func startHeatingScan(_ request: HeatingScanRequest, token: String) async throws -> HeatingScan {
        try await send(.post, "heating/model/scan", token: token, body: request)
    }

    /// The scan under way or the last one; nil when there hasn't been one since the server started.
    public func fetchHeatingScan(token: String) async throws -> HeatingScan? {
        do {
            let scan: HeatingScan = try await send(.get, "heating/model/scan", token: token)
            return scan
        } catch StatusClientError.server(code: 404, _) {
            return nil
        }
    }

    public func fetchHeatingWindows(token: String) async throws -> HeatingWindows {
        try await send(.get, "heating/model/scan/windows", token: token, timeout: 60)
    }

    /// Calculates a model from the windows left ticked and holds it, unsaved.
    public func previewHeatingModel(_ request: HeatingModelRequest, token: String) async throws -> HeatingModelPreview {
        try await send(.post, "heating/model/preview", token: token, body: request, timeout: 30)
    }

    /// Keeps a previewed model as the one every estimate uses.
    public func saveHeatingModel(previewId: String, token: String) async throws -> HeatingModelState {
        try await send(.put, "heating/model", token: token, body: HeatingModelSave(previewId: previewId))
    }

    // MARK: Requests

    public func url(for path: String, query: [URLQueryItem]? = nil) throws -> URL {
        var base = serverAddress.trimmingCharacters(in: .whitespacesAndNewlines)
        if !base.contains("://") {
            base = "\(Self.defaultScheme(for: base))://\(base)"
        }
        while base.hasSuffix("/") {
            base.removeLast()
        }
        guard var components = URLComponents(string: "\(base)/\(Self.apiPath)/\(path)"),
              components.host?.isEmpty == false else {
            throw StatusClientError.invalidAddress(serverAddress)
        }
        components.queryItems = query
        // servers read a bare + in a query as a space; a search may look for the character itself
        if path == "maintenance/logs", let encoded = components.percentEncodedQuery {
            components.percentEncodedQuery = encoded.replacingOccurrences(of: "+", with: "%2B")
                .replacingOccurrences(of: ",", with: "%2C")
        }
        guard let url = components.url else {
            throw StatusClientError.invalidAddress(serverAddress)
        }
        return url
    }

    /// Where the server's live updates are: its socket.io WebSocket, secure when the API is.
    public func liveURL() throws -> URL {
        guard var components = URLComponents(url: try url(for: "status"), resolvingAgainstBaseURL: false) else {
            throw StatusClientError.invalidAddress(serverAddress)
        }
        components.scheme = components.scheme == "https" ? "wss" : "ws"
        components.path = LivePacket.path
        components.queryItems = LivePacket.query
        guard let url = components.url else {
            throw StatusClientError.invalidAddress(serverAddress)
        }
        return url
    }

    /// App Transport Security allows plain http only on the local network, so an address typed
    /// without a scheme gets https unless it's an IP address, a `.local` name or unqualified.
    public static func defaultScheme(for address: String) -> String {
        let host = address.prefix { $0 != "/" && $0 != ":" }.lowercased()
        let isLocal = IPv4Network.parse(host) != nil || host.hasSuffix(".local") || !host.contains(".")
        return isLocal ? "http" : "https"
    }

    private enum Method: String {
        case get = "GET", post = "POST", put = "PUT", delete = "DELETE"
    }

    @concurrent
    private func send<Response: Decodable & Sendable>(_ method: Method, _ path: String, query: [URLQueryItem]? = nil,
                                                      token: String? = nil, body: (any Encodable & Sendable)? = nil,
                                                      timeout: TimeInterval = defaultTimeout) async throws -> Response {
        let data = try await fetchData(method, path, query: query, token: token, body: body, timeout: timeout)
        return try Self.decoder.decode(Response.self, from: data)
    }

    /// For requests whose answer only matters for its status.
    @concurrent
    private func perform(_ method: Method, _ path: String, token: String? = nil,
                         body: (any Encodable & Sendable)? = nil) async throws {
        _ = try await fetchData(method, path, token: token, body: body)
    }

    private func fetchData(_ method: Method, _ path: String, query: [URLQueryItem]? = nil, token: String? = nil,
                           body: (any Encodable & Sendable)? = nil, timeout: TimeInterval = defaultTimeout) async throws -> Data {
        var request = URLRequest(url: try url(for: path, query: query))
        request.httpMethod = method.rawValue
        request.timeoutInterval = timeout
        // pool status and the event log change underfoot; URLSession.shared would otherwise
        // serve a cached Event Log page after a live row had already been saved
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        // the server's validator rejects any request without a JSON content type, body or not
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let auth = token ?? self.token {
            request.setValue(auth, forHTTPHeaderField: "x-auth")
        }
        if let body {
            request.httpBody = try JSONEncoder().encode(body)
        }

        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw StatusClientError.badResponse
        }
        let message = (try? JSONDecoder().decode(ServerMessage.self, from: data))?.message
        switch http.statusCode {
        case 200..<300:
            return data
        case 401:
            throw StatusClientError.unauthorized(message: message)
        default:
            throw StatusClientError.server(code: http.statusCode, message: message)
        }
    }

    /// One path segment, with any `/` in it escaped.
    private static func pathComponent(_ value: String) -> String {
        var allowed = CharacterSet.urlPathAllowed
        allowed.remove("/")
        return value.addingPercentEncoding(withAllowedCharacters: allowed) ?? value
    }

    private struct ServerMessage: Decodable {
        let message: String
    }

    /// The server calls an account's name its email.
    private struct CredentialsBody: Encodable {
        let email: String
        let password: String
    }

    private struct NewAccountBody: Encodable {
        let email: String
        let password: String
        let role: AccountRole
        let expiresAt: String?
    }

    /// The server takes a null expiry as never, and a missing one as a week.
    private struct GuestBody: Encodable {
        let expiresAt: String?

        func encode(to encoder: Encoder) throws {
            var container = encoder.container(keyedBy: CodingKeys.self)
            try container.encode(expiresAt, forKey: .expiresAt)
        }

        private enum CodingKeys: String, CodingKey {
            case expiresAt
        }
    }

    private struct GuestCodeBody: Encodable {
        let email: String
        let code: String
    }

    /// Only the fields being changed are sent; an expiry of never is sent as null.
    private struct AccountChanges: Encodable {
        let role: AccountRole?
        let password: String?
        let expiry: AccountExpiry?

        func encode(to encoder: Encoder) throws {
            var container = encoder.container(keyedBy: CodingKeys.self)
            try container.encodeIfPresent(role, forKey: .role)
            try container.encodeIfPresent(password, forKey: .password)
            if let expiry {
                try container.encode(expiry.serverValue, forKey: .expiresAt)
            }
        }

        private enum CodingKeys: String, CodingKey {
            case role, password, expiresAt
        }
    }

    private struct TicketBody: Encodable {
        let ticket: String
    }

    private struct LinkBody: Encodable {
        let client: String
    }

    private struct LinkResponse: Decodable {
        let url: String
    }

    private struct ApprovalBody: Encodable {
        let role: AccountRole
    }

    /// The server takes a null provider as any service trusted for email addresses.
    private struct InvitationBody: Encodable {
        let email: String
        let role: AccountRole
        let provider: String?

        func encode(to encoder: Encoder) throws {
            var container = encoder.container(keyedBy: CodingKeys.self)
            try container.encode(email, forKey: .email)
            try container.encode(role, forKey: .role)
            try container.encode(provider, forKey: .provider)
        }

        private enum CodingKeys: String, CodingKey {
            case email, role, provider
        }
    }
}

nonisolated private extension String {
    var capitalizingFirstLetter: String {
        prefix(1).uppercased() + dropFirst()
    }
}
