# エンドポイントスキャフォールドワークフロー

このワークフローは、新しい NENE2 JSON エンドポイントをランタイムコード・OpenAPI・テスト・オプションの MCP メタデータ全体で整合させます。

現時点では、あえて手作業にしています。コード生成を追加する前に手順を明確にすることが目的です。

## 位置づけ

エンドポイントは、その振る舞いが関連するすべての箇所に反映されて初めて完成です:

- ランタイムルートとハンドラー
- OpenAPI パス・レスポンススキーマ・例
- ランタイムまたはハンドラーのテスト
- `docs/openapi/openapi.yaml` を通じたコントラクトテスト
- エンドポイントをツールにする場合の MCP カタログ更新
- エンドポイントがプロジェクトポリシーやワークフローを変更する場合のドキュメント更新

## 標準手順

1. 範囲を絞った GitHub Issue を作成または再利用する。
2. 最も小さい適切なハンドラー境界でランタイムルートを追加または更新する。
3. `operationId`・例・成功スキーマ・Problem Details レスポンスを含む OpenAPI パスを追加する。
4. 動作に近いテストを追加または更新する。
5. **新しいエンティティが新しいデータベーステーブルを伴う場合**: `database/migrations/` に Phinx マイグレーションを、`database/schema/` にスキーマのスナップショットを追加する。HTTP スモークテストの前に `composer migrations:migrate` を実行する。
6. まず対象を絞ったテストを実行し、次に `docker compose run --rm app composer check` を実行する。
7. エンドポイントが Docker 経由で到達可能な場合は、ローカル HTTP スモークチェックを実行する。
8. エンドポイントが現在の作業に影響する場合にのみ、`nene-origin/internal-docs/nene2/todo/current.md`・マイルストーンドキュメント・MCP カタログを更新する。

## ランタイムルート

現在の小さなランタイムでは、サンプルルートは `RuntimeApplicationFactory` に記述されています。

スキャフォールドの例:

```text
GET /examples/ping
```

返すレスポンス:

```json
{
  "message": "pong",
  "status": "ok"
}
```

このエンドポイントは、ワークフローを実際に試すためのものです。動作が増えるにつれて、アプリケーションエンドポイントはユースケースに委譲する薄いハンドラーへと移行するべきです。UseCase → Repository → Handler パターンについては `docs/development/domain-layer.md` を参照してください。

### パスパラメーター

ルーターはマッチしたパスパラメーターを `Router::PARAMETERS_ATTRIBUTE` の名前付き配列として格納します — 個別の PSR-7 リクエスト属性としては設定されません。

```php
use Nene2\Routing\Router;

$router->get('/items/{id}', static function (ServerRequestInterface $request) use ($json): ResponseInterface {
    $params = $request->getAttribute(Router::PARAMETERS_ATTRIBUTE, []);
    $id = (int) ($params['id'] ?? 0);

    // $id は URL セグメントからマッチした値
    return $json->create(['id' => $id]);
});
```

`$request->getAttribute('id')` と書くと `null` が返されます。常に `Router::PARAMETERS_ATTRIBUTE` から読み取ってください。

完全な使用例は `src/Example/Note/GetNoteByIdHandler.php` を参照してください。

### ユースケースを導入するタイミング

そのままではハンドラーにビジネスロジックが入ってしまう場合に、ユースケースを追加します:

- 所有者やアカウントによるフィルタリング
- 一意性や前提条件のチェック
- 状態遷移ルールの適用
- 複数のリポジトリの協調

スモークエンドポイントとヘルスエンドポイントはユースケースなしのシンプルなハンドラーのままにします。

## OpenAPI 要件

提供する各 JSON エンドポイントには以下を含める必要があります:

- 安定した `operationId`
- 短い summary と安全な description
- `200` レスポンススキーマと `ok` の例
- `401`・`413`・`500` などの適切な Problem Details レスポンス
- セキュリティ要件（対応するミドルウェアが存在する場合のみ）

ランタイムコントラクトテストは `docs/openapi/openapi.yaml` を自動的に読み取り、JSON エンドポイントの文書化された `200` の例を検証します。

## テスト要件

まず、役に立つ範囲で最も対象を絞ったチェックを実行します:

```bash
docker compose run --rm app vendor/bin/phpunit tests/HttpRuntimeTest.php tests/OpenApi/RuntimeContractTest.php
```

次に、バックエンド全体のチェックを実行します:

```bash
docker compose run --rm app composer check
```

Docker 経由で提供されるエンドポイントには、ローカルスモークチェックを実行します:

```bash
curl -i http://localhost:8200/examples/ping
```

## MCP との関係

新しいエンドポイントを MCP ツールにする場合:

1. まず OpenAPI オペレーションを追加する。
2. ツールが公開 API の境界を安全に呼び出せる場合にのみ、`docs/mcp/tools.json` に読み取り専用ツールのエントリを追加する。
3. `docker compose run --rm app composer mcp` を実行する。
4. 認証・認可・監査動作が文書化・実装されるまで、変更・管理・破壊的操作を行うツールは対象外のままにする。

## 非目標

- 手動ワークフローの有用性が確かめられる前に、エンドポイントファイルを自動生成する。
- 暗黙的なコントローラー検出によって、ルートの動作を見えなくする。
- デフォルトですべてのエンドポイントの MCP カタログを更新する。
- ルートとスキーマのパターンが安定する前にランタイム OpenAPI バリデーションを要求する。

## 関連ドキュメント

- ランタイム: `src/Http/RuntimeApplicationFactory.php`
- OpenAPI: `docs/openapi/openapi.yaml`
- ランタイムコントラクトテスト: `tests/OpenApi/RuntimeContractTest.php`
- リクエストバリデーションポリシー: `docs/development/request-validation.md`
- ドメインレイヤーポリシー: `docs/development/domain-layer.md`
- MCP ツールポリシー: `docs/integrations/mcp-tools.md`
