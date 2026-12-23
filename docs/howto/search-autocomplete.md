---
title: "Full-Text Search and Autocomplete API Implementation Guide"
category: api-design
tags: [search, autocomplete, full-text-search, like-query]
difficulty: intermediate
related: [sqlite-fts5-search, use-fts5-search, dynamic-filter-query]
---

# Full-Text Search and Autocomplete API Implementation Guide

## Overview

This guide explains how to implement full-text search and autocomplete endpoints with NENE2.
It covers cross-field search using LIKE, relevance scoring, and prefix completion, all exposed as a REST API.

---

## Database Schema

```sql
CREATE TABLE products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL,
    price_cents INTEGER NOT NULL DEFAULT 0 CHECK (price_cents >= 0),
    created_at TEXT NOT NULL
);
```

---

## Endpoint Design

| Method | Path | Description |
|---|---|---|
| GET | `/search` | Full-text search |
| GET | `/autocomplete` | Name prefix completion |

### Query Parameters

**GET /search**

| Parameter | Required | Default | Description |
|---|---|---|---|
| `q` | ✓ | — | Search query (2 to 100 characters) |
| `category` | — | — | Category filter |
| `limit` | — | 10 | Maximum 50 |
| `offset` | — | 0 | Pagination |

**GET /autocomplete**

| Parameter | Required | Default | Description |
|---|---|---|---|
| `q` | ✓ | — | Prefix (2 to 100 characters) |
| `limit` | — | 5 | Maximum 10 |

---

## Implementation

### SearchRepository

```php
class SearchRepository
{
    public function __construct(private readonly DatabaseQueryExecutorInterface $db) {}

    /** @return array{items: list<array<string, mixed>>, total: int} */
    public function search(string $query, ?string $category, int $limit, int $offset): array
    {
        $lq = strtolower($query);
        $escaped = $this->escapeLike($lq);
        $pattern = '%' . $escaped . '%';
        $prefix  = $escaped . '%';

        $whereConditions = [
            "LOWER(name) LIKE ? ESCAPE '!'",
            "LOWER(description) LIKE ? ESCAPE '!'",
            "LOWER(category) LIKE ? ESCAPE '!'",
        ];
        $whereParams = [$pattern, $pattern, $pattern];
        $whereClause = 'WHERE (' . implode(' OR ', $whereConditions) . ')';

        if ($category !== null) {
            $whereClause .= ' AND LOWER(category) = ?';
            $whereParams[] = strtolower($category);
        }

        $row = $this->db->fetchOne(
            'SELECT COUNT(*) AS cnt FROM products ' . $whereClause,
            $whereParams
        ) ?? ['cnt' => 0];
        $total = (int) $row['cnt'];

        // Relevance: 0 = exact name, 1 = name starts with query, 2 = contains anywhere
        $selectParams = [$lq, $prefix, ...$whereParams, $limit, $offset];
        $items = $this->db->fetchAll(
            "SELECT id, name, description, category, price_cents, created_at,
                    CASE WHEN LOWER(name) = ? THEN 0
                         WHEN LOWER(name) LIKE ? ESCAPE '!' THEN 1
                         ELSE 2
                    END AS relevance
             FROM products " . $whereClause . "
             ORDER BY relevance ASC, id ASC
             LIMIT ? OFFSET ?",
            $selectParams
        );

        return ['items' => $items, 'total' => $total];
    }

    /** @return list<string> */
    public function autocomplete(string $prefix, int $limit): array
    {
        $escaped = $this->escapeLike(strtolower($prefix));
        $rows = $this->db->fetchAll(
            "SELECT DISTINCT name FROM products WHERE LOWER(name) LIKE ? ESCAPE '!' ORDER BY name ASC LIMIT ?",
            [$escaped . '%', $limit]
        );
        return array_map(static fn (array $r): string => (string) $r['name'], $rows);
    }

    private function escapeLike(string $value): string
    {
        // Use ! as escape char to avoid backslash confusion in SQL string literals
        return str_replace(['!', '%', '_'], ['!!', '!%', '!_'], $value);
    }
}
```

### RouteRegistrar (excerpt)

```php
public function register(Router $router): void
{
    $router->get('/search', $this->handleSearch(...));
    $router->get('/autocomplete', $this->handleAutocomplete(...));
}

private function handleSearch(ServerRequestInterface $request): ResponseInterface
{
    $params = $request->getQueryParams();
    $q      = isset($params['q']) ? trim((string) $params['q']) : '';
    $errors = $this->validateQuery($q);

    $limit  = $this->clamp((int) ($params['limit'] ?? 10), 1, 50);
    $offset = max(0, (int) ($params['offset'] ?? 0));
    $cat    = isset($params['category']) && trim((string) $params['category']) !== ''
                ? trim((string) $params['category']) : null;

    if ($errors !== []) {
        throw new ValidationException($errors);
    }

    $result = $this->repo->search($q, $cat, $limit, $offset);

    return $this->json->create([
        'query'    => $q,
        'category' => $cat,
        'total'    => $result['total'],
        'limit'    => $limit,
        'offset'   => $offset,
        'items'    => array_map($this->formatProduct(...), $result['items']),
    ]);
}
```

