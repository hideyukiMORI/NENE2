---
title: "File Metadata Management and Sharing API Implementation Guide"
category: product
tags: [file-sharing, metadata, permissions, access-control, visibility]
difficulty: intermediate
related: [file-sharing-api, enforce-resource-ownership, delegated-access-grants]
---

# File Metadata Management and Sharing API Implementation Guide

## Overview

This guide explains how to implement a file metadata management API with NENE2.
The API does not store actual files; it manages metadata (name, size, MIME type, description, visibility)
and supports sharing between users (view/edit permissions).

---

## Database Schema

```sql
CREATE TABLE files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    size INTEGER NOT NULL DEFAULT 0 CHECK (size >= 0),
    mime_type TEXT NOT NULL,
    description TEXT,
    visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'public')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE file_shares (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    file_id INTEGER NOT NULL,
    shared_with_user_id INTEGER NOT NULL,
    can_edit INTEGER NOT NULL DEFAULT 0 CHECK (can_edit IN (0, 1)),
    created_at TEXT NOT NULL,
    UNIQUE (file_id, shared_with_user_id),
    FOREIGN KEY (file_id) REFERENCES files(id),
    FOREIGN KEY (shared_with_user_id) REFERENCES users(id)
);
```

**Design points**

- `visibility CHECK (visibility IN ('private', 'public'))` — restricts valid values at the DB level
- `can_edit CHECK (can_edit IN (0, 1))` — SQLite booleans are INTEGER 0/1
- `UNIQUE (file_id, shared_with_user_id)` — prevents sharing twice with the same user

---

## Endpoints

| Method | Path | Description |
|---|---|---|
| `GET` | `/files` | List accessible files (your own + shared with you) |
| `POST` | `/files` | Create file metadata |
| `GET` | `/files/{fileId}` | Get a file (owner, shared users, or anyone if the file is public) |
| `PUT` | `/files/{fileId}` | Update (owner or users with an edit share) |
| `DELETE` | `/files/{fileId}` | Delete (owner only) |
| `POST` | `/files/{fileId}/shares` | Share with a user |
| `DELETE` | `/files/{fileId}/shares/{userId}` | Remove a share (owner only) |

---

## Access Control Design

### Three Access Levels

```
Owner (user_id = X-User-Id)
  → all operations allowed
  
edit share (file_shares.can_edit = 1)
  → GET / PUT allowed
  → cannot change visibility (owner only)
  → cannot DELETE
  
view share (file_shares.can_edit = 0) or public file
  → GET only
```

### Hiding Existence (IDOR Prevention)

Another user's private file returns **404** (not 403).
A 403 implies that the file exists but access is denied, which helps ID-guessing attacks.

```php
if ((int) $file['user_id'] !== $userId) {
    $share = $this->repo->findShare($fileId, $userId);
    if ($share === null) {
        return $this->json->create(['error' => 'File not found'], 404); // 404, not 403
    }
}
```

---

## Accessible File List Query

```php
return $this->db->fetchAll(
    'SELECT f.id, f.user_id, f.name, f.size, f.mime_type, f.description,
            f.visibility, f.created_at, f.updated_at,
            u.name AS owner_name,
            CASE WHEN f.user_id = ? THEN 1 ELSE fs.can_edit END AS can_edit,
            CASE WHEN f.user_id = ? THEN 1 ELSE 0 END AS is_owner
     FROM files f
     JOIN users u ON u.id = f.user_id
     LEFT JOIN file_shares fs ON fs.file_id = f.id AND fs.shared_with_user_id = ?
     WHERE f.user_id = ? OR fs.shared_with_user_id = ?
     ORDER BY f.created_at DESC, f.id DESC',
    [$userId, $userId, $userId, $userId, $userId]
);
```

- `LEFT JOIN` joins the share table, and `WHERE` selects files that are your own OR shared with you
- Public files are not included in the list (they can be viewed individually with GET)
- `CASE WHEN` computes the owner flag and the edit permission

---

## Preventing visibility Escalation

Even users with an edit share cannot change `visibility`. Only the owner can.

```php
// Only owner can change visibility
if ($ownerId !== $userId) {
    $visibility = (string) $file['visibility']; // Override with current value
}

$this->repo->update($fileId, $name, $size, $mimeType, $description, $visibility, $now);
```

---

