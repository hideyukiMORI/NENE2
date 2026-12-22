# How-to: Circuit Breaker

> **FT-Referenz**: FT298 (`NENE2-FT/circuitlog`) — Circuit-Breaker-Muster: Zustandsautomat mit den drei Zuständen closed/open/half_open, konfigurierbarer Fehlerschwellenwert, timeout-basierter automatischer Übergang zu half_open, 503 Service Unavailable bei offenem Circuit, rein lesende `isCallAllowed()`-Prüfung, 15 Tests / 28 Assertions PASS.

Das Circuit-Breaker-Muster verhindert Kaskadenausfälle beim Aufruf externer Dienste. Statt dass sich langsame oder fehlgeschlagene Aufrufe aufstauen, öffnet sich der Circuit und lehnt Aufrufe sofort ab, bis sich die Abhängigkeit erholt hat.

## Drei Zustände

```
Closed ──(N aufeinanderfolgende Fehler)──▶ Open ──(Timeout abgelaufen)──▶ Half-Open
  ▲                                                                             │
  └────────────────────────────(Erfolg)───────────────────────────────────────┘
  Half-Open ──(Fehler)──▶ Open
```

| Zustand | Verhalten |
|---------|-----------|
| **Closed** | Normal — Aufrufe werden durchgelassen. Fehleranzahl erhöht sich bei jedem Fehler. |
| **Open** | Aufrufe werden sofort mit 503 abgelehnt. Bleibt nach `failure_threshold` aufeinanderfolgenden Fehlern für `timeoutSeconds` offen. |
| **Half-Open** | Probeaufrufe werden erlaubt. Erfolg → Closed (Reset). Fehler → erneut Open. |

## Schema

```sql
CREATE TABLE IF NOT EXISTS circuits (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    name              TEXT    NOT NULL UNIQUE,
    state             TEXT    NOT NULL DEFAULT 'closed',
    failure_count     INTEGER NOT NULL DEFAULT 0,
    failure_threshold INTEGER NOT NULL DEFAULT 5,
    open_until        TEXT,
    half_open_at      TEXT,
    last_failure_at   TEXT,
    updated_at        TEXT    NOT NULL
);
```

Der Circuit-Name ist in der Regel der Bezeichner des externen Dienstes (z. B. `payment-gateway`, `email-svc`). Mehrere unabhängige Circuits können koexistieren.

## Ergebnisse aufzeichnen

```php
// Nach einem erfolgreichen Aufruf des externen Dienstes:
$this->repo->recordSuccess($circuitName, $now);

// Nach einem fehlgeschlagenen Aufruf:
$this->repo->recordFailure($circuitName, $now, timeoutSeconds: 30);
```

`recordFailure()` entscheidet über den Übergang:
- Wenn `failure_count + 1 >= failure_threshold` → Zustand auf `open` setzen, `open_until = now + timeout` berechnen.
- Wenn noch unter dem Schwellenwert → `failure_count` erhöhen, im Zustand `closed` bleiben.
- Wenn im Zustand `half_open` → jeder Fehler öffnet den Circuit sofort wieder.

## Prüfen, ob ein Aufruf erlaubt ist

```php
$circuit = $this->repo->maybeTransitionToHalfOpen($name, $now);

if (!$circuit->isCallAllowed($now)) {
    // Sofort 503 zurückgeben — den externen Dienst nicht aufrufen
    return $problems->create($request, 'service-unavailable', 'Circuit is open.', 503);
}

// Aufruf versuchen...
```

`maybeTransitionToHalfOpen()` vor der `isCallAllowed()`-Prüfung bei jeder Anfrage aufrufen. Dies löst den `Open → Half-Open`-Übergang aus, sobald `open_until` abgelaufen ist, und lässt den Probeaufruf durch.

```php
public function isCallAllowed(string $now): bool
{
    return match ($this->state) {
        CircuitState::Closed   => true,
        CircuitState::Open     => $now >= ($this->openUntil ?? ''),
        CircuitState::HalfOpen => true,
    };
}
```

## Half-Open-Timing

Der `Open → Half-Open`-Übergang erfolgt lazy: Er findet beim nächsten Aufruf von `maybeTransitionToHalfOpen()` nach Ablauf von `open_until` statt. Dies ist beabsichtigt — es vermeidet Hintergrund-Timer und bindet Zustandsänderungen an eingehende Anfragen.

