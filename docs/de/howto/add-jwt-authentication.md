# JWT-Authentifizierung hinzufügen

Diese Anleitung zeigt, wie Sie JWT-Bearer-Authentifizierung zu einer NENE2-Anwendung hinzufügen —
Benutzerregistrierung, Login (Token-Ausstellung) und geschützte Endpunkte.

**Voraussetzung**: Sie haben eine funktionierende NENE2-Anwendung mit mindestens einer Route.
Falls nicht, beginnen Sie mit [Eine Route hinzufügen](./add-custom-route.md).

---

## Übersicht

NENE2 liefert die benötigte Middleware und die benötigten Interfaces; Ihre Anwendung stellt den konkreten
JWT-Issuer, die Verifier-Verdrahtung und die Domänenlogik bereit.

```
POST /auth/register   →  Benutzer erstellen, 201 zurückgeben
POST /auth/login      →  Passwort prüfen, JWT ausstellen, Token zurückgeben
GET  /tasks           →  geschützt — erfordert Bearer-Token
POST /tasks           →  geschützt — erfordert Bearer-Token
GET  /tasks/{id}      →  geschützt — erfordert Bearer-Token
```

Die Bausteine des Frameworks:

| Klasse / Interface | Rolle |
|---|---|
| `TokenIssuerInterface` | Vertrag für die Ausstellung eines signierten JWT |
| `TokenVerifierInterface` | Vertrag für die Verifizierung eines JWT und die Rückgabe der Claims |
| `LocalBearerTokenVerifier` | HS256-Implementierung beider Interfaces, nur für die Entwicklung |
| `BearerTokenMiddleware` | PSR-15-Middleware, die für Anfragen ein Bearer-Token verlangt |
| `RuntimeApplicationFactory` | Akzeptiert jede `MiddlewareInterface`-Implementierung als `$authMiddleware` |

---

## Schritt 1 — Umgebungsvariable setzen

Fügen Sie `NENE2_LOCAL_JWT_SECRET` zu Ihrer `.env` hinzu:

```dotenv
NENE2_LOCAL_JWT_SECRET=your-local-dev-secret-at-least-32-chars
```

Ersetzen Sie `LocalBearerTokenVerifier` für die Produktion durch eine bibliotheksgestützte Implementierung
(siehe [Für die Produktion: JWT-Bibliothek verwenden](#fur-die-produktion-jwt-bibliothek-verwenden) weiter unten).

---

## Schritt 2 — Auth-Domäne erstellen

### 2a — User-Entität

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

### 2b — Repository-Interface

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

### 2c — Register-Use-Case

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

### 2d — Login-Use-Case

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

## Schritt 3 — HTTP-Handler erstellen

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

> Handler müssen ein `ResponseInterface` zurückgeben. Das obige Beispiel ist vereinfacht: Umschließen Sie in echtem Code jedes Ergebnis mit `JsonResponseFactory::create($data)`, um eine JSON-Antwort zu erstellen.

---

## Schritt 4 — Bearer-Middleware einbinden

Verwenden Sie `$excludedPaths`, um alle Routen **außer** den öffentlichen Auth-Endpunkten zu schützen.
So müssen Sie nicht jeden geschützten Pfad einzeln aufführen.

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
$issuer     = $verifier;  // LocalBearerTokenVerifier implementiert beide Interfaces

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

### Optionen für den Pfad-Geltungsbereich

`BearerTokenMiddleware` unterstützt drei sich gegenseitig ausschließende Strategien für den
Pfad-Geltungsbereich. Wählen Sie die, die zu Ihrem Zugriffsmodell passt:

| Strategie | Parameter | Einsatz, wenn |
|---|---|---|
| Blockliste (am häufigsten) | `$excludedPaths` | Alle Routen erfordern Auth **außer** einer kurzen Liste öffentlicher Routen |
| Allowlist | `$protectedPaths` | Nur eine feste, bekannte Menge an Routen erfordert Auth |
| Präfix-Allowlist | `$protectedPathPrefixes` | Ein ganzer Pfad-Teilbaum erfordert Auth (z. B. `/me/`, `/admin/`) |

**Beispiel für die Präfix-Allowlist** — jeden Pfad unter `/me/` schützen, ohne ihn einzeln
aufzuführen:

```php
$authMiddleware = new BearerTokenMiddleware(
    problemDetails:         $problems,
    verifier:               $verifier,
    protectedPathPrefixes:  ['/me/'],
);
```

Eine Anfrage an `/me/favorites/42` entspricht dem Präfix und erfordert ein gültiges Bearer-Token.
Eine Anfrage an `/products/1` entspricht dem Präfix nicht und wird ohne Authentifizierung durchgelassen.

---

## Schritt 5 — Claims im Handler lesen

Nachdem `BearerTokenMiddleware` das Token verifiziert hat, speichert sie die dekodierten Claims als
Request-Attribut. Lesen Sie sie in Ihrem Handler aus:

```php
$claims = $request->getAttribute('nene2.auth.claims');
$userId = (int) ($claims['sub'] ?? 0);
```

Verwenden Sie den `sub`-Claim, um Abfragen auf den authentifizierten Benutzer zu beschränken:

```php
$router->get('/tasks', function (ServerRequestInterface $request) use ($listTasks): mixed {
    $claims = $request->getAttribute('nene2.auth.claims');
    $userId = (int) ($claims['sub'] ?? 0);

    return $listTasks->execute($userId);
});
```

---

## Schritt 6 — 403 für fremde Ressourcen zurückgeben

Eigentümerprüfungen gehören in den Use-Case, nicht in die Middleware:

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

Bilden Sie `AccessDeniedException` mit einem Domänen-Exception-Handler auf 403 ab:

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

Übergeben Sie ihn an `RuntimeApplicationFactory`:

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

## Beispiele für Anfragen und Antworten

### Registrierung

```http
POST /auth/register
Content-Type: application/json

{"email": "alice@example.com", "password": "s3cr3tpass"}
```

```json
{"token": "eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9..."}
```

### Login

```http
POST /auth/login
Content-Type: application/json

{"email": "alice@example.com", "password": "s3cr3tpass"}
```

```json
{"token": "eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9..."}
```

### Geschützter Endpunkt

```http
GET /tasks
Authorization: Bearer eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9...
```

Ohne gültiges Token:

```json
{
  "type": "https://nene2.dev/problems/unauthorized",
  "title": "Unauthorized",
  "status": 401,
  "detail": "No Bearer token was provided."
}
```

---

## Für die Produktion: JWT-Bibliothek verwenden

`LocalBearerTokenVerifier` verwendet keine externe Bibliothek und ist bewusst auf die lokale
Entwicklung beschränkt. Implementieren Sie für die Produktion `TokenVerifierInterface` und
`TokenIssuerInterface` mit einer JWT-Bibliothek:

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

Injizieren Sie die Klasse überall dort, wo `TokenVerifierInterface` / `TokenIssuerInterface` benötigt werden —
weiterer Anwendungscode muss nicht geändert werden.

---

## Weiterführende Links

- [ADR 0008 — JWT-Authentifizierung](../../adr/0008-jwt-authentication.md)
- [ADR 0009 — Umfang der öffentlichen API](../../adr/0009-v1.0-public-api-scope.md) — stabile Auth-Interfaces
- [Rate-Limiting hinzufügen](./add-rate-limiting.md) — Rate-Limits pro Benutzer nach der Authentifizierung
