# How-to: Persönliche Geheimnis-Tresor-API

Diese Anleitung demonstriert einen benutzerspezifischen Key-Value-Speicher mit HMAC-Integrität, IDOR-Prävention und Metadatenzugriff nur für Admins.
Feldversuch: FT195 (`../NENE2-FT/vaultlog/`). Enthält eine Sicherheitsprüfung von VULN-A bis VULN-L.

---

## Muster-Zusammenfassung

| Problem | Ansatz |
|---|---|
| Benutzerisolation | `WHERE user_id = :uid` bei jeder Abfrage — IDOR unmöglich |
| Admin sieht niemals Werte | Admin-Endpunkte geben nur `user_id + key` zurück |
| HMAC-Integrität | `HMAC-SHA256(userId|key|value, secret)` wird pro Eintrag gespeichert |
| Key-Validierung | `preg_match('/\A[a-z0-9_-]{1,64}\z/', $key)` — sicher, kein ReDoS-Risiko |
| Benutzer-ID-Validierung | `ctype_digit()` + Längenprüfung + `> 0`-Prüfung |
| Admin-Key | `hash_equals()` zeitkonstant, fail-closed bei leerem Key |
| Upsert | `UNIQUE(user_id, key_name)` → erster Schreibvorgang speichert (201), spätere aktualisieren (200) |

---

## Routen

| Methode | Pfad | Auth | Beschreibung |
|---|---|---|---|
| `POST` | `/vault` | `X-User-Id` | Geheimnis speichern oder aktualisieren |
| `GET` | `/vault` | `X-User-Id` | Geheimnis-Keys des Benutzers auflisten (keine Werte) |
| `GET` | `/vault/{key}` | `X-User-Id` | Geheimnis-Wert des Benutzers abrufen |
| `DELETE` | `/vault/{key}` | `X-User-Id` | Geheimnis des Benutzers löschen |
| `GET` | `/admin/vault` | `X-Admin-Key` | Alle Benutzer + Keys auflisten (keine Werte) |
| `GET` | `/admin/vault/{userId}` | `X-Admin-Key` | Keys eines bestimmten Benutzers auflisten |

---

## Datenbankschema

```sql
CREATE TABLE vault_entries (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL,
    key_name   TEXT    NOT NULL,
    value      TEXT    NOT NULL,
    hmac       TEXT    NOT NULL,   -- HMAC-SHA256-Integritäts-Tag
    created_at TEXT    NOT NULL,
    updated_at TEXT    NOT NULL,
    UNIQUE (user_id, key_name)
);
```

Der `UNIQUE(user_id, key_name)`-Constraint erzwingt einen Eintrag pro Paar (Benutzer, Key).

---

## HMAC-Integrität

```php
private function computeHmac(int $userId, string $key, string $value): string
{
    return hash_hmac('sha256', "{$userId}|{$key}|{$value}", $this->hmacSecret);
}
```

Bei GET verifiziert der Handler den gespeicherten HMAC:

```php
if (!$this->repo->verifyIntegrity($entry)) {
    return $this->problem(500, 'integrity-error', 'Geheimnis-Integritätsprüfung fehlgeschlagen.');
}
```

Das erkennt direkte DB-Manipulation (z.B. wenn über ein kompromittiertes DBA-Konto Werte an der API vorbei geändert werden).

---

## IDOR-Prävention

Jede Abfrage enthält `user_id = :uid`:

```sql
SELECT * FROM vault_entries WHERE user_id = :uid AND key_name = :key
```

Benutzer 200, der den Key `private-key` von Benutzer 100 abfragt, erhält 404 — dieselbe Antwort wie bei einem nicht vorhandenen Key,
sodass sich nicht ermitteln lässt, welche Keys für andere Benutzer existieren.

Admin-Endpunkte geben niemals `value` zurück:

```php
// Benutzer sieht seinen eigenen Wert
public function toUserArray(): array
{
    return ['key' => ..., 'value' => $this->value, ...];
}

// Admin sieht nur Metadaten — keinen Wert
public function toAdminArray(): array
{
    return ['user_id' => ..., 'key' => ..., ...];
}
```

