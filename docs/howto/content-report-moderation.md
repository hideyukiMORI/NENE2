---
title: "Content Report & Moderation"
category: product
tags: [moderation, reporting, rbac, idor-prevention, state-machine]
difficulty: intermediate
related: [content-reporting, comment-thread]
---

# Content Report & Moderation

An implementation guide to a content (article) reporting and moderation system.
It covers RBAC (role-based access control), IDOR prevention, idempotent reports, and one-way status transitions.

## Overview

- Users report articles (idempotent: reporting the same article again returns 200)
- Only moderators can list, resolve, and dismiss reports
- Reporters can view only their own reports (IDOR prevention)
- Status moves one way only: `pending → resolved / dismissed`

## Endpoints

| Method | Path | Description |
|---|---|---|
| `POST` | `/reports` | Report an article (idempotent) |
| `GET` | `/reports` | List reports (moderators only) |
| `GET` | `/reports/{id}` | Get a report (its reporter or a moderator only) |
| `PUT` | `/reports/{id}/resolve` | Resolve a report (moderators only) |
| `PUT` | `/reports/{id}/dismiss` | Dismiss a report (moderators only) |

## Database Schema

```sql
CREATE TABLE users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user',
    created_at TEXT NOT NULL,
    CHECK (role IN ('user', 'moderator'))
);

CREATE TABLE reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reporter_id INTEGER NOT NULL,
    article_id INTEGER NOT NULL,
    reason TEXT NOT NULL,
    details TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    resolved_by INTEGER,
    resolved_at TEXT,
    resolution_note TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (reporter_id, article_id),
    CHECK (status IN ('pending', 'resolved', 'dismissed')),
    CHECK (reason IN ('spam', 'harassment', 'misinformation', 'other')),
    FOREIGN KEY (reporter_id) REFERENCES users(id),
    FOREIGN KEY (article_id) REFERENCES articles(id),
    FOREIGN KEY (resolved_by) REFERENCES users(id)
);
```

`UNIQUE (reporter_id, article_id)` is the foundation of idempotent reporting.
The `CHECK` constraints guarantee valid statuses and report reasons at the DB layer.

## Idempotent Reporting

```php
$existing = $this->repository->findReportByReporterAndArticle($actorId, $articleId);
if ($existing !== null) {
    return $this->responseFactory->create($this->formatReport($existing), 200);
}

$id = $this->repository->createReport($actorId, $articleId, $reason, $details, date('c'));
$report = $this->repository->findReportById($id);

return $this->responseFactory->create($this->formatReport($report ?? []), 201);
```

`201` = new report, `200` = existing report (the caller distinguishes them by status).

## RBAC — Role Check

```php
$actor = $this->repository->findUserById($actorId);
if ($actor === null || $actor['role'] !== 'moderator') {
    return $this->responseFactory->create(['error' => 'moderator role required'], 403);
}
```

Moderator-only endpoints verify the role at the top of the handler.

## IDOR Prevention

```php
$isModerator = $actor !== null && $actor['role'] === 'moderator';
$isReporter  = (int) $report['reporter_id'] === $actorId;

if (!$isModerator && !$isReporter) {
    return $this->responseFactory->create(['error' => 'access denied'], 403);
}
```

`GET /reports/{id}` is accessible only to the user who filed the report or to a moderator.
`reporter_id` is never taken from the request body; it is always set from the `X-User-Id` header.

## Status Transitions (One-Way)

```php
if ($report['status'] !== 'pending') {
    return $this->responseFactory->create([
        'error' => 'report is not pending',
        'current_status' => $report['status'],
    ], 422);
}
```

Once a report has moved to `resolved` or `dismissed`, it cannot be acted on again.
The DB `CHECK` constraint is a safety net for invalid values that the application layer misses.

## Reading Path Parameters

The NENE2 Router stores path params in the `nene2.route.parameters` attribute.

```php
// Correct way to read it
$id = (int) Router::param($request, 'id');

// Wrong (getAttribute('id') cannot read it directly)
$id = (int) $request->getAttribute('id');
```

## reporter_id Security

```php
// createReport: actorId is already determined from the X-User-Id header
$id = $this->repository->createReport($actorId, $articleId, $reason, $details, date('c'));
```

Any `reporter_id` field in the request body is ignored,
and the authenticated `X-User-Id` is used instead. This prevents impersonation of other users.

## POST /reports Response Example

```json
{
  "id": 1,
  "reporter_id": 1,
  "article_id": 3,
  "reason": "spam",
  "details": "This article contains repeated spam links",
  "status": "pending",
  "resolved_by": null,
  "resolved_at": null,
  "resolution_note": null,
  "created_at": "2026-05-21T12:00:00+00:00"
}
```

## PUT /reports/{id}/resolve Response Example

```json
{
  "id": 1,
  "reporter_id": 1,
  "article_id": 3,
  "reason": "spam",
  "details": "...",
  "status": "resolved",
  "resolved_by": 3,
  "resolved_at": "2026-05-21T13:00:00+00:00",
  "resolution_note": "Article removed for TOS violation",
  "created_at": "2026-05-21T12:00:00+00:00"
}
```

## GET /reports Response Example (Moderator)

```json
{
  "reports": [
    {
      "id": 2,
      "reporter_id": 2,
      "article_id": 5,
      "reason": "harassment",
      "status": "pending",
      ...
    }
  ],
  "count": 1
}
```
