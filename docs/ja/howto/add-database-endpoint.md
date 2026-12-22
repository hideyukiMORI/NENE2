# DB 付きエンドポイントを追加する

このガイドでは、NENE2 のドメインレイヤーパターンに従って、データベースを読み書きするエンドポイントを追加する方法を説明します。

**前提条件**: ルートが登録された動作する NENE2 アプリケーションがあること。まだの場合は [カスタムルートを追加する](./add-custom-route.md) から始めてください。

---

## パターン

NENE2 では、HTTP ハンドラーとデータベースの間に 3 層のパターンを採用しています:

```
HTTP Handler
  ↓ 呼び出し
UseCase          ← ビジネスロジック。HTTP も DB も知らない
  ↓ 呼び出し
RepositoryInterface ← データベース操作。インターフェースとして定義
  ↓ 実装
PdoRepository    ← 実際の SQL クエリ
```

FastAPI のサービス層や Node.js のリポジトリパターンと同じ分離です。HTTP ハンドラーは薄く保ち、ユースケースにロジックを置き、リポジトリが永続化を担当します。

---

## 例: `Product` リソース

`GET /products/{id}` を具体的な例として構築します。

### 1 — ドメインエンティティを定義する

`src/Product/Product.php` を作成します:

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

`readonly` は、プロパティがコンストラクターで一度だけ設定され、以後は変更できないことを意味します。JavaScript のフリーズされたオブジェクトや Python の `frozen=True` の dataclass に相当します。

### 2 — リポジトリインターフェースを定義する

`src/Product/ProductRepositoryInterface.php` を作成します:

```php
<?php

declare(strict_types=1);

namespace MyApp\Product;

interface ProductRepositoryInterface
{
    public function findById(int $id): ?Product;
}
```

インターフェースは _何ができるか_ を宣言し、_どう実現するか_ は宣言しません。これにより、テストで実際のデータベースをインメモリのフェイクに差し替えられます。

### 3 — ユースケースを定義する

`src/Product/GetProductByIdUseCase.php` を作成します:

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

ユースケースは HTTP も SQL も知りません。リポジトリを受け取り、それを呼び出すだけです。そのため、データベースなしで簡単にテストできます。

### 4 — PDO でリポジトリを実装する

`src/Product/PdoProductRepository.php` を作成します:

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

すべての SQL はここに集まります。このクラスの外では、どのデータベースやクエリ構文が使われているかを知る必要はありません。

### 5 — フロントコントローラーで接続する

`public/index.php` で各部品を接続してルートを登録します:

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

// DB とユースケースを接続する。
$pdo     = new PDO('mysql:host=127.0.0.1;dbname=myapp', 'user', 'password');
$useCase = new GetProductByIdUseCase(new PdoProductRepository($pdo));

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

// ... リクエスト処理（チュートリアルと同じ）
```

> **本番向け注記**: 大きなアプリケーションでは、ワイヤリングをサービスプロバイダーに移し、
> 生の PDO 接続文字列の代わりに型付き設定オブジェクトを注入してください。
> 完全なパターンについては `src/DependencyInjection/` と `docs/development/domain-layer.md` を参照してください。

---

## データベースなしでユースケースをテストする

`GetProductByIdUseCase` は `PdoProductRepository` ではなく `ProductRepositoryInterface` に依存しているため、シンプルなインメモリフェイクでテストできます:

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

// テストで:
$repo    = new InMemoryProductRepository([1 => new Product(1, 'Widget', 999)]);
$useCase = new GetProductByIdUseCase($repo);
$result  = $useCase->execute(1);

assert($result->name === 'Widget');
```

Jest でサービスをモックしたり、pytest でテストダブルを使ったりするのと同じパターンです。

---

## ディレクトリ構成

このパターンに従うと、プロジェクトは次のような構成になります:

```
src/
  Product/
    Product.php                    ← ドメインエンティティ
    ProductRepositoryInterface.php ← できることの定義
    GetProductByIdUseCase.php      ← ビジネスロジック
    PdoProductRepository.php       ← SQL 実装
public/
  index.php                        ← ワイヤリング + ルート
```

各リソースには専用のディレクトリを作ります。ハンドラーは薄く、ユースケースは 1 つの操作に集中させます。

---

## ハンドラーからバリデーションエラーをスローする

ハンドラーでフィールド値の範囲チェックやビジネスルール違反を検知した場合は、
`ValidationException` をスローします。`ErrorHandlerMiddleware` が自動的に
`422 validation-failed` Problem Details レスポンスにマッピングします。

```php
use Nene2\Validation\ValidationError;
use Nene2\Validation\ValidationException;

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

`ValidationError` には、空でない文字列が 3 つ必要です:

| パラメーター | 用途 |
|---|---|
| `field` | 検証に失敗したリクエストフィールドの名前（リクエストボディまたはパスのキーと一致） |
| `message` | 人が読める失敗の説明 |
| `code`       | 機械可読なエラーコード（snake_case を使用。例: `required`、`out_of_range`、`too_long`） |

---

## SQLite データベースの初期化

`DB_ADAPTER=sqlite` を使用する場合、データベースファイルは自動作成されますが、
スキーマは、最初のリクエストの前に開発者が適用する必要があります。よく使われる 2 つのパターンを示します。

### パターン A — `composer db:init` スクリプト（推奨）

`database/schema.sql` を作成します:

```sql
CREATE TABLE IF NOT EXISTS products (
    id    INTEGER PRIMARY KEY AUTOINCREMENT,
    name  TEXT    NOT NULL,
    price INTEGER NOT NULL
);
```

`composer.json` にスクリプトを追加します:

```json
{
    "scripts": {
        "db:init": "php -r \"$pdo = new PDO('sqlite:' . getenv('DB_NAME')); $pdo->exec(file_get_contents('database/schema.sql')); echo 'Schema applied.' . PHP_EOL;\""
    }
}
```

サーバーの起動前に一度実行します:

```bash
DB_NAME=./myapp.db composer db:init
```

### パターン B — フロントコントローラーで自動初期化

小規模なプロジェクトでは、`public_html/index.php` でアプリケーションを生成する前に、データベースファイルが存在するかを確認します:

```php
// 初回起動時に SQLite スキーマを自動適用する。
$dbFile = getenv('DB_NAME') ?: ':memory:';
if ($dbFile !== ':memory:' && !file_exists($dbFile)) {
    $pdo = new PDO('sqlite:' . $dbFile);
    $pdo->exec((string) file_get_contents(dirname(__DIR__) . '/database/schema.sql'));
}
```

> **トレードオフ**: パターン A は初期化が明示的になり、CI でも再現しやすくなります。
> パターン B は開発時に便利ですが、起動ロジックがフロントコントローラーに混入します。

---

## 次のステップ

- エンドポイントの OpenAPI ドキュメントを追加する: `docs/development/endpoint-scaffold.md` を参照
- データベースマイグレーションを追加する: `docs/development/test-database-strategy.md` を参照
- NENE2 の組み込み Note サンプルを参照する: `src/Example/Note/`
