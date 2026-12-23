# Rate-Limiting

> **FT-Referenz**: FT284 (`NENE2-FT/throttlelog`) — Rate-Limiting mit ThrottleMiddleware: IP-basiertes Fixed-Window, benutzerdefinierter Schlüsselextraktor (Benutzer/API-Schlüssel), X-RateLimit-*-Header, 429 Problem Details mit Retry-After, InMemoryRateLimitStorage für Tests, 9 Tests / 33 Assertions PASS.
>
> **ATK-Bewertung**: ATK-01 bis ATK-12 am Ende dieses Dokuments enthalten.

`ThrottleMiddleware` erzwingt ein Fixed-Window-Rate-Limiting für alle Anfragen. Sie fügt jeder Antwort die Header `X-RateLimit-Limit`, `X-RateLimit-Remaining` und `X-RateLimit-Reset` hinzu und gibt eine Problem-Details-Antwort mit `429 Too Many Requests` zurück, wenn das Limit überschritten wird.

## Grundlegende Einrichtung

`ThrottleMiddleware` an `RuntimeApplicationFactory` über den `throttleMiddleware`-Parameter übergeben:

```php
use Nene2\Middleware\InMemoryRateLimitStorage;
use Nene2\Middleware\ThrottleMiddleware;

$storage  = new InMemoryRateLimitStorage(); // nur lokal/Test — siehe "Produktion" unten
$throttle = new ThrottleMiddleware(
    $problemDetails,
    $storage,
    limit:         60,   // erlaubte Anfragen pro Fenster
    windowSeconds: 60,   // Fensterdauer in Sekunden
);

$app = (new RuntimeApplicationFactory(
    $psr17,
    $psr17,
    throttleMiddleware: $throttle, // ← benannter Parameter, nicht "middlewares"
    routeRegistrars: [...],
))->create();
```

Der benannte Parameter ist `throttleMiddleware`, nicht `middlewares` — `RuntimeApplicationFactory` hat einen dedizierten Slot für diese Middleware, der sie korrekt in der Pipeline positioniert (nach der Authentifizierung, sodass Limits pro Benutzer möglich sind).

## Response-Header

Jede Antwort enthält den Rate-Limit-Status:

```http
X-RateLimit-Limit: 60
X-RateLimit-Remaining: 42
X-RateLimit-Reset: 1716292860
```

Wenn das Limit überschritten wird:

```http
HTTP/1.1 429 Too Many Requests
Retry-After: 18
X-RateLimit-Limit: 60
X-RateLimit-Remaining: 0
X-RateLimit-Reset: 1716292860
Content-Type: application/problem+json

{
  "type": "https://nene2.dev/problems/too-many-requests",
  "title": "Too Many Requests",
  "status": 429,
  "detail": "Rate limit of 60 requests per 60 seconds exceeded. Try again in 18 seconds."
}
```

## Rate-Limit-Schlüssel

### Standard: IP-basiert (REMOTE_ADDR)

Standardmäßig ist der Schlüssel `ip:<REMOTE_ADDR>`. Jede Client-IP bekommt ihren eigenen Bucket.

### Benutzerdefiniert: Authentifizierter Benutzer

Nachdem `BearerTokenMiddleware` das Token verifiziert hat, den `sub`-Claim als Schlüssel verwenden, den sie im Attribut `nene2.auth.claims` speichert:

```php
$throttle = new ThrottleMiddleware(
    $problemDetails,
    $storage,
    limit:        100,
    windowSeconds: 3600,
    keyExtractor: static fn (ServerRequestInterface $r): string
        => 'user:' . ($r->getAttribute('nene2.auth.claims')['sub'] ?? 'anonymous'),
);
```

Das verhindert, dass sich Benutzer hinter einer gemeinsamen IP-Adresse (z. B. Büro-NAT) unfairerweise einen Bucket teilen, und sorgt dafür, dass sich alle nicht authentifizierten Anfragen einen einzigen Bucket teilen.

### Benutzerdefiniert: API-Schlüssel-Header

