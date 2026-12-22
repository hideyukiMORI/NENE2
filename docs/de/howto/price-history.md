# How-to: Produkt-Preishistorie-API

> **FT-Referenz**: FT67 (`NENE2-FT/pricelog`) — Produkt-Preishistorie-API
> **ATK**: FT228 — Cracker-Mindset-Angriffstest (ATK-01 bis ATK-12)

Diese Anleitung demonstriert eine Preishistorie-API, bei der jedes Produkt eine Zeitleiste von Preisstufen
(Geltungszeiträume) führt. Der aktuelle Preis und der Preis zu einem beliebigen Zeitpunkt können
abgefragt werden. Der ATK-Abschnitt dokumentiert zwölf Angriffsvektoren mit Bestanden/Nicht-bestanden-Urteilen.

---

## Routen

| Methode | Pfad | Beschreibung |
|--------|------|-------------|
| `POST` | `/products` | Produkt erstellen |
| `GET`  | `/products` | Alle Produkte auflisten |
| `GET`  | `/products/{id}` | Einzelnes Produkt abrufen |
| `POST` | `/products/{id}/prices` | Neuen Preis setzen (neue Stufe öffnen) |
| `GET` | `/products/{id}/prices` | Vollständige Preishistorie auflisten |
| `GET` | `/products/{id}/prices/current` | Aktuell aktiver Preis |
| `GET` | `/products/{id}/prices/at` | Preis zu einem bestimmten Zeitpunkt (`?datetime=`) |

---

## Preisstufenmodell

Jeder Preis hat einen `effective_from`- und einen `effective_to`-Zeitstempel. Eine Stufe ist „aktiv“, wenn:

```
effective_from <= now  AND  (effective_to IS NULL  OR  effective_to > now)
```

`effective_to IS NULL` bedeutet, dass die Stufe noch kein Enddatum hat (offenes Intervall).

```sql
CREATE TABLE price_tiers (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id     INTEGER NOT NULL REFERENCES products(id),
    amount         INTEGER NOT NULL,       -- Cent (nicht-negativ)
    currency       TEXT    NOT NULL DEFAULT 'USD',
    effective_from TEXT    NOT NULL,
    effective_to   TEXT,                  -- NULL = offen (aktuell)
    created_at     TEXT    NOT NULL
);
```

---

## Preis setzen: alte Stufe schließen, neue öffnen

```php
public function setPrice(int $productId, int $amount, string $currency, string $effectiveFrom): PriceTier
{
    // Jede offene Stufe schließen, die vor dem neuen effective_from beginnt
    $this->db->execute(
        'UPDATE price_tiers
         SET effective_to = ?
         WHERE product_id = ? AND effective_to IS NULL AND effective_from <= ?',
        [$effectiveFrom, $productId, $effectiveFrom],
    );

    // Neue Stufe öffnen
    $id = $this->db->insert(
        'INSERT INTO price_tiers (product_id, amount, currency, effective_from, effective_to, created_at)
         VALUES (?, ?, ?, ?, NULL, ?)',
        [$productId, $amount, $currency, $effectiveFrom, $now],
    );
    // ...
}
```

Das UPDATE schließt jede offene Stufe, für die `effective_from <= newEffectiveFrom` gilt. Damit werden
drei Szenarien korrekt behandelt:
- **Neues effective_from in der Zukunft**: schließt die aktuelle Stufe zum zukünftigen Datum.
- **Neues effective_from in der Vergangenheit**: datiert das Ende der alten Stufe zurück, sofern diese an oder vor dem neuen Datum begonnen hat, und öffnet eine neue historische Stufe.
- **Doppeltes effective_from**: schließt die alte Stufe zum selben Zeitpunkt, zu dem sie begonnen hat (Dauer null), und öffnet dann die neue.

> **Hinweis zur Nebenläufigkeit**: UPDATE und INSERT sind nicht in eine Transaktion eingeschlossen. Zwei
> gleichzeitige `setPrice`-Aufrufe mit demselben `effective_from` können beide die UPDATE-Phase
> passieren und beide ein INSERT ausführen, sodass zwei offene Stufen (`effective_to IS NULL`) zurückbleiben. Die Abfragen verwenden
> `ORDER BY effective_from DESC LIMIT 1`; welche Stufe zurückgegeben wird, ist daher nicht deterministisch, und die Historie ist beschädigt.
> Schließen Sie beide Anweisungen in `transactional()` ein, damit das Ergebnis auch bei Nebenläufigkeit korrekt ist.

---

## Preis zu einem bestimmten Zeitpunkt abfragen

