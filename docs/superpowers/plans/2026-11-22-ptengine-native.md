# Ptengine 原生（第 1–3 期）实施计划

> **给执行的代理**：必须配合 superpowers:subagent-driven-development（推荐）或 superpowers:executing-plans 逐个 Task 执行。步骤用复选框（`- [ ]`）跟踪。

**目标**：让 Kumi 成为 Ptengine 背后的 AI 能力。第 1 期：域名管理，导入档案后一键初始化。第 2 期：区块数据进编辑器、发布页、本体和企划，AI 读数据给出可撤回的改动。第 3 期：Kumi 落地页的 A/B 接 Ptengine 5.0，版本 B 是同一页的修订，推全时写回页面源码，结论进本体。第 4 期（自定义应用迁移）暂缓，本计划不含。

**架构**：
- 域名是资产类型 `domain`，明细表 `domains`，认领表 `domain_claims`。
- 链路：客户 CNAME → Kumi 的 SaaS 区 → 现有分发 Worker（`sandbox/cloudflare-dispatch/worker.js`）→ KV 里的「主机 → 路径表」→ 已发布的 `lp-<slug>` 脚本（`server/engine/cloudflare-publish.ts publishStaticSite`）。
- 检测、证书、同步、对账一律走已有 `scheduled_jobs`（`server/engine/scheduler.ts`）。
- 区块数据经已有的 Ptengine 代理与档案凭证实时取数，不落库，跨节点缓存。
- 实验是资产类型 `ptengine_experience`。版本 B 是同一落地页资产下的修订分支，草稿放对象存储。5.0 接口集中在一个适配器里。
- 所有写 Ptengine 的调用都是「服务端内部写」，不给前端和 Agent 经代理直接写。

**技术栈**：与主仓库相同（Node 22 / node:http / typeorm sqlite+pg / typebox / React 19 + Vite + Tailwind token / `@ptengine/lp-editor{,-core}` + jsdom / esbuild / workerd 本地边缘）。新增依赖只有 `tldts`（公共后缀，钉精确版本）。第 3 期视 Task 21 的结论决定是否引入 `@ptengine/inline-core`。

**依据**：
- 设计：`docs/superpowers/specs/2026-11-22-ptengine-native-design.md`（下称「设计」，含用户确认的 Q1–Q5）。
- 实现细节以三份调研为准：`2026-11-22-domains.md`（下称「域名调研」）、`2026-11-21-ptengine-heatmap-experience-insight.md`（下称「热图调研」）、`2026-11-21-ptengine-experience.md`（下称「实验调研」）。
- 静态稿：`~/Downloads/kumi-mockups/ptengine-native/`（index.html，p1-* / p2-* / p3-*，`shots/` 下有 1440 / 1024 两宽）。实现要比静态稿完善：全状态、两宽、键盘。

---

## 全局约束

- **工作树**：`~/Downloads/kumi-native`，分支 `feat/ptengine-native`（基于 main `91d478b5`）。
- **提交**：`git commit -m "…" -- <精确文件路径…>`。新文件先 `git add <路径>`，写在同一条命令链里；pathspec 只写文件，不写目录；不 `git add -A`、不 stash、不 reset、不 push。提交结尾带 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。
- **不新增平行机制**：
  - 域名、实验都是资产；后台工作是 `scheduled_jobs`；跨节点状态用 `server/cluster/*`；通知用 `server/assets/notifications.ts notify`；
  - Agent 确认走 `tc.approvalPolicy` / `tc.forced`（参照 `server/modules/tools.ts` 的 `module_publish`：Solo、免确认名单都不放行）；
  - 页面改动走 `ModuleAdapter` + `module_revisions`；背景记录走 `server/ontology/context/*`；提醒走本体规则（`server/ontology/rules.ts`）。
  - 需要偏离时停下报告（BLOCKED / NEEDS_CONTEXT）。
- **数据库**：只有 sqlite 与 pg。新表、新列用新迁移文件（时间戳 > `1758000081900`），登记到 `server/db/data-source.ts`，`tests/db-entities.test.ts` 同步。大内容（版本 B 草稿、改动清单、并集产物、区块配置快照）走 `server/blobs/*`，库里只存哈希。
- **多节点**：
  - 正确性状态进库（条件更新 / 唯一约束 / 幂等键），限流用 `server/cluster/ratelimit.ts`，缓存失效用 `server/cluster/invalidate.ts`；
  - 后台写入可恢复，不用进程内定时器保证落库；
  - 跨节点场景用 `tests/helpers/cluster.ts` 的双实例测试，pg 必跑。
- **文案与界面规则**：
  - 文案：前端用 `t("中文原文")`，服务端用 `msg` + `translate`；英日译文放 `shared/i18n/locales/{en,ja}/<模块>.ts`；提示词与正则加 `// i18n-ignore：…`。
  - 设计规则：只用 token 与 `src/components/ui/*`；`<h1>` 只经 PageHeader；iframe 只用 AssetFrame / AppFrame；危险操作用 ConfirmDialog；对话框底栏 start；点击目标 hit-area。
  - 检查：`npm run lint`、`tests/i18n*.test.ts`、`tests/design-lint.test.ts` 都要过。
- **供应商名**：用户可见处不写底层供应商名（证书写「Kumi 会自动签发 HTTPS 证书」）。「Ptengine」是自家产品名，可以出现。外部取数一律用 `safeFetch`（`server/network.ts`），DNS 查询除外：DNS 用可注入的解析器（Task 2）。
- **基础设施边界**：
  - Cloudflare SaaS 区、KV、自定义主机名只做本地假服务和接口适配，不调用任何真实 Cloudflare 写接口；真实环境上线前才配（Task 11 写进 LAUNCH-CHECKLIST）。
  - Ptengine 测试账号默认只读。对测试环境的任何写操作（改档案采集域名、写区块配置、建 / 发布实验）都要先到对应检查点拿到用户授权，只做最小改动，并在报告里列出。
  - 账号与模型凭据只从 `~/.kumi-ptengine-test.env`、`~/.kumi-test-model.env` 读，不写进任何被跟踪的文件、报告、截图或日志。
- **每个任务结束时**：
  - `npm run check` 通过；
  - 本任务新增或改动的测试在 sqlite 与 pg 上都过（`TEST_DB=pg DB_SMOKE=1 node --import tsx --test <文件>`，逐文件串行跑）；
  - 新接口在 `docs/API.md` 写一行；
  - 模型可见的提示词不能突破提示词预算测试（系统提示已接近 8100 token 上限：新工具说明放进按需加载的技能）。
- **浏览器走查**：
  - 独立端口、独立 DATA_DIR，`DATABASE_URL` 指向 pg 里自己建的走查库（用完 DROP）；
  - 只按自己启动时拿到的 PID 停服务；**绝不按端口杀进程**；**不碰 3008**；
  - 截图：1440 与 1024 两宽（编辑器用 1440 与 1280），存到 `shots/task-N/`，逐张看；
  - 走查报告附「原主线对比」：列出受影响的原流程，写明改前改后步数、点击、弹窗是否一致（设计 §8）。
- **测试量相称**：只测改过的路径。模型可见的改动做小对照（基线 / 修后各 2 次）。全量测试在每期验收与 Task 26 各跑一次。

## 评审重点

1. **悬空 CNAME 与抢注**：先通过 TXT 证明所有权的才占用主机名；7 天过期释放；从回收站恢复要重新检测。对应 Task 3 测试 `first ownership proof wins across workspaces`、`restore from trash rechecks claim`。
2. **路由不丢不串**：每次按库推导整份 KV 值，带版本写入；双实例下并发发布不丢路由；子资源按最长前缀匹配。对应 Task 4 测试 `concurrent publishes keep both routes (two nodes)`、`longest prefix with subresources`。
3. **代理越权**：
   - body 里的 sid 一律校验；对档案只有 view 的人不能触发写；
   - 实验按 id 写、Ptengine 不比对 sid，所以 Kumi 用自己的资产记录认归属（双重校验）。
   - 对应 Task 6 / 12 / 21 的 `forged sid rejected`、`view-only profile cannot trigger write`、`experiment id outside asset record rejected`。
4. **Agent 永不自动确认对外动作**：发到域名、发布实验、改运行中流量、停止、推全、删除实验都是 forced 确认卡。对应 Task 9 / 22 / 24 测试 `agent publish-like cards never auto-confirm (solo)`。
5. **不留半成品**：实验发布中途失败时，页面照常显示原版，草稿可重试，幂等键不重复建实验。推全的「写回修订 → 重新发布 → 结束实验」每一步都可恢复。对应 Task 22 / 24 测试 `publish failure mid-way leaves original live and retry is idempotent`、`promote resumes after crash`。
6. **原有主线步数不变**：每个界面任务的走查报告都要附原主线对比（设计 §8 表）。

## Ptengine 依赖检查点（答复或测试环境验证前的兜底）

