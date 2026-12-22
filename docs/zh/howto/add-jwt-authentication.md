# 添加 JWT 认证

本指南介绍如何为 NENE2 应用程序添加 JWT Bearer 认证——用户注册、登录（令牌签发）和受保护端点。

**前提条件**：您已有一个可运行的 NENE2 应用程序，至少包含一个路由。
如果没有，请先阅读[添加自定义路由](./add-custom-route.md)。

---

## 概述

NENE2 提供所需的中间件和接口；您的应用程序提供具体的 JWT 签发器、验证器装配和领域逻辑。

```
POST /auth/register   →  创建用户，返回 201
POST /auth/login      →  验证密码，签发 JWT，返回令牌
GET  /tasks           →  受保护 — 需要 Bearer 令牌
POST /tasks           →  受保护 — 需要 Bearer 令牌
GET  /tasks/{id}      →  受保护 — 需要 Bearer 令牌
```

框架提供的组件：

| 类 / 接口 | 职责 |
|---|---|
| `TokenIssuerInterface` | 签发已签名 JWT 的契约 |
| `TokenVerifierInterface` | 验证 JWT 并返回 Claims 的契约 |
| `LocalBearerTokenVerifier` | 仅用于开发的 HS256 实现（同时实现上述两个接口） |
| `BearerTokenMiddleware` | 强制要求请求携带 Bearer 令牌的 PSR-15 中间件 |
| `RuntimeApplicationFactory` | 接受任何 `MiddlewareInterface` 作为 `$authMiddleware` |

---

## 第 1 步 — 配置环境变量

在 `.env` 中添加 `NENE2_LOCAL_JWT_SECRET`：

```dotenv
NENE2_LOCAL_JWT_SECRET=your-local-dev-secret-at-least-32-chars
```

在生产环境中，请将 `LocalBearerTokenVerifier` 替换为基于库的实现（参见下文的[生产环境：使用 JWT 库](#生产环境-使用-jwt-库)）。

---

## 第 2 步 — 创建 Auth 领域

### 2a — User 实体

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

### 2b — 仓库接口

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

### 2c — 注册用例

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

### 2d — 登录用例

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

## 第 3 步 — 创建 HTTP 处理器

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

> 处理器必须返回 `ResponseInterface`。上面的示例经过简化：在实际代码中，请用 `JsonResponseFactory::create($data)` 包装每个结果，以构建 JSON 响应。

---

## 第 4 步 — 接入 Bearer 中间件

使用 `$excludedPaths` 保护**除**公开 Auth 端点之外的所有路由。这样就无需逐一列举每个受保护的路径。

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
$issuer     = $verifier;  // LocalBearerTokenVerifier 同时实现两个接口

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

### 路径作用域选项

`BearerTokenMiddleware` 支持三种互斥的路径作用域策略。请选择与您的访问模型相符的一种：

| 策略 | 参数 | 适用场景 |
|---|---|---|
| 黑名单（最常用） | `$excludedPaths` | **除**少量公开路由外，所有路由都需要认证 |
| 白名单 | `$protectedPaths` | 只有固定且已知的一组路由需要认证 |
| 前缀白名单 | `$protectedPathPrefixes` | 整个路径子树都需要认证（例如 `/me/`、`/admin/`） |

**前缀白名单示例**——保护 `/me/` 下的所有路径，无需逐一列举：

```php
$authMiddleware = new BearerTokenMiddleware(
    problemDetails:         $problems,
    verifier:               $verifier,
    protectedPathPrefixes:  ['/me/'],
);
```

对 `/me/favorites/42` 的请求匹配该前缀，需要有效的 Bearer 令牌。
对 `/products/1` 的请求不匹配，将不经认证直接通过。

---

## 第 5 步 — 在处理器中读取 Claims

`BearerTokenMiddleware` 验证令牌后，会将解码后的 Claims 存储为请求属性。在处理器中读取它们：

```php
$claims = $request->getAttribute('nene2.auth.claims');
$userId = (int) ($claims['sub'] ?? 0);
```

使用 `sub` Claim 将查询范围限定为已认证的用户：

```php
$router->get('/tasks', function (ServerRequestInterface $request) use ($listTasks): mixed {
    $claims = $request->getAttribute('nene2.auth.claims');
    $userId = (int) ($claims['sub'] ?? 0);

    return $listTasks->execute($userId);
});
```

---

## 第 6 步 — 对其他用户的资源返回 403

所有权检查应在用例中进行，而不是在中间件中进行：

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

通过领域异常处理器将 `AccessDeniedException` 映射为 403：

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

将其传给 `RuntimeApplicationFactory`：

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

## 请求 / 响应示例

### 注册

```http
POST /auth/register
Content-Type: application/json

{"email": "alice@example.com", "password": "s3cr3tpass"}
```

```json
{"token": "eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9..."}
```

### 登录

```http
POST /auth/login
Content-Type: application/json

{"email": "alice@example.com", "password": "s3cr3tpass"}
```

```json
{"token": "eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9..."}
```

### 受保护端点

```http
GET /tasks
Authorization: Bearer eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9...
```

没有有效令牌时：

```json
{
  "type": "https://nene2.dev/problems/unauthorized",
  "title": "Unauthorized",
  "status": 401,
  "detail": "No Bearer token was provided."
}
```

---

## 生产环境：使用 JWT 库

`LocalBearerTokenVerifier` 不使用任何外部库，并且有意仅限于本地开发。在生产环境中，请使用 JWT 库实现 `TokenVerifierInterface` 和 `TokenIssuerInterface`：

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

在需要 `TokenVerifierInterface` / `TokenIssuerInterface` 的地方注入它即可，其他应用代码无需修改。

---

## 参考资料

- [ADR 0008 — JWT 认证](../../adr/0008-jwt-authentication.md)
- [ADR 0009 — 公共 API 范围](../../adr/0009-v1.0-public-api-scope.md) — 稳定的 Auth 接口
- [添加速率限制](./add-rate-limiting.md) — 认证之后的按用户速率限制
