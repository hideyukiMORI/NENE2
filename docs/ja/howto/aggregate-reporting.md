# ハウツー: 集計レポート API

> **FT リファレンス**: FT245 (`NENE2-FT/agglog`) — 集計レポート API

1 つの注文テーブルをサマリー合計、日次ブレークダウン、ステータス分布、上位アイテムに分割する多次元集計レポート API を示します。いずれも日付範囲での絞り込み（任意）に対応し、`NULL` セーフな集計に `COALESCE` を、サブクエリなしの条件付きカウントに `COUNT(CASE WHEN...)` を使用します。

---

## ルート

| メソッド | パス | 説明 |
|--------|----------------------|------------------------------------------------------|
| `POST` | `/orders` | 注文を記録する |
| `GET` | `/reports/summary` | 注文総数、収益、平均注文額、完了数 |
| `GET` | `/reports/daily` | 日ごとの収益と注文数 |
| `GET` | `/reports/by-status` | ステータスごとにグループ化した注文数と収益 |
| `GET` | `/reports/top-items` | 収益上位のアイテム（件数制限あり、順位順） |

---

## スキーマ

```sql
CREATE TABLE IF NOT EXISTS orders (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id TEXT    NOT NULL,
    item_name   TEXT    NOT NULL,
    amount      INTEGER NOT NULL,
    status      TEXT    NOT NULL DEFAULT 'pending'
                    CHECK(status IN ('pending', 'completed', 'refunded', 'cancelled')),
    created_at  TEXT    NOT NULL
);
```

`status` はセーフティネットとして DB レベルで `CHECK` によって制約されます。`amount` は整数で保存されます（最小通貨単位）。`created_at` は ISO 文字列です。日付の比較には `YYYY-MM-DD` フォーマットの文字列順序を使います。この形式では辞書順が時系列順と一致します。

---

## サマリー集計: `COALESCE` + `COUNT(CASE WHEN ...)`

サマリーエンドポイントは 1 つのクエリでいくつかの集計メトリクスを返します:

```php
$row = $this->db->fetchOne(
    "SELECT COUNT(*) AS total_orders,
            COALESCE(SUM(amount), 0) AS total_revenue,
            COALESCE(AVG(amount), 0) AS avg_order_value,
            COUNT(CASE WHEN status = 'completed' THEN 1 END) AS completed_orders
     FROM orders {$where}",
    $params,
);
```

`COALESCE(SUM(amount), 0)` — テーブルに一致する行がない場合 `NULL` の代わりに `0` を返します。`SUM()` と `AVG()` は対象の行がないと `NULL` を返します。`COALESCE` がこれを安全なゼロに変換します。

`COUNT(CASE WHEN status = 'completed' THEN 1 END)` — サブクエリや二重スキャンなしに `status = 'completed'` の行のみをカウントします。`CASE WHEN` は一致しない行に対して `NULL` を返し、`COUNT` は `NULL` を無視するため、完了した注文のみがカウントされます。

これはフィルタリングされた `COUNT` と同等ですが、単一スキャンで実行されるため、各ステータスの個別クエリよりも効率的です。

---

## 日次ブレークダウン: 日付切り捨てのための `substr()`

```php
$rows = $this->db->fetchAll(
    "SELECT substr(created_at, 1, 10) AS date,
            COUNT(*) AS order_count,
            SUM(amount) AS revenue
     FROM orders {$where}
     GROUP BY date
     ORDER BY date ASC",
    $params,
);
```

`substr(created_at, 1, 10)` は ISO 日時文字列から最初の 10 文字（`YYYY-MM-DD`）を抽出し、同じ暦日のすべての注文をグループ化します。先頭部分の形式が固定された ISO 8601 のタイムスタンプ文字列であれば、SQLite の `strftime('%Y-%m-%d', created_at)` の代わりに使えます。

`GROUP BY date` はエイリアスを使用します — SQLite は `GROUP BY` でのエイリアスをサポートします（式の繰り返しを要求する一部のデータベースとは異なります）。

---

## ステータス分布: `GROUP BY status ORDER BY count DESC`

```php
$rows = $this->db->fetchAll(
    "SELECT status, COUNT(*) AS order_count, SUM(amount) AS revenue
     FROM orders {$where}
     GROUP BY status
     ORDER BY order_count DESC",
    $params,
);
```