| 编号 | 依赖 | 卡哪个 Task | 答复前的兜底（本计划默认实现） | 解除条件 |
|---|---|---|---|---|
| CP-1（PQ-1） | 登记采集域名的新接口 | 6、11 | 「引导手动添加 + 重新检查」。适配层 `server/domains/ptengine-reg.ts` 写好，开关 `PTENGINE_TRACKING_DOMAINS_API` 默认关；假后端按域名调研 §5 的 GraphQL 草案实现，测试覆盖开关打开后的两态 | Ptengine 上线接口 → 测试环境验证 → 打开开关（上线清单一项） |
| CP-2（PQ-2） | `profilesByPermission.domain` 与 SDK 白名单是否同步 | 6、11 | 「重新检查」读 `profilesByPermission`（现有唯一的读接口）。答复说不同步时，界面把「重新检查」的结论写成「Ptengine 档案设置里看到了 / 没看到」，不承诺一定在采集 | Ptengine 答复；或经用户授权，在测试环境手动加一个主域，验证 `profilesByPermission` 是否跟着变 |
| CP-3（PQ-3、PQ-7） | 登记生效延迟、区块数据延迟 | 6、13 | 文案写「通常 N 分钟」，N 取配置常量（登记默认 5，区块数据默认 30），不写死在文案里 | 答复后改常量 |
| CP-4（PQ-6） | v4 页面区块配置怎么写（`saveLpoConfig` / `updateSlpoConfig`、选择器格式） | 12、13 | 编译时始终给顶层区块加 `data-pt-block`。写区块配置的适配器 `server/integrations/ptengine/blocks.ts` 按热图调研 §3.2 实现，开关 `PTENGINE_BLOCK_CONFIG_WRITE` 默认关，只在假后端上验证。读取端先用只读的 `page_block_metrics`：Ptengine 返回的区块带选择器时，按 `data-pt-block` / `data-pt-id` 对位；对不上时只显示页面级指标，状态写「区块数据等待 Ptengine 配置」，不伪造区块数字 | 答复格式；用户授权测试环境写区块配置后真实验证 → 打开开关 |
| CP-5（PQ-8） | `ptengineV5` 开通条件 | 10、13 | 用只读探测判定开通情况：`data-query` 回 `PROFILE_NOT_AUTHORIZED` 即未开通。结果记在档案行上，「重新检查」时刷新。界面给「到 Ptengine 开通」 | 答复是否有直接读开通状态的字段 |
| CP-6（PQ-9） | 本月 PV 用量接口 | 10、14 | 不显示用量数字，只写「页面流量计入档案的月 PV 配额」说明 | 接口到位后在发布页加一行 |
| CP-7（PQ-10、PQ-11） | 表单 identify、视口上报 | 13 | 第 2 期不做 identify；视口字段不用 | 答复后另起任务 |
| CP-8（PQ-12） | 实验目标能否用 Kumi 自定义事件 | 22 | 信标在 `window.ptengine` 存在时同时调 `ptengine.track`（Task 12 已做）。目标优先绑这个事件；读不到这个事件时（目标列表里还没出现），退到让人从档案已有的转化目标里选（只读列表）。两者都没有就阻止发布并说明原因 | 答复；或经用户授权在测试环境建一个目标验证 |
| CP-9（PQ-13） | 「结束实验」状态、`stopOtherVersionTraffic` | 24 | 推全 = 写回修订 → 重新发布 → `pauseEngageV4` 停止。Kumi 实验资产自己记「已推全 / 已结束」，不依赖 Ptengine 的结束状态 | 答复后改为正式结束接口 |
| CP-10（PQ-14） | 改动清单兼容与大小上限 | 21 | 只用 53–56 四类。单块 outerHTML 设上限（默认 64KB）、整份清单设上限（默认 512KB），发布前检查超限就阻止并说明 | 答复后调上限 |
| CP-11（PQ-15） | 发布生效延迟、同页多实验冲突 | 22、23 | 同一页同时只允许一个进行中或草稿的实验；生效文案写「通常几分钟内生效」 | 答复 |
| CP-12（PQ-16） | 判胜口径 | 23 | 用 Kumi 自己实现的严格口径（照 Ptengine 前端 `winnerRule.ts`：胜率 ≥ 设定值、每版 UU ≥ 100、每版达成 ≥ 30、天数 ≥ 设定值），算在原始报告上 | 答复后对齐 |
| CP-13（PQ-17、PQ-18） | 5.0 接口寿命；`ts` / `traceId` 怎么带 | 21 | 代理为 5.0 请求生成 `ts`（毫秒）与 `traceId`（uuid）；全部调用收在 `server/experiments/ptengine-v5.ts` 一个文件 | 答复后调整适配器 |
| CP-14 | 测试环境写授权 | 11、18、25 | 写操作（改档案采集域名、写区块配置、建 / 发布 / 停止实验）先在假后端走全链路；每期真实走查前向用户申请最小写授权，并列出要写的项 | 用户授权 |

答复与验证结果记进 `docs/superpowers/specs/2026-11-22-ptengine-native-design.md` §6 对应 PQ 下面（一行「答复 / 验证：…」），开关与常量的变化记进 `docs/LAUNCH-CHECKLIST.md`。

---

## 第 1 期：域名管理 + 导入档案后一键初始化

### Task 1：域名的数据地基与纯规则

**Files**：
- 新建：`shared/domains/{host,path,api}.ts`、`server/domains/token.ts`
- 新迁移：`domains`、`domain_claims`、`landing_pages.domainId` / `path` + 唯一索引 `(domainId, path)`、`landing_page_versions.publishedAt`
- 改：`server/db/entities.ts`、`server/db/data-source.ts`、`server/assets/{codecs,repo,api,hooks}.ts`、`src/features/assets/{assetIcon,library}.ts`、`src/app/assetRoute.ts`、`server/engine/cloudflare-platform.ts`（`platformDomainsConfig()`）、`server/config.ts`（生产环境拒绝本机地址配置）、`package.json`（`tldts` 精确版本）、`.env.example`

**Produces**：
- 资产类型 `domain`：资产名 = 主机名；进 FOLDERABLE / TRASHABLE；彻底删除时清 `domains`、`domain_claims`。
- 表结构按域名调研 §3.2：`status`、`ptengineReg`、`routesRev`、`cfHostnameId` 等列；`profileAssetId` 可空（Q1：最多属于一个档案）。
- `shared/domains/host.ts`：
  - `normalizeHost(input) → { ascii, unicode } | error`：小写、去空白、punycode、≤253、Ptengine 同款正则；拒绝 IP、localhost、通配符、Kumi 自己的域名及子域（`KUMI_PUBLIC_URL`、应用发布域、SaaS 区）；
  - `isApex(host)`；`parentDomains(host)`；`registrableDomain(host)`（tldts）；`coveredBy(host, profileDomains)`（与 SDK 同一口径）。
- `shared/domains/path.ts`：`normalizePath`（补前导 `/`、合并 `//`、去尾 `/`、根 `/`）；`validatePath`（`/^\/[a-zA-Z0-9\-_/]*$/`、保留首段 `__kumi`、`.well-known`）；`fullUrl(host, path)`。
- `server/domains/token.ts`：`verifyToken(workspaceId, host)` = HMAC(主密钥, `domain-verify:v1:<ws>:<host>`) 前 32 位；`dnsRecords(host)` 生成 TXT 与 CNAME 两条（记录值由服务端下发）。
- `platformDomainsConfig()`：`CF_SAAS_ZONE_ID`、`CF_SAAS_CNAME_TARGET`、`CF_DOMAINS_KV_NAMESPACE_ID` 加应用发布配置，缺一项就返回 undefined（域名功能整体不显示）。
- 常量 `DOMAINS_PER_WORKSPACE = 20`（Q3），进现有用量统计。

**测试**（`tests/domains-rules.test.ts`、`tests/db-entities.test.ts`）：
- `host normalize punycode and both forms`
- `rejects ip localhost wildcard and kumi own domains`
- `apex detected for alias hint`
- `coveredBy matches any parent like sdk`（`a.b.brand.com` 被 `brand.com` 覆盖、`brand.com.cn` 不被 `brand.com` 覆盖）
- `registrable domain via public suffix`（`lp.brand.co.uk` → `brand.co.uk`）
- `path normalize and reserved first segment`
- `verify token differs per workspace`
- `domains config hidden when any env missing`
- `domain asset purge clears claims`
- db-entities 表数

**影响与走查**：没有界面。资产库「类型」筛选此时还不出现「域名」，由 Task 7 接上。

**依赖**：无。

- [ ] 测试 → 实现 → 通过（sqlite + pg）→ 提交

### Task 2：本地假服务与接口适配（自定义主机名、KV、DNS）

**Files**：
- 改：`sandbox/local-cloud/cf-api.mjs`（+`.d.mts`）、`sandbox/local-cloud/edge.mjs`、`scripts/dev-local-cloud.mjs`、`tests/helpers/fake-cloudflare.ts`、`tests/helpers/fake-edge.ts`
- 新建：`server/domains/cloudflare.ts`、`server/domains/dns.ts`、`server/domains/kv.ts`
- 文档：`docs/DEPLOY.md`（本地云一节）

**Produces**：
- 假 API：
  - `custom_hostnames` 的建、查（`?hostname=`）、改（PATCH 重新验证）、删，加 `fallback_origin`；
  - KV `PUT/GET/DELETE /storage/kv/namespaces/:ns/values/:key`；
  - 状态落盘到 `DATA_DIR/local-cloud/`；
  - `LOCAL_CLOUD_HOSTNAME_MODE=pending|failed|taken|active` 与主机名前缀（`fail-`、`taken-`、`caa-`）走失败分支；
  - 测试接口 `dropNext` / `failNext` / `rateLimitNext`。
