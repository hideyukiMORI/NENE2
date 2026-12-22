# How-to: SQL-Injection-Abwehr

> **FT-Referenz**: FT264 (`NENE2-FT/injectionlog`) — SQL-Injection-Abwehr: parametrisierte Abfragen,
> LIKE-Injection, ORDER BY-Allowlist
> **ATK**: FT264 — Cracker-Mindset-Angriffstest (ATK-01 bis ATK-12)

Diese Anleitung demonstriert die drei wichtigsten SQL-Injection-Vektoren in einer PHP-API — Wert-Injection,
LIKE-Wildcard-Injection und ORDER BY-Spalten-Injection — sowie die korrekte Abwehr für jeden.
Sie enthält außerdem eine vollständige Cracker-Mindset-Angriffsbewertung.

---

## Routen

| Methode   | Pfad            | Beschreibung                               |
|-----------|-----------------|--------------------------------------------|
| `GET`     | `/products`     | Produkte auflisten/suchen (filterbar, sortierbar) |
| `POST`    | `/products`     | Produkt erstellen                          |
| `GET`     | `/products/{id}`| Einzelnes Produkt abrufen                  |
| `DELETE`  | `/products/{id}`| Produkt löschen                            |

---

## Schema

```sql
CREATE TABLE IF NOT EXISTS products (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT    NOT NULL,
    category    TEXT    NOT NULL,
    price       REAL    NOT NULL DEFAULT 0.0,
    description TEXT    NOT NULL DEFAULT ''
);
```

---

## Die drei SQL-Injection-Angriffsflächen

### 1. Wert-Injection: parametrisierte Abfragen

```php
// ❌ String-Interpolation — injizierbar
$rows = $db->fetchAll("SELECT * FROM products WHERE id = {$id}");

// ✅ Parametrisiert — der Treiber escaped alle Werte
$rows = $db->fetchAll('SELECT * FROM products WHERE id = ?', [$id]);
```

Der `?`-Platzhalter von PDO bindet den Wert als typisierten Parameter. Der Wert wird nie in den
SQL-String interpoliert. Sendet ein Angreifer `id = "1; DROP TABLE products; --"`, wird
seine gesamte Eingabe als wörtliche Zeichenkette gebunden — das SQL wird nicht geändert.

### 2. LIKE-Wildcard-Injection: parametrisierte Wildcards

```php
// ❌ Interpoliertes LIKE — injizierbar, und Wildcards werden nicht escapiert
$rows = $db->fetchAll("SELECT * FROM products WHERE name LIKE '%{$q}%'");

// ✅ Parametrisierte Wildcard — der ?-Wert wird nach der ||-Konkatenation gebunden
$rows = $db->fetchAll(
    "SELECT * FROM products WHERE name LIKE '%' || ? || '%' OR description LIKE '%' || ? || '%'",
    [$q, $q],
);
```

`'%' || ? || '%'` ist Standard-SQL-Zeichenketten-Konkatenation (SQLite, PostgreSQL). Der `?`-Wert
wird als Parameter gebunden — die `%`-Wildcards sind Literale im SQL-String, nicht aus Benutzereingaben.

**LIKE-Metazeichen-Escape**: `%` und `_` in der Benutzereingabe `$q` werden in dieser Implementierung
NICHT escaped. Eine Suche nach `%` würde alles treffen. Für den Produktiveinsatz LIKE-Metazeichen escapen:

```php
$escaped = str_replace(['\\', '%', '_'], ['\\\\', '\\%', '\\_'], $q);
$rows = $db->fetchAll("... WHERE name LIKE '%' || ? || '%' ESCAPE '\\'", [$escaped]);
```

### 3. ORDER BY-Injection: Spalten-Allowlist

