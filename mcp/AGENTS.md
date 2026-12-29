# MCP server

Separate process that lets Cursor and other MCP clients read the pool (and optionally drive everyday tasks) through the existing REST API. The pool server does not speak MCP. Parent map: [`../AGENTS.md`](../AGENTS.md).

## Tech stack

- Node.js, TypeScript (`tsx`)
- `@modelcontextprotocol/server` and `@modelcontextprotocol/client`
- Zod for tool inputs
- Streamable HTTP on port 3100, or stdio

## Layout

| Path | Role |
| --- | --- |
| `src/index.ts` | Process entry |
| `src/http.ts` | HTTP `/mcp` + `/health` |
| `src/mcp-server.ts` | Registers tools, resources, prompts |
| `src/pool-client.ts` | **REST client. Reuse this.** |
| `src/tools.ts` | Tool handlers |
| `src/resources.ts` | `pool://…` resources |
| `src/prompts.ts` | Prompts |
| `src/catalog.ts` | Stable tool/resource/prompt names |
| `src/config.ts` / `src/auth.ts` | Env and bearer auth |
| `test/` | Tools, HTTP auth, stdio; no live pool required |

## Entry points

```bash
npm ci
npm test
npm run typecheck
POOL_API_URL=http://127.0.0.1:3000 POOL_MCP_TOKEN=… POOL_MCP_AUTH_TOKEN=… npm start
# → http://127.0.0.1:3100/mcp    GET /health needs no token

POOL_MCP_TRANSPORT=stdio POOL_MCP_TOKEN=… npm start
```

Docker: `cd ../docker && make mcp-sim` or `make mcp-up`. Not started by `make up`. Loopback only; do not publish through Caddy.

## Shared APIs — do not recreate

All pool I/O goes through `PoolClient` in `src/pool-client.ts`. Do not call the pool with ad-hoc `fetch` from tools.

- Base: `POOL_API_URL` + `POOL_API_BASE` (default `/rhbroberg/pool-api/1.0.0`)
- Pool auth: `POOL_MCP_TOKEN`, or `POOL_MCP_EMAIL` + `POOL_MCP_PASSWORD` → `POST /users/login`, then `x-auth`
- MCP HTTP auth: `Authorization: Bearer $POOL_MCP_AUTH_TOKEN`
- Full contract: [`../server/api/openapi.yaml`](../server/api/openapi.yaml)

Write tools register only when `POOL_MCP_ALLOW_CONTROL=1`, and each write requires `confirm: true`.

Do **not** expose account management, factory reset, restart, or heating-model scans. Those stay on the REST API / apps. Server logs and database backups are admin-only MCP tools already; backup upload/download over MCP is capped at 4 MB — larger files use REST or the apps.

Prefer a dedicated `viewer` (read) or `user` (control) pool account, not admin.

## Ignore

`node_modules/`, `coverage/`, `package-lock.json`

## Related

`README.md` · [`../server/AGENTS.md`](../server/AGENTS.md) · [`../docker/AGENTS.md`](../docker/AGENTS.md)
