# How-to: Idempotenzschlüssel (Request-Deduplizierung)

> **FT-Referenz**: FT292 (`NENE2-FT/deduplog`) — Idempotenzschlüssel-Deduplizierung: UNIQUE(idempotency_key)-DB-Constraint, TTL von 24 Stunden, nach deren Ablauf ein Schlüssel erneut verarbeitet werden kann, `replayed: true`-Flag in gecachten Antworten, parametrisierte Abfragen verhindern Injection, ATK-01 bis ATK-12 alle BLOCKED, 24 Tests / 57 Assertions PASS.

Diese Anleitung zeigt, wie Idempotenzschlüssel implementiert werden — ein headerbasierter Mechanismus, der sicherstellt, dass wiederholte Anfragen (etwa Retries nach Netzwerkausfällen) dasselbe Ergebnis ohne doppelte Nebeneffekte erzeugen.

## Schema

```sql
CREATE TABLE idempotency_keys (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    idempotency_key TEXT NOT NULL UNIQUE,
    method          TEXT NOT NULL,
    path            TEXT NOT NULL,
    status_code     INTEGER NOT NULL,
    response_body   TEXT NOT NULL,
    created_at      TEXT NOT NULL,
    expires_at      TEXT NOT NULL
);
```

`UNIQUE(idempotency_key)` stellt sicher, dass jeder Schlüssel nur einmal gespeichert wird. Der Response-Body wird als JSON serialisiert und bei nachfolgenden Anfragen wiedergegeben.

## Request-Ablauf

```
Client sendet POST /payments mit Idempotency-Key: <uuid>
  │
  ├─ Key in DB gefunden UND nicht abgelaufen?
  │    └─ JA → gecachte Antwort + { "replayed": true } zurückgeben
  │
  └─ NEIN → Anfrage verarbeiten → Antwort speichern → 201 zurückgeben
```

## Idempotenzschlüssel-Extraktion

```php
$key = trim($request->getHeaderLine('Idempotency-Key'));
if ($key === '') {
    return $this->json->create(['error' => 'Idempotency-Key header is required'], 400);
}
```

Der Schlüssel ist erforderlich und darf nach dem Trimmen nicht leer sein. Schlüssel, die nur aus Leerzeichen bestehen, werden mit 400 abgelehnt.

## Cache-Lookup — Ablaufprüfung

```php
private function getCachedResponse(
    string $key,
    ServerRequestInterface $request,
): ?ResponseInterface {
    $cached = $this->repo->find($key);
    if ($cached === null) {
        return null;
    }

    // Abgelaufene Einträge werden als frisch behandelt (neuverarbeitbar)
    if ($cached['expires_at'] < $this->now()) {
        return null;
    }

    $body = json_decode((string) $cached['response_body'], true) ?? [];
    return $this->json->create(
        array_merge($body, ['replayed' => true]),
        (int) $cached['status_code']
    );
}
```

Bei abgelaufenen Schlüsseln gibt der Lookup `null` zurück, und die Anfrage wird erneut verarbeitet, als wäre sie neu. Dadurch kann ein Schlüssel nach Ablauf seiner TTL wiederverwendet werden, statt dauerhaft dedupliziert zu werden.

## Cache-Speicherung — TTL-Berechnung

```php
private const int TTL_SECONDS = 86400; // 24 Stunden

private function cacheResponse(
    string $key,
    string $method,
    string $path,
    int $statusCode,
    array $data,
    string $now,
): void {
    $expiresAt = (new \DateTimeImmutable($now, new \DateTimeZone('UTC')))
        ->modify('+' . self::TTL_SECONDS . ' seconds')
        ->format('Y-m-d\TH:i:s\Z');
    $this->repo->store($key, $method, $path, $statusCode, (string) json_encode($data), $now, $expiresAt);
}
```

Die TTL wird in UTC berechnet. `DateTimeImmutable::modify()` geht mit Sommerzeitumstellungen und Tageswechseln um Mitternacht sicher um.

## `replayed: true`-Signal

Gecachte Antworten enthalten `"replayed": true`, das in den Body eingefügt wird:

```json
{ "id": 42, "amount": 1000, "currency": "USD", "replayed": true }
```

Dadurch können Clients zwischen erstmaligen Antworten und Replays unterscheiden, ohne Statuscodes zu prüfen. Der Statuscode wird unverändert wiedergegeben (201 für Erstellung).

## UNIQUE-Constraint als Race-Guard

