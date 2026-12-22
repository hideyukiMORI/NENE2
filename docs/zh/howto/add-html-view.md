# 添加 HTML 视图

本指南展示如何使用 `NativePhpViewRenderer` 和 `HtmlResponseFactory` 为 NENE2 应用程序添加服务器渲染的 HTML 响应。

**前提条件**：您已有一个可运行的 NENE2 应用程序，且至少包含一个路由。如果还没有，请从 [添加自定义路由](./add-custom-route.md) 开始。

---

## 概览

NENE2 提供零依赖的极简 HTML 渲染层：

| 类 | 作用 |
|---|---|
| `NativePhpViewRenderer` | 在隔离作用域中渲染 `.php` 模板 |
| `HtmlEscaper` | 对值进行转义以安全输出 HTML（`htmlspecialchars` / UTF-8 / 转义单引号和双引号） |
| `HtmlResponseFactory` | 将渲染的 HTML 包装为 `text/html; charset=utf-8` PSR-7 响应 |
| `TemplateNotFoundException` | 模板文件缺失或路径无效时抛出 |

HTML 响应与 JSON 端点共存，无需删除任何现有路由。

---

## 1. 创建模板

将原生 PHP 模板文件放在单一根目录下，约定位置为项目根目录的 `templates/`。

```
my-app/
├── templates/
│   ├── layout.php       （可选的共享布局）
│   ├── home.php
│   └── notes/
│       ├── index.php
│       └── show.php
```

每个模板接收：

- `$e` — 转义助手（`HtmlEscaper::escape()`）。处理用户提供的数据时务必使用。
- 传递给 `render()` 的 `$data` 数组中的所有键，均以独立变量的形式提供。

**`templates/home.php`**

```php
<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title><?= $e($title) ?></title></head>
<body>
  <h1><?= $e($title) ?></h1>
  <p><?= $e($description) ?></p>
</body>
</html>
```

**`templates/notes/index.php`**

```php
<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Notes</title></head>
<body>
  <h1>Notes</h1>
  <ul>
    <?php foreach ($notes as $note): ?>
      <li><a href="/notes/<?= $e($note['id']) ?>"><?= $e($note['title']) ?></a></li>
    <?php endforeach; ?>
  </ul>
</body>
</html>
```

> **安全**：对所有来自用户输入、数据库或外部系统的值都调用 `$e(...)`。省略将导致 XSS 漏洞。

---

## 2. 在 ServiceProvider 中注册渲染器

在应用的 `ServiceProviderInterface` 实现类中注册 `NativePhpViewRenderer` 和 `HtmlResponseFactory`：

```php
use Nene2\DependencyInjection\ContainerBuilder;
use Nene2\DependencyInjection\ServiceProviderInterface;
use Nene2\View\HtmlResponseFactory;
use Nene2\View\NativePhpViewRenderer;
use Nyholm\Psr7\Factory\Psr17Factory;
use Psr\Container\ContainerInterface;
use Psr\Http\Message\ResponseFactoryInterface;
use Psr\Http\Message\StreamFactoryInterface;

final readonly class AppServiceProvider implements ServiceProviderInterface
{
    public function register(ContainerBuilder $builder): void
    {
        $builder
            ->set(
                NativePhpViewRenderer::class,
                static function (ContainerInterface $container): NativePhpViewRenderer {
                    // 相对于项目根目录解析模板根目录。
                    return new NativePhpViewRenderer(dirname(__DIR__) . '/templates');
                },
            )
            ->set(
                HtmlResponseFactory::class,
                static function (ContainerInterface $container): HtmlResponseFactory {
                    $responseFactory = $container->get(ResponseFactoryInterface::class);
                    $streamFactory   = $container->get(StreamFactoryInterface::class);
                    $renderer        = $container->get(NativePhpViewRenderer::class);

                    return new HtmlResponseFactory($responseFactory, $streamFactory, $renderer);
                },
            );
    }
}
```

---

## 3. 在处理器中使用 HtmlResponseFactory

将 `HtmlResponseFactory` 注入处理器并调用 `create()`：

```php
use Nene2\View\HtmlResponseFactory;
use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\ServerRequestInterface;

final readonly class HomeHandler
{
    public function __construct(private HtmlResponseFactory $html) {}

    public function __invoke(ServerRequestInterface $request): ResponseInterface
    {
        return $this->html->create('home.php', [
            'title'       => 'Welcome',
            'description' => 'A NENE2-powered application.',
        ]);
    }
}
```

`create()` 的签名：

```php
public function create(
    string $template,           // 相对于 templateRoot 的路径
    array  $data    = [],       // 提供给模板的变量
    int    $status  = 200,      // HTTP 状态码
    array  $headers = [],       // 附加的响应头
): ResponseInterface
```

