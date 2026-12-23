# How-to: Paginierungsgrenze & Limit-Injection

**FT177 — limitlog**

Robuste Validierung von Integer-Parametern für Offset- und Cursor-basierte Paginierung —
verhindert DB-Dumps, Überläufe, Typverwechslung und ReDoS.

---

## Die Angriffsfläche

Jeder Paginierungsendpunkt exponiert mindestens zwei Integer-Parameter (`limit`, `page` / `after`).
Angreifer sondieren diese routinemäßig mit:

| Angriff | Beispiel | Risiko |
|--------|---------|------|
| Überdimensioniertes Limit | `limit=999999` | Vollständiger Tabellen-Dump |
| Null/Negativ | `limit=0`, `limit=-1` | Negatives LIMIT → DB-Fehler oder unbegrenzte Zeilen |
| Float-Injection | `limit=10.5`, `limit=1e2` | Stiller Cast: `(int)"10.5" === 10` |
| Mit Leerzeichen aufgefüllt / vorzeichenbehaftet | `limit=+10`, `limit= 10` | Stilles Trimmen: `(int)" 10" === 10` |
| Integer-Überlauf | `limit=99999999999999999999` | Wird stillschweigend zu `PHP_INT_MAX` |
| Nicht-numerisch | `limit=abc`, `limit=1;DROP TABLE` | Typfehler oder Injection |
| Hex / Oktal | `limit=0x10`, `limit=010` | `0x` → scheitert an ctype; `010` kommt durch! |
| Doppelter Parameter | `?limit=5&limit=1000` | Der letzte Wert verdeckt den validierten |
| ReDoS-Payload | `limit=111...1x` | Exponentielles Regex-Backtracking |

---

## Das `clampInt()`-Muster

```php
/**
 * @param array<string, mixed> $params
 */
private function clampInt(array $params, string $key, ?int $default, int $min, int $max): ?int
{
    if (!array_key_exists($key, $params)) {
        return $default;  // abwesend → Standard verwenden (nicht null = ungültig)
    }

    $raw = $params[$key];

    // ctype_digit: O(n), ReDoS-immun, lehnt '' / '-' / '.' / '+' / ' ' / 'e' ab
    // ctype_digit('') === false  →  leerer String bereits abgelehnt
    if (!is_string($raw) || !ctype_digit($raw)) {
        return null;  // Signal: Aufrufer muss 422 zurückgeben
    }

    // Stillen Überlauf in PHP verhindern: (int)"99999999999999999999" wird zu PHP_INT_MAX
    if (strlen($raw) > 18) {
        return null;
    }

    $value = (int) $raw;

    if ($value < $min || $value > $max) {
        return null;
    }

    return $value;
}
```

### Warum `ctype_digit`, nicht Regex

| Validator | ReDoS-sicher? | Lehnt `010` ab? | Lehnt `+10` ab? |
|-----------|------------|----------------|----------------|
| `/^\d+$/` | ✅ linear | ❌ | ✅ |
| `ctype_digit()` | ✅ O(n) | ❌ (`0`-Präfix kommt durch, der Wert wird aber weiterhin auf den Bereich geprüft) | ✅ |
| `is_numeric()` | ✅ | ❌ | ❌ |
| `filter_var(FILTER_VALIDATE_INT)` | ✅ | ✅ | ❌ (`+10` besteht!) |

**`ctype_digit()` verwenden** — es ist die strengste und schnellste Variante.

### Die `010`-Tücke

`ctype_digit('010')` → `true` (besteht Ziffernprüfung), `(int)'010'` → `10` (dezimal, nicht oktal).
Das ist sicher, weil PHP eine führende Null beim Cast von String zu Integer nicht als Oktalzahl interpretiert
(anders als `010` als PHP-Literal). In Tests bestätigen, wenn das Team unsicher ist.

---

## Cursor-basierte Paginierung