## Abstimmung von Fehlerschwellenwert und Timeout

| Abhängigkeitstyp | Empfohlener Schwellenwert | Empfohlener Timeout |
|------------------|--------------------------|---------------------|
| Datenbank (kritisch) | 3–5 | 10–30s |
| Externe API | 5–10 | 30–60s |
| Nicht kritischer Dienst | 10–20 | 60–120s |

Höhere Schwellenwerte reduzieren Fehlalarme, die durch vorübergehende Störungen entstehen. Längere Timeouts geben Abhängigkeiten mehr Erholungszeit, verlängern aber die für den Kunden sichtbare Beeinträchtigung.

## Mehrere Circuits pro Dienst

Unterschiedliche Circuit-Namen für unterschiedliche Fehlerdomänen verwenden:

```
payment-gateway/charge
payment-gateway/refund
email-svc/transactional
email-svc/marketing
```

Dies verhindert, dass ein Fehler im Refund-Endpunkt Charge-Versuche blockiert.

## Antwort bei offenem Circuit

`503 Service Unavailable` mit `open_until` im Response-Body zurückgeben, damit Clients wissen, wann sie es erneut versuchen können:

```php
return $problems->create($request, 'service-unavailable', 'Circuit is open.', 503, null, [
    'open_until' => $circuit->openUntil,
]);
```

Clients und Load Balancer, die `503` respektieren, können das Routing zu dieser Instanz einstellen, solange der Circuit offen ist.

## Design-Entscheidungen

**Warum DB-gestützter Zustand statt In-Memory?** Ein In-Memory-Zustand geht beim Neustart verloren und wird nicht zwischen PHP-FPM-Workern geteilt. Ein DB-Zustand ist über alle Worker hinweg konsistent und übersteht Neustarts, auf Kosten einer zusätzlichen DB-Abfrage pro geschütztem Aufruf. Für Pfade mit hohem Durchsatz kommt Redis mit atomaren Inkrement-Operationen in Betracht.

**Warum lazy Half-Open-Übergang?** Proaktive Hintergrundübergänge erfordern einen Scheduler oder Daemon. Lazy Übergänge sind einfacher, benötigen keinen Scheduler und sind für die meisten Web-APIs ausreichend, bei denen das Request-Volumen sicherstellt, dass die Prüfung zeitnah ausgeführt wird.

**Warum wird `failure_count` bei jedem Erfolg zurückgesetzt?** Dadurch zählt der Circuit Breaker nur "aufeinanderfolgende Fehler". Eine Alternative ist "Fehlerrate über ein gleitendes Fenster" (z. B. > 50 % Fehler in den letzten 60 Sekunden). Das gleitende Fenster ist genauer für Dienste mit niedrigem, aber stetigem Traffic; das Zählen aufeinanderfolgender Fehler ist einfacher und reicht für Dienste aus, die entweder voll funktionsfähig oder ausgefallen sind.

---

## Was Sie NICHT tun sollten

| Anti-Pattern | Risiko |
|---|---|
| Kein `UNIQUE(name)`-Constraint | Gleichzeitiges Anlegen erzeugt mehrere Zeilen für denselben Circuit |
| Kein Timeout bei offenem Circuit | Circuit bleibt nach Schwellenwertüberschreitung für immer offen |
| Kein half_open-Zustand | Circuit wechselt direkt von Open zu Closed; keine Überprüfung per Probeaufruf |
| 200 zurückgeben, wenn Circuit offen ist | Aufrufer glauben, der Aufruf war erfolgreich; nachgelagerte Fehler bleiben verborgen |
| Kein `open_until` in 503-Antwort | Aufrufer versuchen es sofort erneut (Thundering Herd); Zeitpunkt für den nächsten Versuch mitgeben |
| String `"true"` als Erfolg akzeptieren | JSON-Typverwechslung; strikt `is_bool()` verwenden |
| `isCallAllowed()` ohne vorheriges `maybeTransitionToHalfOpen()` prüfen | Offener Circuit wird nie half_open; Aufrufe werden nach `open_until` ohne Probezustand durchgelassen |
| Nur In-Memory-Zustand | Zustand geht beim Worker-Neustart verloren und wird nicht zwischen PHP-FPM-Workern geteilt |
