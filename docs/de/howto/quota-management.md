# How-to: Kontingentverwaltungs-API

> **FT-Referenz**: FT236 (`NENE2-FT/quotalog`) — Kontingentverwaltungs-API
> **ATK**: FT236 — Cracker-Mindset-Angriffstest (ATK-01 bis ATK-12)

Demonstriert eine Kontingentverwaltungs-API, bei der jedes Benutzer-Ressource-Paar eine konfigurierbare
Kontingentrichtlinie (stündlich oder täglich) hat, die Nutzung in einer separaten Tabelle mit dem Fensterstart als Schlüssel
verfolgt wird und ein `consume`-Endpunkt das Limit bei Überschreitung mit `429 Too Many Requests` durchsetzt.
`check` (nur lesend) und `consume` (schreibend) sind separate Operationen.

---

## Endpunkte

| Methode | Pfad | Beschreibung |
|--------|------|-------------|
| `PUT`  | `/quotas/{userId}/{resource}` | Kontingentrichtlinie erstellen oder aktualisieren |
| `GET`  | `/quotas/{userId}` | Alle Kontingentrichtlinien für einen Benutzer auflisten |
| `GET`  | `/quotas/{userId}/{resource}` | Aktuellen Kontingentstatus prüfen (nur lesend) |
| `POST` | `/quotas/{userId}/{resource}/consume` | Eine Einheit verbrauchen (gibt bei Überschreitung 429 zurück) |
| `POST` | `/quotas/{userId}/{resource}/reset` | Nutzung im aktuellen Fenster auf null zurücksetzen |

---

## QuotaWindow: Fensterstart berechnen

`QuotaWindow` ist ein Backed Enum mit einer `windowStart()`-Methode, die den aktuellen
Zeitstempel auf die Fenstergrenze abrundet:

```php
enum QuotaWindow: string
{
    case Hourly = 'hourly';
    case Daily  = 'daily';

    public function windowStart(string $now): string
    {
        $dt = new \DateTimeImmutable($now, new \DateTimeZone('UTC'));

        return match ($this) {
            self::Hourly => $dt->setTime((int) $dt->format('H'), 0, 0)->format('Y-m-d H:i:s'),
            self::Daily  => $dt->setTime(0, 0, 0)->format('Y-m-d H:i:s'),
        };
    }
}
```

`setTime(H, 0, 0)` rundet auf die aktuelle Stunde ab; `setTime(0, 0, 0)` rundet auf Mitternacht
UTC ab. Das Ergebnis wird als `window_start`-Schlüssel in der Nutzungstabelle gespeichert — alle Anfragen
innerhalb desselben Fensters teilen sich denselben `window_start`-Wert.

---

## Zwei-Tabellen-Design: Richtlinien und Nutzung

```sql
-- Kontingentrichtlinie: maximal erlaubt pro Fenster
CREATE TABLE IF NOT EXISTS quota_policies (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     TEXT    NOT NULL,
    resource    TEXT    NOT NULL,
    window      TEXT    NOT NULL DEFAULT 'hourly',
    limit_count INTEGER NOT NULL,
    created_at  TEXT    NOT NULL,
    updated_at  TEXT    NOT NULL,
    UNIQUE(user_id, resource)
);

-- Nutzungsverfolgung: tatsächliche Anzahl pro Fenster
CREATE TABLE IF NOT EXISTS quota_usage (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id      TEXT    NOT NULL,
    resource     TEXT    NOT NULL,
    window_start TEXT    NOT NULL,
    usage        INTEGER NOT NULL DEFAULT 0,
    created_at   TEXT    NOT NULL,
    updated_at   TEXT    NOT NULL,
    UNIQUE(user_id, resource, window_start)
);
```