`ORDER BY order_count DESC` で件数の最も多いステータスを先頭に配置します。結果セットの行数は、最大でもステータス値の種類の数（このスキーマでは 4）です。

---

## 上位アイテム: `LIMIT` による収益ランキング

```php
$rows = $this->db->fetchAll(
    "SELECT item_name, COUNT(*) AS order_count, SUM(amount) AS revenue
     FROM orders {$where}
     GROUP BY item_name
     ORDER BY revenue DESC
     LIMIT ?",
    $params,
);
```

`ORDER BY revenue DESC LIMIT ?` — パラメータ化された `LIMIT` で総収益の上位 N 件のアイテムを選択します。`limit` クエリパラメーターはサーバー側でクランプされます:

```php
private const int MAX_LIMIT = 100;

$limit = min((int) $q['limit'], self::MAX_LIMIT);
```

`min(..., MAX_LIMIT)` でクライアントが 100 件を超えるアイテムをリクエストできないようにします。注意: クエリ文字列の値は常に文字列なので、ここでは `is_int` の代わりに `is_numeric($q['limit'])` を使用します — `is_int` はクエリ文字列の入力では常に失敗します。

---

## `dateFilter()` による動的 `WHERE` 句

すべての集計クエリは、日付の境界が指定された場合のみ条件を追加する `dateFilter()` ヘルパーを共有します:

```php
private function dateFilter(?string $from, ?string $to): array
{
    $conditions = [];
    $params     = [];
    if ($from !== null) {
        $conditions[] = 'created_at >= ?';
        $params[]     = $from;
    }
    if ($to !== null) {
        $conditions[] = 'created_at <= ?';
        $params[]     = $to;
    }
    $where = $conditions !== [] ? 'WHERE ' . implode(' AND ', $conditions) : '';
    return [$where, $params];
}
```

`from` と `to` の両方が `null` の場合、`$where` は `''` — テーブル全体がスキャンされます。呼び出し元はクエリが実行される前に `{$where}` を SQL 文字列に埋め込みます。実際の値は依然としてパラメータ化（`?`）されており、補間されるのは、プレースホルダーを含む `WHERE` 句のテキストだけです。

---

## 日付バリデーション: `createFromFormat()` ラウンドトリップ

`from` と `to` を `YYYY-MM-DD` 文字列として受け入れるには、日付の形式が正しく、かつ実在する日付であることを検証する必要があります（例: `2026-02-30` は拒否）:

```php
private function isValidDate(string $date): bool
{
    if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date)) {
        return false;
    }
    $d = \DateTimeImmutable::createFromFormat('Y-m-d', $date);
    return $d !== false && $d->format('Y-m-d') === $date;
}
```

2 段階のバリデーション:
1. `preg_match` — 日付オブジェクトを生成するオーバーヘッドなしに、形式に一致しない文字列を素早く拒否。
2. `createFromFormat` + ラウンドトリップ `format()` — `2026-02-30`（正規表現は通過し、PHP が黙って `2026-03-02` に繰り越してしまう）のような実在しない日付を検出。

範囲の方向もバリデーションされます:
```php
if ($from !== null && $to !== null && $from > $to) {
    $errors[] = new ValidationError('from', 'from must be before or equal to to', 'invalid');
}
```

両方の日付が、辞書順と時系列順の一致する `YYYY-MM-DD` フォーマットであるため、ここでは文字列比較が正しく機能します。

---

## 使用する `NENE2` ビルトイン

| ビルトイン | 用途 |
|---|---|
| `ValidationException` / `ValidationError` | `errors` 配列付きの構造化 `422` |
| `JsonResponseFactory::create()` | JSON レスポンスをエンコードする |
| `Router` 定数 | パスパラメーター用の `PARAMETERS_ATTRIBUTE` |

---

## 関連ハウツー

- [`event-analytics-api.md`](event-analytics-api.md) — `json_extract()` と `COUNT(DISTINCT)` グループ化による JSON ブロブ分析
- [`cqrs-pattern.md`](cqrs-pattern.md) — 注文集計の読み取りモデルとしての SQL VIEW
- [`credit-ledger.md`](credit-ledger.md) — `COALESCE(SUM(amount * direction), 0)` による残高計算
- [`admin-report-aggregation.md`](admin-report-aggregation.md) — 管理者スコープの集計パターン
