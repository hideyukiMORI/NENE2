# ハウツー: マジックリンク認証

> **FT リファレンス**: FT309 (`NENE2-FT/magiclog`) — マジックリンク認証: トークンを SHA-256 ハッシュとして保存（プレーンテキストは保存しない）、15 分 TTL、used-at で再利用を防止、used-at の前に有効期限をチェック、64 文字以上の hex セッショントークンを SHA-256 ハッシュとして保存、失効/期限切れセッションを拒否、/auth/request は常に 202（ユーザー列挙防止）、Bearer トークン必須（X-User-Id ヘッダーは無視）、V-01〜V-12 すべて SAFE、43 テスト / 91 アサーション PASS。

このガイドでは、パスワードレスのマジックリンク認証システムの構築方法を示します。その安全性は、トークンのエントロピー、ハッシュでの保存、短い TTL、1 回限りの使用の強制に依存します。

## スキーマ

```sql
CREATE TABLE users (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    email      TEXT    NOT NULL UNIQUE,
    created_at TEXT    NOT NULL
);

CREATE TABLE magic_links (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL,
    token_hash TEXT    NOT NULL UNIQUE,   -- SHA-256(raw_token)
    expires_at TEXT    NOT NULL,          -- now + 15 分
    used_at    TEXT,                      -- 最初の検証成功時に設定
    created_at TEXT    NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE auth_sessions (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id            INTEGER NOT NULL,
    session_token_hash TEXT    NOT NULL UNIQUE,   -- SHA-256(raw_token)
    expires_at         TEXT    NOT NULL,
    revoked_at         TEXT,
    created_at         TEXT    NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id)
);
```

`magic_links.token_hash` と `auth_sessions.session_token_hash` の両方が SHA-256 ハッシュを保存します。生のトークンは保存されません。

## エンドポイント

| メソッド | パス | 認証 | 説明 |
|--------|------|------|-------------|
| `POST` | `/auth/request` | — | マジックリンクをリクエストする（常に 202） |
| `POST` | `/auth/verify` | — | トークンを検証してセッションを発行する |
| `POST` | `/auth/logout` | `Bearer` | セッションを失効させる |
| `GET` | `/me` | `Bearer` | 現在のユーザーを取得する |

## トークン生成とハッシュ

```php
// 64 hex 文字（256 ビットエントロピー）を生成する
$rawToken   = bin2hex(random_bytes(32));
$tokenHash  = hash('sha256', $rawToken);
$expiresAt  = (new \DateTimeImmutable())->modify('+15 minutes')->format('c');

$this->repo->createMagicLink($userId, $tokenHash, $expiresAt);

// 生のトークンを呼び出し元に返す（メールでユーザーに送信する）
return ['token' => $rawToken];
```

生のトークンは呼び出し元に返され、呼び出し元がメール内の URL パラメーターとしてユーザーに送信します。SHA-256 ハッシュのみが保存されます。`UNIQUE(token_hash)` により、同じハッシュを持つ行が 2 つ存在しないことが保証されます。

## セッショントークン

```php
$rawSessionToken  = bin2hex(random_bytes(32)); // 64 hex 文字
$sessionTokenHash = hash('sha256', $rawSessionToken);
$sessionExpiry    = (new \DateTimeImmutable())->modify('+24 hours')->format('c');

$this->repo->createSession($userId, $sessionTokenHash, $sessionExpiry);

return ['session_token' => $rawSessionToken]; // 一度だけ返す、その後はハッシュのみ
```

セッショントークンは 64 文字の hex で、256 ビットのエントロピーを持ちます。SHA-256 ハッシュとして保存されます。64 文字という長さは、エントロピーソース（`bin2hex(random_bytes(32))`）によって保証されます。

## 検証 — チェックの順序が重要

```php
// 1. ハッシュで検索
$magicLink = $this->repo->findByTokenHash(hash('sha256', $token));
if ($magicLink === null) {
    return 401; // 見つからない
}

// 2. まず有効期限をチェック
if ($magicLink['expires_at'] < date('c')) {
    return 401; // エラーメッセージに 'expired'
}

// 3. 次に used_at をチェック
if ($magicLink['used_at'] !== null) {
    return 401; // エラーメッセージに 'already been used'
}

// 4. 使用済みとしてマーク
$this->repo->markUsed($magicLink['id'], date('c'));

// 5. セッションを作成
```

