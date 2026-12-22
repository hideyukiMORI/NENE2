---
title: "How-to: A/B Testing Framework"
category: product
tags: [ab-testing, experimentation, state-machine, analytics]
difficulty: advanced
related: [feature-flags, feature-flag-api]
---

# How-to: A/B Testing Framework

> **FT reference**: FT293 (`NENE2-FT/ablog`) — A/B experiment framework: weighted deterministic variant assignment via crc32 seed, draft→active→stopped state machine, UNIQUE(experiment_id, user_id) idempotent assignment, CVR aggregation in SQL, 16 tests / 26 assertions PASS.

Run controlled experiments by assigning users to variants and collecting conversion events.

## Schema

```sql
CREATE TABLE experiments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft', 'active', 'stopped')),
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE experiment_variants (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    experiment_id INTEGER NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
    name TEXT NOT NULL, weight INTEGER NOT NULL DEFAULT 100,
    UNIQUE(experiment_id, name)
);
CREATE TABLE experiment_assignments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    experiment_id INTEGER NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL, variant_id INTEGER NOT NULL REFERENCES experiment_variants(id),
    assigned_at TEXT NOT NULL, UNIQUE(experiment_id, user_id)
);
CREATE TABLE experiment_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    experiment_id INTEGER NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
    assignment_id INTEGER NOT NULL REFERENCES experiment_assignments(id),
    event_type TEXT NOT NULL, created_at TEXT NOT NULL
);
```

## Routes

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/experiments` | Create experiment (starts in `draft`) |
| `GET` | `/experiments` | List all experiments |
| `GET` | `/experiments/{id}` | Get experiment + variants |
| `PUT` | `/experiments/{id}/status` | Transition status |
| `POST` | `/experiments/{id}/variants` | Add a variant |
| `POST` | `/experiments/{id}/assign` | Assign user to variant (idempotent) |
| `POST` | `/experiments/{id}/events` | Record a conversion event |
| `GET` | `/experiments/{id}/results` | Aggregated CVR per variant |

## Status Lifecycle

```
draft → active → stopped
```

Reject invalid transitions with 422:

```php
private const array VALID_TRANSITIONS = [
    'draft'   => ['active'],
    'active'  => ['stopped'],
    'stopped' => [],
];

$allowed = self::VALID_TRANSITIONS[$current] ?? [];
if (!in_array($status, $allowed, true)) {
    throw new ValidationException([...]);
}
```

## Deterministic Variant Assignment

Each user must always land in the same variant — use `crc32` for a reproducible, stateless bucket:

```php
class VariantAssigner
{
    /** @param list<array<string, mixed>> $variants */
    public function assign(array $variants, string $userId, int $experimentId): ?array
    {
        $totalWeight = array_sum(array_column($variants, 'weight'));
        $seed        = abs(crc32($userId . ':' . $experimentId));
        $bucket      = $seed % $totalWeight;

        $cumulative = 0;
        foreach ($variants as $v) {
            $cumulative += (int) $v['weight'];
            if ($bucket < $cumulative) {
                return $v;
            }
        }
        return $variants[0];
    }
}
```

The database stores the assignment on the first call, and subsequent calls return the stored variant, so each user's assignment stays the same and the database remains the source of truth.

## Idempotent Assignment

```php
// Return existing assignment without re-rolling
$existing = $this->repo->findAssignment($id, $userId);
if ($existing !== null) {
    return $this->json->create($existing);   // 200, not 201
}
// First time: compute and store
$variant      = $this->assigner->assign($variants, $userId, $id);
$assignmentId = $this->repo->createAssignment($id, $userId, $variant['id'], $now);
return $this->json->create($assignment, 201);
```

## Results Aggregation (CVR)

```sql
SELECT ev.id AS variant_id, ev.name AS variant_name,
       COUNT(DISTINCT ea.id) AS assignments,
       COUNT(ee.id) AS events
FROM experiment_variants ev
LEFT JOIN experiment_assignments ea ON ea.variant_id = ev.id
LEFT JOIN experiment_events ee ON ee.assignment_id = ea.id
WHERE ev.experiment_id = ?
GROUP BY ev.id, ev.name, ev.weight
ORDER BY ev.id ASC
```

Then compute CVR in PHP:

```php
$row['cvr'] = $assignments > 0 ? round($events / $assignments, 4) : 0.0;
```

## Guard Rails

- Only `active` experiments accept assignments (409 otherwise).
- Events require the user to be assigned (404 otherwise).
- `UNIQUE(experiment_id, user_id)` prevents double-assignment at the DB level.
- Weights must be positive integers; zero-weight variants are rejected (422).

---

## What NOT to do

| Anti-pattern | Risk |
|---|---|
| Random (non-deterministic) assignment | The same user may get a different variant on each call, which makes the experience inconsistent |
| No `UNIQUE(experiment_id, user_id)` | Concurrent assignments create duplicate rows; user ends up in multiple variants |
| Allow assignment in `draft` or `stopped` status | Draft experiments may not have their final variants yet; stopped experiments should not collect new data |
| Allow backward status transitions | `stopped → active` re-opens a closed experiment; contaminates historical data |
| No weight validation (allow 0) | A total weight of zero causes a division by zero in the bucket calculation |
| Compute CVR in the application from all rows | Requires fetching every row and looping over it; use SQL `GROUP BY` aggregation instead |
| No check that each event has a valid assignment | Events without a valid assignment skew per-variant conversion rates |
