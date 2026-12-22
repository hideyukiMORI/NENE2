# ポイント・ロイヤルティシステム

ポイント付与・消費・残高管理・admin 調整を備えたロイヤルティシステムの実装ガイドです。
冪等トランザクション（reference_id）・残高下限保護・admin RBAC を解説します。

## 概要

- ユーザーがポイントを獲得（earn）・消費（spend）できます
- admin のみポイントを直接調整（adjust: add/subtract）できます
- 残高はトランザクションの `balance_after` を積み上げて管理します
- `reference_id` による冪等トランザクション（二重付与・二重消費防止）
- `max_uses` ではなく 1 トランザクションあたりの上限ポイント数（MAX_EARN_PER_TRANSACTION）で、大量の不正付与を防ぎます

## エンドポイント

| メソッド | パス | 説明 | 権限 |
|---|---|---|---|
| `GET` | `/users/{userId}/points` | 残高取得 | 本人 or admin |
| `GET` | `/users/{userId}/points/history` | 履歴取得 | 本人 or admin |
| `POST` | `/users/{userId}/points/earn` | ポイント付与 | 本人 or admin |
| `POST` | `/users/{userId}/points/spend` | ポイント消費 | 本人 or admin |
| `POST` | `/users/{userId}/points/adjust` | ポイント調整 | admin のみ |

## データベース設計

```sql
CREATE TABLE point_transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('earn', 'spend', 'adjust', 'expire')),
    amount INTEGER NOT NULL CHECK (amount > 0),
    balance_after INTEGER NOT NULL CHECK (balance_after >= 0),
    description TEXT NOT NULL,
    reference_id TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id)
);
```

`balance_after >= 0` の CHECK 制約により、残高がマイナスになるのを DB レベルで防ぎます。
`amount > 0` の CHECK 制約が 0 以下のトランザクションを DB レベルで拒否します。

## 残高計算

```php
public function getBalance(int $userId): int
{
    $row = $this->executor->fetchOne(
        'SELECT balance_after FROM point_transactions WHERE user_id = ? ORDER BY id DESC LIMIT 1',
        [$userId]
    );
    return $row !== null ? (int) $row['balance_after'] : 0;
}
```

最新トランザクションの `balance_after` が現在残高です。
別テーブルに残高を保持しないため、トランザクション履歴が信頼できる唯一の情報源（SSOT）となります。

## 冪等トランザクション（reference_id）

```php
if ($referenceId !== null) {
    $existing = $this->repository->findByReferenceId($targetUserId, $referenceId);
    if ($existing !== null) {
        return $this->responseFactory->create($this->formatTransaction($existing), 200);
    }
}
// ... 新規トランザクション処理
```

`reference_id` が既に存在する場合は既存トランザクションを返します（200）。
二重付与・二重消費を防ぎます。

## ポイント消費の残高チェック

```php
$balance = $this->repository->getBalance($targetUserId);
if ($balance < $amount) {
    return $this->responseFactory->create([
        'error' => 'insufficient points',
        'balance' => $balance,
        'required' => $amount,
    ], 422);
}
$balanceAfter = $balance - $amount;  // 必ず >= 0
```

アプリ層の残高チェックと DB の CHECK 制約で二重に防御します。

## admin 調整（adjust）

```php
// adjust_type: 'add' (default) or 'subtract'
if ($adjustType === 'subtract') {
    if ($balance < $amount) { return 422 'insufficient points for adjustment'; }
    $balanceAfter = $balance - $amount;
} else {
    $balanceAfter = $balance + $amount;
}
$this->repository->addTransaction($userId, 'adjust', $amount, $balanceAfter, $description, null, $now);
```

## 上限制御（MAX_EARN_PER_TRANSACTION）

```php
private const int MAX_EARN_PER_TRANSACTION = 10000;

if ($amount > self::MAX_EARN_PER_TRANSACTION) {
    return $this->responseFactory->create([
        'error' => 'amount exceeds maximum per transaction',
        'max' => self::MAX_EARN_PER_TRANSACTION,
    ], 422);
}
```

1 回のトランザクションで大量ポイントを不正付与する攻撃を防ぎます。

## アクセス制御

残高・履歴を参照できるのは本人と admin のみです。admin は全ユーザーを参照・操作できます。

```php
if ($targetUserId !== $actorId && !$this->isAdmin($request)) {
    return $this->responseFactory->create(['error' => 'access denied'], 403);
}
```

earn/spend は自分のポイントのみ操作可能です（他人のポイントを自分で増やすことはできません）。

## レスポンス例

### POST /users/2/points/earn
```json
{
  "id": 1,
  "user_id": 2,
  "type": "earn",
  "amount": 100,
  "balance_after": 100,
  "description": "Purchase reward",
  "reference_id": "order-123",
  "created_at": "2026-05-21T..."
}
```

### GET /users/2/points/history
```json
{
  "user_id": 2,
  "balance": 70,
  "transactions": [
    {"id": 2, "type": "spend", "amount": 30, "balance_after": 70, ...},
    {"id": 1, "type": "earn", "amount": 100, "balance_after": 100, ...}
  ]
}
```