Die Trennung von Richtlinien und Nutzung bedeutet:
- Richtlinien bleiben über Fenster hinweg bestehen — keine Neuerstellung pro Zeitraum nötig.
- Nutzungszeilen werden automatisch nach `window_start` partitioniert. Alte Fenster sammeln
  sich in der Tabelle; ein Hintergrund-Job kann sie bereinigen.
- `UNIQUE(user_id, resource)` bei Richtlinien verhindert doppelte Konfigurationen.
- `UNIQUE(user_id, resource, window_start)` in der Nutzungstabelle stellt sicher, dass es pro Fenster genau einen Zähler gibt.

---

## check vs. consume

`check` arbeitet nur lesend — es berechnet das verbleibende Kontingent, ohne etwas zu verändern:

```php
public function check(string $userId, string $resource, string $now): ?QuotaStatus
{
    $policy      = $this->findPolicy($userId, $resource);
    $windowStart = $policy->window->windowStart($now);
    $usage       = $this->getUsage($userId, $resource, $windowStart);
    $remaining   = max(0, $policy->limitCount - $usage);

    return new QuotaStatus(..., remaining: $remaining, allowed: $remaining > 0);
}
```

`consume` prüft das Limit zuerst und inkrementiert nur, wenn es erlaubt ist:

```php
public function consume(string $userId, string $resource, string $now): ?QuotaStatus
{
    $policy      = $this->findPolicy($userId, $resource);
    $windowStart = $policy->window->windowStart($now);
    $usage       = $this->getUsage($userId, $resource, $windowStart);

    if ($usage >= $policy->limitCount) {
        // Kontingent überschritten — Status zurückgeben mit allowed=false, NICHT inkrementieren
        return new QuotaStatus(..., remaining: 0, allowed: false);
    }

    $this->incrementUsage($userId, $resource, $windowStart, $now);
    $newUsage  = $usage + 1;
    $remaining = max(0, $policy->limitCount - $newUsage);

    return new QuotaStatus(..., remaining: $remaining, allowed: true);
}
```

Der Controller bildet `allowed=false` auf `429 Too Many Requests` ab:

```php
$httpStatus = $status->allowed ? 200 : 429;
return $this->json->create($status->toArray(), $httpStatus);
```

`429` ist semantisch korrekt für Kontingenterschöpfung. Im Produktionsbetrieb einen `Retry-After`-Header
hinzufügen, der angibt, wann das Fenster zurückgesetzt wird.

---

## Nutzung inkrementieren: SELECT, dann INSERT/UPDATE

Das Inkrementieren der Nutzung ist ein Upsert auf Anwendungsebene:

```php
private function incrementUsage(string $userId, string $resource, string $windowStart, string $now): void
{
    $existing = $this->executor->fetchAll(
        'SELECT id FROM quota_usage WHERE user_id = ? AND resource = ? AND window_start = ?',
        [$userId, $resource, $windowStart],
    );

    if ($existing !== []) {
        $this->executor->execute(
            'UPDATE quota_usage SET usage = usage + 1, updated_at = ? WHERE user_id = ? AND resource = ? AND window_start = ?',
            [$now, $userId, $resource, $windowStart],
        );
    } else {
        $this->executor->execute(
            'INSERT INTO quota_usage (user_id, resource, window_start, usage, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)',
            [$userId, $resource, $windowStart, $now, $now],
        );
    }
}
```

`usage = usage + 1` ist ein atomares Inkrement auf DB-Ebene — kein Lesen-Ändern-Schreiben im
Anwendungscode. Der `UNIQUE`-Constraint auf `(user_id, resource, window_start)`
verhindert, dass zwei gleichzeitige INSERTs bei der ersten Nutzung doppelte Zeilen erzeugen.

---

## Richtlinien-Upsert über `PUT`

`PUT /quotas/{userId}/{resource}` ist idempotent — es erstellt oder aktualisiert die Richtlinie:

