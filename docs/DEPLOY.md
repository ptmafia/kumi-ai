# 生产部署

这份文档说明怎样把 Kumi 作为多租户 SaaS 跑在生产环境，并做到**发布更新时服务不中断**。
本地开发不需要读这一篇（`npm run dev` 即可；没有 Cloudflare 账号也要调执行服务与应用发布时用 `npm run dev:local-cloud`，见 [SANDBOX.md](SANDBOX.md)「本机开发」与 [APPS.md](APPS.md)「本地开发」）。**上线必须使用 Cloudflare 账号**：执行服务与应用发布在生产环境不能指向本机或本地模拟（见「不能在生产设置」）。

## 1. 部署形态

| 形态 | 数据库 | 实例数 | 发布时 |
|---|---|---|---|
| **生产（推荐）** | PostgreSQL（`DATABASE_URL`）+ 每个实例稳定的 `INSTANCE_ID` | ≥ 2 | 滚动发布，**零停机**：在途运行在旧实例上跑完，跑不完的挂起、由别的实例接着跑，新请求进新实例 |
| 单机 | sqlite（默认） | 1 | 重启期间不可用；在途运行最多等 `DRAIN_TIMEOUT_MS`，没跑完的挂起，新进程起来后接着跑 |

两种形态的会话正文都在数据库里（`session_meta` / `session_commits`，每个会话一个提交日志），不需要额外配置。sqlite 只能跑一个实例：不要在同一个 `DATA_DIR` 上同时起两个进程。单机做不到零停机。启动时如果检测到生产环境不是多实例形态，会在日志里警告。

## 2. 镜像

```bash
docker build -t registry.example.com/kumi:$(git rev-parse --short HEAD) \
  --build-arg APP_VERSION=$(git rev-parse --short HEAD) .
```

- 运行镜像基于 `node:24-bookworm-slim`，以 `node` 用户（uid 1000）运行；服务自己处理 `SIGTERM`（两阶段排空），直接作为 PID 1 运行。
- 只写 `/data`（`DATA_DIR`）和 `/tmp`；根文件系统可以只读。
- 不要把 `.env` 打进镜像：配置全部用环境变量注入（`.dockerignore` 已排除）。
- `APP_VERSION` 会写进前端的 `version.json` 与 API 响应头 `x-app-version`：发布后，已打开的页面会提示「Kumi 已更新，刷新后使用新版本」。

单机快速试用：

```bash
docker run -d --name kumi -p 3008:3008 -v kumi-data:/data \
  -e KUMI_PUBLIC_URL=https://kumi.example.com -e SETUP_TOKEN=$(openssl rand -hex 16) \
  registry.example.com/kumi:VERSION
```

## 3. 环境变量

启动时会校验配置（`server/config.ts`）：数字写错、枚举写错、生产缺必填项都会**直接退出并说明原因**，不会带着默认值悄悄跑起来。

### 生产必填

`NODE_ENV=production` 时，下表「缺了」一列写着「拒绝启动」的必须设置；写着「警告」的启动时只在日志里提醒，但正式多实例部署同样要设。

| 变量 | 缺了 | 说明 |
|---|---|---|
| `NODE_ENV=production` | — | 生产模式：默认监听 `0.0.0.0`、JSON 日志、Cookie Secure、检查下面几项 |
| `KUMI_PUBLIC_URL` | 拒绝启动（也必须是 https） | 用户访问的 https 地址。OAuth 回调（MCP：`<KUMI_PUBLIC_URL>/api/mcp/oauth/callback`，动态注册时按 `application_type: web` 登记、回调核对授权服务器的 `iss`，客户端信息与令牌绑定发给它们的授权服务器，MCP 服务器改指别的授权服务器时不发出去、要用户重新授权；系统集成：`/api/integrations/oauth/callback`）、应用工具回调、邀请链接、Cookie 安全属性都依赖它 |；**外部 AI 客户端经 MCP 连 Kumi** 时它就是 OAuth 授权服务的 `issuer` 和 MCP 地址 `<KUMI_PUBLIC_URL>/mcp` 的来源（不信任请求的 Host 头），没配时 `/mcp`、`/oauth/*`、`/.well-known/*` 一律 503 |
| `INSTANCE_ID` | 多实例形态（配了 `DATABASE_URL`）下拒绝启动 | 每个进程稳定且唯一的名字（StatefulSet 的 pod 名）。会话所有权租约、运行心跳都按它认实例；同机多进程 / 共享 `DATA_DIR` 卷时缺省值会相同，必须逐个设。同 id 另有活进程时日志告警并计入 `kumi_instance_id_conflicts_total`，新进程也不接管它在跑的运行、不抢它的会话租约 |
| `SETUP_TOKEN` | 警告 | 首次初始化口令：新部署的空库只有带上它才能创建第一个所有者（防止谁先访问谁成为所有者） |
| `DATABASE_URL` | 警告（不是多实例形态） | `postgres://…`（只支持 sqlite 与 postgres，配成 `mysql://` 启动报错） |
| `KUMI_ENCRYPTION_KEY` | 警告 | 主密钥：`openssl rand -base64 32`。放在密钥管理服务里注入；**丢了它，库里所有模型连接、工具、MCP、系统集成的密钥都解不开** |

另外 `KUMI_MAIL_PROVIDER` 配错、下文「不能在生产设置」里会拒绝启动的那些变量出现在生产环境、执行服务或发布地址指向本机，也会拒绝启动。

### 排空与超时

