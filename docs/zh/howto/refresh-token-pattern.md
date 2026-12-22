# 操作指南：刷新令牌模式

> **FT 参考**：FT281（`NENE2-FT/refreshlog`）——刷新令牌模式：短期访问令牌（5 分钟 JWT）+ 长期刷新令牌（7 天）、SHA-256 哈希存储、使用时轮换令牌、重放攻击检测（已撤销令牌 → 撤销所有）、登出始终返回 204，15 个测试 / 63 个断言 PASS。

本指南展示如何实现刷新令牌模式——短期访问令牌保证安全，刷新令牌保证会话持续。

## 为何重要

JWT 是无状态的。一旦颁发，在过期前无法撤销。5 分钟的 TTL 可降低令牌被盗时的暴露风险。刷新令牌无需反复提示输入密码即可延长会话，并可以在每次使用时轮换（撤销并重新颁发）以检测令牌是否被盗。

## 数据库结构

```sql
CREATE TABLE IF NOT EXISTS refresh_tokens (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id),
    token_hash TEXT    NOT NULL UNIQUE,
    expires_at TEXT    NOT NULL,
    revoked    INTEGER NOT NULL DEFAULT 0,
    created_at TEXT    NOT NULL
);
```

`token_hash` 存储原始令牌的 SHA-256——从不存储原始值。`revoked` 是软删除标志（用它代替硬删除，以便检测重放）。

## 端点

| 方法 | 路径 | 认证 | 说明 |
|--------|------|------|-------------|
| `POST` | `/auth/login` | 无 | 邮箱 + 密码 → 访问令牌 + 刷新令牌 |
| `POST` | `/auth/refresh` | 请求体中的刷新令牌 | 轮换刷新令牌，颁发新令牌对 |
| `POST` | `/auth/logout` | 请求体中的刷新令牌 | 撤销刷新令牌 |
| `GET` | `/auth/me` | Bearer 访问令牌 | 获取当前用户信息 |

## 令牌有效期

```php
private const int ACCESS_TOKEN_TTL_SECONDS = 300; // 5 分钟——为安全起见较短
// 刷新令牌：7 天（RefreshTokenRepository::TTL_DAYS）
```

短期访问令牌可降低被盗后的暴露风险。长期刷新令牌让用户能够跨会话保持登录，而无需重新输入密码。

## 颁发令牌对

```php
private function issueTokenPair(User $user): array
{
    $now         = time();
    $accessToken = $this->issuer->issue([
        'jti'   => bin2hex(random_bytes(8)),  // 唯一令牌 ID——支持未来的撤销追踪
        'sub'   => $user->id,
        'email' => $user->email,
        'iat'   => $now,
        'exp'   => $now + self::ACCESS_TOKEN_TTL_SECONDS,
    ]);

    $refreshToken = $this->refreshTokens->issue($user->id);

    return [
        'access_token'  => $accessToken,
        'token_type'    => 'Bearer',
        'expires_in'    => self::ACCESS_TOKEN_TTL_SECONDS,
        'refresh_token' => $refreshToken,
    ];
}
```

## 只存储哈希

```php
public function issue(int $userId): string
{
    $raw       = bin2hex(random_bytes(32));  // 64 个十六进制字符 = 256 位熵
    $hash      = hash('sha256', $raw);
    // INSERT token_hash = $hash ...

    return $raw;  // ← 返回原始值给客户端；从不存储
}

public function findByRaw(string $raw): ?RefreshToken
{
    $hash = hash('sha256', $raw);
    // SELECT WHERE token_hash = $hash
}
```

如果 DB 被攻破，攻击者得到哈希——没有客户端持有的原始令牌就毫无用处。

## 令牌轮换

```php
// 成功的 /auth/refresh：
$this->refreshTokens->revoke($stored->id);      // 撤销旧令牌
return $this->json->create($this->issueTokenPair($user));  // 颁发新令牌对
```

每次刷新都轮换令牌。旧令牌立即失效，因此被盗的刷新令牌在轮换使其无效前只能使用一次。

## 重放攻击检测

```php
$stored = $this->refreshTokens->findByRaw($body['refresh_token']);

if ($stored === null || !$stored->isValid()) {
    // 已撤销令牌被重新使用 → 潜在的重放攻击
    if ($stored !== null && $stored->revoked) {
        $this->refreshTokens->revokeAllForUser($stored->userId);
    }
    return $this->problems->create($request, 'invalid-refresh-token', '...', 401);
}
```

如果攻击者盗取并使用了刷新令牌，随后合法客户端又尝试使用同一个（此时已被撤销的）令牌，系统就会检测到重用并撤销该用户的所有会话，强制重新认证。

## 登出始终返回 204

```php
private function logout(ServerRequestInterface $request): ResponseInterface
{
    $stored = $this->refreshTokens->findByRaw($body['refresh_token']);

    if ($stored !== null && !$stored->revoked) {
        $this->refreshTokens->revoke($stored->id);
    }

    // 始终 204——从不泄露令牌是否有效
    return $this->json->createEmpty(204);
}
```

在登出时对已撤销令牌返回 401 会允许攻击者探测某个令牌是否已被撤销。

## 令牌有效性检查

```php
public function isValid(): bool
{
    if ($this->revoked) {
        return false;
    }
    return $this->expiresAt > (new \DateTimeImmutable())->format('Y-m-d\TH:i:s\Z');
}
```

同时检查撤销和过期。已过期但未撤销的令牌也被拒绝。

## 安全属性汇总

| 属性 | 实现 |
|---|---|
| 访问令牌 TTL | 5 分钟（尽量降低被盗后的暴露风险） |
| 刷新令牌 TTL | 7 天（会话持续） |
| 令牌存储 | 仅 SHA-256 哈希；原始值从不存储 |
| 令牌轮换 | 每次成功刷新时撤销旧令牌 |
| 重放检测 | 已撤销令牌重用 → 撤销用户所有会话 |
| 登出 | 始终 204（从不泄露令牌有效性） |
| `jti` 声明 | 每个令牌唯一（支持未来的撤销追踪） |

---

## 不应做的事

| 反模式 | 风险 |
|---|---|
| 在 DB 中存储原始刷新令牌 | DB 一旦被攻破，所有活跃会话都会暴露 |
| 撤销时使用硬删除 | 无法检测重放攻击（需要 `revoked = 1` 来知道令牌曾经存在） |
| 访问令牌 TTL 过长（数小时/数天） | 被盗令牌提供长期访问；使刷新令牌失去意义 |
| 对无效令牌的登出返回 401 | 攻击者可以探测某个令牌是否仍然有效 |
| 访问令牌中没有 `jti` | 无法追踪单个令牌，日后也就无法建立撤销列表 |
| 单令牌（仅访问令牌，无刷新令牌） | 用户必须每 5 分钟重新认证，或使用危险的长 TTL |
| 令牌哈希使用 MD5 或 SHA-1 | 弱哈希；应使用 SHA-256 或更强的算法 |
| 刷新令牌无过期 | 刷新令牌永久有效；被盗令牌提供无限期访问 |
