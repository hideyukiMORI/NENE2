# Politique d'intégration des outils MCP

Les outils MCP de NENE2 doivent exposer les fonctionnalités applicatives via des frontières documentées, et non via des raccourcis cachés vers la base de données ou le système de fichiers.

## Positionnement

MCP est une couche d'intégration orientée API. L'orientation de NENE2 en matière de livraison assistée par LLM est décrite dans `docs/integrations/llm-delivery-starter.md`.

Orientation par défaut :

- Dériver autant que possible la forme des outils à partir d'OpenAPI
- Commencer par des outils d'inspection en lecture seule, puis ajouter des outils d'écriture avec des contrôles d'authentification explicites
- Séparer les outils de développement local des outils de production
- Exiger une politique explicite d'autorisation et d'audit avant d'ajouter des outils de modification
- Éviter l'accès direct à la base de données depuis les outils MCP par défaut

## Sources des outils

Sources recommandées pour les définitions d'outils :

- Opérations OpenAPI des API JSON publiques
- Services applicatifs documentés pour les outils internes n'utilisant pas HTTP
- Commandes de maintenance explicites pour les workflows exclusivement locaux

Évitez de créer des comportements propres à MCP qui ne peuvent être ni exécutés ni vérifiés via les frontières applicatives normales.

## Catalogue

Le premier catalogue d'outils MCP lisible par machine se trouve dans `docs/mcp/tools.json`.

Il contient des métadonnées d'outils correspondant aux opérations OpenAPI livrées : **9 outils de lecture** (list/get Note et Tag, plus les vérifications health, smoke, ping, protected et database preflight) et **6 outils d'écriture** (create/update/delete Note et Tag). Les outils d'écriture nécessitent un JWT Bearer valide et ne sont disponibles que lorsque `NENE2_LOCAL_JWT_SECRET` est défini. Le catalogue est validé par :

```bash
docker compose run --rm app composer mcp
```

`composer check` inclut cette validation. L'orientation retenue pour la génération du catalogue est décrite dans `docs/integrations/openapi-to-mcp-catalog.md`.

## Niveaux de sécurité

Chaque outil MCP doit être classé avant son implémentation :

- `read` : retourne l'état applicatif sans le modifier
- `write` : modifie l'état applicatif
- `admin` : modifie la configuration, les permissions, la rétention de données ou l'état opérationnel
- `destructive` : supprime des données ou effectue des opérations irréversibles

Les premiers outils MCP doivent être des outils `read`.

Le catalogue MCP local livré inclut déjà des outils `write` protégés par JWT. Les nouveaux outils doivent néanmoins rester `read` par défaut, sauf s'il existe une conception explicite de l'authentification et de l'audit.

Les outils `write`, `admin` et `destructive` nécessitent :

- Comportement d'authentification et d'autorisation documenté
- Champs d'audit/journalisation
- Propagation du request id
- Comportement de confirmation explicite pour les actions destructives
- Tests couvrant les échecs et les frontières de permissions

Les frontières relatives aux clés d'API et aux tokens sont définies dans `docs/development/authentication-boundary.md`.

## Outils de développement local

Les outils MCP exclusivement locaux peuvent aider les agents à inspecter l'application de développement, mais leur portée doit rester clairement limitée. Les recommandations d'intégration du serveur MCP local se trouvent dans `docs/integrations/local-mcp-server.md` ; les commandes locales sûres sont documentées dans `docs/integrations/local-ai-commands.md`.

Opérations autorisées pour les outils locaux :

- Appeler l'API HTTP locale
- Lire la documentation versionnée
- Exécuter des commandes de validation sûres documentées

Opérations interdites pour les outils locaux :

- Lire les secrets `.env`
- Contourner l'autorisation applicative d'une manière qui pourrait être prise pour le comportement de production
- Modifier la base de données en dehors des commandes de test ou de migration documentées
- Dépendre de l'arborescence de fichiers personnelle d'un développeur

## Outils de production

Les outils MCP de production doivent être conçus comme des fonctionnalités produit, et non comme des raccourcis de débogage.

Avant d'activer un outil de production, documentez :

- Propriétaire et objectif
- Identifiants ou scopes requis
- Environnements autorisés
- Limites de débit ou mesures anti-abus
- Champs d'audit
- Procédure de rollback ou de remédiation en cas d'échec d'une modification

## Alignement avec OpenAPI

Lorsqu'un outil correspond à une opération d'API HTTP :

- Utiliser le summary et le schéma de l'opération OpenAPI comme point de départ
- Faire correspondre les noms de paramètres au contrat API
- Conserver le comportement d'erreur Problem Details
- Inclure le request id dans les journaux et dans les métadonnées retournées lorsque c'est utile (voir `docs/integrations/ai-debugging.md` pour le débogage assisté par IA)

Si un outil nécessite une forme qui ne correspond pas à l'API actuelle, mettez d'abord à jour le contrat API ou documentez pourquoi une frontière de service interne est meilleure.

### Types de paramètres de chemin

Si un paramètre de chemin OpenAPI est de type `integer` (ex. `{year}`, `{id}`), l'`inputSchema` de l'outil doit refléter ce type :

```json
"inputSchema": {
  "type": "object",
  "properties": {
    "year": { "type": "integer" }
  },
  "required": ["year"]
}
```

Les clients LLM doivent envoyer les paramètres de chemin de type entier sous forme de nombres JSON, et non de chaînes :

```json
{"name": "getItemsByYear", "arguments": {"year": 2026}}
```

Une valeur de type chaîne (`"2026"`) sera rejetée par la validation de l'adaptateur si le schéma spécifie `"type": "integer"`. Cela s'applique à tout paramètre de chemin dont le schéma OpenAPI utilise `type: integer` ou `type: number`.

## Hors périmètre

- Fournir des outils d'accès direct à la base de données de production comme premier jalon MCP.
- Introduire un comportement métier propre à MCP qui contourne les tests HTTP/API.
- Stocker des identifiants MCP dans le dépôt.
- Exposer des outils destructifs avant que des politiques d'authentification, d'autorisation et d'audit soient en place.
