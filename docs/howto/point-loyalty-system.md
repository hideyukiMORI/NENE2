---
title: "Point and Loyalty System"
category: product
tags: [points, loyalty, idempotency, rbac, balance]
difficulty: intermediate
related: [point-ledger-api, credit-ledger]
---

# Point and Loyalty System

An implementation guide to a loyalty system with point earning, spending, balance management, and admin adjustments.
It covers idempotent transactions (reference_id), balance floor protection, and admin RBAC.

## Overview

- Users can earn and spend points
- Only admins can adjust points directly (adjust: add/subtract)
- The balance is tracked through the `balance_after` value stored with each transaction
- Idempotent transactions via `reference_id` (prevents double earning and double spending)
- An amount cap (MAX_EARN_PER_TRANSACTION), rather than `max_uses`, prevents fraudulent bulk earning

## Endpoints

| Method | Path | Description | Permission |
|---|---|---|---|
| `GET` | `/users/{userId}/points` | Get balance | Owner or admin |
| `GET` | `/users/{userId}/points/history` | Get history | Owner or admin |
| `POST` | `/users/{userId}/points/earn` | Earn points | Owner or admin |
| `POST` | `/users/{userId}/points/spend` | Spend points | Owner or admin |
| `POST` | `/users/{userId}/points/adjust` | Adjust points | Admin only |

## Database Design

```sql
CREATE TABLE point_transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('earn', 'spend', 'adjust', 'expire')),
    amount INTEGER NOT NULL CHECK (amount > 0),
    balance_after INTEGER NOT NULL CHECK (balance_after >= 0),
    description TEXT NOT NULL,
    reference_id TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id)
);
```

The `balance_after >= 0` CHECK constraint prevents a negative balance at the database level.
The `amount > 0` CHECK constraint rejects transactions of zero or less at the database level.

## Balance Calculation

```php
public function getBalance(int $userId): int
{
    $row = $this->executor->fetchOne(
        'SELECT balance_after FROM point_transactions WHERE user_id = ? ORDER BY id DESC LIMIT 1',
        [$userId]
    );
    return $row !== null ? (int) $row['balance_after'] : 0;
}
```

The `balance_after` of the latest transaction is the current balance.
Because no separate table holds the balance, the transaction history is the single source of truth (SSOT).

## Idempotent Transactions (reference_id)

```php
if ($referenceId !== null) {
    $existing = $this->repository->findByReferenceId($targetUserId, $referenceId);
    if ($existing !== null) {
        return $this->responseFactory->create($this->formatTransaction($existing), 200);
    }
}
// ... process a new transaction
```

If the `reference_id` already exists, the existing transaction is returned (200).
This prevents double credits and double debits.

## Balance Check When Spending Points

```php
$balance = $this->repository->getBalance($targetUserId);
if ($balance < $amount) {
    return $this->responseFactory->create([
        'error' => 'insufficient points',
        'balance' => $balance,
        'required' => $amount,
    ], 422);
}
$balanceAfter = $balance - $amount;  // always >= 0
```

The balance is checked in the application layer, which together with the database CHECK constraint gives two layers of defense.

## Admin Adjustment (adjust)

```php
// adjust_type: 'add' (default) or 'subtract'
if ($adjustType === 'subtract') {
    if ($balance < $amount) { return 422 'insufficient points for adjustment'; }
    $balanceAfter = $balance - $amount;
} else {
    $balanceAfter = $balance + $amount;
}
$this->repository->addTransaction($userId, 'adjust', $amount, $balanceAfter, $description, null, $now);
```

## Cap Control (MAX_EARN_PER_TRANSACTION)

```php
private const int MAX_EARN_PER_TRANSACTION = 10000;

if ($amount > self::MAX_EARN_PER_TRANSACTION) {
    return $this->responseFactory->create([
        'error' => 'amount exceeds maximum per transaction',
        'max' => self::MAX_EARN_PER_TRANSACTION,
    ], 422);
}
```

This prevents attacks that fraudulently grant a large number of points in a single transaction.

## Access Control

Regular users can view only their own balance and history. Admins can view and operate on the points of all users.

```php
if ($targetUserId !== $actorId && !$this->isAdmin($request)) {
    return $this->responseFactory->create(['error' => 'access denied'], 403);
}
```

earn/spend can only operate on your own points (you cannot increase another user's points yourself).

## Example Responses

### POST /users/2/points/earn
```json
{
  "id": 1,
  "user_id": 2,
  "type": "earn",
  "amount": 100,
  "balance_after": 100,
  "description": "Purchase reward",
  "reference_id": "order-123",
  "created_at": "2026-05-21T..."
}
```

### GET /users/2/points/history
```json
{
  "user_id": 2,
  "balance": 70,
  "transactions": [
    {"id": 2, "type": "spend", "amount": 30, "balance_after": 70, ...},
    {"id": 1, "type": "earn", "amount": 100, "balance_after": 100, ...}
  ]
}
```
