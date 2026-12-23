---
title: "Wishlist Management"
category: product
tags: [wishlist, priority, visibility, idor]
difficulty: intermediate
related: [wish-list-api, media-watchlist]
---

# Wishlist Management

An implementation guide to wishlists with priorities and notes.
It covers the existence-hiding pattern, idempotent adds, and multiple path parameters.

## Overview

- Users create named wishlists (public/private)
- Products are added to each wishlist (`priority`: high/medium/low, optional `note`)
- Private wishlists return 404 to non-owners (existence-hiding pattern)
- Adding a product is idempotent (200 if it already exists, 201 if new)
- No ordering (no position management) — the main difference from content collections (FT149)

## Endpoints

| Method | Path | Description |
|---|---|---|
| `POST` | `/wishlists` | Create a wishlist |
| `GET` | `/wishlists/{id}` | Get a wishlist (public or your own) |
| `PUT` | `/wishlists/{id}` | Change the name or visibility |
| `DELETE` | `/wishlists/{id}` | Delete a wishlist |
| `POST` | `/wishlists/{id}/items` | Add a product (idempotent) |
| `DELETE` | `/wishlists/{id}/items/{productId}` | Remove a product |

## Database Design

```sql
CREATE TABLE wishlists (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    is_public INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE wishlist_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    wishlist_id INTEGER NOT NULL,
    product_id INTEGER NOT NULL,
    priority TEXT NOT NULL DEFAULT 'medium',
    note TEXT,
    added_at TEXT NOT NULL,
    UNIQUE (wishlist_id, product_id),
    CHECK (priority IN ('high', 'medium', 'low')),
    FOREIGN KEY (wishlist_id) REFERENCES wishlists(id),
    FOREIGN KEY (product_id) REFERENCES products(id)
);
```

Unlike content collections (FT149), there is no `position` column.
`UNIQUE (wishlist_id, product_id)` is the database-level defense for idempotent adds.

## Existence-Hiding Pattern

```php
$isOwner = $actorId !== null && (int) $wishlist['user_id'] === $actorId;
$isPublic = (bool) $wishlist['is_public'];

if (!$isOwner && !$isPublic) {
    return $this->responseFactory->create(['error' => 'wishlist not found'], 404);
}
```

Only GET returns 404. PUT/DELETE/POST items return 403 to make the lack of owner permission explicit.

## Idempotent Item Addition

```php
$existing = $this->repository->findItem($id, $productId);
if ($existing !== null) {
    return $this->responseFactory->create([
        'message' => 'already in wishlist',
        'product_id' => $productId,
        'priority' => $existing['priority'],
        'note' => $existing['note'],
    ], 200);
}
$now = date('c');
$this->repository->addItem($id, $productId, $priority, $note, $now);
return $this->responseFactory->create([...], 201);
```

## priority Validation (Invalid Values Fall Back to the Default)

```php
private const array VALID_PRIORITIES = ['high', 'medium', 'low'];

$priority = isset($body['priority']) && is_string($body['priority'])
    && in_array($body['priority'], self::VALID_PRIORITIES, true)
    ? $body['priority']
    : 'medium';
```

By design, an invalid priority value falls back to `'medium'` instead of causing an error.
For forward compatibility, unknown priorities sent by clients can be handled safely.

## GET /wishlists/{id} Example Response

```json
{
  "id": 1,
  "user_id": 1,
  "name": "Birthday Wishlist",
  "is_public": true,
  "item_count": 2,
  "items": [
    {
      "product_id": 3,
      "product_name": "Wireless Headphones",
      "priority": "high",
      "note": "Black color preferred",
      "added_at": "2026-05-21T..."
    },
    {
      "product_id": 1,
      "product_name": "Coffee Mug",
      "priority": "low",
      "note": null,
      "added_at": "2026-05-21T..."
    }
  ],
  "created_at": "2026-05-21T...",
  "updated_at": "2026-05-21T..."
}
```

## Differences Between Collections and Wishlists

| Aspect | Collection (FT149) | Wishlist (FT151) |
|---|---|---|
| Ordering | Managed with position | None (order added) |
| Item metadata | None | priority + note |
| Limit | 50 items | None |
| Use cases | Reading lists, curation | Wish lists, gift registries |

## Ownership Check Pattern

```php
if ((int) $wishlist['user_id'] !== $actorId) {
    return $this->responseFactory->create(['error' => 'access denied'], 403);
}
```

The same pattern is used for the PUT, DELETE, and POST items endpoints.
