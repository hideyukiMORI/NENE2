# How-to: Webhook-Zustellungssystem

> **FT-Referenz**: FT308 (`NENE2-FT/webhookdeliverylog`) — Webhook-Zustellungssystem: SSRF-Schutz via UrlValidator (nur HTTPS, Blocklist für private IPs, CRLF-Injection-Prävention), HMAC-SHA256-Signatur mit Zeitstempel-Bindung, Secret als SHA-256-Hash gespeichert (niemals Klartext), Secret nicht in GET-Antworten zurückgegeben, deaktivierte Endpunkte überspringen Zustellung, Event-Typ-Isolation, ATK-01 bis ATK-12 alle BLOCKED, 31 Tests / 47 Assertions PASS.

Diese Anleitung zeigt, wie ein Webhook-Zustellungssystem aufgebaut wird, bei dem Webhook-Secrets geschützt sind, URLs gegen SSRF-Angriffe validiert werden und Payloads mit Zeitstempeln signiert werden, um Replay-Angriffe zu verhindern.

## Schema

```sql
CREATE TABLE IF NOT EXISTS webhook_endpoints (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    url         TEXT    NOT NULL,
    event_type  TEXT    NOT NULL,
    secret_encrypted TEXT NOT NULL, -- rohes Secret, verschlüsselt mit einem Schlüssel außerhalb der DB
    max_retries INTEGER NOT NULL DEFAULT 3,
    active      INTEGER NOT NULL DEFAULT 1,
    created_at  TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    endpoint_id   INTEGER NOT NULL REFERENCES webhook_endpoints(id),
    event_type    TEXT    NOT NULL,
    payload       TEXT    NOT NULL DEFAULT '{}',
    status        TEXT    NOT NULL DEFAULT 'pending',
    attempt_count INTEGER NOT NULL DEFAULT 0,
    last_status   INTEGER,
    last_error    TEXT,
    delivered_at  TEXT,
    created_at    TEXT    NOT NULL,
    updated_at    TEXT    NOT NULL
);
```

`secret_encrypted` speichert das rohe Secret verschlüsselt, niemals im Klartext. Es wird verschlüsselt statt gehasht, weil zum Signieren jeder Zustellung der Rohwert benötigt wird und sich ein Hash nicht in ihn zurückverwandeln lässt. Das `active`-Flag ermöglicht es, einen Endpunkt zu deaktivieren, ohne den Zustellungsverlauf zu löschen.

## SSRF-Schutz — UrlValidator

```php
final class UrlValidator
{
    public function validate(string $url): ?string
    {
        // CRLF- und Null-Byte-Injection blockieren
        if (str_contains($url, "\n") || str_contains($url, "\r") || str_contains($url, "\0")) {
            return 'URL contains illegal control characters.';
        }

        $parsed = parse_url($url);
        if ($parsed === false || !isset($parsed['scheme'], $parsed['host'])) {
            return 'URL is not valid.';
        }

        // Nur HTTPS
        if (strtolower($parsed['scheme']) !== 'https') {
            return 'Only HTTPS URLs are allowed for webhook delivery.';
        }

        $host = strtolower($parsed['host']);

        // Localhost und Varianten blockieren
        if (in_array($host, ['localhost', 'ip6-localhost', 'ip6-loopback'], true)) {
            return "Webhook URL must not target '{$host}'.";
        }

        // Interne TLDs blockieren
        foreach (['.local', '.internal', '.test', '.example', '.invalid', '.localhost'] as $pattern) {
            if (str_ends_with($host, $pattern)) {
                return "Webhook URL must not target '{$pattern}' domains.";
            }
        }

        // Private IPv4-Bereiche blockieren (127.x, 10.x, 172.16-31.x, 192.168.x)
        $ip = trim($host, '[]');
        if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4) !== false) {
            if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE) === false) {
                return 'Webhook URL must not target private or loopback IP addresses.';
            }
        }

        // Private IPv6 blockieren (::1, fc00::/7, fe80::/10)
        if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV6) !== false) {
            // ... IPv6 private Bereichsprüfungen
        }

        return null; // gültig
    }
}
```

