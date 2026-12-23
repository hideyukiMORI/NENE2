# How-to: Webhook-Signaturverifizierung mit HMAC-SHA256

> **FT-Referenz**: FT260 (`NENE2-FT/hmaclog`) — Webhook-Signaturverifizierung: HMAC-SHA256, timing-sicherer Vergleich, Replay-Angriff-Prävention
> **ATK**: FT260 — Cracker-Mindset-Angriffstest (ATK-01 bis ATK-12)

Demonstriert, wie eingehende Webhook-Anfragen mit einer Stripe-ähnlichen HMAC-SHA256-Signatur verifiziert werden.
Der Signatur-Header bindet einen Zeitstempel an den Request-Body und verhindert sowohl Fälschung als auch Replay-Angriffe.
`hash_equals()` wird für den zeitkonstanten Vergleich verwendet, um Timing-Angriffe zu verhindern.

---

## Endpunkte

| Methode | Pfad | Beschreibung |
|---------|------|--------------|
| `POST` | `/webhook` | Signierten Webhook empfangen und verifizieren |
| `GET` | `/webhook/events` | Empfangene Webhook-Events auflisten |

---

## Schema

```sql
CREATE TABLE IF NOT EXISTS webhook_events (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    event_type   TEXT NOT NULL,
    payload      TEXT NOT NULL,
    delivered_at TEXT NOT NULL
);
```

Events werden nur nach bestandener Signaturverifizierung gespeichert. Ein abgelehnter Webhook wird nie persistiert.

---

## Signaturformat (Stripe-Style)

```
X-Webhook-Signature: t=<unix-timestamp>,v1=<hmac-hex>
```

**Signiertes Payload**: `"<timestamp>.<raw-body>"`

Der Zeitstempel ist in der HMAC-Berechnung enthalten. Das bedeutet:
- Eine gültige Signatur gilt nur für den Body, über den sie berechnet wurde (eine Manipulation des Bodys macht die Signatur ungültig).
- Eine Signatur wird nur innerhalb eines kurzen Zeitfensters um den Zeitpunkt ihrer Generierung akzeptiert (das Wiederholen einer alten, gültigen Signatur scheitert an der Zeitstempel-Prüfung, auch wenn der HMAC korrekt ist).

---

## Verifier

```php
final class WebhookVerifier
{
    private const int TOLERANCE_SECONDS = 300;

    public function __construct(private readonly string $secret) {}

    public function verify(ServerRequestInterface $request, string $rawBody): void
    {
        $header = $request->getHeaderLine('X-Webhook-Signature');
        if ($header === '') {
            throw new SignatureException('Missing X-Webhook-Signature header.');
        }

        ['timestamp' => $timestamp, 'signature' => $receivedSig] = $this->parseHeader($header);

        $this->checkTimestamp($timestamp);

        $expectedSig = $this->computeSignature($timestamp, $rawBody);

        // KRITISCH: hash_equals ist Konstantzeit; === ist es NICHT
        if (!hash_equals($expectedSig, $receivedSig)) {
            throw new SignatureException('Signature mismatch.');
        }
    }

    public function sign(string $rawBody, int $timestamp): string
    {
        return "t={$timestamp},v1={$this->computeSignature($timestamp, $rawBody)}";
    }

    private function computeSignature(int $timestamp, string $rawBody): string
    {
        return hash_hmac('sha256', "{$timestamp}.{$rawBody}", $this->secret);
    }

    private function checkTimestamp(int $timestamp): void
    {
        $age = abs(time() - $timestamp);
        if ($age > self::TOLERANCE_SECONDS) {
            throw new SignatureException(
                sprintf('Webhook timestamp is %d seconds old (tolerance: %d).', $age, self::TOLERANCE_SECONDS),
            );
        }
    }

    private function parseHeader(string $header): array
    {
        $parts = [];
        foreach (explode(',', $header) as $chunk) {
            [$k, $v] = explode('=', $chunk, 2) + ['', ''];
            $parts[$k] = $v;
        }
        if (!isset($parts['t'], $parts['v1']) || !ctype_digit($parts['t']) || $parts['v1'] === '') {
            throw new SignatureException('Malformed X-Webhook-Signature header.');
        }
        return ['timestamp' => (int) $parts['t'], 'signature' => $parts['v1']];
    }
}
```

---

## Controller: Raw-Body-Extraktion

