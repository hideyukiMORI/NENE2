# Startleitfaden für Kundenprojekte

Diese Anleitung erklärt, wie Sie auf Basis von NENE2 ein kleines API-Projekt im Stil eines Kundenprojekts aufsetzen.

Sie ist bewusst praxisnah und manuell gehalten. Ziel ist es, die erste Projektübergabe überzeugend zu gestalten, bevor Generatoren oder umfangreiche Komfortschichten des Frameworks hinzukommen.

## Ausgangspunkt

Verwenden Sie diese Anleitung, wenn ein Projekt Folgendes benötigt:

- eine laufende lokale JSON-API
- OpenAPI-Dokumentation, die früh geteilt werden kann
- einen kleinen Satz getesteter Endpunkte
- optionale React-Starter-Integration
- sichere lokale MCP-Inspektion über dokumentierte API-Grenzen
- grundlegende Authentifizierung für Maschinen-Clients
- einen Docker-basierten Datenbank-Verifizierungspfad

NENE2 ist eine `v1.x`-Grundlage. Die Grenzen der zentralen HTTP-Laufzeit, der Middleware und der Konfiguration sind stabil (siehe [ADR 0009](../../adr/0009-v1.0-public-api-scope.md)). Der Note/Tag-Beispielcode unter `src/Example/` dient nur als Referenz.

## Öffentliche Referenz-Sandbox aus einem Field Trial (optional)

Nach dem ersten lokalen Meilenstein kann es helfen, sich eine **abgeschlossene öffentliche Demo** anzusehen, die durchgehend dem dokumentierten Scaffold-Ablauf gefolgt ist:

