# 操作指南：活动门票预订

演示支持按用户购票的活动容量管理。
Field Trial：FT196（`../NENE2-FT/ticketlog/`）。包含 ATK-01 至 ATK-12 攻击者思维攻击测试。

## 模式摘要

| 关注点 | 方案 |
|--------|------|
| 容量追踪 | `remaining = capacity - COUNT(tickets)` 在读取时计算 |
| 售罄 | `remaining <= 0` 时返回 409 Conflict |
| 重复购买 | `UNIQUE(event_id, user_id)` → 捕获并发重复购买 |
| 取消时的 IDOR | `user_id` 所有权检查 → 不匹配时返回 403 |
| 管理员密钥 | `hash_equals()` fail-closed（失败即拒绝） |

## ATK-01 至 ATK-12 结果：全部 PASS