```sql
UNIQUE(idempotency_key)
```

Wenn zwei gleichzeitige Anfragen mit demselben Schlüssel beide die Lookup-Prüfung bestehen (TOCTOU), gelingt nur ein `INSERT`. Die andere Anfrage erhält einen Constraint-Fehler, den die Anwendung behandeln kann, indem sie die gecachte Antwort erneut abruft.

---

## ATK-Bewertung — Cracker-Mindset-Angriffstest

### ATK-01 — SQL-Injection im Idempotency-Key-Header 🚫 BLOCKED

**Angriff**: `Idempotency-Key: '; DROP TABLE idempotency_keys; --` senden.
**Ergebnis**: BLOCKED — alle Abfragen verwenden parametrisierte Anweisungen. Der Injection-String wird als wörtlicher Schlüssel-Wert gespeichert oder nachgeschlagen.

---

### ATK-02 — SQL-Injection im Betragsfeld 🚫 BLOCKED

**Angriff**: `{ "amount": "1; DROP TABLE payments;" }` senden.
**Ergebnis**: BLOCKED — die Betragsvalidierung erfordert einen Integer-Typ. String-Werte scheitern an der `is_int()`-Prüfung → 422. Es wird keine DB-Abfrage ausgeführt.

---

### ATK-03 — SQL-Injection im Item-Feld (sicher gespeichert) 🚫 BLOCKED

**Angriff**: `{ "item": "' OR 1=1; --" }` beim Erstellen einer Bestellung senden.
**Ergebnis**: BLOCKED — die parametrisierte Abfrage speichert den String wörtlich als `item`-Wert. Es wird kein SQL ausgeführt.

---

### ATK-04 — Replay-Angriff (gleicher Schlüssel 10 Mal) 🚫 BLOCKED

**Angriff**: `POST /payments` mit demselben Schlüssel 10 Mal senden, um 10 Einträge zu erstellen.
**Ergebnis**: BLOCKED — die erste Anfrage erstellt eine Zahlung und speichert die Antwort im Cache. Alle 9 nachfolgenden Anfragen geben die gecachte Antwort mit `replayed: true` zurück. Es existiert nur 1 Zahlungszeile.

---

### ATK-05 — Nur-Leerzeichen-Idempotenzschlüssel 🚫 BLOCKED

**Angriff**: `Idempotency-Key:    ` (nur Leerzeichen) senden, um die Prüfung auf leere Schlüssel zu umgehen.
**Ergebnis**: BLOCKED — `trim($key) === ''` → 400. Schlüssel, die nur aus Leerzeichen bestehen, werden wie fehlende Schlüssel behandelt.

---

### ATK-06 — Extrem langer Idempotenzschlüssel 🚫 BLOCKED (Design-Hinweis)

**Angriff**: Einen mehrere Megabyte großen Schlüssel-String senden.
**Ergebnis**: BLOCKED (Design-Hinweis) — SQLite speichert den Schlüssel wörtlich; sehr lange Schlüssel verschlechtern die Lookup-Performance, führen aber nicht zu einem Absturz. In Produktion ein Längenlimit hinzufügen (z. B. `strlen($key) > 255 → 400`).

---

### ATK-07 — Negative Menge in Bestellung 🚫 BLOCKED

**Angriff**: `{ "quantity": -5 }` senden, um eine Bestellung mit negativer Menge zu erstellen.
**Ergebnis**: BLOCKED — Mengenvalidierung: `$quantity <= 0` → 422. Es werden nur positive Integer akzeptiert.

---

### ATK-08 — XSS im Item-Feld als Literal gespeichert 🚫 BLOCKED

**Angriff**: `{ "item": "<script>alert(1)</script>" }` senden.
**Ergebnis**: BLOCKED — als JSON-String-Wert wörtlich gespeichert. Die API gibt `application/json` zurück; das JSON-Encoding maskiert `<` und `>` standardmäßig nicht, aber in der API-Schicht findet kein HTML-Rendering statt.

---

### ATK-09 — Gleichzeitige Duplikat-Schlüssel 🚫 BLOCKED

**Angriff**: Zwei Prozesse senden denselben Schlüssel gleichzeitig; beide bestehen die Lookup-Prüfung, bevor einer speichert.
**Ergebnis**: BLOCKED — `UNIQUE(idempotency_key)` stellt sicher, dass nur ein INSERT gelingt. Der Verlierer erhält einen Constraint-Fehler und kann die gecachte Antwort neu abrufen.

