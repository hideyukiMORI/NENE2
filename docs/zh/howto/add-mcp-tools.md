# 添加 MCP 工具

本指南展示如何将 NENE2 应用程序的 API 端点公开为 MCP 工具，使 AI 助手（Claude、Cursor 等）能够通过模型上下文协议调用您的 API。

**前提条件**：您已有一个可运行的 NENE2 应用程序，其中至少包含一个路由和 `docs/openapi/openapi.yaml` 文件。如果还没有，请从 [添加自定义路由](./add-custom-route.md) 开始。

---

## 概览

NENE2 提供本地 MCP 服务器（`LocalMcpServer`），将 JSON-RPC MCP 消息转换为对 API 的 HTTP 调用。工具目录（`docs/mcp/tools.json`）声明哪些端点作为 MCP 工具公开，以及每个工具的安全级别。

```
AI 助手 → JSON-RPC (stdio) → LocalMcpServer → HTTP → NENE2 应用
```

使用 `composer mcp` 可根据您的 OpenAPI 规范验证该目录。

---

## 1. 添加验证器脚本

在 `composer.json` 中添加：

```json
{
  "require-dev": {
    "symfony/yaml": "^7.0"
  },
  "scripts": {
    "mcp": "php vendor/hideyukimori/nene2/tools/validate-mcp-tools.php --root=."
  }
}
```

然后安装开发依赖：

```bash
composer require --dev symfony/yaml
```

---

## 2. 创建工具目录

创建 `docs/mcp/tools.json`。`tools` 中的每个条目对应一个 API 端点。

```json
{
  "version": 1,
  "source": "docs/openapi/openapi.yaml",
  "tools": [
    {
      "name": "listNotes",
      "title": "List Notes",
      "description": "Return all notes from the database.",
      "safety": "read",
      "source": {
        "type": "openapi",
        "operationId": "listNotes",
        "method": "GET",
        "path": "/notes"
      },
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "limit":  { "type": "integer", "description": "Maximum results to return." },
          "offset": { "type": "integer", "description": "Number of results to skip." }
        }
      },
      "responseSchemaRef": "#/components/schemas/NoteListResponse"
    },
    {
      "name": "getNoteById",
      "title": "Get Note",
      "description": "Return a single note by ID.",
      "safety": "read",
      "source": {
        "type": "openapi",
        "operationId": "getNoteById",
        "method": "GET",
        "path": "/notes/{id}"
      },
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "required": ["id"],
        "properties": {
          "id": { "type": "integer", "description": "Note ID." }
        }
      },
      "responseSchemaRef": "#/components/schemas/NoteResponse"
    }
  ]
}
```

### 工具字段

| 字段 | 必填 | 描述 |
|---|---|---|
| `name` | 是 | 唯一的 camelCase 标识符 |
| `title` | 是 | 人类可读的标签 |
| `description` | 是 | 展示给 AI 助手，用于说明工具的用途 |
| `safety` | 是 | `read` / `write` / `admin` / `destructive` |
| `source.operationId` | 是 | 必须与 OpenAPI 规范中的某个 `operationId` 匹配 |
| `source.method` | 是 | HTTP 方法（不区分大小写，以大写形式存储） |
| `source.path` | 是 | URL 路径，路径参数写作 `{param}` |
| `inputSchema` | 是 | 工具参数的 JSON Schema |
| `responseSchemaRef` | 否 | 指向 OpenAPI 组件 schema 的 `$ref`，或 `null` |

### 安全级别

| 级别 | 含义 |
|---|---|
| `read` | 无副作用，可安全调用（GET 请求） |
| `write` | 创建或修改数据（POST / PUT / PATCH） |
| `admin` | 管理操作，谨慎使用 |
| `destructive` | 永久删除数据，需明确确认 |

先从仅 `read` 的工具开始，待认证就绪后再逐步添加 `write` 工具。

---

## 3. 验证目录

```bash
composer mcp
```

验证器会检查：

- 每个工具的 `operationId` 都存在于您的 OpenAPI 规范中。
- 每个工具的路径都与 OpenAPI 路径定义匹配。
- `safety` 字段是四个允许值之一。
- `responseSchemaRef`（非 null 时）能解析到真实的组件 schema。

启动 MCP 服务器之前，请修复所有报告的错误。

---

## 4. 添加写入工具

写入工具调用 `POST`、`PUT`、`PATCH` 或 `DELETE` 端点。以相同方式添加到目录，主要区别在于 `safety` 级别、HTTP 方法和 `inputSchema`：

```json
{
  "name": "createNote",
  "title": "Create Note",
  "description": "Create a new note.",
  "safety": "write",
  "source": {
    "type": "openapi",
    "operationId": "createNote",
    "method": "POST",
    "path": "/notes"
  },
  "inputSchema": {
    "type": "object",
    "additionalProperties": false,
    "required": ["title", "content"],
    "properties": {
      "title":   { "type": "string", "description": "Note title." },
      "content": { "type": "string", "description": "Note body text." }
    }
  },
  "responseSchemaRef": null
}
```

`LocalMcpServer` 将字符串类型的参数作为 JSON 请求体字段发送。路径中的整数类型参数（例如 `{id}`）会被插入到 URL 中。