---

## Design Notes

### Escaping LIKE Special Characters

`%` and `_` are SQL LIKE wildcards. Passing user input through as is causes unintended matches on every row and behavior close to SQL injection.

```php
// Bad: every row matches if the user enters "%_"
$this->db->fetchAll('SELECT * FROM products WHERE name LIKE ?', ['%' . $query . '%']);

// Good: escape the special characters
private function escapeLike(string $value): string
{
    return str_replace(['!', '%', '_'], ['!!', '!%', '!_'], $value);
}
// SQL: WHERE name LIKE ? ESCAPE '!'
```

Using `!` as the escape character avoids double-escaping backslashes in SQL and PHP.

### Relevance Scoring

A LIKE search gives every row the same weight, so `CASE WHEN` is used to add a simple score:

| Score | Condition | Example |
|---|---|---|
| 0 | Name matches exactly | The query "apple iphone 15" matches the name "Apple iPhone 15" |
| 1 | Name starts with the query | Products starting with "Apple" |
| 2 | Contained in the name, description, or category | Description contains "ergonomic" |

```sql
CASE WHEN LOWER(name) = ? THEN 0
     WHEN LOWER(name) LIKE ? ESCAPE '!' THEN 1
     ELSE 2
END AS relevance
```

Pass the parameters in the order `[$lq (exact-match string), $prefix (prefix-match pattern), ...WHERE clause parameters, $limit, $offset]`.

### Autocomplete Uses Prefix Matching Only

Search (`%query%`) and autocomplete (`query%`) serve different purposes.
Returning "contains" matches from autocomplete feels unnatural for type-ahead suggestions.

```php
// Prefix match only: "Apple" → ["Apple iPhone 15", "Apple Watch Series 9"]
$rows = $this->db->fetchAll(
    "SELECT DISTINCT name FROM products WHERE LOWER(name) LIKE ? ESCAPE '!' ORDER BY name ASC LIMIT ?",
    [$escaped . '%', $limit]
);
// "Green Apple Juice" does not start with "Apple", so it is not included
```

### Clamping limit

If clients can send any limit, they can fetch every row. Always clamp it on the server side.

```php
private function clamp(int $value, int $min, int $max): int
{
    return max($min, min($max, $value));
}

// Search: max 50 / autocomplete: max 10
$limit = $this->clamp((int) ($params['limit'] ?? 10), 1, 50);
```

### Full-Text Search in SQLite vs MySQL/PostgreSQL

| Technique | Applies to | Characteristics |
|---|---|---|
| `LIKE '%query%'` | SQLite / MySQL / PostgreSQL | Small to medium scale. Cannot use an index (the prefix match `LIKE 'q%'` can) |
| SQLite FTS5 virtual table | SQLite | Fast full-text search. Configurable tokenizer and built-in ranking |
| MySQL FULLTEXT | MySQL | AND/OR/phrase search with `MATCH ... AGAINST` |
| PostgreSQL `tsvector` | PostgreSQL | GIN index and language stemming support |

LIKE is sufficient for prototypes and small-scale use. Move to FTS at several hundred thousand rows or more.

---

## Example Responses

### GET /search?q=apple&category=Electronics

```json
{
  "query": "apple",
  "category": "Electronics",
  "total": 2,
  "limit": 10,
  "offset": 0,
  "items": [
    {
      "id": 1,
      "name": "Apple iPhone 15",
      "description": "Flagship smartphone by Apple",
      "category": "Electronics",
      "price_cents": 129900,
      "created_at": "2026-01-01T00:00:00Z"
    },
    {
      "id": 2,
      "name": "Apple Watch Series 9",
      "description": "Smartwatch with health tracking",
      "category": "Electronics",
      "price_cents": 49900,
      "created_at": "2026-01-01T00:00:00Z"
    }
  ]
}
```

### GET /autocomplete?q=Apple

```json
{
  "query": "Apple",
  "suggestions": [
    "Apple iPhone 15",
    "Apple Watch Series 9"
  ]
}
```

### GET /search?q=a (q is too short → 422)

```json
{
  "status": 422,
  "errors": [
    { "field": "q", "message": "q must be at least 2 characters", "code": "too_short" }
  ]
}
```

---

## Reference Implementation

`../NENE2-FT/searchlog/` — FT157 field trial (22 tests)
