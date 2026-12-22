# Guide de démarrage projet client

Ce guide explique comment adapter NENE2 pour en faire un petit projet d'API de type client.

Il est volontairement pratique et manuel. L'objectif est de rendre crédible la première livraison du projet avant d'ajouter des générateurs ou de vastes couches de confort au niveau du framework.

## Point de départ

Utilisez ce guide lorsqu'un projet a besoin de :

- une API JSON locale fonctionnelle
- une documentation OpenAPI partageable tôt
- un petit ensemble d'endpoints testés
- une intégration React starter optionnelle
- une inspection MCP locale sûre via des frontières API documentées
- une authentification machine-client basique
- un chemin de vérification de base de données basé sur Docker

NENE2 est une fondation `v1.x`. Le runtime HTTP, le middleware et les frontières de configuration sont stables (voir [ADR 0009](../../adr/0009-v1.0-public-api-scope.md)). Le code d'exemple sous `src/Example/` est fourni uniquement à titre de référence.

## Sandbox de référence pour essais sur le terrain publics (optionnel)

Après le premier milestone local, il peut être utile d'inspecter une **démo publique complète** qui est restée sur le chemin d'échafaudage documenté :

- Dépôt : [`hideyukiMORI/sakura-exhibition-nene2-field-trial`](https://github.com/hideyukiMORI/sakura-exhibition-nene2-field-trial) (basé sur NENE2 **`v0.1.1`**).
- Contenu : APIs JSON en lecture seule modélisées sur une exposition, OpenAPI, PHPUnit, outils MCP locaux et notes d'essai sur le terrain.

Ce n'est **pas** un dépôt de produit officiel et il **n'implique aucune approbation** d'une quelconque exposition réelle. Toutes les données sont des **données de sandbox fictives** — lisez le `README.md` et `SECURITY.md` de ce projet avant de traiter les noms ou années comme des faits.

## Démarrage depuis `composer require`

Si vous démarrez un nouveau projet depuis zéro plutôt que de forker le dépôt NENE2, installez NENE2 comme dépendance Composer :

```bash
mkdir my-project && cd my-project
composer init --name="vendor/my-project" --no-interaction
composer require hideyukimori/nene2:^1.5
```

Puis créez les fichiers minimum manuellement :

**`.env`**
```dotenv
APP_ENV=local
APP_DEBUG=true
APP_NAME="My Project"
DB_ADAPTER=sqlite
```

**`public/index.php`** — contrôleur frontal utilisant le conteneur intégré :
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

Servez localement avec le serveur intégré de PHP :
```bash
php -S localhost:8080 -t public
```

### Ajout de routes personnalisées

Passez des routes personnalisées via `$routeRegistrars` — une `list<callable(Router): void>` facultative acceptée par `RuntimeApplicationFactory` :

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

## Premier setup local

Partez d'un clone propre :

```bash
docker compose build
docker compose run --rm app composer install
docker compose run --rm app composer check
docker compose up -d app
```

Vérifiez l'API et la documentation en local :

```bash
curl -i http://localhost:8080/health
curl -i http://localhost:8080/examples/ping
```

URLs navigateur utiles :

- OpenAPI : `http://localhost:8080/openapi.php`
- Interface Swagger : `http://localhost:8080/docs/`

## Renommage de la frontière du projet

Avant d'ajouter du comportement applicatif, décidez de ce qui est propre au projet et de ce qui reste le socle du framework. Mettez d'abord à jour les métadonnées propres au projet :

- Description du projet dans `README.md`
- Nom et description du package dans `composer.json`
- `info.title`, `info.description` et `info.version` OpenAPI
- Les exemples par défaut qui ne décrivent plus NENE2 lui-même

## Ajout du premier endpoint applicatif

Utilisez `docs/development/endpoint-scaffold.md` pour chaque endpoint JSON livré.

1. Créer ou réutiliser une Issue GitHub ciblée.
2. Ajouter la route dans la plus petite frontière runtime claire.
3. Ajouter le chemin OpenAPI, `operationId`, schéma et exemples.
4. Ajouter des tests runtime proches du comportement de l'endpoint.
5. Laisser `tests/OpenApi/RuntimeContractTest.php` vérifier les exemples de succès documentés.
6. Exécuter un smoke check HTTP local via Docker.

## Garder OpenAPI comme contrat de transfert

OpenAPI doit être mis à jour dans la même PR que le comportement de l'endpoint.

Avant de livrer le projet :

```bash
docker compose run --rm app composer openapi
docker compose run --rm app composer check
```

## Ajouter MCP uniquement via des frontières API

1. Ajouter ou confirmer l'opération OpenAPI.
2. Ajouter une entrée read-only dans `docs/mcp/tools.json`.
3. Exécuter `docker compose run --rm app composer mcp`.
4. Effectuer un smoke test du serveur MCP local, uniquement avec des API locales.

## Protéger les chemins machine-client

```bash
NENE2_MACHINE_API_KEY=local-dev-key docker compose up -d app
curl -i -H 'X-NENE2-API-Key: local-dev-key' http://localhost:8080/machine/health
```

Ne committez pas de vraies clés API, de secrets générés ni de fichiers `.env` locaux.

## Configurer un Dockerfile pour le projet client

Si le projet client utilise `php:8.4-cli` comme image Docker de base, il faut installer
manuellement Composer et les extensions PHP nécessaires, car ils ne sont pas inclus dans l'image `-cli`.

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

## Configurer les outils de qualité

Avec `declare_strict_types` dans `.php-cs-fixer.php`, le fixer est classé comme `risky` et
nécessite `--allow-risky=yes`. Ajoutez-le aux scripts `composer.json` :

```json
{
    "scripts": {
        "cs":     "php-cs-fixer check --diff --allow-risky=yes",
        "cs:fix": "php-cs-fixer fix --allow-risky=yes"
    }
}
```

## Vérifier le comportement de base de données

```bash
docker compose up -d mysql
docker compose run --rm app composer test:database:mysql
```

## Checklist de transfert

Avant de transférer un projet style client, confirmez :

- `README.md` décrit le projet, pas juste le starter.
- `docs/openapi/openapi.yaml` correspond au comportement JSON livré.
- L'interface Swagger se charge localement.
- Les nouveaux endpoints ont des tests runtime et des exemples OpenAPI.
- Les routes protégées documentent les credentials requis sans exposer les valeurs secrètes.
- Les outils MCP, s'il y en a, appellent uniquement les frontières API documentées.
- `docker compose run --rm app composer check` passe.
- Le travail différé est visible dans `nene-origin/internal-docs/nene2/todo/current.md`.

## Prochains documents utiles

- Politique de couche domaine : `docs/development/domain-layer.md`
- Workflow d'échafaudage d'endpoint : `docs/development/endpoint-scaffold.md`
- Recommandations pour le serveur MCP local : `docs/integrations/local-mcp-server.md`
- Politique d'authentification : `docs/development/authentication-boundary.md`
- Stratégie de test de base de données : `docs/development/test-database-strategy.md`
