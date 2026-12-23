# How-to: Reservierungs- und Verfügbarkeits-API

> **FT-Referenz**: FT336 (`NENE2-FT/reservelog`) — Ressourcenreservierungssystem mit Überlappungserkennung für halboffene Intervalle, statusbewusster Verfügbarkeitsabfrage, Semantik für Stornieren und erneutes Buchen sowie ATK-Bewertung (Cracker-Mindset-Angriffstest), 17 Tests / 24 Assertions PASS.

Diese Anleitung zeigt, wie eine zustandslose Reservierungs-API gebaut wird, bei der Buchungen einen Lebenszyklus haben (`active` → `cancelled`) und die Verfügbarkeitsansicht nach Datumsbereich und Status filtert.

## Schema

```sql
CREATE TABLE resources (
    id   INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT    NOT NULL UNIQUE
);

CREATE TABLE reservations (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    resource_id INTEGER NOT NULL REFERENCES resources(id),
    booker      TEXT    NOT NULL,  -- opaker Identifier (Name, E-Mail, user_id-String)
    starts_at   TEXT    NOT NULL,
    ends_at     TEXT    NOT NULL,
    status      TEXT    NOT NULL DEFAULT 'active',  -- 'active' | 'cancelled'
    created_at  TEXT    NOT NULL
);
```

`status` verfolgt, ob eine Reservierung aktiv oder storniert ist. Nur `active`-Reservierungen blockieren künftige Buchungen.

## Endpunkte

| Methode | Pfad | Beschreibung |
|---|---|---|
| `POST` | `/resources` | Ressource erstellen |
| `POST` | `/reservations` | Slot buchen |
| `GET` | `/reservations/{id}` | Reservierungsdetails abrufen |
| `DELETE` | `/reservations/{id}` | Reservierung stornieren |
| `GET` | `/resources/{id}/availability` | Aktive Reservierungen im Bereich auflisten |

## Ressource erstellen

```php
POST /resources
{"name": "Konferenzraum"}
→ 201  {"id": 1, "name": "Konferenzraum"}

POST /resources  {}
→ 422  // Name erforderlich

// Derselbe Name noch einmal: Der Field Trial fängt die UNIQUE-Verletzung nicht ab
POST /resources  {"name": "Konferenzraum"}
→ 500  // in der eigenen API abfangen und 409 zurückgeben
```

## Slot buchen

```php
POST /reservations
{
  "resource_id": 1,
  "booker": "alice",
  "starts_at": "2026-06-01 09:00:00",
  "ends_at": "2026-06-01 10:00:00"
}
→ 201  {"id": 1, "booker": "alice", "status": "active", ...}
```

### Validierung

```php
// ends_at vor starts_at
→ 422

// starts_at == ends_at (null Dauer)
→ 422

// Fehlende Pflichtfelder
{"resource_id": 1}  → 422
```

Das sind die einzigen Prüfungen, die der Field Trial durchführt. Er vergleicht `starts_at` und `ends_at` als einfache Strings; er prüft weder das Datumsformat (ATK-09) noch, ob die Ressource existiert (ATK-05), und lehnt Daten in der Vergangenheit nicht ab (ATK-08).

### Überlappungsprävention

Die Überlappungsprüfung verwendet **halboffene Intervalle**: `[starts_at, ends_at)`.

```php
// Bodys sind gekürzt: Echte Anfragen senden alle Felder, mit vollständigen Werten im Format "YYYY-MM-DD HH:MM:SS"
// Bestehend: 09:00–10:00
POST /reservations  {"starts_at": "09:30", "ends_at": "10:30"}  → 409  ❌ Überlappung
POST /reservations  {"starts_at": "09:00", "ends_at": "10:00"}  → 409  ❌ identisch
POST /reservations  {"starts_at": "09:15", "ends_at": "09:45"}  → 409  ❌ enthalten

// Angrenzend — Ende des ersten == Start des zweiten → KEIN Konflikt
POST /reservations  {"starts_at": "10:00", "ends_at": "11:00"}  → 201  ✅

// Andere Ressource — kein Konflikt auch bei gleichen Zeiten
POST /reservations  {"resource_id": 2, "starts_at": "09:00", "ends_at": "10:00"}  → 201  ✅
```

