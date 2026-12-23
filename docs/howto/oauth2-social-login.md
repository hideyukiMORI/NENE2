---
title: "OAuth2 Social Login Implementation Guide"
category: auth
tags: [oauth2, social-login, authorization-code-flow, jwt]
difficulty: advanced
related: [add-jwt-authentication, delegated-access-grants]
---

# OAuth2 Social Login Implementation Guide

## Overview

This guide explains how to implement social login with NENE2 using the OAuth2 Authorization Code Flow.
It covers CSRF prevention (the state parameter), code replay prevention, session revocation, and cracker attack tests (ATK-01 through ATK-12).

---

## Schema

```sql
CREATE TABLE users (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    provider   TEXT    NOT NULL,
    subject    TEXT    NOT NULL,  -- user identifier issued by the OAuth provider
    name       TEXT    NOT NULL,
    email      TEXT,
    created_at TEXT    NOT NULL,
    UNIQUE (provider, subject)
);

CREATE TABLE oauth_states (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    state      TEXT    NOT NULL UNIQUE,
    created_at TEXT    NOT NULL,
    expires_at TEXT    NOT NULL,
    used_at    TEXT    -- NULL = unused, NOT NULL = used (cannot be reused)
);

CREATE TABLE sessions (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL,
    token      TEXT    NOT NULL UNIQUE,
    created_at TEXT    NOT NULL,
    expires_at TEXT    NOT NULL,
    revoked_at TEXT,   -- NULL = active, NOT NULL = logged out
    FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE used_oauth_codes (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    code     TEXT    NOT NULL UNIQUE,
    used_at  TEXT    NOT NULL
);
```

`oauth_states.used_at` and `used_oauth_codes` are the core of the **protection against CSRF and code replay attacks**.

---

## Endpoints

| Method | Path | Description |
|---|---|---|
| POST | `/auth/oauth/start` | Generate state and return the authorization URL |
| POST | `/auth/oauth/callback` | Verify state/code, create the user, and issue a session |
| POST | `/auth/logout` | Revoke the session |
| GET | `/me` | Get the authenticated user's information |

---

## Authorization Code Flow

```
Client                 Server                   OAuth Provider
  |                      |                            |
  |-- POST /start -----→ |                            |
  |← {state, auth_url} --|                            |
  |                      |                            |
  |-- User visits auth_url →→→→→→→→→→→→→→→→→→→→→→→→→→→|
  |←←←←←←←←←←←←←←←←←←← redirect with ?code=XXX&state=YYY |
  |                      |                            |
  |-- POST /callback ──→ |                            |
  |   {state, code}      |-- code exchange →→→→→→→→ |
  |                      |← {subject, name, email} ---|
  |← {token, user} -----.|                            |
  |                      |                            |
  |-- GET /me ─────────→ |                            |
  |   Authorization: Bearer <token>                   |
  |← {id, name, email} - |                            |
```

---

## Design Notes

### CSRF Prevention (state Parameter)

Because the OAuth2 callback arrives as URL parameters, an attacker can lure a victim to a malicious callback URL (CSRF).
`state` prevents this:

1. `/auth/oauth/start` stores a random state in the DB
2. The callback checks the state against it
3. **A used state cannot be reused** (`used_at` is recorded)

```php
if (!$this->repo->isStateValid($state, $now)) {
    return $this->json->create(['error' => 'Invalid, expired, or already used state'], 400);
}
```

### Code Replay Prevention

An authorization code can be used only once (RFC 6749 §4.1.2).
The `used_oauth_codes` table records used codes and rejects reuse:

```php
if ($this->repo->isCodeUsed($code)) {
    return $this->json->create(['error' => 'Authorization code already used'], 400);
}
// ... provider verification ...
$this->repo->markCodeUsed($code, $now);
```

### Order of Consuming state and code

Verify state → verify code → **query the provider → mark the state and the code as used at the same time**.
If the provider fails, neither the state nor the code is consumed (the user can retry).

### Bearer Token Authentication

```php
private function bearerToken(ServerRequestInterface $request): ?string
{
    $header = $request->getHeaderLine('Authorization');
    if (!str_starts_with($header, 'Bearer ')) {
        return null;
    }
    return substr($header, 7) ?: null;
}
```

### User Upsert

When the same subject from the same provider logs in again, the existing user is updated:

```php
public function upsertUser(array $info, string $now): int
{
    $row = $this->db->fetchOne(
        'SELECT id FROM users WHERE provider = ? AND subject = ?',
        [$info['provider'], $info['subject']],
    );
    if ($row !== null) {
        // update name and email to the latest values
        $this->db->insert('UPDATE users SET name = ?, email = ? WHERE id = ?', [...]);
        return (int) $row['id'];
    }
    return $this->db->insert('INSERT INTO users ...', [...]);
}
```

### State Expiry

A state is valid for 5 minutes. Expired states are rejected by the `expires_at > $now` check:

```php
public function isStateValid(string $state, string $now): bool
{
    $row = $this->findState($state);
    if ($row === null || $row['used_at'] !== null) return false;
    return (string) $row['expires_at'] > $now;
}
```

---

## Cracker Attack Tests ATK-01 through ATK-12 (All Pass)

| # | Attack scenario | Countermeasure | Expected status |
|---|---|---|---|
| ATK-01 | CSRF: missing state parameter | Required-field validation | 422 |
| ATK-02 | CSRF: forged state value | DB lookup → unknown state is rejected | 400 |
| ATK-03 | Reuse of a used state | Cannot be reused once `used_at` is recorded | 400 |
| ATK-04 | Hijacking and reusing a legitimate state | Invalidated immediately after one use | 400 |
| ATK-05 | Authorization code replay | Recorded in `used_oauth_codes` | 400 |
| ATK-06 | Invalid authorization code | Mock provider returns null | 401 |
| ATK-07 | Open redirect injection | start does not accept redirect_uri | auth_url does not contain the evil domain |
| ATK-08 | Session reuse after logout | `revoked_at` set → findSession fails | 401 |
| ATK-09 | Invalid session token | DB lookup → unregistered token is rejected | 401 |
| ATK-10 | Accessing /me without authentication | No Bearer token → 401 | 401 |
| ATK-11 | SQL injection in the state parameter | Neutralized by prepared statements | 400/422 |
| ATK-12 | /me with a different user's session | The token is bound to user_id | Different user.id |

---

## Test Structure

```
tests/
  OAuth/
    OAuthTest.php   — 10 functional tests
    AttackTest.php  — 12 cracker attack tests (ATK-01 to ATK-12)
```

22 tests / 36 assertions in total.

---

## Reference Implementation

`../NENE2-FT/oauthlog/` — FT160 Field Trial (10 functional tests + 12 cracker attack tests = 22 tests)
