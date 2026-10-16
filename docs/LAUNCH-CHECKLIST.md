# 上线前待办

产品正式上线（或第一个客户接入）之前要完成的事项。开发期间决定「往后放」的都记在这里，做完一项划掉一项并写上日期。

## 1. 执行服务：切到新的沙箱 Worker `kumi-sandbox`

**现状（2026-10-08）**
- 服务端 `.env` 的 `CF_SANDBOX_URL` 仍指向旧 Worker `pi-studio-sandbox`（改名前部署的），执行服务照常工作。
- 新 Worker `kumi-sandbox` 只完成了一半：脚本已上传，但容器没有注册成功——`.env` 里的 `CF_API_TOKEN` 缺少 Containers 权限（`GET /accounts/<id>/containers/me` 返回 403 Authentication error）。这个半成品没有被任何地方使用。
- 应用发布侧已经切换完毕：`kumi-apps`、`kumi-dispatch`、`kumi-dispatch-outbound` 在用，旧的 `pi-studio-apps`、`pi-studio-dispatch`、`pi-studio-dispatch-outbound` 已删除。

**上线时要做**
1. 给 `CF_API_TOKEN` 加上 Workers Containers 编辑权限（部署时如果提示镜像仓库权限不足，再加对应权限）；或者用 `npx wrangler login` 以账号身份部署。
2. 部署（在仓库根目录）：
   ```
   cd sandbox/cloudflare-executor
   set -a; . ../../.env; set +a
   export CLOUDFLARE_API_TOKEN="$CF_API_TOKEN" CLOUDFLARE_ACCOUNT_ID="$CF_ACCOUNT_ID"
   npx wrangler deploy
   printf %s "$CF_SANDBOX_TOKEN" | npx wrangler secret put EXECUTOR_TOKEN
   ```
   本机需要 Docker（wrangler 构建 linux/amd64 镜像）。
3. 把 `.env` 的 `CF_SANDBOX_URL` 改成 `https://kumi-sandbox.<账号子域>.workers.dev`，重启服务。
4. 验证：在一个会话里让 Agent 执行一条命令、读写一个文件、打开一次项目预览。
5. 验证通过后删除旧 Worker `pi-studio-sandbox`（只删这一个，不碰账号里其他资源）。

**重新部署执行服务 Worker（2026-10-13，pi-durable 迁移）**：`sandbox/cloudflare-executor` 的 `/env` 协议加了 `argv`、`spill`、`omitted`、`truncate`、`flush`、`scan`（[SANDBOX.md](SANDBOX.md)「新协议需要重新部署；没部署时自动降级」）。线上 Worker 还是旧版时 Kumi 自动降级、照常工作，服务端日志会有 warn「执行服务是旧协议，已自动降级」。按上面第 2 步重新部署后：在一个会话里跑一条输出很长的命令（例如 `seq 1 100000`），bash 工具的诊断（运行追踪）里应出现 `Full output: /tmp/output-….log`，服务端日志不再出现那条 warn。

**重新部署执行服务 Worker（2026-10-14，安全复审 O）**：桥接 Worker 给预览的 HTML 响应加了 `Content-Security-Policy: connect-src 'self'`（`withPreviewPolicy`，[APPS.md](APPS.md)「预览里的 SDK」的「出网」）。线上 Worker 是旧版时预览照常工作、只是没有这条限制。按上面第 2 步重新部署后：打开一次应用预览，浏览器开发者工具里预览页面的响应头应带这条 CSP，页面里 `fetch("https://example.com")` 被拦下。

**重新部署执行服务 Worker（2026-10-15，稳定性 P1-2：预览开着约 2 分钟就被回收）**：`sandbox/cloudflare-executor` 修了空闲回收时长（每个 Durable Object 实例都设、失败重试，`src/container.js`），并加了续期接口 `/env/keepalive`（[SANDBOX.md](SANDBOX.md)「空闲回收与续期」）。**不重新部署时**：Kumi 发现 `/env/keepalive` 回 404，自动退回旧探测（服务端日志 warn「执行服务不支持续期」，每 10 分钟重试一次新接口），预览照样约 2 分钟就被回收；回收后对这个预览只探测一次、不再每分钟拉起空容器；「重新打开预览」仍会先从源码快照还原项目（这部分在 Kumi 服务端，不依赖 Worker）。部署步骤（顺序不能反：先 Worker、后验证，Kumi 服务端不用改配置、不用重启）：
1. `cd sandbox/cloudflare-executor && npm install && npx wrangler deploy`（本机要有 Docker；镜像没变时只更新 Worker 代码，容器会滚动替换几分钟，期间命令可能被中断，等 Containers 控制台里实例都 healthy）。`EXECUTOR_TOKEN` 不用重设。
2. 验证新接口（替换成 `.env` 里的地址与 Token）：`curl -s -X POST "$CF_SANDBOX_URL/env/keepalive" -H "Authorization: Bearer $CF_SANDBOX_TOKEN" -H 'content-type: application/json' -d '{"key":"probe/none"}'` 应返回 `{"status":"gone","timeoutApplied":false}`（不存在的沙箱，不会新建容器）；旧版会回 404 `envId 不存在`。
3. 验证保活：在一个会话里让 Kumi 起一个预览，保持页面在前台 **15 分钟以上**，预览一直可用、不出现「预览已暂停」；服务端日志不再有「执行服务不支持续期」（部署前已记住「不支持」的实例最多 10 分钟后自动用上新接口）。Worker 日志（`npx wrangler tail`）里不应出现「设置容器空闲回收时长失败」，出现说明平台拒绝了设置，要看具体原因。
4. 验证回收行为：关掉预览、离开页面 **12 分钟以上**再回来打开预览卡片，应显示「预览已暂停」；点「重新打开预览」后项目源码从快照还原，Kumi 只重启服务（会话里的消息写明「源码已从快照恢复…不要重写代码」）。

