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

## PSR-4 の名前空間とファイルの配置

以下の例に取りかかる前に、オートロードのマッピングを正しく設定してください。NENE2（および任意の Composer パッケージ）は、PSR-4 によって**名前空間プレフィックス**を**ファイルシステムのディレクトリ**に対応付けます。両者が一致しないと、ファイルが存在していても、PHP は実行時にクラスを「見つからない」と報告します。

```jsonc
// composer.json
{
  "autoload": {
    "psr-4": {
      "MyApp\\": "src/MyApp/"     // 名前空間プレフィックス → ディレクトリ
    }
  }
}
```

上記のマッピングでは、`src/MyApp/` 以下のすべてのファイルが `namespace MyApp;`（または `MyApp\Product;` のようなサブ名前空間）を宣言しなければなりません。`namespace MyApp\MyApp;` では**ありません**。

```
composer.json:  "MyApp\\": "src/MyApp/"

src/MyApp/Product/Product.php          → namespace MyApp\Product;
src/MyApp/Product/PdoProductRepository → namespace MyApp\Product;
src/MyApp/AppFactory.php               → namespace MyApp;
```

避けるべき落とし穴が 2 つあります:

- **`src/` 直下のファイルはオートロードされません。** 上記のマッピングでは、`src/AppFactory.php` はオートローダーから見えません。`namespace MyApp;` を宣言して `src/MyApp/AppFactory.php` に置いてください。Laravel 形式のフラットな構成（`namespace App;` を宣言した `app/MyClass.php`）が機能するのは、Laravel が `"App\\": "app/"` とマッピングしており、ディレクトリとプレフィックスが同じ階層にあるためです。ここで同じ規約を使うには、`"MyApp\\": "src/"`（ディレクトリ 1 階層）とするか、マッピングしたサブディレクトリ内にファイルを置く必要があります。
- **名前空間でプレフィックスを繰り返さないでください。** `src/MyApp/Service.php` に `namespace MyApp\MyApp;` と書くのはよくある間違いです。PSR-4 ローダーは `src/MyApp/MyApp/Service.php` を探し、クラスが見つからないと報告します。

`composer.json` を編集したら、`composer dump-autoload` を実行して、新しいマッピングをローダーに反映してください。

---

## 例: `Product` リソース

`GET /products/{id}` を具体的な例として構築します。

### 1 — ドメインエンティティを定義する

`src/MyApp/Product/Product.php` を作成します:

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

`src/MyApp/Product/ProductRepositoryInterface.php` を作成します:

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

`src/MyApp/Product/GetProductByIdUseCase.php` を作成します:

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

`src/MyApp/Product/PdoProductRepository.php` を作成します:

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

// ... リクエスト処理（チュートリアルと同じ）
```

> **本番向け注記**: 大きなアプリケーションでは、ワイヤリングをサービスプロバイダーに移し、
> 生の PDO 接続文字列の代わりに型付き設定オブジェクトを注入してください。
> 完全なパターンについては `src/DependencyInjection/` と `docs/development/domain-layer.md` を参照してください。

> **パスパラメーター**: `{id}` のようなルートパラメーターは、個別のリクエスト属性ではなく、
> 1 つの配列属性にまとめて格納されます。取り出すときは必ず `Router::PARAMETERS_ATTRIBUTE` を使ってください:
>
> ```php
> use Nene2\Routing\Router;
>
> $params = (array) $request->getAttribute(Router::PARAMETERS_ATTRIBUTE);
> $id     = (int) ($params['id'] ?? 0);
> ```
>
> `$request->getAttribute('id')` を直接呼び出すと `null` が返ります。その後のレコード検索が ID `0` に対して
> 失敗するため、原因の分かりにくい 404 がよく発生します。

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

### 覚えておきたいテスト作成時の落とし穴

**1. 空の JSON ボディは `[]` ではなく `'{}'` です。**

```php
// 誤り — '[]' は JSON 配列としてパースされ、JsonRequestBodyParser は 400 を返す
$request = $request->withBody($stream(json_encode([])));

