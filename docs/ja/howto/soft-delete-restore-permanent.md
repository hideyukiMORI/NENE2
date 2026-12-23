# ハウツー: ソフトデリート、復元、完全削除

> **FT リファレンス**: `NENE2-FT/softdelete` — `deleted_at` タイムスタンプによるソフトデリート、復元（ソフトデリートされたノートのみ復元可能）、完全ハードデリート（ソフトデリートされたノートのみ完全削除可能）、14 テスト PASS。

このガイドでは、レコードの 3 つの状態 — アクティブ、ソフトデリート（復元可能）、完全削除（消去済み） — の実装方法を解説します。専用のゴミ箱ビューと一括パージを追加した `docs/howto/soft-delete-trash-restore.md`（FT340 softlog）と比較してください。

## スキーマ

```sql
CREATE TABLE notes (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    title      TEXT    NOT NULL,
    body       TEXT    NOT NULL DEFAULT '',
    created_at TEXT    NOT NULL,
    updated_at TEXT    NOT NULL,
    deleted_at TEXT             -- NULL = アクティブ。タイムスタンプ = ソフトデリート
);

CREATE INDEX idx_notes_deleted ON notes(deleted_at);
```

`deleted_at IS NULL` → アクティブ。`deleted_at IS NOT NULL` → ソフトデリート済み。

## エンドポイント

| メソッド | パス | 説明 |
|--------|------|------|
| `POST`   | `/notes`                 | ノートを作成する                          |
| `GET`    | `/notes`                 | アクティブなノートのみを一覧表示する      |
| `GET`    | `/notes/{id}`            | ノートを取得する（削除済みの場合は 404）  |
| `DELETE` | `/notes/{id}`            | ソフトデリートする（deleted_at を設定）   |
| `POST`   | `/notes/{id}/restore`    | ソフトデリートされたノートを復元する  |
| `DELETE` | `/notes/{id}/permanent`  | ソフトデリートされたノートを完全削除する  |

## ノートの作成

```php
POST /notes  {"title": "My Note", "body": "Some content"}

→ 201
{
  "id": 1,
  "title": "My Note",
  "body": "Some content",
  "deleted_at": null,    // ← null = アクティブ
  "created_at": "..."
}
```

## アクティブなノートの一覧表示

```php
GET /notes
→ 200  {"items": [{...アクティブなノート...}], "total": 2}
```

`deleted_at IS NULL` のノートのみを返します。ソフトデリートされたノートはここでは見えません。

## ソフトデリート

```php
DELETE /notes/1
→ 200  // deleted_at = now を設定

// ソフトデリートされたノートはアクティブリストから消える
GET /notes
→ 200  {"items": [], "total": 0}

// 直接 GET からも消える
GET /notes/1
→ 404
```

```sql
UPDATE notes SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL
```

## 復元

```php
// ソフトデリートされたノートを復元する
POST /notes/1/restore
→ 200  {"id": 1, "title": "My Note", "deleted_at": null, ...}  // アクティブに戻る

// 復元されたノートがアクティブリストに再び現れる
GET /notes
→ 200  {"items": [{...}], "total": 1}
```

### アクティブなノートの復元 → 404

```php
// アクティブな（ソフトデリートされていない）ノートを復元しようとする → 404
POST /notes/2/restore   // ノート 2 は一度も削除されていない
→ 404
```

ソフトデリートされたノートのみ復元できます。アクティブなノートを復元しようとすると 404 が返ります。

```sql
UPDATE notes SET deleted_at = NULL WHERE id = ? AND deleted_at IS NOT NULL
-- 0 行が影響を受けた場合 → ノートはアクティブか存在しない → 404
```

## 完全削除

```php
// 最初にソフトデリートが必要
DELETE /notes/1   // ソフトデリート
POST /notes/1/restore  // 復元（オプション）

// ソフトデリートされたノートを完全削除
DELETE /notes/1          // 最初にソフトデリート
DELETE /notes/1/permanent
→ 200  {"permanent": true}

GET /notes/1
→ 404  // 永遠に消去
```

### アクティブなノートの完全削除 → 404

```php
// アクティブなノートを完全削除する → 404
// 最初にソフトデリートし、次に完全削除する必要がある
DELETE /notes/2/permanent   // ノート 2 はアクティブ
→ 404
```

```sql
DELETE FROM notes WHERE id = ? AND deleted_at IS NOT NULL
-- 0 行が影響を受けた場合 → ノートはアクティブか存在しない → 404
```

## ステートマシン

```
Active（アクティブ）
  │
  │ DELETE /notes/{id}     （ソフトデリート）
  ▼
Soft-deleted（ソフトデリート済み）
  │           │
  │ POST      │ DELETE
  │ /restore  │ /permanent
  ▼           ▼
Active      Gone（完全削除済み）
```

**重要な不変条件**: 完全削除には事前のソフトデリートが必要です。これにより、アクティブ状態からの誤ったハードデリートを防ぎます。

---

## やってはいけないこと

| アンチパターン | リスク |
|---|---|
| アクティブなノートの完全削除を許可する | ソフトデリートの安全ネットをスキップする。復元の猶予なしにデータが消える |
| アクティブなノートの復元に 200 を返す       | 呼び出し元は、復元が必要だったのかを判別できない。404 を使って「ゴミ箱にない」ことを伝える           |
| `deleted_at` にインデックスなし | すべての一覧クエリでフルテーブルスキャン。インデックスがないと `WHERE deleted_at IS NULL` が遅くなる |
| `DELETE /notes/{id}` で即座にハードデリートする | 復元不可能。まずソフトデリートを使う |
| アクティブリストで `deleted_at` を公開する      | クライアントにフィールドが見えてしまう。レスポンスが見づらくなる。フィルタリングするか `null` を使う |
