# 认证边界策略

NENE2 将认证视为显式的应用边界，而非隐藏的框架魔法。

本策略为机器客户端、MCP 工具和未来认证中间件所使用的 API 密钥和令牌确定了初始方向。

## 定位

认证和授权是显式的中间件边界。

默认方向：

- API 密钥用于机器客户端和 MCP 工具。
- 当应用采用 Bearer 令牌时，将其用于用户或服务认证。
- 会话认证适用于需要服务端浏览器会话的应用。
- 只有在相应的中间件行为已经实现时，才应添加 OpenAPI 安全方案。
- 机密绝不能提交到仓库、写入日志或通过 MCP 元数据暴露。

首个实现的中间件路径是针对机器客户端端点的 API 密钥检查，使用：

```text
X-NENE2-API-Key
```

如果已配置，密钥值从 `NENE2_MACHINE_API_KEY` 加载。仅做公开端点的本地开发时不要设置它；测试受保护路由时请在仓库外设置。

首条受保护路径的本地冒烟测试流程记录在 `docs/development/machine-client-smoke.md` 中。

## API 密钥

API 密钥是非人类客户端的长期凭证。

使用 API 密钥的场景：

- 调用本地 HTTP API 的本地 MCP 工具
- 服务间检查工具
- 需要稳定且限定范围的访问权限的机器客户端

API 密钥应具备：

- 所有者
- 环境
- 范围列表
- 创建时间
- 最后使用时间（在具备存储时）
- 轮换或吊销途径

不要将原始 API 密钥放入 OpenAPI 示例、MCP 工具目录、日志、截图或已提交的配置中。

## Bearer 令牌

Bearer 令牌是在 `Authorization` 请求头中发送的请求凭证。

使用 Bearer 令牌的场景：

- 短期用户认证
- 具有明确范围的服务认证
- 未来的 OAuth 或第一方令牌流程

即使 Bearer 令牌是短期的，也应将其视为机密。

在认证适配器出现之前，框架不应限定某一种令牌格式。JWT、不透明令牌或外部身份提供商的令牌日后可由适配器支持。

## JWT 认证（ADR 0008）

NENE2 提供 `BearerTokenMiddleware`，这是一个 PSR-15 中间件，它读取 `Authorization: Bearer <token>`，并将验证委托给 `TokenVerifierInterface`。

框架**不附带任何生产级 JWT 验证器**（`LocalBearerTokenVerifier` 仅用于本地开发和测试）。应用通过该接口接入自己偏好的库。推荐从 `firebase/php-jwt` 开始：

```bash
composer require firebase/php-jwt
```

### 装配示例

```php
use Firebase\JWT\JWT;
use Firebase\JWT\Key;
use Nene2\Auth\BearerTokenMiddleware;
use Nene2\Auth\TokenVerificationException;
use Nene2\Auth\TokenVerifierInterface;

$verifier = new class ($secret) implements TokenVerifierInterface {
    public function __construct(private readonly string $secret) {}

    public function verify(string $token): array
    {
        try {
            $decoded = JWT::decode($token, new Key($this->secret, 'HS256'));
            return (array) $decoded;
        } catch (\Exception $e) {
            throw new TokenVerificationException($e->getMessage(), previous: $e);
        }
    }
};

// 管道位置 6——CORS 之后、路由之前
$pipeline->pipe(new BearerTokenMiddleware($problemDetails, $verifier));
```

### 成功时设置的请求属性

| 属性 | 值 |
|-----------|-------|
| `nene2.auth.credential_type` | `"bearer"` |
| `nene2.auth.claims` | `array<string, mixed>`——解码后的 JWT 载荷 |

### 失败响应

令牌缺失或无效时，返回带有 `application/problem+json` 和 `WWW-Authenticate: Bearer` 质询头（RFC 6750）的 HTTP 401。

完整的决策记录见 `docs/adr/0008-jwt-authentication.md`。

## 范围

范围描述允许的能力。

初始的范围命名应保持精简、易读：

- `read:system`
- `read:health`
- `read:docs`
- `write:*` 仅在写入工具设计完成后使用
- `admin:*` 仅在管理策略有文档记录后使用

MCP 工具应在生产使用前声明其所需的最小范围。

## 本地开发

只有当占位符凭证明确不属于机密、并作为示例记录在案时，本地开发才可使用它们。

本地工具可以：

- 当端点有意公开时，不带凭证调用本地的公开 HTTP 端点
- 使用在仓库外生成的、仅用于测试的 API 密钥
- 记录所需的环境变量名称但不包含值

本地工具不得：

- 通过 MCP 工具读取 `.env` 值
- 在命令输出中打印凭证
- 依赖开发者的私有凭证存储
- 以可能被误认为是生产行为的方式绕过认证

## 生产预期

生产环境的认证在实现之前需要经过明确的设计。

启用生产环境的凭证之前，请先用文档说明：

- 凭证类型
- 所有者和轮换流程
- 允许的环境
- 所需范围
- 存储后端
- 审计字段
- 凭证缺失、无效、过期或权限不足时的失败行为

凭证验证失败应使用 Problem Details 响应，且不得透露机密值是否存在。

## 日志和可观测性

日志可包含：

- 请求 ID
- 凭证类型
- 凭证所有者 ID（在安全的情况下）
- 范围名称
- 认证结果
- 失败原因类别

日志不得包含：

- 原始 API 密钥
- Bearer 令牌
- Cookie
- Authorization 请求头
- 可能有助于攻击的凭证哈希

## OpenAPI 和 MCP

OpenAPI 安全方案应与已实现的中间件匹配。

添加安全方案时，OpenAPI 应描述：

- 凭证位置
- 所需范围
- `401` 和 `403` Problem Details 响应
- 不含真实机密的示例

MCP 元数据应引用所需范围，而非原始凭证。

在认证、授权、审计、请求 ID 传播和确认机制到位之前，不得实现写入、管理和破坏性 MCP 工具。
