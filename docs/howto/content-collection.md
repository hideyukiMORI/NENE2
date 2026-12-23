---
title: "Content Collections"
category: product
tags: [collections, visibility, idor-prevention, idempotent, ordering]
difficulty: intermediate
related: [collection-api, bookmark-api, content-pinning]
---

# Content Collections

An implementation guide to a system of curated article collections (public/private).
It covers visibility settings, IDOR prevention (hiding existence), idempotent adds, and keeping positions contiguous.

## Overview

- Users create named collections (lists)
- Articles are added to each collection (up to 50)
- `is_public` flag: anyone can view a public collection
- Private collections return 404 to non-owners (existence-hiding pattern)
- Adding an article is idempotent (200 if already present, 201 if new)
- Positions are realigned automatically after an item is removed

## Endpoints

| Method | Path | Description |
|---|---|---|
| `POST` | `/collections` | Create a collection |
| `GET` | `/collections/{id}` | Get a collection (public or your own) |
| `PUT` | `/collections/{id}` | Change a collection's name or visibility |
| `DELETE` | `/collections/{id}` | Delete a collection |
| `POST` | `/collections/{id}/items` | Add an article (idempotent) |
| `DELETE` | `/collections/{id}/items/{articleId}` | Remove an article |

## Database Schema

```sql
CREATE TABLE collections (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    is_public INTEGER NOT NULL DEFAULT 0,  -- 0=private, 1=public
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE collection_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    collection_id INTEGER NOT NULL,
    article_id INTEGER NOT NULL,
    position INTEGER NOT NULL,
    added_at TEXT NOT NULL,
    UNIQUE (collection_id, article_id),
    FOREIGN KEY (collection_id) REFERENCES collections(id),
    FOREIGN KEY (article_id) REFERENCES articles(id)
);
```

## Existence-Hiding Pattern (IDOR Prevention)

Access to a private collection returns **404**, not 403.
A 403 would leak the fact that the collection exists but the caller lacks permission.

```php
if (!$isOwner && !$isPublic) {
    return $this->responseFactory->create(['error' => 'collection not found'], 404);
}
```

## Idempotent Item Add

```php
$existing = $this->repository->findItem($id, $articleId);
if ($existing !== null) {
    return $this->responseFactory->create(['message' => 'already in collection', 'article_id' => $articleId], 200);
}

$count = $this->repository->countItems($id);
if ($count >= CollectionRepository::maxItems()) {
    return $this->responseFactory->create(['error' => 'collection is full', 'max' => 50], 422);
}

$this->repository->addItem($id, $articleId, date('c'));
return $this->responseFactory->create(['message' => 'article added', 'article_id' => $articleId], 201);
```

The limit check runs only for articles that have not been added yet.
Articles already in the collection do not affect the limit (idempotent call).

## Position Realignment after Item Removal

```php
public function removeItem(int $collectionId, int $articleId): void
{
    $item = $this->findItem($collectionId, $articleId);
    $removedPosition = (int) $item['position'];
    $this->executor->execute('DELETE FROM collection_items WHERE collection_id = ? AND article_id = ?', ...);
    $this->executor->execute(
        'UPDATE collection_items SET position = position - 1 WHERE collection_id = ? AND position > ?',
        [$collectionId, $removedPosition]
    );
}
```

The `position` of each item after the removed one is decreased by one to close the gap.

## GET /collections/{id} Response Example

```json
{
  "id": 1,
  "user_id": 1,
  "name": "My Reading List",
  "is_public": false,
  "item_count": 2,
  "items": [
    {"article_id": 3, "title": "Article 3", "position": 1, "added_at": "2026-05-21T..."},
    {"article_id": 1, "title": "Article 1", "position": 2, "added_at": "2026-05-21T..."}
  ],
  "created_at": "2026-05-21T...",
  "updated_at": "2026-05-21T..."
}
```

## Ownership Check Pattern

Every mutating endpoint (PUT/DELETE/POST items) checks ownership:

```php
if ((int) $collection['user_id'] !== $actorId) {
    return $this->responseFactory->create(['error' => 'access denied'], 403);
}
```

For GET, branch between 404 and 200 based on visibility and ownership; do not use 403.