---

## 5. 用 JWT 保护写入工具

`LocalMcpServer` 会在每次调用 `write`、`admin` 和 `destructive` 工具时检查 `Authorization: Bearer <token>` 请求头。在环境中设置 `NENE2_LOCAL_JWT_SECRET`：

```dotenv
NENE2_LOCAL_JWT_SECRET=your-local-secret
```

未设置此变量时，写入工具调用会返回 MCP 错误，而不会转发到您的 API。

在您的应用程序中，使用 `BearerTokenMiddleware` 保护相应的端点：

```php
use Nene2\Auth\BearerTokenMiddleware;
use Nene2\Auth\LocalBearerTokenVerifier;

$secret = getenv('NENE2_LOCAL_JWT_SECRET') ?: null;

$authMiddleware = $secret !== null
    ? new BearerTokenMiddleware(
        $problemDetails,
        new LocalBearerTokenVerifier($secret),
        excludedPaths: ['/notes'],           // GET /notes 是公开的
        protectedPathPrefixes: ['/notes/'],  // POST /notes 等受保护
    )
    : null;

$app = (new RuntimeApplicationFactory(
    $psr17,
    $psr17,
    authMiddleware: $authMiddleware,
    routeRegistrars: [$registerRoutes],
))->create();
```

为 AI 助手签发令牌，并在 MCP 服务器配置中传入（参见步骤 6）。

---

## 6. 启动 MCP 服务器

```bash
NENE2_LOCAL_API_BASE_URL=http://localhost:8200 \
NENE2_LOCAL_JWT_SECRET=your-local-secret \
php vendor/hideyukimori/nene2/tools/local-mcp-server.php
```

服务器使用 MCP stdio 传输，从 `stdin` 读取并写入 `stdout`。

> 使用 Docker 时，请在容器内运行服务器，并通过包装脚本公开它：
>
> ```bash
> #!/bin/bash
> docker compose run --rm -e NENE2_LOCAL_API_BASE_URL=http://app \
>   -e NENE2_LOCAL_JWT_SECRET=your-local-secret \
>   app php vendor/hideyukimori/nene2/tools/local-mcp-server.php
> ```

---

## 7. 配置 Claude Code 或 Claude Desktop

### Claude Code（`~/.claude/claude_code_config.json`）

```json
{
  "mcpServers": {
    "my-app": {
      "command": "/path/to/my-app/mcp-server.sh"
    }
  }
}
```

### Claude Desktop（`claude_desktop_config.json`）

```json
{
  "mcpServers": {
    "my-app": {
      "command": "bash",
      "args": ["/path/to/my-app/mcp-server.sh"]
    }
  }
}
```

重启 Claude 后，目录中声明的工具会显示为可调用的操作。

---

## 8. 测试 MCP 层

直接测试 `LocalMcpToolCatalog`，无需 HTTP 服务器：

```php
use Nene2\Mcp\LocalMcpToolCatalog;

public function testListNotesToolIsPresent(): void
{
    $catalog = new LocalMcpToolCatalog(dirname(__DIR__) . '/docs/mcp/tools.json');

    $tool = $catalog->find('listNotes');

    self::assertNotNull($tool);
    self::assertSame('read', $tool['safety']);
    self::assertSame('GET', $tool['source']['method']);
    self::assertSame('/notes', $tool['source']['path']);
}

public function testCreateNoteToolIsWrite(): void
{
    $catalog = new LocalMcpToolCatalog(dirname(__DIR__) . '/docs/mcp/tools.json');

    $tool = $catalog->find('createNote');

    self::assertNotNull($tool);
    self::assertSame('write', $tool['safety']);
}
```

---

## 路径参数插值

对于输入 schema 中的整数类型属性，如果其名称以 `{name}` 占位符的形式出现在路径中，`LocalMcpServer` 会将其值插入路径。未出现在路径中的字符串类型属性则作为查询参数（GET）或 JSON 请求体字段（POST / PUT / PATCH）发送。

示例：对于路径 `/notes/{id}` 和 `inputSchema` 属性 `"id": { "type": "integer" }`，使用 `{ "id": 42 }` 的调用会变为 `GET /notes/42`。

---

## 设计说明

- `LocalMcpServer` 和 `LocalMcpToolCatalog` 跟随 MCP 规范。如果 MCP 协议引入破坏性变更，NENE2 会进行适配，并将其记录为 API 稳定性规则的例外（参见 ADR 0009 第 5 节）。
- 目录有意与 OpenAPI 规范分离，因此默认不会向 AI 工具公开任何 API 端点——您需要明确选择公开。
- `safety: "read"` 工具在不经认证的情况下调用您的 API。将公开的 GET 端点列为 MCP 工具之前，请确保它们不会暴露敏感数据。

---

## 后续步骤

- [添加 JWT 认证](./add-jwt-authentication.md) — 保护写入工具的端点
- [添加速率限制](./add-rate-limiting.md) — 防止 AI 助手使您的 API 过载
- [添加健康检查](./add-health-check.md) — `getHealth` 工具是标准的首个 MCP 工具
