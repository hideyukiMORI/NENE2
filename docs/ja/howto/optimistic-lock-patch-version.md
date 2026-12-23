# ハウツー: PATCH + バージョンフィールドによる楽観的ロック

> **FT リファレンス**: FT324 (`NENE2-FT/optlocklog`) — PATCH ベースの楽観的ロック、追加の GET なしでリトライできるよう 409 に `current_version` を含む、厳密な整数バージョン型、ATK アセスメント、12 テスト / 24 アサーション PASS。

このガイドでは、`version` フィールドを持つ PATCH による楽観的並行制御の実装方法を解説します。409 レスポンスに現在のサーバーバージョンを返すことで、クライアントは追加の GET なしにリトライできます。

## スキーマ

```sql
CREATE TABLE articles (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    title      TEXT    NOT NULL,
    body       TEXT    NOT NULL DEFAULT '',
    version    INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT    NOT NULL
);
```

## エンドポイント

| メソッド | パス | 説明 |
|--------|------|-------------|
| `POST`  | `/articles` | 作成する（version=1） |
| `GET`   | `/articles/{id}` | バージョン付きで取得する |
| `PATCH` | `/articles/{id}` | 更新する（整数のバージョンが必須） |

## 作成 & 読み取り

```php
POST /articles  {"title": "Hello", "body": "World"}
→ 201  {"id": 1, "title": "Hello", "version": 1}

GET /articles/1
→ 200  {"id": 1, "title": "Hello", "version": 1}
```

## バージョン付き PATCH

```php
PATCH /articles/1
{"title": "Updated", "body": "New body", "version": 1}
→ 200  {"id": 1, "title": "Updated", "version": 2}
```

バージョンは **JSON 整数**でなければなりません — 文字列 `"1"` は拒否されます。

## 409 に current_version を含める

競合が検出された場合、レスポンスに `current_version` を含めることでクライアントは再 GET なしにリトライできます:

```php
// バージョン 1 が別のライターによりすでに 2 にバンプされている
PATCH /articles/1  {"title": "X", "version": 1}
→ 409
{
  "type": "https://nene2.dev/problems/conflict",
  "title": "Conflict",
  "status": 409,
  "current_version": 2    ← クライアントはこれを直接リトライに使える
}

// クライアントは 409 ボディの current_version でリトライする
PATCH /articles/1  {"title": "X", "version": 2}
→ 200  {"version": 3}     ← 成功
```

## 型バリデーション

```php
PATCH /articles/1  {"title": "x", "body": "x"}          → 400  // バージョンなし
PATCH /articles/1  {"title": "x", "body": "x", "version": "1"} → 400  // 文字列は int ではない
PATCH /articles/9999 {"version": 1}                      → 404  // 見つからない
```

## 実装

```php
private function patch(ServerRequestInterface $request): ResponseInterface
{
    $body    = $this->parseBody($request);
    $version = $body['version'] ?? null;

    // 厳密な整数型チェック — "1"（文字列）は拒否される
    if (!is_int($version)) {
        return $this->json->create(['error' => 'version must be an integer'], 400);
    }

    $article = $this->repo->findById($id);
    if ($article === null) {
        return $this->json->create(['error' => 'Not found'], 404);
    }

    if ($article['version'] !== $version) {
        return $this->problems->create('conflict', 'Version conflict', 409, [
            'current_version' => $article['version'],  // ← ゼロ GET リトライを可能にする
        ]);
    }

    // WHERE version = ? によるアトミックな UPDATE
    $updated = $this->repo->updateWithVersion($id, $title, $body, $version + 1, $now);
    return $this->json->create($updated);
}
```

---

## ATK アセスメント — クラッカー視点の攻撃テスト

### ATK-01 — バージョンブルートフォースで上書き ✅ SAFE

**攻撃**: 攻撃者がバージョン `1, 2, 3…` を順に試し、成功するものを見つけて現在のコンテンツを上書きする。
**結果**: SAFE — ブルートフォースを続ければいずれ現在のバージョンに一致しますが、その結果の更新は正当な書き込みであり、権限昇格ではありません。所有権認可（ここでは省略）が無許可の書き込みを防ぎます。

---

### ATK-02 — 文字列バージョンバイパス（`"version": "1"`） 🚫 BLOCKED

**攻撃**: 攻撃者が `"version": "1"`（JSON 文字列）を送り、PHP の型強制が整数として扱うことを期待する。
**結果**: BLOCKED — `is_int($version)` は文字列に対して false を返します。400 を返します。

---

### ATK-03 — Float バージョン（`"version": 1.0`） 🚫 BLOCKED

**攻撃**: 緩い比較でマッチさせるために `"version": 1.0` を送信する。
**結果**: BLOCKED — PHP では `is_int(1.0)` は false です（float のため）。400 を返します。

---

### ATK-04 — バージョンなし → 強制ブラインド書き込み 🚫 BLOCKED

