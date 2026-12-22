# 10 分钟创建您的第一个 API

本教程将带您从零开始，使用 NENE2 运行一个 JSON API。

完成后，您将拥有：
- 一个响应 HTTP 请求的本地 API
- 一个返回 JSON 的 `/hello` 端点
- 对框架内请求处理流程的了解

**适用对象**：熟悉 JavaScript 或 Python 但未接触过 PHP 的开发者。如果您用过 Express 或 FastAPI，这里的概念可以直接对应。

**所需时间**：约 10 分钟。

---

## 所需工具

| 工具 | 用途 | 检查命令 |
|---|---|---|
| PHP 8.4 | 运行应用程序 | `php --version` |
| Composer | PHP 包管理器（类似 npm） | `composer --version` |
| 终端 | 所有命令在此运行 | — |

> **Docker 替代方案**：如果您不想在本地安装 PHP，也可以使用 Docker。
> 请参阅本页底部的 [基于 Docker 的配置](#基于-docker-的配置)。

---

## 第 1 步 — 创建项目目录

```bash
mkdir my-api && cd my-api
```

这与 Node.js 项目的第一步 `mkdir my-app && cd my-app` 相同。

---

## 第 2 步 — 安装 NENE2

```bash
composer init --name="yourname/my-api" --no-interaction
composer require hideyukimori/nene2:^1.5
```

`composer require` 相当于 PHP 中的 `npm install`。它将 NENE2 及其依赖下载到 `vendor/`。

完成后目录结构如下：

```
my-api/
  vendor/        ← 已安装的包（类似 node_modules/）
  composer.json  ← 包元数据（类似 package.json）
  composer.lock  ← 版本锁定（类似 package-lock.json）
```

---

## 第 3 步 — 创建 `.env` 文件

```bash
cat > .env << 'EOF'
APP_ENV=local
APP_DEBUG=true
APP_NAME="My API"
DB_ADAPTER=sqlite
EOF
```

`.env` 的工作方式与 Node.js 相同。NENE2 的配置加载器会读取它；第 4 步中的最小前端控制器尚未加载配置。

---

## 第 4 步 — 创建前端控制器

创建 `public/index.php`：

```php
<?php
declare(strict_types=1);

use Nene2\Http\JsonResponseFactory;
use Nene2\Http\RuntimeApplicationFactory;
use Nene2\Routing\Router;
use Nyholm\Psr7\Factory\Psr17Factory;
use Nyholm\Psr7Server\ServerRequestCreator;
use Psr\Http\Message\ServerRequestInterface;
use Psr\Http\Server\RequestHandlerInterface;

require dirname(__DIR__) . '/vendor/autoload.php';

$psr17 = new Psr17Factory();
$json  = new JsonResponseFactory($psr17, $psr17);

$app = (new RuntimeApplicationFactory(
    $psr17,
    $psr17,
    routeRegistrars: [
        static function (Router $router) use ($json): void {
            $router->get('/hello', static function (ServerRequestInterface $req) use ($json) {
                return $json->create(['message' => 'Hello, world!', 'status' => 'ok']);
            });
        },
    ],
))->create();

$request  = (new ServerRequestCreator($psr17, $psr17, $psr17, $psr17))->fromGlobals();
$response = $app->handle($request);

foreach ($response->getHeaders() as $name => $values) {
    foreach ($values as $value) {
        header(sprintf('%s: %s', $name, $value), false);
    }
}
http_response_code($response->getStatusCode());
echo $response->getBody();
```

**代码解释**（关键行）：

- `require .../vendor/autoload.php` — 使所有已安装的包可用，类似于 JS 中的 `import`
- `$psr17 = new Psr17Factory()` — 创建 HTTP 对象工厂（类似请求/响应构建器）
- `RuntimeApplicationFactory` — 组装完整的中间件管道
- `routeRegistrars` — 在此添加您自己的路由（详见 HOWTO 文档）
- `$router->get('/hello', ...)` — 注册 GET 路由，类似 Express 中的 `app.get('/hello', ...)`
- `$json->create([...])` — 从 PHP 数组构建 JSON 响应

---

## 第 5 步 — 启动服务器

```bash
php -S localhost:8080 -t public
```

这是 PHP 内置的开发服务器，相当于 `npm run dev`——不适用于生产环境，但适合本地开发。

您应该看到：

```
PHP 8.4.x Development Server (http://localhost:8080) started
```

---

## 第 6 步 — 调用 API

打开新终端并运行：

```bash
curl http://localhost:8080/hello
```

您应该看到：

```json
{
    "message": "Hello, world!",
    "status": "ok"
}
```

也试试内置的健康检查端点：

```bash
curl http://localhost:8080/health
```

```json
{
    "status": "ok",
    "service": "NENE2"
}
```

您的第一个 API 现在已经运行起来了。接下来看看它还自带哪些功能。

---

## 第 7 步 — 查看错误处理的实际效果

NENE2 为所有错误返回 [RFC 9457 Problem Details](https://www.rfc-editor.org/rfc/rfc9457)。访问一个不存在的路由：

```bash
curl http://localhost:8080/missing
```

```json
{
    "type": "https://nene2.dev/problems/not-found",
    "title": "Not Found",
    "status": 404,
    "instance": "/missing",
    "detail": "The requested resource was not found."
}
```

每个错误响应都有 `type` URI、`title` 和 HTTP `status`。这是 NENE2 所有错误响应使用的标准格式。

---

## 刚才发生了什么

以下是 `GET /hello` 的请求处理流程：

```
HTTP 请求
  → RequestIdMiddleware      添加 X-Request-Id 头
  → SecurityHeadersMiddleware 添加 X-Content-Type-Options 等
  → CorsMiddleware           处理 CORS 预检
  → ErrorHandlerMiddleware   捕获未处理的异常
  → RequestSizeLimitMiddleware 拒绝过大的载荷
  → Router                   匹配 /hello → 您的处理器
  → 您的处理器               返回 {"message": "Hello, world!", "status": "ok"}
HTTP 响应
```

这些都是自动完成的。您的处理器只需要返回响应——框架会处理响应头、错误格式化和请求关联。

---

## 下一步

- **添加路径参数**（如 `/hello/{name}`）：参见 [添加自定义路由](../howto/add-custom-route.md)
- **连接数据库**：参见 [添加数据库端点](../howto/add-database-endpoint.md)
- **查看完整 API 文档**：克隆 NENE2 仓库，启动其服务器，并打开 `http://localhost:8200/openapi.php`

---

## 基于 Docker 的配置

如果您更愿意使用 Docker，而不是在本地安装 PHP：

```bash
mkdir my-api && cd my-api
```

创建一个最小的 `compose.yaml`：

```yaml
services:
  app:
    image: php:8.4-apache
    ports:
      - "8080:80"
    volumes:
      - .:/var/www/html
    working_dir: /var/www/html
```

然后在容器内安装 Composer 和 NENE2：

```bash
docker compose run --rm app bash -c "curl -sS https://getcomposer.org/installer | php && php composer.phar require hideyukimori/nene2:^1.5"
```

按照上述第 3-4 步创建 `.env` 和 `public/index.php`，然后：

```bash
docker compose up -d
curl http://localhost:8080/hello
```

要获取包含 MySQL 支持的更完整 Docker 配置，请参阅 [NENE2 仓库配置指南](../development/setup.md)。
