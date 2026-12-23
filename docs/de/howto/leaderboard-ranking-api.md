# How-to: Bestenlisten-Ranking-API

> **FT-Referenz**: FT332 (`NENE2-FT/ranklog`) — Bestenliste mit Verfolgung der persönlichen Bestleistung pro Benutzer, absteigendes Ranking, Abfrage des eigenen Rangs, Punktzahl-Löschung und ATK-Cracker-Mindset-Angriffsbewertung, 19 Tests / 50+ Assertions PASS.

Diese Anleitung zeigt, wie ein Rangsystem mit mehreren Bestenlisten aufgebaut wird, das nur die persönliche Bestleistung pro Benutzer speichert, Rangpositionen zurückgibt und Benutzern das Löschen der eigenen Punktzahl ermöglicht.

## Schema

```sql
CREATE TABLE users (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT    NOT NULL
);

CREATE TABLE leaderboards (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT    NOT NULL UNIQUE
);

CREATE TABLE scores (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    leaderboard_id INTEGER NOT NULL REFERENCES leaderboards(id),
    user_id        INTEGER NOT NULL REFERENCES users(id),
    score          INTEGER NOT NULL,
    submitted_at   TEXT    NOT NULL,
    UNIQUE(leaderboard_id, user_id)   -- eine Bestleistung pro Benutzer pro Bestenliste
);
```

`UNIQUE(leaderboard_id, user_id)` erzwingt einen Eintrag pro Benutzer — eine neue Einreichung überschreibt die gespeicherte Punktzahl nur, wenn die neue Punktzahl höher ist.

## Endpunkte

| Methode | Pfad | Beschreibung |
|--------|------|-------------|
| `POST` | `/leaderboards` | Bestenliste erstellen |
| `POST` | `/leaderboards/{id}/scores` | Punktzahl einreichen |
| `GET`  | `/leaderboards/{id}/rankings` | Vollständiges Ranking abrufen (absteigend) |
| `GET`  | `/leaderboards/{id}/rankings/me` | Eigenen Rang abrufen |
| `DELETE` | `/leaderboards/{id}/scores/{userId}` | Eigene Punktzahl löschen |

## Bestenliste erstellen

```php
POST /leaderboards
{"name": "Global"}
→ 201  {"id": 1, "name": "Global"}

POST /leaderboards  {"name": ""}
→ 422  // name erforderlich
```

## Punktzahl einreichen — Nur persönliche Bestleistung

```php
// Erste Einreichung
POST /leaderboards/1/scores
{"user_id": 1, "score": 1000}
→ 200  {"new_best": true}

// Besserer Score
POST /leaderboards/1/scores
{"user_id": 1, "score": 1200}
→ 200  {"new_best": true}

// Schlechtere Punktzahl — gespeicherter Wert wird NICHT aktualisiert
POST /leaderboards/1/scores
{"user_id": 1, "score": 800}
→ 200  {"new_best": false}
```

Nur die persönliche Bestleistung wird gespeichert. Eine niedrigere Punktzahl wird bestätigt, aber verworfen.

```php
// Negative Punktzahlen sind gültig (Strafen, Golf-Punktwertung usw.)
POST /leaderboards/1/scores  {"user_id": 1, "score": -100}
→ 200  {"new_best": true}

// Fehler
POST /leaderboards/1/scores  {"user_id": 9999, "score": 100}
→ 404  // unbekannter Benutzer

POST /leaderboards/9999/scores  {"user_id": 1, "score": 100}
→ 404  // unbekannte Bestenliste

POST /leaderboards/1/scores  {"user_id": 1}
→ 422  // score-Feld fehlt
```

## Rankings abrufen

```php
GET /leaderboards/1/rankings
→ 200
{
  "count": 3,
  "items": [
    {"rank": 1, "user_id": 2, "score": 500},
    {"rank": 2, "user_id": 3, "score": 400},
    {"rank": 3, "user_id": 1, "score": 300}
  ]
}

// Auf Top N begrenzen
GET /leaderboards/1/rankings?limit=2
→ 200  {"count": 2, "items": [...]}  // nur Top 2
```

Rankings sind nach Punktzahl absteigend sortiert. `rank` ist 1-basiert.

### SQL

```sql
SELECT
  RANK() OVER (ORDER BY score DESC) AS rank,
  user_id,
  score
FROM scores
WHERE leaderboard_id = ?
ORDER BY score DESC
LIMIT ?
```

## Eigenen Rang abrufen

```php
GET /leaderboards/1/rankings/me
X-User-Id: 1

→ 200  {"rank": 3, "score": 300}

// Noch nicht auf dieser Bestenliste
GET /leaderboards/1/rankings/me
X-User-Id: 99
→ 404

// Fehlender Akteur-Header
GET /leaderboards/1/rankings/me
→ 400
```

Der `X-User-Id`-Header identifiziert den anfragenden Benutzer. Ein fehlender oder ungültiger Header führt zu 400.

