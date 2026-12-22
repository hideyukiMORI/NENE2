# 認証境界ポリシー

NENE2 は認証を、フレームワークのマジックに隠すのではなく、明示的なアプリケーション境界として扱います。

このポリシーでは、マシンクライアント・MCP ツール・将来の認証ミドルウェアが使用する API キーとトークンについて、初期の方向性を定義します。

## ポジション

認証と認可は明示的なミドルウェア境界です。

デフォルトの方向性:

- API キーはマシンクライアントと MCP ツール向け。
- Bearer トークンは、アプリケーションが採用する場合のユーザーまたはサービス認証向け。
- セッション認証は、サーバーサイドのブラウザセッションが必要なアプリケーション向け。
- OpenAPI セキュリティスキームは、対応するミドルウェアの動作が存在する場合にのみ追加する。
- シークレットのコミット、ログへの記録、MCP メタデータを通じた公開は禁止する。

最初に実装されたミドルウェアの経路は、マシンクライアント向けエンドポイントに対する API キーのチェックで、次のヘッダーを使用します:

```text
X-NENE2-API-Key
```

`NENE2_MACHINE_API_KEY` が設定されている場合、キーの値はそこから読み込まれます。公開エンドポイントのみを使うローカル開発では未設定のままにし、保護されたルートをテストする際はリポジトリの外で設定します。

最初の保護対象パスをローカルでスモークテストする手順は `docs/development/machine-client-smoke.md` に記載されています。

## API キー

API キーは、人間以外のクライアント向けの、有効期間の長い認証情報です。

API キーの用途:

- ローカル HTTP API を呼び出すローカル MCP ツール
- サービス間の検査ツール
- スコープを限定した安定的なアクセスが必要なマシンクライアント

API キーには以下が必要です:

- 所有者
- 環境
- スコープリスト
- 作成日時
- 最終使用日時（ストレージがある場合）
- ローテーションまたは失効の手段

生の API キーを OpenAPI の例・MCP ツールカタログ・ログ・スクリーンショット・コミットされた設定に含めないでください。

## Bearer トークン

Bearer トークンは `Authorization` ヘッダーで送信されるリクエスト認証情報です。

Bearer トークンの用途:

- 有効期間の短いユーザー認証
- 明示的なスコープを伴うサービス認証
- 将来の OAuth またはファーストパーティトークンフロー

Bearer トークンは、有効期間が短くても、シークレットとして扱う必要があります。

認証アダプターができるまでは、フレームワークが特定のトークン形式を規定すべきではありません。JWT・オペークトークン・外部 ID プロバイダーのトークンには、後からアダプターで対応できます。

## JWT 認証（ADR 0008）

NENE2 は `BearerTokenMiddleware` を提供します。これは `Authorization: Bearer <token>` を読み取り、検証を `TokenVerifierInterface` に委譲する PSR-15 ミドルウェアです。

フレームワークには**本番用の JWT 検証クラスは含まれていません**（`LocalBearerTokenVerifier` はローカル開発とテスト専用です）。アプリケーションは、このインターフェースを通じて任意のライブラリを配線します。最初の選択肢としては `firebase/php-jwt` を推奨します:

```bash
composer require firebase/php-jwt
```

### 配線例

```php
use Firebase\JWT\JWT;
use Firebase\JWT\Key;
use Nene2\Auth\BearerTokenMiddleware;
use Nene2\Auth\TokenVerificationException;
use Nene2\Auth\TokenVerifierInterface;

$verifier = new class ($secret) implements TokenVerifierInterface {
    public function __construct(private readonly string $secret) {}

    public function verify(string $token): array
    {
        try {
            $decoded = JWT::decode($token, new Key($this->secret, 'HS256'));
            return (array) $decoded;
        } catch (\Exception $e) {
            throw new TokenVerificationException($e->getMessage(), previous: $e);
        }
    }
};

// パイプラインの 6 番目 — CORS の後、ルーティングの前
$pipeline->pipe(new BearerTokenMiddleware($problemDetails, $verifier));
```

### 成功時に設定されるリクエスト属性

| 属性 | 値 |
|-----------|-------|
| `nene2.auth.credential_type` | `"bearer"` |
| `nene2.auth.claims` | `array<string, mixed>` — デコード済みの JWT ペイロード |

### 失敗時のレスポンス

トークンが欠落しているか無効な場合は、`application/problem+json` と `WWW-Authenticate: Bearer` チャレンジヘッダー（RFC 6750）を伴う HTTP 401 を返します。

決定の全記録は `docs/adr/0008-jwt-authentication.md` を参照してください。

## スコープ

スコープは、許可される機能を表します。

初期のスコープ名は少数にとどめ、読みやすくします:

- `read:system`
- `read:health`
- `read:docs`
- `write:*` は書き込みツールが設計された後のみ
- `admin:*` は管理ポリシーが文書化された後のみ

MCP ツールは本番使用前に必要な最小スコープを宣言する必要があります。

## ローカル開発

ローカル開発では、明らかにシークレットではなく、例として文書化されている場合にのみ、プレースホルダーの認証情報を使用できます。

ローカルツールで許可される操作:

- 意図的に公開しているローカルの HTTP エンドポイントを、認証情報なしで呼び出す
- リポジトリの外で生成されたテスト専用の API キーを使用する
- 必要な環境変数名を、値を書かずに文書化する

ローカルツールで禁止される操作:

- MCP ツールを通じて `.env` の値を読み取る
- コマンド出力に認証情報を出力する
- 開発者個人の認証情報ストレージに依存する
- 本番の挙動と誤解されかねない方法で認証をバイパスする

## 本番環境の要件

本番環境の認証には、実装前の明示的な設計が必要です。

本番認証情報を有効にする前に、以下を文書化してください:

- 認証情報の種類
- 所有者とローテーションプロセス
- 許可される環境
- 必要なスコープ
- ストレージバックエンド
- 監査フィールド
- 認証情報の欠落・無効・期限切れ・権限不足の場合の、失敗時の動作

認証情報の検証に失敗した場合は Problem Details レスポンスを使用し、シークレット値が存在するかどうかを明かしてはなりません。

## ロギングとオブザーバビリティ

ログに含めてよいもの:

- リクエスト ID
- 認証情報の種類
- 認証情報の所有者 ID（記録しても安全な場合）
- スコープ名
- 認証結果
- 失敗理由のカテゴリ

ログに含めてはいけないもの:

- 生の API キー
- Bearer トークン
- Cookie
- Authorization ヘッダー
- 攻撃の助けになる可能性がある認証情報ハッシュ

## OpenAPI と MCP

OpenAPI セキュリティスキームは実装済みのミドルウェアと一致する必要があります。

セキュリティスキームを追加する場合、OpenAPI には次を記述します:

- 認証情報の場所
- 必要なスコープ
- `401` と `403` の Problem Details レスポンス
- 実際のシークレットを含まない例

MCP メタデータは生の認証情報ではなく、必要なスコープを参照する必要があります。

書き込み・管理・破壊的操作の MCP ツールは、認証・認可・監査・リクエスト ID の伝播・確認動作が整うまで実装してはいけません。
