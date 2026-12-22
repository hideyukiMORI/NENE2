# Ajouter l'authentification JWT

Ce guide montre comment ajouter l'authentification JWT Bearer à une application NENE2 —
inscription des utilisateurs, connexion (émission de token) et endpoints protégés.

**Prérequis** : Vous avez une application NENE2 fonctionnelle avec au moins une route.
Sinon, commencez par [Ajouter une route personnalisée](./add-custom-route.md).

---

## Vue d'ensemble

NENE2 fournit le middleware et les interfaces nécessaires ; votre application fournit
l'implémentation concrète de l'émetteur de JWT, le câblage du vérificateur et la logique métier.

| Classe / Interface | Rôle |
|---|---|
| `TokenIssuerInterface` | Contrat pour émettre un JWT signé |
| `TokenVerifierInterface` | Contrat pour vérifier un JWT et retourner les claims |
| `LocalBearerTokenVerifier` | Implémentation HS256 des deux interfaces, réservée au développement |
| `BearerTokenMiddleware` | Middleware PSR-15 qui exige un token Bearer dans les requêtes |
| `RuntimeApplicationFactory` | Accepte tout `MiddlewareInterface` en tant que `$authMiddleware` |

---

## Étape 1 — Configurer la variable d'environnement

Ajoutez `NENE2_LOCAL_JWT_SECRET` à votre `.env` :

```dotenv
NENE2_LOCAL_JWT_SECRET=your-local-dev-secret-at-least-32-chars
```

---

## Étape 2 — Créer le domaine Auth

### 2a — Entité User

```php
final readonly class User
{
    public function __construct(
        public int    $id,
        public string $email,
        public string $passwordHash,
    ) {}
}
```

### 2b — Interface du repository

```php
interface UserRepositoryInterface
{
    public function findByEmail(string $email): ?User;
    public function create(string $email, string $passwordHash): User;
}
```

### 2c — UseCase Register

```php
final class RegisterUseCase
{
    public function __construct(
        private UserRepositoryInterface $users,
        private TokenIssuerInterface    $issuer,
    ) {}

    /** @return array{token: string} */
    public function execute(string $email, string $password): array
    {
        // Validation, vérification des doublons, hachage du mot de passe ...
        $user  = $this->users->create($email, password_hash($password, PASSWORD_BCRYPT));
        $token = $this->issuer->issue(['sub' => (string) $user->id, 'email' => $user->email]);

        return ['token' => $token];
    }
}
```

### 2d — UseCase Login

```php
final class LoginUseCase
{
    public function __construct(
        private UserRepositoryInterface $users,
        private TokenIssuerInterface    $issuer,
    ) {}

    /** @return array{token: string} */
    public function execute(string $email, string $password): array
    {
        $user = $this->users->findByEmail($email);

        if ($user === null || !password_verify($password, $user->passwordHash)) {
            throw new ValidationException([
                new ValidationError('credentials', 'Invalid email or password.', 'invalid_credentials'),
            ]);
        }

        return ['token' => $this->issuer->issue(['sub' => (string) $user->id])];
    }
}
```

---

## Étape 3 — Intégrer le middleware Bearer

Utilisez `$excludedPaths` pour protéger toutes les routes **sauf** les endpoints publics :

```php
$authMiddleware = new BearerTokenMiddleware(
    problemDetails: $problems,
    verifier:       $verifier,
    excludedPaths:  ['/auth/register', '/auth/login'],
);

$app = (new RuntimeApplicationFactory(
    $psr17,
    $psr17,
    routeRegistrars: [$authRegistrar, $taskRegistrar],
    authMiddleware:  $authMiddleware,
))->create();
```

---

### Options de portée par chemin

`BearerTokenMiddleware` prend en charge trois stratégies de portée par chemin mutuellement
exclusives. Choisissez celle qui correspond à votre modèle d'accès :

| Stratégie | Paramètre | À utiliser quand |
|---|---|---|
| Liste de blocage (la plus courante) | `$excludedPaths` | Toutes les routes exigent l'auth **sauf** une courte liste de routes publiques |
| Liste d'autorisation | `$protectedPaths` | Seul un ensemble fixe et connu de routes exige l'auth |
| Liste d'autorisation par préfixe | `$protectedPathPrefixes` | Tout un sous-arbre de chemins exige l'auth (p. ex. `/me/`, `/admin/`) |

**Exemple de liste d'autorisation par préfixe** — protéger tous les chemins sous `/me/` sans les
énumérer un par un :

```php
$authMiddleware = new BearerTokenMiddleware(
    problemDetails:         $problems,
    verifier:               $verifier,
    protectedPathPrefixes:  ['/me/'],
);
```

Une requête vers `/me/favorites/42` correspond au préfixe et exige un token Bearer valide.
Une requête vers `/products/1` ne correspond pas et passe sans authentification.

---

## Étape 4 — Lire les claims dans un handler

```php
$claims = $request->getAttribute('nene2.auth.claims');
$userId = (int) ($claims['sub'] ?? 0);
```

---

## Étape 5 — Retourner 403 pour les ressources d'autres utilisateurs

Les vérifications de propriété relèvent du use case, pas du middleware :

```php
if ($task->userId !== $requestingUserId) {
    throw new AccessDeniedException();
}
```

Associez `AccessDeniedException` au code 403 via un `DomainExceptionHandlerInterface`.

---

## Pour la production : utiliser une bibliothèque JWT

Implémentez `TokenVerifierInterface` et `TokenIssuerInterface` avec une bibliothèque JWT
comme `firebase/php-jwt` et injectez cette implémentation à la place de `LocalBearerTokenVerifier`.

---

## Références

- [ADR 0008 — Authentification JWT](../adr/0008-jwt-authentication.md)
- [Ajouter la limitation de débit](./add-rate-limiting.md)
- Version complète en anglais : [add-jwt-authentication.md](../../howto/add-jwt-authentication.md)
