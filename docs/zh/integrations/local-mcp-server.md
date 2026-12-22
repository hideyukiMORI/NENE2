# 本地 MCP 服务器集成

本地 MCP 服务器集成应帮助 AI 代理通过文档化的边界来检查和验证 NENE2。

这是一种开发便利工具，而非生产后门。

## 定位

本地 MCP 服务器可以暴露与已发布 OpenAPI 目录对应的读取和写入工具。写入工具需要 JWT，并且仅在设置了 `NENE2_LOCAL_JWT_SECRET` 时可用。

应使用：

- 公开的本地 HTTP API
- 已提交的文档
- `docs/mcp/tools.json`
- 文档化的安全本地命令

## 首个本地服务器

NENE2 包含一个初始的、仅限本地的 stdio MCP 服务器：

```bash
docker compose run --rm app php tools/local-mcp-server.php
```

默认调用 `http://localhost:8200` 上的本地 API。必要时在仓库外覆盖基础 URL：

```bash
docker compose run --rm -e NENE2_LOCAL_API_BASE_URL=http://localhost:8200 app php tools/local-mcp-server.php
```

在 Docker 中针对 Compose `app` 服务运行服务器时，请使用服务名称作为 API 基础 URL：

```bash
docker compose run --rm -e NENE2_LOCAL_API_BASE_URL=http://app app php tools/local-mcp-server.php
```

### 写入工具的数据库前提条件

读取工具（`getHealth`、`listExampleNotes`、`getExampleNoteById` 等）仅需要 `app` 容器。

写入工具（`createExampleNote`、`updateExampleNoteById`、`deleteExampleNoteById`）会调用将数据持久化到数据库的端点。在调用写入工具之前，请先启动 MySQL 并应用迁移：

```bash
docker compose up -d mysql
docker compose run --rm app composer migrations:migrate
```

如果跳过此步骤，调用写入工具时会返回 HTTP 500，且不提供更多细节。当写入工具返回 500 时，请先确认 MySQL 正在运行且迁移已应用，再做进一步排查。

服务器支持的方法：

- `initialize`
- `tools/list`
- `tools/call`

工具从 `docs/mcp/tools.json` 加载。与 OpenAPI 对应的只读（`safety: read`）工具和写入（`safety: write`）工具都会对外提供。

读取工具（如 `getHealth`、`getFrameworkSmoke`、`listExampleNotes` 和 `getExampleNoteById`）映射到 HTTP GET，但 `machineDatabasePreflight` 除外，它映射到 POST。调用参数会成为路径参数或查询字符串值。

写入工具（`createExampleNote`、`updateExampleNoteById`、`deleteExampleNoteById`）分别映射到 HTTP POST、PUT 和 DELETE。路径参数的值取自调用参数，其余参数作为 JSON 请求体发送。

服务器通过 stdio 上以换行分隔的 JSON-RPC 消息进行通信。它面向本地 MCP 客户端和开发冒烟检查，不供浏览器直接使用。

具体的本地 MCP 客户端配置示例见 `docs/integrations/local-mcp-client-configuration.md`。

服务器不得使用：

- 直接访问生产数据库
- 直接读取 `.env` 中的密钥
- 用户的私有文件系统路径
- 无法通过正常边界测试的隐藏应用行为

## 本地职责

本地 MCP 服务器可以：

- 读取已提交的 MCP 目录
- 调用 `http://localhost:8200/` 和其他文档化的本地 API 路由
- 返回 HTTP 响应中的 `X-Request-Id` 元数据
- 执行 `docs/integrations/local-ai-commands.md` 中说明的验证命令
- 读取已提交的项目文档以回答项目结构问题

本地 MCP 服务器应让工具保持小巧、易于评审。如果某个工具需要业务行为，应优先添加应用 API 或为其编写文档。

## 凭据

本地 MCP 服务器配置可以写出环境变量名，但不得包含凭据值。

允许的示例：

```text
NENE2_LOCAL_API_BASE_URL=http://localhost:8200
NENE2_LOCAL_MCP_API_KEY=<set outside the repository>
```

凭据应遵循 `docs/development/authentication-boundary.md`。

不需要认证的本地工具不应假装需要凭据；需要凭据的工具应记录所需的权限范围（scope），而不是原始密钥值。

## 工具形式

在可行的情况下，本地工具应映射到现有的工具目录条目或 OpenAPI 操作。

推荐元数据：

- 工具名称
- 安全级别（`read`、`write`、`admin`、`destructive`）
- 源操作或命令
- 所需的权限范围（scope，如有）
- 工具是否调用 HTTP
- 工具是否返回 request id 元数据

`admin` 和 `destructive` 工具超出当前本地 MCP 服务器指南的范围。

### 整数路径参数

如果工具映射到具有 `{year}` 或 `{id}` 等整数参数的 OpenAPI 路径，则在 `inputSchema` 中将其声明为 `"type": "integer"`，并在 `tools/call` 参数中以 JSON 数字形式传递。

如果 schema 指定为整数类型，`"2026"` 之类的字符串值会在适配器校验时被拒绝。完整的路径参数策略见 `docs/integrations/mcp-tools.md`。

## HTTP 行为

当本地 MCP 工具调用 HTTP API 时：

- 使用配置的本地 API 基础 URL
- 为 JSON API 发送 `Accept: application/json`
- 保留 Problem Details 错误，不要将其改写成无关的结构
- 如果存在，返回或记录 `X-Request-Id` 响应头
- 不在返回的元数据中包含凭据

## 安全命令

本地命令工具应限于文档化的检查，例如：

```bash
docker compose run --rm app composer check
docker compose run --rm app composer mcp
npm run check --prefix frontend
git diff --check
```

安装依赖、修改数据库、为发布版本打 tag、合并 PR 或修改 git 历史的命令，必须有专门的 Issue 和用户的明确指示。

## 生产边界

生产 MCP 工具必须作为产品功能来设计，并具备认证、授权、审计机制和明确的运维责任归属。

不要将本地 MCP 服务器配置重用为生产配置。

在引入生产 MCP 集成之前，应先在文档中写明：

- 所有者
- 允许的环境
- 凭据和权限范围（scope）
- 审计字段
- 速率限制或防滥用措施
- 失败与回滚行为