| 变量 | 默认 | 说明 |
|---|---|---|
| `PRESTOP_DELAY_MS` | 生产 5000 | 收到 SIGTERM 后先保持服务这么久，让负载均衡看到 `/api/readyz` 503 摘掉本实例 |
| `DRAIN_TIMEOUT_MS` | 生产 600000 | 第一阶段：等在途运行**自然跑完**的上限 |
| `SHUTDOWN_GRACE_MS` | 5000 | 第二阶段：剩余运行挂起交接（关掉会话、释放所有权租约）的等待上限，不中止运行 |
| `KEEP_ALIVE_TIMEOUT_MS` | 65000 | 必须大于负载均衡的空闲超时（常见 60s），否则偶发 502 |
| `RUN_WATCHDOG_GRACE_MS` | 60000 | 运行超过 Agent 的时间上限后再等这么久仍未停止就强制收尾 |
| `RUN_WRAPUP_TIMEOUT_MS` | 按时间上限算 | 达到最大轮数 / 时间上限后收尾轮（不带工具，写总结）的时限；不设时取时间上限的十分之一、夹在 15～45 秒（见 ARCHITECTURE「运行保护」） |
| `LLM_CONNECT_TIMEOUT_MS` / `LLM_IDLE_TIMEOUT_MS` | 60000 / 120000 | 模型请求的连接时限 / 流式输出空闲时限（没有总时限，长输出不会被截断） |
| `MCP_CONNECT_DEADLINE_MS` / `MCP_IDLE_TIMEOUT_MS` | 30000 / 300000 | MCP 连接截止时间（没有缓存工具清单的在运行开始时连，有的按需连）/ 长连接空闲时限 |
| `MCP_APPS_SANDBOX_DOMAIN` | 不设（外部 MCP 界面不可开） | 外部 MCP 界面的沙箱代理域名：用一个与 Kumi、应用子域名都不同的注册域名，泛域名 `*.<域名>` 的 DNS 指向 Kumi、配好 https 证书；Kumi 在 `https://<h>.<域名>/proxy.html` 提供代理页（不带 Cookie，只认 `KUMI_PUBLIC_URL` 的父窗口） |
| `MCP_UI_RESOURCE_MAX_BYTES` | 2097152 | 外部 MCP 界面 HTML 的大小上限 |
| `KUMI_MCP_RPM` / `KUMI_MCP_USER_RPM` / `KUMI_MCP_DATA_RPM` | 120 / 240 / 60 | Kumi 作为 MCP 服务端：每个连接（授权）每分钟请求数、每个用户（跨所有连接）每分钟请求数、每个连接每分钟取数类工具（算指标、查对象、search / fetch）次数。超了 MCP 返回工具错误（不回 429）；进程内计数，多实例各算各的 |
| `KUMI_MCP_RUNS_CONCURRENT` / `KUMI_MCP_RUNS_PER_HOUR` / `KUMI_MCP_WRITES_PER_HOUR` | 2 / 30 / 20 | 每个连接同时进行的 `ask_kumi` 运行、每小时 `ask_kumi` 次数、每小时提交的写操作 |
| `KUMI_MCP_TRUSTED_HOSTS` | — | 追加已验证的 MCP Apps 宿主（`clientInfo.name`，逗号分隔）：只有白名单宿主能在卡片里直接确认中低风险操作。内置只有 ChatGPT；只加实测确认「只给界面的工具不进模型工具列表、结果 `_meta` 不进模型上下文」的宿主（[LAUNCH-CHECKLIST.md](LAUNCH-CHECKLIST.md)） |
| `KUMI_MCP_ALLOWED_ORIGINS` | — | `/mcp` 额外允许的浏览器 `Origin`（逗号分隔，完整源）；Kumi 自己、回环地址与已知客户端（claude.ai、chatgpt.com、cursor.com、vscode.dev 等）总是允许，其余带 `Origin` 的请求 403（防 DNS rebinding） |
| `SANDBOX_EXEC_DEFAULT_TIMEOUT_MS` / `SANDBOX_EXEC_MAX_TIMEOUT_MS` | 600000 / 900000 | 沙箱命令默认 / 最长时限 |

### 容量与防护

| 变量 | 默认 | 说明 |
|---|---|---|
| `MAX_CONCURRENT_RUNS` | 12 | 每个实例同时在途的运行数 |
| `MAX_RUNS_PER_WORKSPACE` | 实例上限的一半 | 每个工作空间在每个实例上同时在途的**顶层**运行数（一个租户不能占满实例）。顶层运行 = 会话消息、按时间的自动化、自动规则的分析、评估、应用里调 Agent 等；子 Agent（call_agent）与临时子任务只占实例名额、不占工作空间名额；排队中的运行不占名额 |
| `MAX_QUEUED_PER_WORKSPACE` | 20 | 名额满时，会话页发的消息与自动化不再 429，而是排队（`runs.status = queued`，界面显示「排队中，前面还有 N 个」，有空位按先后自动开始，刷新、重启都不丢；多实例下任意实例有空位就认领，同一条只开始一次）。每个工作空间最多排这么多，再多才拒绝（429，`code: queue_full`，首页带来的空会话会撤掉、输入留在输入框）。外部 API、评估等其他入口名额满时照旧 429 + `Retry-After` |
| `RUN_QUEUE_POLL_MS` | 2000 | 定时检查队列的间隔（运行结束释放名额时会立即检查一次，这个只兜底子运行释放名额、别的实例的运行结束等情况） |
| `KUMI_SUBTASK_MAX_TASKS` / `KUMI_SUBTASK_MAX_TURNS` / `KUMI_SUBTASK_TIMEOUT_SECONDS` / `KUMI_SUBTASK_TOKEN_BUDGET` | 6 / 16 / 300 / 1200000 | 临时子任务（Kumi 把一件事拆成几件同时做）：一次最多几件、每件最多几轮、每件最长秒数（不算等人确认）、一次合计 tokens 预算。子任务的运行与顶层运行共用 `MAX_CONCURRENT_RUNS`，名额不够时按顺序做；同时做几件在「Kumi 助手 → 权限与执行」里设（默认 4） |
| `TRUST_PROXY` | 0 | 前面有几层可信代理；按 `X-Forwarded-For` 取真实客户端 IP（登录限流、公开分享链接限流用）。在负载均衡后面必须设，否则所有人共享一个限流额度 |
| `DB_POOL_MAX` / `DB_CONNECT_TIMEOUT_MS` / `DB_STATEMENT_TIMEOUT_MS` | 10 / 10000 / 60000 | 连接池与超时（pg 另有 2 分钟的事务空闲超时） |
| `ZIP_MAX_ENTRIES` / `ZIP_MAX_ENTRY_BYTES` / `ZIP_MAX_EXPANDED_BYTES` | 10000 / 104857600 / 209715200 | 服务端读 ZIP（发布的项目包、应用源码快照与构建产物、XLSX）的上限：条目数、单个条目解压后、合计解压后。先只读中央目录核对，再流式解压并按**实际**解压出来的字节计数（目录里写的大小可以造假，实际比目录多也当格式异常），超了立即停、报「文件太大或格式异常」（安全审计 F-1 / F-3，`server/engine/safe-zip.ts`）。技能包上传另有更小的上限（解压后单文件 1 MB、合计 8 MB） |
| `TABLE_MAX_EXPANDED_BYTES` / `TABLE_PARSE_TIMEOUT_MS` | 104857600 / 15000 | 表格文件（附件、引用、本体导入与建模读表）：XLSX 里要读的部分解压后的合计上限（默认是表格文件上限 20 MB 的 5 倍），与解析一个文件的整体时限。解析在主进程里同步执行、所有租户共用，这两项防止一个精心构造的文件拖垮进程 |
| `RETENTION_DAYS` | 90 | 结束了的运行，其事件 / 追踪 / 命令明细保留多久（运行记录本身与审计日志不删） |
| `MIGRATE_ON_START` | true | 多实例设 `false`，迁移由发布流程单独执行（见第 5 节） |
| `KUMI_SKIP_DOTENV` | — | 设为 `1` 时服务与迁移都不读工作目录下的 `.env`。走查脚本（`scripts/*-walkthrough.mjs`）都这样启动，并且只传白名单里的系统变量（`scripts/walkthrough-env.mjs`），开发者的真实凭据不会进走查服务 |
| `KUMI_FAST_ANSWER` | — | 设为 `off` 时关掉单指标问数的快速通道（[ARCHITECTURE.md](ARCHITECTURE.md)「单指标问数的快速通道」）：「今天花了多少」也照常由模型从头规划。排查与做对照时用，生产不用设 |
| `KUMI_MEMORY_CONSOLIDATION` | — | 设为 `off` 时不做后台记忆整理（运行结束后不排整理任务，也不认领已有的）。只给发布门槛的数据副本用（`scripts/gate/real-env.mjs`），生产不要设；个人记忆的注入与「记住…」当场写入不受影响 |

### 邀请邮件

| 变量 | 默认 | 说明 |
|---|---|---|
| `KUMI_MAIL_PROVIDER` | none | `none`：不发信，邀请时界面给出链接、由所有者自己转发；邮箱验证链接写进服务端日志（生产应配发信，否则用户收不到验证邮件）；`ses`：预留的 Amazon SES 发信（**目前是占位**：读配置、记日志、不真正发出，邀请链接照常生成）。实现位置在 `server/mail.ts` 的 `sesSender`，调用方不用改 |
| `KUMI_MAIL_SES_REGION` | — | `ses` 时必填：SES 所在区域（例如 `ap-northeast-1`） |
| `KUMI_MAIL_FROM` | — | `ses` 时必填：已在 SES 验证过的发件人地址 |

