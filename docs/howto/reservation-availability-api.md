---
title: "How-to: Reservation & Availability API"
category: product
tags: [reservation, booking, availability, overlap-detection, cancel]
difficulty: intermediate
related: [resource-reservation-booking, resource-booking, prevent-double-booking]
---

# How-to: Reservation & Availability API

> **FT reference**: FT336 (`NENE2-FT/reservelog`) — Resource reservation system with half-open interval overlap detection, status-aware availability query, cancel-and-rebook semantics, and ATK cracker-mindset attack assessment, 17 tests / 24 assertions PASS.

This guide shows how to build a stateless reservation API where bookings have a lifecycle (`active` → `cancelled`) and the availability view filters by date range and status.

## Schema

```sql
CREATE TABLE resources (
    id   INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT    NOT NULL UNIQUE
);

CREATE TABLE reservations (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    resource_id INTEGER NOT NULL REFERENCES resources(id),
    booker      TEXT    NOT NULL,  -- opaque identifier (name, email, user_id string)
    starts_at   TEXT    NOT NULL,
    ends_at     TEXT    NOT NULL,
    status      TEXT    NOT NULL DEFAULT 'active',  -- 'active' | 'cancelled'
    created_at  TEXT    NOT NULL
);
```

`status` tracks whether a reservation is active or cancelled. Only `active` reservations block future bookings.

## Endpoints

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/resources` | Create a resource |
| `POST` | `/reservations` | Book a slot |
| `GET`  | `/reservations/{id}` | Get reservation detail |
| `DELETE` | `/reservations/{id}` | Cancel a reservation |
| `GET`  | `/resources/{id}/availability` | List active reservations in range |

## Create Resource

```php
POST /resources
{"name": "Conference Room"}
→ 201  {"id": 1, "name": "Conference Room"}

POST /resources  {}
→ 422  // name required

// Same name again: the UNIQUE violation is not caught in the trial
POST /resources  {"name": "Conference Room"}
→ 500  // catch it and return 409 in your own API
```

## Book a Slot

```php
POST /reservations
{
  "resource_id": 1,
  "booker": "alice",
  "starts_at": "2026-06-01 09:00:00",
  "ends_at": "2026-06-01 10:00:00"
}
→ 201  {"id": 1, "booker": "alice", "status": "active", ...}
```

### Validation

```php
// ends_at before starts_at
→ 422

// starts_at == ends_at (zero duration)
→ 422

// Missing required fields
{"resource_id": 1}  → 422
```

These are the only checks the trial makes. It compares `starts_at` and `ends_at` as plain strings and does not check the date format (ATK-09), reject past dates (ATK-08), or check that the resource exists (ATK-05).

### Overlap Prevention

The overlap check uses **half-open intervals**: `[starts_at, ends_at)`.

```php
// Bodies are shortened: real requests send every field, with full "YYYY-MM-DD HH:MM:SS" values
// Existing: 09:00–10:00
POST /reservations  {"starts_at": "09:30", "ends_at": "10:30"}  → 409  ❌ overlap
POST /reservations  {"starts_at": "09:00", "ends_at": "10:00"}  → 409  ❌ identical
POST /reservations  {"starts_at": "09:15", "ends_at": "09:45"}  → 409  ❌ contained

// Adjacent — end of first == start of second → NOT a conflict
POST /reservations  {"starts_at": "10:00", "ends_at": "11:00"}  → 201  ✅

// Different resource — no conflict even if same times
POST /reservations  {"resource_id": 2, "starts_at": "09:00", "ends_at": "10:00"}  → 201  ✅
```

```sql
-- Conflict query (only check active reservations)
SELECT COUNT(*) FROM reservations
WHERE resource_id = ?
  AND status = 'active'
  AND starts_at < ?   -- existing.starts_at < new.ends_at
  AND ends_at   > ?   -- existing.ends_at > new.starts_at
```

The trial runs this query and the `INSERT` as two separate statements, without a transaction. That stops overlapping requests that arrive one after another, but not concurrent ones (ATK-02). The comparison is also only correct when every stored value uses the same date format (ATK-03).

## Get Reservation

```php
GET /reservations/1
→ 200  {"id": 1, "booker": "alice", "status": "active", ...}

GET /reservations/999
→ 404
```

## Cancel Reservation

```php
DELETE /reservations/1
→ 200  {"id": 1, "status": "cancelled"}

// Already cancelled
DELETE /reservations/1
→ 409  // cannot cancel twice

