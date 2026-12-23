# How-to: Habit-Tracker-API

> **FT-Referenz**: FT24 (`NENE2-FT/habitlog`) — Habit-Tracking-API mit Streak-Berechnung
> **ATK**: FT224 — Cracker-Mindset-Angriffstest (ATK-01 bis ATK-12)

Diese Anleitung demonstriert eine Habit-Tracking-REST-API mit Streak-Berechnung, Schutz vor doppelten Abschlüssen (409 Conflict) und Frequenz-Allowlisting. Der ATK-Abschnitt dokumentiert jede Angriffsfläche, die sich aus Angreifersicht finden lässt, und hält jeweils fest, ob sie abgesichert oder angreifbar ist.

---

## Endpunkte

| Methode   | Pfad                          | Beschreibung                                      |
|-----------|-------------------------------|---------------------------------------------------|
| `GET`     | `/habits`                     | Alle Habits auflisten (`?frequency=`)             |
| `POST`    | `/habits`                     | Habit erstellen                                   |
| `GET`     | `/habits/{id}`                | Einzelnes Habit abrufen                           |
| `DELETE`  | `/habits/{id}`                | Habit löschen (kaskadiert)                        |
| `POST`    | `/habits/{id}/completions`    | Abschluss erfassen (einer pro Datum)  |
| `GET`     | `/habits/{id}/completions`    | Abschlüsse für ein Habit auflisten                |
| `GET`     | `/habits/{id}/streak`         | Aktueller Streak (`?today=YYYY-MM-DD`)            |

---

## Habits erstellen

```php
// POST /habits
$body = [
    'name'        => 'Morning Run',     // erforderlich, nicht leerer String
    'description' => 'Run 5 km',        // optional
    'frequency'   => 'daily',           // 'daily' | 'weekly' | 'monthly'
];
```

`frequency` wird gegen eine explizite Allowlist validiert. Jeder andere Wert gibt 422 zurück.

```php
private function createHabit(ServerRequestInterface $req): mixed
{
    $body      = JsonRequestBodyParser::parse($req);
    $name      = isset($body['name']) ? trim((string) $body['name']) : '';
    $frequency = isset($body['frequency']) ? (string) $body['frequency'] : 'daily';

    $errors = [];
    if ($name === '') {
        $errors[] = new ValidationError('name', 'Name must not be empty.', 'required');
    }

    $validFrequencies = ['daily', 'weekly', 'monthly'];
    if (!in_array($frequency, $validFrequencies, true)) {
        $errors[] = new ValidationError('frequency', 'Frequency must be daily, weekly, or monthly.', 'invalid_value');
    }

    if ($errors !== []) {
        throw new ValidationException($errors);
    }
    // ...
}
```

---

## Abschlüsse mit Schutz vor Duplikaten erfassen

Abschlüsse werden über einen `UNIQUE`-Constraint auf `(habit_id, completed_on)` eindeutig identifiziert. Ein zweiter POST für dasselbe Datum gibt **409 Conflict** zurück, ohne die bestehende Zeile zu ändern.

```sql
-- schema.sql
UNIQUE(habit_id, completed_on)
```

```php
public function complete(int $habitId, string $completedOn, string $note): Completion
{
    try {
        $this->executor->execute(
            'INSERT INTO completions (habit_id, completed_on, note) VALUES (?, ?, ?)',
            [$habitId, $completedOn, $note],
        );
    } catch (DatabaseConnectionException $e) {
        $previous = $e->getPrevious();
        if ($previous !== null && str_contains($previous->getMessage(), 'UNIQUE constraint failed')) {
            throw new AlreadyCompletedException($habitId, $completedOn);
        }
        throw $e;
    }

    return new Completion($this->executor->lastInsertId(), $habitId, $completedOn, $note);
}
```

Der Controller bildet `AlreadyCompletedException` auf 409 ab, bevor der globale Fehler-Handler von NENE2 sie sieht, sodass die Antwort korrekt Problem Details verwendet.

---

## Streak-Berechnung

Der Streak wird ab `$today` rückwärts über aufeinanderfolgende tägliche Abschlüsse gezählt.

```php
public function currentStreak(int $habitId, string $today): int
{
    $rows = $this->executor->fetchAll(
        'SELECT completed_on FROM completions WHERE habit_id = ? ORDER BY completed_on DESC',
        [$habitId],
    );

    $streak   = 0;
    $expected = new \DateTimeImmutable($today);

    foreach ($rows as $row) {
        $date = new \DateTimeImmutable((string) $row['completed_on']);
        if ($date->format('Y-m-d') !== $expected->format('Y-m-d')) {
            break;
        }
        $streak++;
        $expected = $expected->modify('-1 day');
    }

    return $streak;
}
```