Die Validierung blockiert:
1. **CRLF/Null-Byte-Injection** — verhindert Header-Injection in HTTP-Anfragen an die Webhook-URL
2. **Nicht-HTTPS-Schemata** — `http://`, `file://`, `ftp://`, `gopher://` alle blockiert
3. **Loopback-Adressen** — `127.0.0.0/8`, `::1`
4. **Private Bereiche** — `10.x`, `172.16-31.x`, `192.168.x`, `0.0.0.0`
5. **Interne TLDs** — `.local`, `.internal`, `.test`, `.example`

## Webhook-Signierung — HMAC-SHA256 + Zeitstempel

```php
final class WebhookSigner
{
    public function sign(string $rawSecret, string $body, string $timestamp): string
    {
        $payload = $timestamp . '.' . $body;  // Timestamp bindet Signatur an Zeit
        $mac     = hash_hmac('sha256', $payload, $rawSecret);
        return 'sha256=' . $mac;
    }
}
```

Das Signaturformat `sha256=<hex>` ist dasselbe Muster wie bei GitHub-Webhooks. Der **Zeitstempel ist im signierten Inhalt enthalten** (`timestamp.body`) — damit können Empfänger Replay-Angriffe verhindern: Wenn sie alte Zeitstempel ablehnen, kann eine zum Zeitpunkt T abgefangene Signatur zum Zeitpunkt T+1h nicht erneut verwendet werden.

## Secret-Speicherung — Verschlüsselt, niemals Klartext

```php
final class SecretVault
{
    // $key: 32 zufällige Bytes aus einer Umgebungsvariable oder einem Secrets-Manager — niemals aus der DB
    public function __construct(private readonly string $key) {}

    public function encrypt(string $rawSecret): string
    {
        $nonce = random_bytes(SODIUM_CRYPTO_SECRETBOX_NONCEBYTES);
        return base64_encode($nonce . sodium_crypto_secretbox($rawSecret, $nonce, $this->key));
    }

    public function decrypt(string $stored): string
    {
        $raw   = (string) base64_decode($stored, true);
        $nonce = substr($raw, 0, SODIUM_CRYPTO_SECRETBOX_NONCEBYTES);
        $plain = sodium_crypto_secretbox_open(substr($raw, SODIUM_CRYPTO_SECRETBOX_NONCEBYTES), $nonce, $this->key);
        if ($plain === false) {
            throw new \RuntimeException('Webhook secret could not be decrypted.');
        }
        return $plain;
    }
}

// Bei Endpoint-Erstellung:
$this->repo->createEndpoint($url, $eventType, $this->vault->encrypt($rawSecret), $maxRetries);

// Bei jeder Zustellung: entschlüsseln, signieren und den Rohwert aus dem Gültigkeitsbereich fallen lassen
$signature = $this->signer->sign($this->vault->decrypt($endpoint['secret_encrypted']), $body, $timestamp);

// Das rohe Secret einmalig an den Aufrufer zurückgeben:
return $this->json->create([
    'id'     => $endpointId,
    'secret' => $rawSecret,  // nur bei Erstellung gezeigt
    // gespeichert als: secret_encrypted = encrypt($rawSecret)
]);
```

Das rohe Secret wird dem Aufrufer **nur einmalig** bei der Erstellung zurückgegeben. Nachfolgende `GET /endpoints/{id}`-Antworten enthalten niemals `secret` oder `secret_encrypted`. Der FT308-Prototyp speichert nur einen Hash und erhält das rohe Secret bei jedem Dispatch-Aufruf; diese Anleitung speichert das Secret stattdessen verschlüsselt, damit der Server Zustellungen selbstständig signieren kann.

