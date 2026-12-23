# 添加数据库端点

本指南展示如何按照 NENE2 的领域层模式添加一个读写数据库的端点。

**前提条件**：您已有一个注册了路由的可运行 NENE2 应用程序。如果没有，请从[添加自定义路由](./add-custom-route.md)开始。

---

## 模式

NENE2 在 HTTP 处理器与数据库之间采用三层模式：

```
HTTP Handler
  ↓ 调用
UseCase          ← 业务逻辑，不了解 HTTP 或数据库
  ↓ 调用
RepositoryInterface ← 数据库操作，定义为接口
  ↓ 由...实现
PdoRepository    ← 实际的 SQL 查询
```

这种职责分离与 FastAPI 中的服务层、Node.js 中的仓储模式是一样的。HTTP 处理器保持精简；用例持有逻辑；仓储负责持久化。

---

## PSR-4 命名空间与文件位置

在动手编写下面的示例之前，请先把自动加载映射设置正确。NENE2（以及任何 Composer 包）通过 PSR-4 将**命名空间前缀**映射到**文件系统目录**。如果两者不匹配，即使文件存在，PHP 在运行时也会报告类“未找到”。

```jsonc
// composer.json
{
  "autoload": {
    "psr-4": {
      "MyApp\\": "src/MyApp/"     // 命名空间前缀 → 目录
    }
  }
}
```

在上述映射下，`src/MyApp/` 下的每个文件都必须声明 `namespace MyApp;`（或 `MyApp\Product;` 这样的子命名空间）——**而不是** `namespace MyApp\MyApp;`。

```
composer.json:  "MyApp\\": "src/MyApp/"

src/MyApp/Product/Product.php          → namespace MyApp\Product;
src/MyApp/Product/PdoProductRepository → namespace MyApp\Product;
src/MyApp/AppFactory.php               → namespace MyApp;
```

需要避开的两个陷阱：

- **直接放在 `src/` 下的文件不会被自动加载。** 在上述映射下，自动加载器看不到 `src/AppFactory.php`。请将它放在 `src/MyApp/AppFactory.php`，并声明 `namespace MyApp;`。Laravel 风格的扁平布局（`app/MyClass.php` 配合 `namespace App;`）之所以可行，是因为 Laravel 映射的是 `"App\\": "app/"`——目录与前缀处于同一层级。在这里采用同样的约定，则需要使用 `"MyApp\\": "src/"`（一层目录），或者将文件保留在被映射的子目录中。
- **不要在命名空间中重复前缀。** `src/MyApp/Service.php` 声明 `namespace MyApp\MyApp;` 是常见错误；PSR-4 加载器会去查找 `src/MyApp/MyApp/Service.php`，并报告该类不存在。

编辑 `composer.json` 后，运行 `composer dump-autoload`，让加载器识别新的映射。

---

## 示例：`Product` 资源

我们将构建 `GET /products/{id}` 作为具体示例。

### 1 — 定义领域实体

创建 `src/MyApp/Product/Product.php`：

```php
<?php

declare(strict_types=1);

namespace MyApp\Product;

final readonly class Product
{
    public function __construct(
        public int    $id,
        public string $name,
        public int    $price,
    ) {}
}
```

`readonly` 意味着属性在构造函数中设置一次后不可更改——相当于 JavaScript 中的冻结对象或 Python 中 `frozen=True` 的 dataclass。

### 2 — 定义仓储接口

创建 `src/MyApp/Product/ProductRepositoryInterface.php`：

```php
<?php

declare(strict_types=1);

namespace MyApp\Product;

interface ProductRepositoryInterface
{
    public function findById(int $id): ?Product;
}
```

接口声明*可以做什么*，而非*如何做*。这使您可以在测试中用内存中的假对象替换真实数据库。

### 3 — 定义用例

创建 `src/MyApp/Product/GetProductByIdUseCase.php`：

```php
<?php

declare(strict_types=1);

namespace MyApp\Product;

final readonly class GetProductByIdUseCase
{
    public function __construct(private ProductRepositoryInterface $products) {}

    public function execute(int $id): ?Product
    {
        return $this->products->findById($id);
    }
}
```

用例对 HTTP 或 SQL 一无所知。它接收仓储并调用它。因此无需数据库即可轻松测试。

### 4 — 用 PDO 实现仓储

创建 `src/MyApp/Product/PdoProductRepository.php`：

