# How-to: Idempotenzschlüssel-Muster

> **FT-Referenz**: FT276 (`NENE2-FT/csrflog`) — Idempotency-Key-Header für zustandsändernde Anfragen: UNIQUE-DB-Constraint, Replay gibt ursprüngliches Ergebnis zurück (200), Body-Änderungen beim Replay werden ignoriert, Race-Condition durch Abfangen der DatabaseConstraintException behandelt, 15 Tests / 30 Assertions PASS.
>
> **ATK-Bewertung**: ATK-01 bis ATK-12 am Ende dieses Dokuments enthalten.

Verhindern, dass Wiederholungsversuche nach Netzwerkfehlern doppelte Bestellungen oder andere Ressourcen erzeugen, indem Clients bei jeder zustandsändernden Anfrage einen `Idempotency-Key`-Header mitschicken müssen.

## Warum das wichtig ist

Wenn ein Client `POST /orders` sendet und die Netzwerkverbindung abbricht, bevor die Antwort eintrifft, wird er es in der Regel erneut versuchen. Ohne Idempotenz erstellt dieser Wiederholungsversuch eine zweite Bestellung. Mit einem `Idempotency-Key` kann der Server den Wiederholungsversuch erkennen und stattdessen das ursprüngliche Ergebnis zurückgeben.

Stripe und viele andere Produktions-APIs verwenden genau dieses Muster.

## Schema

Der Idempotenzschlüssel-Spalte einen `UNIQUE`-Constraint hinzufügen. Dieser einzelne Constraint behandelt die unten beschriebene Race-Condition.

```sql
CREATE TABLE orders (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    idempotency_key  TEXT    NOT NULL UNIQUE,
    item             TEXT    NOT NULL,
    quantity         INTEGER NOT NULL,
    total_price      REAL    NOT NULL,
    created_at       TEXT    NOT NULL
);
```

## Handler-Implementierung

```php
// 1. Header lesen und validieren
$key = trim($request->getHeaderLine('Idempotency-Key'));
if ($key === '') {
    return $problems->create(
        $request,
        'missing-idempotency-key',
        'Idempotency-Key header is required for this endpoint.',
        [],
        422,
    );
}

// 2. Auf vorhandenen Eintrag prüfen (Replay-Pfad)
$existing = $repo->findByIdempotencyKey($key);
if ($existing !== null) {
    return $json->create($existing->toArray(), 200); // Replay — Original mit 200 zurückgeben
}

// 3. Request-Body validieren
$body = json_decode((string) $request->getBody(), true);
// ... Felder validieren ...

// 4. Erstellen — UNIQUE-Constraint behandelt die Race-Condition
try {
    $order = $repo->create($key, $item, $quantity, $totalPrice);
    return $json->create($order->toArray(), 201);
} catch (DatabaseConstraintException) {
    // Eine andere Anfrage mit demselben Schlüssel hat das Rennen gewonnen — deren Ergebnis zurückgeben
    $existing = $repo->findByIdempotencyKey($key);
    if ($existing !== null) {
        return $json->create($existing->toArray(), 200);
    }
    return $problems->create($request, 'conflict', 'Conflict.', [], 409);
}
```

## Repository

```php
public function findByIdempotencyKey(string $key): ?Order
{
    $row = $this->executor->fetchOne(
        'SELECT * FROM orders WHERE idempotency_key = ?',
        [$key],
    );
    return $row !== null ? Order::fromRow($row) : null;
}

public function create(string $key, string $item, int $quantity, float $totalPrice): Order
{
    // Wirft DatabaseConstraintException bei UNIQUE-Verletzung (Race-Condition)
    $this->executor->insert(
        'INSERT INTO orders (idempotency_key, item, quantity, total_price, created_at) VALUES (?, ?, ?, ?, ?)',
        [$key, $item, $quantity, $totalPrice, (new \DateTimeImmutable())->format(\DateTimeInterface::ATOM)],
    );
    // ...
}
```

## Designentscheidungen

### Replay gibt 200 zurück, nicht 201

Die zweite Anfrage ist ein Replay, keine Erstellung. `200 OK` teilt dem Client mit, dass diese Anfrage bereits verarbeitet wurde, ohne den Eindruck zu erwecken, dass eine neue Ressource erstellt wurde.

### Replay ignoriert den Body

