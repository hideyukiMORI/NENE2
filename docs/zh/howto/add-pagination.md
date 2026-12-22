# 添加分页

本指南介绍如何使用 `Nene2\Http` 中的 `PaginationQueryParser` 辅助类，为集合端点添加 `?limit=` / `?offset=` 分页功能。

## 前提条件

- 有一个可用的集合处理器（如 `ListNotesHandler`）。
- 处理器返回包含 `items`、`limit` 和 `offset` 的 JSON 响应结构。

## 步骤 1 — 调用 `PaginationQueryParser::parse()`

用解析器取代手动提取查询参数的代码。它会验证这些值，并在超出范围时抛出 `ValidationException`（→ 422）。

```php
use Nene2\Http\PaginationQueryParser;

public function handle(ServerRequestInterface $request): ResponseInterface
{
    $pagination = PaginationQueryParser::parse($request); // 默认：limit=20, max=100

    $output = $this->useCase->execute(
        new ListWidgetsInput($pagination->limit, $pagination->offset),
    );

    return $this->response->create([
        'items'  => /* 映射 $output->items */,
        'limit'  => $output->limit,
        'offset' => $output->offset,
    ]);
}
```

`PaginationQuery` 是一个包含两个属性的 readonly DTO：`limit: int` 和 `offset: int`。

## 步骤 2 — 自定义限制（可选）

传入 `$defaultLimit` 和 `$maxLimit` 来覆盖默认值（20 和 100）：

```php
$pagination = PaginationQueryParser::parse($request, defaultLimit: 10, maxLimit: 50);
```

| 参数 | 默认值 | 含义 |
|---|---|---|
| `$defaultLimit` | `20` | 当 `?limit=` 缺失时使用的值 |
| `$maxLimit` | `100` | 允许的最大值；超出则返回 422 |

## 步骤 3 — 处理 422 错误

`PaginationQueryParser::parse()` 在以下情况下抛出 `ValidationException`：

- `limit < 1` 或 `limit > $maxLimit`
- `offset < 0`

`ErrorHandlerMiddleware` 会自动将 `ValidationException` 映射为 `422 validation-failed`，处理器中无需额外错误处理。

**422 响应示例：**

```json
{
  "type": "https://nene2.dev/problems/validation-failed",
  "title": "Validation Failed",
  "status": 422,
  "detail": "The request body contains invalid values.",
  "errors": [
    { "field": "limit", "message": "limit must be between 1 and 100.", "code": "out_of_range" }
  ]
}
```

## 工作原理

`PaginationQueryParser::parse()` 读取 PSR-7 请求的 `getQueryParams()`，将值转换为 `int`，进行验证后返回 `PaginationQuery` DTO。非数字值会被转换为 `0`（PHP 的 `(int)` 转换行为）；非数字的 `limit` 随后会被 `limit < 1` 检查捕获。

## 第 4 步 — 使用 `PaginationResponse` 标准化响应结构

`PaginationResponse` 是一个 readonly DTO，用于构建标准的列表响应结构。请用它代替手动构造数组：

```php
use Nene2\Http\PaginationResponse;

return $this->response->create(
    (new PaginationResponse(
        items:  array_map(fn ($item) => ['id' => $item->id, 'name' => $item->name], $output->items),
        limit:  $output->limit,
        offset: $output->offset,
    ))->toArray(),
);
```

`toArray()` 返回 `['items' => ..., 'limit' => ..., 'offset' => ...]`。

## 第 5 步 — 包含总记录数（可选）

当仓库支持计数查询时，向 `PaginationResponse` 传入 `total`，客户端无需额外请求即可判断最后一页：

```php
// 在仓库中：
public function countAll(): int
{
    $rows = $this->query->select('SELECT COUNT(*) AS n FROM widgets', []);
    return (int) ($rows[0]['n'] ?? 0);
}

// 在处理器中：
$total = $this->repository->countAll();

return $this->response->create(
    (new PaginationResponse(
        items:  /* ... */,
        limit:  $output->limit,
        offset: $output->offset,
        total:  $total,
    ))->toArray(),
);
```

返回的响应：

```json
{
    "items":  [ /* ... */ ],
    "limit":  20,
    "offset": 0,
    "total":  42
}
```

当 `total` 为 `null`（默认）时，响应中不包含该键。

> **权衡**：`COUNT(*)` 会使每次请求多执行一次查询。如果集合很大且开销不可接受，可省略 `total`，
> 让客户端通过 `items.length < limit` 判断是否为最后一页。

## 步骤 6 — 使用 `QueryStringParser` 解析其他查询参数

对于 `limit`/`offset` 之外的过滤参数，请使用 `QueryStringParser`。

```php
use Nene2\Http\QueryStringParser;

$search = QueryStringParser::string($request, 'search');   // ?string
$page   = QueryStringParser::int($request, 'page');        // ?int
$active = QueryStringParser::bool($request, 'is_active');  // ?bool

// 逗号分隔的多值：?tags=php,lang → ['php', 'lang']
$tags = QueryStringParser::commaSeparated($request, 'tags'); // list<string>|null

// PHP 风格的重复键：?tags[]=php&tags[]=api → ['php', 'api']
$tags = QueryStringParser::array($request, 'tags'); // list<string>|null
```

`commaSeparated()` 按逗号拆分、去除空白并移除空值；当参数不存在或过滤后为空列表时返回 `null`。

`array()` 处理 PHP 风格的重复键（`?key[]=v1&key[]=v2`）。PSR-7 实现会在 `getQueryParams()` 中
将其解析为 `['key' => ['v1', 'v2']]`。当键不存在或值不是数组时返回 `null`。

## 另请参阅

- `src/Example/Note/ListNotesHandler.php` — 使用 `PaginationResponse` 的参考实现
- `src/Example/Tag/ListTagsHandler.php` — 第二个示例
- `Nene2\Http\PaginationQuery` — 解析后参数的 readonly DTO
- `Nene2\Http\PaginationQueryParser` — 解析器类
- `Nene2\Http\PaginationResponse` — 列表响应结构 DTO
- `Nene2\Http\QueryStringParser` — 其他查询参数的类型化辅助方法