`?today=YYYY-MM-DD` überschreibt das Referenzdatum, sodass Tests deterministisch sind, ohne `date()` zu mocken.

---

## Datumsformat-Validierung

Das `completed_on`-Feld wird durch Regex validiert, nicht durch semantisches Parsen:

```php
if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $completedOn)) {
    throw new ValidationException([
        new ValidationError('completed_on', 'Date must be in YYYY-MM-DD format.', 'invalid_format'),
    ]);
}
```

Dies lehnt `"not-a-date"` korrekt ab, akzeptiert aber `"2026-02-30"`. Für strenge semantische Validierung einen `DateTimeImmutable`-Round-Trip hinzufügen:

```php
// Strengere Validierung (für Produktion empfohlen):
$dt = DateTimeImmutable::createFromFormat('Y-m-d', $completedOn);
if ($dt === false || $dt->format('Y-m-d') !== $completedOn) {
    throw new ValidationException([...]);
}
```

---

## Pfadparameter-Sicherheit

Der Pfadparameter `{id}` wird mit dem Fallback-Wert 0 nach `int` gecastet:

```php
$id = (int) ($req->getAttribute(Router::PARAMETERS_ATTRIBUTE, [])['id'] ?? 0);
```

Nicht numerische Strings werden zu `0`. Ein Habit mit `id = 0` gibt es nicht, sodass der Handler in eine `null`-Prüfung läuft und 404 zurückgibt. Damit ist `ctype_digit()` hier nicht nötig, aber beachten Sie, dass `(int) "9abc"` `9` ergibt — eine Route, die Nicht-Ziffern-Pfade ablehnen muss, sollte stattdessen `ctype_digit()` verwenden.

---

## Schema: Kaskaden-Delete

```sql
CREATE TABLE completions (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    habit_id     INTEGER NOT NULL REFERENCES habits(id) ON DELETE CASCADE,
    completed_on TEXT    NOT NULL,
    note         TEXT    NOT NULL DEFAULT '',
    UNIQUE(habit_id, completed_on)
);
```

`ON DELETE CASCADE` stellt sicher, dass Abschlüsse entfernt werden, wenn das übergeordnete Habit gelöscht wird. Fremdschlüssel-Durchsetzung mit `PRAGMA foreign_keys = ON` bei SQLite aktivieren (`PdoConnectionFactory` erledigt das automatisch).

---

## ATK-Bewertung — Cracker-Mindset-Angriffstest (FT224)

Jeder Befund unten dokumentiert einen Angriffsvektor, das beobachtete Ergebnis und das Urteil: **BLOCKED** (sicher), **EXPOSED** (echte Schwachstelle), **PARTIALLY EXPOSED** (einige Fälle nicht behandelt) oder **ACCEPTED BY DESIGN** (bewusster, dokumentierter Kompromiss).

### ATK-01 — Keine Authentifizierung an irgendeinem Endpunkt

**Angriff**: Habits erstellen, lesen oder löschen ohne Zugangsdaten.

```http
POST /habits
Content-Type: application/json

{"name": "Attacker habit", "frequency": "daily"}
```

**Beobachtet**: `201 Created` — Erfolg ohne Token, Session oder Schlüssel.

**Urteil**: **EXPOSED** (by design für FT24 Demo).
Habit-Tracker im Produktivbetrieb MÜSSEN Mutationen durch Authentifizierung schützen.
Die `MachineApiKeyMiddleware` von NENE2 oder JWT-Bearer-Middleware deckt dies ab.

---

### ATK-02 — Keine Eigentümerschaft: Beliebiges Habit lesen/löschen

**Angriff**: Ohne zu wissen, wessen Habit es ist, alle Habits enumerieren und löschen.

```http
GET /habits         → listet alle Habits im System
DELETE /habits/1    → löscht Habit #1 unabhängig vom Ersteller
```

**Beobachtet**: `200 OK` bei Liste, `200 OK` beim Löschen.

**Urteil**: **EXPOSED** (by design für FT24 Demo).
Eine `user_id`-Spalte, Eigentümerprüfung auf Schreibpfaden und 404 (nicht 403) bei unbefugtem Zugriff hinzufügen (IDOR-Prävention — siehe FT222 `notificationlog`).

---

### ATK-03 — SQL-Injection via parametrisierte Abfragen

**Angriff**: SQL durch `name`, `frequency` oder `completed_on` einschleusen.

```json
{"name": "x' OR '1'='1", "frequency": "daily"}
{"completed_on": "2026-01-01' OR '1'='1"}
```

**Beobachtet**: Name wörtlich gespeichert. Abschluss durch Datumsformat-Regex abgelehnt, bevor die DB-Schicht erreicht wird.