配错（不认识的 provider、`ses` 缺区域或发件人）会在启动时报配置错误。SES 的访问凭据按 AWS 的标准方式注入（实例角色或 `AWS_ACCESS_KEY_ID` 等），不经 Kumi 的配置。发信失败只记日志，不影响邀请。

### 可观测性

| 变量 | 说明 |
|---|---|
| `LOG_FORMAT=json` / `LOG_LEVEL` | 生产默认 JSON 一行一条，带 `reqId`；密钥自动脱敏 |
| `METRICS_TOKEN` | 设置后开放 `GET /api/metrics`（Prometheus，`Authorization: Bearer <METRICS_TOKEN>`） |

### 不能在生产设置

设置了会**拒绝启动**的（本地开发 / 本地云专用，上线必须使用 Cloudflare 账号，`server/config.ts`）：

- `KUMI_PUBLIC_TUNNEL`（本地开发用的 cloudflared 临时隧道）、`APP_TOOL_URL_TEMPLATE`（把应用工具调用改发到本机）；
- `CF_API_BASE`（把 Cloudflare API 换成本地模拟）、`KUMI_LOCAL_CLOUD`（`npm run dev:local-cloud` 的标记）、`LOCAL_EXECUTOR_UNSAFE`（本地执行器的无隔离开关）；
- `CF_SANDBOX_URL`、`CF_PUBLISH_URL_TEMPLATE` 不是 https，或指向本机 / 回环 / `*.localhost` / 内网地址（本地执行器、本地边缘）。

不该在生产设置、但不拦的：`KUMI_TUNNEL_BIN`（临时隧道用的 cloudflared 路径）、`DB_LOGGING`（会把 SQL 参数打进日志）、`KUMI_TELEMETRY_STDOUT`（把运行追踪打到标准输出）。

### 平台能力（可选）

| 变量 | 说明 |
|---|---|
| `CF_SANDBOX_URL` / `CF_SANDBOX_TOKEN` / `CF_SANDBOX_PREVIEW_DOMAIN` | 执行服务（沙箱），部署 `sandbox/cloudflare-executor` 后填。这是唯一的执行服务：配了以后所有工作空间都用它（工作空间里只读），不配时 Agent 不能执行命令、运行技能脚本、做应用。沙箱能访问外网、没有出站白名单，里面没有平台或租户的凭据，见 [SANDBOX.md](SANDBOX.md) |
| `CF_ACCOUNT_ID` / `CF_API_TOKEN` / `CF_PUBLISH_NAMESPACE` / `CF_PUBLISH_URL_TEMPLATE` / `CF_DISPATCH_SECRET` | 应用发布（Workers for Platforms）与应用工具验签，见 [APPS.md](APPS.md) |
| `PLATFORM_ADMIN_USER_IDS` | 平台管理员（超级管理员）的用户 ID，逗号分隔（用户 ID 在「账号菜单 → 账号设置」里能看到）。重启后立即生效 |
| `PLATFORM_ADMIN_EMAILS` | 平台管理员的邮箱，逗号分隔、不区分大小写；与上一项取并集。**只对邮箱已验证的账号生效**（按未验证邮箱认人会被抢注冒充）：名单里的人点开验证邮件后立即成为平台管理员，不用再重启 |
| `KUMI_REGION` | `global`（默认）或 `cn`：中国区单独部署，只收人民币，「Kumi 模型」只放国产模型（DeepSeek、Qwen、Kimi） |
| `KUMI_MODEL_KEY_DEEPSEEK` / `_DASHSCOPE` / `_MOONSHOT` / `_OPENROUTER` / `_ANTHROPIC` / `_OPENAI` | 「Kumi 模型」（平台托管模型）的上游 Key：配了哪家，那家的模型才出现在每个工作空间的「Kumi 模型」连接里（再按 `KUMI_REGION` 筛）；一个都不配时不建这条连接（与以前一样，新工作空间用演示模型）。各家对应的模型见 `.env.example` |
| `KUMI_BILLING_DEFAULT_PLAN` | 新建工作空间默认进哪一档：`internal`（内部：不计费、不设限）/ `trial`（专业版试用，不满足试用条件时免费版）/ `free`。不设时生产环境 `trial`，其他环境 `internal` |
| `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` | 海外（`KUMI_REGION=global`）的银行卡付款。**不设 = 打桩**：「去付款」打开 Kumi 自己的测试付款页，不发生任何收款（本地开发、测试、走查的默认）。`sk_test_…` = Stripe test mode；`sk_live_…` 只有 `NODE_ENV=production` 且 `BILLING_LIVE=1` 时接受，否则启动报错。配了密钥必须同时配 webhook 签名密钥（`whsec_…`）。见下文「Stripe」 |
| `BILLING_LIVE` | 设为 `1` 才允许 live 密钥（只在生产）。上线收款前的最后一个开关 |
| `BILLING_FAKE_ALLOWED` | 生产环境（`NODE_ENV=production`）没配 Stripe 时默认**不开放打桩**：发起付款提示「线上付款还没有开通」，`/api/billing/stripe/webhook` 与模拟付款页返回 404。只有预发环境要演示付款流程时设为 `1`。打桩的 webhook 签名密钥是进程内随机值，外部无法伪造事件 |
| `STRIPE_PORTAL_CONFIGURATION` | 可选：Customer Portal 的配置 id（`bpc_…`）；不设用 Stripe 后台的默认配置 |
| `BILLING_BANK_ACCOUNT_CN` / `BILLING_BANK_ACCOUNT_JP` | 线下收款账户（JSON：`{"name":"户名","bank":"开户行","account":"账号","branch":"支行 / 支店（可选）","type":"普通 / 当座（可选）"}`），印在付款通知书上；没配时通知书写「请联系我们获取收款账户」 |
| `JP_INVOICE_REGISTRATION_NO` | 日本適格請求書発行事業者の登録番号（`T` + 13 位），印在日元账单上 |
| `APP_INVOKE_PER_MINUTE` / `APP_DATA_MAX_BYTES` / `APP_TOOL_TIMEOUT_MS` | 应用调用 Kumi 的速率、每个应用的数据总量、应用工具超时 |

平台管理员与计费：

- **Kumi 模型的上游 Key**：只放在部署平台的密钥管理里（与 `CF_API_TOKEN` 一样是平台凭据），不进仓库；租户看不到、改不了、删不掉「Kumi 模型」连接，日志与展示路径都会遮掉这些值。出站仍走受控网络出口（`llmFetch`）。改了要重启；启动时给还没有「Kumi 模型」连接的工作空间补建（幂等），原来没有可用默认模型的工作空间会把它设成默认。某一家的 Key 撤掉后，选了那家模型的 Agent 运行时提示「暂时不可用，请换一个模型」。