```php
$window     = QuotaWindow::tryFrom($windowRaw);
$limitCount = isset($body['limit_count']) && is_int($body['limit_count']) ? $body['limit_count'] : -1;

$errors = [];
if ($window === null) {
    $errors[] = ['field' => 'window', 'code' => 'invalid', 'message' => 'window must be one of: hourly, daily.'];
}
if ($limitCount < 1) {
    $errors[] = ['field' => 'limit_count', 'code' => 'invalid', 'message' => 'limit_count must be a positive integer.'];
}
```

Die strikte `is_int()`-Prüfung lehnt JSON-Gleitkommazahlen und -Strings ab. Die Prüfung `limitCount < 1` verlangt
mindestens 1 — null und negative Werte werden abgelehnt.

---

## ATK-Bewertung — Cracker-Mindset-Angriffstest (FT236)

### ATK-01 — Keine Authentifizierung

**Angriff**: Ohne Zugangsdaten eine Kontingentrichtlinie erstellen oder im Namen eines beliebigen Benutzers Kontingent verbrauchen.

```bash
curl -s -X PUT http://localhost:8200/quotas/user-123/api-calls \
  -H 'Content-Type: application/json' \
  -d '{"window":"daily","limit_count":10}'
```

**Beobachtet**: `200 OK` — kein Token erforderlich. Jeder kann das Kontingent eines beliebigen Benutzers setzen oder erschöpfen.

**Urteil**: **EXPOSED** (für die FT236-Demo so beabsichtigt). Authentifizierung hinzufügen; die Richtlinienverwaltung über eine Admin-Rolle absichern und den consume-Endpunkt über das Token des jeweiligen Benutzers.

---

### ATK-02 — SQL-Injection via `{resource}`-Pfadparameter

**Angriff**: SQL-Metazeichen in den Ressourcennamen einbetten.

```
PUT /quotas/user-1/api'; DROP TABLE quota_policies; --
POST /quotas/user-1/" OR "1"="1/consume
```

**Beobachtet**: Der Ressourcen-String wird direkt als parametrisierter `?`-Wert in allen Abfragen übergeben — keine String-Interpolation. Das injizierte SQL wird als String-Literal gespeichert/verglichen, nicht ausgeführt.

**Urteil**: **BLOCKED** — parametrisierte Abfragen verhindern Injection via Pfadparameter.

---

### ATK-03 — `limit_count` negativ oder 0

**Angriff**: Limit von 0 oder -1 setzen, um den Zugang eines anderen Benutzers zu deaktivieren.

```json
{"window": "daily", "limit_count": 0}
{"window": "daily", "limit_count": -999}
```

**Beobachtet**: `$limitCount < 1`-Prüfung greift → `422 Unprocessable Entity` mit strukturiertem Fehler für `limit_count`.

**Urteil**: **BLOCKED** — für `limit_count` wird auf Anwendungsebene ein Mindestwert von 1 erzwungen.

---

### ATK-04 — Ungültiger `window`-Wert

**Angriff**: Nicht unterstützten Window-String senden.

```json
{"window": "weekly", "limit_count": 100}
{"window": "minutely", "limit_count": 100}
```

**Beobachtet**: `QuotaWindow::tryFrom('weekly')` gibt `null` zurück → `422` mit strukturiertem Fehler für `window`.

**Urteil**: **BLOCKED** — `tryFrom()` des Backed Enums lehnt unbekannte Window-Werte ab.

---

### ATK-05 — Verbrauchen ohne Richtlinie

**Angriff**: `POST .../consume` für Benutzer/Ressource ohne konfigurierte Richtlinie aufrufen.

```bash
curl -s -X POST http://localhost:8200/quotas/user-ghost/api-calls/consume
```

**Beobachtet**: `findPolicy()` gibt `null` zurück → `404 Not Found` mit Problem-Details-Antwort.

**Urteil**: **BLOCKED** — keine Richtlinie → kein Verbrauch. Der Aufrufer muss vor dem Verbrauchen eine Richtlinie konfigurieren.

---