// 正しい — '{}' は JSON オブジェクト（空のオブジェクトリテラル）としてパースされる
$request = $request->withBody($stream(json_encode(new \stdClass())));
```

JSON の `[]` は配列であってオブジェクトではないため、リクエストボディパーサーに拒否されます。空の `stdClass` を渡すと、`json_encode()` は `{}` を出力します。

**2. キーが数値文字列になり得る場合は `array<int|string, ...>` を使います。**

PHP は数値文字列の配列キーを暗黙的に `int` に変換します（`['1' => 'a']` は `[1 => 'a']` になります）。そのため、キーの 1 つが `'1'` の場合、PHPStan は `@var array<string, int>` という宣言を誤りとして報告します。これは評価の分布のような集計でよく起こります:

```php
/** @var array<int|string, int> $distribution */
$distribution = ['1' => 0, '2' => 0, '3' => 0, '4' => 0, '5' => 0];
```

**3. `withParsedBody()` は `JsonRequestBodyParser` を迂回します。代わりに `withBody()` を使ってください。**

```php
// 誤り — JsonRequestBodyParser は Content-Type を確認し、生のボディをパースする。
// withParsedBody() はどちらも設定しないため、パーサーは Content-Type なしと判断して
// 空のボディを返し、ハンドラーで 400 になる。
$request = $request->withParsedBody(['name' => 'Widget']);

// 正しい — ボディストリームと Content-Type ヘッダーを設定し、パーサーが動くようにする。
$request = $request
    ->withBody($psr17->createStream(json_encode(['name' => 'Widget'])))
    ->withHeader('Content-Type', 'application/json');
```

PSR-7 の `withParsedBody()` は、フォームエンコードされたボディを事前にパースするフレームワーク向けのものです。NENE2 は、ハンドラー内で `JsonRequestBodyParser::parse($request)` により必要に応じて JSON をパースし、その際に生のストリームと `Content-Type` ヘッダーを調べます。事前にパースされたボディは無視されます。

**4. PSR-7 は `Psr\Http\Message`、PSR-15 は `Psr\Http\Server` にあります。**

どちらの名前空間にも似た名前の型が含まれるため、2 つは混同しやすくなっています。PHP はエラーを報告しますが、メッセージは誤った名前空間を指すため、経験の浅いコントリビューターはそこで行き詰まることがあります:

```php
use Psr\Http\Message\ServerRequestInterface;     // PSR-7  ✅
use Psr\Http\Message\ResponseInterface;          // PSR-7  ✅

use Psr\Http\Server\RequestHandlerInterface;     // PSR-15 ✅
use Psr\Http\Server\MiddlewareInterface;         // PSR-15 ✅

use Psr\Http\Message\RequestHandlerInterface;    // ❌ 存在しない
```

クラスのオートロードエラーに `Psr\Http\Message\RequestHandlerInterface` が出てきたら、use 文が誤った名前空間を指しています。

**5. 正規表現がデリミターの直前で終わる場合は、`$` より `\z` を使います。**

PCRE の `$` アンカー（文字列の末尾）は単独では問題ありませんが、`#type/subtype$#` のようなパターンは見た目が紛らわしく、`#…#` の後に修飾子が続いているように見えます。さらに、ダブルクォートで囲んだ PHP 文字列内のリテラルの `$` は変数展開を開始するため（`"$type"` は置換されます）、正規表現の解説から PHP のソースコードにコピー＆ペーストすると、気づかないうちにパターンが変わることがあります。

```php
// 紛らわしい — 動作するが、読み間違えやすく、コピー＆ペーストで壊れやすい
preg_match('#^[a-z]+/[a-z]+$#', $contentType);

// より明確 — \z は対象文字列の最後の位置にのみ一致し、構文の衝突がない
preg_match('#^[a-z]+/[a-z]+\z#', $contentType);

// または — 構造がちょうど "a/b" なら正規表現を使わない
[$type, $subtype] = explode('/', $contentType, 2) + [null, null];
```

