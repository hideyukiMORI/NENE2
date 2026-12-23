# 添加第二个领域实体

本指南介绍如何遵循 NENE2 的多实体模式，在内置的 `Note` 和 `Tag` 示例之外添加第二个领域实体。

**前提条件**：已完成[添加数据库端点](./add-database-endpoint.md)，并理解 UseCase → Repository → Handler 三层模式。

---

## 概述

添加第二个实体的结构与第一个相同。关键在于新实体如何接入应用：

```
src/Example/YourEntity/
  YourEntity.php               ← readonly 领域对象
  YourEntityRepositoryInterface.php
  PdoYourEntityRepository.php
  GetYourEntityByIdUseCase.php （+ 接口）
  GetYourEntityByIdHandler.php
  YourEntityRouteRegistrar.php ← 通过 __invoke(Router) 注册路由
  YourEntityServiceProvider.php ← DI 配置 + 路由注册器
```

`RuntimeServiceProvider` 接收新的路由注册器和异常处理器——**`RuntimeApplicationFactory` 无需修改**。

---

## 关键步骤

我们将为 `/examples/products` 构建完整的 CRUD——与 `Note` 和 `Tag` 使用的模式相同。

### 1 — 领域实体

```php
// src/Example/Product/Product.php
<?php
declare(strict_types=1);
namespace MyApp\Example\Product;

final readonly class Product
{
    public function __construct(
        public readonly int $id,
        public readonly string $name,
        public readonly int $price,
    ) {}
}
```

### 2 — 仓储接口与 PDO 适配器

```php
// src/Example/Product/ProductRepositoryInterface.php
interface ProductRepositoryInterface
{
    public function findById(int $id): Product;
    /** @return list<Product> */
    public function findAll(int $limit, int $offset): array;
}
```

```php
// src/Example/Product/PdoProductRepository.php
final readonly class PdoProductRepository implements ProductRepositoryInterface
{
    public function __construct(private DatabaseQueryExecutorInterface $query) {}

    public function findById(int $id): Product
    {
        $rows = $this->query->select('SELECT id, name, price FROM products WHERE id = ?', [$id]);
        if ($rows === []) {
            throw new ProductNotFoundException($id);
        }
        $r = $rows[0];
        return new Product((int) $r['id'], (string) $r['name'], (int) $r['price']);
    }

    public function findAll(int $limit, int $offset): array
    {
        $rows = $this->query->select('SELECT id, name, price FROM products LIMIT ? OFFSET ?', [$limit, $offset]);
        return array_map(fn ($r) => new Product((int) $r['id'], (string) $r['name'], (int) $r['price']), $rows);
    }
}
```

### 3 — 用例与处理器

遵循与 `GetNoteByIdUseCase` / `GetNoteByIdHandler` 相同的模式。每个用例是一个只有单个方法的类；每个处理器将结果转换为 JSON 响应。

路径参数（如 `/products/{id}` 中的 `id`）通过请求属性 `Router::PARAMETERS_ATTRIBUTE` 读取，它们**不能**作为单独的 PSR-7 属性获取。

```php
use Nene2\Routing\Router;
use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\ServerRequestInterface;

public function handle(ServerRequestInterface $request): ResponseInterface
{
    $params = $request->getAttribute(Router::PARAMETERS_ATTRIBUTE, []);
    $id     = (int) ($params['id'] ?? 0);

    // 校验 $id，调用用例，返回响应……
}
```

