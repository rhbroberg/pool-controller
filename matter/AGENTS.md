# Matter bridge

Exposes everyday pool tasks, equipment, and temperatures on a LAN Matter fabric (Apple Home, Home Assistant, Google Home, Alexa). Estimate logic stays in the pool server; Matter only triggers it. Parent map: [`../AGENTS.md`](../AGENTS.md).

## Tech stack

- Node.js, TypeScript (`tsx`)
- matter.js: `@matter/main`, `@matter/nodejs`
- Socket.IO client for live pool updates
- Fabric state under `POOL_MATTER_STORAGE` (default `./data`)

## Layout

| Path | Role |
| --- | --- |
| `src/index.ts` | Process entry |
| `src/bridge.ts` | Matter `ServerNode`, aggregator, endpoints |
| `src/catalog.ts` | Stable endpoint IDs and labels |
| `src/pool-client.ts` | **REST + Socket.IO client. Reuse this.** |
| `src/sync.ts` | Poll/live sync of tasks and devices |
| `src/chlorinator.ts` | Dimmable plug ↔ chlorinator setpoint |
| `src/readyAt.ts` | Spa Preheat ready-by policy |
| `src/server-logs.ts` / `src/database-backups.ts` | Optional admin clusters |
| `src/config.ts` | Env |
| `test/` | Bridge/sync tests; no live pool required |

## Entry points

```bash
npm ci
npm test
npm run typecheck
POOL_API_URL=http://127.0.0.1:3000 POOL_MATTER_TOKEN=… npm start
```

Pi/Linux Docker needs host networking for mDNS: `cd ../docker && make matter-up`. Docker Desktop: `make matter-sim` (API sync only; phone commissioning needs a host `npm start` on the LAN). On a Mac with VPN, set `POOL_MATTER_MDNS_INTERFACE=en0`.

## Shared APIs — do not recreate

Talk to the pool only through `PoolClient` in `src/pool-client.ts` (REST + `/socket.io/`). Do not add a second HTTP client.

- Base: `POOL_API_URL` + `POOL_API_BASE` (default `/rhbroberg/pool-api/1.0.0`)
- Auth: `POOL_MATTER_TOKEN`, or email/password login. Writes need `control` (prefer a dedicated `user`, not admin). Chlorinator changes need admin.
- Full contract: [`../server/api/openapi.yaml`](../server/api/openapi.yaml)

Mapped calls (keep using these routes):

| Matter | Pool API |
| --- | --- |
| Pool / Spa Party | `PUT /tasks/pool`, `PUT /tasks/spaParty` |
| Spa Preheat (+2h/+4h) | `PUT /tasks/spaPreheat` with optional `readyAt` |
| Filter, Spa Filter, Heater, Heat Pump, Lights, Yard Lights, Blower | `PUT /devices/{id}/{on\|off}` |
| Temperatures | `GET /status` (`pool temp`, `spa temp`, `ambient`) |
| Chlorinator | `GET /chlorinator`, `PUT /chlorinator/setpoint/{percent}` |

Thermostat setpoints and water-flow Mode Select are omitted on purpose. Optional admin clusters (`POOL_MATTER_SERVER_LOGS`, `POOL_MATTER_DATABASE_BACKUPS`) wrap existing `/maintenance/logs` and `/maintenance/backups` routes.

## Ignore

`node_modules/`, `data/`, `package-lock.json`, `coverage/`

## Related

`README.md` · [`../server/AGENTS.md`](../server/AGENTS.md) · [`../docker/AGENTS.md`](../docker/AGENTS.md)
