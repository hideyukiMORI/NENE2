# MCP 工具集成策略

NENE2 的 MCP 工具应通过文档化的边界暴露应用功能，而不是通过隐藏的数据库或文件系统捷径。

## 定位

MCP 是面向 API 的集成层。NENE2 的 LLM 辅助交付方向见 `docs/integrations/llm-delivery-starter.md`。

默认方向：

- 在可行的情况下，从 OpenAPI 推导工具结构
- 从只读检查工具开始，然后添加带显式认证门控的写入工具
- 将本地开发工具与生产工具分离
- 在添加变更类工具之前，要求具备明确的授权和审计策略
- 默认避免从 MCP 工具直接访问数据库

## 工具来源

工具定义的推荐来源：

- 公共 JSON API 的 OpenAPI 操作
- 文档化的应用服务（用于非 HTTP 内部工具）
- 用于仅限本地的工作流的显式维护命令

避免创建无法通过正常应用边界执行和验证的 MCP 专用行为。

## 目录

首个机器可读的 MCP 工具目录位于 `docs/mcp/tools.json`。

该目录包含与已发布 OpenAPI 操作对应的工具元数据：**9 个读取工具**（Note 和 Tag 的列表/获取，以及 health、smoke、ping、protected 和数据库预检检查）和 **6 个写入工具**（Note 和 Tag 的创建/更新/删除）。写入工具需要有效的 Bearer JWT，并且仅在设置了 `NENE2_LOCAL_JWT_SECRET` 时可用。目录通过以下命令验证：

```bash
docker compose run --rm app composer mcp
```

`composer check` 包含此验证。生成式目录的方向见 `docs/integrations/openapi-to-mcp-catalog.md`。

## 安全级别

每个 MCP 工具在实现之前都应先归入以下类别：

- `read`：返回应用状态但不修改它
- `write`：修改应用状态
- `admin`：修改配置、权限、数据保留或运营状态
- `destructive`：删除数据或执行不可逆操作

首个 MCP 工具应为 `read` 工具。已发布的本地 MCP 目录已包含受 JWT 门控的 `write` 工具；除非有明确的认证和审计设计，新工具仍应默认为 `read`。

`write`、`admin` 和 `destructive` 工具需要：

- 文档化的认证和授权行为
- 审计/日志字段
- request id 传播
- 破坏性操作的显式确认行为
- 覆盖失败和权限边界的测试

API 密钥和令牌边界在 `docs/development/authentication-boundary.md` 中定义。

## 本地开发工具

仅限本地的 MCP 工具可以帮助 AI 代理检查开发中的应用，但必须明确限定其范围。本地 MCP 服务器集成指南见 `docs/integrations/local-mcp-server.md`，安全的本地命令见 `docs/integrations/local-ai-commands.md`。

本地工具允许的操作：

- 调用本地 HTTP API
- 读取已提交的文档
- 执行文档化的安全验证命令

本地工具禁止的操作：

- 读取 `.env` 密钥
- 以可能被误认为生产行为的方式绕过应用授权
- 在文档化的测试或迁移命令之外修改数据库
- 依赖开发者的私有文件系统布局

## 生产工具

生产 MCP 工具必须作为产品功能来设计，而不是当作调试捷径。

启用生产工具之前，请在文档中写明：

- 所有者和目的
- 所需的凭证或权限范围（scope）
- 允许的环境
- 速率限制或防滥用措施
- 审计字段
- 失败变更的回滚或修复路径

## 与 OpenAPI 对齐

当工具映射到 HTTP API 操作时：

- 以 OpenAPI 操作的 summary 和 schema 作为起点
- 使参数名称与 API 契约保持一致
- 保留 Problem Details 错误行为
- 在有用时将 request id 包含在日志和返回的元数据中

关于 request id 处理的 AI 辅助调试指南见 `docs/integrations/ai-debugging.md`。如果工具所需的结构与当前 API 不符，请先更新 API 契约，或在文档中说明为何采用内部服务边界更合适。

### 路径参数类型

如果 OpenAPI 路径参数为 `integer` 类型（例如 `{year}`、`{id}`），工具的 `inputSchema` 必须反映该类型：

```json
"inputSchema": {
  "type": "object",
  "properties": {
    "year": { "type": "integer" }
  },
  "required": ["year"]
}
```

LLM 客户端必须将整数路径参数作为 JSON 数字发送，而非字符串：

```json
{"name": "getItemsByYear", "arguments": {"year": 2026}}
```

如果 schema 指定了 `"type": "integer"`，字符串值（`"2026"`）会在适配器校验时被拒绝。这适用于 OpenAPI schema 使用 `type: integer` 或 `type: number` 的任何路径参数。

## 非目标

- 将直接访问生产数据库的工具作为首个 MCP 里程碑。
- 绕过 HTTP/API 测试的 MCP 专用业务行为。
- 在仓库中存储 MCP 凭证。
- 在认证、授权和审计策略存在之前暴露破坏性工具。
