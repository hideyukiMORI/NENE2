# アウトバウンド Webhook 配信

アウトバウンド Webhook は、アプリケーションでイベントが発生したときにサードパーティシステムに通知します。主なセキュリティの懸念事項は SSRF（内部インフラへのリクエスト送信）、シークレット漏洩、署名の完全性です。

## コアコンポーネント

- **エンドポイントレジストリ**: サブスクライバーごとに URL、イベントフィルター、暗号化されたシークレットを保存する。
- **配信キュー**:（エンドポイント、イベント）ペアごとに 1 レコードを持ち、試行回数とステータスを追跡する。
- **署名コンポーネント**: 受信者が検証できる HMAC-SHA256 署名を生成する。
- **URL バリデーター**: エンドポイントを保存する前に SSRF ターゲットをブロックする。

## スキーマ

```sql
CREATE TABLE webhook_endpoints (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    url         TEXT    NOT NULL,
    event_type  TEXT    NOT NULL,
    secret_encrypted TEXT NOT NULL,     -- 生のシークレット。DB の外に置いた鍵で暗号化して保存
    max_retries INTEGER NOT NULL DEFAULT 3,
    active      INTEGER NOT NULL DEFAULT 1,
    created_at  TEXT    NOT NULL
);

CREATE TABLE webhook_deliveries (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    endpoint_id   INTEGER NOT NULL,
    event_type    TEXT    NOT NULL,
    payload       TEXT    NOT NULL,
    status        TEXT    NOT NULL DEFAULT 'pending',  -- pending | delivered | failed
    attempt_count INTEGER NOT NULL DEFAULT 0,
    last_status   INTEGER,                             -- 最後の HTTP レスポンスコード
    last_error    TEXT,
    delivered_at  TEXT,
    created_at    TEXT    NOT NULL,
    updated_at    TEXT    NOT NULL
);
```

シークレットは暗号化して保存し、平文では絶対に保存しません。ハッシュ化ではなく暗号化するのは、配信ごとの署名に生の値が必要で、ハッシュからは元の値に戻せないためです。暗号化の鍵はデータベースの外（環境変数またはシークレットマネージャー）に置いてください。そうすれば、データベースのダンプだけを入手した攻撃者は署名を偽造できません。

## 署名形式

```
X-Webhook-Signature: sha256={hex}
X-Webhook-Timestamp: {unix_timestamp}
```

署名対象: `{timestamp}.{body}` — 署名をペイロードと特定の時点の両方に結び付けます。

```php
public function sign(string $rawSecret, string $body, string $timestamp): string
{
    $payload = $timestamp . '.' . $body;
    $mac     = hash_hmac('sha256', $payload, $rawSecret);

    return 'sha256=' . $mac;
}
```

署名対象にタイムスタンプを含めることでリプレイ攻撃を防ぎます: 有効な Webhook をキャプチャした攻撃者は後で再利用できません。タイムスタンプが古くなるためです。受信者はしきい値（例: 5 分）より古い署名を拒否すべきです。

## SSRF 防止

保存前にすべての Webhook URL をバリデーションしてください。最低限、以下のチェックを行ってください:

```php
final class UrlValidator
{
    public function validate(string $url): ?string
    {
        // CRLF/ヌルバイトインジェクションをブロック
        if (str_contains($url, "\n") || str_contains($url, "\r") || str_contains($url, "\0")) {
            return 'URL contains illegal control characters.';
        }

        // HTTPS のみ
        if (strtolower(parse_url($url, PHP_URL_SCHEME) ?? '') !== 'https') {
            return 'Only HTTPS URLs are allowed.';
        }

        // プライベート/ループバック IP と予約済みホスト名をブロック
        // ...
    }
}
```

ブロックするプライベート IPv4 レンジ: `127.0.0.0/8`、`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`、`169.254.0.0/16`、`0.0.0.0`。

ブロックするホスト名: `localhost`、`*.local`、`*.internal`、`*.test`、`*.invalid`。

IPv6: `::1`、`fc00::/7`（ULA）、`fe80::/10`（リンクローカル）。

**DNS リバインディング**: 登録時の URL バリデーションだけでは不十分です — DNS レコードが登録から配信の間に内部 IP を指すように変更される可能性があります。本番環境では、TCP 接続を開く前の配信時にも解決された IP をバリデーションしてください。

## レスポンスフィルタリング — シークレットを絶対に露出しない

`WebhookEndpoint` の `toArray()` メソッドは `secret` と `secret_encrypted` の両方を省略する必要があります:

```php
public function toArray(): array
{
    return [
        'id', 'url', 'event_type', 'max_retries', 'active', 'created_at',
        // secret_encrypted は意図的に除外
    ];
}
```

これは GET /webhooks/{id}、エンドポイント一覧、エンドポイントメタデータを記録する監査ログに適用されます。

## リトライロジック

```php
public function markFailed(int $id, string $error, ?int $httpStatus, string $now, int $maxRetries): ?WebhookDelivery
{
    $newCount  = $delivery->attemptCount + 1;
    $newStatus = $newCount >= $maxRetries ? 'failed' : 'pending';

    $this->executor->execute(
        'UPDATE webhook_deliveries SET status = ?, attempt_count = ?, last_error = ?, updated_at = ? WHERE id = ?',
        [$newStatus, $newCount, $error, $now, $id],
    );
}
```

- `attempt_count < max_retries` → ステータスが `pending` に留まる → ワーカーが再度ピックアップする。
- `attempt_count >= max_retries` → ステータスが `failed` になる → これ以上リトライなし。

ワーカーは過負荷の受信側にリクエストを浴びせ続けないように指数バックオフ（例: `2^attempt_count` 秒）を実装すべきです。

## 非アクティブ化

非アクティブなエンドポイント（`active = 0`）はディスパッチ時のファンアウトクエリから除外されます:

```sql
SELECT * FROM webhook_endpoints WHERE event_type = ? AND active = 1
```

これにより、サブスクライバーは登録を削除せずに配信を一時停止できます。

## 設計上の決定

**なぜ平文のシークレットではなく `secret_encrypted` を保存するのか? なぜハッシュではないのか?**
侵害されたのが DB だけであれば、鍵は別の場所にあるため、攻撃者はシークレットを読み取れず、受信者に送られる Webhook の署名を偽造できません。保存時の安全性だけを見ればハッシュのほうが高いものの、ハッシュでは署名できません。配信のたびに生の値が必要です。生のシークレットは作成時に 1 回だけ返され、呼び出し元が安全に保管する必要があります。

**なぜ署名にタイムスタンプを含めるのか?**
タイムスタンプのない署名は無期限に再生可能です。HMAC に `{timestamp}.{body}` を含めると、Webhook を傍受した攻撃者は後から再送できなくなります — 受信者が ±5 分の範囲外のタイムスタンプを拒否できるためです。

**なぜディスパッチ時ではなく登録時に URL をバリデーションするのか?**
登録時に無効な URL をブロックすることで、サブスクライバーにすぐに誤りを知らせることができ、不正なデータが配信キューに入るのを防ぎます。DNS リバインディング攻撃にはディスパッチ時の追加バリデーションが必要です。
