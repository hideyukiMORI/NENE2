# 域层策略

NENE2 将框架基础设施（HTTP 运行时、DI、配置、数据库适配器）与应用逻辑（用例、仓储、领域规则）分离。本文档定义了领域层的约定，该层位于 HTTP 处理器和数据库适配器之间。

## 定位

领域层由一组用例和仓储接口构成，用来表达应用做什么，与请求如何到达、数据如何存储无关。

```text
HTTP 处理器（薄）
  → UseCase（应用逻辑、业务不变量）
    → RepositoryInterface（数据访问契约）
      → PdoRepositoryAdapter（持久化细节）
```

框架基础设施位于 `src/`。应用特定的用例和仓储接口应位于客户项目控制的命名空间中。NENE2 提供约定和最小可运行示例；不强制应用代码使用特定的命名空间。

## UseCase 约定

用例表达一个应用操作。它接收 readonly 输入 DTO，执行业务不变量检查，并返回类型化输出。

### 接口形式

```php
interface CreateItemUseCaseInterface
{
    public function execute(CreateItemInput $input): CreateItemOutput;
}
```

规则：

- 每个用例接口一个方法，始终命名为 `execute`。
- 输入和输出是类型化的 readonly DTO，而非原始数组或 PSR-7 对象。
- 接口与其实现放在同一目录或其上级目录中，不放在框架目录内。
- 当违反了调用者必须处理的不变量时，用例可以抛出领域特定的异常。
- 用例不了解 HTTP、会话、模板或队列。
- 用例不直接调用 PSR-11 容器。

### 输入 DTO

```php
final readonly class CreateItemInput
{
    public function __construct(
        public string $name,
        public int    $year,
    ) {
    }
}
```

- 默认为 `readonly` 和 `final`。
- 构造函数接收已验证的值；格式验证在调用用例之前在处理器中进行。
- 业务不变量（唯一性、状态规则）在用例内检查，而非在此处。

### 输出 DTO

```php
final readonly class CreateItemOutput
{
    public function __construct(
        public int    $id,
        public string $name,
        public int    $year,
    ) {
    }
}
```

- 仅携带调用者需要的内容。除非调用者需要，否则不要暴露持久化 ID 或内部状态。
- 即使对于有副作用的操作也返回类型化输出；调用者不应为获取结果而直接访问仓储。

### 实现

```php
final class CreateItemUseCase implements CreateItemUseCaseInterface
{
    public function __construct(
        private readonly ItemRepositoryInterface $items,
    ) {
    }

    public function execute(CreateItemInput $input): CreateItemOutput
    {
        if ($this->items->existsByName($input->name)) {
            throw new ItemAlreadyExistsException($input->name);
        }

        $id = $this->items->save(new Item(name: $input->name, year: $input->year));

        return new CreateItemOutput(id: $id, name: $input->name, year: $input->year);
    }
}
```

- 仅使用构造函数注入。
- 对需要可在测试中替换的依赖，不要用 `new` 直接创建。
- 除非用例拥有事务边界，否则不要在这里处理数据库事务；事务属于适配器或事务管理器服务。

## 仓库接口约定

仓储接口描述一个聚合或领域概念的数据访问契约。适配器实现它。

### 接口形式

```php
interface ItemRepositoryInterface
{
    public function findById(int $id): ?Item;
    public function existsByName(string $name): bool;
    public function save(Item $item): int;
}
```

规则：

- 方法名使用领域术语，而非 SQL 动词：使用 `findById`，而非 `selectById`。
- 返回类型使用领域对象或基本类型，而非 PDO 结果行或原始数组。
- 当缺失是有效情况时，使用可空返回（`?Item`）而非抛出异常；只有当缺失意味着编程错误时才抛出异常。
- 接口位于应用命名空间，而非 `src/Database/`。

### 域对象

当持久化细节应保留在适配器内部时，使用一个小型 readonly 类表示聚合根：

```php
final readonly class Item
{
    public function __construct(
        public string $name,
        public int    $year,
        public ?int   $id = null,
    ) {
    }
}
```

- 在对象持久化之前，`id` 为 null。
- 保持领域对象不含 ORM 注解或数据库耦合。

### PDO 适配器

```php
final class PdoItemRepository implements ItemRepositoryInterface
{
    public function __construct(
        private readonly DatabaseQueryExecutorInterface $query,
    ) {
    }

    public function findById(int $id): ?Item
    {
        $row = $this->query->fetchOne('SELECT id, name, year FROM items WHERE id = ?', [$id]);

        return $row !== null
            ? new Item(name: $row['name'], year: (int) $row['year'], id: (int) $row['id'])
            : null;
    }

    public function existsByName(string $name): bool
    {
        return $this->query->fetchOne('SELECT 1 FROM items WHERE name = ?', [$name]) !== null;
    }

    public function save(Item $item): int
    {
        return $this->query->insert('INSERT INTO items (name, year) VALUES (?, ?)', [$item->name, $item->year]);
    }
}
```

- 使用 `src/Database/` 中的 `DatabaseQueryExecutorInterface`，而非原始 PDO。
- 所有 SQL 保留在适配器内。用例和领域对象中不包含 SQL。
- 输出时将数据库行值转换为类型化 PHP 值。
- 适配器类名前缀：`Pdo`（例如 `PdoItemRepository`）。

## 处理器（控制器）边界

处理器应保持精简。其工作是将 HTTP 请求映射为用例输入，调用用例，并返回响应。

