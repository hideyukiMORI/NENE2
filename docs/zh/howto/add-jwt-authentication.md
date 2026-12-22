# 添加 JWT 认证

本指南介绍如何为 NENE2 应用程序添加 JWT Bearer 认证——用户注册、登录（令牌签发）和受保护端点。

**前提条件**：您已有一个可运行的 NENE2 应用程序，至少包含一个路由。
如果没有，请先阅读[添加自定义路由](./add-custom-route.md)。

---

## 概述

NENE2 提供所需的中间件和接口；您的应用程序提供具体的 JWT 签发器、验证器实现和业务逻辑。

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

---

## 第 2 步 — 创建 Auth 域

### 2a — User 实体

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

### 2b — 仓库接口

```php
interface UserRepositoryInterface
{
    public function findByEmail(string $email): ?User;
    public function create(string $email, string $passwordHash): User;
}
```

### 2c — 注册用例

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
        // 验证、重复检查、密码哈希 ...
        $user  = $this->users->create($email, password_hash($password, PASSWORD_BCRYPT));
        $token = $this->issuer->issue(['sub' => (string) $user->id, 'email' => $user->email]);

        return ['token' => $token];
    }
}
```

### 2d — 登录用例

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

## 第 3 步 — 接入 Bearer 中间件

使用 `$excludedPaths` 保护**除**公开 Auth 端点之外的所有路由：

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

## 第 4 步 — 在处理器中读取 Claims

```php
$claims = $request->getAttribute('nene2.auth.claims');
$userId = (int) ($claims['sub'] ?? 0);
```

---

## 第 5 步 — 对其他用户的资源返回 403

所有权检查应在用例中进行，而不是在中间件中进行：

```php
if ($task->userId !== $requestingUserId) {
    throw new AccessDeniedException();
}
```

通过 `DomainExceptionHandlerInterface` 将 `AccessDeniedException` 映射为 403。

---

## 生产环境：使用 JWT 库

使用 `firebase/php-jwt` 等 JWT 库实现 `TokenVerifierInterface` 和 `TokenIssuerInterface`，
并用它替换注入的 `LocalBearerTokenVerifier` 即可，其他应用代码无需修改。

---

## 参考资料

- [ADR 0008 — JWT 认证](../adr/0008-jwt-authentication.md)
- [添加速率限制](./add-rate-limiting.md)
- 英文完整版：[add-jwt-authentication.md](../../howto/add-jwt-authentication.md)
