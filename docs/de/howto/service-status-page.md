# How-to: Service-Status-Seiten-API

> **NENE2 Field Trial 185** — Überwachung des Komponentenzustands, Incident-Lebenszyklus-Management,
> Admin-Schlüssel-Schutz mit `V::secret()` + `hash_equals()`.

---

## Was dieser Field Trial beweist

Eine Service-Status-Seiten-API benötigt:
1. **Komponentenstatus-Verfolgung** — operational / degraded / partial_outage / major_outage
2. **Incident-Lebenszyklus** — investigating → identified → monitoring → resolved
3. **Unveränderlichkeitsschutz** — gelöste Incidents können nicht aktualisiert werden (verhindert ein erneutes Öffnen)
4. **Admin-Schlüssel-Schutz** — `V::secret()` erzwingt zeitkonstanten Vergleich für Schreiboperationen
5. **Status-Enum-Durchsetzung** — `V::enum()`-Allowlist verhindert Einschleusung unbekannter Werte

---

## Endpunkte

| Methode | Pfad | Auth | Beschreibung |
|---|---|---|---|
| `GET` | `/components` | — | Alle Komponenten auflisten (öffentlich) |
| `POST` | `/components` | X-Admin-Key | Komponente erstellen |
| `PATCH` | `/components/{id}` | X-Admin-Key | Komponentenstatus aktualisieren |
| `GET` | `/incidents` | — | Incidents auflisten (öffentlich, `?open=1` für aktive) |
| `GET` | `/incidents/{id}` | — | Incident-Detail mit Aktualisierungs-Timeline |
| `POST` | `/incidents` | X-Admin-Key | Incident erstellen |
| `PATCH` | `/incidents/{id}` | X-Admin-Key | Incident-Status aktualisieren |
| `POST` | `/incidents/{id}/updates` | X-Admin-Key | Aktualisierungsmeldung hinzufügen |

---

## Kernmuster: Admin-Schlüssel-Auth mit `V::secret()`

```php
// V::secret() prüft: $expected !== '' && hash_equals($expected, $actual)
private function requireAdmin(ServerRequestInterface $request): bool
{
    return V::secret($this->adminKey, $request->getHeaderLine('X-Admin-Key'));
}

// Verwendung in jedem Schreib-Handler:
if (!$this->requireAdmin($request)) {
    return $this->responseFactory->create(['error' => 'X-Admin-Key is required.'], 401);
}
```

**Warum `V::secret()` und nicht `=== $key`:**
- `===` bricht vorzeitig ab (Short-Circuit): Timing variiert mit der Übereinstimmungslänge → Timing-Orakel
- `hash_equals()` ist zeitkonstant, unabhängig davon, wo sich die Strings unterscheiden
- Der `$expected !== ''`-Guard verhindert versehentliches Akzeptieren leerer Schlüssel

---

## Status-Enum-Durchsetzung mit `V::enum()`

```php
// V::enum(mixed $raw, string $enumClass): ?\BackedEnum
// Übergibt Klassenname — gibt typisierte Enum-Instanz oder null zurück

$statusEnum = V::enum($body['status'] ?? null, ComponentStatus::class);

if (!$statusEnum instanceof ComponentStatus) {
    return $this->responseFactory->create(
        ['error' => 'status must be one of: ' . implode(', ', ComponentStatus::values()) . '.'],
        422,
    );
}

// $statusEnum ist bereits das korrekte typisierte Enum — kein ::from() nötig
$component = $this->repository->updateComponentStatus($id, $statusEnum);
```

**Warum Enum-Durchsetzung wichtig ist:**
- Ohne sie erreichen beliebige Strings die DB
- Mit ihr werden SQL-Injection-Vektoren über `ORDER BY status` blockiert
- Die Allowlist besteht aus den Cases des Enums selbst — immer synchron

---

## Incident-Lebenszyklus und Übergangsschutz

```php
enum IncidentStatus: string
{
    case Investigating = 'investigating';
    case Identified    = 'identified';
    case Monitoring    = 'monitoring';
    case Resolved      = 'resolved';

    public function isResolved(): bool
    {
        return $this === self::Resolved;
    }
}
```