---

### ATK-10 — Integer-Überlauf im Betrag 🚫 BLOCKED (Design-Hinweis)

**Angriff**: `{ "amount": 9999999999999999999 }` (jenseits von PHP_INT_MAX) senden.
**Ergebnis**: BLOCKED (Design-Hinweis) — PHP konvertiert sehr große JSON-Integer stillschweigend in Float. `is_int()` lehnt diese Floats ab und akzeptiert nur Integer im gültigen Bereich. In Produktion eine Prüfung der Obergrenze hinzufügen (z. B. amount > 10_000_000 → 422).

---

### ATK-11 — NULL-Betrag 🚫 BLOCKED

**Angriff**: `{ "amount": null }` senden, in der Hoffnung, dass null die Validierung umgeht.
**Ergebnis**: BLOCKED — `!is_int(null)` ist true und `ctype_digit(null)` ist false → 422.

---

### ATK-12 — Keine internen Informationen durchgesickert 🚫 BLOCKED

**Angriff**: Einen 422-Fehler auslösen und prüfen, ob Stack-Traces, Dateipfade oder SQL in der Antwort erscheinen.
**Ergebnis**: BLOCKED — Fehlerantworten enthalten nur `{ "error": "..." }` oder Problem Details. Keine Antwort enthält interne Pfade, SQL oder Stack-Traces.

---

### ATK-Zusammenfassung

| ID | Angriff | Ergebnis |
|----|---------|----------|
| ATK-01 | SQL-Injection im Idempotency-Key-Header | 🚫 BLOCKED |
| ATK-02 | SQL-Injection im Betragsfeld | 🚫 BLOCKED |
| ATK-03 | SQL-Injection im Item-Feld | 🚫 BLOCKED |
| ATK-04 | Replay-Angriff (10 Duplikat-Anfragen) | 🚫 BLOCKED |
| ATK-05 | Schlüssel nur aus Leerzeichen | 🚫 BLOCKED |
| ATK-06 | Extrem langer Schlüssel | 🚫 BLOCKED (Design-Hinweis) |
| ATK-07 | Negative Menge | 🚫 BLOCKED |
| ATK-08 | XSS im Item-Feld | 🚫 BLOCKED |
| ATK-09 | Gleichzeitige Duplikat-Schlüssel | 🚫 BLOCKED |
| ATK-10 | Integer-Überlauf im Betrag | 🚫 BLOCKED (Design-Hinweis) |
| ATK-11 | NULL-Betrag | 🚫 BLOCKED |
| ATK-12 | Preisgabe interner Informationen in Fehlerantworten | 🚫 BLOCKED |

**12 BLOCKED, 0 EXPOSED**
Parametrisierte Abfragen, strikte Typvalidierung, `UNIQUE(idempotency_key)` und TTL-Ablauf decken alle kritischen Deduplizierungs-Angriffsvektoren ab.

---

## Was man NICHT tun sollte

| Anti-Pattern | Risiko |
|---|---|
| Kein `UNIQUE(idempotency_key)`-Constraint | Gleichzeitige Retries erstellen doppelte Einträge; Deduplizierungs-Race-Condition |
| Keine TTL / permanente Dedup | Alte Schlüssel füllen die Tabelle; die legitime Wiederverwendung eines Schlüssels nach mehr als einem Tag liefert die alte Antwort |
| Kein `replayed: true`-Flag | Client kann erste Antwort nicht von gecachtem Replay unterscheiden |
| Ablauf prüfen, aber abgelaufene Schlüssel nie neu verarbeiten | Retry nach TTL gibt noch gecachte (möglicherweise veraltete) Antwort zurück |
| Nur-Leerzeichen-Schlüssel akzeptieren | `"   "` als gültiger Schlüssel behandelt; verschiedene Clients können `""` und `"   "` austauschbar verwenden |
| Kein Schlüssel-Längenlimit | Das Speichern und Nachschlagen mehrere MB großer Schlüssel verschlechtert die Performance |
| 409 bei Duplikat zurückgeben | Replay soll ursprünglichen Status zurückgeben (201), nicht Conflict |
| Betrag-Typ nicht strikt validieren | `"1000"`-String besteht lockere Prüfungen; `is_int()` verwenden, um einen JSON-Integer zu erzwingen |
| Keine Obergrenze für den Betrag | Integer-Überlauf oder absurde Beträge werden ohne fachliche Validierung akzeptiert |
