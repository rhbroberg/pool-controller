# Matter bridge

Exposes the pool controller on a Matter fabric so Apple Home, Home Assistant, Google
Home and Alexa can drive everyday tasks and equipment. The estimate logic for “spa ready
by …” stays in the pool service; Matter only triggers it.

## What it exposes

| Matter endpoint | Pool API |
| --- | --- |
| Pool | `PUT /tasks/pool` |
| Spa Preheat | `PUT /tasks/spaPreheat` with optional `readyAt` from policy |
| Spa Ready in 2 Hours / 4 Hours | same, `readyAt = now + 2h/4h` |
| Spa Party | `PUT /tasks/spaParty` |
| Filter, Spa Filter, Heater, Heat Pump, Lights, Yard Lights, Blower | `PUT /devices/…` |
| Pool / Spa / Air Temperature | `GET /status` readings |
| Pool Chlorinator (dimmable plug) | `GET /chlorinator`, `PUT /chlorinator/setpoint/{percent}` |

The Pool Chlorinator level is rounded to 5% increments; turning it off sets 0%, and turning it
on restores the last nonzero output. Nearby Matter changes are combined so the controller
receives only the final value. Changing the Pool Chlorinator requires the bridge to use an
administrator account.

Spa Preheat On uses `POOL_MATTER_SPA_READY_HOUR` when set (next local occurrence of that
hour as `readyAt`); otherwise it starts immediately. The +2h/+4h endpoints always pass a
`readyAt` so Home automations can exercise lead-time heating without a datetime picker.

## Auth

Reads need no token. Writes need the `control` scope. Set either:

- `POOL_MATTER_TOKEN` — JWT from a `user` or `admin` account, or
- `POOL_MATTER_EMAIL` + `POOL_MATTER_PASSWORD` — the bridge logs in on start

Prefer a dedicated `user` account, not admin.

## Run locally

```bash
cd matter
npm ci
npm test
POOL_API_URL=http://127.0.0.1:3000 POOL_MATTER_TOKEN=… npm start
```

Commissioning: the process prints a Matter QR / manual pairing code on first start.
Fabric state lives under `POOL_MATTER_STORAGE` (default `./data`).

## Docker

On a **Raspberry Pi / Linux**, host networking is required for mDNS. The overlay publishes
the pool API on `127.0.0.1:3000` for the bridge only.

On **Docker Desktop (macOS)**, `make matter-sim` uses `docker-compose.matter-desktop.yml` so
the bridge reaches `http://pool:3000` on the compose network. Phone commissioning still needs
the bridge on the host LAN (`npm start` below); the container is for API sync and logs.

```bash
cd docker
export POOL_JWT_SECRET=…   # must match the secret the pool container was started with
export POOL_MATTER_TOKEN=… # fresh login token; or EMAIL/PASSWORD
make matter-sim            # simulated controller + matter (Desktop)
make matter-up             # Pi / Linux production + matter
```

Environment (see `docker-compose.matter.yml`):

| Variable | Meaning |
| --- | --- |
| `POOL_MATTER_TOKEN` | control-scoped JWT (required unless email/password) |
| `POOL_MATTER_SPA_READY_HOUR` | 0–23; default Spa Preheat ready-by hour |
| `POOL_MATTER_SPA_READY_MINUTE` | 0–59, default 0 |
| `POOL_MATTER_TIMEZONE` | IANA zone for that hour; host local if unset |
| `POOL_MATTER_PASSCODE` / `DISCRIMINATOR` | commissioning (defaults match matter.js dev values) |
| `POOL_MATTER_PORT` | Matter port, default 5540 |
| `POOL_MATTER_MDNS_INTERFACE` | e.g. `en0` — limit mDNS to Wi‑Fi (needed on Macs with VPN) |
| `POOL_MATTER_SERVER_LOGS` | `1` exposes server log maintenance over Matter; default off |
| `POOL_MATTER_DATABASE_BACKUPS` | `1` exposes database backup maintenance over Matter; default off |

### Host run (Apple Home on a Mac)

Docker Desktop cannot put Matter on your LAN. Stop the matter container, keep pool up, then:

```bash
cd matter
POOL_API_URL=http://127.0.0.1:3000 \
POOL_MATTER_TOKEN=… \
POOL_MATTER_SPA_READY_HOUR=19 \
POOL_MATTER_MDNS_INTERFACE=en0 \
POOL_MATTER_STORAGE=./data \
npm start
```

Announce lines must show `interface: en0` only (not `utun*`). If Home already shows No Response,
remove the bridge from Home and commission again after restarting with `en0`. Disconnect VPN
while testing. Toggles should log `Matter device-lights → on` and change the sim.

Thermostat setpoints and water-flow Mode Select are intentionally omitted for now.

## Server logs

Set `POOL_MATTER_SERVER_LOGS=1` and use a pool administrator account for the bridge to add the
custom `PoolMaintenanceLogs` cluster (`0xFFF1FC20`) to the aggregator endpoint. Each command
requires Matter Administer privilege and a pool administrator account.

- `readLogs` (0) accepts optional `limit`, `before`, `after`, `search` and `levels`. Use `next`
  from the response as `before` for older entries, and `follow` as `after` for newer ones.
- `getLogRotation` (2) reads the rotation settings.
- `setLogRotation` (4) changes `maxSizeMB` and/or `maxFiles`; `confirm` must be true.

Responses contain JSON and are limited in size to fit Matter messages.

## Database backups

Set `POOL_MATTER_DATABASE_BACKUPS=1` and use a pool administrator account for the bridge to add the
custom `PoolMaintenanceBackups` cluster (`0xFFF1FC21`) to the aggregator endpoint. Each command
requires Matter Administer privilege and a pool administrator account.

- `listBackups` (0) returns backup settings and a page of backups. Pass the response's `next` as
  `offset` to read the next page.
- `createBackup` (2) creates a backup now.
- `restoreBackup` (4) restores the server backup named by `id`.
- `setBackupSettings` (6) changes `scheduled`, `time` (`HH:mm`) and/or `keep`.

Commands that change anything require `confirm` to be true. Uploading and downloading backup files
is available in the apps, REST API and MCP.