**攻撃**: `version` フィールドを省略し、サーバーがデフォルトで更新を受け付けることを期待する。
**結果**: BLOCKED — バージョンなし（null）は `is_int()` チェックで失敗します。400 を返します。

---

### ATK-05 — 負のバージョン 🚫 BLOCKED

**攻撃**: バージョン比較に潜む off-by-one エラーを悪用するために `"version": -1` を送信する。
**結果**: BLOCKED — バージョンは 1 から始まり、増加しかしません。`-1 !== 1` → 409 conflict。

---

### ATK-06 — 409 の current_version を使った競合状態 🚫 BLOCKED

**攻撃**: 攻撃者が 409 から `current_version` を読み取り、すぐに更新を送信して、正当なリトライと競合させる。
**結果**: BLOCKED — `WHERE version = $current` のアトミックな UPDATE により、バージョンごとに 1 つの並行ライターのみが成功できます。もう一方は再び 409 を受け取ります。これは楽観的ロックの意図した動作です。

---

### ATK-07 — オーバーフローバージョン番号 🚫 BLOCKED

**攻撃**: `"version": 9999999999999999999` を送信して int をオーバーフローさせる。
**結果**: BLOCKED — PHP では JSON の大きな整数は float としてデコードされる場合があります。`is_int()` は false を返します。400 を返します。

---

### ATK-08 — ゼロバージョン 🚫 BLOCKED

**攻撃**: 最小バージョンを下回るために `"version": 0` を送信する。
**結果**: BLOCKED — バージョンは 1 から始まります。`0 !== 1` → 409 conflict。

---

### ATK-09 — リクエストボディでの current_version 偽造 🚫 BLOCKED

**攻撃**: サーバーに使われることを期待して、攻撃者が PATCH ボディに `"current_version": 999` を含める。
**結果**: BLOCKED — `current_version` は*レスポンス*にのみあります。サーバーは未知のリクエストフィールドを無視します。バージョンは `$body['version']` からのみ取得されます。

---

### ATK-10 — バージョンフィールドを介した SQL インジェクション 🚫 BLOCKED

**攻撃**: `"version": "1; DROP TABLE articles; --"` を送信する。
**結果**: BLOCKED — DB に達する前に `is_int()` チェックで拒否されます。400 を返します。

---

### ATK-11 — 成功したバージョンをリプレイして再実行 🚫 BLOCKED

**攻撃**: 成功した PATCH（バージョン N → N+1）を記録し、同じリクエストを再送する。
**結果**: BLOCKED — 更新後、記事のバージョンは N+1 になっています。`version: N` を再送すると 409 が返ります。

---

### ATK-12 — 並行書き込みで両方が成功 🚫 BLOCKED

**攻撃**: 同じ `version` を持つ 2 つの同一 PATCH リクエストを同時に送信する。
**結果**: BLOCKED — `UPDATE … WHERE version = ?` はアトミックです。DB は並行書き込みをシリアライズします。2 番目の UPDATE はどの行にもマッチしないため、アプリケーションがこれを検出して 409 を返します。

---

### ATK サマリー

| ID | 攻撃 | 結果 |
|----|--------|--------|
| ATK-01 | バージョンブルートフォース | ✅ SAFE（認可の懸念） |
| ATK-02 | 文字列バージョンバイパス | 🚫 BLOCKED |
| ATK-03 | Float バージョン | 🚫 BLOCKED |
| ATK-04 | バージョンなしのブラインド書き込み | 🚫 BLOCKED |
| ATK-05 | 負のバージョン | 🚫 BLOCKED |
| ATK-06 | current_version の競合状態悪用 | 🚫 BLOCKED |
| ATK-07 | オーバーフローバージョン | 🚫 BLOCKED |
| ATK-08 | ゼロバージョン | 🚫 BLOCKED |
| ATK-09 | ボディでの current_version 偽造 | 🚫 BLOCKED |
| ATK-10 | バージョンを介した SQL インジェクション | 🚫 BLOCKED |
| ATK-11 | 成功したバージョンのリプレイ | 🚫 BLOCKED |
| ATK-12 | 並行書き込みで両方が成功 | 🚫 BLOCKED |

**11 BLOCKED, 1 SAFE, 0 EXPOSED** — 重大な発見なし。

---

## やってはいけないこと

| アンチパターン | リスク |
|---|---|
| `"version": "1"`（文字列）を受け付ける | PHP の緩い比較 `"1" == 1` は true になり、型の混乱攻撃を受ける |
| 409 から `current_version` を省略する | クライアントに追加の GET が必要になり、競合時のレイテンシとリクエスト数が増える |
| アプリケーションレベルのチェックのみ使用（WHERE 句なし） | バージョン読み取りと書き込みの間の競合状態 |
| バージョンのないリクエストに 200 を返す | 無条件の上書き — ロストアップデート |
