# 操作指南：产品价格历史 API

> **FT 参考**：FT67（`NENE2-FT/pricelog`）——产品价格历史 API
> **ATK**：FT228——攻击者思维攻击测试（ATK-01 至 ATK-12）

本文演示一个价格历史 API，其中每个产品都维护一条价格档位（生效期间）时间线。可以查询当前价格以及任意时间点的价格。ATK 部分记录了十二个攻击向量及其通过/失败结论。

---

## 端点

| 方法 | 路径 | 描述 |
|--------|------|------|
| `POST` | `/products` | 创建产品 |
| `GET` | `/products` | 列出所有产品 |
| `GET` | `/products/{id}` | 获取单个产品 |
| `POST` | `/products/{id}/prices` | 设置新价格（开启新档位） |
| `GET` | `/products/{id}/prices` | 列出完整价格历史 |
| `GET` | `/products/{id}/prices/current` | 当前有效价格 |
| `GET` | `/products/{id}/prices/at` | 特定时间的价格（`?datetime=`） |

---

## 价格档位模型

每个价格都有 `effective_from` 和 `effective_to` 时间戳。满足以下条件时，该档位为“有效”状态：

```
effective_from <= now  AND  (effective_to IS NULL  OR  effective_to > now)
```

`effective_to IS NULL` 表示该档位尚无结束日期（开放区间）。

```sql
CREATE TABLE price_tiers (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id     INTEGER NOT NULL REFERENCES products(id),
    amount         INTEGER NOT NULL,       -- 分（非负）
    currency       TEXT    NOT NULL DEFAULT 'USD',
    effective_from TEXT    NOT NULL,
    effective_to   TEXT,                  -- NULL = 开放（当前）
    created_at     TEXT    NOT NULL
);
```

---

## 设置价格：关闭旧档位，开启新档位

```php
public function setPrice(int $productId, int $amount, string $currency, string $effectiveFrom): PriceTier
{
    // 关闭在新 effective_from 之前开始的任何开放档位
    $this->db->execute(
        'UPDATE price_tiers
         SET effective_to = ?
         WHERE product_id = ? AND effective_to IS NULL AND effective_from <= ?',
        [$effectiveFrom, $productId, $effectiveFrom],
    );

    // 开启新档位
    $id = $this->db->insert(
        'INSERT INTO price_tiers (product_id, amount, currency, effective_from, effective_to, created_at)
         VALUES (?, ?, ?, ?, NULL, ?)',
        [$productId, $amount, $currency, $effectiveFrom, $now],
    );
    // ...
}
```

UPDATE 关闭 `effective_from <= newEffectiveFrom` 的任何开放档位。这正确处理了三种场景：
- **新 effective_from 在未来**：在未来日期关闭当前档位。
- **新 effective_from 在过去**：如果旧档位在新日期或之前开始，则回溯其关闭时间，并开启新的历史档位。
- **重复的 effective_from**：在旧档位开始的同一时刻将其关闭（持续时间为零），然后开启新档位。

> **并发注意**：UPDATE 和 INSERT 未包裹在事务中。两个带相同 `effective_from` 的并发 `setPrice` 调用都可能通过 UPDATE 阶段并都 INSERT，留下两个开放档位（`effective_to IS NULL`）。查询使用 `ORDER BY effective_from DESC LIMIT 1`，因此返回哪个档位是不确定的，而且历史记录已损坏。为确保并发下的正确性，请将这两条语句包裹在 `transactional()` 中。

---

## 查询某时间点的价格

```php
public function priceAt(int $productId, string $datetime): ?PriceTier
{
    $row = $this->db->fetchOne(
        'SELECT * FROM price_tiers
         WHERE product_id = ? AND effective_from <= ?
           AND (effective_to IS NULL OR effective_to > ?)
         ORDER BY effective_from DESC
         LIMIT 1',
        [$productId, $datetime, $datetime],
    );

    return $row !== null ? $this->hydrateTier($row) : null;
}
```

这里对以 TEXT 存储的 ISO 8601 日期时间按字典序进行字符串比较。这**只有在所有日期时间使用相同格式和时区时**才能正确工作（如全部 UTC `2026-05-27 09:00:00`）。混合格式或时区偏移会产生错误结果。

**示例**：如果 `effective_from` 存储为 `"2026-05-27T09:00:00+09:00"`（JST），而 `?datetime=2026-05-27T00:30:00Z`（UTC，晚 30 分钟），字符串比较会将其排在档位开始时间之前，可能返回错误的档位。在写入时将所有日期时间规范化为 UTC。

---

## 以分（整数）为单位的金额

货币值以整数（分）存储，避免浮点舍入：

```php
// POST /products/{id}/prices
$amount = isset($body['amount']) && is_int($body['amount']) ? $body['amount'] : null;

if ($amount === null || $amount < 0) {
    $errors[] = ['field' => 'amount', 'code' => 'required', 'message' => 'amount must be a non-negative integer (cents).'];
}
```

