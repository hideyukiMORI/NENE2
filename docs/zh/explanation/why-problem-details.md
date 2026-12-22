# 为什么使用 RFC 9457 Problem Details？

NENE2 的 API 错误使用 RFC 9457 Problem Details 格式。本页解释这一选择。

## Problem Details 的外观

```http
HTTP/1.1 422 Unprocessable Entity
Content-Type: application/problem+json

{
  "type": "https://nene2.dev/problems/validation-failed",
  "title": "Validation failed",
  "status": 422,
  "errors": [
    { "field": "title", "code": "required", "message": "Title is required." }
  ]
}
```

## 为什么使用标准而非自定义格式？

### 1. 客户端可以通用地处理错误

支持 RFC 9457 的客户端可以显示任何 RFC 9457 API 所返回错误的 `title` 和 `status`，而无需了解具体的应用程序。`errors` 等应用特定字段属于附加扩展——它们补充细节，而不会破坏通用处理逻辑。

### 2. `Content-Type: application/problem+json` 是机器可读的

当响应携带 `application/problem+json` 时，客户端知道收到的是错误对象，而不是部分成功的结果。这一区分对 MCP 工具以及其他在反序列化前检查 Content-Type 的机器客户端很重要。

### 3. `type` URI 赋予错误稳定的标识

每个问题类型都有一个 URI，如 `https://nene2.dev/problems/validation-failed`。该 URI 是稳定的（即使不同错误共用同一 HTTP 状态码，仍能标识具体错误）、可文档化的（可指向人类可读的文档），也是可匹配的（客户端可按 `type` 字符串分支处理，而无需解析 `title`）。

### 4. 这是已发布的标准

RFC 9457（取代了 RFC 7807）是已发布的 IETF 标准，无需为每个 API 消费者单独说明错误格式。

## `nene2.dev` URI 说明

NENE2 的 `type` URI 目前使用 `https://nene2.dev/problems/...` 作为占位域名。在项目投产前，部署者应注册 `nene2.dev` 并在该域名上托管问题类型的说明文档，或在 `ProblemDetailsResponseFactory` 中将基础 URL 替换为项目特定域名。
