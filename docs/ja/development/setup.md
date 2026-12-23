# ローカルセットアップガイド

このガイドでは、NENE2 をクローンしてから API を起動するまでのローカルセットアップ手順を説明します。

## 前提条件

- [Docker Desktop](https://www.docker.com/products/docker-desktop/)（または Docker Engine + Compose プラグイン）
- Git

ホスト側への PHP・MySQL のインストールは不要です。バックエンドのランタイム依存関係はすべて Docker 内で動作します。ホスト側に Node.js が必要になるのは、オプションのフロントエンドをセットアップする場合だけです。

## 1. クローンと設定

```bash
git clone https://github.com/hideyukiMORI/NENE2.git
cd NENE2
cp .env.example .env
```

`.env` を開いて必要に応じて値を調整します。デフォルト値のままでローカル開発は動作します。

主な環境変数:

| 変数 | デフォルト | 用途 |
|---|---|---|
| `APP_ENV` | `local` | 実行環境 |
| `NENE2_MACHINE_API_KEY` | _（空）_     | ローカル開発ではマシンクライアント認証を無効にするため空のままにする |
| `DB_ADAPTER` | `mysql` | `sqlite` または `mysql` |
| `DB_HOST` | `127.0.0.1` | ホスト側のデフォルト。`app` コンテナ内から MySQL に接続する場合は `mysql`（Docker Compose のサービス名）に設定 |

## 2. ビルドとインストール

```bash
docker compose build
docker compose run --rm app composer install
```

## 3. バックエンドチェックの実行

```bash
docker compose run --rm app composer check
```

PHPUnit・PHPStan・PHP-CS-Fixer・OpenAPI バリデーション・MCP カタログバリデーション・適合性チェック・バージョンチェックを順番に実行します。クリーンなクローン直後はすべてパスするはずです。

## 4. Web サーバーの起動

```bash
docker compose up -d app
```

動作確認:

```bash
curl -i http://localhost:8200/health
```

期待されるレスポンス:

```json
{"status":"ok","service":"NENE2"}
```

その他の便利なローカルエンドポイント:

| URL | 説明 |
|---|---|
| `http://localhost:8200/` | フレームワーク情報 |
| `http://localhost:8200/health` | ヘルスチェック |
| `http://localhost:8200/examples/ping` | Ping サンプル |
| `http://localhost:8200/examples/notes/{id}` | Note 取得（DB が必要） |
| `http://localhost:8200/openapi.php`         | 生の OpenAPI YAML    |
| `http://localhost:8200/docs/` | Swagger UI |

## 5. サーバーの停止

```bash
docker compose down
```

## オプション: MySQL データベースのセットアップ

デフォルトのテストスイートは SQLite インメモリを使用します。MySQL アダプターの動作確認や実際のデータベースサービスに対する書き込みスモークテストを行う場合:

```bash
docker compose up -d mysql
docker compose run --rm app composer migrations:migrate
docker compose run --rm app composer test:database:mysql
```

SQLite と MySQL の比較については `docs/development/docker.md` を参照してください。

## オプション: マシンクライアント認証

`/machine/health` エンドポイントには API キーが必要です。ローカルでテストするには:

1. `.env` に `NENE2_MACHINE_API_KEY=local-dev-key` を設定する。
2. アプリサービスを再起動する: `docker compose up -d app`
3. 保護されたエンドポイントを呼び出す:

```bash
curl -i -H 'X-NENE2-API-Key: local-dev-key' http://localhost:8200/machine/health
```

マシンクライアントのスモークワークフロー全体は `docs/development/machine-client-smoke.md` を参照してください。

## オプション: フロントエンドのセットアップ

```bash
npm install --prefix frontend
npm run dev --prefix frontend
```

フロントエンド開発サーバーは API コールを `app` コンテナにプロキシします。詳細は `docs/development/frontend-integration.md` を参照してください。

## オプション: ローカル MCP サーバー

```bash
docker compose run --rm -e NENE2_LOCAL_API_BASE_URL=http://app app php tools/local-mcp-server.php
```

MCP クライアントの設定については `docs/integrations/local-mcp-server.md` を参照してください。

## オプション: ログでリクエスト ID を確認する

リクエストごとに `X-Request-Id` が割り当てられ、レスポンスヘッダーで返されるほか、Monolog の全ログレコードに `extra.request_id` として付与されます。動作確認の手順:

1. アプリを起動する: `docker compose up -d app`
2. リクエストを送信する:
   ```bash
   curl -i http://localhost:8200/health
   # レスポンスヘッダーの X-Request-Id を確認する
   ```
3. 構造化ログの出力を確認する:
   ```bash
   docker compose logs app
   # 各 JSON ログ行に "extra":{"request_id":"<id>"} が含まれる
   ```

独自の ID を指定することもできます:
```bash
curl -i -H 'X-Request-Id: my-trace-id' http://localhost:8200/health
# 同じ ID がレスポンスヘッダーと docker compose logs の両方に現れる
```

## トラブルシューティング

**クリーンなクローン後に `composer check` が失敗する**
先に `docker compose run --rm app composer install` を実行してください。`vendor/` ディレクトリはリポジトリにコミットされていません。

**ポート 8200 がすでに使用中**
使用中のプロセスを停止するか、`compose.yaml` のポートマッピングを変更します:
```yaml
ports:
  - "8201:80"   # 8201 を代わりに使用する
```

**マイグレーション実行時に MySQL 接続が拒否される**
`docker compose up -d mysql` 後、`mysql` コンテナの準備が整うまで数秒かかります。少し待ってからリトライしてください。

**`DB_HOST` のデフォルトは `127.0.0.1` だが、Docker 内で接続が拒否される**
`.env.example` はホスト側での実行用に `DB_HOST=127.0.0.1` を設定しています。`app` コンテナ内では `.env` で `DB_HOST` が設定されていない場合に限り `compose.yaml` が `DB_HOST=mysql` を注入するため、`docker compose up` を使う場合は、`.env` がこの値を `127.0.0.1` に上書きしていないか確認してください。
