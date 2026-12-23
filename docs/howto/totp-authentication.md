---
title: "TOTP Two-Factor Authentication Implementation Guide"
category: auth
tags: [totp, two-factor, otp, authentication]
difficulty: advanced
related: [otp-authentication, numeric-verification-code]
---

# TOTP Two-Factor Authentication Implementation Guide

## Overview

This guide explains how to implement RFC 6238 TOTP (Time-based One-Time Password) two-factor authentication with NENE2.
It covers secret generation compatible with Google Authenticator and Authy, code verification, replay attack prevention, and brute-force lockout.

---

## Database Schema

```sql
CREATE TABLE totp_secrets (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id         INTEGER NOT NULL UNIQUE,
    secret          TEXT    NOT NULL,
    is_enabled      INTEGER NOT NULL DEFAULT 0,
    failed_attempts INTEGER NOT NULL DEFAULT 0,
    locked_until    TEXT,
    created_at      TEXT    NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE used_totp_steps (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL,
    time_step  INTEGER NOT NULL,
    used_at    TEXT    NOT NULL,
    UNIQUE (user_id, time_step),
    FOREIGN KEY (user_id) REFERENCES users(id)
);
```

The `used_totp_steps` table is the core of **replay attack prevention**. It records the time steps that have already been used.

---

## Endpoint Design

| Method | Path | Description |
|---|---|---|
| POST | `/users/{id}/totp/setup` | Generate a TOTP secret (register it in the authenticator app after it is returned) |
| POST | `/users/{id}/totp/enable` | Verify a code and enable 2FA |
| POST | `/users/{id}/totp/verify` | Verify a code (login flow) |
| DELETE | `/users/{id}/totp` | Disable 2FA (valid code required) |
| GET | `/users/{id}/totp` | Get 2FA status |

---

## Built-in Framework Primitives (Recommended)

Since v1.5, the dangerous cryptographic parts can be handled directly by `Nene2\Auth\TotpAuthenticator` and
`Nene2\Auth\RecoveryCodes`, which the framework provides (stable public API under ADR 0009).
There is no need for each app to reimplement the RFC 6238 computation, Base32, or constant-time comparison.
As with `SecureTokenHelper`, responsibility is divided: the framework provides the single implementation of the dangerous cryptography, while the enroll/challenge
HTTP flow, the enforcement policy, at-rest encryption of secrets, and persistence for replay prevention are
the application's responsibility.

```php
use Nene2\Auth\TotpAuthenticator;
use Nene2\Auth\RecoveryCodes;

$totp = new TotpAuthenticator();          // digits=6 / period=30 / sha1 / window=1

// Enrollment: generate a secret → otpauth URI for the QR code
$secret = $totp->generateSecret();
$uri    = $totp->provisioningUri($secret, 'alice@example.com', 'NENE2');

// Verification: returns the matching time_step (null means invalid). Persist the step to detect replays.
$step = $totp->verify($secret, $submittedCode);
if ($step === null || $repo->isStepUsed($userId, $step)) {
    // invalid or replayed
} else {
    $repo->markStepUsed($userId, $step);  // record the used step (one-time use)
}

// Recovery codes: generate and display once, store only the hash, then verify → consume on redemption
$codes = RecoveryCodes::generate();       // e.g. ["3f9ac-1b0e7-8d2f4-0a6c1", ...] (80 bits by default)
$repo->storeRecoveryHash($userId, RecoveryCodes::hash($codes[0]));
```

The following sections explain the computation these primitives perform internally and the security design.
They are kept as a reference for writing your own implementation or understanding how TOTP works.

---

## Implementing RFC 6238 TOTP

```php
class TotpGenerator
{
    private const int DIGITS = 6;
    private const int PERIOD = 30; // seconds

    public function computeCode(string $base32Secret, int $timeStep): string
    {
        $secret = $this->base32Decode($base32Secret);

        // Pack the time step into 8 bytes, big-endian
        $msg = pack('N*', 0) . pack('N*', $timeStep);
        $hash = hash_hmac('sha1', $msg, $secret, true);

        // Dynamic truncation (RFC 4226 §5.4)
        $offset = ord($hash[19]) & 0x0F;
        $code = ((ord($hash[$offset]) & 0x7F) << 24)
              | ((ord($hash[$offset + 1]) & 0xFF) << 16)
              | ((ord($hash[$offset + 2]) & 0xFF) << 8)
              | (ord($hash[$offset + 3]) & 0xFF);

        return str_pad((string) ($code % (10 ** self::DIGITS)), self::DIGITS, '0', STR_PAD_LEFT);
    }

    public function verify(string $base32Secret, string $code, int $window = 1): ?int
    {
        $t = (int) floor(time() / self::PERIOD);
        for ($offset = -$window; $offset <= $window; $offset++) {
            $step = $t + $offset;
            $expected = $this->computeCode($base32Secret, $step);
            if (hash_equals($expected, $code)) {   // prevents timing attacks
                return $step;
            }
        }
        return null;
    }
}
```

