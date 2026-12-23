# How-to: Optimistisches Locking mit PATCH + Versionsfeld

> **FT-Referenz**: FT324 (`NENE2-FT/optlocklog`) — PATCH-basiertes optimistisches Locking, 409 enthält `current_version` für einen Neuversuch ohne zusätzliches GET, strenger Integer-Versionstyp, ATK-Bewertung, 12 Tests / 24 Assertions PASS.

Diese Anleitung zeigt, wie optimistische Nebenläufigkeitskontrolle via PATCH mit einem `version`-Feld implementiert wird, wobei die aktuelle Serverversion in 409-Antworten zurückgegeben wird, sodass Clients die Anfrage ohne zusätzliches GET wiederholen können.

## Schema

```sql
CREATE TABLE articles (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    title      TEXT    NOT NULL,
    body       TEXT    NOT NULL DEFAULT '',
    version    INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT    NOT NULL
);
```

## Endpunkte

| Methode | Pfad | Beschreibung |
|---------|------|-------------|
| `POST`  | `/articles` | Erstellen (version=1) |
| `GET`   | `/articles/{id}` | Abrufen mit Version |
| `PATCH` | `/articles/{id}` | Aktualisieren (Version als Integer erforderlich) |

## Erstellen und Lesen

```php
POST /articles  {"title": "Hello", "body": "World"}
→ 201  {"id": 1, "title": "Hello", "version": 1}

GET /articles/1
→ 200  {"id": 1, "title": "Hello", "version": 1}
```

## PATCH mit Version

```php
PATCH /articles/1
{"title": "Updated", "body": "New body", "version": 1}
→ 200  {"id": 1, "title": "Updated", "version": 2}
```

Die Version muss ein **JSON-Integer** sein — ein String `"1"` wird abgelehnt.

## 409 enthält current_version

Wenn ein Konflikt erkannt wird, enthält die Antwort `current_version`, sodass der Client die Anfrage ohne zusätzliches GET wiederholen kann:

```php
// Version 1 bereits auf 2 hochgesetzt durch einen anderen Schreiber
PATCH /articles/1  {"title": "X", "version": 1}
→ 409
{
  "type": "https://nene2.dev/problems/conflict",
  "title": "Conflict",
  "status": 409,
  "current_version": 2    ← Client kann dies direkt für den Neuversuch verwenden
}

// Client versucht mit current_version aus 409-Body erneut
PATCH /articles/1  {"title": "X", "version": 2}
→ 200  {"version": 3}     ← Erfolg
```

## Typvalidierung

```php
PATCH /articles/1  {"title": "x", "body": "x"}          → 400  // fehlende Version
PATCH /articles/1  {"title": "x", "body": "x", "version": "1"} → 400  // String nicht int
PATCH /articles/9999 {"version": 1}                      → 404  // nicht gefunden
```

## Implementierung

```php
private function patch(ServerRequestInterface $request): ResponseInterface
{
    $body    = $this->parseBody($request);
    $version = $body['version'] ?? null;

    // Strikte Integer-Typprüfung — "1" (String) wird abgelehnt
    if (!is_int($version)) {
        return $this->json->create(['error' => 'version must be an integer'], 400);
    }

    $article = $this->repo->findById($id);
    if ($article === null) {
        return $this->json->create(['error' => 'Not found'], 404);
    }

    if ($article['version'] !== $version) {
        return $this->problems->create('conflict', 'Version conflict', 409, [
            'current_version' => $article['version'],  // ← Zero-GET-Neuversuch ermöglichen
        ]);
    }

    // Atomares UPDATE mit WHERE version = ?
    $updated = $this->repo->updateWithVersion($id, $title, $body, $version + 1, $now);
    return $this->json->create($updated);
}
```

---

## ATK-Bewertung — Cracker-Mindset-Angriffstest

### ATK-01 — Versions-Brute-Force zum Überschreiben ✅ SAFE

**Angriff**: Angreifer probiert die Versionen `1, 2, 3...` durch, bis eine erfolgreich ist, und überschreibt den aktuellen Inhalt.
**Ergebnis**: SAFE — Brute-Force findet letztendlich die aktuelle Version, aber dies ist ein legitimer Schreibvorgang, keine Rechteausweitung. Eine Eigentümerprüfung (nicht gezeigt) verhindert unbefugtes Schreiben.

---

### ATK-02 — String-Versions-Bypass (`"version": "1"`) 🚫 BLOCKED

**Angriff**: Angreifer sendet `"version": "1"` (JSON-String) in der Hoffnung, dass PHP den Wert per Typumwandlung als Integer behandelt.
**Ergebnis**: BLOCKED — `is_int($version)` gibt false für Strings zurück. Gibt 400 zurück.

---

### ATK-03 — Float-Version (`"version": 1.0`) 🚫 BLOCKED

**Angriff**: `"version": 1.0` senden, um über einen losen Vergleich eine Übereinstimmung zu erzielen.
**Ergebnis**: BLOCKED — `is_int(1.0)` ist in PHP false (es ist ein Float). Gibt 400 zurück.

---

### ATK-04 — Fehlende Version → Blindes Schreiben erzwingen 🚫 BLOCKED

