---
title: "User Preferences Management"
category: product
tags: [preferences, settings, typed-values, ownership]
difficulty: intermediate
related: [user-preferences-api]
---

# User Preferences Management

An implementation guide to managing user preferences.
Values for a predefined set of keys can be saved, updated, and reset with type validation.

## Overview

- Preference keys are managed with an enum (unknown keys return 422)
- Values are type-validated per key
- Changing another user's preferences returns 403 (ownership check)
- Keys that are not set return their default value (`is_default: true`)
- DELETE resets a preference to its default value

## Endpoints

| Method | Path | Description |
|---|---|---|
| `GET` | `/users/{id}/preferences` | List preferences (all keys, including defaults) |
| `PUT` | `/users/{id}/preferences/{key}` | Update a preference value (upsert) |
| `DELETE` | `/users/{id}/preferences/{key}` | Reset a preference (restore the default) |

## Database Design

```sql
CREATE TABLE user_preferences (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    pref_key TEXT NOT NULL,
    pref_value TEXT NOT NULL,   -- always stored as a string
    updated_at TEXT NOT NULL,
    UNIQUE (user_id, pref_key), -- each key is unique per user
    FOREIGN KEY (user_id) REFERENCES users(id)
);
```

Values are always stored as `TEXT`. The client is responsible for interpreting the type
(`items_per_page: "20"` → `parseInt()` on the frontend).

## Preference Key Enum

```php
enum PreferenceKey: string
{
    case Theme = 'theme';
    case Language = 'language';
    case NotificationsEnabled = 'notifications_enabled';
    case ItemsPerPage = 'items_per_page';
    case Timezone = 'timezone';

    public function defaultValue(): string
    {
        return match ($this) {
            self::Theme => 'light',
            self::Language => 'en',
            self::NotificationsEnabled => 'true',
            self::ItemsPerPage => '20',
            self::Timezone => 'UTC',
        };
    }

    public function validate(string $value): bool
    {
        return match ($this) {
            self::Theme => in_array($value, ['light', 'dark', 'system'], true),
            self::Language => preg_match('/^[a-z]{2}(-[A-Z]{2})?$/', $value) === 1,
            self::NotificationsEnabled => in_array($value, ['true', 'false'], true),
            self::ItemsPerPage => ctype_digit($value) && (int) $value >= 5 && (int) $value <= 100,
            self::Timezone => strlen($value) <= 64 && strlen($value) > 0,
        };
    }
}
```

## GET /users/{id}/preferences Response

```json
{
  "preferences": [
    {"key": "theme", "value": "dark", "is_default": false, "updated_at": "2026-05-21T10:00:00+00:00"},
    {"key": "language", "value": "en", "is_default": true, "updated_at": null},
    {"key": "notifications_enabled", "value": "true", "is_default": true, "updated_at": null},
    {"key": "items_per_page", "value": "20", "is_default": true, "updated_at": null},
    {"key": "timezone", "value": "UTC", "is_default": true, "updated_at": null}
  ]
}
```

All keys are returned (the stored value for saved keys, the default value for unsaved ones).

## Upsert Pattern

```php
public function upsertPreference(int $userId, string $key, string $value, string $now): void
{
    $existing = $this->findPreference($userId, $key);
    if ($existing !== null) {
        $this->executor->execute(
            'UPDATE user_preferences SET pref_value = ?, updated_at = ? WHERE user_id = ? AND pref_key = ?',
            [$value, $now, $userId, $key]
        );
    } else {
        $this->executor->execute(
            'INSERT INTO user_preferences (user_id, pref_key, pref_value, updated_at) VALUES (?, ?, ?, ?)',
            [$userId, $key, $value, $now]
        );
    }
}
```

Combined with the UNIQUE(user_id, pref_key) constraint, this guarantees one row per user per key.

## Ownership Check (IDOR Prevention)

```php
$actorId = (int) $request->getHeaderLine('X-User-Id');
if ($actorId !== $userId) {
    return $this->responseFactory->create(['error' => 'cannot modify another user\'s preferences'], 403);
}
```

Users cannot change or delete another user's preferences. Anyone can read them (preferences are normally public).

## DELETE = Reset (Physical Deletion)

DELETE removes the preference row from the database, and GET returns the default value again:

```php
$this->repository->deletePreference($userId, $prefKey->value);
return $this->responseFactory->create([
    'key' => $prefKey->value,
    'value' => $prefKey->defaultValue(),
    'is_default' => true,
], 200);
```

It also returns 200 when the preference was not set (for example, on a first DELETE), so it is idempotent.

## Response for Unknown Keys

```json
{
  "error": "unknown preference key",
  "valid_keys": ["theme", "language", "notifications_enabled", "items_per_page", "timezone"]
}
```

Returning the list of valid keys makes the API more self-descriptive.

## Extension Patterns

- **Categorization**: add a `PreferenceCategory` enum to group preferences by UI, notifications, display, and so on
- **Defaults per user type**: branch with `defaultValue(UserType $type)`
- **Audit log**: track preference changes with `updated_at` plus a change history table
- **Bulk update**: update multiple preferences at once with `PATCH /users/{id}/preferences`
