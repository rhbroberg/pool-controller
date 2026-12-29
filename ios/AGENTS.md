# iOS Pool Status

SwiftUI iPhone app and watchOS companion. Models, stores, and the API client live in the `PoolStatusCore` Swift package so they can be tested without the UI. Parent map: [`../AGENTS.md`](../AGENTS.md).

## Tech stack

- Swift 6.2, SwiftUI, iOS 17+, watchOS 10+
- Workspace: `PoolStatus/PoolStatus.xcworkspace` (open this, not the `.xcodeproj` alone)
- Package: `PoolStatus/PoolStatusCore` (`Package.swift`)
- Tests: XCTest; stub network in `PoolStatusCoreTests/StubServer.swift`

## Layout

| Path | Role |
| --- | --- |
| `PoolStatus/PoolStatus/` | iPhone UI (`PoolStatusApp.swift` is `@main`) |
| `PoolStatus/PoolStatusWatch/` | Watch UI (`PoolStatusWatchApp.swift`) |
| `PoolStatus/PoolStatusCore/Sources/PoolStatusCore/` | API client, stores, models |
| `PoolStatus/PoolStatusCore/Tests/` | Unit tests |
| `PoolStatus/PoolStatusUITests/` | UI tests against an in-process pretend server |
| `scripts/test.sh` | Simulator tests + `coverage/lcov.info` |

Key core files: `StatusClient.swift` (REST), `LiveUpdates.swift` (Socket.IO), `StatusStore.swift`, `AuthSession.swift`, `Site.swift`.

## Entry points

```bash
# Xcode: open PoolStatus/PoolStatus.xcworkspace, scheme PoolStatus or PoolStatusWatch

./scripts/test.sh              # unit + UI on simulator "PoolStatus Tests"
./scripts/test.sh --unit
cd PoolStatus/PoolStatusCore && swift test   # Mac, no simulator
```

Simulated stack: `cd ../docker && make sim`, then trust `caddy-local-root.crt` if using `https://localhost:8443`. Fresh DB: `admin` / `admin` (must rename before changing anything).

## Shared APIs — do not recreate

Use `StatusClient` for REST and `LiveUpdates` for Socket.IO. Do not add a second URLSession API layer.

- Base path: `rhbroberg/pool-api/1.0.0` (`StatusClient.apiPath`)
- Auth: JWT in `x-auth`; store token on the client
- Live: `/socket.io/` with Engine.IO 4 / Socket.IO 5; same token
- Dates: ISO 8601 via `StatusClient.decoder`
- Full contract: [`../server/api/openapi.yaml`](../server/api/openapi.yaml)

Add new calls as methods on `StatusClient` (and matching Android/web wrappers if those apps need them). Views should go through `StatusStore` / session objects, not raw HTTP.

After changing `SettingsView.swift` / Server Maintenance, follow `.cursor/rules/ios-server-maintenance-check.mdc` (bottom of the form must stay visible).

## Ignore

`build/`, `DerivedData/`, `coverage/`, `PoolStatus/PoolStatusCore/.build/`, `.swiftpm/`, `xcuserdata/`, `*.xcuserstate`

## Related

[`../server/AGENTS.md`](../server/AGENTS.md) · [`../android/AGENTS.md`](../android/AGENTS.md) (feature parity)