- 本地边缘：分发 Worker 绑一个按文件读的 KV 服务；`*.localhost` 的客户域名可以在浏览器里打开（例 `http://lp.brand.localhost:8788/spring/`）。
- `server/domains/cloudflare.ts`：
  - 函数：`ensureHostname(host)`（先查后建，幂等）、`readHostname(id)`、`reissue(id)`（PATCH，失败就删了重建）、`deleteHostname(id)`（404 当成功）；
  - 错误归类：`HOSTNAME_TAKEN_EXTERNAL`、`CAA_BLOCKED`、`SSL_FAILED`、`CF_UNAVAILABLE`（5xx / 网络错）、限流（读 `Retry-After`）。
- `server/domains/kv.ts`：`putRoutes(host, value)`、`deleteRoutes(host)`、`readRoutes(host)`（自查时直接读源）。
- `server/domains/dns.ts`：解析器可注入。生产用 `node:dns` Resolver，指定 1.1.1.1 / 8.8.8.8，5 秒超时、2 次重试；本地与测试用 `KUMI_FAKE_DNS_FILE`，生产环境设置了这个变量就拒绝启动。`lookup(host) → { txt[], cname, a[] }`；TXT 同时查 `_kumi-verify.<host>` 与主域上的同名记录。

**测试**（`tests/domains-adapters.test.ts`）：
- `ensureHostname idempotent and reuses existing`
- `delete 404 counts as success`
- `taken maps to HOSTNAME_TAKEN_EXTERNAL`
- `5xx and network map to CF_UNAVAILABLE without state change`
- `rate limited honors retry-after`
- `reissue patches then recreates on failure`
- `kv roundtrip via fake`
- `fake dns file refused in production`
- `txt accepted on apex too`

**影响与走查**：不改现有应用发布的四个端点（回归跑 `tests/cloudflare-*.test.ts`）。走查：`npm run dev:local-cloud` 起来后，手动用假 API 建一个主机名，看状态从 pending 到 active。

**依赖**：Task 1。

- [ ] 测试 → 实现 → 通过 → 提交

### Task 3：域名状态机、后台检测、权限与通知

**Files**：
- 新建：`server/domains/{service,jobs,api}.ts`
- 改：`server/api.ts`（路由）、`server/assets/hooks.ts`（domain 的 trash / restore / purge；ptengine_profile 进回收站时，档案下有域名就拦）、`server/assets/notifications.ts`（四类通知 kind）、`src/app/notifications.ts`、`shared/i18n/locales/{en,ja}/domains.ts`、`docs/API.md`

**Produces**：
- 服务函数：
  - `addDomain(ctx, { host, profileAssetId? })`：权限要求工作空间角色 ≥ 编辑者；选了档案的话还要对档案有 `edit`。检查上限 20、Kumi 内是否已被认领。写资产与 `domains`，排 `domain_check`（立刻跑一次），记审计。
  - `checkNow(ctx, id)`：经 `rateLimit` 限频，同一域名 10 秒只认一次，在请求里同步跑一次。
  - `reissue`、`restart`（已过期 → `dns_pending`，计时重来）、`setProfile`（改档案；影响已发布页面时返回影响清单，确认后排重新部署）、`deleteDomain`（下面有已发布页面时 409 `domain_has_pages`，列出页面，看不到的页面只给个数；`takeDownAll` 选项 = 全部下线后删除）。
- 状态机按域名调研 §3.4：`dns_pending → issuing → active`；异常进 `attention`（CNAME 被撤 / 证书过期 / 签发失败 / CAA）；7 天没通过进 `expired`，同时释放主机名与认领行，资产保留。
- 认领：TXT 通过后插 `domain_claims`，遇到唯一冲突就是 `HOSTNAME_TAKEN_KUMI`。
- `domain_check` 任务的节奏：添加后 30 分钟内每分钟一次，24 小时内每 5 分钟，7 天内每 30 分钟；进 `active` 后每天巡检一次。`CF_UNAVAILABLE` 只推迟、不改状态。逐条记录的检测结果写进 `lastCheckCode` / `lastCheckDetail`（没查到 / 指向别处〔带实际值〕/ A 记录）。
- 通知：已连接（第一次进 `active`，发给添加人）、需要处理、7 天未验证已过期。第四类「Ptengine 登记仍未生效」在 Task 6 接上。
- REST：`GET/POST /api/domains`、`GET/PATCH/DELETE /api/domains/:id`、`POST /api/domains/:id/{check,reissue,restart}`。视图里带两条 DNS 记录、逐条检测结果、证书状态、使用中的页面（含路径）、下一步动作。

**测试**（`tests/domains-service.test.ts`、`tests/domains-cluster.test.ts`）：
- `state machine every edge`（逐条：TXT 未见、TXT 通过建主机名、证书就绪、CNAME 被撤转 attention、证书过期、签发失败后 reissue 恢复、7 天过期释放、restart）
- `first ownership proof wins across workspaces`
- `unverified rows do not occupy host`
- `taken by external platform explains`
- `CF unavailable postpones without state change`
- `check now rate limited 10s shared across nodes`（双实例）
- `concurrent check creates one hostname (two nodes)`
- `check job resumes after instance restart`（心跳过期后由另一实例接手）
- `viewer cannot add, profile edit required`（越权）
- `limit 20 per workspace`
- `delete blocked with pages, takeDownAll then delete`
- `restore from trash rechecks claim`
- `profile trash blocked while domains bound`
- `notifications once per transition`

**影响与走查**：没有界面。用 curl 走一遍添加 → 检测 → active（假服务）。

**依赖**：Task 1、2。

- [ ] 测试 → 实现 → 通过（pg 必跑双实例）→ 提交

### Task 4：路径表同步与分发 Worker 的自定义域名分支

**Files**：
- 新建：`server/domains/routes.ts`
- 改：`server/domains/jobs.ts`（`domain_sync`、`domain_reconcile`）、`sandbox/cloudflare-dispatch/{worker.js,worker.d.ts,wrangler.toml,README.md}`、`sandbox/local-cloud/edge.mjs`、`tests/helpers/fake-edge.ts`

**Produces**：
- `syncDomainRoutes(domainId)`：从库里读出这个域名当前全部已发布页面，生成整份 `{ v: routesRev, ws, routes: { "/": "lp-…" }, notFound: null }`，按 `routesRev` 条件写入；写之前读到的版本已经过时就重读重写。失败时排 `domain_sync`（键 = 域名 id）重试。每个域名最多 500 页。
- `domain_reconcile`：每天比对库、KV、自定义主机名三方，修好 KV，孤儿主机名记日志并通知平台管理员（不自动删）。
- Worker 新分支：主机名不属于 `APPS_DOMAIN`、也不是 workers.dev 时进自定义域名分支。
  - 读 KV（`cacheTtl: 60`）。没有这个键 → 中性 404（不带 Kumi 品牌，带 `noindex`）。
  - 最长前缀匹配；恰好等于某条路由但没有尾斜杠 → 301 补斜杠。
  - 去掉前缀后转给对应的 `lp-*` 脚本，并沿用「内部主机名」的缓存隔离做法。
  - `/__kumi/` 一律 404。
  - `robots.txt` / `sitemap.xml` 本期出 404（设计范围外，记上线清单）。

**测试**（`tests/domains-routes.test.ts`、`tests/dispatch-worker.test.ts`）：
- `longest prefix with subresources`（根 + `/spring` + `/spring-sale`，`img/`、`fonts/` 子资源都对）
- `exact route without slash redirects`
- `__kumi blocked on custom hosts`
- `unknown host neutral 404 noindex`
- `apps domain branch unchanged`（回归）
- `concurrent publishes keep both routes (two nodes)`
- `stale routesRev rewrites from db`
- `sync failure queues retry and recovers`
- `reconcile repairs kv and reports orphan hostnames`

**影响与走查**：应用发布路径不变（回归跑 `tests/cloudflare-*`、`tests/apps*`）。走查：在本地边缘手动写一条路由，浏览器打开 `lp.brand.localhost:8788/` 与子路径。

**依赖**：Task 2、3。

- [ ] 测试 → 实现 → 通过 → 提交

### Task 5：发布到域名（服务端）与追踪代码注入

**Files**：
- 改：`server/landing-pages/{publish,hosting,seo,compile,code,ontology,api,adapter,service}.ts`、`shared/landing-pages/{api,source}.ts`、`server/modules/tools.ts`（`module_publish` 预览带地址变化）、`server/integrations/ptengine/client.ts`（`trackingSnippet` 复用）、`server/forms/api.ts`（「允许来源」检查接口）、`docs/API.md`

**Produces**：
- `publishPage` / `changeAddress` 支持 `{ domainId, path }`：
  - `deploy` 算 `pageUrl = fullUrl(host, path)`，带进 canonical / og:url。
  - 选了域名时只要求平台配齐（`platformDomainsConfig`），不看工作空间的应用发布开关。
  - 写库在同一事务里改 `landing_pages.domainId / path / publishedUrl`，并让 `routesRev+1`，然后同步 `syncDomainRoutes`。
  - 权限：对页面有 `edit`，对域名至少有 `view`。
  - 路径占用、非法、保留首段都给出就地错误码（`lp_path_taken` / `lp_path_invalid`）。
- 换地址：
  - 原来在 `/s/` 的 → `hostedRow` 识别出已发到域名，返回 301 到新地址（Q2），并失效 `lp` 通道缓存；
  - 原来在另一个域名或路径上的 → 删掉旧路由（1 分钟内 404）；
  - 下线、进回收站、彻底删除时同步删路由，并写墓碑。