```php
// GET Endpoint-Antwort — Secret NICHT enthalten
return $this->json->create([
    'id'         => (int) $endpoint['id'],
    'url'        => $endpoint['url'],
    'event_type' => $endpoint['event_type'],
    'active'     => (bool) $endpoint['active'],
    'max_retries'=> (int) $endpoint['max_retries'],
    'created_at' => $endpoint['created_at'],
    // 'secret_encrypted' absichtlich weggelassen
]);
```

## Deaktivierte Endpunkte überspringen

```php
// Dispatch-Handler
if (!(bool) $endpoint['active']) {
    return $this->json->create(['message' => 'Endpoint is inactive, no delivery queued.'], 200);
}
```

Deaktivierte Endpunkte erhalten keine neuen Zustellungen. So lässt sich ein Webhook deaktivieren, ohne den Endpunkt oder seinen Zustellungsverlauf zu löschen.

## Event-Typ-Isolation

Jeder Endpunkt abonniert einen bestimmten `event_type`. Beim Dispatch:

```php
$endpoints = $this->repo->findActiveEndpointsByType($eventType);
// Nur Endpunkte, die dem event_type entsprechen, werden beliefert
```

Ein Endpunkt, der `order.created` abonniert, empfängt keine `order.cancelled`-Events.

---

## ATK-Bewertung — Cracker-Mindset-Angriffstest

### ATK-01 — SSRF via Loopback IPv4 (127.x.x.x) 🚫 BLOCKED

**Angriff**: Endpunkt mit `url: "https://127.0.0.1/admin"` registrieren.
**Ergebnis**: BLOCKED — UrlValidator erkennt privaten IPv4-Bereich → 422.

---

### ATK-02 — SSRF via 0.0.0.0 🚫 BLOCKED

**Angriff**: `url: "https://0.0.0.0/internal"`.
**Ergebnis**: BLOCKED — reservierter IP-Bereich durch `FILTER_FLAG_NO_RES_RANGE` blockiert → 422.

---

### ATK-03 — SSRF via privatem Bereich 10.x.x.x 🚫 BLOCKED

**Angriff**: `url: "https://10.0.0.1/internal"`.
**Ergebnis**: BLOCKED — privater IPv4-Bereich → 422.

---

### ATK-04 — SSRF via privatem Bereich 172.16-31.x.x 🚫 BLOCKED

**Angriff**: `url: "https://172.16.0.1/internal"`.
**Ergebnis**: BLOCKED — privater IPv4-Bereich → 422.

---

### ATK-05 — HTTP-Schema-Downgrade 🚫 BLOCKED

**Angriff**: `url: "http://example.com/hook"` (Nicht-HTTPS).
**Ergebnis**: BLOCKED — Schema-Prüfung: nur `https` erlaubt → 422.

---

### ATK-06 — file://-Schema 🚫 BLOCKED

**Angriff**: `url: "file:///etc/passwd"`.
**Ergebnis**: BLOCKED — Schema-Prüfung blockiert Nicht-HTTPS → 422.

---

### ATK-07 — CRLF-Injection in URL 🚫 BLOCKED

**Angriff**: `url: "https://example.com/\r\nX-Injected: header"`.
**Ergebnis**: BLOCKED — `str_contains($url, "\r")`-Prüfung → 422.

---

### ATK-08 — Null-Byte in URL 🚫 BLOCKED

**Angriff**: `url: "https://example.com/\0hidden"`.
**Ergebnis**: BLOCKED — `str_contains($url, "\0")`-Prüfung → 422.

---

### ATK-09 — Secret-Leak via GET-Endpunkt 🚫 BLOCKED

**Angriff**: `GET /endpoints/{id}`, um das gespeicherte Secret abzurufen.
**Ergebnis**: BLOCKED — GET-Antwort lässt `secret`- und `secret_encrypted`-Felder vollständig weg.

---

### ATK-10 — Secret-Leak via Dispatch-Antwort 🚫 BLOCKED