```php
private const array ALLOWED_SORT_FIELDS = ['id', 'name', 'category', 'price'];

public function search(string $query = '', string $sortField = 'id', string $sortDir = 'asc'): array
{
    if (!in_array($sortField, self::ALLOWED_SORT_FIELDS, true)) {
        throw new InvalidSortFieldException("Invalid sort field: {$sortField}");
    }

    $sortDir    = strtolower($sortDir) === 'desc' ? 'DESC' : 'ASC';
    $sortClause = $sortField . ' ' . $sortDir;   // sicher: allowlisted Spalte + whitelisted Richtung

    $rows = $db->fetchAll(
        "SELECT * FROM products ORDER BY {$sortClause}",
    );
}
```

`ORDER BY` kann keine parametrisierten Platzhalter verwenden — der Spaltenname muss interpoliert werden.
Die korrekte Abwehr ist eine explizite Allowlist: nur Werte in `ALLOWED_SORT_FIELDS` dürfen im SQL-String
erscheinen. Jeder andere Wert löst eine Exception aus (400 im Controller).

`sortDir` wird genau auf `'ASC'` oder `'DESC'` abgebildet — Benutzereingaben werden nie direkt interpoliert.

---

## ATK — Cracker-Mindset-Angriffstest (FT264)

### ATK-01 — Klassische SELECT-Injection via GET-Parameter

**Angriff**: SQL über die Suchabfrage `?q=' OR '1'='1` einschleusen.

```
GET /products?q=' OR '1'='1
```

**Beobachtet**: `$q` wird als `?`-Parameter in `LIKE '%' || ? || '%'` gebunden. Die gesamte Zeichenkette
`' OR '1'='1` wird als wörtlicher Textwert behandelt, nach dem gesucht wird. Es werden keine
zusätzlichen Zeilen zurückgegeben.

**Urteil**: **BLOCKED** — parametrisiertes LIKE verhindert Wert-Injection.

---

### ATK-02 — DROP TABLE-Injection via Suche

**Angriff**: Eine destruktive Anweisung einschleusen.

```
GET /products?q='; DROP TABLE products; --
```

**Beobachtet**: Der Payload wird als LIKE-Parameterwert gebunden. `'; DROP TABLE products; --` wird
als wörtlicher Text gesucht. Die Tabelle wird nicht gelöscht.

**Urteil**: **BLOCKED** — parametrisierte Abfragen können keine eingeschleusten Anweisungen ausführen.

---

### ATK-03 — ORDER BY-Spalten-Injection: beliebige Spalte

**Angriff**: Eine nicht erkannte Sortierspalte einschleusen.

```
GET /products?sort=password
```

**Beobachtet**: `in_array('password', self::ALLOWED_SORT_FIELDS, true)` gibt `false` zurück.
`InvalidSortFieldException` wird geworfen. Der Controller fängt sie und gibt 400 zurück.

**Urteil**: **BLOCKED** — Spalten-Allowlist lehnt unbekannte Spaltennamen ab.

---

### ATK-04 — ORDER BY-Injection: Unterabfrage-Injection

**Angriff**: Eine Unterabfrage als Sortierspalte einschleusen.

```
GET /products?sort=(SELECT%20name%20FROM%20users%20LIMIT%201)
```

**Beobachtet**: Der dekodierte Wert `(SELECT name FROM users LIMIT 1)` ist nicht in `ALLOWED_SORT_FIELDS`.
`InvalidSortFieldException` wird geworfen, und es wird 400 zurückgegeben.

**Urteil**: **BLOCKED** — Allowlist lehnt jeden Wert ab, der nicht in der bekannten Spaltenliste steht, einschließlich Unterabfragen.

---

### ATK-05 — ORDER BY-Injection: Richtungsmanipulation

**Angriff**: SQL über den Sortierrichtungsparameter einschleusen.

```
GET /products?order=DESC;%20DROP%20TABLE%20products;--
```

**Beobachtet**: `strtolower($sortDir) === 'desc'` ist `false` für den eingeschleusten Wert. Die Richtung
fällt auf `'ASC'` zurück. Das eingeschleuste SQL wird nie interpoliert. Die Antwort ist 200 mit Produkten in
aufsteigender Reihenfolge.