**Urteil**: **BLOCKED** — alle Abfragen verwenden parametrisierte PDO-Anweisungen. Die Frequenz-Allowlist blockiert Injection über dieses Feld auf Anwendungsebene.

---

### ATK-04 — Semantisch ungültiges Datum akzeptiert

**Angriff**: Strukturell korrektes, aber kalendarisch ungültiges Datum einreichen.

```json
{"completed_on": "2026-02-30"}
{"completed_on": "2026-04-31"}
{"completed_on": "0000-00-00"}
```

**Beobachtet**: `201 Created` — der Wert passiert die Regex `^\d{4}-\d{2}-\d{2}$`; PDO speichert den String wörtlich; `DateTimeImmutable` normalisiert es still (z. B. `2026-02-30` wird zu `2026-03-02`), was die Streak-Zählung verfälscht.

**Urteil**: **EXPOSED** — Round-Trip-Prüfung hinzufügen:
```php
$dt = DateTimeImmutable::createFromFormat('Y-m-d', $completedOn);
if ($dt === false || $dt->format('Y-m-d') !== $completedOn) {
    throw new ValidationException([...]);
}
```

---

### ATK-05 — Nicht numerische Pfad-IDs

**Angriff**: Nicht-Ziffern- oder negative Werte als `{id}` senden.

```http
GET  /habits/abc
GET  /habits/-1
GET  /habits/0
GET  /habits/1.5
```

**Beobachtet**: Alle geben `404 Not Found` zurück. `(int) "abc"` = `0`, `(int) "-1"` = `-1`, `(int) "1.5"` = `1`. Es existiert kein Habit mit der ID 0 oder -1, also gibt `findById()` `null` zurück; `/habits/1.5` gibt nur dann 404 zurück, wenn Habit 1 nicht existiert.

**Urteil**: **BLOCKED** in der Praxis (kein Habit mit ID ≤ 0 existiert). Allerdings ergibt `(int) "9abc"` den Wert `9` — existiert ein Habit mit der ID 9, wird es zurückgegeben. `ctype_digit()` für strikte Pfad-ID-Validierung verwenden, wenn der Unterschied wichtig ist.

---

### ATK-06 — Doppelter Abschluss am selben Datum

**Angriff**: Dasselbe `(habit_id, completed_on)` zweimal posten, um Streaks aufzublähen.

```http
POST /habits/1/completions {"completed_on": "2026-05-20"}
POST /habits/1/completions {"completed_on": "2026-05-20"}
```

**Beobachtet**: Zweite Anfrage gibt `409 Conflict` zurück — der UNIQUE-Constraint auf DB-Ebene greift, `AlreadyCompletedException` wird abgefangen, und eine Problem-Details-Antwort wird zurückgegeben.

**Urteil**: **BLOCKED** — der DB-Constraint ist der maßgebliche Guard; die Anwendungsschicht bildet den Verstoß auf eine wohlgeformte 409-Antwort ab.

---

### ATK-07 — XSS-Payload in name/note

**Angriff**: Ein Script-Tag in `name` oder `note` speichern.

```json
{"name": "<script>alert(document.cookie)</script>", "frequency": "daily"}
```

**Beobachtet**: `201 Created`. Der Payload wird wörtlich gespeichert und unverändert in JSON-Antworten zurückgegeben.

**Urteil**: **ACCEPTED BY DESIGN** — dies ist eine JSON-API; für das Escaping ist der rendernde Client verantwortlich. Der Server produziert kein HTML aus diesen Feldern. Diesen Vertrag klar in der API-Spezifikation dokumentieren.

---

### ATK-08 — Extrem langer Habit-Name

**Angriff**: Einen Namen mit zehntausenden Zeichen senden, um Speicher zu erschöpfen oder langsame Serialisierung zu verursachen.

```php
'name' => str_repeat('A', 50_000)
```

**Beobachtet**: `201 Created` — kein Längenlimit wird auf Anwendungsebene durchgesetzt. SQLite TEXT ist unbegrenzt; die Zeile wird eingefügt.

**Urteil**: **EXPOSED** — im Validierungsblock des Controllers eine Prüfung der Maximallänge (z. B. 200 Zeichen) hinzufügen und 422 zurückgeben:
```php
if (mb_strlen($name) > 200) {
    $errors[] = new ValidationError('name', 'Name must not exceed 200 characters.', 'max_length');
}
```

---

### ATK-09 — Habit-Name nur aus Leerzeichen

**Angriff**: Einen Namen senden, der nur aus Leerzeichen besteht.

```json
{"name": "   "}
```

**Beobachtet**: `422 Unprocessable Entity` — `trim()` reduziert den Wert auf `''`, was den `required`-Validierungsfehler auslöst.

