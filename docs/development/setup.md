# Local Setup Guide

This guide walks through setting up NENE2 locally from a fresh clone to a running API.

## Prerequisites

- [Docker Desktop](https://www.docker.com/products/docker-desktop/) (or Docker Engine + Compose plugin)
- Git

You do not need to install PHP or MySQL on the host; all backend runtime dependencies run inside Docker. Node.js is needed on the host only for the optional frontend setup.

## 1. Clone and Configure

```bash
git clone https://github.com/hideyukiMORI/NENE2.git
cd NENE2
cp .env.example .env
```

Open `.env` and adjust any values if needed. The defaults work for local development without changes.

Key environment variables:

| Variable | Default | Purpose |
|---|---|---|
| `APP_ENV` | `local` | Runtime environment |
| `NENE2_MACHINE_API_KEY` | *(empty)* | Leave empty to disable machine-client auth in local dev |
| `DB_ADAPTER` | `mysql` | `sqlite` or `mysql` |
| `DB_HOST` | `127.0.0.1` | Host-side default; set it to `mysql` (the Docker Compose service name) to reach MySQL from inside the `app` container |

## 2. Build and Install

```bash
docker compose build
docker compose run --rm app composer install
```

## 3. Run Backend Checks

```bash
docker compose run --rm app composer check
```

This runs PHPUnit, PHPStan, PHP-CS-Fixer, OpenAPI validation, MCP catalog validation, the conformance check, and the version check in sequence. All should pass on a clean clone.

## 4. Start the Web Server

```bash
docker compose up -d app
```

Verify it is running:

```bash
curl -i http://localhost:8200/health
```

Expected response:

```json
{"status":"ok","service":"NENE2"}
```

Other useful local endpoints:

| URL | Description |
|---|---|
| `http://localhost:8200/` | Framework info |
| `http://localhost:8200/health` | Health check |
| `http://localhost:8200/examples/ping` | Ping example |
| `http://localhost:8200/examples/notes/{id}` | Note by ID (requires DB) |
| `http://localhost:8200/openapi.php` | Raw OpenAPI YAML |
| `http://localhost:8200/docs/` | Swagger UI |

## 5. Stop the Server

```bash
docker compose down
```

## Optional: MySQL Database Setup

The default test suite uses SQLite in-memory. To verify the MySQL adapter or run write-operation smoke tests against a real database service, run:

```bash
docker compose up -d mysql
docker compose run --rm app composer migrations:migrate
docker compose run --rm app composer test:database:mysql
```

See `docs/development/docker.md` for the SQLite vs MySQL comparison.

## Optional: Machine-Client Authentication

The `/machine/health` endpoint requires an API key. To test it locally:

1. Set `NENE2_MACHINE_API_KEY=local-dev-key` in `.env`.
2. Restart the app service: `docker compose up -d app`
3. Call the protected endpoint:

```bash
curl -i -H 'X-NENE2-API-Key: local-dev-key' http://localhost:8200/machine/health
```

See `docs/development/machine-client-smoke.md` for the full machine-client smoke workflow.

## Optional: Frontend Setup

```bash
npm install --prefix frontend
npm run dev --prefix frontend
```

The frontend dev server proxies API calls to the `app` container. See `docs/development/frontend-integration.md`.

## Optional: Local MCP Server

```bash
docker compose run --rm -e NENE2_LOCAL_API_BASE_URL=http://app app php tools/local-mcp-server.php
```

See `docs/integrations/local-mcp-server.md` for MCP client configuration.

## Optional: Verify Request ID in Logs

Every request is assigned an `X-Request-Id` that is echoed in the response header and attached to every Monolog log record as `extra.request_id`. To verify this is working:

1. Start the app: `docker compose up -d app`
2. Send a request:
   ```bash
   curl -i http://localhost:8200/health
   # Look for X-Request-Id in the response headers
   ```
3. Watch the structured log output:
   ```bash
   docker compose logs app
   # Each JSON log line includes "extra":{"request_id":"<id>"}
   ```

You can also supply your own ID:
```bash
curl -i -H 'X-Request-Id: my-trace-id' http://localhost:8200/health
# The same id appears in the response header and in docker compose logs
```

## Troubleshooting

**`composer check` fails on a clean clone**
Run `docker compose run --rm app composer install` first. The `vendor/` directory is not committed.

**Port 8200 already in use**
Stop whatever is using it, or change the port mapping in `compose.yaml`:
```yaml
ports:
  - "8201:80"   # use 8201 instead
```

**MySQL connection refused during migrations**
The `mysql` container takes a few seconds to become ready after `docker compose up -d mysql`. Wait a moment and retry.

**`DB_HOST` defaults to `127.0.0.1`, but connections are refused inside Docker**
`.env.example` sets `DB_HOST=127.0.0.1` for host-side runs. Inside the `app` container, `compose.yaml` injects `DB_HOST=mysql` only when `.env` does not set `DB_HOST` — make sure that your `.env` does not override it with `127.0.0.1` when you use `docker compose up`.