```php
private function receive(ServerRequestInterface $request): ResponseInterface
{
    $rawBody = (string) $request->getBody();   // muss rohe Bytes sein, nicht geparst

    try {
        $this->verifier->verify($request, $rawBody);
    } catch (SignatureException $e) {
        return $this->problems->create($request, 'invalid-signature', 'Invalid webhook signature.', 401, $e->getMessage());
    }

    $body = json_decode($rawBody, true);       // nur nach Verifizierung parsen
    if (!is_array($body) || !isset($body['event_type']) || !is_string($body['event_type'])) {
        return $this->problems->create($request, 'invalid-body', 'event_type (string) is required.', 400);
    }

    $event = $this->repo->store($body['event_type'], $rawBody);
    return $this->json->create(['id' => $event->id, 'status' => 'accepted'], 202);
}
```

**Kritische Reihenfolge**:
1. Raw-Body als String lesen — der HMAC wurde über die exakten Bytes berechnet.
2. Signatur gegen den Raw-Body verifizieren.
3. JSON erst nach erfolgreicher Verifizierung parsen.

Wenn JSON zuerst geparst und dann neu serialisiert wird, kann sich der Byte-Inhalt unterscheiden (Schlüsselsortierung, Whitespace), wodurch die HMAC-Prüfung fehlschlägt.

---

## ATK-Bewertung — Cracker-Mindset-Angriffstest (FT260)

### ATK-01 — Fehlender Signatur-Header

**Angriff**: Webhook ohne `X-Webhook-Signature`-Header senden.

```bash
POST /webhook
{"event_type": "user.created"}
```

**Beobachtet**: `verify()` prüft `$header === ''` vor jeder Berechnung. Gibt 401 Problem Details zurück:
`"Missing X-Webhook-Signature header."` Kein Event wird gespeichert.

**Urteil**: **BLOCKED** — fehlender Header wird vor der Signaturberechnung abgefangen.

---

### ATK-02 — Manipulierte Signatur (Ein-Zeichen-Änderung)

**Angriff**: Eine gültige Signatur nehmen und ein Hex-Zeichen ändern.

```
X-Webhook-Signature: t=<valid-ts>,v1=<valid-hmac-but-one-char-wrong>
```

**Beobachtet**: `hash_equals($expectedSig, $receivedSig)` gibt `false` zurück. 401 wird zurückgegeben.
Der Vergleich läuft in konstanter Zeit — die Antwortzeit hängt nicht davon ab, wie viele Zeichen übereinstimmen.

**Urteil**: **BLOCKED** — `hash_equals()` verhindert ein Timing-Orakel und lehnt zugleich manipulierte Signaturen ab.

---

### ATK-03 — Falsches Secret verwendet

**Angriff**: Anfrage mit einem anderen HMAC-Secret signieren.

```
X-Webhook-Signature: t=<now>,v1=<hmac-with-wrong-secret>
```

**Beobachtet**: `computeSignature()` verwendet das Server-Secret. Der HMAC des Angreifers (mit einem anderen Secret berechnet) ergibt einen anderen Hex-String. `hash_equals()` schlägt fehl. 401 zurückgegeben.

**Urteil**: **BLOCKED** — ohne das Secret kann keine gültige Signatur gefälscht werden.

---

### ATK-04 — Replay-Angriff: gültige alte Signatur

**Angriff**: Einen legitimen `X-Webhook-Signature`-Header erfassen und 10 Minuten später wiederholen.

```
X-Webhook-Signature: t=<timestamp-from-10-minutes-ago>,v1=<valid-hmac>
```

**Beobachtet**: `checkTimestamp($timestamp)` berechnet `abs(time() - $timestamp)`.
10 Minuten = 600 Sekunden > 300-Sekunden-Toleranz. `SignatureException` wird geworfen. 401 zurückgegeben.

**Urteil**: **BLOCKED** — Replays außerhalb der 300-Sekunden-Zeitstempel-Toleranz werden abgelehnt.

---

### ATK-05 — Zukünftiger Zeitstempel: Replay-Schutz-Umgehungsversuch

**Angriff**: Anfrage mit einem weit in der Zukunft liegenden Zeitstempel vorsignieren, um das Gültigkeitsfenster zu erweitern.

```
X-Webhook-Signature: t=<now + 3600>,v1=<hmac-with-future-ts>
```

**Beobachtet**: `abs(time() - $timestamp)` = 3600 > 300. `SignatureException` geworfen. 401 zurückgegeben.
`abs()` bedeutet, dass zukünftige Zeitstempel ebenfalls abgelehnt werden — die Prüfung ist symmetrisch.

