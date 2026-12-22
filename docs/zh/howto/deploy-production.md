# 部署到生产环境

本指南涵盖在生产环境中运行基于 NENE2 的应用程序所需的最基本步骤：构建生产镜像、安全管理环境变量以及在应用前面部署反向代理。

**前提条件**：您的应用程序可通过 `docker compose up -d app` 在本地正常运行。

---

## 1. 构建生产 Docker 镜像

开发镜像挂载源目录并包含开发工具。对于生产环境，请构建仅包含运行时依赖项的独立镜像。

创建 `docker/php/Dockerfile.prod`：

```dockerfile
# 阶段 1 — 安装依赖
FROM composer:2 AS vendor
WORKDIR /app
COPY composer.json composer.lock ./
RUN composer install \
    --no-dev \
    --no-interaction \
    --no-progress \
    --optimize-autoloader \
    --prefer-dist

# 阶段 2 — 运行时镜像
FROM php:8.4-apache AS runtime

RUN apt-get update \
    && apt-get install -y --no-install-recommends unzip \
    && docker-php-ext-install pdo_mysql \
    && rm -rf /var/lib/apt/lists/* \
    && a2enmod rewrite \
    && printf '<Directory /var/www/html/public_html>\n    AllowOverride All\n    Require all granted\n</Directory>\n' \
       > /etc/apache2/conf-available/nene2.conf \
    && a2enconf nene2 \
    && sed -ri -e 's!/var/www/html!/var/www/html/public_html!g' /etc/apache2/sites-available/*.conf \
    && sed -ri -e 's!/var/www/!/var/www/html/public_html!g' /etc/apache2/apache2.conf

WORKDIR /var/www/html

# 复制应用程序源代码
COPY public_html/ public_html/
COPY src/         src/
COPY config/      config/
COPY templates/   templates/

# 从阶段 1 复制生产环境的 vendor
COPY --from=vendor /app/vendor vendor/

# 复制 composer 文件（自动加载器需要）
COPY composer.json composer.lock ./

EXPOSE 80
```

构建并推送：

```bash
docker build -f docker/php/Dockerfile.prod -t my-registry/my-app:latest .
docker push my-registry/my-app:latest
```

---

## 2. 安全管理环境变量

切勿在生产镜像中包含 `.env` 文件。通过平台的密钥管理注入环境变量。

### 必需变量

| 变量 | 生产值 |
|------|--------|
| `APP_ENV` | `production` |
| `APP_DEBUG` | `false` |
| `DB_ADAPTER` | `mysql` |
| `DB_HOST` | 托管数据库主机名 |
| `DB_PORT` | `3306` |
| `DB_NAME` | 您的数据库名称 |
| `DB_USER` | 您的数据库用户名 |
| `DB_PASSWORD` | 来自密钥存储 — 切勿硬编码 |
| `NENE2_MACHINE_API_KEY` | 来自密钥存储 — 切勿硬编码 |

### 示例：使用密钥文件的 Docker Compose

```yaml
# compose.prod.yaml
services:
  app:
    image: my-registry/my-app:latest
    env_file:
      - .env.production     # 不提交 — 由 CI/CD 或密钥管理器注入
    ports:
      - "127.0.0.1:8080:80"   # 仅绑定到回环地址 — 前面有 Nginx
    restart: unless-stopped
```

```bash
# .env.production （位于服务器上，不在 git 中）
APP_ENV=production
APP_DEBUG=false
DB_ADAPTER=mysql
DB_HOST=db.internal
DB_PORT=3306
DB_NAME=myapp
DB_USER=myapp
DB_PASSWORD=<from secret manager>
NENE2_MACHINE_API_KEY=<from secret manager>
```

### 各平台的注入方式

| 平台 | 方式 |
|----------|--------|
| Docker Swarm | `docker secret create` + compose 中的 `secrets:` |
| Kubernetes | `Secret` 资源 + `envFrom` |
| AWS ECS | 任务定义中引用 Parameter Store / Secrets Manager 的密钥 |
| Railway / Render / Fly.io | 控制台中的环境变量设置 |

---

## 3. 在应用前面部署反向代理

NENE2 的 Apache 容器并非为直接暴露在互联网上而设计。请在它前面部署 Nginx、Caddy 或云负载均衡器。

### Nginx 示例