`\z` アンカーは対象文字列の最後の位置にのみ一致します（末尾の改行は許容しません）。Content-Type / MIME / スラッグのバリデーションでは、通常これが望ましい動作です。

---

## ディレクトリ構成

このパターンに従うと、プロジェクトは次のような構成になります:

```
src/
  MyApp/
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

## JSON レスポンス: どのファクトリーメソッドを使うか

`JsonResponseFactory` には 3 つのメソッドがあります。ペイロードの形に合うものを選んでください。これらは単なる構文の違いではなく、意図を表すために用意されています。

| メソッド | 用途 | 戻り値 | 備考 |
|---|---|---|---|
| `create(array $data, int $status = 200)` | 単一オブジェクト / スカラーのペイロード | `{...}`（JSON オブジェクト） | デフォルト。`$data` がリストの場合は例外をスローします。 |
| `createList(array $items, int $status = 200)` | トップレベルが配列のペイロード | `[...]`（JSON 配列） | プレーンなリスト（エンベロープなし）を返す `GET /things` エンドポイントに使います。 |
| `createEmpty(int $status = 204)` | ボディなし | `` （空のボディ、`Content-Type` なし） | DELETE/PUT/PATCH 成功後の `204 No Content` に使います。`create(null, 204)` は呼び出さないでください。ボディのないレスポンスに `create()` を使うべきではありません。 |

```php
return $json->create(['id' => 1, 'name' => 'Widget']);     // 200, {"id":1,"name":"Widget"}
return $json->createList([['id' => 1], ['id' => 2]]);       // 200, [{"id":1},{"id":2}]
return $json->createEmpty(204);                             // 204、ボディなし
return $json->createEmpty(201)->withHeader('Location', '/things/42'); // 201 Created
```

---

## ハンドラーからバリデーションエラーをスローする

ハンドラーでフィールド値の範囲チェックやビジネスルール違反を検知した場合は、
`ValidationException` をスローします。`ErrorHandlerMiddleware` が自動的に
`422 validation-failed` Problem Details レスポンスにマッピングします。

```php
use Nene2\Validation\ValidationError;
use Nene2\Validation\ValidationException;

// ハンドラーメソッド内で、リクエストボディを読み取った後:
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
| `code` | 機械可読なエラーコード（snake_case を使用。例: `required`、`out_of_range`、`too_long`） |

1 回のスローで複数のエラーを報告できます:

```php
throw new ValidationException([
    new ValidationError('name',  'Name must not be empty.',           'required'),
    new ValidationError('price', 'Price must be greater than zero.',  'out_of_range'),
]);
```

返されるレスポンスボディ:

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

## MySQL の外部キーカラム: `'signed' => false` を使う

MySQL で Phinx を使う場合、主キーカラムはデフォルトで `INT UNSIGNED AUTO_INCREMENT` として作成されます。それを参照する外部キーカラムも unsigned でなければならず、そうでない場合、MySQL はマイグレーションを拒否します:

```
Referencing column 'user_id' and referenced column 'id' in foreign key constraint are incompatible
```

SQLite はこの型制約を強制しないため、同じマイグレーションが SQLite では問題なく動き、MySQL に切り替えたときに初めて失敗します。不一致を避けるため、外部キーとなる整数カラムには必ず `'signed' => false` を付けてください:

```php
$this->table('registrations')
    ->addColumn('user_id',  'integer', ['null' => false, 'signed' => false])
    ->addColumn('event_id', 'integer', ['null' => false, 'signed' => false])
    ->addForeignKey('user_id',  'users',  'id', ['delete' => 'CASCADE'])
    ->addForeignKey('event_id', 'events', 'id', ['delete' => 'CASCADE'])
    ->create();
```

### マイグレーションが途中で失敗した場合