- `is_int()` 拒绝 JSON 浮点数（`9.99` → PHP float）和字符串。
- `$amount < 0` 拒绝负价格。
- `$amount === 0` **允许**（免费产品/促销）。

---

## ATK 评估——攻击者思维攻击测试（FT228）

### ATK-01 — 无认证

**攻击**：无凭据为任意产品设置价格。

```http
POST /products/1/prices
{"amount": 1, "currency": "USD", "effective_from": "2026-01-01T00:00:00Z"}
```

**实际结果**：`201 Created`——无需令牌。

**结论**：**EXPOSED**（FT67 演示版本设计如此）。
在生产环境中通过管理员角色或 API 密钥限制价格修改。

---

### ATK-02 — 回溯价格操纵

**攻击**：将 `effective_from` 设置为过去日期以修改定价历史。

```json
{"amount": 0, "currency": "USD", "effective_from": "2020-01-01T00:00:00Z"}
```

**实际结果**：`201 Created`。UPDATE 会将在该日期或之前开始的所有开放档位于 `2020-01-01` 关闭，并插入一个从 2020 年起生效的零价格新档位。此后，针对过去日期的历史查询（`priceAt`）会返回这个回溯设置的价格。

**结论**：**EXPOSED**——没有认证就没有所有者来授权回溯。有认证时，要求 `effective_from >= now()`，除非调用者是管理员。

---

### ATK-03 — 通过 `?datetime=` 的 SQL 注入

**攻击**：通过 `datetime` 查询参数注入 SQL。

```http
GET /products/1/prices/at?datetime=2026-01-01' OR '1'='1
```

**实际结果**：`404 Not Found`——注入的字符串作为参数化的值使用，因此该字面字符串只会与 `effective_from` 比较，绝不会作为 SQL 执行。

**结论**：**BLOCKED**——PDO 参数化语句防止 SQL 注入。

---

### ATK-04 — 零金额价格

**攻击**：将产品价格设置为零（免费）。

```json
{"amount": 0, "currency": "USD", "effective_from": "2026-05-27T00:00:00Z"}
```

**实际结果**：`201 Created`。

**结论**：**ACCEPTED BY DESIGN**——`amount === 0` 是有意允许的（试用计划、促销）。请在文档中说明 `amount` 以分为单位，且 0 表示免费。如果你的业务领域不允许零价格，请将 `$amount < 0` 改为 `$amount <= 0`。

---

### ATK-05 — 负金额

**攻击**：设置负价格（例如用于退款攻击）。

```json
{"amount": -100, "currency": "USD", "effective_from": "2026-05-27T00:00:00Z"}
```

**实际结果**：`422 Unprocessable Entity`——检查条件 `$amount < 0` 为真。

**结论**：**BLOCKED**——负金额在应用层被拒绝。

---

### ATK-06 — 货币代码注入（无白名单）

**攻击**：使用任意或恶意的货币字符串设置价格。

```json
{"amount": 100, "currency": "NOTCURRENCY", "effective_from": "2026-05-27T00:00:00Z"}
{"amount": 100, "currency": "<script>alert(1)</script>", "effective_from": "..."}
{"amount": 100, "currency": "'; DROP TABLE price_tiers; --", "effective_from": "..."}
```

**实际结果**：全部返回 `201 Created`。货币字符串按原样存储。SQL 注入字符串不会造成危害（已参数化），但 `"NOTCURRENCY"` 和 XSS 载荷会被存储。

**结论**：**EXPOSED**——应按 ISO 4217 白名单校验 `currency`：
```php
$validCurrencies = ['USD', 'EUR', 'GBP', 'JPY', 'CAD', 'AUD'];
if (!in_array($currency, $validCurrencies, true)) {
    $errors[] = ['field' => 'currency', 'code' => 'invalid_value', 'message' => 'Unsupported currency code.'];
}
```

---

### ATK-07 — 超大金额

**攻击**：提交超过 PHP/SQLite 处理能力的金额。

```json
{"amount": 9999999999999999999, "currency": "USD", "effective_from": "..."}
```

**实际结果**：PHP 将超过 `PHP_INT_MAX`（64 位上的 2^63 - 1）的大 JSON 整数解析为 float。`is_int($body['amount'])` 对 float 返回 false → 422。

**结论**：**BLOCKED**——`is_int()` 能正确拒绝溢出为 PHP float 的 JSON 整数。不超过 `PHP_INT_MAX` 的值会作为 SQLite 整数正确存储。

---

### ATK-08 — `?datetime=` 中无效日期时间

**攻击**：向 `priceAt` 端点传递非日期字符串。

```http
GET /products/1/prices/at?datetime=not-a-date
GET /products/1/prices/at?datetime=2026-02-30T00:00:00Z
```

**实际结果**：两者都返回 `404 Not Found`——这些字符串与已存储的 `effective_from` 值按字典序比较，不会匹配任何记录。不会抛出异常。