```sql
-- Konflikt-Abfrage (nur aktive Reservierungen prüfen)
SELECT COUNT(*) FROM reservations
WHERE resource_id = ?
  AND status = 'active'
  AND starts_at < ?   -- bestehend.starts_at < neu.ends_at
  AND ends_at   > ?   -- bestehend.ends_at > neu.starts_at
```

Der Field Trial führt diese Abfrage und das `INSERT` als zwei getrennte Anweisungen ohne Transaktion aus. Das stoppt überlappende Anfragen, die nacheinander eintreffen, aber keine gleichzeitigen (ATK-02). Außerdem ist der Vergleich nur korrekt, wenn alle gespeicherten Werte dasselbe Datumsformat verwenden (ATK-03).

## Reservierung abrufen

```php
GET /reservations/1
→ 200  {"id": 1, "booker": "alice", "status": "active", ...}

GET /reservations/999
→ 404
```

## Reservierung stornieren

```php
DELETE /reservations/1
→ 200  {"id": 1, "status": "cancelled"}

// Bereits storniert
DELETE /reservations/1
→ 409  // kann nicht zweimal storniert werden

// Nicht gefunden — der Field Trial unterscheidet das nicht von "bereits storniert"
DELETE /reservations/999
→ 409
```

**Die Stornierung ist ein Soft Delete**: Der Datensatz bleibt mit `status = 'cancelled'` erhalten. Stornierte Slots werden für neue Buchungen freigegeben.

```php
// Nach Stornierung kann derselbe Slot wieder gebucht werden
DELETE /reservations/1               → 200
POST /reservations  {same slot...}   → 201  ✅ Slot ist frei
```

## Verfügbarkeitsansicht

```php
GET /resources/1/availability?from=2026-06-01&to=2026-06-02
→ 200
{
  "resource_id": 1,
  "from": "2026-06-01",
  "to": "2026-06-02",
  "reservations": [
    {"id": 1, "booker": "alice", "starts_at": "2026-06-01 09:00:00", "ends_at": "2026-06-01 10:00:00", ...},
    {"id": 2, "booker": "bob",   "starts_at": "2026-06-01 11:00:00", "ends_at": "2026-06-01 12:00:00", ...}
  ]
}

// Stornierte Reservierungen werden NICHT eingeschlossen
// Fehlende from/to-Parameter
GET /resources/1/availability
→ 422
```

---

## ATK-Bewertung — Cracker-Mindset-Angriffstest

### ATK-01 — Reservierung eines anderen Buchenden stornieren ⚠️ EXPOSED

**Angriff**: Angreifer errät oder entdeckt eine Reservierungs-ID und sendet `DELETE /reservations/{id}`, um die Buchung eines anderen zu stornieren.
**Ergebnis**: EXPOSED — Keine Authentifizierungsprüfung bei DELETE. Jeder Client, der eine Reservierungs-ID kennt, kann sie stornieren. Abhilfe: ein Authentifizierungs-Token oder ein bei der Buchung ausgestelltes geheimes Stornierungs-Token verlangen (ähnlich einem Terminbestätigungscode).

---

### ATK-02 — Doppelbuchung durch eine Race-Condition bei schnellem Stornieren und Wiederbuchen ⚠️ EXPOSED