- Repository: [`hideyukiMORI/sakura-exhibition-nene2-field-trial`](https://github.com/hideyukiMORI/sakura-exhibition-nene2-field-trial) (basiert auf NENE2 **`v0.1.1`**).
- Inhalt: rein lesende JSON-APIs zum Thema Ausstellungen, OpenAPI, PHPUnit, lokale MCP-Tools und Markdown-Notizen zum Field Trial.

Dies ist **kein** offizielles Produkt-Repository und **stellt keine Empfehlung** einer echten Ausstellung dar. Alle Daten sind **fiktive Sandbox-Daten** — lesen Sie `README.md` und `SECURITY.md` dieses Projekts, bevor Sie Namen oder Jahre als Fakten behandeln.

## Start mit `composer require`

Wenn Sie ein neues Projekt von Grund auf starten, statt das NENE2-Repository zu forken, installieren Sie NENE2 als Composer-Abhängigkeit:

```bash
mkdir my-project && cd my-project
composer init --name="vendor/my-project" --no-interaction
composer require hideyukimori/nene2:^1.5
```

Erstellen Sie dann die mindestens erforderlichen Dateien manuell:

**`.env`**
```dotenv
APP_ENV=local
APP_DEBUG=true
APP_NAME="My Project"
DB_ADAPTER=sqlite
```

**`public/index.php`** — Front-Controller, der den eingebauten Container verwendet:
```php
<?php
declare(strict_types=1);

use Nene2\Http\ResponseEmitter;
use Nene2\Http\RuntimeContainerFactory;
use Nyholm\Psr7\Factory\Psr17Factory;
use Nyholm\Psr7Server\ServerRequestCreator;
use Psr\Http\Server\RequestHandlerInterface;

require dirname(__DIR__) . '/vendor/autoload.php';

$container = (new RuntimeContainerFactory(dirname(__DIR__)))->create();
$psr17     = $container->get(Psr17Factory::class);
$request   = (new ServerRequestCreator($psr17, $psr17, $psr17, $psr17))->fromGlobals();
$response  = $container->get(RequestHandlerInterface::class)->handle($request);
$container->get(ResponseEmitter::class)->emit($response);
```

> **Hinweis:** `RuntimeContainerFactory` verdrahtet die vollständige NENE2-Laufzeit einschließlich der Note-CRUD-Beispielrouten (`/examples/notes/*`). Diese sind harmlos, aber sichtbar. Wenn Sie nur Ihre eigenen Routen verwenden möchten, verdrahten Sie den Stack manuell (siehe unten).

Starten Sie die Anwendung lokal mit dem in PHP eingebauten Webserver:
```bash
php -S localhost:8080 -t public
```

### Benutzerdefinierte Routen hinzufügen

Übergeben Sie eigene Routen über `$routeRegistrars` — eine optionale `list<callable(Router): void>`, die `RuntimeApplicationFactory` entgegennimmt:

```php
use Nene2\Http\JsonResponseFactory;
use Nene2\Http\RuntimeApplicationFactory;
use Nene2\Routing\Router;
use Nyholm\Psr7\Factory\Psr17Factory;
use Psr\Http\Message\ServerRequestInterface;

$psr17 = new Psr17Factory();
$json  = new JsonResponseFactory($psr17, $psr17);

$app = (new RuntimeApplicationFactory(
    $psr17,
    $psr17,
    routeRegistrars: [
        static function (Router $router) use ($json): void {
            $router->get('/items/{id}', static function (ServerRequestInterface $req) use ($json) {
                // Pfadparameter liegen unter Router::PARAMETERS_ATTRIBUTE, nicht als einzelne Attribute.
                $params = $req->getAttribute(Router::PARAMETERS_ATTRIBUTE, []);
                return $json->create(['id' => (int) ($params['id'] ?? 0)]);
            });
        },
    ],
))->create();
```

Routen-Registrare werden ausgeführt, nachdem die eingebauten Framework-Routen registriert wurden. Lesen Sie Pfadparameter immer über `Router::PARAMETERS_ATTRIBUTE` aus. Details finden Sie in `docs/development/endpoint-scaffold.md`.

## Erste lokale Einrichtung

Beginnen Sie mit einem sauberen Checkout:

```bash
docker compose build
docker compose run --rm app composer install
docker compose run --rm app composer check
docker compose up -d app
```

Prüfen Sie die lokale API und die Dokumentation:

```bash
curl -i http://localhost:8200/health
curl -i http://localhost:8200/examples/ping
```

Nützliche Browser-URLs:

- OpenAPI: `http://localhost:8200/openapi.php`
- Swagger UI: `http://localhost:8200/docs/`

## Projektgrenze umbenennen

Entscheiden Sie vor dem Hinzufügen von Anwendungsverhalten, was projektspezifisch ist und was Framework-Grundlage bleibt.

Aktualisieren Sie zuerst die projektbezogenen Metadaten:

- Projektbeschreibung in `README.md`
- Paketname und -beschreibung in `composer.json`, wenn das Projekt nicht das NENE2-Framework-Paket bleibt
- OpenAPI `info.title`, `info.description` und `info.version`
- Standardbeispiele, die nicht mehr NENE2 selbst beschreiben sollen

Lassen Sie Folgendes unverändert, sofern die Anwendung es nicht wirklich selbst verantwortet:

- Low-Level-Framework-Namespaces in `src/`
- Form der Problem Details
- Verhalten der Request-ID
- Endpunkt-Scaffold-Workflow
- Befehle für Tests und statische Analyse

## Ersten Anwendungsendpunkt hinzufügen

Verwenden Sie `docs/development/endpoint-scaffold.md` für jeden ausgelieferten JSON-Endpunkt.

Für den ersten Client-Endpunkt:

1. Ein klar abgegrenztes GitHub Issue erstellen oder wiederverwenden.
2. Die Route an der kleinsten klar abgegrenzten Laufzeitgrenze hinzufügen.
3. Den OpenAPI-Pfad, `operationId`, Schema und Beispiele hinzufügen.
4. Laufzeittests nahe am Verhalten des Endpunkts hinzufügen.
5. `tests/OpenApi/RuntimeContractTest.php` die dokumentierten Erfolgsbeispiele verifizieren lassen.
6. Einen lokalen HTTP-Smoke-Check über Docker ausführen.

Halten Sie frühe Endpunkte schlank. Verlagern Sie das Verhalten in Use-Cases oder kleine Services, sobald eine Route über eine einfache Laufzeitdemonstration hinauswächst. Die Konvention Use-Case → RepositoryInterface → PDO-Adapter und das Muster für die Container-Verdrahtung finden Sie in `docs/development/domain-layer.md`.

## OpenAPI als Übergabevertrag behalten

OpenAPI sollte im selben PR wie das Endpunkt-Verhalten aktualisiert werden.

Jeder Endpunkt sollte Folgendes enthalten:

- eine stabile `operationId`
- eine prägnante Zusammenfassung und Beschreibung
- Schema und Beispiel der Erfolgsantwort
- die relevanten Problem-Details-Antworten
- Sicherheitsanforderungen nur dann, wenn passende Middleware vorhanden ist

Führen Sie vor der Übergabe des Projekts Folgendes aus:

```bash
docker compose run --rm app composer openapi
docker compose run --rm app composer check
```

## MCP nur über API-Grenzen hinzufügen

Beginnen Sie mit öffentlichem oder rein lesendem API-Verhalten. Fügen Sie MCP-Metadaten erst hinzu, wenn der Endpunkt in OpenAPI vorhanden ist.

Wenn ein Endpunkt zu einem lokalen MCP-Tool werden soll:

1. Die OpenAPI-Operation hinzufügen oder prüfen, ob sie bereits vorhanden ist.
2. Einen Eintrag für ein Read-only-Tool in `docs/mcp/tools.json` hinzufügen.
3. `docker compose run --rm app composer mcp` ausführen.
4. Smoke-Tests des lokalen MCP-Servers nur gegen lokale APIs ausführen.

Die Anleitung zum lokalen MCP-Server finden Sie in `docs/integrations/local-mcp-server.md`.

Stellen Sie über MCP-Tools weder direkten Datenbank- oder Dateisystemzugriff noch ausschließlich in der Produktion vorhandenes Verhalten bereit.

## Pfade für Maschinen-Clients schützen

Verwenden Sie den vorhandenen Header `X-NENE2-API-Key` ausschließlich für Pfade von Maschinen-Clients.

Für lokale Tests:

```bash
NENE2_MACHINE_API_KEY=local-dev-key docker compose up -d app
curl -i -H 'X-NENE2-API-Key: local-dev-key' http://localhost:8200/machine/health
```

Committen Sie keine echten API-Schlüssel, generierten Secrets oder lokalen `.env`-Dateien.

Die Authentifizierungsrichtlinie finden Sie in `docs/development/authentication-boundary.md`.
Der lokale Smoke-Workflow für geschützte Routen ist in `docs/development/machine-client-smoke.md` beschrieben.

## Dockerfile für das Kundenprojekt einrichten

Wenn das Kundenprojekt `php:8.4-cli` als Docker-Basis-Image verwendet, müssen Composer und
fehlende PHP-Erweiterungen manuell installiert werden, da sie im `-cli`-Image nicht alle enthalten sind.

```dockerfile
FROM php:8.4-cli

RUN apt-get update && apt-get install -y \
    libsqlite3-dev libonig-dev curl unzip \
    && docker-php-ext-install pdo pdo_sqlite pdo_mysql \
    && curl -sS https://getcomposer.org/installer \
       | php -- --install-dir=/usr/local/bin --filename=composer \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY composer.json composer.lock ./
RUN composer install --no-dev --optimize-autoloader
COPY . .
```

Hinweise zu Erweiterungen und Paketen:

| Erweiterung | Erforderlich, wenn |
|---|---|
| `pdo` | Immer (PDO-Basis) |
| `pdo_sqlite` | `DB_ADAPTER=sqlite` |
| `pdo_mysql` | `DB_ADAPTER=mysql` |
| `libsqlite3-dev` | Build-Abhängigkeit für `pdo_sqlite` |
| `libonig-dev` | Build-Abhängigkeit für `mbstring` (von einigen NENE2-Abhängigkeiten verwendet) |

Ein vollständiges Docker-Compose-Setup mit MySQL-Service finden Sie als Referenz in `compose.yaml` im
NENE2-Repository.

## Qualitätswerkzeuge für das Kundenprojekt einrichten

Wenn Sie beim Einrichten von PHP-CS-Fixer in `.php-cs-fixer.php` die Regel `declare_strict_types` aktivieren, wird diese Regel als `risky`
klassifiziert und benötigt das Flag `--allow-risky=yes`. Nehmen Sie es in die Skripte in `composer.json` auf, damit es nicht vergessen wird:

```json
{
    "scripts": {
        "cs":     "php-cs-fixer check --diff --allow-risky=yes",
        "cs:fix": "php-cs-fixer fix --allow-risky=yes"
    }
}
```

Ohne `--allow-risky=yes` endet der Prüfbefehl mit einem Fehler, auch wenn keine tatsächlichen
Stilverstöße vorliegen.

## Datenbankverhalten verifizieren

Standardmäßig verwenden die Datenbankadapter-Tests SQLite und laufen als Teil der Standardprüfung.

Verwenden Sie die MySQL-Verifizierung nur, wenn das Verhalten gegen eine Service-Datenbank geprüft werden soll:

```bash
docker compose up -d mysql
docker compose run --rm app composer test:database:mysql
```

Die Datenbankstrategie finden Sie in `docs/development/test-database-strategy.md`.

## Übergabe-Checkliste

Prüfen Sie vor der Übergabe eines Projekts im Stil eines Kundenprojekts Folgendes:

- `README.md` beschreibt das Projekt, nicht nur den Starter.
- `docs/openapi/openapi.yaml` entspricht dem ausgelieferten JSON-Verhalten.
- Swagger UI lädt lokal.
- Neue Endpunkte haben Laufzeittests und OpenAPI-Beispiele.
- Geschützte Routen dokumentieren erforderliche Zugangsdaten, ohne Secret-Werte preiszugeben.
- MCP-Tools, falls vorhanden, rufen nur dokumentierte API-Grenzen auf.
- `docker compose run --rm app composer check` ist erfolgreich.
- Die Frontend-Prüfungen sind erfolgreich, wenn der React-Starter Teil der Übergabe ist.
- Zurückgestellte Arbeit ist in `nene-origin/internal-docs/nene2/todo/current.md` oder einem projektspezifischen Tracker sichtbar.

## Nützliche Folgedokumente

- Richtlinie für die Domänenschicht: `docs/development/domain-layer.md`
- Endpunkt-Scaffold-Workflow: `docs/development/endpoint-scaffold.md`
- Lokale MCP-Server-Anleitung: `docs/integrations/local-mcp-server.md`
- Lokale MCP-Client-Konfiguration: `docs/integrations/local-mcp-client-configuration.md`
- MCP-Tool-Richtlinie: `docs/integrations/mcp-tools.md`
- Authentifizierungsgrenze: `docs/development/authentication-boundary.md`
- Smoke-Ablauf für Maschinen-Clients: `docs/development/machine-client-smoke.md`
- Datenbanktest-Strategie: `docs/development/test-database-strategy.md`
- Release-Richtlinie: `docs/development/release-v0.1.x-policy.md`
- Aktueller Meilenstein: `docs/milestones/2026-05-client-delivery-hardening.md`
- GitHub Issue: `#150`