**结论**：**PARTIALLY EXPOSED**——端点静默接受无效日期并返回 404，这可能会让期望收到 422 的调用者感到困惑。添加格式校验：
```php
$dt = DateTimeImmutable::createFromFormat(DateTimeInterface::ATOM, $datetime);
if ($dt === false) {
    return $this->problems->create($request, 'validation-failed', 'Validation Failed', 422, null, [
        'errors' => [['field' => 'datetime', 'code' => 'invalid_format', 'message' => 'datetime must be ISO 8601.']],
    ]);
}
```

---

### ATK-09 — 未来的 effective_from（计划价格）

**攻击**：将 `effective_from` 设置为未来日期以计划价格变更。

```json
{"amount": 999, "currency": "USD", "effective_from": "2099-12-31T00:00:00Z"}
```

**实际结果**：`201 Created`。`currentPrice()` 仍返回之前的价格（未来档位的 `effective_from > now`），但 `priceAt("2099-12-31T01:00:00Z")` 会返回新档位。

**结论**：**ACCEPTED BY DESIGN**——计划定价是合法用例。应在 API 规范中加以说明。如果只允许管理员安排计划价格，则应要求认证，并对非管理员调用者检查 `effective_from <= now + 30 days`。

---

### ATK-10 — 并发价格设置（竞态条件）

**攻击**：同时发送两个带相同 `effective_from` 的 `POST /products/1/prices`。

**实际结果**：如果没有用事务包裹 UPDATE + INSERT，两个请求可能都通过 UPDATE 阶段并各自执行 INSERT，从而创建两个开放档位（`effective_to IS NULL`）。查询使用 `ORDER BY effective_from DESC LIMIT 1`，因此结果是不确定的。

**结论**：**EXPOSED**——请将 `setPrice` 包裹在 `transactional()` 中：
```php
return $this->txManager->transactional(function ($tx) use (...) {
    // 在事务内先 UPDATE 再 INSERT
});
```

---

### ATK-11 — 不存在的 product_id

**攻击**：为不存在的产品设置价格。

```http
POST /products/99999/prices
{"amount": 100, "currency": "USD", "effective_from": "2026-05-27T00:00:00Z"}
```

**实际结果**：`404 Not Found`——`findProduct(99999)` 返回 `null`，控制器在调用 `setPrice` 之前就返回未找到的 Problem Details 响应。

**结论**：**BLOCKED**——变更前会检查产品是否存在。

---

### ATK-12 — 非数字路径 ID

**攻击**：传递非数字字符串作为 `{id}`。

```http
GET /products/abc
GET /products/-1
POST /products/0/prices
```

**实际结果**：全部返回 `404 Not Found`。`(int) "abc"` = `0`；`findProduct(0)` 返回 `null`（没有 ID 为 0 的产品）；控制器返回 404。

**结论**：实践中为 **BLOCKED**。注意：`(int) "9abc"` = `9`——ID 为 9 的产品会匹配。需要时使用 `ctype_digit()` 进行严格路径校验。

---

## ATK 汇总

| # | 攻击向量 | 结论 |
|---|---|---|
| ATK-01 | 无认证 | EXPOSED（设计如此） |
| ATK-02 | 回溯价格操纵 | EXPOSED |
| ATK-03 | 通过 `?datetime=` 的 SQL 注入 | BLOCKED |
| ATK-04 | 零金额价格 | ACCEPTED BY DESIGN |
| ATK-05 | 负金额 | BLOCKED |
| ATK-06 | 货币代码注入（无白名单） | EXPOSED |
| ATK-07 | 超大金额 | BLOCKED |
| ATK-08 | 无效日期时间格式 | PARTIALLY EXPOSED |
| ATK-09 | 未来的 `effective_from`（计划价格） | ACCEPTED BY DESIGN |
| ATK-10 | 并发 setPrice 竞态条件 | EXPOSED |
| ATK-11 | 不存在的产品 | BLOCKED |
| ATK-12 | 非数字路径 ID | BLOCKED |

**投入生产前需要修复的真实漏洞**：
1. **ATK-01**——添加认证/授权
2. **ATK-02**——仅允许管理员调用者回溯（或完全禁止）
3. **ATK-06**——按 ISO 4217 白名单校验 `currency`
4. **ATK-08**——DB 查询前校验 `?datetime=` 格式
5. **ATK-10**——将 `setPrice` 的 UPDATE+INSERT 包裹在事务中

---

## 相关操作指南

- [`expense-tracker.md`](expense-tracker.md)——`is_int()` 金额校验和 ISO 8601 日期往返转换
- [`habit-tracker.md`](habit-tracker.md)——ATK-01 至 ATK-12 模式（之前的 ATK 周期）
- [`prevent-double-booking.md`](prevent-double-booking.md)——事务性读-检查-写
- [`iso-datetime-validation.md`](iso-datetime-validation.md)——严格 ISO 8601 校验
