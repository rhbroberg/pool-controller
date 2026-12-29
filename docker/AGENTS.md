# Docker deploy

Compose stack for the Raspberry Pi and a local simulated controller. Parent map: [`../AGENTS.md`](../AGENTS.md). Operator detail: `README.md`, Pi setup: `Environment.md`.

## Tech stack

- Docker Compose, Caddy (HTTPS, DNS-01 via Hurricane Electric)
- Images: distroless Node for `pool`, `web`, `matter`, `mcp`; Caddy; MongoDB `4.4.18` on Pi 4
- Makefile wraps compose overlays

## Services

| Service | Role |
| --- | --- |
| `caddy` | HTTPS 443, redirect 80. Public hostname → `web` |
| `web` | Page + proxy of REST, `/docs`, `/socket.io/` to `pool` |
| `pool` | [`../server`](../server/AGENTS.md) on the RS-485 adapter (or sim) |
| `mongo` | History and accounts. No published port |
| `matter` | Optional overlay; host network on Pi |
| `mcp` | Optional overlay; loopback only; not in `make up` |

Networks: Caddy + web on `frontend`; pool + mongo on `backend`; web bridges both. Caddy cannot reach mongo or pool directly.

## Entry points

```bash
make up / make logs / make down          # Pi production
make up-pull                             # after make push-rpi
make sim / make sim-logs / make sim-down # local sim → https://localhost:8443
make matter-up / make matter-sim
make mcp-up / make mcp-sim
make scout                               # fail on fixable critical/high CVEs
make debug-pool                          # bind-mount ../server for inspector debug
```

Secrets (`POOL_JWT_SECRET`, `POOL_HE_DDNS_KEY`, Mongo password, MCP/Matter tokens) are exported in the shell that runs compose. They are not committed.

## Shared APIs

This directory does not implement the pool API. Clients reach it at:

- Direct: `http://<host>:3000/rhbroberg/pool-api/1.0.0/…`
- Through web/Caddy: `https://<POOL_HOSTNAME>/rhbroberg/pool-api/1.0.0/…`
- Live: `/socket.io/` on the same origin
- Contract: [`../server/api/openapi.yaml`](../server/api/openapi.yaml)

Do not add a second reverse-proxy path or a new public API. Matter and MCP call the pool API; they are not alternate sources of truth.

## Layout

| Path | Role |
| --- | --- |
| `docker-compose.yml` | Production services |
| `docker-compose.sim.yml` | Simulated controller, ports 8080/8443 |
| `docker-compose.matter.yml` / `.matter-desktop.yml` | Matter overlays |
| `docker-compose.mcp.yml` | MCP overlay |
| `docker-compose.debug.yml` | Bind-mount pool server |
| `caddy/` | Caddy image and Caddyfiles |
| `Makefile` | All of the above |
| `scout/` | OpenVEX exceptions for `make scout` |

## Ignore

`.env` (local compose settings; do not copy secrets into docs), `caddy-local-root.crt`, image layers, Mongo data on the host.

## Related

[`../server/AGENTS.md`](../server/AGENTS.md) · [`../web/AGENTS.md`](../web/AGENTS.md) · [`../matter/AGENTS.md`](../matter/AGENTS.md) · [`../mcp/AGENTS.md`](../mcp/AGENTS.md)
