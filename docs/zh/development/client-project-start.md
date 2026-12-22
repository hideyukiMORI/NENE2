# 客户端项目启动指南

本指南介绍如何将 NENE2 适配为面向客户交付的小型 API 项目。

本指南有意保持实用，并以手动步骤为主。目标是先让首次项目移交做到可靠可信，再考虑添加生成器或宽泛的框架便利层。

## 起始点

当项目需要以下内容时使用本指南：

- 运行中的本地 JSON API
- 可以尽早共享的 OpenAPI 文档
- 一小组经过测试的端点
- 可选的 React starter 集成
- 通过有文档记录的 API 边界进行安全的本地 MCP 检查
- 基本的机器客户端认证
- 基于 Docker 的数据库验证路径

NENE2 是一个 `v1.x` 版本的基础框架。核心 HTTP 运行时、中间件和配置边界已稳定（见 [ADR 0009](../../adr/0009-v1.0-public-api-scope.md)）。`src/Example/` 下的 Note/Tag 示例代码仅供参考。

## 公开实地试验参考沙盒（可选）

完成第一个本地里程碑后，不妨看看一个始终遵循文档所述脚手架路径的**完整公开演示**：

- 仓库：[`hideyukiMORI/sakura-exhibition-nene2-field-trial`](https://github.com/hideyukiMORI/sakura-exhibition-nene2-field-trial)（基于 NENE2 **`v0.1.1`**）。
- 内容：以展览为题材的只读 JSON API、OpenAPI、PHPUnit、本地 MCP 工具和 Markdown 实地试验笔记。

这**不是**官方产品仓库，也**不意味着认可**任何真实展览。所有数据都是**虚构的沙盒数据**——在将名称或年份视为事实之前，请阅读该项目的 `README.md` 和 `SECURITY.md`。

## 从 `composer require` 开始

如果从头开始新项目而非 fork NENE2 仓库，请将 NENE2 作为 Composer 依赖安装：

```bash
mkdir my-project && cd my-project
composer init --name="vendor/my-project" --no-interaction
composer require hideyukimori/nene2:^1.5
```

然后手动创建最小文件：

**`.env`**
```dotenv
APP_ENV=local
APP_DEBUG=true
APP_NAME="My Project"
DB_ADAPTER=sqlite
```

**`public/index.php`** — 使用内置容器的前端控制器：
```php
<?php
declare(strict_types=1);

use Nene2\Http\ResponseEmitter;
use Nene2\Http\RuntimeContainerFactory;
use Nyholm\Psr7\Factory\Psr17Factory;
use Nyholm\Psr7Server\ServerRequestCreator;
use Psr\Http\Server\RequestHandlerInterface;

require dirname(__DIR__) . '/vendor/autoload.php';

$container = (new RuntimeContainerFactory(dirname(__DIR__)))->create();
$psr17     = $container->get(Psr17Factory::class);
$request   = (new ServerRequestCreator($psr17, $psr17, $psr17, $psr17))->fromGlobals();
$response  = $container->get(RequestHandlerInterface::class)->handle($request);
$container->get(ResponseEmitter::class)->emit($response);
```

使用 PHP 内置服务器在本地运行：
```bash
php -S localhost:8080 -t public
```

### 添加自定义路由

通过 `$routeRegistrars` 传递自定义路由，它是 `RuntimeApplicationFactory` 接受的可选 `list<callable(Router): void>`：

```php
use Nene2\Http\RuntimeApplicationFactory;
use Nene2\Routing\Router;

$app = (new RuntimeApplicationFactory(
    $psr17,
    $psr17,
    routeRegistrars: [
        static function (Router $router) use ($json): void {
            $router->get('/items/{id}', static function (ServerRequestInterface $req) use ($json) {
                $params = $req->getAttribute(Router::PARAMETERS_ATTRIBUTE, []);
                return $json->create(['id' => (int) ($params['id'] ?? 0)]);
            });
        },
    ],
))->create();
```

## 首次本地设置

从干净的克隆开始：

```bash
docker compose build
docker compose run --rm app composer install
docker compose run --rm app composer check
docker compose up -d app
```

确认本地 API 和文档：

```bash
curl -i http://localhost:8080/health
curl -i http://localhost:8080/examples/ping
```

有用的浏览器 URL：

- OpenAPI：`http://localhost:8080/openapi.php`
- Swagger UI：`http://localhost:8080/docs/`

## 重命名项目边界

在添加应用行为之前，先确定哪些内容是项目特有的、哪些仍属于框架基础。

首先更新面向项目的元数据：

- `README.md` 项目描述
- 当项目不会继续作为 NENE2 框架包时，更新 `composer.json` 包名和描述
- OpenAPI 的 `info.title`、`info.description` 和 `info.version`
- 不应再描述 NENE2 本身的默认示例

## 添加第一个应用端点

对每个已发布的 JSON 端点使用 `docs/development/endpoint-scaffold.md`。

1. 创建或复用一个范围明确的 GitHub Issue。
2. 在尽可能小且清晰的运行时边界处添加路由。
3. 添加 OpenAPI 路径、`operationId`、schema 和示例。
4. 添加贴近端点行为的运行时测试。
5. 让 `tests/OpenApi/RuntimeContractTest.php` 验证文档中记录的成功示例。
6. 通过 Docker 运行本地 HTTP 冒烟检查。

## 将 OpenAPI 作为移交契约

OpenAPI 应与端点行为在同一 PR 中更新。

移交项目之前，请运行：

```bash
docker compose run --rm app composer openapi
docker compose run --rm app composer check
```

## 仅通过 API 边界添加 MCP

1. 添加或确认 OpenAPI 操作。
2. 将只读工具的条目添加到 `docs/mcp/tools.json`。
3. 运行 `docker compose run --rm app composer mcp`。
4. 对本地 MCP 服务器进行冒烟测试，且仅针对本地 API。

## 保护机器客户端路径

```bash
NENE2_MACHINE_API_KEY=local-dev-key docker compose up -d app
curl -i -H 'X-NENE2-API-Key: local-dev-key' http://localhost:8080/machine/health
```

不要提交真实 API 密钥、生成的机密或本地 `.env` 文件。

## 为客户项目设置 Dockerfile

如果客户项目使用 `php:8.4-cli` 作为 Docker 基础镜像，需要手动安装 Composer 和所需的 PHP 扩展，因为 `-cli` 镜像不包含它们。

```dockerfile
FROM php:8.4-cli

RUN apt-get update && apt-get install -y \
    libsqlite3-dev libonig-dev curl unzip \
    && docker-php-ext-install pdo pdo_sqlite pdo_mysql \
    && curl -sS https://getcomposer.org/installer \
       | php -- --install-dir=/usr/local/bin --filename=composer \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY composer.json composer.lock ./
RUN composer install --no-dev --optimize-autoloader
COPY . .
```

## 设置质量工具

如果在 `.php-cs-fixer.php` 中启用 `declare_strict_types` 规则，请注意该规则被归类为 `risky`，需要 `--allow-risky=yes` 标志。请将该标志添加到 `composer.json` 的脚本中，以免遗漏：

```json
{
    "scripts": {
        "cs":     "php-cs-fixer check --diff --allow-risky=yes",
        "cs:fix": "php-cs-fixer fix --allow-risky=yes"
    }
}
```

## 验证数据库行为

```bash
docker compose up -d mysql
docker compose run --rm app composer test:database:mysql
```

## 移交清单

在移交客户项目之前，请确认：

- `README.md` 描述的是项目本身，而不仅仅是 starter。
- `docs/openapi/openapi.yaml` 与已发布的 JSON 行为匹配。
- Swagger UI 可在本地正常加载。
- 新端点有运行时测试和 OpenAPI 示例。
- 受保护路由的文档说明了所需凭证，且未暴露机密值。
- MCP 工具（如有）仅调用有文档记录的 API 边界。
- `docker compose run --rm app composer check` 通过。
- 推迟的工作可在 `nene-origin/internal-docs/nene2/todo/current.md` 或项目专用的跟踪工具中查到。

## 有用的后续文档

- 领域层策略：`docs/development/domain-layer.md`
- 端点脚手架工作流：`docs/development/endpoint-scaffold.md`
- 本地 MCP 服务器指南：`docs/integrations/local-mcp-server.md`
- 认证边界：`docs/development/authentication-boundary.md`
- 测试数据库策略：`docs/development/test-database-strategy.md`