**Angriff**: Angreifer storniert eine Reservierung und reicht sie gleichzeitig erneut ein, um den Slot exklusiv zu halten, während andere blockiert sind.
**Ergebnis**: EXPOSED — Die Überlappungsprüfung und das `INSERT` sind zwei getrennte Anweisungen, die weder durch eine Transaktion noch durch einen Constraint abgesichert sind. Nach einer Stornierung können zwei gleichzeitige Buchungen beide die Prüfung bestehen, bevor eine von ihnen eingefügt wird; beide geben 201 zurück, und der Slot enthält zwei `active`-Reservierungen. Abhilfe: Prüfung und Einfügen atomar machen. Unter SQLite eine einzige Anweisung verwenden (`INSERT INTO reservations (...) SELECT ... WHERE NOT EXISTS (<Konflikt-Abfrage>)`) und 409 zurückgeben, wenn keine Zeile eingefügt wurde, oder beide Anweisungen innerhalb von `BEGIN IMMEDIATE` ausführen. Unter MySQL oder PostgreSQL zuerst in derselben Transaktion die Zeile der Ressource mit `SELECT ... FOR UPDATE` sperren. Ein `UNIQUE`-Constraint allein auf der Startzeit verhindert identische Startzeiten, aber keine Teilüberlappungen.

---

### ATK-03 — Überlappung injizieren, um angrenzende Slots zu vereinnahmen ⚠️ PARTIALLY BLOCKED

**Angriff**: Angreifer übermittelt eine Buchung mit `starts_at`, das genau mit der Grenze einer bestehenden Buchung übereinstimmt, in der Hoffnung, angrenzende Slots "zu absorbieren".
**Ergebnis**: PARTIALLY BLOCKED — Wenn alle Anfragen dasselbe Datumsformat verwenden, funktionieren halboffene Intervalle: `starts_at == existing.ends_at` ist angrenzend und gibt 201 zurück, und jede Überlappung über die Grenze hinaus gibt 409 zurück. Die Abfrage vergleicht jedoch Strings, sodass dieselbe Grenze in einer anderen Schreibweise durchkommt: Ist `2026-06-01 09:00:00`–`10:00:00` bereits gebucht, gibt `2026-06-01T09:00:00`–`2026-06-01T10:00:00` trotzdem 201 zurück, und der Slot ist doppelt gebucht. Abhilfe: Beide Werte parsen und in einem einzigen kanonischen Format (und einer einzigen Zeitzone) speichern, bevor die Konfliktabfrage ausgeführt wird.

---

### ATK-04 — SQL-Injection via `booker`-Feld 🚫 BLOCKED

**Angriff**: Angreifer sendet `"booker": "alice'; DROP TABLE reservations--"`, um die DB zu korrumpieren.
**Ergebnis**: BLOCKED — Alle Abfragen verwenden parametrisierte Anweisungen. `booker` wird als gebundener Wert eingefügt, niemals interpoliert.

---

### ATK-05 — `resource_id`-Überlauf, um auf nicht erreichbare Ressourcen zuzugreifen 🚫 BLOCKED

**Angriff**: Angreifer sendet `resource_id: 9999999999999999999`, um die Validierung zu umgehen.
**Ergebnis**: BLOCKED — `resource_id` muss ein positiver Integer sein. Der Überlauf-Wert wird als Float dekodiert und mit 422 abgelehnt. Eine unbekannte ID, die in einen Integer passt (z. B. `999`), wird nur durch den Fremdschlüssel gestoppt: Es wird nichts gespeichert, aber die nicht abgefangene Verletzung gibt 500 zurück. Vor der Buchung eine Ressourcenexistenzprüfung hinzufügen, um stattdessen 404 zurückzugeben.

---

### ATK-06 — Bereits stornierte Reservierung stornieren, um einen inkonsistenten Zustand zu verursachen 🚫 BLOCKED

**Angriff**: Angreifer sendet `DELETE /reservations/1` zweimal, in der Hoffnung, dass der zweite Aufruf die Buchung reaktiviert oder den Status korrumpiert.
**Ergebnis**: BLOCKED — Die zweite Stornierung gibt 409 Conflict zurück. Die Anwendung prüft `status = 'active'` vor dem Stornieren; `status = 'cancelled'`-Datensätze werden nicht modifiziert.

---

### ATK-07 — Verfügbarkeitsabfrage mit massivem Datumsbereich (DoS) ⚠️ EXPOSED