```php
<?php

declare(strict_types=1);

namespace MyApp\Product;

use PDO;

final readonly class PdoProductRepository implements ProductRepositoryInterface
{
    public function __construct(private PDO $pdo) {}

    public function findById(int $id): ?Product
    {
        $stmt = $this->pdo->prepare('SELECT id, name, price FROM products WHERE id = ?');
        $stmt->execute([$id]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);

        if ($row === false) {
            return null;
        }

        return new Product(
            id:    (int) $row['id'],
            name:  (string) $row['name'],
            price: (int) $row['price'],
        );
    }
}
```

所有 SQL 都在这里。这个类之外的任何地方都不需要知道使用了哪个数据库或查询语法。

### 5 — 在前端控制器中装配

在 `public/index.php` 中连接各部分并注册路由：

```php
<?php

declare(strict_types=1);

use MyApp\Product\GetProductByIdUseCase;
use MyApp\Product\PdoProductRepository;
use Nene2\Http\JsonResponseFactory;
use Nene2\Http\RuntimeApplicationFactory;
use Nene2\Routing\Router;
use Nyholm\Psr7\Factory\Psr17Factory;
use Psr\Http\Message\ServerRequestInterface;

require dirname(__DIR__) . '/vendor/autoload.php';

$psr17 = new Psr17Factory();
$json  = new JsonResponseFactory($psr17, $psr17);

// 装配数据库和用例。
$pdo        = new PDO('mysql:host=127.0.0.1;dbname=myapp', 'user', 'password');
$useCase    = new GetProductByIdUseCase(new PdoProductRepository($pdo));

$app = (new RuntimeApplicationFactory(
    $psr17,
    $psr17,
    routeRegistrars: [
        static function (Router $router) use ($json, $useCase): void {
            $router->get('/products/{id}', static function (ServerRequestInterface $req) use ($json, $useCase) {
                $params  = $req->getAttribute(Router::PARAMETERS_ATTRIBUTE, []);
                $id      = (int) ($params['id'] ?? 0);
                $product = $useCase->execute($id);

                if ($product === null) {
                    return $json->create([
                        'type'   => 'https://nene2.dev/problems/not-found',
                        'title'  => 'Not Found',
                        'status' => 404,
                    ], 404);
                }

                return $json->create([
                    'id'    => $product->id,
                    'name'  => $product->name,
                    'price' => $product->price,
                ]);
            });
        },
    ],
))->create();

// ... 请求处理（与教程相同）
```

> **生产注意事项**：对于更大的应用程序，将装配移到服务提供者中
> 并注入类型化配置对象而非原始 PDO 连接字符串。
> 完整模式请参见 `src/DependencyInjection/` 和 `docs/development/domain-layer.md`。

> **路径参数**：`{id}` 这样的路由参数统一存放在一个数组属性中，而不是各自作为单独的请求属性。请始终使用 `Router::PARAMETERS_ATTRIBUTE` 来提取它们：
>
> ```php
> use Nene2\Routing\Router;
>
> $params = (array) $request->getAttribute(Router::PARAMETERS_ATTRIBUTE);
> $id     = (int) ($params['id'] ?? 0);
> ```
>
> 直接调用 `$request->getAttribute('id')` 会返回 `null`——随后以 id `0` 查找记录失败，这是静默 404 的常见根源。

---

## 不使用数据库测试用例

由于 `GetProductByIdUseCase` 依赖 `ProductRepositoryInterface`（而非 `PdoProductRepository`），您可以用简单的内存假对象测试它：

```php
final class InMemoryProductRepository implements ProductRepositoryInterface
{
    /** @param array<int, Product> $products */
    public function __construct(private array $products = []) {}

    public function findById(int $id): ?Product
    {
        return $this->products[$id] ?? null;
    }
}

// 在您的测试中：
$repo    = new InMemoryProductRepository([1 => new Product(1, 'Widget', 999)]);
$useCase = new GetProductByIdUseCase($repo);
$result  = $useCase->execute(1);

assert($result->name === 'Widget');
```

这与在 Jest 中模拟服务或在 pytest 中使用测试替身是相同的模式。

### 值得牢记的测试编写陷阱

**1. 空的 JSON 请求体是 `'{}'`，而不是 `[]`。**

```php
// 错误 — '[]' 会被解析为 JSON 数组，JsonRequestBodyParser 返回 400
$request = $request->withBody($stream(json_encode([])));

// 正确 — '{}' 会被解析为 JSON 对象（空对象字面量）
$request = $request->withBody($stream(json_encode(new \stdClass())));
```

JSON 的 `[]` 是数组而不是对象，请求体解析器会拒绝它。传入空的 `stdClass` 可以让 `json_encode()` 输出 `{}`。

**2. 当键可能是数字字符串时，使用 `array<int|string, ...>`。**

