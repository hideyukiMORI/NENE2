# ハウツー: フィーチャーフラグ API

> **FT リファレンス**: FT270 (`NENE2-FT/featureflaglog`) — フィーチャーフラグ API: 優先度チェーン評価（ユーザーターゲット → テナントターゲット → globally_enabled → rollout_pct ハッシュ）、crc32 ベースの決定論的バケット割り当て、ユーザー/テナントキルスイッチ、フラグ名の UNIQUE 制約、21 テスト / 31 アサーション PASS。

フィーチャーフラグを使うと、コードをデプロイせずに、実行時に機能のオン/オフを切り替えられます。設計上の主な決定事項は、状態をどこに保存するか（DB か設定ファイルか）、複数のルールが該当する場合に優先度をどう評価するか、ユーザーごとの追跡なしでロールアウトパーセンテージをどう扱うかの 3 点です。

---

## ルート

| メソッド | パス | 説明 |
|----------|---------------------------------------|------------------------------------------|
| `POST`   | `/flags`                              | 新しいフィーチャーフラグを作成する |
| `GET`    | `/flags/{name}`                       | フラグの詳細をターゲットとともに取得する |
| `POST`   | `/flags/{name}/toggle`                | globally_enabled をオン/オフに設定する |
| `PUT`    | `/flags/{name}/rollout`               | ロールアウトパーセンテージを設定する（0〜100） |
| `PUT`    | `/flags/{name}/targets`               | ユーザーまたはテナント向けのターゲットオーバーライドを UPSERT する |
| `DELETE` | `/flags/{name}/targets/{type}/{id}`   | 特定のターゲットオーバーライドを削除する |
| `POST`   | `/flags/{name}/evaluate`              | ユーザー/テナントのフラグを評価する |

---

## コアコンポーネント

- **フィーチャーフラグレジストリ**: フラグごとに 1 行。名前、グローバルのオン/オフスイッチ、ロールアウトパーセンテージを持つ。
- **フラグターゲット**: グローバル状態より優先されるユーザーごとまたはテナントごとのオーバーライド。
- **評価器**: 優先度チェーンを適用し、特定のユーザーに対してブール値を返す。

## スキーマ

```sql
CREATE TABLE feature_flags (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    name             TEXT    NOT NULL UNIQUE,
    description      TEXT    NOT NULL DEFAULT '',
    globally_enabled INTEGER NOT NULL DEFAULT 0,
    rollout_pct      INTEGER NOT NULL DEFAULT 0,  -- 0-100
    created_at       TEXT    NOT NULL
);

CREATE TABLE flag_targets (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    flag_id     INTEGER NOT NULL,
    target_type TEXT    NOT NULL,  -- 'user' | 'tenant'
    target_id   TEXT    NOT NULL,
    enabled     INTEGER NOT NULL DEFAULT 1,
    UNIQUE (flag_id, target_type, target_id),
    FOREIGN KEY (flag_id) REFERENCES feature_flags(id)
);
```

## 評価優先度

```php
final readonly class FlagEvaluator
{
    /** @param FlagTarget[] $targets */
    public function evaluate(FeatureFlag $flag, array $targets, string $userId, ?string $tenantId): bool
    {
        // 1. 明示的なユーザーレベルターゲットが最初に勝つ
        foreach ($targets as $target) {
            if ($target->targetType === 'user' && $target->targetId === $userId) {
                return $target->enabled;
            }
        }

        // 2. テナントレベルターゲット
        if ($tenantId !== null) {
            foreach ($targets as $target) {
                if ($target->targetType === 'tenant' && $target->targetId === $tenantId) {
                    return $target->enabled;
                }
            }
        }

        // 3. グローバルスイッチ
        if ($flag->globallyEnabled) {
            return true;
        }

        // 4. ロールアウトパーセンテージ: crc32 ハッシュによる決定論的バケット
        if ($flag->rolloutPct > 0) {
            $bucket = abs(crc32($userId . '.' . $flag->name)) % 100;
            return $bucket < $flag->rolloutPct;
        }

        // 5. デフォルトオフ
        return false;
    }
}
```

優先度順（最も高いものが優先される）:
1. ユーザーレベルターゲット（`target_type = 'user'`）
2. テナントレベルターゲット（`target_type = 'tenant'`）
3. `globally_enabled = 1`
4. `rollout_pct > 0` の場合はハッシュベースのバケット判定
5. `false`

## ロールアウトパーセンテージ — 決定論的バケット

`crc32($userId . '.' . $flagName) % 100` は（ユーザー、フラグ）ペアごとに安定したバケットを生成します。同じユーザーは常に同じバケットに入り、リクエストをまたいで一貫した体験を得ます。フラグ名を連結することで、`pct = 10` の複数のフラグがすべて同じユーザーにロールアウトされるのを防ぎます。

重要: `crc32()` は 64 ビットシステムで負の値を返す可能性があります — `abs()` を使用してください。