```php
final class CreateItemHandler
{
    public function __construct(
        private readonly CreateItemUseCaseInterface $useCase,
        private readonly JsonResponseFactory        $response,
    ) {
    }

    public function handle(ServerRequestInterface $request): ResponseInterface
    {
        $body = (array) json_decode((string) $request->getBody(), associative: true);

        $input = new CreateItemInput(
            name: (string) ($body['name'] ?? ''),
            year: (int) ($body['year'] ?? 0),
        );

        $output = $this->useCase->execute($input);

        return $this->response->ok(['id' => $output->id, 'name' => $output->name, 'year' => $output->year]);
    }
}
```

规则：

- 处理器不包含业务逻辑。
- 格式验证和 DTO 构建在此处进行。业务不变量保留在用例中。
- 处理器不直接调用仓储。
- 处理器通过构造函数注入接收用例，并以接口作为类型声明。

## 代码布局

框架基础设施位于 `src/` 下的框架命名空间中：

```
src/
  Database/     数据库适配器边界（接口 + PDO 实现）
  DependencyInjection/
  Config/
  Http/
  Middleware/
  Routing/
  Validation/
  Error/
  View/
  Mcp/
```

应用特定的代码（用例、仓储、领域对象）应放在适合客户项目的目录和命名空间中。在客户项目定义自己的命名空间之前，NENE2 示例代码直接使用 `src/`。

扩展 NENE2 的客户项目建议采用以下布局：

```
src/
  Item/
    CreateItemInput.php
    CreateItemOutput.php
    CreateItemUseCaseInterface.php
    CreateItemUseCase.php
    Item.php
    ItemRepositoryInterface.php
    ItemAlreadyExistsException.php
    PdoItemRepository.php
    CreateItemHandler.php
```

按领域概念分组，而非按层类型分组。避免使用 `UseCases/`、`Repositories/`、`Handlers/` 这类顶层目录，它们会把同一个概念分散到互不相关的目录中。

## PSR-11 容器连线

在职责单一的服务提供者中注册用例和仓储：

```php
final class ItemServiceProvider implements ServiceProviderInterface
{
    public function register(ContainerBuilder $builder): void
    {
        $builder->bind(ItemRepositoryInterface::class, static function (ContainerInterface $c): ItemRepositoryInterface {
            return new PdoItemRepository($c->get(DatabaseQueryExecutorInterface::class));
        });

        $builder->bind(CreateItemUseCaseInterface::class, static function (ContainerInterface $c): CreateItemUseCaseInterface {
            return new CreateItemUseCase($c->get(ItemRepositoryInterface::class));
        });

        $builder->bind(CreateItemHandler::class, static function (ContainerInterface $c): CreateItemHandler {
            return new CreateItemHandler(
                $c->get(CreateItemUseCaseInterface::class),
                $c->get(JsonResponseFactory::class),
            );
        });
    }
}
```

规则：

- 在需要测试替换的地方，使用接口而非具体类作为服务标识符。
- 保持服务提供者精简，并按领域概念分组。
- 不要在用例或领域对象内将容器用作服务定位器。
- 在 `src/Http/RuntimeContainerFactory.php` 或等效的引导路径中注册服务提供者。

## 测试

### 用例单元测试

用例测试无需数据库即可运行。注入实现了仓储接口的测试替身。

```php
final class CreateItemUseCaseTest extends TestCase
{
    public function test_throws_when_item_name_already_exists(): void
    {
        $items = new InMemoryItemRepository([new Item(name: 'duplicate', year: 2026, id: 1)]);
        $useCase = new CreateItemUseCase($items);

        $this->expectException(ItemAlreadyExistsException::class);

        $useCase->execute(new CreateItemInput(name: 'duplicate', year: 2026));
    }

    public function test_returns_output_with_new_id(): void
    {
        $items = new InMemoryItemRepository([]);
        $useCase = new CreateItemUseCase($items);

        $output = $useCase->execute(new CreateItemInput(name: 'new-item', year: 2026));

        $this->assertSame('new-item', $output->name);
    }
}
```

`InMemoryItemRepository` 实现 `ItemRepositoryInterface`，并使用内存数组存储数据。它位于 `tests/` 中，绝不随生产代码一起发布。

### 仓库适配器集成测试

适配器测试针对测试数据库执行真实的 SQL。使用专门的数据库测试命令：

```bash
docker compose run --rm app composer test:database
```

对于需要服务数据库的适配器测试：

```bash
docker compose up -d mysql
docker compose run --rm app composer test:database:mysql
```

适配器测试类继承项目的数据库测试用例基类（参见 `docs/development/test-database-strategy.md`）。它们测试 SQL 的正确性、类型转换，以及内存替身无法覆盖的边界情况。

## 错误处理

- 违反业务不变量时，抛出具名的领域异常（`ItemAlreadyExistsException`、`ItemNotFoundException`）。
- 在 HTTP 错误边界将领域异常映射为 Problem Details，而非在用例内。
- 在 `src/Error/ErrorHandlerMiddleware.php` 或等效的错误处理器中添加映射条目。
- 不在错误响应中暴露 SQL 错误、堆栈跟踪或内部标识符。

## 非目标

- Active record 或 Eloquent 风格的模型。
- 从 OpenAPI 或数据库 schema 自动生成代码。
- 首次实现时的 CQRS、事件溯源或 saga 模式。
- 通过反射或注解进行依赖注入。
- 在用例或领域对象内使用服务定位器调用。
- 在中间件或路由器回调中编写业务逻辑。

## 相关文档

- 编码规范：`docs/development/coding-standards.md`
- 请求验证策略：`docs/development/request-validation.md`
- 数据库适配器边界：`src/Database/`
- 测试数据库策略：`docs/development/test-database-strategy.md`
- 依赖注入策略：`docs/development/dependency-injection.md`
- 端点脚手架工作流：`docs/development/endpoint-scaffold.md`
- 客户项目启动指南：`docs/development/client-project-start.md`
- GitHub Issue：`#182`