```php
// Eine zusätzliche Zeile abrufen, um has_more zu bestimmen — keine COUNT-Abfrage nötig
$rows = $this->db->fetchAll(
    'SELECT * FROM articles WHERE id < ? ORDER BY id DESC LIMIT ?',
    [$afterId, $limit + 1],
);

$hasMore = count($rows) > $limit;
if ($hasMore) {
    array_pop($rows);  // Sentinel verwerfen
}

$nextCursor = $hasMore && count($rows) > 0 ? end($rows)->id : null;
```

### Cursor-Sentinel für „erste Seite“

```php
private const int NO_CURSOR = PHP_INT_MAX;

// GET /articles/cursor (kein ?after-Parameter) → afterId auf PHP_INT_MAX voreingestellt
// WHERE id < PHP_INT_MAX  ==>  effektiv alle Zeilen
```

---

## Offset-Paginierung — Seite-Null-Schutz

`page=0` erzeugt `OFFSET = (0-1) * limit = -limit` — ein negativer OFFSET führt zu einem SQL-Fehler
in einigen Datenbanken (MySQL lehnt ihn ab) oder läuft in anderen stillschweigend über.

```php
$page  = $this->clampInt($params, 'page', 1, 1, PHP_INT_MAX);
// min=1 → page=0 gibt null zurück → 422
```

---

## Integer-Überlauf-Schutz

PHPs `(int)`-Cast eines 20-stelligen Strings wird stillschweigend auf `PHP_INT_MAX` begrenzt:

```php
(int)'99999999999999999999'  // === PHP_INT_MAX auf 64-Bit-PHP
```

Der `strlen($raw) > 18`-Schutz verhindert dies vor dem Cast. Jeder Wert mit bis zu 18 Stellen ist kleiner als
`PHP_INT_MAX` (19 Stellen), sodass der Cast immer sicher ist.

---

## Checkliste VULN-A bis VULN-L

| # | Test | Erwartung |
|---|------|-------------|
| VULN-A | `limit` über MAX (100) | 422 — explizite Ablehnung, kein stillschweigendes Kürzen |
| VULN-B | `limit=0`, `limit=-1` | 422 — `0` scheitert an min=1; `-` scheitert an ctype_digit |
| VULN-C | Float-String `10.5`, `1e2`, `1.0` | 422 — `.` und `e` scheitern an ctype_digit |
| VULN-D | Mit Leerzeichen aufgefüllt `%2010`, `10%20`, `%2B10` | 422 — Leerzeichen/`+` scheitern an ctype_digit |
| VULN-E | Überlauf `9999...` (20 Stellen) | 422 — Schutz durch strlen > 18 |
| VULN-F | Nicht-numerisch, hex `0x10`, SQL-Injection | 422 — ctype_digit lehnt alle ab |
| VULN-G | `page=0` (Offset-Paginierung) | 422 — Schutz durch min=1 |
| VULN-H | Cursor-Grenze: `after=0` ist gültig, ein Cursor mit Überlauf gibt 422 zurück | Gemischt |
| VULN-I | `author_id=0`, `-1`, `abc`, `1.5` | 422 |
| VULN-J | Sehr große Seitennummer (page=999999) | 200 leer — darf nicht abstürzen |
| VULN-K | Doppelter Parameter `?limit=5&limit=1000` | 200 (sicher) oder 422 — niemals > MAX |
| VULN-L | ReDoS-Payload `111...1x` (50 Stellen + x) | 422 in < 100ms |

---

## Test-Hinweis: VULN-J vs. VULN-A

Diese sehen widersprüchlich aus, dienen aber unterschiedlichen Zielen:

- **VULN-A**: `limit=999999` → **422** — unangemessen große Zeilenanzahl ablehnen
- **VULN-J**: `page=999999&limit=10` → **200 leer** — eine gültige Seite, die zufällig keine Daten hat

Der Server darf bei einer semantisch gültigen, aber praktisch leeren Seite nicht abstürzen oder Fehler zurückgeben.
`OFFSET = (999999-1) * 10 = 9999980` ist ein gültiger SQL-OFFSET; das Ergebnis ist einfach leer.
