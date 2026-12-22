# Intégration du serveur MCP local

L'intégration du serveur MCP local doit aider les agents à inspecter et à vérifier NENE2 à travers des frontières documentées.

C'est une aide au développement, pas une porte dérobée vers la production.

## Positionnement

Un serveur MCP local peut exposer des outils de lecture et d'écriture alignés sur le catalogue OpenAPI livré. Les outils d'écriture nécessitent un JWT et ne sont disponibles que lorsque `NENE2_LOCAL_JWT_SECRET` est défini.

Il doit utiliser :

- L'API HTTP publique locale
- La documentation versionnée
- `docs/mcp/tools.json`
- Les commandes locales sûres documentées

## Premier serveur local

NENE2 inclut un premier serveur MCP stdio, réservé à un usage local :

```bash
docker compose run --rm app php tools/local-mcp-server.php
```

Par défaut, il appelle l'API locale sur `http://localhost:8200`. Remplacez l'URL de base en dehors du dépôt si nécessaire :

```bash
docker compose run --rm -e NENE2_LOCAL_API_BASE_URL=http://localhost:8200 app php tools/local-mcp-server.php
```

Lorsque vous exécutez le serveur dans Docker en ciblant le service Compose `app`, utilisez le nom du service comme URL de base de l'API :

```bash
docker compose run --rm -e NENE2_LOCAL_API_BASE_URL=http://app app php tools/local-mcp-server.php
```

### Prérequis de base de données pour les outils d'écriture

Les outils de lecture (`getHealth`, `listExampleNotes`, `getExampleNoteById`, etc.) nécessitent uniquement le conteneur `app`.

Les outils d'écriture (`createExampleNote`, `updateExampleNoteById`, `deleteExampleNoteById`) appellent des endpoints qui enregistrent des données dans la base. Avant d'appeler les outils d'écriture, démarrez MySQL et appliquez les migrations :

```bash
docker compose up -d mysql
docker compose run --rm app composer migrations:migrate
```

Sans cette étape, les appels aux outils d'écriture retournent HTTP 500 sans autre détail. Si un outil d'écriture retourne 500, vérifiez que MySQL est en cours d'exécution et que les migrations sont appliquées avant de chercher plus loin.

Le serveur prend en charge les méthodes suivantes :

- `initialize`
- `tools/list`
- `tools/call`

Les outils sont chargés depuis `docs/mcp/tools.json`. Les outils alignés sur OpenAPI sont exposés, en lecture seule (`safety: read`) comme en écriture (`safety: write`).

Les outils de lecture (tels que `getHealth`, `getFrameworkSmoke`, `listExampleNotes` et `getExampleNoteById`) correspondent à des requêtes HTTP GET, sauf `machineDatabasePreflight`, qui correspond à POST. Les arguments deviennent des paramètres de chemin ou de chaîne de requête.

Les outils d'écriture (`createExampleNote`, `updateExampleNoteById`, `deleteExampleNoteById`) correspondent respectivement à des requêtes HTTP POST, PUT et DELETE. Les paramètres de chemin sont interpolés à partir des arguments ; les arguments restants sont envoyés comme corps de requête JSON.

Le serveur communique sur stdio par messages JSON-RPC délimités par des sauts de ligne ; il est destiné aux clients MCP locaux et aux vérifications de développement, pas à une utilisation directe depuis un navigateur.

Des exemples concrets de configuration de client MCP local se trouvent dans `docs/integrations/local-mcp-client-configuration.md`.

Le serveur ne doit pas utiliser :

- Accès direct à la base de données de production
- Lecture brute des secrets `.env`
- Chemins privés du système de fichiers de l'utilisateur
- Comportement applicatif caché non testable via les frontières normales

## Opérations autorisées pour les outils locaux

Un serveur MCP local peut :

- Lire le catalogue MCP versionné
- Appeler `http://localhost:8200/` et les autres routes d'API locales documentées
- Retourner les métadonnées `X-Request-Id` des réponses HTTP
- Exécuter les commandes de vérification documentées dans `docs/integrations/local-ai-commands.md`
- Lire la documentation versionnée du projet pour répondre aux questions sur sa structure

Un serveur MCP local doit garder des outils petits et faciles à relire. Si un outil a besoin d'un comportement métier, préférez d'abord ajouter ou documenter une API applicative.

## Identifiants

La configuration du serveur MCP local peut nommer des variables d'environnement, mais elle ne doit pas contenir les valeurs des identifiants.

Exemples autorisés :

```text
NENE2_LOCAL_API_BASE_URL=http://localhost:8200
NENE2_LOCAL_MCP_API_KEY=<set outside the repository>
```

Les identifiants doivent respecter `docs/development/authentication-boundary.md`.

Les outils locaux qui n'ont pas besoin d'authentification ne doivent pas laisser croire qu'ils exigent des identifiants. Les outils qui en exigent doivent documenter les portées requises, et non les valeurs brutes des secrets.

## Forme des outils

Les outils locaux doivent, autant que possible, correspondre à des opérations existantes du catalogue ou d'OpenAPI.

Métadonnées recommandées :

- Nom de l'outil
- Niveau de sécurité (`read`, `write`, `admin` ou `destructive`)
- Opération source ou commande
- Portées requises (s'il y en a)
- Indication précisant si l'outil effectue des appels HTTP
- Indication précisant si l'outil retourne des métadonnées de request id

Les outils `admin` et `destructive` sont hors du périmètre des recommandations actuelles sur le serveur MCP local.

### Paramètres de chemin de type entier

Si un outil correspond à un chemin OpenAPI comportant des paramètres entiers, comme `{year}` ou `{id}`, déclarez-les comme `"type": "integer"` dans l'`inputSchema` de l'outil et passez-les comme nombres JSON dans les arguments `tools/call`.

Les chaînes telles que `"2026"` sont rejetées par la validation de l'adaptateur lorsque le schéma spécifie un type entier. Consultez `docs/integrations/mcp-tools.md` pour la politique complète sur les paramètres de chemin.

## Comportement HTTP

Lorsqu'un outil MCP local appelle une API HTTP :

- Utiliser l'URL de base configurée pour l'API locale
- Envoyer `Accept: application/json` pour les API JSON
- Conserver les erreurs Problem Details au lieu de les réécrire dans des formes sans rapport
- Retourner ou journaliser l'en-tête de réponse `X-Request-Id` s'il existe
- Ne pas inclure d'identifiants dans les métadonnées retournées

## Commandes sûres

Les outils de commande locale doivent se limiter à des vérifications documentées, par exemple :

```bash
docker compose run --rm app composer check
docker compose run --rm app composer mcp
npm run check --prefix frontend
git diff --check
```

Les commandes qui installent des dépendances, modifient des bases de données, taguent des releases, fusionnent des PR ou modifient l'historique git nécessitent une Issue ciblée et une intention explicite de l'utilisateur.

## Frontière de production

Les outils MCP de production doivent être conçus comme des fonctionnalités produit avec authentification, autorisation, audit et responsabilité opérationnelle.

Ne réutilisez pas la configuration du serveur MCP local comme configuration de production.

Avant toute intégration MCP de production, documentez :

- Le responsable
- Les environnements autorisés
- Les identifiants et les portées
- Les champs d'audit
- Les limites de débit ou mesures anti-abus
- Le comportement en cas d'échec et de rollback