- 改了 `PLATFORM_ADMIN_USER_IDS` / `PLATFORM_ADMIN_EMAILS` / `KUMI_BILLING_DEFAULT_PLAN` 这几个环境变量要**重启服务**才生效（多实例每个实例都要重启）。名单不变、只是有人验证了邮箱，不用重启。
- 只有平台管理员看得到「账号菜单 → 平台管理」（也在设置左侧导航的「平台管理」一组）：「商店管理」与「订阅」（「订阅」里有「价目」）；不管他在当前工作空间里是什么角色。API Key 永远不是平台管理员。
- **内部套餐怎么开**：平台管理员在「订阅」里找到工作空间 →「更改」→ 选「内部」，原因必填，写操作审计；平台管理员自己新建工作空间时可以直接选「内部」。已有工作空间升级到计费版本时一律进「内部」（迁移 `1758000050000-Billing`）。
- **套餐与积分包的价格**：代码里有默认价目（`shared/billing/plans.ts`）；平台管理员在「订阅 → 价目」新建版本（价格、含席位、月积分、权益；积分包的积分数、价格、有效期）并上架后，新购买按新版本，已订阅的按原价到续约。内部套餐的配额也在这里改，上架即生效。

#### 超级管理员：指定、开内部套餐、配积分包（一步步）

1. **指定超级管理员（平台管理员）**：两种方式都可以，取并集；改环境变量后重启服务（多实例每个都重启）。
   - **按用户 ID（`PLATFORM_ADMIN_USER_IDS`，立即生效）**：先正常注册 / 登录 Kumi → 左下角账号菜单 →「账号设置」→「用户 ID」一行，点右边的复制按钮（形如 `usr_…`）。也可以直接查库：`SELECT id FROM users WHERE email = 'you@company.com';`。填进去、重启，登录后就是平台管理员。
   - **按邮箱（`PLATFORM_ADMIN_EMAILS`，要先验证邮箱）**：只认邮箱已验证（`users.emailVerifiedAt` 有值）的账号。注册后 Kumi 会给这个邮箱发验证邮件（链接 24 小时有效、只能用一次）；点开后**立即**成为平台管理员，不用再重启。没收到或过期了：「账号设置」里邮箱旁点「重新发送」（1 分钟 1 次、24 小时最多 5 次）。验证之前，「账号设置」里「平台管理员」一行写「验证邮箱后成为平台管理员」。改了邮箱会变回未验证，要重新验证。
   - **没配发信时**（`KUMI_MAIL_PROVIDER` 不设，或 `ses` 还是占位）：验证邮件不会真的发出，验证链接写进服务端日志（一行 `没有配置发信，邮箱验证链接写在这里…`，字段 `to=` 是收件邮箱、`url=` 是链接）。本地开发直接从日志里复制 `url` 在浏览器打开；生产请配好发信，或改用 `PLATFORM_ADMIN_USER_IDS`。链接地址用 `KUMI_PUBLIC_URL`（没配时按请求的 Host）。
   - 生效的标志：账号菜单里出现「平台管理」，设置左侧导航最下面多一组「平台管理」：「商店管理」「订阅」；「账号设置」里「平台管理员」一行写明「是 · 按用户 ID 指定」或「是 · 按邮箱指定」。
2. **把一个工作空间改成内部套餐**（不收费、不限积分、所有功能不设上限）：账号菜单 →「平台管理」→ 左侧「订阅」（地址 `#/subscriptions`）→ 在搜索框输入工作空间名称、ID 或所有者邮箱 → 点那一行 → 右侧抽屉「订阅」一节点「更改」→「套餐」选「内部」→ 填原因 →「保存」。**立即生效**（本周期积分改为不限，被积分用完拦住的运行马上能发），操作记在那个工作空间的「操作审计」里（`billing.subscription.admin_update`）。
   - 想让以后**所有新建**的工作空间都进内部：设 `KUMI_BILLING_DEFAULT_PLAN=internal` 并重启（不设时非生产环境默认就是 `internal`）。只想给自己新建的：平台管理员在「新建工作空间」对话框里勾「使用内部套餐」。
   - 同一个「更改」里也能设「客户工作空间」（代理商客户，每月 8,000 积分）、企业版，以及付款周期、编辑者席位、到期日和「权益覆盖」（企业合同的个别条款，只对这一个工作空间生效）。平台管理员改出来的付费套餐不会自动续费、到期日只作提醒，到期不会自动降级；需要收款时用下面的「登记账单」。正在用银行卡按期自动付款的工作空间，套餐 / 周期 / 席位只能由所有者在「套餐与账单」里改，这里只能改权益覆盖。
3. **改内部套餐的权益**（比如限制内部空间的应用数）：「订阅」页往下第二块「价目」→「套餐」里「内部」一行点「新建版本」→ 在「权益」表格里改（数量留空 = 沿用当前版本，勾「不限」= 不设上限）→ 填「上架原因」→「保存并上架」。所有内部工作空间**立即**按新权益（免费版同理）。想回到代码默认：在「内部」的版本列表里给标「默认」的那一版点「上架」。
4. **配积分包**：「价目」→ 右上「新建积分包」→ 填积分包标识（`pack_` 开头，例如 `pack_50k`）、积分数、各币种价格（元 / 円 / 美元；空 = 这个币种不卖；日元不含消费税）、有效期（天）→ 填上架原因 →「保存并上架」。上架后所有者在「套餐与账单 → 购买积分」里就能买到；海外区上架时会自动建好这一版的 Stripe 价格（没配 Stripe 时什么都不做）。
   - 改价：在那个积分包一行点「新建版本」（从当前版本复制）→ 改 →「保存并上架」，原来的版本自动下架；已买到的积分不受影响。
   - 停售：在上架中的版本点「下架」（原因必填）。代码自带的「1 万积分」「10 万积分」也能这样下架，之后再点「上架」恢复。
   - 套餐的新价格同理：在「入门版」「专业版」「客户工作空间」一行「新建版本」改价格与权益 → 上架；**新版本只影响新购买，已订阅的按原价到续约**。
5. **日常操作**（都在同一个抽屉里，原因必填、写进那个工作空间的操作审计）：
   - 发放 / 扣回积分：「积分」一节 →「发放积分」（数量、有效期默认 12 个月）/「扣回积分」（先扣加购的，不够再扣本期套餐包含的）。
   - 确认到账：列表上方筛选「待确认到账」→ 点那一行 →「账单」一节那张账单的「确认到账」→ 填银行流水号 → 确认。套餐转为正常、本期积分到账，所有者收到通知。
   - 登记线下账单（日本請求書、企业合同）：「账单」一节 →「登记账单」（币种、金额、税额、外部编号、付款后要开通的套餐或积分包）；付款后同样「确认到账」。已付的账单可以「登记发票」（发票号码）；未付的可以「作废」（付款通知书开通、还在等待到账的套餐会回到开通前）。
   - 恢复暂停：筛选「已暂停」→ 点那一行 →「风控」一节「恢复 Kumi 模型」。用量异常（速度熔断）或拒付暂停的，核实后在这里恢复；付款逾期的暂停不用手动恢复，到账后自动解除。

#### Stripe（海外：美元 / 日元的银行卡付款）

Kumi 只用 Stripe Checkout（收卡）与 Customer Portal（换卡、看 Stripe 发票），不在 Kumi 里造卡片表单；订阅状态以 Kumi 自己的表为准，由 webhook 回写（`server/billing/webhooks.ts`）。

