# How-to: Bewertungs- und Rezensions-API

> **FT-Referenz**: FT333 (`NENE2-FT/ratinglog`) — Bewertungssystem pro Artikel und Benutzer mit Score-Validierung (1–5), Upsert-Semantik, Zusammenfassung mit Verteilungsübersicht und Schwachstellenbewertung, 16 Tests / 40+ Assertions bestanden.

Diese Anleitung zeigt, wie man ein Bewertungssystem aufbaut, bei dem Benutzer numerische Scores mit optionalen Textrezensionen einreichen und die API aggregierte Zusammenfassungen live berechnet.

## Schema

```sql
CREATE TABLE ratings (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id    TEXT    NOT NULL,
    rater_id   TEXT    NOT NULL,
    score      INTEGER NOT NULL CHECK (score BETWEEN 1 AND 5),
    review     TEXT    NOT NULL DEFAULT '',
    created_at TEXT    NOT NULL,
    updated_at TEXT    NOT NULL,
    UNIQUE(item_id, rater_id)
);
```

`UNIQUE(item_id, rater_id)` erzwingt eine Bewertung pro Bewerter und Artikel. `item_id` und `rater_id` sind opake String-Bezeichner — ein Fremdschlüssel-Constraint ist nicht erforderlich.

## Endpunkte

| Methode | Pfad | Beschreibung |
|--------|------|-------------|
| `PUT`  | `/items/{itemId}/ratings/{raterId}` | Bewertung erstellen oder aktualisieren (Upsert) |
| `GET`  | `/items/{itemId}/ratings` | Alle Bewertungen eines Artikels auflisten |
| `GET`  | `/items/{itemId}/ratings/summary` | Aggregierte Zusammenfassung mit Verteilung |
| `GET`  | `/items/{itemId}/ratings/{raterId}` | Bewertung eines Bewerters abrufen |
| `DELETE` | `/items/{itemId}/ratings/{raterId}` | Bewertung löschen |

## Bewertung erstellen / aktualisieren (Upsert)

```php
PUT /items/product-1/ratings/alice
{"score": 5, "review": "Ausgezeichnet!"}
→ 200  {"rater_id": "alice", "score": 5, "review": "Ausgezeichnet!", ...}

// Vorhandene Bewertung aktualisieren
PUT /items/product-1/ratings/alice
{"score": 3, "review": "Ich habe meine Meinung geändert."}
→ 200  {"score": 3}
```

`PUT` mit `UNIQUE(item_id, rater_id)` wirkt als natürlicher Upsert (`INSERT OR REPLACE`). Derselbe Endpunkt verarbeitet sowohl Erstellung als auch Aktualisierung ohne separates `PATCH`.

### Validierung

```php
// Fehlender Score
PUT /items/product-1/ratings/alice  {"review": "Gut"}
→ 422

// Außerhalb des Bereichs
PUT /items/product-1/ratings/alice  {"score": 6}
→ 422

PUT /items/product-1/ratings/alice  {"score": 0}
→ 422
```

Der Score muss ein Integer im Bereich [1, 5] sein. `review` ist optional (Standard: `""`).

## Bewertungen auflisten

```php
GET /items/product-1/ratings
→ 200
{
  "ratings": [
    {"rater_id": "alice", "score": 5, "review": "Ausgezeichnet!"},
    {"rater_id": "bob",   "score": 3, "review": ""}
  ]
}
```

Bewertungen sind auf den jeweiligen Artikel beschränkt — Bewertungen von `product-2` erscheinen nie in der Liste von `product-1`.

## Zusammenfassung mit Verteilung

```php
GET /items/product-1/ratings/summary
→ 200
{
  "count": 3,
  "average": 4.0,
  "distribution": {
    "1": 0, "2": 0, "3": 1, "4": 1, "5": 1
  }
}

// Noch keine Bewertungen
GET /items/product-2/ratings/summary
→ 200  {"count": 0, "average": 0.0, "distribution": {"1":0,"2":0,"3":0,"4":0,"5":0}}
```

`distribution` gibt immer alle fünf Schlüssel zurück, auch wenn die Anzahl 0 ist — Clients können Sternebalken ohne `null`-Prüfungen rendern.

