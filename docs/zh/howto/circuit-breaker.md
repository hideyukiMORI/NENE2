# 操作指南：熔断器

> **FT 参考**：FT298（`NENE2-FT/circuitlog`）——熔断器模式：关闭/打开/半开三状态机，可配置失败阈值，基于超时的自动半开转换，熔断器打开时返回 503 Service Unavailable，只读的 `isCallAllowed()` 检查，15 个测试 / 28 个断言 PASS。

熔断器模式可防止调用外部服务时的级联故障。它不会让缓慢或失败的调用堆积，而是立即让熔断器跳闸，并在依赖项恢复之前一直拒绝调用。

## 三种状态

```
关闭 ──（N次连续失败）──▶ 打开 ──（超时结束）──▶ 半开
  ▲                                                    │
  └──────────────────（成功）─────────────────────────┘
  半开 ──（失败）──▶ 打开
```

| 状态 | 行为 |
|------|------|
| **关闭（Closed）** | 正常——调用正常通过。每次错误时失败计数递增。 |
| **打开（Open）** | 调用立即被拒绝，返回 503。连续失败 `failure_threshold` 次后进入打开状态，并持续 `timeoutSeconds` 秒。 |
| **半开（Half-Open）** | 允许探测调用。成功 → 关闭（重置）。失败 → 再次打开。 |

## 数据库结构

```sql
CREATE TABLE IF NOT EXISTS circuits (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    name              TEXT    NOT NULL UNIQUE,
    state             TEXT    NOT NULL DEFAULT 'closed',
    failure_count     INTEGER NOT NULL DEFAULT 0,
    failure_threshold INTEGER NOT NULL DEFAULT 5,
    open_until        TEXT,
    half_open_at      TEXT,
    last_failure_at   TEXT,
    updated_at        TEXT    NOT NULL
);
```

熔断器名称通常是外部服务标识符（例如 `payment-gateway`、`email-svc`）。可以同时存在多个独立的熔断器。

## 记录结果

```php
// 调用外部服务成功后：
$this->repo->recordSuccess($circuitName, $now);

// 调用失败后：
$this->repo->recordFailure($circuitName, $now, timeoutSeconds: 30);
```

`recordFailure()` 决定状态转换：
- 如果 `failure_count + 1 >= failure_threshold` → 将状态设置为 `open`，计算 `open_until = now + timeout`。
- 如果仍低于阈值 → 递增 `failure_count`，保持 `closed`。
- 如果处于 `half_open` 状态 → 任何失败都会立即重新打开熔断器。

## 检查是否允许调用

```php
$circuit = $this->repo->maybeTransitionToHalfOpen($name, $now);

if (!$circuit->isCallAllowed($now)) {
    // 立即返回 503——不调用外部服务
    return $problems->create($request, 'service-unavailable', 'Circuit is open.', 503);
}

// 尝试调用...
```

在每个请求的 `isCallAllowed()` 检查之前调用 `maybeTransitionToHalfOpen()`。一旦超过 `open_until`，它就会执行 `Open → Half-Open` 状态转换，放行探测调用。

```php
public function isCallAllowed(string $now): bool
{
    return match ($this->state) {
        CircuitState::Closed   => true,
        CircuitState::Open     => $now >= ($this->openUntil ?? ''),
        CircuitState::HalfOpen => true,
    };
}
```

## 半开时序

`Open → Half-Open` 转换是惰性的：它在 `open_until` 过期后下次调用 `maybeTransitionToHalfOpen()` 时发生。这是有意为之——避免后台定时器，将状态变更与传入请求绑定。

## 失败阈值和超时调优

| 依赖类型 | 建议阈值 | 建议超时 |
|---------|---------|---------|
| 数据库（关键） | 3–5 | 10–30 秒 |
| 外部 API | 5–10 | 30–60 秒 |
| 非关键服务 | 10–20 | 60–120 秒 |

较高的阈值可以减少由临时抖动引起的误报。较长的超时给依赖项更多恢复时间，但会延长客户可见的降级时间。

## 每个服务使用独立的熔断器

对不同的故障域使用不同的熔断器名称：

```
payment-gateway/charge
payment-gateway/refund
email-svc/transactional
email-svc/marketing
```

这样可以防止退款端点的故障阻塞扣款请求。

## 熔断器打开时的响应

返回 `503 Service Unavailable`，并在响应体中包含 `open_until`，使客户端知道何时重试：

```php
return $problems->create($request, 'service-unavailable', 'Circuit is open.', 503, null, [
    'open_until' => $circuit->openUntil,
]);
```

能正确处理 `503` 的客户端和负载均衡器可以在熔断器打开期间停止路由到此实例。

## 设计决策

**为什么把状态存储在数据库中，而不是内存中？** 内存状态在重启时丢失，且无法在 PHP-FPM worker 之间共享。数据库状态在所有 worker 之间保持一致，并且在重启后仍能保留，代价是每次受保护调用需要额外一次数据库查询。对于高吞吐量场景，可考虑使用 Redis 的原子递增操作。

**为什么使用惰性半开转换？** 主动的后台转换需要调度器或守护进程。惰性转换更简单，无需调度器，对于大多数 web API 来说已足够——因为请求量足以确保检查及时运行。

**为什么任何一次成功都会重置 `failure_count`？** 这是“连续失败”语义。另一种方式是“滑动窗口内的失败率”（例如，过去 60 秒内 >50% 失败）。滑动窗口对流量低但稳定的服务更准确；对于要么正常、要么完全宕机的服务，统计连续失败次数更简单，也已足够。

---

## 反模式

| 反模式 | 风险 |
|---|---|
| 无 `UNIQUE(name)` 约束 | 并发创建会为同一熔断器产生多行 |
| 熔断器打开状态未设置超时 | 触发阈值后熔断器永久打开 |
| 无半开状态 | 熔断器直接从打开变为关闭；无探测验证 |
| 熔断器打开时返回 200 | 调用者认为调用成功；下游错误被隐藏 |
| 503 响应中无 `open_until` | 调用者立即重试（惊群效应）；需包含重试时间 |
| 接受字符串 `"true"` 作为成功标志 | JSON 类型混淆；严格使用 `is_bool()` |
| 不先调用 `maybeTransitionToHalfOpen()` 就检查 `isCallAllowed()` | 打开的熔断器永远不会变为半开；`open_until` 之后调用会在没有探测状态的情况下直接通过 |
| 仅使用内存状态 | worker 重启时状态丢失；PHP-FPM worker 之间无法共享 |
