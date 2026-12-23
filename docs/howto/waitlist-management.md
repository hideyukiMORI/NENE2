---
title: "Waitlist Management"
category: product
tags: [waitlist, state-machine, queue, admin]
difficulty: intermediate
related: [waitlist-system]
---

# Waitlist Management

An implementation guide to a position-based waitlist (queue).
It covers dynamic position calculation, a state machine, IDOR prevention, and admin-only endpoints.

## Overview

- Users join the waitlist (with an optional note)
- **Dynamic position calculation**: the position is not stored in the database but computed each time with `COUNT(*)`
- State machine: `waiting` → `approved` / `declined` (one-way, cannot be undone)
- Only waiting users can leave (not possible after `approved`/`declined`)
- Admins can list, approve, and decline all entries (`X-Admin-Key` header)
- User-facing responses do not include `user_id` (IDOR prevention)

## Endpoints

| Method | Path | Auth | Description |
|---|---|---|---|
| `POST` | `/waitlist` | `X-User-Id` | Join the waitlist |
| `GET` | `/waitlist/me` | `X-User-Id` | Get your own entry and position |
| `DELETE` | `/waitlist/me` | `X-User-Id` | Leave the waitlist |
| `GET` | `/waitlist` | `X-Admin-Key` | List all entries (admin) |
| `POST` | `/waitlist/{id}/approve` | `X-Admin-Key` | Approve an entry |
| `POST` | `/waitlist/{id}/decline` | `X-Admin-Key` | Decline an entry |

## Schema

```sql
CREATE TABLE IF NOT EXISTS waitlist_entries (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL UNIQUE,
    status     TEXT    NOT NULL DEFAULT 'waiting',
    note       TEXT,
    created_at TEXT    NOT NULL,
    updated_at TEXT    NOT NULL
);
```

A `UNIQUE` constraint on `user_id` guarantees one entry per user.
There is no position column (positions are calculated dynamically).

## Dynamic Position Calculation

The position of a waiting entry is calculated from the relative order of `id`:

```sql
SELECT COUNT(*) FROM waitlist_entries
WHERE status = 'waiting' AND id <= :id
```

Benefits:
- No need to UPDATE every entry each time someone leaves or is approved or declined
- No write contention occurs
- Entries whose `status` is not `waiting` return `null`

```php
public function positionOf(WaitlistEntry $entry): ?int
{
    if ($entry->status !== WaitlistStatus::Waiting) {
        return null;
    }

    $stmt = $this->pdo->prepare(
        "SELECT COUNT(*) FROM waitlist_entries
         WHERE status = 'waiting' AND id <= :id",
    );
    $stmt->execute(['id' => $entry->id]);

    return (int) $stmt->fetchColumn();
}
```

## State Machine

```
waiting ──→ approved
        └─→ declined
```

- `waiting` can only transition to `approved` or `declined`
- Once an entry reaches a terminal state it cannot be changed (determined by `isTerminal()`)
- Only waiting users can leave with `DELETE /waitlist/me`

```php
enum WaitlistStatus: string
{
    case Waiting  = 'waiting';
    case Approved = 'approved';
    case Declined = 'declined';

    public function isTerminal(): bool
    {
        return $this !== self::Waiting;
    }
}
```

## IDOR Prevention

The user-facing endpoint (`/waitlist/me`) uses the `X-User-Id` header to return **only your own entry**.
There is no way to pass another user's `user_id` in the path, and `user_id` is not included in the response either.

```php
/** User-facing response (without user_id) */
public function toPublicArray(): array
{
    return [
        'id'         => $this->id,
        'status'     => $this->status->value,
        'note'       => $this->note,
        'created_at' => $this->createdAt,
    ];
}

/** Admin-facing response (with user_id) */
public function toAdminArray(): array
{
    return [
        'id'         => $this->id,
        'user_id'    => $this->userId,
        'status'     => $this->status->value,
        'note'       => $this->note,
        'created_at' => $this->createdAt,
        'updated_at' => $this->updatedAt,
    ];
}
```

## Admin Authentication

Compare the `X-Admin-Key` header in constant time with `hash_equals()`.
An empty `adminKey` always yields `false` (fail-closed):

```php
private function isAdmin(ServerRequestInterface $request): bool
{
    if ($this->adminKey === '') {
        return false; // fail-closed
    }

    $provided = $request->getHeaderLine('X-Admin-Key');

    return $provided !== '' && hash_equals($this->adminKey, $provided);
}
```

## Route Registration Order

Registration order does not matter here: the router always tries routes with fewer path parameters first,
so `/waitlist/me` can never be captured by a `{id}` route:

```php
$this->router->post('/waitlist',            $this->handleJoin(...));
$this->router->get('/waitlist/me',          $this->handleMe(...));
$this->router->delete('/waitlist/me',       $this->handleLeave(...));
$this->router->get('/waitlist',             $this->handleAdminList(...));
$this->router->post('/waitlist/{id}/approve', $this->handleApprove(...));
$this->router->post('/waitlist/{id}/decline', $this->handleDecline(...));
```

## X-User-Id Validation

This guards against integer overflow, zero, negative numbers, and non-numeric values:

```php
private function resolveUserId(ServerRequestInterface $request): ?int
{
    $raw = $request->getHeaderLine('X-User-Id');

    if ($raw === '' || !ctype_digit($raw) || strlen($raw) > 18) {
        return null;
    }

    $id = (int) $raw;

    return $id > 0 ? $id : null;
}
```

## Security Notes

| Threat | Countermeasure |
|---|---|
| IDOR | `/waitlist/me` returns only your own entry; `user_id` is not included in the response |
| Timing attack on the admin key | Constant-time comparison with `hash_equals()` |
| Integer overflow | `strlen > 18` guard |
| Duplicate joins | `UNIQUE(user_id)` constraint → 409 |
| Invalid state transitions | `isTerminal()` forbids changes after a terminal state |
| SQL injection | PDO prepared statements |

## Example Responses

```json
// POST /waitlist (201)
{
    "entry": { "id": 1, "status": "waiting", "note": "VIP request", "created_at": "..." },
    "position": 1
}

// GET /waitlist/me — when approved (200)
{
    "entry": { "id": 1, "status": "approved", "note": "VIP request", "created_at": "..." },
    "position": null
}

// GET /waitlist (admin, 200)
{
    "data": [
        { "id": 1, "user_id": 101, "status": "approved", "note": "VIP request", ... },
        { "id": 2, "user_id": 102, "status": "waiting",  "note": null,      ... }
    ],
    "total": 2
}
```

## Related howtos

- [System Announcement Management](system-announcement-management.md) — admin key authentication pattern (also uses `hash_equals()`)
- [Privacy Consent Management](privacy-consent-management.md) — UPSERT and idempotent operations
- [Soft Delete](soft-delete.md) — deletion flag pattern (leaving the waitlist is a hard delete)
- [Preventing Double Booking](prevent-double-booking.md) — preventing conflicts with a UNIQUE constraint