**Urteil**: **BLOCKED** — Richtung wird genau auf `'ASC'` oder `'DESC'` abgebildet, nie interpoliert.

---

### ATK-06 — UNION-Injection via Suchabfrage

**Angriff**: Ein `UNION SELECT` einschleusen, um Daten zu exfiltrieren.

```
GET /products?q=' UNION SELECT id,name,email,password,'' FROM users --
```

**Beobachtet**: Die vollständige Injection-Zeichenkette wird als LIKE-Parameterwert gebunden. Das
`UNION SELECT` wird als wörtlicher Text in den Spalten `name` und `description` gesucht. Es werden
keine Benutzerdaten zurückgegeben.

**Urteil**: **BLOCKED** — parametrisierte Abfrage verhindert UNION-Injection.

---

### ATK-07 — ID-Injection via Pfadparameter

**Angriff**: SQL über den Pfadparameter einschleusen.

```
GET /products/1;%20DROP%20TABLE%20products;
```

**Beobachtet**: Der Pfadparameter `{id}` wird durch `(int) $params['id']` auf int gecastet. Das SQL
wird zu `WHERE id = 1` — das Injection-Suffix wird durch den Cast abgeschnitten. Die Tabelle wird
nicht gelöscht.

**Urteil**: **BLOCKED** — `(int)`-Cast schneidet beim ersten Nicht-Ziffer-Zeichen ab.

---

### ATK-08 — Boolean-basierte blinde Injection via Suche

**Angriff**: Daten über boolesche Bedingungen abgreifen.

```
GET /products?q=' AND '1'='1
GET /products?q=' AND '1'='2
```

**Beobachtet**: Beide Zeichenketten werden als LIKE-Parameter gebunden. Beide geben nur Produkte zurück,
deren Name oder Beschreibung den jeweiligen wörtlichen Text enthält (`' AND '1'='1` bei der ersten Abfrage). Keine der Abfragen ändert
die SQL-WHERE-Logik. Beide geben dasselbe (leere) Ergebnisset zurück.

**Urteil**: **BLOCKED** — parametrisierte Bindung verhindert boolesche Injection.

---

### ATK-09 — Second-Order-Injection: gespeicherter Payload wird später abgerufen

**Angriff**: Produkt mit SQL im Namen erstellen, dann alle Produkte abrufen.

```json
POST /products {"name": "'; DROP TABLE products; --", "category": "test", "price": 1}
GET /products
```

**Beobachtet**: Das `INSERT` verwendet parametrisiertes `?` — der Injection-Payload wird als Literaltext
gespeichert. Die `SELECT *`- und `LIKE`-Abfragen sind ebenfalls parametrisiert. Der Payload
wird als Zeichenkettenwert zurückgegeben, nie als SQL ausgeführt.

**Urteil**: **BLOCKED** — alle Lese- und Schreibpfade verwenden parametrisierte Abfragen.

---

### ATK-10 — LIKE-Metazeichen-Flut: `%`-Suche

**Angriff**: `?q=%` senden, um alle Produkte zu treffen und den für leere Suchen vorgesehenen Standard zu umgehen.

```
GET /products?q=%25   (URL-dekodiert: %)
```

**Beobachtet**: `$q = '%'` wird als LIKE-Parameter gebunden. `LIKE '%' || '%' || '%'` = `LIKE '%%%'`
trifft jede Zeile. Alle Produkte werden zurückgegeben.

**Urteil**: **EXPOSED** — `%` und `_` in Benutzereingaben werden nicht escaped. Eine Suche nach `%`
trifft alles; eine Suche nach `_` trifft jeden nicht leeren Wert. LIKE-Metazeichen escapen oder
das Verhalten als beabsichtigt dokumentieren.

---

### ATK-11 — Null-Byte-Injection

**Angriff**: Ein Null-Byte in die Suchabfrage einbetten.

```
GET /products?q=widget%00extra
```

