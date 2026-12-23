---
title: "How-To: Event Ticket Booking"
category: product
tags: [booking, tickets, capacity, concurrency, inventory]
difficulty: intermediate
related: [resource-booking, prevent-double-booking, resource-reservation]
---

# How-To: Event Ticket Booking

Demonstrates event capacity management with per-user ticket purchasing.
Field Trial: FT196 (`../NENE2-FT/ticketlog/`). It includes the ATK-01 through ATK-12 cracker attack tests.

## Pattern summary

| Concern | Approach |
|---|---|
| Capacity tracking | `remaining = capacity - COUNT(tickets)` computed on read |
| Sold-out | 409 Conflict when `remaining <= 0` |
| Duplicate purchase | `UNIQUE(event_id, user_id)` → catches concurrent duplicate purchases |
| IDOR on cancellation | `user_id` ownership check → 403 if mismatch |
| Admin key | `hash_equals()` fail-closed |

## ATK-01 through ATK-12 results: ALL PASS
