# 生产部署

这份文档说明怎样把 Kumi 作为多租户 SaaS 跑在生产环境，并做到**发布更新时服务不中断**。
本地开发不需要读这一篇（`npm run dev` 即可；没有 Cloudflare 账号也要调执行服务、应用发布与客户自定义域名时用 `npm run dev:local-cloud`，见 [SANDBOX.md](SANDBOX.md)「本机开发」与 [APPS.md](APPS.md)「本地开发」：自定义主机名、边缘 KV 与 DNS 都有本地模拟，客户域名用 `*.localhost`）。**上线必须使用 Cloudflare 账号**：执行服务与应用发布在生产环境不能指向本机或本地模拟（见「不能在生产设置」）。

## 1. 部署形态

| 形态 | 数据库 | 实例数 | 发布时 |
|---|---|---|---|
| **生产（推荐）** | PostgreSQL（`DATABASE_URL`）+ 每个实例稳定的 `INSTANCE_ID` | ≥ 2 | 滚动发布，**零停机**：在途运行在旧实例上跑完，跑不完的挂起、由别的实例接着跑，新请求进新实例 |
| 单机 | sqlite（默认） | 1 | 重启期间不可用；在途运行最多等 `DRAIN_TIMEOUT_MS`，没跑完的挂起，新进程起来后接着跑 |

多节点（≥ 2 个实例）：字节与大内容在对象存储（`BLOB_STORE=s3`），正确性状态、限流计数、任务都在数据库，进程内缓存经跨节点失效通道一起清。同一个镜像还可以按角色拆开部署（`KUMI_ROLES`），见第 3 节「多节点与按角色部署」。**不需要共享磁盘卷**：每个节点的 `DATA_DIR` 可以是本机临时盘。

数据库只支持 sqlite 与 PostgreSQL，由 `DATABASE_URL` 的协议决定（`server/db/config.ts`）：不配是 `DATA_DIR/kumi.sqlite`，`file:…` 是指定的 sqlite 文件，`postgres://` / `postgresql://` 是 PostgreSQL；认不出的协议启动报错，不会回退到 sqlite。会话正文也在数据库里（`session_meta` / `session_commits`，每个会话一个提交日志）。sqlite 只能跑一个实例：不要在同一个 `DATA_DIR` 上同时起两个进程。生产环境不是多实例形态时启动日志会警告。

## 2. 镜像

```bash
docker build -t registry.example.com/kumi:$(git rev-parse --short HEAD) \
  --build-arg APP_VERSION=$(git rev-parse --short HEAD) .
```

- 构建阶段用 `node:24-bookworm`（装全量依赖、编译原生模块并打包），运行镜像基于 `node:24-bookworm-slim`，以 `node` 用户（uid 1000）运行，监听 3008；服务自己处理 `SIGTERM`（两阶段排空），直接作为 PID 1 运行。
- 只写 `/data`（`DATA_DIR`）和 `/tmp`；根文件系统可以只读。
- 不要把 `.env` 打进镜像：配置全部用环境变量注入（`.dockerignore` 已排除）。
- `APP_VERSION` 写进前端的 `version.json` 与 API 响应头 `x-app-version`：发布后，已打开的页面提示「Kumi 已更新，刷新后使用新版本」。

单机快速试用：

```bash
docker run -d --name kumi -p 3008:3008 -v kumi-data:/data \
  -e KUMI_PUBLIC_URL=https://kumi.example.com -e SETUP_TOKEN=$(openssl rand -hex 16) \
  registry.example.com/kumi:VERSION
```

## 3. 环境变量

启动时校验配置（`server/config.ts`）：数字写错、枚举写错（`LOG_FORMAT`、`LOG_LEVEL`、`NODE_ENV`、`MIGRATE_ON_START`）、生产缺必填项都会**直接退出并说明原因**，不会带着默认值悄悄跑起来。运行中才读的调优数字（`server/env-number.ts`）写错时告警一次并用默认值。所有变量与默认值也列在 [`.env.example`](../.env.example)。

### 生产必填

`NODE_ENV=production` 时，「缺了」一列写着「拒绝启动」的必须设置；写着「警告」的只在日志里提醒，但正式部署同样要设。

| 变量 | 缺了 | 说明 |
|---|---|---|
| `NODE_ENV=production` | — | 生产模式：默认监听 `0.0.0.0`、JSON 日志、`KUMI_PUBLIC_URL` 是 https 时 Cookie 自动 Secure、检查下面几项 |
| `KUMI_PUBLIC_URL` | 拒绝启动（也必须是 https） | 用户访问的 https 地址。OAuth 回调（MCP 连接：`<KUMI_PUBLIC_URL>/api/mcp/oauth/callback`；系统集成：`/api/integrations/oauth/callback`）、应用工具回调、邀请与验证链接、Cookie 安全属性都依赖它。外部 AI 客户端经 MCP 连 Kumi 时，它就是 OAuth 授权服务的 `issuer` 和 MCP 地址 `<KUMI_PUBLIC_URL>/mcp` 的来源（不信任请求的 Host 头），没配时 `/mcp`、`/oauth/*`、`/.well-known/*` 一律 503（ChatGPT 的域名验证 `/.well-known/openai-apps-challenge` 除外） |
| `INSTANCE_ID` | 配了 `DATABASE_URL` 时拒绝启动 | 每个进程稳定且唯一的名字（StatefulSet 的 pod 名）。会话所有权租约、运行心跳都按它认实例；不设时缺省值存在 `DATA_DIR/.instance-id`，同机多进程 / 共享 `DATA_DIR` 卷时会相同，必须逐个设。同 id 另有活进程时日志告警并计入 `kumi_instance_id_conflicts_total` |
| `SETUP_TOKEN` | 警告 | 首次初始化口令：空库只有带上它才能创建第一个所有者（防止谁先访问谁成为所有者） |
| `DATABASE_URL` | 警告（不是多实例形态） | `postgres://…` |
| `KUMI_ENCRYPTION_KEY` | 警告 | 主密钥：`openssl rand -base64 32`，放在密钥管理服务里注入。不设时用 `DATA_DIR/.encryption-key`；**丢了它，库里所有模型连接、工具、MCP、系统集成、技能环境变量的密钥都解不开** |

`KUMI_MAIL_PROVIDER` 与 Stripe 配置不一致时同样拒绝启动（见「邀请邮件」「Stripe」）。

### 不能在生产设置

设置了会**拒绝启动**的（本地开发 / 本地云专用，`server/config.ts`）：

- `KUMI_PUBLIC_TUNNEL`（本地开发用的 cloudflared 临时隧道）、`APP_TOOL_URL_TEMPLATE`（把应用工具调用改发到本机）；
- `CF_API_BASE`（把 Cloudflare API 换成本地模拟）、`KUMI_LOCAL_CLOUD`（`npm run dev:local-cloud` 的标记，与 `CF_API_BASE` 都由它自动注入，不要手写）、`LOCAL_EXECUTOR_UNSAFE`（本地执行器的无隔离开关）；
- `CF_SANDBOX_URL`、`CF_PUBLISH_URL_TEMPLATE` 不是 https，或指向本机 / 回环 / `*.localhost` / 内网地址；
- `CF_SAAS_CNAME_TARGET` 指向本机 / `*.localhost` / 内网地址，`KUMI_FAKE_DNS_FILE`（域名检测的假 DNS，本地云与测试专用）。

配错会**拒绝启动**的：配了应用发布四项却没配边缘 KV `CF_EDGE_KV_NAMESPACE_ID`（落地页的应用发布地址要它）；客户自定义域名的 `CF_SAAS_ZONE_ID` / `CF_SAAS_CNAME_TARGET` 只配了一项（要么都配、要么都不配），或配了但 CNAME 目标不是主机名、应用发布没配齐。

不该在生产设置、但不拦的：`KUMI_TUNNEL_BIN`、`DB_LOGGING`（会把 SQL 参数打进日志）、`KUMI_TELEMETRY_STDOUT`，以及下文「开发与排障」里的开关。

### 基础

| 变量 | 默认 | 说明 |
|---|---|---|
| `HOST` / `PORT` | 生产 `0.0.0.0`、其余 `127.0.0.1` / 3008 | 监听地址与端口 |
| `DATA_DIR` | `./data`（镜像里 `/data`） | sqlite 文件、`BLOB_STORE=fs` 时的对象存储内容（资产、附件、技能包文件）、缺省主密钥与实例 id |
| `COOKIE_SECURE` | 生产且 `KUMI_PUBLIC_URL` 是 https 时为 true | 会话 Cookie 加 Secure 并用 `__Host-` 前缀；生产显式设 `false` 会告警 |
| `ALLOW_SIGNUP` | false | 首个账号之后是否允许自助注册（不开时成员只能经邀请加入） |
| `ALLOW_PRIVATE_INTEGRATIONS` / `PRIVATE_INTEGRATION_HOSTS` | false / — | 允许系统集成、MCP、执行服务访问本机 / 内网地址，以及允许的主机（逗号分隔）。只给本地开发 |
| `TRUST_PROXY` | 0 | 前面有几层可信代理；按 `X-Forwarded-For` 取真实客户端 IP（登录限流、公开分享链接限流、表单匿名提交与落地页信标限流用）。在负载均衡后面必须设，否则所有人共享一个限流额度 |
| `LOG_FORMAT` / `LOG_LEVEL` | 生产 `json` / `info` | JSON 一行一条，带 `reqId`；密钥自动脱敏 |
| `METRICS_TOKEN` | — | 设置后开放 `GET /api/metrics`（Prometheus，`Authorization: Bearer <METRICS_TOKEN>`） |
| `MIGRATE_ON_START` | true | 多实例设 `false`，迁移由发布流程单独执行（见第 5 节） |
| `KUMI_CLIENT_DIR` | `dist/client` | 前端构建产物目录 |

### 对象存储

大内容不放数据库、也不依赖共享磁盘：文件 / 图片字节、应用打包产物与源码快照、落地页草稿与版本（源与成品）、表单草稿与版本定义、官方模块的修订快照、落地页组件代码、HTML 资产正文、资产版本快照、技能正文、MCP 工具清单、本体定义与发布版本，以及对话引擎里单条超过 64 KB 的事件 / 会话提交 / 工具结果（库里留引用与摘要），都经统一对象存储层（`server/blobs/*`）按内容寻址存（键 `<工作空间>/<sha256>`，同内容一份），数据库里只存 sha 与大小。读有进程内缓存（内容不可变，不需要跨节点失效）；没有引用、最后写入超过 7 天的由保留期任务回收（以数据库引用为准，多节点安全）。

| 变量 | 默认 | 说明 |
|---|---|---|
| `BLOB_STORE` | `fs` | `fs`：`DATA_DIR/artifacts` 下的本地磁盘，只适合单机 / 开发；`s3`：S3 兼容存储（R2 / S3 / MinIO），**多节点部署必须用它**。写错启动报错 |
| `BLOB_S3_ENDPOINT` | — | `s3` 必填：http(s) 端点，例如 `https://<account>.r2.cloudflarestorage.com`、`https://s3.<region>.amazonaws.com`、`http://minio:9000` |
| `BLOB_S3_BUCKET` | — | `s3` 必填：桶名（私有桶，不要开公开读） |
| `BLOB_S3_ACCESS_KEY_ID` / `BLOB_S3_SECRET_ACCESS_KEY` | — | `s3` 必填：只需对这个桶的 Get / Put / Head / Delete / List 权限。放密钥管理服务里注入 |
| `BLOB_S3_REGION` | `us-east-1` | 签名用的区域；R2 用 `auto` 或 `us-east-1` |
| `BLOB_S3_PATH_STYLE` | `true` | `false` 时用虚拟主机式地址（`<bucket>.<端点主机>`） |
| `BLOB_S3_TIMEOUT_MS` | 30000 | 单个请求超时；网络错误与 5xx 重试一次 |
| `BLOB_CACHE_MB` | 64 | 每个实例的读缓存上限；单份超过上限 1/8 的不缓存 |
| `BLOB_OFFLOAD_TIMEOUT_MS` | 5000 | 超过 64 KB 的单条载荷（事件、会话提交、工具结果、评测结果）转存时等对象存储的上限；写不进或超时，这一条照旧整条存库 |

从 `fs` 切到 `s3`：停服务后把 `DATA_DIR/artifacts/` 下的目录按原样同步进桶（例如 `aws s3 sync DATA_DIR/artifacts s3://<桶>/ --exclude "*.tmp-*"`，键就是 `<工作空间>/<sha256>`），再改环境变量启动。

### 排空与超时