有効期限は `used_at` の**前に**チェックされます。トークンが期限切れかつ使用済みの場合、エラーメッセージは「already been used」ではなく「expired」になります。これにより、期限切れのトークンが使用済みだったかどうかを、攻撃者がエラーメッセージから知ることを防ぎます。

## ユーザー列挙防止 — 常に 202

```php
public function handleRequest(ServerRequestInterface $request): ResponseInterface
{
    $email = $body['email'] ?? '';
    
    $user = $this->repo->findUserByEmail($email);
    if ($user !== null) {
        // マジックリンクを作成して（本番では）メールを送信する
        $rawToken = bin2hex(random_bytes(32));
        $this->repo->createMagicLink($user['id'], hash('sha256', $rawToken), ...);
    }
    // メールが存在するかどうかにかかわらず常に 202 を返す
    return $this->json->create(['message' => 'If registered, a magic link has been sent.'], 202);
}
```

未登録のメールアドレスへのリクエストにも、登録済みの場合と同じ 202 レスポンスを返します。「email not found」メッセージは決して返されません。

## セッションバリデーション

```php
$token = substr($authHeader, 7); // 'Bearer ' を除去
$tokenHash = hash('sha256', $token);
$session = $this->repo->findSessionByHash($tokenHash);

if ($session === null) {
    return 401; // セッションが見つからない
}
if ($session['revoked_at'] !== null) {
    return 401; // 'revoked'
}
if ($session['expires_at'] < date('c')) {
    return 401; // 'expired'
}
```

3 つのセッションチェック: 存在確認 → 失効確認 → 有効期限確認。ログアウトで失効したセッションには「revoked」を返します。エラーメッセージを明確にするため、「expired」とは区別しています。

## 認証での X-User-Id ヘッダーは無視される

`/me` エンドポイントには有効な `Bearer` セッショントークンが必要です。`X-User-Id` ヘッダー（他のエンドポイントで簡易的な認証として使用）はここでは明示的に無視されます:

```php
// Bearer トークン認証のみ — X-User-Id は受け付けない
$authHeader = $request->getHeaderLine('Authorization');
if (!str_starts_with($authHeader, 'Bearer ')) {
    return 401;
}
```

---

## 脆弱性アセスメント

### V-01 — 有効期限は used チェックの前に拒否される ✅ SAFE

**リスク**: トークンが期限切れかつ使用済みの場合に、それを試した攻撃者が「already been used」エラーを受け取り、使用済みであることを知る。
**判定**: SAFE — 有効期限が最初にチェックされます。期限切れかつ使用済みのトークンには「expired」を返します。

---

### V-02 — セッショントークンはハッシュとして保存される ✅ SAFE

**リスク**: DB が侵害されるとセッショントークンが漏洩する。
**判定**: SAFE — `session_token_hash = SHA-256(raw_token)`。生のトークンは DB に存在しません。

---

### V-03 — 使用済みのマジックリンクは再利用できない ✅ SAFE

**リスク**: 攻撃者がマジックリンク URL を取得して、本来のユーザーが使った後に使用する。
**判定**: SAFE — `used_at` は最初の使用時に設定されます。2 回目の試みは 401「already been used」を返します。

---

### V-04 — ログアウトでセッションが無効化される ✅ SAFE

**リスク**: セッション Cookie/トークンがログアウト後もまだ機能する。
**判定**: SAFE — ログアウトが `revoked_at` を設定します。その後、同じトークンで `/me` にアクセスすると 401「revoked」が返ります。

---

### V-05 — 存在しないメールが 202 を返す ✅ SAFE

**リスク**: 攻撃者が異なるエラーレスポンスを観察してどのメールが登録されているかをチェックする。
**判定**: SAFE — `/auth/request` は常に同じボディで 202 を返します。「not found」が漏れることはありません。

---

### V-06 — 失効したセッションが拒否される ✅ SAFE

