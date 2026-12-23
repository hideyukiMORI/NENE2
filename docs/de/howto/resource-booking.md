# How-to: Ressourcenbuchungssystem

## Übersicht

Diese Anleitung behandelt den Aufbau einer Ressourcenbuchungs-API mit NENE2. Zu den Funktionen gehören die Durchsetzung von Kapazitätsgrenzen, die Vermeidung von Doppelbuchungen, IDOR-Isolation pro Benutzer und die Stornierung durch Admins.

**Referenzimplementierung**: `../NENE2-FT/bookinglog/`

---

## Schema-Design

```sql
CREATE TABLE IF NOT EXISTS resources (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT    NOT NULL UNIQUE,
    capacity   INTEGER NOT NULL DEFAULT 1,
    created_at TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS bookings (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    resource_id INTEGER NOT NULL,
    user_id     INTEGER NOT NULL,
    slot_date   TEXT    NOT NULL,   -- 'YYYY-MM-DD'
    slot_hour   INTEGER NOT NULL,   -- 0-23
    created_at  TEXT    NOT NULL,
    cancelled   INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (resource_id) REFERENCES resources(id) ON DELETE CASCADE,
    UNIQUE (resource_id, user_id, slot_date, slot_hour)
);
```

Wichtige Constraints:
- `UNIQUE (resource_id, user_id, slot_date, slot_hour)` — eine Buchung pro Benutzer und Slot.
- `cancelled` als Soft-Delete-Flag — die Historie bleibt erhalten, während andere Benutzer den Slot erneut buchen können (der `UNIQUE`-Constraint erfasst auch stornierte Zeilen, daher kann derselbe Benutzer das nicht).
- Kapazität wird zur Abfragezeit geprüft (Anzahl aktiver Buchungen vs. resource.capacity).

---

## Routentabelle

| Methode | Pfad | Auth | Beschreibung |
|---|---|---|---|
| `GET` | `/resources` | Keine | Alle Ressourcen auflisten |
| `POST` | `/resources` | Admin | Ressource erstellen |
| `POST` | `/bookings` | Benutzer | Slot buchen |
| `GET` | `/bookings` | Benutzer | Eigene Buchungen auflisten |
| `GET` | `/bookings/{id}` | Benutzer | Eine Buchung abrufen |
| `DELETE` | `/bookings/{id}` | Benutzer/Admin | Buchung stornieren |

---

## Doppelbuchungsprävention

Zuerst prüfen, ob der Benutzer diesen Slot bereits hat (Anwendungsebene):

```php
$stmt = $this->pdo->prepare(
    'SELECT id FROM bookings WHERE resource_id = :rid AND user_id = :uid
     AND slot_date = :d AND slot_hour = :h AND cancelled = 0'
);
$stmt->execute([...]);
if ($stmt->fetch() !== false) {
    return 'double_booking';
}
```

Dann Kapazität prüfen:

```php
$count = $this->countSlotBookings($resourceId, $date, $hour);
if ($count >= (int) $resource['capacity']) {
    return 'capacity_full';
}
```

---

## IDOR-Isolation

Benutzer können nur ihre eigenen Buchungen lesen/stornieren. Beim Lesen 404 (nicht 403) zurückgeben, um nicht preiszugeben, dass die Buchung existiert (das Stornieren der Buchung eines anderen Benutzers gibt 403 zurück):

```php
if (!$this->isAdmin($req) && (int) $booking['user_id'] !== $uid) {
    return $this->problem(404, 'not-found', 'Buchung nicht gefunden.');
}
```

---

## Admin storniert ohne X-User-Id

Ein Admin kann jede Buchung stornieren, ohne eine eigene Benutzer-ID anzugeben:

```php
$isAdmin = $this->isAdmin($req);
$uid     = $this->uid($req);
if ($uid === null && !$isAdmin) {
    return $this->problem(400, 'bad-request', 'X-User-Id erforderlich.');
}
$result = $this->repo->cancel($id, $uid ?? 0, $isAdmin);
```

---

## Validierungsregeln

| Feld | Regel |
|---|---|
| `resource_id` | `is_int()` + positiv |
| `slot_date` | Regex `/\A\d{4}-\d{2}-\d{2}\z/` |
| `slot_hour` | `is_int()` + 0–23 |
| `capacity` | `is_int()` + positiv |
| `name` | nicht-leerer String |

---

## HTTP-Statuscodes

| Situation | Status |
|---|---|
| Ressource erstellt | 201 |
| Buchung bestätigt | 201 |
| Buchung gefunden / Liste | 200 |
| Kein X-User-Id | 400 |
| Ungültiger Feldtyp | 422 |
| Ungültiges Datumsformat | 422 |
| slot_hour außerhalb 0–23 | 422 |
| Ressource nicht gefunden | 404 |
| Buchung nicht gefunden | 404 |
| Kein Admin-Key | 403 |
| Eigene Buchung stornieren | 200 |
| Buchung eines anderen stornieren | 403 |
| Doppelbuchung | 409 |
| Kapazität erschöpft | 409 |

---

## Behandelte VULN-Muster

| VULN | Muster | Abwehr |
|---|---|---|
| A | IDOR: Benutzer sieht die Buchung eines anderen Benutzers | `WHERE user_id = :uid` + 404 |
| B | Negative resource_id | `is_int() + > 0`-Prüfung |
| C | slot_hour 0 (Mitternacht) | Bereich 0-23 erlaubt 0 |
| D | SQL-Injection in slot_date | Regex-Validierung + parametrisierte Abfrage |
| E | Type Juggling mit String-resource_id | `is_int()` strenge Prüfung |
| F | Doppelbuchung | Existenzprüfung vor INSERT |
| G | Kapazitätsüberlauf | Prüfung von COUNT gegen die Kapazität |
| H | Kein X-User-Id | 400 mit Meldung |
| I | Buchung eines anderen Benutzers stornieren | `user_id`-Eigentümerprüfung → 403 |
| J | Liste gibt Daten anderer Benutzer preis | `WHERE user_id = :uid` |
| K | Admin storniert beliebige Buchung | `isAdmin` umgeht die Eigentümerprüfung |
| L | slot_hour = 24 (außerhalb des Bereichs) | `$hour > 23` → 422 |