- 追踪代码：域名绑了档案就在 `<head>` 最前面注入 `trackingSnippet(sid, area)`。按 sid 去重：代码标签里已经有同一个 sid 的就不注入。档案需要重新连接时照样注入。`redeployLive` 走同一条路。
- `landing_page_versions.publishedAt`：每次发布这一版时写入（第 2 期「这一版上线以来」要用）。
- 本体「落地页」对象带上地址、域名、所属档案（`server/landing-pages/ontology.ts`）。
- `GET /api/landing-pages/:id/form-origins`：返回页面里内嵌表单的「允许来源」是否已包含新域名；一键加入复用表单设置的写接口。
- `module_publish` 的预览带「旧地址怎么处理」与「是否注入追踪代码」。

**测试**（`tests/landing-pages-domains.test.ts`、`tests/landing-pages-domains-cluster.test.ts`）：
- `root and two subpaths do not cross`
- `path conflict unique per domain`
- `reserved first segment rejected`
- `hosted slug 301 after moving to domain`
- `change path removes old route`
- `unpublish and trash remove route and tombstone`
- `tracking injected once per sid, skipped when code tag has same sid`
- `no tracking without profile`
- `tracking still injected when profile needs reconnect`
- `domain publish ignores workspace publish switch but needs platform config`
- `edit on page + view on domain required`（越权：只有页面 view、只有域名不可见，都要被拒）
- `concurrent publish two pages same domain (two nodes)`
- `redeploy after code change keeps domain url`
- `canonical uses customer url`
- `published version records publishedAt`

**影响与走查**：不选域名时发布流程与现在逐字节一致（回归跑 `tests/landing-pages-*`）。curl 发布到假域名，在本地边缘打开，确认追踪代码只有一份。

**依赖**：Task 4。

- [ ] 测试 → 实现 → 通过 → 提交

### Task 6：Ptengine 登记（`ptengineReg`）——手动引导 + 重新检查，接口适配层留好

**Files**：
- 新建：`server/domains/ptengine-reg.ts`
- 改：`server/domains/{service,jobs}.ts`、`server/integrations/ptengine/{profiles,client,proxy}.ts`（「服务端内部写」标记预留；`profileTrackingDomains` 读字段预留但不进白名单）、`tests/helpers/fake-ptengine-backend.ts`（实现域名调研 §5 的三个接口草案）、`.env.example`（`PTENGINE_TRACKING_DOMAINS_API=off`）

**Produces**：
- 添加域名或绑定档案时算 `ptengineReg`：
  - `coveredBy` 命中 → `covered`；
  - 没命中且开关关着 → `needs_action`，同时记下要登记的主域 `ptengineRegDomain`。
- `recheckRegistration(ctx, id)`：重新取档案的采集域名（`ptengineProfiles` → 更新 `ptengine_profiles.domains`），再比一次。限频，跨节点共享。失败时给出原因（「Ptengine 那边还没看到 brand.com，生效可能要几分钟」/ 档案需要重新连接）。
- 24 小时提醒：添加 24 小时后仍是 `needs_action` 就提醒一次（`domain_check` 顺带检查）。
- 适配层：开关打开时，`registerTrackingDomain(ctx, profile, domain)` 走「服务端内部写」：要求编辑者角色、档案 `edit`、对话框里明确勾选、记审计（Kumi 用户 + 档案 + 请求 + 结果），结果是 `registered` / `failed` 两态，`failed` 时可「重试登记」。删除域名时「同时从档案移除」只在满足域名调研 §3.5-5 的条件时出现，默认不勾。
- 开关关着时，代码路径上绝不调用写接口。

**测试**（`tests/domains-ptengine-reg.test.ts`）：
- `covered by parent domain`
- `needs action when not covered`
- `recheck turns covered after profile domains change`（假后端改档案域名）
- `recheck reports reconnect when credential rejected`
- `reminder once after 24h`
- `switch off never calls write`
- `switch on registers and failed can retry`（假后端）
- `forged sid rejected`、`view-only profile cannot trigger write`（越权）
- `remove option only when kumi registered and no sibling`

**影响与走查**：不影响导入流程。用假后端走一遍 `needs_action` → 改档案域名 → 重新检查 → `covered`。

**依赖**：Task 3。检查点 CP-1、CP-2、CP-3。

- [ ] 测试 → 实现 → 通过 → 提交

### Task 7：界面（一）——资产库「域名」、添加对话框、接入指引

**Files**：
- 新建：`src/features/domains/{api.ts,DomainList.tsx,AddDomainDialog.tsx,SetupGuide.tsx,DomainStatus.tsx,model.ts}`
- 改：`src/features/assets/{AssetsPage,library,assetUi}.tsx`（「类型」筛选多「域名」、「新建」菜单多「域名…」）、`src/app/routes.ts`、`src/lib/locale-{en,ja}.ts`

**Produces**：
- 资产库选中「域名」类型时，列表换成域名专用列：主机名（Unicode 与 punycode）、所属档案、状态点 + 文案、下一步、使用中的页面数，加更多菜单（检测 / 重新签发 / 改档案 / 删除）。多档案时按档案分组，提供搜索（按 40+ 规模设计）。
- 全状态：空状态（一句话说明 +「添加域名」）、加载、筛选无结果、到达上限、平台没配齐时整个类型不出现。
- 添加对话框（原地打开，不跳页）：
  - 即时校验：格式、Kumi 自己的域名、IP、两种写法预览、根域名 ALIAS 提示。
  - 档案：只有一个档案时写成一句话；多个时出选择器，标「按域名推荐」；没有档案时说明「以后可以补绑」（Q1）。
  - Ptengine 采集的三种情况；冲突两种（附「怎么解除」）。
- 接入指引在同一对话框里原地展开，域名详情里也复用：
  - 两条记录一次给全，每格可复制，悬停看完整名；三条提示；
  - 逐条显示检测结果；「立即检测」；「Kumi 会自动检测，好了会通知你」，用户可以直接关对话框；
  - 证书四态（签发中 / 就绪撒花一次 / 失败 + 重新签发 / CAA 要加的值）；
  - 指引里写明切换后几分钟内 HTTPS 可能报错，建议新子域名先接入再投放（Q5）。
- 状态轮询：有接入中的行时，列表每 30 秒刷新一次。

**测试**（纯函数 `tests/domains-ui-model.test.ts`）：
- `status to copy and next action`
- `profile suggestion by registrable domain`
- `copy cells full names`

**走查要点**：
- 1440 / 1024 两宽；
- 键盘全流程：添加 → 复制记录 → 立即检测 → 关闭；
- 长主机名不被截断遮挡；
- 三语；
- 原主线对比：资产库原来的类型与新建菜单不变，只多一项。

**依赖**：Task 3、6。

- [ ] 实现 → 通过 → 走查（假服务跑 pending / failed / taken / active 四种模式）→ 提交

### Task 8：界面（二）——域名详情、发布页地址行与其他触点

**Files**：
- 新建：`src/features/domains/DomainView.tsx`
- 改：`src/features/assets/OtherAssetPage.tsx`（domain 详情）、`src/features/landing-pages/publish/{AddressSection,MoreSections,LandingPagePublishPage}.tsx`、新建 `src/features/landing-pages/publish/{DomainPathField,PublishResult}.tsx`、`src/features/landing-pages/code/{PageCodeSection,FolderCodeDialog}.tsx`（Ptengine 追踪代码只读行）、`src/features/ptengine/ProfileView.tsx`（「这个档案的域名」）、`src/features/landing-pages/import/ImportFlow.tsx`（预选域名与路径）、`server/landing-pages/import.ts`（返回匹配的域名建议）

**Produces**：
- 域名详情：
  - 状态与历史（第一次可用时间、最近检测）；
  - 所属档案可改：影响已发布页面时，先确认并列出页面；
  - Ptengine 采集状态，带「打开 Ptengine 档案设置」与「我已添加，重新检查」；
  - 「这个域名下的页面」：路径 → 页面，含根路径；
  - 删除被拦（列出页面 +「全部下线后删除」）/ 普通确认 / 可选「同时从档案移除」。
- 发布页「地址」行改成 `[域名 ▾] / [路径]`：
  - 下拉：Kumi 地址（默认）/ 可用域名 / 接入中的域名（置灰 + 状态，不能选）/「添加域名…」（原地打开 Task 7 的对话框，加好后回填）。
  - 路径实时规范化，显示完整地址；占用冲突（防抖查询）、非法、保留首段就地报错；根路径 `/` 有一行说明。
  - 换地址确认框写明旧地址怎么处理（`/s/` 自动跳到新地址；旧的域名路径 1 分钟内 404）。
  - 发布结果：地址可复制 / 打开 / 二维码；「通常 1 分钟内全球生效」；「Ptengine 采集：已就绪 / 等待登记（附动作）/ 档案需要重新连接」。
  - 表单「允许来源」不含新域名时提示，并可一键加入。
  - `MoreSections` 删掉「自定义域名（晚点）」占位。
- 代码标签对话框多一行只读的「Ptengine 追踪代码 · 来自档案『英国站』」。
- 档案详情：在「采集域名」下面加「这个档案的域名」（域名 + 状态 +「添加域名」）。
- 导入网页审阅：源 URL 的主机落在某个域名（或同主域）下时，预选该域名与路径，并写明「发布后会替换这个地址上的原页面，DNS 已指向 Kumi 才会生效」。
- 企划交接后的发布页：企划引用的档案下只有一个可用域名时，默认选它。

**测试**（纯函数 + 接口）：
- `address picker groups usable and pending`
- `path preview and errors`
- `change address confirm copy by old host`
- `import suggests matching domain`

