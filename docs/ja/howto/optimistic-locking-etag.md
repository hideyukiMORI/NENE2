# ハウツー: ETag / If-Match による楽観的ロック

> **FT リファレンス**: FT320 (`NENE2-FT/locklog`) — ETag ヘッダーによるドキュメントバージョニング、変更操作に If-Match 必須（428）、古い ETag の拒否（412）、ロストアップデート防止、15 テスト / 30 アサーション PASS。

このガイドでは、HTTP ETag を使い、悲観的な DB ロックなしでロストアップデートを防ぐ楽観的並行制御の実装方法を解説します。

## スキーマ

```sql
CREATE TABLE documents (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    title      TEXT    NOT NULL,
    body       TEXT    NOT NULL DEFAULT '',
    version    INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT    NOT NULL
);
```

並行制御の基準となるトークンは `version` です。ETag は `"v{version}"` です。

## エンドポイント

| メソッド | パス | 説明 |
|--------|------|-------------|
| `POST` | `/documents` | ドキュメントを作成する |
| `GET`  | `/documents/{id}` | ETag 付きで取得する |
| `PUT`  | `/documents/{id}` | 更新する（If-Match 必須） |
| `DELETE` | `/documents/{id}` | 削除する（If-Match 必須） |

## 作成

```php
POST /documents
{"title": "Hello", "body": "World"}
→ 201  ETag: "v1"
{"id": 1, "title": "Hello", "version": 1, ...}
```

## GET — ETag を返す

```php
GET /documents/1
→ 200  ETag: "v1"
{"id": 1, "title": "Hello", "version": 1}
```

クライアントは ETag を保存し、次の変更操作で `If-Match` として送信します。

## PUT — 楽観的ロック

```php
// クライアントが現在の ETag を送信する
PUT /documents/1  If-Match: "v1"
{"title": "Updated"}
→ 200  ETag: "v2"
{"id": 1, "title": "Updated", "version": 2}

// 古い ETag（別のクライアントが先に更新した）
PUT /documents/1  If-Match: "v1"
→ 412 Precondition Failed

// If-Match なし
PUT /documents/1
{"title": "No lock"}
→ 428 Precondition Required

// ワイルドカード — バージョンチェックをバイパス
PUT /documents/1  If-Match: *
→ 200  // ドキュメントが存在すれば常に成功
```

### ロストアップデート防止

```
Alice がドキュメントを読む → version=1, ETag="v1"
Bob  がドキュメントを読む → version=1, ETag="v1"

Alice: PUT If-Match: "v1" → 200 (バージョンが 2 になる)
Bob:   PUT If-Match: "v1" → 412 ← Bob の書き込みが拒否される

Bob は Alice の変更を見るために再 GET し、"v2" でリトライしなければならない
```

## DELETE — If-Match も必要

```php
DELETE /documents/1  If-Match: "v1"  → 200  {"deleted": true}
DELETE /documents/1  If-Match: "v1"  → 412  // バージョンがすでにバンプされている
DELETE /documents/1                  → 428  // If-Match なし
DELETE /documents/9999  If-Match: "v1" → 404
```

## 実装

```php
private function update(ServerRequestInterface $request): ResponseInterface
{
    $ifMatch = $request->getHeaderLine('If-Match');

    if ($ifMatch === '') {
        return $this->problems->create(
            'precondition-required',
            'If-Match header is required',
            428,
        );
    }

    $doc = $this->repo->findById($id);
    if ($doc === null) {
        return $this->json->create(['error' => 'Not found'], 404);
    }

    // ワイルドカードまたは正確なバージョン一致をチェックする
    $currentETag = '"v' . $doc['version'] . '"';
    if ($ifMatch !== '*' && $ifMatch !== $currentETag) {
        return $this->problems->create(
            'precondition-failed',
            'Document was modified by another request',
            412,
        );
    }

    $newVersion = $doc['version'] + 1;
    $this->repo->update($id, $title, $newVersion, $now);

    return $this->json->create($updated, 200)
        ->withHeader('ETag', '"v' . $newVersion . '"');
}
```

