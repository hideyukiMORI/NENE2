# Politique de frontière d'authentification

NENE2 traite l'authentification comme une frontière d'application explicite, et non comme de la magie de framework cachée.

Cette politique définit l'orientation initiale concernant les clés API et les jetons utilisés par les clients machine, les outils MCP et les futurs middleware d'authentification.

## Positionnement

L'authentification et l'autorisation sont des frontières de middleware explicites.

L'orientation par défaut est la suivante :

- Les clés API sont destinées aux clients machine et aux outils MCP.
- Les jetons Bearer servent à l'authentification d'un utilisateur ou d'un service lorsqu'une application les adopte.
- L'authentification par session appartient aux applications qui ont besoin de sessions navigateur côté serveur.
- Les schémas de sécurité OpenAPI ne doivent être ajoutés que lorsque le comportement middleware correspondant existe.
- Les secrets ne doivent jamais être committés, journalisés ou exposés via les métadonnées MCP.

Le premier parcours de middleware implémenté est une vérification de clé API, sur les endpoints destinés aux clients machine, au moyen de :

```text
X-NENE2-API-Key
```

La valeur de la clé est chargée depuis `NENE2_MACHINE_API_KEY` lorsqu'elle est configurée. Laissez-la non définie pour un développement local limité aux routes publiques, et définissez-la en dehors du dépôt lors du test des routes protégées. Le workflow de smoke test local de ce premier chemin protégé est documenté dans `docs/development/machine-client-smoke.md`.

## Clés API

Les clés API sont des credentials de longue durée destinés aux clients non humains.

Utiliser les clés API pour :

- les outils MCP locaux qui appellent des API HTTP locales
- les outils d'inspection de service à service
- les clients machine nécessitant un accès stable et limité à des portées définies

Les clés API doivent avoir :

- un propriétaire
- un environnement
- une liste de portées
- la date et l'heure de création
- la date et l'heure de dernière utilisation lorsque le stockage existe
- une procédure de rotation ou de révocation

Ne pas mettre de clés API brutes dans les exemples OpenAPI, les catalogues d'outils MCP, les logs, les captures d'écran ou la configuration versionnée.

## Jetons Bearer

Les jetons Bearer sont des credentials de requête envoyés dans l'en-tête `Authorization`.

Utiliser les jetons Bearer pour :

- l'authentification de courte durée des utilisateurs
- l'authentification de services avec des portées explicites
- les futurs flux OAuth ou flux de jetons first-party

Les jetons Bearer doivent être traités comme des secrets même lorsqu'ils sont de courte durée.

Le framework ne doit pas imposer de format de jeton particulier tant qu'il n'existe pas d'adaptateur d'authentification. Des adaptateurs pourront plus tard prendre en charge les JWT, les jetons opaques ou les jetons d'un fournisseur d'identité externe.

## Authentification JWT (ADR 0008)

NENE2 fournit `BearerTokenMiddleware`, un middleware PSR-15 qui lit `Authorization: Bearer <token>` et délègue la vérification à un `TokenVerifierInterface`.

Le framework ne fournit **aucun vérificateur JWT de production** (`LocalBearerTokenVerifier` est réservé au développement local et aux tests). Les applications branchent la bibliothèque de leur choix via l'interface. Le point de départ recommandé est `firebase/php-jwt` :

```bash
composer require firebase/php-jwt
```

### Exemple de câblage

```php
use Firebase\JWT\JWT;
use Firebase\JWT\Key;
use Nene2\Auth\BearerTokenMiddleware;
use Nene2\Auth\TokenVerificationException;
use Nene2\Auth\TokenVerifierInterface;

$verifier = new class ($secret) implements TokenVerifierInterface {
    public function __construct(private readonly string $secret) {}

    public function verify(string $token): array
    {
        try {
            $decoded = JWT::decode($token, new Key($this->secret, 'HS256'));
            return (array) $decoded;
        } catch (\Exception $e) {
            throw new TokenVerificationException($e->getMessage(), previous: $e);
        }
    }
};

// Position 6 du pipeline — après CORS, avant le routage
$pipeline->pipe(new BearerTokenMiddleware($problemDetails, $verifier));
```

### Attributs de requête définis en cas de succès

| Attribut | Valeur |
|-----------|-------|
| `nene2.auth.credential_type` | `"bearer"` |
| `nene2.auth.claims` | `array<string, mixed>` — payload JWT décodé |

### Réponses en cas d'échec

Les jetons manquants ou invalides retournent HTTP 401 avec `application/problem+json` et un en-tête de challenge `WWW-Authenticate: Bearer` (RFC 6750).

Voir `docs/adr/0008-jwt-authentication.md` pour le compte rendu complet de la décision.

## Portées

Les portées décrivent les capacités autorisées.

La nomenclature initiale des portées doit rester restreinte et lisible :

- `read:system`
- `read:health`
- `read:docs`
- `write:*` uniquement après la conception des outils d'écriture
- `admin:*` uniquement une fois la politique d'administration documentée

Les outils MCP doivent déclarer les portées minimales requises avant l'utilisation en production.

## Développement local

Le développement local peut utiliser des credentials fictifs uniquement lorsqu'ils sont clairement non secrets et documentés comme exemples.

Les outils locaux peuvent :

- appeler des endpoints HTTP locaux sans credentials lorsque l'endpoint est volontairement public
- utiliser des clés API de test générées en dehors du dépôt
- documenter les noms des variables d'environnement requises, sans leurs valeurs

Les outils locaux ne doivent pas :

- lire les valeurs `.env` via des outils MCP
- afficher des credentials dans la sortie des commandes
- dépendre de l'espace privé où un développeur stocke ses credentials
- contourner l'authentification d'une manière qui pourrait être confondue avec le comportement de production

## Attentes de production

L'authentification en production nécessite une conception explicite avant l'implémentation.

Avant d'activer les credentials de production, documentez :

- le type de credential
- le propriétaire et le processus de rotation
- les environnements autorisés
- les portées requises
- le backend de stockage
- les champs d'audit
- le comportement en cas d'échec pour les credentials manquants, invalides, expirés ou insuffisants

Les échecs de validation des credentials doivent utiliser des réponses Problem Details et ne doivent pas révéler si une valeur secrète existe.

## Journalisation et observabilité

Les logs peuvent inclure :

- l'identifiant de requête
- le type de credential
- l'identifiant du propriétaire du credential lorsque cela ne présente aucun risque
- les noms de portées
- le résultat de l'authentification
- la catégorie du motif d'échec

Les logs ne doivent pas inclure :

- les clés API brutes
- les jetons Bearer
- les cookies
- les en-têtes d'autorisation
- les hachages de credentials lorsqu'ils pourraient faciliter des attaques

## OpenAPI et MCP

Les schémas de sécurité OpenAPI doivent correspondre au middleware implémenté.

Lorsque ces schémas sont ajoutés, OpenAPI doit décrire :

- l'emplacement du credential
- les portées requises
- les réponses Problem Details `401` et `403`
- des exemples sans secrets réels

Les métadonnées MCP doivent référencer les portées requises, pas les credentials bruts.

Les outils MCP d'écriture, d'administration et destructifs ne doivent pas être implémentés tant que l'authentification, l'autorisation, l'audit, la propagation de l'identifiant de requête et le comportement de confirmation ne sont pas en place.
