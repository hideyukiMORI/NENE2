# Rate-Limiting hinzufügen

Diese Anleitung zeigt, wie Sie Ihre NENE2-Anwendung mit Request-Rate-Limiting schützen können,
indem Sie `ThrottleMiddleware` und `RateLimitStorageInterface` verwenden.

**Voraussetzung**: Sie haben eine funktionierende NENE2-Anwendung. Falls nicht, beginnen Sie mit dem [Tutorial](../tutorial/first-api.md).

---

## Produktionsanforderung — gemeinsamer Speicher

> **Warnung**: `InMemoryRateLimitStorage` (unten im Schnellstart gezeigt) ist **nicht für den
> Produktionsbetrieb geeignet**. PHP-FPM startet mehrere Worker-Prozesse, die keinen Speicher
> teilen, und der In-Memory-Speicher wird bei jeder Anfrage neu aufgebaut. Der Zähler summiert sich daher
> nie auf, und das Limit wird faktisch umgangen. Verwenden Sie in jedem
> Mehrprozess- oder Mehrserver-Deployment ein gemeinsames Speicher-Backend (Redis, Memcached
> oder eine Datenbank).
>
> Eine Redis-Implementierung finden Sie unter [Speicher-Backend austauschen](#speicher-backend-austauschen).

---

## Schnellstart

Fügen Sie `ThrottleMiddleware` zu `RuntimeApplicationFactory` hinzu. Der eingebaute `InMemoryRateLimitStorage`
ist nur für lokale Entwicklung und Einzelprozess-Tests geeignet.

```php
use Nene2\Error\ProblemDetailsResponseFactory;
use Nene2\Http\RuntimeApplicationFactory;
use Nene2\Middleware\InMemoryRateLimitStorage;
use Nene2\Middleware\ThrottleMiddleware;
use Nyholm\Psr7\Factory\Psr17Factory;

$psr17    = new Psr17Factory();
$problems = new ProblemDetailsResponseFactory($psr17, $psr17);
$storage  = new InMemoryRateLimitStorage();

$throttle = new ThrottleMiddleware(
    problemDetails: $problems,
    storage:        $storage,
    limit:          60,   // erlaubte Anfragen pro Zeitfenster
    windowSeconds:  60,   // Länge des Zeitfensters in Sekunden
);

$app = (new RuntimeApplicationFactory(
    $psr17,
    $psr17,
    throttleMiddleware: $throttle,
))->create();
```

`ThrottleMiddleware` befindet sich an Position 8 im Middleware-Stack — nach der Authentifizierung,
sodass Sie bei Bedarf Limits pro authentifiziertem Benutzer festlegen können (siehe unten [Benutzerdefinierter Schlüssel-Extraktor](#benutzerdefinierter-schlussel-extraktor)).

---

## Funktionsweise

Bei jeder Anfrage geht die Middleware wie folgt vor:

1. Sie berechnet einen Schlüssel für den Client (Standard: `REMOTE_ADDR`).
2. Sie erhöht den Zähler im Speicher-Backend.
3. Liegt der Zähler **auf oder unter** dem Limit, lässt sie die Anfrage durch und fügt Rate-Limit-Header hinzu.
4. Wenn der Zähler **das Limit überschreitet**, gibt sie `429 Too Many Requests` mit Problem Details zurück.

### Response-Header

Jede Antwort (einschließlich 429) enthält diese Header:

| Header | Wert |
|---|---|
| `X-RateLimit-Limit` | Konfiguriertes Limit pro Zeitfenster |
| `X-RateLimit-Remaining` | Verbleibende Anfragen im aktuellen Zeitfenster |
| `X-RateLimit-Reset` | Unix-Zeitstempel, zu dem das Zeitfenster zurückgesetzt wird |
| `Retry-After` | Sekunden, bis das Zeitfenster zurückgesetzt wird (nur bei 429) |

### 429-Response-Body

```json
{
  "type": "https://nene2.dev/problems/too-many-requests",
  "title": "Too Many Requests",
  "status": 429,
  "detail": "Rate limit exceeded. Try again in 42 seconds.",
  "instance": "/examples/notes"
}
```

---

## Benutzerdefinierter Schlüssel-Extraktor

Standardmäßig ist der Schlüssel die Client-IP-Adresse (`REMOTE_ADDR`). Übergeben Sie eine `Closure`,
um Limits pro authentifiziertem Benutzer, API-Schlüssel oder einer anderen Dimension festzulegen.

```php
$throttle = new ThrottleMiddleware(
    problemDetails: $problems,
    storage:        $storage,
    limit:          1000,
    windowSeconds:  3600,
    keyExtractor:   static function (ServerRequestInterface $request): string {
        // Die verifizierten Claims verwenden, die BearerTokenMiddleware als Request-Attribut speichert.
        $claims = $request->getAttribute('nene2.auth.claims');
        return is_array($claims) && isset($claims['sub']) ? 'user:' . $claims['sub'] : 'anonymous';
    },
);
```

---

## Speicher-Backend austauschen

`InMemoryRateLimitStorage` speichert Zähler im PHP-Prozessspeicher. Dieser Speicher wird in FPM-Deployments
bei jeder Anfrage zurückgesetzt und **nicht zwischen Prozessen geteilt**. Für die Produktion
benötigen Sie einen gemeinsam genutzten Speicher wie Redis.

Implementieren Sie `RateLimitStorageInterface`:

```php
use Nene2\Middleware\RateLimitStorageInterface;

final class RedisRateLimitStorage implements RateLimitStorageInterface
{
    public function __construct(private \Redis $redis) {}

    /** @return array{count: int, reset_at: int} */
    public function hit(string $key, int $windowSeconds): array
    {
        $redisKey = "rate:{$key}";
        $count    = (int) $this->redis->incr($redisKey);

        if ($count === 1) {
            $this->redis->expire($redisKey, $windowSeconds);
        }

        $ttl     = max(0, (int) $this->redis->ttl($redisKey));
        $resetAt = time() + $ttl;

        return ['count' => $count, 'reset_at' => $resetAt];
    }
}
```

Injizieren Sie ihn dann anstelle von `InMemoryRateLimitStorage`:

```php
$throttle = new ThrottleMiddleware(
    problemDetails: $problems,
    storage:        new RedisRateLimitStorage($redis),
    limit:          200,
    windowSeconds:  60,
);
```

---

## Designentscheidungen

Siehe [ADR 0010](/adr/0010-rate-limiting) für die Begründung folgender Entscheidungen:

- Wahl des Fixed-Window-Algorithmus
- IP-basierter Standardschlüssel
- Header-Konventionen (`X-RateLimit-*`, `Retry-After`)
- Abstraktionsgrenze `RateLimitStorageInterface`

---

## Nächster Schritt

Siehe [Problem-Details-Typen](../reference/problem-details-types.md) für die vollständige `429`-Fehlerstruktur
oder [Health-Check hinzufügen](./add-health-check.md) für eine ergänzende Observability-Funktion.