PHP 会静默地将数字字符串形式的数组键转换为 `int`（`['1' => 'a']` 变成 `[1 => 'a']`），因此当其中一个键是 `'1'` 时，PHPStan 会将 `@var array<string, int>` 声明标记为错误。这在评分分布之类的聚合中很常见：

```php
/** @var array<int|string, int> $distribution */
$distribution = ['1' => 0, '2' => 0, '3' => 0, '4' => 0, '5' => 0];
```

**3. `withParsedBody()` 会绕过 `JsonRequestBodyParser`。请改用 `withBody()`。**

```php
// 错误 — JsonRequestBodyParser 会检查 Content-Type 并解析原始请求体。
// withParsedBody() 两者都不设置，因此解析器看不到 Content-Type，返回
// 空的请求体，导致处理器中出现 400。
$request = $request->withParsedBody(['name' => 'Widget']);

// 正确 — 设置请求体流和 Content-Type 头，使解析器得以运行。
$request = $request
    ->withBody($psr17->createStream(json_encode(['name' => 'Widget'])))
    ->withHeader('Content-Type', 'application/json');
```

PSR-7 的 `withParsedBody()` 面向会预先解析表单编码请求体的框架；NENE2 则在处理器内部通过 `JsonRequestBodyParser::parse($request)` 按需解析 JSON，它检查的是原始流和 `Content-Type` 头。任何预先解析的请求体都会被忽略。

**4. PSR-7 位于 `Psr\Http\Message`，PSR-15 位于 `Psr\Http\Server`。**

这两个命名空间很容易混淆，因为它们都包含名称相似的类型。PHP 会报告错误，但消息指向的是错误的命名空间，可能会让经验较少的贡献者陷入困境：

```php
use Psr\Http\Message\ServerRequestInterface;     // PSR-7  ✅
use Psr\Http\Message\ResponseInterface;          // PSR-7  ✅

use Psr\Http\Server\RequestHandlerInterface;     // PSR-15 ✅
use Psr\Http\Server\MiddlewareInterface;         // PSR-15 ✅

use Psr\Http\Message\RequestHandlerInterface;    // ❌ 不存在
```

如果类自动加载错误中提到 `Psr\Http\Message\RequestHandlerInterface`，说明 use 语句指向了错误的命名空间。

**5. 当正则表达式恰好在分隔符之前结束时，优先使用 `\z` 而不是 `$`。**

PCRE 的 `$` 锚点（字符串末尾）单独使用没有问题，但 `#type/subtype$#` 这样的模式在视觉上有歧义：看起来像是 `#…#` 后面跟着一个修饰符。更糟的是，在 PHP 双引号字符串中，字面量 `$` 会触发变量插值（`"$type"` 会被替换），因此从正则表达式讲解中复制粘贴到 PHP 源代码时，模式可能会被悄悄改变。

```php
// 有歧义 — 可以工作，但容易误读，复制粘贴时也容易出错
preg_match('#^[a-z]+/[a-z]+$#', $contentType);

// 更清晰 — \z 只匹配主题字符串的最末尾，没有语法冲突
preg_match('#^[a-z]+/[a-z]+\z#', $contentType);

// 或者 — 当结构恰好是 "a/b" 时，完全不用正则表达式
[$type, $subtype] = explode('/', $contentType, 2) + [null, null];
```

`\z` 锚点只匹配主题字符串的最末尾（不允许末尾换行符），这通常正是校验 content-type / MIME / slug 时所需要的行为。

---

## 目录结构

遵循此模式，您的项目会逐步形成如下结构：

```
src/
  MyApp/
    Product/
      Product.php                   ← 领域实体
      ProductRepositoryInterface.php ← 可以做什么
      GetProductByIdUseCase.php     ← 业务逻辑
      PdoProductRepository.php      ← SQL 实现
public/
  index.php                       ← 装配 + 路由
```

每个资源有自己的目录。保持处理器精简，用例专注于单一操作。

---

## JSON 响应：该用哪个工厂方法？

`JsonResponseFactory` 提供三个方法。请选择与载荷形状匹配的那个——它们的存在是为了表达意图，而不仅仅是语法上的变化。

| 方法 | 用途 | 返回 | 说明 |
|---|---|---|---|
| `create(array $data, int $status = 200)` | 单个对象 / 标量载荷 | `{...}`（JSON 对象） | 默认选择。如果 `$data` 是列表则抛出异常。 |
| `createList(array $items, int $status = 200)` | 顶层数组载荷 | `[...]`（JSON 数组） | 用于返回纯列表（无外层包装）的 `GET /things` 端点。 |
| `createEmpty(int $status = 204)` | 无响应体 | ``（空响应体，无 `Content-Type`） | 用于 DELETE/PUT/PATCH 成功后的 `204 No Content`。不要调用 `create(null, 204)`——无响应体的响应根本不应经过 `create()`。 |