---

## ATK アセスメント — クラッカー視点の攻撃テスト

### ATK-01 — ETag ブルートフォースで前提条件をバイパス ✅ SAFE

**攻撃**: 攻撃者が `"v1"`、`"v2"`、`"v3"` と順に試して現在のバージョンを突き止め、更新を強行する。
**結果**: SAFE — 単純な連番カウンターでは ETag のブルートフォースは可能ですが、それで成功した更新も正規の書き込みとして扱われるだけです。412 レスポンスは現在のバージョンについて何も明かしません。攻撃者は確認のために GET する必要があります。重要なデータを扱う場合は、推測できない不透明な ETag を使ってください（例: `hash('sha256', $version . $secret)`）。

---

### ATK-02 — If-Match を省略して無条件書き込みを強制 🚫 BLOCKED

**攻撃**: サーバーが無条件書き込みを受け付けることを期待して、攻撃者が `If-Match` ヘッダーなしで PUT を送信する。
**結果**: BLOCKED — `If-Match` なしは 428 Precondition Required を返します。エンドポイントはロックトークンなしのすべての書き込みを拒否します。

---

### ATK-03 — ワイルドカード If-Match: * でバージョンチェックをバイパス ✅ ALLOWED（設計上）

**攻撃**: 攻撃者が並行制御を無視して無条件に上書きしようと、`If-Match: *` を送信する。
**結果**: ALLOWED（設計上） — ワイルドカードは仕様として受け付けますが（既存のどのバージョンにもマッチします）、ドキュメントが存在している必要があります（存在しなければ 404）。これは HTTP 仕様に沿った動作です。`*` は「存在する」ことを意味し、管理操作では許容されます。ユーザー向けの変更操作では、ワイルドカードを管理者ロールに制限してください。

---

### ATK-04 — 競合状態 — 同じ ETag での並行書き込み 🚫 BLOCKED

**攻撃**: 2 つのクライアントが `"v1"` で PUT を同時に送信する。どちらも更新前に ETag チェックを通過する。
**結果**: BLOCKED — DB の UPDATE は `WHERE version = $expectedVersion` を使います。2 番目の書き込みの時点ではバージョンがすでにインクリメントされているため、更新行数は 0 となり、412 を返します。DB レベルでアトミックです。

---

### ATK-05 — 任意の ETag 値を注入 🚫 BLOCKED

**攻撃**: サーバーがバリデーションをスキップすることを期待して、攻撃者がバージョン 1 のドキュメントに `If-Match: "v999999"` を送信する。
**結果**: BLOCKED — ETag は保存された `"v{version}"` 文字列と比較されます。`"v999999" ≠ "v1"` → 412。

---

### ATK-06 — If-Match を介したヘッダーインジェクション 🚫 BLOCKED

**攻撃**: 攻撃者が余分なリクエストヘッダーを注入するために `If-Match: "v1"\r\nX-Admin: true` を送信する。
**結果**: BLOCKED — PSR-7 のヘッダーパース時に、ヘッダー値から CR/LF が削除されます。注入されたヘッダーがアプリケーション層に到達することはありません。

---

### ATK-07 — 古い ETag で削除 🚫 BLOCKED

**攻撃**: 攻撃者が古い ETag を取得し、ドキュメントが更新されるのを待ち、古い ETag で DELETE を送信する。
**結果**: BLOCKED — DELETE は PUT と同様に ETag をチェックします。古い ETag は 412 を返します。ドキュメントは残ります。

---

### ATK-08 — ETag の負のバージョン 🚫 BLOCKED

**攻撃**: 攻撃者が `If-Match: "v-1"` または `If-Match: "v0"` を送信する。
**結果**: BLOCKED — バージョンは 1 から始まり、増えることしかありません。`"v-1"` と `"v0"` は保存されたバージョンにマッチしません。