| 变量 | 默认 | 说明 |
|---|---|---|
| `PRESTOP_DELAY_MS` | 生产 5000 | 收到 SIGTERM 后先保持服务这么久，让负载均衡看到 `/api/readyz` 503 摘掉本实例 |
| `DRAIN_TIMEOUT_MS` | 生产 600000、开发 0 | 第一阶段：等在途运行**自然跑完**的上限 |
| `SHUTDOWN_GRACE_MS` | 5000 | 第二阶段：剩余运行挂起交接（关掉会话、释放所有权租约）的等待上限，不中止运行 |
| `KEEP_ALIVE_TIMEOUT_MS` | 65000 | 必须大于负载均衡的空闲超时（常见 60s），否则偶发 502 |
| `RUN_WATCHDOG_GRACE_MS` | 60000 | 运行超过 Agent 的时间上限后再等这么久仍未停止就强制收尾 |
| `RUN_WRAPUP_TIMEOUT_MS` | 按时间上限算 | 达到最大轮数 / 时间上限后收尾轮（不带工具，写总结）的时限；不设时取时间上限的十分之一、夹在 15～45 秒（见 ARCHITECTURE「运行保护」） |
| `LLM_CONNECT_TIMEOUT_MS` / `LLM_IDLE_TIMEOUT_MS` | 60000 / 120000 | 模型请求到收到响应头的上限 / 流式输出相邻两块之间的空闲上限（没有总时限，长输出不会被截断） |
| `MCP_CONNECT_DEADLINE_MS` / `MCP_IDLE_TIMEOUT_MS` | 30000 / 300000 | MCP 连接截止时间（没有缓存工具清单的在运行开始时连，有的按需连）/ 长连接空闲时限 |
| `INTEGRATION_TIMEOUT_MS` | 30000 | 系统集成单次调用的时限 |
| `DNS_LOOKUP_TIMEOUT_MS` | 10000 | 出站请求的 DNS 解析上限 |
| `SANDBOX_EXEC_DEFAULT_TIMEOUT_MS` / `SANDBOX_EXEC_MAX_TIMEOUT_MS` | 600000 / 900000 | 沙箱命令默认 / 最长时限 |

### 容量与防护

| 变量 | 默认 | 说明 |
|---|---|---|
| `MAX_CONCURRENT_RUNS` | 12 | 每个实例同时在途的运行数 |
| `MAX_RUNS_PER_WORKSPACE` | 实例上限的一半 | 每个工作空间在每个实例上同时在途的**顶层**运行数（一个租户不能占满实例）。顶层运行 = 会话消息、按时间的自动化、自动规则的分析、评估、应用里调 Agent 等；子 Agent 与临时子任务只占实例名额；排队中的运行不占名额 |
| `MAX_QUEUED_PER_WORKSPACE` | 20 | 名额满时，会话消息与自动化排队（`runs.status = queued`，界面显示「排队中，前面还有 N 个」，有空位按先后自动开始，刷新、重启都不丢；多实例下任意实例有空位就认领，同一条只开始一次）。再多才拒绝（429，`code: queue_full`，首页带来的空会话会撤掉、输入留在输入框）。外部 API、评估等其他入口名额满时 429 + `Retry-After` |
| `RUN_QUEUE_POLL_MS` | 2000 | 定时检查队列的间隔（运行结束释放名额时会立即检查一次，这个只兜底） |
| `KUMI_SUBTASK_MAX_TASKS` / `KUMI_SUBTASK_MAX_TURNS` / `KUMI_SUBTASK_TIMEOUT_SECONDS` / `KUMI_SUBTASK_TOKEN_BUDGET` | 6 / 16 / 300 / 1200000 | 临时子任务（Kumi 把一件事拆成几件同时做）：一次最多几件、每件最多几轮、每件最长秒数（不算等人确认）、一次合计 tokens 预算。子任务与顶层运行共用 `MAX_CONCURRENT_RUNS`；同时做几件在「Kumi 助手 → 权限与执行」里设（默认 4） |
| `DB_POOL_MAX` / `DB_CONNECT_TIMEOUT_MS` / `DB_STATEMENT_TIMEOUT_MS` | 10 / 10000 / 60000 | 连接池与超时（pg 另有 2 分钟的事务空闲超时） |
| `ZIP_MAX_ENTRIES` / `ZIP_MAX_ENTRY_BYTES` / `ZIP_MAX_EXPANDED_BYTES` | 10000 / 104857600 / 209715200 | 服务端读 ZIP（发布的项目包、应用源码快照与构建产物、XLSX）的上限：条目数、单个条目解压后、合计解压后。先只读中央目录核对，再流式解压并按**实际**解压出来的字节计数（目录里写的大小可以造假），超了立即停、报「文件太大或格式异常」（`server/engine/safe-zip.ts`）。技能包上传另有更小的上限（解压后单文件 1 MB、合计 8 MB） |
| `TABLE_MAX_EXPANDED_BYTES` / `TABLE_PARSE_TIMEOUT_MS` | 104857600 / 15000 | 表格文件（附件、引用、本体导入与建模读表）：XLSX 里要读的部分解压后的合计上限、解析一个文件的整体时限。解析在主进程里同步执行、所有租户共用，这两项防止一个精心构造的文件拖垮进程 |
| `ASSET_FILE_MAX_BYTES` | 104857600 | 单个文件资产上限 |
| `RETENTION_DAYS` | 90 | 结束了的运行，其事件 / 追踪 / 命令明细保留多久（运行记录本身与审计日志不删） |

### 执行服务、应用与 MCP

| 变量 | 说明 |
|---|---|
| `CF_SANDBOX_URL` / `CF_SANDBOX_TOKEN` / `CF_SANDBOX_PREVIEW_DOMAIN` | 执行服务（沙箱），部署 `sandbox/cloudflare-executor` 后填。唯一的执行服务：配了以后所有工作空间都用它（工作空间里只读），不配时 Agent 不能执行命令、运行技能脚本、做应用。沙箱能访问外网、没有出站白名单，里面没有平台或租户的凭据，见 [SANDBOX.md](SANDBOX.md) |
| `CF_ACCOUNT_ID` / `CF_API_TOKEN` / `CF_PUBLISH_NAMESPACE` / `CF_PUBLISH_URL_TEMPLATE` / `CF_DISPATCH_SECRET` | 应用发布（Workers for Platforms）与应用工具验签；`scripts/cloudflare-publish-setup.mjs` 建 namespace 与分发 Worker 后打印这几行。生产用子域名形式的 `CF_PUBLISH_URL_TEMPLATE`（`https://{name}.apps.<域名>/`，与 Kumi 不同站），见 [APPS.md](APPS.md)「已知限制」 |
| `CF_SAAS_ZONE_ID` / `CF_SAAS_CNAME_TARGET` / `CF_EDGE_KV_NAMESPACE_ID` / `CF_DISPATCH_WORKER` | 边缘 KV 与客户自定义域名（设计 `docs/superpowers/specs/2026-11-22-domains.md` §4.1、第 1 期整改 A1 / C3）：`CF_EDGE_KV_NAMESPACE_ID` 是边缘 KV，**跟应用发布一起配**——落地页的应用发布地址 `lp-<slug>.apps…` 经 `alias:<slug>` 找到按页面 id 稳定的脚本 `lpp-<hex>`（改 slug 只改映射），页面发到客户域名后 `script:<脚本>` 让应用发布地址 301 到客户地址；工作空间关了「应用发布」后，发在客户域名上的页面的应用发布地址 404（客户域名照常）。生产环境配了应用发布却没配它拒绝启动（没有它落地页会退回 Kumi 托管）。客户域名另要开了 Cloudflare for SaaS 的区（建议就是应用发布的那个独立域名）与给客户的 CNAME 记录值（主机名，例 `domains.<区>`），这两项要么都配、要么都不配：生产环境只配一项、CNAME 目标不是主机名、或开了却没配齐应用发布，都拒绝启动（`server/config.ts domainsConfigErrors`）；不配时域名功能整体不显示。主机名已在别处使用（正在跑的网站）时 Kumi 走预验证：建自定义主机名时 `ssl.method = txt`，给客户 `_cf-custom-hostname` 与 `_acme-challenge` 两条 TXT，证书签好再提示切 CNAME，不停机；续期时若已 CNAME 过来，Cloudflare 自动改用 HTTP 验证（官方文档）。`CF_DISPATCH_WORKER` 是分发 Worker 的脚本名（缺省 `kumi-dispatch`），每天对账时读它的绑定。不新增密钥：`CF_API_TOKEN` 另加该区 SSL and Certificates:Edit、DNS:Edit、Workers Routes:Edit、Zone:Read，账号 Workers KV Storage:Edit。Kumi 地址、应用发布域、SaaS 区及其子域不能当客户域名添加。**配置全部由初始化脚本幂等完成**：`scripts/cloudflare-publish-setup.mjs` 每次部署都给分发 Worker 显式绑边缘 KV（`EDGE_KV`；KV 取 `CF_EDGE_KV_NAMESPACE_ID`，没有就按标题 `kumi-edge` 找或新建并打印 id），加 `--saas-zone <区>` 时再在该区建 `fallback.<区>` 代理 A 记录（192.0.2.0）并设为自定义主机名的回源、建 `domains.<区>` 代理 CNAME 作 CNAME 目标、建全路径路由（通配主机 + 通配路径）指向分发 Worker（该区回源已经是别的地址时报错退出，确认这个区只给 Kumi 用后加 `--force` 才覆盖），最后打印这几行。**预发与生产要用各自的 KV 与分发 Worker**：同一个 Cloudflare 账号里部署两套时，预发加 `--kv-title kumi-edge-staging --dispatcher kumi-dispatch-staging`（以及自己的 `--namespace`、`--saas-zone`），`.env` 里 `CF_DISPATCH_WORKER` 跟着写预发的名字；共用一个 KV 会让两边按各自的库互相覆盖、对账互删对方的键。路径表由 Kumi 按库推导整份写入（`server/domains/routes.ts`；每条路由带脚本、noindex、lastmod，另有域名级的 `redirect` 与 `notFound`），一次写按 KV 键进行：本进程同一个键的同步合并排队（最多一个在跑、一个在等），跨节点用 `publish_locks`（路径表键 `domain-routes:<主机>`，落地页的 `alias:` / `script:` 键 `edge-kv:<键>`）串行，1 秒内拿不到就排 `domain_sync`（平台级、键按 KV 键，payload `{ key, seq }`）稍后写；KV 不通也排 `domain_sync` 重试。释放 / 彻底删除 / 删工作空间先提交删认领再同步这个主机，键随之删掉。平台级任务 `domain_reconcile`（配了边缘 KV 就建）每天按前缀枚举 KV 键（`host:` / `alias:` / `script:`）、比 metadata 里的哈希（不逐个读值）修 KV、删没人要的键，检查分发 Worker 是否绑着这个 KV，列出区里有、库里没有的孤儿主机名（不自动删）；报告存在任务行里，平台管理「域名健康」查看并可立即对账（`PLATFORM_ADMIN_USER_IDS` / `PLATFORM_ADMIN_EMAILS`）。客户域名上的 `/robots.txt` 与 `/sitemap.xml` 由分发 Worker 按路径表生成（跳过关了收录的页面）；没有的路径、页面里没有的文件出这个域名自己的 404 页或中性 404（noindex、不缓存）。还没连上过的域名（等 DNS、签发中、证书已就绪但没切 CNAME）不写路径表，连上时整份写一次。部署完在平台管理「域名健康」点「立即对账」，分发服务配置显示「正常」才算配好；真实测试域名的走查与费用核对见 [LAUNCH-CHECKLIST.md](LAUNCH-CHECKLIST.md) §2「客户自定义域名」。分发 Worker 只挂在应用发布域与 SaaS 区上，不要挂在 Kumi 自己的其他主机名上（那些主机名会被当成客户域名去查路径表，出中性 404）。落地页发到客户域名只要求这一行与应用发布配齐，不受工作空间「应用发布」开关限制（页面是按页面 id 稳定的 `lpp-<hex>` 脚本，与应用发布地址同一个）；域名绑了 Ptengine 档案时页面 `<head>` 最前面注入档案的追踪代码（JS 主机见下方 `PTENGINE_TRACKING_JS_HOST`）。并发发布撞上 KV 同键每秒 1 次的写入上限时，发布照常成功、路径表由 `domain_sync` 稍后整份写好（几秒内生效）；worker 节点要在跑定时任务（`KUMI_ROLES` 含 worker）这些任务才会执行 |
| `APP_INVOKE_PER_MINUTE` | 每个应用每个用户每分钟调用 Kumi 能力的次数，默认 120（按实例计数） |
| `APP_DATA_MAX_BYTES` / `APP_TABLE_MAX_ROWS` | 每个应用在每个空间的数据总量（默认 20 MB）/ 每张数据表的行数（默认 5 万）。这是「内部」套餐的值，也是所有套餐的全局上限：套餐值更小时按套餐（402 提示升级），到了这里照旧 413 |
| `APP_TOOL_TIMEOUT_MS` | 应用工具单次调用超时，默认 30000 |
| `APP_PREVIEW_TOKEN_TTL_MS` | 发布前预览里应用调 Kumi 用的预览令牌有效期，默认 900000（宿主过期前自动再换） |
| `PUBLISH_LOCK_WAIT_MS` | 同一应用正在别处发布时最多等多久，默认 120000 |
| `MCP_APPS_SANDBOX_DOMAIN` | 外部 MCP 界面的沙箱代理域名：用一个与 Kumi、应用子域名都不同的注册域名，泛域名 `*.<域名>` 的 DNS 指向 Kumi、配好 https 证书；Kumi 在 `https://<h>.<域名>/proxy.html` 提供代理页（不带 Cookie，只认 `KUMI_PUBLIC_URL` 的父窗口）。不设时外部 MCP 界面不可开 |
| `KUMI_PRIVACY_URL` / `KUMI_TERMS_URL` | 隐私政策 / 服务条款的 https 地址（`site/privacy*.html`、`site/terms*.html` 发布后的地址）：外部 AI 客户端授权页页脚给入口；上架 Claude / ChatGPT 目录必填。不设时不显示 |
| `KUMI_OPENAI_APPS_CHALLENGE` | ChatGPT 目录门户「Verify Domain」给的令牌，Kumi 在 `/.well-known/openai-apps-challenge` 以纯文本返回；验证通过后可以留着 |
| `MCP_UI_RESOURCE_MAX_BYTES` | 外部 MCP 界面 HTML 的大小上限，默认 2097152 |
| `KUMI_MCP_RPM` / `KUMI_MCP_USER_RPM` / `KUMI_MCP_DATA_RPM` | Kumi 作为 MCP 服务端：每个连接（授权）每分钟请求数、每个用户（跨所有连接）每分钟请求数、每个连接每分钟取数类工具次数，默认 120 / 240 / 60。超了返回工具错误（不回 429）；进程内计数，多实例各算各的 |
| `KUMI_MCP_RUNS_CONCURRENT` / `KUMI_MCP_RUNS_PER_HOUR` / `KUMI_MCP_WRITES_PER_HOUR` | 每个连接同时进行的 `ask_kumi` 运行、每小时 `ask_kumi` 次数、每小时提交的写操作，默认 2 / 30 / 20 |
| `KUMI_MCP_TRUSTED_HOSTS` | 追加已验证的 MCP Apps 宿主（`clientInfo.name`，逗号分隔）：只有白名单宿主能在卡片里直接确认中低风险操作。内置只有 ChatGPT；只加实测确认「只给界面的工具不进模型工具列表、结果 `_meta` 不进模型上下文」的宿主 |
| `KUMI_MCP_ALLOWED_ORIGINS` | `/mcp` 额外允许的浏览器 `Origin`（逗号分隔，完整源）；Kumi 自己、回环地址与已知客户端（claude.ai、chatgpt.com、cursor.com、vscode.dev 等）总是允许，其余带 `Origin` 的请求 403（防 DNS rebinding） |
| `KUMI_HELP_URL` | 帮助站（`help/` 独立部署）的地址，例如 `https://help.kumi.example.com`。配了后 Kumi 回答「Kumi 怎么用 / 某个设置或报错什么意思」时用只读工具 `read_help` 读帮助站原文（`<它>/llms.txt` 与 `<它>/<路径>.md`，经出站防护取、进程内缓存 1 小时）并附链接；MCP `instructions` 与 `kumi_guide` 末尾也带上 `<它>/llms.txt`。帮助站在内网时要同时放行 `ALLOW_PRIVATE_INTEGRATIONS` / `PRIVATE_INTEGRATION_HOSTS`。不设时工具与这些说明都不出现 |

