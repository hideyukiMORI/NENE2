# ハウツー: 承認ワークフロー API

> **FT リファレンス**: FT68 (`NENE2-FT/approvallog`) — 承認ワークフロー API

リクエストが定義された状態（Draft → Submitted → UnderReview → Approved/Rejected）を通過するマルチステップ承認ワークフローを示します。無効な遷移は 409 Conflict を返します。ステートマシンは `allowedTransitions()` メソッドを使って `ApprovalStatus` backed enum に直接エンコードされています。

---

## ステートマシン

```
Draft ──submit──▶ Submitted ──review──▶ UnderReview
                                              │
                                    ┌─approve─┤─reject─┐
                                    ▼                   ▼
                                 Approved            Rejected
                                                        │
                                                    ─rework─▶ Draft
```

| 状態 | 説明 |
|-------|-------------|
| `draft` | 作成済みだがまだ提出されていない |
| `submitted` | レビュー割り当て待ち |
| `under_review` | レビュアーが割り当てられてレビュー中 |
| `approved` | 最終承認済み |
| `rejected` | 却下済み（理由の記載は必須） |

却下されたリクエストは修正のために再作業（`draft` に戻す）して再提出できます。承認済みのリクエストは、それ以上遷移しません。

---

## 列挙型にエンコードされた遷移ルール

状態遷移ルールはリポジトリやコントローラーではなく、列挙型の内部に記述します:

```php
enum ApprovalStatus: string
{
    case Draft       = 'draft';
    case Submitted   = 'submitted';
    case UnderReview = 'under_review';
    case Approved    = 'approved';
    case Rejected    = 'rejected';

    /** @return list<self> */
    public function allowedTransitions(): array
    {
        return match ($this) {
            self::Draft       => [self::Submitted],
            self::Submitted   => [self::UnderReview],
            self::UnderReview => [self::Approved, self::Rejected],
            self::Approved    => [],
            self::Rejected    => [self::Draft],   // 再作業パス
        };
    }

    public function canTransitionTo(self $target): bool
    {
        return in_array($target, $this->allowedTransitions(), true);
    }
}
```

遷移が有効かどうかについては、`canTransitionTo()` が正本です。許可する遷移を新たに追加するには `allowedTransitions()` のみを更新します。

---

## エンドポイント

| メソッド | パス | 説明 |
|--------|-------------------------------|----------------------------------------|
| `POST` | `/requests` | 下書きリクエストを作成する |
| `GET` | `/requests` | すべてのリクエストを一覧表示する（`?status=` フィルター） |
| `GET` | `/requests/{id}` | 単一リクエストを取得する |
| `POST` | `/requests/{id}/submit` | Draft → Submitted |
| `POST` | `/requests/{id}/review` | Submitted → UnderReview（レビュアーを割り当てる） |
| `POST` | `/requests/{id}/approve` | UnderReview → Approved |
| `POST` | `/requests/{id}/reject` | UnderReview → Rejected（理由が必須） |
| `POST` | `/requests/{id}/rework` | Rejected → Draft（レビュアー/メモをクリア） |

---

## リポジトリでの遷移ガード

リポジトリは UPDATE クエリを実行する前に `canTransitionTo()` をチェックします:

```php
public function submit(int $id, string $now): ?ApprovalRequest
{
    $req = $this->findById($id);

    if ($req === null || !$req->status->canTransitionTo(ApprovalStatus::Submitted)) {
        return null;   // 呼び出し元が null → 409 Conflict にマップする
    }

    $this->db->execute(
        "UPDATE requests SET status = 'submitted', submitted_at = ?, updated_at = ? WHERE id = ?",
        [$now, $now, $id],
    );

    return $this->findById($id);
}
```

「見つからない」と「無効な遷移」の両方に `null` を返すのは意図的な簡略化です。本番環境では、型付きの結果を返すかドメイン例外をスローすることで 404（見つからない）と 409（見つかったが無効な遷移）を区別してください。

コントローラーは `null → 409 Conflict` にマップします:

```php
private function submit(ServerRequestInterface $request): ResponseInterface
{
    $id  = (int) ($params['id'] ?? 0);
    $req = $this->repo->submit($id, $now);

    if ($req === null) {
        return $this->problems->create(
            $request,
            'conflict',
            'Request not found or cannot be submitted from its current status.',
            409,
            '',
        );
    }

    return $this->json->create($req->toArray());
}
```

---

## 却下には理由が必要

`reject` 遷移には `reviewer` と `note` の両方が必要です:

