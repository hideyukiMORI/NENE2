---
title: "Content Versioning Implementation Guide"
category: product
tags: [versioning, append-only, rollback, history, content]
difficulty: intermediate
related: [document-versioning, article-versioning-api, draft-publish-workflow]
---

# Content Versioning Implementation Guide

## Overview

This guide explains how to implement content versioning with NENE2: full history retention, access to specific versions, and rollback.
Every version of an article is kept append-only, and the article can be rolled back to any revision.

---

## Database Schema

```sql
CREATE TABLE articles (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    title           TEXT    NOT NULL,
    body            TEXT    NOT NULL,
    current_version INTEGER NOT NULL DEFAULT 1,
    created_at      TEXT    NOT NULL,
    updated_at      TEXT    NOT NULL
);

CREATE TABLE article_versions (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    article_id INTEGER NOT NULL,
    version    INTEGER NOT NULL,
    title      TEXT    NOT NULL,
    body       TEXT    NOT NULL,
    created_at TEXT    NOT NULL,
    UNIQUE (article_id, version),
    FOREIGN KEY (article_id) REFERENCES articles(id)
);
```

`articles` is the parent table and holds the current, latest version.
`article_versions` accumulates the content change history **append-only**.

---

## Endpoints

| Method | Path | Description |
|---|---|---|
| POST | `/articles` | Create an article (initial commit as v1) |
| GET | `/articles/{id}` | Get the latest version |
| PUT | `/articles/{id}` | Update (appends a new version) |
| GET | `/articles/{id}/versions` | List versions |
| GET | `/articles/{id}/versions/{version}` | Get a specific version |
| POST | `/articles/{id}/rollback` | Roll back to the specified version |

---

## Design Notes

### Append-Only Versioning

Both update and rollback **append a new version**. Existing rows are never overwritten:

```php
public function update(int $id, string $title, string $body, string $now): bool
{
    $article     = $this->find($id);
    $nextVersion = (int) $article['current_version'] + 1;

    $this->db->insert(
        'UPDATE articles SET title = ?, body = ?, current_version = ?, updated_at = ? WHERE id = ?',
        [$title, $body, $nextVersion, $now, $id],
    );
    $this->db->insert(
        'INSERT INTO article_versions (article_id, version, title, body, created_at) VALUES (?, ?, ?, ?, ?)',
        [$id, $nextVersion, $title, $body, $now],
    );
    return true;
}
```

**Benefits**: any version can be read at any time. DB rollback and logical rollback are independent of each other.

### Rollback = Saved as a New Version

A rollback is the operation of creating a new version from the content of a specific version.
As a result, **the rollback itself stays in the history** and can be used for auditing:

```
v1: Original title
v2: Modified title
v3: Original title  ← rollback to v1 is saved here as a new version
```

```php
public function rollback(int $id, int $version, string $now): bool
{
    $target      = $this->findVersion($id, $version);   // version to roll back to
    $article     = $this->find($id);
    $nextVersion = (int) $article['current_version'] + 1;

    // save the target version's content as a new version
    $this->db->insert('UPDATE articles SET title = ?, body = ?, current_version = ? ...', [...]);
    $this->db->insert('INSERT INTO article_versions ...', [$id, $nextVersion, $target['title'], $target['body'], $now]);
    return true;
}
```

### Exclude the Body from the Version List

The list API omits `body` and returns metadata only. `body` is included when fetching a single version:

```
GET /articles/{id}/versions → [{version: 1, title: "...", created_at: "..."}, ...]
GET /articles/{id}/versions/1 → {version: 1, title: "...", body: "...", created_at: "..."}
```

### PHPStan: Reconciling Nullable Return Values with Null Checks

When `find()` is called again after a rollback, PHPStan may treat the null check as "always true".
Designing `formatArticle(?array)` to accept null makes the assert unnecessary:

```php
// NG: PHPStan treats the assert as "always true"
$article = $this->repo->find($id);
assert($article !== null);
return $this->json->create($this->formatArticle($article));

// OK: design formatArticle to accept null
return $this->json->create(array_merge($this->formatArticle($this->repo->find($id)), ['rolled_back_from' => $version]));
```

---

## Response Examples

### POST /articles

```json
{
  "id": 1,
  "title": "My Post",
  "body": "Hello world",
  "current_version": 1,
  "created_at": "2026-01-01T00:00:00Z",
  "updated_at": "2026-01-01T00:00:00Z"
}
```

### GET /articles/{id}/versions

```json
{
  "versions": [
    {"id": 1, "article_id": 1, "version": 1, "title": "My Post", "created_at": "..."},
    {"id": 2, "article_id": 1, "version": 2, "title": "Updated", "created_at": "..."}
  ],
  "count": 2
}
```

### POST /articles/{id}/rollback

```json
{
  "id": 1,
  "title": "My Post",
  "current_version": 3,
  "rolled_back_from": 1
}
```

---

## Reference Implementation

`../NENE2-FT/contentvlog/` — FT162 field trial (18 tests; append-only history, rollback)