### 平台授权应用（Kumi 托管的 Google / Shopify 应用）

配了这几项，按内置模板建的 Google Ads、GA4、Shopify 集成就用 Kumi 自己的应用授权：用户在对话里点「授权 Google Ads」或「在 Shopify 安装」，在平台页面点「允许 / 安装」就接好，不用建 OAuth 客户端、不用填 Client ID / Secret。没配时行为不变（客户自带凭据）；配了以后，所有者仍可在集成详情「改用自己的 OAuth 应用」（例如企业用自己的 Google Cloud 项目），也能「改回用 Kumi 的应用」。都要求 `KUMI_PUBLIC_URL`（回调地址只用它拼，不按请求的 Host）。注册步骤与审核要求见 `~/Downloads/kumi-research/2026-10-27-平台授权应用注册指南.md`（设计 `docs/superpowers/specs/2026-10-27-ho-design.md`）。

| 变量 | 说明 |
|---|---|
| `KUMI_GOOGLE_CLIENT_ID` / `KUMI_GOOGLE_CLIENT_SECRET` | Kumi 在 Google Cloud 的「Web 应用」OAuth 客户端。两个都配了，Google Ads（`adwords`）与 GA4（`analytics.readonly`）走托管授权。Google Ads API 自 2026-09-09 起不再用 developer token：访问级别（Explorer / Basic / Standard）跟着这个客户端所在的 Cloud 项目走，在 Cloud Console「Google Ads API → 概览」申请。已获授权的重定向 URI 登记 `<KUMI_PUBLIC_URL>/api/integrations/oauth/callback` |
| `KUMI_SHOPIFY_CLIENT_ID` / `KUMI_SHOPIFY_CLIENT_SECRET` | Kumi 的 Shopify 应用（Dev Dashboard 里的公开应用或自定义分发应用）。授权码模式、会过期的离线令牌（`expiring=1`，access 1 小时、refresh 90 天，每次刷新轮换）、只读四项权限。在应用里登记：Allowed redirection URL `<KUMI_PUBLIC_URL>/api/integrations/oauth/callback`、App URL `<KUMI_PUBLIC_URL>/api/integrations/shopify/launch`、webhook（`app/uninstalled` 与合规的 `customers/data_request`、`customers/redact`、`shop/redact`）都发到 `<KUMI_PUBLIC_URL>/api/integrations/shopify/webhooks` |

两个 secret 只在服务端用：不进集成定义、模型、接口响应、日志与审计（加进脱敏清单）。Shopify webhook 用原始请求体验 `X-Shopify-Hmac-Sha256`，只处理走托管、店铺对得上的集成：卸载 → 令牌作废、标「需要重新授权」并通知所有者；`customers/redact` → 删掉同步下来的该客户与订单记录；`shop/redact` → 删掉这家店同步下来的记录与凭据；`customers/data_request` → 通知所有者（Kumi 不存邮箱、电话）。断开连接只删 Kumi 这边的令牌，不去平台撤销（Google 的撤销按「账号 × 应用」整组作废，会连带同一个人在别的工作空间的连接）。

### Kumi 模型与意图判断

| 变量 | 说明 |
|---|---|
| `KUMI_MODEL_KEY_DEEPSEEK` / `_OPENROUTER` / `_ANTHROPIC` / `_OPENAI` | 「Kumi 模型」（平台托管模型）的上游 Key：配了哪家，那家的模型才出现在每个工作空间的「Kumi 模型」连接里；一个都不配时不建这条连接，新工作空间用演示模型。各家对应的模型见 `.env.example` |
| `KUMI_DECIDE` / `KUMI_DECIDE_<题目>` | 意图判断（决策服务 `server/engine/decide/`，见 ARCHITECTURE「决策服务」）：`KUMI_DECIDE=off` 全关；每道题 `on` / `shadow`（照常问、只记录）/ `off`，题目有 `ONTOLOGY_PICK`、`INTENT`、`ROUTE`、`LEAK`、`PII_COLUMNS`、`COPY_ABSOLUTE`，默认值见 `.env.example`。配了 `KUMI_MODEL_KEY_OPENROUTER` 时由平台托管（按积分计），否则用这次运行或工作空间里的 OpenRouter 连接；拿不准、超时、没有 Key 时交给主模型判断 |
| `KUMI_IMAGE_MODEL` / `KUMI_IMAGE_PRICE_MICROS` | 平台托管出图（编辑器「AI 生图」、选图器「生成」、「AI 生成分享图」、企划线框配图）：工作空间没有自带的出图连接时，经 `KUMI_MODEL_KEY_OPENROUTER` 的 images 接口用 `KUMI_IMAGE_MODEL` 出图，按 Kumi 模型的积分闸扣积分；`KUMI_IMAGE_PRICE_MICROS` 是每张单价（微美元，计量取 max(服务返回的成本, 张数 × 单价)）。三个变量（含 `KUMI_MODEL_KEY_OPENROUTER`）都配了才开放托管出图，少一个就只能用工作空间自带的出图连接；单价按所选模型的真实价格定（见 LAUNCH-CHECKLIST「出图超时的成本」） |
| `KUMI_JEV_MODEL` | 意图判断用的分类模型，默认 `typesafe/jev-1.14`；换版本前先重跑 `server/evals/multilingual` 的 E-decide 全量 |
| `OPENROUTER_BASE_URL` | OpenRouter 模型列表地址，默认 `https://openrouter.ai/api/v1` |

Kumi 模型的上游 Key 只放在部署平台的密钥管理里（与 `CF_API_TOKEN` 一样是平台凭据）；租户看不到、改不了、删不掉「Kumi 模型」连接，日志与展示路径都会遮掉这些值，出站走受控网络出口（`llmFetch`）。改了要重启；启动时给还没有「Kumi 模型」连接的工作空间补建（幂等），原来没有可用默认模型的工作空间会把它设成默认。某一家的 Key 撤掉后，选了那家模型的 Agent 运行时提示「暂时不可用，请换一个模型」。

### 计费与平台管理员

| 变量 | 说明 |
|---|---|
| `PLATFORM_ADMIN_USER_IDS` | 平台管理员（超级管理员）的用户 ID，逗号分隔（「账号菜单 → 账号设置」里能看到并复制）。改了重启后生效 |
| `PLATFORM_ADMIN_EMAILS` | 平台管理员的邮箱，逗号分隔、不区分大小写；与上一项取并集。**只对邮箱已验证的账号生效**（按未验证邮箱认人会被抢注冒充）：名单里的人点开验证邮件后立即成为平台管理员，不用重启 |
| `KUMI_BILLING_DEFAULT_PLAN` | 新建工作空间默认进哪一档：`internal`（不计费、不设限）/ `trial`（专业版试用，不满足试用条件时免费版）/ `free`。不设时生产 `trial`，其他环境 `internal` |
| `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` | 银行卡付款。**不设 = 打桩**：「去付款」打开 Kumi 自己的测试付款页，不发生任何收款（本地开发、测试、走查的默认）。`sk_test_…` = test mode；`sk_live_…` 只有 `NODE_ENV=production` 且 `BILLING_LIVE=1` 时接受，否则启动报错。配了密钥必须同时配 webhook 签名密钥（`whsec_…`）。见下文「Stripe」 |
| `BILLING_LIVE` | 设为 `1` 才允许 live 密钥（只在生产），上线收款前的最后一个开关 |
| `BILLING_FAKE_ALLOWED` | 生产环境没配 Stripe 时默认**不开放打桩**：发起付款提示「线上付款还没有开通」，webhook 与模拟付款页返回 404。只有预发环境要演示付款流程时设为 `1`。打桩的 webhook 签名密钥是进程内随机值，外部无法伪造事件 |
| `STRIPE_PORTAL_CONFIGURATION` | 可选：Customer Portal 的配置 id（`bpc_…`）；不设用 Stripe 后台的默认配置 |
| `BILLING_BANK_ACCOUNT_JP` | 日元线下账单的收款账户（JSON：`{"name":"户名","bank":"开户行","account":"账号","branch":"支行 / 支店（可选）","type":"普通 / 当座（可选）"}`），印在付款通知书上；没配时写「请联系我们获取收款账户」 |
| `BILLING_SALES_EMAIL` | 企业版「联系我们」的邮箱（升级对话框里打开邮件）；不设时写「联系你的 Kumi 对接人开通」 |
| `JP_INVOICE_REGISTRATION_NO` | 適格請求書発行事業者の登録番号（`T` + 13 位），印在日元账单上 |

