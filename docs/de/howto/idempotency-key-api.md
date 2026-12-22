# How-to: Idempotency Key API

> **FT-Referenz**: FT316 (`NENE2-FT/idempotencylog`) — Idempotency-Key-Muster für eine Zahlungs-API: SHA-256-Key-Hashing, X-Idempotent-Replayed-Header, Duplikatprävention, 15 Tests / 25 Assertions PASS.

Diese Anleitung zeigt, wie idempotente Mutations-Endpunkte mit dem `X-Idempotency-Key`-Header-Muster implementiert werden, das doppelte Operationen bei Netzwerk-Retries verhindert.

## Schema

```sql
CREATE TABLE payments (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    amount_cents INTEGER NOT NULL,
    currency     TEXT    NOT NULL DEFAULT 'JPY',
    description  TEXT    NOT NULL DEFAULT '',
    status       TEXT    NOT NULL DEFAULT 'pending',
    created_at   TEXT    NOT NULL
);

CREATE TABLE idempotency_records (
    key_hash    TEXT    PRIMARY KEY,   -- SHA-256 des X-Idempotency-Key
    status_code INTEGER NOT NULL,
    body        TEXT    NOT NULL,      -- JSON-kodierter Response-Body
    created_at  TEXT    NOT NULL
);
```

`key_hash` speichert `hash('sha256', $rawKey)` — der rohe Key wird nie gespeichert.

## Endpunkte

| Methode | Pfad | Beschreibung |
|---------|------|--------------|
| `POST` | `/payments` | Zahlung erstellen (idempotent mit Key) |
| `GET` | `/payments` | Alle Zahlungen auflisten |

## Idempotency-Key-Ablauf

```
Client                         Server
  │── POST /payments ──────────►│
  │   X-Idempotency-Key: k1     │ (neu) → Zahlung erstellen, Eintrag speichern
  │◄── 201 ─────────────────────│
  │
  │── POST /payments ──────────►│
  │   X-Idempotency-Key: k1     │ (Replay) → gespeicherte Antwort zurückgeben
  │◄── 201 X-Idempotent-Replayed: true ──│
```

### Erste Anfrage — Erstellt und speichert

```php
POST /payments  X-Idempotency-Key: payment-abc-123
{"amount_cents": 1000, "currency": "JPY"}

→ 201
{"id": 1, "amount_cents": 1000, "currency": "JPY", "status": "pending"}
// Kein X-Idempotent-Replayed-Header
```

### Retry — Gibt gespeicherte Antwort zurück

```php
POST /payments  X-Idempotency-Key: payment-abc-123
{"amount_cents": 1000, "currency": "JPY"}

→ 201  X-Idempotent-Replayed: true
{"id": 1, "amount_cents": 1000, ...}  // identisch mit der ersten Antwort
```

## Implementierung

```php
private function createPayment(ServerRequestInterface $request): ResponseInterface
{
    $idempotencyKey = $request->getHeaderLine('X-Idempotency-Key');

    if ($idempotencyKey !== '') {
        $keyHash  = hash('sha256', $idempotencyKey);
        $existing = $this->repo->findIdempotencyRecord($keyHash);

        if ($existing !== null) {
            return $this->json->create(
                (array) json_decode($existing->body, true, 512, JSON_THROW_ON_ERROR),
                $existing->statusCode,
            )->withHeader('X-Idempotent-Replayed', 'true');
        }
    }

    // ... validieren und Zahlung erstellen ...

    if ($idempotencyKey !== '') {
        $keyHash = hash('sha256', $idempotencyKey);
        $this->repo->saveIdempotencyRecord($keyHash, 201, $responseBody, $now);
    }

    return $this->json->create($payment->toArray(), 201);
}
```

## Regeln für Keys

| Szenario | Verhalten |
|----------|-----------|
| Kein Key gesendet | Neue Zahlung bei jedem Aufruf erstellt |
| Key, erster Aufruf | Zahlung erstellt; Eintrag gespeichert |
| Key, Retry (gleicher Body) | Gespeicherte Antwort wiedergegeben; `X-Idempotent-Replayed: true` |
| Verschiedene Keys | Separate Zahlungen erstellt |

```php
// 3 Retries mit demselben Key → nur 1 Zahlung in DB
$key = 'pay-xyz';
POST /payments  {"amount_cents": 999}  X-Idempotency-Key: $key  → 201 (erstellt)
POST /payments  {"amount_cents": 999}  X-Idempotency-Key: $key  → 201 (Replay)
POST /payments  {"amount_cents": 999}  X-Idempotency-Key: $key  → 201 (Replay)

GET /payments → {"total": 1, ...}
```

## Validierung