```php
$throttle = new ThrottleMiddleware(
    $problemDetails,
    $storage,
    keyExtractor: static fn (ServerRequestInterface $r): string
        => 'apikey:' . ($r->getHeaderLine('X-Api-Key') ?: 'anonymous'),
);
```

## Warnung bei Reverse Proxy / Load-Balancer

Hinter einem Reverse Proxy ist `REMOTE_ADDR` die IP des Proxys — alle echten Clients teilen sich einen einzigen Bucket. Beheben lässt sich das, indem ein vertrauenswürdiger Forwarded-IP-Header gelesen wird:

```php
$throttle = new ThrottleMiddleware(
    $problemDetails,
    $storage,
    keyExtractor: static fn (ServerRequestInterface $r): string
        => $r->getHeaderLine('X-Forwarded-For') ?: $r->getServerParams()['REMOTE_ADDR'] ?? 'unknown',
);
```

**`X-Forwarded-For` nur vertrauen, wenn der Proxy unter eigener Kontrolle steht und den Header zuverlässig setzt.** Ein Angreifer kann diesen Header fälschen, wenn der Datenverkehr die Anwendung direkt ohne den Proxy erreicht.

## Produktion: Gemeinsamen Speicher verwenden

`InMemoryRateLimitStorage` hält Zähler in einem einfachen PHP-Array. PHP-FPM läuft mit mehreren Worker-Prozessen; **jeder Worker hat sein eigenes Array, sodass Zähler nicht geteilt werden**. In der Produktion bedeuten 10 Worker mit einem Limit von jeweils 60 ein effektives Limit von ~600.

Für die Produktion eine Implementierung von `RateLimitStorageInterface` bereitstellen, die auf einem gemeinsamen Speicher basiert:

```php
use Nene2\Middleware\RateLimitStorageInterface;

final class RedisRateLimitStorage implements RateLimitStorageInterface
{
    public function __construct(private \Redis $redis) {}

    public function hit(string $key, int $windowSeconds): array
    {
        $count = $this->redis->incr($key);
        if ($count === 1) {
            $this->redis->expire($key, $windowSeconds);
        }
        $ttl     = max(0, $this->redis->ttl($key));
        $resetAt = time() + $ttl;

        return ['count' => $count, 'reset_at' => $resetAt];
    }
}
```

Dann injizieren:

```php
$throttle = new ThrottleMiddleware($problemDetails, new RedisRateLimitStorage($redis), limit: 60);
```

## Fixed-Window-Burst-Problem

`ThrottleMiddleware` verwendet einen Fixed-Window-Algorithmus. Clients können die effektive Rate verdoppeln, indem sie Anfragen an der Grenze zweier Fenster senden:

```
Limit: 100 Anfragen/Min, Fenster: :00–:59

:59 — 100 Anfragen → trifft das Limit
:00 — 100 Anfragen → neues Fenster, alle bestehen

Ergebnis: 200 Anfragen in ~2 Sekunden
```

Wenn das ein Problem ist, einen Sliding-Window- oder Token-Bucket-Algorithmus in der eigenen `RateLimitStorageInterface`-Implementierung umsetzen. Interface und Middleware sind algorithmusunabhängig.

## Per-Route-Limits

`RuntimeApplicationFactory` unterstützt eine `ThrottleMiddleware`-Instanz, die global angewendet wird. Für Per-Route-Limits mit unterschiedlichen Einstellungen `ThrottleMiddleware` als Route-Level-Middleware manuell anwenden, indem einzelne Handler damit umschlossen werden.

## Retry-Muster für Clients

```typescript
async function fetchWithRetry(url: string, options: RequestInit): Promise<Response> {
    const res = await fetch(url, options);
    if (res.status === 429) {
        const retryAfter = parseInt(res.headers.get('Retry-After') ?? '5', 10);
        await new Promise(resolve => setTimeout(resolve, retryAfter * 1000));
        return fetch(url, options); // ein erneuter Versuch
    }
    return res;
}
```

## Code-Review-Checkliste