- 改了 `PLATFORM_ADMIN_USER_IDS` / `PLATFORM_ADMIN_EMAILS` / `KUMI_BILLING_DEFAULT_PLAN` 要**重启服务**才生效（多实例每个实例都要重启）。名单不变、只是有人验证了邮箱，不用重启。
- 只有平台管理员看得到「账号菜单 → 平台管理」（也在设置左侧导航的「平台管理」一组）：「商店管理」与「订阅」（「订阅」里有「价目」），不管他在当前工作空间里是什么角色。API Key 永远不是平台管理员。
- 套餐与积分包的价格：代码里有默认价目（`shared/billing/plans.ts`）；平台管理员在「订阅 → 价目」新建版本并上架后，新购买按新版本，已订阅的按原价到续约。内部套餐的配额也在这里改，上架即生效。

#### 超级管理员：指定、开内部套餐、配积分包

1. **指定平台管理员**（两种方式取并集）：
   - **按用户 ID**：正常注册 / 登录 → 账号菜单 →「账号设置」→「用户 ID」一行点复制（形如 `usr_…`），或查库 `SELECT id FROM users WHERE email = 'you@company.com';`。填进 `PLATFORM_ADMIN_USER_IDS`、重启。
   - **按邮箱**：只认邮箱已验证（`users.emailVerifiedAt` 有值）的账号。注册后 Kumi 给这个邮箱发验证邮件（链接 24 小时有效、只能用一次），点开后**立即**生效。没收到或过期了：「账号设置」里邮箱旁「重新发送」（1 分钟 1 次、24 小时最多 5 次）。验证之前「平台管理员」一行写「验证邮箱后成为平台管理员」；改了邮箱要重新验证。
   - **没配发信时**（`KUMI_MAIL_PROVIDER` 不设，或 `ses` 还是占位）：验证链接写进服务端日志（一行 `没有配置发信，邮箱验证链接写在这里…`，`to=` 是收件邮箱、`url=` 是链接，地址用 `KUMI_PUBLIC_URL`，没配时按请求的 Host）。生产请配好发信，或改用 `PLATFORM_ADMIN_USER_IDS`。
   - 生效的标志：账号菜单里出现「平台管理」；「账号设置」里「平台管理员」一行写「是 · 按用户 ID 指定」或「是 · 按邮箱指定」。
2. **把一个工作空间改成内部套餐**（不收费、不限积分、所有功能不设上限）：「平台管理」→「订阅」（`#/subscriptions`）→ 搜工作空间名称、ID 或所有者邮箱 → 点那一行 → 抽屉「订阅」一节「更改」→「套餐」选「内部」→ 填原因 →「保存」。**立即生效**，记在那个工作空间的操作审计里（`billing.subscription.admin_update`）。
   - 以后**所有新建**的工作空间都进内部：设 `KUMI_BILLING_DEFAULT_PLAN=internal` 并重启。只给自己新建的：平台管理员在「新建工作空间」对话框里勾「使用内部套餐」。
   - 同一个「更改」里也能设「客户工作空间」（代理商客户，每月 8,000 积分）、企业版，以及付款周期、编辑者席位、到期日和「权益覆盖」（企业合同的个别条款，只对这一个工作空间生效）。平台管理员改出来的付费套餐不会自动续费、到期日只作提醒；需要收款时用下面的「登记账单」。正在用银行卡按期自动付款的工作空间，套餐 / 周期 / 席位只能由所有者在「套餐与账单」里改，这里只能改权益覆盖。
3. **改套餐的权益**（例如限制内部空间的应用数）：「订阅 → 价目」→「套餐」里那一行「新建版本」→ 在「权益」表格里改（数量留空 = 沿用当前版本，勾「不限」= 不设上限）→ 填上架原因 →「保存并上架」。所有这一档的工作空间**立即**按新权益。想回到代码默认：给版本列表里标「默认」的那一版点「上架」。
4. **配积分包**：「价目」→「新建积分包」→ 积分包标识（`pack_` 开头）、积分数、各币种价格（美元 / 円；空 = 这个币种不卖；日元不含消费税）、有效期（天）→ 上架原因 →「保存并上架」。所有者在「套餐与账单 → 购买积分」里就能买到；上架时自动建好这一版的 Stripe 价格。改价是「新建版本」（原来的版本自动下架，已买到的积分不受影响）；停售是「下架」（原因必填），代码自带的积分包也能下架、再「上架」恢复。套餐的新价格同理，**只影响新购买**。
5. **日常操作**（都在同一个抽屉里，原因必填、写进那个工作空间的操作审计）：
   - 发放 / 扣回积分：「积分」一节（有效期默认 12 个月；扣回先扣加购的，不够再扣本期套餐包含的）。
   - 确认到账：筛选「待确认到账」→「账单」一节那张账单的「确认到账」→ 填银行流水号。套餐转为正常、本期积分到账，所有者收到通知。
   - 登记线下账单（日本請求書、企业合同）：「账单」一节「登记账单」（币种、金额、税额、外部编号、付款后要开通的套餐或积分包）；付款后「确认到账」。已付的账单可以「登记发票」；未付的可以「作废」。
   - 恢复暂停：筛选「已暂停」→「风控」一节「恢复 Kumi 模型」。用量异常（速度熔断）或拒付暂停的核实后在这里恢复；付款逾期的暂停到账后自动解除。

#### Stripe（美元 / 日元的银行卡付款）

Kumi 只用 Stripe Checkout（收卡）与 Customer Portal（换卡、看 Stripe 发票），不在 Kumi 里造卡片表单；订阅状态以 Kumi 自己的表为准，由 webhook 回写（`server/billing/webhooks.ts`）。

1. **先用 test mode**：取 `sk_test_…` 设为 `STRIPE_SECRET_KEY`。
2. **建价格目录**：以平台管理员身份调 `POST /api/admin/billing/stripe/catalog`（幂等，`ensureStripePrices`）：按 lookup_key 给当前上架的套餐（每个币种 × 月付 / 年付一个基础价、一个额外编辑者席位价）与积分包建 Stripe 产品与价格。lookup_key：`kumi_<套餐>_<版本>_<币种>_<month|year>`，席位价再加 `_seat`，积分包 `kumi_<pack_…>_<版本>_<币种>`。在「价目」上架新版本时自动建这一版的价格。日元的消费税 10% 用一个固定税率（第一次用到时自动建，metadata `kumi=jp_consumption_10`），单列在发票上。
3. **webhook**：Stripe 后台「开发者 → Webhooks」添加端点 `https://<KUMI_PUBLIC_URL 的主机>/api/billing/stripe/webhook`，订阅 `checkout.session.completed`、`customer.subscription.created`、`customer.subscription.updated`、`customer.subscription.deleted`、`invoice.paid`、`invoice.payment_failed`、`charge.dispute.created`，签名密钥（`whsec_…`）设为 `STRIPE_WEBHOOK_SECRET`。本机调试用 `stripe listen --forward-to localhost:<端口>/api/billing/stripe/webhook`。验签失败 400；同一个事件只处理一次（`idempotency` 表的 `stripe:<事件 id>`）；处理出错 500，Stripe 自动重试。收到事件后回读一次订阅对象，以最新状态为准（乱序到达不会把状态改回旧的）。
4. **Customer Portal**：只打开「更新付款方式」与「发票历史」，关掉「取消订阅」「更改套餐」「更改数量」（这些在 Kumi 里做，金额与积分才对得上）。有多套配置时把要用的 `bpc_…` 设为 `STRIPE_PORTAL_CONFIGURATION`。
5. **扣款失败**：「所有重试失败后」选「取消订阅」或「标为未付」都可以：Kumi 在逾期 14 天时暂停 Kumi 模型与沙箱，30 天时把订阅降为免费版并立即取消 Stripe 订阅。
6. **切到 live**：test mode 跑通后换成 `sk_live_…` 与 live 端点的 `whsec_…`，设 `BILLING_LIVE=1`（只在生产有效），再调一次「建价格目录」。

改套餐与席位：升级立即生效（Stripe 按剩余天数补差价，Kumi 按本周期剩余比例补积分）；降级与年付改月付在本期结束时生效（Stripe Subscription Schedule）；加编辑者席位先给所有者看按比例的金额，确认后立即收；取消在本期结束时生效，到期前可以恢复。付过一次款后币种固定。

#### 线下付款（日本請求書）

- **确认到账**：平台管理员在「订阅」里「确认到账」（`POST /api/admin/billing/invoices/:id/paid`，可附银行流水号），套餐转为正常、发本期积分（积分包则发放 12 个月有效的加购积分）；所有者收到「已确认收到付款」的通知。
- **续费**（线下付款不自动续费）：到期前 7 天自动生成下一期的付款通知书并通知所有者（配了邮件服务时另发邮件）；到期没付进入逾期——下一期的积分等到账再发，逾期 14 天暂停 Kumi 模型，30 天降为免费版（数据保留）。
- **日本請求書**（年契約 / 企业版，手工开）：运营在外部会计软件开請求書，再在平台管理登记一张线下账单（`POST /api/admin/billing/workspaces/:id/invoices`），所有者在「账单」里看到**付款通知书**（收款账户取 `BILLING_BANK_ACCOUNT_JP`、金额、识别码 = 账单编号 `KM-yyMM-XXXX`）。日元账单上印 `JP_INVOICE_REGISTRATION_NO`。

#### 每小时的计费检查

`billingTick` 登记在通用定时任务上（种类 `billing_tick`，平台级一条，`workspaceId = "_platform"`，每小时一次）：线下续费的下一期通知书、到期未付进入逾期、取消的订阅到期转免费版、逾期 30 天降为免费版；没配 Stripe 时还负责打桩的「续费扣款」。每一步都是条件更新，多实例同时跑只生效一次。

### 邀请邮件

| 变量 | 默认 | 说明 |
|---|---|---|
| `KUMI_MAIL_PROVIDER` | none | `none`：不发信，邀请时界面给出链接、由所有者自己转发；邮箱验证链接写进服务端日志。`ses`：预留的 Amazon SES 发信（**目前是占位**：读配置、记日志、不真正发出，邀请链接照常生成；实现位置在 `server/mail.ts` 的 `sesSender`，调用方不用改） |
| `KUMI_MAIL_SES_REGION` | — | `ses` 时必填：SES 所在区域（例如 `ap-northeast-1`） |
| `KUMI_MAIL_FROM` | — | `ses` 时必填：已在 SES 验证过的发件人地址 |

配错（不认识的 provider、`ses` 缺区域或发件人）启动时报配置错误。SES 的访问凭据按 AWS 的标准方式注入（实例角色或 `AWS_ACCESS_KEY_ID` 等）。发信失败只记日志，不影响邀请。配了发信时，自动规则的提醒每天 18:00 汇总成一封发给每人。

### 本体、自动化与首页