1. **先用 test mode**：Stripe 后台切到「测试模式」，取 `sk_test_…` 设为 `STRIPE_SECRET_KEY`。
2. **建价格目录**：以平台管理员身份调 `POST /api/admin/billing/stripe/catalog`（幂等）：按 lookup_key 给当前上架的套餐（每个币种 × 月付 / 年付一个基础价、一个额外编辑者席位价）与积分包建 Stripe 产品与价格。lookup_key 的格式：`kumi_<套餐>_<版本>_<币种>_<month|year>`、席位价再加 `_seat`、积分包 `kumi_<pack_…>_<版本>_<币种>`。在「订阅 → 价目」上架新版本时会自动建这一版的价格（同一个函数 `ensureStripePrices`）。日元的消费税 10% 用一个固定税率（第一次用到时自动建，metadata `kumi=jp_consumption_10`），单列在发票上。
3. **webhook**：Stripe 后台「开发者 → Webhooks」添加端点 `https://<KUMI_PUBLIC_URL 的主机>/api/billing/stripe/webhook`，订阅这几个事件：`checkout.session.completed`、`customer.subscription.created`、`customer.subscription.updated`、`customer.subscription.deleted`、`invoice.paid`、`invoice.payment_failed`、`charge.dispute.created`。把端点的签名密钥（`whsec_…`）设为 `STRIPE_WEBHOOK_SECRET`。本机调试用 `stripe listen --forward-to localhost:<端口>/api/billing/stripe/webhook`，它打印的 `whsec_…` 填进去。验签失败返回 400；同一个事件重复推送只处理一次（`idempotency` 表的 `stripe:<事件 id>`）；处理出错返回 500，Stripe 会自动重试。收到事件后会回读一次订阅对象，以最新状态为准（乱序到达不会把状态改回旧的）。
4. **Customer Portal**：Stripe 后台「设置 → Billing → Customer portal」只打开「更新付款方式」与「发票历史」，关掉「取消订阅」「更改套餐」「更改数量」（这些在 Kumi 里做，金额与积分才对得上）。有多套配置时把要用的 `bpc_…` 设为 `STRIPE_PORTAL_CONFIGURATION`。
5. **扣款失败**：Stripe 后台「设置 → Billing → 订阅与邮件」的重试规则里，「所有重试失败后」选「取消订阅」或「标为未付」都可以：Kumi 在逾期 14 天时暂停 Kumi 模型与沙箱，30 天时自己把订阅降为免费版并立即取消 Stripe 订阅。
6. **切到 live**：确认上面各步在 test mode 跑通后，换成 live 的 `sk_live_…` 与 live 端点的 `whsec_…`，并设 `BILLING_LIVE=1`（只在 `NODE_ENV=production` 时有效，其他环境启动直接报错）。live 下要重新调一次「建价格目录」。

改套餐与席位：升级立即生效（Stripe 按剩余天数补差价，Kumi 按本周期剩余比例补积分）；降级与年付改月付在本期结束时生效（Stripe Subscription Schedule）；加编辑者席位先给所有者看按比例的金额，确认后立即收；取消在本期结束时生效，到期前可以恢复。付过一次款后币种固定（Stripe 客户的币种不能改）。

#### 线下付款（中国区对公转账、日本請求書）

- **中国区**（`KUMI_REGION=cn`）只用对公转账：所有者在升级对话框里填开票信息 → 生成**付款通知书**（收款账户取 `BILLING_BANK_ACCOUNT_CN`、金额、识别码 = 账单编号 `KM-yyMM-XXXX`、14 天有效）。生成后**立即开通**套餐功能（状态「等待到账」），本期积分等到账再发；14 天没到账自动回到原来的套餐。每个工作空间同时只能有一张未付的付款通知书。
- **确认到账**：平台管理员在「订阅」里找到这张账单点「确认到账」（接口 `POST /api/admin/billing/invoices/:id/paid`，可附银行流水号），套餐转为正常、发本期积分（积分包则发放 12 个月有效的加购积分）；审计记在客户工作空间名下，所有者收到「已确认收到付款」的通知。
- **续费**（中国 MVP 不做自动续费）：到期前 7 天自动生成下一期的付款通知书并通知所有者（配了邮件服务时另发邮件）；到期没付进入逾期——下一期的积分等到账再发，逾期 14 天暂停 Kumi 模型，30 天降为免费版（数据保留）。
- **日本請求書**（年契約 / 企业版，决定 8：MVP 手工开）：运营在外部会计软件开請求書，再在平台管理登记一张线下账单（`POST /api/admin/billing/workspaces/:id/invoices`：币种、金额、税额、外部编号、到账后开通的套餐或积分包、原因）；到账后同样「确认到账」。日元账单上印 `JP_INVOICE_REGISTRATION_NO`。

#### 每小时的计费检查

`billingTick` 登记在通用定时任务上（种类 `billing_tick`，平台级一条，`workspaceId = "_platform"`，每小时一次；见下文「定时任务」）：付款通知书 14 天未到账回退、线下续费的下一期通知书、到期未付进入逾期、取消的订阅到期转免费版、逾期 30 天降为免费版；没配 Stripe 时还负责打桩的「续费扣款」。每一步都是条件更新，多实例同时跑只生效一次。
### 定时任务（多实例）

自动规则的检查、本体的每日任务（检查变化、整理改进建议、补基准题、自动规则到期提醒）、变更前后对比、自动规则的每日汇总邮件、计费的每小时检查（`billing_tick`）跑在通用定时任务上（`server/engine/scheduler.ts`，表 `scheduled_jobs`）。**每个实例都启动定时任务，不用指定「主实例」**：

- 认领是条件更新（`status = 'idle' AND nextRunAt <= now` 才改成 `running` 并写上实例 id），同一个任务同一时刻只会有一个实例在跑；
- 跑的时候写心跳；实例崩溃 / 被杀后心跳过期（`SCHEDULER_STALE_MS`，默认 3 分钟），别的实例把它放回再跑；连续中断或出错 3 次推迟 1 小时并记 `lastError`；
- 排空（SIGTERM）后不再认领新的，在途的跑完再关库；5 秒内没跑完就中止并把认领放回，别的实例马上接手；
- 滚动升级时新旧实例并存：只认领自己登记过的任务种类，新加的种类由新版本实例跑。

| 变量 | 默认 | 说明 |
|---|---|---|
| `SCHEDULER_CONCURRENCY` | 4 | 每个实例同时跑几个定时任务 |
| `SCHEDULER_STALE_MS` | 180000 | 多久没心跳视为实例失联 |
| `ONTOLOGY_RULE_CHECKS_PER_DAY` | 200 | 「内部」套餐每个工作空间每天最多检查几次（同一查询合并后算一次），超了往后排 1 小时；其余套餐按套餐的 `ruleChecksPerDay` |
| `ONTOLOGY_RULE_AGENT_RUNS_PER_DAY` | 20 | 「内部」套餐每个工作空间每天最多请 Agent 分析几次（另有每条规则每天 3 次）；其余套餐按 `ruleAgentRunsPerDay` |

### 其他调优项

一般不用改，默认值见 `.env.example`。`LEGACY_MIGRATION_DELAY_MS`、`SESSION_REPLAY_CACHE_COMMITS` 写错（不是非负整数）时日志告警并用默认值。