```php
public function priceAt(int $productId, string $datetime): ?PriceTier
{
    $row = $this->db->fetchOne(
        'SELECT * FROM price_tiers
         WHERE product_id = ? AND effective_from <= ?
           AND (effective_to IS NULL OR effective_to > ?)
         ORDER BY effective_from DESC
         LIMIT 1',
        [$productId, $datetime, $datetime],
    );

    return $row !== null ? $this->hydrateTier($row) : null;
}
```

Der Vergleich ist ein lexikografischer Zeichenkettenvergleich auf ISO-8601-Zeitangaben, die als TEXT gespeichert sind.
Er funktioniert **nur dann korrekt, wenn alle Zeitangaben dasselbe Format und dieselbe Zeitzone verwenden** (z.B.
durchgehend UTC `2026-05-27 09:00:00`). Gemischte Formate oder Zeitzonen-Offsets führen zu falschen Ergebnissen.

**Beispiel**: Ist `effective_from` als `"2026-05-27T09:00:00+09:00"` (JST) gespeichert und lautet die Anfrage
`?datetime=2026-05-27T00:30:00Z` (UTC, 30 Minuten später), ordnet der Zeichenkettenvergleich sie
vor dem Beginn der Stufe ein und kann die falsche Stufe zurückgeben. Normalisieren Sie alle Zeitangaben beim Schreiben auf UTC.

---

## Betrag in Cent (Integer)

Geldwerte werden als Integer (Cent) gespeichert, um Rundungsfehler durch Gleitkommazahlen zu vermeiden:

```php
// POST /products/{id}/prices
$amount = isset($body['amount']) && is_int($body['amount']) ? $body['amount'] : null;

if ($amount === null || $amount < 0) {
    $errors[] = ['field' => 'amount', 'code' => 'required', 'message' => 'amount must be a non-negative integer (cents).'];
}
```

- `is_int()` lehnt JSON-Floats (`9.99` → PHP-Float) und Zeichenketten ab.
- `$amount < 0` lehnt negative Preise ab.
- `$amount === 0` ist **erlaubt** (kostenlose Produkte / Werbeaktionen).

---

## ATK-Bewertung — Cracker-Mindset-Angriffe (FT228)

### ATK-01 — Keine Authentifizierung

**Angriff**: Ohne Zugangsdaten einen Preis für ein beliebiges Produkt setzen.

```http
POST /products/1/prices
{"amount": 1, "currency": "USD", "effective_from": "2026-01-01T00:00:00Z"}
```

**Beobachtet**: `201 Created` — kein Token erforderlich.

**Urteil**: **EXPOSED** (in der FT67-Demo so vorgesehen).
Schützen Sie Preisänderungen in Produktion durch eine Admin-Rolle oder einen API-Schlüssel.

---

### ATK-02 — Preismanipulation durch Rückdatierung

**Angriff**: `effective_from` auf ein vergangenes Datum setzen, um die Preishistorie zu verändern.

```json
{"amount": 0, "currency": "USD", "effective_from": "2020-01-01T00:00:00Z"}
```

**Beobachtet**: `201 Created`. Das UPDATE schließt zum `2020-01-01` jede offene Stufe, die an oder vor diesem Datum begonnen hat,
und eine neue Stufe mit Preis null, die ab 2020 gilt, wird eingefügt. Historische Abfragen
(`priceAt`) geben für vergangene Daten nun den rückdatierten Preis zurück.

**Urteil**: **EXPOSED** — ohne Authentifizierung gibt es keinen Eigentümer, der eine Rückdatierung autorisieren könnte.
Mit Authentifizierung sollten Sie `effective_from >= now()` verlangen, sofern der Aufrufer kein Admin ist.

---

### ATK-03 — SQL-Injection über `?datetime=`

**Angriff**: SQL über den Query-Parameter `datetime` einschleusen.

```http
GET /products/1/prices/at?datetime=2026-01-01' OR '1'='1
```

**Beobachtet**: `404 Not Found` — die eingeschleuste Zeichenkette wird als parametrisierter Wert verwendet;
die wörtliche Zeichenkette wird also nur mit `effective_from` verglichen und nie als SQL ausgeführt.

**Urteil**: **BLOCKED** — parametrisierte PDO-Anweisungen verhindern SQL-Injection.

---

### ATK-04 — Preis mit Betrag null

**Angriff**: Einen Produktpreis auf null (kostenlos) setzen.

```json
{"amount": 0, "currency": "USD", "effective_from": "2026-05-27T00:00:00Z"}
```

**Beobachtet**: `201 Created`.

