# 测试数据库策略

NENE2 的数据库适配器测试默认应具有确定性，且不应依赖开发者专用的数据库服务器。

## 默认策略

由框架维护的数据库适配器测试优先使用 SQLite 内存数据库。

原因：

- 测试在现有 PHP 容器内运行
- 无需本地 MySQL 或 PostgreSQL 凭证
- 每个测试可以创建自己的 schema
- 运行速度足以满足 `composer check`
- 适配器仍然易于检查和理解

仅运行数据库适配器检查的默认命令：

```bash
docker compose run --rm app composer test:database
```

`composer check` 仍会运行包含数据库适配器测试的完整 PHPUnit 套件。

## 测试形式

数据库适配器测试应：

- 在测试内创建 schema
- 使用小规模、确定性的数据集
- 避免使用类似生产环境的凭证
- 避免依赖迁移状态（除非测试明确针对迁移）
- 优先使用类型化配置对象而非原始环境变量
- 将 SQL 预期值放在被测适配器附近

## 外部数据库

对于 SQLite 无法覆盖的适配器行为，可通过 Docker Compose 使用 MySQL 进行验证。

启动服务并运行可选命令：

```bash
docker compose up -d mysql
docker compose run --rm app composer test:database:mysql
```

该路径针对真实的 MySQL 服务，验证 PDO MySQL 的连接创建、参数化查询执行和事务回滚。

在 CI 具备有文档记录的服务容器和安全凭证之前，外部数据库测试保持可选。它不会阻塞默认的本地 `composer check` 路径。

Docker Compose 默认使用仅限本地的开发凭证。必要时用环境变量覆盖，不要提交真实的数据库机密信息。

## 迁移测试

迁移测试应与 Repository 适配器测试分离。

引入迁移测试时，需定义：

- CI 中使用的数据库服务
- 如何在各次运行之间重置 schema
- 是否允许使用种子数据
- 要运行的 Composer 命令
- 迁移有意不可逆时的行为