Wenn der Client denselben `Idempotency-Key` mit einem anderen Body sendet, wird das **ursprüngliche** Ergebnis zurückgegeben. Der Server behandelt einen übereinstimmenden Schlüssel als Beweis dafür, dass die Anfrage bereits verarbeitet wurde, unabhängig davon, was im Body steht.

```
POST /orders  Idempotency-Key: uuid-abc  body: {quantity: 1, price: 9.99}
→ 201 Created  {id: 1, quantity: 1}

POST /orders  Idempotency-Key: uuid-abc  body: {quantity: 99, price: 0.01}
→ 200 OK  {id: 1, quantity: 1}   ← ursprüngliche Bestellung, Body ignoriert
```

Das ist beabsichtigt. Wenn der Client eine wirklich andere Ressource erstellen möchte, muss er einen neuen Schlüssel verwenden.

### UNIQUE-Constraint als Race-Condition-Schutz

Zwei gleichzeitige Anfragen mit demselben Schlüssel konkurrieren. Der `UNIQUE`-Constraint der DB stellt sicher, dass nur ein INSERT erfolgreich ist. Der Verlierer fängt `DatabaseConstraintException` ab und ruft die Zeile des Gewinners ab.

## Was Clients als Schlüssel verwenden sollten

UUID v4 ist die gebräuchlichste Wahl. Der Client generiert den Schlüssel vor dem Senden der Anfrage und speichert ihn lokal, damit er die Anfrage bei Bedarf mit demselben Schlüssel wiederholen kann.

```js
// Client-seitig (JavaScript)
const key = crypto.randomUUID();
const response = await fetch('/orders', {
    method: 'POST',
    headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': key,
    },
    body: JSON.stringify({ item: 'Widget', quantity: 1, price: 9.99 }),
});
```

## Header lesen

PSR-7-Header-Namen sind case-insensitive. `getHeaderLine('Idempotency-Key')`, `getHeaderLine('idempotency-key')` und `getHeaderLine('IDEMPOTENCY-KEY')` geben alle denselben Wert zurück. NENE2 verwendet Nyholm/PSR-7, das dies korrekt implementiert.

---

## ATK-Bewertung — Cracker-Mindset-Angriffstest

### ATK-01 — Idempotenzschlüssel weglassen, um Duplikatprüfung zu umgehen 🚫 BLOCKED

**Angriff**: `POST /orders` ohne den `Idempotency-Key`-Header senden.
**Ergebnis**: BLOCKED — `trim($request->getHeaderLine('Idempotency-Key')) === ''` → 422 mit dem Problem Detail `missing-idempotency-key`. Es wird keine Bestellung erstellt.

---

### ATK-02 — Leeren Idempotenzschlüssel senden 🚫 BLOCKED

**Angriff**: `Idempotency-Key: ` (nur Leerzeichen) senden.
**Ergebnis**: BLOCKED — `trim()` reduziert Strings, die nur aus Leerzeichen bestehen, auf `''` → derselbe 422-Fehler wie bei ATK-01.

---

### ATK-03 — Replay mit geändertem Body, um Bestellungsinhalt zu ändern 🚫 BLOCKED

**Angriff**: `POST /orders` mit Schlüssel `uuid-abc` und `{quantity: 1}` senden. Beim Replay denselben Schlüssel mit `{quantity: 99}` verwenden.
**Ergebnis**: BLOCKED — der Server findet die vorhandene Zeile über `idempotency_key` und gibt sie sofort zurück, bevor der Body gelesen wird. Der neue Body wird nie verarbeitet.

---

### ATK-04 — Zwei Bestellungen mit unterschiedlichen Schlüsseln erstellen ✅ SAFE (beabsichtigt)

**Angriff**: Zwei verschiedene `Idempotency-Key`-Werte verwenden, um legitim zwei Bestellungen zu erstellen.
**Ergebnis**: SAFE (by design) — verschiedene Schlüssel sind verschiedene Anfragen. Beide Bestellungen werden erstellt. Dies ist das beabsichtigte Verhalten: Idempotenz gilt pro Schlüssel, nicht pro Body.

---

### ATK-05 — Race-Condition: zwei gleichzeitige Anfragen mit demselben Schlüssel 🚫 BLOCKED

**Angriff**: Zwei identische Anfragen gleichzeitig senden, bevor eine davon abgeschlossen ist.
**Ergebnis**: BLOCKED — beide Anfragen passieren die `findByIdempotencyKey`-Prüfung (noch keine vorhandene Zeile), aber nur ein INSERT gelingt. Der Verlierer fängt `DatabaseConstraintException` ab, ruft die Zeile des Gewinners ab und gibt sie mit 200 zurück. Der UNIQUE-Constraint ist der Race-Schutz.