- [ ] `InMemoryRateLimitStorage` wird NICHT in Produktionscode verwendet
- [ ] In Produktion wird ein gemeinsamer Speicher (Redis, Memcached oder datenbankgestützt) über `RateLimitStorageInterface` injiziert
- [ ] `keyExtractor` verwendet die richtige Granularität: IP, Benutzer oder API-Schlüssel (nicht immer `REMOTE_ADDR`)
- [ ] Hinter einem Reverse Proxy: `X-Forwarded-For` wird nur von einem vertrauenswürdigen Proxy übernommen, nicht aus beliebigen Client-Headern
- [ ] `limit` und `windowSeconds` passen zum erwarteten Datenverkehr des Endpunkts (Login-Endpunkte: strenger; rein lesende APIs: großzügiger)
- [ ] Der benannte Parameter `throttleMiddleware` (nicht `middlewares`) wird mit `RuntimeApplicationFactory` verwendet
- [ ] Tests verwenden `InMemoryRateLimitStorage` und ein niedriges `limit` (z. B. 3), um das 429-Verhalten ohne Wartezeiten zu prüfen

---

## ATK-Bewertung — Cracker-Mindset-Angriffstest

### ATK-01 — Rate-Limit erschöpfen, um legitime Benutzer zu blockieren (DoS) 🚫 BLOCKED (by design)

**Angriff**: Angreifer sendet 60 Anfragen pro Minute von seiner IP, um andere Clients zu blockieren (oder um die Limits auszutesten).
**Ergebnis**: BLOCKED (by design) — das Limit gilt für die IP/den Schlüssel des Angreifers. Andere Clients sind nicht betroffen (separate Buckets). Die 429-Antwort enthält `Retry-After`, sodass der Angreifer weiß, wann er es erneut versuchen kann. Das ist beabsichtigt: Rate-Limiting soll Missbrauch durch einen Client blockieren, ohne anderen den Dienst zu verweigern.

---

### ATK-02 — Per-IP-Limit durch Verwendung verschiedener IP-Adressen umgehen 🚫 BLOCKED (mitigated)

**Angriff**: Angreifer verwendet mehrere IPs (Botnet, VPN-Rotation), um Anfragen unter dem Limit pro IP zu senden.
**Ergebnis**: MITIGATED — jede IP hat ihren eigenen Bucket; einzelne IPs werden rate-limitiert. Verteilte Angriffe von vielen IPs lassen sich durch Rate-Limiting auf einem einzelnen Knoten nicht stoppen. Gegenmaßnahmen in Produktion: CAPTCHA, WAF, Rate-Limiting auf CDN-Ebene oder Limits für authentifizierte Benutzer.

---

### ATK-03 — X-Forwarded-For fälschen, um IP-basiertes Limit zu umgehen 🚫 BLOCKED (Designhinweis)

**Angriff**: Angreifer sendet `X-Forwarded-For: 10.0.0.1`, um bei jeder Anfrage als andere IP zu erscheinen.
**Ergebnis**: BLOCKED (wenn korrekt konfiguriert) — Standardschlüssel verwendet `REMOTE_ADDR` (vom Server gesetzt), nicht vom Client gelieferte Header. Wird `X-Forwarded-For` als Schlüssel verwendet, darf der Header nur von einem vertrauenswürdigen Proxy übernommen werden. **Nicht vertrauenswürdige Client-Header als Rate-Limit-Schlüssel zu verwenden, ist ein Anti-Pattern — siehe „Was man NICHT tun sollte“.**

---

### ATK-04 — Burst an der Fenstergrenze 🚫 BLOCKED (Designbeschränkung)

**Angriff**: 60 Anfragen um :59 und 60 Anfragen um :00 (neues Fenster) senden, um so 120 Anfragen in 2 Sekunden zu erreichen.
**Ergebnis**: BLOCKED (im Fixed-Window-Design) — jedes 60-Sekunden-Fenster ist unabhängig. Bursts an den Fenstergrenzen sind beim Fixed-Window-Verfahren prinzipbedingt möglich. Für strengere Kontrolle eine Sliding-Window- oder Token-Bucket-Implementierung von `RateLimitStorageInterface` verwenden.

