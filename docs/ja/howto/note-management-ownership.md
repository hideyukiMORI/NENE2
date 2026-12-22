# ハウツー: オーナーシップ付きノート管理

> **FT リファレンス**: FT240 (`NENE2-FT/noteslog`) — ノート管理 API
> **ATK**: FT240 — クラッカーマインド攻撃テスト（ATK-01 〜 ATK-12）

オーナースコープ付きの操作、`X-Auth-User` ヘッダーによるユーザー識別、`WHERE id = ? AND owner_id = ?` による IDOR 防止、省略されたフィールドの値を保持するフィールドマージ更新を備えたノート管理 API を実証します。

---

## ルート

| メソッド | パス | 説明 |
|--------|------|-------------|
| `POST` | `/notes` | ノートを作成する（`X-Auth-User` ヘッダーが必要） |
| `GET` | `/notes` | 呼び出し元が所有するノートを一覧表示する |
| `GET` | `/notes/{id}` | 単一ノートを取得する（存在しない、またはオーナーでない場合は 404） |
| `PUT` | `/notes/{id}` | ノートを更新する（フィールドマージ: 省略されたフィールドは保持される） |
| `DELETE` | `/notes/{id}` | ノートを削除する（存在しない、またはオーナーでない場合は 404） |

---

## `X-Auth-User` ヘッダーによる識別

この API は、最小限の `X-Auth-User` 文字列ヘッダーを呼び出し元の識別情報として使います:

```php
private function resolveAuthUser(ServerRequestInterface $request): ?string
{
    $userId = trim($request->getHeaderLine('X-Auth-User'));

    return $userId !== '' ? $userId : null;
}
```

`trim()` は前後の空白を取り除きます。トリム後に空になるヘッダーは `null` となり、`401 Unauthorized` が返されます。空でない文字列はすべて有効なユーザー ID として受け入れられ、トークンの検証は行われません。

これはデモ用に意図的に弱くしたものです。本番では、検証済みの JWT クレームまたは Cookie ベースのセッションに置き換えてください。

---

## IDOR 防止: `WHERE id = ? AND owner_id = ?`

特定のノートを扱うすべての操作は、クエリに `owner_id` を含めます:

```php
/**
 * 指定されたオーナーが所有する場合にのみノートを返す。
 * 「存在しない」と「オーナーが違う」のどちらでも null を返す — 呼び出し元はどちらの場合も 404 を返し、
 * IDOR による情報漏洩を防ぐ（リソースが存在するかどうかを明かさない）。
 */
public function findByIdAndOwner(int $id, string $ownerId): ?Note
{
    $row = $this->db->fetchOne(
        'SELECT * FROM notes WHERE id = ? AND owner_id = ?',
        [$id, $ownerId],
    );

    return $row !== null ? $this->hydrate($row) : null;
}
```

このメソッドは「存在しない」場合も「オーナーが違う」場合も `null` を返します。コントローラーはどちらの場合も同じ `404 Not Found` レスポンスを使います:

```php
$note = $this->repo->findByIdAndOwner($id, $authUser);

if ($note === null) {
    // 403 ではなく 404: リソースが存在するかどうかを明かさない（IDOR 防止）
    return $this->problems->create($request, 'not-found', 'Note Not Found', 404, '');
}
```

`403 Forbidden` を返すと、リソースが存在することを認めてしまいます。`404` を返す方式なら列挙攻撃を防げます。呼び出し元は、他のユーザーのノートについて何も知ることができません。

---

## フィールドマージ更新

`PUT /notes/{id}` は、リクエストボディで省略されたフィールドの既存値を保持します:

```php
$title    = isset($body['title']) && is_string($body['title']) ? trim($body['title']) : $note->title;
$noteBody = isset($body['body'])  && is_string($body['body'])  ? $body['body']        : $note->body;

$this->repo->update($id, $authUser, $title, $noteBody);
$updated = new Note($note->id, $note->ownerId, $title, $noteBody, $note->createdAt);
```

`title` だけが指定された場合、`body` は現在の値を保ちます。逆の場合も同様です。これは完全な置き換え（`PUT` のセマンティクス）とは異なり、`PATCH` に近い動作です。厳密な `PUT` のセマンティクスにするには、両方のフィールドを必須とし、どちらかが欠けている場合は `422` を返してください。

---

## スキーマ

```sql
CREATE TABLE IF NOT EXISTS notes (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id   TEXT    NOT NULL,
    title      TEXT    NOT NULL,
    body       TEXT    NOT NULL DEFAULT '',
    created_at TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notes_owner ON notes (owner_id);
```

`body` のデフォルトは `''` です。本文に NULL 許容カラムは使いません。`owner_id` は自由形式の文字列（`X-Auth-User` の値）で、users テーブルへの外部キーはありません。

---

## ATK — クラッカーマインド攻撃テスト（FT240）