**走查要点**：
- 原主线对比：不选域名时发布仍是「一个按钮」，没有新增弹窗或必填项；选域名是替换「改地址」的一步。
- 两宽下地址行不换行遮挡，二维码弹层不出屏。
- 键盘能操作下拉与路径输入。

**依赖**：Task 5、7。

- [ ] 实现 → 通过 → 走查（假服务 + 本地边缘真实打开页面）→ 提交

### Task 9：Agent——添加域名与发到域名的确认卡

**Files**：
- 新建：`server/domains/tools.ts`（`domain_add`、`domain_status`）
- 改：`server/modules/tools.ts`（`module_publish` 参数加 `domainId` / `path`、预览）、`server/engine/builtin-skills/`（相关技能补一节「发到自己的域名」，按需加载）、`src/` 确认卡组件（复用 `module_publish` 卡与通用写卡）、`docs/CARDS.md`

**Produces**：
- `domain_add` 是写工具，走确认卡：卡上预填主机名与档案，展示两条 DNS 记录与 Ptengine 登记情况；确认后结果原地显示。
- `domain_status` 是读工具。
- 「把这页发到 lp.brand.co.uk/spring」= `module_publish` 带地址，卡片列出旧地址处理与是否注入追踪代码。这类卡在 `tc.forced` 里，Solo 和免确认名单都不放行。
- 提示词预算不涨：工具说明放进技能，系统提示只加工具名。

**测试**（`tests/domains-agent.test.ts`，假模型 `startScriptedModel`）：
- `agent publish-like cards never auto-confirm (solo)`
- `domain_add card shows records and registration`
- `publish to domain card lists old address handling`
- 提示词预算测试通过

**走查要点**：在对话里让 Agent 添加域名并发布一页；确认卡在 1024 宽下不被遮挡。

**依赖**：Task 5、6。

- [ ] 测试 → 实现 → 通过 → 走查 → 提交

### Task 10：导入 Ptengine 档案后一键初始化

**Files**：
- 新建：`server/integrations/ptengine/init.ts`、`src/features/ptengine/InitChecklist.tsx`
- 改：`server/integrations/ptengine/{auth,profiles,api}.ts`、`shared/ptengine.ts`（`PtengineInitView`）、`src/features/ptengine/{PtengineLoginDialog,ProfileView}.tsx`、`server/landing-pages/code.ts`（复用 `lp_code_redeploy` 重新部署）、新迁移（`ptengine_profiles.v5Status` / `v5CheckedAt`）

**Produces**：
- 导入步数不变（登录 → 选档案 → 完成），把「导入完成」扩成初始化结果清单。每个档案一组，逐项给结果：
  - 档案与凭证；
  - 本体数据源：已有的套包逻辑，结果是「去本体确认 N 项」，N 与本体页同一个数法；
  - 追踪代码：无需安装；
  - 域名：读档案采集域名，推荐 `lp.<主域>`，「添加 lp.…」一键打开预填的对话框。工作空间里已有、还没归属档案、主域匹配的域名自动归到这个档案，并重新部署它的页面；结果行带「撤回」（Q1）。
  - 已发布的落地页：已在该档案域名上的页面排后台重新部署；在 Kumi 地址上的写明「发到域名后才计入」。
  - 新版分析（`ptengineV5`）：只读探测，见 CP-5。没开通时给「到 Ptengine 开通」。
- 清单状态从库里推导（档案行、域名、`scheduled_jobs` 的重新部署状态、本体草稿），不存在进程内。重新部署和自动归属是可恢复的后台步骤。
- 部分成功：哪一项失败只影响哪一项，给「重试」；也可以去对话里说「接着完成初始化」（技能里一句话）。
- 档案详情多一张「初始化」卡片，展示同一份数据。
- PV 配额说明（CP-6）。

**测试**（`tests/ptengine-init.test.ts`）：
- `single profile checklist matches actual results`
- `multi profile groups and partial failure isolated`
- `auto-assign matching domain then undo restores`
- `pages on profile domain redeployed with tracking`
- `v5 probe marks not enabled on PROFILE_NOT_AUTHORIZED`
- `checklist derived from db after restart`
- `init steps resume on other node`（双实例）
- `ontology count same as ontology page`
- `non-manager sees checklist but cannot undo`（越权）

**走查要点**：
- 原主线对比：导入仍是三步，完成页只是内容变多；
- 多档案时可折叠；
- 1024 宽下清单不出现横向滚动；
- 档案详情的「初始化」卡片和完成页一致。

**依赖**：Task 5、6、7。检查点 CP-5、CP-6。

- [ ] 测试 → 实现 → 通过 → 走查（假后端：单档案 / 多档案 / 部分失败）→ 提交

### Task 11：第 1 期真实走查与验收 + 上线清单

**Files**：
- 新建：`scripts/native-p1-walkthrough.mjs`
- 改：`docs/LAUNCH-CHECKLIST.md`、`docs/DEPLOY.md`、`.env.example`
- 走查报告写在 SDD 账本，结论落进 `docs/`

**Produces**：
- 按设计 §2.8 九条逐条验收，每条写明「验的是哪种情况、哪些没验」：
  1. 本地假服务下，添加到「已连接」的完整链路；三种 DNS 情况（没设 / 指向别处 / A 记录）用假 DNS 实测。真实域名 ≤ 15 分钟这一条**记为上线前验收**（真实 SaaS 区上线前才配）。
  2. 一个域名下根路径与两个子路径不串；子资源都能加载；改路径后旧路径 404（本地边缘）。
  3. `/s/` 301 到新地址。
  4. Ptengine 测试账号：页面在本地边缘的 `*.localhost` 上，验证追踪代码注入正确、SDK 脚本加载。SDK 发包受白名单影响，`needs_action` 的引导与「重新检查」用真实账号的只读接口验证。手动在 Ptengine 加主域这一步属于测试环境写操作，按 CP-14 先申请授权；没拿到授权就记为未验，并写明原因。
  5. 冲突：两个工作空间先后添加同一主机名；外部平台占用（假服务 `taken-`）。
  6. 删除被拦、全部下线后删除、证书失败后重新签发恢复。
  7. 导入档案完成页三种情况（测试账号真实导入 + 假后端补部分失败）。
  8. 多节点：双实例并发发布、并发检测、检测任务重启后接着跑（跑 `tests/*-cluster.test.ts`，并在两个本地实例上手动复现一次）。
  9. 三语、两宽、键盘全流程。
- `docs/LAUNCH-CHECKLIST.md` 新增「域名」一节，标〔上线前〕：
  - 在真实 SaaS 区开 Cloudflare for SaaS、fallback origin、CNAME 目标、`*/*` 路由、KV 命名空间绑定 `DOMAINS`、API 令牌加三项权限；
  - 环境变量 `CF_SAAS_ZONE_ID` / `CF_SAAS_CNAME_TARGET` / `CF_DOMAINS_KV_NAMESPACE_ID`；
  - 真实测试域名全链路走查（灰云、橙云、根域名拉平各一次，≤ 15 分钟）；
  - 费用核对（前 100 个免费）；
  - PQ-1 接口到位后打开 `PTENGINE_TRACKING_DOMAINS_API` 的步骤与验证；
  - Q4（www ↔ 根域名跳转）、Q5（不停机迁移）、每个域名自己的 404 页、sitemap / robots、应用发布地址 noindex 列为后续项。
- 原来「Kumi 落地页的自定义域名」与「托管页里的第三方代码跑在不透明源」两条改写为「已由域名解决，`/s/` 仍有沙箱」。
- 走查中发现的问题修了再测，直到九条都过（或明确记为上线前验收）。
- 全量跑一次：`npm run check`、`npm run lint`、`npm test`、`npm run test:pg`、`npm run build`。

**依赖**：Task 1–10。检查点 CP-1、CP-2、CP-14。

- [ ] 走查 → 修 → 复测 → 全量测试 → 提交

---

## 第 2 期：热图与区块数据

> 前提：第 1 期之后，发到档案域名的页面已经带上追踪代码。Kumi 托管地址（`/s/`）不支持区块数据，界面一律引导「先发布到你的域名」。

### Task 12：区块标记、区块配置适配器、信标同时发 `ptengine.track`

**Files**：
- 新建：`server/landing-pages/blocks.ts`、`server/integrations/ptengine/blocks.ts`
- 改：`server/landing-pages/{compile,publish,beacon}.ts`、`server/landing-pages/ontology.ts`（区块清单进版本）、`server/integrations/ptengine/proxy.ts`（服务端内部写：`saveLpoConfig(s)` / `updateSlpoConfig(s)`，只给这个适配器用）、`tests/helpers/fake-ptengine-backend.ts`、`.env.example`（`PTENGINE_BLOCK_CONFIG_WRITE=off`）

**Produces**：
- 编译时给顶层区块加 `data-pt-block="<块 id>"`（块 id 取自 `data-pt-id`，改版时保持稳定）。版本行记区块清单（区块名、选择器、对应企划段落，来自 `handoffs`），JSON 存对象存储。
- 发布后排后台步骤 `lp_block_config`：可恢复，不阻塞发布成功，按「页面 + 版本」幂等，改版再发布时整份覆盖、不留旧区块。开关关着时只计算、存快照，不调用写接口（CP-4）。
- 信标脚本在 `window.ptengine` 存在时同时调 `ptengine.track(<埋点名>)`；表单提交事件名统一为 `kumi_form_submit`，与表单 runtime 在外部宿主上的行为一致。

