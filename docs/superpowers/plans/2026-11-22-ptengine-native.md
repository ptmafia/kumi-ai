# Ptengine 原生（第 1–3、5 期）实施计划

> **给执行的代理**：必须配合 superpowers:subagent-driven-development（推荐）或 superpowers:executing-plans 逐个 Task 执行。步骤用复选框（`- [ ]`）跟踪。

**目标**：让 Kumi 成为 Ptengine 背后的 AI 能力。第 1 期：域名管理，导入档案后一键初始化。第 2 期：区块数据进编辑器、发布页、本体和企划，AI 读数据给出可撤回的改动。第 3 期：Kumi 落地页的 A/B 测试，只接 Ptengine 体验记录上的 A/B 层（名单内档案走 5.0、其余走 4.0），版本 B 是同一页的修订，推全时写回页面源码并停掉记录，结论进本体。第 5 期：站内触达——从本体人群或企划画像出发，AI 做弹窗 / 悬浮条，投到 Kumi 落地页和客户站，线索进 Kumi 表单、效果回本体。第 4 期（自定义应用迁移）暂缓，本计划不含。

> 修订（11-22）：依据 `2026-11-22-experience-vs-experiment.md` 重写第 3 期（Task 19–25），新增第 5 期（Task 26–33），收尾顺延为 Task 34。Task 1–18 未改。

**架构**：
- 域名是资产类型 `domain`，明细表 `domains`，认领表 `domain_claims`。
- 链路：客户 CNAME → Kumi 的 SaaS 区 → 现有分发 Worker（`sandbox/cloudflare-dispatch/worker.js`）→ KV 里的「主机 → 路径表」→ 已发布的 `lp-<slug>` 脚本（`server/engine/cloudflare-publish.ts publishStaticSite`）。
- 检测、证书、同步、对账一律走已有 `scheduled_jobs`（`server/engine/scheduler.ts`）。
- 区块数据经已有的 Ptengine 代理与档案凭证实时取数，不落库，跨节点缓存。
- A/B 测试是资产类型 `ab_test`（明细表 `ab_tests`）。版本 B 是同一落地页资产下的修订分支，草稿放对象存储。
- 站内触达是资产类型 `onsite_message`（明细表 `onsite_messages`），创意是落地页编辑器「弹窗画布」模式下的一份文档，发布时编译成 Ptengine 弹窗信封。
- Ptengine 体验记录的全部调用收在一个适配器 `server/integrations/ptengine/engage/`（5.0 / 4.0 两个实现，A/B 测试与站内触达共用），每条记录建时定代际。
- 所有写 Ptengine 的调用都是「服务端内部写」，不给前端和 Agent 经代理直接写。

**技术栈**：与主仓库相同（Node 22 / node:http / typeorm sqlite+pg / typebox / React 19 + Vite + Tailwind token / `@ptengine/lp-editor{,-core}` + jsdom / esbuild / workerd 本地边缘）。新增依赖只有 `tldts`（公共后缀，钉精确版本）。第 3 期视 Task 21 的结论决定是否引入 `@ptengine/inline-core`。

**依据**：
- 设计：`docs/superpowers/specs/2026-11-22-ptengine-native-design.md`（下称「设计」，含用户确认的 Q1–Q5）。
- 实现细节以三份调研为准：`2026-11-22-domains.md`（下称「域名调研」）、`2026-11-21-ptengine-heatmap-experience-insight.md`（下称「热图调研」）、`2026-11-21-ptengine-experience.md`（下称「实验调研」；其中把体验与 A/B 混为一谈的部分以 `2026-11-22-experience-vs-experiment.md`「区分调研」§4.4 的更正为准）。
- 静态稿：`~/Downloads/kumi-mockups/ptengine-native/`（index.html，p1-* / p2-* / p3-*（A/B 测试）/ p5-*（站内触达），`shots/` 下有 1440 / 1024 两宽）。实现要比静态稿完善：全状态、两宽、键盘。

---

## 全局约束

- **工作树**：`~/Downloads/kumi-native`，分支 `feat/ptengine-native`（基于 main `91d478b5`）。
- **提交**：`git commit -m "…" -- <精确文件路径…>`。新文件先 `git add <路径>`，写在同一条命令链里；pathspec 只写文件，不写目录；不 `git add -A`、不 stash、不 reset、不 push。提交结尾带 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。
- **不新增平行机制**：
  - 域名、A/B 测试、站内触达都是资产；后台工作是 `scheduled_jobs`；跨节点状态用 `server/cluster/*`；通知用 `server/assets/notifications.ts notify`；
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
  - Ptengine 测试账号默认只读。对测试环境的任何写操作（改档案采集域名、写区块配置、建 / 发布 / 停止 A/B 测试或站内触达）都要先到对应检查点拿到用户授权，只做最小改动，并在报告里列出。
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
- **测试量相称**：只测改过的路径。模型可见的改动做小对照（基线 / 修后各 2 次）。全量测试在每期验收与 Task 34 各跑一次。

## 评审重点

1. **悬空 CNAME 与抢注**：先通过 TXT 证明所有权的才占用主机名；7 天过期释放；从回收站恢复要重新检测。对应 Task 3 测试 `first ownership proof wins across workspaces`、`restore from trash rechecks claim`。
2. **路由不丢不串**：每次按库推导整份 KV 值，带版本写入；双实例下并发发布不丢路由；子资源按最长前缀匹配。对应 Task 4 测试 `concurrent publishes keep both routes (two nodes)`、`longest prefix with subresources`。
3. **代理越权**：
   - body 里的 sid 一律校验；对档案只有 view 的人不能触发写；
   - 体验记录按 id 写、Ptengine 不比对 sid，所以 Kumi 用自己的资产记录认归属（双重校验）；
   - 5.0 发布只对名单内档案调用，不绕过 Ptengine 灰度。
   - 对应 Task 6 / 12 / 21 的 `forged sid rejected`、`view-only profile cannot trigger write`、`engage id outside asset record rejected`、`v5 publish refused for unlisted sid`。
