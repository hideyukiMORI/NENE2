# ハウツー: サーキットブレーカー

> **FT リファレンス**: FT298 (`NENE2-FT/circuitlog`) — サーキットブレーカーパターン: closed/open/half_open の 3 状態のステートマシン、設定可能な失敗しきい値、タイムアウトベースの自動 half_open 遷移、open 回路での 503 Service Unavailable、`isCallAllowed()` 読み取り専用チェック、15 テスト / 28 アサーション PASS。

サーキットブレーカーパターンは、外部サービスを呼ぶ際の連鎖障害を防ぎます。遅い呼び出しや失敗した呼び出しが積み上がるのを放置するのではなく、回路を open に切り替え、依存先が回復するまで呼び出しを即座に拒否します。

## 3 つの状態

```
Closed ──(N 回連続失敗)──▶ Open ──(タイムアウト経過)──▶ Half-Open
  ▲                                                          │
  └──────────────────(成功)──────────────────────────────────┘
  Half-Open ──(失敗)──▶ Open
```

| 状態 | 振る舞い |
|---|---|
| **Closed**    | 通常 — 呼び出しはそのまま通過します。エラーのたびに失敗カウントが増加します。                                     |
| **Open** | 呼び出しは即座に 503 で拒否されます。`failure_threshold` 回連続で失敗すると、`timeoutSeconds` の間 open のままになります。 |
| **Half-Open** | プローブ呼び出しが許可されます。成功 → Closed（リセット）。失敗 → 再び Open。 |

## スキーマ

```sql
CREATE TABLE IF NOT EXISTS circuits (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    name              TEXT    NOT NULL UNIQUE,
    state             TEXT    NOT NULL DEFAULT 'closed',
    failure_count     INTEGER NOT NULL DEFAULT 0,
    failure_threshold INTEGER NOT NULL DEFAULT 5,
    open_until        TEXT,
    half_open_at      TEXT,
    last_failure_at   TEXT,
    updated_at        TEXT    NOT NULL
);
```

回路名は通常、外部サービスの識別子です（例: `payment-gateway`、`email-svc`）。複数の独立した回路が共存できます。

## 結果の記録

```php
// 外部サービスへの成功した呼び出しの後:
$this->repo->recordSuccess($circuitName, $now);

// 失敗した呼び出しの後:
$this->repo->recordFailure($circuitName, $now, timeoutSeconds: 30);
```

`recordFailure()` が遷移を決定します:
- `failure_count + 1 >= failure_threshold` の場合 → 状態を `open` に設定し、`open_until = now + timeout` を計算。
- しきい値未満の場合 → `failure_count` を 1 増やし、`closed` のまま。
- `half_open` 状態の場合 → 1 回でも失敗すれば即座に open に戻る。

## 呼び出しが許可されているかチェック

```php
$circuit = $this->repo->maybeTransitionToHalfOpen($name, $now);

if (!$circuit->isCallAllowed($now)) {
    // 外部サービスを呼ばずに即座に 503 を返す
    return $problems->create($request, 'service-unavailable', 'Circuit is open.', 503);
}

// 呼び出しを試行...
```

リクエストのたびに、`isCallAllowed()` チェックの前に `maybeTransitionToHalfOpen()` を呼んでください。これにより、`open_until` の時刻を過ぎると `Open → Half-Open` に遷移し、プローブ呼び出しが通過できるようになります。

```php
public function isCallAllowed(string $now): bool
{
    return match ($this->state) {
        CircuitState::Closed   => true,
        CircuitState::Open     => $now >= ($this->openUntil ?? ''),
        CircuitState::HalfOpen => true,
    };
}
```

## Half-Open のタイミング

`Open → Half-Open` 遷移は遅延型です: `open_until` の時刻を過ぎた後、次に `maybeTransitionToHalfOpen()` が呼ばれた時点で発生します。これは意図的な設計で、バックグラウンドタイマーを避け、状態の変化を受信リクエストに紐づけます。

## 失敗しきい値とタイムアウトのチューニング

| 依存先の種類 | 推奨しきい値 | 推奨タイムアウト |
|---|---|---|
| データベース（クリティカル） | 3–5 | 10–30s |
| 外部 API | 5–10 | 30–60s |
| 非クリティカルサービス | 10–20 | 60–120s |

しきい値が高いほど、一時的な不調による誤検知を減らせます。タイムアウトが長いほど依存先に回復時間を与えますが、顧客に見える機能低下も長くなります。

## サービスごとの複数回路

障害ドメインごとに別々の回路名を使ってください:

```
payment-gateway/charge
payment-gateway/refund
email-svc/transactional
email-svc/marketing
```

これにより refund エンドポイントの失敗が charge の試行をブロックすることを防げます。

## 回路が Open の時のレスポンス

クライアントがリトライの時期を判断できるように、レスポンスボディに `open_until` を含めて `503 Service Unavailable` を返します:

```php
return $problems->create($request, 'service-unavailable', 'Circuit is open.', 503, null, [
    'open_until' => $circuit->openUntil,
]);
```

`503` を適切に扱うクライアントやロードバランサーは、回路が open の間、このインスタンスへのルーティングを停止できます。

## 設計上の決定

**なぜインメモリではなく DB に状態を保持するのか?** インメモリ状態は再起動時に失われ、PHP-FPM ワーカー間で共有されません。DB 状態は全ワーカー間で一貫し、再起動しても失われません。その代償として、保護対象の呼び出しごとに DB クエリが 1 つ増えます。高スループット経路ではアトミックインクリメント操作を備えた Redis を検討してください。

**なぜ遅延型 Half-Open 遷移か?** 能動的なバックグラウンド遷移はスケジューラーやデーモンを必要とします。遅延遷移はよりシンプルでスケジューラーも不要であり、リクエスト量によってチェックが速やかに実行されるほとんどの Web API には十分です。

**なぜ `failure_count` は 1 回の成功でリセットされるのか?** これは「連続失敗」セマンティクスです。代替案は「スライディングウィンドウでの失敗率」（例: 直近 60 秒の失敗率が 50% 超）です。トラフィックが少なくても安定しているサービスでは、スライディングウィンドウの方が正確ですが、連続失敗の方がシンプルで、稼働か停止かがはっきり分かれるサービスには十分です。

---

## やってはいけないこと

| アンチパターン | リスク |
|---|---|
| `UNIQUE(name)` 制約がない | 同時作成で同じ回路に複数行ができる |
| open 回路にタイムアウトがない | しきい値超過後、回路が永久に open のまま |
| half_open 状態がない                                                      | 回路が open → closed に直接遷移し、プローブで確認してから復帰させることができない |
| 回路 open 時に 200 を返す | 呼び出し元が成功と勘違いし、ダウンストリームエラーが隠れる |
| 503 レスポンスに `open_until` がない | 呼び出し元が即座にリトライ（thundering herd）。リトライタイミングを含めること |
| 文字列 `"true"` を成功として受け入れる | JSON 型の混乱。`is_bool()` を厳密に使う |
| `maybeTransitionToHalfOpen()` を先に呼ばずに `isCallAllowed()` をチェック | open 回路が half_open にならず、`open_until` を過ぎるとプローブ状態を経ずに呼び出しが通過する |
| インメモリ状態のみ | ワーカー再起動で状態消失。PHP-FPM ワーカー間で共有なし |
