# Workflow d'échafaudage d'endpoint

Ce workflow maintient la cohérence des nouveaux endpoints JSON de NENE2 entre le code runtime, OpenAPI, les tests et les métadonnées MCP optionnelles.

Il est volontairement manuel pour le moment. L'objectif est de clarifier les étapes avant d'ajouter des générateurs.

## Positionnement

Un endpoint n'est complet que lorsque son comportement est visible dans tous les endroits concernés :

- Route runtime et handler
- Chemin OpenAPI, schéma de réponse et exemples
- Tests du runtime ou des handlers
- Tests de contrat via `docs/openapi/openapi.yaml`
- Mise à jour du catalogue MCP si l'endpoint devient un outil
- Mise à jour de la documentation si l'endpoint modifie les politiques ou workflows du projet

## Procédure standard

1. Créer ou réutiliser une Issue GitHub ciblée.
2. Ajouter ou mettre à jour la route runtime dans la frontière de handler appropriée la plus restreinte.
3. Ajouter le chemin OpenAPI avec `operationId`, exemples, schéma de succès et réponses Problem Details.
4. Ajouter ou mettre à jour les tests proches du comportement.
5. **Lorsqu'une nouvelle entité introduit une nouvelle table de base de données** : ajouter une migration Phinx dans `database/migrations/` et un snapshot du schéma dans `database/schema/`. Exécuter `composer migrations:migrate` avant les smoke tests HTTP.
6. Exécuter d'abord les tests ciblés, puis `docker compose run --rm app composer check`.
7. Si l'endpoint est accessible via Docker, exécuter un smoke check HTTP local.
8. Mettre à jour `nene-origin/internal-docs/nene2/todo/current.md`, les documents de jalon ou le catalogue MCP uniquement si l'endpoint a une incidence sur les travaux en cours.

## Route runtime

Dans le runtime minimal actuel, les routes d'exemple se trouvent dans `RuntimeApplicationFactory`.

Exemple d'échafaudage :

```text
GET /examples/ping
```

Réponse retournée :

```json
{
  "message": "pong",
  "status": "ok"
}
```

Cet endpoint sert à mettre le workflow à l'épreuve. À mesure que le comportement s'enrichit, les endpoints applicatifs doivent migrer vers des handlers fins qui délèguent aux cas d'utilisation. Voir `docs/development/domain-layer.md` pour le pattern UseCase → Repository → Handler.

### Paramètres de chemin

Le routeur stocke les paramètres de chemin capturés dans un tableau associatif, sous `Router::PARAMETERS_ATTRIBUTE` — ils ne sont **pas** définis comme des attributs individuels de la requête PSR-7.

```php
use Nene2\Routing\Router;

$router->get('/items/{id}', static function (ServerRequestInterface $request) use ($json): ResponseInterface {
    $params = $request->getAttribute(Router::PARAMETERS_ATTRIBUTE, []);
    $id = (int) ($params['id'] ?? 0);

    // $id contient maintenant la valeur extraite du segment d'URL
    return $json->create(['id' => $id]);
});
```

Un appel à `$request->getAttribute('id')` retourne `null`. Lisez toujours depuis `Router::PARAMETERS_ATTRIBUTE`.

Voir `src/Example/Note/GetNoteByIdHandler.php` pour un exemple d'utilisation complet.

### Quand introduire un cas d'utilisation

Ajoutez un cas d'utilisation lorsque le handler contiendrait sinon de la logique métier :

- filtrage par propriétaire ou par compte
- vérification de l'unicité ou de préconditions
- application de règles de transition d'état
- coordination de plusieurs repositories

Gardez les endpoints de smoke test et de santé sous forme de handlers simples, sans cas d'utilisation.

## Exigences OpenAPI

Chaque endpoint JSON livré doit inclure :

- un `operationId` stable
- un résumé court et une description sûre
- un schéma de réponse `200` et un exemple `ok`
- des réponses Problem Details appropriées (`401`, `413`, `500`, etc.)
- des exigences de sécurité uniquement si le middleware correspondant existe

Les tests de contrat runtime lisent automatiquement `docs/openapi/openapi.yaml` et valident les exemples `200` documentés des endpoints JSON.

## Exigences de test

Utilisez d'abord la vérification la plus ciblée :

```bash
docker compose run --rm app vendor/bin/phpunit tests/HttpRuntimeTest.php tests/OpenApi/RuntimeContractTest.php
```

Puis exécutez la vérification backend complète :

```bash
docker compose run --rm app composer check
```

Pour les endpoints servis via Docker, exécutez un smoke check local :

```bash
curl -i http://localhost:8200/examples/ping
```

## Relation avec MCP

Si un nouvel endpoint devient un outil MCP :

1. Ajouter d'abord l'opération OpenAPI.
2. Ajouter une entrée pour un outil en lecture seule dans `docs/mcp/tools.json` uniquement si l'outil peut appeler la frontière API publique en toute sécurité.
3. Exécuter `docker compose run --rm app composer mcp`.
4. Laisser hors périmètre les outils de mutation, d'administration et destructifs jusqu'à ce que l'authentification, l'autorisation et le comportement d'audit soient documentés et implémentés.

## Hors périmètre

- Générer automatiquement des fichiers d'endpoint avant que le workflow manuel ait prouvé son utilité.
- Cacher le comportement des routes avec une détection magique de contrôleurs.
- Mettre à jour le catalogue MCP pour tous les endpoints par défaut.
- Exiger la validation OpenAPI à l'exécution avant que les patterns de routes et de schémas soient stables.

## Documentation associée

- Runtime : `src/Http/RuntimeApplicationFactory.php`
- OpenAPI : `docs/openapi/openapi.yaml`
- Tests de contrat runtime : `tests/OpenApi/RuntimeContractTest.php`
- Politique de validation des requêtes : `docs/development/request-validation.md`
- Politique de la couche domaine : `docs/development/domain-layer.md`
- Politique des outils MCP : `docs/integrations/mcp-tools.md`
