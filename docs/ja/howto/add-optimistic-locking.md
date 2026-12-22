# 楽観的同時実行制御（ETag / If-Match）を追加する方法

楽観的ロックは**ロストアップデート問題**を防止します: 2 つのクライアントが同じリソースを読み取ってそれぞれ変更し、後の書き込みが先の書き込みを気付かれないまま上書きしてしまう問題です。

NENE2 は書き込み側（PUT、PATCH、DELETE）に `ConditionalWriteHelper`、読み取り側（GET → 304 Not Modified）に `ConditionalGetHelper` を提供しています。

---

## 1. スキーマにバージョンカウンターを追加する

```sql
CREATE TABLE documents (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    title      TEXT    NOT NULL,
    version    INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT    NOT NULL
);
```

---

## 2. すべての GET と書き込みレスポンスで ETag を返す

バージョン番号をシンプルでデバッグしやすい ETag として使用します:

```php
private function etag(int $version): string
{
    return '"v' . $version . '"';
}

// GET ハンドラーで:
return $this->json->create($doc->toArray())
    ->withHeader('ETag', $this->etag($doc->version));

// POST（作成）ハンドラーで:
return $this->json->create($doc->toArray(), 201)
    ->withHeader('ETag', $this->etag($doc->version));
```

---

## 3. PUT / PATCH / DELETE で `If-Match` を確認する

```php
use Nene2\Http\ConditionalWriteHelper;

private function update(ServerRequestInterface $request): ResponseInterface
{
    $id  = $this->resolveId($request);
    $doc = $this->repo->findById($id);
    if ($doc === null) {
        return $this->problems->create($request, 'not-found', 'Not Found', 404, '');
    }

    $block = ConditionalWriteHelper::check($request, $this->problems, $this->etag($doc->version));
    if ($block !== null) {
        return $block; // 412 Precondition Failed または 428 Precondition Required
    }

    // ETag が一致 — 書き込みは安全
    $updated = $this->repo->updateIfMatch($id, /* 新しい値 */, $doc->version);
    if ($updated === null) {
        // 確認後の同時変更
        return $this->problems->create($request, 'precondition-failed', 'Precondition Failed', 412, '');
    }
    return $this->json->create($updated->toArray())
        ->withHeader('ETag', $this->etag($updated->version));
}
```

### `ConditionalWriteHelper::check()` が返すステータスコード

| `If-Match` ヘッダー | サーバー ETag | 結果 |
|-------------------|-------------|--------|
| 存在しない | 任意 | **428** Precondition Required（ヘッダーは必須） |
| `*` | 任意 | **null** — 通過（ワイルドカード、任意のバージョン） |
| `"v3"` | `"v3"` | **null** — 通過（完全一致） |
| `"v2"` | `"v3"` | **412** Precondition Failed（古いバージョン） |

`If-Match` をオプションにするには `require: false` を渡します:

```php
ConditionalWriteHelper::check($request, $this->problems, $etag, require: false);
```

---

## 4. リポジトリで条件付き UPDATE を使用する

```php
public function updateIfMatch(int $id, string $title, int $expectedVersion): ?Document
{
    $newVer  = $expectedVersion + 1;
    $now     = (new \DateTimeImmutable('now', new \DateTimeZone('UTC')))->format('Y-m-d\TH:i:s\Z');
    $updated = $this->db->execute(
        'UPDATE documents SET title = ?, version = ?, updated_at = ? WHERE id = ? AND version = ?',
        [$title, $newVer, $now, $id, $expectedVersion],
    );

    if ($updated === 0) {
        return null; // バージョン不一致またはリソースが存在しない
    }
    return new Document($id, $title, $newVer, $now);
}
```

`WHERE version = ?` 句が、同時書き込みに対するデータベースレベルのガードです。行のバージョンがすでに同時書き込みによって進んでいた場合、`execute()` は `0`（更新行なし）を返し、呼び出し元はこの場合も 412 レスポンスを返せます。

---

## 5. ロストアップデートシナリオをテストする

```php
public function testLostUpdatePrevented(): void
{
    $id = $this->decode($this->create('Original'))['id'];

    // Alice がバージョン 1 を読み取り更新する → バージョンが 2 になる
    $this->req('PUT', '/documents/' . $id, ['title' => "Alice's edit"], '"v1"');

    // Bob が古い v1 ETag で更新しようとする → 失敗しなければならない
    $bob = $this->req('PUT', '/documents/' . $id, ['title' => "Bob's edit"], '"v1"');
    self::assertSame(412, $bob->getStatusCode());

    // Alice の更新が保持される
    $final = $this->decode($this->req('GET', '/documents/' . $id));
    self::assertSame("Alice's edit", $final['title']);
    self::assertSame(2, $final['version']);
}
```

---

## 注意事項

- **ETag フォーマット**: `"v{version}"`（整数ベース）はシンプルで、テストでも値を予測しやすい形式です。コンテンツハッシュ ETag（`'"' . md5($body) . '"'`）はコンテンツアドレス可能なリソースにはより堅牢ですが、ハッシュを事前計算しないとテストで予測しにくくなります。
- **ワイルドカード `If-Match: *`**: RFC 9110 では `*` は「リソースが現在の表現を持つ場合に成功する」、つまりリソースが存在することを意味します。バージョンを知らずに「存在する場合は更新」したい場合に便利です。リソースが存在しない場合は、呼び出し元はこれまでどおり 404 を返す必要があります。
- **428 Precondition Required**（RFC 6585 §3）: `If-Match` が必要だが存在しない場合の正しいステータスです。400 や 422 の代わりにこれを使用してください — リクエストは適切な形式ですが、前提条件が欠けています。
- **TOCTOU ウィンドウ**: `findById()` + 条件付き UPDATE パターンには、複数の接続が同時に書き込めるデータベースでは短いレースウィンドウがあります。SQLite では書き込みが直列化されるため、これは無害です。同時アクセスの多い PostgreSQL では、両方の操作を `SERIALIZABLE` トランザクションでラップしてください。
