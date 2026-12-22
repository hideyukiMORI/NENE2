# Health Check hinzufügen

Diese Anleitung zeigt, wie Sie den `GET /health`-Endpunkt um Health Checks für Abhängigkeiten erweitern,
indem Sie `HealthCheckInterface` verwenden.

**Voraussetzung**: Sie haben eine funktionierende NENE2-Anwendung. Falls nicht, beginnen Sie mit dem [Tutorial](../tutorial/first-api.md).

---

## Funktionsweise der Health Checks

`GET /health` gibt immer einen Basis-Payload zurück:

```json
{ "service": "NENE2", "status": "ok", "timestamp": "2026-05-18T12:00:00+00:00" }
```

Wenn Sie `HealthCheckInterface`-Implementierungen registrieren, fügt der Endpunkt eine `checks`-Map hinzu:

- Alle Checks bestehen → `200 OK`, `"status": "ok"`, jeder Check zeigt `"ok"`
- Mindestens ein Check schlägt fehl → `503 Service Unavailable`, `"status": "degraded"`, fehlgeschlagener Check zeigt `"error"`

---

## Schnellstart

Implementieren Sie `HealthCheckInterface` und übergeben Sie die Implementierung an `RuntimeApplicationFactory`:

```php
use Nene2\Http\HealthCheckInterface;
use Nene2\Http\HealthStatus;
use Nene2\Http\RuntimeApplicationFactory;
use Nyholm\Psr7\Factory\Psr17Factory;

final class CacheHealthCheck implements HealthCheckInterface
{
    // Der Rückgabewert von name() wird zum Schlüssel in der "checks"-Map.
    public function name(): string { return 'cache'; }

    public function check(): HealthStatus
    {
        return $this->ping() ? HealthStatus::Ok : HealthStatus::Error;
    }

    private function ping(): bool { /* ... */ return true; }
}

$psr17 = new Psr17Factory();

$app = (new RuntimeApplicationFactory(
    $psr17,
    $psr17,
    healthChecks: [new CacheHealthCheck()],
))->create();
```

**Antwort bei fehlerfreiem Zustand** (`200 OK`):

```json
{
  "service": "NENE2",
  "status": "ok",
  "timestamp": "2026-05-18T12:00:00+00:00",
  "checks": { "cache": "ok" }
}
```

**Antwort bei eingeschränktem Zustand** (`503 Service Unavailable`):

```json
{
  "service": "NENE2",
  "status": "degraded",
  "timestamp": "2026-05-18T12:00:00+00:00",
  "checks": { "cache": "error" }
}
```

---

## Die DatabaseHealthCheck-Referenzimplementierung verwenden

`src/Example/Health/DatabaseHealthCheck` ist ein sofort einsatzbereiter Check für PDO-Datenbankverbindungen.
Er ist Teil von `src/Example/` — kopieren Sie ihn und passen Sie ihn für Ihr eigenes Projekt an.

```php
use Nene2\Example\Health\DatabaseHealthCheck;

$app = (new RuntimeApplicationFactory(
    $psr17,
    $psr17,
    healthChecks: [new DatabaseHealthCheck($pdoConnection)],
))->create();
```

Der Check führt `SELECT 1` aus und gibt bei Erfolg `HealthStatus::Ok` und bei jeder Ausnahme `HealthStatus::Error` zurück.

> **Hinweis**: `DatabaseHealthCheck` befindet sich in `src/Example/` — es handelt sich um eine Referenzimplementierung,
> nicht um eine stabile API. Kopieren Sie ihn in Ihre Anwendung und passen Sie ihn an Ihre Bedürfnisse an.

---

## Mehrere Health Checks

Übergeben Sie so viele Checks wie nötig. Jeder Check läuft unabhängig; schlägt einer fehl, verschlechtert sich der Gesamtstatus.

```php
$app = (new RuntimeApplicationFactory(
    $psr17,
    $psr17,
    healthChecks: [
        new DatabaseHealthCheck($pdoConnection),
        new CacheHealthCheck($redis),
        new ExternalApiHealthCheck($httpClient),
    ],
))->create();
```

Antwort, wenn die Datenbank fehlerfrei ist, der Cache-Check aber fehlschlägt:

```json
{
  "service": "NENE2",
  "status": "degraded",
  "timestamp": "2026-05-18T12:00:00+00:00",
  "checks": {
    "database": "ok",
    "cache": "error",
    "external-api": "ok"
  }
}
```

---

## Ausnahmen in Checks behandeln

Wenn Ihre `check()`-Methode eine Ausnahme wirft, behandelt `RuntimeApplicationFactory` sie wie die Rückgabe von `HealthStatus::Error` — der Status wird zu `"degraded"`,
der Check zeigt `"error"`. Sie müssen keine Ausnahmen innerhalb von `check()` abfangen.

---

## Nächster Schritt

Siehe [HTTP-Endpunkte](../reference/http-endpoints.md) für das vollständige `/health`-Antwortschema,
oder [Rate-Limiting hinzufügen](./add-rate-limiting.md) zur Begrenzung der Anfragerate.