| 变量 | 默认 | 说明 |
|---|---|---|
| `ONTOLOGY_MAX_OBJECTS` / `ONTOLOGY_MAX_LINKS` | 2000000 / 4000000 | 每个工作空间的本体对象数 / 关系数上限（「内部」套餐的值与全局上限，套餐值更小时按套餐） |
| `ONTOLOGY_LIVE_TIMEOUT_MS` | 20000 | 本体实时查询一次的总时长（交互式：对象列表、`query_objects`、解析对象），到点返回已取到的部分并标「结果不完整」 |
| `ONTOLOGY_LIVE_SLOW_TIMEOUT_MS` | 60000 | 指标计算（`compute_metric`、应用的 `metric`）取实时数据的总时长；Meta insights 带 actions / action_values 时一页常要 10–20 秒 |
| `ONTOLOGY_LIVE_CONCURRENCY` | 4 | 带日期的来源把日期范围切块后，每个来源同时取几块（1–16；块里的游标翻页仍串行）。Shopify 的标准动作按查询成本限流，固定 1 |
| `ONTOLOGY_LIVE_ENGINE_MAX_ROWS` | 20000 | 指标计算一次最多取多少行（只进引擎聚合、不进模型上下文）。交互式查询固定 1,000 条 |
| `ONTOLOGY_LIVE_CACHE_TTL_MS` / `ONTOLOGY_LIVE_CACHE_TODAY_TTL_MS` / `ONTOLOGY_LIVE_CACHE_CLOSED_TTL_MS` | 120000 / 60000 / 900000 | 实时结果短期缓存：同一工作空间、同一个人、同一个查询在这段时间内直接复用（同时来的同样查询合并成一次），结果带「数据取于 N 秒前」；日期含今天时用第二项，只到前天及以前时用第三项（不短于第一项）。不完整的结果不缓存；任何集成写动作前后清掉这个工作空间的缓存。缓存在进程内存里，多实例各一份。`0` = 不缓存 |
| `ONTOLOGY_LIVE_PLATFORM_CONCURRENCY` | 6 | 同一工作空间对同一个集成同时在途的实时取数调用上限（1–32）。平台限流（429、Meta 的 code 4/17/32/613/80000–80014）后退避 1/2/4/8 秒，成功一次清零 |
| `ONTOLOGY_LIVE_PRUNE_FIELDS` / `ONTOLOGY_LIVE_DAY_CACHE` / `ONTOLOGY_LIVE_DIRECT_INVENTORY` / `ONTOLOGY_LIVE_PAGE_CHUNKS` | 1 | `0` 分别关掉：字段按需（只请求用得到的字段）、逐日取数按天复用、按商品直接读库存（Shopify `get_product_inventory`）、逐日取数按页数切块 |
| `ONTOLOGY_LIVE_HEAVY_PAGE_MAX` | 100 | 请求带重字段（Meta insights 的 actions / action_values，`shared/ontology/standard-actions.ts` 的 `heavyFields`）时的页大小上限。平台嫌请求太重或超时时自动退回小页、拆日期、页减半（最小 25 条）；权限、凭据、无效字段直接失败，平台的错误摘要记进日志与来源报告的 `error.detail`（不给用户看） |
| `INTEGRATION_ENGINE_MAX_BYTES` | 8388608 | 本体实时查询、取样、对账、漂移检查等引擎内部调用单次响应的上限（结果不进模型上下文）；仍过大时自动拆小日期 / 减小页大小重试。给模型看的工具结果固定 256 KB |
| `ONTOLOGY_RULE_CHECKS_PER_DAY` / `ONTOLOGY_RULE_AGENT_RUNS_PER_DAY` | 200 / 20 | 「内部」套餐每个工作空间每天自动规则最多检查几次（同一查询合并后算一次，超了往后排 1 小时）/ 最多请 Agent 分析几次（另有每条规则每天 3 次）；其余套餐按套餐的 `ruleChecksPerDay` / `ruleAgentRunsPerDay` |
| `AUTOMATION_RUNS_PER_DAY` / `AUTOMATIONS_PER_WORKSPACE` | 50 / 100 | 按时间的自动化：每个工作空间每天最多运行几次（手动「立刻运行一次」也算，按自动化时区的本地日）/ 最多几个 |
| `HOME_TODAY_FULL_PER_DAY` | 100 | 首页「今天」：每个工作空间每天最多几人次全量检测（要取平台数据），用完了当天只做增量 |
| `SIGNALS_OPEN_METEO_URL` / `SIGNALS_OPEN_METEO_ARCHIVE_URL` / `SIGNALS_GEOCODING_URL` / `SIGNALS_HOLIDAYS_URL` / `SIGNALS_NEWS_URL` | 公开接口 | 外部信号（天气、节假日、新闻热点，`server/ontology/signals/providers.ts`）的接口地址，一般不改（测试指向假平台） |

### Ptengine

| 变量 | 默认 | 说明 |
|---|---|---|
| `PTENGINE_BACKEND_URL` | `https://devxbackend.ptengine.cn` | Ptengine 后端地址（导入档案时的登录、列档案、续期、代理、本体的 Ptengine 数据源，`server/integrations/ptengine`）。默认是 Ptengine 测试环境；**上线前换成正式地址**（`https://xbackend.ptengine.com`），与正式的服务间调用方式一起换（docs/LAUNCH-CHECKLIST.md）。出站走 safeFetch：地址解析到内网时要 `ALLOW_PRIVATE_INTEGRATIONS` 放行 |
| `PTENGINE_APP_URL` | 按后端推 | 档案详情「在 Ptengine 打开」的界面地址（测试 `devx.ptengine.cn`、正式 `x.ptengine.com` / `.jp`） |
| `PTENGINE_TRACKING_JS_HOST` | 按后端与区域推 | 档案追踪代码的 JS 主机：测试环境 `devjs.ptengine.com`，正式按登录账号区域 `js.ptengine.com`（EN）/ `js.ptengine.jp`（JP），与 Ptengine 自己发布落地页的规则一致 |
| `PTENGINE_LOGIN_PER_10MIN` | 10 | 在 Kumi 里登录 Ptengine：每人、每个邮箱 10 分钟内最多几次（失败也计，跨节点共享） |
| `PTENGINE_PROXY_WORKSPACE_PER_MIN` / `PTENGINE_PROXY_PROFILE_PER_MIN` | 600 / 300 | 经 Kumi 调 Ptengine（代理、本体取数、Agent 的 `ptengine_query`）每分钟上限：每个工作空间合计 / 每个档案（跨节点共享） |
| `PTENGINE_PROXY_WORKSPACE_INFLIGHT` | 20 | 每个工作空间同时在途的 Ptengine 请求数（跨节点共享，超了 429 `ptengine_busy`） |
| `PTENGINE_TRACKING_DOMAINS_API` | off | Ptengine 登记采集域名的接口开关（域名调研 §5，Ptengine 还没上线）。关着时客户域名不在档案采集范围就只引导手动添加 + 「重新检查」，任何代码路径都不调写接口；Ptengine 上线接口、测试环境验证后改成 `on`（LAUNCH-CHECKLIST §7）。打开后添加域名时的勾选、「登记 / 重试登记」、删除时「同时从档案移除」才会经档案凭证调用 |
| `PTENGINE_BLOCK_CONFIG_WRITE` | off | 写 Ptengine 区块配置（检查点 CP-4 / CP-14）。关着时页面发到绑了档案的客户域名后，`lp_block_config` 只按顶层区块算出区块清单（状态 `computed`），不测坐标、不起浏览器、不调 Ptengine；打开后在执行服务的离线沙箱里量 PC 1440 / 手机 375 坐标，以发布人的身份（编辑者以上 + 档案 edit）写 page-analysis 区块配置（地址上已有别人配的区块时不写、等人接管），挂着测试中 A/B 的页面连版本 B 的配置桶一起写。**打开条件**：CP-14 第 2 项经授权在测试环境做完、离线沙箱出口自检通过（见下方「区块坐标测量」）、Ptengine 对 PQ-6 没有相反答复（LAUNCH-CHECKLIST §7） |
| `PTENGINE_HEATMAP_LINK` | off | 页面级热图深链（CP-14 第 3 项）。关着时发布页「Ptengine 分析」给「在 Ptengine 打开」档案首页；打开后「打开热图」由服务端以档案凭证调 `setHeatMapWithToken` 生成**长期有效、目前无法作废**的分享链接（PQ-27），所以要页面编辑权限。测试环境真实生成一次并核对后打开 |
| `PTENGINE_HEATMAP_AREA` | 按界面主机推 | 热图令牌的区域前缀（一位小写字母或数字）；不填按 `PTENGINE_APP_URL` 推出的界面主机查表（devx 测试 `1`、.jp 生产 `4`、.com 生产 `5`，查不到用 `5`）。Ptengine 换区域编码时才填 |
| `PTENGINE_V5_PUBLISH_SIDS` | 空 | 与 Ptengine 5.0 发布名单（Ptengine 前端门控）同步的档案编号，逗号分隔，只能是字母数字（写错拒绝启动）。名单内且开通了新版分析的档案，A/B 测试走 5.0（站内触达另看 `PTENGINE_ONSITE_V5`）；名单外 Kumi 绝不调 5.0 发布（Ptengine 后端不校验名单）。Ptengine 每次改名单后当天同步（CP-15，负责人见 LAUNCH-CHECKLIST §7） |
| `PTENGINE_ABTEST_V4` | on | 名单外的档案 A/B 测试走 4.0（`createEngageV4` INLINE、`isABTest: true`）。只能写 on / off（写错拒绝启动）；Ptengine 答复「4.0 不可以」时改 off，名单外档案的前提检查给「这个档案还不能发布 A/B 测试」 |
| `PTENGINE_ABTEST_WRITE` | off | A/B 测试写 Ptengine 体验记录（4.0 `createEngageV4` / `updateEngageV4`、两代共用的发布 / 停止 / 过渡 / 预览、5.0 `/api/v1/experience/` 写接口）。关着时零调用（适配器先挡、代理每个写字段再挡），确认卡写明发布不了；并集编译、改动清单、读回照常。CP-14 第 4–7 项经授权在测试环境 4.0 / 5.0 各走通后打开 |
| `PTENGINE_ONSITE_V5` | off | 站内触达走 5.0（CP-18 / CP-19）。关着一律 4.0（`createEngageV4` POPUP / STICKY_BAR、`isABTest: false`）；打开后名单内、开通了新版分析的档案走 5.0。只能写 on / off（写错拒绝启动）；五条打开条件见 LAUNCH-CHECKLIST §7「`PTENGINE_ONSITE_V5` 打开条件」 |
| `PTENGINE_ONSITE_WRITE` | off | 站内触达写 Ptengine 投放记录（`createEngageV4` / `updateEngageV4` / `publishEngageV4` / `saveAndScheduleEngageV4` / `pauseEngageV4` / `deleteEngageV4`）。关着时零调用，确认卡写明还没打开，草稿 / 创意 / 规则照常可改；与 `PTENGINE_ABTEST_WRITE` 各管各的。CP-14 第 9 项做完、第 11、12 项至少 Chrome 电脑 / 手机各走一次后打开 |
| `ABTEST_DAILY_INTERVAL_MS` | 3600000 | 测试中多久按 Ptengine A/B 报告写一次本体「A/B 测试」「测试版本」「测试日成绩」（可恢复任务 `abtest_daily`，最近两天不定稿；小于 1000 用默认） |
| `ABTEST_PROMOTE_SETTLE_MS` / `ABTEST_PROMOTE_READBACK_MS` | 300000 / 15000 | 推全时回读线上 HTML 看到推全这一版后再等多久才停 Ptengine 里的测试（CP-11，答复后改）/ 回读间隔（40 次看不到就停在这一步，给「跳过等待」）。本地联调客户域名是 `*.localhost` 时回读要 `ALLOW_PRIVATE_INTEGRATIONS=true` 并在 `PRIVATE_INTEGRATION_HOSTS` 写上客户域名 |
| `ONSITE_SYNC_INTERVAL_MS` | 600000 | 投放中 / 已排期的站内触达多久与 Ptengine 同步一次状态与「在 Ptengine 里被改过」（任务 `onsite_sync`，最少 60000） |
| `ONSITE_DAILY_INTERVAL_MS` | 3600000 | 站内触达日成绩多久写一次本体（任务 `onsite_daily`，含「24 小时没有曝光」判断；小于 1000 用默认） |
| `KUMI_BLOCK_PAGES_MAX` | 50 | 本体「落地页区块」一次最多看几个区块数据已接上的落地页（按最近更新；超出时结果写明「只看了最近 N 页」；取数另受上面的共享限流） |

档案连接凭证（Ptengine JWT）用主密钥加密存在 `ptengine_profiles.secret`，多节点时各节点的 `KUMI_ENCRYPTION_KEY` 必须一致（登录票据也用它加解密）。续期是定时任务 `ptengine_renew`（worker 认领，剩余有效期过半就续），不依赖成员是否在用。

### 定时任务（多实例）

自动规则的检查、本体的每日任务（检查变化、整理改进建议、补基准题、自动规则到期提醒）、变更前后对比、自动规则的每日汇总邮件、按时间的自动化、首页「今天」、后台记忆整理、计费的每小时检查、落地页每日数据写进本体（`lp_daily`）、域名换档案 / 档案改名后重写本体里的落地页对象（`lp_onto_rewrite`）、客户域名 / 区块数据 / A/B 测试 / 站内触达的后台任务（`domain_check`、`domain_sync`、`domain_reconcile`、`lp_alias_sweep`、`lp_script_down`、`lp_block_config`、`lp_block_cleanup`、`lp_abtest_publish`、`lp_abtest_promote`、`abtest_daily`、`abtest_remote_delete`、`onsite_publish`、`onsite_sync`、`onsite_daily`、`onsite_remote_delete`、`onsite_page_follow`、`ptengine_init`，见 [MODULES.md](MODULES.md)「Ptengine 原生四块速查」）、重计算任务（`heavy`）跑在通用定时任务上（`server/engine/scheduler.ts`，表 `scheduled_jobs`，各模块用 `registerJobKind` 登记）。**每个有 worker 角色的实例（缺省 `all` 就是每个实例）都启动定时任务，不用指定「主实例」**：

- 认领是条件更新（`status = 'idle' AND nextRunAt <= now` 才改成 `running` 并写上实例 id），同一个任务同一时刻只会有一个实例在跑；
- 跑的时候写心跳；实例崩溃 / 被杀后心跳过期（`SCHEDULER_STALE_MS`），别的实例把它放回再跑；连续中断或出错 3 次推迟 1 小时并记 `lastError`；
- 排空（SIGTERM）后不再认领新的，在途的跑完再关库；5 秒内没跑完就中止并把认领放回，别的实例马上接手；
- 滚动升级时新旧实例并存：只认领自己登记过的任务种类，新加的种类由新版本实例跑。

