# 端点脚手架工作流

该工作流确保新的 NENE2 JSON 端点在运行时代码、OpenAPI、测试和可选 MCP 元数据中保持一致。

该工作流目前有意保持手动操作。目的是在添加代码生成器之前明确步骤。

## 定位

端点只有在其行为在所有相关位置都可见时才算完成：

- 运行时路由和处理器
- OpenAPI 路径、响应 schema 和示例
- 运行时或处理器测试
- 基于 `docs/openapi/openapi.yaml` 的契约测试
- 端点成为工具时的 MCP 目录更新
- 端点改变项目策略或工作流时的文档更新

## 标准步骤

1. 创建或复用一个范围明确的 GitHub Issue。
2. 在合适的最小处理器边界内添加或更新运行时路由。
3. 添加包含 `operationId`、示例、成功响应 schema 和 Problem Details 响应的 OpenAPI 路径。
4. 添加或更新贴近该行为的测试。
5. **当新实体引入新的数据库表时**：在 `database/migrations/` 中添加 Phinx 迁移，并在 `database/schema/` 中添加 schema 快照。在 HTTP 冒烟测试之前运行 `composer migrations:migrate`。
6. 首先运行针对性测试，然后运行 `docker compose run --rm app composer check`。
7. 如果端点可通过 Docker 访问，运行本地 HTTP 冒烟检查。
8. 仅在端点影响当前工作时，才更新 `nene-origin/internal-docs/nene2/todo/current.md`、里程碑文档或 MCP 目录。

## 运行时路由

在当前小型运行时中，示例路由定义在 `RuntimeApplicationFactory` 中。

脚手架示例：

```text
GET /examples/ping
```

返回响应：

```json
{
  "message": "pong",
  "status": "ok"
}
```

此端点用于演练该工作流。随着行为增加，应用端点应逐步改用精简的处理器，并将逻辑委托给用例。UseCase → Repository → Handler 模式参见 `docs/development/domain-layer.md`。

### 路径参数

路由器将匹配的路径参数以命名数组的形式存储在 `Router::PARAMETERS_ATTRIBUTE` 下——而非作为单独的 PSR-7 请求属性设置。

```php
use Nene2\Routing\Router;

$router->get('/items/{id}', static function (ServerRequestInterface $request) use ($json): ResponseInterface {
    $params = $request->getAttribute(Router::PARAMETERS_ATTRIBUTE, []);
    $id = (int) ($params['id'] ?? 0);

    // $id 现在是从 URL 段中匹配到的值
    return $json->create(['id' => $id]);
});
```

调用 `$request->getAttribute('id')` 会返回 `null`。始终从 `Router::PARAMETERS_ATTRIBUTE` 读取。

完整的使用示例参见 `src/Example/Note/GetNoteByIdHandler.php`。

### 何时引入用例

如果不引入用例，处理器就会包含业务逻辑，此时应添加用例：

- 按所有权或账户过滤
- 检查唯一性或前置条件
- 应用状态转换规则
- 协调多个仓储

冒烟端点和健康检查端点应保持为简单的处理器，不使用用例。

## OpenAPI 要求

每个已发布的 JSON 端点应包含：

- 稳定的 `operationId`
- 简短的 summary 和安全的 description
- `200` 响应 schema 和 `ok` 示例
- 适当的 Problem Details 响应（`401`、`413`、`500` 等）
- 仅在对应中间件存在时才添加安全要求

运行时契约测试自动读取 `docs/openapi/openapi.yaml` 并验证 JSON 端点在文档中记录的 `200` 示例。

## 测试要求

首先运行范围最小但仍然有效的检查：

```bash
docker compose run --rm app vendor/bin/phpunit tests/HttpRuntimeTest.php tests/OpenApi/RuntimeContractTest.php
```

然后运行完整的后端检查：

```bash
docker compose run --rm app composer check
```

对通过 Docker 提供的端点，运行本地冒烟检查：

```bash
curl -i http://localhost:8200/examples/ping
```

## 与 MCP 的关系

如果新端点成为 MCP 工具：

1. 首先添加 OpenAPI 操作。
2. 仅在工具可以安全调用公共 API 边界时，才将只读工具的条目添加到 `docs/mcp/tools.json`。
3. 运行 `docker compose run --rm app composer mcp`。
4. 在认证、授权和审计行为文档化并实现之前，变更类、管理类和破坏性工具暂不纳入范围。

## 非目标

- 在手动工作流证明有用之前自动生成端点文件。
- 将路由行为隐藏在魔法般的控制器自动发现机制背后。
- 默认为所有端点更新 MCP 目录。
- 在路由和 schema 模式稳定之前要求运行时 OpenAPI 验证。

## 相关文档

- 运行时：`src/Http/RuntimeApplicationFactory.php`
- OpenAPI：`docs/openapi/openapi.yaml`
- 运行时契约测试：`tests/OpenApi/RuntimeContractTest.php`
- 请求验证策略：`docs/development/request-validation.md`
- 领域层策略：`docs/development/domain-layer.md`
- MCP 工具策略：`docs/integrations/mcp-tools.md`
