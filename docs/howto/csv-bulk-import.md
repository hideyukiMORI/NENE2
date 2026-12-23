---
title: "CSV Bulk Import API Implementation Guide"
category: api-design
tags: [csv, bulk-import, partial-success, validation, history]
difficulty: intermediate
related: [bulk-operations-partial-success, batch-api-partial-success]
---

# CSV Bulk Import API Implementation Guide

## Overview

This guide explains how to implement a CSV bulk import API with NENE2.
It covers row-level validation, partial success, error collection, and import history management, all exposed as a REST API.

---

## Schema

```sql
CREATE TABLE import_jobs (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    filename      TEXT    NOT NULL,
    status        TEXT    NOT NULL DEFAULT 'completed',
    total_rows    INTEGER NOT NULL DEFAULT 0,
    imported_rows INTEGER NOT NULL DEFAULT 0,
    failed_rows   INTEGER NOT NULL DEFAULT 0,
    errors        TEXT    NOT NULL DEFAULT '[]',
    created_at    TEXT    NOT NULL,
    completed_at  TEXT
);

CREATE TABLE imported_records (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    import_job_id INTEGER NOT NULL,
    name          TEXT    NOT NULL,
    email         TEXT    NOT NULL,
    age           INTEGER,
    created_at    TEXT    NOT NULL,
    FOREIGN KEY (import_job_id) REFERENCES import_jobs(id)
);
```

---

## Endpoints

| Method | Path | Description |
|---|---|---|
| POST | `/imports` | Import a CSV (synchronous, supports partial success) |
| GET | `/imports` | List import jobs |
| GET | `/imports/{importId}` | Get the import result and its records |

### Request Format

```json
POST /imports
{
  "csv": "name,email,age\nAlice,alice@example.com,30\nBob,bob@example.com,25",
  "filename": "users.csv"
}
```

The CSV is sent as a string in the `csv` field of the JSON body. This makes it easy to test with the standard JSON API flow.

---

## Implementation

### CsvImporter (Pure Parser)

```php
class CsvImporter
{
    private const array REQUIRED_HEADERS = ['name', 'email', 'age'];

    /** @return array{rows: list<...>, errors: list<...>} */
    public function parse(string $csv): array
    {
        $lines = preg_split('/\r\n|\r|\n/', trim($csv));
        // ...

        foreach ($lines as $i => $line) {
            // PHP 8.4: omitting the $escape parameter triggers a deprecation
            $fields = str_getcsv($line, ',', '"', '');
            $fields = array_map(static fn(?string $f): string => trim((string) ($f ?? '')), $fields);

            if ($i === 0) {
                continue; // skip header
            }
            // ... validation and collection
        }
    }

    public function validateHeader(string $csv): bool
    {
        $firstLine = strtok($csv, "\r\n");
        if ($firstLine === false) {
            return false;
        }
        $headers = array_map(
            static fn(?string $h): string => trim((string) ($h ?? '')),
            str_getcsv($firstLine, ',', '"', ''),
        );
        return array_map('strtolower', $headers) === self::REQUIRED_HEADERS;
    }
}
```

### RouteRegistrar (Excerpt)

```php
private function handleCreateImport(ServerRequestInterface $request): ResponseInterface
{
    $body = (array) ($request->getParsedBody() ?? []);

    if (!isset($body['csv']) || !is_string($body['csv'])) {
        throw new ValidationException([new ValidationError('csv', 'csv is required', 'required')]);
    }

    $csv = $body['csv'];
    if (trim($csv) === '') {
        throw new ValidationException([new ValidationError('csv', 'csv must not be empty', 'required')]);
    }

    if (!$this->importer->validateHeader($csv)) {
        throw new ValidationException([
            new ValidationError('csv', 'CSV must have header row: name,email,age', 'invalid_format'),
        ]);
    }

    $parsed = $this->importer->parse($csv);
    $now = (new \DateTimeImmutable())->format('Y-m-d\TH:i:s\Z');

    $jobId = $this->repo->createJob(
        $filename,
        count($parsed['rows']) + count($parsed['errors']),
        count($parsed['rows']),
        count($parsed['errors']),
        $parsed['errors'],
        $now,
    );

    foreach ($parsed['rows'] as $row) {
        $this->repo->insertRecord($jobId, $row['name'], $row['email'], $row['age'], $now);
    }

    return $this->json->create($this->formatJob($this->repo->findJob($jobId)), 201);
}
```

