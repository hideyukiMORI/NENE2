# MCP ツールを追加する

このガイドでは、NENE2 アプリケーションの API エンドポイントを MCP ツールとして公開し、AI アシスタント（Claude、Cursor など）が Model Context Protocol 経由で API を呼び出せるようにする方法を説明します。

**前提条件**: 1 つ以上のルートと `docs/openapi/openapi.yaml` ファイルを備えた、動作する NENE2 アプリケーションがあること。まだの場合は [カスタムルートを追加する](./add-custom-route.md) から始めてください。

---

## 概要

NENE2 はローカル MCP サーバー（`LocalMcpServer`）を提供します。このサーバーは JSON-RPC MCP メッセージを API への HTTP 呼び出しに変換します。ツールカタログ（`docs/mcp/tools.json`）は、どのエンドポイントを MCP ツールとして公開するかと、各ツールの安全性レベルを宣言します。

```
AI アシスタント → JSON-RPC (stdio) → LocalMcpServer → HTTP → NENE2 アプリ
```

カタログは `composer mcp` で OpenAPI スペックと照合して検証されます。

---

## 1. バリデータースクリプトを追加する

`composer.json` に追加します:

```json
{
  "require-dev": {
    "symfony/yaml": "^7.0"
  },
  "scripts": {
    "mcp": "php vendor/hideyukimori/nene2/tools/validate-mcp-tools.php --root=."
  }
}
```

dev 依存をインストールします:

```bash
composer require --dev symfony/yaml
```

---

## 2. ツールカタログを作成する

`docs/mcp/tools.json` を作成します。`tools` の各エントリが 1 つの API エンドポイントに対応します。

```json
{
  "version": 1,
  "source": "docs/openapi/openapi.yaml",
  "tools": [
    {
      "name": "listNotes",
      "title": "ノート一覧",
      "description": "データベースから全ノートを返します。",
      "safety": "read",
      "source": {
        "type": "openapi",
        "operationId": "listNotes",
        "method": "GET",
        "path": "/notes"
      },
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "limit":  { "type": "integer", "description": "返す最大件数。" },
          "offset": { "type": "integer", "description": "スキップする件数。" }
        }
      },
      "responseSchemaRef": "#/components/schemas/NoteListResponse"
    },
    {
      "name": "getNoteById",
      "title": "ノートを取得",
      "description": "ID を指定して単一のノートを返します。",
      "safety": "read",
      "source": {
        "type": "openapi",
        "operationId": "getNoteById",
        "method": "GET",
        "path": "/notes/{id}"
      },
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "required": ["id"],
        "properties": {
          "id": { "type": "integer", "description": "ノートの ID。" }
        }
      },
      "responseSchemaRef": "#/components/schemas/NoteResponse"
    }
  ]
}
```

### ツールフィールド

| フィールド | 必須 | 説明 |
|---|---|---|
| `name` | Yes | ユニークなキャメルケース識別子 |
| `title` | Yes | 人間向けラベル |
| `description` | Yes | AI アシスタントに目的を説明するテキスト |
| `safety` | Yes | `read` / `write` / `admin` / `destructive` |
| `source.operationId` | Yes | OpenAPI スペックの `operationId` と一致する必要あり |
| `source.method` | Yes | HTTP メソッド（大文字小文字不問、内部的に大文字で保存） |
| `source.path` | Yes | パスパラメーターを `{param}` 形式で含む URL パス |
| `inputSchema` | Yes | ツール引数の JSON Schema |
| `responseSchemaRef` | No | OpenAPI コンポーネントスキーマへの `$ref`、または `null` |

### 安全性レベル

| レベル | 意味 |
|---|---|
| `read` | 副作用なしで呼び出し可能（GET リクエスト） |
| `write` | データを作成または変更（POST / PUT / PATCH） |
| `admin` | 管理アクション — 慎重に使用 |
| `destructive` | データを永久削除 — 明示的な確認が必要 |

まず `read` ツールのみから始め、認証が整ったら `write` ツールを段階的に追加してください。

---

## 3. カタログを検証する

```bash
composer mcp
```

バリデーターは以下を検証します:

- 各ツールの `operationId` が OpenAPI スペックに存在する
- 各ツールのパスが OpenAPI パス定義と一致する
- `safety` フィールドが 4 つの許可された値のいずれかである
- `responseSchemaRef`（null でない場合）が実在するコンポーネントスキーマに解決される

MCP サーバーを起動する前にエラーをすべて修正してください。

---

## 4. 書き込みツールを追加する

書き込みツールは `POST`、`PUT`、`PATCH` のエンドポイントを呼び出します（`DELETE` には `destructive` を使います）。カタログへの追加方法は同じで、主な違いは `safety` レベル、HTTP メソッド、`inputSchema` です:

```json
{
  "name": "createNote",
  "title": "ノートを作成",
  "description": "新しいノートを作成します。",
  "safety": "write",
  "source": {
    "type": "openapi",
    "operationId": "createNote",
    "method": "POST",
    "path": "/notes"
  },
  "inputSchema": {
    "type": "object",
    "additionalProperties": false,
    "required": ["title", "content"],
    "properties": {
      "title":   { "type": "string", "description": "ノートのタイトル。" },
      "content": { "type": "string", "description": "ノートの本文。" }
    }
  },
  "responseSchemaRef": null
}
```