```php
return $json->create(['id' => 1, 'name' => 'Widget']);     // 200, {"id":1,"name":"Widget"}
return $json->createList([['id' => 1], ['id' => 2]]);       // 200, [{"id":1},{"id":2}]
return $json->createEmpty(204);                             // 204，无响应体
return $json->createEmpty(201)->withHeader('Location', '/things/42'); // 201 Created
```

---

## 从处理器抛出验证错误

当处理器需要拒绝请求（字段值超出范围或违反业务规则）时，抛出 `ValidationException`。
`ErrorHandlerMiddleware` 会自动将其映射为 `422 validation-failed` Problem Details 响应。

```php
use Nene2\Validation\ValidationError;
use Nene2\Validation\ValidationException;

// 在处理器方法内部，读取请求体之后：
if ($price <= 0) {
    throw new ValidationException([
        new ValidationError(
            field:   'price',
            message: 'Price must be greater than zero.',
            code:    'out_of_range',
        ),
    ]);
}
```

`ValidationError` 需要三个非空字符串：

| 参数 | 用途 |
|---|---|
| `field` | 校验失败的请求字段（与请求体或路径中的键一致） |
| `message` | 供人阅读的失败描述 |
| `code` | 机器可读的错误代码（使用 snake_case，如 `required`、`out_of_range`、`too_long`） |

一次抛出可以报告多个错误：

```php
throw new ValidationException([
    new ValidationError('name',  'Name must not be empty.',           'required'),
    new ValidationError('price', 'Price must be greater than zero.',  'out_of_range'),
]);
```

得到的响应体：

```json
{
    "type":   "https://nene2.dev/problems/validation-failed",
    "title":  "Validation Failed",
    "status": 422,
    "errors": [
        { "field": "name",  "message": "Name must not be empty.",          "code": "required" },
        { "field": "price", "message": "Price must be greater than zero.", "code": "out_of_range" }
    ]
}
```

---

## MySQL 外键列：使用 `'signed' => false`

在 MySQL 上使用 Phinx 时，主键列默认创建为 `INT UNSIGNED AUTO_INCREMENT`。引用它们的外键列也必须是无符号的——否则 MySQL 会拒绝该迁移：

```
Referencing column 'user_id' and referenced column 'id' in foreign key constraint are incompatible
```

SQLite 不强制执行这种类型约束，因此同一个迁移在 SQLite 中运行正常，只有切换到 MySQL 时才会失败。为避免这种不匹配，请始终为充当外键的整数列添加 `'signed' => false`：

```php
$this->table('registrations')
    ->addColumn('user_id',  'integer', ['null' => false, 'signed' => false])
    ->addColumn('event_id', 'integer', ['null' => false, 'signed' => false])
    ->addForeignKey('user_id',  'users',  'id', ['delete' => 'CASCADE'])
    ->addForeignKey('event_id', 'events', 'id', ['delete' => 'CASCADE'])
    ->create();
```

### 如果迁移中途失败

Phinx 的 `change()` 方法并不总能回滚在后续步骤失败之前已经成功的 `CREATE TABLE`。该表会存在于 MySQL 中，但不会出现在 `phinxlog` 里，因此下一次 `migrations:migrate` 会以 "Table already exists." 失败。

手动清理：

```bash
# 连接到容器内的 MySQL
docker compose exec db mysql -u <user> -p<password> <dbname>
DROP TABLE IF EXISTS registrations;
exit

# 重新运行迁移
docker compose run --rm app composer migrations:migrate
```

或者，将迁移拆分为 `up()` 和 `down()` 方法来代替 `change()`，使回退路径明确且可预测。

---

## 初始化 SQLite 数据库

使用 SQLite（`DB_ADAPTER=sqlite`）时没有数据库服务器，`.db` 文件会按需创建。您需要自行在第一个请求之前应用 Schema。
以下是两种常见模式：

### 模式 A — `composer db:init` 脚本（推荐）

创建 `database/schema.sql`：

```sql
CREATE TABLE IF NOT EXISTS products (
    id    INTEGER PRIMARY KEY AUTOINCREMENT,
    name  TEXT    NOT NULL,
    price INTEGER NOT NULL
);
```

在 `composer.json` 中添加脚本：