4. **Agent 永不自动确认对外动作**：发到域名；A/B 测试的发布、改运行中流量、停止、推全、删除；站内触达的发布、改人群 / 页面、更新投放、停止、删除——都是 forced 确认卡。对应 Task 9 / 22 / 24 / 29 测试 `… never auto-confirm (solo)`。
5. **不留半成品**：A/B 测试发布中途失败时，页面照常显示原版，草稿可重试，幂等键不重复建记录。推全的「写回修订并重新部署 → 过渡 → 等生效 → 停记录 → 写结论」每一步都可恢复，过渡窗口新块不重复。站内触达回读不一致不发布。对应 Task 22 / 24 / 29 测试 `publish failure mid-way leaves original live and retry is idempotent`、`promote resumes after crash at each step`、`promoted build hides duplicate data-pt-id and next publish drops it`、`readback mismatch blocks publish`。
6. **原有主线步数不变**：每个界面任务的走查报告都要附原主线对比（设计 §8 表；第 5 期见设计 §9.15）。
7. **叫法不混**：A/B 测试界面不出现「实验 / 体验」；站内触达界面不出现「体验 / 个性化」。对应 Task 20 测试 `copy never says experiment` 与 Task 30 走查。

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
| CP-8（PQ-12） | A/B 测试目标能否用 Kumi 自定义事件 | 22 | 信标在 `window.ptengine` 存在时同时调 `ptengine.track`（Task 12 已做）。目标优先绑这个事件；读不到这个事件时（目标列表里还没出现），退到让人从档案已有的转化目标里选（只读列表）。两者都没有就阻止发布并说明原因 | 答复；或经用户授权在测试环境建一个目标验证 |
| CP-9（PQ-13） | 5.0 上 `stopOtherVersionTraffic` / 停测能否用 | 24、32 | 推全 = 写回修订并重新部署 → `stopOtherVersionTraffic` 过渡（5.0 不可用时跳过）→ 等生效 → `pauseEngageV4`。Kumi 资产自己记「已推全 / 已结束」。站内触达的「保留胜者继续投放」在 5.0 不可用时先只支持 4.0 记录 | 答复后去掉跳过分支 |
| CP-10（PQ-14） | 改动清单兼容与大小上限 | 21 | 只用 53–56 四类。单块 outerHTML 设上限（默认 64KB）、整份清单设上限（默认 512KB），发布前检查超限就阻止并说明 | 答复后调上限 |
| CP-11（PQ-15） | 发布生效延迟、同页多个测试冲突 | 22、23、24 | 同一页同时只允许一个进行中或草稿的 A/B 测试；生效文案写「通常几分钟内生效」；推全等生效常量默认 5 分钟 | 答复后改常量 |
| CP-12（PQ-16） | 判胜口径 | 23 | 用 Kumi 自己实现的严格口径（照 Ptengine 前端 `winnerRule.ts`：胜率 ≥ 设定值、每版 UU ≥ 100、每版达成 ≥ 30、天数 ≥ 设定值），算在原始报告上 | 答复后对齐 |
| CP-13（PQ-17、PQ-18） | 5.0 接口寿命；`ts` / `traceId` 怎么带 | 21 | 代理为 5.0 请求生成 `ts`（毫秒）与 `traceId`（uuid）；全部调用收在 `server/integrations/ptengine/engage/` 适配器（v5 实现） | 答复后调整适配器 |
| CP-14 | 测试环境写授权 | 11、18、25、33 | 写操作（改档案采集域名、写区块配置、建 / 发布 / 停止 A/B 测试或站内触达）先在假后端走全链路；每期真实走查前向用户申请最小写授权，并列出要写的项 | 用户授权 |
| CP-15（PQ-19） | 5.0 发布名单（前端门控，后端不校验） | 19、21、22 | `PTENGINE_V5_PUBLISH_SIDS` 默认空 → 所有档案走 4.0 `createEngageV4`（INLINE、`isABTest: true`）；适配器拒绝对名单外 sid 调 5.0 发布；`PTENGINE_ABTEST_V4` 关闭时前提检查给「这个档案还不能发布 A/B 测试」 | Ptengine 把试点档案加进名单 → 同步配置；或答复「4.0 不可以」→ 关 `PTENGINE_ABTEST_V4` |
| CP-16（PQ-20） | 5.0 记录老界面不可见 | 23 | 「在 Ptengine 打开报告」：v4 记录都显示；v5 记录不显示（Task 33 修正：新界面 Experience 区按邮箱白名单放行、生产只有 @ptmind.com，原先「按 CP-5 探测结果显示」对客户是 404） | 答复「对外开放」后加回 |
| CP-17（PQ-21） | LPO 整页边缘分流 | — | 不做；只记录答复 | 答复后另起设计 |
| CP-18（PQ-22） | 5.0 不能建纯投放；4.0 记录的报告读法 | 26、29、31 | 站内触达 v1 走 4.0 `createEngageV4`（POPUP / STICKY_BAR、`isABTest: false`），报告读 4.0 施策报告；5.0 实现写好、开关 `PTENGINE_ONSITE_V5` 默认关；不用「对照组 0%」冒充纯投放 | 答复 + 测试环境验证 → 打开开关 |
| CP-19（PQ-23） | 5.0 弹窗发布名单、`features.POPUP` | 29 | 同 CP-18，走 4.0 | 开放后随 CP-18 一起切 |
| CP-20（PQ-24） | 版本级人群不下发 | 28 | 一个画像一条；企划里批量建 | 下发后再评估「一条多画像」 |
| CP-21（PQ-25） | 信封 / lp-editor 版本 / 大小上限 / 4.0 预览 | 27、29 | Kumi 生成与 4.0 可视化编辑器同形的信封（不带编辑器源文档），夹具对照 Ptengine `creative-popup.adapter.ts`；弹窗与悬浮条都按编辑器产物落（popup + stickyMode float）；大小上限常量 128KB；发布前只给画布预览。5.0 附的 `widgetLayout` 里图片已是 Kumi 公开地址，Kumi 表单是 Kumi 的库组件 `kumi-form`——Ptengine 弹窗编辑器打开时画缺失占位（投放用的 html 里是表单页 iframe，不受影响），答复时一并确认 | 答复或测试环境验证后改常量、加网站预览 |
| CP-22（PQ-25 之 iframe） | SDK 弹窗能否承载 iframe（Kumi 表单） | 27、31 | 编辑器同时提供「按钮 → 表单页 / 落地页表单区」；iframe 方案在测试环境验证通过前，发布前检查提示 | 授权后测试环境验证 |
| CP-23（PQ-26） | 读 Ptengine 原生弹窗表单与自动推送 | 31 | v1 只用 Kumi 表单，线索直接进 Kumi，不读 Ptengine 表单 | 以后要支持「在 Ptengine 里做的弹窗」时再接 |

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
- `platformDomainsConfig()`：`CF_SAAS_ZONE_ID`、`CF_SAAS_CNAME_TARGET`、`CF_EDGE_KV_NAMESPACE_ID` 加应用发布配置，缺一项就返回 undefined（域名功能整体不显示）。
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
  - 在真实 SaaS 区开 Cloudflare for SaaS、fallback origin、CNAME 目标、`*/*` 路由、KV 命名空间绑定 `EDGE_KV`、API 令牌加三项权限；
  - 环境变量 `CF_SAAS_ZONE_ID` / `CF_SAAS_CNAME_TARGET` / `CF_EDGE_KV_NAMESPACE_ID`；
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

## 第 3 期：A/B 测试（Kumi 落地页，接 Ptengine 体验记录上的 A/B 层）

> 修订（11-22）：按设计 §4（依据 `2026-11-22-experience-vs-experiment.md`）重写本期 Task 19–25。只接 A/B 层：资产 `ab_test`、界面叫「A/B 测试」、设置里没有受众、推全 = 写回修订并重新部署 → `stopOtherVersionTraffic` 过渡 → `pauseEngageV4` 停掉体验记录；名单内档案走 5.0，名单外走 4.0。界面文案不出现「Experience / 体验 / 实验」。

### Task 19：A/B 测试资产、版本 B（同页修订分支）与前提检查

