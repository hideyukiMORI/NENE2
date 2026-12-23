# Pourquoi MCP comme frontière d'intégration IA ?

NENE2 s'intègre aux agents IA via le Model Context Protocol (MCP) plutôt que de leur donner un accès direct à la base de données ou au système de fichiers. Cette page explique la décision de conception.

## À quoi ressemble la frontière

```
Agent IA (Claude, Cursor, …)
    │  MCP stdio
    ▼
local-mcp-server.php          ← Serveur MCP de NENE2
    │  HTTP
    ▼
API NENE2 (PSR-7 / OpenAPI)   ← Mêmes endpoints que le navigateur
    │  PDO
    ▼
Base de données
```

L'agent IA n'atteint jamais directement la base de données. Toute opération passe par un endpoint HTTP documenté avec validation, authentification et réponses d'erreur structurées.

## Pourquoi ne pas laisser les agents interroger directement la base de données ?

### 1. Le contrat API est la source de vérité

Le document OpenAPI décrit quelles opérations existent, quelles entrées elles acceptent et quelles sorties elles retournent. Les requêtes SQL contournent ce contrat. Un agent qui écrit du SQL peut toucher silencieusement des données hors du périmètre prévu d'une opération.

### 2. L'autorisation se situe au niveau de l'API

L'authentification par clé API, la politique CORS et les limites de taille de requête sont appliquées dans le middleware PSR-15. Une connexion directe à la base de données contourne tous ces contrôles.

### 3. Les erreurs structurées aident les agents à se rétablir

Quand un appel API échoue, l'agent reçoit une réponse Problem Details avec un `type` lisible par une machine et des `errors` structurés. Une requête SQL en échec renvoie une chaîne d'erreur de base de données que l'agent doit analyser ou ignorer.

### 4. Les mêmes endpoints servent tous les clients

Le serveur MCP appelle les mêmes routes qu'un navigateur, une suite de tests ou une commande curl. Cela signifie que :

- Les tests OpenAPI valident le comportement accessible via MCP.
- La journalisation des requêtes capture les opérations MCP au même titre que les requêtes humaines.
- Aucune surface de test de base de données distincte n'est nécessaire pour les chemins MCP.

## Pourquoi MCP en particulier ?

MCP est un protocole ouvert doté d'un écosystème croissant de clients (Claude, Cursor, Zed, VS Code, …). Implémenter MCP plutôt qu'une intégration IA propriétaire permet au même `local-mcp-server.php` de fonctionner avec différents clients sans modification.

Le serveur MCP est aussi un processus stdio, et non un serveur HTTP. Il n'a donc aucun port ouvert et ne peut pas être atteint accidentellement depuis l'extérieur de la machine de développement.

## Niveaux de sécurité des outils

Les outils MCP de NENE2 portent un niveau de sécurité explicite :

| Niveau | Exemples | Exigences |
|-------|----------|-----------|
| `read` | `getHealth`, `getExampleNoteById` | Clé API uniquement |
| `write` | `createExampleNote`, `updateExampleNoteById` | Un token Bearer (`NENE2_LOCAL_JWT_SECRET`) |
| `admin` | Modifications de rôles (hypothétiques) | Étape de confirmation explicite |
| `destructive` | Suppressions en masse | Hors périmètre en développement local |

Commencer par les outils `read` et n'ajouter des outils `write` que lorsque leur périmètre est explicitement défini réduit le risque qu'un agent modifie l'état de façon involontaire.

## Pour aller plus loin

- `docs/integrations/mcp-tools.md` — politique du catalogue d'outils
- `docs/integrations/local-mcp-server.md` — exécution du serveur local
- `docs/mcp/tools.json` — définitions actuelles des outils