```json
{
    "scripts": {
        "db:init": "php -r \"$pdo = new PDO('sqlite:' . getenv('DB_NAME')); $pdo->exec(file_get_contents('database/schema.sql')); echo 'Schema applied.' . PHP_EOL;\""
    }
}
```

启动服务器前运行一次：

```bash
DB_NAME=./myapp.db composer db:init
```

### 模式 B — 在前端控制器中自动初始化

对于小项目，在 `public/index.php` 中，创建应用之前先检查数据库文件是否存在：

```php
// 首次启动时自动应用 SQLite Schema。
$dbFile = getenv('DB_NAME') ?: ':memory:';
if ($dbFile !== ':memory:' && !file_exists($dbFile)) {
    $pdo = new PDO('sqlite:' . $dbFile);
    $pdo->exec((string) file_get_contents(dirname(__DIR__) . '/database/schema.sql'));
}
```

> **权衡**：模式 A 显式地初始化数据库结构，便于在 CI 中重复执行。
> 模式 B 开发时方便，但将启动逻辑耦合到了前端控制器。

---

## 多对多关系（M:N）

NENE2 没有专门的 M:N 抽象——使用连接表，并在拥有该关系的仓储中添加 `attach` / `detach` 方法。

### 数据库结构

```sql
-- SQLite
CREATE TABLE IF NOT EXISTS post_tags (
    post_id INTEGER NOT NULL REFERENCES posts(id)  ON DELETE CASCADE,
    tag_id  INTEGER NOT NULL REFERENCES tags(id)   ON DELETE CASCADE,
    PRIMARY KEY (post_id, tag_id)
);
```

要在 SQLite 中启用级联删除，请在打开连接后运行 `PRAGMA foreign_keys = ON`：

```php
$pdo = new PDO('sqlite::memory:');
$pdo->exec('PRAGMA foreign_keys = ON');
```

### 仓储方法

在 `PostRepositoryInterface` 中添加 `attachTag` 和 `detachTag`：

```php
interface PostRepositoryInterface
{
    public function findById(int $id): ?Post;
    public function attachTag(int $postId, int $tagId): void;
    public function detachTag(int $postId, int $tagId): void;
    /** @return list<Tag> */
    public function findTags(int $postId): array;
}
```

实现时，用 `INSERT OR IGNORE` 实现幂等的关联，用普通的 `DELETE` 实现解除关联：

```php
public function attachTag(int $postId, int $tagId): void
{
    $this->pdo
        ->prepare('INSERT OR IGNORE INTO post_tags (post_id, tag_id) VALUES (?, ?)')
        ->execute([$postId, $tagId]);
}

public function detachTag(int $postId, int $tagId): void
{
    $this->pdo
        ->prepare('DELETE FROM post_tags WHERE post_id = ? AND tag_id = ?')
        ->execute([$postId, $tagId]);
}

/** @return list<Tag> */
public function findTags(int $postId): array
{
    $stmt = $this->pdo->prepare(
        'SELECT t.id, t.name FROM tags t
         JOIN post_tags pt ON pt.tag_id = t.id
         WHERE pt.post_id = ?',
    );
    $stmt->execute([$postId]);

    return array_map(
        static fn (array $row) => new Tag((int) $row['id'], (string) $row['name']),
        $stmt->fetchAll(PDO::FETCH_ASSOC),
    );
}
```

### 路由处理器

```php
// POST /me/posts/{id}/tags/{tagId}
$router->post('/me/posts/{id}/tags/{tagId}', function (ServerRequestInterface $req) use ($json, $posts) {
    $params  = $req->getAttribute(Router::PARAMETERS_ATTRIBUTE, []);
    $postId  = (int) ($params['id']    ?? 0);
    $tagId   = (int) ($params['tagId'] ?? 0);
    $posts->attachTag($postId, $tagId);

    return $json->create(['message' => 'Tag attached.']);
});
```

### MySQL 注意事项

MySQL 不支持 `INSERT OR IGNORE`。请改用 `INSERT IGNORE`：

```php
'INSERT IGNORE INTO post_tags (post_id, tag_id) VALUES (?, ?)'
```

或者使用 `INSERT ... ON DUPLICATE KEY UPDATE`，可获得同样的幂等效果。

---

## 处理 UNIQUE 约束违规

自 **v1.5.23** 起，`PdoDatabaseQueryExecutor` 会自动检测约束违规（UNIQUE、FK、NOT NULL、CHECK），并抛出 `DatabaseConstraintException`，而不是通用的 `DatabaseConnectionException`。请按类型捕获——无需检查消息字符串：