| 变量 | 默认 | 说明 |
|---|---|---|
| `SCHEDULER_CONCURRENCY` | 4 | 每个实例同时跑几个定时任务 |
| `SCHEDULER_STALE_MS` | 180000 | 多久没心跳视为实例失联 |
| `SCHEDULER_IDLE_POLL_MS` | 30000 | 空闲时多久轮询一次到点的任务（最小 200；线上用缺省，多节点测试调短） |
| `LP_DAILY_SYNC_DELAY_MS` | 30000 | 落地页信标之后多久把这一天的数据写进本体（同一页面同一天在这段时间里只写一次；记在 `scheduled_jobs`，节点重启不丢） |

### 多节点与按角色部署

多节点的前提（`server/cluster/*`，设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §13）：

- **不需要共享卷**：文件、图片、会话附件与首页附件（表 `session_uploads`）、技能包文件（技能配置里每个文件的 sha）、模块内容、本体定义等都在对象存储（上一节）；会话正文、任务、限流计数在数据库；主密钥与实例号来自环境变量。每个节点的 `DATA_DIR` 可以是本机临时盘（sqlite 单机形态才需要它持久）。web 节点收的附件、导入的技能，worker 节点上的运行照样读得到。
- **限流跨节点共享**：表单匿名提交、落地页信标、Kumi MCP 服务端、登录（按 IP、按邮箱的失败锁定）、改密码失败锁定、API Key、公开分享链接、试点反馈、OAuth 的 token 与动态注册、应用能力调用的计数都在表 `rate_windows`（固定窗口，一条 upsert 计数），N 个节点合计受同一个上限约束。某个键在本节点被拒过一次后，到它的窗口结束前直接拒、不再打库（被刷时不拖垮数据库）。
- **缓存跨节点失效**：托管页、信标的埋点白名单与时区、广告落地页匹配、本体实时取数的进程内缓存只做加速；发布 / 下线 / 改地址 / 进回收站、改时区、写动作前后经 PostgreSQL 的 `LISTEN/NOTIFY`（频道 `kumi_invalidate`）通知所有节点立即清，另有短 TTL 兜底。每个节点为此占一条到数据库的长连接（直连 PostgreSQL；PgBouncer 事务池模式不支持 `LISTEN`，这条连接要绕过连接池），断线自动重连、重连后清一遍本节点缓存。
- **后台写入可恢复**：落地页每日数据写进本体是一条定时任务（`lp_daily`，执行过程中又来的信标会让它稍后再跑一次，不漏），节点重启、被杀都不丢。表单答卷补写进本体的进度记在 `forms.ontoSweep`，所有节点共用：一个节点扫完之后别的节点只补没写的；两个节点**同时**打开同一份表单时可能各扫一轮（写入幂等，结果不会重复）。

**多节点模式**（`KUMI_MULTI_NODE=1`，或 `KUMI_ROLES` 不是 `all`）启动时校验，缺了任何一项都**拒绝启动**并说明原因（`server/cluster/roles.ts`）：

| 必须 | 原因 |
|---|---|
| `DATABASE_URL=postgres://…` | sqlite 只能单机 |
| `BLOB_STORE=s3` + `BLOB_S3_*` | `fs` 写在本机 `DATA_DIR`，别的节点读不到 |
| `KUMI_ENCRYPTION_KEY` | 缺省的密钥文件在本机 `DATA_DIR`，各节点会各生成一把，存下的凭据互相解不开 |
| `INSTANCE_ID`（每个节点唯一、重启不变） | 缺省值存在本机 `DATA_DIR` |

**按角色部署**：同一个镜像，`KUMI_ROLES`（逗号分隔，缺省 `all`）决定节点做什么，节点只挂自己角色的路由、监听与后台循环。不拆成独立服务：各角色之间不互相调用，只靠同一个数据库与对象存储协作。

| 角色 | 处理的路径 | 跑的后台循环 |
|---|---|---|
| `web` | 界面与登录用户的接口：`/api/*`（`/api/public/forms/*`、`/api/public/landing-pages/*` 除外；公开分享链接 `/api/public/links/*` 属于 web）、`/mcp`、`/oauth/*`、`/.well-known/*`、事件流（SSE）、前端页面 | 无（只有实例心跳与缓存失效监听）。Agent 运行一律排进队列（`runs.status = queued`），经失效通道叫醒 worker 马上开始；事件流照常从数据库跟随，确认、插话、停止跨节点照常。最近一分钟没有任何 worker 心跳时，入队记一条日志、`/api/readyz` 返回里带 `noWorker: true`（只是提示，不改就绪状态） |
| `worker` | 不对外（只有 `/api/livez`、`/api/readyz`、`/api/metrics`） | Agent 运行（运行队列、启动接管、失联运行回收）、定时任务、评估、保留期清理、搭建模式空闲退出、老会话迁移、重计算任务 |
| `public` | 匿名公开端：`/f/*`（表单填写页）、`/s/*`（Kumi 托管的落地页）、`/api/public/forms/*`（匿名提交）、`/api/public/landing-pages/*`（信标） | 无 |

- 缺省 `all` = 三种都做，和不分角色时完全一样。节点收到不属于自己角色的路径回 404（`code: not_on_this_node`），说明负载均衡分流配错了。
- **重计算任务**（`server/cluster/heavy.ts`）：落地页编译（保存检查、存版本、发布）与服务端图片转 WebP 在 worker 上做。有 worker 角色的节点就地算（没有额外开销）；没有的节点把任务写进 `scheduled_jobs`（种类 `heavy`）并通知 worker，等结果回来（`HEAVY_WAIT_MS`，缺省 120000；一个 worker 都没有时到点报错）。入参与结果超过 64 KB 的走对象存储。worker 上重计算有单独的名额（`HEAVY_CONCURRENCY`，缺省 2，不占 `SCHEDULER_CONCURRENCY`、先于其他定时任务认领），心跳更勤，`HEAVY_STALE_MS`（缺省 30000，要短于 `HEAVY_WAIT_MS`）没心跳就换一个 worker 重跑。
- **区块坐标测量不在 Kumi 节点上跑**：写 Ptengine 区块配置前要用浏览器量落地页各区块的坐标，页面里有客户与第三方脚本，所以浏览器只在执行服务的**离线沙箱**里跑（见下方「区块坐标测量」），Kumi 的镜像与 worker 节点里没有浏览器。
- 健康检查三种角色都有；`readyz` 照常检查前端产物在不在（镜像里都有）。

负载均衡按路径分流到不同节点组即可分开扩容（公开流量以后也可以整体放到边缘）。示例（nginx）：

```nginx
upstream kumi_web    { server web-1:3008; server web-2:3008; }
upstream kumi_public { server public-1:3008; server public-2:3008; }

server {
  # 匿名公开端：表单填写页、托管落地页、匿名提交与信标
  location ~ ^/(f|s)/            { proxy_pass http://kumi_public; }
  location ~ ^/api/public/(forms|landing-pages)/ { proxy_pass http://kumi_public; }
  # 其余（界面、接口、MCP、OAuth、事件流）
  location /                     { proxy_pass http://kumi_web; proxy_buffering off; proxy_read_timeout 1h; }
}
# worker 节点不接流量（只给探针用）：KUMI_ROLES=worker
```

什么时候拆：某类负载开始影响其他负载时（公开流量被刷、Agent 运行拖慢接口），只改部署配置（`KUMI_ROLES` 与分流规则），不改代码。小规模可以先 `web,public` + `worker` 两组。

### 区块坐标测量（离线沙箱）

开关 `PTENGINE_BLOCK_CONFIG_WRITE` 打开后，落地页发到绑了档案的客户域名时，后台任务要先量各顶层区块在 PC 1440 / 手机 375 下的纵坐标（Ptengine 区块分析按 yStart / yEnd 算曝光与流失）。页面会执行客户与第三方的脚本（库组件、表单嵌入、选项卡 / 折叠初始化），不能在持有全部租户密钥的 Kumi 进程旁边跑。**隔离边界**：

| | |
|---|---|
| 在哪跑 | 执行服务的离线沙箱：桥接 Worker 的 `MeasureSandbox` 容器类（`sandbox/cloudflare-executor`，单独的镜像 `Dockerfile.measure`、单独的实例规格 `basic`，每个实例一台虚机）。Kumi 的 worker 只把「资源包」写进沙箱、读回坐标、用完销毁（`server/landing-pages/block-measure.ts`），从不在自己的进程 / 身份 / 容器里执行页面脚本 |
| 网络 | 网络层没有出口：容器以 `enableInternet: false` 启动。浏览器层再关一遍：所有请求经拦截只回资源包里的、WebSocket 关闭、域名解析全部 NOTFOUND、死代理、WebRTC 禁非代理 UDP、关预取 / 预连接 / 后台联网（`measure/runner.mjs`） |
| 凭据与数据 | 容器启动时不注入任何环境变量，没有数据卷；资源包里只有成品（index.html、img、fonts、网站图标）与 Kumi 表单的公开资源（embed.js、填写页、表单图片），代码标签与追踪代码不进测量 |
| 内存 | 实例规格 `basic`（1 GiB）是硬上限；Chromium 只开一个渲染进程（`--renderer-process-limit=1`），V8 堆 `MEASURE_RENDERER_HEAP_MB`（缺省 512），测量脚本 Node 堆 `MEASURE_NODE_HEAP_MB`（缺省 256） |
| 时间 | 一次测量的总预算 `MEASURE_TIMEOUT_MS`（缺省 45000），沙箱里每一步只用剩余预算，到点关浏览器；执行命令再加 15 秒兜底 |
| 名额 | 全集群同时最多 `MEASURE_CONCURRENCY`（缺省 2，独立租约，到期自动失效）个测量，拿不到立即推迟重排、不占调度名额；连续 3 次超时 / 崩溃落 `failed`（`measure_timeout` / `measure_crash`）并审计 |
| Chromium 沙箱 | 关着，由容器级隔离（每个实例一台虚机、无出网、无凭据）代替 |

**出口自检**（`server/landing-pages/measure-probe.ts`）：在离线沙箱里直接（不经浏览器）试四条出口——`fetch https://example.com`、`fetch http://1.1.1.1`、UDP 53 发 DNS 查询到 1.1.1.1 并等回包、`fetch http://169.254.169.254`（云实例元数据）——全部失败才算通过。结果存库（`system_meta` 的 `measure_probe`），平台管理「域名健康」页显示并可「立即自检」（`GET` / `POST /api/admin/measure-probe`）。测量前最近一次自检没通过或超过 24 小时（`MEASURE_PROBE_MAX_AGE_MS`）就先补测一次（全集群只一个节点在测），仍不通过就拒绝测量，区块配置记 `measure_unavailable`，原因在健康页。名额用独立租约（`publish_locks` 的 `lp-measure:<i>`：占用插行、释放删行、到期自动失效），先拿名额再准备资源包。

部署：桥接 Worker 要部署成带 `MeasureSandbox` 的版本（`wrangler.jsonc` 里第二个容器类与 `v2` 迁移，`npx wrangler deploy` 会构建 `Dockerfile.measure`）。旧版桥接不认离线参数，Kumi 发现回应里没有 `offline: true` 就拒绝使用（区块配置记 `measure_unavailable`），不会退回能上网的普通沙箱。`KUMI_MEASURE_RUNNER` 可改测量脚本在沙箱里的路径（缺省 `/opt/kumi-measure/runner.mjs`）。

**镜像与系统库**：`Dockerfile.measure` 基于 `node:22-bookworm-slim`，不用 playwright 的 `--with-deps`，只装 `ldd` 核对出来缺的 20 个共享库对应的 17 个包（`libx11-6 libxcomposite1 libxdamage1 libxext6 libxfixes3 libxrandr2 libxcb1 libxkbcommon0 libasound2 libatk1.0-0 libatspi2.0-0 libdbus-1-3 libexpat1 libgbm1 libglib2.0-0 libnspr4 libnss3`），外加 `fontconfig`、`fonts-liberation`、`fonts-noto-cjk`、`fonts-noto-color-emoji`（没有字体时文字高度会量错）；构建时先断言浏览器二进制在、再用 `ldd` 核一遍，缺库就构建失败。实测浏览器 316MB、CJK 字体 89MB、其余库约 28MB（未压缩）。

