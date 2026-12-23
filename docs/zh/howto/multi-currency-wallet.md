# 操作指南：多货币钱包

每个用户的货币余额，支持存款/取款/转账操作。
Field Trial：FT198（`../NENE2-FT/walletlog/`）。包含 VULN-A 至 VULN-L 安全审计。

## 关键模式
- 余额以最小单位（分）存储——避免浮点精度问题
- 在任何 DB 操作之前拒绝自我转账（422）
- 在 UPDATE 之前检查余额不足（409）
- IDOR：每条钱包和交易查询都带 `WHERE user_id = :uid`
- 货币依据服务端定义的白名单进行校验

## VULN-A 至 VULN-L：全部 PASS