### ATK-01 — `X-Auth-User` は容易に偽造できる

**攻撃**: ヘッダーに他のユーザーの ID を入れて送信し、そのユーザーになりすます。

```bash
curl -s -X GET http://localhost:8200/notes \
  -H 'X-Auth-User: alice'

curl -s -X GET http://localhost:8200/notes \
  -H 'X-Auth-User: bob'
```

**観察結果**: 各リクエストは、ヘッダーにあるユーザー ID が所有するノートを返します。ID 文字列を知っているか推測できれば、どの呼び出し元でも任意のユーザーになりすませます。

**判定**: **EXPOSED** — ヘッダーには、本人であることの暗号学的な証明がありません。本番の認証には、署名付き JWT トークンまたはセッション Cookie を使ってください。

---

### ATK-02 — `X-Auth-User` への改行インジェクション

**攻撃**: ヘッダー値に HTTP ヘッダーインジェクション用の文字（CR/LF）を埋め込む。

```
X-Auth-User: alice\r\nX-Injected: evil
```

**観察結果**: PSR-7（Nyholm）は無効なヘッダー文字を除去または拒否します。ヘッダー値はただの文字列であり、HTTP 層の CRLF インジェクションは、アプリケーションに届く前にサーバー（Swoole、Apache、Nginx）が処理します。`trim()` は前後の空白を取り除きますが、埋め込まれた制御文字に対する追加の防御にはなりません。

**判定**: 実際上は **BLOCKED** — HTTP サーバーが、不正な形式のヘッダーをアプリケーション層に届く前に拒否します。

---

### ATK-03 — IDOR: 他ユーザーのノートを読む

**攻撃**: 他のユーザーが所有するノートの ID を推測または列挙する。

```bash
curl -s http://localhost:8200/notes/1 -H 'X-Auth-User: bob'
# ノート 1 は alice が作成したもの
```

**観察結果**: `findByIdAndOwner(1, 'bob')` では `id = 1 AND owner_id = 'bob'` に一致する行が見つからない → `null` を返す → `404 Not Found`。Bob はノート 1 が存在するかどうかを判断できません。

**判定**: **BLOCKED** — オーナーシップでスコープしたクエリと 404 が IDOR を防ぎます。

---

### ATK-04 — title または body 経由の SQL インジェクション

**攻撃**: リクエストボディに SQL のメタ文字を埋め込む。

```json
{"title": "'; DROP TABLE notes; --", "body": "\" OR \"1\"=\"1"}
```

**観察結果**: 値は `?` プレースホルダーにバインドされ、SQL との文字列連結は行われません。インジェクションのペイロードは、文字どおりのテキストとして保存されます。

**判定**: **BLOCKED** — パラメーター化クエリが、ボディのフィールド経由の SQL インジェクションをすべて防ぎます。

---

### ATK-05 — 空のタイトル

**攻撃**: 空白のみ、または空のタイトルでノートを作成する。

```json
{"title": "   "}
{"title": ""}
```

**観察結果**: `trim($body['title'])` により、どちらも `""` になります。`title === ''` のチェックに該当し → `422 Unprocessable Entity`。

**判定**: **BLOCKED** — `trim()` と空文字列チェックが、空白のみの入力に対処します。

---

### ATK-06 — X-Auth-User ヘッダーなし

**攻撃**: `X-Auth-User` ヘッダーなしでリクエストを送信する。

```bash
curl -s http://localhost:8200/notes
```

**観察結果**: `getHeaderLine('X-Auth-User')` は `""` を返します。`trim()` 後も `""` のままです。`$userId !== ''` が成り立たない → `resolveAuthUser()` が `null` を返す → 構造化された Problem Details レスポンスとともに `401 Unauthorized`。

**判定**: **BLOCKED** — ヘッダーがない場合は未認証として扱われます。

---

### ATK-07 — 任意の `X-Auth-User` 値によるなりすまし

**攻撃**: 特権ユーザーの ID 文字列を使ってノートを作成する。

```bash
# 'admin' が特別なユーザーだと仮定
curl -s -X POST http://localhost:8200/notes \
  -H 'X-Auth-User: admin' \
  -H 'Content-Type: application/json' \
  -d '{"title":"Admin note"}'
```

**観察結果**: `201 Created` — ノートは `owner_id = 'admin'` で作成されます。どんな文字列でも、呼び出し元の識別情報として受け入れられます。

**判定**: **EXPOSED**（ATK-01 と同じ根本原因）。暗号学的な認証がなければ、本物の管理者と、`"admin"` という文字列を知っている攻撃者を区別する方法はありません。

---

### ATK-08 — title または body の XSS ペイロード

**攻撃**: script タグを保存する。

```json
{"title": "<script>alert(1)</script>", "body": "<img src=x onerror=alert(1)>"}
```

**観察結果**: 内容はそのまま保存され、JSON でもそのまま返されます。JSON API は出力を HTML エンコードしません。

