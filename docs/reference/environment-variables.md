# Environment Variables

All environment variables recognised by NENE2.
Set them in `.env` (loaded by phpdotenv) or export them before starting the server.

## Application

| Variable | Type | Default | Description |
|---|---|---|---|
| `APP_ENV` | string | `local` | Runtime environment. Accepted: `local`, `test`, `production`. |
| `APP_DEBUG` | boolean | `false` | Enable debug output. Use `true` only in development. |
| `APP_NAME` | string | `NENE2` | Application name used in log output. Must not be empty. |
| `PROBLEM_DETAILS_BASE_URL` | string | `https://nene2.dev/problems/` | Base URL prepended to Problem Details `type` identifiers. Override when deploying custom problem types under your own domain. |

## Authentication

| Variable | Type | Default | Description |
|---|---|---|---|
| `NENE2_MACHINE_API_KEY` | string | *(empty — disabled)* | API key expected in the `X-NENE2-API-Key` request header for machine client endpoints. Leave empty to disable the machine key path entirely. |
| `NENE2_LOCAL_JWT_SECRET` | string | *(empty — disabled)* | HS256 (HMAC-SHA256) secret used by `LocalBearerTokenVerifier`. Enables Bearer JWT validation for `GET /examples/protected` and gates write tools in the local MCP server. Leave empty to disable JWT auth and allow read-only MCP access only. When resolved through `Nene2\Auth\GuardedJwtSecretResolver`, an empty value fails closed unless the development-secret opt-in below is set (the opt-in is ignored in production). |
| `NENE2_ALLOW_DEV_SECRET` | boolean (strict) | `false` | Development-secret opt-in consumed by `Nene2\Auth\GuardedJwtSecretResolver` (exposed as `AppConfig::$allowDevSecret`). Accepts **only** `1`, `true`, or `yes` (case-insensitive, trimmed); any other value — including a typo — means opted out. When `NENE2_LOCAL_JWT_SECRET` is unset in a `local`/`test` environment, this permits the product-injected development secret. **Ignored in production** — production always fails closed. See [ADR 0013](../adr/0013-guarded-jwt-secret-resolution.md). |

## Local MCP server

| Variable | Type | Default | Description |
|---|---|---|---|
| `NENE2_LOCAL_API_BASE_URL` | string | `http://localhost:8200` | Base URL the local MCP server uses to proxy API calls (e.g. `http://app`). Required when running the MCP server in Docker Compose. |

## Database

| Variable | Type | Default | Description |
|---|---|---|---|
| `DATABASE_URL` | string | *(empty — use `DB_*`)* | Full database connection URL. When non-empty, overrides all individual `DB_*` variables. |
| `DB_ADAPTER` | string | `mysql` | Database driver. Accepted: `sqlite`, `mysql`, `pgsql` (experimental — see [Use PostgreSQL](../howto/use-postgresql.md)). |
| `DB_HOST` | string | `127.0.0.1` | Database hostname or IP. **Not used by SQLite.** Inside Docker Compose, `compose.yaml` overrides this to `mysql` for the `app` service. |
| `DB_PORT` | integer | `3306` | Database port (1–65535). **Not validated for SQLite.** |
| `DB_NAME` | string | `nene2` | Database name. For SQLite, set this to the **file path** (e.g. `/tmp/myapp.sqlite`). |
| `DB_USER` | string | `nene2` | Database username. **Not used by SQLite.** |
| `DB_PASSWORD` | string | *(empty)* | Database password. |
| `DB_CHARSET` | string | `utf8mb4` | Database character set. **Not used by SQLite.** |
| `DB_ENV` | string | `local` | Phinx migration environment name (see `phinx.php`). |

### SQLite adapter

When `DB_ADAPTER=sqlite`, only `DB_NAME` (the file path) is required. `DB_HOST`, `DB_USER`,
and `DB_CHARSET` are not validated and do not need to be set.

```dotenv
DB_ADAPTER=sqlite
DB_NAME=/tmp/myapp.sqlite
```

For in-memory SQLite (useful in tests), use `DB_NAME=:memory:`.

::: warning Never commit secrets
Do not commit `.env` files containing passwords, API keys, or JWT secrets to version control.
:::
