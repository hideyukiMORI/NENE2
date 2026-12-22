# ハウツー: ネスト JSON バリデーション

> **FT リファレンス**: FT322 (`NENE2-FT/nestedlog`) — ネストされたアイテムのバリデーションを行う注文 API: `items.N.field` 形式のエラーパス、1 回のレスポンスでの複数エラー、エラーコード、合計計算、19 テスト / 43 アサーション PASS。

このガイドでは、ネストされた JSON 配列（注文の明細行など）をバリデーションし、どのネストされたフィールドが失敗したかを正確に示す構造化されたエラーパスを返す方法を示します。

## スキーマ

```sql
CREATE TABLE orders (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    customer   TEXT    NOT NULL,
    total      REAL    NOT NULL DEFAULT 0.0,
    created_at TEXT    NOT NULL
);

CREATE TABLE order_items (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id   INTEGER NOT NULL REFERENCES orders(id),
    product_id INTEGER NOT NULL,
    quantity   INTEGER NOT NULL,
    unit_price REAL    NOT NULL
);
```

## エンドポイント

| メソッド | パス | 説明 |
|--------|------|-------------|
| `POST` | `/orders` | アイテムを含む注文を作成する |
| `GET`  | `/orders` | 注文を一覧表示する |
| `GET`  | `/orders/{id}` | 注文とアイテムを取得する |

## 注文の作成

```php
POST /orders
{
  "customer": "Alice",
  "items": [
    {"product_id": 1, "quantity": 2, "unit_price": 9.99},
    {"product_id": 2, "quantity": 1, "unit_price": 4.50}
  ]
}
→ 201
{
  "id": 1,
  "customer": "Alice",
  "items": [...],
  "total": 24.48      // 2×9.99 + 1×4.50
}
```

## ネストされたエラーパス — `items.N.field`

アイテムの各エラーは、フィールドパスに配列のインデックスを含みます:

```php
POST /orders
{
  "customer": "Alice",
  "items": [
    {"product_id": "not-an-int", "quantity": 2, "unit_price": 9.99},
    {"product_id": 1, "quantity": 1, "unit_price": -5.0}
  ]
}
→ 422
{
  "errors": [
    {"field": "items.0.product_id", "message": "...", "code": "invalid-type"},
    {"field": "items.1.unit_price",  "message": "...", "code": "min-value"}
  ]
}
```

## 1 回のレスポンスですべてのエラーを返す

トップレベルとネスト内のバリデーションエラーは、すべて収集してまとめて返します。一括送信に対して、エラーを 1 件ずつ返してはいけません:

```php
POST /orders
{
  "customer": "",      // エラー: required
  "items": [
    {"product_id": 0, "quantity": -1, "unit_price": 1.0}  // エラー 2 件
  ]
}
→ 422
{
  "errors": [
    {"field": "customer",          "code": "required"},
    {"field": "items.0.product_id","code": "min-value"},
    {"field": "items.0.quantity",  "code": "min-value"}
  ]
}
```

## バリデーションルール一覧

| フィールド | ルール |
|------------|--------|
| `customer` | 必須、空白のみは不可、最大 200 バイト（`strlen()`） |
| `items` | 必須、空でない配列 |
| `items[].product_id` | 整数、1 以上 |
| `items[].quantity` | 整数、1 以上 |
| `items[].unit_price` | 数値（int または float）、0 より大きい |

## 実装パターン

```php
final class OrderValidator
{
    /** @return list<ValidationError> */
    public function validate(array $data): array
    {
        $errors = [];

        // トップレベルのバリデーション
        $customer = trim($data['customer'] ?? '');
        if ($customer === '') {
            $errors[] = new ValidationError('customer', 'required', 'required');
        } elseif (strlen($customer) > 200) {
            $errors[] = new ValidationError('customer', 'max 200 chars', 'max-length');
        }

        $items = $data['items'] ?? null;
        if (!is_array($items) || $items === []) {
            $errors[] = new ValidationError('items', 'required non-empty array', 'required');
            return $errors;  // これ以上 items を検証できない
        }

        // インデックス付きでネストされたアイテムを検証
        foreach ($items as $i => $item) {
            $prefix = "items.{$i}";

            $productId = $item['product_id'] ?? null;
            if (!is_int($productId) || $productId < 1) {
                $errors[] = new ValidationError("{$prefix}.product_id", 'must be int >= 1', 'min-value');
            }

            $quantity = $item['quantity'] ?? null;
            if (!is_int($quantity) || $quantity < 1) {
                $errors[] = new ValidationError("{$prefix}.quantity", 'must be int >= 1', 'min-value');
            }

            $price = $item['unit_price'] ?? null;
            if ((!is_int($price) && !is_float($price)) || $price <= 0) {
                $errors[] = new ValidationError("{$prefix}.unit_price", 'must be number > 0', 'min-value');
            }
        }

        return $errors;
    }
}
```

## エラーコード

| コード | 意味 |
|------|---------|
| `required` | フィールドがない、または空白 |
| `max-length` | 最大長を超えている |
| `min-value` | 最小値を下回っている（int/float） |
| `invalid-type` | 型が違う（例: int が必要な箇所に文字列） |

---

## やってはいけないこと

| アンチパターン | リスク |
|---|---|
| 最初のエラーだけを返す | クライアントは送信、エラー受信、修正、再送信を N 回繰り返すことになり、一括入力フォームの UX が非常に悪くなる |
| ネストされたアイテムにフラットなエラーパス `"product_id"` を使う | どのアイテム（インデックス 0、1、...）が失敗したのかをクライアントが特定できない |
| `unit_price: 0` を何も通知せずに受け入れる | 価格ゼロのアイテムが注文の合計を狂わせる |
| トップレベルのバリデーションが通った後にだけアイテムを検証する | フィードバックが遅れる。1 回の処理ですべてのエラーを収集すること |
| 最初のアイテムのエラーでバリデーションを止める | 残りのアイテムにある他のエラーが隠れてしまう |
