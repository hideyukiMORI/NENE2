# ハウツー: 監査ログ付きステートマシン

> **FT リファレンス**: FT237 (`NENE2-FT/statemachinelog`) — 監査ログ付きステートマシン
> **VULN**: FT237 — セキュリティ/脆弱性アセスメント（V-01〜V-10）

すべての遷移を不変の監査ログテーブルに記録するステートマシン API の実装例を示します。現在のステータスは注文に保持し、完全な履歴は別の `order_transitions` テーブルに保持します。`InvalidTransitionException` により、`from` と `to` のコンテキストを含む構造化された 409 レスポンスを返せます。

---

## エンドポイント

| メソッド | パス | 説明 |
|--------|------|------|
| `POST` | `/orders`                  | 注文を作成する（`draft` として開始） |
| `GET`  | `/orders/{id}`             | 現在の注文状態を取得する            |
| `POST` | `/orders/{id}/transitions` | 状態遷移を適用する        |
| `GET`  | `/orders/{id}/transitions` | 完全な遷移履歴を一覧表示する  |

---

## ステートマシン: 許可された遷移

```php
enum OrderStatus: string
{
    case Draft     = 'draft';
    case Submitted = 'submitted';
    case Approved  = 'approved';
    case Rejected  = 'rejected';
    case Cancelled = 'cancelled';

    /** @return list<self> */
    public function allowedTransitions(): array
    {
        return match ($this) {
            self::Draft     => [self::Submitted, self::Cancelled],
            self::Submitted => [self::Approved, self::Rejected, self::Cancelled],
            self::Approved  => [],
            self::Rejected  => [],
            self::Cancelled => [],
        };
    }

    public function canTransitionTo(self $target): bool
    {
        return in_array($target, $this->allowedTransitions(), true);
    }
}
```

終端状態（`approved`、`rejected`、`cancelled`）は空のリストを返します — それ以上遷移できません。

---

## InvalidTransitionException → コンテキスト付き 409

呼び出し元が不正な遷移を要求した場合、例外はそのメッセージに from と to の状態を含めます:

```php
final class InvalidTransitionException extends \RuntimeException
{
    public function __construct(OrderStatus $from, OrderStatus $to)
    {
        parent::__construct(
            sprintf('Transition from "%s" to "%s" is not allowed.', $from->value, $to->value)
        );
    }
}
```

コントローラーは Problem Details の拡張メンバーとして `from` と `to` を含めます:

```php
try {
    $updated = $this->repo->transition($id, $targetEnum, $now);
} catch (InvalidTransitionException $e) {
    return $this->problems->create(
        $request,
        'invalid-transition',
        'Invalid State Transition',
        409,
        $e->getMessage(),
        ['from' => $order->status->value, 'to' => $targetEnum->value],
    );
}
```

レスポンス:
```json
{
  "type": "https://nene2.dev/problems/invalid-transition",
  "title": "Invalid State Transition",
  "status": 409,
  "detail": "Transition from \"approved\" to \"submitted\" is not allowed.",
  "from": "approved",
  "to": "submitted"
}
```

`from` と `to` により、呼び出し元は `detail` 文字列をパースせずに、どの遷移が拒否されたかを正確に理解できます。

---

## 遷移監査ログ: 2 回書き込みパターン

遷移が成功するたびに、注文のステータスを更新し、さらにログレコードを挿入します:

```php
public function transition(int $orderId, OrderStatus $targetStatus, string $now): Order
{
    $order = $this->findById($orderId);

    if (!$order->status->canTransitionTo($targetStatus)) {
        throw new InvalidTransitionException($order->status, $targetStatus);
    }

    // 現在のステータスを更新
    $this->executor->execute(
        'UPDATE orders SET status = ?, updated_at = ? WHERE id = ?',
        [$targetStatus->value, $now, $orderId],
    );

    // 監査ログに追記
    $this->executor->execute(
        'INSERT INTO order_transitions (order_id, from_status, to_status, transitioned_at) VALUES (?, ?, ?, ?)',
        [$orderId, $order->status->value, $targetStatus->value, $now],
    );

    return new Order($order->id, $order->title, $targetStatus, $order->createdAt, $now);
}
```

> **アトミック性の注意**: トランザクションで囲まない場合、UPDATE と INSERT の間で失敗すると、注文は新しい状態になるのに、ログレコードが残りません。真のアトミック性のために両方のステートメントをトランザクションで囲んでください。SQLite の WAL モードは、このトランザクションの代わりにはなりません。