Phinx の `change()` メソッドは、後続のステップが失敗する前に成功した `CREATE TABLE` を、必ずしもロールバックできません。テーブルは MySQL に存在するのに `phinxlog` には記録されないため、次の `migrations:migrate` は "Table already exists." で失敗します。

手動でのクリーンアップ:

```bash
# コンテナ内の MySQL に接続する
docker compose exec db mysql -u <user> -p<password> <dbname>
DROP TABLE IF EXISTS registrations;
exit

# マイグレーションを再実行する
docker compose run --rm app composer migrations:migrate
```

または、`change()` の代わりに `up()` と `down()` メソッドに分けると、ロールバックの経路が明示的で予測しやすくなります。

---

## SQLite データベースの初期化

SQLite（`DB_ADAPTER=sqlite`）を使用する場合、データベースサーバーはなく、`.db` ファイルは必要に応じて作成されます。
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

小規模なプロジェクトでは、`public/index.php` でアプリケーションを生成する前に、データベースファイルが存在するかを確認します:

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

## 多対多リレーション（M:N）

NENE2 には M:N 専用の抽象化はありません。中間テーブルを使い、リレーションを所有するリポジトリに `attach` / `detach` メソッドを追加してください。

### スキーマ

```sql
-- SQLite
CREATE TABLE IF NOT EXISTS post_tags (
    post_id INTEGER NOT NULL REFERENCES posts(id)  ON DELETE CASCADE,
    tag_id  INTEGER NOT NULL REFERENCES tags(id)   ON DELETE CASCADE,
    PRIMARY KEY (post_id, tag_id)
);
```

SQLite でカスケード削除を有効にするには、接続を開いた後に `PRAGMA foreign_keys = ON` を実行します:

```php
$pdo = new PDO('sqlite::memory:');
$pdo->exec('PRAGMA foreign_keys = ON');
```

### リポジトリのメソッド

`PostRepositoryInterface` に `attachTag` と `detachTag` を追加します:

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

冪等な attach には `INSERT OR IGNORE`、detach には通常の `DELETE` を使って実装します:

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

### ルートハンドラー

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

### MySQL での注意

MySQL は `INSERT OR IGNORE` をサポートしません。代わりに `INSERT IGNORE` を使ってください:

```php
'INSERT IGNORE INTO post_tags (post_id, tag_id) VALUES (?, ?)'
```

または、`INSERT ... ON DUPLICATE KEY UPDATE` でも同じ冪等な効果が得られます。

---

## UNIQUE 制約違反の処理

**v1.5.23** 以降、`PdoDatabaseQueryExecutor` は制約違反（UNIQUE、FK、NOT NULL、CHECK）を自動的に検出し、汎用の `DatabaseConnectionException` の代わりに `DatabaseConstraintException` をスローします。型で捕捉してください。メッセージ文字列を調べる必要はありません:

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
        // UNIQUE、FK、NOT NULL、CHECK のいずれかの制約に違反。
        throw new DuplicateVoteException();
    }
    // DatabaseConnectionException（制約以外のエラー）はそのまま上位に伝播する。
}
```

`DatabaseConstraintException extends DatabaseConnectionException` であるため、既存の `catch (DatabaseConnectionException)` ブロックには影響しません。

### アップサートパターン

挿入または更新（アップサート）を行うには、`DatabaseConstraintException` を捕捉して、代わりに更新します:

```php
try {
    $id = $this->executor->insert('INSERT INTO ratings (...) VALUES (?)', [...]);
} catch (DatabaseConstraintException) {
    $this->executor->execute('UPDATE ratings SET score = ? WHERE item_id = ? AND rater_id = ?', [...]);
}
```

---

## SQLite の外部キー制約の強制

SQLite は、デフォルトでは `FOREIGN KEY` 制約を強制**しません**。接続ごとに PRAGMA で明示的に有効化する必要があります:

```sql
PRAGMA foreign_keys = ON;
```

`PdoConnectionFactory` はこの PRAGMA を自動設定しません。スキーマで FK 制約を宣言し、DB レベルで強制したいアプリケーションは、接続後に PRAGMA を実行しなければなりません。

### テストで有効にする方法

PDO 接続を開き、テストデータを挿入する前に PRAGMA を実行します:

```php
$pdo = new \PDO('sqlite:' . $dbFile);
$pdo->exec('PRAGMA foreign_keys = ON');
$pdo->exec(file_get_contents('database/schema.sql'));
```

### 本番で有効にする方法（フロントコントローラー / サービスプロバイダー）

`PdoConnectionFactory::create()` を呼び出した後、返された接続で PRAGMA を実行します。方法の 1 つは、カスタムの `ServiceProvider` です:

```php
use Nene2\Database\DatabaseConnectionFactoryInterface;
use Nene2\DependencyInjection\ContainerBuilder;