```php
use Nene2\Database\DatabaseConstraintException;
use Nene2\Database\DatabaseConnectionException;

public function vote(int $pollId, string $voterKey): void
{
    try {
        $this->executor->execute(
            'INSERT INTO votes (poll_id, voter_key, created_at) VALUES (?, ?, ?)',
            [$pollId, $voterKey, date('Y-m-d H:i:s')],
        );
    } catch (DatabaseConstraintException) {
        // 违反了 UNIQUE、FK、NOT NULL 或 CHECK 约束。
        throw new DuplicateVoteException();
    }
    // DatabaseConnectionException（非约束错误）原样向上传播。
}
```

`DatabaseConstraintException extends DatabaseConnectionException`，因此现有的 `catch (DatabaseConnectionException)` 代码块不受影响。

### Upsert 模式

要执行“插入或更新”（upsert），请捕获 `DatabaseConstraintException` 并改为更新：

```php
try {
    $id = $this->executor->insert('INSERT INTO ratings (...) VALUES (?)', [...]);
} catch (DatabaseConstraintException) {
    $this->executor->execute('UPDATE ratings SET score = ? WHERE item_id = ? AND rater_id = ?', [...]);
}
```

---

## SQLite 外键强制执行

SQLite 默认**不会**强制执行 `FOREIGN KEY` 约束。每个连接都必须通过 PRAGMA 显式启用：

```sql
PRAGMA foreign_keys = ON;
```

`PdoConnectionFactory` 不会自动设置此 PRAGMA。如果应用程序在 Schema 中声明了 FK 约束，并希望在数据库层面强制执行，就必须在连接后运行该 PRAGMA。

### 在测试中启用

打开 PDO 连接，并在插入测试数据之前运行该 PRAGMA：

```php
$pdo = new \PDO('sqlite:' . $dbFile);
$pdo->exec('PRAGMA foreign_keys = ON');
$pdo->exec(file_get_contents('database/schema.sql'));
```

### 在生产环境中启用（前端控制器 / 服务提供者）

调用 `PdoConnectionFactory::create()` 之后，在返回的连接上运行该 PRAGMA。一种做法是使用自定义的 `ServiceProvider`：

```php
use Nene2\Database\DatabaseConnectionFactoryInterface;
use Nene2\DependencyInjection\ContainerBuilder;

$builder->addProvider(new class implements \Nene2\DependencyInjection\ServiceProviderInterface {
    public function register(ContainerBuilder $b): void
    {
        // 包装现有工厂，在每次新建连接后运行 PRAGMA。
        // 仅在使用带 FK 约束的 SQLite 时才需要。
    }
});
```

或者，对于简单的项目，在引导完成后显式运行该 PRAGMA：

```php
$connection = $container->get(DatabaseConnectionFactoryInterface::class)->create();
$connection->getPdo()->exec('PRAGMA foreign_keys = ON');
```

> **注意**：如果您仅在开发中使用 SQLite，且 FK 强制执行并不关键
> （例如应用程序在仓储层校验 FK），则可以省略此 PRAGMA。
> Schema SQL 中的 FK 声明仍可作为预期关系的文档。

---

## 插入一行并获取生成的 ID

使用 `insert()` 可以在一次调用中执行 INSERT 并返回自动生成的主键：

```php
$id = $this->executor->insert(
    'INSERT INTO products (name, price, created_at) VALUES (?, ?, ?)',
    [$name, $price, $now],
);
$product = $this->findById($id);
```

`insert()` 等价于先后分别调用 `execute()` 和 `lastInsertId()`：

```php
$this->executor->execute(
    'INSERT INTO products (name, price, created_at) VALUES (?, ?, ?)',
    [$name, $price, $now],
);
$id = $this->executor->lastInsertId();
```

> **PostgreSQL**：在 PostgreSQL 上，如果没有序列名，`lastInsertId()` 会返回 `0`。
> 请在 INSERT 末尾追加 `RETURNING id`，并改为调用 `fetchOne()`。
> 完整模式请参见 [`use-postgresql.md`](use-postgresql.md)。

---

## 使用 SQLite FTS5 进行全文搜索

SQLite 3.9+（随 PHP 捆绑）支持 FTS5 扩展，可实现高效的全文搜索。推荐的模式使用**内容表**（content table）——FTS 索引映射一张普通表，并由触发器保持两者同步。

### 数据库结构