---

## スキーマ: 注文状態 + 遷移履歴

```sql
CREATE TABLE IF NOT EXISTS orders (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    title      TEXT NOT NULL,
    status     TEXT NOT NULL DEFAULT 'draft',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS order_transitions (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id        INTEGER NOT NULL,
    from_status     TEXT    NOT NULL,
    to_status       TEXT    NOT NULL,
    transitioned_at TEXT    NOT NULL,
    FOREIGN KEY (order_id) REFERENCES orders (id)
);
```

`order_transitions` は設計上追記専用です — UPDATE や DELETE エンドポイントは存在しません。監査のために完全な遷移履歴が保持されます。

---

## 遷移履歴レスポンス

```json
{
  "order_id": 1,
  "transitions": [
    {"id": 1, "order_id": 1, "from_status": "draft", "to_status": "submitted", "transitioned_at": "2026-05-27 10:00:00"},
    {"id": 2, "order_id": 1, "from_status": "submitted", "to_status": "approved", "transitioned_at": "2026-05-27 11:00:00"}
  ]
}
```

リストは `id ASC` でソートされるため、履歴は時系列順になります。

---

## 脆弱性アセスメント（FT237）

### V-01 — すべてのエンドポイントに認証なし

**攻撃**: 認証情報なしで注文を作成し、遷移を適用する。

```bash
curl -s -X POST http://localhost:8200/orders/1/transitions \
  -H 'Content-Type: application/json' \
  -d '{"status":"approved"}'
```

**観察結果**: `200 OK` — トークンは不要。誰でも任意の注文を承認またはキャンセルできる。

**判定**: **EXPOSED**（FT237 のデモのための意図的な設計）。認証と認可を追加してください: ロール（submitter と reviewer）によって遷移を制限し、各注文をその所有者に制限してください。

---

### V-02 — 無効なステータス値

**攻撃**: 不明なステータス文字列を送信する。

```json
{"status": "hacked"}
{"status": ""}
```

**観察結果**: `OrderStatus::tryFrom('hacked')` = `null` → 有効なステータスをすべて列挙したエラーを含む `422`。

**判定**: **BLOCKED** — バックド enum の `tryFrom()` が未知の値を拒否する。

---

### V-03 — 不正な遷移（終端状態 → アクティブ）

**攻撃**: `approved` または `cancelled` から別のステータスへの遷移を試みる。

```json
{"status": "submitted"}   // approved から
{"status": "draft"}       // cancelled から
```

**観察結果**: `canTransitionTo()` が `false` を返す → `InvalidTransitionException` → `409 Conflict`、レスポンスボディに `from`/`to` コンテキストあり。

**判定**: **BLOCKED** — ステートマシンがドメインレベルですべての遷移ルールを強制する。

---

### V-04 — 非数値の注文 ID

**攻撃**: `{id}` として文字列または浮動小数点数を渡す。

```
GET /orders/abc
GET /orders/1.5
```

**観察結果**: `(int) 'abc'` = 0、`(int) '1.5'` = 1。`abc` の場合、`findById(0)` は `null` を返す → `404 Not Found`。`1.5` の場合、注文 1 が存在すれば返される — サイレントな切り捨て。

**判定**: **PARTIALLY BLOCKED** — 非数値文字列は 404 になる。浮動小数点数は黙って切り捨てられる。厳密なバリデーションのために `ctype_digit()` ガードを追加してください。

---

### V-05 — 遷移履歴が呼び出し元にスコープされていない

**攻撃**: 別のユーザーの遷移履歴を読み取る。

```
GET /orders/1/transitions
```

**観察結果**: `200 OK` — 所有権や認証チェックなしで完全な履歴が返される。履歴からは、注文がいつ提出、承認、またはキャンセルされたかが分かる（アクターは記録されていないが、タイムスタンプから分かる）。

**判定**: **EXPOSED** — 所有権モデルがない。注文に `created_by` フィールドを追加し、履歴の読み取りを所有者または認可されたレビュアーに制限してください。

---

### V-06 — `status` ボディフィールド経由の SQL インジェクション

**攻撃**: `status` 値に SQL メタ文字を埋め込む。

```json
{"status": "'; DROP TABLE orders; --"}
{"status": "approved' OR '1'='1"}
```

