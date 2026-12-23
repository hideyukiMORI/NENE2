# 操作指南：API 令牌生命周期管理

> **FT 参考**：FT272（`NENE2-FT/tokenlog`）——API 令牌生命周期：SHA-256 哈希存储（明文永不持久化）、带 DB CHECK 约束的权限范围枚举（read/write/admin）、IDOR 防护（actorId 必须匹配 userId）、通过 `revoked_at` 软吊销、verify 端点返回 valid/user_id/scope，29 个测试 / 70 个断言 PASS。
>
> **ATK 评估**：ATK-01 至 ATK-12 包含在本文档末尾。

本指南演示一个带权限范围的 API 令牌系统：为用户签发令牌、列出/吊销它们，并在访问时验证原始令牌。令牌仅以 SHA-256 哈希存储——明文在签发时返回一次，永不存储。

---

## 数据库结构

```sql
CREATE TABLE users (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE tokens (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL,
    token_hash TEXT    NOT NULL UNIQUE,
    scope      TEXT    NOT NULL DEFAULT 'read',
    label      TEXT    NOT NULL DEFAULT '',
    created_at TEXT    NOT NULL,
    revoked_at TEXT,
    FOREIGN KEY (user_id) REFERENCES users(id),
    CHECK (scope IN ('read', 'write', 'admin'))
);
```

关键设计选择：
- `token_hash UNIQUE`——防止意外的重复签发；也是验证时的查找键
- `CHECK (scope IN (...))`——DB 层面强制执行权限范围枚举
- `revoked_at TEXT`——软吊销；`NULL` 表示活跃，非 NULL 表示已吊销

---

## 端点

| 方法 | 路径 | 描述 |
|------|------|------|
| `POST` | `/users` | 创建用户 |
| `POST` | `/users/{userId}/tokens` | 签发令牌（仅所有者） |
| `GET` | `/users/{userId}/tokens` | 列出用户的令牌（仅所有者） |
| `DELETE` | `/users/{userId}/tokens/{tokenId}` | 吊销令牌（仅所有者） |
| `POST` | `/tokens/verify` | 验证原始令牌 |

---

## 仅存储哈希

原始令牌在签发时返回一次，永不存储：

```php
public function issueToken(int $userId, TokenScope $scope, string $label, string $now): string
{
    $raw  = bin2hex(random_bytes(32));   // 64 个十六进制字符 — 256 位熵
    $hash = hash('sha256', $raw);

    $this->executor->execute(
        'INSERT INTO tokens (user_id, token_hash, scope, label, created_at) VALUES (?, ?, ?, ?, ?)',
        [$userId, $hash, $scope->value, $label, $now],
    );

    return $raw; // 返回给调用者，永不存储
}
```

验证时，调用者提供原始令牌；重新计算哈希并查找：

```php
public function verifyToken(string $rawToken): ?array
{
    $hash = hash('sha256', $rawToken);
    $row  = $this->executor->fetchOne(
        'SELECT id, user_id, scope, revoked_at FROM tokens WHERE token_hash = ?',
        [$hash],
    );

    if ($row === null) {
        return null; // 未找到 → 调用者返回 {valid: false}
    }

    return [
        'valid'   => !isset($row['revoked_at']),
        'user_id' => (int) $row['user_id'],
        'scope'   => (string) $row['scope'],
    ];
}
```

---

## Scope 强制执行

`TokenScope` 是以字符串为底层值的 PHP 枚举；`tryFrom()` 在任何 DB 访问之前拒绝未知值：

```php
enum TokenScope: string
{
    case Read  = 'read';
    case Write = 'write';
    case Admin = 'admin';
}

// 在路由处理器中：
$scope = TokenScope::tryFrom($scopeValue);
if ($scope === null) {
    return $this->responseFactory->create(['error' => 'invalid scope, must be read/write/admin'], 422);
}
```

DB 的 `CHECK` 约束提供第二层强制执行。

---

## IDOR 防护

