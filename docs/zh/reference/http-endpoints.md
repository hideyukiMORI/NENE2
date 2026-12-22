# HTTP 端点

NENE2 示例应用公开的所有端点。
所有 JSON 响应均遵循 `docs/openapi/openapi.yaml` 中定义的 schema。

## 健康检查与诊断

| 方法 | 路径 | 认证 | 响应 |
|---|---|---|---|
| `GET` | `/health` | 无 | `200` `{ service, status[, checks] }`；任一检查失败时返回 `503` |
| `GET` | `/examples/ping` | 无 | `200` `{ message }` |
| `GET` | `/` | 无 | `200` `{ name, description, status }` JSON 冒烟测试响应 |

## Notes（笔记）

| 方法 | 路径 | 认证 | 成功 | 错误 |
|---|---|---|---|---|
| `GET` | `/examples/notes` | 无 | `200` | `422` |
| `POST` | `/examples/notes` | 无 | `201` | `400`、`413`、`422` |
| `GET` | `/examples/notes/{id}` | 无 | `200` | `404`、`413` |
| `PUT` | `/examples/notes/{id}` | 无 | `200` | `400`、`404`、`413`、`422` |
| `DELETE` | `/examples/notes/{id}` | 无 | `204` | `404` |

## Tags（标签）

| 方法 | 路径 | 认证 | 成功 | 错误 |
|---|---|---|---|---|
| `GET` | `/examples/tags` | 无 | `200` | `422` |
| `POST` | `/examples/tags` | 无 | `201` | `400`、`413`、`422` |
| `GET` | `/examples/tags/{id}` | 无 | `200` | `404` |
| `PUT` | `/examples/tags/{id}` | 无 | `200` | `400`、`404`、`422` |
| `DELETE` | `/examples/tags/{id}` | 无 | `204` | `404` |

## 受保护端点（机器客户端）

| 方法 | 路径 | 认证 | 成功 | 错误 |
|---|---|---|---|---|
| `GET` | `/examples/protected` | `Bearer` 令牌 | `200` | `401` |

对受保护端点的请求必须带有有效的 `Authorization: Bearer <token>` 请求头，其中的 JWT 使用 `NENE2_LOCAL_JWT_SECRET` 签名。

## 响应结构

**集合响应的外层结构**（Notes 和 Tags 共用）：

```json
{ "items": [...], "limit": 20, "offset": 0 }
```

**Note 对象**：

```json
{ "id": 1, "title": "My note", "body": "Content here" }
```

**Tag 对象**：

```json
{ "id": 1, "name": "backend" }
```

错误响应遵循 [RFC 9457 Problem Details](./problem-details-types)。