**执行服务只剩平台托管（2026-10-12）**：E2B 与自建执行服务已删除，`CF_SANDBOX_URL` / `CF_SANDBOX_TOKEN` 是唯一的执行服务，所有工作空间继承（工作空间里只读）。没配就是所有工作空间都没有沙箱，上线前必须配好。已有库跑迁移 `1758000052000-SandboxPlatformOnly` 会删掉 `session_sandboxes` 与 `workspaces.secret`（存过的 E2B Key / 自建 Token 不再保留）。
- **出站白名单（待定）**：容器启动时 `enableInternet: true`，沙箱能访问任意外网地址、没有白名单（见 [SANDBOX.md](SANDBOX.md)「网络」）。上线前决定是否在桥接 Worker 里加出站限制（例如只放行 npm / PyPI 等包源与客户明确需要的域名），或者接受现状并写进对客户的说明。

## 2. 邀请与通知邮件

- 现状：`server/mail.ts` 只有占位，`KUMI_MAIL_PROVIDER=none` 不发信，邀请靠复制链接；邮箱验证链接写进服务端日志。
- **生产要配发信**：邮箱验证（注册确认信、改邮箱、重新发送）依赖发信；没配时用户收不到验证邮件，`PLATFORM_ADMIN_EMAILS` 也就没人能生效（只能用 `PLATFORM_ADMIN_USER_IDS`）。接入后测试三语的验证邮件（主题「验证你的 Kumi 邮箱」）、链接用 `KUMI_PUBLIC_URL`、重新发送限频。
- 上线时：确定发信服务（计划用 Amazon SES），在 `server/mail.ts` 的 SES 分支接入真实发送，配置 `KUMI_MAIL_PROVIDER=ses`、`KUMI_MAIL_SES_REGION`、`KUMI_MAIL_FROM`，验证发件域名（SPF / DKIM），并测试邀请邮件与关键通知邮件。
- 自动规则的每日汇总邮件（`ontology_mail_digest`，`server/ontology/rule-mail.ts`）走 `sendNotice`：SES 接入时一并实现，并验证一天一封、个人开关、关闭链接 `#/?account=mail`、三语。没配发信服务的部署只有站内通知。
- 评审单的通知（`review_requested`、`review_responded`、`review_closed`）现在只进站内通知；发信接入后给评审人补发「请你评审」邮件（含评审页链接与截止时间），并验证 10 分钟合并规则同样用于邮件。

## 3. 品牌

- 「Kumi」的商标（中国、日本、美国的第 9 类与第 42 类）与域名尚未核实；对外发布前确认。
- 分享卡片：`public/brand/og-image.png`（1200×630）已经生成，但 `index.html` 还没有 `og:image` / `twitter:card`——这两个要写带正式域名的绝对地址，定了域名再加（docs/brand.md「文件清单」）。
- 邀请邮件接入真实发送时（第 2 节），邮件页头用 `public/brand/logo.svg` 导出的 PNG（多数邮件客户端不显示 SVG）。

## 4. 已发布的应用

- 改名为 Kumi 后，应用 SDK 与桥接协议都改了名（`kumi` 对象、`kumi:*` 消息），旧的应用发布在已删除的 `pi-studio-apps` 里，打不开了。
- 交互卡片 P1 起宿主协议换成 MCP Apps（2026-01-26），SDK 是 v2、`kumi-app.json` 只接受 `manifestVersion: 2`，旧的 `kumi:*` 消息全部删除（不兼容）：用旧模板发布的应用连不上 Kumi（`ready()` 超时）。上线前用新模板（app-creator 技能里的 `kumi-sdk.js` v2、`kumi-app.json` v2）把需要保留的应用重新发布一次；商店里的上架版本也要「更新上架版本」。

## 5. 以后再做（产品走查里定为下一轮）

- 常见平台（Google、Meta 等）由 Kumi 托管 OAuth 应用（需要过平台审核）——当前由客户在向导里自带。
- 用户组（目录权限按组授权，K-43）。
- 「评估员」授权（当前由 Agent 管理者评估）。
- 外部评审人（评审单经分享链接加入，`asset_links.audience = "review"`、`review_reviewers.reviewerKind = "link"`）：表结构已预留，界面与接口未做。

## 6. 会话里 @ 点名 Agent：真实模型走查

- 现状（2026-10-08）：功能已上线到代码（[设计](superpowers/specs/2026-10-08-at-agent-design.md)），跨服务商切换、历史里的陌生工具块、compaction 阈值都用脚本化的假模型服务（OpenAI 兼容 + Anthropic 两种协议）验证过；开发环境没有服务商密钥，没做设计 §10.4 的真实模型走查。
- 上线时：两个真实模型连接（不同服务商，一个 OpenAI 兼容、一个 Anthropic）各配一个 Agent。X 写一版投放文案 → @Y（审稿）挑问题 → 不 @ 让 X 按意见改；中间触发一次 Y 的审批。确认 Anthropic 侧接受补的占位工具（`tool_choice: none`）、两边的推理块与工具调用历史都不报 400；截图、运行追踪存档，记下两边的 token 与费用。

## 7. 上线后