**Übergangsschutz in jedem Schreib-Handler:**
```php
$incident = $this->repository->findIncidentById($id);

// Aufgelöste Incidents sind unveränderlich — versehentliche Wiedereröffnung verhindern
if ($incident->status->isResolved()) {
    return $this->responseFactory->create(
        ['error' => 'Resolved incidents cannot be updated.'],
        409,
    );
}
```

**Warum 409 (Conflict) und nicht 422 (Unprocessable):**
- Die Anfrage ist syntaktisch gültig
- Der Konflikt besteht mit dem aktuellen Zustand der Ressource
- 409 kommuniziert "gültige Anfrage, falscher Zeitpunkt"

---

## Komponentenstatus-Werte

```php
enum ComponentStatus: string
{
    case Operational   = 'operational';    // alle Systeme funktionieren
    case Degraded      = 'degraded';       // reduzierte Leistung
    case PartialOutage = 'partial_outage'; // einige Funktionen nicht verfügbar
    case MajorOutage   = 'major_outage';   // vollständiger Serviceausfall
}
```

---

## Automatischer `resolved_at`-Zeitstempel

```php
public function updateIncidentStatus(int $id, IncidentStatus $status): ?Incident
{
    $now        = $this->now();
    $resolvedAt = $status->isResolved() ? $now : null;

    $stmt = $this->pdo->prepare(
        'UPDATE incidents SET status = :status, resolved_at = :resolved_at, updated_at = :now WHERE id = :id'
    );
    $stmt->execute(['status' => $status->value, 'resolved_at' => $resolvedAt, ...]);
}
```

Der `resolved_at`-Zeitstempel wird vom Server gesetzt — niemals aus dem Request-Body übernommen.

---

## Integer-ID-Parsing (keine Injection)

```php
private function parseId(ServerRequestInterface $request, string $param): ?int
{
    $raw = Router::param($request, $param);

    // ctype_digit: lehnt Negative, Floats, Strings, Path-Traversal ab
    if ($raw === null || !ctype_digit($raw)) {
        return null;
    }

    $id = (int) $raw;

    return $id > 0 ? $id : null; // lehnt auch 0 ab
}
```

---

## Filter für offene Incidents

```php
// ?open=1 filtert aufgelöste Incidents heraus
$openOnly = isset($params['open']) && $params['open'] === '1';

if ($openOnly) {
    $stmt = $pdo->prepare(
        "SELECT * FROM incidents WHERE status != 'resolved' ORDER BY created_at DESC"
    );
} else {
    $stmt = $pdo->query('SELECT * FROM incidents ORDER BY created_at DESC');
}
```

---

## Vollständiges Incident-Lebenszyklus-Beispiel

```
POST /incidents          → 201 {status: "investigating", impact: "major"}
POST /incidents/1/updates → 201 {message: "Root cause identified."}
PATCH /incidents/1       → 200 {status: "identified"}
PATCH /incidents/1       → 200 {status: "monitoring"}
PATCH /incidents/1       → 200 {status: "resolved", resolved_at: "2026-05-26T..."}
PATCH /incidents/1       → 409 Resolved incidents cannot be updated.
GET /incidents?open=1    → 200 {count: 0}  — aufgelöste nicht mehr angezeigt
```

---

## Testergebnisse

```
46 Tests / 93 Assertions — alle PASS
PHPStan Level 8 — keine Fehler
PHP CS Fixer — sauber
```

---

## Wichtigste Erkenntnisse

| Muster | Regel |
|---|---|
| Admin-Schlüssel-Auth | `V::secret()` — zeitkonstantes `hash_equals()`, schützt vor einem leeren Schlüssel |
| Enum-Validierung | `V::enum($raw, EnumClass::class)` — gibt typisiertes Enum oder null zurück |
| Übergangsschutz | Aktuellen Zustand vor Änderung prüfen — 409 bei gelösten Incidents |
| `resolved_at` | Vom Server gesetzter Zeitstempel, niemals aus Request-Body |
| Integer-IDs | `ctype_digit()` + `> 0`-Guard — lehnt Strings, negative Werte und 0 ab |
| Öffentlicher Lesezugriff | Keine Auth für GET-Endpunkte — Status-Seiten sollen öffentlich sein |
| Unveränderlicher Verlauf | Incident-Aktualisierungen sind append-only — kein Bearbeiten/Löschen |

Vollständiges Beispiel: [`../NENE2-FT/statuslog/`](https://github.com/hideyukiMORI/NENE2-examples) im Beispiel-Repository.
