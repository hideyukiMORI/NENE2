# Configuration du client MCP local

Ce guide explique comment connecter un client MCP local au serveur MCP stdio de NENE2.

Réservé au développement local. Ne réutilisez pas cette configuration pour les déploiements MCP de production.

## Prérequis

Construisez l'image PHP et démarrez l'API locale :

```bash
docker compose build app
docker compose up -d app
```

Vérifiez que l'API est accessible :

```bash
curl -i http://localhost:8200/health
```

Le serveur MCP est un processus stdio. Ce n'est pas un serveur HTTP — il doit être lancé par le client MCP.

## Configuration stdio générique

Utilisez cette structure pour les clients MCP qui acceptent une commande, des arguments et des variables d'environnement :

```json
{
  "mcpServers": {
    "nene2-local": {
      "command": "docker",
      "args": [
        "compose",
        "run",
        "--rm",
        "-e",
        "NENE2_LOCAL_API_BASE_URL=http://app",
        "app",
        "php",
        "tools/local-mcp-server.php"
      ]
    }
  }
}
```

Pourquoi utiliser `http://app` :

- Le processus du serveur MCP s'exécute dans un conteneur Docker Compose `app`
- Le service web cible est accessible par son nom de service Compose
- `localhost` dans ce conteneur désigne le conteneur MCP ponctuel, pas le service web en cours d'exécution

Ne commitez pas de secrets dans les configurations de client MCP versionnées. Si un futur outil local a besoin d'un identifiant, indiquez uniquement le nom de la variable d'environnement dans la documentation et définissez sa valeur en dehors du dépôt.

## Smoke check local

Utilisez le script d'aide aux smoke tests pour exécuter une séquence JSON-RPC complète sans code répétitif.

Le service app doit d'abord être démarré :

```bash
docker compose up -d app
```

Puis exécutez le script :

```bash
# initialize + tools/list uniquement
bash tools/mcp-smoke.sh

# Appeler un outil spécifique
bash tools/mcp-smoke.sh getHealth '{}'

# Appeler un outil avec paramètres de chemin (utilisez des nombres JSON pour les champs entiers)
bash tools/mcp-smoke.sh getExhibitionWorkByYearAndId '{"year":2026,"workId":20260101}'
```

Le script transmet les messages au serveur MCP stdio, qui appelle le service `app` en cours d'exécution à l'adresse `http://app` sur le réseau Compose. Remplacez l'URL de base de l'API si nécessaire :

```bash
NENE2_LOCAL_API_BASE_URL=http://my-api bash tools/mcp-smoke.sh getHealth '{}'
```

**Alternative manuelle** — pour un contrôle plus fin, transmettez des lignes JSON-RPC brutes via un pipe. La réponse doit contenir le contenu structuré renvoyé par l'API HTTP locale documentée et peut inclure des métadonnées d'identifiant de requête :

```bash
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"local-smoke","version":"0.0.0"}}}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}' \
  '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"getHealth","arguments":{}}}' \
  | docker compose run --rm -e NENE2_LOCAL_API_BASE_URL=http://app app php tools/local-mcp-server.php
```

## Outils disponibles

Le serveur local charge des outils de lecture et d'écriture depuis `docs/mcp/tools.json`.

Exemples actuels :

- `getFrameworkSmoke`
- `getHealth`

Pour valider le catalogue :

```bash
docker compose run --rm app composer mcp
```

### Types de paramètres de chemin

Les outils associés à des chemins OpenAPI avec des paramètres entiers (ex. `{year}`, `{id}`) nécessitent des nombres JSON dans les arguments `tools/call`, pas des chaînes.

Correct :

```json
{"name": "getItemsByYear", "arguments": {"year": 2026}}
```

Incorrect (rejeté si le schéma spécifie `integer`) :

```json
{"name": "getItemsByYear", "arguments": {"year": "2026"}}
```

Consultez l'`inputSchema` de l'outil dans `docs/mcp/tools.json` pour connaître le type attendu de chaque paramètre.

## Règles de sécurité

Opérations autorisées pour le client MCP local :

- Appeler l'API HTTP locale documentée
- Lire les métadonnées MCP versionnées via le serveur
- Utiliser des outils en lecture seule correspondant aux opérations OpenAPI

Opérations interdites pour le client MCP local :

- Lire les secrets `.env`
- Appeler des API de production
- Exposer l'accès direct à la base de données ou au système de fichiers
- Ajouter des outils d'écriture, d'administration ou destructifs sans Issue ni conception ciblées
- Commiter des configurations de client MCP spécifiques à l'utilisateur

## Documentation associée

- Recommandations pour le serveur MCP local : `docs/integrations/local-mcp-server.md`
- Politique des outils MCP : `docs/integrations/mcp-tools.md`
- Catalogue MCP : `docs/mcp/tools.json`
- Guide de démarrage d'un projet client : `docs/development/client-project-start.md`
- Frontière d'authentification : `docs/development/authentication-boundary.md`
- Issue GitHub : `#152`
