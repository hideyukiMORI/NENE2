---
title: "Application Caching Implementation Guide"
category: infrastructure
tags: [caching, cache-aside, ttl, invalidation, performance]
difficulty: intermediate
related: [circuit-breaker, add-database-endpoint]
---

# Application Caching Implementation Guide

## Overview

This guide explains how to implement application caching with NENE2.
It demonstrates the Cache-Aside (look-aside) pattern, TTL-based expiry, invalidation on write, and cache statistics through a REST API.

---

## Endpoints

| Method | Path | Description |
|---|---|---|
| GET | `/products` | List products (cached) |
| GET | `/products/{id}` | Get a product (cached) |
| POST | `/products` | Create a product (invalidates the list cache) |
| PUT | `/products/{id}` | Update a product (invalidates the item and list caches) |
| DELETE | `/products/{id}` | Delete a product (invalidates the item and list caches) |
| POST | `/cache/clear` | Clear the entire cache |
| GET | `/cache/stats` | Hit count, miss count, and entry count |

---

## Cache Interface

```php
interface CacheInterface
{
    public function get(string $key): mixed;
    public function set(string $key, mixed $value, int $ttl = 60): void;
    public function delete(string $key): void;
    public function flush(): void;
    /** @return array{hits: int, misses: int, size: int} */
    public function stats(): array;
}
```

---

## InMemoryCache (Cache with TTL)

```php
class InMemoryCache implements CacheInterface
{
    private array $store  = [];
    private array $expiry = [];
    private int $hits     = 0;
    private int $misses   = 0;

    public function __construct(
        private readonly int $defaultTtl = 60,
        private readonly ?\Closure $clock = null, // clock injection for tests
    ) {}

    public function get(string $key): mixed
    {
        if (!array_key_exists($key, $this->store)) {
            $this->misses++;
            return null;
        }
        if ($this->expiry[$key] <= $this->now()) {
            unset($this->store[$key], $this->expiry[$key]);
            $this->misses++;
            return null;
        }
        $this->hits++;
        return $this->store[$key];
    }

    public function set(string $key, mixed $value, int $ttl = 0): void
    {
        $effectiveTtl = $ttl > 0 ? $ttl : $this->defaultTtl;
        $this->store[$key]  = $value;
        $this->expiry[$key] = $this->now() + $effectiveTtl;
    }

    private function now(): int
    {
        return $this->clock !== null ? ($this->clock)() : time();
    }
}
```

---

## Design Notes

### Cache-Aside Pattern

On read, check the cache first; on a miss, fetch from the DB and store the result in the cache:

```php
public function handleGet(int $id): ResponseInterface
{
    $key = "product:{$id}";

    $cached = $this->cache->get($key);
    if ($cached !== null) {
        return $this->json->create(array_merge($cached, ['cached' => true]));
    }

    $product = $this->repo->find($id);
    if ($product === null) {
        return $this->json->create(['error' => 'Not found'], 404);
    }

    $this->cache->set($key, $product);
    return $this->json->create(array_merge($product, ['cached' => false]));
}
```

### Invalidation on Write

After a create, update, or delete, remove the related cache entries so that the next read fetches fresh data from the DB:

```php
// POST /products
$this->cache->delete('products:list');

// PUT /products/{id}
$this->cache->delete("product:{$id}");
$this->cache->delete('products:list');

// DELETE /products/{id}
$this->cache->delete("product:{$id}");
$this->cache->delete('products:list');
```

### Cache Key Design

| Pattern | Example key |
|---|---|
| Single resource | `product:42` |
| Collection | `products:list` |
| Filtered | `products:category:3:page:2` |
| User-scoped | `user:7:cart` |

For collection caches, either **use a shorter TTL when writes are frequent** or **delete the entry on write**.

### TTL Guidelines

| Nature of the data | Recommended TTL |
|---|---|
| Static master data (categories, etc.) | 5–60 minutes |
| Stock and prices (moderate update frequency) | 30–60 seconds |
| User session data | Up to the session expiry, as needed |
| Data that must be real-time | Do not cache |

### Testing: Simulating TTL with Clock Injection

An injected clock lets you control time without depending on the real `time()`:

```php
$time  = time();
$clock = function () use (&$time): int { return $time; };
$app   = AppFactory::createSqlite($dbFile, $clock);

$this->req('GET', '/products/1'); // warm cache (TTL=60s)

$time += 61; // advance clock past TTL

$res = $this->req('GET', '/products/1');
$this->assertFalse($data['cached']); // expired → cache miss
```

PHP's `static fn()` does not support capture by reference, so use `function () use (&$time)` instead.

### Observability through Cache Statistics

```php
GET /cache/stats
→ {"hits": 42, "misses": 8, "size": 5}
```

Hit rate = hits / (hits + misses). In production, export these values to Prometheus/StatsD
to measure cache effectiveness continuously.

---

## Response Examples

### GET /products (first request — cache miss)

```json
{
  "products": [{"id": 1, "name": "Widget", "price": 9.99, "stock": 10}],
  "cached": false
}
```

### GET /products (second request — cache hit)

```json
{
  "products": [...],
  "cached": true
}
```

### GET /cache/stats

```json
{
  "hits": 5,
  "misses": 2,
  "size": 3
}
```

---

## Reference Implementation

`../NENE2-FT/cachelog/` — FT161 field trial (20 tests; TTL expiry, invalidation on write, statistics)