```php
private function reject(ServerRequestInterface $request): ResponseInterface
{
    $reviewer = isset($body['reviewer']) && is_string($body['reviewer']) ? trim($body['reviewer']) : '';
    $note     = isset($body['note']) && is_string($body['note']) ? trim($body['note']) : '';

    if ($reviewer === '' || $note === '') {
        $errors = [];
        if ($reviewer === '') {
            $errors[] = ['field' => 'reviewer', 'code' => 'required', 'message' => 'reviewer is required.'];
        }
        if ($note === '') {
            $errors[] = ['field' => 'note', 'code' => 'required', 'message' => 'note (rejection reason) is required.'];
        }

        return $this->problems->create($request, 'validation-failed', 'Validation Failed', 422, null, compact('errors'));
    }
    // ...
}
```

理由なしの却下は拒否されます（422）。メモなしの承認は許可されます — `note` フィールドは承認時にオプションです。

---

## 再作業: レビュー状態のクリア

却下されたリクエストが再作業される際、次のレビュアーがまっさらな状態から始められるよう、レビュアーとレビューメモがクリアされます:

```php
// リポジトリ: 再作業（Rejected → Draft）
$this->db->execute(
    "UPDATE requests SET status = 'draft', reviewer = NULL, review_note = NULL, reviewed_at = NULL, updated_at = ? WHERE id = ?",
    [$now, $id],
);
```

`submitted_at` タイムスタンプはクリアされません — 再提出時に `submit()` が上書きするまで、最後の提出日時を保持します。

---

## スキーマ

```sql
CREATE TABLE requests (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    title        TEXT    NOT NULL,
    submitter    TEXT    NOT NULL,
    status       TEXT    NOT NULL DEFAULT 'draft',
    reviewer     TEXT,              -- レビュー開始まで NULL
    review_note  TEXT,             -- レビューまで NULL
    submitted_at TEXT,             -- 提出まで NULL
    reviewed_at  TEXT,             -- 承認/却下まで NULL
    created_at   TEXT    NOT NULL,
    updated_at   TEXT    NOT NULL
);
```

NULL 可のレビュー用カラム（`reviewer`、`review_note`、`reviewed_at`。`submitted_at` は対象外）は再作業時に `NULL` にクリアされ、`rework_count` カラムを追加せずにスキーマをクリーンに保ちます。

> **改善点**: enum 値に対応する DB レベルの安全策として `CHECK(status IN ('draft','submitted','under_review','approved','rejected'))` を追加します。

---

## 一覧エンドポイントでのステータスフィルター

```php
private function list(ServerRequestInterface $request): ResponseInterface
{
    $params    = $request->getQueryParams();
    $statusRaw = isset($params['status']) && is_string($params['status']) ? $params['status'] : null;
    $status    = $statusRaw !== null ? ApprovalStatus::tryFrom($statusRaw) : null;

    if ($statusRaw !== null && $status === null) {
        return $this->problems->create($request, 'validation-failed', 'Validation Failed', 422, null, [
            'errors' => [['field' => 'status', 'code' => 'invalid_value', 'message' => 'Invalid status value.']],
        ]);
    }

    $requests = $this->repo->listByStatus($status);
    // ...
}
```

`ApprovalStatus::tryFrom()` は未知のステータス文字列に対して `null` を返すため、レスポンスは 422 になります。`$statusRaw === null`（フィルターなし）の場合はすべてのリクエストが返されます。

---

## 新しい遷移を追加する

承認または却下より前の任意の状態から到達できる `cancelled` 状態を追加するには:

1. `ApprovalStatus` に `case Cancelled = 'cancelled';` を追加する。
2. `Draft`、`Submitted`、`UnderReview` の `allowedTransitions()` を更新して `self::Cancelled` を含め、`self::Cancelled => []` のアームを追加する。
3. `POST /requests/{id}/cancel` ルートとハンドラーを追加する。
4. リポジトリに DB UPDATE を記述する。
5. スキーマの `CHECK` 制約を更新する（追加した場合）。

列挙型が正本です — 遷移ガードを追加するために他のファイルを変更する必要はありません。

---

## 関連ハウツー

- [`content-draft-lifecycle.md`](content-draft-lifecycle.md) — draft → publish ライフサイクル（よりシンプルなステートマシン）
- [`media-watchlist.md`](media-watchlist.md) — `tryFrom()` による backed enum バリデーション
- [`add-custom-route.md`](add-custom-route.md) — POST アクションエンドポイントパターン
- [`multi-step-workflow.md`](multi-step-workflow.md) — 汎用的なマルチステップワークフローパターン
