# 操作指南：个人密钥保险箱 API

本指南演示按用户隔离的键值存储，包含 HMAC 完整性校验、IDOR 防护，以及仅限管理员的元数据访问。Field Trial：FT195（`../NENE2-FT/vaultlog/`）。包含 VULN-A 至 VULN-L 安全审计。

---

## 模式摘要

| 关注点 | 方案 |
|---|---|
| 用户隔离 | 每个查询都有 `WHERE user_id = :uid`——不可能发生 IDOR |
| 管理员永远看不到值 | 管理员端点只返回 `user_id + key` |
| HMAC 完整性 | `HMAC-SHA256(userId\|key\|value, secret)` 按条目存储 |
| 键名校验 | `preg_match('/\A[a-z0-9_-]{1,64}\z/', $key)`——安全，无 ReDoS 风险 |
| 用户 ID 校验 | `ctype_digit()` + 长度检查 + `> 0` 检查 |
| 管理员密钥 | `hash_equals()` 恒定时间比较，密钥为空时一律拒绝（fail-closed） |
| Upsert | `UNIQUE(user_id, key_name)` → 首次写入时存储（201），后续写入时更新（200） |

---

## 端点

| 方法 | 路径 | 认证 | 描述 |
|---|---|---|---|
| `POST` | `/vault` | `X-User-Id` | 存储或更新密钥 |
| `GET` | `/vault` | `X-User-Id` | 列出用户的键名（无值） |
| `GET` | `/vault/{key}` | `X-User-Id` | 获取用户的密钥值 |
| `DELETE` | `/vault/{key}` | `X-User-Id` | 删除用户的密钥 |
| `GET` | `/admin/vault` | `X-Admin-Key` | 列出所有用户及其键名（无值） |
| `GET` | `/admin/vault/{userId}` | `X-Admin-Key` | 列出特定用户的键名 |

---

## 数据库结构

```sql
CREATE TABLE vault_entries (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL,
    key_name   TEXT    NOT NULL,
    value      TEXT    NOT NULL,
    hmac       TEXT    NOT NULL,   -- HMAC-SHA256 完整性标签
    created_at TEXT    NOT NULL,
    updated_at TEXT    NOT NULL,
    UNIQUE (user_id, key_name)
);
```

`UNIQUE(user_id, key_name)` 约束强制每个（用户，键名）对只有一条记录。

---

## HMAC 完整性

```php
private function computeHmac(int $userId, string $key, string $value): string
{
    return hash_hmac('sha256', "{$userId}|{$key}|{$value}", $this->hmacSecret);
}
```

在 GET 时，处理器验证存储的 HMAC：

```php
if (!$this->repo->verifyIntegrity($entry)) {
    return $this->problem(500, 'integrity-error', 'Secret integrity check failed.');
}
```

这可以检测直接的 DB 篡改（例如，被攻破的 DBA 账号绕过 API 直接修改值）。

---

## IDOR 防护

每个查询都包含 `user_id = :uid`：

```sql
SELECT * FROM vault_entries WHERE user_id = :uid AND key_name = :key
```

用户 200 查询用户 100 拥有的键 `private-key` 会得到 404——与“未找到”完全相同，从而防止攻击者枚举其他用户拥有哪些键。

管理员端点从不返回 `value`：

```php
// 用户看到自己的值
public function toUserArray(): array
{
    return ['key' => ..., 'value' => $this->value, ...];
}

// 管理员只看到元数据——无值
public function toAdminArray(): array
{
    return ['user_id' => ..., 'key' => ..., ...];
}
```

---

## 键名校验

```php
private const string KEY_PATTERN = '/\A[a-z0-9_-]{1,64}\z/';
```

`\A` 和 `\z` 锚点防止部分匹配。字符类限定在最小范围：小写字母数字、连字符、下划线。长度由 `{1,64}` 限定——不会出现回溯放大。

拒绝：
- 大写字母（`UPPER_CASE`）
- 空格或特殊字符
- 路径遍历片段（`../etc/passwd`）
- 可用于 SQL 注入的字符串（`' OR '1'='1`）
- 空字符串或超过 64 个字符的字符串

---

## 用户 ID 校验

```php
private function resolveUserId(ServerRequestInterface $request): ?int
{
    $raw = $request->getHeaderLine('X-User-Id');
    if ($raw === '' || !ctype_digit($raw) || strlen($raw) > 18) return null;
    $id = (int) $raw;
    return $id > 0 ? $id : null;
}
```

- `ctype_digit()` 拒绝负数（`-` 符号不是数字）
- `strlen > 18` 防止整数溢出（`PHP_INT_MAX` 有 19 位数字）
- `> 0` 将 `"0"` 视为无效用户 ID 并拒绝

---

## Upsert 模式

```php
public function store(int $userId, string $key, string $value): string
{
    $existing = $this->findEntry($userId, $key);
    if ($existing !== null) {
        // UPDATE ...
        return 'updated';  // → 200
    }
    // INSERT ...
    return 'stored';  // → 201
}
```

首次写入返回 `'stored'`（201），覆盖写入返回 `'updated'`（200）。处理器将这些映射到 HTTP 状态码。

---

## VULN-A 至 VULN-L 结果

| 检查项 | 测试 | 结果 |
|---|---|---|
| VULN-A | 键参数/请求体中的 SQL 注入 | PASS——键名校验在执行查询前就会拒绝该输入 |
| VULN-B | IDOR：用户读取/删除其他用户的键 | PASS——跨用户访问返回 404 |
| VULN-C | 列表只返回自己的条目 | PASS——由 `WHERE user_id` 限定范围 |
| VULN-D | 管理员密钥暴力破解/绕过 | PASS——`hash_equals` + fail-closed |
| VULN-E | 值中的 XSS | PASS——原样存储，JSON 响应不是 HTML |
| VULN-F | 键 upsert 幂等性 | PASS——以最后一次写入为准，无重复 |
| VULN-G | 键中的路径遍历 | PASS——模式拒绝 `..` 和斜杠 |
| VULN-H | 负数/零用户 ID | PASS——`ctype_digit` + `> 0` 检查 |
| VULN-I | 极大用户 ID（溢出） | PASS——`strlen > 18` 检查 |
| VULN-J | 路径中的空字节 | PASS——路由器/模式拒绝 |
| VULN-K | 请求体中的键过长 | PASS——422 校验 |
| VULN-L | 空 HMAC 密钥（不崩溃） | PASS——空密钥下仍生成确定性的 HMAC，不崩溃 |

---

## 测试说明

- `AppFactory::create(?PDO, ?string adminKey, ?string hmacSecret)`——所有参数均可注入，便于单元测试。
- `withParsedBody($body)` 在测试辅助方法中是必需的（Nyholm PSR-7 不自动解析 JSON）。
- IDOR 测试：以用户 100 存储，尝试以用户 200 访问 → 必须返回 404。
- 管理员测试：验证每个响应数组中都没有 `value` 键。