$builder->addProvider(new class implements \Nene2\DependencyInjection\ServiceProviderInterface {
    public function register(ContainerBuilder $b): void
    {
        // 既存のファクトリーをラップし、新しい接続のたびに PRAGMA を実行する。
        // これは FK 制約を使う SQLite でのみ必要。
    }
});
```

または、シンプルなプロジェクトでは、ブートストラップ後に PRAGMA を明示的に実行します:

```php
$connection = $container->get(DatabaseConnectionFactoryInterface::class)->create();
$connection->getPdo()->exec('PRAGMA foreign_keys = ON');
```

> **注記**: SQLite を開発でのみ使い、FK の強制が重要でない場合
> （例: アプリケーションがリポジトリ層で FK を検証している場合）は、この PRAGMA を省略できます。
> スキーマ SQL の FK 宣言は、意図したリレーションを示すドキュメントとして残ります。

---

## 行を挿入して生成された ID を取得する

`insert()` を使うと、INSERT の実行と自動生成された主キーの取得を 1 回の呼び出しで行えます:

```php
$id = $this->executor->insert(
    'INSERT INTO products (name, price, created_at) VALUES (?, ?, ?)',
    [$name, $price, $now],
);
$product = $this->findById($id);
```

`insert()` は、`execute()` と `lastInsertId()` を別々に呼び出すのと同等です:

```php
$this->executor->execute(
    'INSERT INTO products (name, price, created_at) VALUES (?, ?, ?)',
    [$name, $price, $now],
);
$id = $this->executor->lastInsertId();
```

> **PostgreSQL**: PostgreSQL では、シーケンス名を指定しない `lastInsertId()` は `0` を返します。
> INSERT に `RETURNING id` を付け、代わりに `fetchOne()` を呼び出してください。
> 完全なパターンは [`use-postgresql.md`](use-postgresql.md) を参照してください。

---

## SQLite FTS5 による全文検索

SQLite 3.9+（PHP に同梱）は、効率的な全文検索のための FTS5 拡張をサポートします。推奨パターンは**コンテンツテーブル**を使うものです。FTS インデックスが通常のテーブルに対応し、トリガーが両者の同期を保ちます。

### スキーマ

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

-- FTS インデックスを元のテーブルと同期させる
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

### クエリ

FTS テーブルを `rowid` で結合し、検索条件に `MATCH` を使います:

```php
$sql = 'SELECT a.*
          FROM articles a
          JOIN articles_fts fts ON a.id = fts.rowid
         WHERE fts.articles_fts MATCH ?
         ORDER BY a.id DESC
         LIMIT ? OFFSET ?';