**测试**（`tests/landing-pages-blocks.test.ts`）：
- `top-level blocks get stable data-pt-block`
- `block list versioned in blob`
- `block config job idempotent and overwrites whole set`
- `switch off computes without write`
- `switch on writes via adapter`（假后端）
- `job resumes on other node`（双实例）
- `forged sid rejected`、`view-only profile cannot trigger write`
- `beacon also calls ptengine.track when present`

**影响与走查**：
- 发布结果与耗时不变（后台步骤）；
- 成品 HTML 只多一个属性，编辑器与旧页面不受影响（回归跑 `tests/landing-pages-*`）。

**依赖**：Task 5。检查点 CP-4。

- [ ] 测试 → 实现 → 通过 → 提交

### Task 13：区块数据读取服务与分析状态

**Files**：
- 新建：`server/landing-pages/block-metrics.ts`、`shared/landing-pages/block-metrics.ts`
- 改：`server/landing-pages/api.ts`、`server/integrations/ptengine/{source,proxy,profiles}.ts`、`server/ontology/live-cache.ts`（复用缓存与跨节点失效）、`docs/API.md`

**Produces**：
- `analysisState(ctx, pageId)` 统一推导七种状态：在 Kumi 地址上 / 域名没绑档案 / 等待登记 / 档案未开通新版分析 / 采集中数据不足 / 就绪 / 档案需要重新连接。发布页、编辑器、Agent 共用这一份。
- `blockMetrics(ctx, pageId, { range: "since_version" | "7d" | "30d" | custom, version?, device: "pc" | "phone" })`：
  - 经代理用档案凭证调 `page_block_metrics`，时间范围默认从这一版的 `publishedAt` 起；
  - 按 `data-pt-block` 对位：区块的曝光率、平均停留、流失率、转化率，加全页平均与上一版对比；
  - 标出样本不足（曝光 < 100）、新加的区块、草稿已改未发布；
  - 对不上时退到页面级指标（CP-4）。
- 缓存同参数 5 分钟，跨节点共享失效；走代理限流。
- 权限：对页面有 `view`，并且对档案有 `view`（Kumi 可见范围）。

**测试**（`tests/landing-pages-block-metrics.test.ts`）：
- `seven states derived correctly`
- `since-version range uses publishedAt`
- `metrics mapped by data-pt-block with page average`
- `sample under 100 flagged`
- `new block has no data`
- `falls back to page level when blocks unmatched`
- `profile view required`（越权）
- `forged sid in body rejected`
- `cache shared and invalidated across nodes`（双实例）
- `reconnect state on credential rejected`

**影响与走查**：没有界面。用测试账号的只读接口真实调一次 `page_block_metrics`（任取一个已有数据的页面），核对返回形状并记录。

**依赖**：Task 10、12。检查点 CP-3、CP-4、CP-5、CP-7。

- [ ] 测试 → 实现 → 通过 → 真实只读调用一次 → 提交

### Task 14：发布页「Ptengine 分析」区

**Files**：
- 新建：`src/features/landing-pages/publish/PtengineSection.tsx`
- 改：`src/features/landing-pages/publish/{OntologySection,LandingPagePublishPage,AddressSection}.tsx`、`src/features/landing-pages/api.ts`

**Produces**：
- 右栏「网站数据（晚点）」改为「Ptengine 分析」状态区。七种状态各有文案与主按钮（设计 §3.1 表），其中「发布到我的域名」滚到地址行并展开下拉。
- 就绪时显示本版上线以来的访客数、平均停留、转化率三项小数字，加「在编辑器里看区块数据」「在 Ptengine 打开热图」（深链）。PV 用量按 CP-6 兜底。
- 「这页在本体里」多一行「区块指标：已接上 N 个区块」，内容由 Task 17 接上。

**测试**：纯函数 `state to copy and primary action`。

**走查要点**：
- 七种状态都真实触发一遍（假后端 + 测试账号）；
- 原主线对比：发布页结构不变，只换右栏一块；
- 两宽、键盘。

**依赖**：Task 13。

- [ ] 实现 → 通过 → 走查 → 提交

### Task 15：编辑器「区块数据」层

**Files**：
- 新建：`src/features/landing-pages/editor/data/{DataLayer.tsx,BlockDataBar.tsx,BlockDataCard.tsx,model.ts}`
- 改：`src/features/landing-pages/editor/{TopBar,LandingPageEditorPage,PreviewPane}.tsx`、`src/features/landing-pages/editor/inspector/*`

**Produces**：
- 顶栏多一个「数据」开关（与设备切换同一行，默认关）。打开后画布每个顶层区块右侧出现数据条，设备跟随画布宽度。
- 数字始终可见，颜色深浅只是辅助。
- 时间范围：默认「这一版上线以来」，可选最近 7 天 / 30 天 / 自定义；可切「看上一版」。
- 全状态：骨架、就绪、样本不足、新加的区块、草稿已改未发布、未就绪（给同一个按钮）、取数失败（重试）。
- 选中区块后，检查器顶部多一张「这块的数据」小卡（四项指标 + 与全页平均比较）。数据层打开时画布仍可选中、编辑。
- 键盘与读屏：数据条可聚焦，读作「区块 3 · 曝光率 62%，平均停留 8 秒，流失率 21%」；`Esc` 关闭数据层。

**测试**（纯函数）：
- `relative shading keeps numbers`
- `aria label per block`
- `state priority when draft differs`

**走查要点**：
- 原主线对比：开关默认关，编辑器原有流程不变；
- 1440 / 1280 两宽下数据条不遮挡区块内容与工具条；
- 键盘 Tab 顺序合理。

**依赖**：Task 13。

- [ ] 实现 → 通过 → 走查（假后端数据 + 测试账号真实页面各一次）→ 提交

### Task 16：AI 读区块数据给可撤回改动

**Files**：
- 新建：`server/landing-pages/block-tools.ts`（`ptengine_page_blocks` 只读工具）、`server/engine/builtin-skills/landing-page-analysis/**`（从 mastra `landing-page-analysis` 搬运并按 Kumi 改写，按需加载）
- 改：`server/modules/tools.ts`（挂载到落地页搭建会话）、`src/features/modules/AiPanel.tsx`（数据层打开时输入框上方出建议芯片）、`src/features/landing-pages/editor/data/*`（看改动对照高亮）、`server/modules/revisions.ts`（修订 label 记触发来源「区块数据建议」与依据）

**Produces**：
- 建议芯片「根据区块数据给建议」（能力放进输入框，不做开关）。
- AI 回复先给 2–3 条诊断，每条带证据（区块、指标、与全页或上一版的对比），附一个改动方案。每条三个动作：
  - 「看改动」：画布上高亮对照；
  - 「采用」：一笔可撤回的 `module_edit` 修订，toast「已改 · 撤回」；
  - 「做成 A/B 测试」：第 3 期上线前不显示。
- 不会自动发布。Kumi 用自己的模型 + Ptengine 原始数据；需要调 Ptengine 自己的 AI 时（本期不调），界面说明会计 Ptengine 额度。

**测试**（`tests/landing-pages-block-ai.test.ts`，假模型）：
- `tool returns metrics with evidence fields`
- `adopt is one undoable revision with source label`
- `undo restores canvas and history`
- `stale baseRev rejected while user edits`
- `tool refuses without profile view`
- 提示词预算测试
- 模型可见改动的小对照：真实模型基线 / 修后各 2 次

**走查要点**：
- 原主线对比：AI 面板原有输入不变，只多一个芯片；
- 撤回后画布与修订历史都正确。

**依赖**：Task 15。

- [ ] 测试 → 实现 → 通过 → 走查（真实模型 + 测试账号真实数据至少一次）→ 提交

### Task 17：本体区块指标 + 企划构成数据回流

**Files**：
- 改：`server/ontology/packs/ptengine.ts`（落地页区块属性组与区块指标，改走代理）、`server/landing-pages/ontology.ts`、`src/features/landing-pages/publish/OntologySection.tsx`、`src/features/plans/editor/OutlineStep.tsx`、`src/features/plans/outlineModel.ts`、`server/plans/{context,handoff}.ts`（前提信息里的「数据洞察」）

**Produces**：
- 本体「落地页」对象加区块属性组（区块名、选择器、对应企划段落）。区块指标作为实时指标，与 Ptengine 数据包同一机制。「今天」与自动规则能说出「第 4 块流失率比上一版高 12 个点」。
- 发布页本体区显示「区块指标：已接上 N 个区块」。
- 企划构成：页面上线后，每一段旁显示对应区块的曝光率与平均停留，段落头部写「上线数据 · 落地页『…』第 N 版 · 近 14 天」。点数字跳到编辑器数据层并定位到那一块。
- 后续企划的诉求设计、构成能把这些数据当作「数据洞察」引用（沿用存回本体）。

**测试**：
- `ontology block metrics via proxy`
- `pack upgrade keeps existing metrics`（数据包版本 +1 的升级路径）
- `outline shows section metrics via handoffs`
- `plan without handoff shows nothing`
- `numbers equal editor layer`

**走查要点**：
- 原主线对比：企划构成在没有上线数据时与现在一致；
- 两宽下数字不挤压段落标题。

**依赖**：Task 13。

- [ ] 测试 → 实现 → 通过 → 走查 → 提交

### Task 18：第 2 期真实走查与验收

**Files**：`scripts/native-p2-walkthrough.mjs`、`docs/LAUNCH-CHECKLIST.md`

