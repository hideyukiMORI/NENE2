# MCP Tool Integration Policy

NENE2 MCP tools should expose application capabilities through documented boundaries, not through hidden database or filesystem shortcuts.

## Position

MCP is an API-facing integration layer.

NENE2's LLM-assisted delivery direction is documented in `docs/integrations/llm-delivery-starter.md`.

The default direction is:

- derive tool shape from OpenAPI where practical
- start with read-only inspection tools, then add write tools with explicit auth gates
- keep local development tools separate from production tools
- require an explicit authorization and audit policy before adding mutation tools
- avoid direct database access from MCP tools by default

## Tool Sources

Preferred sources for tool definitions:

- OpenAPI operations for public JSON APIs
- documented application services for non-HTTP internal tools
- explicit maintenance commands for local-only workflows

Avoid creating MCP-only behavior that cannot be exercised or verified through normal application boundaries.

## Catalog

The first machine-readable MCP tool catalog lives at `docs/mcp/tools.json`.

It contains tool metadata aligned with shipped OpenAPI operations: **9 read tools** (list/get Note and Tag, plus health, smoke, ping, protected, and database preflight checks) and **6 write tools** (create/update/delete Note and Tag). Write tools require a valid Bearer JWT and are available only when `NENE2_LOCAL_JWT_SECRET` is set. The catalog is validated by:

```bash
docker compose run --rm app composer mcp
```

`composer check` includes this validation.

Generated catalog direction is documented in `docs/integrations/openapi-to-mcp-catalog.md`.

## Safety Levels

Each MCP tool should be classified before implementation:

- `read`: returns application state without changing it
- `write`: changes application state
- `admin`: changes configuration, permissions, data retention, or operational state
- `destructive`: deletes data or performs irreversible actions

The first MCP tools should be `read` tools.

The shipped local MCP catalog already includes `write` tools gated by JWT. New tools should still default to `read` unless there is an explicit auth and audit design.

`write`, `admin`, and `destructive` tools require:

- documented authentication and authorization behavior
- audit/logging fields
- request id propagation
- explicit confirmation behavior for destructive actions
- tests that cover failure and permission boundaries

API-key and token boundaries are defined in `docs/development/authentication-boundary.md`.

## Local Development Tools

Local-only MCP tools may help agents inspect the development app, but they must stay clearly scoped.

Local MCP server integration guidance lives in `docs/integrations/local-mcp-server.md`.
Safe local commands are documented in `docs/integrations/local-ai-commands.md`.

Local tools may:

- call local HTTP APIs
- read committed documentation
- run documented safe verification commands

Local tools must not:

- read `.env` secrets
- bypass application authorization in a way that could be mistaken for production behavior
- mutate databases outside documented test or migration commands
- depend on a developer's private filesystem layout

## Production Tools

Production MCP tools must be designed as product features, not debugging shortcuts.

Before enabling a production tool, document:

- owner and purpose
- required credentials or scopes
- allowed environments
- rate limits or abuse controls
- audit fields
- rollback or remediation path for failed mutations

## OpenAPI Alignment

When a tool maps to an HTTP API operation:

- use the OpenAPI operation summary and schema as the starting point
- keep parameter names aligned with the API contract
- preserve Problem Details error behavior
- include the request id in logs and returned metadata where useful

AI-assisted debugging guidance for request id handling lives in `docs/integrations/ai-debugging.md`.

If a tool needs a shape that does not fit the current API, update the API contract first or document why an internal service boundary is better.

### Path Parameter Types

When an OpenAPI path parameter is typed as `integer` (e.g., `{year}`, `{id}`), the tool's `inputSchema` must reflect that type:

```json
"inputSchema": {
  "type": "object",
  "properties": {
    "year": { "type": "integer" }
  },
  "required": ["year"]
}
```

LLM clients must send integer path parameters as JSON numbers, not strings:

```json
{"name": "getItemsByYear", "arguments": {"year": 2026}}
```

A string value (`"2026"`) will be rejected by adapter validation when the schema specifies `"type": "integer"`. This applies to any path parameter whose OpenAPI schema uses `type: integer` or `type: number`.

## Non-Goals

- Direct production database tools as the first MCP milestone.
- MCP-only business behavior that bypasses HTTP/API tests.
- Storing MCP credentials in the repository.
- Exposing destructive tools before authentication, authorization, and audit policies exist.