### ATK-06 — `limit_count` als Gleitkommazahl

**Angriff**: Gleitkommazahl statt Integer senden.

```json
{"window": "daily", "limit_count": 9.9}
```

**Beobachtet**: `is_int(9.9)` = `false` in PHP — der aus JSON dekodierte Wert (Typ `float`) besteht die Prüfung nicht. `$limitCount` erhält den Standardwert `-1` → der `< 1`-Guard greift → `422`.

**Urteil**: **BLOCKED** — die strikte Typprüfung mit `is_int()` lehnt JSON-Gleitkommazahlen ab.

---

### ATK-07 — Extrem großes `limit_count`

**Angriff**: `limit_count` auf `PHP_INT_MAX` oder `9999999999` setzen.

```json
{"window": "daily", "limit_count": 9223372036854775807}
```

**Beobachtet**: Die `is_int()`-Prüfung wird bestanden (PHP repräsentiert dies als `int`), ebenso die `< 1`-Prüfung. Der Wert wird gespeichert und problemlos in Vergleichen verwendet. Es existiert keine Obergrenze.

**Urteil**: **EXPOSED** — für `limit_count` wird kein Höchstwert erzwungen. Ein sehr hohes Limit ist praktisch gleichbedeutend mit „kein Limit“. Folgendes hinzufügen:
```php
if ($limitCount > 1_000_000) {
    $errors[] = ['field' => 'limit_count', 'code' => 'too_large', 'message' => 'limit_count must not exceed 1 000 000.'];
}
```

---

### ATK-08 — Race-Condition bei gleichzeitigem Verbrauch am Limit

**Angriff**: Zwei gleichzeitige `POST .../consume`-Anfragen senden, wenn `usage == limit - 1`.

**Beobachtet**: Beide Anfragen lesen `usage = limit - 1`, bevor eines der beiden Inkremente ausgeführt wird. Beide sehen `usage < limitCount` → beide rufen `incrementUsage()` auf. Beide sind erfolgreich — die Nutzung endet bei `limit + 1`, und beide Antworten liefern `allowed: true`.

**Urteil**: **EXPOSED** — das Prüfen-dann-Inkrementieren-Muster ist nicht atomar. Mit einer Transaktion beheben:
```sql
BEGIN;
SELECT usage FROM quota_usage WHERE ... FOR UPDATE;
-- prüfen: < limit
UPDATE quota_usage SET usage = usage + 1 WHERE ...;
COMMIT;
```
Oder unter PostgreSQL `UPDATE ... SET usage = usage + 1 WHERE ... AND usage < ? RETURNING usage` verwenden; wird keine Zeile zurückgegeben, ist das Kontingent überschritten.

---

### ATK-09 — Unbekannter oder beliebiger `{resource}`-Name

**Angriff**: Einen Ressourcennamen verwenden, der nie vorgesehen war.

```
PUT /quotas/user-1/../../../../etc/passwd
PUT /quotas/user-1/system::admin
POST /quotas/user-1/; DROP TABLE quota_usage;--/consume
```

**Beobachtet**: Path-Traversal (`../`) wird vor dem Routing URL-dekodiert; der Router behandelt solche Anfragen als mehrsegmentige Pfade und ordnet sie nicht der `{resource}`-Route zu. Sonderzeichen werden durch parametrisierte Abfragen als String-Literale gespeichert (siehe ATK-02).

**Urteil**: **BLOCKED** in der Praxis — der Router lehnt Path-Traversal ab, und das SQL ist sicher. Falls nur bekannte Ressourcennamen zulässig sein sollen, eine Allowlist oder Formatprüfung für Ressourcennamen erwägen.

---

### ATK-10 — Kontingent eines anderen Benutzers zurücksetzen

**Angriff**: Kontingentzähler eines anderen Benutzers zurücksetzen, um dessen Drosselung zu umgehen.

