# ページネーションを追加する

このガイドでは、`Nene2\Http` の `PaginationQueryParser` ヘルパーを使って、コレクションエンドポイントに `?limit=` / `?offset=` ページネーションを追加する方法を説明します。

## 前提条件

- 動作するコレクションハンドラーがある（例: `ListNotesHandler`）。
- ハンドラーが `items`、`limit`、`offset` を含む JSON エンベロープを返す。

## ステップ 1 — `PaginationQueryParser::parse()` を呼ぶ

クエリパラメーターの手動抽出をパーサーに置き換えます。値のバリデーションを行い、範囲外の場合は `ValidationException`（→ 422）をスローします。

```php
use Nene2\Http\PaginationQueryParser;

public function handle(ServerRequestInterface $request): ResponseInterface
{
    $pagination = PaginationQueryParser::parse($request); // デフォルト: limit=20, max=100

    $output = $this->useCase->execute(
        new ListWidgetsInput($pagination->limit, $pagination->offset),
    );

    return $this->response->create([
        'items'  => /* $output->items をマッピング */,
        'limit'  => $output->limit,
        'offset' => $output->offset,
    ]);
}
```

`PaginationQuery` は `limit: int` と `offset: int` の 2 プロパティを持つ readonly DTO です。

## ステップ 2 — 上限をカスタマイズする（オプション）

`$defaultLimit` と `$maxLimit` を渡してデフォルト（20 と 100）を上書きできます。

```php
$pagination = PaginationQueryParser::parse($request, defaultLimit: 10, maxLimit: 50);
```

| パラメーター | デフォルト | 意味 |
|---|---|---|
| `$defaultLimit` | `20` | `?limit=` がない場合に使用される値 |
| `$maxLimit` | `100` | 許可される最大値。超えると 422 を返す |

## ステップ 3 — 422 エラーへの対応

`PaginationQueryParser::parse()` は次の場合に `ValidationException` をスローします。

- `limit < 1` または `limit > $maxLimit`
- `offset < 0`

`ErrorHandlerMiddleware` が `ValidationException` → `422 validation-failed` に自動的にマッピングするため、ハンドラー内で追加のエラーハンドリングは不要です。

**422 レスポンスの例:**

```json
{
  "type": "https://nene2.dev/problems/validation-failed",
  "title": "Validation Failed",
  "status": 422,
  "detail": "The request body contains invalid values.",
  "errors": [
    { "field": "limit", "message": "limit must be between 1 and 100.", "code": "out_of_range" }
  ]
}
```

## 仕組み

`PaginationQueryParser::parse()` は PSR-7 リクエストの `getQueryParams()` を読み取り、値を `int` にキャストしてバリデーションを行い、`PaginationQuery` DTO を返します。数値以外の値は `0` にキャストされます（PHP の `(int)` キャストの動作）。そのため、数値以外の `limit` は `limit < 1` チェックで捕捉されます。

## ステップ 4 — `PaginationResponse` でエンベロープを標準化する

`PaginationResponse` は標準的なリストエンベロープを構築する readonly DTO です。配列を手動で組み立てる代わりにこれを使います:

```php
use Nene2\Http\PaginationResponse;

return $this->response->create(
    (new PaginationResponse(
        items:  array_map(fn ($item) => ['id' => $item->id, 'name' => $item->name], $output->items),
        limit:  $output->limit,
        offset: $output->offset,
    ))->toArray(),
);
```

`toArray()` は `['items' => ..., 'limit' => ..., 'offset' => ...]` を返します。

## ステップ 5 — 総件数を含める（オプション）

リポジトリがカウントクエリをサポートする場合、`PaginationResponse` に `total` を渡します。クライアントはこれを使い、追加のリクエストなしで最終ページを判定できます:

```php
// リポジトリ:
public function countAll(): int
{
    $rows = $this->query->select('SELECT COUNT(*) AS n FROM widgets', []);
    return (int) ($rows[0]['n'] ?? 0);
}

// ハンドラー:
$total = $this->repository->countAll();

return $this->response->create(
    (new PaginationResponse(
        items:  /* ... */,
        limit:  $output->limit,
        offset: $output->offset,
        total:  $total,
    ))->toArray(),
);
```

レスポンスは次のようになります:

```json
{
    "items":  [ /* ... */ ],
    "limit":  20,
    "offset": 0,
    "total":  42
}
```

`total` が `null`（デフォルト）の場合、レスポンスにこのキーは含まれません。

> **トレードオフ**: `COUNT(*)` を使うと、リクエストごとにクエリが 1 件増えます。コレクションが大きく、オーバーヘッドが
> 許容できない場合は `total` を省略し、クライアントに `items.length < limit` で最終ページを検出させてください。

## ステップ 6 — `QueryStringParser` でその他のクエリパラメーターをパースする

`limit`/`offset` 以外のフィルターパラメーターには `QueryStringParser` を使います。

```php
use Nene2\Http\QueryStringParser;

$search = QueryStringParser::string($request, 'search');   // ?string
$page   = QueryStringParser::int($request, 'page');        // ?int
$active = QueryStringParser::bool($request, 'is_active');  // ?bool

// カンマ区切りの複数値: ?tags=php,lang → ['php', 'lang']
$tags = QueryStringParser::commaSeparated($request, 'tags'); // list<string>|null

// PHP 形式の繰り返しキー: ?tags[]=php&tags[]=api → ['php', 'api']
$tags = QueryStringParser::array($request, 'tags'); // list<string>|null
```

`commaSeparated()` はカンマで分割し、空白をトリムし、空の値を除去します。パラメーターが
存在しない場合、またはフィルター後に空リストになった場合は `null` を返します。

`array()` は PHP 形式の繰り返しキー（`?key[]=v1&key[]=v2`）を処理します。PSR-7 実装は
これを `getQueryParams()` で `['key' => ['v1', 'v2']]` としてパースします。キーが存在しない
場合、または値が配列でない場合は `null` を返します。

## 参考

- `src/Example/Note/ListNotesHandler.php` — `PaginationResponse` を使ったリファレンス実装
- `src/Example/Tag/ListTagsHandler.php` — 2 つ目の例
- `Nene2\Http\PaginationQuery` — パース済みパラメーターの readonly DTO
- `Nene2\Http\PaginationQueryParser` — パーサークラス
- `Nene2\Http\PaginationResponse` — リストエンベロープ DTO
- `Nene2\Http\QueryStringParser` — その他のクエリパラメーター用の型付きヘルパー
