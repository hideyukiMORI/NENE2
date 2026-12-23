# How-to: API für aggregierte Berichte

> **FT-Referenz**: FT245 (`NENE2-FT/agglog`) — API für aggregierte Berichte

Demonstriert eine API für mehrdimensionale aggregierte Berichte, bei der eine einzelne Bestelltabelle
nach Gesamtsummen, täglicher Aufschlüsselung, Statusverteilung und Top-Artikeln ausgewertet wird —
alles mit optionaler Datumsbereichsfilterung, `COALESCE` für `NULL`-sichere Aggregationen und
`COUNT(CASE WHEN...)` für bedingte Zählungen ohne Unterabfragen.

---

## Endpunkte

| Methode | Pfad | Beschreibung |
|--------|----------------------|------------------------------------------------------|
| `POST` | `/orders` | Bestellung erfassen |
| `GET` | `/reports/summary` | Anzahl der Bestellungen, Umsatz, durchschnittlicher Bestellwert, Anzahl abgeschlossener Bestellungen |
| `GET` | `/reports/daily` | Umsatz und Bestellanzahl pro Tag |
| `GET` | `/reports/by-status` | Bestellanzahl und Umsatz nach Status gruppiert |
| `GET` | `/reports/top-items` | Top-Artikel nach Umsatz (begrenzt, mit Rangfolge) |

---

## Schema

```sql
CREATE TABLE IF NOT EXISTS orders (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id TEXT    NOT NULL,
    item_name   TEXT    NOT NULL,
    amount      INTEGER NOT NULL,
    status      TEXT    NOT NULL DEFAULT 'pending'
                    CHECK(status IN ('pending', 'completed', 'refunded', 'cancelled')),
    created_at  TEXT    NOT NULL
);
```

`status` wird auf DB-Ebene durch ein `CHECK` als Sicherheitsnetz eingeschränkt. `amount` wird
als Integer gespeichert (kleinste Währungseinheit). `created_at` ist ein ISO-String — Datumsvergleiche
nutzen die String-Ordnung im ISO-Format, das lexikografisch konsistent mit der chronologischen
Reihenfolge ist.

---

## Zusammenfassungsaggregation: `COALESCE` + `COUNT(CASE WHEN ...)`

Der Zusammenfassungs-Endpunkt gibt mehrere aggregierte Kennzahlen in einer einzigen Abfrage zurück:

```php
$row = $this->db->fetchOne(
    "SELECT COUNT(*) AS total_orders,
            COALESCE(SUM(amount), 0) AS total_revenue,
            COALESCE(AVG(amount), 0) AS avg_order_value,
            COUNT(CASE WHEN status = 'completed' THEN 1 END) AS completed_orders
     FROM orders {$where}",
    $params,
);
```

`COALESCE(SUM(amount), 0)` gibt `0` statt `NULL` zurück, wenn die Tabelle keine passenden
Zeilen hat. `SUM()` und `AVG()` geben bei leeren Mengen `NULL` zurück; `COALESCE` wandelt dies
in eine sichere `0` um.

`COUNT(CASE WHEN status = 'completed' THEN 1 END)` zählt nur Zeilen, bei denen `status =
'completed'` gilt, ohne Unterabfrage oder zweiten Durchlauf. `CASE WHEN` gibt für nicht passende Zeilen
`NULL` zurück; `COUNT` ignoriert `NULL`, sodass nur abgeschlossene Bestellungen gezählt werden.

Dies entspricht einem gefilterten `COUNT`, läuft aber in einem einzigen Scan, was es effizienter
als separate Abfragen für jeden Status macht.

---

## Tägliche Aufschlüsselung: `substr()` zur Datumskürzung

```php
$rows = $this->db->fetchAll(
    "SELECT substr(created_at, 1, 10) AS date,
            COUNT(*) AS order_count,
            SUM(amount) AS revenue
     FROM orders {$where}
     GROUP BY date
     ORDER BY date ASC",
    $params,
);
```

`substr(created_at, 1, 10)` extrahiert die ersten 10 Zeichen (`YYYY-MM-DD`) aus dem
ISO-Datetime-String, sodass `GROUP BY` alle Bestellungen desselben Kalendertags zusammenfasst. Dies ist eine
Alternative zu SQLites `strftime('%Y-%m-%d', created_at)` für Zeitstempel-Strings im ISO-8601-Format
mit festem Präfix.

`GROUP BY date` verwendet den Alias — SQLite unterstützt Spaltenaliase in `GROUP BY` (im Gegensatz zu
einigen anderen Datenbanken, bei denen der Ausdruck wiederholt werden muss).

---

## Statusverteilung: `GROUP BY status ORDER BY count DESC`

```php
$rows = $this->db->fetchAll(
    "SELECT status, COUNT(*) AS order_count, SUM(amount) AS revenue
     FROM orders {$where}
     GROUP BY status
     ORDER BY order_count DESC",
    $params,
);
```

