---
title: "Receiving Payment Webhooks Implementation Guide"
category: infrastructure
tags: [webhook, payment, signature-verification, idempotency]
difficulty: intermediate
related: [webhook-delivery, inbound-webhook-receiver, webhook-signature-verification]
---

# Receiving Payment Webhooks Implementation Guide

## Overview

This guide explains how to use NENE2 to implement an API that receives payment webhooks.
It covers HMAC-SHA256 signature verification, idempotent processing (a UNIQUE constraint on event_id), and status transition guards.

---

## Database Schema

```sql
CREATE TABLE payments (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    external_id TEXT    NOT NULL UNIQUE,
    amount      INTEGER NOT NULL,               -- smallest currency unit (yen, cents)
    currency    TEXT    NOT NULL DEFAULT 'usd',
    status      TEXT    NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending', 'succeeded', 'failed', 'refunded')),
    created_at  TEXT    NOT NULL,
    updated_at  TEXT    NOT NULL
);

CREATE TABLE webhook_events (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id     TEXT    NOT NULL UNIQUE,   -- idempotency key
    event_type   TEXT    NOT NULL,
    payload      TEXT    NOT NULL,          -- JSON
    processed_at TEXT    NOT NULL
);
```

`webhook_events.event_id` is the core of **idempotent processing**. Even if the same `event_id` is received twice, it is processed only once.

---

## Endpoint Design

| Method | Path | Description |
|---|---|---|
| POST | `/webhooks/payment` | Receive and process a webhook event |
| GET | `/payments` | List payments |
| GET | `/payments/{id}` | Payment details |

---

## Status Transitions

```
[created] → pending → succeeded → refunded
                    ↘ failed
```

Transitions are managed in a table:

```php
private const array VALID_TRANSITIONS = [
    'payment.succeeded' => ['from' => 'pending',   'to' => 'succeeded'],
    'payment.failed'    => ['from' => 'pending',   'to' => 'failed'],
    'payment.refunded'  => ['from' => 'succeeded', 'to' => 'refunded'],
];
```

Invalid transitions (such as failed → succeeded) return 409 Conflict.

---

## Design Notes

### HMAC-SHA256 Signature Verification

Verify the entire request body with HMAC-SHA256, using the Stripe-compatible `X-Webhook-Signature: sha256=<hex>` header:

```php
private function verifySignature(string $body, string $header): bool
{
    if (!str_starts_with($header, 'sha256=')) {
        return false;
    }
    $provided = substr($header, 7);
    $expected = hash_hmac('sha256', $body, $this->webhookSecret);
    return hash_equals($expected, $provided); // prevents timing attacks
}
```

`hash_equals()` compares in constant time. `===` and `strcmp()` exit early and are therefore vulnerable.

### Idempotent Processing

Webhook providers retry deliveries. Use `event_id` to eliminate duplicates:

```php
// Check before processing
if ($this->repo->isEventProcessed($eventId)) {
    return $this->json->create(['status' => 'already_processed']);
}

// Record after processing
$this->repo->recordEvent($eventId, $eventType, $payload, $now);
```

### Processing Order

```
1. Verify the signature → 401
2. Check for a duplicate event_id → 200 already_processed
3. Process according to event type
4. Record in webhook_events
5. Return 200 processed
```

**Verifying the signature first** prevents an attacker from polluting the event_id table.

### Return 200 for Unknown Event Types

When a provider adds a new event type, returning a 4xx triggers retries.
Silently acknowledge unknown types with 200 and record them:

```php
// Unknown event type — acknowledge without processing
return null; // → 200 processed
```

### Testing: Generate Signatures with an Injected SECRET

```php
private const string SECRET = 'test-webhook-secret';

private function signedReq(string $path, array $body): ResponseInterface
{
    $rawBody = json_encode($body);
    $sig     = 'sha256=' . hash_hmac('sha256', $rawBody, self::SECRET);
    // ...
}
```

Pass the same secret to the app with `AppFactory::createSqlite($dbFile, self::SECRET)`.

---

## Example Event Payloads

### payment.created

```json
{
  "event_id": "evt_001",
  "event_type": "payment.created",
  "data": {"id": "pay_abc", "amount": 5000, "currency": "jpy"}
}
```

### payment.succeeded

```json
{
  "event_id": "evt_002",
  "event_type": "payment.succeeded",
  "data": {"id": "pay_abc"}
}
```

### Response (success)

```json
{"status": "processed", "event_type": "payment.succeeded"}
```

### Response (idempotent redelivery)

```json
{"status": "already_processed"}
```

---

## Reference Implementation

`../NENE2-FT/paymentlog/` — FT163 field trial (18 tests, signature verification, idempotent processing, transition guards)