**Urteil**: **ACCEPTED BY DESIGN** — `amount === 0` ist bewusst zulässig
(Testtarife, Werbeaktionen). Dokumentieren Sie, dass `amount` in Cent angegeben wird und 0 kostenlos bedeutet.
Ist ein Nullpreis in Ihrer Domäne nicht gültig, ändern Sie `$amount < 0` in `$amount <= 0`.

---

### ATK-05 — Negativer Betrag

**Angriff**: Einen negativen Preis setzen (zum Beispiel als Erstattungsangriff).

```json
{"amount": -100, "currency": "USD", "effective_from": "2026-05-27T00:00:00Z"}
```

**Beobachtet**: `422 Unprocessable Entity` — die Prüfung `$amount < 0` trifft zu.

**Urteil**: **BLOCKED** — negative Beträge werden auf der Anwendungsschicht abgelehnt.

---

### ATK-06 — Einschleusen von Währungscodes (keine Allowlist)

**Angriff**: Einen Preis mit einer beliebigen oder bösartigen Währungszeichenkette setzen.

```json
{"amount": 100, "currency": "NOTCURRENCY", "effective_from": "2026-05-27T00:00:00Z"}
{"amount": 100, "currency": "<script>alert(1)</script>", "effective_from": "..."}
{"amount": 100, "currency": "'; DROP TABLE price_tiers; --", "effective_from": "..."}
```

**Beobachtet**: Alle geben `201 Created` zurück. Die Währungszeichenkette wird unverändert gespeichert.
Die SQL-Injection-Zeichenkette ist unschädlich (parametrisiert), aber `"NOTCURRENCY"` und der XSS-Payload
werden gespeichert.

**Urteil**: **EXPOSED** — validieren Sie `currency` gegen eine ISO-4217-Allowlist:
```php
$validCurrencies = ['USD', 'EUR', 'GBP', 'JPY', 'CAD', 'AUD'];
if (!in_array($currency, $validCurrencies, true)) {
    $errors[] = ['field' => 'currency', 'code' => 'invalid_value', 'message' => 'Unsupported currency code.'];
}
```

---

### ATK-07 — Extrem großer Betrag

**Angriff**: Einen Betrag senden, der größer ist, als PHP/SQLite verarbeiten kann.

```json
{"amount": 9999999999999999999, "currency": "USD", "effective_from": "..."}
```

**Beobachtet**: PHP parst große JSON-Integer als Floats, wenn sie `PHP_INT_MAX` überschreiten
(2^63 - 1 auf 64-Bit). `is_int($body['amount'])` gibt für einen Float false zurück → 422.

**Urteil**: **BLOCKED** — `is_int()` lehnt JSON-Integer, die zu einem PHP-Float überlaufen,
korrekt ab. Werte bis `PHP_INT_MAX` werden korrekt als SQLite-Integer gespeichert.

---

### ATK-08 — Ungültige Zeitangabe in `?datetime=`

**Angriff**: Eine Zeichenkette, die kein Datum ist, an den `priceAt`-Endpunkt übergeben.

```http
GET /products/1/prices/at?datetime=not-a-date
GET /products/1/prices/at?datetime=2026-02-30T00:00:00Z
```

**Beobachtet**: Beide geben `404 Not Found` zurück — die Zeichenketten werden lexikografisch
mit den gespeicherten `effective_from`-Werten verglichen und ergeben keinen Treffer. Es wird keine Exception geworfen.

**Urteil**: **PARTIALLY EXPOSED** — der Endpunkt akzeptiert ungültige Daten stillschweigend und
gibt 404 zurück, was Aufrufer verwirren kann, die einen 422 erwarten. Ergänzen Sie eine Formatvalidierung:
```php
$dt = DateTimeImmutable::createFromFormat(DateTimeInterface::ATOM, $datetime);
if ($dt === false) {
    return $this->problems->create($request, 'validation-failed', 'Validation Failed', 422, null, [
        'errors' => [['field' => 'datetime', 'code' => 'invalid_format', 'message' => 'datetime must be ISO 8601.']],
    ]);
}
```

---

### ATK-09 — Zukünftiges effective_from (geplanter Preis)

**Angriff**: `effective_from` auf ein zukünftiges Datum setzen, um eine Preisänderung zu planen.

```json
{"amount": 999, "currency": "USD", "effective_from": "2099-12-31T00:00:00Z"}
```

**Beobachtet**: `201 Created`. `currentPrice()` gibt weiterhin den bisherigen Preis zurück (für die
zukünftige Stufe gilt `effective_from > now`), aber `priceAt("2099-12-31T01:00:00Z")` gibt
die neue Stufe zurück.