```sql
CREATE TABLE IF NOT EXISTS articles (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    title   TEXT NOT NULL,
    body    TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS articles_fts USING fts5(
    title,
    body,
    content='articles',
    content_rowid='id'
);

-- 保持 FTS 索引与基表同步
CREATE TRIGGER IF NOT EXISTS articles_ai AFTER INSERT ON articles BEGIN
    INSERT INTO articles_fts(rowid, title, body) VALUES (new.id, new.title, new.body);
END;

CREATE TRIGGER IF NOT EXISTS articles_ad AFTER DELETE ON articles BEGIN
    INSERT INTO articles_fts(articles_fts, rowid, title, body) VALUES ('delete', old.id, old.title, old.body);
END;

CREATE TRIGGER IF NOT EXISTS articles_au AFTER UPDATE ON articles BEGIN
    INSERT INTO articles_fts(articles_fts, rowid, title, body) VALUES ('delete', old.id, old.title, old.body);
    INSERT INTO articles_fts(rowid, title, body) VALUES (new.id, new.title, new.body);
END;
```

### 查询

通过 `rowid` 连接 FTS 表，并使用 `MATCH` 作为搜索谓词：

```php
$sql = 'SELECT a.*
          FROM articles a
          JOIN articles_fts fts ON a.id = fts.rowid
         WHERE fts.articles_fts MATCH ?
         ORDER BY a.id DESC
         LIMIT ? OFFSET ?';

$rows = $this->executor->fetchAll($sql, [$query . '*', $limit, $offset]);
```

在查询字符串后追加 `'*'` 即可进行**前缀匹配**（`php*` 可匹配 "PHP"、"phpstan" 等）。省略它则为完整单词匹配。

> **与其他过滤条件组合**：将 FTS 搜索与普通 WHERE 子句
> （如 `AND source = ?`）混用时，请在同一个 WHERE 子句中把附加条件放在 `MATCH` 谓词之后。
> FTS 过滤条件确定 rowid 集合，再由普通过滤条件缩小范围；条件的先后顺序不影响结果。

---

## 带 HAVING 和 PDO 参数的聚合查询（SQLite）

在 SQLite 中使用 `HAVING` 和绑定的 `?` 参数过滤聚合结果时，PDO 会将该值绑定为**字符串**。SQLite 随后将整数与文本值进行比较，而任何整数都排在任何文本之前，因此会得出错误的结果：

```php
// 错误 — PDO 将阈值绑定为字符串 "5"
// 10 <= "5" 为 TRUE，因为 SQLite 将任何整数都排在任何文本之前
$rows = $executor->fetchAll(
    "SELECT ..., SUM(qty) AS total
     FROM orders
     GROUP BY customer_id
     HAVING total <= ?",
    [5],
);
// 返回了 total=10 的客户 — 错误！
```

**修复**：将参数包裹在 `CAST(? AS INTEGER)` 中，强制进行数值比较：

```php
// 正确 — 强制进行数值比较
$rows = $executor->fetchAll(
    "SELECT ..., SUM(qty) AS total
     FROM orders
     GROUP BY customer_id
     HAVING total <= CAST(? AS INTEGER)",
    [5],
);
```

### 哪些地方需要 CAST

在 SQLite 上的经验法则：**凡是整数占位符要与不具有整数亲和性的值进行比较，就将其包裹起来**。包括：

| 比较场景 | 需要 CAST？ | 原因 |
|---|---|---|
| `WHERE id = ?`，与 `INTEGER` 列比较 | 否 | 列亲和性优先 |
| `HAVING SUM(qty) <= ?`，与聚合别名比较 | **是** | 别名没有亲和性 |
| `HAVING COUNT(DISTINCT tag) = ?`，用于 AND 模式过滤 | **是** | 同样的原因——绑定的整数与聚合值比较 |
| `WHERE sub.max_score > ?`，用于子查询结果 | **是** | 子查询的列会失去亲和性 |
| `WHERE CASE WHEN ... THEN ? END` | **是** | CASE 分支会失去亲和性 |

> **MySQL / PostgreSQL**：此问题不会出现在 MySQL 或 PostgreSQL 上，它们在比较整数列时
> 始终应用数值亲和性。`CAST` 在 PostgreSQL 上是无害的，但 MySQL 不接受 `INTEGER` 作为转换类型；
> 在 MySQL 上请使用 `CAST(? AS SIGNED)`。

---

## 将多次写入包裹在事务中

当单个操作必须写入多张表时，请将其包裹在事务中，使**所有**写入要么全部成功，要么**全部**不生效。

常见示例：原子地创建订单**并**扣减库存。

