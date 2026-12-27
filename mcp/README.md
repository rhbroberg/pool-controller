# MCP server

Lets Cursor and other MCP clients read the pool, and optionally drive everyday
tasks and equipment, through the existing REST API. It is a separate process:
the pool server does not speak MCP.

Admin routes (accounts, factory reset, restart, heating-model scans) are not
exposed. Write tools are off unless `POOL_MCP_ALLOW_CONTROL=1`, and each write
requires `confirm: true`.

## Auth

Two secrets, both required for HTTP:

- `POOL_MCP_AUTH_TOKEN` — bearer token MCP clients send as `Authorization: Bearer …`
- `POOL_MCP_TOKEN`, or `POOL_MCP_EMAIL` + `POOL_MCP_PASSWORD` — a pool account
  the server uses for `x-auth`. Prefer a dedicated `viewer` (read-only) or
  `user` (control), not admin.

The HTTP endpoint is meant for loopback or a private overlay. Do not publish it
through Caddy next to the web UI.

## Run locally

```bash
cd mcp
npm ci
npm test
POOL_API_URL=http://127.0.0.1:3000 \
POOL_MCP_TOKEN=… \
POOL_MCP_AUTH_TOKEN=… \
npm start
```

The Streamable HTTP endpoint is `http://127.0.0.1:3100/mcp`. Health is
`GET /health` and needs no token.

stdio, for a host that launches the process itself:

```bash
POOL_MCP_TRANSPORT=stdio POOL_MCP_TOKEN=… npm start
```

## Docker

Not part of `make up` on the Pi. Start it only when you want it:

```bash
cd docker
export POOL_JWT_SECRET=…          # must match the pool container
export POOL_MCP_TOKEN=…           # pool JWT
export POOL_MCP_AUTH_TOKEN=…      # MCP bearer token
make mcp-up                       # production overlay; still loopback-only
make mcp-sim                      # simulated stack + MCP on this machine
```

Cursor (HTTP):

```json
{
  "mcpServers": {
    "pool-controller": {
      "url": "http://127.0.0.1:3100/mcp",
      "headers": {
        "Authorization": "Bearer ${POOL_MCP_AUTH_TOKEN}"
      }
    }
  }
}
```

| Variable | Meaning |
| --- | --- |
| `POOL_MCP_TOKEN` | pool JWT (required unless email/password) |
| `POOL_MCP_EMAIL` / `POOL_MCP_PASSWORD` | pool login if no token |
| `POOL_MCP_AUTH_TOKEN` | HTTP bearer token |
| `POOL_MCP_ALLOW_CONTROL` | `1` registers write tools; default off |
| `POOL_MCP_HOST` / `POOL_MCP_PORT` | bind address; Docker sets `0.0.0.0:3100` and publishes loopback |
| `POOL_MCP_TRANSPORT` | `http` (default) or `stdio` |
| `POOL_API_URL` | pool API origin; Docker uses `http://pool:3000` |

## Server logs

Administrators can use `get_server_logs` to read filtered batches and go backward in time,
`follow_server_logs` to read newer entries, and `get_server_log_rotation` and
`set_server_log_rotation` to manage rotation. Changing rotation requires control to be enabled
and confirmation. The resources `pool://maintenance/logs` and `pool://maintenance/logs/rotation`
also require an administrator.

## Database backups

Administrators can use `get_database_backups` to list backups and read the schedule, and
`download_database_backup` to download a backup as base64 (up to 4 MB).
`pool://maintenance/backups` provides the same list as a resource. With control enabled,
`create_database_backup`, `set_database_backup_settings` and `restore_database_backup` change
the server and require `confirm: true`. Restoring takes either the `id` of a backup on the server
or `contentBase64` containing a backup file of up to 4 MB. Use the REST API or a maintenance screen
for larger files.