**Angriff**: Dispatch-Response-Body auf Secret-Material untersuchen.
**Ergebnis**: BLOCKED — Dispatch-Antwort enthält nur Zustellungs-Metadaten, keine Secret-Felder.

---

### ATK-11 — Replay-Angriff (erfasste Signatur) 🚫 BLOCKED

**Angriff**: Signierten Webhook erfassen und später mit derselben Signatur erneut senden.
**Ergebnis**: BLOCKED — Signatur ist `HMAC(timestamp.body, secret)`. Der Zeitstempel ist signiert, daher kann ein Angreifer ihn nicht erneuern, und ein Empfänger, der alte Zeitstempel ablehnt, weist den Replay zurück.

---

### ATK-12 — Gefälschte Signatur mit falschem Secret 🚫 BLOCKED

**Angriff**: HMAC mit einem geratenen/anderen Secret berechnen und als gültige Signatur einreichen.
**Ergebnis**: BLOCKED — Der Empfänger berechnet den HMAC mit dem gemeinsamen rohen Secret neu; der gefälschte HMAC stimmt nicht überein.

---

### ATK-Zusammenfassung

| ID | Angriff | Ergebnis |
|----|---------|----------|
| ATK-01 | SSRF Loopback IPv4 | 🚫 BLOCKED |
| ATK-02 | SSRF 0.0.0.0 | 🚫 BLOCKED |
| ATK-03 | SSRF privat 10.x | 🚫 BLOCKED |
| ATK-04 | SSRF privat 172.16-31.x | 🚫 BLOCKED |
| ATK-05 | HTTP-Schema-Downgrade | 🚫 BLOCKED |
| ATK-06 | file://-Schema | 🚫 BLOCKED |
| ATK-07 | CRLF-Injection in URL | 🚫 BLOCKED |
| ATK-08 | Null-Byte in URL | 🚫 BLOCKED |
| ATK-09 | Secret-Leak via GET | 🚫 BLOCKED |
| ATK-10 | Secret-Leak via Dispatch | 🚫 BLOCKED |
| ATK-11 | Replay-Angriff | 🚫 BLOCKED |
| ATK-12 | Gefälschte Signatur | 🚫 BLOCKED |

**12 BLOCKED, 0 EXPOSED**
UrlValidator blockiert alle oben getesteten SSRF-Vektoren. Ein Zeitstempel-gebundener HMAC ermöglicht es Empfängern, Replays abzulehnen. Secret verschlüsselt gespeichert, nach Erstellung nicht mehr zurückgegeben.

---

## Was man NICHT tun sollte

| Anti-Pattern | Risiko |
|-------------|--------|
| Webhook-Secret im Klartext speichern | DB-Sicherheitsverletzung legt alle Secrets offen; mit einem außerhalb der DB aufbewahrten Schlüssel verschlüsseln |
| Nur einen Hash des Webhook-Secrets speichern | Zum Signieren wird der Rohwert benötigt; ein Hash kann ihn nicht liefern |
| Secret in GET-Antwort zurückgeben | Jedes Admin-API-Leak enthüllt alle Webhook-Secrets |
| HMAC nur über Body (kein Zeitstempel) | Replay-Angriff: erfasste Signatur unbegrenzt wiederverwendbar |
| `http://`-Webhook-URLs erlauben | Abhören von Webhook-Payloads im Netzwerkverkehr |
| Keine SSRF-Validierung der URL | Webhook-System wird zum Sondieren des internen Netzwerks missbraucht |
| `127.x`, `10.x` in Webhook-URL erlauben | Server sendet Anfragen an seine eigenen internen Dienste |
| Keine CRLF-Prüfung | URL mit `\r\n` injiziert Header in ausgehende HTTP-Anfrage |
| An inaktive Endpunkte zustellen | Deaktivierte Endpunkte empfangen weiterhin Traffic |
| Keine Event-Typ-Filterung | Alle Event-Typen werden an alle Endpunkte zugestellt |
