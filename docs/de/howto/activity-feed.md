# How-to: Activity-Feed / Timeline-API

> **FT-Referenz**: FT277 (`NENE2-FT/feedlog`) — Activity-Feed: Events mit Typ-Allowlist (9 Typen), JSON-Payload pro Event, benutzerbezogener Feed mit IDOR → 404, Paginierungs-Clamping (max. 100), Admin fail-closed, 24 Tests / 37 Assertions PASS.
>
> Auch in FT219 (Vorläufer von `NENE2-FT/feedlog`) validiert — VULN-Bewertung zum gleichen Muster.

Diese Anleitung zeigt, wie Sie mit NENE2 ein Activity-Feed-System mit typisierten Events, Benutzer-Scoping und Paginierung aufbauen.

## Funktionen

- Typisierte Activity-Events posten (nur Typen aus einer strikten Allowlist)
- JSON-Payload-Speicherung (beliebige Metadaten pro Event-Typ)
- Benutzerbezogener Feed mit IDOR-Prävention (gibt 404 bei unberechtigtem Zugriff zurück)
- Event-Typ-Filterung über Query-Parameter
- Nach Zeitstempel absteigend sortierte Paginierung (neueste zuerst)
- Admin kann Events im Namen von Benutzern posten

## Schema

```sql
CREATE TABLE IF NOT EXISTS events (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL,
    type       TEXT    NOT NULL,
    payload    TEXT    NOT NULL DEFAULT '{}',
    created_at TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_events_user ON events (user_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_events_type ON events (type, id DESC);
```

## Endpunkte

| Methode | Pfad | Auth | Beschreibung |
|--------|------|------|-------------|
| `POST` | `/events` | Benutzer | Activity-Event posten |
| `GET` | `/users/{userId}/feed` | Benutzer (selbst oder Admin) | Feed mit optionalem Typfilter abrufen |

## Event-Typ-Allowlist (VULN-B)

Eine strikte Allowlist für Event-Typen verhindert beliebige Event-Injection:

```php
private const array ALLOWED_TYPES = [
    'post_created', 'post_liked', 'post_commented',
    'user_followed', 'user_unfollowed',
    'item_purchased', 'item_reviewed',
    'badge_earned', 'level_up',
];

$type = trim((string) ($body['type'] ?? ''));
if (!in_array($type, self::ALLOWED_TYPES, true)) {
    return $this->problem(422, 'validation-failed', 'type must be one of: ...');
}
```

## Payload-Speicherung

Payloads werden als JSON-Strings gespeichert und beim Abruf dekodiert:

```php
public function create(int $userId, string $type, array $payload): array
{
    $payloadJson = (string) json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
    // INSERT ... payload = :payloadJson
}

private function decode(array $row): array
{
    $decoded = json_decode((string) $row['payload'], true);
    $row['payload'] = is_array($decoded) ? $decoded : [];
    return $row;
}
```

## IDOR-Prävention (VULN-C)

Der Feed-Zugriff gibt 404 (nicht 403) zurück, wenn ein unberechtigter Benutzer versucht, den Feed eines anderen Benutzers anzusehen:

```php
$callerUid = $this->uid($req);
$isAdmin   = $this->isAdmin($req);
if (!$isAdmin && $callerUid !== $targetUid) {
    return $this->problem(404, 'not-found', 'User not found.');
}
```

## Paginierung mit Typfilterung

```php
$type   = isset($qs['type']) && in_array($qs['type'], self::ALLOWED_TYPES, true) ? $qs['type'] : null;
$limit  = $this->clampInt((string) ($qs['limit'] ?? ''), self::DEFAULT_LIMIT, 1, self::MAX_LIMIT);
$offset = $this->clampInt((string) ($qs['offset'] ?? ''), 0, 0, PHP_INT_MAX);
```

Unbekannte Typen im `?type=`-Parameter werden stillschweigend ignoriert (null = kein Filter angewendet).

## Ergebnisse der Schwachstellenbewertung (FT219)

- **VULN-B**: `in_array(..., strict: true)` verhindert jeden nicht gelisteten Event-Typ
- **VULN-C**: Bei IDOR-Versuchen wird 404 zurückgegeben, um die Existenz des Feeds vor unberechtigten Aufrufern zu verbergen
- **VULN-D**: Admin fail-closed — bei leerem Admin-Schlüssel gibt die Admin-Prüfung immer false zurück
- **VULN-F**: `is_array($payload)` stellt sicher, dass der Payload immer ein JSON-Objekt oder -Array ist, kein Skalar
- **VULN-G**: `ctype_digit()` schützt den `userId`-Pfadparameter
- **VULN-I**: `clampInt()` begrenzt `limit` (1–100) und `offset` (0–MAX_INT)

## Sicherheitsmuster

- **`ctype_digit()`**: ReDoS-sichere Integer-Validierung für Pfadparameter
- **`is_array()`**: Payload muss ein JSON-Objekt oder -Array sein (beides sind Arrays in PHP) — kein String, keine Zahl und nicht null
- **Parametrisierte Abfragen**: Alle SQL-Abfragen verwenden `:named`-Parameter — keine String-Konkatenation
- **`in_array(..., true)`**: Strikter Vergleich verhindert eine Umgehung durch Typumwandlung

---

## Was man NICHT tun sollte

| Anti-Pattern | Risiko |
|---|---|
| Beliebigen Event-Typ-String akzeptieren | Unkontrollierte Typen verschmutzen den Feed; typspezifische Abfragen lassen sich nur schwer erstellen |
| Payload als TEXT ohne JSON-Validierung speichern | Skalare führen bei nachgelagerten Konsumenten zu Fehlern; `is_array($payload)` lehnt sie ab |
| Rohes `limit` aus dem Query-String übernehmen | Keine Obergrenze → Full-Table-Scan bei großen Datensätzen |
| `in_array($type, TYPES)` ohne `true` verwenden | Loser Vergleich; `0 == 'post_created'` ist in PHP-Versionen vor 8.0 true |
| 403 bei Feed-Zugriff für falschen Benutzer zurückgeben | Verrät, dass der Benutzer existiert; 404 zur Verhinderung von Benutzer-Enumeration verwenden |
| Nur nach `user_id` indizieren | Ohne `id DESC` in einem zusammengesetzten Index ist ORDER BY bei großen Feeds langsam |