## キルスイッチとしてのターゲット

`enabled = false` のターゲットはキルスイッチです: `globally_enabled = 1` の場合でも、そのユーザーまたはテナントに対してフラグを無効にします。これはロールアウトから特定のユーザーを除外する標準的な方法です。

```php
// ユーザーレベルキルスイッチ（グローバル有効をオーバーライド）
$repo->upsertTarget($flag->id, 'user', 'problem-user', false);

// テナントの早期アクセス（グローバル無効をオーバーライド）
$repo->upsertTarget($flag->id, 'tenant', 'beta-tenant', true);
```

## ターゲットの UPSERT パターン

ターゲットは `INSERT OR REPLACE` / upsert セマンティクスを使用します — 異なる `enabled` 値で同じエンドポイントを 2 回呼び出すと、重複を作成するのではなく既存の行が更新されます:

```php
$existing = $this->executor->fetchOne(
    'SELECT * FROM flag_targets WHERE flag_id = ? AND target_type = ? AND target_id = ?',
    [$flagId, $targetType, $targetId],
);

if ($existing !== null) {
    $this->executor->execute('UPDATE flag_targets SET enabled = ? WHERE id = ?', ...);
} else {
    $this->executor->execute('INSERT INTO flag_targets ...', ...);
}
```

`(flag_id, target_type, target_id)` の UNIQUE 制約により、（フラグ、ターゲット）のペアごとにオーバーライドが最大 1 つであることが保証されます。

## 重複フラグ名に対する競合レスポンス

`feature_flags.name` には UNIQUE 制約があります。重複作成時、DB は `RuntimeException` をスローします。これをキャッチし、500 ではなく 409 Conflict を返してください:

```php
try {
    $this->executor->execute('INSERT INTO feature_flags ...', [...]);
} catch (\RuntimeException) {
    return null; // 呼び出し元が null → 409 にマップする
}
```

## 設計上の決定

**なぜ設定ファイルではなく DB バックエンドを使うのか?**
設定ファイルの場合、フラグの変更にはデプロイが必要です。DB に保存したフラグなら、コードに触れたりプロセスを再起動したりせずに、稼働中のまま切り替えられます。

**なぜロールアウトにランダム選択ではなく決定論的ハッシュを使うのか?**
ランダム選択では、同じユーザーでもリクエストのたびに有効/無効が切り替わる可能性があります。安定したハッシュを使えば、フラグの存続期間を通じて各ユーザーに一貫した体験を提供できます。

**なぜ `enabled = false` のターゲットを許可するのか?**
キルスイッチのないフラグシステムは不完全です。`enabled = false` はすでにグローバルに有効になっているロールアウトからユーザーを除外する最も安全な方法です — コード変更もデプロイも不要です。

**なぜ `globally_enabled` と `rollout_pct` を分けるのか?**
`globally_enabled = 1` は全員に有効か無効かを切り替える明示的なスイッチです。`rollout_pct` は段階的な公開用です。分けることで 1 つのフィールドに 2 つの異なる意味を持たせることを避けられます。

---

## レスポンス例

**POST /flags**（201 Created）:
```json
{
    "id": 1,
    "name": "new-checkout",
    "description": "New checkout flow",
    "globally_enabled": false,
    "rollout_pct": 0,
    "created_at": "2026-05-27 10:00:00"
}
```

**GET /flags/{name}**（200 OK）:
```json
{
    "flag": {
        "id": 1,
        "name": "new-checkout",
        "globally_enabled": false,
        "rollout_pct": 30
    },
    "targets": [
        {
            "id": 1,
            "flag_id": 1,
            "target_type": "user",
            "target_id": "user-42",
            "enabled": true
        }
    ]
}
```

**POST /flags/{name}/evaluate**（200 OK）:
```json
{
    "flag": "new-checkout",
    "user_id": "user-42",
    "enabled": true
}
```

---

## やってはいけないこと

| アンチパターン | リスク |
|---|---|
| ロールアウトの判定にリクエストごとに新しい乱数を使用する | 同じユーザーでもリクエストのたびに有効/無効が切り替わる — 不整合な UX                       |
| `crc32()` で `abs()` を忘れる | crc32 は 64 ビット PHP で負の値を返す可能性がある — モジュロが間違ったバケットを返す |
| 任意の `target_type` 値を許可する | 取り得る値が管理されないと、評価ロジックが際限なく広がる。`'user'` と `'tenant'` に制限する |
| `UNIQUE (flag_id, target_type, target_id)` なし | 重複ターゲットで評価が曖昧になる — どの行が優先されるか定まらない |
| フラグ名を `target_id` として使用する | フラグ名は変わる可能性がある。ユーザー/テナントターゲット指定には安定した ID を使用する |
| 重複フラグ名に 500 を返す | 名前の一意性違反はドメインエラーであり、サーバーエラーではない。409 Conflict にマップする |