**Chromium 升级节奏**：`measure/package.json` 的 `playwright-core` 与 Kumi 根 `package.json` 的开发依赖保持同一版本；每月跟一次 Playwright 的稳定版（Chromium 安全修复随之更新），有 Chromium 高危漏洞公告时当周升级。升级时重新构建 `Dockerfile.measure`（构建里的 `ldd` 核对会报出新缺的库，补进清单），在测试环境跑一次 `tests/landing-pages-blocks.test.ts` 的真实 Chromium 用例，再部署桥接 Worker。

**本机开发 / 测试**：本地执行器的离线会话用同一个镜像，命令在 `docker run --network none`（只读挂载会话目录、只有 `/tmp` 可写、内存 1 GiB 不给交换、最多 512 个进程、去掉全部能力、禁止提权、非 root）里跑（`sandbox/local-executor/server.mjs offlineDockerArgs`）。先构建镜像：`npm run build:measure-image`（镜像名 `LOCAL_MEASURE_IMAGE`，缺省 `kumi-measure:local`）；没有镜像或 Docker 时测量记 `measure_unavailable` 并提示构建，真实 Chromium 的测试跳过。macOS 的 sandbox-runtime 不能承载 Chromium（它要注册 Mach 服务），所以离线会话用容器而不是 sandbox-runtime。

### 其他调优项

一般不用改。

| 变量 | 默认 | 说明 |
|---|---|---|
| `HEARTBEAT_MS` / `INSTANCE_STALE_MS` | 15000 / 60000 | 在途运行心跳与会话租约续租的间隔 / 多久没心跳视为实例失联 |
| `APPROVAL_POLL_MS` / `COMMAND_POLL_MS` / `COMMAND_WAIT_MS` | 1000 / 500 / 2000 | 跨实例的审批、插话 / 停止命令的轮询与等待 |
| `SSE_HEARTBEAT_MS` | 15000 | 事件流心跳 |
| `SESSION_LEASE_MS` | 60000 | 会话所有权租约时长（实际取它与 `INSTANCE_STALE_MS` 的较大者），随 `HEARTBEAT_MS` 续租。实例失联后，它的会话最长这么久后由别的实例接管 |
| `SESSION_IDLE_MS` | 600000 | 会话空闲多久关掉它在本实例上的运行实例、释放租约（最小 60000）。多实例（设了 `INSTANCE_ID`）下运行一结束就释放，只有还有后台子 Agent 在跑（或还有排队输入）的会话按这个时长等；单实例下答完的会话留在内存里这么久，再问不用重新打开 |
| `SESSION_MAX_OPEN` | 200 | 每个实例同时开着的会话数上限，超出时按最近使用关掉空闲的 |
| `SESSION_PROGRESS_MS` | 250 | 流式文字、工具输出等部分输出合并提交进会话存储的间隔（最小 50）；流式文字的第一段立即提交 |
| `SESSION_REPLAY_CACHE_COMMITS` | 50000 | 每个实例在内存里留着的已回放会话状态的预算（按最近使用淘汰；本实例正开着的会话不计）。单位约 4 KB 提交内容（按提交日志 `writes` 的字节数近似计），缺省 ≈ 200 MB。留着的会话再打开只追平新提交。`0` = 只留开着的会话 |
| `SESSION_REPLAY_VALIDATE` | 不设 | 设为 `1` 时回放会话提交逐条校验（慢，排查会话数据损坏时用） |
| `LEGACY_MIGRATION_DELAY_MS` | 1000 | 服务就绪后等多久开始在后台迁移老格式的会话正文（逐个进行、不阻塞请求；还没轮到的会话被访问时按需先迁） |
| `SANDBOX_PREP_WAIT_MS` / `SANDBOX_RESPONSE_MAX_BYTES` / `SANDBOX_WATCH_POLL_MS` | 1500 / 4194304 / 500 | 运行开始时等沙箱的时间 / 执行服务单次响应体上限 / 监视沙箱文件变化的轮询间隔 |
| `EVAL_CONCURRENCY` / `EVAL_STALE_MS` / `EVAL_RETRY_BACKOFF_MS` | 3 / 180000 / 30000 | 评估：每个实例同时执行的条目数 / 卡住多久重新排队（本实例重启后自己遗留的条目启动时立即重新排队）/ 运行并发满或排空时延后多久 |
| `EVAL_JUDGE_TIMEOUT_MS` / `EVAL_JUDGE_RETRY_BACKOFF_MS` | 180000 / 2000 | 评判模型单次调用的总时限（到时该指标记「评判超时（N 秒）」）/ 连接中断、5xx、429 时重试 2 次的退避基数 |
| `DB_LOCK_WARN_MS` | 5000 | sqlite 等进程内数据库锁超过多久打印告警 |
| `KUMI_STREAM_IDLE_MS` | 180000 | 模型流式回应连续这么久没有任何事件就中止这次请求、按可重试错误处理（重试一次仍不回应则运行失败、释放会话）；`0` = 关掉 |

### 开发与排障（生产不要设）

| 变量 | 说明 |
|---|---|
| `KUMI_SKIP_DOTENV=1` | 服务与迁移都不读工作目录下的 `.env`。走查脚本（`scripts/*-walkthrough.mjs`）都这样启动，并且只传白名单里的系统变量（`scripts/walkthrough-env.mjs`），开发者的真实凭据不会进走查服务 |
| `KUMI_FAST_ANSWER=off` | 关掉单指标问数的快速通道（ARCHITECTURE「单指标问数的快速通道」） |
| `KUMI_TODAY_ANSWER=off` | 关掉对话里复用首页「今天」的代答 |
| `KUMI_CONNECT_FIRST=off` / `KUMI_ANSWER_FIRST=off` | 关掉「先接后答」（问到没接的平台时服务端直接发起接入）/「先答后建」（接好平台后按默认口径自动生成公共本体） |
| `KUMI_PREFETCH=off`、`KUMI_PREFETCH_MAX_PER_RUN` / `_WS_CONCURRENCY` / `_WS_PER_MIN` / `_COOLDOWN_MS` / `_TASK_MAX_MS` | 关掉或调「边想边取」（推测取数、预取下一步），默认 3 / 2 / 20 / 60000 / 90000；平台调用按来源计数（`kumi_live_calls_total{origin}`） |
| `KUMI_CONTEXT_ATTACH_MS` | 算指标时顺带查背景（主推商品库存等）的时限，默认 4000 |
| `KUMI_ONTOLOGY_LABELS=off` | 本体发布后不在后台生成多语言叫法 |
| `KUMI_MEMORY_CONSOLIDATION=off` | 不做后台记忆整理（只给发布门槛的数据副本用，`scripts/gate/real-env.mjs`）；个人记忆的注入与「记住…」不受影响 |
| `KUMI_PUBLIC_TUNNEL=cloudflared` / `KUMI_TUNNEL_BIN` / `APP_TOOL_URL_TEMPLATE` | 用真实 Cloudflare 账号调试本机 Kumi，见 [APPS.md](APPS.md)「本地开发」 |
| `LOCAL_SANDBOX_ALLOWED_DOMAINS` / `LOCAL_SANDBOX_DENY_READ` / `LOCAL_EXECUTOR_UNSAFE` / `LOCAL_CLOUD_*_PORT` | 本地执行器与本地云，见 [SANDBOX.md](SANDBOX.md)「本机开发」 |
| `npm run dev:local-cloud`（`scripts/dev-local-cloud.mjs`）自动注入的 `KUMI_LOCAL_CLOUD`、`CF_API_BASE`、`CF_SANDBOX_*`、`CF_ACCOUNT_ID` / `CF_API_TOKEN` / `CF_PUBLISH_*` / `CF_DISPATCH_SECRET`、`CF_SAAS_ZONE_ID` / `CF_SAAS_CNAME_TARGET` / `CF_EDGE_KV_NAMESPACE_ID`、`KUMI_FAKE_DNS_FILE` | 本地云：sandbox-runtime 隔离的执行服务 + 模拟的 Cloudflare API（应用发布、自定义主机名、边缘 KV、分发 Worker 设置）+ workerd 本地边缘，客户域名用 `*.localhost`；`-- --no-dev` 只打印这几行。不要手写进生产 `.env`（生产设置 `KUMI_LOCAL_CLOUD` / `CF_API_BASE` / `KUMI_FAKE_DNS_FILE` 或指向本机都拒绝启动），见 [APPS.md](APPS.md)「本地开发」 |
| `KUMI_FAKE_DNS_FILE` | 域名检测读这个 JSON 当 DNS（主机 → `{ txt, cname, a, aaaa, servfail }`，改完立即生效）；本地云注入 `DATA_DIR/local-cloud/dns.json`，测试也用它。生产设置拒绝启动 |
| `LOCAL_CLOUD_HOSTNAME_MODE` | 本地云模拟的自定义主机名结果：缺省 `auto`（建后 5 秒生效，主机名第一段前缀 `fail-` / `taken-` / `caa-` 走失败分支），或固定 `pending` / `failed` / `taken` / `caa` / `active` |
| `PTENGINE_INIT_TOOL_WAIT_MS` | Agent 工具 `ptengine_init` 重试后最多等多久看结果，缺省 8000；只给测试调短（`tests/ptengine-init-tool.test.ts` 设 0） |
| `SCHEDULER_IDLE_POLL_MS` | 见上文「定时任务」；多节点测试调短（`tests/onsite-report-cluster.test.ts` 设 300），线上用缺省 |
| `KUMI_CHROMIUM_PATH` | 不是 Kumi 读的：离线测量脚本 `sandbox/cloudflare-executor/measure/runner.mjs` 在镜像外手动调试时指定 Chromium 路径；镜像里不设 |
| `KUMI_TELEMETRY_STDOUT=1` / `KUMI_RUN_TIMING=1` / `KUMI_DEBUG_TITLE` / `DB_LOGGING=true` | 运行追踪打到标准输出 / 运行启动耗时打一行日志 / 会话标题调试日志 / 打印 SQL（带参数） |
| `STRIPE_TEST_SECRET_KEY` | 只给 `tests/billing-stripe-live.test.ts` 用；不设时这个测试跳过 |
| `GOOGLE_FONTS_API_KEY` | 只给 `npm run gen:google-fonts`（`scripts/gen-google-fonts-catalog.mjs`）用：重新生成编辑器「添加字体 → Google 字体」的目录快照 `shared/fonts/googleFontsCatalog.json`（构建期生成、提交进仓库，运行时不读这个变量、不访问 Google 字体接口） |

## 4. 探针与负载均衡

| 路径 | 用途 | 说明 |
|---|---|---|
| `GET /api/livez` | 存活探针 | 进程与事件循环在响应就 200；**不查数据库**（数据库抖动不该让所有实例被重启） |
| `GET /api/readyz` | 就绪 / 启动探针 | 初始化完成、没在排空、数据库 1.5 秒内能 `SELECT 1`、（生产）前端产物在 → 200；否则 503 + `status`（`starting` / `draining` / `db_down` / `client_missing`） |

两个路径不鉴权、不过 CSRF、不碰业务数据（`server/health.ts`）。

- 进程先开端口，再迁移 / 收尾：就绪前除健康检查外一律 503。启动探针给足时间（示例里 10 分钟）。
- 负载均衡的空闲超时要小于 `KEEP_ALIVE_TIMEOUT_MS`；运行事件流（SSE）每 15 秒有心跳，**不需要会话粘滞**——任何实例都能从数据库续传。
- 多实例下一次运行结束、会话空闲就释放所有权租约；只有还在跑后台子 Agent 的会话会占着租约，别的实例收到它的新消息时先重试约 2.5 秒，仍拿不到才回「这个会话正由另一个服务实例处理，请稍后重试」。按会话 id 粘滞能省掉每次运行开始时的会话回放，但不是必须。
- 反向代理不要缓冲 `text/event-stream`（响应已带 `X-Accel-Buffering: no`）。
- 压缩：服务端自己按 `Accept-Encoding` 对 ≥ 1KB 的 JSON 与静态资源做 br / gzip（带 `Vary: Accept-Encoding`），SSE 不压缩。代理或 CDN 不需要再压；CDN 缓存静态资源时要按 `Vary: Accept-Encoding` 区分。
- 前端按路由拆成多个分块（`/assets/*.js`，带内容哈希、长缓存）。滚动发布期间旧页面取已被新版本删掉的分块会得到 404，前端自动整页刷新一次拿到新版本（`src/app/RouteView.tsx`）；前面有 CDN 时，旧版本的分块保留到旧页面基本关掉（一两天）再清。

## 5. 发布（零停机）

Kubernetes 示例见 [`deploy/k8s/kumi.yaml`](../deploy/k8s/kumi.yaml)（StatefulSet + 迁移 Job + PDB）。