**Angriff**: Angreifer sendet `GET /resources/1/availability?from=2000-01-01&to=2099-12-31`, um Daten aus hundert Jahren abzurufen.
**Ergebnis**: EXPOSED — Es wird keine Obergrenze für den Zeitraum durchgesetzt. Die Anfrage gibt 200 mit allen aktiven Reservierungen in diesem Fenster in einer einzigen Antwort zurück, ohne Paginierung. Die Tabelle hat außerdem keinen Index für diese Abfrage, sodass jeder Aufruf sie vollständig durchsucht. Abhilfe: Das `to - from`-Fenster begrenzen (z. B. auf 31 Tage), 422 zurückgeben, wenn es überschritten wird, und einen Index auf `(resource_id, starts_at)` hinzufügen.

---

### ATK-08 — Slot in der Vergangenheit buchen ⚠️ EXPOSED

**Angriff**: Angreifer übermittelt `starts_at: "2020-01-01 00:00:00"`, um eine historische Reservierung zu erstellen und möglicherweise Berichte zu manipulieren.
**Ergebnis**: EXPOSED — Der Server validiert nur `ends_at > starts_at`. Eine Buchung für `2020-01-01 00:00:00` gibt 201 zurück und wird als `active` gespeichert. Abhilfe: `starts_at >= now()` prüfen und für Buchungen in der Vergangenheit 422 zurückgeben.

---

### ATK-09 — Ungültiges Datumsformat injizieren ⚠️ EXPOSED

**Angriff**: Angreifer sendet `"starts_at": "kein-datum"`, um die Vergleichslogik zu korrumpieren.
**Ergebnis**: EXPOSED — Das Datumsformat wird nie geprüft; die Werte müssen nur nicht leer sein und als Strings in aufsteigender Reihenfolge stehen. `"starts_at": "kein-datum"` mit `"ends_at": "zzz"` gibt 201 zurück und wird gespeichert. Ein gültiges `starts_at` mit `"ends_at": "kein-datum"` gibt ebenfalls 201 zurück, und von da an gibt jeder spätere Slot dieser Ressource 409 zurück, weil `kein-datum` hinter jedem echten Datum einsortiert wird. Abhilfe: Beide Werte mit `DateTimeImmutable::createFromFormat('!Y-m-d H:i:s', ...)` parsen, verlangen, dass der geparste Wert beim erneuten Formatieren denselben String ergibt, und andernfalls 422 zurückgeben.

---

### ATK-10 — Verfügbarkeit für nicht existierende Ressource ✅ SAFE

**Angriff**: Angreifer fragt `GET /resources/9999/availability?from=...&to=...` ab, in der Hoffnung, an fremde Daten zu gelangen oder die Authentifizierung zu umgehen.
**Ergebnis**: SAFE — Die Ressourcenexistenz wird nicht geprüft: Eine unbekannte Ressource gibt 200 mit einem leeren `reservations`-Array zurück. Es werden keine Daten preisgegeben, und es gibt keine Authentifizierung zu umgehen, weil der Endpunkt für jede Ressource öffentlich ist. Clients können eine unbekannte Ressource nicht von einer freien unterscheiden; falls das wichtig ist, eine Existenzprüfung hinzufügen, die 404 zurückgibt.

---

### ATK-11 — Zu langes `booker`-Feld (Speichermissbrauch) ⚠️ EXPOSED

**Angriff**: Angreifer übermittelt einen 1-MB-`booker`-String, um Speicher zu erschöpfen.
**Ergebnis**: EXPOSED — Für `booker` wird keine maximale Länge durchgesetzt. Ein Wert mit 1.000.000 Zeichen gibt 201 zurück und wird gespeichert. Die einzige Grenze ist die standardmäßige Obergrenze von NENE2 von 1 MiB für den gesamten Request-Body, bei deren Überschreitung 413 zurückgegeben wird. Abhilfe: Eine `MAX_BOOKER_LENGTH`-Konstante hinzufügen (z. B. 255 Zeichen) und 422 zurückgeben, wenn sie überschritten wird.

