# クライアントプロジェクト開始ガイド

このガイドでは、NENE2 を、クライアント案件のような小規模な API プロジェクト向けに調整する方法を説明します。

あえて、実践的な手作業の手順にしています。目的は、ジェネレーターやフレームワークの広範な便利機能を追加する前に、最初のプロジェクトの引き継ぎを確実に行えるようにすることです。

## 開始点

このガイドは以下が必要なプロジェクトに使用します:

- 動作するローカル JSON API
- 早期に共有できる OpenAPI ドキュメント
- テスト済みの少数のエンドポイント
- オプションの React スターター統合
- 文書化された API 境界を通じて行う、ローカル MCP による安全な検査
- 基本的なマシンクライアント認証
- Docker ベースのデータベース検証手順

NENE2 は `v1.x` の基盤です。コアとなる HTTP ランタイム・ミドルウェア・設定境界は安定しています（[ADR 0009](../../adr/0009-v1.0-public-api-scope.md) 参照）。`src/Example/` の Note/Tag サンプルコードは参照用にすぎません。

## 公開フィールドトライアル参照サンドボックス（オプション）

最初のローカルマイルストーン後、文書化されたスキャフォールド手順に沿って作られた**完成済みの公開デモ**を見てみると参考になります:

- リポジトリ: [`hideyukiMORI/sakura-exhibition-nene2-field-trial`](https://github.com/hideyukiMORI/sakura-exhibition-nene2-field-trial)（NENE2 **`v0.1.1`** ベース）。
- 内容: 展覧会を題材にした読み取り専用の JSON API・OpenAPI・PHPUnit・ローカル MCP ツール・Markdown フィールドトライアルノート。

これは**公式プロダクトリポジトリではなく**、実在の展覧会を**推奨するものでもありません**。データはすべて**架空のサンドボックスデータ**です。名前や年を事実として扱う前に、そのプロジェクトの `README.md` と `SECURITY.md` を読んでください。

## `composer require` から始める

NENE2 リポジトリをフォークするのではなく、新しいプロジェクトをゼロから始める場合は、NENE2 を Composer 依存関係としてインストールします:

```bash
mkdir my-project && cd my-project
composer init --name="vendor/my-project" --no-interaction
composer require hideyukimori/nene2:^1.5
```

次に最小限のファイルを手動で作成します:

**`.env`**
```dotenv
APP_ENV=local
APP_DEBUG=true
APP_NAME="My Project"
DB_ADAPTER=sqlite
```

**`public/index.php`** — 組み込みコンテナを使用するフロントコントローラー:
```php
<?php
declare(strict_types=1);

use Nene2\Http\ResponseEmitter;
use Nene2\Http\RuntimeContainerFactory;
use Nyholm\Psr7\Factory\Psr17Factory;
use Nyholm\Psr7Server\ServerRequestCreator;
use Psr\Http\Server\RequestHandlerInterface;

require dirname(__DIR__) . '/vendor/autoload.php';

$container = (new RuntimeContainerFactory(dirname(__DIR__)))->create();
$psr17     = $container->get(Psr17Factory::class);
$request   = (new ServerRequestCreator($psr17, $psr17, $psr17, $psr17))->fromGlobals();
$response  = $container->get(RequestHandlerInterface::class)->handle($request);
$container->get(ResponseEmitter::class)->emit($response);
```

> **注意:** `RuntimeContainerFactory` は Note CRUD サンプルルート（`/examples/notes/*`）を含む完全な NENE2 ランタイムをワイヤリングします。これらは無害ですが、外部からアクセスできる状態になります。独自のルートのみを使用するには、スタックを手動でワイヤリングしてください（以下を参照）。

PHP の組み込みサーバーを使ってローカルで配信します:
```bash
php -S localhost:8080 -t public
```

### カスタムルートの追加

カスタムルートは `$routeRegistrars` で渡します。これは `RuntimeApplicationFactory` が受け付けるオプションの `list<callable(Router): void>` です:

```php
use Nene2\Http\JsonResponseFactory;
use Nene2\Http\RuntimeApplicationFactory;
use Nene2\Routing\Router;
use Nyholm\Psr7\Factory\Psr17Factory;
use Psr\Http\Message\ServerRequestInterface;

$psr17 = new Psr17Factory();
$json  = new JsonResponseFactory($psr17, $psr17);

$app = (new RuntimeApplicationFactory(
    $psr17,
    $psr17,
    routeRegistrars: [
        static function (Router $router) use ($json): void {
            $router->get('/items/{id}', static function (ServerRequestInterface $req) use ($json) {
                // パスパラメーターは個別属性としてではなく Router::PARAMETERS_ATTRIBUTE の下に格納されます。
                $params = $req->getAttribute(Router::PARAMETERS_ATTRIBUTE, []);
                return $json->create(['id' => (int) ($params['id'] ?? 0)]);
            });
        },
    ],
))->create();
```

ルートレジストラーは、フレームワークの組み込みルートが登録された後に実行されます。パスパラメーターは、常に `Router::PARAMETERS_ATTRIBUTE` から読み取ってください。詳細は `docs/development/endpoint-scaffold.md` を参照してください。

## 最初のローカルセットアップ

クリーンなチェックアウトから始めます:

```bash
docker compose build
docker compose run --rm app composer install
docker compose run --rm app composer check
docker compose up -d app
```

ローカル API とドキュメントを確認します:

```bash
curl -i http://localhost:8200/health
curl -i http://localhost:8200/examples/ping
```

ブラウザで確認できる URL:

- OpenAPI: `http://localhost:8200/openapi.php`
- Swagger UI: `http://localhost:8200/docs/`

## プロジェクト境界の名前変更

アプリケーション動作を追加する前に、プロジェクト固有のものとフレームワーク基盤として残すものを決定します。

まずプロジェクト向けのメタデータを更新します:

- `README.md` のプロジェクト説明
- `composer.json` のパッケージ名と説明（プロジェクトを NENE2 フレームワークパッケージのままにしない場合）
- OpenAPI の `info.title`・`info.description`・`info.version`
- NENE2 自体の説明のままにすべきでないデフォルトの例

アプリケーション側で本当に管理する必要がない限り、以下は変更しないでください:

- `src/` の低レベルフレームワーク名前空間
- Problem Details の形
- リクエスト ID の動作
- エンドポイントスキャフォールドワークフロー
- テストと静的解析コマンド

## 最初のアプリケーションエンドポイントの追加

提供するすべての JSON エンドポイントに `docs/development/endpoint-scaffold.md` を使用します。

最初のクライアントエンドポイントについて:

1. 範囲を絞った GitHub Issue を作成または再利用する。
2. 最も小さく明確なランタイム境界でルートを追加する。
3. OpenAPI パス・`operationId`・スキーマ・例を追加する。
4. エンドポイント動作に近いランタイムテストを追加する。
5. `tests/OpenApi/RuntimeContractTest.php` で文書化された成功例を検証させる。
6. Docker を通じてローカル HTTP スモークチェックを実行する。

初期のエンドポイントは薄く保ちます。ルートが単純なランタイムのデモの域を超えたら、処理をユースケースや小さなサービスに移します。UseCase → RepositoryInterface → PDO アダプターの規約とコンテナのワイヤリングパターンについては `docs/development/domain-layer.md` を参照してください。

## 引き継ぎ契約として OpenAPI を保つ

OpenAPI は、エンドポイントの動作の変更と同じ PR で更新します。

各エンドポイントには次を含めます:

- 安定した `operationId`
- 簡潔な summary と description
- 成功レスポンススキーマと例
- 関連する Problem Details レスポンス
- セキュリティ要件（対応するミドルウェアが存在する場合のみ）

引き継ぎ前に実行します:

```bash
docker compose run --rm app composer openapi
docker compose run --rm app composer check
```

## API 境界のみを通じた MCP の追加

まず、公開または読み取り専用の API の動作から始めます。MCP メタデータは、エンドポイントを OpenAPI に記載した後にのみ追加します。

エンドポイントをローカル MCP ツールにする場合:

1. OpenAPI オペレーションを追加または確認する。
2. `docs/mcp/tools.json` に読み取り専用ツールのエントリを追加する。
3. `docker compose run --rm app composer mcp` を実行する。
4. ローカル MCP サーバーをローカル API のみに対してスモークテストする。

ローカル MCP ガイダンスは `docs/integrations/local-mcp-server.md` にあります。

データベースやファイルシステムへの直接アクセス、本番環境専用の動作を、MCP ツールを通じて公開しないでください。

## マシンクライアントパスの保護

既存の `X-NENE2-API-Key` ヘッダーは、マシンクライアント向けのパスにのみ使用します。

ローカルテスト用:

```bash
NENE2_MACHINE_API_KEY=local-dev-key docker compose up -d app
curl -i -H 'X-NENE2-API-Key: local-dev-key' http://localhost:8200/machine/health
```

実際の API キー・生成されたシークレット・ローカルの `.env` ファイルをコミットしないでください。

認証ポリシーは `docs/development/authentication-boundary.md` にあります。
保護されたルートをローカルでスモークテストする手順は `docs/development/machine-client-smoke.md` にあります。

## クライアントプロジェクト用 Dockerfile のセットアップ

クライアントプロジェクトが `php:8.4-cli` を Docker のベースイメージとして使用する場合、
`-cli` イメージにはすべてが含まれているわけではないため、Composer と不足している PHP 拡張を手動でインストールする必要があります。

```dockerfile
FROM php:8.4-cli

RUN apt-get update && apt-get install -y \
    libsqlite3-dev libonig-dev curl unzip \
    && docker-php-ext-install pdo pdo_sqlite pdo_mysql \
    && curl -sS https://getcomposer.org/installer \
       | php -- --install-dir=/usr/local/bin --filename=composer \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY composer.json composer.lock ./
RUN composer install --no-dev --optimize-autoloader
COPY . .
```

拡張とパッケージに関するメモ:

| 拡張 | 必要な場合 |
|---|---|
| `pdo` | 常時（PDO ベース） |
| `pdo_sqlite` | `DB_ADAPTER=sqlite` |
| `pdo_mysql` | `DB_ADAPTER=mysql` |
| `libsqlite3-dev` | `pdo_sqlite` のビルド依存関係 |
| `libonig-dev`    | `mbstring` のビルド依存関係（NENE2 の一部の依存パッケージが使用） |

MySQL サービスを含む完全な Docker Compose 構成については、NENE2 リポジトリの `compose.yaml` を参考にしてください。

## クライアントプロジェクトの品質ツールセットアップ

`.php-cs-fixer.php` に `declare_strict_types` を含める場合、そのフィクサーは `risky` に分類されるため、
`--allow-risky=yes` フラグが必要です。`composer.json` のスクリプトに追加しておくと、付け忘れを防げます:

```json
{
    "scripts": {
        "cs":     "php-cs-fixer check --diff --allow-risky=yes",
        "cs:fix": "php-cs-fixer fix --allow-risky=yes"
    }
}
```

`--allow-risky=yes` を省略すると、スタイル違反がない場合でもコマンドがエラー終了します。

## データベース動作の検証

データベースアダプターのテストは、デフォルトで SQLite を使用し、標準のチェックの一部として実行されます。

サービスデータベースに対して動作を確認する必要がある場合のみ MySQL 検証を使用します:

```bash
docker compose up -d mysql
docker compose run --rm app composer test:database:mysql
```

データベース戦略は `docs/development/test-database-strategy.md` にあります。

## 引き継ぎチェックリスト

クライアントスタイルのプロジェクトを引き渡す前に確認します:

- `README.md` がスターターだけでなくプロジェクトを説明している。
- `docs/openapi/openapi.yaml` が実際に提供している JSON の動作と一致している。
- Swagger UI がローカルで読み込まれる。
- 新しいエンドポイントにランタイムテストと OpenAPI 例がある。
- 保護されたルートについて、必要な認証情報がシークレット値を公開せずに文書化されている。
- MCP ツールがある場合、文書化された API 境界のみを呼び出している。
- `docker compose run --rm app composer check` が通る。
- React スターターを引き継ぎに含める場合、フロントエンドチェックが通る。
- 先送りした作業が、`nene-origin/internal-docs/nene2/todo/current.md` またはプロジェクト固有のトラッカーで確認できる。

## 次に読むとよいドキュメント

- ドメインレイヤーポリシー: `docs/development/domain-layer.md`
- エンドポイントスキャフォールドワークフロー: `docs/development/endpoint-scaffold.md`
- ローカル MCP サーバーガイダンス: `docs/integrations/local-mcp-server.md`
- ローカル MCP クライアント設定: `docs/integrations/local-mcp-client-configuration.md`
- MCP ツールポリシー: `docs/integrations/mcp-tools.md`
- 認証境界: `docs/development/authentication-boundary.md`
- マシンクライアントスモークワークフロー: `docs/development/machine-client-smoke.md`
- データベーステスト戦略: `docs/development/test-database-strategy.md`
- リリースポリシー: `docs/development/release-v0.1.x-policy.md`
- 現在のマイルストーン: `docs/milestones/2026-05-client-delivery-hardening.md`
- GitHub Issue: `#150`