`ORDER BY order_count DESC` stellt den häufigsten Status an den Anfang. Das Ergebnis hat maximal
so viele Zeilen, wie es unterschiedliche Statuswerte gibt (vier in diesem Schema).

---

## Top-Artikel: nach Umsatz sortiert mit `LIMIT`

```php
$rows = $this->db->fetchAll(
    "SELECT item_name, COUNT(*) AS order_count, SUM(amount) AS revenue
     FROM orders {$where}
     GROUP BY item_name
     ORDER BY revenue DESC
     LIMIT ?",
    $params,
);
```

In `ORDER BY revenue DESC LIMIT ?` wählt das parametrisierte `LIMIT` die Top-N-Artikel nach
Gesamtumsatz aus. Der `limit`-Query-Parameter wird serverseitig begrenzt:

```php
private const int MAX_LIMIT = 100;

$limit = min((int) $q['limit'], self::MAX_LIMIT);
```

`min(..., MAX_LIMIT)` verhindert, dass Clients mehr als 100 Artikel anfordern. Hinweis:
Validieren Sie den Wert zuerst mit `is_numeric($q['limit'])` (statt `is_int`), weil Query-String-Werte immer
Strings sind — `is_int` würde bei Query-String-Eingaben immer fehlschlagen.

---

## Dynamische `WHERE`-Klausel mit `dateFilter()`

Alle Aggregationsabfragen teilen sich einen `dateFilter()`-Helfer, der Bedingungen nur dann anfügt,
wenn eine Datumsgrenze angegeben ist:

```php
private function dateFilter(?string $from, ?string $to): array
{
    $conditions = [];
    $params     = [];
    if ($from !== null) {
        $conditions[] = 'created_at >= ?';
        $params[]     = $from;
    }
    if ($to !== null) {
        $conditions[] = 'created_at <= ?';
        $params[]     = $to;
    }
    $where = $conditions !== [] ? 'WHERE ' . implode(' AND ', $conditions) : '';
    return [$where, $params];
}
```

Wenn sowohl `from` als auch `to` `null` sind, ist `$where` `''` — die gesamte Tabelle wird gescannt.
Der Aufrufer bettet `{$where}` in den SQL-String ein, bevor die Abfrage ausgeführt wird. Die
tatsächlichen Werte sind trotzdem parametrisiert (`?`) — nur der Text der `WHERE`-Klausel einschließlich der Platzhalter wird interpoliert.

---

## Datumsvalidierung: Round-Trip mit `createFromFormat()`

Werden `from` und `to` als YYYY-MM-DD-Strings akzeptiert, muss geprüft werden, ob das Datum
sowohl wohlgeformt als auch semantisch gültig ist (z. B. wird `2026-02-30` abgelehnt):

```php
private function isValidDate(string $date): bool
{
    if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date)) {
        return false;
    }
    $d = \DateTimeImmutable::createFromFormat('Y-m-d', $date);
    return $d !== false && $d->format('Y-m-d') === $date;
}
```

Zweistufige Validierung:
1. `preg_match` — weist Strings, die nicht dem Format entsprechen, schnell und ohne den Overhead eines Datumsobjekts ab.
2. `createFromFormat` + Round-Trip über `format()` — erkennt semantisch ungültige Datumswerte wie
   `2026-02-30` (das die Regex besteht und das PHP stillschweigend in `2026-03-02` umwandeln würde).

Auch die Reihenfolge der Bereichsgrenzen wird validiert:
```php
if ($from !== null && $to !== null && $from > $to) {
    $errors[] = new ValidationError('from', 'from must be before or equal to to', 'invalid');
}
```

Der String-Vergleich funktioniert hier korrekt, weil beide Datumswerte im Format `YYYY-MM-DD` vorliegen — einem Format,
bei dem die lexikografische Reihenfolge der chronologischen entspricht.

---

## Verwendete `NENE2`-Bausteine

| Baustein | Zweck |
|---|---|
| `ValidationException` / `ValidationError` | Strukturiertes `422` mit `errors`-Array |
| `JsonResponseFactory::create()` | JSON-Antwort kodieren |
| `Router`-Konstanten | `PARAMETERS_ATTRIBUTE` für Pfadparameter |

---

## Verwandte Anleitungen

- [`event-analytics-api.md`](event-analytics-api.md) — JSON-Blob-Analytics mit `json_extract()`, `COUNT(DISTINCT)`-Gruppierung
- [`cqrs-pattern.md`](cqrs-pattern.md) — SQL-VIEW als Lesemodell für Bestellaggregation
- [`credit-ledger.md`](credit-ledger.md) — `COALESCE(SUM(amount * direction), 0)`-Saldoberechnung
- [`admin-report-aggregation.md`](admin-report-aggregation.md) — Admin-bezogene Aggregationsmuster