| 变量 | 默认 | 说明 |
|---|---|---|
| `HEARTBEAT_MS` / `INSTANCE_STALE_MS` | 15000 / 60000 | 在途运行心跳间隔 / 多久没心跳视为实例失联 |
| `APPROVAL_POLL_MS` / `COMMAND_POLL_MS` / `COMMAND_WAIT_MS` | 1000 / 500 / 2000 | 跨实例的审批、插话 / 停止命令的轮询与等待 |
| `SSE_HEARTBEAT_MS` | 15000 | 事件流心跳 |
| `SESSION_LEASE_MS` | 60000 | 会话所有权租约时长（实际取它与 `INSTANCE_STALE_MS` 的较大者），随 `HEARTBEAT_MS` 续租。实例失联后，它的会话最长这么久后由别的实例接管 |
| `SESSION_IDLE_MS` | 600000 | 会话空闲多久关掉它在本实例上的运行实例、释放租约（最小 60000）。多实例（设了 `INSTANCE_ID`）下运行一结束就释放会话，下一次运行可以落在任何实例上；只有还有后台子 Agent 在跑（或还有排队输入）的会话留在本实例，等它们跑完、空闲满这段时间后再释放。单实例下答完的会话留在内存里这么久，再问不用重新打开 |
| `SESSION_MAX_OPEN` | 200 | 每个实例同时开着的会话数上限，超出时按最近使用关掉空闲的 |
| `SESSION_REPLAY_VALIDATE` | 不设 | 设为 `1` 时回放会话提交走存储库自带的逐条校验（慢，排查会话数据损坏时用）；不设时走信任回放（提交本就由本服务写入并校验过） |
| `SESSION_PROGRESS_MS` | 250 | 流式文字、工具输出等部分输出合并提交进会话存储的间隔（最小 50）。流式文字的第一段不等，立即提交（首字快）。调小更实时，但每次提交都多一行会话日志 |
| `LEGACY_MIGRATION_DELAY_MS` | 1000 | 服务就绪后等多久开始在后台迁移老会话（迁移前格式的会话正文）。迁移逐个进行、不阻塞请求；还没轮到的会话被访问时按需先迁 |
| `SESSION_REPLAY_CACHE_COMMITS` | 50000 | 每个实例在内存里留着的已回放会话状态的预算（按最近使用淘汰；本实例正开着的会话不计）。名字沿用，但按提交日志 `writes` 的字节数近似计：1 个单位 ≈ 4 KB 提交内容，缺省 50000 ≈ 200 MB（提交大小差别很大，按条数计会让少数含大工具结果的会话撑爆内存）。留着的会话再打开只追平新提交，不用整段回放。设 0 = 只留开着的会话 |
| `SANDBOX_PREP_WAIT_MS` | 1500 | 运行开始时等沙箱的时间；没就绪就先开始这一轮，沙箱在后台继续打开 |
| `SANDBOX_RESPONSE_MAX_BYTES` | 4194304 | 执行服务单次响应体上限 |
| `SANDBOX_WATCH_POLL_MS` | 500 | 监视沙箱文件变化（技能目录等）的轮询间隔 |
| `ASSET_FILE_MAX_BYTES` | 104857600 | 单个文件资产上限 |
| `INTEGRATION_TIMEOUT_MS` | 30000 | 系统集成单次调用的时限 |
| `INTEGRATION_ENGINE_MAX_BYTES` | 8388608 | 本体实时查询、取样、对账、漂移检查等引擎内部调用单次响应的上限（结果只进引擎计算、不进模型上下文）；仍过大时实时查询自动拆小日期 / 减小页大小重试。Agent / Kumi 工具、应用能力、试调用给模型看的结果固定 256 KB，不受它影响 |
| `ONTOLOGY_LIVE_TIMEOUT_MS` | 20000 | 本体实时查询一次的总时长（交互式：对象列表、`query_objects`、解析对象等），到点返回已取到的部分并标「结果不完整」（原因 `deadline`） |
| `ONTOLOGY_LIVE_SLOW_TIMEOUT_MS` | 60000 | 指标计算（`compute_metric`、应用的 `metric`）取实时数据的总时长。这一步界面本来就会提示「比较慢，可以先去做别的」；Meta insights 带 actions / action_values 时一页常要 10–20 秒，20 秒只够取第一页 |
| `ONTOLOGY_LIVE_CONCURRENCY` | 4 | 带日期的来源把日期范围切块后，每个来源同时取几块（1–16；块里的游标翻页仍串行）。调高前看平台限流：Meta 按广告账户的调用分数、Google Ads 按开发者令牌的日配额；Shopify 的标准动作按查询成本限流，固定 1 |
| `ONTOLOGY_LIVE_ENGINE_MAX_ROWS` | 20000 | 指标计算一次最多取多少行（只进引擎聚合、不进模型上下文；例如 300 个活动 × 30 天 = 9,000 行 campaign × 天）。交互式查询固定 1,000 条 |
| `ONTOLOGY_LIVE_CACHE_TTL_MS` | 120000 | 实时结果短期缓存：同一工作空间、同一个人、同一个查询在这段时间内直接复用（同时来的同样查询合并成一次）；结果带「数据取于 N 秒前」。不完整的结果不缓存；任何集成写动作（含本体动作）前后清掉这个工作空间的缓存。缓存在进程内存里，多实例部署时各实例各一份。`0` = 不缓存 |
| `ONTOLOGY_LIVE_CACHE_TODAY_TTL_MS` | 60000 | 日期范围含今天时缓存多久（今天的数还在变；不超过上一项） |
| `ONTOLOGY_LIVE_PLATFORM_CONCURRENCY` | 6 | 同一工作空间对同一个集成同时在途的实时取数调用上限（1–32；缓存没命中、几个问题同时来时不一起打爆平台）。平台限流（429、Meta 的 code 4/17/32/613/80000–80014）后这个集成退避 1/2/4/8 秒再发，成功一次清零 |
| `ONTOLOGY_LIVE_PRUNE_FIELDS` | 1 | 字段按需：指标计算只请求用得到的字段（只要花费时 Meta insights 不带 actions / action_values）。`0` = 关掉，回到请求全部字段 |
| `ONTOLOGY_LIVE_DAY_CACHE` | 1 | 逐日取数取完的日期按天进短期缓存，同样的查询再问一次只取还没有的日期（截断后接着取）。`0` = 关掉 |
| `ONTOLOGY_LIVE_DIRECT_INVENTORY` | 1 | 按商品直接读库存：Shopify 集成里有 `get_product_inventory` 时，按商品问库存一次调用读这几件商品连同款式。`0` = 关掉，回到按商品编号下推款式（多一次查商品编号的调用） |
| `ONTOLOGY_LIVE_PAGE_CHUNKS` | 1 | 逐日取数按页数切块：Meta insights 一块尽量一页（500 行）取完，按这个来源上次每天多少行估块数。`0` = 关掉，回到按天 / 按并发切块 |
| `ONTOLOGY_LIVE_HEAVY_PAGE_MAX` | 100 | 请求带重字段（Meta insights 的 actions / action_values 等，见 `shared/ontology/standard-actions.ts` 的 `heavyFields`）时页大小上限：100 = 不放大，照旧按并发切块。Meta 回 400 未知错误 / 让减少数据量 / 临时不可用，或放大的页超时，都自动退回小页、拆日期、页减半（最小 25 条）再取；权限、凭据、无效字段直接失败。失败时平台的 code / subcode / message 摘要记进日志与来源报告的 `error.detail`（不给用户看） |
| `DNS_LOOKUP_TIMEOUT_MS` | 10000 | 出站请求的 DNS 解析上限 |
| `PUBLISH_LOCK_WAIT_MS` | 120000 | 同一应用正在别处发布时最多等多久 |
| `EVAL_CONCURRENCY` / `EVAL_STALE_MS` / `EVAL_RETRY_BACKOFF_MS` | 3 / 180000 / 30000 | 评估：每个实例同时执行的条目数 / 卡住多久重新排队（别的实例崩溃时；本实例重启后自己遗留的条目启动时立即重新排队，不等它）/ 运行并发满或排空时延后多久 |
| `EVAL_JUDGE_TIMEOUT_MS` / `EVAL_JUDGE_RETRY_BACKOFF_MS` | 180000 / 2000 | 评判模型单次调用的总时限（到时该指标记「评判超时（N 秒）」，不重试）/ 连接中断、5xx、429 时重试 2 次的退避基数。评判与 Agent 生成一样走流式出站：连接与流式空闲另按 `LLM_CONNECT_TIMEOUT_MS` / `LLM_IDLE_TIMEOUT_MS` |
| `OPENROUTER_BASE_URL` | `https://openrouter.ai/api/v1` | OpenRouter 模型列表地址 |
| `KUMI_CLIENT_DIR` | `dist/client` | 前端构建产物目录 |