**Beobachtet**: Die `?`-Bindung von PDO übergibt die rohe Zeichenkette einschließlich des Null-Bytes an
SQLites parametrisierte Abfrage. SQLite behandelt das Null-Byte als Teil der Zeichenkette. `LIKE '%widget\0extra%'`
trifft keine normalen Produktnamen. Es findet keine Injection statt.

**Urteil**: **BLOCKED** — parametrisierte Abfragen behandeln Null-Bytes als wörtlichen Zeichenketteninhalt.

---

### ATK-12 — Gestapelte Abfragen (Multi-Statement-Injection)

**Angriff**: Eine zweite Anweisung nach einem Semikolon einschleusen.

```
GET /products?q=test'; INSERT INTO products VALUES (99,'hacked','x',0,''); --
```

**Beobachtet**: Mit nativen Prepared Statements (NENE2 setzt `PDO::ATTR_EMULATE_PREPARES` auf `false`) führt PDO nur eine Anweisung pro `prepare()`-Aufruf aus — gestapelte Abfragen
werden nicht unterstützt. Selbst wenn PDO mehrere Anweisungen erlaubte, würde der Wert als
Parameter gebunden (nicht interpoliert). Das eingeschleuste INSERT wird als wörtlicher LIKE-Suchtext behandelt.

**Urteil**: **BLOCKED** — parametrisierte Bindung + PDO-Single-Statement-Modus verhindern gestapelte Abfragen.

---

## ATK-Zusammenfassung

| # | Angriffsvektor | Urteil |
|---|---|---|
| ATK-01 | Klassische SELECT-Injection via `?q=` | BLOCKED |
| ATK-02 | DROP TABLE via Suche | BLOCKED |
| ATK-03 | Unbekannte Spalte in ORDER BY | BLOCKED |
| ATK-04 | Unterabfrage-Injection in ORDER BY | BLOCKED |
| ATK-05 | Sortierrichtungs-Injection | BLOCKED |
| ATK-06 | UNION SELECT via Suche | BLOCKED |
| ATK-07 | ID-Injection via Pfadparameter | BLOCKED |
| ATK-08 | Boolean-basierte blinde Injection | BLOCKED |
| ATK-09 | Second-Order-Injection | BLOCKED |
| ATK-10 | LIKE-Metazeichen-Flut (`%`) | EXPOSED |
| ATK-11 | Null-Byte-Injection | BLOCKED |
| ATK-12 | Gestapelte Abfragen | BLOCKED |

**Echte Schwachstellen, die vor dem Produktiveinsatz zu beheben sind**:
1. **ATK-10** — LIKE-Metazeichen (`%`, `_`, `\`) vor der Bindung escapen, um eine Wildcard-Flut zu verhindern.

---

## Abwehr-Zusammenfassung

| Angriffsfläche | Verwundbares Muster | Sicheres Muster |
|---|---|---|
| Wert in WHERE | `WHERE id = {$id}` | `WHERE id = ?` mit `[$id]` |
| LIKE-Suche | `WHERE name LIKE '%{$q}%'` | `WHERE name LIKE '%' \|\| ? \|\| '%'` |
| ORDER BY-Spalte | `ORDER BY {$sortField}` | `in_array($sortField, ALLOWED, true)` + interpolieren |
| ORDER BY-Richtung | `ORDER BY col {$dir}` | `$dir === 'desc' ? 'DESC' : 'ASC'` |
| Pfadparameter-ID | `WHERE id = {$id}` | `(int) $id` + parametrisiert |

---

## Verwandte Anleitungen

- [`mass-assignment-defence.md`](mass-assignment-defence.md) — Explizites DTO-Allowlisting als umfassenderes Abwehrmuster
- [`sqlite-fts5-search.md`](sqlite-fts5-search.md) — FTS5 als Alternative zu LIKE für Volltextsuche
- [`jwt-authentication.md`](jwt-authentication.md) — VULN-Bewertung einschließlich SQL-Injection (V-08)