**Produces**：
- 按设计 §3.6 七条逐条验收：
  1. 测试账号真实页面上的区块数字与 Ptengine 热图界面一致（PC、手机各一次）。新发布的页面需要客户域名真实可达，这依赖上线前的 SaaS 区，**记为上线前验收**；本期用测试账号里已有数据的页面，验证读取与对位。
  2. 改版再发布后区块配置整份更新。写区块配置要按 CP-4 / CP-14 拿到授权后在测试环境验证；没拿到授权就在假后端验证，并记为未验。
  3. 七种状态都真实触发。
  4. 伪造 sid 被拒；只有对档案有 view 的人能看数据。
  5. 真实模型在真实数据上给出至少一条有证据的建议，采用后可撤回。
  6. 企划构成的数字与编辑器一致。
  7. 多节点：区块配置写入可恢复，缓存跨节点失效。
- LAUNCH-CHECKLIST 增补：
  - `PTENGINE_BLOCK_CONFIG_WRITE` 的打开条件；
  - 区块数据延迟常量；
  - PV 用量接口；
  - 「Ptengine 原生源」一条改写为已完成的部分与剩余部分；
  - 页面分析流式读接口在加回白名单前需要的归属校验（沿用原条目）。
- 全量测试一次。问题修了再测。

**依赖**：Task 12–17。检查点 CP-3、CP-4、CP-5、CP-14。

- [ ] 走查 → 修 → 复测 → 全量测试 → 提交

---

## 第 3 期：A/B 实验接 5.0（Kumi 落地页）

### Task 19：实验资产与版本 B（同页修订分支）的服务端

**Files**：
- 新建：`server/experiments/{service,variant,api}.ts`、`shared/experiments/{schema,api}.ts`
- 新迁移：`ptengine_experiences`（id = 资产 id、workspaceId、pageId、profileAssetId、sid、experienceId、status、variantDraftSha、variantDraftRev、baseVersion、settings、idemKey、阶段与错误、时间戳）
- 改：`server/assets/{codecs,repo,api,hooks}.ts`（资产类型 `ptengine_experience`，可见范围跟随页面）、`server/landing-pages/adapter.ts`（读写带 `variant: "b"`）、`server/modules/{adapter,revisions,tools}.ts`、`docs/API.md`

**Produces**：
- `createExperiment(ctx, pageId, { from?: suggestion })`：前提是页面已发布在档案域名上，不满足时返回原因码与对应动作（复用 `analysisState`）。同一页同时只允许一个进行中或草稿的实验（CP-11）。版本 B 草稿从线上版复制，存对象存储。
- 版本 B 的编辑走 `ModuleAdapter`，`part` 带 `variant: "b"`，条件写在 `variantDraftRev` 上。版本 B 只能改块的内容、增删块、移动块；改 SEO、代码标签、页面设置、字体时返回明确错误（两版共用）。修订进 `module_revisions`，可撤回。
- 设置：名称与假设（AI 按改动预填）、流量（合计必须 100%）、目标、判胜条件（默认每版至少 100 次达成、至少 7 天、胜率 ≥ 95%）、防闪烁（默认开）。改草稿设置不影响访客，直接执行。
- 状态：`draft → publishing → running → stopped | promoted | kept`，阶段与错误记在行上。
- 「B 改了」的块清单（按 `data-pt-id` 对比）。

**测试**（`tests/experiments-variant.test.ts`）：
- `variant edits never touch original draft`
- `shared settings rejected on variant`
- `variant stale rev rejected`
- `variant revision undoable`
- `one active experiment per page`
- `prerequisite reasons when on kumi address or no profile`
- `experiment visibility follows page`（越权：看不到页面就看不到实验）
- `trash and purge experiment asset`
- `changed blocks by data-pt-id`

**影响与走查**：没有实验时编辑器与发布完全不变（回归跑 `tests/landing-pages-*`、`tests/modules-*`）。

**依赖**：Task 11（第 1 期验收完成）。区块数据只是解释层，不是硬依赖。

- [ ] 测试 → 实现 → 通过 → 提交

### Task 20：编辑器里的版本 B 与实验设置界面

**Files**：
- 新建：`src/features/experiments/{api.ts,VariantSwitch.tsx,ExperimentSettingsDrawer.tsx,NewExperimentEntry.tsx,model.ts}`
- 改：`src/features/landing-pages/editor/{TopBar,LandingPageEditorPage,left/*,inspector/*}.tsx`、`src/features/landing-pages/publish/AddressSection.tsx`（「A/B 测试」小节）、`src/features/landing-pages/editor/data/*`（AI 建议上的「做成 A/B 测试」）

**Produces**：
- 三处入口：
  - 发布页「地址与版本」里新增「A/B 测试」小节；
  - 编辑器顶栏「⋯ → 新建 A/B 测试」；
  - 第 2 期 AI 建议上的「做成 A/B 测试」：版本 B 预填该建议的改动。
- 前提不满足时入口仍在，点开说明原因并给同一个按钮。
- 有实验时顶栏出现「原版 | 版本 B」切换。图层和画布上的改动块标「B 改了」。在版本 B 里尝试改共用项时就地说明。
- 设置抽屉在编辑器右侧，不跳页：
  - 字段：名称与假设、流量滑杆（合计 100%）、目标、判胜条件、防闪烁；
  - 发布前检查：版本 B 没有改动、没有目标、流量合计不是 100%、档案需要重新连接时阻止；其余只提醒。

**测试**（纯函数）：
- `traffic must sum to 100`
- `pre-publish checks block vs warn`
- `entry reason to action`

**走查要点**：
- 原主线对比：没有实验时顶栏与发布页不变；
- 1440 / 1280 两宽下切换与抽屉不遮挡画布工具条；
- 键盘能切换版本。

**依赖**：Task 19。

- [ ] 实现 → 通过 → 走查 → 提交

### Task 21：并集编译、改动清单差分、5.0 适配器

**Files**：
- 新建：`server/experiments/{union,diff,ptengine-v5}.ts`、`shared/experiments/diff.ts`
- 改：`server/landing-pages/{compile,publish,service}.ts`（有进行中或草稿实验时按并集编译 CSS / 图片 / 组件脚本 / 信标 trackKeys）、`server/integrations/ptengine/proxy.ts`（5.0 写接口：只允许服务端内部写；生成 `ts` / `traceId`）、`tests/helpers/fake-ptengine-backend.ts`（`assemble_experience` + status、`update_experience(_rates|_creatives)`、`publishEngageV4`、`pauseEngageV4`、`stopOtherVersionTraffic`、详情读回、`queryHarnessExperienceList`、报告 `data-query`）
- 视结论改 `package.json`（`@ptengine/inline-core` 精确版本）

**Produces**：
- 并集编译：原版成品里包含版本 B 用到的 class、图片、组件脚本。没有实验时恢复单版编译，产物逐字节与现在一致。
- 块级差分（`data-pt-id`）：
  - 内容不同 → `elementContent` replace（整块 outerHTML）；
  - 新块 → `elementContent` 按 before / after 插到邻居旁；
  - 删块 → `elementStyle display:none`；
  - 移动 → `elementMove`。
  - 只用 53–56 四类，selector 写 `[data-pt-id="…"]`。
  - 大小上限见 CP-10。
  - 人话摘要「首屏标语 旧 → 新」。
- 实现前先读公开 npm 包 `@ptengine/inline-core` 的 `toWireFormat`：能直接用、许可合适就引入；否则按实验调研 §5.1 的写法自己生成同样的线格式，并用该包的类型或夹具对照。结论写进提交说明。
- `ptengine-v5.ts` 把全部 5.0 调用收在这一个文件里：`assemble` / `status` / `updateRates` / `publish` / `pause` / `stopOthers` / `detail` / `list` / `report`。
  - 每次写之前先校验实验 id 属于该 sid（列表或详情），并且与 Kumi 实验资产记录一致（双重校验）。
  - 头部带 `ts` / `traceId`（CP-13）。
- 预览：`preview_inline_version` 签发预览 key，生成预览链接。

**测试**（`tests/experiments-diff.test.ts`、`tests/experiments-v5.test.ts`）：
- `union compile includes variant classes images scripts`
- `no experiment compiles byte-identical`
- `diff replace insert delete move to 53-56 only`
- `oversize block blocks publish`
- `human summary per changed block`
- `experiment id outside asset record rejected`
- `forged sid rejected`
- `ts and traceId generated`
- `adapter maps ptengine errors and reconnect`

**影响与走查**：没有实验时发布产物不变（回归测试）。

**依赖**：Task 19。检查点 CP-10、CP-13。

- [ ] 测试 → 实现 → 通过 → 提交

### Task 22：发布实验（可恢复编排 + 确认卡 + 目标）

**Files**：
- 新建：`server/experiments/publish.ts`
- 改：`server/experiments/{service,api,tools}.ts`（Agent 工具 `experiment_create` / `experiment_publish` 等，走 forced 确认）、`server/landing-pages/compile.ts`（挂着实验的页面在 head 最前面放追踪代码 + 防闪烁前提）、`src/features/experiments/{PublishCard,PublishProgress}.tsx`、`docs/CARDS.md`

**Produces**：
- 发布确认卡（人必须确认；Agent 发起的也不能自动确认）。卡上写明：页面会按两个版本的并集重新发布一次；实验在档案『…』发布，真实访客按设定比例分到两个版本；列出改了哪几块。
- 编排用后台任务 `lp_experiment_publish`，可恢复，逐步记阶段：
  1. 按并集重新部署页面；
  2. 生成改动清单；
  3. `assemble_experience` 建草稿（幂等键 = 资产 id + 版本修订号）；
  4. 回读校验改动条数；
  5. 绑定目标（CP-8）；
  6. 发布实验。