## Einzelne Bewertung abrufen

```php
GET /items/product-1/ratings/alice
→ 200  {"score": 4, "review": "..."}

GET /items/product-1/ratings/nobody
→ 404
```

## Bewertung löschen

```php
DELETE /items/product-1/ratings/alice
→ 200  {"deleted": true}

DELETE /items/product-1/ratings/nobody
→ 404
```

Nach dem Löschen wird die Zusammenfassung bei der nächsten Anfrage neu berechnet.

---

## Schwachstellenbewertung

### V-01 — Bewertungsimitation (IDOR auf raterId) ⚠️ EXPONIERT

**Risiko**: Jeder Client kann eine Bewertung mit einem beliebigen `raterId`-Pfadsegment einreichen oder löschen.
**Befund**: EXPONIERT — `raterId` in der URL wird nicht gegen einen authentifizierten Akteur validiert. Ein Angreifer kann als `raterId: "competitor"` eine 1-Stern-Rezension abgeben oder die Rezension eines anderen Benutzers löschen. Gegenmaßnahme: den Bewerter authentifizieren (Session, JWT oder `X-User-Id`-Header) und Anfragen ablehnen, bei denen die authentifizierte Identität nicht mit der `raterId` im Pfad übereinstimmt.

---

### V-02 — Score-Bereichsumgehung 🛡️ SICHER

**Risiko**: Angreifer sendet `score: 0` oder `score: 6`, um ungültige Daten zu erzeugen oder Durchschnittswerte zu verfälschen.
**Befund**: SICHER — Score wird auf `[1, 5]` validiert, bevor in die DB geschrieben wird. Werte außerhalb des Bereichs ergeben 422; der `CHECK`-Constraint in der DB ist eine zweite Absicherung.

---

### V-03 — Durchschnittsvergiftung via Massen-Fake-Bewertungen ⚠️ EXPONIERT

**Risiko**: Angreifer registriert Tausende von Benutzer-IDs und sendet 1-Stern-Bewertungen, um den Durchschnitt eines Produkts zu drücken.
**Befund**: EXPONIERT — keine Ratenbegrenzung oder Kontoverifizierung beim Bewertungsendpunkt. Gegenmaßnahme: Kontoalter bzw. E-Mail-Verifizierung vor dem Bewerten verlangen, Limits pro IP und pro Benutzer anwenden und statistische Anomalien erkennen (plötzliche Häufung niedriger Scores).

---

### V-04 — XSS via Rezensionstext ✅ SICHER

**Risiko**: Angreifer speichert `<script>alert(1)</script>` in `review`, um JavaScript in Clients auszuführen, die die Rezension als HTML rendern.
**Befund**: SICHER — die API gibt `application/json` zurück. JSON-Kodierung maskiert HTML-Sonderzeichen. Gespeichertes XSS wird verhindert, solange Clients den JSON-Wert als Text rendern (nicht per `innerHTML`). Zusätzliches serverseitiges HTML-Encoding wird empfohlen.

---

### V-05 — SQL-Injection via itemId / raterId 🛡️ SICHER

**Risiko**: Angreifer sendet `item_id = "x' OR '1'='1"`.
**Befund**: SICHER — alle Abfragen verwenden parametrisierte Anweisungen (`?`-Platzhalter). Pfadsegmente werden als gebundene Werte übergeben und nie in SQL-Strings interpoliert.

---

### V-06 — Unbegrenzter Rezensionstext (Speichermissbrauch) ⚠️ EXPONIERT

**Risiko**: Angreifer sendet einen 100 MB großen Rezensionstext, um Datenbank- oder Speicherressourcen zu erschöpfen.
**Befund**: EXPONIERT — keine `max_length`-Prüfung für `review`. Gegenmaßnahme: eine Konstante `MAX_REVIEW_LENGTH` (z. B. 2000 Zeichen) einführen und bei Überschreitung 422 zurückgeben. Eine Middleware zur Begrenzung der Request-Größe bietet zusätzlichen Schutz.

---

### V-07 — Durchschnitt Integer-Trunkierung 🛡️ SICHER