---

## 4. 注册路由

```php
// 在传递给 RuntimeApplicationFactory 的路由注册回调中：
$router->get('/home', new HomeHandler($container->get(HtmlResponseFactory::class)));
$router->get('/notes', new NoteListHandler($container->get(HtmlResponseFactory::class)));
```

---

## 5. 处理 TemplateNotFoundException

`NativePhpViewRenderer::render()` 在以下情况下抛出 `TemplateNotFoundException`：

- 模板文件不存在。
- 模板路径为空。
- 模板路径包含 `..`（目录遍历会被阻止）。

注册领域异常处理器以返回有意义的 HTTP 响应：

```php
use Nene2\Error\DomainExceptionHandlerInterface;
use Nene2\Error\ProblemDetailsResponseFactory;
use Nene2\View\TemplateNotFoundException;
use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\ServerRequestInterface;

final readonly class TemplateNotFoundExceptionHandler implements DomainExceptionHandlerInterface
{
    public function __construct(private ProblemDetailsResponseFactory $problemDetails) {}

    public function supports(\Throwable $exception): bool
    {
        return $exception instanceof TemplateNotFoundException;
    }

    public function handle(\Throwable $exception, ServerRequestInterface $request): ResponseInterface
    {
        return $this->problemDetails->create($request, 'not-found', 'Not Found', 404);
    }
}
```

将其传递给 `RuntimeApplicationFactory`：

```php
$app = (new RuntimeApplicationFactory(
    $psr17,
    $psr17,
    domainExceptionHandlers: [new TemplateNotFoundExceptionHandler($problemDetails)],
    routeRegistrars: [$registerRoutes],
))->create();
```

---

## 6. 混合 HTML 和 JSON 端点

JSON 和 HTML 端点在同一个 `Router` 上共存，无需特殊配置：

```php
$registerRoutes = static function (Router $router) use ($container): void {
    // JSON API
    $router->get('/api/notes',     $container->get(NoteListJsonHandler::class));
    $router->post('/api/notes',    $container->get(NoteCreateHandler::class));

    // HTML 视图
    $router->get('/home',          $container->get(HomeHandler::class));
    $router->get('/notes',         $container->get(NoteListHtmlHandler::class));
    $router->get('/notes/{id}',    $container->get(NoteShowHtmlHandler::class));
};
```

---

## 7. 测试 HTML 处理器

无需模拟渲染器即可测试完整响应——只需提供一个真实的模板目录：

```php
use Nene2\View\HtmlResponseFactory;
use Nene2\View\NativePhpViewRenderer;
use Nyholm\Psr7\Factory\Psr17Factory;
use Nyholm\Psr7\ServerRequest;

public function testHomeReturnsHtml(): void
{
    $templateRoot = sys_get_temp_dir() . '/test-templates-' . bin2hex(random_bytes(4));
    mkdir($templateRoot);
    file_put_contents($templateRoot . '/home.php', '<h1><?= $e($title) ?></h1>');

    $psr17   = new Psr17Factory();
    $factory = new HtmlResponseFactory($psr17, $psr17, new NativePhpViewRenderer($templateRoot));
    $handler = new HomeHandler($factory);

    $response = $handler(new ServerRequest('GET', '/'));

    self::assertSame(200, $response->getStatusCode());
    self::assertStringContainsString('text/html', $response->getHeaderLine('Content-Type'));
    self::assertStringContainsString('<h1>Welcome</h1>', (string) $response->getBody());

    unlink($templateRoot . '/home.php');
    rmdir($templateRoot);
}
```

---

## 设计说明

- 模板在闭包作用域中运行，无法访问 `$this` 或类的内部成员。变量通过 `extract()` 配合 `EXTR_SKIP` 注入（不会覆盖已有变量）。
- `HtmlEscaper` 使用 `ENT_QUOTES | ENT_SUBSTITUTE | ENT_HTML5`——双引号和单引号都会被转义，无效的 UTF-8 序列会被静默替换，而不是被丢弃。
- 目录遍历（`../`）在路径解析步骤中就会被阻止，在此检查之前不会访问文件系统。

参见 [ADR 0009](../../adr/0009-v1.0-public-api-scope.md) 了解 `Nene2\View\*` 的稳定性保证。

---

## 后续步骤

- [添加自定义路由](./add-custom-route.md) — 将处理器接入路由器
- [添加速率限制](./add-rate-limiting.md) — 保护 HTML 端点免遭滥用
- [添加 JWT 认证](./add-jwt-authentication.md) — 将 HTML 页面限制为仅已认证用户可访问