---

## Key-Validierung

```php
private const string KEY_PATTERN = '/\A[a-z0-9_-]{1,64}\z/';
```

`\A`- und `\z`-Anker verhindern Teilübereinstimmungen. Die Zeichenklasse ist minimal:
Kleinbuchstaben, Ziffern, Bindestrich und Unterstrich. Die Länge ist auf `{1,64}` begrenzt — keine Backtracking-Amplifikation.

Abgelehnt werden damit:
- Großbuchstaben (`UPPER_CASE`)
- Leerzeichen oder Sonderzeichen
- Path-Traversal-Fragmente (`../etc/passwd`)
- SQL-Injection-Strings (`' OR '1'='1`)
- Leere Strings oder Strings mit mehr als 64 Zeichen

---

## Benutzer-ID-Validierung

```php
private function resolveUserId(ServerRequestInterface $request): ?int
{
    $raw = $request->getHeaderLine('X-User-Id');
    if ($raw === '' || !ctype_digit($raw) || strlen($raw) > 18) return null;
    $id = (int) $raw;
    return $id > 0 ? $id : null;
}
```

- `ctype_digit()` lehnt negative Zahlen ab (das `-`-Zeichen ist keine Ziffer)
- `strlen > 18` verhindert Integer-Überlauf (`PHP_INT_MAX` hat 19 Ziffern)
- `> 0` lehnt `"0"` als ungültige Benutzer-ID ab

---

## Upsert-Muster

```php
public function store(int $userId, string $key, string $value): string
{
    $existing = $this->findEntry($userId, $key);
    if ($existing !== null) {
        // UPDATE ...
        return 'updated';  // → 200
    }
    // INSERT ...
    return 'stored';  // → 201
}
```

Gibt `'stored'` (201) beim ersten Schreiben zurück, `'updated'` (200) beim Überschreiben.
Der Handler ordnet diese den HTTP-Statuscodes zu.

---

## VULN-A bis L Ergebnisse

| Prüfung | Test | Ergebnis |
|---|---|---|
| VULN-A | SQL-Injection in Key-Param / Body | BESTANDEN — Key-Validierung lehnt die Eingabe vor der Abfrage ab |
| VULN-B | IDOR: Benutzer liest/löscht Key eines anderen | BESTANDEN — 404 bei benutzerübergreifendem Zugriff |
| VULN-C | Liste gibt nur eigene Einträge zurück | BESTANDEN — durch WHERE user_id eingeschränkt |
| VULN-D | Admin-Key Brute-Force / Bypass | BESTANDEN — hash_equals + fail-closed |
| VULN-E | XSS im Wert | BESTANDEN — unverändert gespeichert, JSON-Antwort, kein HTML |
| VULN-F | Key-Upsert-Idempotenz | BESTANDEN — letzter Schreibvorgang gewinnt, keine Duplikate |
| VULN-G | Path-Traversal im Key | BESTANDEN — Muster lehnt `..` und Schrägstriche ab |
| VULN-H | Negative Benutzer-ID / Benutzer-ID 0 | BESTANDEN — ctype_digit + > 0 Guard |
| VULN-I | Sehr große Benutzer-ID (Überlauf) | BESTANDEN — strlen > 18 Guard |
| VULN-J | Null-Byte im Pfad | BESTANDEN — Router / Muster lehnen ab |
| VULN-K | Überlanger Key im Body | BESTANDEN — Validierung liefert 422 |
| VULN-L | Leeres HMAC-Secret (kein Absturz) | BESTANDEN — deterministischer HMAC mit leerem Key, kein Absturz |

---

## Test-Hinweise

- `AppFactory::create(?PDO, ?string adminKey, ?string hmacSecret)` — alle Parameter für Unit-Tests injizierbar.
- `withParsedBody($body)` ist in Test-Helfern erforderlich (Nyholm PSR-7 parst JSON nicht automatisch).
- IDOR-Tests: als Benutzer 100 speichern, Zugriff als Benutzer 200 versuchen → muss 404 liefern.
- Admin-Tests: überprüfen, dass der Key `value` in jedem Antwort-Array fehlt.