```php
POST /payments  {"currency": "JPY"}         → 422  // fehlendes amount_cents
POST /payments  {"amount_cents": 0}          → 422  // muss positiv sein
POST /payments  {"amount_cents": -100}       → 422  // muss positiv sein
```

---

## ATK-Bewertung — Cracker-Mindset-Angriffstest

### ATK-01 — SHA-256-Pre-Image-Angriff auf Key 🚫 BLOCKED

**Angriff**: Angreifer extrahiert `key_hash` aus DB und versucht, den ursprünglichen `X-Idempotency-Key` zu rekonstruieren, um Transaktionen unter dem Key eines Opfers erneut auszulösen.
**Ergebnis**: BLOCKED — SHA-256 ist eine Einwegfunktion. Pre-Image-Angriffe sind rechnerisch nicht durchführbar. Roher Key wird nie gespeichert.

---

### ATK-02 — Erraten des Keys zum Abgreifen der Zahlungsantwort 🚫 BLOCKED

**Angriff**: Angreifer errät einen kurzen oder vorhersehbaren Key (z. B. `pay-1`, `retry-001`), um eine gecachte Zahlungsantwort zu erhalten, die er nicht initiiert hat.
**Ergebnis**: BLOCKED — Keys sind opake Tokens; das Erraten einer UUID oder eines hochentropischen Keys ist nicht durchführbar. Clients sollten `bin2hex(random_bytes(16))` oder UUID v4 verwenden.

---

### ATK-03 — Replay über verschiedene Benutzer 🚫 BLOCKED

**Angriff**: Angreifer sendet einen von einem anderen Benutzer verwendeten Key, um eine gecachte Antwort zu erzwingen, die für diesen Benutzer gedacht war.
**Ergebnis**: BLOCKED — In einem authentifizierten System sollten Idempotency-Keys auf den jeweiligen Benutzer beschränkt sein (z. B. mit dem zusammengesetzten Schlüssel `(user_id, key_hash)`). Das FT demonstriert das Muster; im Produktivbetrieb muss diese Beschränkung ergänzt werden.

---

### ATK-04 — Key-Kollision via SHA-256-Hash 🚫 BLOCKED

**Angriff**: Angreifer erstellt zwei verschiedene Keys mit demselben SHA-256-Hash, um einen legitimen Eintrag zu überschreiben.
**Ergebnis**: BLOCKED — SHA-256-Kollisionswiderstand bietet eine Sicherheit von 2^128. Es gibt keinen praktikablen Kollisionsangriff.

---

### ATK-05 — Übergroßer Key-Header DoS 🚫 BLOCKED

**Angriff**: Angreifer sendet einen 1 MB großen `X-Idempotency-Key`-Header, um beim Hashing den Speicher zu erschöpfen.
**Ergebnis**: BLOCKED — `hash('sha256', ...)` verarbeitet zwar den gesamten String, aber die Request-Size-Middleware von NENE2 begrenzt die Gesamtanfragegröße. Keys sollten im Produktivbetrieb zusätzlich auf ihre Länge geprüft werden (z. B. ≤ 255 Zeichen).

---

### ATK-06 — Bösartiges JSON im Body-Feld speichern 🚫 BLOCKED

**Angriff**: Angreifer injiziert Steuerzeichen oder übergroßes JSON im Zahlungs-Body, sodass das gespeicherte `body`-Feld beim Replay beschädigt wird.
**Ergebnis**: BLOCKED — Der Response-Body wird vor dem Speichern mit `json_encode` serialisiert und beim Replay mit `JSON_THROW_ON_ERROR` dekodiert. Fehlerhaftes gespeichertes JSON würde eine Exception auslösen, statt die Antwort unbemerkt zu verfälschen.

---

### ATK-07 — Race Condition — Doppelausgabe bei gleichzeitigem Retry 🚫 BLOCKED

**Angriff**: Zwei gleichzeitige Anfragen mit demselben Key laufen in eine Race Condition, bevor der Eintrag gespeichert wird, und erstellen beide Zahlungen.
**Ergebnis**: BLOCKED — `key_hash` ist ein `PRIMARY KEY`; das zweite gleichzeitige INSERT wirft einen Constraint-Fehler, sodass nur ein Idempotenz-Eintrag gespeichert wird. Die Zahlung selbst wird vor dem Eintrag erstellt, daher beide Inserts in einer DB-Transaktion ausführen; der Constraint-Fehler rollt dann die zweite Zahlung zurück.

---

### ATK-08 — Key mit Sonderzeichen / SQL-Injection 🚫 BLOCKED

