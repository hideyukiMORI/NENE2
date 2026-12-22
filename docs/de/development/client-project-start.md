# Client-Projekt-Startanleitung

Diese Anleitung erklärt, wie Sie auf Basis von NENE2 ein kleines API-Projekt im Stil eines Kundenprojekts aufsetzen.

Sie ist bewusst praxisnah und manuell gehalten. Ziel ist es, die erste Projektübergabe überzeugend zu gestalten, bevor Generatoren oder umfangreiche Komfortschichten des Frameworks hinzukommen.

## Ausgangspunkt

Verwenden Sie diese Anleitung, wenn ein Projekt Folgendes benötigt:

- eine laufende lokale JSON-API
- OpenAPI-Dokumentation, die früh geteilt werden kann
- einen kleinen Satz getesteter Endpoints
- optionale React-Starter-Integration
- sichere lokale MCP-Inspektion über dokumentierte API-Grenzen
- grundlegende Authentifizierung für Maschinen-Clients
- einen Docker-basierten Datenbank-Verifikationspfad

NENE2 ist eine `v1.x`-Grundlage. Die Grenzen der zentralen HTTP-Laufzeit, der Middleware und der Konfiguration sind stabil (siehe [ADR 0009](../../adr/0009-v1.0-public-api-scope.md)). Der Note/Tag-Beispielcode unter `src/Example/` dient nur als Referenz.

## Öffentliche Feldtest-Referenz-Sandbox (optional)

Nach dem ersten lokalen Meilenstein kann es helfen, sich eine **abgeschlossene öffentliche Demo** anzusehen, die durchgehend dem dokumentierten Scaffold-Ablauf gefolgt ist:

- Repository: [`hideyukiMORI/sakura-exhibition-nene2-field-trial`](https://github.com/hideyukiMORI/sakura-exhibition-nene2-field-trial) (basiert auf NENE2 **`v0.1.1`**).
- Inhalt: rein lesende JSON-APIs zum Thema Ausstellungen, OpenAPI, PHPUnit, lokale MCP-Tools und Markdown-Feldtest-Notizen.

Dies ist **kein** offizielles Produkt-Repository und **stellt keine Empfehlung** einer echten Ausstellung dar. Alle Daten sind **fiktive Sandbox-Daten** — lesen Sie `README.md` und `SECURITY.md` dieses Projekts, bevor Sie Namen oder Jahre als Fakten behandeln.

## Start von `composer require`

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

**`public/index.php`** — Front Controller, der den eingebauten Container verwendet:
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

Starten Sie die Anwendung lokal mit dem in PHP eingebauten Webserver:
```bash
php -S localhost:8080 -t public
```

### Benutzerdefinierte Routen hinzufügen

Übergeben Sie eigene Routen über `$routeRegistrars` — eine optionale `list<callable(Router): void>`, die `RuntimeApplicationFactory` entgegennimmt:

```php
use Nene2\Http\RuntimeApplicationFactory;
use Nene2\Routing\Router;

$app = (new RuntimeApplicationFactory(
    $psr17,
    $psr17,
    routeRegistrars: [
        static function (Router $router) use ($json): void {
            $router->get('/items/{id}', static function (ServerRequestInterface $req) use ($json) {
                $params = $req->getAttribute(Router::PARAMETERS_ATTRIBUTE, []);
                return $json->create(['id' => (int) ($params['id'] ?? 0)]);
            });
        },
    ],
))->create();
```

## Erste Lokale Einrichtung

Beginnen Sie mit einem sauberen Checkout:

```bash
docker compose build
docker compose run --rm app composer install
docker compose run --rm app composer check
docker compose up -d app
```

Prüfen Sie die lokale API und die Dokumentation:

```bash
curl -i http://localhost:8080/health
curl -i http://localhost:8080/examples/ping
```

Nützliche Browser-URLs:

- OpenAPI: `http://localhost:8080/openapi.php`
- Swagger UI: `http://localhost:8080/docs/`

## Projektgrenze umbenennen

Entscheiden Sie vor dem Hinzufügen von Anwendungsverhalten, was projektspezifisch ist und was Framework-Grundlage bleibt. Aktualisieren Sie zuerst die projektbezogenen Metadaten:

- Projektbeschreibung in `README.md`
- Paketname und -beschreibung in `composer.json`, wenn das Projekt nicht das NENE2-Framework-Paket bleibt
- OpenAPI `info.title`, `info.description` und `info.version`
- Standardbeispiele, die nicht mehr NENE2 selbst beschreiben sollen

## Ersten Anwendungsendpunkt hinzufügen

Verwenden Sie `docs/development/endpoint-scaffold.md` für jeden ausgelieferten JSON-Endpoint.

1. Ein klar abgegrenztes GitHub Issue erstellen oder wiederverwenden.
2. Die Route an der kleinsten klar abgegrenzten Laufzeitgrenze hinzufügen.
3. Den OpenAPI-Pfad, `operationId`, Schema und Beispiele hinzufügen.
4. Laufzeittests nahe am Verhalten des Endpoints hinzufügen.
5. `tests/OpenApi/RuntimeContractTest.php` die dokumentierten Erfolgsbeispiele verifizieren lassen.
6. Einen lokalen HTTP-Smoke-Check über Docker ausführen.

## OpenAPI als Übergabevertrag behalten

OpenAPI sollte im selben PR wie das Endpoint-Verhalten aktualisiert werden.

Führen Sie vor der Übergabe Folgendes aus:

```bash
docker compose run --rm app composer openapi
docker compose run --rm app composer check
```

## MCP nur über API-Grenzen hinzufügen

1. Die OpenAPI-Operation hinzufügen oder prüfen, ob sie bereits vorhanden ist.
2. Einen Eintrag für ein Read-only-Tool in `docs/mcp/tools.json` hinzufügen.
3. `docker compose run --rm app composer mcp` ausführen.
4. Smoke-Tests des lokalen MCP-Servers nur gegen lokale APIs ausführen.

## Machine-Client-Pfade schützen

```bash
NENE2_MACHINE_API_KEY=local-dev-key docker compose up -d app
curl -i -H 'X-NENE2-API-Key: local-dev-key' http://localhost:8080/machine/health
```

Committen Sie keine echten API-Schlüssel, generierten Secrets oder lokalen `.env`-Dateien.

## Dockerfile für das Client-Projekt einrichten

Wenn das Kundenprojekt `php:8.4-cli` als Docker-Basis-Image verwendet, müssen Composer und die
benötigten PHP-Erweiterungen manuell installiert werden, da sie im `-cli`-Image nicht enthalten sind.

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

## Qualitätswerkzeuge für das Client-Projekt einrichten

Wenn Sie in `.php-cs-fixer.php` die Regel `declare_strict_types` aktivieren, wird diese Regel als `risky`
klassifiziert und benötigt das Flag `--allow-risky=yes`. Ohne dieses Flag endet der Prüfbefehl mit einem Fehler, auch wenn keine Stilverstöße vorliegen. Nehmen Sie es in die Skripte in `composer.json` auf, damit es nicht vergessen wird:

```json
{
    "scripts": {
        "cs":     "php-cs-fixer check --diff --allow-risky=yes",
        "cs:fix": "php-cs-fixer fix --allow-risky=yes"
    }
}
```

## Datenbankverhalten verifizieren

```bash
docker compose up -d mysql
docker compose run --rm app composer test:database:mysql
```

## Übergabe-Checkliste

Prüfen Sie vor der Übergabe eines Projekts im Stil eines Kundenprojekts Folgendes:

- `README.md` beschreibt das Projekt, nicht nur den Starter.
- `docs/openapi/openapi.yaml` entspricht dem ausgelieferten JSON-Verhalten.
- Swagger UI lädt lokal.
- Neue Endpoints haben Laufzeittests und OpenAPI-Beispiele.
- Geschützte Routen dokumentieren erforderliche Anmeldedaten, ohne Secret-Werte preiszugeben.
- MCP-Tools, falls vorhanden, rufen nur dokumentierte API-Grenzen auf.
- `docker compose run --rm app composer check` ist erfolgreich.
- Zurückgestellte Arbeit ist in `nene-origin/internal-docs/nene2/todo/current.md` oder einem projektspezifischen Tracker sichtbar.

## Nützliche Folgedokumente

- Domain-Layer-Richtlinie: `docs/development/domain-layer.md`
- Endpoint-Scaffold-Workflow: `docs/development/endpoint-scaffold.md`
- Lokale MCP-Server-Anleitung: `docs/integrations/local-mcp-server.md`
- Authentifizierungsgrenze: `docs/development/authentication-boundary.md`
- Datenbanktest-Strategie: `docs/development/test-database-strategy.md`
