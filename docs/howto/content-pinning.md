---
title: "Content Pinning"
category: product
tags: [pinning, ordering, idempotent, position-management]
difficulty: intermediate
related: [pin-bookmark-ordering, bookmark-api, content-collection]
---

# Content Pinning

An implementation guide to pinning content (articles).
It covers ordered pins, limit enforcement, idempotent adds, and automatic position realignment.

## Overview

- Users pin articles (up to 10)
- Order is managed with the `position` column (starting at 1)
- Idempotent add (200 if already pinned, 201 if new)
- Gaps in the positions are closed automatically after an unpin
- The order can be changed freely with `PUT /pins/order`

## Endpoints

| Method | Path | Description |
|---|---|---|
| `POST` | `/pins` | Pin an article (idempotent) |
| `DELETE` | `/pins/{articleId}` | Unpin an article |
| `GET` | `/pins` | List pins (ordered) |
| `PUT` | `/pins/order` | Change the pin order |

## Database Schema

```sql
CREATE TABLE pins (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    article_id INTEGER NOT NULL,
    position INTEGER NOT NULL,    -- starts at 1, contiguous integers
    pinned_at TEXT NOT NULL,
    UNIQUE (user_id, article_id), -- each user can pin an article only once
    FOREIGN KEY (user_id) REFERENCES users(id),
    FOREIGN KEY (article_id) REFERENCES articles(id)
);
```

## Idempotent Pin Add

```php
public function pin(int $userId, int $articleId, string $now): bool
{
    $existing = $this->findPin($userId, $articleId);
    if ($existing !== null) {
        return false;  // already pinned: false = 200
    }
    $nextPosition = $this->maxPosition($userId) + 1;
    $this->executor->execute('INSERT INTO pins ...', [$userId, $articleId, $nextPosition, $now]);
    return true;  // new: true = 201
}
```

Return value `true` → 201 Created, `false` → 200 OK (the caller decides the status).

## Closing Position Gaps after Unpin

```php
public function unpin(int $userId, int $articleId): bool
{
    $removedPosition = (int) $existing['position'];
    $this->executor->execute('DELETE FROM pins WHERE user_id = ? AND article_id = ?', [...]);
    // shift everything after the removed position forward by one
    $this->executor->execute(
        'UPDATE pins SET position = position - 1 WHERE user_id = ? AND position > ?',
        [$userId, $removedPosition]
    );
    return true;
}
```

Positions are realigned automatically so that no gaps appear.

## Limit Check

```php
if ($this->repository->countPins($actorId) >= $this->repository->maxPins()) {
    $existing = $this->repository->findPin($actorId, $articleId);
    if ($existing === null) {
        return $this->responseFactory->create([
            'error' => 'pin limit reached',
            'max' => $this->repository->maxPins()
        ], 422);
    }
}
```

Re-pinning an already pinned article (idempotent) skips the limit check.

## Changing the Order (reorder)

```php
public function reorder(int $userId, array $orderedArticleIds): bool
{
    $currentPins = $this->listPins($userId);
    $currentIds = array_map(fn (array $p) => (int) $p['article_id'], $currentPins);
    sort($currentIds);
    $sortedInput = $orderedArticleIds;
    sort($sortedInput);
    if ($currentIds !== $sortedInput) {
        return false;  // does not match the current pin list
    }
    foreach ($orderedArticleIds as $position => $articleId) {
        $this->executor->execute(
            'UPDATE pins SET position = ? WHERE user_id = ? AND article_id = ?',
            [$position + 1, $userId, $articleId]
        );
    }
    return true;
}
```

If `article_ids` does not contain exactly the same articles as the current pin list (the order may differ), the response is 422.
Only reordering is accepted, with no additions or removals.

## GET /pins Response

```json
{
  "pins": [
    {"article_id": 3, "title": "Article 3", "position": 1, "pinned_at": "2026-05-21T10:00:00+00:00"},
    {"article_id": 1, "title": "Article 1", "position": 2, "pinned_at": "2026-05-21T09:00:00+00:00"}
  ],
  "count": 2
}
```

Sorted by `position` ascending. Fetched via a JOIN with `ORDER BY p.position ASC`.

## Freeing Up the Limit (unpin to allow a new pin)

```
10 pins → DELETE /pins/{id} → 9 pins → POST /pins can add again
```

The limit is evaluated dynamically against the current count, so a new pin is possible immediately after an unpin.