**観察結果**:
1. `OrderStatus::tryFrom("'; DROP TABLE orders; --")` = `null` → SQL 実行前に `422`。
2. チェックがバイパスされても、ステータスはパラメーター化された `?` 値として渡される。

**判定**: **BLOCKED** — 2 層の防御: enum の許可リスト + パラメーター化クエリ。

---

### V-07 — 同じステータスへの遷移（冪等性）

**攻撃**: 現在のステータスへの遷移を送信する。

```json
// 注文はすでに 'submitted'
{"status": "submitted"}
```

**観察結果**: `submitted` の `allowedTransitions()` は `[approved, rejected, cancelled]` — `submitted` はリストにない。`canTransitionTo(submitted)` が `false` を返す → `409 Conflict`。

**判定**: **BLOCKED** — 自己遷移はステートマシンによって暗黙的に拒否される。

---

### V-08 — 同じ注文への同時遷移

**攻撃**: 同じ注文に対して 2 つの同時遷移リクエストを送信する。

```
POST /orders/1/transitions {"status":"approved"}  // 同時リクエスト A
POST /orders/1/transitions {"status":"rejected"}  // 同時リクエスト B
```

**観察結果**: どちらの UPDATE も実行されないうちに、両方のリクエストが注文（ステータス = `submitted`）を取得する。両方とも `canTransitionTo()` = true を確認する。両方が UPDATE する — 2 番目の UPDATE が最初のものを上書きする。リクエストごとに 1 件の遷移ログレコードが挿入されるが、注文は最後に書き込まれたステータスになる。履歴には両方の遷移が表示され、矛盾する（例: `submitted → approved`、次に `submitted → rejected`）。

**判定**: **EXPOSED** — 競合状態を防ぐために `findById` + `canTransitionTo` + `UPDATE` + `INSERT` シーケンスを単一のトランザクションで囲んでください。

---

### V-09 — 空白のみのタイトル

**攻撃**: 空白だけのタイトルで注文を作成する。

```json
{"title": "   "}
```

**観察結果**: `trim($body['title'])` の結果が `""` になる → `title === ''` チェックに該当する → `422 Unprocessable Entity`。

**判定**: **BLOCKED** — 空文字列チェックの前に `trim()` することで空白のみの入力を処理する。

---

### V-10 — 無制限のタイトル長

**攻撃**: 非常に長いタイトルで注文を作成する。

```json
{"title": "A".repeat(100_000)}
```

**観察結果**: 長さ制限が強制されていない — 非常に長いタイトルが制限なく `TEXT` カラムに保存される。

**判定**: **EXPOSED** — 長さガードを追加してください:
```php
if (mb_strlen($title) > 500) {
    $errors[] = ['field' => 'title', 'code' => 'too_long', 'message' => 'title must not exceed 500 characters.'];
}
```

---

## VULN サマリー

| # | 攻撃ベクター | 判定 |
|---|------------|------|
| V-01 | 認証なし | EXPOSED |
| V-02 | 無効なステータス値 | BLOCKED |
| V-03 | 終端状態からの不正な遷移 | BLOCKED |
| V-04 | 非数値の注文 ID | PARTIALLY BLOCKED |
| V-05 | 遷移履歴が呼び出し元にスコープされていない | EXPOSED |
| V-06 | status ボディ経由の SQL インジェクション | BLOCKED |
| V-07 | 自己遷移（同じステータス） | BLOCKED |
| V-08 | 同時遷移の競合状態 | EXPOSED |
| V-09 | 空白のみのタイトル | BLOCKED |
| V-10 | 無制限のタイトル長 | EXPOSED |

**本番前に修正すべき実際の脆弱性**:
1. **V-01 / V-05** — 認証と認可を追加する（所有権スコープ）
2. **V-08** — 遷移をトランザクションで囲む
3. **V-10** — タイトル長制限を追加する
4. **V-04** — ID パラメーターに `ctype_digit()` ガードを追加する

---

## 関連ハウツー

- [`approval-workflow.md`](approval-workflow.md) — 別々のアクションエンドポイントを持つ enum ベースのステートマシン
- [`audit-trail.md`](audit-trail.md) — 追記専用監査ログパターン
- [`transactions.md`](transactions.md) — 複数の書き込みをトランザクションで囲む方法
- [`enforce-resource-ownership.md`](enforce-resource-ownership.md) — IDOR 防止
