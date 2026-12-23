---
title: "Coupon and Promo Code Management"
category: product
tags: [coupon, promo-code, rbac, discount, expiry]
difficulty: intermediate
related: [coupon-discount-api, coupon-redemption]
---

# Coupon and Promo Code Management

An implementation guide to a coupon system with admin RBAC, per-user usage tracking, expiry, and usage limits.

## Overview

- Only the admin role can create coupons, deactivate them, and view usage history
- Regular users can use each coupon only once (`UNIQUE (coupon_id, user_id)`)
- `discount_pct`: integer from 1 to 100 (validation required)
- `max_uses = 0` means no limit
- `expires_at` is an ISO 8601 string (NULL = no expiry)
- `user_id` is taken **only from the `X-User-Id` header** (it cannot be injected through the body)

## Endpoints

| Method | Path | Description | Access |
|---|---|---|---|
| `POST` | `/coupons` | Create a coupon | Admin |
| `GET` | `/coupons/{code}` | Get coupon information | Anyone |
| `POST` | `/coupons/{code}/use` | Use a coupon (once per user) | Authenticated |
| `GET` | `/coupons/{code}/uses` | List usage history | Admin |
| `DELETE` | `/coupons/{code}` | Deactivate a coupon | Admin |

## Database Schema

```sql
CREATE TABLE users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user',
    created_at TEXT NOT NULL,
    CHECK (role IN ('user', 'admin'))
);

CREATE TABLE coupons (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT NOT NULL UNIQUE,
    discount_pct INTEGER NOT NULL CHECK (discount_pct >= 1 AND discount_pct <= 100),
    max_uses INTEGER NOT NULL DEFAULT 0,
    use_count INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    expires_at TEXT,
    created_by INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (created_by) REFERENCES users(id)
);

CREATE TABLE coupon_uses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    coupon_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    used_at TEXT NOT NULL,
    UNIQUE (coupon_id, user_id),
    FOREIGN KEY (coupon_id) REFERENCES coupons(id),
    FOREIGN KEY (user_id) REFERENCES users(id)
);
```

At the DB level, `UNIQUE (coupon_id, user_id)` prevents the same user from using a coupon twice.

## Admin Check Pattern

```php
private function requireUserId(ServerRequestInterface $request): ?int
{
    $val = $request->getHeaderLine('X-User-Id');
    return $val !== '' ? (int) $val : null;
}

private function isAdmin(ServerRequestInterface $request): bool
{
    return $request->getHeaderLine('X-User-Role') === 'admin';
}

// at the top of handleCreate / handleDeactivate / handleListUses
$actorId = $this->requireUserId($request);
if ($actorId === null) {
    return $this->responseFactory->create(['error' => 'authentication required'], 401);
}
if (!$this->isAdmin($request)) {
    return $this->responseFactory->create(['error' => 'admin role required'], 403);
}
```

## Order of Checks When Using a Coupon

```php
// 1. Authentication check
if ($actorId === null) { return 401; }

// 2. Coupon existence check
$coupon = $this->repository->findByCode($code);
if ($coupon === null) { return 404; }

// 3. is_active check
if (!(bool) $coupon['is_active']) { return 422 'not active'; }

// 4. Expiry check
$now = date('c');
if ($coupon['expires_at'] !== null && $now > $coupon['expires_at']) { return 422 'expired'; }

// 5. max_uses check (0 means unlimited)
if ($maxUses > 0 && $coupon['use_count'] >= $maxUses) { return 422 'limit reached'; }

// 6. Per-user duplicate check (application-layer check of the UNIQUE constraint)
$existing = $this->repository->findUse($coupon['id'], $actorId);
if ($existing !== null) { return 422 'already used'; }

// 7. Record the use + increment use_count
$this->repository->recordUse($coupon['id'], $actorId, $now);
return 201;
```

## Recording Coupon Use

```php
public function recordUse(int $couponId, int $userId, string $now): int
{
    $id = $this->executor->insert(
        'INSERT INTO coupon_uses (coupon_id, user_id, used_at) VALUES (?, ?, ?)',
        [$couponId, $userId, $now]
    );
    $this->executor->execute(
        'UPDATE coupons SET use_count = use_count + 1 WHERE id = ?',
        [$couponId]
    );
    return $id;
}
```

The `use_count` increment runs in the same operation as the INSERT.
On MySQL, `use_count = use_count + 1` works atomically under concurrent access.

## discount_pct Validation

```php
$discountPct = isset($body['discount_pct']) && is_int($body['discount_pct']) ? $body['discount_pct'] : null;
if ($discountPct === null || $discountPct < 1 || $discountPct > 100) {
    return $this->responseFactory->create(['error' => 'discount_pct must be 1-100'], 422);
}
```

`CHECK (discount_pct >= 1 AND discount_pct <= 100)` also guarantees this on the DB side,
but the application layer rejects invalid values first and returns a proper 422.

## Response Examples

### POST /coupons (create)
```json
{
  "id": 1,
  "code": "SUMMER20",
  "discount_pct": 20,
  "max_uses": 100,
  "use_count": 0,
  "is_active": true,
  "expires_at": "2026-08-31T23:59:59+00:00",
  "created_by": 1,
  "created_at": "2026-05-21T..."
}
```

### POST /coupons/{code}/use (use)
```json
{
  "id": 42,
  "coupon_id": 1,
  "code": "SUMMER20",
  "discount_pct": 20,
  "user_id": 7,
  "used_at": "2026-05-21T..."
}
```

## Preventing user_id Injection

Always take `user_id` from the `X-User-Id` header.
Ignore any `user_id` field in the request body.

```php
// Bad: $userId = (int) $body['user_id'];  // attacker-controlled
// Good:
$actorId = $this->requireUserId($request);  // X-User-Id header only
```
