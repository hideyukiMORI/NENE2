# 操作指南：Webhook 投递系统

> **FT 参考**：FT308（`NENE2-FT/webhookdeliverylog`）——Webhook 投递系统：通过 UrlValidator 实现 SSRF 防护（仅 HTTPS、私有 IP 黑名单、CRLF 注入防护）、带时间戳绑定的 HMAC-SHA256 签名、密钥以 SHA-256 哈希存储（绝不以明文存储）、GET 响应不返回密钥、已停用端点跳过投递、事件类型隔离，ATK-01 至 ATK-12 全部 BLOCKED，31 个测试 / 47 个断言 PASS。

本指南展示如何构建 webhook 投递系统，其中 webhook 密钥受到保护，URL 经过针对 SSRF 攻击的校验，载荷使用时间戳签名以防止重放攻击。

## 数据库结构

```sql
CREATE TABLE IF NOT EXISTS webhook_endpoints (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    url         TEXT    NOT NULL,
    event_type  TEXT    NOT NULL,
    secret_encrypted TEXT NOT NULL, -- 原始 secret，使用保存在 DB 之外的密钥加密
    max_retries INTEGER NOT NULL DEFAULT 3,
    active      INTEGER NOT NULL DEFAULT 1,
    created_at  TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    endpoint_id   INTEGER NOT NULL REFERENCES webhook_endpoints(id),
    event_type    TEXT    NOT NULL,
    payload       TEXT    NOT NULL DEFAULT '{}',
    status        TEXT    NOT NULL DEFAULT 'pending',
    attempt_count INTEGER NOT NULL DEFAULT 0,
    last_status   INTEGER,
    last_error    TEXT,
    delivered_at  TEXT,
    created_at    TEXT    NOT NULL,
    updated_at    TEXT    NOT NULL
);
```

`secret_encrypted` 存储加密后的原始密钥，绝不以明文存储。之所以加密而不是哈希，是因为每次投递的签名都需要原始值，而哈希无法还原为原始值。`active` 标志允许软禁用端点而不删除投递历史。

## SSRF 防护——UrlValidator

```php
final class UrlValidator
{
    public function validate(string $url): ?string
    {
        // 阻断 CRLF 和空字节注入
        if (str_contains($url, "\n") || str_contains($url, "\r") || str_contains($url, "\0")) {
            return 'URL contains illegal control characters.';
        }

        $parsed = parse_url($url);
        if ($parsed === false || !isset($parsed['scheme'], $parsed['host'])) {
            return 'URL is not valid.';
        }

        // 仅 HTTPS
        if (strtolower($parsed['scheme']) !== 'https') {
            return 'Only HTTPS URLs are allowed for webhook delivery.';
        }

        $host = strtolower($parsed['host']);

        // 阻断 localhost 及其变体
        if (in_array($host, ['localhost', 'ip6-localhost', 'ip6-loopback'], true)) {
            return "Webhook URL must not target '{$host}'.";
        }

        // 阻断内部 TLD
        foreach (['.local', '.internal', '.test', '.example', '.invalid', '.localhost'] as $pattern) {
            if (str_ends_with($host, $pattern)) {
                return "Webhook URL must not target '{$pattern}' domains.";
            }
        }

        // 阻断私有 IPv4 范围（127.x, 10.x, 172.16-31.x, 192.168.x）
        $ip = trim($host, '[]');
        if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4) !== false) {
            if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE) === false) {
                return 'Webhook URL must not target private or loopback IP addresses.';
            }
        }

        // 阻断私有 IPv6（::1, fc00::/7, fe80::/10）
        if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV6) !== false) {
            // ... IPv6 私有范围检查
        }

        return null; // 有效
    }
}
```

校验会阻断以下内容：
1. **CRLF/空字节注入**——防止向 webhook URL 的 HTTP 请求中注入请求头
2. **非 HTTPS scheme**——`http://`、`file://`、`ftp://`、`gopher://` 全部阻断
3. **回环地址**——`127.0.0.0/8`、`::1`
4. **私有范围**——`10.x`、`172.16-31.x`、`192.168.x`、`0.0.0.0`
5. **内部 TLD**——`.local`、`.internal`、`.test`、`.example`

## Webhook 签名——HMAC-SHA256 + 时间戳

```php
final class WebhookSigner
{
    public function sign(string $rawSecret, string $body, string $timestamp): string
    {
        $payload = $timestamp . '.' . $body;  // 时间戳将签名绑定到时间
        $mac     = hash_hmac('sha256', $payload, $rawSecret);
        return 'sha256=' . $mac;
    }
}
```