**Files**：
- 新建：`server/abtests/{service,variant,prereq,api}.ts`、`shared/abtests/{schema,api}.ts`
- 新迁移：`ab_tests`（id = 资产 id、workspaceId、pageId、profileAssetId、sid、engageId、engageVersion `v5|v4`、status、variantDraftSha、variantDraftRev、baseVersion、settings、idemKey、阶段与错误、时间戳）
- 改：`server/assets/{codecs,repo,api,hooks}.ts`（资产类型 `ab_test`，类型名「A/B 测试」，可见范围跟随页面）、`src/features/assets/{assetIcon,library}.ts`、`server/landing-pages/adapter.ts`（读写带 `variant: "b"`）、`server/modules/{adapter,revisions,tools}.ts`、`server/config.ts` + `.env.example`（`PTENGINE_V5_PUBLISH_SIDS`，默认空；`PTENGINE_ABTEST_V4`，默认开）、`docs/API.md`

**Produces**：
- `createAbTest(ctx, pageId, { from?: suggestion })`：版本 B 草稿从线上版复制，存对象存储。同一页同时只允许一个进行中或草稿的测试（CP-11）。
- `abTestPrereq(ctx, pageId)` 按顺序给出第一个不满足的原因码与对应动作（设计 §4.1）：
  1. 页面不在档案域名上 / 没绑档案 / 等待登记（复用 `analysisState`）；
  2. 档案需要重新连接；
  3. 套餐不含 A/B（`useCampaignAbTest`；读不到时按 Ptengine 返回的错误映射）；
  4. 档案不能发布：sid 在 `PTENGINE_V5_PUBLISH_SIDS` → `v5`；不在且 `PTENGINE_ABTEST_V4` 开 → `v4`；都不行 → `abtest_profile_cannot_publish`。
  - 结果里带 `engageVersion`，建测试时写进行，之后不变。
- 版本 B 的编辑走 `ModuleAdapter`，`part` 带 `variant: "b"`，条件写在 `variantDraftRev` 上。版本 B 只能改块的内容、增删块、移动块；改 SEO、代码标签、页面设置、字体时返回明确错误（两版共用）。修订进 `module_revisions`，可撤回。
- 设置：名称与假设（AI 按改动预填）、流量（合计必须 100%）、目标、判胜条件（默认每版至少 100 次达成、至少 7 天、胜率 ≥ 95%）、防闪烁（默认开）。**没有受众字段**（schema 里不存在；Ptengine 侧固定写「全部访客」）。改草稿设置不影响访客，直接执行。
- 状态：`draft → publishing → running → promoting → promoted | kept | stopped`，阶段与错误记在行上。
- 「B 改了」的块清单（按 `data-pt-id` 对比）。

**测试**（`tests/abtests-variant.test.ts`）：
- `variant edits never touch original draft`
- `shared settings rejected on variant`
- `variant stale rev rejected`
- `variant revision undoable`
- `one active ab test per page`
- `prereq order and actions`（Kumi 地址、没绑档案、等待登记、需要重新连接、套餐不含、不能发布）
- `engage version v5 for listed sid else v4 else blocked`
- `settings schema has no audience`
- `ab test visibility follows page`（越权：看不到页面就看不到测试）
- `trash and purge ab test asset`
- `changed blocks by data-pt-id`

**影响与走查**：没有测试时编辑器与发布完全不变（回归跑 `tests/landing-pages-*`、`tests/modules-*`）。

**依赖**：Task 11（第 1 期验收完成）。区块数据只是解释层，不是硬依赖。检查点 CP-11、CP-15。

- [ ] 测试 → 实现 → 通过 → 提交

### Task 20：编辑器里的版本 B 与测试设置界面

**Files**：
- 新建：`src/features/abtests/{api.ts,VariantSwitch.tsx,AbTestSettingsDrawer.tsx,NewAbTestEntry.tsx,PrereqDialog.tsx,model.ts}`
- 改：`src/features/landing-pages/editor/{TopBar,LandingPageEditorPage,left/*,inspector/*}.tsx`、`src/features/landing-pages/publish/AddressSection.tsx`（「A/B 测试」小节）、`src/features/landing-pages/editor/data/*`（AI 建议上的「做成 A/B 测试」）、`shared/i18n/locales/{en,ja}/abtests.ts`

**Produces**：
- 三处入口：发布页「地址与版本」里的「A/B 测试」小节；编辑器顶栏「⋯ → 新建 A/B 测试」；第 2 期 AI 建议上的「做成 A/B 测试」（版本 B 预填该建议的改动）。
- 前提不满足时入口仍在，点开 `PrereqDialog` 说明原因并给同一个按钮；「这个档案还不能发布 A/B 测试」写明原因。
- 有测试时顶栏出现「原版 | 版本 B」切换。图层和画布上的改动块标「B 改了」。在版本 B 里尝试改共用项时就地说明。
- 设置抽屉（编辑器右侧，不跳页）：名称与假设、流量滑杆（合计 100%）、目标、判胜条件、防闪烁；只读一行「对象：全部访客」；档案一行（由域名推出）。
- 发布前检查：版本 B 没有改动、没有目标、流量合计不是 100%、档案需要重新连接、档案不能发布时阻止；其余只提醒。
- 界面文案全部用「A/B 测试 / 测试」，不出现「实验 / 体验」。

**测试**（纯函数）：
- `traffic must sum to 100`
- `pre-publish checks block vs warn`
- `entry reason to action`
- `copy never says experiment`（扫描本模块中文文案与英日译文）

**走查要点**：
- 原主线对比：没有测试时顶栏与发布页不变；
- 1440 / 1280 两宽下切换与抽屉不遮挡画布工具条；
- 键盘能切换版本。

**依赖**：Task 19。

- [ ] 实现 → 通过 → 走查 → 提交

### Task 21：并集编译、改动清单差分、体验记录适配器（5.0 / 4.0）

**Files**：
- 新建：`server/abtests/{union,diff}.ts`、`shared/abtests/diff.ts`、`server/integrations/ptengine/engage/{index,v5,v4}.ts`（同一组方法两个实现，第 5 期复用）
- 改：`server/landing-pages/{compile,publish,service}.ts`（有进行中或草稿测试时按并集编译 CSS / 图片 / 组件脚本 / 信标 trackKeys）、`server/integrations/ptengine/proxy.ts`（体验记录写接口：只允许服务端内部写；5.0 生成 `ts` / `traceId`）、`tests/helpers/fake-ptengine-backend.ts`（5.0：`assemble_experience` + status、`update_experience(_rates|_creatives)`、`publishEngageV4`、`pauseEngageV4`、`stopOtherVersionTraffic`、详情读回、`queryHarnessExperienceList`、data-query 报告；4.0：`createEngageV4`、`updateEngageV4`、`getEngageV4`、4.0 A/B 分析）
- 视结论改 `package.json`（`@ptengine/inline-core` 精确版本）