> **常见错误**：`$request->getAttribute('id')` 总是返回 `null`。请始终改用
> `$request->getAttribute(Router::PARAMETERS_ATTRIBUTE, [])['id']`。
> 更多示例参见[添加自定义路由](./add-custom-route.md#添加路径参数)。

### 4 — RouteRegistrar

这是关键的集成点。不要向 `RuntimeApplicationFactory` 添加参数，而是创建一个可调用类（定义了 `__invoke` 的类）：

```php
// src/Example/Product/ProductRouteRegistrar.php
<?php
declare(strict_types=1);
namespace MyApp\Example\Product;

use Nene2\Routing\Router;
use Psr\Http\Message\ServerRequestInterface;

final readonly class ProductRouteRegistrar
{
    public function __construct(
        private ListProductsHandler      $listHandler,
        private GetProductByIdHandler    $getHandler,
        private CreateProductHandler     $createHandler,
        private UpdateProductHandler     $updateHandler,
        private DeleteProductHandler     $deleteHandler,
    ) {}

    public function __invoke(Router $router): void
    {
        $list   = $this->listHandler;
        $get    = $this->getHandler;
        $create = $this->createHandler;
        $update = $this->updateHandler;
        $delete = $this->deleteHandler;

        $router->get('/examples/products',      static fn (ServerRequestInterface $r) => $list->handle($r));
        $router->post('/examples/products',     static fn (ServerRequestInterface $r) => $create->handle($r));
        $router->get('/examples/products/{id}', static fn (ServerRequestInterface $r) => $get->handle($r));
        $router->put('/examples/products/{id}', static fn (ServerRequestInterface $r) => $update->handle($r));
        $router->delete('/examples/products/{id}', static fn (ServerRequestInterface $r) => $delete->handle($r));
    }
}
```

### 5 — ServiceProvider

```php
// src/Example/Product/ProductServiceProvider.php
<?php
declare(strict_types=1);
namespace MyApp\Example\Product;

use Nene2\DependencyInjection\ContainerBuilder;
use Nene2\DependencyInjection\ServiceProviderInterface;
// ... 其他导入

final readonly class ProductServiceProvider implements ServiceProviderInterface
{
    public function register(ContainerBuilder $builder): void
    {
        $builder
            ->set(ProductRepositoryInterface::class, static function ($c) { /* ... */ })
            ->set(ListProductsHandler::class,         static function ($c) { /* ... */ })
            ->set(GetProductByIdHandler::class,       static function ($c) { /* ... */ })
            ->set(CreateProductHandler::class,        static function ($c) { /* ... */ })
            ->set(UpdateProductHandler::class,        static function ($c) { /* ... */ })
            ->set(DeleteProductHandler::class,        static function ($c) { /* ... */ })
            ->set(ProductNotFoundExceptionHandler::class, static function ($c) { /* ... */ })
            ->set('nene2.route_registrar.product', static function ($c): ProductRouteRegistrar {
                return new ProductRouteRegistrar(
                    $c->get(ListProductsHandler::class),
                    $c->get(GetProductByIdHandler::class),
                    $c->get(CreateProductHandler::class),
                    $c->get(UpdateProductHandler::class),
                    $c->get(DeleteProductHandler::class),
                );
            });
    }
}
```

### 6 — 在 RuntimeServiceProvider 中配置

打开 `src/Http/RuntimeServiceProvider.php`，做两处小改动：

```php
// 1. 注册新的提供者（与 Note 和 Tag 并列）：
$builder->addProvider(new ProductServiceProvider());

// 2. 在 RuntimeApplicationFactory 绑定中取出注册器和异常处理器：
$productRegistrar      = $container->get('nene2.route_registrar.product');
$productNotFoundHandler = $container->get(ProductNotFoundExceptionHandler::class);

// 添加到数组中：
return new RuntimeApplicationFactory(
    $responseFactory, $streamFactory, $logger, $config->machineApiKey,
    [$noteNotFoundHandler, $tagNotFoundHandler, $productNotFoundHandler],  // ← 在此添加
    $requestIdHolder,
    [$noteRegistrar, $tagRegistrar, $productRegistrar],                    // ← 在此添加
    $bearerMiddleware,
);
```

这样就完成了——`RuntimeApplicationFactory` 本身无需改动。

#### 覆盖提供者注册的服务

`ContainerBuilder::set()` 采用**后写优先**：在 `addProvider()` 之后调用 `set()`，会替换提供者在该键下注册的内容。这样无需改动提供者本身，即可替换单个绑定。

```php
$builder->addProvider(new RuntimeServiceProvider());

// 仅覆盖 RuntimeApplicationFactory——提供者的其他内容保持不变。
$builder->set(RuntimeApplicationFactory::class, static function ($c) {
    return new RuntimeApplicationFactory(/* 你的自定义装配 */);
});
```

---

## 可参考的现有示例

| 实体 | 源码 | 端点 |
|---|---|---|
| `Note` | `src/Example/Note/` | GET/POST `/examples/notes`、GET/PUT/DELETE `/examples/notes/{id}` |
| `Tag` | `src/Example/Tag/` | GET/POST `/examples/tags`、GET/PUT/DELETE `/examples/tags/{id}` |

两者都严格遵循此模式。请复制适合你的端点集合的结构。

---

## 测试

采用与 `NoteHttpTest` 相同的方法：

```php
$registrar = new ProductRouteRegistrar(
    $listHandler, $getHandler, $createHandler, $updateHandler, $deleteHandler,
);

$application = (new RuntimeApplicationFactory(
    $factory, $factory,
    domainExceptionHandlers: [new ProductNotFoundExceptionHandler($problemDetails)],
    routeRegistrars: [$registrar],
))->create();
```

只传入所需的注册器——不会加载其他实体的路由。

---

## 添加 MCP 工具

端点上线后，在 `docs/mcp/tools.json` 中添加条目，并运行 `composer mcp` 进行校验。`safety` 字段的说明参见 [MCP 工具策略](../integrations/mcp-tools.md)——写入工具要求设置 `NENE2_LOCAL_JWT_SECRET`。