1. **检查迁移**：数据库迁移只能「加」（新表、新列、新索引），旧版本代码在新 schema 上要能继续工作。删除 / 改名放到下一次发布（expand / contract）。
2. **备份**：对数据库打快照（PITR 标记）；`DATA_DIR` 卷在数据库快照之后打快照。
3. **迁移**：运行一次性任务 `node dist/migrate.js`（Job；本地是 `npm run migrate`）。它持有跨实例锁（pg 咨询锁），可以重复执行；pg 上建索引用 `CONCURRENTLY`，不锁写。实例设 `MIGRATE_ON_START=false`，发现有未执行的迁移会拒绝启动并重试，直到迁移完成。
4. **滚动更新**：一次替换一个实例。每个旧实例收到 `SIGTERM` 后（`server/lifecycle.ts`）：
   1. `/api/readyz` 立即 503，负载均衡摘掉它；新运行回 503 + `Retry-After`（前端 / 负载均衡换实例重试）；
   2. 等 `PRESTOP_DELAY_MS` 后停止接收新连接；已有连接上的请求照常处理，响应带 `Connection: close`；
   3. **在途运行自然跑完**（最多 `DRAIN_TIMEOUT_MS`）：心跳与租约照常续，别的实例不会接管它们；审批可以在任何实例上做出。只在等人确认 / 回答的运行不等：剩下的全在等人时立即进入下一步；
   4. **还没跑完的挂起交接，不中止**（最多 `SHUTDOWN_GRACE_MS`）：关掉会话、释放会话所有权租约，运行与等确认的卡片原样留着；同一个 `INSTANCE_ID` 的新进程起来后接着跑（StatefulSet 滚动就是这样）；新进程迟迟没起来时，别的实例在心跳超过 `INSTANCE_STALE_MS` 后接管。用户不用点「继续」。进程内排在「下一轮」的消息不在会话存储里，这一步会丢（见 [known-limitations.md](known-limitations.md)）；
   5. 通知打开着的事件流去别的实例续传，把沙箱分钟记到当下（沙箱在执行服务那边按会话保留到空闲回收，下一次运行在任意实例上按同一个 key 打开），刷完事件、关库、退出。
   - `terminationGracePeriodSeconds` 必须 ≥ `PRESTOP_DELAY_MS + DRAIN_TIMEOUT_MS + SHUTDOWN_GRACE_MS + 30s`；整个停机有硬截止，不会无限挂住。
   - StatefulSet 一次换一个实例，被换的实例排空期间不在服务内：建议至少 3 个副本。
   - 同一个 `INSTANCE_ID` 绝不能同时有两个进程（蓝绿发布、手动并行起新旧两套、同机多进程、共享 `DATA_DIR` 卷却不设 `INSTANCE_ID` 都要注意）。误配时新进程不会抢走在途运行：本 id 名下心跳还新鲜的运行，若上一代是优雅停机（会话租约已释放）或心跳早已停，立即接着跑；否则在后台观察一个心跳周期（`HEARTBEAT_MS` 加一半余量，缺省约 22 秒），心跳仍在前进就不接管并告警，没动才接管——所以 kill -9 后重启，在途运行最多晚这么久接上，服务就绪不受影响。同 id 在新进程启动后才续上的会话租约也拿不到。
   - 迁移 Job 的模板不可修改：每次发布用新的 Job 名（例如带版本号），或先删除上一次的 Job。
5. **验证**：`kumi_ready`、`kumi_http_requests_total{status="5xx"}`、`kumi_runs_finished_total{status="interrupted"}`（应接近 0）、`kumi_runs_reclaimed_total`（应为 0）。挂起交接的运行由新实例接着跑，计入 `kumi_runs_taken_over_total` 或启动日志「启动接管：N 个运行已接着进行」。
6. **回滚**：重新部署上一个镜像（expand-only 的迁移保证旧代码能跑在新 schema 上）。

已打开的页面不需要刷新也能继续用：前端对 API 有超时与重试，事件流断开会自动退避重连并从游标续传；检测到新版本时提示刷新。

## 6. 运行中的保护

- **实例失联**：每个实例每 `HEARTBEAT_MS` 给自己在跑的运行续心跳、给持有的会话续租约；超过 `INSTANCE_STALE_MS` 没续的运行，由活着的实例在会话租约过期后接管所有权、接着跑（`kumi_runs_taken_over_total`）；接不上的（发起人已不是成员、Key 吊销、会话已删）才落 interrupted、释放会话锁（`kumi_runs_reclaimed_total`）。自己心跳最近失败过的实例不回收别人（防止数据库恢复的瞬间误杀）。接管时租约 `epoch` 加一，原实例之后的任何提交都会被拒，它在下一次续租时发现所有权已丢并关掉那个会话（`kumi_session_leases_lost_total`）。
- **重启不打断**：进程被杀（含 `kill -9`）后，下次启动对上次在途的运行拿所有权、接着跑：模型请求重发；等确认的卡片跨重启有效，停着时有人点了允许，起来后直接放行、工具只执行一次；执行到一半的非幂等工具不重跑，模型拿到「结果未知」，同参数重调先问人；子 Agent 父子都续完。启动日志写「启动接管：N 个运行已接着进行 / N 个运行接不上，已标为中断」。
- **卡死的运行**：超过 Agent 的时间上限先给一轮不带工具的收尾（`RUN_WRAPUP_TIMEOUT_MS`），收尾也没结束再发中止；工具不理会中止的，再过 `RUN_WATCHDOG_GRACE_MS` 强制收尾、释放会话与并发槽位。
- **未捕获异常**：未处理的 Promise 拒绝只记日志（带栈）不退出；未捕获的同步异常走优雅停机后以退出码 1 退出，由编排系统重启。

## 7. 密钥与备份

- 主密钥：生产用 `KUMI_ENCRYPTION_KEY`。它加密模型连接、工具、MCP、系统集成（工作空间凭据与每个人的凭据）、技能环境变量的值。库里记着主密钥指纹，启动时核对；对不上（卷没挂、换了卷、只恢复了数据库）直接拒绝启动并说明原因。**不要**删掉 `system_meta` 里的指纹来绕过——那只会让密钥再也解不开。换主密钥（轮换）后，客户域名的所有权验证 TXT 记录值（`kumi-verify=…`，由主密钥派生、不入库）会跟着变：还在等待验证的域名要按接入指引里的新值改一次 TXT；已经验证通过的不受影响（认领已在库里）。
- 备份：数据库用 PITR；`DATA_DIR`（没用环境变量时的 `.encryption-key`；`BLOB_STORE=fs` 时还有资产、附件、技能包文件的内容）与对象存储的桶（`BLOB_STORE=s3`，建议开版本控制）在数据库快照之后打快照。内容按 sha 寻址、不会被覆盖，所以这个顺序是安全的。
- 恢复演练：在独立环境用同一个 `KUMI_ENCRYPTION_KEY` 恢复数据库与卷，`/api/readyz` 为 200 且能读出模型连接的密钥即为成功。

## 8. 安全要点

- 会话 Cookie：生产为 `__Host-kumi_session`（Secure、HttpOnly、SameSite=Strict），同站子域无法写入或覆盖。
- 页面带 `frame-ancestors 'self'` 与 `X-Frame-Options`（防点击劫持）、HSTS；资产预览在 AssetFrame 的沙箱与内层 CSP 里运行。
- 成员只能用一次性邀请链接加入（7 天有效，可重新生成，旧链接随即失效）；邀请时选角色（编辑者 / 成员 / 查看者），所有者身份只能转让。首次初始化需要 `SETUP_TOKEN`。
- 登录按真实客户端 IP 与邮箱双重限流（需要正确设置 `TRUST_PROXY`）。
- 公开分享链接默认关闭，由工作空间所有者在「工作空间设置 → 分享」开启；访问按真实客户端 IP 限流，文件一律以附件下载。分享链接与邀请的令牌在访问日志里打码。
- API Key：只有所有者能创建，角色可选编辑者 / 成员 / 查看者（默认编辑者），并按创建者当前的角色封顶。限定了 Agent 的 Key 只能访问这些 Agent；不限定的编辑者 Key 等同编辑者——可以确认工具调用、改自动执行名单（这是 [API.md](API.md) 承诺给外部系统的集成能力），请按最小权限发放。
- 模型连接、系统集成「复制到其他工作空间」：源和目标都要是调用者为所有者的工作空间，API Key 不能用；平台托管的 Kumi 模型不能复制；带走凭据前要明确确认，源空间的其他所有者会收到通知；OAuth 令牌不复制（目标要自己授权），个人凭据只复制调用者本人的；凭据只在服务端解密、重新加密后写入目标，不出现在响应、日志、审计详情和错误里；地址按新建同一套校验。两边各记审计（`provider.copy_out` / `provider.copy_in`、`integration.copy_out` / `integration.copy_in`，目标另有 `resource.create`）。
- 应用发布用路径形式（所有应用在同一个域名下）时，应用之间不是隔离的源；生产用子域名形式（`CF_PUBLISH_URL_TEMPLATE=https://{name}.apps.<域名>/`，域名与 Kumi 不同站），见 [APPS.md](APPS.md)「已知限制」。

## 9. 指标

`GET /api/metrics`（需要 `METRICS_TOKEN`，`server/metrics.ts`）：

| 指标 | 说明 |
|---|---|
| `kumi_ready` / `kumi_draining` | 实例状态 |
| `kumi_runs_in_flight` / `kumi_runs_max` | 在途运行与上限（接近上限就该扩容） |
| `kumi_runs_finished_total{status}` | 运行结束计数（关注 `failed`、`interrupted`） |
| `kumi_runs_rejected_total{reason}` | 因实例 / 工作空间上限被拒（429） |
| `kumi_runs_queued_total` | 因名额满排进队列的运行；排队数到上限的拒绝看 HTTP 429 |
| `kumi_runs_taken_over_total` / `kumi_runs_reclaimed_total` / `kumi_heartbeat_failures_total` | 失联实例的运行被接着跑 / 接不上而中断；数据库可用性 |
| `kumi_session_leases_lost_total` | 本实例续租时发现会话已被别的实例接管 |
| `kumi_instance_id_conflicts_total` | 同一个 `INSTANCE_ID` 另有活进程（应为 0） |
| `kumi_billing_meter_duplicates_total{managed}` | 计量去重命中：同一个模型请求已经记过（崩溃恢复后重发、多实例同时写），这次不再扣。崩溃后真实重发的上游请求也计在这里——上游收了两次，用户只扣一次；持续走高说明重启 / 接管频繁 |
| `kumi_live_calls_total{origin}` | 本体实时取数的平台调用次数，按来源（正常取数、推测、预取）分 |
| `kumi_run_guard_total{action}` / `kumi_quality_total{check,action}` / `kumi_decide_total{kind,status,mode}` / `kumi_auto_effort_total{level,route}` | 运行保护的提醒与收尾、回答质量把关、意图判断、自动思考等级的计数 |
| `kumi_onboarding_*_total{track}` | 对话式上手的开始、首问、首答、完成 |
| `kumi_http_requests_total{method,status}` / `kumi_http_request_duration_seconds` | 请求量、错误率、耗时 |
| `kumi_sse_streams_open` | 打开着的事件流 |
| `process_resident_memory_bytes` / `nodejs_heap_used_bytes` / `nodejs_eventloop_lag_p99_1m_seconds` / `process_uptime_seconds` | 内存、堆、最近 1 分钟的事件循环延迟 P99（10 秒一段，取各段 P99 的最大值）、运行时长 |

## 10. 本地 https（开发用）

落地页编辑器的包只收 https 的字体地址：本地从 `http://127.0.0.1:3008` 打开时，编辑器里加不了上传的字体（面板会提示）。要在本地试上传字体，给同一个服务多开一个 https 监听（`server/index.ts`，同一个处理函数；生产由反向代理终结 TLS，不用它）：

```bash
brew install mkcert && mkcert -install          # 本机信任的根证书（Linux 见 mkcert 文档）
mkdir -p .certs && mkcert -cert-file .certs/dev.pem -key-file .certs/dev-key.pem localhost 127.0.0.1
KUMI_DEV_HTTPS_PORT=3443 KUMI_DEV_TLS_CERT=.certs/dev.pem KUMI_DEV_TLS_KEY=.certs/dev-key.pem npm run dev
# 打开 https://localhost:3443
```

没配 `KUMI_PUBLIC_URL` 时，字体地址按当前请求的来源生成（从 https 入口进来就是 https）；编辑器拿到的草稿、Agent 读到的主题里，字体地址的主机部分一律换成当前访问地址（库里不改），所以在 http / https 两个入口之间切换、或者换了 `KUMI_PUBLIC_URL`，画布都按当前地址加载字体。
