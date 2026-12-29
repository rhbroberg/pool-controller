# Pool Controller

Hayward AquaLogic pool controller: a Raspberry Pi talks RS-485 to the panel, stores history in MongoDB, and serves a REST API plus Socket.IO live updates. Phone, watch, web, Matter, and MCP clients all use that same API.

When the workspace is a single subdirectory, read that directory’s `AGENTS.md` first. This file is the map.

## Tech stack

| Area | Stack |
| --- | --- |
| `server/` | Node.js, TypeScript (`tsx`), Express, OpenAPI 3 (`express-openapi-validator`), Mongoose/MongoDB, Socket.IO, serialport |
| `web/` | TypeScript page + Node proxy (esbuild). Vanilla DOM, no framework |
| `ios/` | Swift 6, SwiftUI, Swift package `PoolStatusCore`. iPhone app + watchOS app |
| `android/` | Kotlin, Jetpack Compose, OkHttp, kotlinx.serialization. Gradle 9.9.4, AGP 9.5.3, SDK 37 |
| `mcp/` | Node.js, TypeScript, `@modelcontextprotocol/server` + `client`, Zod |
| `matter/` | Node.js, TypeScript, matter.js (`@matter/main`, `@matter/nodejs`), Socket.IO client |
| `docker/` | Compose: Caddy, web, pool, Mongo. Optional Matter and MCP overlays |

Production host is a Raspberry Pi 3+/4 (`linux/arm64`). Local full stack: `cd docker && make sim` → `https://localhost:8443`.

## Directories

| Path | Role | Agent notes |
| --- | --- | --- |
| [`server/`](server/AGENTS.md) | Pool API, protocol, jobs, heating model | Source of truth for REST and live events |
| [`web/`](web/AGENTS.md) | Browser UI and API proxy | Reuse `public/js/api.ts` |
| [`ios/`](ios/AGENTS.md) | iPhone + Watch | Reuse `StatusClient` in PoolStatusCore |
| [`android/`](android/AGENTS.md) | Android app | Reuse `StatusClient` in `core/` |
| [`mcp/`](mcp/AGENTS.md) | MCP wrapper for agents | Reuse `PoolClient`; do not add admin routes |
| [`matter/`](matter/AGENTS.md) | Matter bridge for Home apps | Reuse `PoolClient` |
| [`docker/`](docker/AGENTS.md) | Compose, Caddy, Pi deploy | Secrets come from the shell, not committed files |
| `marketing/` | Static landing page (`index.html`) | No app logic |

## Entry points

| What | Command / file |
| --- | --- |
| Pool server (serial) | `cd server && npm start` → port 3000 |
| Pool server (simulator) | `cd server && npm run simulate` |
| Web UI + proxy | `cd web && npm start` → port 80, API at `localhost:3000` |
| Web dev | `cd web && npm run dev` → port 8080 |
| iOS | Open `ios/PoolStatus/PoolStatus.xcworkspace` |
| Android | Open `android/` in Android Studio, or `./gradlew assembleDebug` |
| MCP | `cd mcp && npm start` → `http://127.0.0.1:3100/mcp` |
| Matter | `cd matter && npm start` |
| Simulated Docker stack | `cd docker && make sim` |

## Shared APIs (do not recreate)

The contract lives in [`server/api/openapi.yaml`](server/api/openapi.yaml). Every client already has a thin wrapper around it. Extend those wrappers; do not invent a second HTTP or Socket.IO stack.

- **Base path:** `/rhbroberg/pool-api/1.0.0`
- **Auth:** `POST /users/login` returns a JWT. Send it as header `x-auth`. Socket.IO handshake uses the same token (`auth.token` or `x-auth`).
- **Scopes:** `viewer` → `account`; `user` → `account` + `control`; `admin` → all three. Missing scope → 403.
- **Public bootstrap only:** login, guest login, OAuth start/callback/providers, external login. Everything else needs a signed-in account.
- **Live:** Socket.IO on the same origin at `/socket.io/`. Events: `readings`, `heating`, `tasks`, `eventLog` (payloads match the corresponding GET). Apps poll every 60s while live, every 15s otherwise.
- **JSON bodies:** the validator requires `Content-Type: application/json` even when there is no body.
- **Docs:** `/docs` and `/api-docs` only when `POOL_ENABLE_API_DOCS=1`.

Existing clients:

- Web: `web/public/js/api.ts` (`Client`), live in `web/public/js/live.ts`
- iOS: `ios/PoolStatus/PoolStatusCore/Sources/PoolStatusCore/StatusClient.swift`, live in `LiveUpdates.swift`
- Android: `android/app/src/main/java/com/rhbroberg/poolstatus/core/StatusClient.kt`
- MCP: `mcp/src/pool-client.ts`
- Matter: `matter/src/pool-client.ts`

API changes start in `server/api/openapi.yaml` and the matching controller, then land in each client wrapper that needs them.

## Ignore

Do not search, edit, or treat as source:

- `node_modules/`, `**/node_modules/`
- `build/`, `**/build/`, `DerivedData/`, `ios/build/`, `android/.gradle/`, `android/.kotlin/`, `android/app/build/`
- `**/.build/`, `**/.swiftpm/`, `xcuserdata/`
- `coverage/`, `**/coverage/`
- Lockfiles: `package-lock.json`, `gradle/wrapper/gradle-wrapper.jar` (do not hand-edit)
- Generated web output: `web/server.js`, `web/public/js/**/*.js`, `web/public/js/**/*.js.map` (sources are `*.ts`; keep `web/public/js/libs/`)
- `server/dist/`, `matter/data/`, `android/local.properties`
- `.git/`, `.DS_Store`, `docker/.env`, `docker/caddy-local-root.crt`

## Tests

| Suite | Command | Needs |
| --- | --- | --- |
| Server REST | `cd server && npm test` | MongoDB on localhost |
| Web | `cd web && npm test` | nothing running |
| iOS | `ios/scripts/test.sh` or `cd ios/PoolStatus/PoolStatusCore && swift test` | simulator for UI tests |
| Android unit | `android/scripts/test.sh` | JDK 22, Android SDK |
| MCP | `cd mcp && npm test` | nothing running |
| Matter | `cd matter && npm test` | nothing running |

VS Code / Cursor tasks are in `.vscode/tasks.json`. Product notes and open work: `WISHLIST.md`.