签名格式 `sha256=<hex>` 与 GitHub webhooks 使用的模式相同。**时间戳包含在签名内容中**（`timestamp.body`）——这使接收方能够防止重放攻击：如果接收方拒绝旧的时间戳，在时间 T 捕获的签名就无法在时间 T+1h 被重放。

## 密钥存储——加密存储，绝不存明文

```php
final class SecretVault
{
    // $key：来自环境变量或密钥管理服务的 32 个随机字节——绝不来自 DB
    public function __construct(private readonly string $key) {}

    public function encrypt(string $rawSecret): string
    {
        $nonce = random_bytes(SODIUM_CRYPTO_SECRETBOX_NONCEBYTES);
        return base64_encode($nonce . sodium_crypto_secretbox($rawSecret, $nonce, $this->key));
    }

    public function decrypt(string $stored): string
    {
        $raw   = (string) base64_decode($stored, true);
        $nonce = substr($raw, 0, SODIUM_CRYPTO_SECRETBOX_NONCEBYTES);
        $plain = sodium_crypto_secretbox_open(substr($raw, SODIUM_CRYPTO_SECRETBOX_NONCEBYTES), $nonce, $this->key);
        if ($plain === false) {
            throw new \RuntimeException('Webhook secret could not be decrypted.');
        }
        return $plain;
    }
}

// 创建端点时：
$this->repo->createEndpoint($url, $eventType, $this->vault->encrypt($rawSecret), $maxRetries);

// 每次投递时：解密、签名，然后让原始值离开作用域
$signature = $this->signer->sign($this->vault->decrypt($endpoint['secret_encrypted']), $body, $timestamp);

// 仅一次将原始 secret 返回给调用者：
return $this->json->create([
    'id'     => $endpointId,
    'secret' => $rawSecret,  // 仅在创建时显示
    // 存储为：secret_encrypted = encrypt($rawSecret)
]);
```

原始密钥仅在创建时**一次性**返回给调用者。后续的 `GET /endpoints/{id}` 响应绝不包含 `secret` 或 `secret_encrypted`。FT308 原型只存储哈希，并在每次分发调用时接收原始密钥；本指南则改为加密存储密钥，使服务器能够自行为投递签名。

```php
// GET 端点响应——不包含 secret
return $this->json->create([
    'id'         => (int) $endpoint['id'],
    'url'        => $endpoint['url'],
    'event_type' => $endpoint['event_type'],
    'active'     => (bool) $endpoint['active'],
    'max_retries'=> (int) $endpoint['max_retries'],
    'created_at' => $endpoint['created_at'],
    // 'secret_encrypted' 有意省略
]);
```

## 跳过已停用端点

```php
// 分发处理器
if (!(bool) $endpoint['active']) {
    return $this->json->create(['message' => 'Endpoint is inactive, no delivery queued.'], 200);
}
```

已停用端点不接收新投递。这样就可以禁用 webhook，而无需删除端点或其投递历史。

## 事件类型隔离

每个端点订阅特定的 `event_type`。分发时：

```php
$endpoints = $this->repo->findActiveEndpointsByType($eventType);
// 只有匹配 event_type 的端点才会收到投递
```

订阅了 `order.created` 的端点不会接收 `order.cancelled` 事件。

---

## ATK 评估——攻击者思维攻击测试

### ATK-01 — 通过回环 IPv4（127.x.x.x）的 SSRF 🚫 BLOCKED

**攻击**：使用 `url: "https://127.0.0.1/admin"` 注册端点。
**结果**：BLOCKED——UrlValidator 检测到私有 IPv4 范围 → 422。

---

### ATK-02 — 通过 0.0.0.0 的 SSRF 🚫 BLOCKED

**攻击**：`url: "https://0.0.0.0/internal"`。
**结果**：BLOCKED——保留 IP 范围被 `FILTER_FLAG_NO_RES_RANGE` 阻断 → 422。

---

### ATK-03 — 通过私有范围 10.x.x.x 的 SSRF 🚫 BLOCKED

**攻击**：`url: "https://10.0.0.1/internal"`。
**结果**：BLOCKED——私有 IPv4 范围 → 422。

---

### ATK-04 — 通过私有范围 172.16-31.x.x 的 SSRF 🚫 BLOCKED

**攻击**：`url: "https://172.16.0.1/internal"`。
**结果**：BLOCKED——私有 IPv4 范围 → 422。

---