$rows = $this->executor->fetchAll($sql, [$query . '*', $limit, $offset]);
```

**前方一致**にするには、クエリ文字列の末尾に `'*'` を付けます（`php*` は "PHP"、"phpstan" などに一致します）。単語の完全一致にする場合は省略してください。

> **他のフィルターとの組み合わせ**: FTS 検索と通常の WHERE 条件（例: `AND source = ?`）を併用する場合は、
> 同じ WHERE 句の `MATCH` 条件の後に追加の条件を書きます。FTS フィルターが rowid の集合を定め、
> それを通常のフィルターが絞り込みます。条件の順序によって結果は変わりません。

---

## HAVING と PDO パラメーターを使う集計クエリ（SQLite）

SQLite で、`HAVING` とバインドした `?` パラメーターを使って集計結果をフィルターすると、PDO は値を**文字列**としてバインドします。すると SQLite は整数とテキスト値を比較することになり、整数は常にどのテキストよりも前に並ぶため、誤った結果になります:

```php
// 誤り — PDO は閾値を文字列 "5" としてバインドする
// SQLite はすべての整数をどのテキストよりも前に並べるため、10 <= "5" が TRUE になる
$rows = $executor->fetchAll(
    "SELECT ..., SUM(qty) AS total
     FROM orders
     GROUP BY customer_id
     HAVING total <= ?",
    [5],
);
// total=10 の顧客が返される — 誤り!
```

**修正**: パラメーターを `CAST(? AS INTEGER)` で囲み、数値比較を強制します:

```php
// 正しい — 数値比較を強制
$rows = $executor->fetchAll(
    "SELECT ..., SUM(qty) AS total
     FROM orders
     GROUP BY customer_id
     HAVING total <= CAST(? AS INTEGER)",
    [5],
);
```

### CAST が必要な箇所

SQLite での目安: **整数アフィニティを持たない値と比較される整数プレースホルダーは、すべて CAST で囲みます**。次のような場合が該当します:

| 比較の文脈 | CAST が必要か | 理由 |
|---|---|---|
| `INTEGER` カラムに対する `WHERE id = ?` | いいえ | カラムのアフィニティが優先される |
| 集計エイリアスに対する `HAVING SUM(qty) <= ?` | **はい** | エイリアスにはアフィニティがない |
| AND モードのフィルターでの `HAVING COUNT(DISTINCT tag) = ?` | **はい** | 同じ理由 — バインドした int と集計値の比較 |
| サブクエリ結果での `WHERE sub.max_score > ?` | **はい** | サブクエリのカラムはアフィニティを失う |
| `WHERE CASE WHEN ... THEN ? END` | **はい** | CASE の分岐はアフィニティを失う |

> **MySQL / PostgreSQL**: MySQL と PostgreSQL は、整数カラムの比較に常に数値アフィニティを適用するため、
> この問題は起こりません。PostgreSQL では `CAST` は無害ですが、MySQL はキャスト先の型として
> `INTEGER` を受け付けないため、MySQL では `CAST(? AS SIGNED)` を使ってください。

---

## 複数の書き込みをトランザクションで囲む

1 つの操作で複数のテーブルに書き込む必要がある場合は、トランザクションで囲み、書き込みが**すべて**成功するか、**すべて**取り消されるかのどちらかになるようにします。

よくある例は、注文の作成**と**在庫の減算をアトミックに行う場合です。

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
                // リポジトリは $this からではなく、トランザクション用のエグゼキューターから構築する。
                $products = new PdoProductRepository($db);
                $orders   = new PdoOrderRepository($db);

                // 1. 在庫の確認と減算をアトミックに行う。
                $affected = $products->decrementStock($productId, $quantity);
                if ($affected === 0) {
                    throw new OutOfStockException("Product {$productId} is out of stock.");
                }

                // 2. 注文レコードを作成する。
                return $orders->create($productId, $quantity);

                // このブロック内のどこかで例外がスローされると、両方の書き込みがロールバックされる。
            },
        );
    }
}
```

