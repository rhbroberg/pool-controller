# Web front end

Browser UI with the same features as the iOS app, plus a Node proxy so the page and REST API share an origin. Parent map: [`../AGENTS.md`](../AGENTS.md).

## Tech stack

- TypeScript, compiled with esbuild (no React/Vue)
- Node HTTP server in `server.ts` serves `public/` and proxies the pool API
- Tests: Node test runner; `npm test` builds client JS first

## Layout

| Path | Role |
| --- | --- |
| `server.ts` | Proxy + static server. Entry for `npm start` / `npm run dev` |
| `public/index.html` | SPA shell; loads `/js/app.js` |
| `public/js/app.ts` | Hash routes (`#/equipment`, `#/panel`, …) |
| `public/js/api.ts` | **REST client. Reuse this.** |
| `public/js/live.ts` | Socket.IO over WebSocket. Reuse this. |
| `public/js/store.ts` | Shared pool state |
| `public/js/model.ts` | Domain helpers (roles, tasks, water mode, …) |
| `public/js/views/` | One module per screen |
| `public/css/app.css` | Styles |
| `test/` | Unit tests for proxy, client, store, views logic |

## Entry points

```bash
npm start     # build, then port 80; pool API at http://localhost:3000
npm run dev   # tsx server.ts on PORT=8080
npm test
npm run typecheck
PORT=8080 POOL_API_URL=http://pi.local:3000 npm start
```

Docker: Caddy sends the public hostname here; this service forwards `/rhbroberg/pool-api/1.0.0/`, `/docs`, `/api-docs`, and `/socket.io/` to the pool container.

## Shared APIs — do not recreate

Call the pool through `Client` in `public/js/api.ts`. Live updates go through `public/js/live.ts`. Do not add a second fetch wrapper or Socket.IO client.

- Base path: `/rhbroberg/pool-api/1.0.0` (`API_PATH` in `api.ts`; `API_BASE` in `server.ts`)
- Auth: `x-auth` JWT from `POST /users/login`
- Always send `Content-Type: application/json`
- Live path: `/socket.io/?EIO=4&transport=websocket`
- Full contract: [`../server/api/openapi.yaml`](../server/api/openapi.yaml)

If a screen needs a new endpoint, add a method on `Client` that matches OpenAPI, then use it from the view. Mirror behavior already in iOS `StatusClient` / Android `StatusClient` when the feature exists there.

Roles: viewer reads; user controls equipment; admin gets accounts, maintenance, logs, backups.

## Ignore

`node_modules/`, `package-lock.json`, `server.js` (built from `server.ts`), `public/js/**/*.js` and `*.js.map` (built from `*.ts`). Exception: keep `public/js/libs/` (vendored JS).

## Related

[`../server/AGENTS.md`](../server/AGENTS.md) · [`../docker/AGENTS.md`](../docker/AGENTS.md)