**Risiko**: Bei der Durchschnittsberechnung von 3 Bewertungen (5+3+4=12, 12/3=4,0) könnte in manchen DB-Engines Präzision verloren gehen.
**Befund**: SICHER — `AVG()` in SQLite gibt einen Float zurück. PHP castet das Ergebnis vor dem Kodieren auf `float`; eine Trunkierung nach dem Muster `(int)(5+3)/2` findet nicht statt.

---

### V-08 — Fehlende Verteilungsschlüssel (Client-Absturz) 🛡️ SICHER

**Risiko**: Wenn `distribution` Schlüssel für Scores ohne Bewertungen weglässt, erhalten Clients beim Zugriff auf `distribution[1]` den Wert `undefined` und können abstürzen.
**Befund**: SICHER — die API gibt immer alle fünf Schlüssel (`1`–`5`) zurück, mit `0` initialisiert. Clients benötigen keine defensiven `null`-Prüfungen.

---

### V-09 — Artikelübergreifendes Datenleck 🛡️ SICHER

**Risiko**: `GET /items/product-1/ratings` gibt Bewertungen von `product-2` zurück.
**Befund**: SICHER — alle Abfragen enthalten `WHERE item_id = ?`. Der Isolationstest prüft ausdrücklich, dass eine Bewertung für `product-2` nicht in der Liste von `product-1` erscheint.

---

### V-10 — Gleitkomma-Score zur Umgehung der Integer-Validierung 🛡️ SICHER

**Risiko**: Angreifer sendet `score: 4.9` (wird auf 5 gerundet) oder `score: 5.1` (wird auf 5 oder 6 gerundet), um die Bereichsprüfung zu umgehen.
**Befund**: SICHER — der Score wird strikt als Integer validiert. Ein JSON-Float besteht die Typprüfung nicht und führt noch vor der Bereichsprüfung zu 422.

---

### VULN-Zusammenfassung

| ID | Schwachstelle | Befund |
|----|--------------|--------|
| V-01 | Bewerten unter fremder Identität (IDOR auf raterId) | ⚠️ EXPONIERT |
| V-02 | Umgehung des Score-Bereichs | 🛡️ SICHER |
| V-03 | Verfälschung des Durchschnitts durch massenhafte Fake-Bewertungen | ⚠️ EXPONIERT |
| V-04 | XSS via Rezensionstext | 🛡️ SICHER |
| V-05 | SQL-Injection via itemId / raterId | 🛡️ SICHER |
| V-06 | Unbegrenzter Rezensionstext (Speichermissbrauch) | ⚠️ EXPONIERT |
| V-07 | Integer-Trunkierung beim Durchschnitt | 🛡️ SICHER |
| V-08 | Fehlende Verteilungsschlüssel | 🛡️ SICHER |
| V-09 | Artikelübergreifendes Datenleck | 🛡️ SICHER |
| V-10 | Gleitkomma-Score zur Umgehung der Integer-Validierung | 🛡️ SICHER |

**7 SICHER, 3 EXPONIERT** — Kritisch: `raterId` authentifizieren; `review`-Längenbegrenzung hinzufügen; Ratenbegrenzung gegen Massen-Fake-Bewertungen anwenden.

---

## Was man NICHT tun sollte

| Anti-Pattern | Risiko |
|---|---|
| `raterId` aus dem Pfad ohne Authentifizierung vertrauen | Jeder Client kann als beliebiger Benutzer bewerten oder löschen |
| Kein `max_length` für Rezensionstext | Speicherbombe — eine einzige Anfrage schreibt Gigabytes in die DB |
| `null` für Verteilungsschlüssel mit Anzahl 0 zurückgeben | Client-Code, der auf `distribution[2]` zugreift, stürzt ab |
| Durchschnitt in PHP mit `array_sum` neu berechnen | Verlustbehaftete Float-Arithmetik bei großen Datensätzen; stattdessen `AVG()` der Datenbank verwenden |
| Kein Ratenlimit pro Benutzer | Massenhaft angelegte Fake-Konten verfälschen Produktdurchschnitte |
| `SELECT * FROM ratings` ohne `WHERE item_id` verwenden | Artikelübergreifendes Datenleck |