**Urteil**: **BLOCKED** — `abs()` stellt sicher, dass sowohl vergangene als auch zukünftige Zeitstempel außerhalb des Toleranzfensters abgelehnt werden.

---

### ATK-06 — Body-Manipulation mit gültiger Signatur

**Angriff**: Gültigen Webhook abfangen. `X-Webhook-Signature`-Header behalten, aber JSON-Body ändern.

```
X-Webhook-Signature: t=<valid-ts>,v1=<valid-hmac-over-original-body>
Body: {"event_type": "user.deleted"}   ← geändert von "user.created"
```

**Beobachtet**: Der HMAC wurde über `"<timestamp>.<original-body>"` berechnet. Der modifizierte Body
ergibt einen anderen HMAC. `hash_equals()` schlägt fehl. 401 zurückgegeben.

**Urteil**: **BLOCKED** — die Signatur bindet den Zeitstempel an den Body. Wird eines von beiden geändert, ist die Signatur ungültig.

---

### ATK-07 — Fehlerhafter Header: fehlender Zeitstempel

**Angriff**: Signatur-Header ohne `t=`-Komponente einreichen.

```
X-Webhook-Signature: v1=<some-hmac>
```

**Beobachtet**: `parseHeader()` prüft `isset($parts['t'], $parts['v1'])`. Fehlendes `t` wirft
`SignatureException('Malformed X-Webhook-Signature header.')`. 401 zurückgegeben.

**Urteil**: **BLOCKED** — Header-Parser setzt Pflichtfelder durch.

---

### ATK-08 — Leeres Secret auf dem Server

**Angriffsszenario**: Der Server ist mit einem leeren HMAC-Secret (`''`) falsch konfiguriert.

**Beobachtet**: Ein leeres Secret ist in PHPs `hash_hmac()` gültig — es produziert einen deterministischen Hex-String. Ein Angreifer, der das leere Secret entdeckt, kann gültige Signaturen fälschen:
`hash_hmac('sha256', "{$timestamp}.{$body}", '')`.

**Urteil**: **EXPOSED (Fehlkonfiguration)** — der Verifier lehnt kein leeres Secret ab.
Die Anwendungs-Konfigurationsschicht muss beim Start validieren, dass `WEBHOOK_SECRET` nicht leer ist.
Fail-closed-Standard: wenn das Secret leer ist, alle Webhooks ablehnen.

```php
// Empfohlener Start-Guard
if ($secret === '') {
    throw new \RuntimeException('WEBHOOK_SECRET must not be empty.');
}
```

---

### ATK-09 — HMAC-Bypass: `v1=` mit leerem Wert einreichen

**Angriff**: Signatur auf leeren String setzen: `X-Webhook-Signature: t=<now>,v1=`.

**Beobachtet**: `parseHeader()` prüft `$parts['v1'] === ''`. Ein leeres `v1` wirft
`SignatureException('Malformed X-Webhook-Signature header.')`. 401 zurückgegeben.

**Urteil**: **BLOCKED** — leere Signatur wird im Parser abgelehnt, bevor `hash_equals()` aufgerufen wird.

---

### ATK-10 — Zeitstempel-Injection: Nicht-Ziffern-Zeitstempel

**Angriff**: Zeitstempel einreichen, der kein reiner Integer ist: `t=1234abc`.

```
X-Webhook-Signature: t=1234abc,v1=<some-hmac>
```

**Beobachtet**: `parseHeader()` prüft `ctype_digit($parts['t'])`. Zeichen, die keine Ziffern sind, führen zu
`SignatureException('Malformed X-Webhook-Signature header.')`. 401 zurückgegeben.

**Urteil**: **BLOCKED** — `ctype_digit()` setzt durch, dass der Zeitstempel ein reiner Integer-String ist.

---

### ATK-11 — Header-Injection: Komma im HMAC-Hex

**Angriff**: Komma in den `v1`-Wert injizieren, um den Parser zu verwirren.

```
X-Webhook-Signature: t=<now>,v1=abc,def
```

**Beobachtet**: `parseHeader()` verwendet `explode('=', $chunk, 2)` mit Limit 2. Der Header wird
zuerst an `,` geteilt (ergibt `['t=<now>', 'v1=abc', 'def']`), dann wird jeder Chunk an
`=` mit Limit 2 geteilt. Der `def`-Chunk wird `['def', '']` und überschreibt nichts Kritisches.
Der `v1`-Wert ist `abc`, kein gültiger HMAC-Hex. `hash_equals()` schlägt fehl. 401 zurückgegeben.

