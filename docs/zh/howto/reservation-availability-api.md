# 操作指南：预约与可用性 API

> **FT 参考**：FT336（`NENE2-FT/reservelog`）——资源预约系统，带半开区间重叠检测、感知状态的可用性查询、取消后重新预约语义和 ATK 攻击者思维攻击评估，17 个测试 / 24 个断言 PASS。

本指南展示如何构建无状态预约 API：预订有生命周期（`active` → `cancelled`），可用性视图按日期范围和状态过滤。

## 数据库结构

```sql
CREATE TABLE resources (
    id   INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT    NOT NULL UNIQUE
);

CREATE TABLE reservations (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    resource_id INTEGER NOT NULL REFERENCES resources(id),
    booker      TEXT    NOT NULL,  -- 不透明标识符（姓名、邮箱、user_id 字符串）
    starts_at   TEXT    NOT NULL,
    ends_at     TEXT    NOT NULL,
    status      TEXT    NOT NULL DEFAULT 'active',  -- 'active' | 'cancelled'
    created_at  TEXT    NOT NULL
);
```

`status` 记录预约是活跃还是已取消。只有 `active` 状态的预约才会阻止后续预订。

## 端点

| 方法 | 路径 | 描述 |
|--------|------|-------------|
| `POST` | `/resources` | 创建资源 |
| `POST` | `/reservations` | 预订时间段 |
| `GET`  | `/reservations/{id}` | 获取预约详情 |
| `DELETE` | `/reservations/{id}` | 取消预约 |
| `GET`  | `/resources/{id}/availability` | 列出范围内的活跃预约 |

## 创建资源

```php
POST /resources
{"name": "Conference Room"}
→ 201  {"id": 1, "name": "Conference Room"}

POST /resources  {}
→ 422  // name 是必填的

// 再次使用相同名称：本试验的实现没有捕获 UNIQUE 约束冲突
POST /resources  {"name": "Conference Room"}
→ 500  // 在你自己的 API 中应捕获它并返回 409
```

## 预订时间段

```php
POST /reservations
{
  "resource_id": 1,
  "booker": "alice",
  "starts_at": "2026-06-01 09:00:00",
  "ends_at": "2026-06-01 10:00:00"
}
→ 201  {"id": 1, "booker": "alice", "status": "active", ...}
```

### 校验

```php
// ends_at 早于 starts_at
→ 422

// starts_at == ends_at（零时长）
→ 422

// 缺少必填字段
{"resource_id": 1}  → 422
```

本试验的实现只做这些检查。它把 `starts_at` 和 `ends_at` 当作普通字符串比较，不检查日期格式（ATK-09），不拒绝过去的日期（ATK-08），也不检查资源是否存在（ATK-05）。

### 重叠检测

重叠检查使用**半开区间**：`[starts_at, ends_at)`。

```php
// 请求体有省略：实际请求要发送所有字段，并使用完整的 "YYYY-MM-DD HH:MM:SS" 值
// 现有预约：09:00–10:00
POST /reservations  {"starts_at": "09:30", "ends_at": "10:30"}  → 409  ❌ 重叠
POST /reservations  {"starts_at": "09:00", "ends_at": "10:00"}  → 409  ❌ 相同
POST /reservations  {"starts_at": "09:15", "ends_at": "09:45"}  → 409  ❌ 包含在内

// 相邻——第一个的结束 == 第二个的开始 → 不冲突
POST /reservations  {"starts_at": "10:00", "ends_at": "11:00"}  → 201  ✅

// 不同资源——即使时间相同也不冲突
POST /reservations  {"resource_id": 2, "starts_at": "09:00", "ends_at": "10:00"}  → 201  ✅
```

```sql
-- 冲突查询（只检查活跃预约）
SELECT COUNT(*) FROM reservations
WHERE resource_id = ?
  AND status = 'active'
  AND starts_at < ?   -- 现有.starts_at < 新.ends_at
  AND ends_at   > ?   -- 现有.ends_at > 新.starts_at
```

本试验的实现把这条查询和 `INSERT` 作为两条独立的语句执行，没有使用事务。这能阻止先后到达的重叠请求，但无法阻止并发请求（ATK-02）。此外，只有当所有存储的值都使用相同的日期格式时，这种比较才是正确的（ATK-03）。

## 获取预约

```php
GET /reservations/1
→ 200  {"id": 1, "booker": "alice", "status": "active", ...}

GET /reservations/999
→ 404
```

## 取消预约

```php
DELETE /reservations/1
→ 200  {"id": 1, "status": "cancelled"}

// 已取消
DELETE /reservations/1
→ 409  // 不能取消两次

// 未找到——本试验的实现不区分这种情况与“已取消”
DELETE /reservations/999
→ 409
```

**取消是软删除**：记录保留，`status = 'cancelled'`。已取消的时间段可以重新预订。

```php
// 取消后，相同时间段可重新预订
DELETE /reservations/1               → 200
POST /reservations  {相同时间段...}   → 201  ✅ 时间段已释放
```

## 可用性视图