**Urteil**: **BLOCKED** — `trim()` vor der Prüfung auf den leeren String deckt dies ab.

---

### ATK-10 — Streak-Manipulation via `?today=`-Query-Param

**Angriff**: Das Referenzdatum überschreiben, um einen historischen Streak zu beanspruchen.

```http
GET /habits/1/streak?today=2099-12-31
GET /habits/1/streak?today=not-a-date
```

**Beobachtet**: `today=2099-12-31` → Streak = 0 (keine Abschlüsse in der Zukunft). `today=not-a-date` → PHP `DateTimeImmutable` wirft bei dem fehlerhaften Wert intern eine Exception (die der Standard-Fehler-Handler in eine 500-Antwort umwandelt).

**Urteil**: **PARTIALLY EXPOSED** — `today` mit einer Regex- oder Round-Trip-Prüfung validieren, bevor es an `currentStreak()` übergeben wird:
```php
$today = QueryStringParser::string($req, 'today') ?? date('Y-m-d');
$dt    = DateTimeImmutable::createFromFormat('Y-m-d', $today);
if ($dt === false || $dt->format('Y-m-d') !== $today) {
    $today = date('Y-m-d'); // auf Server-Datum zurückfallen
}
```

---

### ATK-11 — Nicht existierendes Habit abschließen

**Angriff**: POST eines Abschlusses für eine Habit-ID, die nicht existiert.

```http
POST /habits/99999/completions
{"completed_on": "2026-05-20"}
```

**Beobachtet**: `404 Not Found` — `findById(99999)` gibt `null` zurück und der Controller gibt die Not-Found-Antwort zurück, bevor das INSERT versucht wird.

**Urteil**: **BLOCKED** — die Existenzprüfung erfolgt vor dem DB-Schreibvorgang.

---

### ATK-12 — Path-Traversal / Injection in Query-Parametern

**Angriff**: Path-Traversal- oder Shell-Injection-Strings via `frequency`-Filter einschleusen.

```http
GET /habits?frequency=../../../etc/passwd
GET /habits?frequency='; DROP TABLE habits; --
```

**Beobachtet**: Beide geben `200 OK` mit einem leeren `habits`-Array zurück. Der `frequency`-Wert wird nur in `array_filter` mit einem strengen `===`-Vergleich gegen gespeicherte Werte verwendet. Daraus wird keine DB-Abfrage erzeugt.

**Urteil**: **BLOCKED** — der Filter über den Query-Parameter wird von PHP im Arbeitsspeicher angewendet, nicht als rohe SQL-`WHERE`-Klausel. Es wird weder Datei-I/O noch eine Shell-Ausführung ausgelöst.

---

## ATK-Zusammenfassung

| # | Vektor | Urteil |
|---|--------|--------|
| ATK-01 | Keine Authentifizierung | EXPOSED (by design) |
| ATK-02 | Keine Eigentümerschaft / IDOR | EXPOSED (by design) |
| ATK-03 | SQL-Injection | BLOCKED |
| ATK-04 | Semantisch ungültiges Datum | EXPOSED |
| ATK-05 | Nicht numerische Pfad-ID | BLOCKED |
| ATK-06 | Doppelter Abschluss | BLOCKED |
| ATK-07 | XSS-Payload-Speicherung | ACCEPTED BY DESIGN |
| ATK-08 | Unbegrenzte Namenslänge | EXPOSED |
| ATK-09 | Nur-Leerzeichen-Name | BLOCKED |
| ATK-10 | `?today=`-Manipulation | PARTIALLY EXPOSED |
| ATK-11 | Abschluss eines nicht existierenden Habits | BLOCKED |
| ATK-12 | Path-Traversal / Injection in QS | BLOCKED |

**Echte Schwachstellen, die vor dem Produktivbetrieb behoben werden müssen**:
1. **ATK-01/02** — Authentifizierung und Eigentümerschaft hinzufügen
2. **ATK-04** — Semantische Datumsvalidierung hinzufügen (Round-Trip via `DateTimeImmutable`)
3. **ATK-08** — Prüfung der Maximallänge von `name`/`note` mit `mb_strlen()` hinzufügen
4. **ATK-10** — `?today=` vor der Weitergabe an die Geschäftslogik validieren

---

## Verwandte Anleitungen

- [`notification-inbox.md`](notification-inbox.md) — IDOR-Präventionsmuster (404 bei unbefugtem Lesen)
- [`expense-tracker.md`](expense-tracker.md) — strikte `is_int()`-Typprüfungen und ISO-Datum-Round-Trip-Validierung
- [`session-management.md`](session-management.md) — Authentifizierungsschicht, die auf dieses Muster aufgesetzt werden kann
