# 系统集成：额外密钥请求头 + AWS SigV4 认证 实施计划

用户确认：「加上集成方式，用来支持更多的可能」。目标是让 Google Ads（OAuth + `developer-token` 请求头）与 Amazon SES v2（AWS SigV4）能直接接成系统集成，不再需要客户自己的中转服务。

## 设计

### 定义（资产 config，不含密钥）

- `secretHeaders?: { name, description?, required?, shared? }[]`（最多 10 个）：每次调用都要带、值是密钥的请求头。
  - `name` 只能是 `[A-Za-z0-9-]`，大小写不敏感地唯一；不能和固定请求头 `headers` 重名；不能是保留头（Authorization、Proxy-Authorization、Host、Cookie、Connection、Content-Length、Content-Type、Transfer-Encoding 等、`X-Amz-*`、api_key 认证自己的头名）。
  - `required` 默认 true：必填的没填 → 连接状态是未连接，调用 409 `integration_not_connected`。
  - `shared`（只对 `credentialScope=user` 有意义）：true 表示这个头属于集成本身（像 OAuth 的 Client Secret），由所有者在工作空间凭据里填一份、所有人共用——Google Ads 的 developer token 就是这种；false（默认）表示每个人填自己的。`credentialScope=workspace` 时一律在工作空间凭据里。
  - 固定请求头里出现名字像密钥的头时，错误提示改为「请改用 secretHeaders 声明」。
- `auth.type` 新增 `aws_sigv4`，带 `auth.aws: { region, service }`（不是密钥，与 baseUrl 一起写在定义里）。baseUrl 是 `<service>.<region>.amazonaws.com` 形式而 region 对不上时拒绝保存。

### 凭据信封（加密，不出服务端）

- `headers?: Record<小写头名, 值>`：值不能含换行，最长 4000。
- `aws?: { accessKeyId, secretAccessKey, sessionToken? }`。
- `PUT /integrations/:id/credentials`：没给 `headers` 时保留已有的额外请求头（重填主凭据不会把它们丢掉）。
- 新增 `PUT /integrations/:id/credentials/headers` `{ scope, headers: { 名: 值 | "" } }`：逐个合并（空串清除），只接受定义里声明过的头；范围规则：workspace 要所有者；user 只写自己的、只能写非 shared 的头；shared 头写在 workspace（所有者）。
- 连接状态多一个 `headers: { 名: 是否已填 }`——所有角色看到的只有「已配置 / 未配置」。

### 调用（server/integrations/engine.ts，唯一出站路径）

试调用、Agent 工具、应用 `integrations.call`、确认卡预览的 lookups 都走 `callIntegration`，所以只改这里：

1. 固定头 → 额外密钥头（按 shared 从对应信封取）→ 主认证（api_key / bearer / basic / oauth2）→ 最后 SigV4 签名。
2. SigV4（`server/integrations/sigv4.ts`，自己实现，node:crypto）：签 method / 规范化路径（非 S3 双重编码）/ 规范化查询串 / 全部要发出的头 + host / 请求体 SHA-256（`x-amz-content-sha256`）。查询串改写成与规范形式一致的严格 RFC 3986 编码再发出；请求体是同一个字符串，签的就是发的。
3. 脱敏：`pushEnvelopeStrings` 收额外请求头的值、AWS Secret Key、Session Token、Access Key ID；审计只记 action / status / scope；运行事件里只有平台响应（已过工作空间脱敏器）。

### 库的选择

生产代码自己实现 SigV4（约 120 行、只用 node:crypto，不加运行时依赖），用 AWS 官方测试向量（awslabs/aws-c-auth `tests/aws-signing-test-suite/v4`，Apache-2.0）全部通过；测试里的假 AWS 服务端用独立实现 `aws4`（MIT、零依赖、devDependency、`--save-exact`）重算签名核对。

### 前端

- 认证与连接：SigV4 的凭据表单（Access Key ID 明文、Secret Access Key / Session Token 密码框；区域与服务只读显示）。
- 新的「额外请求头」小节：每个头一行（名称、说明、已配置 / 未配置、必填标记）；能填的人看到密码框与保存。
- zh / en / ja；Playwright 几何检查 1280×800 / 1280×640 / 420×800。

### 集成构建助手

save_integration 参数说明加 `aws_sigv4` 与 `secretHeaders`；SKILL.md 与 references（google.md 的 Google Ads、email.md 的 SES、meta.md）改成直接配置，不再要中转。

## 任务（TDD）

1. sigv4.ts + 官方向量测试。
2. schema：secretHeaders、aws_sigv4、信封字段、保留头、region 校验 + 测试。
3. credentials：usable / connection.headers / 合并写入 / shared 读取 + 路由 + 测试。
4. engine：注入与签名 + 假平台端到端（aws4 核对、头注入、日志 / 审计 / 事件里没有密钥）。
5. redact、publish、approvalSummary、tools 说明。
6. 前端 + i18n + 几何检查。
7. 技能 references + gen:skills。
8. 文档：README、API、ARCHITECTURE、DATABASE（无表结构改动，说明信封字段）、CARDS（预览 lookups 同样适用）。
9. 合并 main，tsc、i18n、三库、build、walkthrough。

数据库：不改表结构（信封与定义都是 JSON），不需要迁移。