```bash
curl -s -X POST http://localhost:8200/quotas/target-user/api-calls/reset
```

**Beobachtet**: `200 OK` — keine Eigentümerprüfung. Jeder Aufrufer kann die Kontingentnutzung eines beliebigen Benutzers zurücksetzen und ihm so sofort wieder Zugriff verschaffen.

**Urteil**: **EXPOSED** — gleiche Ursache wie ATK-01. `reset` hinter einer Admin-Rolle absichern.

---

### ATK-11 — Unbegrenzte Länge von `{userId}` und `{resource}`

**Angriff**: Extrem lange Pfadsegmentwerte senden.

```
PUT /quotas/<10000 chars>/<5000 chars>
```

**Beobachtet**: Lange Strings werden ohne Limit in `TEXT`-Spalten gespeichert. Bei sehr langen Schlüsseln verschlechtert sich die Index-Performance.

**Urteil**: **EXPOSED** — eine Längenprüfung hinzufügen:
```php
if (strlen($userId) > 255 || strlen($resource) > 255) {
    return $this->problems->create($request, 'validation-failed', 'Validation Failed', 422, ...);
}
```

---

### ATK-12 — `window_start`-Manipulation via Uhrendrift

**Angriff**: Wenn der Aufrufer `$now` beeinflussen kann, kann er den Fensterstart verschieben, um ein Fenster künstlich zu verlängern oder neu zu starten.

**Beobachtet**: `$now` wird innerhalb des Controllers über `new \DateTimeImmutable()` berechnet — der Wert stammt nicht vom Benutzer. Der Aufrufer kann die Fensterberechnung nicht beeinflussen.

**Urteil**: **BLOCKED** — die Server-Uhr ist die einzige Zeitquelle. In verteilten Systemen mit mehreren Knoten sicherstellen, dass alle Knoten UTC verwenden und per NTP synchronisiert sind.

---

## ATK-Zusammenfassung

| # | Angriffsvektor | Urteil |
|---|----------------|--------|
| ATK-01 | Keine Authentifizierung | EXPOSED |
| ATK-02 | SQL-Injection via Ressourcen-Pfadparameter | BLOCKED |
| ATK-03 | limit_count negativ oder 0 | BLOCKED |
| ATK-04 | Ungültiger window-Wert | BLOCKED |
| ATK-05 | Verbrauchen ohne Richtlinie | BLOCKED |
| ATK-06 | limit_count als Gleitkommazahl | BLOCKED |
| ATK-07 | Extrem großes limit_count | EXPOSED |
| ATK-08 | Race-Condition bei gleichzeitigem consume | EXPOSED |
| ATK-09 | Beliebiger Ressourcenname | BLOCKED |
| ATK-10 | Kontingent eines anderen Benutzers zurücksetzen | EXPOSED |
| ATK-11 | Unbegrenzte userId/resource-Länge | EXPOSED |
| ATK-12 | window_start-Manipulation | BLOCKED |

**Echte Schwachstellen, die vor dem Produktiveinsatz zu beheben sind**:
1. **ATK-01 / ATK-10** — Authentifizierung und Autorisierung hinzufügen
2. **ATK-08** — consume in eine Transaktion einschließen (atomares Prüfen-dann-Inkrementieren)
3. **ATK-07** — Obergrenze für `limit_count` hinzufügen
4. **ATK-11** — Längenlimits für Pfadparameterwerte hinzufügen

---

## Verwandte Anleitungen

- [`rate-limiting.md`](rate-limiting.md) — Rate-Limiting auf Middleware-Ebene
- [`sliding-window-rate-limiter.md`](sliding-window-rate-limiter.md) — Sliding-Window-Zähler
- [`api-usage-metering.md`](api-usage-metering.md) — Nutzungsverfolgung pro API-Schlüssel
- [`credit-ledger.md`](credit-ledger.md) — Modell mit Gutschriften und Belastungen für quota-ähnliche Systeme