### ATK-05 — HTTP Scheme 降级 🚫 BLOCKED

**攻击**：`url: "http://example.com/hook"`（非 HTTPS）。
**结果**：BLOCKED——scheme 检查：只允许 `https` → 422。

---

### ATK-06 — file:// Scheme 🚫 BLOCKED

**攻击**：`url: "file:///etc/passwd"`。
**结果**：BLOCKED——scheme 检查阻断非 HTTPS → 422。

---

### ATK-07 — URL 中的 CRLF 注入 🚫 BLOCKED

**攻击**：`url: "https://example.com/\r\nX-Injected: header"`。
**结果**：BLOCKED——`str_contains($url, "\r")` 检查 → 422。

---

### ATK-08 — URL 中的空字节 🚫 BLOCKED

**攻击**：`url: "https://example.com/\0hidden"`。
**结果**：BLOCKED——`str_contains($url, "\0")` 检查 → 422。

---

### ATK-09 — 通过 GET 端点泄露密钥 🚫 BLOCKED

**攻击**：`GET /endpoints/{id}` 以获取存储的密钥。
**结果**：BLOCKED——GET 响应完全省略 `secret` 和 `secret_encrypted` 字段。

---

### ATK-10 — 通过分发响应泄露密钥 🚫 BLOCKED

**攻击**：检查分发响应体中的密钥内容。
**结果**：BLOCKED——分发响应只包含投递元数据，没有密钥字段。

---

### ATK-11 — 重放攻击（捕获的签名）🚫 BLOCKED

**攻击**：捕获已签名的 webhook 并稍后以相同签名重放。
**结果**：BLOCKED——签名为 `HMAC(timestamp.body, secret)`。时间戳包含在签名中，因此攻击者无法更新它，而拒绝旧时间戳的接收方会拒绝该重放。

---

### ATK-12 — 使用错误密钥伪造签名 🚫 BLOCKED

**攻击**：用猜测/不同的密钥计算 HMAC，作为有效签名提交。
**结果**：BLOCKED——接收方使用共享的原始密钥重新计算 HMAC；伪造的 HMAC 不匹配。

---

### ATK 汇总

| ID | 攻击 | 结果 |
|----|------|------|
| ATK-01 | SSRF 回环 IPv4 | 🚫 BLOCKED |
| ATK-02 | SSRF 0.0.0.0 | 🚫 BLOCKED |
| ATK-03 | SSRF 私有 10.x | 🚫 BLOCKED |
| ATK-04 | SSRF 私有 172.16-31.x | 🚫 BLOCKED |
| ATK-05 | HTTP scheme 降级 | 🚫 BLOCKED |
| ATK-06 | file:// scheme | 🚫 BLOCKED |
| ATK-07 | URL 中的 CRLF 注入 | 🚫 BLOCKED |
| ATK-08 | URL 中的空字节 | 🚫 BLOCKED |
| ATK-09 | 通过 GET 泄露密钥 | 🚫 BLOCKED |
| ATK-10 | 通过分发泄露密钥 | 🚫 BLOCKED |
| ATK-11 | 重放攻击 | 🚫 BLOCKED |
| ATK-12 | 伪造签名 | 🚫 BLOCKED |

**12 BLOCKED, 0 EXPOSED**
UrlValidator 阻断上文测试的所有 SSRF 向量。时间戳绑定的 HMAC 使接收方能够拒绝重放。密钥加密存储，创建后不再返回。

---

## 反模式

| 反模式 | 风险 |
|---|---|
| 以明文存储 webhook 密钥 | DB 泄露会暴露所有密钥；应使用保存在 DB 之外的加密密钥对其加密 |
| 只存储 webhook 密钥的哈希 | 签名需要原始值；哈希无法得出原始值 |
| 在 GET 响应中返回密钥 | 任何管理 API 泄露都会暴露所有 webhook 密钥 |
| 仅对请求体计算 HMAC（无时间戳） | 重放攻击：捕获的签名可以无限期重用 |
| 允许 `http://` webhook URL | Webhook 载荷在传输中被窃听 |
| 注册 URL 时不进行 SSRF 校验 | Webhook 系统被用于探测内部网络 |
| 在 webhook URL 中允许 `127.x`、`10.x` | 服务器向自己的内部服务发出请求 |
| 不检查 CRLF | 含 `\r\n` 的 URL 向出站 HTTP 请求注入请求头 |
| 向已停用端点投递 | 已停用端点继续接收流量 |
| 不进行事件类型过滤 | 所有事件类型投递到所有端点 |
