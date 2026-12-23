# ハウツー: タイムトラッキング API

> **FT リファレンス**: FT246 (`NENE2-FT/timelog`) — タイムトラッキング API

ストップウォッチスタイルのタイムトラッキング API の実装例を示します。タイマーエントリは `start_time` と nullable な `end_time`（`NULL` = 実行中、非 `NULL` = 停止済み）を持ち、一度に実行できるタイマーは 1 つだけです。経過時間は SQLite の `strftime('%s', ...)` で計算し、日次サマリーではカレンダー日ごとの合計トラッキング秒数を集計します。

---

## エンドポイント

| メソッド | パス | 説明 |
|--------|------|------|
| `POST`   | `/timers/start`   | 新しいタイマーを開始する（すでに実行中の場合は失敗） |
| `POST`   | `/timers/stop`    | 現在実行中のタイマーを停止する                       |
| `GET`    | `/timers/running` | 現在実行中のタイマーを取得する（または `running: false`） |
| `GET`    | `/timers/summary` | 日次サマリー: 日ごとの合計秒数とエントリ数           |
| `GET`    | `/timers`         | エントリを一覧表示する（ページネーション、ラベルと日付でフィルタリング可） |
| `GET`    | `/timers/{id}`    | 単一タイマーエントリを取得する                       |
| `DELETE` | `/timers/{id}`    | タイマーエントリを削除する（`204 No Content`）        |

> **静的ルートを最初に**: ルーターは登録順序にかかわらず、`/timers/start`、`/timers/stop`、`/timers/running`、`/timers/summary` を `/timers/{id}` より先に試すため、これらのリクエストは常にそれぞれのハンドラーに届きます。

---

## スキーマ

```sql
CREATE TABLE IF NOT EXISTS time_entries (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    label      TEXT NOT NULL,
    start_time TEXT NOT NULL,
    end_time   TEXT,              -- NULL = 実行中
    created_at TEXT NOT NULL
);
```

`end_time` は nullable です — `NULL` はタイマーがまだ実行中であることを意味します。`NULL` 以外の値は停止済みであることを意味します。別の `status` カラムはありません。`end_time` の有無が実行状態を表します。

---

## 実行状態: `end_time IS NULL`

タイマーの実行状態は `end_time` カラムだけで判定されます:

```php
final readonly class TimeEntry
{
    public function isRunning(): bool
    {
        return $this->endTime === null;
    }

    public function durationSeconds(): ?int
    {
        if ($this->endTime === null) {
            return null;  // まだ実行中 — まだ時間がない
        }
        $start = new \DateTimeImmutable($this->startTime);
        $end   = new \DateTimeImmutable($this->endTime);
        return (int) $end->getTimestamp() - (int) $start->getTimestamp();
    }
}
```

`isRunning()` は `endTime` が `null` のとき `true` を返します。`durationSeconds()` は実行中のタイマーに対して `null` を返します — タイマーが停止するまで経過時間を計算できません。レスポンスにはアクティブなエントリに対して `"running": true` と `"duration_seconds": null` が含まれます。

---

## シングルトンタイマー: 一度に 1 つのみ実行できる

`start()` は新しいタイマーを作成する前に実行中のタイマーを確認します:

```php
public function start(string $label, string $startTime, string $createdAt): TimeEntry
{
    $running = $this->findRunning();
    if ($running !== null) {
        throw new TimerAlreadyRunningException($running->id);
    }

    $this->executor->execute(
        'INSERT INTO time_entries (label, start_time, end_time, created_at) VALUES (?, ?, NULL, ?)',
        [$label, $startTime, $createdAt],
    );

    return $this->findById($this->executor->lastInsertId());
}
```

タイマーがすでに実行中の場合、`TimerAlreadyRunningException` がスローされます → `409 Conflict`。
`end_time` は SQL のリテラル `NULL` として挿入されます。

実行中のタイマーの検索:

```php
public function findRunning(): ?TimeEntry
{
    $row = $this->executor->fetchOne(
        'SELECT * FROM time_entries WHERE end_time IS NULL ORDER BY start_time DESC LIMIT 1',
        [],
    );
    return $row !== null ? $this->hydrate($row) : null;
}
```

`WHERE end_time IS NULL` — 標準的な SQL の `NULL` 比較（`= NULL` ではなく）。`LIMIT 1` は不変条件が破られた場合に複数行が返されるのを防ぎます。

---

## タイマーの停止: `stop()`

```php
public function stop(string $endTime): TimeEntry
{
    $running = $this->findRunning();
    if ($running === null) {
        throw new NoRunningTimerException();
    }

    $this->executor->execute(
        'UPDATE time_entries SET end_time = ? WHERE id = ?',
        [$endTime, $running->id],
    );

    return $this->findById($running->id);
}
```

`stop()` は実行中のタイマーを見つけ、`end_time` を設定し、計算した経過時間を含む更新後のエントリを返します。タイマーが実行中でない場合、`NoRunningTimerException` がスローされます → `409 Conflict`。

