---
title: "PIN Verification and Lockout"
category: auth
tags: [pin, lockout, brute-force-protection, verification]
difficulty: intermediate
related: [numeric-verification-code, otp-authentication, account-lockout]
---

# PIN Verification and Lockout

> **FT reference**: FT252 (`NENE2-FT/pinverifylog`) — PIN Verification with Lockout
> **ATK**: FT252 — cracker-mindset attack test (ATK-01 through ATK-12)

An implementation guide to brute-force prevention, timing attack countermeasures, and admin unlock for 6-digit PINs.
It covers HMAC-SHA256 hash storage, constant-time comparison, and attempt-count lockout.

**Security proven in FT192**: VULN-A through VULN-L all Pass / ATK-01 through ATK-12 all Pass.

## Overview

- An admin creates a PIN (stored as an HMAC-SHA256 hash — the plaintext is never stored)
- A user verifies the PIN (locked out once the failure limit is reached)
- An admin releases the lock
- Attempt history is recorded as an audit log

## Endpoints

| Method | Path | Auth | Description |
|---|---|---|---|
| `POST` | `/pins` | `X-Admin-Key` | Create a PIN |
| `POST` | `/pins/{id}/verify` | — | Verify a PIN |
| `GET` | `/pins/{id}` | `X-Admin-Key` | Check status (remaining attempts, lock expiry) |
| `POST` | `/pins/{id}/unlock` | `X-Admin-Key` | Release the lock |
| `DELETE` | `/pins/{id}` | `X-Admin-Key` | Delete a PIN |

## Schema

```sql
CREATE TABLE IF NOT EXISTS pins (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    label        TEXT    NOT NULL,
    pin_hash     TEXT    NOT NULL,        -- HMAC-SHA256(pin, secret)
    attempts     INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 5,
    locked_until TEXT,                    -- ISO 8601 UTC, NULL = unlocked
    created_at   TEXT    NOT NULL,
    updated_at   TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS pin_attempts (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    pin_id       INTEGER NOT NULL,
    success      INTEGER NOT NULL DEFAULT 0,
    attempted_at TEXT    NOT NULL
);
```

Approach: store `locked_until` as an ISO 8601 string and determine the lock state by string comparison with the current time (`$lockedUntil > $now`). There is no conversion cost.

## HMAC-SHA256 PIN Hash

Never store the PIN in plaintext; hash it with HMAC-SHA256. Mixing in a server-side secret key (`$hmacSecret`) makes brute-forcing difficult if the database is leaked:

```php
private function hashPin(string $pin): string
{
    return hash_hmac('sha256', $pin, $this->hmacSecret);
}
```

## Constant-Time Comparison (VULN-E / ATK-02)

`===` short-circuits partway through the byte comparison, so a timing attack can be used to guess the correct hash. `hash_equals()` always compares every byte:

```php
// ❌ Dangerous: guessable via a timing attack
if ($stored === $provided) { ... }

// ✅ Safe: constant-time comparison
$provided = $this->hashPin($pin);
$success  = hash_equals($pin1->pinHash, $provided);
```

## Brute-Force Prevention (ATK-01)

When the number of failures reaches `max_attempts`, set `locked_until` and reject every subsequent attempt (including the correct PIN) with 423:

```php
public function verify(int $id, string $pin): string
{
    $now  = $this->now();
    $pin1 = $this->findById($id);

    // 1. Check the lock before the attempt
    if ($pin1->isLocked($now)) {
        return 'locked'; // → 423
    }

    // 2. Constant-time comparison
    $provided = $this->hashPin($pin);
    $success  = hash_equals($pin1->pinHash, $provided);

    if ($success) {
        // Reset the attempt count on success
        $this->resetAttempts($id, $now);
        return 'success'; // → 200
    }

    // 3. Failure: increment the count → lock at the limit
    $newAttempts = $pin1->attempts + 1;
    $lockedUntil = null;

    if ($newAttempts >= $pin1->maxAttempts) {
        $lockedUntil = $this->lockUntil($now); // 5 minutes from now
    }

    $this->incrementAttempts($id, $newAttempts, $lockedUntil, $now);

    return $newAttempts >= $pin1->maxAttempts ? 'locked' : 'wrong'; // → 423 or 401
}
```

**Important**: Check the lock before the attempt. If you check afterward, the final attempt that reaches the locked state may get through.

## Fail-Closed Admin Key (VULN-H / ATK-03)

```php
private function isAdmin(ServerRequestInterface $request): bool
{
    if ($this->adminKey === '') {
        return false; // always reject an empty adminKey
    }

    $provided = $request->getHeaderLine('X-Admin-Key');

    return $provided !== '' && hash_equals($this->adminKey, $provided);
}
```

