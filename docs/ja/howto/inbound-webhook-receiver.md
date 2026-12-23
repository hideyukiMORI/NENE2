# インバウンド Webhook レシーバーの追加方法

複数の外部サービスから Webhook を受信し、ソースごとに HMAC 署名を検証し、イベントを冪等に保存します。

## スキーマ

```sql
CREATE TABLE webhook_sources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE, secret TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
);
CREATE TABLE inbound_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_id INTEGER NOT NULL REFERENCES webhook_sources(id),
    event_id TEXT NOT NULL, event_type TEXT NOT NULL,
    payload TEXT NOT NULL, processed_at TEXT NOT NULL,
    UNIQUE(source_id, event_id)
);
```

## エンドポイント

| メソッド | パス | 説明 |
|--------|------|-------------|
| `POST` | `/sources` | Webhook ソースを登録する |
| `POST` | `/sources/{id}/receive` | Webhook を受信する |
| `GET` | `/sources/{id}/events` | 受信したイベントを一覧表示する |
| `GET` | `/events/{id}` | 特定のイベントを取得する |

## HMAC-SHA256 署名の検証

各ソースには独自の HMAC シークレットがあります。レスポンスには絶対に公開しないでください。

```php
private function verifySignature(string $body, string $header, string $secret): bool
{
    if (!str_starts_with($header, 'sha256=')) {
        return false;
    }
    $expected = hash_hmac('sha256', $body, $secret);
    return hash_equals($expected, substr($header, 7)); // タイミングセーフ
}
```

呼び出し順序: **先に署名を検証**し、次に冪等性をチェックしてから、イベントを保存します:

```php
if (!$this->verifySignature($rawBody, $sigHeader, $source['secret'])) {
    return $this->json->create(['error' => 'Invalid signature'], 401);
}
// ... 冪等性チェック ...
$this->repo->storeEvent($sourceId, $eventId, $eventType, $rawBody, $now);
```

## 冪等性（ソースごとの event_id）

```php
$existing = $this->repo->findEventBySourceAndEventId($sourceId, $eventId);
if ($existing !== null) {
    return $this->json->create(['status' => 'already_processed', 'id' => $existing['id']]);
}
```

`UNIQUE(source_id, event_id)` 制約は DB レベルの最後の砦です。上記の PHP チェックにより、通常の（並行していない）重複は例外パスを通らずに処理されます。

## シークレットを絶対に公開しない

```php
$source = $this->repo->findSource($id);
unset($source['secret']); // 返却前に除去
return $this->json->create($source, 201);
```

## 非アクティブソースのチェック

```php
if (!(bool) $source['active']) {
    return $this->json->create(['error' => 'Source is inactive'], 403);
}
```

## MySQL に関する注意

`UNIQUE KEY uq_source_event (source_id, event_id)` 制約は MySQL でも同様に機能します。インデックス付きテキストカラムには InnoDB のキー長制限内に収まるよう `VARCHAR(191)` を使用してください。

### MySQL 統合テストの実行

共有 FT MySQL コンテナを起動してください（ポート 3308、永続ボリューム）:

```bash
docker compose -f ../NENE2-FT/docker-compose.yml up -d mysql
```

次に、環境変数を指定して統合テストを実行してください:

```bash
MYSQL_HOST=127.0.0.1 MYSQL_PORT=3308 MYSQL_DATABASE=ft_test \
  MYSQL_USER=ft_user MYSQL_PASSWORD=ft_pass \
  php8.4 vendor/bin/phpunit --filter Mysql
```

`MYSQL_HOST` を設定しない場合、MySQL テストは自動的にスキップされます（`markTestSkipped`）。

## セキュリティ上の注意

- `hash_equals()` は署名比較に対するタイミング攻撃を防ぎます。
- 生の JSON ボディはそのまま保存されます。署名検証前にパースしないでください。
- 異なる 2 つのソースから同じ `event_id` が届いた場合は、別々のレコードが作成されます。UNIQUE 制約の対象は `event_id` だけではなく `(source_id, event_id)` だからです。
