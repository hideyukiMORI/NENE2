---
title: "How-To: Multi-Currency Wallet"
category: product
tags: [wallet, multi-currency, deposit, withdraw, transfer]
difficulty: advanced
related: [multi-currency-money-ledger, point-ledger-api, point-loyalty-system]
---

# How-To: Multi-Currency Wallet

Per-user currency balances with deposit/withdraw/transfer operations.
Field Trial: FT198 (`../NENE2-FT/walletlog/`). Includes a security audit (VULN-A through VULN-L).

## Key patterns
- Balance stored as minor units (cents) — avoids float precision issues
- Self-transfer rejected before any DB operation (422)
- Insufficient funds checked before UPDATE (409)
- IDOR: `WHERE user_id = :uid` on every wallet and transaction query
- Currency validated against a server-defined allow-list

## VULN-A through VULN-L: ALL PASS