## 4. 探针与负载均衡

| 路径 | 用途 | 说明 |
|---|---|---|
| `GET /api/livez` | 存活探针 | 进程在响应就 200；**不查数据库**（数据库抖动不该让所有实例被重启） |
| `GET /api/readyz` | 就绪 / 启动探针 | 初始化完成、没在排空、数据库 1.5 秒内可用、前端产物在 → 200；否则 503 + `status`（`starting` / `draining` / `db_down` / `client_missing`） |

- 进程先开端口，再迁移 / 收尾：就绪前除健康检查外一律 503。启动探针给足时间（示例里 10 分钟）。
- 负载均衡的空闲超时要小于 `KEEP_ALIVE_TIMEOUT_MS`；运行事件流（SSE）每 15 秒有心跳，**不需要会话粘滞**——任何实例都能从数据库续传。
- 会话的运行：多实例（设了 `INSTANCE_ID`）下一次运行结束、会话空闲就释放所有权租约，不需要会话粘滞；只有还在跑后台子 Agent 的会话会占着租约，别的实例收到它的新消息时先重试约 2.5 秒，仍拿不到才回「这个会话正由另一个服务实例处理，请稍后重试」。按会话 id 粘滞能省掉每次运行开始时的会话回放。
- 反向代理不要缓冲 `text/event-stream`（响应已带 `X-Accel-Buffering: no`）。
- 压缩：服务端自己按 `Accept-Encoding` 对 ≥ 1KB 的 JSON 与静态资源做 br / gzip（带 `Vary: Accept-Encoding`），SSE 不压缩。代理或 CDN 不需要再压；已带 `Content-Encoding` 的响应它们不会重复压。CDN 缓存静态资源时要按 `Vary: Accept-Encoding` 区分。
- 前端按路由拆成多个分块（`/assets/*.js`，带内容哈希、长缓存）。滚动发布期间旧页面去取已被新版本删掉的分块会得到 404，前端会自动整页刷新一次拿到新版本（src/app/RouteView.tsx）；如果前面有 CDN，旧版本的分块保留到旧页面基本关掉（一两天）再清。

## 5. 发布（零停机）

Kubernetes 示例见 [`deploy/k8s/kumi.yaml`](../deploy/k8s/kumi.yaml)（StatefulSet + 迁移 Job + PDB）。

1. **检查迁移**：本次的数据库迁移只能「加」（新表、新列、新索引），旧版本代码在新 schema 上要能继续工作。删除 / 改名放到下一次发布（expand / contract）。
   例外：`1758000018000-IdempotencyScope` 重建了 `idempotency` 表（上线前的一次性调整，幂等记录本身是短期数据）；从这一版往后都遵守只加不删。
2. **备份**：对数据库打快照（PITR 标记）；`DATA_DIR` 卷在数据库快照之后打快照。
3. **迁移**：运行一次性任务 `node dist/migrate.js`（Job）。它持有跨实例锁（pg 咨询锁），可以重复执行；pg 上建索引用 `CONCURRENTLY`，不锁写。实例设 `MIGRATE_ON_START=false`，发现有未执行的迁移会拒绝启动并重试，直到迁移完成。
4. **滚动更新**：一次替换一个实例。每个旧实例收到 `SIGTERM` 后：
   1. `/api/readyz` 立即 503，负载均衡摘掉它；新运行回 503 + `Retry-After`（前端 / 负载均衡换实例重试）；
   2. 等 `PRESTOP_DELAY_MS` 后停止接收新连接；已有连接上的请求照常处理，响应带 `Connection: close`；
   3. **在途运行自然跑完**（最多 `DRAIN_TIMEOUT_MS`）：心跳与租约照常续，别的实例不会接管它们；审批可以在任何实例上做出。只在等人确认 / 回答的运行不等（人什么时候点没法预期）：剩下的全在等人时立即进入下一步；
   4. **还没跑完的挂起交接，不中止**（最多 `SHUTDOWN_GRACE_MS`）：关掉会话、释放会话所有权租约，运行与等确认的卡片原样留着；同一个 `INSTANCE_ID` 的新进程起来后接着跑（StatefulSet 滚动就是这样）；新进程迟迟没起来时，别的实例在心跳超过 `INSTANCE_STALE_MS` 后接管。用户不用点「继续」。进程内排在「下一轮」的消息不在会话存储里，这一步会丢（见 [known-limitations.md](known-limitations.md)）；
   5. 通知打开着的事件流去别的实例续传，把沙箱分钟记到当下（沙箱在执行服务那边按会话保留到空闲休眠，下一次运行在任意实例上按同一个 key 打开），刷完事件、关库、退出。
   - `terminationGracePeriodSeconds` 必须 ≥ `PRESTOP_DELAY_MS + DRAIN_TIMEOUT_MS + SHUTDOWN_GRACE_MS + 30s`；整个停机有硬截止，不会无限挂住。
   - StatefulSet 一次换一个实例，被换的实例排空期间不在服务内：建议至少 3 个副本（排空期间只少三分之一的容量）。
   - 同一个 `INSTANCE_ID` 绝不能同时有两个进程（蓝绿发布、手动并行起新旧两套、同机多进程、多实例共享 `DATA_DIR` 卷却不设 `INSTANCE_ID` 都要注意，缺省 id 存在共享卷里会相同）：新进程的启动收尾会把旧进程的在途运行当成自己的遗留来接管，两个进程会争同一批会话的租约。每个进程设唯一的 `INSTANCE_ID`；运行中发现同 id 的另一活进程（它的运行心跳 / 会话租约还在更新）时，日志告警一次并计入 `kumi_instance_id_conflicts_total`（应为 0）。误配时新进程启动不会抢走在途运行：本 id 名下心跳还新鲜的运行，若上一代是优雅停机（会话租约已释放）或心跳早已停，立即接着跑；否则在后台观察一个心跳周期（`HEARTBEAT_MS` 加一半余量，缺省约 22 秒），心跳仍在前进就不接管并告警，没动才接管——所以 kill -9 后重启，在途运行最多晚这么久接上，服务就绪不受影响。同实例号但在新进程启动后才续上的会话租约也拿不到。
   - 迁移 Job 的模板不可修改：每次发布用新的 Job 名（例如带版本号），或先删除上一次的 Job。
5. **验证**：`kumi_ready`、`kumi_http_requests_total{status="5xx"}`、`kumi_runs_finished_total{status="interrupted"}`（应接近 0）、`kumi_runs_reclaimed_total`（接不上而中断的失联运行，应为 0）。挂起交接的运行由新实例接着跑，计入 `kumi_runs_taken_over_total` 或启动日志「启动接管：N 个运行已接着进行」。
6. **回滚**：重新部署上一个镜像即可（expand-only 的迁移保证旧代码能跑在新 schema 上）。

