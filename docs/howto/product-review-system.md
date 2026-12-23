---
title: "Product Review & Rating System"
category: product
tags: [review, rating, cursor-pagination, ownership]
difficulty: intermediate
related: [rating-review-api, product-catalog, shopping-cart-api]
---

# Product Review & Rating System

How to implement a product review and rating system with NENE2.
It includes a one-review-per-user-per-product constraint, rating aggregation (average and distribution), and CRUD.

---

## Endpoints

| Method | Path | Description | Auth |
|---|---|---|---|
| `POST` | `/products/{productId}/reviews` | Post a review | Required |
| `GET` | `/products/{productId}/reviews` | List reviews (cursor) | Required |
| `GET` | `/products/{productId}/reviews/summary` | Average rating and distribution | Required |
| `PUT` | `/products/{productId}/reviews/{reviewId}` | Update a review | Owner only |
| `DELETE` | `/products/{productId}/reviews/{reviewId}` | Delete a review | Owner only |

---

## Database Schema

```sql
CREATE TABLE reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    rating INTEGER NOT NULL CHECK (rating >= 1 AND rating <= 5),
    body TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (product_id, user_id),
    FOREIGN KEY (product_id) REFERENCES products(id),
    FOREIGN KEY (user_id) REFERENCES users(id)
);
```

---

## Enforcing One Review per User per Product

The `UNIQUE(product_id, user_id)` constraint prevents duplicate reviews at the data layer.

The application layer also checks in advance and returns 409 Conflict:

```php
if ($this->repository->findByProductAndUser($productId, $userId) !== null) {
    return $this->json->create(['error' => 'already reviewed'], 409);
}
```

After deletion, the user can post again (because the deleted row no longer conflicts with the UNIQUE constraint).

---

## Rating Validation

```php
// is_int() rejects floating-point numbers (4.5 in JSON is a float → 422)
if (!isset($body['rating']) || !is_int($body['rating'])) {
    $errors[] = new ValidationError('rating', 'Rating must be an integer.', 'required');
} elseif ($body['rating'] < 1 || $body['rating'] > 5) {
    $errors[] = new ValidationError('rating', 'Rating must be between 1 and 5.', 'out_of_range');
}
```

| Value | Result |
|---|---|
| `5` (int) | Accepted |
| `4.5` (float) | 422 |
| `0` | 422 |
| `6` | 422 |
| Omitted | 422 |

---

## Rating Aggregation (Summary)

```sql
-- Total and average
SELECT COUNT(*) as total, AVG(rating) as avg_rating
FROM reviews WHERE product_id = ?

-- Distribution per star
SELECT COUNT(*) as cnt FROM reviews WHERE product_id = ? AND rating = ?
```

Example response:

```json
GET /products/1/reviews/summary

{
    "total": 150,
    "avg_rating": 4.23,
    "distribution": {
        "1": 5,
        "2": 8,
        "3": 20,
        "4": 52,
        "5": 65
    }
}
```

With zero reviews, the result is `"avg_rating": null`.

---

## Ownership Check (Update and Delete)

```php
$review = $this->repository->findReviewById($reviewId);
if ($review === null || (int) $review['product_id'] !== $productId) {
    return $this->json->create(['error' => 'review not found'], 404);
}
if ((int) $review['user_id'] !== $userId) {
    return $this->json->create(['error' => 'forbidden'], 403);
}
```

Because `product_id` is cross-checked, specifying a review ID that belongs to another product also returns 404.

---

## Cursor Pagination

```
GET /products/1/reviews?limit=20
→ { items: [...], next_cursor: 42 }

GET /products/1/reviews?limit=20&before_id=42
→ { items: [...], next_cursor: null }
```

`next_cursor: null` means the end has been reached.

---

## Implementation Sample (FT154)

`../NENE2-FT/reviewlog/`