令牌签发、列出和吊销都需要 actor 是所有者：

```php
$actorId = $this->resolveActorId($request); // 来自 X-User-Id 头部

if ($actorId !== $userId) {
    return $this->responseFactory->create(['error' => 'forbidden'], 403);
}
```

吊销时还会验证令牌是否属于 `userId`，而不仅仅是验证它是否存在：

```php
if ($token['user_id'] !== $userId) {
    return $this->responseFactory->create(['error' => 'forbidden'], 403);
}
```

---

## 吊销

软吊销设置 `revoked_at`；UPDATE 仅在 `revoked_at IS NULL` 时生效：

```php
public function revokeToken(int $tokenId, string $now): bool
{
    $count = $this->executor->execute(
        'UPDATE tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL',
        [$now, $tokenId],
    );
    return $count > 0;
}
```

如果令牌已被吊销，路由处理器返回 409 Conflict：

```php
if ($token['revoked']) {
    return $this->responseFactory->create(['error' => 'token already revoked'], 409);
}
```

---

## ATK 评估——攻击者思维攻击测试

### ATK-01 — 吊销后令牌重放 🚫 BLOCKED

**攻击**：吊销令牌，然后在 `/tokens/verify` 上使用相同的原始令牌值。
**结果**：BLOCKED——`verifyToken()` 查找行中的 `revoked_at`；非 NULL 的 `revoked_at` 导致 `valid: false`。已吊销的令牌不会被删除，因此仍能查到该记录，但返回 `{valid: false}`。

---

### ATK-02 — 暴力猜测令牌 🚫 BLOCKED

**攻击**：向 `/tokens/verify` 提交随机的 64 字符十六进制字符串，期望匹配有效的令牌哈希。
**结果**：BLOCKED——令牌是 `bin2hex(random_bytes(32))` = 256 位熵。成功猜中的概率为 `1 / 2^256`。此 FT 没有限流，但仅凭熵就使暴力破解在计算上不可行。

---

### ATK-03 — IDOR：访问他人的令牌列表 🚫 BLOCKED

**攻击**：设置 `X-User-Id: 1` 并请求 `GET /users/2/tokens`。
**结果**：BLOCKED——`actorId (1) !== userId (2)` → 403 Forbidden。

---

### ATK-04 — IDOR：吊销他人的令牌 🚫 BLOCKED

**攻击**：以用户 1 身份调用 `DELETE /users/2/tokens/{tokenId}`。
**结果**：BLOCKED——路由处理器在获取令牌之前检查 `actorId !== userId` → 403。

---

### ATK-05 — 跨所有者令牌吊销（共享令牌 ID）🚫 BLOCKED

**攻击**：以用户 2 身份调用 `DELETE /users/2/tokens/{tokenId}`，其中 `tokenId` 属于用户 1。
**结果**：BLOCKED——IDOR 检查通过（actorId = userId = 2）后，`findTokenById` 返回令牌，然后 `$token['user_id'] !== $userId` → 403。双重所有权检查防止跨用户吊销。

---

### ATK-06 — 无效权限范围注入 🚫 BLOCKED

**攻击**：POST `/users/{id}/tokens` 携带 `{"scope": "superadmin"}`。
**结果**：BLOCKED——`TokenScope::tryFrom('superadmin')` 返回 `null` → 422。即使应用层因某种原因放行了该值，DB CHECK 约束也会将其拦截。

---

### ATK-07 — 从 DB 提取令牌明文 🚫 BLOCKED

**攻击**：如果攻击者获得了对 `tokens` 表的读取权限，他们能获取有效的令牌吗？
**结果**：BLOCKED——仅存储 `token_hash`（SHA-256）。逆向 SHA-256 在计算上不可行。原始令牌在签发时返回一次，随后即在服务器端丢弃。

---

### ATK-08 — 使用空/格式错误的令牌进行验证 🚫 BLOCKED