**Produces**：
- 并集编译：原版成品里包含版本 B 用到的 class、图片、组件脚本。没有测试时恢复单版编译，产物逐字节与现在一致。
- 块级差分（`data-pt-id`）：内容不同 → `elementContent` replace；新块 → `elementContent` 按 before / after 插到邻居旁；删块 → `elementStyle display:none`；移动 → `elementMove`。只用 53–56 四类，selector 写 `[data-pt-id="…"]`；大小上限见 CP-10；人话摘要「首屏标语 旧 → 新」。
- 实现前先读公开 npm 包 `@ptengine/inline-core` 的 `toWireFormat`：能直接用、许可合适就引入；否则按实验调研 §5.1 的写法自己生成同样的线格式，并用该包的类型或夹具对照。结论写进提交说明。
- 体验记录适配器 `engage/index.ts`：`create` / `status` / `updateRates` / `publish` / `pause` / `stopOthers` / `detail` / `list` / `abReport`（第 5 期再加 `deliveryReport`），按行上的 `engageVersion` 分派到 `v5.ts` / `v4.ts`：
  - v5：INLINE、对照组 + 版本 B，头部带 `ts` / `traceId`（CP-13）；
  - v4：`createEngageV4`（INLINE、`isABTest: true`、`engage_version='4.0'`，入参 gzip + base64），报告读 4.0 A/B 分析；
  - 每次写之前先校验记录 id 属于该 sid（列表或详情），并且与 Kumi 资产记录一致（双重校验）；
  - 不对 `PTENGINE_V5_PUBLISH_SIDS` 以外的 sid 调 5.0 发布（适配器内再检查一次）。
- 预览：v5 `preview_inline_version` 签发预览 key；v4 用 4.0 预览参数；生成预览链接。

**测试**（`tests/abtests-diff.test.ts`、`tests/ptengine-engage-adapter.test.ts`）：
- `union compile includes variant classes images scripts`
- `no ab test compiles byte-identical`
- `diff replace insert delete move to 53-56 only`
- `oversize block blocks publish`
- `human summary per changed block`
- `engage id outside asset record rejected`
- `forged sid rejected`
- `v5 publish refused for unlisted sid`
- `v4 payload gzip base64 roundtrip`
- `ts and traceId generated for v5`
- `adapter maps ptengine errors and reconnect`（两代各一）

**影响与走查**：没有测试时发布产物不变（回归测试）。

**依赖**：Task 19。检查点 CP-10、CP-13、CP-15。

- [ ] 测试 → 实现 → 通过 → 提交

### Task 22：发布 A/B 测试（可恢复编排 + 确认卡 + 目标）

**Files**：
- 新建：`server/abtests/publish.ts`
- 改：`server/abtests/{service,api,tools}.ts`（Agent 工具 `abtest_create` / `abtest_publish` 等，走 forced 确认）、`server/landing-pages/compile.ts`（挂着测试的页面在 head 最前面放追踪代码 + 防闪烁前提）、`src/features/abtests/{PublishCard,PublishProgress}.tsx`、`docs/CARDS.md`

**Produces**：
- 发布确认卡（人必须确认；Agent 发起的也不能自动确认）：页面会按两个版本的并集重新发布一次；A/B 测试在档案『…』发布，真实访客按设定比例分到两个版本；列出改了哪几块。
- 编排用后台任务 `lp_abtest_publish`，可恢复，逐步记阶段：
  1. 按并集重新部署页面；
  2. 生成改动清单；
  3. 建体验记录草稿（幂等键 = 资产 id + 版本修订号；代际按行上的 `engageVersion`）；
  4. 回读校验改动条数；
  5. 绑定目标（CP-8）；
  6. 发布。
- 任一步失败都给出在哪一步、原因、「重试」。中途失败不留半成品：页面已重新部署但测试没发布时，页面照常显示原版；重试不会重复建草稿。「放弃发布」= 删掉 Ptengine 里的草稿（如已建）并把页面恢复为单版编译。
- 目标映射：页面转化目标（表单提交 / 指定 CTA 点击）映射为 `ptengine.track` 事件，兜底见 CP-8。生效文案见 CP-11。

**测试**（`tests/abtests-publish.test.ts`、`tests/abtests-publish-cluster.test.ts`）：
- `publish requires confirmation and agent card never auto-confirms (solo)`
- `publish failure mid-way leaves original live and retry is idempotent`（每一步各注入一次失败，两代各跑一遍）
- `idempotency key prevents duplicate draft`
- `readback mismatch stops before publish`
- `goal falls back to existing conversion or blocks`
- `publish job resumes on other node and confirms once`（双实例）
- `profile reconnect blocks publish`
- `non-editor cannot publish`（越权）

**走查要点**：确认卡与进度在两宽下完整可见；失败重试路径用假后端逐步走一遍；原主线对比：普通发布按钮不变。

**依赖**：Task 20、21。检查点 CP-8、CP-11、CP-15。

- [ ] 测试 → 实现 → 通过 → 走查 → 提交

### Task 23：进行中——报告、判胜、日成绩、提醒、锁定、改流量 / 停止

**Files**：
- 新建：`server/abtests/{report,ontology}.ts`、`shared/abtests/winrule.ts`、`src/features/abtests/{RunningPanel.tsx,AbTestView.tsx}`
- 改：`server/ontology/packs/ptengine.ts`（「A/B 测试」「测试版本」「测试日成绩」对象与关系）、`server/ontology/rules.ts`（「A/B 测试判出胜者」规则模板）、`src/features/landing-pages/publish/AddressSection.tsx`、`src/features/assets/OtherAssetPage.tsx`（A/B 测试资产详情）、`src/features/landing-pages/editor/*`（测试中的块两版都锁定）、`server/landing-pages/block-metrics.ts`（按版本切）

**Produces**：
- 报告只读 A/B 层：v5 读 `experience_abtest_report`，v4 读 4.0 A/B 分析（适配器 `abReport`）；**不读** `experience_report`。每个版本显示曝光人数、达成人数、达成率、提升、胜率；样本不足时显示「—」并说明还差多少。判胜按 CP-12 的严格口径。判胜条件逐项显示进度，并估计还需几天。
- 区块成绩按版本切，作为解释（「版本 B 的首屏流失率低 9 个点」）。
- 日成绩：可恢复的定时任务 `abtest_daily` 拉取，写进本体「测试日成绩」，写法与落地页日数据相同。
- 「A/B 测试判出胜者」提醒走已有规则机制，通知里直接给「推全版本 B」。
- 编辑器里测试中的块两版都锁定（「测试中 · 停止或推全后可改」），其余块照常可改，发布时两版一起变。
- 动作：改流量（确认卡）、停止（确认卡：`pauseEngageV4` → 页面恢复单版编译重新部署 → 可选记结论「未判出胜者」）、在 Ptengine 打开报告（v4 都显示；v5 只对开了 5.0 模块的账号显示，CP-16）。
- 资产库多「A/B 测试」类型筛选，测试详情与发布页小节是同一份视图。

**测试**（`tests/abtests-report.test.ts`）：
- `strict win rule thresholds`（UU 100、达成 30、天数、胜率逐项）
- `insufficient sample shows dash and remaining`
- `report reads abtest scenario only`（不调 `experience_report`）
- `daily sync writes ontology and survives restart`
- `daily sync runs once across nodes`（双实例）
- `win reminder fires once`
- `locked blocks reject edits on both variants`
- `traffic change and stop require confirmation`
- `open-in-ptengine visibility by engage version`
- `report hidden without page view`（越权）

