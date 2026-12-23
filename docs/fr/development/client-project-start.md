# Guide de démarrage d'un projet client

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

## Sandbox public de référence issu d'un essai sur le terrain (facultatif)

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

> **Note :** `RuntimeContainerFactory` assemble le runtime NENE2 complet, y compris les routes d'exemple du CRUD Note (`/examples/notes/*`). Elles sont inoffensives mais visibles. Pour n'utiliser que vos propres routes, assemblez la pile manuellement (voir ci-dessous).

Lancez l'application en local avec le serveur intégré de PHP :
```bash
php -S localhost:8080 -t public
```

### Ajout de routes personnalisées

Passez des routes personnalisées via `$routeRegistrars` — une `list<callable(Router): void>` facultative acceptée par `RuntimeApplicationFactory` :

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
                // Les paramètres de chemin sont stockés sous Router::PARAMETERS_ATTRIBUTE, et non comme attributs individuels.
                $params = $req->getAttribute(Router::PARAMETERS_ATTRIBUTE, []);
                return $json->create(['id' => (int) ($params['id'] ?? 0)]);
            });
        },
    ],
))->create();
```

Les registrars de routes s'exécutent après l'enregistrement des routes intégrées du framework. Pour accéder aux paramètres de chemin, lisez toujours `Router::PARAMETERS_ATTRIBUTE`. Voir `docs/development/endpoint-scaffold.md` pour les détails.

## Première installation locale

Partez d'un clone propre :

```bash
docker compose build
docker compose run --rm app composer install
docker compose run --rm app composer check
docker compose up -d app
```

Vérifiez l'API et la documentation en local :

```bash
curl -i http://localhost:8200/health
curl -i http://localhost:8200/examples/ping
```

URL utiles à ouvrir dans le navigateur :

- OpenAPI : `http://localhost:8200/openapi.php`
- Interface Swagger : `http://localhost:8200/docs/`

## Renommage de la frontière du projet

Avant d'ajouter du comportement applicatif, décidez de ce qui est propre au projet et de ce qui continue de relever du socle du framework.

Mettez d'abord à jour les métadonnées propres au projet :

- Description du projet dans `README.md`
- Nom et description du paquet dans `composer.json`, lorsque le projet ne reste pas le paquet du framework NENE2
- `info.title`, `info.description` et `info.version` OpenAPI
- Les exemples par défaut qui ne doivent plus décrire NENE2 lui-même

Laissez les éléments suivants inchangés, sauf si l'application en est réellement responsable :

- Les namespaces bas niveau du framework dans `src/`
- La forme des Problem Details
- Le comportement de l'identifiant de requête
- Le workflow d'échafaudage d'endpoint
- Les commandes de test et d'analyse statique

## Ajout du premier endpoint applicatif

Utilisez `docs/development/endpoint-scaffold.md` pour chaque endpoint JSON livré.

Pour le premier endpoint client :

1. Créer ou réutiliser une Issue GitHub ciblée.
2. Ajouter la route dans la frontière du runtime la plus restreinte qui reste claire.
3. Ajouter le chemin OpenAPI, l'`operationId`, le schéma et les exemples.
4. Ajouter des tests runtime proches du comportement de l'endpoint.
5. Laisser `tests/OpenApi/RuntimeContractTest.php` vérifier les exemples de succès documentés.
6. Exécuter un smoke check HTTP local via Docker.

Gardez les premiers endpoints minces. Déplacez le comportement vers des cas d'utilisation ou de petits services dès qu'une route dépasse la simple démonstration du runtime. Voir `docs/development/domain-layer.md` pour la convention UseCase → RepositoryInterface → adaptateur PDO et le pattern de câblage du conteneur.

## Garder OpenAPI comme contrat de livraison

OpenAPI doit être mis à jour dans la même PR que le comportement de l'endpoint.

Chaque endpoint doit inclure :

- Un `operationId` stable
- Un résumé et une description concis
- Le schéma et l'exemple de la réponse de succès
- Les réponses Problem Details pertinentes
- Des exigences de sécurité uniquement lorsque le middleware correspondant existe

Avant de livrer le projet, exécutez :

```bash
docker compose run --rm app composer openapi
docker compose run --rm app composer check
```

## Ajouter MCP uniquement via des frontières API

Commencez par un comportement d'API public ou en lecture seule. N'ajoutez les métadonnées MCP qu'une fois que l'endpoint existe dans OpenAPI.

Si un endpoint doit devenir un outil MCP local :

1. Ajouter ou confirmer l'opération OpenAPI.
2. Ajouter une entrée pour un outil en lecture seule dans `docs/mcp/tools.json`.
3. Exécuter `docker compose run --rm app composer mcp`.
4. Effectuer un smoke test du serveur MCP local, uniquement avec des API locales.

