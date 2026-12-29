# Pool server

TypeScript Express service that talks to a Hayward AquaLogic over RS-485 (or a simulator), stores events in MongoDB, and serves the REST API plus Socket.IO. Parent map: [`../AGENTS.md`](../AGENTS.md).

## Tech stack

- Node.js, TypeScript run with `tsx` (no compile step for `npm start`)
- Express + `express-openapi-validator` against `api/openapi.yaml`
- Mongoose / MongoDB
- Socket.IO live updates on the same HTTP port
- `serialport` for the USB RS-485 adapter
- Tests: Node test runner (`node --import tsx --test`), coverage via c8

## Layout

| Path | Role |
| --- | --- |
| `server.ts` | Process entry: drivers, interpreter, live events, jobs |
| `index.ts` | OpenAPI routing: `x-swagger-router-controller` + `operationId` → `controllers/` |
| `api/openapi.yaml` | REST contract. Change this first when adding or changing an endpoint |
| `controllers/` | One module per OpenAPI tag; thin wrappers over services |
| `service/` | Business logic (status, tasks, heating, accounts, backups, logs, …) |
| `protocol/` | Frame parse, interpreter, menu maps, setpoint menu walk |
| `drivers/` | `serial`, `simulator`, file replay, tail |
| `heating/` | Estimate model: windows, fit, sun, rules |
| `jobs/` | Scheduler, rollups, weather, retention, account expiry |
| `models/` | Mongoose schemas |
| `utils/` | Auth (`x-auth` JWT), writer, helpers |
| `tools/` | `find-servers`, seed/rollup history |
| `test/` | API tests start a real server per file (own port + `PoolRestTest-*` DB) |

## Entry points

```bash
npm start                 # serial, port 3000
npm run simulate          # recorded controller traffic
npm run simulate-verbose
npm test                  # needs MongoDB on localhost
npm run coverage
npm run typecheck
npm run linter
npm run find-servers
```

Swagger UI: `/docs` and `/api-docs` only if `POOL_ENABLE_API_DOCS=1`.

## REST and live contract

- Mount: `/rhbroberg/pool-api/1.0.0`
- Auth: JWT from `POST /users/login` (or guest / external login) in header `x-auth`
- Scopes: `account` (viewer+), `control` (user+), `admin`
- Requests without `Content-Type: application/json` are rejected (415), body or not
- Socket.IO at `/socket.io/`; handshake needs the same token. Events: `readings`, `heating`, `tasks`, `eventLog`

Clients already wrap this API. If you change a route or payload, update `api/openapi.yaml` and then the wrappers listed in the parent `AGENTS.md`. Do not add a parallel API.

Main route groups: `/status`, `/devices`, `/tasks`, `/heating`, `/chlorinator`, `/water/mode`, `/panel`, `/history`, `/events`, `/weather`, `/users`, `/auth`, `/system`, `/maintenance`.

Serial silence: `POOL_SERIAL_SILENCE_MS` (default 10000; 0 disables). Unconfirmed commands drop after a minute.

## Ignore

`node_modules/`, `coverage/`, `dist/`, `package-lock.json`, `.swagger-codegen/`, `public/` static leftovers, `test/test-data/` binary captures unless you are working on the protocol.

## Related

- Deploy / sim stack: [`../docker/AGENTS.md`](../docker/AGENTS.md)
- Longer operator notes: `README.md`