**走查要点**：进行中面板在两宽下完整；锁定提示清楚；原主线对比：没有测试时不出现。

**依赖**：Task 22。检查点 CP-12、CP-16。

- [ ] 测试 → 实现 → 通过 → 走查 → 提交

### Task 24：推全（写回 → 重新部署 → 过渡 → 停记录）、保留原版并结束、撤回、结论回流、删除

**Files**：
- 新建：`server/abtests/promote.ts`、`src/features/abtests/PromoteCard.tsx`
- 改：`server/abtests/{service,api,tools}.ts`、`server/landing-pages/{publish,compile}.ts`（结束后恢复单版编译、撤掉防闪烁；推全那一版带去重样式）、`server/ontology/context/*`（测试结论背景记录：挂到页面、企划、诉求轴）、`server/plans/context.ts`（企划检索结论）、`src/features/abtests/*`

**Produces**：
- 推全确认卡写明三件事：版本 B 写成页面的新修订并重新发布；Ptengine 里这个测试停止投放；结论写进本体。
- 编排用后台任务 `lp_abtest_promote`，可恢复（设计 §4.4）：
  1. 写修订（版本 B → 草稿，条件写）并按单版重新部署，成品带去重样式（同一 `data-pt-id` 的第二个块隐藏）；
  2. 过渡：`stopOtherVersionTraffic`（版本 B 100%）；5.0 上不可用时跳过（CP-9）；
  3. 等新成品生效：回读线上 HTML 带新修订号，再等生效常量（默认 5 分钟，CP-11）；
  4. `pauseEngageV4` 停掉体验记录，回读状态为停止；
  5. 写背景记录（「在 CICA 试用装首屏把价格诉求换成信赖诉求，胜率 97%，达成率 +12%」）。
- 不用「停测」（关 A/B 保留 B）：那会让 SDK 一直把 B 的改动叠在已经是 B 的页面上。
- 结果：页面成品就是版本 B 的 HTML，再访问没有闪烁、没有 SDK 改动；测试状态「已推全」。下一次任何发布不再带去重样式。
- 原版胜出或无差异时用「保留原版并结束」（`pauseEngageV4` → 单版重新部署 → 结论）。
- 撤回：页面修订可撤回（= 再写一笔回到原版并重新发布）；测试不会重新开始。
- 删除测试：确认卡，不可逆；进行中的测试要先停止。
- 新的企划会话、落地页 AI 会话、Agent 提假设时，都能按页面、商品或诉求轴检索到这些结论。

**测试**（`tests/abtests-promote.test.ts`）：
- `promote writes revision redeploys transitions then pauses record`（检查调用顺序）
- `promote resumes after crash at each step`
- `promote skips transition when stopOthers unsupported`
- `promoted build hides duplicate data-pt-id and next publish drops it`
- `promote card never auto-confirms (solo)`
- `keep original pauses and records conclusion`
- `undo promote restores original without restarting test`
- `compile returns to single version after end`
- `conclusion retrievable in new plan session`
- `delete requires stop first`
- `concurrent promote executes once (two nodes)`

**走查要点**：推全前后访问页面，确认成品与无闪烁、新块不重复；撤回路径；资产库「A/B 测试」筛选与本体对象可见。

**依赖**：Task 23。检查点 CP-9、CP-11。

- [ ] 测试 → 实现 → 通过 → 走查 → 提交

### Task 25：第 3 期真实走查与验收

**Files**：`scripts/native-p3-walkthrough.mjs`、`docs/LAUNCH-CHECKLIST.md`

**Produces**：
- 按设计 §4.8 十条逐条验收：
  - 第 1、2、5、7、8、9、10 条在本地边缘 + 假 5.0 / 4.0 后端上完整验证，并在测试环境验证只读部分（体验记录列表、详情、A/B 报告形状，两代各一）。
  - 第 3、4、6 条（真实分流、表单提交计入目标、推全后记录停止且 SDK 不再下发）需要在测试环境建并发布测试，还需要可达的客户域名。按 CP-14 申请授权：拿到授权就在测试环境用最小改动验证（默认走 4.0；名单内档案再走一次 5.0），并列出写过的项；拿不到授权或域名不可达时，记为上线前验收。
- LAUNCH-CHECKLIST 增补：CP-8 到 CP-13、CP-15、CP-16 的答复状态与要调的常量；`PTENGINE_V5_PUBLISH_SIDS` 与 Ptengine 名单同步的负责人；5.0 接口寿命（PQ-17）；同页单测试限制；防闪烁对 LCP 的影响复核。
- 全量测试一次。问题修了再测。

**依赖**：Task 19–24。检查点 CP-8 到 CP-16。

- [ ] 走查 → 修 → 复测 → 全量测试 → 提交

---

## 第 5 期：站内触达（Ptengine 体验的投放能力）

> 按设计 §9。与第 4 期无依赖。可选 A/B 复用第 3 期（Task 32 依赖 Task 21–24），其余只依赖第 1 期。v1 用 4.0 接口（CP-18 / CP-19），弹窗表单只用 Kumi 表单（CP-22）。叫法以设计 Q6 为准（中「站内触达」/ 日「Web接客」/ 英「On-site messaging」；形式「弹窗 / 悬浮条」），用户若改叫法只改文案表。

### Task 26：站内触达资产、数据地基与前提

**Files**：
- 新建：`server/onsite/{service,prereq,api}.ts`、`shared/onsite/{schema,api}.ts`
- 新迁移：`onsite_messages`（id = 资产 id、workspaceId、profileAssetId、sid、engageId、engageVersion、form `popup|sticky_bar`（形式；不叫 kind，免得与资产类型混淆）、status、creativeSha、creativeRev、rules（JSON）、audience（来源 + 引用）、personaRef、pageRefs、publishedRev、idemKey、阶段与错误、时间戳）
- 改：`server/assets/{codecs,repo,api,hooks}.ts`（资产类型 `onsite_message`，类型名「站内触达」，默认工作空间可见，进回收站）、`src/features/assets/{assetIcon,library}.ts`、`src/app/assetRoute.ts`、`server/config.ts` + `.env.example`（`PTENGINE_ONSITE_V5`，默认关）、`docs/API.md`、`docs/DATABASE.md`

**Produces**：
- `createOnsiteDraft(ctx, { start: "segment" | "persona" | "sentence", ref?, target: { pageId } | { url } })`：建草稿资产（不调 Ptengine）。
- 档案归属：由页面所在域名或客户站网址推出（`coveredBy`）；推不出时要求选择；一条属于且只属于一个档案。
- `onsitePrereq(ctx, draft)`：档案连接、套餐能力（`campaigns`、`useCampaignUserGroupAndSession`、`useCampaignJSTrigger`、`useCampaignAbTest`，读不到时按 Ptengine 返回的错误映射）、Kumi 页在档案域名上（复用 `analysisState`）、客户站追踪代码（Task 28）、主机名在采集范围。每项给原因码与动作。
- 状态：`draft → publishing → scheduled | live → updating → stopped`，阶段与错误记在行上。转移表（`shared/onsite/schema.ts ONSITE_TRANSITIONS`）：draft→publishing；publishing→scheduled | live | draft（第一次发布没建成）| stopped（停止后重新开始又没发成）；scheduled→live | updating | stopped；live→updating | stopped；updating→live | scheduled；stopped→publishing。