`LocalMcpServer` は、パスに現れる引数（例: `{id}`）を URL に埋め込み、残りの引数を JSON リクエストボディのフィールドとして送信します。

---

## 5. JWT で書き込みツールを保護する

`LocalMcpServer` は、`write`、`admin`、`destructive` ツールの呼び出しごとに Bearer 認証を要求します。サーバーの環境変数に `NENE2_LOCAL_JWT_SECRET` を設定します:

```dotenv
NENE2_LOCAL_JWT_SECRET=your-local-secret
```

この変数がない場合、書き込みツールの呼び出しは API に転送されず、MCP エラーが返ります。

アプリケーション側でも対応するエンドポイントを `BearerTokenMiddleware` で保護します:

```php
use Nene2\Auth\BearerTokenMiddleware;
use Nene2\Auth\LocalBearerTokenVerifier;

$secret = getenv('NENE2_LOCAL_JWT_SECRET') ?: null;

$authMiddleware = $secret !== null
    ? new BearerTokenMiddleware(
        $problemDetails,
        new LocalBearerTokenVerifier($secret),
        protectedPathPrefixes: ['/notes'],  // /notes と /notes/{id} はすべてのメソッドでトークンが必要
    )
    : null;

$app = (new RuntimeApplicationFactory(
    $psr17,
    $psr17,
    authMiddleware: $authMiddleware,
    routeRegistrars: [$registerRoutes],
))->create();
```

MCP サーバーは同じシークレットから自身のトークンを発行するため、起動時にそのシークレットを渡してください（ステップ 6 を参照）。

---

## 6. MCP サーバーを起動する

```bash
NENE2_LOCAL_API_BASE_URL=http://localhost:8200 \
NENE2_LOCAL_JWT_SECRET=your-local-secret \
php vendor/hideyukimori/nene2/tools/local-mcp-server.php
```

サーバーは MCP stdio トランスポートを使って `stdin` から読み取り `stdout` に書き込みます。

> Docker を使う場合は、サーバーをコンテナ内で実行し、ラッパースクリプト経由で公開します:
>
> ```bash
> #!/bin/bash
> docker compose run --rm -e NENE2_LOCAL_API_BASE_URL=http://app \
>   -e NENE2_LOCAL_JWT_SECRET=your-local-secret \
>   app php vendor/hideyukimori/nene2/tools/local-mcp-server.php
> ```

---

## 7. Claude Code または Claude Desktop を設定する

### Claude Code（プロジェクトルートの `.mcp.json`）

```json
{
  "mcpServers": {
    "my-app": {
      "command": "/path/to/my-app/mcp-server.sh"
    }
  }
}
```

### Claude Desktop (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "my-app": {
      "command": "bash",
      "args": ["/path/to/my-app/mcp-server.sh"]
    }
  }
}
```

Claude を再起動すると、カタログで宣言したツールが呼び出し可能なアクションとして表示されます。

---

## 8. MCP 層をテストする

`LocalMcpToolCatalog` を直接テストします。HTTP サーバーは不要です:

```php
use Nene2\Mcp\LocalMcpToolCatalog;

public function testListNotesToolIsPresent(): void
{
    $catalog = new LocalMcpToolCatalog(dirname(__DIR__) . '/docs/mcp/tools.json');

    $tool = $catalog->find('listNotes');

    self::assertNotNull($tool);
    self::assertSame('read', $tool['safety']);
    self::assertSame('GET', $tool['source']['method']);
    self::assertSame('/notes', $tool['source']['path']);
}

public function testCreateNoteToolIsWrite(): void
{
    $catalog = new LocalMcpToolCatalog(dirname(__DIR__) . '/docs/mcp/tools.json');

    $tool = $catalog->find('createNote');

    self::assertNotNull($tool);
    self::assertSame('write', $tool['safety']);
}
```

---

## パスパラメーターの埋め込み

`LocalMcpServer` は、入力スキーマのプロパティのうち、名前がパス内に `{name}` プレースホルダーとして現れるものを URL に埋め込みます。パスに現れないプロパティは、クエリパラメーター（GET）または JSON ボディのフィールド（POST / PUT / PATCH）として送信されます。

例: パスが `/notes/{id}` で、`inputSchema` に `"id": { "type": "integer" }` プロパティがある場合、`{ "id": 42 }` を指定した呼び出しは `GET /notes/42` になります。

---

## 設計上の注意

- `LocalMcpServer` と `LocalMcpToolCatalog` は MCP 仕様に追従します。MCP プロトコルに破壊的変更が入った場合、NENE2 はそれに対応し、API 安定性ルールの例外として文書化します（ADR 0009 のセクション 5 を参照）。
- カタログは、意図的に OpenAPI スペックから分離されています。これにより、デフォルトで AI ツールに公開される API エンドポイントはありません。公開するものを明示的に選択します。
- `safety: "read"` のツールは、認証を必要としません。公開 GET エンドポイントを MCP ツールとして登録する前に、機密データを露出していないことを確認してください。

---

## 次のステップ

- [JWT 認証を追加する](./add-jwt-authentication.md) — 書き込みツールのエンドポイントを保護する
- [レート制限を追加する](./add-rate-limiting.md) — AI アシスタントによる API への過剰なリクエストを防ぐ
- [ヘルスチェックを追加する](./add-health-check.md) — `getHealth` ツールは最初に用意する標準的な MCP ツール