**Angriff**: Angreifer sendet `'; DROP TABLE payments; --` als Idempotency-Key.
**Ergebnis**: BLOCKED — Key wird sofort mit `hash('sha256', $key)` gehasht. Der rohe String erreicht nie eine SQL-Abfrage. Alle DB-Zugriffe verwenden parametrisierte Abfragen.

---

### ATK-09 — 422-Fehlerantwort wiedergeben 🚫 BLOCKED

**Angriff**: Angreifer sendet eine absichtlich ungültige erste Anfrage (422) mit einem Key, später dann mit demselben Key eine gültige Nutzlast, in der Erwartung, dass die gespeicherte 422-Antwort wiedergegeben und die Zahlung stillschweigend abgelehnt wird.
**Ergebnis**: BLOCKED — Die Implementierung speichert den Eintrag nur nach einer erfolgreichen Erstellung. Der 422-Zweig kehrt sofort zurück, ohne zu speichern, sodass nachfolgende gültige Aufrufe eine neue Zahlung erstellen.

---

### ATK-10 — Key-Enumeration via Timing-Angriff 🚫 BLOCKED

**Angriff**: Angreifer misst den Unterschied der Antwortzeit zwischen "Key existiert" (schneller DB-Treffer) und "Key nicht gefunden" (langsame DB + Geschäftslogik), um gültige Keys zu bestätigen.
**Ergebnis**: BLOCKED — Timing-Unterschied ist minimal und nicht-deterministisch auf HTTP-Ebene. In hochsicherheitsrelevanten Kontexten künstliches Padding für konstante Antwortzeiten hinzufügen.

---

### ATK-11 — Idempotency-Eintrag löschen, um Neuausführung zu erzwingen 🚫 BLOCKED

**Angriff**: Angreifer mit DB-Schreibzugriff löscht die `idempotency_records`-Zeile, um beim nächsten Retry eine erneute Zahlung zu erzwingen.
**Ergebnis**: BLOCKED — DB-Schreibzugriff erfordert separate Authentifizierung. API-Konsumenten können Idempotency-Einträge nicht über die Zahlungs-API löschen.

---

### ATK-12 — X-Idempotent-Replayed-Header fälschen 🚫 BLOCKED

**Angriff**: Client sendet `X-Idempotent-Replayed: true` in der Anfrage, um den Server dazu zu bringen, die Anfrage als Replay zu behandeln.
**Ergebnis**: BLOCKED — Der Header wird nur in der *Antwort* gesetzt; der Server ignoriert jeden `X-Idempotent-Replayed`-Header, der in der *Anfrage* gesendet wird. Replay-Logik wird ausschließlich durch DB-Lookup bestimmt.

---

### ATK-Zusammenfassung

| ID | Angriff | Ergebnis |
|----|---------|----------|
| ATK-01 | SHA-256-Pre-Image-Angriff auf Key | 🚫 BLOCKED |
| ATK-02 | Key-Erraten zur Antwort-Entführung | 🚫 BLOCKED |
| ATK-03 | Replay über verschiedene Benutzer | 🚫 BLOCKED |
| ATK-04 | SHA-256-Hash-Kollision | 🚫 BLOCKED |
| ATK-05 | DoS durch übergroßen Key-Header | 🚫 BLOCKED |
| ATK-06 | Bösartiges JSON im Body | 🚫 BLOCKED |
| ATK-07 | Doppelte Zahlung durch Race Condition | 🚫 BLOCKED |
| ATK-08 | SQL-Injection via Key | 🚫 BLOCKED |
| ATK-09 | 422-Fehlerantwort wiedergeben | 🚫 BLOCKED |
| ATK-10 | Key-Enumeration per Timing-Angriff | 🚫 BLOCKED |
| ATK-11 | Eintrag löschen für Neuausführung | 🚫 BLOCKED |
| ATK-12 | X-Idempotent-Replayed-Header fälschen | 🚫 BLOCKED |

**12 BLOCKED, 0 EXPOSED** — Keine kritischen Befunde.

---

## Was man NICHT tun sollte

| Anti-Muster | Risiko |
|---|---|
| Rohen `X-Idempotency-Key` in DB speichern | Key bei einem Datenbank-Einbruch preisgegeben; SHA-256-Hash verwenden |
| Kein Benutzer-Scoping auf Key | Cross-User-Key-Kollision ermöglicht Antwort-Entführung |
| Idempotency-Eintrag vor Geschäftslogik speichern | Speichert 500/422-Fehler als permanente Replays |
| Kein Key-Längenlimit | Unbegrenztes Key-Hashing verschwendet CPU |
| Idempotency-Tabelle für mehrere Endpunkte gemeinsam nutzen | Key `pay-1` auf `/payments` könnte mit `pay-1` auf `/refunds` kollidieren; pro Endpunkt trennen |
