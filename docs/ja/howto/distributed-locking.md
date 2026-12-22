# 分散ロッキング

分散ロックは並行プロセスが同時にクリティカルセクションを実行することを防ぎます。DB を使った分散ロックはシンプルさと引き換えにスループットを犠牲にします — Redis は不要で、データを保持するのと同じ DB がロックを保持します。

## コアコンセプト

- **リソース**: ロックされるものの名前（例: `job:42`、`report:monthly-2026-05`）
- **オーナー**: ロックホルダーを識別するトークン — オーナーのみが解放または更新できる
- **有効期限（TTL）**: ロックは自動期限切れになるため、クラッシュしたオーナーが永遠にロックを保持できない
- **古いロックの引き継ぎ**: 期限切れのロックは新しいオーナーが引き継げる

## スキーマ

```sql
CREATE TABLE distributed_locks (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    resource    TEXT    NOT NULL UNIQUE,
    owner       TEXT    NOT NULL,
    expires_at  TEXT    NOT NULL,
    acquired_at TEXT    NOT NULL
);
```

`resource` の `UNIQUE` 制約により、リソースごとに 1 行のみが存在します。並行する INSERT は DB レベルでシリアル化されます。

## 取得ロジック

```php
public function acquire(string $resource, string $owner, string $expiresAt, string $now): ?LockRecord
{
    $existing = $this->findByResource($resource);

    if ($existing === null) {
        // ロックなし — INSERT（競合時は UNIQUE 制約により例外が発生するため、キャッチして null を返す）
        $this->executor->execute(
            'INSERT INTO distributed_locks (resource, owner, expires_at, acquired_at) VALUES (?, ?, ?, ?)',
            [$resource, $owner, $expiresAt, $now],
        );
        return $this->findByResource($resource);
    }

    if ($existing->isExpired($now) || $existing->owner === $owner) {
        // 期限切れ（古い）または同じオーナーが再取得 — UPDATE してクレーム
        $this->executor->execute(
            'UPDATE distributed_locks SET owner = ?, expires_at = ?, acquired_at = ? WHERE resource = ?',
            [$owner, $expiresAt, $now, $resource],
        );
        return $this->findByResource($resource);
    }

    // 別のオーナーに保持されており、まだ有効 — 取得不可
    return null;
}
```

戻り値の規則:
- 成功した場合は `LockRecord` を返す（API レスポンスでは `acquired: true`）
- 別のオーナーにロックされている場合は `null` を返す（`acquired: false`）

## オーナーのみに許可される解放

オーナーのみが解放できます。オーナーが一致しない場合に 404 ではなく 403 を返すことで、ロックは存在するものの、呼び出し元がそれを保持していないことを伝えます:

```php
return match ($result) {
    ReleaseResult::Released  => $this->json->create([], 204),
    ReleaseResult::NotFound  => $this->problems->create($request, 'not-found', 'Lock not found.', 404, ''),
    ReleaseResult::Forbidden => $this->problems->create($request, 'forbidden', 'Owner mismatch.', 403, ''),
};
```

## TTL 更新

長時間実行タスクは期限切れ前にロックを延長する必要があります。現在のオーナーのみが更新できます — 間違ったオーナーによる更新は、権限の拒否ではなく状態の競合を示すため、403 ではなく 409 を返します:

```php
if ($existing->isExpired($now)) {
    return null; // → 409: 期限切れのロックは更新できない（他者が保持している可能性あり）
}
if ($existing->owner !== $owner) {
    return null; // → 409: 間違ったオーナー
}
// expires_at を延長
```

## 古いロック検出

`LockRecord::isExpired()` は現在時刻を `expires_at` と比較します:

```php
public function isExpired(string $now): bool
{
    return $now >= $this->expiresAt;
}
```

つまり `GET /locks/{resource}` は期限切れのロックに 404 を返し（期限切れを存在しないものとして扱う）、`POST /locks/{resource}` により新しいオーナーが期限切れのロックを引き継げます。

## 設計上の決定

**なぜ Redis SETNX を使わないのか?**
Redis は TTL 付きのアトミックな SETNX を単一コマンドで提供し、高スループットのロックでは本番環境の標準です。DB を使ったロックはデプロイがシンプルで（追加サービス不要）、他のトランザクションデータとの整合性が保たれ、低〜中程度の競合シナリオ（バックグラウンドジョブ、レポート生成、バッチ処理）には十分です。

**なぜ再取得時に DELETE+INSERT を使わないのか?**
UPDATE は行 ID を保持し、かつアトミックです。DELETE+INSERT ではロック行が存在しない時間がわずかに生じ、その間に並行プロセスが INSERT してロックを奪う可能性があります。

**なぜ `acquired_at` を `expires_at` から分離するのか?**
`acquired_at` は所有権が最後に確立されたタイムスタンプです（監査に有用）。`expires_at` は更新時に変わります。分離することで曖昧さを避けられます。

**意図的なノンブロッキング設計**
ロックエンドポイントはロックが利用可能になるまでブロックせず、即座に `acquired: false` を返します。呼び出し元はタイムアウト要件に基づいて独自のリトライ戦略（指数バックオフ、デッドレターキュー等）を実装します。