**Urteil**: **BLOCKED** — der Parser ignoriert den überzähligen Chunk, und `hash_equals()` lehnt die abgeschnittene Signatur ab.

---

### ATK-12 — Großer Body: Payload-Größenangriff

**Angriff**: Webhook mit einem mehrere Megabyte großen Body senden.

**Beobachtet**: Der Verifier berechnet `hash_hmac('sha256', "{$timestamp}.{$rawBody}", $secret)`.
`hash_hmac()` verarbeitet beliebig große Eingaben; die Ausgabe ist immer 64 Hex-Zeichen.
Kein explizites Größenlimit wird auf Verifier-Ebene angewendet. Ein 100-MB-Body würde akzeptiert, wenn
die Signatur gültig und der Zeitstempel aktuell ist.

**Urteil**: **EXPOSED** — kein Request-Größenlimit am Webhook-Endpunkt. Request-Größen-Middleware
(z. B. 1-MB-Limit) vorschalten, um Ressourcenerschöpfung zu verhindern. Der Verifier sollte
nicht für Größenlimits zuständig sein — das ist Aufgabe einer äußeren Middleware-Schicht.

---

## ATK-Zusammenfassung

| # | Angriffsvektor | Ergebnis |
|---|----------------|----------|
| ATK-01 | Fehlender Signatur-Header | BLOCKED |
| ATK-02 | Manipulierte Signatur (1 Zeichen) | BLOCKED |
| ATK-03 | Falsches Secret verwendet | BLOCKED |
| ATK-04 | Replay-Angriff (alter Zeitstempel) | BLOCKED |
| ATK-05 | Bypass über zukünftigen Zeitstempel | BLOCKED |
| ATK-06 | Body-Manipulation | BLOCKED |
| ATK-07 | Fehlerhafter Header (kein Zeitstempel) | BLOCKED |
| ATK-08 | Leeres Server-Secret (Fehlkonfiguration) | EXPOSED |
| ATK-09 | Leerer `v1=`-Wert | BLOCKED |
| ATK-10 | Nicht-Ziffern-Zeitstempel | BLOCKED |
| ATK-11 | Header-Injection via Komma | BLOCKED |
| ATK-12 | Großer Body / Ressourcenerschöpfung | EXPOSED |

**Echte Schwachstellen, die vor dem Produktionseinsatz zu beheben sind**:
1. **ATK-08** — Fail-closed-Guard gegen ein leeres Secret beim Start (`if ($secret === '') throw`)
2. **ATK-12** — Request-Größen-Middleware (z. B. 1-MB-Limit) vor der Webhook-Route

---

## Designhinweise

### Warum HMAC-SHA256 statt einfachem Bearer-Token?

Ein Bearer-Token beweist nur, dass der Sender das Token kennt. HMAC-SHA256 beweist, dass der Sender
das Secret kennt UND dass der Body nicht verändert wurde — Body-Integrität ist eingebaut.

### Warum den Zeitstempel an das HMAC-Payload binden?

Wenn die Signatur nur `HMAC(body)` wäre, könnte ein Angreifer, der eine gültige Anfrage erfasst, sie
unbegrenzt wiederholen. Durch das Signieren von `"<timestamp>.<body>"` ist jede Signatur nur innerhalb
des 300-Sekunden-Fensters und für den exakten Body, über den sie berechnet wurde, gültig.

### Warum `hash_equals()` statt `===`?

PHPs `===` ist ein Short-Circuit-Vergleich: Er bricht ab, sobald sich zwei Zeichen unterscheiden. Ein Angreifer
kann die Zeit messen, die für den Vergleich zweier Strings benötigt wird, und ableiten, wie viele führende
Zeichen seiner Schätzung übereinstimmen, und so die erwartete Signatur Byte für Byte ermitteln.
`hash_equals()` läuft in konstanter Zeit, unabhängig davon, wo sich die Strings unterscheiden.

---

## Verwandte Anleitungen

- [`pin-verification-lockout.md`](pin-verification-lockout.md) — `hash_equals()` und HMAC-SHA256 für PIN-Speicherung + Sperrung
- [`mass-assignment-defence.md`](mass-assignment-defence.md) — Cracker-Mindset-ATK-Bewertungsmuster
- [`fixed-window-rate-limiter.md`](fixed-window-rate-limiter.md) — Rate-Limiting als Ergänzung zur Signaturverifizierung
