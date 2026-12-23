# Endpunkt-Scaffold-Workflow

Dieser Workflow stellt sicher, dass ein neuer NENE2-JSON-Endpunkt über Laufzeitcode, OpenAPI, Tests und optionale MCP-Metadaten hinweg konsistent ist.

Er ist derzeit bewusst manuell gehalten. Das Ziel ist es, die Schritte zu klären, bevor Generatoren hinzugefügt werden.

## Grundsatz

Ein Endpunkt ist erst vollständig, wenn sein Verhalten an allen relevanten Stellen sichtbar ist:

- Laufzeitroute und Handler
- OpenAPI-Pfad, Antwortschema und Beispiele
- Laufzeit- oder Handler-Tests
- Vertragstests anhand von `docs/openapi/openapi.yaml`
- Aktualisierung des MCP-Katalogs, wenn der Endpunkt ein Tool werden soll
- Aktualisierung der Dokumentation, wenn der Endpunkt Projektrichtlinien oder -workflows ändert

## Standardverfahren

1. Ein klar abgegrenztes GitHub Issue erstellen oder wiederverwenden.
2. Die Laufzeitroute an der kleinsten geeigneten Handler-Grenze hinzufügen oder aktualisieren.
3. Den OpenAPI-Pfad mit `operationId`, Beispielen, Erfolgsschema und Problem-Details-Antworten hinzufügen.
4. Tests nahe am Verhalten hinzufügen oder aktualisieren.
5. **Wenn eine neue Entität eine neue Datenbanktabelle einführt**: eine Phinx-Migration in `database/migrations/` und einen Schema-Snapshot in `database/schema/` hinzufügen. Vor den HTTP-Smoke-Tests `composer migrations:migrate` ausführen.
6. Zuerst die gezielten Tests ausführen, dann `docker compose run --rm app composer check`.
7. Wenn der Endpunkt über Docker erreichbar ist, einen lokalen HTTP-Smoke-Check ausführen.
8. `nene-origin/internal-docs/nene2/todo/current.md`, Meilenstein-Dokumente oder den MCP-Katalog nur aktualisieren, wenn der Endpunkt die aktuelle Arbeit betrifft.

## Laufzeitroute

In der aktuellen minimalen Laufzeit liegen die Beispielrouten in `RuntimeApplicationFactory`.

Scaffold-Beispiel:

```text
GET /examples/ping
```

Zurückgegebene Antwort:

```json
{
  "message": "pong",
  "status": "ok"
}
```

Dieser Endpunkt dient dazu, den Workflow durchzuspielen. Mit wachsendem Funktionsumfang sollten sich Anwendungs-Endpunkte zu dünnen Handlern entwickeln, die an Use-Cases delegieren. Das Muster Use-Case → Repository → Handler finden Sie in `docs/development/domain-layer.md`.

### Pfadparameter

Der Router speichert die ermittelten Pfadparameter als assoziatives Array unter `Router::PARAMETERS_ATTRIBUTE` — nicht als einzelne PSR-7-Request-Attribute.

```php
use Nene2\Routing\Router;

$router->get('/items/{id}', static function (ServerRequestInterface $request) use ($json): ResponseInterface {
    $params = $request->getAttribute(Router::PARAMETERS_ATTRIBUTE, []);
    $id = (int) ($params['id'] ?? 0);

    // $id enthält nun den ermittelten Wert aus dem URL-Segment
    return $json->create(['id' => $id]);
});
```

Ein Aufruf von `$request->getAttribute('id')` gibt `null` zurück. Lesen Sie immer aus `Router::PARAMETERS_ATTRIBUTE`.

Ein vollständiges Beispiel finden Sie in `src/Example/Note/GetNoteByIdHandler.php`.

### Wann ein Use-Case eingeführt werden sollte

Fügen Sie einen Use-Case hinzu, wenn der Handler sonst Geschäftslogik enthalten würde:

- Filtern nach Eigentümer oder Konto
- Prüfen von Eindeutigkeit oder Vorbedingungen
- Anwenden von Regeln für Zustandsübergänge
- Koordinieren mehrerer Repositorys

Belassen Sie Smoke- und Health-Endpunkte als einfache Handler ohne Use-Case.

## OpenAPI-Anforderungen

Jeder ausgelieferte JSON-Endpunkt sollte Folgendes enthalten:

- eine stabile `operationId`
- eine kurze Zusammenfassung und eine unbedenkliche Beschreibung
- `200`-Antwortschema und `ok`-Beispiel
- geeignete Problem-Details-Antworten (`401`, `413`, `500` usw.)
- Sicherheitsanforderungen nur, wenn entsprechende Middleware existiert

Laufzeit-Vertragstests lesen automatisch `docs/openapi/openapi.yaml` und validieren dokumentierte `200`-Beispiele für JSON-Endpunkte.

## Testanforderungen

Verwenden Sie zuerst die am engsten gefassten sinnvollen Prüfungen:

```bash
docker compose run --rm app vendor/bin/phpunit tests/HttpRuntimeTest.php tests/OpenApi/RuntimeContractTest.php
```

Führen Sie dann die vollständige Backend-Prüfung aus:

```bash
docker compose run --rm app composer check
```

Führen Sie für Endpunkte, die über Docker bereitgestellt werden, einen lokalen Smoke-Check aus:

```bash
curl -i http://localhost:8200/examples/ping
```

## Beziehung zu MCP

Wenn ein neuer Endpunkt ein MCP-Tool werden soll:

1. Zuerst die OpenAPI-Operation hinzufügen.
2. Einen Eintrag für ein Read-only-Tool in `docs/mcp/tools.json` nur hinzufügen, wenn das Tool die öffentliche API-Grenze sicher aufrufen kann.
3. `docker compose run --rm app composer mcp` ausführen.
4. Schreibende, administrative und destruktive Tools ausklammern, bis das Verhalten für Authentifizierung, Autorisierung und Audit dokumentiert und implementiert ist.

## Nicht-Ziele

- Endpunkt-Dateien automatisch generieren, bevor sich der manuelle Workflow als nützlich erwiesen hat.
- Routenverhalten hinter magischer Controller-Erkennung verbergen.
- Den MCP-Katalog standardmäßig für jeden Endpunkt aktualisieren.
- OpenAPI-Validierung zur Laufzeit voraussetzen, bevor Routen- und Schema-Muster stabil sind.

## Verwandte Themen

- Laufzeit: `src/Http/RuntimeApplicationFactory.php`
- OpenAPI: `docs/openapi/openapi.yaml`
- Laufzeit-Vertragstests: `tests/OpenApi/RuntimeContractTest.php`
- Richtlinie zur Request-Validierung: `docs/development/request-validation.md`
- Richtlinie für die Domänenschicht: `docs/development/domain-layer.md`
- MCP-Tool-Richtlinie: `docs/integrations/mcp-tools.md`