---

## 時間計算: SQL での `strftime('%s', ...)`

集計サマリーの場合、経過時間は SQLite の `strftime('%s', ...)` 関数を使って SQL で計算されます。この関数は日時文字列の Unix エポック秒をテキストで返します（減算時に数値へ変換されます）:

```sql
SUM(strftime('%s', end_time) - strftime('%s', start_time)) AS total_seconds
```

`strftime('%s', ...)` は ISO 日時文字列（`±HH:MM` オフセットがあれば UTC に正規化）をパースし、整数のエポック秒を返します。2 つを引くと正確な秒数の差が得られ、PHP 側の `getTimestamp()` の差分と一致します。

> **落とし穴 — 秒精度に `julianday()` を使わないこと。** `CAST((julianday(end_time) - julianday(start_time)) * 86400 AS INTEGER)` という式を使いたくなりますが、`julianday` の差は浮動小数点値で、ちょうどの秒数をわずかに下回ることがあるため、`CAST(... AS INTEGER)` の切り捨てで 60 秒のエントリが **59 秒**になることがあります。整数エポック秒を返す `strftime('%s', ...)` を使えば正確です。（FT246 `timelog` サンプルの PHPUnit スイートで発見）

`SUM(...)` はその日のすべての完了エントリを合計します。`WHERE end_time IS NOT NULL` はまだ実行中のタイマーをサマリーから除外します。

個別エントリに対する PHP 側の計算:

```php
$start = new \DateTimeImmutable($this->startTime);
$end   = new \DateTimeImmutable($this->endTime);
return (int) $end->getTimestamp() - (int) $start->getTimestamp();
```

どちらのアプローチでも同じ結果になります。合計のためだけに全行を取得しなくて済むように、集計には SQL アプローチを使用し、個別エントリのシリアライズには PHP アプローチを使用します。

---

## 日次サマリー集計

```php
$sql = 'SELECT date(start_time) AS day,
               SUM(strftime('%s', end_time) - strftime('%s', start_time)) AS total_seconds,
               COUNT(*) AS entry_count
          FROM time_entries
         WHERE ' . implode(' AND ', $where) . '
         GROUP BY day
         ORDER BY day DESC';
```

`date(start_time)` は `start_time` ISO 文字列からカレンダー日付を抽出します。`GROUP BY day` は同じ日のすべての完了エントリをグループ化します。`ORDER BY day DESC` は最新の日を最初に返します。

`$where` 句は常に `['end_time IS NOT NULL']` から始まり、実行中のタイマーを除外します。その後、必要に応じて日付範囲フィルター用の `date(start_time) >= ?` と `date(start_time) <= ?` を追加します。

---

## 日付のみのフィルタリングのための `date()` 関数

カレンダー日付でエントリをフィルタリングするには SQLite の `date()` 関数を使用します:

```php
if ($date !== null) {
    $where[]  = "date(start_time) = ?";
    $params[] = $date;
}
```

`date(start_time)` は ISO 日時文字列の UTC での暦日（`YYYY-MM-DD`）を返します。`= ?` は抽出された日付をフィルター値と比較します。これにより、時刻コンポーネントにかかわらず指定された日に開始されたすべてのエントリが正しくマッチします。

---

## `LIKE` によるラベルフィルタリング

```php
if ($label !== null) {
    $where[]  = 'label LIKE ?';
    $params[] = '%' . $label . '%';
}
```

`LIKE '%label%'` は SQLite のデフォルトで、大文字小文字を区別しない（ASCII のみ）部分文字列マッチを実行します。`$label` 内の特殊文字 `%` と `_` は LIKE ワイルドカードとして解釈されます — 厳密なリテラルマッチングが必要な場合はエスケープしてください。

---

## `GET /timers/running` レスポンス契約

running エンドポイントは、タイマーがアクティブかどうかにかかわらず、同じ構造のレスポンスを返します:

```php
if ($entry === null) {
    return $this->json->create(['running' => false, 'entry' => null]);
}
return $this->json->create(['running' => true, 'entry' => $this->serialize($entry)]);
```

`running: false, entry: null` — アクティブなタイマーなし。
`running: true, entry: {...}` — `end_time: null` と `duration_seconds: null` を持つアクティブなタイマー。

これにより、「実行中のタイマーがない」場合に `404` を返さずに済みます — `404` はリソースが存在しないことを示しますが、「実行中のタイマー」の概念は常に存在します（中身が空であるだけです）。`running: false` を使う方が意味的にすっきりしています。

---

## 関連ハウツー

- [`shift-management.md`](shift-management.md) — nullable な終了時間を持つシフトの出退勤
- [`scheduled-reminders.md`](scheduled-reminders.md) — タイムゾーン対応の日時バリデーション
- [`aggregate-reporting.md`](aggregate-reporting.md) — `GROUP BY date` 集計パターン
- [`handle-timezones.md`](handle-timezones.md) — UTC ストレージとタイムゾーン変換
