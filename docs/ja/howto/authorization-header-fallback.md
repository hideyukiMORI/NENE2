# `Authorization` を剥がすプロキシ配下で Bearer 認証を復旧する

一部の共有ホスティングの前段プロキシは、リクエストが PHP に届く前に標準の
`Authorization` ヘッダーを削除します（HETEML 系ホスティングの本番環境で実際に確認）。
カスタムヘッダーは通るのに `Authorization` だけが通らないため、定番の復旧テクニックも
すべて無効です:

- `.htaccess` の `RewriteRule .* - [E=HTTP_AUTHORIZATION:%{HTTP:Authorization}]` —
  Apache 自体がヘッダーを受け取れないので無意味。
- `CGIPassAuth on` — 同じ理由で無効。

その結果、ブラウザは完全に有効なトークンを送っているのに、Bearer 保護された
すべてのエンドポイントが 401 `missing_token` を返します。

NENE2 は標準の 2 段構えの解決策を同梱しています（ADR 0019 参照）:

1. **フロントエンド**: `@hideyukimori/nene2-client`（1.1.0 以降）が全リクエストで
   標準ヘッダーに加えて `X-Authorization: Bearer <token>` ミラーを送信します。
2. **バックエンド**: `Nene2\Middleware\AuthorizationHeaderFallbackMiddleware` が
   **`Authorization` が不在または空のときに限り**ミラーを採用します。標準ヘッダーが
   届く環境にはまったく影響しません。

---

## デフォルトパイプラインで有効化する

`RuntimeApplicationFactory` の opt-in フラグ 1 つです:

```php
$app = (new RuntimeApplicationFactory(
    $psr17, $psr17,
    routeRegistrars: [/* ... */],
    authMiddleware:  $bearerMiddleware,
    enableAuthorizationHeaderFallback: true, // デフォルトは off
))->create();
```

有効化すると、フォールバックは認証ステージの先頭 — マシン API キーチェックの前、
注入された認証ミドルウェアの前 — で実行されるため、認証情報を読むすべての
ミドルウェアが復元済みのヘッダーを参照します。HTTP メソッドにもパスにも依存しません。

フロントエンドと API が**別オリジン**にある場合は、ブラウザのプリフライトもミラーヘッダーを
受け入れる必要があります。フラグを有効化すればそれも自動で済みます: `X-Authorization` は
組み込み CORS の `Access-Control-Allow-Headers` 許可リストへ自動的に追加されるため、
factory に渡している `allowedOrigins` だけで CORS 設定は完了です。それ以外のカスタム
リクエストヘッダーも許可したい場合は `corsAllowedHeaders` に完全なリストを渡してください。

## 手動で配線する場合

自前で組んだパイプラインでは、認証ミドルウェアより前の任意の位置に置きます:

```php
$stack = [
    // ... request id、ロギング、セキュリティヘッダー、CORS、エラー処理 ...
    new AuthorizationHeaderFallbackMiddleware(),
    $bearerMiddleware,
];
```

PSR-15 パイプラインの外では、静的ヘルパーとして同じ変換を利用できます:

```php
$request = AuthorizationHeaderFallbackMiddleware::apply($request);
```

---

## 有効化してはいけないケース

フォールバックを有効化すると、`X-Authorization` は `Authorization` と認証情報として
等価になります。ヘッダーが*偶発的に*剥がされるホストではまさに正解ですが、上流が
*意図的に*剥がしている構成ではまさに誤りです:

- ゲートウェイ自身が認証を行い、信頼済みの ID 情報を後段へ渡す構成。
- 信頼できないクライアントからの認証情報を WAF がフィルターする構成。

こうした構成ではミラーが、クライアント側で制御できるバイパス手段になってしまいます。フラグを off のまま
にするか、上流で `X-Authorization` も併せて剥がしてください。

また、アクセスログや中間プロキシでは `X-Authorization` を `Authorization` と同じ
機密度で扱ってください。

## 注意事項

- ヘッダー名は**固定**です（`AuthorizationHeaderFallbackMiddleware::FALLBACK_HEADER`、
  `X-Authorization`）。フロントエンドクライアントとの間でフリート全体が共有する取り決めであり、
  調整用の設定項目ではありません。
- ミラー値はそのまま採用されます（`Bearer <token>` を含む）。トークン検証は従来どおり
  認証ミドルウェアの仕事です — 不正なミラーは不正な標準ヘッダーとまったく同じように
  失敗します。
- 優先順位は常に同じです: 空でない `Authorization` が優先され、ミラーは標準ヘッダーが不在または
  空のときにのみ参照されます。
