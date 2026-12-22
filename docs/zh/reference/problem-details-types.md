# Problem Details 类型

NENE2 的所有错误响应均返回 `application/problem+json`，遵循 [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457)。每个错误响应都包含 `type`（URI）、`title`、`status` 和 `instance` 字段，通常还包含 `detail` 字段。

## 类型目录

| `type` | HTTP 状态码 | `title` | 产生来源 |
|---|---|---|---|
| `…/not-found` | 404 | Not Found | 路由未找到；指定 id 的 Note 或 Tag 不存在 |
| `…/method-not-allowed` | 405 | Method Not Allowed | 对已知路由使用了错误的 HTTP 方法；`Allow` 响应头列出有效方法 |
| `…/invalid-json` | 400 | Invalid JSON | 请求体为空、JSON 语法无效，或不是 JSON 对象 |
| `…/validation-failed` | 422 | Validation Failed | 请求体无效或缺少必填字段 |
| `…/unauthorized` | 401 | Unauthorized | 访问受保护端点时 Bearer 令牌或 API 密钥缺失或无效 |
| `…/too-many-requests` | 429 | Too Many Requests | 超出速率限制（`ThrottleMiddleware`）；包含 `Retry-After` 响应头 |
| `…/payload-too-large` | 413 | Payload Too Large | 请求体超过配置的大小限制 |
| `…/internal-server-error` | 500 | Internal Server Error | 未处理异常；详细信息不会暴露给客户端 |

基础 URI 前缀：`https://nene2.dev/problems/`

## 响应示例

**404 Not Found：**

```json
{
  "type": "https://nene2.dev/problems/not-found",
  "title": "Not Found",
  "status": 404,
  "detail": "The requested resource was not found.",
  "instance": "/examples/notes/99"
}
```

**422 Validation Failed：**

```json
{
  "type": "https://nene2.dev/problems/validation-failed",
  "title": "Validation Failed",
  "status": 422,
  "detail": "The request contains invalid values.",
  "instance": "/examples/notes",
  "errors": [
    { "field": "title", "message": "Title must not be empty.", "code": "required" }
  ]
}
```

**400 Invalid JSON：**

```json
{
  "type": "https://nene2.dev/problems/invalid-json",
  "title": "Invalid JSON",
  "status": 400,
  "detail": "Request body must be a JSON object, got array.",
  "instance": "/examples/notes"
}
```

**405 Method Not Allowed：**

```json
{
  "type": "https://nene2.dev/problems/method-not-allowed",
  "title": "Method Not Allowed",
  "status": 405,
  "detail": "The requested resource does not support this HTTP method.",
  "instance": "/examples/notes"
}
```

**429 Too Many Requests：**

```json
{
  "type": "https://nene2.dev/problems/too-many-requests",
  "title": "Too Many Requests",
  "status": 429,
  "detail": "Rate limit exceeded. Try again in 42 seconds.",
  "instance": "/examples/notes"
}
```

## 添加自定义类型

1. 创建领域异常类（如 `ProductNotFoundException`）。
2. 实现 `DomainExceptionHandlerInterface`，调用 `ProblemDetailsResponseFactory::create()` 并传入您的类型 slug。
3. 通过 `RuntimeApplicationFactory` 的 `domainExceptionHandlers` 参数注册处理程序。

请参考 `NoteNotFoundExceptionHandler` 和 `TagNotFoundExceptionHandler` 的具体实现。