**Urteil**: **ACCEPTED BY DESIGN** — geplante Preise sind ein legitimer Anwendungsfall.
Dokumentieren Sie ihn in der API-Spezifikation. Soll die Planung Admins vorbehalten sein, verlangen Sie
Authentifizierung und prüfen Sie bei Aufrufern ohne Admin-Rechte `effective_from <= now + 30 days`.

---

### ATK-10 — Gleichzeitiges Setzen von Preisen (Race Condition)

**Angriff**: Zwei gleichzeitige `POST /products/1/prices` mit demselben `effective_from` senden.

**Beobachtet**: Ohne eine Transaktion um UPDATE + INSERT können beide Anfragen
die UPDATE-Phase passieren und beide ein INSERT ausführen, wodurch zwei offene Stufen (`effective_to IS NULL`) entstehen.
Die Abfragen verwenden `ORDER BY effective_from DESC LIMIT 1`, die Ergebnisse sind daher nicht deterministisch.

**Urteil**: **EXPOSED** — schließen Sie `setPrice` in `transactional()` ein:
```php
return $this->txManager->transactional(function ($tx) use (...) {
    // UPDATE, dann INSERT innerhalb der Transaktion
});
```

---

### ATK-11 — Nicht vorhandene product_id

**Angriff**: Einen Preis für ein Produkt setzen, das nicht existiert.

```http
POST /products/99999/prices
{"amount": 100, "currency": "USD", "effective_from": "2026-05-27T00:00:00Z"}
```

**Beobachtet**: `404 Not Found` — `findProduct(99999)` gibt `null` zurück, und der Controller
liefert eine Not-Found-Antwort im Problem-Details-Format, bevor `setPrice` aufgerufen wird.

**Urteil**: **BLOCKED** — Existenzprüfung vor der Änderung.

---

### ATK-12 — Nicht-numerische Pfad-IDs

**Angriff**: Zeichenketten, die nicht nur aus Ziffern bestehen, als `{id}` übergeben.

```http
GET /products/abc
GET /products/-1
POST /products/0/prices
```

**Beobachtet**: Alle geben `404 Not Found` zurück. `(int) "abc"` = `0`; `findProduct(0)` gibt
`null` zurück (kein Produkt mit ID 0); der Controller antwortet mit 404.

**Urteil**: **BLOCKED** in der Praxis. Hinweis: `(int) "9abc"` = `9` — ein Produkt mit
der ID 9 würde gefunden. Verwenden Sie bei Bedarf `ctype_digit()` für eine strikte Pfadvalidierung.

---

## ATK-Zusammenfassung

| # | Angriffsvektor | Urteil |
|---|----------------|--------|
| ATK-01 | Keine Authentifizierung | EXPOSED (so vorgesehen) |
| ATK-02 | Preismanipulation durch Rückdatierung | EXPOSED |
| ATK-03 | SQL-Injection über `?datetime=` | BLOCKED |
| ATK-04 | Preis mit Betrag null | ACCEPTED BY DESIGN |
| ATK-05 | Negativer Betrag | BLOCKED |
| ATK-06 | Einschleusen von Währungscodes (keine Allowlist) | EXPOSED |
| ATK-07 | Extrem großer Betrag | BLOCKED |
| ATK-08 | Ungültiges Format der Zeitangabe | PARTIALLY EXPOSED |
| ATK-09 | Zukünftiges `effective_from` (geplanter Preis) | ACCEPTED BY DESIGN |
| ATK-10 | Race Condition bei gleichzeitigem setPrice | EXPOSED |
| ATK-11 | Nicht vorhandenes Produkt | BLOCKED |
| ATK-12 | Nicht-numerische Pfad-IDs | BLOCKED |

**Tatsächliche Schwachstellen, die vor dem Produktionseinsatz zu beheben sind**:
1. **ATK-01** — Authentifizierung/Autorisierung hinzufügen
2. **ATK-02** — Rückdatierung auf Admin-Aufrufer beschränken (oder ganz verbieten)
3. **ATK-06** — `currency` gegen eine ISO-4217-Allowlist validieren
4. **ATK-08** — Format von `?datetime=` vor der DB-Abfrage validieren
5. **ATK-10** — UPDATE+INSERT in `setPrice` in eine Transaktion einschließen

---

## Verwandte Anleitungen

- [`expense-tracker.md`](expense-tracker.md) — `is_int()`-Betragsvalidierung und ISO-8601-Datums-Roundtrip
- [`habit-tracker.md`](habit-tracker.md) — Muster ATK-01 bis ATK-12 (vorheriger ATK-Zyklus)
- [`prevent-double-booking.md`](prevent-double-booking.md) — transaktionales Lesen-Prüfen-Schreiben
- [`iso-datetime-validation.md`](iso-datetime-validation.md) — strikte ISO-8601-Validierung
