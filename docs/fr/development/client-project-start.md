# Guide de démarrage projet client

Ce guide explique comment adapter NENE2 pour en faire un petit projet d'API de type client.

Il est volontairement pratique et manuel. L'objectif est de rendre crédible la première livraison du projet avant d'ajouter des générateurs ou de vastes couches utilitaires au framework.

## Point de départ

Utilisez ce guide lorsqu'un projet a besoin de :

- une API JSON locale fonctionnelle
- une documentation OpenAPI partageable tôt
- un petit ensemble d'endpoints testés
- une intégration facultative du starter React
- une inspection MCP locale sûre via des frontières API documentées
- une authentification de base pour les clients machine
- un parcours de vérification de la base de données fondé sur Docker

NENE2 est une fondation `v1.x`. Le cœur du runtime HTTP, les middleware et les frontières de configuration sont stables (voir [ADR 0009](../../adr/0009-v1.0-public-api-scope.md)). Le code d'exemple Note/Tag sous `src/Example/` est fourni uniquement à titre de référence.

## Sandbox de référence pour essais sur le terrain publics (optionnel)

Après le premier jalon local, il peut être utile d'inspecter une **démo publique achevée** qui a suivi la procédure d'échafaudage documentée :

- Dépôt : [`hideyukiMORI/sakura-exhibition-nene2-field-trial`](https://github.com/hideyukiMORI/sakura-exhibition-nene2-field-trial) (basé sur NENE2 **`v0.1.1`**).
- Contenu : API JSON en lecture seule sur le thème d'une exposition, OpenAPI, PHPUnit, outils MCP locaux et notes d'essai sur le terrain en Markdown.

Ce n'est **pas** un dépôt de produit officiel et il **n'implique aucune approbation** d'une quelconque exposition réelle. Toutes les données sont des **données de sandbox fictives** — lisez le `README.md` et `SECURITY.md` de ce projet avant de considérer les noms ou les années comme des faits.

## Démarrage depuis `composer require`

Si vous démarrez un nouveau projet depuis zéro plutôt que de forker le dépôt NENE2, installez NENE2 comme dépendance Composer :

```bash
mkdir my-project && cd my-project
composer init --name="vendor/my-project" --no-interaction
composer require hideyukimori/nene2:^1.5
```

Créez ensuite manuellement les fichiers strictement nécessaires :

**`.env`**
```dotenv
APP_ENV=local
APP_DEBUG=true
APP_NAME="My Project"
DB_ADAPTER=sqlite
```

**`public/index.php`** — front controller utilisant le conteneur intégré :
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

Lancez l'application en local avec le serveur intégré de PHP :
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

URL utiles à ouvrir dans le navigateur :

- OpenAPI : `http://localhost:8080/openapi.php`
- Interface Swagger : `http://localhost:8080/docs/`

## Renommage de la frontière du projet

Avant d'ajouter du comportement applicatif, décidez de ce qui est propre au projet et de ce qui continue de relever du socle du framework. Mettez d'abord à jour les métadonnées propres au projet :

- Description du projet dans `README.md`
- Nom et description du paquet dans `composer.json`, lorsque le projet ne reste pas le paquet du framework NENE2
- `info.title`, `info.description` et `info.version` OpenAPI
- Les exemples par défaut qui ne doivent plus décrire NENE2 lui-même

## Ajout du premier endpoint applicatif

Utilisez `docs/development/endpoint-scaffold.md` pour chaque endpoint JSON livré.

1. Créer ou réutiliser une Issue GitHub ciblée.
2. Ajouter la route dans la frontière du runtime la plus restreinte qui reste claire.
3. Ajouter le chemin OpenAPI, l'`operationId`, le schéma et les exemples.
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
2. Ajouter une entrée pour un outil en lecture seule dans `docs/mcp/tools.json`.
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

Si vous activez la règle `declare_strict_types` dans `.php-cs-fixer.php`, notez qu'elle est classée comme `risky` et
nécessite l'option `--allow-risky=yes`. Pour ne pas l'oublier, ajoutez-la aux scripts de votre `composer.json` :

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

Avant de livrer un projet de type client, vérifiez les points suivants :

- `README.md` décrit le projet, et pas seulement le starter.
- `docs/openapi/openapi.yaml` correspond au comportement JSON livré.
- L'interface Swagger se charge localement.
- Les nouveaux endpoints ont des tests runtime et des exemples OpenAPI.
- Les routes protégées documentent les credentials requis sans exposer les valeurs secrètes.
- Les outils MCP, s'il y en a, appellent uniquement les frontières API documentées.
- `docker compose run --rm app composer check` réussit.
- Le travail différé est visible dans `nene-origin/internal-docs/nene2/todo/current.md` ou dans un outil de suivi propre au projet.

## Prochains documents utiles

- Politique de la couche domaine : `docs/development/domain-layer.md`
- Workflow d'échafaudage d'endpoint : `docs/development/endpoint-scaffold.md`
- Recommandations pour le serveur MCP local : `docs/integrations/local-mcp-server.md`
- Frontière d'authentification : `docs/development/authentication-boundary.md`
- Stratégie de test de base de données : `docs/development/test-database-strategy.md`