```php
GET /resources/1/availability?from=2026-06-01&to=2026-06-02
→ 200
{
  "resource_id": 1,
  "from": "2026-06-01",
  "to": "2026-06-02",
  "reservations": [
    {"id": 1, "booker": "alice", "starts_at": "2026-06-01 09:00:00", "ends_at": "2026-06-01 10:00:00", ...},
    {"id": 2, "booker": "bob",   "starts_at": "2026-06-01 11:00:00", "ends_at": "2026-06-01 12:00:00", ...}
  ]
}

// 已取消的预约不包含在内
// 缺少 from/to 参数
GET /resources/1/availability
→ 422
```

---

## ATK 评估——攻击者思维攻击测试

### ATK-01 — 取消他人的预约 ⚠️ EXPOSED

**攻击**：攻击者猜测或发现预约 ID，发送 `DELETE /reservations/{id}` 取消他人的预订。
**结果**：⚠️ EXPOSED——DELETE 上没有认证检查。知道预约 ID 的任何客户端都可以取消它。缓解措施：要求认证令牌或在预订时签发的秘密取消令牌（类似于预约确认码）。

---

### ATK-02 — 通过快速取消 + 重新预订的双重预订竞态 ⚠️ EXPOSED

**攻击**：攻击者在取消预约的同时重新提交，企图独占该时间段并阻止其他人预订。
**结果**：⚠️ EXPOSED——重叠检查和 `INSERT` 是两条独立的语句，背后既没有事务，也没有约束。取消之后，两个同时到达的预订可能在任何一个插入之前都通过检查；两者都返回 201，该时间段就有了两条 `active` 预约。缓解措施：让检查和插入成为原子操作。在 SQLite 上，使用一条语句（`INSERT INTO reservations (...) SELECT ... WHERE NOT EXISTS (<冲突查询>)`），没有插入任何行时返回 409；或者在 `BEGIN IMMEDIATE` 中执行这两条语句。在 MySQL 或 PostgreSQL 上，先在同一事务中用 `SELECT ... FOR UPDATE` 锁定资源行。仅对开始时间设置 `UNIQUE` 约束，只能阻止相同的开始时间，无法阻止部分重叠。

---

### ATK-03 — 注入重叠以吞并相邻时间段 ⚠️ PARTIALLY BLOCKED

**攻击**：攻击者提交一个预订，其 `starts_at` 被刻意设为与现有预约的边界完全一致，希望“吸收”相邻时间段。
**结果**：⚠️ PARTIALLY BLOCKED——当所有请求都使用相同的日期格式时，半开区间能正常工作：`starts_at == existing.ends_at` 是相邻的，返回 201；任何越过边界的重叠都返回 409。但查询比较的是字符串，因此同一边界换一种写法就能通过：在 `2026-06-01 09:00:00`–`10:00:00` 已被预订的情况下，`2026-06-01T09:00:00`–`2026-06-01T10:00:00` 仍返回 201，造成该时间段的双重预订。缓解措施：在执行冲突查询之前，解析这两个值，并以统一的规范格式（和统一的时区）存储。

---

### ATK-04 — 通过 `booker` 字段的 SQL 注入 🚫 BLOCKED

**攻击**：攻击者发送 `"booker": "alice'; DROP TABLE reservations--"` 来破坏 DB。
**结果**：🚫 BLOCKED——所有查询使用参数化语句。`booker` 作为绑定值插入，从不插值。

---

### ATK-05 — 溢出 `resource_id` 以访问不可达资源 🚫 BLOCKED

**攻击**：攻击者发送 `resource_id: 9999999999999999999` 以绕过校验。
**结果**：🚫 BLOCKED——`resource_id` 必须是正整数。溢出值会被解码为浮点数，并以 422 拒绝。整数范围内的未知 ID（例如 `999`）只由外键拦截：不会存储任何内容，但未捕获的约束冲突会返回 500。如需改为返回 404，请在预订前添加资源存在性检查。

---

### ATK-06 — 取消已取消的预约导致状态混乱 🚫 BLOCKED

**攻击**：攻击者两次发送 `DELETE /reservations/1`，希望第二次调用重新激活预订或破坏状态。
**结果**：🚫 BLOCKED——第二次取消返回 409 Conflict。应用在取消前检查 `status = 'active'`；`status = 'cancelled'` 记录不被修改。

---

### ATK-07 — 大日期范围可用性查询（DoS）⚠️ EXPOSED

**攻击**：攻击者发送 `GET /resources/1/availability?from=2000-01-01&to=2099-12-31` 以获取长达百年的数据。
**结果**：⚠️ EXPOSED——没有强制执行最大范围上限。请求返回 200，并在单个响应中返回该窗口内的所有活跃预约，没有分页。该表也没有适用于此查询的索引，因此每次调用都会扫描全表。缓解措施：限制 `to - from` 窗口（例如 31 天），超出时返回 422，并在 `(resource_id, starts_at)` 上添加索引。

---

### ATK-08 — 预订过去的时间段 ⚠️ EXPOSED