**判定**: **ACCEPTED BY DESIGN** — JSON API は生の内容を返します。HTML に挿入する前に、レンダリング層で内容をサニタイズしなければなりません。この前提を API の利用者向けに文書化してください。

---

### ATK-09 — 部分更新で、呼び出し元がクリアするつもりだったフィールドが残る

**攻撃**: 更新時に `body` を省略して、内容を空にしようとする。

```json
{"title": "New title"}
// 呼び出し元は body が空になると期待するが、実際には保持される
```

**観察結果**: フィールドマージのロジックは、リクエストに `body` がなければその値を保持します: `$noteBody = isset($body['body']) ? $body['body'] : $note->body`。body は変わりません。これはマージ更新 API の意図どおりですが、完全な置き換え（`PUT` のセマンティクス）を期待する呼び出し元には意外かもしれません。

**判定**: **ACCEPTED BY DESIGN** — 文書化されたマージ更新の動作です。厳密な `PUT` のセマンティクスが必要なら、すべてのフィールドを必須にしてください。

---

### ATK-10 — 数値以外のノート ID

**攻撃**: `{id}` に文字列または浮動小数点数を渡す。

```
GET /notes/abc
GET /notes/1.5
```

**観察結果**: `(int) 'abc'` = 0、`(int) '1.5'` = 1。
- `abc` → `findByIdAndOwner(0, ...)` → 行なし → `404 Not Found`。
- `1.5` → `findByIdAndOwner(1, ...)` → ノート 1 を呼び出し元が所有していれば、そのノートが返されます。

**判定**: **PARTIALLY BLOCKED** — 数値以外の文字列は 404 になります。浮動小数点数は通知なしに切り捨てられます。厳密に検証するには `ctype_digit()` ガードを追加してください。

---

### ATK-11 — 存在しない、または所有していないノートの削除

**攻撃**: 存在しないノート、または他のユーザーが所有するノートの ID を DELETE する。

```bash
curl -s -X DELETE http://localhost:8200/notes/99999 -H 'X-Auth-User: alice'
curl -s -X DELETE http://localhost:8200/notes/1    -H 'X-Auth-User: eve'
# （ノート 1 は alice のもの）
```

**観察結果**: リポジトリは `DELETE FROM notes WHERE id = ? AND owner_id = ?` を実行します。一致する行がなければ（存在しない、またはオーナーが違う）、`$deleted = false` → `404 Not Found`。Eve の試みにも、存在しないノートと同じ 404 が返されます。

**判定**: **BLOCKED** — オーナーでスコープした DELETE と 404 レスポンスが、他のユーザーのノートの削除を防ぎます。

---

### ATK-12 — X-Auth-User に空白のみ

**攻撃**: スペースまたはタブだけのヘッダーを送信する。

```
X-Auth-User:    
X-Auth-User: \t
```

**観察結果**: `trim('   ')` = `""` → `$userId !== ''` が成り立たない → `401 Unauthorized`。

**判定**: **BLOCKED** — `trim()` が、空白のみのヘッダーを空文字列に正規化します。

---

## ATK サマリー

| # | 攻撃ベクトル | 判定 |
|---|---------------|---------|
| ATK-01 | X-Auth-User は容易に偽造できる | EXPOSED |
| ATK-02 | X-Auth-User への改行インジェクション | BLOCKED |
| ATK-03 | IDOR: 他ユーザーのノートを読む | BLOCKED |
| ATK-04 | title/body 経由の SQL インジェクション | BLOCKED |
| ATK-05 | 空のタイトル | BLOCKED |
| ATK-06 | X-Auth-User ヘッダーなし | BLOCKED |
| ATK-07 | 任意のヘッダー値によるなりすまし | EXPOSED |
| ATK-08 | title/body の XSS | ACCEPTED BY DESIGN |
| ATK-09 | 部分更新のフィールドマージによる意外な挙動 | ACCEPTED BY DESIGN |
| ATK-10 | 数値以外のノート ID | PARTIALLY BLOCKED |
| ATK-11 | 所有していない/存在しないノートの削除 | BLOCKED |
| ATK-12 | X-Auth-User に空白のみ | BLOCKED |

**本番投入前に修正すべき実際の脆弱性**:
1. **ATK-01 / ATK-07** — `X-Auth-User` を署名付き JWT またはセッションの検証に置き換える
2. **ATK-10** — ID パスパラメーターに `ctype_digit()` ガードを追加する

---

## 関連 howto

- [`use-bearer-auth.md`](use-bearer-auth.md) — 署名付き Bearer トークン認証
- [`enforce-resource-ownership.md`](enforce-resource-ownership.md) — IDOR 防止パターン
- [`jwt-authentication.md`](jwt-authentication.md) — ユーザー識別のための JWT 検証
- [`scheduled-reminders.md`](scheduled-reminders.md) — V::userId() によるヘッダー検証パターン
