# ハウツー: JSON マージパッチと ETag 競合検出

**FT178 — patchlog**

このガイドでは、ETag による楽観的ロック、不変フィールドの保護、V.php の統合を備えた PATCH（RFC 7396 JSON マージパッチ）と PUT のセマンティクスを実装する方法を示します。

---

## PUT の問題点

`PUT` はリソース全体を置き換えます。クライアントは変更していないフィールドも含めてすべてのフィールドを送信する必要があります。これにより、次の問題が生じます:

- **競合状態**: 2 つのクライアントがどちらもバージョン 1 を読み取って PUT を送信すると、後から書き込んだ方が優先され、もう一方の変更は気づかれないまま破棄される。
- **帯域幅の無駄**: 1 フィールドだけの変更でもフルペイロードが必要。
- **権限の混乱**: クライアントは、自分が所有していないフィールドまで書き込まなければならない。

**JSON マージパッチ（RFC 7396）** を使った `PATCH` が後の 2 つを解決し、`ETag` / `If-Match` が PATCH と PUT の両方の競合状態を解決します。

---

## JSON マージパッチのセマンティクス（RFC 7396）

パッチドキュメントはシンプルなルールで変更を記述します:

| パッチ値 | 意味 |
|---------|------|
| `"new value"` | フィールドをこの値に設定する |
| `null` | フィールドをリセットする（削除またはデフォルトに戻す） |
| _（キーなし）_ | フィールドを変更しない                                 |

```json
// PATCH 前のドキュメント:
{ "title": "Hello", "body": "World", "status": "draft" }

// PATCH ボディ:
{ "title": "Goodbye", "status": null }

// 結果:
{ "title": "Goodbye", "body": "World", "status": "draft" }
//                              ^^^^^     ^^^^^^^^^^^^^^
//                              変更なし    null → デフォルトにリセット
```

### 不変フィールド

一部のフィールドは、PATCH や PUT で変更できないようにする必要があります:

```php
private const array IMMUTABLE_FIELDS = ['id', 'owner_id', 'version', 'created_at', 'updated_at'];

$violations = array_intersect(array_keys($body), self::IMMUTABLE_FIELDS);

if ($violations !== []) {
    return $this->responseFactory->create(
        ['error' => 'Fields are immutable: ' . implode(', ', $violations)],
        422,
    );
}
```

### 空の PATCH は有効（ノーオペレーション）

RFC 7396 §3 は空のパッチ `{}` を明示的に許可しています:

```php
// $patch にキーなし → UPDATE をスキップ、現在のドキュメントをそのまま返す
if ($patch === []) {
    return $doc;  // ノーオペレーション; バージョンはインクリメントされない
}
```

---

## 楽観的ロックのための ETag と If-Match

### ETag フォーマット

```php
public function etag(): string
{
    return sprintf('"doc-%d-%d"', $this->id, $this->version);
    // 例: "doc-42-7"
}
```

すべての GET/PATCH/PUT レスポンスで `ETag` を返してください:

```php
return $this->responseFactory->create($doc->toArray())
    ->withHeader('ETag', $doc->etag());
```

### 競合検出

```php
$ifMatch = $request->getHeaderLine('If-Match');

if ($ifMatch !== '' && $ifMatch !== $doc->etag()) {
    return $this->responseFactory->create(
        ['error' => 'Version conflict. Fetch the document and retry.'],
        412,  // Precondition Failed
    );
}
```

**If-Match なし**: 競合チェックなしで更新（最後の書き込みが優先される）。
**If-Match あり、一致**: 安全な並行更新。
**If-Match あり、古い**: 412 — クライアントは再フェッチしてリトライする必要があります。

### SQL でのバージョンインクリメント

データベースを使ってアトミックにバージョンをインクリメントしてください:

```sql
UPDATE documents
SET title = ?, version = version + 1, updated_at = ?
WHERE id = ? AND version = ?
```

`WHERE version = ?` 句は DB レベルで楽観的ロックをダブルチェックし、読み取りと書き込みの間に並行書き込みが入り込むことを防ぎます。

---

## V.php 統合

FT178 は `Nene2\Validation\V` を共有ユーティリティとして使用する最初の FT です:

```php
// クエリパラメーター
$page  = V::queryInt($params, 'page', 1, PHP_INT_MAX, 1);
$limit = V::queryInt($params, 'limit', 1, 50, 20);

// Auth ヘッダー
$ownerId = V::userId($request->getHeaderLine('X-User-Id'));

// 文字列フィールド（明示的な長さ制限付き）
$title = V::str($body['title'] ?? null, 200);

// Enum バリデーション
$status = V::enum($body['status'] ?? null, DocumentStatus::class);
```

### オプションボディフィールドの `?? ''` トラップ

```php
// ❌ 間違い — 長すぎる入力での V::str null 返却をバイパスする
$text = V::str($body['body'] ?? null, 10000) ?? '';

// ✅ 正しい — 存在する場合はバリデーション、不在の場合はデフォルト
$rawText = $body['body'] ?? null;
if ($rawText !== null) {
    $text = V::str($rawText, 10000);
    if ($text === null) {
        return $this->responseFactory->create(['error' => 'body too long'], 422);
    }
} else {
    $text = '';
}
```

`V::str(null, ...)` は `null` が文字列でないため `null` を返します。
`V::str(too_long_string, 10000)` も `null` を返します。
`?? ''` を使うと、どちらのケースも空文字列になってしまい、長すぎる入力がエラーにならずに受け入れられます。

---

## ルートパラメーター抽出

NENE2 Router はパスパラメーターを個別のリクエスト属性としてではなく、`nene2.route.parameters` 属性に保存します:

```php
// ❌ 間違い
$id = $request->getAttribute('id');  // パスパラメーターは常に null

// ✅ 正しい
$id = Router::param($request, 'id');  // nene2.route.parameters から読み取る
```

---

## アタックチェックリスト（ATK-01 〜 ATK-12）

| # | テスト | 期待値 |
|---|------|--------|
| ATK-01 | PATCH `{"id": 999}` | 422 — 不変フィールド |
| ATK-02 | PATCH `{"owner_id": 99}` | 422 — 不変フィールド |
| ATK-03 | PATCH `{"version": 999}` | 422 — 不変フィールド |
| ATK-04 | PATCH `{"title": 42}`（型の混同） | 422 — V::str が非文字列を拒否 |
| ATK-05 | 非オーナーによる PATCH | 404 — IDOR 保護 |
| ATK-06 | 古い ETag の If-Match | 412 — 楽観的ロック競合 |
| ATK-07 | 必須 title が欠けた PUT | 422 |
| ATK-08 | 空の PATCH `{}` | 200 — 有効なノーオペレーション（RFC 7396 §3） |
| ATK-09 | PATCH `{"status": null}` | 200 — デフォルト `draft` にリセット |
| ATK-10 | PATCH `{"status": 2}`（型の混同） | 422 — V::enum が非文字列を拒否 |
| ATK-11 | PATCH `{"__proto__": {...}}` | 200 — 未知のキーは無視、クラッシュなし |
| ATK-12 | `?limit=999999`、`?page=-1`、20 桁のオーバーフロー | 422 — V::queryInt ガード |