**リスク**: 手動で失効させたセッションで引き続きアクセスできてしまう。
**判定**: SAFE — `revoked_at` チェックがアクセスを拒否します。エラーメッセージは「revoked」です。

---

### V-07 — 期限切れセッションが拒否される ✅ SAFE

**リスク**: ずっと前に作成された古いセッションがまだ機能する。
**判定**: SAFE — `expires_at` チェックがアクセスを拒否します。エラーメッセージは「expired」です。

---

### V-08 — マジックリンクトークンがハッシュとして DB に保存される ✅ SAFE

**リスク**: DB が侵害されるとマジックリンクトークンが漏洩し、攻撃者が任意のユーザーとして認証できる。
**判定**: SAFE — `token_hash = SHA-256(raw_token)`。生のトークンは DB に存在しません。

---

### V-09 — マジックリンクが 15 分以内に期限切れになる ✅ SAFE

**リスク**: 有効期間の長いマジックリンクでは、時間が経ってからの傍受やリプレイが可能になる。
**判定**: SAFE — TTL ≤ 900 秒（15 分）がテストで確認済み。

---

### V-10 — セッションに有効期限がある ✅ SAFE

**リスク**: セッションが無期限。古いトークンが永遠に有効。
**判定**: SAFE — `expires_at` がセッション作成時に未来に設定されます。非 null であることが確認済み。

---

### V-11 — セッショントークンのエントロピーが十分 ✅ SAFE

**リスク**: 短いセッショントークンがブルートフォース可能。
**判定**: SAFE — `bin2hex(random_bytes(32))` = 64 hex 文字 = 256 ビットエントロピー。

---

### V-12 — X-User-Id ヘッダーで認証をバイパスできない ✅ SAFE

**リスク**: `X-User-Id: 1` ヘッダーが有効なセッションなしで `/me` へのアクセスを許可する。
**判定**: SAFE — `/me` は `Authorization: Bearer <token>` を要求します。X-User-Id は無視されます。

---

### VULN サマリー

| ID | 脆弱性 | 判定 |
|----|--------|------|
| V-01 | 有効期限 vs used チェック順序 | ✅ SAFE |
| V-02 | DB 内の平文セッショントークン      | ✅ SAFE |
| V-03 | 使用済みマジックリンクの再利用 | ✅ SAFE |
| V-04 | ログアウト後もセッションが有効 | ✅ SAFE |
| V-05 | メール列挙 | ✅ SAFE |
| V-06 | 失効セッションへのアクセス | ✅ SAFE |
| V-07 | 期限切れセッションへのアクセス | ✅ SAFE |
| V-08 | DB 内の平文マジックリンクトークン | ✅ SAFE |
| V-09 | マジックリンク TTL > 15 分 | ✅ SAFE |
| V-10 | セッション有効期限なし | ✅ SAFE |
| V-11 | セッショントークンのエントロピー不足 | ✅ SAFE |
| V-12 | X-User-Id バイパス | ✅ SAFE |

**12 SAFE、0 EXPOSED**

---

## やってはいけないこと

| アンチパターン | リスク |
|---|---|
| マジックリンクトークンを生のまま DB に保存する | DB 侵害で攻撃者が任意のユーザーとして認証できる |
| セッショントークンを生のまま DB に保存する         | DB 侵害で攻撃者がすべての有効なセッションを乗っ取れる  |
| expires_at の前に used_at をチェックする | エラーメッセージから、期限切れトークンが使用済みかどうかが分かる |
| 存在しないメールにエラーを返す | 攻撃者が登録済みメールを列挙できる |
| マジックリンクに TTL なし | トークンが無期限に有効になり、時間が経ってからの傍受攻撃が可能になる |
| セッション有効期限なし | セッションが永遠に有効 |
| Bearer トークンの代わりに X-User-Id を受け入れる | トークンなしで、ヘッダーだけで認証をバイパスできる |
| エントロピーの低いトークン（`rand()` または 8 文字） | ブルートフォース可能なトークン |
| 複数セッションに同じマジックリンクを再利用する | トークンが 1 つ漏れるだけで、攻撃者がさらにセッションを作成できる |