```php
use Nene2\Database\DatabaseQueryExecutorInterface;
use Nene2\Database\DatabaseTransactionManagerInterface;

final readonly class CreateOrderUseCase
{
    public function __construct(
        private DatabaseTransactionManagerInterface $txManager,
    ) {}

    public function execute(int $productId, int $quantity): Order
    {
        return $this->txManager->transactional(
            function (DatabaseQueryExecutorInterface $db) use ($productId, $quantity): Order {
                // 使用事务执行器构建仓储，而不是使用 $this。
                $products = new PdoProductRepository($db);
                $orders   = new PdoOrderRepository($db);

                // 1. 原子地检查并扣减库存。
                $affected = $products->decrementStock($productId, $quantity);
                if ($affected === 0) {
                    throw new OutOfStockException("Product {$productId} is out of stock.");
                }

                // 2. 创建订单记录。
                return $orders->create($productId, $quantity);

                // 如果此代码块中任何位置抛出异常，两次写入都会回滚。
            },
        );
    }
}
```

> **`$db` 陷阱（请读一遍）。** 事务管理器会打开自己的连接，并将一个全新的
> `DatabaseQueryExecutorInterface` 传给您的回调。
> **请使用这个 `$db` 参数**，而不是 `$this->db`，也不是预先注入的
> `$this->products`。基于 `$this->db` 构建的仓储运行在另一个连接上，会导致：
>
> - 对事务尚未提交的行返回 `null`（静默的 bug——`findById` 在回调执行过程中返回 `null`）
> - 在事务之外写入行，因此回滚无法撤销它们
>
> 上面的写法（在回调内部用 `$db` 构造仓储）是惯用的解决方法。
> 如果想注入仓储工厂，而不是内联构造仓储，请参见 `use-transactions.md` 中的变体写法。

仓储的 `decrementStock` 使用原子的 `UPDATE ... WHERE stock >= ?` 来避免竞态条件：

```php
public function decrementStock(int $productId, int $quantity): int
{
    return $this->db->execute(
        'UPDATE products SET stock = stock - ? WHERE id = ? AND stock >= ?',
        [$quantity, $productId, $quantity],
    ); // 返回受影响的行数；0 = 库存不足
}
```

> **SQLite 上没有 `SELECT ... FOR UPDATE`。** SQLite 不支持行级悲观锁。
> `SELECT ... FOR UPDATE` 在 MySQL/PostgreSQL 上可以解析，但在 SQLite 上会引发语法错误。
> 上面的原子 `UPDATE ... WHERE` 模式是跨数据库的替代方案：只有库存充足的行才会被更新，
> 受影响的行数会告诉您是否在竞争中胜出。
> “从 N 个中认领一个”、“预留一个时段”或“消费一个令牌”等用例也可以采用同样的写法。

### 注入 `DatabaseTransactionManagerInterface`

在您的服务提供者中注册用例：

```php
$container->bind(
    CreateOrderUseCase::class,
    fn ($c) => new CreateOrderUseCase(
        txManager: $c->get(DatabaseTransactionManagerInterface::class),
    ),
);
```

`DatabaseTransactionManagerInterface` 已由 NENE2 核心的 `DatabaseServiceProvider` 注册——您只需将其声明为构造函数依赖即可。

该用例**不会**从容器接收仓储。仓储是在回调内部由 `$db` 参数构建的（见上面的代码片段）。如果在同一个类中还需要在事务范围之外进行只读的仓储访问，请注入 `RepositoryFactoryInterface`，或基于默认执行器预先构建仓储；只需让事务路径与非事务路径使用各自独立的连接。

### 何时使用事务

| 情形 | 使用事务？ |
|-----------|-----------------|
| 单个 INSERT 或 UPDATE | 否——单条 SQL 语句默认就是原子的 |
| INSERT + INSERT（两张表） | **是**——必须同时成功或同时失败 |
| INSERT + UPDATE（如订单 + 库存） | **是** |
| 只读 SELECT 查询 | 否 |
| UPDATE 之前先用 SELECT 校验 | **是**——防止检查与更新之间出现竞态 |

更深入的指南（包括回滚测试）请参见 [`use-transactions.md`](use-transactions.md)。

---

## 下一步

- 为您的端点添加 OpenAPI 文档：参见 `docs/development/endpoint-scaffold.md`
- 添加数据库迁移：参见 `docs/development/test-database-strategy.md`
- 参考 NENE2 内置的 Note 示例：`src/Example/Note/`
- PATCH 端点模式：参见 [`implement-patch-endpoint.md`](implement-patch-endpoint.md)
- 深入了解事务：参见 [`use-transactions.md`](use-transactions.md)
- 动态列表过滤：参见 [`dynamic-filter-query.md`](dynamic-filter-query.md)
