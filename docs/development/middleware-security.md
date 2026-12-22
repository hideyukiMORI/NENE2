# Middleware and Security Baseline Policy

NENE2 uses PSR-15 middleware as the standard boundary for cross-cutting HTTP concerns.

## Position

Middleware should make HTTP behavior composable without hiding application flow.

The standard direction is:

- Use PSR-15 for middleware and request handlers.
- Keep middleware order explicit.
- Include API-oriented baseline security policies early.
- Keep authentication, authorization, rate limiting, and CSRF as clear extension points.
- Keep local development easy while requiring explicit production configuration.

This document defines the policy. Some of the middleware is already implemented, as noted below.

## Baseline Scope

The initial API baseline should cover:

- error handling
- request id
- CORS policy
- security headers
- request size policy

Authentication, authorization, rate limiting, and CSRF are important, but should be implemented through focused follow-up Issues.

## Middleware Order

The default middleware order should be explicit and documented.

Recommended first pipeline:

```text
1. Error handling
2. Request id
3. Security headers
4. CORS
5. Request size limit
6. Authentication / authorization
7. OpenAPI or request validation
8. Routing / handler dispatch
```

Error handling should wrap the whole pipeline so every failure can be converted to a stable Problem Details response.

Route-specific request validation should stay in controllers, handlers, DTO mappers, or use cases rather than global middleware. See `docs/development/request-validation.md`.

## Request ID

Every request should have a request id.

Policy:

- Accept a safe incoming request id header when configured.
- Generate one when missing.
- Add it to response headers.
- Include it in logs once logging is implemented.

Request id logging and observability policy is defined in `docs/development/observability.md`.

Recommended header:

```text
X-Request-Id
```

## Security Headers

Security headers should be added by middleware so HTML, API, and docs responses get consistent protection.

Initial candidates:

- `X-Content-Type-Options: nosniff`
- `Referrer-Policy: no-referrer-when-downgrade`
- `X-Frame-Options: SAMEORIGIN`
- `Permissions-Policy` with conservative defaults

Content Security Policy should be introduced carefully because Swagger UI and future frontend assets may require explicit script/style policies.

## CORS

Local development may be permissive. Production must use an explicit allowlist.

Policy:

- local: allow common localhost origins when configured
- test: use deterministic configured origins
- production: reject cross-origin requests unless the origin is allowlisted
- credentials must be disabled unless explicitly configured

CORS should be config-driven, not hard-coded in middleware.

`RuntimeApplicationFactory` exposes the allowlist as `allowedOrigins` and the request
headers advertised in `Access-Control-Allow-Headers` as `corsAllowedHeaders` (default:
`Content-Type`, `Authorization`, `X-Request-Id` — `CorsMiddleware::DEFAULT_ALLOWED_HEADERS`).
Cross-origin clients that send additional custom request headers fail the browser preflight
unless those headers are listed in `corsAllowedHeaders`.

## Request Size

Request size limits should be configurable and enforced before body parsing when practical.

The first policy should define:

- default max body size
- behavior for missing or invalid `Content-Length`
- Problem Details response for oversized payloads

The exact defaults belong in the config implementation Issue.

## Authentication and Authorization

Authentication and authorization are extension points, not mandatory core behavior.

API-key and token boundary policy is defined in `docs/development/authentication-boundary.md`.

Supported and planned schemes:

- API key for machine clients and MCP tools
- bearer token for user or service authentication
- session-based auth for applications that need server sessions

The first implemented API-key path uses `X-NENE2-API-Key` and protects `/machine/health` when `NENE2_MACHINE_API_KEY` is configured.

OpenAPI security schemes should be added when a scheme is implemented.

### Authorization header fallback (`X-Authorization` mirror)

Some shared-hosting front proxies strip the standard `Authorization` header before it reaches PHP (observed on HETEML; neither `.htaccess` `E=HTTP_AUTHORIZATION` rewrites nor `CGIPassAuth` can recover it). The NENE2 frontend client (`@hideyukimori/nene2-client` ≥ 1.1.0) mirrors the Bearer token into `X-Authorization` on every request; `Nene2\Middleware\AuthorizationHeaderFallbackMiddleware` adopts that mirror **only when `Authorization` is absent or empty**, so hosts that deliver the standard header are unaffected.

Policy:

- **Opt-in, never on by default.** Enable via `RuntimeApplicationFactory(enableAuthorizationHeaderFallback: true)` only on deployments whose proxy strips `Authorization` accidentally. Deployments behind gateways that strip it *deliberately* (delegated auth, WAF credential filtering) must not enable the fallback — the mirror would become a client-controlled bypass.
- The header name is fixed (`X-Authorization`) — a fleet-wide wiring contract with the frontend client, not a tuning knob.
- Enabling the fallback also appends `X-Authorization` to the CORS `Access-Control-Allow-Headers` allowlist (case-insensitive, no duplicate when already listed in `corsAllowedHeaders`). Without that entry, a frontend on a different origin fails the preflight on every authenticated request because the client sends the mirror unconditionally.
- When enabled, the fallback runs at the start of the auth stage (before the API-key check and any injected auth middleware). The documented middleware order is unchanged.
- Treat `X-Authorization` with the same confidentiality as `Authorization` in proxies and logs.

See ADR 0019 for the full decision record.

## CSRF

CSRF protection should not be globally forced for JSON APIs.

Policy:

- state-changing browser form routes may require CSRF protection
- token-based or API-key-based JSON APIs usually do not need CSRF protection
- session-based browser routes should document CSRF expectations

## Rate Limiting

Rate limiting should be adapter-driven middleware, not a hard dependency of the framework core.

Future implementation should decide:

- in-memory local adapter
- Redis or external store adapter
- rate limit response shape using Problem Details
- headers for remaining quota and reset time

## OpenAPI Relationship

OpenAPI should document:

- security schemes
- 401 / 403 / 413 / 429 Problem Details responses
- CORS behavior when it becomes part of the public API contract

Do not document aspirational security behavior before middleware implements it.

## Non-Goals for the First Middleware Step

- Built-in user system.
- Mandatory session handling.
- Global CSRF protection for all JSON APIs.
- Production rate limiter before an adapter decision.
- Hard-coded production CORS origins.
