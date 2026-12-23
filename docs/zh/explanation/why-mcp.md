# 为什么选择 MCP 作为 AI 集成边界？

NENE2 通过 Model Context Protocol（MCP）与 AI 智能体集成，而非给予智能体直接的数据库或文件系统访问权限。本页解释这一设计决策。

## 边界的结构

```
AI 智能体（Claude、Cursor 等）
    │  MCP stdio
    ▼
local-mcp-server.php          ← NENE2 的 MCP 服务器
    │  HTTP
    ▼
NENE2 API（PSR-7 / OpenAPI）   ← 与浏览器使用相同的端点
    │  PDO
    ▼
数据库
```

AI 智能体永远不会直接访问数据库。所有操作都通过有文档说明的 HTTP 端点进行，这些端点具备请求校验、认证和结构化错误响应。

## 为什么不让智能体直接查询数据库？

### 1. API 契约是事实来源

OpenAPI 文档描述了有哪些操作、这些操作接受哪些输入、返回哪些输出。SQL 查询绕过了这个契约。编写 SQL 的智能体可能在不知不觉中触及操作预期范围之外的数据。

### 2. 授权存在于 API 层

API 密钥认证、CORS 策略和请求大小限制在 PSR-15 中间件中执行。直接连接数据库则会绕过所有这些机制。

### 3. 结构化错误帮助智能体恢复

当 API 调用失败时，智能体收到带有机器可读 `type` 和结构化 `errors` 的 Problem Details 响应。而失败的 SQL 查询只会返回一个数据库错误字符串，智能体只能自行解析或忽略。

### 4. 所有客户端共用同一组端点

MCP 服务器调用与浏览器、测试套件或 curl 命令相同的路由。这意味着：

- OpenAPI 测试可以校验 MCP 可访问的行为。
- 请求日志会将 MCP 操作与人工请求一并记录。
- 无需为 MCP 路径单独进行数据库测试。

## 为什么是 MCP？

MCP 是一个开放协议，其客户端生态（Claude、Cursor、Zed、VS Code 等）正在不断壮大。实现 MCP 而非专有的 AI 集成，意味着同一个 `local-mcp-server.php` 无需修改即可在各客户端中使用。

MCP 服务器还是一个 stdio 进程，而非 HTTP 服务器。这意味着它没有开放端口，不会被开发机器以外的环境意外访问。

## 工具安全级别

NENE2 的 MCP 工具带有明确的安全级别：

| 级别 | 示例 | 要求 |
|-----|------|------|
| `read` | `getHealth`、`getExampleNoteById` | 仅需 API 密钥 |
| `write` | `createExampleNote`、`updateExampleNoteById` | Bearer 令牌（`NENE2_LOCAL_JWT_SECRET`） |
| `admin` | 角色变更（假设示例） | 需要明确的确认步骤 |
| `destructive` | 批量删除 | 超出本地开发范围 |

先从 `read` 工具开始，仅在明确划定范围后才添加 `write` 工具，可以降低智能体意外更改状态的风险。

## 相关内容

- `docs/integrations/mcp-tools.md`——工具目录策略
- `docs/integrations/local-mcp-server.md`——运行本地服务器
- `docs/mcp/tools.json`——当前的工具定义