---

## Design Notes

### Replay Attack Prevention

A TOTP code is valid for 30 seconds. If the same code can be used twice, impersonation is possible.
Record used time steps in the `used_totp_steps` table and reject reuse.

```php
$matchedStep = $this->totp->verify($secret, $code);
if ($matchedStep === null) {
    // the code is invalid
    return 401;
}
if ($this->repo->isStepUsed($userId, $matchedStep)) {
    // a code for the same time_step has already been used → replay attack
    return 401;
}
// Record it as used
$this->repo->markStepUsed($userId, $matchedStep, $now);
```

### Timing Attack Prevention

Use `hash_equals()` to compare TOTP codes. `===` and `strcmp()` end the string comparison early, so the number of matching digits can be inferred from the response time.

```php
// Bad: vulnerable to timing attacks
if ($expected === $inputCode) { ... }

// Good: constant-time comparison
if (hash_equals($expected, $inputCode)) { ... }
```

### Window Size (Handling Clock Drift)

`window = 1` accepts the current step ± 1 (= ±30 seconds).
Clock drift on smartphones almost always falls within this range.
Widening the window lowers security, so 1 is recommended.

### Brute-Force Lockout

Three failures trigger a 15-minute lock (423 Locked).
While locked, even a correct code is rejected (prevents a timing oracle):

```php
if ($this->repo->isLocked($userId, $now)) {
    return 423; // locked — do not check whether the code is correct
}
```

### Setup Flow

1. Generate a secret with `POST /users/{id}/totp/setup`
2. Register the `secret` (Base32) or `otpauth_uri` from the response in an authenticator app
3. Verify the first code with `POST /users/{id}/totp/enable` to enable 2FA
4. Until 2FA is enabled, the secret is stored in the database with `is_enabled = false`

```
otpauth://totp/NENE2:alice?secret=JBSWY3DPEHPK3PXP&issuer=NENE2&algorithm=SHA1&digits=6&period=30
```

### Re-running Setup Revokes the Old Secret

Calling `POST /users/{id}/totp/setup` again overwrites the old secret and
also deletes the `used_totp_steps` records. Codes from the old secret can no longer authenticate.

---

## Security Checklist (Vulnerability Assessment: All 12 Items Pass)

| # | Item | Countermeasure |
|---|---|---|
| A | Replay attack | Record used time steps in `used_totp_steps` |
| B | Brute force | 15-minute lock after 3 failures (423) |
| C | Correct code while locked | Check the lock first and perform no code verification at all |
| D | Unauthorized 2FA disabling | DELETE also requires a valid code |
| E | Unauthorized 2FA enabling | enable requires code verification |
| F | Abuse of an old secret | Re-running setup deletes the old secret and used steps |
| G | IDOR | Codes are verified against a separate secret for each user |
| H | Secret exposure | verify/enable responses do not include the secret |
| I | Malformed code | No match → 401 (format validation is optional) |
| J | Empty code | 422 from required-field validation |
| K | verify before enabling | 409 from the `is_enabled` check |
| L | Nonexistent user | findUser() → null → 404 |

---

## Testing Notes

TOTP codes are time-dependent, so using a code for the same time step twice in a row is treated as a replay.
In tests, use `TotpGenerator::computeCode($secret, $gen->currentTimeStep() + N)` to generate codes for different steps:

```php
$enableCode  = $gen->computeCode($secret, $gen->currentTimeStep());     // used for enable
$verifyCode  = $gen->computeCode($secret, $gen->currentTimeStep() + 1); // used for verify
$disableCode = $gen->computeCode($secret, $gen->currentTimeStep() + 2); // used for disable
```

---

## Reference Implementation

`../NENE2-FT/totplog/` — FT159 field trial (21 tests + 12 vulnerability assessment items = 32 tests)