---

### ATK-12 — Mehrfache Stornierungen, um Slots für einen Flash-Buchungsangriff freizugeben ⚠️ EXPOSED

**Angriff**: Angreifer storniert vorab viele Reservierungen gleichzeitig und bucht sie schnell wieder, um eine Ressource zu monopolisieren.
**Ergebnis**: EXPOSED — Nichts bindet eine Stornierung an den ursprünglichen Buchenden oder begrenzt, wie viele Slots ein Client belegen kann. Ein einziger anonymer Client kann jede Reservierung stornieren (jeweils 200) und jeden Slot unter eigenem Namen neu buchen (jeweils 201). Die Überlappungsprüfung hilft nicht, weil die Slots nach der Stornierung tatsächlich frei sind, und gleichzeitige erneute Buchungen können einen Slot zudem doppelt belegen (ATK-02). Abhilfe: Stornierungen authentifizieren (ATK-01), aktive Reservierungen pro Buchendem begrenzen, Rate-Limiting für Buchungen und Stornierungen einführen und Prüfung und Einfügen atomar machen (ATK-02).

---

### ATK-Zusammenfassung

| ID | Angriff | Ergebnis |
|----|---------|---------|
| ATK-01 | Reservierung eines anderen stornieren | ⚠️ EXPOSED |
| ATK-02 | Doppelbuchung durch Race-Condition beim Stornieren und Wiederbuchen | ⚠️ EXPOSED |
| ATK-03 | Überlappungsinjektion, um angrenzende Slots zu absorbieren | ⚠️ PARTIALLY BLOCKED |
| ATK-04 | SQL-Injection via booker-Feld | 🚫 BLOCKED |
| ATK-05 | Überlauf von resource_id | 🚫 BLOCKED |
| ATK-06 | Bereits stornierte Reservierung stornieren (Zustandsverwirrung) | 🚫 BLOCKED |
| ATK-07 | Verfügbarkeitsabfrage mit riesigem Datumsbereich | ⚠️ EXPOSED |
| ATK-08 | Slot in der Vergangenheit buchen | ⚠️ EXPOSED |
| ATK-09 | Injection eines ungültigen Datumsformats | ⚠️ EXPOSED |
| ATK-10 | Verfügbarkeit für nicht existierende Ressource | ✅ SAFE |
| ATK-11 | booker-Feld zu lang | ⚠️ EXPOSED |
| ATK-12 | Flash-Buchungs-Monopolisierung | ⚠️ EXPOSED |

**3 BLOCKED, 1 SAFE, 1 PARTIALLY BLOCKED, 7 EXPOSED** — Kritisch: Stornierung authentifizieren; Überlappungsprüfung und Einfügen atomar machen; Datumsformate validieren und normalisieren. Außerdem Buchungen in der Vergangenheit ablehnen, den Datumsbereich der Verfügbarkeitsabfrage begrenzen, die Länge des booker-Felds begrenzen und die Buchungen pro Buchendem begrenzen.

---

## Was man NICHT tun sollte

| Anti-Pattern | Risiko |
|---|---|
| Keine Auth bei DELETE /reservations/{id} | Jeder Client kann jede Buchung stornieren |
| Stornierte Reservierungen physisch löschen (Hard Delete) | Slot-Verlauf geht verloren; Verfügbarkeitslücken erscheinen im Audit-Log |
| Kein Statusfilter in Überlappungsabfrage | Stornierte Slots blockieren neue Buchungen |
| Geschlossene Intervalle bei Überlappungsprüfung | Angrenzende Slots (Ende = Start) werden fälschlicherweise als Konflikte abgelehnt |
| Kein maximaler Datumsbereich bei Verfügbarkeit | Großer Bereich gibt alle aktiven Reservierungen in einer einzigen Antwort zurück |
| `starts_at >= ends_at` akzeptieren | Eine Dauer von 0 oder eine negative Dauer führt zu Logikfehlern |