If `adminKey` is an empty string, the result is unconditionally `false` (this prevents an unset environment variable from leaving admin access open).

## ID Validation (VULN-A / ATK-07)

```php
private function resolveId(ServerRequestInterface $request): ?int
{
    $raw = Router::param($request, 'id');

    if ($raw === null || !ctype_digit($raw) || strlen($raw) > 18) {
        return null; // → 422
    }

    $id = (int) $raw;

    return $id > 0 ? $id : null;
}
```

`strlen($raw) > 18` prevents 64-bit integer overflow (`PHP_INT_MAX` has 19 digits, so this leaves a safety margin).

## PIN Validation (VULN-D)

Use `ctype_digit()`. A regular expression (`/^[0-9]+$/`) carries a potential ReDoS risk and can become O(n²), whereas `ctype_digit()` is O(n) and safe:

```php
private function validatePin(mixed $pin): ?string
{
    if (!is_string($pin)) {
        return 'pin must be a string.'; // VULN-G: prevents type confusion
    }

    $len = strlen($pin);
    if ($len < self::MIN_PIN_LEN || $len > self::MAX_PIN_LEN) {
        return 'pin must be between 4 and 8 digits.';
    }

    if (!ctype_digit($pin)) { // O(n), no ReDoS
        return 'pin must contain only digits.';
    }

    return null;
}
```

## Response Design

**Never include the PIN hash in a response.** This also applies to admin responses:

```php
public function toAdminArray(): array
{
    return [
        'id'                 => $this->id,
        'label'              => $this->label,
        'attempts'           => $this->attempts,
        'max_attempts'       => $this->maxAttempts,
        'locked_until'       => $this->lockedUntil,
        'remaining_attempts' => $this->remainingAttempts(),
        'created_at'         => $this->createdAt,
        // pin_hash is not included
        // updated_at is internal information and is not included
    ];
}
```

## Example Responses

```json
// POST /pins (201)
{
    "pin": {
        "id": 1,
        "label": "vault",
        "attempts": 0,
        "max_attempts": 5,
        "locked_until": null,
        "remaining_attempts": 5,
        "created_at": "2026-05-26T10:00:00+00:00"
    }
}

// POST /pins/1/verify — success (200)
{ "success": true, "locked": false }

// POST /pins/1/verify — failure (401)
{ "success": false, "locked": false }

// POST /pins/1/verify — locked (423)
{ "success": false, "locked": true, "error": "PIN is locked due to too many failed attempts." }

// POST /pins/1/unlock (200)
{ "unlocked": true }
```

## Security Notes (VULN-A through VULN-L / ATK-01 through ATK-12 all Pass)

| Threat | Category | Countermeasure |
|---|---|---|
| Brute force | ATK-01 | `max_attempts` limit → 5-minute lock via `locked_until` |
| Timing attack (PIN) | ATK-02 / VULN-E | `hash_equals()` constant-time comparison |
| Admin key bypass | ATK-03 / VULN-H | `adminKey = ''` → false (fail-closed) |
| ID enumeration | ATK-04 | Nonexistent IDs return 404 (no information leak) |
| SQL injection (PIN value) | ATK-05 / VULN-B | `ctype_digit` lets only digits through → PDO prepared statement |
| SQL injection (ID) | ATK-06 / VULN-B | `ctype_digit + strlen > 18` guard → 422 |
| Integer overflow | ATK-07 / VULN-A / VULN-J | `strlen > 18` guard |
| Lockout bypass | ATK-08 | Lock checked before the attempt; persisted in the database |
| Renewed attack after unlock | ATK-09 | attempts reset to 0 after unlock (expected behavior) |
| Body injection | ATK-10 / VULN-I | Only explicit fields are accepted |
| Admin key timing | ATK-11 | `hash_equals()` constant-time comparison |
| BIDI/Unicode label | ATK-12 / VULN-L | Length checked with `mb_strlen`; stored safely via PDO |
| ReDoS | VULN-D | O(n) with `ctype_digit()`, no regular expression |
| Type confusion | VULN-G | `!is_string($pin)` check |
| max_attempts overflow | VULN-F | Range check of 1 to 20 |
| SSRF | VULN-K | No outbound HTTP communication (N/A) |
| Path traversal | VULN-C | No file operations (N/A) |

## Related howtos

- [Account Lockout](account-lockout.md) — per-account failure counting and 423 design
- [OTP Authentication System](otp-authentication.md) — a similar lockout pattern (only the latest OTP is valid)
- [Webhook Signature Verification](webhook-signature.md) — the `hash_equals()` pattern
- [Numeric Verification Code](numeric-verification-code.md) — generation and verification flow for 6-digit codes
