# Ajouter l'authentification JWT

Ce guide montre comment ajouter l'authentification JWT Bearer à une application NENE2 —
inscription des utilisateurs, connexion (émission de token) et endpoints protégés.

**Prérequis** : Vous avez une application NENE2 fonctionnelle avec au moins une route.
Sinon, commencez par [Ajouter une route personnalisée](./add-custom-route.md).

---

## Vue d'ensemble

NENE2 fournit le middleware et les interfaces nécessaires ; votre application fournit
l'implémentation concrète de l'émetteur de JWT, le câblage du vérificateur et la logique métier.

```
POST /auth/register   →  créer l'utilisateur, retourner 201
POST /auth/login      →  vérifier le mot de passe, émettre le JWT, retourner le token
GET  /tasks           →  protégé — exige un token Bearer
POST /tasks           →  protégé — exige un token Bearer
GET  /tasks/{id}      →  protégé — exige un token Bearer
```

Les éléments fournis par le framework :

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

En production, remplacez `LocalBearerTokenVerifier` par une implémentation reposant sur une bibliothèque
(voir [Pour la production : utiliser une bibliothèque JWT](#pour-la-production-utiliser-une-bibliotheque-jwt) ci-dessous).

---

## Étape 2 — Créer le domaine Auth

### 2a — Entité User

```php
<?php

declare(strict_types=1);

namespace MyApp\Auth;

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
<?php

declare(strict_types=1);

namespace MyApp\Auth;

interface UserRepositoryInterface
{
    public function findByEmail(string $email): ?User;
    public function create(string $email, string $passwordHash): User;
}
```

### 2c — UseCase Register

```php
<?php

declare(strict_types=1);

namespace MyApp\Auth;

use Nene2\Auth\TokenIssuerInterface;
use Nene2\Validation\ValidationError;
use Nene2\Validation\ValidationException;

final class RegisterUseCase
{
    public function __construct(
        private UserRepositoryInterface $users,
        private TokenIssuerInterface    $issuer,
    ) {}

    /** @return array{token: string} */
    public function execute(string $email, string $password): array
    {
        $errors = [];

        if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
            $errors[] = new ValidationError('email', 'Must be a valid email address.', 'invalid_email');
        }

        if (strlen($password) < 8) {
            $errors[] = new ValidationError('password', 'Must be at least 8 characters.', 'too_short');
        }

        if ($errors !== []) {
            throw new ValidationException($errors);
        }

        if ($this->users->findByEmail($email) !== null) {
            throw new ValidationException([
                new ValidationError('email', 'Email is already registered.', 'duplicate_email'),
            ]);
        }

        $user  = $this->users->create($email, password_hash($password, PASSWORD_BCRYPT));
        $token = $this->issuer->issue(['sub' => (string) $user->id, 'email' => $user->email]);

        return ['token' => $token];
    }
}
```

### 2d — UseCase Login

```php
<?php

declare(strict_types=1);

namespace MyApp\Auth;

use Nene2\Auth\TokenIssuerInterface;
use Nene2\Validation\ValidationError;
use Nene2\Validation\ValidationException;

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

        $token = $this->issuer->issue(['sub' => (string) $user->id, 'email' => $user->email]);

        return ['token' => $token];
    }
}
```

---

## Étape 3 — Créer le handler HTTP

```php
<?php

declare(strict_types=1);

namespace MyApp\Auth;

use Nene2\Http\JsonRequestBodyParser;
use Nene2\Routing\Router;
use Psr\Http\Message\ServerRequestInterface;

final class AuthRouteRegistrar
{
    public function __construct(
        private RegisterUseCase $register,
        private LoginUseCase    $login,
    ) {}

    public function __invoke(Router $router): void
    {
        $router->post('/auth/register', $this->handleRegister(...));
        $router->post('/auth/login',    $this->handleLogin(...));
    }

    private function handleRegister(ServerRequestInterface $request): mixed
    {
        $body     = JsonRequestBodyParser::parse($request);
        $email    = is_string($body['email'] ?? null)    ? $body['email']    : '';
        $password = is_string($body['password'] ?? null) ? $body['password'] : '';

        return $this->register->execute($email, $password);
    }

    private function handleLogin(ServerRequestInterface $request): mixed
    {
        $body     = JsonRequestBodyParser::parse($request);
        $email    = is_string($body['email'] ?? null)    ? $body['email']    : '';
        $password = is_string($body['password'] ?? null) ? $body['password'] : '';

        return $this->login->execute($email, $password);
    }
}
```

> Les handlers doivent retourner une `ResponseInterface`. L'exemple ci-dessus est simplifié : dans du code réel, enveloppez chaque résultat avec `JsonResponseFactory::create($data)` pour construire une réponse JSON.

---

## Étape 4 — Intégrer le middleware Bearer

Utilisez `$excludedPaths` pour protéger toutes les routes **sauf** les endpoints d'authentification publics.
Cela évite d'avoir à énumérer chaque chemin protégé individuellement.

```php
<?php

declare(strict_types=1);

use Nene2\Auth\BearerTokenMiddleware;
use Nene2\Auth\LocalBearerTokenVerifier;
use Nene2\Error\ProblemDetailsResponseFactory;
use Nene2\Http\RuntimeApplicationFactory;
use Nyholm\Psr7\Factory\Psr17Factory;

$psr17      = new Psr17Factory();
$problems   = new ProblemDetailsResponseFactory($psr17, $psr17);
$jwtSecret  = (string) getenv('NENE2_LOCAL_JWT_SECRET');
$verifier   = new LocalBearerTokenVerifier($jwtSecret);
$issuer     = $verifier;  // LocalBearerTokenVerifier implémente les deux interfaces

$authMiddleware = new BearerTokenMiddleware(
    problemDetails: $problems,
    verifier:       $verifier,
    excludedPaths:  ['/auth/register', '/auth/login'],
);

$authRegistrar = new AuthRouteRegistrar(
    new RegisterUseCase($userRepository, $issuer),
    new LoginUseCase($userRepository, $issuer),
);

$app = (new RuntimeApplicationFactory(
    $psr17,
    $psr17,
    routeRegistrars:  [$authRegistrar, $taskRegistrar],
    authMiddleware:   $authMiddleware,
))->create();
```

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

## Étape 5 — Lire les claims dans un handler protégé

Après avoir vérifié le token, `BearerTokenMiddleware` stocke les claims décodés dans un attribut de
requête. Lisez-les dans votre handler :

```php
$claims = $request->getAttribute('nene2.auth.claims');
$userId = (int) ($claims['sub'] ?? 0);
```

Utilisez le claim `sub` pour limiter les requêtes à l'utilisateur authentifié :

```php
$router->get('/tasks', function (ServerRequestInterface $request) use ($listTasks): mixed {
    $claims = $request->getAttribute('nene2.auth.claims');
    $userId = (int) ($claims['sub'] ?? 0);

    return $listTasks->execute($userId);
});
```

---

## Étape 6 — Retourner 403 pour les ressources d'autres utilisateurs

Les vérifications de propriété relèvent du use case, pas du middleware :

```php
final class GetTaskUseCase
{
    public function execute(int $taskId, int $requestingUserId): Task
    {
        $task = $this->tasks->findById($taskId)
            ?? throw new TaskNotFoundException($taskId);

        if ($task->userId !== $requestingUserId) {
            throw new AccessDeniedException();
        }

        return $task;
    }
}
```

Associez `AccessDeniedException` au code 403 avec un gestionnaire d'exception de domaine :

```php
use Nene2\Error\DomainExceptionHandlerInterface;
use Nene2\Error\ProblemDetailsResponseFactory;
use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\ServerRequestInterface;

final class AccessDeniedExceptionHandler implements DomainExceptionHandlerInterface
{
    public function __construct(private readonly ProblemDetailsResponseFactory $problemDetails) {}

    public function supports(\Throwable $exception): bool
    {
        return $exception instanceof AccessDeniedException;
    }

    public function handle(\Throwable $exception, ServerRequestInterface $request): ResponseInterface
    {
        return $this->problemDetails->create($request, 'forbidden', 'Forbidden', 403, 'Access denied.');
    }
}
```

Passez-le à `RuntimeApplicationFactory` :

```php
$app = (new RuntimeApplicationFactory(
    $psr17,
    $psr17,
    domainExceptionHandlers: [new AccessDeniedExceptionHandler($problemDetails)],
    authMiddleware:          $authMiddleware,
    routeRegistrars:         [$authRegistrar, $taskRegistrar],
))->create();
```

---

## Exemples de requêtes / réponses

### Inscription

```http
POST /auth/register
Content-Type: application/json

{"email": "alice@example.com", "password": "s3cr3tpass"}
```

```json
{"token": "eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9..."}
```

### Connexion

```http
POST /auth/login
Content-Type: application/json

{"email": "alice@example.com", "password": "s3cr3tpass"}
```

```json
{"token": "eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9..."}
```

### Endpoint protégé

```http
GET /tasks
Authorization: Bearer eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9...
```

Sans token valide :

```json
{
  "type": "https://nene2.dev/problems/unauthorized",
  "title": "Unauthorized",
  "status": 401,
  "detail": "No Bearer token was provided."
}
```

---

## Pour la production : utiliser une bibliothèque JWT

`LocalBearerTokenVerifier` n'utilise aucune bibliothèque externe et est volontairement limité au
développement local. En production, implémentez `TokenVerifierInterface` et `TokenIssuerInterface` avec
une bibliothèque JWT :

```php
use Firebase\JWT\JWT;
use Firebase\JWT\Key;
use Nene2\Auth\TokenIssuerInterface;
use Nene2\Auth\TokenVerificationException;
use Nene2\Auth\TokenVerifierInterface;

final class FirebaseJwtService implements TokenVerifierInterface, TokenIssuerInterface
{
    public function __construct(
        private string $secret,
        private int    $ttlSeconds = 3600,
    ) {}

    public function verify(string $token): array
    {
        try {
            return (array) JWT::decode($token, new Key($this->secret, 'HS256'));
        } catch (\Exception $e) {
            throw new TokenVerificationException($e->getMessage());
        }
    }

    /** @param array<string, mixed> $claims */
    public function issue(array $claims): string
    {
        return JWT::encode(
            array_merge($claims, ['iat' => time(), 'exp' => time() + $this->ttlSeconds]),
            $this->secret,
            'HS256',
        );
    }
}
```

Injectez cette implémentation partout où `TokenVerifierInterface` / `TokenIssuerInterface` sont requis — aucun
autre code de l'application n'a besoin de changer.

---

## Références

- [ADR 0008 — Authentification JWT](../../adr/0008-jwt-authentication.md)
- [ADR 0009 — Périmètre de l'API publique](../../adr/0009-v1.0-public-api-scope.md) — interfaces Auth stables
- [Ajouter la limitation de débit](./add-rate-limiting.md) — limites de débit par utilisateur après l'authentification