- 任一步失败都给出在哪一步、原因、「重试」。中途失败不留半成品：页面已重新部署但实验没发布时，页面照常显示原版；重试不会重复建草稿。
- 目标映射：页面转化目标（表单提交 / 指定 CTA 点击）映射为 `ptengine.track` 事件，兜底见 CP-8。
- 生效文案见 CP-11。

**测试**（`tests/experiments-publish.test.ts`、`tests/experiments-publish-cluster.test.ts`）：
- `publish requires confirmation and agent card never auto-confirms (solo)`
- `publish failure mid-way leaves original live and retry is idempotent`（每一步各注入一次失败）
- `assemble idempotency key prevents duplicate draft`
- `readback mismatch stops before publish`
- `goal falls back to existing conversion or blocks`
- `publish job resumes on other node and confirms once`（双实例）
- `profile reconnect blocks publish`
- `non-editor cannot publish`（越权）

**走查要点**：
- 确认卡与进度在两宽下完整可见；
- 失败重试路径用假后端逐步走一遍；
- 原主线对比：普通发布按钮不变。

**依赖**：Task 20、21。检查点 CP-8、CP-11。

- [ ] 测试 → 实现 → 通过 → 走查 → 提交

### Task 23：进行中——报告、判胜、日成绩、提醒、锁定、改流量 / 停止

**Files**：
- 新建：`server/experiments/{report,ontology}.ts`、`shared/experiments/winrule.ts`、`src/features/experiments/{RunningPanel.tsx,ExperimentView.tsx}`
- 改：`server/ontology/packs/ptengine.ts`（实验、实验版本、实验日成绩对象与关系）、`server/ontology/rules.ts`（「实验达到判胜条件」规则模板）、`src/features/landing-pages/publish/AddressSection.tsx`、`src/features/assets/OtherAssetPage.tsx`（实验资产详情）、`src/features/landing-pages/editor/*`（测试中的块两版都锁定）、`server/landing-pages/block-metrics.ts`（按 `engageConfig` 切版本）

**Produces**：
- 报告：读 `experience_abtest_report`。每个版本显示曝光人数、达成人数、达成率、提升、胜率；样本不足时显示「—」，并说明还差多少。判胜按 CP-12 的严格口径。判胜条件逐项显示进度（天数 3 / 7、达成 62 / 100、胜率 88% / 95%），并估计还需几天。
- 区块成绩按版本切，作为解释（「版本 B 的首屏流失率低 9 个点」）。
- 日成绩：可恢复的定时任务 `experiment_daily` 拉取，写进本体「实验日成绩」，写法与落地页日数据相同。
- 「实验达到判胜条件」提醒走已有规则机制，通知里直接给「推全版本 B」。
- 编辑器里测试中的块两版都锁定（「测试中 · 停止或推全后可改」），其余块照常可改，发布时两版一起变。
- 动作：改流量（确认卡）、停止（确认卡，走 `pauseEngageV4`）、在 Ptengine 打开报告（深链）。
- 资产库多「实验」类型筛选，实验详情与发布页小节是同一份视图。

**测试**（`tests/experiments-report.test.ts`）：
- `strict win rule thresholds`（UU 100、达成 30、天数、胜率逐项）
- `insufficient sample shows dash and remaining`
- `daily sync writes ontology and survives restart`
- `daily sync runs once across nodes`（双实例）
- `win reminder fires once`
- `locked blocks reject edits on both variants`
- `traffic change and stop require confirmation`
- `report hidden without page view`（越权）

**走查要点**：
- 进行中面板在两宽下完整；
- 锁定提示清楚；
- 原主线对比：没有实验时不出现。

**依赖**：Task 22。检查点 CP-12。

- [ ] 测试 → 实现 → 通过 → 走查 → 提交

### Task 24：推全写回源码、保留原版并结束、撤回、结论回流、删除

**Files**：
- 新建：`server/experiments/promote.ts`、`src/features/experiments/PromoteCard.tsx`
- 改：`server/experiments/{service,api,tools}.ts`、`server/landing-pages/{publish,compile}.ts`（结束后恢复单版编译、撤掉防闪烁）、`server/ontology/context/*`（实验结论背景记录：挂到页面、企划、诉求轴）、`server/plans/context.ts`（企划检索结论）、`src/features/experiments/*`

**Produces**：
- 推全确认卡写明三件事：版本 B 写成页面的一笔新修订并重新发布；Ptengine 里的实验结束；结论写进本体。
- 编排用后台任务 `lp_experiment_promote`，可恢复：
  1. 写修订（版本 B → 草稿，条件写）；
  2. 按单版重新发布；
  3. 结束实验（CP-9）；
  4. 写背景记录（「在 CICA 试用装首屏把价格诉求换成信赖诉求，胜率 97%，达成率 +12%」）。
- 结果：页面成品就是版本 B 的 HTML，再访问没有闪烁、没有 SDK 改动；实验状态「已推全」。
- 原版胜出或无差异时用「保留原版并结束」，同样写结论。
- 撤回：页面修订可撤回（= 再写一笔回到原版并重新发布）；实验不会重新开始。
- 删除实验：确认卡，不可逆；进行中的实验要先停止。
- 新的企划会话、落地页 AI 会话、Agent 提假设时，都能按页面或商品检索到这些结论。

**测试**（`tests/experiments-promote.test.ts`）：
- `promote writes revision republishes and ends experiment`
- `promote resumes after crash at each step`
- `promote card never auto-confirms (solo)`
- `keep original ends and records conclusion`
- `undo promote restores original without restarting experiment`
- `compile returns to single version after end`
- `conclusion retrievable in new plan session`
- `delete requires stop first`
- `concurrent promote executes once (two nodes)`

**走查要点**：
- 推全前后访问页面，确认成品与无闪烁；
- 撤回路径；
- 资产库「实验」筛选与本体对象可见。

**依赖**：Task 23。检查点 CP-9。

- [ ] 测试 → 实现 → 通过 → 走查 → 提交

### Task 25：第 3 期真实走查与验收

**Files**：`scripts/native-p3-walkthrough.mjs`、`docs/LAUNCH-CHECKLIST.md`

**Produces**：
- 按设计 §4.7 九条逐条验收：
  - 第 1、2、5、7、8、9 条在本地边缘 + 假 5.0 后端上完整验证，并在测试环境验证只读部分（实验列表、详情、报告形状）。
  - 第 3、4、6 条（真实分流、表单提交计入目标、推全后无 SDK 改动）需要在测试环境建并发布实验，还需要可达的客户域名。按 CP-14 申请授权：拿到授权就在测试环境用最小改动验证，并列出写过的项；拿不到授权或域名不可达时，记为上线前验收。
- LAUNCH-CHECKLIST 增补：CP-8 到 CP-13 的答复状态与要调的常量；5.0 接口寿命（PQ-17）；同页单实验限制；防闪烁对 LCP 的影响复核。
- 全量测试一次。问题修了再测。

**依赖**：Task 19–24。检查点 CP-8 到 CP-14。

- [ ] 走查 → 修 → 复测 → 全量测试 → 提交

---

## 收尾

### Task 26：文档、帮助站三语、全量测试、真实模型与测试环境复测、合并前总评审

**Files**：
- 文档：`README.md`、`docs/MODULES.md`（域名、区块数据、A/B 实验）、`docs/API.md`、`docs/DATABASE.md`（新表）、`docs/DEPLOY.md`（SaaS 区、KV、环境变量、本地云）、`docs/CARDS.md`、`docs/LAUNCH-CHECKLIST.md`、`.env.example`
- 帮助站：`help/src/content/docs/{zh,en,ja}/` 下按 `help/WRITING.md` 与 `help/coverage.yaml` 新增或更新文章：把落地页发到自己的域名、接入 Ptengine 后的一键初始化、编辑器里的区块数据与 AI 建议、用 A/B 测试验证改动并推全。理念先行，能力全覆盖，按真实问题逐篇读验收。
- 设计：`docs/superpowers/specs/2026-11-22-ptengine-native-design.md` §6（PQ 答复与验证结果）

**Produces**：
- 全量：`npm run check`、`npm run lint`、`npm test`、`npm run test:pg`、`npm run build`、帮助站构建。
- 真实模型（`~/.kumi-test-model.env`）+ 测试环境（`~/.kumi-ptengine-test.env`），按首次使用旅程跑通一次：导入档案 → 初始化清单 → 添加域名（本地假服务）→ 发布到域名 → 编辑器区块数据（测试账号已有数据的页面）→ AI 建议采用并撤回 → 新建 A/B → 发布（假后端；授权后用测试环境）→ 推全 → 新企划引用结论。有问题修了再跑，循环到通过。
- 稳定性矩阵：合并前后对同一组主线用例（建落地页、编辑、发布、看数据、导入档案）做对比，成功率不能下降。
- 合并前总评审：按「评审重点」六条与设计 §8 主线影响表逐项过一遍，并请一次独立评审（不带结论，只给代码与设计）。
- 写明还剩哪些上线前验收项，以及每项依赖哪个检查点。

**依赖**：Task 1–25。

- [ ] 文档 → 帮助站 → 全量测试 → 真实复测 → 修 → 总评审 → 提交