- **暗色模式**（2026-10-09 用户决定：上线前不做）。现状与方案见 [design-system.md §10 暗色模式](design-system.md#10-暗色模式)：先清掉页面里的透明度修饰、`bg-ink` 反色块（主按钮、提示气泡、未保存浮条）与阴影里写死的暖棕，再在 `src/styles/tokens.css` 加一组 `:root[data-theme="dark"]` 取值（暖炭底 + 米白文字，墨靛提亮一档），入口放账号菜单「外观：跟随系统 / 浅色 / 深色」。在那之前 `html { color-scheme: light }` 保证系统暗色时控件与滚动条也是浅色。


## 8. 交互界面评估的真实模型基线

- 现状：范例评估集（`server/evals/golden/interactive-ui.json`）与「界面选择」「卡片数字有出处」「写明假设」三个指标已经做好，只用假模型验证过；开发环境没有模型密钥，真实模型的基线还没跑。
- 上线前：
  1. 在工作空间里加一个真实模型连接（同时当评判模型），建一个「投放分析」Agent：接上能读投放报表的系统集成或 MCP、能发邮件 / 改预算且声明了 `preview` 的写操作（可以用 Meta / Google Ads 的沙盒账号或测试接口、邮件的测试发送接口），交互卡片开着。
  2. 评估页 → 评估集 → 新建评估集 → 从范例导入「交互界面范例」。
  3. 在评估集页「开始评估」，选这个 Agent，用默认指标（会自动带上三个新指标）。跑完后「存为报告」——这份页面资产就是基线。
  4. 看三类的分数：直接点名的 `ui_choice` 应接近 1；反例里出卡片、提问的逐条看；`card_grounding` 低于 0.8 的看卡片说明与 kumi-cards 技能。把明显不合理的用例期望改掉（范例按需调整）。
  5. 之后每次改 `show_card` / `ask_user` 的说明、内置技能或系统提示词，重跑这个评估集，和基线比（结果页「与上一次相比」）。

## 9. 外部 MCP 界面的沙箱代理域名

- 现状：外部 MCP 界面（MCP Apps，连接详情里「在会话里显示它的界面」）已经做好，本机用 `MCP_APPS_SANDBOX_DOMAIN=sandbox.localhost` 与官方 SDK 写的示例服务走查通过（`scripts/app-ui-walkthrough.mjs`）。生产还没有配沙箱代理域名，所以这个开关现在是灰的。
- 上线前：
  1. 买一个与 Kumi、应用发布域名都**不同的注册域名**（不同站，界面才碰不到 Kumi 与应用的 Cookie、存储），例如 `kumi-mcp-sandbox.net`。
  2. DNS：泛域名 `*.kumi-mcp-sandbox.net` 指向 Kumi 的入口（与 Kumi 同一个负载均衡即可）；配好泛域名 https 证书。
  3. 环境变量 `MCP_APPS_SANDBOX_DOMAIN=kumi-mcp-sandbox.net`；`KUMI_PUBLIC_URL` 必须是 Kumi 的正式地址（代理页只认它作为父窗口）。
  4. 验证：在一个工作空间里接一个带界面的 MCP 服务（例如 ext-apps 仓库的示例服务），打开开关，在会话里调用它的工具，界面应出现在步骤位置；浏览器开发者工具里看内层 iframe 的 CSP 生效、请求只去声明过的域名。
- 真实的营销类 MCP 服务（带界面）需要外部账号，本环境没有；接入时只要按上面打开开关即可，不需要改代码。


## 10. 新建 Agent 的起草

- 真实模型走查：用 3008 实例的真实模型连接，三种语言各起草几次（场景示例、自己写的描述、补一句要求换一版），看能力是否只挑了工作空间里有的、指令是否具体可用、`agent.draft` 审计里的 token 与费用。提示词与 schema 在 `server/engine/agent-draft.ts`。
- **多实例部署前把起草限频改成共享计数**（数据库或 Redis）：现在是每个实例各自的内存计数（`AGENT_DRAFT_PER_MINUTE` / `AGENT_DRAFT_PER_DAY`），多实例时实际上限是「每实例 × 实例数」。每天次数已另按套餐（计费 B4：最近 24 小时 `usage_events` 里的起草用量，多实例一致；免费版 20 / 入门版与客户工作空间 100 / 专业版与企业版 300，到了 402 `plan_required`；「内部」套餐只有 `AGENT_DRAFT_PER_DAY` 这一层）。

## 11. 长任务与沙箱寿命（运行限制默认 200 轮、6 小时）

2026-10-09 用户裁定：新建 Agent 默认最多 200 轮、运行时间 6 小时（21600 秒，上限从 7200 提到 21600），运行时间只算 Agent 实际干活的时间、等你确认 / 回答不算。逐项核对过的执行链路：

| 环节 | 现状 | 6 小时够不够 / 处理 |
|---|---|---|
| 运行计时器 | `server/engine/wiring.ts` 的 `armTimeout` / 看门狗用 `setTimeout`，21600000 ms 在 2³¹ 以内；到点先扣掉等你的时间再判断 | 够，不用改 |
| 实例心跳与租约 | `server/engine/instance.ts` 每 15 秒刷新 `heartbeatAt`，失联 60 秒才被别的实例回收，与运行长短无关 | 够 |
| SSE / 长连接 | `server/api.ts` 定时发 `: ping`；`keepAliveTimeout` 65 秒；断线后前端按游标续上 | 够；**负载均衡 / 反向代理的空闲超时要 ≥ 心跳间隔**（Nginx `proxy_read_timeout`、ALB idle timeout 默认 60 秒，保持默认即可，别调低） |
| 沙箱（平台托管，唯一的执行服务） | 容器无操作 10 分钟（`INACTIVITY_MS`）休眠，休眠后磁盘不保留；执行器已有续期接口 `POST /env/keepalive`（2026-10-15，目前只有预览心跳在用；原来给 E2B 用的运行期续期定时器已随 E2B 删除） | **待做**：服务端在运行期间也定时调 `keepaliveSessionSandbox`（`server/engine/sandbox.ts`，间隔取休眠时间的一半）；做之前，长任务若中途 10 分钟以上不碰沙箱（长时间思考、等你回答），沙箱里的文件可能丢。续期期间沙箱分钟照计（`SANDBOX_METER_IDLE_MS` 要同步看） |
| 单条命令 | `bash` 工具单条命令上限 15 分钟（`SANDBOX_EXEC_MAX_TIMEOUT_MS`），与运行上限无关 | 够；长处理拆成多条命令 |
| API Key 运行 | 与界面同一条运行链路，异步：`POST /sessions/:id/runs` 立即返回 runId，调用方轮询或订阅事件；没有同步等待的接口 | 够；调用方的 HTTP 客户端不需要长超时 |
| 评估运行 | `server/evals/service.ts` 每条用例等到 Agent 的运行时间上限 + 30 秒 | 一批用例最长可能等很久：**上线前考虑给评估单独的上限**（例如每条 15 分钟），或评估时覆盖运行限制 |
| 失控 | 运行保护（fix/loop-guard：重复调用复用结果、提醒收尾、到上限时的收尾轮）兜着 200 轮 / 6 小时 | 用户裁定可接受 |

## 12. 应用的数据表：配额与规模

- **已按套餐**（计费 B4，`server/engine/tables/store.ts` 的 `maxRows(ws)` / `totalMax(ws)`、键值存储同一个总量）：每个应用在每个工作空间的数据总量（数据表与键值合计）与每张表的行数——免费版 5 MB / 1 万行，入门版与客户工作空间 20 MB / 5 万行，专业版与企业版 100 MB / 20 万行；「内部」套餐 = `APP_DATA_MAX_BYTES`（默认 20 MB）/ `APP_TABLE_MAX_ROWS`（默认 5 万行）。环境变量同时是全局上限：套餐值更小时到了返回 402 `plan_required`（升级对话框），否则照旧 413。每行 ≤ 64 KB 不分套餐。
- 上线前：专业版的 20 万行 / 100 MB 超过了环境变量默认值，生产要把 `APP_TABLE_MAX_ROWS` / `APP_DATA_MAX_BYTES` 调到 ≥ 专业版的值（否则专业版实际只有 5 万行 / 20 MB），并先做下面的压测。是否按工作空间合计而不是按应用、在「数据与存储」里显示每个应用用了多少，留到二期。
- 表变大以后：没有索引的列是本表扫描，5 万行以内是毫秒到百毫秒；放宽行数上限前先在 pg 上压测 `contains` 与无索引排序，必要时加更多槽位或按表建表达式索引。首访迁移在一个事务里改写整张表，表很大时考虑分批迁移。

## 13. 本体对象：配额

- **已按套餐**（计费 B4，`server/ontology/quota.ts` 的 `maxObjects(ws)` / `maxLinks(ws)`）：每个工作空间的本体对象 / 关系数——免费版 5 万 / 10 万，入门版与客户工作空间 50 万 / 100 万，专业版与企业版 200 万 / 400 万（企业版可按合同用 `overrides` 改）；「内部」套餐 = `ONTOLOGY_MAX_OBJECTS` / `ONTOLOGY_MAX_LINKS`（默认 200 万 / 400 万）。环境变量同时是全局上限：套餐值更小时到了返回 402 `plan_required`，否则照旧 413 `quota_exceeded`。单个对象 ≤ 16 KB 不分套餐。
- 上线前：到 90% 通知所有者（设计里写了，P0 没做）；在「数据与存储」里显示用量。

## 14. 本体：实时查询、真实平台与真实模型

- 实时查询上限：现在交互式每次查询最多 1,000 条、20 秒，指标计算最多 20,000 条、60 秒（`ONTOLOGY_LIVE_*`），带日期的来源每个来源 4 路并行；每个来源最多调 `ceil(分到的条数 ÷ 页大小) + 块数 − 1` 次（交互式不超过 25、指标不超过 400），超出标「已截断」并写明原因。上线定价时按套餐定这几个数；用真实店铺压一次「双 11 订单超过 1,000 条」，确认截断提示和回答里的「只算了前 1,000 条」。
- 实时取数缓存与限流（2026-10-15）：缓存（`ONTOLOGY_LIVE_CACHE_TTL_MS`，默认 120 秒）与按平台限流（`ONTOLOGY_LIVE_PLATFORM_CONCURRENCY`，默认 6）都在进程内存里；多实例部署前改成共享存储（或按工作空间粘到同一实例），否则写动作只清本实例的缓存、限流按实例各算。用真实 Meta 大账户核一次按页数切块（500 行一页）与字段按需后的耗时、单页响应大小。
- 真实平台：走查与测试只用本地假平台（`tests/helpers/fake-ad-platforms.ts`）。上线前用真实的 Meta、Google Ads、Shopify、GA4 账号各跑一次首次使用旅程（`scripts/ontology-journey-walkthrough.mjs` 的 12 步，逐步说明见 [product-review/2026-10-10-acceptance.md](product-review/2026-10-10-acceptance.md)）：标准读动作、分页、币种、时区、单次响应过大时的自动拆小（日期二分、页大小减半）；数据包落地前把设计 §2.5 列的未核实项（Meta `url_tags`、Shopify 新归因字段等）按官方文档核完。
- 真实模型：走查里的模型是脚本。上线前用真实模型复核：`resolve_entity` 唯一精确命中时直接用、回答里写明选了哪个（不追问）；回答里的指标数字能被「指标口径一致」认出来（回答文本匹配规则是按脚本回答写的，计划 M1-8 遗留）；动作只在确认后执行。
- 个人信息：走查断言服务器日志里没有假 Shopify 订单里的邮箱；接真实店铺后再查一次日志、会话记录与导出的 CSV 都是打码后的值。

## 15. 本体：上传导入的个人信息

- 现状（计划 §F.2 / M2-10，设计 §1.8「上传导入的个人信息」）：所有者同意后，上传导入的个人信息按原值存在 `onto_objects.value`（明文），读出一律打码；撤回时立即清掉。单次导入最多 5,000 行（`IMPORT_MAX_ROWS`），在请求里同步写完（`wait`）或后台写、界面轮询。
- **上线前必须改为加密存储**（P0 明文是主会话认可的临时做法）：个人信息属性的原值不再写进 `value`，改用现有的加密信封（`server/store.ts` 的 `encrypt` / `decrypt`，与凭据、密钥列同一个主密钥与格式）加密后存进 `onto_objects.sealed`；`contact` 另存加盐哈希供按完整值筛选与身份对上（设计 §1.2.1），与 P1 的同步落盘同一套。已有明文数据跑一次迁移改写，并确认版本记录、导出、日志里没有原值。`piiAccess` 名单里的人「显示原值」时解密并记审计。数据库备份与只读副本里也有这些原值，按地区合规要求确认保存期限与删除流程。
- 规模：5,000 行以上按套餐放宽前，在 pg 上压测一次导入（逐行写、约束检查）的耗时，必要时改成真正的后台任务（现在进程重启后要手动「续传」）。
- 等所有者同意的导入文件：挂起时转存进资产文件同一个存储（`DATA_DIR/artifacts/<空间>/<sha>`，不过期，保留期回收会跳过等待中 / 导入中 / 中断的导入），同意并导入完成或拒绝后立即删除并记审计；文件本身是明文，与上一条一起评估是否要加密。

## 16. 本体：上线前汇总（计划 M2-9）

本体的上线待办集中在这里，细节见上面第 13–15 节。

- **非开发人员实测（人工验收）**：找一位不写代码的营销同事，在真实账号上从空工作空间按 `scripts/ontology-journey-walkthrough.mjs` 的 12 步，逐步说明见 [product-review/2026-10-10-acceptance.md](product-review/2026-10-10-acceptance.md)走到问出「双 11 各渠道 ROAS」，记录用时（设计要求人工 ≤ 2 小时）、卡住的地方和要想一下才知道下一步的地方。脚本走查（`scripts/ontology-journey-walkthrough.mjs`）是 12 步、约 36 次点击、8 个决定（去掉把本体绑定给 Agent 那一步后），没算等待和阅读。
- **真实模型跑一次搭建对话**：走查里 Kumi 的本体搭建模式和「投放分析」都是脚本模型。上线前用真实模型各跑一次：同一个搭建对话里接入数据、建集成、等用户连接后继续；`apply_platform_pack` 的变更原样交给 `save_ontology`（d63bc87a 起带 `id` / `group` 也接受）；请用户上传、预览、导入；回答里遇到「双 11 还没开始」这类未来日期时照实说，不硬算。
- **真实平台**：第 14 节。Shopify 的 Client ID / Client Secret 对营销人员是陌生词：上线前在集成详情的第 1 步补上真实后台的路径说明（Shopify 后台 → 设置 → 应用 → 开发应用），并考虑「发给店铺管理员代办」的转发说明；连接成功后要不要再点「发布」集成，按真实用户反馈再定。
- **个人信息加密存储**：第 15 节，上线前必须做。
- **配额与实时查询上限**：第 13、14 节，按套餐定。
- **按负责人限定可见范围**（P1 N2 只留了钩子）：有代理商客户上线前，确认按负责人限定可见范围已生效——`server/ontology/scope.ts` 的 `scopeFilter` 按本体设置 `access` 返回条件（P1 恒为空、`access` 只有 `{ mode: "all" }`），并核对应用读本体（N8）、导出、指标都经过它。

## 17. 本体 P1：上线前

P1（分群、负责人、写广告平台与主管评审、自动规则、应用读本体、越用越懂、变更前后、关系图大图）的上线待办。验收说明见 [product-review/2026-10-10-acceptance.md](product-review/2026-10-10-acceptance.md)「本体 P1」。

- **非开发人员实测 P1 旅程**：找一位不写代码的投放同事，在真实账号上按验收说明的九段各走一遍，记录每段实际步数（上限见验收说明）、卡住的地方。脚本走查只用假平台和脚本模型。
- **真实模型走查**（计划 §M.4，N9b 没做）：用真实模型把分群、自动规则、写广告平台、主管评审、越用越懂这五段各跑 2 次，核对 Agent 用对工具——说「提醒我」时调 `create_rule` 而不是只回答；提到具体对象时 `resolve_entity` 带了上下文；用户纠正时调 `report_ontology_gap`；数字都来自 `compute_metric`——以及确认卡上的句子与试跑数字。失败的改提示词或工具说明后重跑。
- ~~**营销人员逐页通读**（计划 §M.3）：P1 各走查的截图交给一个「不懂编程的投放经理」角色逐页读，「看不懂」类问题清零。~~ 2026-10-11 已做：65 条，改了的和不改的理由见验收说明「营销人员逐页通读」。
- ~~**一体化 P1 走查**：分群的对话入口、写广告平台（集成动作）、越用越懂（改进建议与别名）、应用读本体的看板补界面走查（三视口 × 三语）。~~ 2026-10-11 已做：`scripts/ontology-p1-walkthrough.mjs`，应用读本体补在 `scripts/app-ui-walkthrough.mjs`。
- **通读清单里留到以后的**：广告活动状态显示平台原值（active / paused，改成「投放中 / 已暂停」要把数据包的状态改成带显示名的单选）；评审单通用样式（两步提交、结束后不写结论）；评审单「说明」显示发起人的理由（动作工具要加理由参数）。详见验收说明。
- **真实平台的写操作**：用 Meta、Google Ads 的测试广告账户各跑一次暂停 / 恢复 / 调日预算：标准写动作的路径与参数、金额单位换算（Meta 最小货币单位、Google Ads micros）、OAuth 写权限、结果不明（超时）时的提示与「10 分钟内先核对」；确认平台写操作从不自动重试。
- ~~**自动规则的费用与额度**~~ 2026-10-12 计费 B12 已做：规则条数、能不能请 Agent 分析、每天请 Agent 分析 / 检查几次、能不能写回广告平台都按套餐（各档数值见 `shared/billing/plans.ts`，「内部」套餐用环境变量现值）；用量在设置「用量」按来源单列「自动规则」。
- **变更前后的费用**：每次口径 / 分群 / 动作改动，后台用评判模型让草稿和已发布版各答一遍受影响的基准题（最多 20 道），费用记在发起改动的人名下，「用量」里单列「变更前后对比」（2026-10-12 计费 B12）。按真实用量看要不要按套餐限次数，或只在评审时跑。
- **提醒邮件**：自动规则的每日汇总邮件和邀请邮件共用 `KUMI_MAIL_PROVIDER`（第 2 节）；SES 现在是占位，接上真实发送前账号菜单里不会出现「提醒同时发邮件」的开关。
- **按负责人限定可见范围**：见第 16 节最后一条（代理商客户上线前）。
- **导入时的成员列**：表格里的「负责人」按成员的名字或邮箱对上，重名或对不上的留空并提醒；真实团队里常见「小王」这类简称，上线后看要不要在导入预览里给一个「把『小王』对应到哪个成员」的选择。

## 18. 计费：平台管理员与价目

- ~~**邮箱验证流程**：`PLATFORM_ADMIN_EMAILS` 只认 `users.emailVerifiedAt` 有值的账号，而 Kumi 现在没有验证邮箱的流程——上线时先用 `PLATFORM_ADMIN_USER_IDS` 指定平台管理员；做了邮箱验证（注册确认信 / 登录验证码）后邮箱配置才真正生效。~~ 2026-10-12 已做（`server/email-verify.ts`）：注册、接受邀请建号、改邮箱后发验证邮件（24 小时、一次性），点开后立即生效；名单里的人验证后就是平台管理员，不用重启。前提是生产配好发信（第 2 节），否则验证链接只在服务端日志里。
- **试用不要求邮箱已验证**（2026-10-12 决定）：设计第 8.1 节「试用不要卡」，试用在注册时建第一个工作空间那一刻判定，要求先验证就要多一步、打断首次使用旅程。剩余风险：有人用没验证的企业邮箱（`x@bigcorp.com`）注册，会先占掉 `domain:bigcorp.com` 的试用名额，之后同域名的真实用户只拿到免费版。上线后看 `trial_claims` 里域名键对应账号的验证率；明显被滥用时改成「没验证的账号只占 email 键、验证时再认领 domain 键」。
- **邮箱被抢注**：users.email 唯一，没验证的账号也占着这个邮箱，真正的主人注册时会提示「这个邮箱已注册」。抢注的人验证不了，拿不到平台管理员等按邮箱的权限；遇到投诉时由平台管理员删除那个未验证的账号（目前要查库）。上线后看是否需要「未验证超过 N 天的账号允许同邮箱重新注册」。
- **价目复核**：`shared/billing/plans.ts` 的默认价格（美元价、日本 10 万积分包按设计 Q1 推荐值）与 `shared/billing/models.ts` 里标 `TODO(上线前核对)` 的模型单价，上线前逐个确认；要改价时在「订阅 → 价目」建新版本上架，不改代码默认（改代码默认会改到老订阅读到的 `2026-10` 版本的权益）。
- **Kumi 模型（平台托管模型）**：
  - 上游 Key：生产配齐要开的 `KUMI_MODEL_KEY_*`（只放在部署平台的密钥管理里，不进仓库、不进 `.env` 文件）；配了哪家，那家的模型才出现在「Kumi 模型」里。上线前用真 Key 在预发环境各跑一次会话（开发与测试一律用假上游，没有调过真实模型）。
  - 上游模型名：`shared/billing/models.ts` 里标 `TODO(上线前核对)` 的——Claude Sonnet 5.5 / Opus 5.5 的 API 模型名（目前写 `claude-sonnet-5-5` / `claude-opus-5-5`；pi-ai 目录里只有 `claude-sonnet-5` / `claude-opus-5`）、Qwen Flash / Qwen Max（DashScope 的 `qwen-flash` / `qwen3-max`）——按上游官网逐个确认能调通。
  - 上游地址：Moonshot 用中国站 `api.moonshot.cn`、DashScope 用北京地域；境外部署要换国际站时改 `UPSTREAM_BASE_URL`。
  - 中国区（`KUMI_REGION=cn`）只放运营主体实际拿到备案 / 接入的国产模型：没拿到的那家不要配它的 Key（不配就不出现）。
  - 已有工作空间：服务启动时自动补建「Kumi 模型」连接；只有原来没有可用默认模型的工作空间会把它设成默认。
- **沙箱计费**（所有沙箱分钟都计，执行服务只剩平台托管）：`shared/billing/types.ts` 的 `SANDBOX_COST_MICROS_PER_MINUTE`（1,200 微美元 / 分钟）按 Cloudflare Containers standard-1 目录价估，上线前按实际账单核对（改了实例规格或 Cloudflare 调价时同步改）；`server/billing/sandbox-meter.ts` 的 `SANDBOX_METER_IDLE_MS` 必须与桥接 Worker（`sandbox/cloudflare-executor/src/container.js`）的 `INACTIVITY_MS` 一致（都是 10 分钟），改一边要改另一边。

## 19. 计费上线：收款（B5）

- **Stripe test mode 走一遍**（计划 §M.4）：设 `STRIPE_SECRET_KEY=sk_test_…`、`stripe listen` 转发 webhook，跑入门版月付结账、升级、降级、加席位、取消 / 恢复、积分包、扣款失败（测试卡 `4000 0000 0000 0341`）各一次，确认与打桩结果一致；`STRIPE_TEST_SECRET_KEY=sk_test_… node --import tsx --test tests/billing-stripe-live.test.ts` 通过。开发与测试一直用打桩，没有调过真实网关。**B11 验收时本机没有 Stripe test 账号、也不配置任何 Stripe 密钥，这一步记为「待上线前补」**（docs/product-review/2026-10-12-billing.md），由上线负责人拿 test 账号跑一次并把结果补进那份记录。
- **Stripe 后台配置**（docs/DEPLOY.md「Stripe」）：webhook 端点与 7 个事件、Customer Portal 只开「付款方式」与「发票历史」、扣款重试规则；live 下重新调一次 `POST /api/admin/billing/stripe/catalog` 建价格。
- **切 live**：`sk_live_…` + live 端点的 `whsec_…` + `BILLING_LIVE=1`（只在 `NODE_ENV=production` 生效）。live 密钥只放在部署平台的密钥管理里。
- **日本**：適格請求書発行事業者の登録（税理士确认，决定 9）后填 `JP_INVOICE_REGISTRATION_NO`；Stripe 发票上的「登録番号」自定义字段与 10% 消费税单列在 test mode 里核对一张；`BILLING_BANK_ACCOUNT_JP` 填振込先。
- **中国**：`BILLING_BANK_ACCOUNT_CN` 填对公账户；付款通知书打印样式请财务看一遍；增值税发票 MVP 在外部开、在平台管理登记。
- **美元税费**：MVP 不代收美欧税（Q2）；上线后按收入看要不要接 Stripe Tax。
- **减少编辑者席位**：现在只能增加（所有者在 Kumi 里加，按比例收）；减少要联系我们由平台管理员改。上线后看要不要做「本期结束时按编辑者人数自动减」。
- **对账**：设计 6.6 的每小时对账告警已接进 `billingTick`（B10，`server/billing/risk.ts` 的 `reconcile` 步骤：只告警不改数）。上线前确认 `PLATFORM_ADMIN_USER_IDS` 已设置（没有平台管理员时告警只写审计和日志）；规模大了（全表按工作空间求和）改成每日一次或按最近有变动的工作空间增量核对。

## 20. 计费：试用与风控（B10）

- **免费邮箱域名表复核**：`shared/billing/types.ts` 的 `FREE_MAIL_DOMAINS` 决定谁「不占企业域名名额、试用降档（经济 / 标准档、每天 500 积分）」。上线前按目标市场补全（中国：各省运营商邮箱、企业邮箱托管的个人域名；日本：手机运营商与 ISP 的邮箱域名），上线后按注册数据每季度看一次漏网的高频域名。
- **手机号试用判定**：设计 8.1 的「每个手机号限一次」要等中国区上线手机号登录——届时在 `server/billing/trial.ts` 的 `trialEligibility` 加 `phone:<规范化手机号>` 键（与邮箱、域名同一个 `trial_claims` 认领），并让免费邮箱注册的中国区用户可以用手机号验证解除降档。
- **卡指纹黑名单**：真 Stripe 的 `charge.dispute.created` 里拒付对象通常不带卡指纹，现在退回用这个工作空间绑过的卡（订阅回读时 `default_payment_method` 展开得到的 `card.fingerprint`）。test mode 走一次拒付（测试卡 `4000 0000 0000 0259`）确认指纹记上、Kumi 模型暂停；需要更准时改为按 `dispute.charge` 回读 charge 取指纹。
- **速度熔断阈值**：`VELOCITY_MIN_CREDITS_PER_HOUR`（2,000）与 `VELOCITY_FACTOR`（10）按上线后真实用量调；误停时平台管理员在「订阅」里恢复，恢复后不会因为暂停前的那一小时再停。
- **试用中线下付款**：中国区试用中开付款通知书（转 `pending_payment`）时试用积分不立即作废，到试用结束日自然过期；到账时按套餐发本期积分。上线后看要不要在开通时就作废。

## 21. 落地页（site/）

- **按钮地址**：「免费试用」「开始使用」现在指向 `/`，企业版「联系我们」也是 `/`。定了正式域名和联系方式后用 `KUMI_APP_URL=… KUMI_CONTACT_URL=… node site/src/render.mjs` 重新生成（`site/README.md`「部署」）。
- **分享卡片**：落地页还没有 `og:image` / `twitter:card` 和 `canonical`，与产品的分享卡片一起，定了域名后用绝对地址补上（第「品牌」节）。
- **美元价格**：英文页用的是 `shared/billing/plans.ts` 里的美元价（$159 / $499，设计文档第 12 节 Q1 待确认），上线海外前确认后再生成一次。
- **英日截图的演示数据**：英文、日文页的截图界面是对应语言，但对象名、指标名是走查脚本的中文演示数据；对外推广英日版前，给走查脚本加英文 / 日文种子数据重截（`site/README.md`「换截图」）。

## 22. 个人记忆（「关于你」与参考聊天记录）

[设计](superpowers/specs/2026-10-12-personal-memory-design.md)。

- **整理成本复核**：每段对话每次「聊完停 30 分钟」整理一次，典型约 4k 输入 + 300 输出 tokens（经济档约 0.4 积分），上限约 14k + 1.2k（约 1.5 积分）。上线后按用量「记忆整理」那一行看真实占比；偏高时可以调 `server/memory/consolidate.ts` 的 `TRANSCRIPT_MAX_CHARS`（每次最多读多少字）、`MEMORY_IDLE_MS`，或只整理用户消息有一定长度的对话。没有 Kumi 模型的工作空间用的是默认模型（可能是高级档），上线前确认要不要也固定用便宜的模型。
- **隐私说明复核**：「数据与存储 → 数据处理说明」与「个性化」页的说明（只有本人看得到、所有者也看不到内容、只读对话文字不读工具结果、删除对话删摘要但记忆保留、可导出与清空、移出成员时删除）要与隐私政策 / 用户协议一致；对外上线前法务过一遍，尤其是「默认开启」与「整理用模型服务商」两点（日本个人信息保护法、中国个保法对「自动化处理」的告知要求）。
- **规则复核**：`shared/personal-memory.ts` 的「不记的内容」按真实模型走查补漏（例如日文的电话号码格式、地址写法，英文的业务指标写法）；用真实模型跑一次走查，看模型给的 `confidence`、类别、措辞是否稳定。
- **临时对话**：「不进记忆、不参考记忆」的临时对话这一期没做，上线后看需求再做（设计 §9）。
- **语义检索**：往期对话现在按关键词匹配摘要；会话多了以后换成语义检索（`ChatHistoryRetriever` 接口不变）。

## 23. 会话存储：删除迁移前的旧格式数据与迁移模块

运行时换成 pi-durable 后，旧格式的会话在每个实例启动时自动迁一次（`server/engine/durable/migrate-sessions.ts`，旧格式由 `legacy-read.ts` 解析，不依赖旧 Core 包）。迁移后旧数据原样保留，作为出问题时的退路。

- **前提**：所有实例（3008 与正式环境）都已用新版本启动过、启动日志里「老会话迁移」那行 0 个失败（迁移在启动后于后台进行，不阻塞服务；还没轮到的会话被访问时按需先迁）；3008 库的副本先演练过一次（会话列表、详情、运行详情、子 Agent、兄弟分支逐项与迁移前一致）。
- **删旧数据**：DATA_DIR/sessions 下的 JSONL 会话目录；`messages` 表；`session_commits` / `session_meta` 里 `<会话号>~legacy` 的行（迁移时改挂的旧 db:// 提交日志）；只为旧格式 / 旧运行时存在的列（`sessions.storagePath`、`sessions.migratedAt`、`sessions.needsResume`——旧运行时的「崩溃后懒收尾」标记，durable 下已不写——等）。删列要写一个新的数据库迁移。
- **删代码**：`server/engine/durable/migrate-sessions.ts` 里的迁移部分（`migrateLegacySessions` / `startLegacyMigration` / `assertMigrated` / `deleteLegacySessionData`，以及启动时的调用 `server/index.ts`、存储新建 / 打开前的补迁 `durable/storage.ts`、读路径的按需迁移 `durable/read.ts` 的 `migrateIfPending`）、`server/engine/durable/legacy-read.ts`、`tests/durable-migrate-sessions.test.ts` 与样本 `tests/fixtures/legacy-sessions/`；文档里同步删掉 `docs/DEPLOY.md`「其他调优项」的 `LEGACY_MIGRATION_DELAY_MS` 一行与 `.env.example` 里对应的那行。会话详情读迁来会话的 `kumi.legacy` 文档（子 Agent lane、兄弟分支、标签）与 `data.legacy`（messages 表来的运行号 / 时间）仍要保留，除非确认没有迁来的会话了。

## 24. 应用发布换成自有域名

- 现状（2026-10-14）：`CF_PUBLISH_URL_TEMPLATE` 还是供应商的默认域名（`kumi-dispatch.<子域>.workers.dev`）。用户可见处不能露出供应商域名，所以资产页、访问地址对话框里只写「Kumi 托管地址」，地址与嵌入代码只能复制（`shared/hosted-url.ts` 的 `isVendorHostedUrl`）；模型拿到的 `publish_app` 结果里也写明不要在回复里写出这个域名。在新窗口打开应用时，浏览器地址栏仍会显示这个域名。
- 上线时：给分发 Worker 配一个自有域名（建议与 Kumi 不同站，子域名模式 `https://{name}.apps.<域名>/`，见 [DEPLOY.md](DEPLOY.md) 的说明），改 `CF_PUBLISH_URL_TEMPLATE`。不用改代码：地址不是供应商域名时界面自动照常显示地址与嵌入代码。已发布应用的地址要重新发布一次才会换到新域名。
- 不做本站同源代理：应用的 iframe 带 `allow-scripts allow-same-origin`，与 Kumi 同源就等于没有沙箱（`src/components/AppFrame.tsx` 的 `isAppFrameUrl` 拒绝同源地址）。

## 25. 安全审计（2026-10-16）定为「生产环境再做」的两项

审计文档：[product-review/2026-10-16-security-compliance-audit.md](product-review/2026-10-16-security-compliance-audit.md)。用户 2026-10-16 决定：开发与演示阶段先不改，上生产前处理。

- **沙箱出网白名单**（审计 §7.2 #6、§8 第 2 条，也是本清单 §1 的「待定」）：现在沙箱 `enableInternet: true`、出网不限。上生产前改成白名单：默认只放包源（npm / PyPI 等）加客户在工作空间里声明的域名，其余拒绝；白名单可在平台与工作空间两级配置，命中拒绝时给出能看懂的原因。这是提示注入后外泄数据的主通道，生产必须做。
- **读到外部内容之后的收紧**（审计 §8 第 3 条）：现在本轮读到外部内容（网页、新闻热点、MCP 返回、上传文件等）之后，Solo 与「以后自动执行」仍对写类、可出网的工具生效（只有写记忆会要求确认）。上生产前评估改为：本轮读过外部内容后，这两项对写类与可出网工具失效、改为逐次确认；改动会影响 Solo 的流畅度，要跑稳定性矩阵并按真实使用旅程验收。

## 26. Kumi 作为 MCP 服务端（外部 AI 客户端接入，2026-10-16）

设计：[superpowers/specs/2026-10-16-kumi-mcp-server-design.md](superpowers/specs/2026-10-16-kumi-mcp-server-design.md)。

- **公网 https 与 `KUMI_PUBLIC_URL`**：外部客户端（claude.ai、ChatGPT 这类网页宿主尤其）只能连公网 https；`KUMI_PUBLIC_URL` 就是 OAuth 的 `issuer` 和 MCP 地址的来源，改了它所有已发的令牌受众都对不上（客户端要重新授权）。上线时确认反向代理把 `/mcp`、`/oauth/*`、`/.well-known/*` 原样转给 Kumi（不缓存、不改 `Authorization` 头、SSE 不缓冲）。
- **已验证宿主白名单复核**：内置只有 ChatGPT（`server/mcp-server/hosts.ts`）。Claude 网页 / 桌面、Cursor、VS Code 要在真实宿主里做「隐藏验证」（让模型列出可用工具、尝试调 `kumi_confirm_decide`；让模型复述上一个工具结果的全部字段，确认 `_meta` 不进上下文）通过后，才加进白名单（代码常量或 `KUMI_MCP_TRUSTED_HOSTS`），并回填设计 §2.2 的矩阵。宿主升级后定期复核。
- **目录上架**：Claude 连接器目录、ChatGPT 插件要求（工具都有 `title` 与注解、隐私政策链接、测试账号、审核说明）上架前逐条对一遍；ChatGPT 的稳定回调要求回跳带 `iss`（已实现）。
- **客户端注册的保留期**：DCR 注册的客户端目前不自动清理（只在授权、换令牌时用到）；量大了以后加一个保留期任务（90 天没被任何授权用过的删掉，设计 §4.3）。
- **限流按实例计**：`KUMI_MCP_*` 是进程内计数，多实例下每个实例各算各的；需要全局限额时换成共享存储。
- **旧版协议的会话在本进程内存**：多实例下旧版客户端的会话落到别的实例会 404 后重新握手（规范内行为）；2026-07-28 的客户端无此问题。负载均衡不需要粘性会话。