**测试**（`tests/onsite-model.test.ts`）：
- `draft from segment persona sentence`
- `profile derived from page domain or url`
- `prereq reasons and actions`
- `package capability gates`
- `visibility and trash`（越权）
- `purge clears row`
- db-entities 表数

**影响与走查**：没有界面。资产库「类型」筛选此时还不出现「站内触达」，由 Task 30 接上。

**依赖**：Task 11。检查点 CP-18。

- [ ] 测试 → 实现 → 通过 → 提交

### Task 27：创意——弹窗画布、编译成弹窗信封、AI 生成

**Files**：
- 新建：`server/onsite/{creative,envelope}.ts`、`shared/onsite/creative.ts`、`server/engine/builtin-skills/onsite-messaging/**`（按需加载的技能：创意与规则的写法、文案依据）
- 改：`server/landing-pages/{compile,components}.ts`（编译链支持「弹窗 / 悬浮条」文档：只允许弹窗组件集、必有关闭按钮）、`server/modules/{adapter,revisions,tools}.ts`（站内触达作为一种模块文档，修订可撤回）、`src/features/landing-pages/editor/{LandingPageEditorPage,PreviewPane,TopBar,InsertMenu}.tsx`（`mode: "onsite"`：画布底图、真实尺寸、PC / 手机、遮罩开关、组件面板收窄）、`src/features/landing-pages/editor/kumiFormComponent.ts`（弹窗里发布为 iframe）

**Produces**：
- 弹窗画布：底图 = Kumi 页实时预览或客户站截图（AssetFrame）；弹窗（居中 / 右下角）与悬浮条（顶部 / 底部）按真实尺寸叠放。
- 组件集：标题、正文、图片、按钮（链接 / 关闭 / 跳到页面某块）、优惠码、Kumi 表单、关闭按钮（必有，删除被拒）。设计规范自动套用。
- 编译：成品 HTML / CSS（同一条编译链、样式子集化）→ `PopupLayout` 信封（`widgetNodes{html, css, commonStyle}` + `widgetSettings` 位置 / 遮罩 / 悬浮条模式；`PTENGINE_ONSITE_V5` 开时附 `widgetLayout`）。信封形状对照 Ptengine `creative-popup.adapter.ts` 写夹具测试。
- 发布前检查：信封大小上限（CP-21 常量，默认 128KB）、图片用 Kumi 公开地址、无自定义脚本、必有关闭按钮、文字对比度（复用页面体检规则）、手机端不允许全屏遮罩弹窗。
- Kumi 表单组件在弹窗里发布为 iframe（表单内嵌地址带 `onsite=<资产 id>`）；CP-22 未验证 iframe 前，编辑器里同时提供「按钮 → 打开表单页 / 跳到落地页表单区」并在检查里提示。
- AI：新建时一次产出创意 + 规则建议 + 一句依据（引用本体人群规模、画像 JTBD、定性背景）；编辑时同一个 AI 面板改文案、出三版、按画像换语气；采用 = 一笔可撤回修订。面板顶部固定一行依据。

**测试**（`tests/onsite-creative.test.ts`，假模型）：
- `envelope shape matches ptengine adapter fixture`
- `close button required`
- `component set restricted in onsite mode`
- `oversize envelope blocks publish`
- `mobile fullscreen mask rejected`
- `kumi form compiles to iframe with onsite id`
- `ai draft cites ontology evidence`（假模型：依据字段必须引用真实对象 id）
- `creative revision undoable`
- 提示词预算测试（技能按需加载，不进系统提示）
- 模型可见改动的小对照：真实模型基线 / 修后各 2 次

**走查要点**：
- 原主线对比：落地页编辑器在非 onsite 模式下完全不变；
- 1440 / 1280 两宽下弹窗与悬浮条不被工具条遮挡；
- 键盘可选中弹窗内组件、`Esc` 退出选择。

**依赖**：Task 26。检查点 CP-21、CP-22。

- [ ] 测试 → 实现 → 通过 → 走查 → 提交

### Task 28：人群与投放规则（本体人群 / 企划画像 / 条件人群；页面、出现时机、频次、排期；客户站检测）

**Files**：
- 新建：`server/onsite/{audience,rules,sitecheck}.ts`、`shared/onsite/rules.ts`
- 改：`server/ontology/{segments,objects}.ts`（列出某档案的人群对象与规模，只读）、`server/plans/{adapter,context}.ts`（画像 ↔ 人群关联的读写，可撤回）、`server/integrations/ptengine/profiles.ts`（读档案分群列表，只读）、`server/network.ts` 调用方（`safeFetch` 抓客户站）

**Produces**：
- 人群四种来源 → Ptengine 字段（设计 §9.7）：本体人群 → `USER_GROUP`；画像 → 已关联人群或 AI 推荐 1–3 个（附依据）/ 生成条件人群，采用后回写画像关联；条件人群 → `CONDITION`（只允许新访客 / 回访、来源 / UTM、着陆页、设备、国家 / 地区）；全部访客。
- 一个画像一条（CP-20）；`createForPersonas(planId, personas[])` 批量建草稿，共用页面与出现时机。
- 规则（设计 §9.8）：页面（Kumi 页 → 精确地址规则，页面换地址后自动更新；客户站 → 等于 / 包含 / 开头是 + 排除）、出现时机（秒 / 滚动 / 想离开（手机自动换停留）/ 无操作 / 页面事件）、收起、频次、排期（档案时区）、设备、可选目标。翻译成 Ptengine 字段的纯函数，两代共用。
- 冲突检查：同页同人群已有投放中的弹窗 → 提醒；同页同位置两条悬浮条 → 阻止。
- 客户站检测：`safeFetch` 抓一次网址，找 `js.ptengine.{jp|com}/<sid>.js`；找到 / 找不到 /「我已通过标签管理器安装」三态记在行上；发布 24 小时后没有曝光时提醒（Task 31 的日同步里判断）。

**测试**（`tests/onsite-rules.test.ts`）：
- `segment maps to user group by id`
- `persona without link suggests and writes back undoable`
- `condition audience limited field set`
- `rules translate to ptengine fields`（每类规则一条）
- `exit intent becomes dwell on mobile`
- `kumi page rule follows address change`
- `conflict warn popup and block sticky same slot`
- `site check finds tracking code or not`（假站点）
- `site check refuses private addresses`（`safeFetch` 规则）
- `persona batch creates one per persona`

**影响与走查**：没有独立界面（界面在 Task 30）。画像 ↔ 人群关联是企划数据里的一个可选字段，没有关联时企划与现在一致（回归跑 `tests/plans-*`）。