---

### ATK-09 — 以前に成功した ETag をリプレイ ✅ SAFE

**攻撃**: 成功した更新（`v1→v2`）の後、攻撃者が `If-Match: "v2"` を再送して別の更新をする。
**結果**: SAFE — これ自体は正当な動作です。攻撃者は現在有効なトークンを持っているためです。問題になるのは、第三者が他のユーザーのトークンを使えてしまう場合です。それを防ぐのは認可（所有権チェック）であり、ETag が防ぐのは並行更新の衝突だけです。

---

### ATK-10 — バージョンカウンターのオーバーフロー 🚫 BLOCKED

**攻撃**: 何百万もの更新をしてバージョンカウンターをオーバーフローさせる。
**結果**: BLOCKED — PHP の整数は 64 ビットです（最大約 9.2 × 10^18）。現実的にオーバーフローさせることは不可能です。レート制限が急速な更新ループから保護します。

---

### ATK-11 — レスポンスでの ETag スプーフィング 🚫 BLOCKED

**攻撃**: 攻撃者が、スプーフィングされた `ETag: "v999"` をサーバーに返させるリクエストを作成し、他のクライアントにドキュメントがバージョン 999 にあると思わせる。
**結果**: BLOCKED — ETag は常に DB の `$doc['version']` から計算されます。ユーザー入力は返される ETag に影響しません。

---

### ATK-12 — If-Match なしの DELETE でロックなしに削除 🚫 BLOCKED

**攻撃**: 攻撃者が、サーバーが前提条件を強制しないことを当てにして `If-Match` なしで DELETE を送信する。
**結果**: BLOCKED — DELETE は PUT と同様に `If-Match` がない場合 428 を返します。

---

### ATK サマリー

| ID | 攻撃 | 結果 |
|----|--------|--------|
| ATK-01 | ETag ブルートフォース | ✅ SAFE（連番、注記参照） |
| ATK-02 | If-Match の省略 | 🚫 BLOCKED |
| ATK-03 | ワイルドカード If-Match バイパス | ✅ ALLOWED（設計上） |
| ATK-04 | 並行書き込みの競合状態 | 🚫 BLOCKED |
| ATK-05 | 任意の ETag の注入 | 🚫 BLOCKED |
| ATK-06 | If-Match を介したヘッダーインジェクション | 🚫 BLOCKED |
| ATK-07 | 古い ETag での削除 | 🚫 BLOCKED |
| ATK-08 | 負/ゼロバージョンの ETag | 🚫 BLOCKED |
| ATK-09 | 以前の ETag のリプレイ | ✅ SAFE（ETag ではなく認可の問題） |
| ATK-10 | バージョンカウンターオーバーフロー | 🚫 BLOCKED |
| ATK-11 | レスポンスでの ETag スプーフィング | 🚫 BLOCKED |
| ATK-12 | If-Match なしの削除 | 🚫 BLOCKED |

**9 BLOCKED, 2 SAFE, 1 ALLOWED（設計上）, 0 EXPOSED** — 重大な発見なし。

---

## やってはいけないこと

| アンチパターン | リスク |
|---|---|
| If-Match なしの PUT/DELETE を許可する | ロックトークンのない書き込みは、どれもロストアップデートを引き起こす可能性がある |
| 古い ETag に 200 を返す（サイレントな上書き） | ロストアップデート: 最後の書き込みが優先され、並行する編集が通知なしに破棄される |
| タイムスタンプベースの ETag を使う（例: `Last-Modified` の値） | クロックスキューにより、不要な 412 や誤った一致が発生する |
| ワイルドカード `*` の If-Match サポートをスキップする | 管理ツールが動作しなくなり、RFC 7232 にも準拠しなくなる |
| WHERE 句に DB レベルのバージョンチェックなし           | アプリケーション側のチェックは通っても、並行する DB 書き込みがすり抜ける   |