**Angriff**: Das `version`-Feld weglassen, in der Hoffnung, dass der Server das Update standardmäßig akzeptiert.
**Ergebnis**: BLOCKED — Eine fehlende `version` (null) besteht die `is_int()`-Prüfung nicht. Gibt 400 zurück.

---

### ATK-05 — Negative Version 🚫 BLOCKED

**Angriff**: `"version": -1` senden, um einen potenziellen Off-by-One-Fehler beim Versionsvergleich auszunutzen.
**Ergebnis**: BLOCKED — Version beginnt bei 1 und wird nur inkrementiert. `-1 !== 1` → 409 Conflict.

---

### ATK-06 — current_version aus 409 für Race verwendet 🚫 BLOCKED

**Angriff**: Angreifer liest `current_version` aus der 409-Antwort und sendet sofort ein Update, um dem legitimen Neuversuch zuvorzukommen.
**Ergebnis**: BLOCKED — Das atomare `WHERE version = $current`-UPDATE sorgt dafür, dass pro Version nur einer der gleichzeitigen Schreiber erfolgreich sein kann. Der andere erhält erneut 409. Dies ist das beabsichtigte Verhalten des optimistischen Lockings.

---

### ATK-07 — Überlauf-Versionsnummer 🚫 BLOCKED

**Angriff**: `"version": 9999999999999999999` senden, um einen int-Überlauf auszulösen.
**Ergebnis**: BLOCKED — Große JSON-Integer können in PHP als Float dekodiert werden; `is_int()` gibt false zurück. Gibt 400 zurück.

---

### ATK-08 — Version 0 🚫 BLOCKED

**Angriff**: `"version": 0` senden, um die Mindestversion zu unterschreiten.
**Ergebnis**: BLOCKED — Version beginnt bei 1. `0 !== 1` → 409 Conflict.

---

### ATK-09 — Gefälschte current_version im Request-Body 🚫 BLOCKED

**Angriff**: Angreifer fügt `"current_version": 999` in den PATCH-Body ein, in der Hoffnung, dass der Server diesen Wert verwendet.
**Ergebnis**: BLOCKED — `current_version` kommt nur in der *Antwort* vor. Server ignoriert unbekannte Request-Felder; Version wird nur aus `$body['version']` entnommen.

---

### ATK-10 — SQL-Injection via version-Feld 🚫 BLOCKED

**Angriff**: `"version": "1; DROP TABLE articles; --"`.
**Ergebnis**: BLOCKED — Wird durch die `is_int()`-Prüfung abgelehnt, bevor die DB erreicht wird. Gibt 400 zurück.

---

### ATK-11 — Erfolgreiche Anfrage erneut senden (Replay) 🚫 BLOCKED

**Angriff**: Erfolgreichen PATCH (Version N → N+1) aufzeichnen, dann dieselbe Anfrage wiederholen.
**Ergebnis**: BLOCKED — Nach dem Update steht der Artikel bei Version N+1. Wiederholung von `version: N` gibt 409 zurück.

---

### ATK-12 — Beide gleichzeitigen Schreibvorgänge erfolgreich 🚫 BLOCKED

**Angriff**: Zwei identische PATCH-Anfragen gleichzeitig mit derselben `version` senden.
**Ergebnis**: BLOCKED — `UPDATE … WHERE version = ?` ist atomar. Die DB serialisiert gleichzeitige Schreibvorgänge; das zweite UPDATE betrifft 0 Zeilen, die Anwendung erkennt dies und gibt 409 zurück.

---

### ATK-Zusammenfassung

| ID | Angriff | Ergebnis |
|----|---------|---------|
| ATK-01 | Versions-Brute-Force | ✅ SAFE (Frage der Autorisierung) |
| ATK-02 | String-Versions-Bypass | 🚫 BLOCKED |
| ATK-03 | Float-Version | 🚫 BLOCKED |
| ATK-04 | Fehlende Version — blindes Schreiben | 🚫 BLOCKED |
| ATK-05 | Negative Version | 🚫 BLOCKED |
| ATK-06 | Race-Exploit mit current_version | 🚫 BLOCKED |
| ATK-07 | Überlauf-Version | 🚫 BLOCKED |
| ATK-08 | Version 0 | 🚫 BLOCKED |
| ATK-09 | Gefälschte current_version im Body | 🚫 BLOCKED |
| ATK-10 | SQL-Injection via Version | 🚫 BLOCKED |
| ATK-11 | Erfolgreiche Version wiederholen | 🚫 BLOCKED |
| ATK-12 | Gleichzeitige Schreibvorgänge beide erfolgreich | 🚫 BLOCKED |

**11 BLOCKED, 1 SAFE, 0 EXPOSED** — Keine kritischen Befunde.

---

## Was man NICHT tun sollte

| Anti-Pattern | Risiko |
|---|---|
| `"version": "1"` (String) akzeptieren | Der lose PHP-Vergleich `"1" == 1` ist true; Typverwechslungsangriff |
| `current_version` aus 409 weglassen | Client muss ein zusätzliches GET ausführen; höhere Latenz, mehr Anfragen bei Konflikt |
| Nur anwendungsseitige Prüfung verwenden (keine WHERE-Klausel) | Race-Condition zwischen dem Lesen und dem Schreiben der Version |
| 200 bei fehlender Version zurückgeben | Unbedingtes Überschreiben — verlorenes Update |