**攻击**：攻击者提交 `starts_at: "2020-01-01 00:00:00"` 创建历史预约，并可能借此操纵报表。
**结果**：⚠️ EXPOSED——服务器只校验 `ends_at > starts_at`。针对 `2020-01-01 00:00:00` 的预订返回 201，并以 `active` 状态存储。缓解措施：检查 `starts_at >= now()`，对过去的预订返回 422。

---

### ATK-09 — 注入无效日期格式 ⚠️ EXPOSED

**攻击**：攻击者发送 `"starts_at": "not-a-date"` 以破坏比较逻辑。
**结果**：⚠️ EXPOSED——从不检查日期格式；这些值只需非空，并按字符串升序排列。`"starts_at": "not-a-date"` 搭配 `"ends_at": "zzz"` 会返回 201 并被存储。有效的 `starts_at` 搭配 `"ends_at": "not-a-date"` 也返回 201，而且从此以后，该资源上所有更晚的时间段都返回 409，因为 `not-a-date` 的排序在任何真实日期之后。缓解措施：用 `DateTimeImmutable::createFromFormat('!Y-m-d H:i:s', ...)` 解析这两个值，要求解析后的值重新格式化时得到相同的字符串，否则返回 422。

---

### ATK-10 — 不存在资源的可用性查询 ✅ SAFE

**攻击**：攻击者查询 `GET /resources/9999/availability?from=...&to=...`，希望泄露数据或绕过认证。
**结果**：✅ SAFE——不检查资源是否存在：未知资源返回 200 和空的 `reservations` 数组。没有数据泄露，也没有可绕过的认证，因为该端点对所有资源都是公开的。客户端无法区分未知资源和空闲资源；如果这一点很重要，请添加返回 404 的存在性检查。

---

### ATK-11 — booker 字段过长（存储滥用）⚠️ EXPOSED

**攻击**：攻击者提交 1 MB 的 `booker` 字符串以耗尽存储。
**结果**：⚠️ EXPOSED——`booker` 没有强制执行最大长度。1,000,000 个字符的值返回 201 并被存储。唯一的限制是 NENE2 对整个请求体默认设置的 1 MiB 上限，超出时返回 413。缓解措施：添加 `MAX_BOOKER_LENGTH` 常量（例如 255 个字符），超出时返回 422。

---

### ATK-12 — 多次取消以释放时间段进行闪电抢订攻击 ⚠️ EXPOSED

**攻击**：攻击者预先同时取消大量预约并快速重新预订以垄断资源。
**结果**：⚠️ EXPOSED——没有任何机制把取消操作与原预订者绑定，也没有限制一个客户端能占用多少时间段。一个匿名客户端就可以取消所有预约（每次返回 200），并以自己的名义重新预订所有时间段（每次返回 201）。重叠检查不起作用，因为取消后这些时间段确实是空闲的；并发的重新预订还可能造成时间段的双重预订（ATK-02）。缓解措施：对取消操作进行认证（ATK-01），限制每个预订者的活跃预约数，对预订和取消进行限流，并让检查和插入成为原子操作（ATK-02）。

---

### ATK 汇总

| ID | 攻击 | 结果 |
|----|--------|--------|
| ATK-01 | 取消他人的预约 | ⚠️ EXPOSED |
| ATK-02 | 通过取消 + 重新预订的双重预订竞态 | ⚠️ EXPOSED |
| ATK-03 | 注入重叠以吞并相邻时间段 | ⚠️ PARTIALLY BLOCKED |
| ATK-04 | 通过 booker 字段的 SQL 注入 | 🚫 BLOCKED |
| ATK-05 | 溢出 resource_id | 🚫 BLOCKED |
| ATK-06 | 取消已取消的预约（状态混乱） | 🚫 BLOCKED |
| ATK-07 | 大日期范围可用性查询 | ⚠️ EXPOSED |
| ATK-08 | 预订过去的时间段 | ⚠️ EXPOSED |
| ATK-09 | 无效日期格式注入 | ⚠️ EXPOSED |
| ATK-10 | 不存在资源的可用性查询 | ✅ SAFE |
| ATK-11 | booker 字段过长 | ⚠️ EXPOSED |
| ATK-12 | 通过闪电抢订垄断资源 | ⚠️ EXPOSED |

**3 BLOCKED，1 SAFE，1 PARTIALLY BLOCKED，7 EXPOSED**——关键：认证取消操作；让重叠检查和插入成为原子操作；校验并规范化日期格式。此外，还应拒绝过去的预订，限制可用性日期范围，限制 booker 字段长度，并限制每个预订者的预订数量。

---

## 反模式

| 反模式 | 风险 |
|---|---|
| DELETE /reservations/{id} 无认证 | 任何客户端都可以取消任何预订 |
| 硬删除已取消预约 | 时间段历史丢失；审计日志出现空隙 |
| 重叠查询中不过滤状态 | 已取消时间段阻止新预订 |
| 重叠检查使用闭区间 | 相邻时间段（结束 = 开始）被误判为冲突 |
| 可用性查询未限制最大日期范围 | 大范围会在单个响应中返回所有活跃预约 |
| 接受 `starts_at >= ends_at` | 零或负时长产生逻辑错误 |