**依赖**：Task 26。检查点 CP-20。

- [ ] 测试 → 实现 → 通过 → 提交

### Task 29：发布、更新投放、停止的编排与确认卡；Kumi 页主动触发

**Files**：
- 新建：`server/onsite/{publish,trigger}.ts`、`src/features/onsite/{PublishCard,UpdateCard,StopCard,PublishProgress}.tsx`
- 改：`server/integrations/ptengine/engage/{index,v4,v5}.ts`（加 POPUP / STICKY_BAR 的建 / 更新 / 发布 / 暂停；v4 `createEngageV4` `isABTest: false`）、`tests/helpers/fake-ptengine-backend.ts`（4.0 弹窗记录、施策报告）、`server/onsite/{service,api,tools}.ts`（Agent 工具 `onsite_draft` / `onsite_publish` / `onsite_update` / `onsite_stop`，后三个 forced 确认）、`server/landing-pages/{compile,publish}.ts`（页面事件触发脚本注入 / 移除）、`docs/CARDS.md`

**Produces**：
- 确认卡分级（设计 §9.10）：发布、改投放中的人群或页面、更新投放（文案 / 出现时机 / 频次 / 排期）、停止、删除都是 forced 确认卡；草稿操作直接执行。卡上列：形式 + 一句文案、人群（名 + 规模）、页面、出现时机、频次、排期、档案、「曝光计入档案的月投放人数配额」；批量时列 N 条；改人群 / 页面时高亮。
- 发布编排后台任务 `onsite_publish`（可恢复，幂等键 = 资产 id + 修订号）：编译信封 → 建 / 更新记录（v1 走 v4，CP-18 / CP-19）→ 回读校验（类型、人群、页面规则、信封哈希）→ 发布 → 有页面事件触发时排 `lp_code_redeploy` 重新部署对应 Kumi 页。回读不一致不发布。
- 页面主动触发：Kumi 页编译时，若该页有投放中的「页面事件」站内触达，注入一小段脚本（看完某块 N 秒未点 / 开始填表 N 秒未提交 / 点了某按钮 → `ptengine.showPopup(<弹窗 id>)`）；停止后再部署时移除。Ptengine 侧该条设为 JS 触发（需 `useCampaignJSTrigger`）。
- 停止 = `pauseEngageV4`；可「重新开始」（再走发布卡）。排期到期由 Ptengine 停止，Kumi 同步状态。
- 「在 Ptengine 里被改过」：同步时比对关键字段，不一致时标记并给「用 Kumi 的设置重新发布」/「以 Ptengine 为准更新 Kumi」。

**测试**（`tests/onsite-publish.test.ts`、`tests/onsite-publish-cluster.test.ts`）：
- `publish update stop delete cards never auto-confirm (solo)`
- `draft edits need no confirmation`
- `audience change highlighted on update card`
- `publish failure each step retry idempotent`
- `readback mismatch blocks publish`
- `v4 payload popup and sticky bar`
- `page event trigger injected only while live and removed after stop`
- `drift detected and both resolutions`
- `publish job resumes on other node and confirms once`（双实例）
- `non-editor cannot publish`（越权）

**走查要点**：确认卡与进度在两宽下完整；Agent 卡在会话里不可被自动确认；原主线对比：落地页普通发布不变（无页面事件触达时产物逐字节不变）。

**依赖**：Task 21（适配器）、27、28。检查点 CP-18、CP-19、CP-21。

- [ ] 测试 → 实现 → 通过 → 走查 → 提交

### Task 30：界面——资产库列表、新建对话框、编辑页「创意 | 投放」、各处触点

**Files**：
- 新建：`src/features/onsite/{api.ts,OnsiteList.tsx,NewOnsiteDialog.tsx,OnsiteEditorPage.tsx,RulesPanel.tsx,AudiencePicker.tsx,SiteCheck.tsx,model.ts}`、`shared/i18n/locales/{en,ja}/onsite.ts`
- 改：`src/features/assets/library.ts`（「站内触达」类型筛选与专用列、「新建」菜单项）、`src/app/assetRoute.ts`、`src/features/ontology/ObjectDrawer.tsx`（人群对象「对这个人群做站内触达」+ 关系）、`src/features/plans/editor/{Cards,MessagingStep}.tsx`（画像卡菜单「给这个画像做站内触达」、批量）、`src/features/landing-pages/publish/AddressSection.tsx`（「站内触达」小节）、`src/features/ptengine/*`（档案详情一行计数）

**Produces**：
- 资产库「站内触达」：专用列（形式与文案、人群、投放在、近 7 天曝光 / 点击率 / 提交、状态）；空状态给三个起点；只有一个档案时不显示档案列。
- 新建对话框（原地打开）：输入框「想对谁、在什么时候、说什么？」+ 三个起点（本体人群 / 企划画像 / 一句话）+「投到哪」（Kumi 落地页下拉 / 客户站网址 + 追踪代码检测结果）→「生成草稿」（生成中可取消；失败可重试），完成后打开编辑页。
- 编辑页：落地页编辑器外壳，顶栏「创意 | 投放」（投放后加「数据」）+「发布…」；投放页签：人群（`AudiencePicker`：四种来源、规模、画像依据、套餐不含的说明）、页面、出现时机、收起、频次、排期、设备、目标、冲突提示、「做成 A/B 测试」开关（Task 32 接上，之前不显示）。
- 触点：本体人群对象、企划画像卡、落地页发布页小节、档案详情一行——都打开同一个新建对话框并预填。
- 全状态：空 / 加载 / 生成中 / 生成失败 / 套餐不含 / 档案需要重新连接 / 客户站未装代码 / 等待登记 / 没有权限；1440 / 1024 两宽（编辑页 1440 / 1280）；键盘全流程。

**测试**（纯函数）：
- `list columns from rows`
- `start chips prefill from touchpoints`
- `audience picker states`
- `rules panel validation`

**走查要点**：
- 原主线对比（设计 §9.15）：资产库、本体人群、企划画像卡、落地页发布页在没有站内触达时与现在一致，步数不变；
- 两宽、键盘、读屏标签；
- 独立复核一次交互（不带结论，只给静态稿与实现截图）。

**依赖**：Task 27、28、29。

- [ ] 实现 → 通过 → 走查 → 独立复核 → 提交

### Task 31：数据页签、日成绩进本体、结论与线索回流

**Files**：
- 新建：`server/onsite/{report,ontology}.ts`、`src/features/onsite/{OnsiteDataTab.tsx}`
- 改：`server/integrations/ptengine/engage/{index,v4,v5}.ts`（`deliveryReport`：v4 施策报告、v5 `experience_report`）、`server/ontology/packs/ptengine.ts`（「站内触达」「触达日成绩」对象与关系）、`server/ontology/rules.ts`（「站内触达点击率连续下降」「24 小时没有曝光」规则模板）、`server/ontology/context/*`（结论背景记录挂到人群 / 画像 / 页面）、`server/forms/{public,api}.ts`（线索来源 `onsite=<资产 id>`）、`server/plans/context.ts`、`src/features/home/todayModel.ts`（方案卡与日成绩可被「今天」引用）