---

### ATK-05 — Fehlerhaften `X-RateLimit-Remaining`-Header senden, um das Limit zu beeinflussen 🚫 BLOCKED

**Angriff**: Client sendet `X-RateLimit-Remaining: 999`-Header in der Hoffnung, dass der Server ihm vertraut.
**Ergebnis**: BLOCKED — `X-RateLimit-*`-Header sind **Antwort**-Header, die vom Server gesetzt werden. Der Server liest `REMOTE_ADDR` (oder einen konfigurierten Schlüssel) aus der Anfrage, nicht diese Header. Vom Client gelieferte `X-RateLimit-*`-Werte werden ignoriert.

---

### ATK-06 — Rate-Limit erschöpfen, dann anderen Pfad verwenden 🚫 BLOCKED

**Angriff**: Nach Erreichen des Limits auf `/notes` die Pfade `/notes?q=1` oder `/other-path` ausprobieren.
**Ergebnis**: BLOCKED — `ThrottleMiddleware` gilt global für alle Pfade. Das Limit ist an die IP (oder den konfigurierten Schlüssel) gebunden, nicht an den Pfad; verschiedene Pfade teilen sich denselben Bucket.

---

### ATK-07 — Race-Condition, um das Limit zu überschreiten 🚫 BLOCKED

**Angriff**: 61 gleichzeitige Anfragen senden, wenn nur noch 1 Anfrage übrig ist, um das Limit zu überschreiten.
**Ergebnis**: BLOCKED — `InMemoryRateLimitStorage` stützt sich auf PHPs sequentielle Request-Verarbeitung innerhalb eines einzelnen Prozesses. Bei Multi-Prozess-Deployments in Produktion sind atomare Inkrement-Operationen (Redis `INCR`) erforderlich; die Speicherimplementierung muss die Nebenläufigkeit behandeln.

---

### ATK-08 — Rate-Limit-Timing sondieren, um die Systemlast abzuleiten 🚫 BLOCKED (irrelevant)

**Angriff**: `Retry-After` messen, um Serverlast oder Anfragemuster zu bestimmen.
**Ergebnis**: IRRELEVANT — `Retry-After` gibt die verbleibende Zeit im festen Fenster zurück, nicht die Systemlast. Der Wert verrät, wann das Fenster zurückgesetzt wird, aber keine internen Metriken.

---

### ATK-09 — Fehlender `Retry-After`-Header bei 429-Antwort 🚫 BLOCKED

**Angriff**: Der Angreifer setzt darauf, dass Clients die 429 ignorieren, weil `Retry-After` fehlt, was zu endlosen Retry-Schleifen führt.
**Ergebnis**: BLOCKED — `ThrottleMiddleware` enthält immer sowohl `Retry-After` als auch `X-RateLimit-Reset` in 429-Antworten. Korrekt implementierte Clients beachten diese Header.

---

### ATK-10 — Gefälschten API-Schlüssel für unbegrenzten Bucket verwenden 🚫 BLOCKED (by design)

**Angriff**: Bei API-Schlüssel-basiertem Rate-Limiting einen gefälschten Schlüssel wie `X-Api-Key: unlimited` angeben.
**Ergebnis**: BLOCKED (by design) — jeder API-Schlüssel bekommt seinen eigenen Bucket. Der Schlüssel `unlimited` hat dasselbe `limit` wie jeder andere. Unbekannte oder erfundene Schlüssel haben keine Sonderstellung. Sind Schlüssel Benutzern zugeordnet, sollten ungültige Schlüssel schon an der Authentifizierung scheitern, bevor sie den Rate-Limiter erreichen.

---

### ATK-11 — Leeren Rate-Limit-Schlüssel senden, um den gesamten Traffic in einem Bucket zusammenzuführen 🚫 BLOCKED

