# Problem Details 型

NENE2 はすべてのエラーレスポンスを `application/problem+json` で返します（[RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) 準拠）。
すべてのエラーレスポンスには `type`（URI）、`title`、`status`、`instance` フィールドが含まれ、通常は `detail` フィールドも含まれます。

## 型カタログ

| `type` | HTTP ステータス | `title` | 発生元 |
|---|---|---|---|
| `…/not-found`             | 404             | Not Found             | ルートが見つからない、または指定した id の Note・Tag が存在しない            |
| `…/method-not-allowed` | 405 | Method Not Allowed | 既知のルートに対する、許可されていない HTTP メソッド（`Allow` ヘッダーに有効なメソッドを列挙） |
| `…/invalid-json` | 400 | Invalid JSON | リクエストボディが空、構文的に無効、または JSON オブジェクトでない |
| `…/validation-failed` | 422 | Validation Failed | リクエストボディが無効、または必須フィールドが欠落 |
| `…/unauthorized`          | 401             | Unauthorized          | 保護されたエンドポイントで Bearer トークンまたは API キーが欠落または無効    |
| `…/too-many-requests` | 429 | Too Many Requests | レート制限超過（`ThrottleMiddleware`）、`Retry-After` ヘッダーあり |
| `…/payload-too-large` | 413 | Payload Too Large | リクエストボディが設定されたサイズ上限を超えている |
| `…/internal-server-error` | 500 | Internal Server Error | 未処理例外（詳細はクライアントに公開されない） |

ベース URI プレフィックス: `https://nene2.dev/problems/`

## レスポンス例

**404 Not Found:**

```json
{
  "type": "https://nene2.dev/problems/not-found",
  "title": "Not Found",
  "status": 404,
  "detail": "The requested resource was not found.",
  "instance": "/examples/notes/99"
}
```

**422 Validation Failed:**

```json
{
  "type": "https://nene2.dev/problems/validation-failed",
  "title": "Validation Failed",
  "status": 422,
  "detail": "The request contains invalid values.",
  "instance": "/examples/notes",
  "errors": [
    { "field": "title", "message": "Title must not be empty.", "code": "required" }
  ]
}
```

**400 Invalid JSON:**

```json
{
  "type": "https://nene2.dev/problems/invalid-json",
  "title": "Invalid JSON",
  "status": 400,
  "detail": "Request body must be a JSON object, got array.",
  "instance": "/examples/notes"
}
```

**405 Method Not Allowed:**

```json
{
  "type": "https://nene2.dev/problems/method-not-allowed",
  "title": "Method Not Allowed",
  "status": 405,
  "detail": "The requested resource does not support this HTTP method.",
  "instance": "/examples/notes"
}
```

**429 Too Many Requests:**

```json
{
  "type": "https://nene2.dev/problems/too-many-requests",
  "title": "Too Many Requests",
  "status": 429,
  "detail": "Rate limit exceeded. Try again in 42 seconds.",
  "instance": "/examples/notes"
}
```

## カスタム型の追加

1. ドメイン例外クラスを作成します（例: `ProductNotFoundException`）。
2. `DomainExceptionHandlerInterface` を実装し、`ProblemDetailsResponseFactory::create()` に型スラッグを渡します。
3. `RuntimeApplicationFactory` の `domainExceptionHandlers` 引数でハンドラーを登録します。

具体的な実装例は `NoteNotFoundExceptionHandler` および `TagNotFoundExceptionHandler` を参照してください。