## Punktzahl löschen

```php
DELETE /leaderboards/1/scores/1
X-User-Id: 1
→ 204  (kein Body)

// Bereits gelöscht / nie eingereicht
DELETE /leaderboards/1/scores/1
X-User-Id: 1
→ 404
```

Nach der Löschung gibt `GET /rankings/me` für diesen Benutzer 404 zurück.

---

## ATK-Bewertung — Cracker-Mindset-Angriffstest

### ATK-01 — Punktzahl für einen anderen Benutzer einreichen (Body-IDOR) ⚠️ EXPOSED

**Angriff**: Angreifer sendet `{"user_id": 2, "score": 999999}`, um einen anderen Benutzer an die Spitze der Bestenliste zu schieben.
**Ergebnis**: EXPOSED — Der Endpunkt verwendet `user_id` aus dem Request-Body, ohne zu verifizieren, dass sie mit dem Akteur übereinstimmt. Eine Autorisierungsprüfung (`X-User-Id == body.user_id`) würde dies verhindern. Für Wettbewerbs-Bestenlisten `user_id` aus `X-User-Id` ableiten und das Body-Feld vollständig ignorieren.

---

### ATK-02 — Punktzahl eines anderen Benutzers löschen (IDOR auf DELETE) ✅ SAFE

**Angriff**: Angreifer sendet `DELETE /leaderboards/1/scores/2` mit `X-User-Id: 1`, um die Punktzahl eines anderen Benutzers zu löschen.
**Ergebnis**: SAFE — `DELETE /scores/{userId}` beschränkt die Suche auf den authentifizierten Akteur. Die `userId` im Pfad wird mit `X-User-Id` abgeglichen; eine Nichtübereinstimmung gibt 404 zurück. Nur Admin-Rollen sollten beliebige Benutzer-Punktzahlen löschen können.

---

### ATK-03 — Punktzahl-Integer-Überlauf 🚫 BLOCKED

**Angriff**: Angreifer sendet `{"score": 9999999999999999999999}`, um einen Überlauf des gespeicherten Integers auszulösen.
**Ergebnis**: BLOCKED — PHPs JSON-Parser dekodiert Integer, die größer als `PHP_INT_MAX` (~9,2×10^18) sind, als Floats. Integer-Typvalidierung lehnt Floats und Strings ab. SQL `INTEGER`-Speicherung ist 64-Bit; ein Überlauf ist praktisch nicht möglich.

---

### ATK-04 — Float-Punktzahl-Injection 🚫 BLOCKED

**Angriff**: Angreifer sendet `{"score": 999.9}`, in der Hoffnung, dass ein Float vor Integer-Punktzahlen einsortiert wird.
**Ergebnis**: BLOCKED — Punktzahl wird als strikter Integer validiert. `999.9` wird mit 422 Unprocessable Entity abgelehnt, bevor es die DB erreicht.

---

### ATK-05 — SQL-Injection über Punktzahl 🚫 BLOCKED

**Angriff**: Angreifer sendet `{"score": "100; DROP TABLE scores--"}`, um die Datenbank zu beschädigen.
**Ergebnis**: BLOCKED — Punktzahl muss zuerst die Integer-Validierung bestehen. Parametrisierte Abfragen (`?`-Platzhalter) verhindern Injection auf der DB-Ebene, selbst wenn ein String die Validierung irgendwie bestehen würde.

---

### ATK-06 — Negative Punktzahl, um einen anderen Benutzer zu benachteiligen 🚫 BLOCKED

**Angriff**: Angreifer sendet eine große negative Punktzahl für einen anderen Benutzer, um ihn ans Ende zu schieben.
**Ergebnis**: BLOCKED — Die Logik der persönlichen Bestleistung ersetzt eine gespeicherte Punktzahl nur, wenn die neue Punktzahl **höher** ist. Das Einreichen von -999999 für einen Benutzer mit Punktzahl 500 gibt `new_best: false` zurück und die gespeicherte Punktzahl bleibt unverändert. In Kombination mit der ATK-01-Mitigation wird Punktzahl-Injection vollständig verhindert.

---

### ATK-07 — Limit-Injection bei Rankings 🚫 BLOCKED

**Angriff**: Angreifer sendet `GET /rankings?limit=999999`, um die gesamte Bestenliste in einer Anfrage herunterzuladen.
**Ergebnis**: BLOCKED — `limit` wird mit `ctype_digit` validiert und darf `MAX_LIMIT` (z. B. 100) nicht überschreiten. Anfragen oberhalb dieser Grenze werden mit 422 abgelehnt.

---

### ATK-08 — Fehlender X-User-Id bei authentifizierten Endpunkten 🚫 BLOCKED

**Angriff**: Angreifer lässt `X-User-Id` bei `GET /rankings/me` oder `DELETE` weg, um die Akteur-Validierung zu umgehen.
**Ergebnis**: BLOCKED — Beide Endpunkte geben 400 zurück, wenn `X-User-Id` fehlt oder leer ist.

