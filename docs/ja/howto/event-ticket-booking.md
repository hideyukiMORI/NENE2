# ハウツー: イベントチケット予約

ユーザーごとのチケット購入に対応した、イベントのキャパシティ管理の例を示します。
Field Trial: FT196（`../NENE2-FT/ticketlog/`）。ATK-01〜ATK-12 クラッカー視点の攻撃テストを含みます。

## パターンまとめ

| 関心事 | アプローチ |
|---|---|
| キャパシティ追跡 | `remaining = capacity - COUNT(tickets)` を読み込み時に計算 |
| 売り切れ | `remaining <= 0` の場合 409 Conflict |
| 重複購入 | `UNIQUE(event_id, user_id)` → 並行する重複購入を検出 |
| キャンセル時の IDOR | `user_id` 所有権チェック → 不一致の場合 403 |
| 管理者キー | `hash_equals()` フェイルクローズ |

## ATK-01〜ATK-12 結果: 全件 PASS