Les recommandations sur MCP en local se trouvent dans `docs/integrations/local-mcp-server.md`.

N'exposez pas via des outils MCP un accès direct à la base de données ou au système de fichiers, ni un comportement réservé à la production.

## Protéger les chemins destinés aux clients machine

Utilisez l'en-tête existant `X-NENE2-API-Key` uniquement pour les chemins destinés aux clients machine.

Pour les tests en local :

```bash
NENE2_MACHINE_API_KEY=local-dev-key docker compose up -d app
curl -i -H 'X-NENE2-API-Key: local-dev-key' http://localhost:8200/machine/health
```

Ne committez pas de vraies clés API, de secrets générés ni de fichiers `.env` locaux.

La politique d'authentification se trouve dans `docs/development/authentication-boundary.md`.
Le workflow de smoke test de la route protégée en local se trouve dans `docs/development/machine-client-smoke.md`.

## Configurer un Dockerfile pour le projet client

Si le projet client utilise `php:8.4-cli` comme image Docker de base, il faut installer
manuellement Composer et les extensions PHP manquantes, car ils ne sont pas tous inclus dans l'image `-cli`.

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

Notes sur les extensions et les paquets :

| Extension | Requise quand |
|---|---|
| `pdo` | Toujours (base PDO) |
| `pdo_sqlite` | `DB_ADAPTER=sqlite` |
| `pdo_mysql` | `DB_ADAPTER=mysql` |
| `libsqlite3-dev` | Dépendance de compilation de `pdo_sqlite` |
| `libonig-dev` | Dépendance de compilation de `mbstring` (utilisée par certaines dépendances de NENE2) |

Pour une configuration Docker Compose complète avec un service MySQL, prenez pour référence le fichier `compose.yaml` du dépôt
NENE2.

## Configurer les outils de qualité

Si vous activez la règle `declare_strict_types` dans `.php-cs-fixer.php` lors de la mise en place de PHP-CS-Fixer, notez qu'elle est classée comme `risky` et
nécessite l'option `--allow-risky=yes`. Pour ne pas l'oublier, ajoutez-la aux scripts de votre `composer.json` :

```json
{
    "scripts": {
        "cs":     "php-cs-fixer check --diff --allow-risky=yes",
        "cs:fix": "php-cs-fixer fix --allow-risky=yes"
    }
}
```

Sans `--allow-risky=yes`, la commande de vérification se termine en erreur même en l'absence de
véritables violations de style.

## Vérifier le comportement de base de données

Par défaut, les tests de l'adaptateur de base de données utilisent SQLite et s'exécutent dans le cadre de la vérification standard.

N'utilisez la vérification MySQL que lorsque le comportement doit être contrôlé avec une base de données de service :

```bash
docker compose up -d mysql
docker compose run --rm app composer test:database:mysql
```

La stratégie de base de données se trouve dans `docs/development/test-database-strategy.md`.

## Liste de contrôle de livraison

Avant de livrer un projet de type client, vérifiez les points suivants :

- `README.md` décrit le projet, et pas seulement le starter.
- `docs/openapi/openapi.yaml` correspond au comportement JSON livré.
- L'interface Swagger se charge localement.
- Les nouveaux endpoints ont des tests runtime et des exemples OpenAPI.
- Les routes protégées documentent les credentials requis sans exposer les valeurs secrètes.
- Les outils MCP, s'il y en a, appellent uniquement les frontières API documentées.
- `docker compose run --rm app composer check` réussit.
- Les vérifications du frontend réussissent lorsque le starter React fait partie de la livraison.
- Le travail différé est visible dans `nene-origin/internal-docs/nene2/todo/current.md` ou dans un outil de suivi propre au projet.

## Prochains documents utiles

- Politique de la couche domaine : `docs/development/domain-layer.md`
- Workflow d'échafaudage d'endpoint : `docs/development/endpoint-scaffold.md`
- Recommandations pour le serveur MCP local : `docs/integrations/local-mcp-server.md`
- Configuration du client MCP local : `docs/integrations/local-mcp-client-configuration.md`
- Politique des outils MCP : `docs/integrations/mcp-tools.md`
- Frontière d'authentification : `docs/development/authentication-boundary.md`
- Workflow de smoke test des clients machine : `docs/development/machine-client-smoke.md`
- Stratégie de base de données de test : `docs/development/test-database-strategy.md`
- Politique de release : `docs/development/release-v0.1.x-policy.md`
- Jalon actuel : `docs/milestones/2026-05-client-delivery-hardening.md`
- Issue GitHub : `#150`