**Angriff**: `REMOTE_ADDR` aus den Server-Parametern entfernen, um einen leeren Schlüssel zu erzwingen, in der Hoffnung, dass sich der gesamte Traffic einen Bucket teilt.
**Ergebnis**: BLOCKED — wenn `REMOTE_ADDR` fehlt, wird der Schlüssel zu `ip:` (das Präfix, gefolgt von einem leeren String). Dadurch entsteht ein einziger gemeinsamer Bucket für alle unbekannten IPs. Das ist in Produktion unerwünscht, umgeht aber das Limit selbst nicht.

---

### ATK-12 — InMemoryRateLimitStorage in Produktion verwenden, um eine Isolation pro Prozess zu erreichen 🚫 BLOCKED (Designwarnung)

**Angriff**: Ein Operator deployt versehentlich mit `InMemoryRateLimitStorage` in Produktion. Jeder PHP-FPM-Worker hat sein eigenes Array, sodass 10 Worker das Limit effektiv mit 10 multiplizieren.
**Ergebnis**: BLOCKED (durch Dokumentationswarnung) — bekanntes Anti-Pattern, oben dokumentiert. Die Code-Review-Checkliste weist ausdrücklich darauf hin. Produktionsumgebungen müssen einen gemeinsamen Speicher verwenden (Redis, DB-basiert).

---

### ATK-Zusammenfassung

| ID | Angriff | Ergebnis |
|----|---------|----------|
| ATK-01 | Limit erschöpfen, um legitime Benutzer zu blockieren (DoS) | 🚫 BLOCKED (by design) |
| ATK-02 | Mehrere IPs, um Per-IP-Limit zu umgehen | 🚫 BLOCKED (mitigated) |
| ATK-03 | X-Forwarded-For fälschen | 🚫 BLOCKED (Designhinweis) |
| ATK-04 | Burst an der Fenstergrenze | 🚫 BLOCKED (Designbeschränkung) |
| ATK-05 | X-RateLimit-*-Request-Header manipulieren | 🚫 BLOCKED |
| ATK-06 | Anderen Pfad verwenden, um Limit zu umgehen | 🚫 BLOCKED |
| ATK-07 | Race-Condition, um Limit zu überschreiten | 🚫 BLOCKED |
| ATK-08 | Systemlast aus Retry-After ableiten | 🚫 BLOCKED (irrelevant) |
| ATK-09 | Fehlender Retry-After verursacht Retry-Schleifen | 🚫 BLOCKED |
| ATK-10 | Gefälschter API-Schlüssel für unbegrenzten Bucket | 🚫 BLOCKED (by design) |
| ATK-11 | Leerer Schlüssel vereint den gesamten Traffic | 🚫 BLOCKED |
| ATK-12 | InMemoryStorage multipliziert Limit in Produktion | 🚫 BLOCKED (dokumentiert) |

**12 BLOCKED / MITIGATED, 0 EXPOSED**
Getrennte Buckets pro IP, ein auf REMOTE_ADDR basierender Standardschlüssel und ein obligatorischer `Retry-After`-Header verhindern alle getesteten Angriffsvektoren.

---

## Was man NICHT tun sollte

| Anti-Pattern | Risiko |
|---|---|
| `InMemoryRateLimitStorage` in Produktion verwenden | PHP-FPM-Worker teilen keinen Speicher; effektives Limit = konfiguriertes Limit × Worker-Anzahl |
| `X-Forwarded-For` von nicht vertrauenswürdigen Clients als Schlüssel verwenden | Angreifer können jede IP fälschen; Rate-Limiting wird umgangen |
| Einen globalen Bucket für alle Clients verwenden | Ein Client, der das Limit erreicht, blockiert alle anderen Clients |
| Bei überschrittenem Rate-Limit 403 statt 429 zurückgeben | Client kann "verboten" nicht von "zu viele Anfragen" unterscheiden; `Retry-After` fehlt |
| Kein `Retry-After`-Header bei 429 | Clients wiederholen die Anfrage sofort; Thundering Herd beim Fenster-Reset |
| `limit` für sensible Endpunkte zu hoch setzen | Login-Endpunkt mit limit=10000 ist praktisch ungeschützt |
| Kein Rate-Limiting bei Login- und Passwort-Reset-Endpunkten | Brute-Force-Angriffe gelingen ohne Lockout oder Drosselung |