---

## Design Notes

### PHP 8.4: Pass `$escape` to str_getcsv() Explicitly

PHP 8.4 deprecates relying on the default value of `$escape`, because that default will change in a future version.
Omitting the argument still works but triggers a deprecation notice.

```php
// Bad: PHP 8.4 deprecation
$fields = str_getcsv($line);

// Good: pass $escape explicitly; '' disables PHP's proprietary escaping (RFC 4180)
$fields = str_getcsv($line, ',', '"', '');
```

For an empty line, `str_getcsv()` returns `[null]`. Passing `null` to `trim()` has been deprecated since PHP 8.1, so handle it explicitly:

```php
$fields = array_map(static fn(?string $f): string => trim((string) ($f ?? '')), $fields);
```

### Partial Success Pattern

For bulk imports, **importing only the valid rows and collecting errors for the invalid ones** is more practical than all-or-nothing:

```php
$parsed = $this->importer->parse($csv);
// $parsed['rows'] = list of valid rows → INSERT
// $parsed['errors'] = [{row: 3, value: "bad@", error: "invalid email format"}, ...]
```

The response returns `imported_rows` / `failed_rows` / `errors`:

```json
{
  "imported_rows": 4,
  "failed_rows": 1,
  "errors": [{"row": 3, "value": "bad-email", "error": "invalid email format"}]
}
```

### Detecting Duplicate Emails within a Batch

When the same email appears on several rows of one CSV file, do not rely on a DB constraint;
detect the duplicates up front in the importer with a hash map:

```php
$seenEmails = [];
// ...
if (isset($seenEmails[$email])) {
    $rowErrors[] = 'duplicate email in import batch';
}
// ...
$seenEmails[$email] = true;
```

Catching DB constraint errors leaves it unclear whether a row was INSERTed,
and the error messages are unclear too. Detecting duplicates up front is more explicit and gives a better UX.

### CRLF Support

CSV files generated on Windows use `\r\n` line breaks. `preg_split('/\r\n|\r|\n/', ...)` handles all variants uniformly:

```php
$lines = preg_split('/\r\n|\r|\n/', trim($csv));
```

### Persisting the errors Field as JSON

`errors` is stored as a JSON string in a DB TEXT column and decoded on read:

```php
// save
json_encode($errors)

// read and format
$errors = json_decode((string) $job['errors'], true) ?? [];
```

SQLite has no JSON type, so TEXT is used instead. MySQL also uses TEXT here (its JSON type would also work, but TEXT was chosen for compatibility).

---

## Example Responses

### POST /imports (partial success)

```json
{
  "id": 1,
  "filename": "users.csv",
  "status": "completed",
  "total_rows": 3,
  "imported_rows": 2,
  "failed_rows": 1,
  "errors": [
    {"row": 3, "value": "bad-email", "error": "invalid email format"}
  ],
  "created_at": "2026-01-01T00:00:00Z",
  "completed_at": "2026-01-01T00:00:00Z"
}
```

### GET /imports/{id} (with records)

```json
{
  "id": 1,
  "filename": "users.csv",
  "status": "completed",
  "total_rows": 2,
  "imported_rows": 2,
  "failed_rows": 0,
  "errors": [],
  "records": [
    {"id": 1, "name": "Alice", "email": "alice@example.com", "age": 30, "created_at": "..."},
    {"id": 2, "name": "Bob",   "email": "bob@example.com",   "age": null, "created_at": "..."}
  ]
}
```

---

## MySQL Integration Tests

In a MySQL environment, set the `MYSQL_HOST` environment variable to run the integration tests:

```bash
MYSQL_HOST=127.0.0.1 MYSQL_PORT=3306 MYSQL_DATABASE=ft_test \
  MYSQL_USER=ft_user MYSQL_PASSWORD=ft_pass phpunit
```

The integration tests verify that:
- A 100-row bulk import INSERTs every row correctly
- With partial success, only the valid rows are saved to the DB
- Duplicate emails within a batch are detected and excluded

---

## Reference Implementation

`../NENE2-FT/importlog/` — FT158 Field Trial (22 tests + 5 MySQL integration tests)