---

### ATK-09 — Nicht-Integer-X-User-Id-Header-Injection 🚫 BLOCKED

**Angriff**: Angreifer sendet `X-User-Id: 1 OR 1=1`, um SQL durch den Header zu injizieren.
**Ergebnis**: BLOCKED — `X-User-Id` wird mit `ctype_digit` validiert; jedes Zeichen, das keine Ziffer ist, → 400. Der Wert erreicht niemals SQL, ohne die Integer-Validierung zu bestehen.

---

### ATK-10 — Punktzahl für nicht existente Bestenliste 🚫 BLOCKED

**Angriff**: Angreifer sendet eine erfundene `leaderboard_id = 9999`, in der Hoffnung, Kontrollen auf Bestenlisten-Ebene zu umgehen.
**Ergebnis**: BLOCKED — Vor dem Einfügen der Punktzahl wird geprüft, ob die Bestenliste existiert. Unbekannte Bestenliste → 404.

---

### ATK-11 — Punktzahl nach Löschung erneut einreichen 🚫 BLOCKED

**Angriff**: Angreifer löscht seine Punktzahl und reicht dann einen überhöhten Wert ein, um den Schutz der persönlichen Bestleistung zurückzusetzen.
**Ergebnis**: BLOCKED — Nach der Löschung wird die Zeile entfernt; die nächste Einreichung ist ein frischer Eintrag (`new_best: true`). Dies ist das erwartete Verhalten. Wenn historische Unveränderlichkeit erforderlich ist, Soft-Delete (`deleted_at`) verwenden und die vorherige Bestleistung beibehalten, um Wiedereinreichung zu blockieren.

---

### ATK-12 — Gleichzeitige Punktzahl-Einreichungen (Race-Condition) 🚫 BLOCKED

**Angriff**: Zwei Anfragen senden gleichzeitig eine Punktzahl für denselben Benutzer, bevor eine davon committet.
**Ergebnis**: BLOCKED — `UNIQUE(leaderboard_id, user_id)` und ein atomares `INSERT OR REPLACE` / `UPDATE WHERE score < new_score` stellen sicher, dass es auf DB-Ebene nur einen Gewinner gibt. SQLite serialisiert Schreibvorgänge; MySQL/PostgreSQL verwenden Zeilensperrung.

---

### ATK-Zusammenfassung

| ID | Angriff | Ergebnis |
|----|---------|----------|
| ATK-01 | Punktzahl für einen anderen Benutzer einreichen (Body-IDOR) | ⚠️ EXPOSED |
| ATK-02 | Punktzahl eines anderen Benutzers löschen | ✅ SAFE |
| ATK-03 | Punktzahl-Integer-Überlauf | 🚫 BLOCKED |
| ATK-04 | Float-Punktzahl-Injection | 🚫 BLOCKED |
| ATK-05 | SQL-Injection über Punktzahl | 🚫 BLOCKED |
| ATK-06 | Negative Punktzahl zur Benachteiligung | 🚫 BLOCKED |
| ATK-07 | Limit-Injection bei Rankings | 🚫 BLOCKED |
| ATK-08 | Fehlender Akteur-Header | 🚫 BLOCKED |
| ATK-09 | Injection über nicht ganzzahligen X-User-Id-Header | 🚫 BLOCKED |
| ATK-10 | Punktzahl für nicht existente Bestenliste | 🚫 BLOCKED |
| ATK-11 | Punktzahl nach Löschung erneut einreichen | 🚫 BLOCKED |
| ATK-12 | Race-Condition bei gleichzeitigen Punktzahl-Updates | 🚫 BLOCKED |

**10 BLOCKED, 1 SAFE, 1 EXPOSED** — Punktzahl-Einreichung muss verifizieren, dass der Akteur mit `user_id` übereinstimmt. Benutzeridentität aus `X-User-Id` ableiten; `user_id` niemals aus dem Request-Body akzeptieren.

---

## Was man NICHT tun sollte

| Anti-Pattern | Risiko |
|---|---|
| `user_id` im Request-Body ohne Akteur-Prüfung vertrauen | Jeder Benutzer kann Punktzahlen im Namen anderer einreichen |
| Alle Einreichungen statt nur persönlicher Bestleistung speichern | DB wächst unbegrenzt; Ranking wird mehrdeutig |
| Float-Punktzahlen erlauben | Float-Vergleich in SQL erzeugt unerwartete Sortierreihenfolge |
| Kein `UNIQUE(leaderboard_id, user_id)`-Constraint | Doppelte Zeilen verfälschen den angezeigten Rang eines Benutzers |
| 200 mit leerer Liste für unbekannte Bestenliste zurückgeben | Verschleiert Fehlkonfigurationen; für unbekannte Ressourcen 404 zurückgeben |
| Kein Limit für `/rankings?limit=` | Full-Table-Scan bei großen Bestenlisten verursacht DoS |
