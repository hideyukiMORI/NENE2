---
title: "Passwordless Auth (Magic Link)"
category: auth
tags: [passwordless, magic-link, one-time-token, email-auth]
difficulty: intermediate
related: [magic-link-authentication, otp-authentication, one-time-secrets]
---

# Passwordless Auth (Magic Link)

An implementation guide to passwordless authentication (magic links). It explains secure design patterns
for a one-time link system that authenticates users with only an email address.

## Overview

Magic link authentication works as follows:

1. The user submits their email address
2. The server generates a one-time token (magic link) and sends it by email
3. The user submits the token and receives a session token
4. The user accesses the API with the session token

## Endpoints

| Method | Path | Description |
|---|---|---|
| `POST` | `/auth/request` | Submit an email address → generate a magic link (always 202) |
| `POST` | `/auth/verify` | Verify the magic link token → issue a session token |
| `POST` | `/auth/logout` | Revoke the session (always 204) |
| `GET` | `/me` | Get the authenticated user's information |

## Database Schema

```sql
CREATE TABLE users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
);

CREATE TABLE magic_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,  -- stored as a SHA-256 hash (the raw value is never stored)
    expires_at TEXT NOT NULL,          -- expires after 15 minutes
    used_at TEXT,                      -- single use (NULL = unused)
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE auth_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    session_token_hash TEXT NOT NULL UNIQUE,  -- stored as a SHA-256 hash
    expires_at TEXT NOT NULL,                  -- expires after 24 hours
    revoked_at TEXT,                           -- set on logout
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id)
);
```

## Security Design

### Store Tokens as SHA-256 Hashes

```php
// Generate: 256-bit random → hex string (64 characters)
$rawToken = bin2hex(random_bytes(32));
$tokenHash = hash('sha256', $rawToken);

// Store only tokenHash in the DB
// Only rawToken is sent by email (safe if the DB leaks)
```

Even if the DB leaks, the token cannot be recovered from the hash. This is the same principle as password hashing.

### Preventing User Enumeration

```php
// POST /auth/request always returns 202
// The response is the same for registered and unregistered emails
return $this->responseFactory->create([
    'message' => 'if this email is registered, a magic link has been sent',
], 202);
```

Attackers cannot confirm whether an email address is valid.

### Check Expiry before used_at

```php
// check expiry first
if ($now > (string) $link['expires_at']) {
    return $this->responseFactory->create(['error' => 'token has expired'], 401);
}

// then check used_at
if ($link['used_at'] !== null) {
    return $this->responseFactory->create(['error' => 'token has already been used'], 401);
}
```

This avoids revealing whether an expired token had been used (prevents leaking timing information).

### Single Use (Replay Attack Prevention)

```php
// set used_at immediately on successful verify
$this->repository->markMagicLinkUsed($linkId, $now);
```

The same magic link cannot be used twice. This prevents reuse of an intercepted link.

### Session Revocation (logout)

```php
// logout always returns 204 — does not leak whether the session exists
if ($session !== null && $session['revoked_at'] === null) {
    $this->repository->revokeSession((int) $session['id'], date('c'));
}
return $this->responseFactory->createEmpty(204);
```

`/me` returns 401 if `revoked_at !== null`.

## Session Verification Flow

```php
private function handleMe(ServerRequestInterface $request): ResponseInterface
{
    $rawToken = $this->extractBearerToken($request);
    if ($rawToken === '') {
        return $this->responseFactory->create(['error' => 'authentication required'], 401);
    }

    $tokenHash = hash('sha256', $rawToken);
    $session = $this->repository->findSessionByTokenHash($tokenHash);

    if ($session === null) { return 401; }
    if ($session['revoked_at'] !== null) { return 401 revoked; }
    if ($now > $session['expires_at']) { return 401 expired; }

    // ...
}
```

## Bearer Token Extraction

```php
private function extractBearerToken(ServerRequestInterface $request): string
{
    $header = $request->getHeaderLine('Authorization');
    if (!str_starts_with($header, 'Bearer ')) {
        return '';
    }
    return trim(substr($header, 7));
}
```

The `X-User-Id` header is not used for authentication. Only `Authorization: Bearer <token>` is used.

## Automatic User Creation

```php
public function findOrCreateUser(string $email, string $now): int
{
    $user = $this->findUserByEmail($email);
    if ($user !== null) {
        return (int) $user['id'];
    }
    $this->executor->execute('INSERT INTO users (email, created_at) VALUES (?, ?)', [$email, $now]);
    return (int) $this->executor->lastInsertId();
}
```

The user is created automatically on first login. This is characteristic of passwordless authentication.

## Magic Link Expiry

- **Magic link**: 15 minutes (900 seconds) — allows time to open the email and click
- **Session token**: 24 hours (86400 seconds) — a typical API session

```php
$expiresAt = date('c', time() + 900);    // magic link: 15 min
$sessionExpiresAt = date('c', time() + 86400);  // session: 24h
```

## Production Considerations

- **Email delivery**: this FT includes `token` in the response (for testing).
  In production, send it to the user's email address over SMTP and remove it from the response.
- **Rate limiting**: rate-limit requests to `/auth/request` by IP / email.
- **Invalidating old unused links**: when `/auth/request` is called several times with the same email,
  consider explicitly invalidating the old unused links.
- **HTTPS required**: the magic link token is included in a URL parameter,
  so HTTPS is mandatory (prevents man-in-the-middle attacks).