// Not found — the trial does not distinguish this from "already cancelled"
DELETE /reservations/999
→ 409
```

**Cancellation is soft**: the record is retained with `status = 'cancelled'`. Cancelled slots are freed for rebooking.

```php
// After cancel, same slot can be rebooked
DELETE /reservations/1               → 200
POST /reservations  {same slot...}   → 201  ✅ slot is free
```

## Availability View

```php
GET /resources/1/availability?from=2026-06-01&to=2026-06-02
→ 200
{
  "resource_id": 1,
  "from": "2026-06-01",
  "to": "2026-06-02",
  "reservations": [
    {"id": 1, "booker": "alice", "starts_at": "2026-06-01 09:00:00", "ends_at": "2026-06-01 10:00:00", ...},
    {"id": 2, "booker": "bob",   "starts_at": "2026-06-01 11:00:00", "ends_at": "2026-06-01 12:00:00", ...}
  ]
}

// Cancelled reservations are NOT included
// Missing from/to params
GET /resources/1/availability
→ 422
```

---

## ATK Assessment — Cracker-Mindset Attack Test

### ATK-01 — Cancel Another Booker's Reservation ⚠️ EXPOSED

**Attack**: Attacker guesses or discovers a reservation ID and sends `DELETE /reservations/{id}` to cancel someone else's booking.
**Result**: EXPOSED — There is no authentication check on DELETE. Any client who knows a reservation ID can cancel it. Mitigation: require an authentication token or a secret cancel-token issued at booking time (similar to an appointment confirmation code).

---

### ATK-02 — Double-Booking via Rapid Cancel + Rebook Race ⚠️ EXPOSED

**Attack**: Attacker cancels a reservation and simultaneously resubmits it to hold the slot exclusively while others are blocked.
**Result**: EXPOSED — The overlap check and the `INSERT` are two separate statements, with no transaction and no constraint behind them. After a cancel, two simultaneous bookings can both pass the check before either one inserts; both return 201 and the slot holds two `active` reservations. Mitigation: make the check and the insert atomic. On SQLite, use one statement (`INSERT INTO reservations (...) SELECT ... WHERE NOT EXISTS (<conflict query>)`) and return 409 when no row was inserted, or run both statements inside `BEGIN IMMEDIATE`. On MySQL or PostgreSQL, lock the resource row with `SELECT ... FOR UPDATE` in the same transaction first. A `UNIQUE` constraint on the start time alone stops identical start times but not partial overlaps.

---

### ATK-03 — Inject Overlap to Absorb Adjacent Slots ⚠️ PARTIALLY BLOCKED

**Attack**: Attacker submits a booking with `starts_at` crafted to exactly match an existing booking boundary, hoping to "absorb" adjacent slots.
**Result**: PARTIALLY BLOCKED — When every request uses the same date format, half-open intervals work: `starts_at == existing.ends_at` is adjacent and returns 201, and any overlap past the boundary returns 409. But the query compares strings, so the same boundary in another notation gets through: with `2026-06-01 09:00:00`–`10:00:00` already booked, `2026-06-01T09:00:00`–`2026-06-01T10:00:00` returns 201 and double-books the slot. Mitigation: parse both values and store them in one canonical format (and one time zone) before running the conflict query.

---

### ATK-04 — SQL Injection via `booker` Field 🚫 BLOCKED

**Attack**: Attacker sends `"booker": "alice'; DROP TABLE reservations--"` to corrupt the DB.
**Result**: BLOCKED — All queries use parameterized statements. `booker` is inserted as a bound value, never interpolated.

---

### ATK-05 — Overflow `resource_id` to Access Unreachable Resources 🚫 BLOCKED

**Attack**: Attacker sends `resource_id: 9999999999999999999` to bypass validation.
**Result**: BLOCKED — `resource_id` must be a positive integer. The overflow value is decoded as a float and rejected with 422. An unknown ID that fits in an integer (e.g. `999`) is stopped only by the foreign key: nothing is stored, but the uncaught violation returns 500. Add a resource existence check before booking to return 404 instead.

---

### ATK-06 — Cancel Already-Cancelled Reservation to Cause State Confusion 🚫 BLOCKED

**Attack**: Attacker sends `DELETE /reservations/1` twice, hoping the second call re-activates the booking or corrupts status.
**Result**: BLOCKED — The second cancel returns 409 Conflict. The application checks `status = 'active'` before cancelling; `status = 'cancelled'` records are not modified.

---

### ATK-07 — Availability Query with Massive Date Range (DoS) ⚠️ EXPOSED

**Attack**: Attacker sends `GET /resources/1/availability?from=2000-01-01&to=2099-12-31` to retrieve a hundred years of data.
**Result**: EXPOSED — No maximum range cap is enforced. The request returns 200 with every active reservation in that window in a single response, without pagination. The table also has no index for this query, so each call scans it in full. Mitigation: cap the `to - from` window (e.g. 31 days), return 422 if exceeded, and add an index on `(resource_id, starts_at)`.

---

### ATK-08 — Book Slot in the Past ⚠️ EXPOSED

**Attack**: Attacker submits `starts_at: "2020-01-01 00:00:00"` to create a historical reservation and potentially manipulate reporting.
**Result**: EXPOSED — The server only validates `ends_at > starts_at`. A booking for `2020-01-01 00:00:00` returns 201 and is stored as `active`. Mitigation: check `starts_at >= now()` and return 422 for past bookings.

---

### ATK-09 — Inject Invalid Date Format ⚠️ EXPOSED

**Attack**: Attacker sends `"starts_at": "not-a-date"` to corrupt the comparison logic.
**Result**: EXPOSED — The date format is never checked; the values only have to be non-empty and in ascending string order. `"starts_at": "not-a-date"` with `"ends_at": "zzz"` returns 201 and is stored. A valid `starts_at` with `"ends_at": "not-a-date"` also returns 201, and from then on every later slot on that resource returns 409, because `not-a-date` sorts after any real date. Mitigation: parse both values with `DateTimeImmutable::createFromFormat('!Y-m-d H:i:s', ...)`, require the parsed value to format back to the same string, and return 422 otherwise.

---

### ATK-10 — Availability for Non-Existent Resource ✅ SAFE

**Attack**: Attacker queries `GET /resources/9999/availability?from=...&to=...` hoping to leak data or bypass auth.
**Result**: SAFE — Resource existence is not checked: an unknown resource returns 200 with an empty `reservations` array. No data leaks, and there is no auth to bypass, because the endpoint is public for every resource. Clients cannot tell an unknown resource from a free one, so add an existence check that returns 404 if that matters.

---

### ATK-11 — Booker Field Too Long (Storage Abuse) ⚠️ EXPOSED

**Attack**: Attacker submits a 1 MB `booker` string to exhaust storage.
**Result**: EXPOSED — No maximum length is enforced on `booker`. A 1,000,000-character value returns 201 and is stored. The only limit is NENE2's default 1 MiB cap on the whole request body, which returns 413 above that size. Mitigation: add a `MAX_BOOKER_LENGTH` constant (e.g. 255 chars) and return 422 if exceeded.

---

### ATK-12 — Multiple Cancels to Free Slots for Flash Booking Attack ⚠️ EXPOSED

**Attack**: Attacker pre-cancels many reservations simultaneously and rapidly rebooks them to monopolize a resource.
**Result**: EXPOSED — Nothing ties a cancel to the original booker or limits how many slots one client can take. One anonymous client can cancel every reservation (200 each) and rebook every slot under its own name (201 each). The overlap check does not help, because the slots really are free after the cancel, and concurrent rebooks can also double-book a slot (ATK-02). Mitigation: authenticate cancels (ATK-01), limit active reservations per booker, rate-limit booking and cancelling, and make the check and the insert atomic (ATK-02).

---

### ATK Summary

| ID | Attack | Result |
|----|--------|--------|
| ATK-01 | Cancel another booker's reservation | ⚠️ EXPOSED |
| ATK-02 | Double-booking via cancel + rebook race | ⚠️ EXPOSED |
| ATK-03 | Overlap injection to absorb adjacent slots | ⚠️ PARTIALLY BLOCKED |
| ATK-04 | SQL injection via booker field | 🚫 BLOCKED |
| ATK-05 | Overflow resource_id | 🚫 BLOCKED |
| ATK-06 | Cancel already-cancelled (state confusion) | 🚫 BLOCKED |
| ATK-07 | Availability query with huge date range | ⚠️ EXPOSED |
| ATK-08 | Book slot in the past | ⚠️ EXPOSED |
| ATK-09 | Invalid date format injection | ⚠️ EXPOSED |
| ATK-10 | Availability for non-existent resource | ✅ SAFE |
| ATK-11 | Booker field too long | ⚠️ EXPOSED |
| ATK-12 | Flash booking monopolization | ⚠️ EXPOSED |

**3 BLOCKED, 1 SAFE, 1 PARTIALLY BLOCKED, 7 EXPOSED** — Critical: authenticate cancel; make the overlap check and insert atomic; validate and normalize date formats. Also reject past bookings, cap the availability date range, limit booker field length, and limit bookings per booker.

---

## What NOT to do

| Anti-pattern | Risk |
|---|---|
| No auth on DELETE /reservations/{id} | Any client can cancel any booking |
| Hard-delete cancelled reservations | Slot history is lost; availability gaps appear in the audit log |
| No status filter in overlap query | Cancelled slots block new bookings |
| Closed intervals in overlap check | Adjacent slots (end = start) are falsely rejected as conflicts |
| No maximum date range on availability | Large range returns every active reservation in one response |
| Accept `starts_at >= ends_at` | Zero or negative duration produces logic errors |