**Produces**：
- 数据页签：曝光人数、点击率、关闭率、表单提交（Kumi 表单）、目标达成率、按天趋势、PC / 手机拆分；样本少时「数据还少，先不下结论」；取数失败可重试。
- AI 解读：1–2 条建议，每条 = 可撤回的草稿改动；上线走「更新投放」卡；「做成 A/B 测试」（Task 32 后出现）。
- 日同步：可恢复定时任务 `onsite_daily` 写「触达日成绩」，双实例只执行一次；同一任务里判断「24 小时没有曝光」并提醒（客户站可能没装上）。
- 结论：停止时或手动「记一条结论」生成背景记录，挂到人群、画像、页面；企划诉求设计、Agent 提方案时可检索。
- 线索：弹窗 iframe 里的 Kumi 表单提交，回复记来源站内触达；表单回复列表、通知、本体线索都能看到来源。
- 「今天」方案卡：本体信号（库存低于阈值、季节专题开始、某人群回访多转化低、热点）→ 方案卡（人群 + 页面 + 一句文案 + 依据）→「生成草稿」/「不需要」。不自动建、不自动发（设计 Q10）。

**测试**（`tests/onsite-report.test.ts`）：
- `delivery report v4 and v5 mapped to same shape`
- `small sample message`
- `daily sync writes ontology once across nodes`（双实例）
- `no impressions in 24h reminder fires once`
- `conclusion retrievable by segment persona page`
- `form reply carries onsite source`
- `today proposal card never auto-creates`
- `report hidden without asset view`（越权）

**走查要点**：数据页签两宽完整；「今天」原有卡片不受影响。

**依赖**：Task 29、30。检查点 CP-18、CP-22、CP-23。

- [ ] 测试 → 实现 → 通过 → 走查 → 提交

### Task 32：可选 A/B（复用第 3 期）

**Files**：
- 改：`server/onsite/{service,publish}.ts`、`server/abtests/{winrule,report}.ts` 的复用入口（不复制）、`server/integrations/ptengine/engage/{v4,v5}.ts`（弹窗记录开 A/B：显示 vs 不显示 / 两版创意；停测保留一版）、`src/features/onsite/RulesPanel.tsx`（开关）、`src/features/abtests/RunningPanel.tsx`（作为组件被站内触达数据页签复用）

**Produces**：
- 两种：显示 vs 不显示（对照组不显示）、两版创意（版本 B 是创意修订）。
- 流量、目标、判胜、报告（`experience_abtest_report` / 4.0 A/B 分析）、提醒全部复用第 3 期。
- 收尾：「保留胜出版本继续投放」= 停测（关 A/B、只留胜者，记录继续投放）；「不显示」胜出 → 建议停止这条触达。结论进本体。
- 套餐不含 `useCampaignAbTest` 时开关给说明。

**测试**（`tests/onsite-abtest.test.ts`）：
- `show vs hide control group payload`
- `two creatives variant revision`
- `win rule shared with landing page ab`
- `keep winner continues delivery via stop-test`
- `hide wins suggests stop`
- `package without ab explains`

**走查要点**：开关与进行中面板在两宽下完整；原主线对比：不开 A/B 时投放页签不变。

**依赖**：Task 23、24、29。检查点 CP-9、CP-12。

- [ ] 测试 → 实现 → 通过 → 走查 → 提交

### Task 33：第 5 期真实走查与验收

**Files**：`scripts/native-p5-walkthrough.mjs`、`docs/LAUNCH-CHECKLIST.md`

**Produces**：
- 按设计 §9.16 十一条逐条验收：
  - 第 1、6、8、9、10、11 条在本地边缘 + 假 4.0 / 5.0 后端上完整验证；第 1 条用真实模型（`~/.kumi-test-model.env`）。
  - 第 2、3、4、5、7 条需要在测试环境发布弹窗 / 悬浮条（4.0），并需要可达的 Kumi 页域名与一个已装追踪代码的测试页。按 CP-14 申请最小写授权（列出：建 N 条记录、发布、停止、删除），拿到后验证并列出写过的项；拿不到或域名不可达时记为上线前验收。
  - 同时验证 CP-21 / CP-22：信封是否被 4.0 接受、SDK 弹窗里 iframe 是否渲染；结果记进设计 §6 PQ-25 下。
- LAUNCH-CHECKLIST 增补：CP-17 到 CP-23 的答复状态；`PTENGINE_ONSITE_V5` 打开条件；信封大小常量；月投放人数配额提示；手机端弹窗规则复核。
- 全量测试一次。问题修了再测。

**依赖**：Task 26–32。检查点 CP-14、CP-18 到 CP-23。

- [ ] 走查 → 修 → 复测 → 全量测试 → 提交

---

## 收尾

### Task 34：文档、帮助站三语、全量测试、真实模型与测试环境复测、合并前总评审

**Files**：
- 文档：`README.md`、`docs/MODULES.md`（域名、区块数据、A/B 测试、站内触达）、`docs/API.md`、`docs/DATABASE.md`（新表）、`docs/DEPLOY.md`（SaaS 区、KV、环境变量、本地云）、`docs/CARDS.md`、`docs/LAUNCH-CHECKLIST.md`、`.env.example`
- 帮助站：`help/src/content/docs/{zh,en,ja}/` 下按 `help/WRITING.md` 与 `help/coverage.yaml` 新增或更新文章：把落地页发到自己的域名、接入 Ptengine 后的一键初始化、编辑器里的区块数据与 AI 建议、用 A/B 测试验证改动并推全、用站内触达对不同的人说不同的话。理念先行，能力全覆盖，按真实问题逐篇读验收。
- 设计：`docs/superpowers/specs/2026-11-22-ptengine-native-design.md` §6（PQ 答复与验证结果）

**Produces**：
- 全量：`npm run check`、`npm run lint`、`npm test`、`npm run test:pg`、`npm run build`、帮助站构建。
- 真实模型（`~/.kumi-test-model.env`）+ 测试环境（`~/.kumi-ptengine-test.env`），按首次使用旅程跑通一次：导入档案 → 初始化清单 → 添加域名（本地假服务）→ 发布到域名 → 编辑器区块数据（测试账号已有数据的页面）→ AI 建议采用并撤回 → 新建 A/B 测试 → 发布（假后端；授权后用测试环境）→ 推全 → 从企划画像新建站内触达 → 发布（假后端；授权后用测试环境）→ 数据回到本体 → 新企划引用 A/B 与站内触达的结论。有问题修了再跑，循环到通过。
- 稳定性矩阵：合并前后对同一组主线用例（建落地页、编辑、发布、看数据、导入档案、建企划）做对比，成功率不能下降。
- 合并前总评审：按「评审重点」与设计 §8、§9.15 主线影响表逐项过一遍，并请一次独立评审（不带结论，只给代码与设计）。
- 写明还剩哪些上线前验收项，以及每项依赖哪个检查点。

**依赖**：Task 1–33。

- [ ] 文档 → 帮助站 → 全量测试 → 真实复测 → 修 → 总评审 → 提交