## Cleaning Up Share Entries on File Deletion

```php
public function delete(int $id): void
{
    $this->db->execute('DELETE FROM file_shares WHERE file_id = ?', [$id]);
    $this->db->execute('DELETE FROM files WHERE id = ?', [$id]);
}
```

Because of the FK constraint, delete from `file_shares` first and then from `files`.

---

## Validation Design

```php
// name: required, up to 255 characters
if (!isset($body['name']) || !is_string($body['name']) || trim($body['name']) === '') {
    $errors[] = new ValidationError('name', 'name is required', 'required');
} elseif (mb_strlen($body['name']) > 255) {
    $errors[] = new ValidationError('name', 'name is too long', 'too_long');
}

// size: integer required, 0 or greater
if (!isset($body['size']) || !is_int($body['size'])) {
    $errors[] = new ValidationError('size', 'size must be an integer', 'invalid_type');
}

// visibility: enum value check
if (!in_array($body['visibility'], ['private', 'public'], true)) {
    $errors[] = new ValidationError('visibility', 'visibility must be private or public', 'invalid_value');
}
```

---

## Vulnerability Assessment Results (FT156)

| ID | Vulnerability | Result |
|---|---|---|
| VULN-A | IDOR: direct access to another user's private file | Pass (returns 404) |
| VULN-B | IDOR: deleting another user's file | Pass (returns 404) |
| VULN-C | IDOR: updating another user's file | Pass (returns 404) |
| VULN-D | Privilege escalation: view-share user performs an edit | Pass (returns 403) |
| VULN-E | Ownership injection: user_id in the body | Pass (ignored) |
| VULN-F | Share deletion spoofing: a share recipient deletes their own share | Pass (returns 404) |
| VULN-G | SQL injection: file name | Pass (parameterized queries) |
| VULN-H | Overlong name: 300 characters | Pass (returns 422) |
| VULN-I | Type confusion: float for size | Pass (returns 422) |
| VULN-J | Visibility escalation: edit-share user changes visibility | Pass (ignored) |
| VULN-K | Existence guessing: 403 vs 404 | Pass (returns 404) |
| VULN-L | Authentication bypass: X-User-Id=0 / negative value | Pass (returns 401) |

---

## Cracker Attack Test Results (FT156)

| ID | Attack scenario | Result |
|---|---|---|
| ATK-01 | Impersonation: GET another user's file | Pass (returns 404) |
| ATK-02 | Impersonation: DELETE another user's file | Pass (returns 404) |
| ATK-03 | View-share user attempts an edit with PUT | Pass (returns 403) |
| ATK-04 | Injecting user_id into the body to fake ownership | Pass (ignored) |
| ATK-05 | Path traversal: `../../etc/passwd` | Pass (returns 404) |
| ATK-06 | Access attempt with a string ID | Pass (returns 404) |
| ATK-07 | Sending an empty X-User-Id header | Pass (returns 401) |
| ATK-08 | SQL injection: mime_type field | Pass (parameterized queries) |
| ATK-09 | Sending a very long description (10000 characters) | Pass (stored without truncation; a name over 255 returns 422) |
| ATK-10 | Edit-share user escalates visibility to public | Pass (ignored) |
| ATK-11 | Share recipient attempts to delete the share granted to them | Pass (returns 404) |
| ATK-12 | Existence probing: guessing another user's file ID | Pass (returns 404) |

---

## Testing Notes

```php
// another user's private file returns 404 (not 403)
$res = $this->req('GET', "/files/{$fileId}", ['X-User-Id' => '2']);
$this->assertSame(404, $res->getStatusCode());

// an edit-share user cannot change visibility
$this->req('PUT', "/files/{$fileId}", ['X-User-Id' => '2'], [
    'name' => 'a.txt', 'size' => 1, 'mime_type' => 'text/plain', 'visibility' => 'public',
]);
$check = $this->req('GET', "/files/{$fileId}", ['X-User-Id' => '1']);
$this->assertSame('private', $this->json($check)['visibility']);

// user_id in the body is ignored (taken from X-User-Id)
$res = $this->req('POST', '/files', ['X-User-Id' => '1'], ['name' => 'test.txt', 'size' => 1, 'mime_type' => 'text/plain', 'user_id' => 2]);
$this->assertSame(1, $this->json($res)['user_id']);
```
