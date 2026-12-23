# How-to: Benachrichtigungs-Posteingangs-API

> **FT-Referenz**: FT271 (`NENE2-FT/notificationlog`) — Benachrichtigungs-Posteingang: Benachrichtigungserstellung mit Typ-Allowlist, IDOR-Prävention pro Benutzer (404, nicht 403), Admin-Fail-closed-Muster, gesammeltes Markieren als gelesen, is_read-Idempotenz, Begrenzung der Paginierungswerte mit PDO::PARAM_INT-Bindung, 31 Tests / 98 Assertions PASS.
>
> Ebenfalls validiert in FT222 (`NENE2-FT/notificationlog`) — VULN-Bewertung desselben Musters.

Diese Anleitung zeigt, wie ein Benachrichtigungs-Posteingang-System mit Typ-Allowlist für Benachrichtigungen, IDOR-Prävention pro Benutzer und gesammeltem Markieren als gelesen mit NENE2 aufgebaut wird.

## Funktionen

- Erstellung von Benachrichtigungen nur durch Admins, mit Typ-Allowlist
- IDOR-Prävention pro Benutzer: Benutzer sehen nur ihre eigenen Benachrichtigungen (404 bei unberechtigtem Zugriff)
- Einzelnes und gesammeltes Markieren als gelesen mit Eigentümerprüfung
- Anzahl der ungelesenen Benachrichtigungen bei jeder Auflistung zurückgegeben
- Optionaler Nur-Ungelesen-Filter und Paginierung
- Fail-closed-Admin-Prüfung (kein Admin-Zugriff, wenn der Schlüssel nicht konfiguriert ist)

## Schema

```sql
CREATE TABLE IF NOT EXISTS notifications (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL,
    type       TEXT    NOT NULL,
    title      TEXT    NOT NULL,
    body       TEXT    NOT NULL DEFAULT '',
    is_read    INTEGER NOT NULL DEFAULT 0,
    created_at TEXT    NOT NULL,
    read_at    TEXT
);

CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications (user_id, id DESC);
```

Keine separate `users`-Tabelle — die API vertraut dem `X-User-Id`-Header (in der Produktion durch echte Auth ersetzen).

## Endpunkte

| Methode | Pfad | Auth | Beschreibung |
|--------|------|------|-------------|
| `POST` | `/notifications` | Admin | Benachrichtigung für einen Benutzer erstellen |
| `GET` | `/users/{userId}/notifications` | Eigener Benutzer / Admin | Benachrichtigungen auflisten |
| `POST` | `/notifications/{id}/read` | Eigener Benutzer / Admin | Eine Benachrichtigung als gelesen markieren |
| `POST` | `/users/{userId}/notifications/read-all` | Eigener Benutzer / Admin | Alle als gelesen markieren |

## Typ-Allowlist

Freitext-Typ-Strings werden abgelehnt, um unbekannte Kategorien aus dem Posteingang fernzuhalten:

```php
public const array ALLOWED_TYPES = [
    'system',
    'promotion',
    'social',
    'account',
    'security',
    'reminder',
];
```

Der Routen-Handler validiert den Typ vor jedem DB-Zugriff:

```php
if (!in_array($type, NotificationRepository::ALLOWED_TYPES, true)) {
    $allowed = implode(', ', NotificationRepository::ALLOWED_TYPES);
    return $this->problem(422, 'validation-failed', "type must be one of: {$allowed}.");
}
```

## IDOR-Prävention

Benutzer können nur ihre eigenen Benachrichtigungen lesen. Bei unberechtigtem Zugriff wird 404 (nicht 403) zurückgegeben, um Benutzer-ID-Enumeration zu verhindern:

```php
private function isSelfOrAdmin(ServerRequestInterface $req, int $ownerId): bool
{
    if ($this->isAdmin($req)) {
        return true;
    }
    $uid = $this->requestUserId($req);
    return $uid !== null && $uid === $ownerId;
}
```

Auch beim Markieren als gelesen wird zuerst die Eigentümerschaft geprüft:

```php
// POST /notifications/{id}/read Handler
$notification = $this->repo->findById($id);
if ($notification === null) {
    return $this->problem(404, 'not-found', 'Notification not found.');
}
// IDOR: nur der Eigentümer oder Admin darf als gelesen markieren
if (!$this->isSelfOrAdmin($req, (int) $notification['user_id'])) {
    return $this->problem(404, 'not-found', 'Notification not found.');
}
```

## Admin-Fail-closed

```php
private function isAdmin(ServerRequestInterface $req): bool
{
    if ($this->adminKey === '') {
        return false;   // fail-closed: kein Admin wenn Schlüssel nicht konfiguriert
    }
    $key = $req->getHeaderLine('X-Admin-Key');
    return $key !== '' && hash_equals($this->adminKey, $key);
}
```

## Paginierung

`limit` und `offset` werden im Repository begrenzt — Rohwerten vom Client wird nie vertraut:

```php
private const int MAX_LIMIT = 100;

$limit  = max(1, min(self::MAX_LIMIT, $limit));
$offset = max(0, $offset);
```

PDO-Integer-Bindung verhindert SQL-Injection in LIMIT / OFFSET:

```php
$stmt->bindValue(':lim', $limit, PDO::PARAM_INT);
$stmt->bindValue(':off', $offset, PDO::PARAM_INT);
```

## Als-Gelesen-Markieren-Idempotenz

```php
/** @return 'ok'|'not_found'|'already_read' */
public function markAsRead(int $id): string
{
    $notification = $this->findById($id);
    if ($notification === null) return 'not_found';
    if ((bool) $notification['is_read']) return 'already_read';

    // ... UPDATE SET is_read = 1, read_at = :now ...
    return 'ok';
}
```

Der Routen-Handler gibt 200 sowohl für `ok` als auch für `already_read` zurück — sodass der Endpunkt mehrfach ohne zusätzliche Nebenwirkungen aufgerufen werden kann.

## Sicherheitsmuster

| Muster | Implementierung |
|---------|----------------|
| **Typ-Allowlist** | `in_array($type, ALLOWED_TYPES, true)` — strenge Übereinstimmung |
| **IDOR → 404** | 404 (nicht 403) zurückgeben, um die Existenz von Benutzern und Benachrichtigungen zu verbergen |
| **Eigentümerprüfung** | Benachrichtigung abrufen, `user_id` prüfen, bevor sie als gelesen markiert wird |
| **Admin-Fail-closed** | `if ($this->adminKey === '') return false;` |
| **`ctype_digit()`** | Pfadparameter-ID-Validierung — ReDoS-sicher |
| **Paginierungs-Begrenzung** | `max(1, min(100, $limit))` + `PDO::PARAM_INT`-Bindung |
| **`is_int()` + `> 0`** | Strenge user_id-Prüfung — lehnt Floats, Strings, negative Werte ab |

---

## Was man NICHT tun sollte

| Anti-Pattern | Risiko |
|---|---|
| Beliebigen `type`-String akzeptieren | Unvalidierte Typen verschmutzen den Posteingang; keine Möglichkeit, nach sinnvollen Kategorien zu filtern |
| 403 bei unberechtigtem Benachrichtigungszugriff zurückgeben | Offenbart, ob die Benachrichtigung oder der Benutzer existiert — IDOR-Informationsleck |
| Beim Als-Gelesen-Markieren unterschiedliche Antworten für „nicht gefunden“ und „nicht der Eigentümer“ zurückgeben | Ein Angreifer erfährt, dass die Benachrichtigung existiert und jemandem gehört |
| Leeres `adminKey` als "Admin erlaubt" interpretieren | Fail-Open; jede Anfrage wird zum Admin, wenn kein Schlüssel konfiguriert ist |
| Dem rohen `limit` aus dem Query-String vertrauen | Eine Anfrage mit `limit=999999` verursacht einen vollständigen Tabellenscan |
| String-Interpolation in LIMIT/OFFSET verwenden | `"LIMIT {$limit}"` mit unvalidierter Eingabe ermöglicht SQL-Injection |