> **`$db` の落とし穴（一度は読んでください）。** トランザクションマネージャーは独自の接続を開き、
> 新しい `DatabaseQueryExecutorInterface` をコールバックに渡します。
> `$this->db` や、事前に注入された `$this->products` ではなく、**その `$db` パラメーターを使ってください**。
> `$this->db` から構築したリポジトリは別の接続で動作し、次の問題を起こします:
>
> - トランザクションがまだコミットしていない行に対して `null` を返す（気づきにくいバグ — コールバックの途中で `findById` が `null` を返す）
> - トランザクションの外で行を書き込むため、ロールバックしても取り消されない
>
> 上記の形（コールバック内で `$db` からリポジトリを構築する）が定石の対処法です。
> リポジトリをその場で構築する代わりに、リポジトリファクトリーを注入する方式については
> `use-transactions.md` を参照してください。

リポジトリの `decrementStock` は、競合状態を避けるためにアトミックな `UPDATE ... WHERE stock >= ?` を使います:

```php
public function decrementStock(int $productId, int $quantity): int
{
    return $this->db->execute(
        'UPDATE products SET stock = stock - ? WHERE id = ? AND stock >= ?',
        [$quantity, $productId, $quantity],
    ); // 影響を受けた行数を返す。0 = 在庫不足
}
```

> **SQLite では `SELECT ... FOR UPDATE` を使えません。** SQLite は行レベルの悲観的ロックをサポートしません。
> `SELECT ... FOR UPDATE` は MySQL/PostgreSQL ではパースされますが、SQLite では構文エラーになります。
> 上記のアトミックな `UPDATE ... WHERE` パターンが、データベースを問わず使える代替手段です。
> 在庫が足りる行だけが更新され、影響を受けた行数で競合に勝ったかどうかが分かります。
> 「N 個のうち 1 つを確保する」「枠を予約する」「トークンを消費する」といったユースケースにも同じ形を適用してください。

### `DatabaseTransactionManagerInterface` の注入

サービスプロバイダーにユースケースを登録します:

```php
$container->bind(
    CreateOrderUseCase::class,
    fn ($c) => new CreateOrderUseCase(
        txManager: $c->get(DatabaseTransactionManagerInterface::class),
    ),
);
```

`DatabaseTransactionManagerInterface` は、NENE2 コアの `DatabaseServiceProvider` によってすでに登録されています。コンストラクターの依存として宣言するだけで済みます。

このユースケースは、コンテナからリポジトリを受け取り**ません**。リポジトリは、コールバック内で `$db` パラメーターから構築します（上記のスニペットを参照）。同じクラスで、トランザクションのスコープ外でも読み取り専用のリポジトリアクセスが必要な場合は、`RepositoryFactoryInterface` を注入するか、デフォルトのエグゼキューターからリポジトリを事前に構築してください。トランザクション内の経路とトランザクション外の経路は、別々の接続に分けておきます。

### トランザクションを使う場面

| 状況 | トランザクションを使うか |
|-----------|-----------------|
| 単一の INSERT または UPDATE | いいえ — 単一の SQL 文はデフォルトでアトミック |
| INSERT + INSERT（2 つのテーブル） | **はい** — 両方が成功するか、両方が失敗しなければならない |
| INSERT + UPDATE（例: 注文 + 在庫） | **はい** |
| 読み取り専用の SELECT クエリ | いいえ |
| 検証のための SELECT を伴う UPDATE | **はい** — チェックと更新の間の競合を防ぐ |

ロールバックのテストを含む詳しいガイドは [`use-transactions.md`](use-transactions.md) を参照してください。

---

## 次のステップ

- エンドポイントの OpenAPI ドキュメントを追加する: `docs/development/endpoint-scaffold.md` を参照
- データベースマイグレーションを追加する: `docs/development/test-database-strategy.md` を参照
- NENE2 の組み込み Note サンプルを参照する: `src/Example/Note/`
- PATCH エンドポイントのパターン: [`implement-patch-endpoint.md`](implement-patch-endpoint.md) を参照
- トランザクションの詳細: [`use-transactions.md`](use-transactions.md) を参照
- 動的なリストフィルタリング: [`dynamic-filter-query.md`](dynamic-filter-query.md) を参照
