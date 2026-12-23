# How-to: Request-Deduplizierung

Doppelte Verarbeitung durch wiederholte Netzwerkanfragen oder Doppelklicks mit einem `Idempotency-Key`-Header verhindern. Der Server cacht Antworten pro Schlüssel und gibt sie bei nachfolgenden Anfragen mit demselben Schlüssel erneut zurück.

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

## Endpunkte

| Methode | Pfad | Beschreibung |
|---|---|---|
| `POST` | `/payments` | Zahlung verarbeiten (Idempotenzschlüssel erforderlich) |
| `POST` | `/orders` | Bestellung erstellen (Idempotenzschlüssel erforderlich) |

## Handler-Muster

Jeder mutierende Endpunkt, der idempotent sein soll, folgt demselben dreistufigen Muster:

```php
// 1. Idempotency-Key-Header erforderlich
$key = trim($request->getHeaderLine('Idempotency-Key'));
if ($key === '') {
    return $this->json->create(['error' => 'Idempotency-Key-Header ist erforderlich'], 400);
}

// 2. Gecachte Antwort zurückgeben wenn Schlüssel bereits verwendet
$cached = $this->repo->find($key);
if ($cached !== null && $cached['expires_at'] >= $this->now()) {
    $body = json_decode($cached['response_body'], true);
    return $this->json->create(
        array_merge($body, ['replayed' => true]),
        (int) $cached['status_code']
    );
}

// 3. Verarbeiten und cachen
$result = $this->doWork($body);
$this->repo->store($key, 'POST', '/payments', 201, json_encode($result), $now, $expiresAt);
return $this->json->create($result, 201);
```

Das Feld `replayed: true` signalisiert Clients, dass die Antwort aus dem Cache geliefert wurde.

## Strikte Betragsvalidierung

Nicht-Integer-Eingaben direkt an der Systemgrenze ablehnen — PHPs `(int)`-Cast schneidet Strings wie `"100; DROP TABLE …"` stillschweigend auf `100` ab. Explizite Typprüfung verwenden:

```php
$rawAmount = $body['amount'] ?? null;
if (!is_int($rawAmount) && !(is_string($rawAmount) && ctype_digit($rawAmount))) {
    $errors[] = new ValidationError('amount', 'Betrag muss eine positive Ganzzahl sein', 'invalid');
} else {
    $amount = (int) $rawAmount;
    if ($amount <= 0) {
        $errors[] = new ValidationError('amount', 'Betrag muss eine positive Ganzzahl sein', 'invalid');
    }
}
```

## TTL und Ablauf

Schlüssel laufen nach 24 Stunden (86400 Sekunden) ab. Eine Anfrage, deren Schlüssel abgelaufen ist, wird als neu behandelt — derselbe Schlüssel kann nach dem Ablauf wiederverwendet werden:

```php
private const int TTL_SECONDS = 86400;

$expiresAt = (new \DateTimeImmutable($now, new \DateTimeZone('UTC')))
    ->modify('+' . self::TTL_SECONDS . ' seconds')
    ->format('Y-m-d\TH:i:s\Z');
```

## Sicherheitseigenschaften

- **SQL-Injection via Schlüssel-Header**: parametrisierte Abfragen speichern bösartige Schlüssel als Literale.
- **Replay-Flut**: 10 identische Anfragen erstellen genau 1 Datensatz in der Geschäftstabelle.
- **Schlüssel nur aus Leerzeichen**: `trim()` vor der Prüfung auf einen leeren Wert verhindert, dass `"   "` als gültiger Schlüssel akzeptiert wird.
- **Typ-Injection in numerischen Feldern**: die `ctype_digit()`-Prüfung lehnt Strings ab, die nur teilweise numerisch sind.
- **Keine Preisgabe von Interna**: 400/422-Antworten enthalten nur die `error`- oder `errors`-Felder — keine Pfade, Stack-Traces oder Engine-Details.