已打开的页面不需要刷新也能继续用：前端对 API 有超时与重试，事件流断开会自动退避重连并从游标续传；检测到新版本时提示刷新。

## 6. 运行中的保护

- **实例失联**：每个实例每 `HEARTBEAT_MS` 给自己在跑的运行续心跳、给持有的会话续租约；超过 `INSTANCE_STALE_MS` 没续的运行，由活着的实例在会话租约过期后接管所有权、接着跑（指标 `kumi_runs_taken_over_total`）；接不上的（发起人已不是成员、Key 吊销、会话已删）才落 interrupted、释放会话锁（`kumi_runs_reclaimed_total`）。自己心跳最近失败过的实例不回收别人（防止数据库恢复的瞬间误杀）。接管时租约 `epoch` 加一，原实例之后的任何提交都会被拒，它在下一次续租时发现所有权已丢并关掉那个会话（不会两个实例同时写一个会话）。
- **重启不打断**：进程被杀（含 `kill -9`）后，下次启动先迁老会话，再对上次在途的运行拿所有权、接着跑：模型请求重发；等确认的卡片跨重启有效，停着时有人点了允许，起来后直接放行、工具只执行一次；执行到一半的非幂等工具不重跑，模型拿到「结果未知」，同参数重调先问人；子 Agent 父子都续完。启动日志写「启动接管：N 个运行已接着进行 / N 个运行接不上，已标为中断」。
- **卡死的运行**：超过 Agent 的时间上限先给一轮不带工具的收尾（`RUN_WRAPUP_TIMEOUT_MS`），收尾也没结束再发中止；工具不理会中止的，再过 `RUN_WATCHDOG_GRACE_MS` 强制收尾、释放会话与并发槽位。
- **未捕获异常**：未处理的 Promise 拒绝只记日志（带栈）不退出；未捕获的同步异常走优雅停机后以退出码 1 退出，由编排系统重启。

## 7. 密钥与备份

- 主密钥：生产用 `KUMI_ENCRYPTION_KEY`。它加密模型连接、工具、MCP、系统集成（工作空间凭据与每个人的凭据）的密钥。库里记着主密钥指纹，启动时核对；对不上（卷没挂、换了卷、只恢复了数据库）直接拒绝启动并说明原因。**不要**删掉 `system_meta` 里的指纹来绕过——那只会让密钥再也解不开。
- 备份：数据库用 PITR；`DATA_DIR`（技能包文件、资产与上传、未使用环境变量时的 `.encryption-key`）在数据库快照之后打快照。资产按内容寻址、不会被覆盖，所以这个顺序是安全的。
- 恢复演练：在独立环境用同一个 `KUMI_ENCRYPTION_KEY` 恢复数据库与卷，`/api/readyz` 为 200 且能读出模型连接的密钥即为成功。

## 8. 安全要点

- 会话 Cookie：生产为 `__Host-kumi_session`（Secure、HttpOnly、SameSite=Strict），同站子域无法写入或覆盖。
- 页面带 `frame-ancestors 'self'` 与 `X-Frame-Options`（防点击劫持）、HSTS；资产预览在 AssetFrame 的沙箱与内层 CSP 里运行。
- 成员只能用一次性邀请链接加入（7 天有效，可重新生成，旧链接随即失效）；邀请时选角色（编辑者 / 成员 / 查看者），所有者身份只能转让。首次初始化需要 `SETUP_TOKEN`。
- 登录按真实客户端 IP 与邮箱双重限流（需要正确设置 `TRUST_PROXY`）。
- 公开分享链接默认关闭，由工作空间所有者在「工作空间设置 → 分享」开启；访问按真实客户端 IP 限流（同样依赖 `TRUST_PROXY`），文件一律以附件下载。分享链接与邀请的令牌在访问日志里打码。
- API Key：只有所有者能创建，角色可选编辑者 / 成员 / 查看者（默认编辑者），并按创建者当前的角色封顶。限定了 Agent 的 Key 只能访问这些 Agent；不限定的编辑者 Key 等同编辑者——可以确认工具调用、改免确认名单（这是 [API.md](API.md) 承诺给外部系统的集成能力），请按最小权限发放、只给需要的 Agent。
- 模型连接「复制到其他工作空间」（与系统集成同一套规则）：源和目标都要是调用者为所有者的工作空间，API Key 不能用；平台托管的 Kumi 模型不能复制；带走 API Key 前要明确确认，源空间的其他所有者会收到通知；Key 只在服务端解密、重新加密后写入目标，不出现在响应、日志、审计详情和错误里；地址按新建同一套校验（私网保护不能借复制绕过）。两边各记审计（源 `provider.copy_out`，目标 `resource.create` / `provider.copy_in`）。
- 系统集成「复制到其他工作空间」：只有源和目标都是调用者为所有者的工作空间才能复制，API Key 不能用；带走全空间凭据前要明确确认，源空间的其他所有者会收到通知；OAuth 令牌不复制（目标要自己授权）；凭据只在服务端解密、重新加密后写入目标，不出现在响应、日志、审计详情和错误里；个人凭据只复制调用者本人的。两边各记审计（源 `integration.copy_out`，目标 `resource.create` / `integration.copy_in`）。
- 应用发布目前是路径模式（所有应用在同一个域名下），应用之间不是隔离的源；对外开放应用商店前建议改为子域名模式（`CF_PUBLISH_URL_TEMPLATE` 用 `https://{name}.apps.example.com/`，域名与 Kumi 不同站）。

## 9. 指标

`GET /api/metrics`（需要 `METRICS_TOKEN`）：

| 指标 | 说明 |
|---|---|
| `kumi_ready` / `kumi_draining` | 实例状态 |
| `kumi_runs_in_flight` / `kumi_runs_max` | 在途运行与上限（接近上限就该扩容） |
| `kumi_runs_finished_total{status}` | 运行结束计数（关注 `failed`、`interrupted`） |
| `kumi_runs_rejected_total{reason}` | 因实例 / 工作空间上限被拒（429） |
| `kumi_runs_queued_total` | 因名额满排进队列的运行（会话消息、自动化）；排队数到上限的拒绝不在这里，看 HTTP 429 |
| `kumi_runs_taken_over_total` / `kumi_runs_reclaimed_total` / `kumi_heartbeat_failures_total` | 失联实例的运行被接着跑 / 接不上而中断；数据库可用性 |
| `kumi_instance_id_conflicts_total` | 同一个 `INSTANCE_ID` 另有活进程（应为 0；不为 0 说明有进程没设唯一的 `INSTANCE_ID`） |
| `kumi_billing_meter_duplicates_total{managed}` | 计量去重命中：同一个模型请求已经记过（崩溃恢复后重发、多实例同时写），这次不再记、不再扣。崩溃后真实重发的上游请求也计在这里——上游收了两次，用户只扣一次，差额由平台承担；持续走高说明重启 / 接管频繁 |
| `kumi_http_requests_total{method,status}` / `kumi_http_request_duration_seconds` | 请求量、错误率、耗时 |
| `kumi_sse_streams_open` | 打开着的事件流 |
| `process_resident_memory_bytes` / `nodejs_eventloop_lag_p99_1m_seconds` | 内存与最近 1 分钟的事件循环延迟 P99（滑动窗口：10 秒一段，取各段 P99 的最大值；卡顿过去一分钟后回落，不从进程启动累计） |