```nginx
server {
    listen 443 ssl http2;
    server_name api.example.com;

    ssl_certificate     /etc/ssl/certs/api.example.com.crt;
    ssl_certificate_key /etc/ssl/private/api.example.com.key;

    location / {
        proxy_pass         http://127.0.0.1:8080;
        proxy_set_header   Host              $host;
        proxy_set_header   X-Real-IP         $remote_addr;
        proxy_set_header   X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header   X-Forwarded-Proto $scheme;
        proxy_read_timeout 30s;
    }
}

server {
    listen 80;
    server_name api.example.com;
    return 301 https://$host$request_uri;
}
```

### Caddy 示例

```caddyfile
api.example.com {
    reverse_proxy localhost:8080
}
```

Caddy 会通过 Let's Encrypt 自动配置 TLS 证书。

---

## 4. 生产环境中的 JWT 认证

> **警告**：`LocalBearerTokenVerifier`（内置的 HS256 实现）**仅供本地开发和测试使用**。
> 它不使用任何外部库，也不具备生产环境 JWT 校验所需的安全加固（密钥轮换、RS256 非对称密钥、
> 吊销、超出基本 `exp`/`nbf` 检查的时钟偏移容忍等）。
>
> 在部署使用 Bearer JWT 认证的应用之前：
>
> 1. 使用生产级库（如 [`firebase/php-jwt`](https://github.com/firebase/php-jwt) 或
>    [`lcobucci/jwt`](https://github.com/lcobucci/jwt)）实现 `TokenVerifierInterface` 和
>    `TokenIssuerInterface`。
> 2. 使用非对称密钥（RS256 或 ES256），使 API 无需持有签名密钥即可验证令牌。
> 3. 不要在生产环境中设置 `NENE2_LOCAL_JWT_SECRET` — 它只应出现在开发用的 `.env` 文件中。
>
> 完整理由参见 [ADR 0008](../../adr/0008-jwt-authentication.md)。

---

## 5. 生产安全检查清单

在接收流量之前，请确认：

- [ ] `APP_ENV=production` — 禁用开发错误详情
- [ ] `APP_DEBUG=false` — 抑制 HTTP 响应中的堆栈跟踪
- [ ] 数据库凭据来自密钥存储，而非镜像中的 `.env`
- [ ] `NENE2_MACHINE_API_KEY` 为强随机值（≥ 32 字符）
- [ ] JWT：`LocalBearerTokenVerifier` 已替换为生产级库（参见上文 §4）
- [ ] 生产环境**未**设置 `NENE2_LOCAL_JWT_SECRET`
- [ ] 容器端口绑定到回环地址（`127.0.0.1:8080`）或私有网络，而非 `0.0.0.0`
- [ ] TLS 在反向代理处终止
- [ ] `X-Forwarded-For` / `X-Real-IP` 头仅由代理设置
- [ ] Apache 的 `ServerTokens` 设置为 `Prod`，`ServerSignature` 设置为 `Off`（添加到 `Dockerfile.prod`）

---

## 6. 部署后验证

```bash
# 健康检查
curl -fsS https://api.example.com/health

# 机器客户端冒烟检查
curl -fsS -H 'X-NENE2-API-Key: <key>' https://api.example.com/machine/health
```

`/health` 的预期响应：

```json
{ "status": "ok", "service": "NENE2" }
```

---

## 7. Problem Details 类型 URI

NENE2 的错误响应包含如下形式的 `type` URI：

```
https://nene2.dev/problems/validation-failed
```

`nene2.dev` 是 NENE2 框架的注册域名。内置错误类型的页面会自动在该域名下解析，标准错误集无需任何配置。

如果您的项目定义了**自定义问题类型**（例如 `payment-failed`），并希望这些 URI 解析到您自己的域名，请在 `.env` 中设置 `PROBLEM_DETAILS_BASE_URL`：

```ini
PROBLEM_DETAILS_BASE_URL=https://problems.example.com/
```

`type` URI 应保持稳定。上线后更改它会破坏根据 `type` 值进行分支处理的客户端。

---

## 延伸阅读

- [教程：您的第一个 API](../tutorial/first-api.md)
- [操作指南：添加数据库端点](add-database-endpoint.md)
- [开发：设置指南](../development/setup.md)
- [说明：为什么使用 Problem Details？](../explanation/why-problem-details.md)