**攻击**：POST `/tokens/verify` 携带 `{"token": ""}` 或 `{"token": null}`。
**结果**：BLOCKED——空字符串检查：`if ($token === '') → 422`。`null` 被 `is_string()` 检查拒绝。空字符串的 SHA-256 无论如何都不会匹配任何存储的哈希。

---

### ATK-09 — 为不存在的用户签发令牌 🚫 BLOCKED

**攻击**：POST `/users/9999/tokens`，用户 9999 不存在。
**结果**：BLOCKED——`findUserById(9999)` 返回 `false` → 404，不创建任何令牌。

---

### ATK-10 — 双重吊销（幂等性）🚫 BLOCKED

**攻击**：快速连续两次吊销同一令牌。
**结果**：BLOCKED——`revokeToken` 使用 `WHERE revoked_at IS NULL`；第二次调用影响 0 行。路由处理器在调用 repo 之前读取 `$token['revoked'] === true` → 409 Conflict。不存在可让双重吊销成功的竞态窗口。

---

### ATK-11 — 路径中的负数或字符串 userId 🚫 BLOCKED

**攻击**：`GET /users/-1/tokens` 或 `GET /users/abc/tokens`。
**结果**：BLOCKED——`is_numeric($params['userId'])` → `(int)` 转换。字符串 `-1` 会转换为整数 -1；`findUserById(-1)` 返回 false → 404。`abc` 不是数字 → `userId = 0` → 404。

---

### ATK-12 — 通过 verify 响应提升权限范围 🚫 BLOCKED

**攻击**：获取 `read` 权限范围的令牌后，尝试通过发送修改过的请求体，在 verify 响应中伪造 `scope: write`。
**结果**：BLOCKED——`/tokens/verify` 只接受原始令牌字符串；权限范围从 DB 行读取，不来自任何客户端提供的字段。客户端无法影响返回的权限范围。

---

### ATK 汇总

| ID | 攻击 | 结果 |
|----|------|------|
| ATK-01 | 重放已吊销令牌 | 🚫 BLOCKED |
| ATK-02 | 暴力猜测令牌 | 🚫 BLOCKED |
| ATK-03 | IDOR：读取他人令牌列表 | 🚫 BLOCKED |
| ATK-04 | IDOR：吊销他人令牌 | 🚫 BLOCKED |
| ATK-05 | 跨所有者令牌吊销 | 🚫 BLOCKED |
| ATK-06 | 无效权限范围注入 | 🚫 BLOCKED |
| ATK-07 | 从 DB 提取明文 | 🚫 BLOCKED |
| ATK-08 | 空/格式错误令牌验证 | 🚫 BLOCKED |
| ATK-09 | 为不存在用户签发令牌 | 🚫 BLOCKED |
| ATK-10 | 双重吊销竞态条件 | 🚫 BLOCKED |
| ATK-11 | 路径中的负数/字符串 userId | 🚫 BLOCKED |
| ATK-12 | 通过 verify 请求体提升权限范围 | 🚫 BLOCKED |

**12 BLOCKED / SAFE，0 EXPOSED**
无重大发现。仅哈希存储、权限范围枚举强制执行和双重 IDOR 检查共同构成了稳固的防御。

---

## 反模式

| 反模式 | 风险 |
|---|---|
| 在 DB 中存储原始令牌 | 一旦 DB 内容被读取泄露，所有令牌都会暴露；不经用户操作无法轮换令牌 |
| 使用 MD5/SHA-1 进行令牌哈希 | 碰撞攻击；推荐使用 SHA-256 或 BLAKE2 |
| 接受任意权限范围字符串 | 没有 `tryFrom()` 校验，可以签发 `superadmin` 权限范围 |
| 吊销时无所有权检查 | 任何认证用户都可以吊销任意令牌（IDOR） |
| 吊销时硬删除令牌 | 审计跟踪丢失；无法检测已吊销令牌的重放 |
| 已吊销令牌返回 404 | 无法区分“未找到”和“已吊销”；使用 409 |