---

### ATK-06 — Injection einer negativen Menge 🚫 BLOCKED

**Angriff**: `{item: "widget", quantity: -1, price: 9.99}` mit einem gültigen Schlüssel senden.
**Ergebnis**: BLOCKED — `if ($quantity <= 0)` → 422 Validierungsfehler. Es wird keine Bestellung erstellt.

---

### ATK-07 — Injection der Menge 0 🚫 BLOCKED

**Angriff**: `{item: "widget", quantity: 0, price: 9.99}` senden.
**Ergebnis**: BLOCKED — gleiche `quantity <= 0`-Prüfung → 422.

---

### ATK-08 — Fehlende Pflichtfelder im Body 🚫 BLOCKED

**Angriff**: `{quantity: 1}` ohne `item`-Feld senden.
**Ergebnis**: BLOCKED — `if ($item === '')` → 422 Validierungsfehler.

---

### ATK-09 — CSRF über ursprungsübergreifende Browser-Anfrage 🚫 BLOCKED (Design)

**Angriff**: Eine bösartige Website sendet aus dem Browser eine ursprungsübergreifende `POST /orders`-Anfrage.
**Ergebnis**: BLOCKED (by design) — JSON-APIs erfordern `Content-Type: application/json`. Browser-CSRF-Angriffe können über `<form>` nur formularkodierte oder Nur-Text-Bodys ohne Preflight senden. Ein JSON-Body löst einen CORS-Preflight aus; die CORS-Richtlinie des Servers entscheidet, ob ursprungsübergreifende Schreibvorgänge erlaubt sind. Zusätzlich bietet der verpflichtende benutzerdefinierte Header `Idempotency-Key` einen zweiten Schutz, da auch eine ursprungsübergreifende Anfrage mit einem benutzerdefinierten Header einen Preflight auslöst.

---

### ATK-10 — Injection eines negativen Preises 🚫 BLOCKED

**Angriff**: `{item: "widget", quantity: 1, price: -100.0}` senden.
**Ergebnis**: BLOCKED — `if ($price < 0)` → 422 Validierungsfehler.

---

### ATK-11 — Typumwandlung der Menge (Float/String) 🚫 BLOCKED

**Angriff**: `{quantity: "1"}` oder `{quantity: 1.5}` (String oder Float) senden.
**Ergebnis**: BLOCKED — `is_int($body['quantity'])` lehnt Strings und Floats ab; `1.5` ist ein Float → 422.

---

### ATK-12 — SQL-Injection über Idempotenzschlüssel 🚫 BLOCKED

**Angriff**: `Idempotency-Key: '; DROP TABLE orders; --` senden.
**Ergebnis**: BLOCKED — der Schlüssel wird nur in parametrisierten Abfragen verwendet (`WHERE idempotency_key = ?`). SQL-Injection über den Header-Wert ist nicht möglich.

---

### ATK-Zusammenfassung

| ID | Angriff | Ergebnis |
|----|---------|----------|
| ATK-01 | Fehlender Idempotenzschlüssel | 🚫 BLOCKED |
| ATK-02 | Leerer oder nur aus Leerzeichen bestehender Schlüssel | 🚫 BLOCKED |
| ATK-03 | Replay mit geändertem Body | 🚫 BLOCKED |
| ATK-04 | Verschiedene Schlüssel = verschiedene Bestellungen | ✅ SAFE (beabsichtigt) |
| ATK-05 | Race-Condition bei gleichem Schlüssel | 🚫 BLOCKED |
| ATK-06 | Negative Menge | 🚫 BLOCKED |
| ATK-07 | Menge 0 | 🚫 BLOCKED |
| ATK-08 | Fehlende Body-Felder | 🚫 BLOCKED |
| ATK-09 | CSRF über ursprungsübergreifenden POST | 🚫 BLOCKED |
| ATK-10 | Negativer Preis | 🚫 BLOCKED |
| ATK-11 | Typumwandlung der Menge (Float/String) | 🚫 BLOCKED |
| ATK-12 | SQL-Injection über Schlüssel-Header | 🚫 BLOCKED |

**12 BLOCKED / SAFE, 0 EXPOSED**
Das Idempotenzschlüssel-Muster, parametrisierte Abfragen und strenge `is_int()`-Validierung verhindern alle getesteten Angriffsvektoren.
