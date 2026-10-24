# API 概览

前缀 `/api`，JSON 请求与响应。路由在 `server/api.ts`（手写分发），资产库在 `server/assets/api.ts`，评估在 `server/evals/routes.ts`，应用与商店在 `server/engine/apps/routes.ts`。精确字段以各处的 Zod schema 与 `shared/types.ts` 为准。

认证有三种：

- **登录 cookie**（管理界面）：工作空间请求带 `x-workspace-id`。这个头只是工作空间选择，服务端同时验证登录用户的成员关系。非 GET 请求校验 Origin（CSRF）。
- **API Key**（外部系统）：`Authorization: Bearer kumi_...`。Key 自带工作空间、角色与 Agent 作用域，不需要 `x-workspace-id`。限定了 Agent 的 Key 只能访问这些 Agent 的会话、运行、审批、评估，只能修改这些 Agent 本身，不能建其他资源；任何 Key 都不能建工作空间。Bearer 请求跳过 Origin 校验，但每个 Key 每分钟限 60 次。下面标「仅登录」的接口不接受 API Key。
- **应用令牌**（`Bearer app_…`，应用工具回调 Kumi 用）：只能调 `POST /apps/:ref/invoke`，其他接口一律 401。

响应压缩：≥ 1KB 的 JSON 与静态资源按 `Accept-Encoding` 用 br（优先）或 gzip 压缩，带 `Vary: Accept-Encoding`；SSE 事件流不压缩（`server/compress.ts`）。

## 角色

工作空间角色从高到低：所有者（owner）、编辑者（editor）、成员（member）、查看者（viewer）。

| 角色 | 能做的事 |
|---|---|
| 所有者 | 全部，包括模型连接、工具、MCP、成员、API Key、审计、分享设置、默认模型、评判模型 |
| 编辑者 | 建和改 Agent、技能、记忆、系统集成、评估集，发起评估，发布 / 改回草稿 |
| 成员 | 使用已发布的 Agent 与应用：开会话、运行、处理自己会话里的确认、整理自己的产出；不能改配置 |
| 查看者 | 只能查看自己看得到的内容，不能运行 Agent |

服务端的判定：`requireOwner`（所有者）、`requireEdit`（编辑者以上）、`requireRun`（成员以上）、`requireInteractive`（仅登录，不接受 API Key）；单个资产再按 view / edit / manage 判定（`server/assets/acl.ts`）。草稿 Agent 只有对它有编辑或管理权限的人能开会话（在编辑页试用）；已发布的 Agent 能看到就能用。

## 账号与工作空间

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /auth/status | `{ setupRequired, user, allowSignup, setupTokenRequired }` |
| POST | /auth/setup | 首次创建所有者：name、email、password；生产环境或设了 `SETUP_TOKEN` 时还要 `setupToken` |
| POST | /auth/login | email、password |
| POST | /auth/signup | 仅 `ALLOW_SIGNUP=true` 时开放 |
| POST | /auth/logout | 退出 |
| PATCH | /auth/locale | `{ locale: "zh" \| "en" \| "ja" }` 保存界面语言 |
| GET | /me/memory | 个性化：`{ settings: { workspaceEnabled, memory, chatHistory }, items }`。`items` 是自己在这个工作空间的「关于你」（新确认的在前）：`{ id, content, category: role \| project \| preference \| routine \| other, origin: auto \| agent \| user, confidence, createdAt, confirmedAt, structure: { kind: preference \| definition \| format_rule \| fact, term?, aliases?, rule?, role? } \| null, source: { sessionId, title } \| { deleted: true } \| null }`（`structure` 是写入时模型声明的结构，用户自己写的、还没补声明的为 `null`；`role` 是对话式上手里点选的「负责什么」：`ads` / `ecommerce` / `content` / `lead`，类别 `role`，只用来挑推荐问题与「今天」的默认板块，删掉这条就不再用）。只给登录的本人（API Key 403），别人（包括所有者）的看不到 |
| PATCH | /me/memory/settings | `{ memory?, chatHistory? }` 自己的「参考已保存的记忆」「参考聊天记录」开关；审计 `memory.settings`（只记开关） |
| PATCH | /me/memory/:id | `{ content?, category? }` 改自己的一条（内容过格式规则：像密钥的串、邮箱、电话、证件号、卡号 400；用户自己写的没有模型声明，不按词猜密码 / 业务数字）；改完 `origin = user`，内容变了 `structure` 清空（后台整理再补） |
| DELETE | /me/memory/:id | 删自己的一条；不是自己的 404 |
| DELETE | /me/memory?confirm=1 | 清空全部：删条目、清空对话摘要正文（整理进度保留，旧对话不再被整理）；不带 `confirm=1` 400。返回 `{ memories, summaries }`；审计 `memory.clear`（只记条数） |
| GET | /me/memory/export | 导出自己的条目与对话摘要（JSON 附件 `kumi-memory.json`） |
| GET | /me/memory/notice?sessionId= | 这段对话有没有「已更新记忆」的提示：`{ notice: { count, at } \| null }`（只给对话的主人） |
| POST | /me/memory/notice/dismiss | `{ sessionId }` 看过了，清掉提示 |
| PATCH | /me/membership | `{ ruleMail: boolean }` 自己在当前工作空间收不收自动规则的每日汇总邮件（`memberships.ruleMail`）；API Key 403。返回 `{ ruleMail }` |
| PATCH | /auth/profile | 改显示名 |
| POST | /auth/password | 改密码；其他设备上的登录失效，当前这个保留 |
| POST | /auth/email | 改邮箱：`{ email, password }`（当前密码）。改后变回未验证、给新邮箱发验证邮件，返回 `{ email, emailed }`（`emailed=false`：没配发信，链接写在服务端日志里）。当前密码不对 400、邮箱已被任何账号占用 409 |
| POST | /auth/verify-email | 点开验证邮件里的链接（`#/verify-email/<token>`）后由前端提交 `{ token }`，**不需要登录**（令牌即凭据，按 IP 限流）。成功返回 `{ email }` 并记审计 `user.email.verified`；令牌无效 404，用过 / 过期（24 小时）/ 邮箱已改过 410 |
| POST | /auth/verify-email/resend | 重新发送验证邮件（账号设置「未验证 · 重新发送」）：返回 `{ email, emailed }`；已验证 409；1 分钟内发过、24 小时内已发 5 次 429 |
| GET | /home/suggestions | 首页「试试」（单一主助手设计 §4.1；`scope` 仍返回，界面不再显示「会按本体…回答」）：`{ suggestions, scope, hasPublishedOntology }`。用现有数据就地拼、不调模型：有已发布本体（调用者看得到的）时，`suggestions` 依次是本体的基准问题（`{ kind: "ontology", text, ontologyId, ontologyName }`，各本体轮流取、前半段至多 2 条，按发布时间新的在前，最多读前 6 个本体）→ 调用者自己最近 7 天发起的真实会话（`{ kind: "session", sessionId, name }`，未归档、改过名的最近一个）→ 调用者自己建的、生效中的自动规则（`{ kind: "rule", ruleId, title, ontologyId }`）→ 不够 4 条再用基准问题补（个人记忆里有角色 `role` 时，公共本体那组题前面先放这个角色常问的、接好的平台能答的问题）；没有已发布本体时是 `{ kind: "starter", starter }`（`ontology` / `upload` / `connect` / `about`，有最近的会话时排第二），最多 4 条。`scope` = `{ ontologies: [{ id, name }], integrations, skills, tools }`：Kumi 这次按哪些本体回答、能用多少系统集成 / 技能 / 工具（MCP 算进工具），与运行时同一份 `resolveKumiConfig`（按调用者权限）。文案（「本体 · X」「接着最近的会话」「你建的自动规则」…）由前端按语言给 |
| GET | /home/today | 首页「今天」（`server/today/service.ts`，类型 `shared/today.ts` `TodayResponse`，仅登录，API Key 403）：`{ status, items, computedAt, partial, hasData }`。**只读后台检测好的结果，不现算、不调平台**。第一次打开时建行并把检测排到现在，`status: "pending"`（界面每 4 秒再取，最多 1 分钟）；之后 `status: "ready"`，`items` 是按偏好挑出的最多 3 条（`TodayItem`：`{ key, kind, score, tone, data }`，`kind` 是 `connection` / `stock` / `rule` / `pending` / `goal` / `anomaly`，`data` 是检测结果，句子与按钮由前端 `todayView` 按界面语言写），已按 `score` 从高到低、同一类最多 2 条；读的时候再按调用者现在的权限滤一遍（本体看不到了的不给）。`partial: true` = 有的检测这次没取到数据，`gaps` 写明是哪些（`TodayGap`：`{ check, platform, reason, whole }`——哪一类检测、哪个平台（认不出为 null）、原因 `timeout` / `rate_limited` / `auth` / `error`、这一类是不是整个没取到；同一类同一平台同一原因只一项，按提醒的先后排）；`hasData: false`（没有看得到的已发布本体、也没有检测结果）时界面不显示这一块。查看者返回空的 `ready`，不建行、不检测 |
| POST | /home/today/seen | `{ keys: string[] }`（≤ 20）：首页把这几条显示出来了。每类每天第一次显示时结算降频（上一次出现后没点过 → 连续忽略 + 1）。返回 `{ ok: true }` |
| POST | /home/today/feedback | `{ action, kind, key? }`：`open`（点了某个按钮，连续忽略清零）、`dismiss`（今天先不看，带 `key`，算一次忽略）、`mute`（不再提醒这类）、`unmute`（撤回 / 在设置里打开）、`reset`（恢复每天）。参数不对 400。返回 `TodayPrefsView` |
| — | — | 对话里复用「今天」（fix/jobs-today，`server/engine/today-answer.ts`）：Kumi 的只读工具 `today_brief { key? }` 读这一份（`server/today/brief.ts`），不现算（没算过或一天多没算时才现算一次）；首页「看看」「准备暂停」发的句子（`todayView` 的 `prompt`，中英日）逐字对上这个人「今天」里某条时，头一两轮由系统代答：`today_brief` → 名单表卡片（看看）/ 对名单里的对象编号调一次批量暂停（准备暂停）；问「今天有什么要注意的」（`todayIntent`）时先代答 `today_brief`。`KUMI_TODAY_ANSWER=off` 关掉代答 |
| GET | /home/today/prefs | 「个性化 → 首页「今天」」：`{ kinds: [{ kind, muted, cadence }] }`，`cadence` 是现在多少天最多出现一次（1 / 3 / 7：连续忽略 3 次起 3 天、6 次起 7 天） |
| POST | /onboarding/start | 对话式上手（`server/onboarding/service.ts`，类型 `shared/onboarding.ts`；仅登录，API Key 403）：首页打开时调用。这个人第一次进这个工作空间、还没有自己发起过会话（`sessions.createdBy` = 本人、`kind = conversation`）→ 在 Kumi 名下建会话「开始使用 Kumi」（按请求的界面语言），写入第一步，返回 `{ sessionId, created: true }`（界面换过去）；已经有这一行的（走过、正在走、或第一次进来时已经用过 Kumi）返回 `{ sessionId \| null, created: false }`。并发的两次只有一次建会话。条线按身份：所有者 `owner`、编辑者 / 成员 `member`、查看者 `viewer` |
| GET | /onboarding | `{ sessionId, state }`：自己的上手会话与走到哪一步（`OnboardingState`：`track`、`current`（null = 走完）、`done`、`skipped`、`role`、`via`、`await`（在等的那次运行或正在接的平台）、`rev`（每次推进 +1））；没有时都是 `null` |
| POST | /onboarding/act | 点选（只认当前这一步：不是当前步骤原样返回状态，重复点、两个标签页同时点都不跳步）。`{ step, choice }`：`role` + `pick`（`role`：`ads` / `ecommerce` / `content` / `lead`，成员那条线没有 `lead`；存成个人记忆，见 `/me/memory` 的 `structure.role`）；任一步 + `skip`；`connect` + `platform`（`meta` / `shopify` / `ptengine`，只给所有者那条线：Meta 按内置只读模板建好集成、进入接入，返回 `connect: { integrationId, name }`，界面打开填凭据的抽屉；没有内置模板的返回 `send`：替用户说「帮我接入 X 的数据」，Kumi 在这个对话里接）/ `check`（接好了没有：接好了就往下走）/ `upload`（返回 `prefill`：放进输入框的一句，界面打开选文件）/ `sample`（示例数据）/ `resume`（看过示例或跳过后回到接数据）；`answer` + `pick`（`{ key, value, label? }`，多个广告账户时选一个）/ `retry`；`today` + `accept`（`{ time: "HH:mm" }`，返回 `send`：建「今天」规则的那句话，这次运行由服务端代答 `create_rule`，出现有的规则确认卡）；`try` + `ask`（`{ text }` 必须是这一步给的问题之一，否则 400；返回 `send`）；`invite` + `done`（邀请链接生成好了）。返回 `{ state, send?, connect?, prefill? }`。没有上手会话 404 |
| POST | /onboarding/resume | 输入框上方「接着做」：把当前一步在会话最后再问一次（在等建规则 / 试一个那次运行时原样返回）。返回 `{ state }` |
| GET | /bootstrap | 当前用户、工作空间、配置类资产（**摘要**，见下文）、侧栏对话列表 `recentSessions`（`kind` 是 `conversation` 或 `automation`——自动规则建的会话也进对话列表、界面带「自动规则」标记，未归档、最近 30 个）、正在运行的会话 `activeSessions`（带 `activeRunStatus`，在等人的带 `pendingCount`）、近 7 天各 Agent 的顶层运行数 `agentRuns7d`（只数自己看得到的会话）、工作空间设置、固定的应用、界面配置 `ui`（侧栏提上来的项、首页「今天」的板块与来源，见「界面配置」；API Key 没有）、是否平台管理员、未读通知数、未读会话数 `unreadSessions`（见下文「已读与未读」）；`@` 选择器「交给 Agent 回答」组的 `popularAgentIds`（团队常用：最近 30 天里 @ 它回答——按顶层运行实际回答的 Agent `runs.agentId`——的人数最多的已发布 Agent，≤5；只数 `kind = conversation` 的会话，不含 Kumi。首页不再选 Agent，没有 `recommendedAgentId` / `recentAgentIds`）；主助手 `assistant: { agentId, canEdit, version, approval, autoApprove, memberAutoApprove, demoModel }`（`demoModel` = Kumi 现在会落到演示模型——与运行时同一个选择顺序（`server/engine/kumi.ts` 的 `kumiModelChoice`：「Kumi 助手」里选的 → 工作空间默认模型 → 行上的；沿用的模型已不可用也算），首页与 Kumi 会话的输入框上方据此提示「Kumi 还没有可用的模型」；`inheritFrom`（只在 `demoModel` 且是所有者时可能有）= 自己管着的另一个空间名，那里有能一键沿用的模型；`autoApprove` = 自己的「以后自动执行」，`memberAutoApprove` = 所有者是否允许成员设置自动执行）（`canEdit` = 编辑者及以上，能改「工作空间设置 → Kumi 助手」；`approval` = Kumi 会话的默认确认方式；没有 Kumi 时先补建。团队说明在 `settings.assistant.teamNote`，所有角色都读得到——会话页头 Kumi 的小卡片只读显示它）。不再带会话全量与最近运行：全部会话、⌘K 走 `GET /sessions` |
| POST | /workspaces | `{ name, plan?: "internal" }` 创建工作空间（仅登录）。同时建订阅与积分余额：套餐按 `KUMI_BILLING_DEFAULT_PLAN`（非生产默认「内部」）；`plan: "internal"` 只对平台管理员生效（别人传了忽略） |
| DELETE | /workspaces/:id | 删除工作空间（仅登录，只有这个工作空间的所有者；按路径里的 id 判定，不看 `x-workspace-id`）。请求体 `{ confirmName }` 必须与工作空间名**完全一致**，否则 400 `workspace_name_mismatch`；不是成员或不是所有者 403，API Key 403。有运行在跑（运行中、等确认、排队）时 409 `workspace_busy`，`details.sessions = [{ id, name }]` 是要先停止的会话——**不替你取消**：等确认、排队的内容要人看过再停，别的实例上的运行也没法在一个请求里确认停干净；后台任务（自动化、自动规则检查、评估）正在执行时同样 409，过几分钟再试。线上付款的订阅还在续费时 409 `workspace_subscription_active`（先在「套餐与账单」取消）。已发布的应用先在线上换成「已停用」，下线失败 409 `workspace_app_unpublish_failed`。通过后在一个事务里删掉这个工作空间在所有表里的数据（带 `workspaceId` 的表逐张删，没有的经会话 / 资产 / 数据表 / 评审单删，清单与理由在 `server/workspace-delete.ts`；只保留 `trial_claims` 试用防重领记录）：会话与运行、资产与版本、本体、自动规则与自动化及其定时任务、系统集成凭据、模型连接、记忆、通知、成员与邀请、API Key、审计、用量与账单。凭据先清空再删（sqlite 打开 secure_delete 并截断 WAL，库文件里不留密文）；服务端数据目录下这个工作空间的文件正文、上传、技能文件一并删除（别的工作空间存的同样内容在它自己的目录里，不受影响）。平台级审计（`workspaceId = "_platform"`）记一条 `workspace.delete`：谁、何时、工作空间名与成员 / 会话 / 资产数。删完后自己或其他成员一个工作空间都没有了，按注册时的逻辑给他建一个「<名字>的工作空间」。返回 `{ deleted: { id, name }, next: { id, name } }`，`next` 是调用者接下来该切到的工作空间 |
| GET | /billing/status | 账号菜单那一行（所有角色）：`{ plan, status, trialEndsAt, available }`——`plan` 为 `free / starter / pro / enterprise / agency_client / internal`，`available` 是可用积分（向上取整，可为负 = 透支中；「内部」套餐不限额度为 `null`） |

## 套餐与账单（所有者）

只接受登录的所有者（其他角色与 API Key 403；`GET /billing/status` 所有角色可读，见上）。金额一律是**最小货币单位整数**（分 / 円 / cent），积分是积分（向上取整）。海外（`KUMI_REGION=global`）用 Stripe 收卡；没配 `STRIPE_SECRET_KEY` 时是打桩——结账地址是 Kumi 自己的测试付款页，不发生收款。中国区（`cn`）只用对公转账。

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /billing?currency= | 总览：`{ subscription: SubscriptionView, balance: BalanceView \| null, invoices: InvoiceView[]（最近 24 张）, plans（升级对话框三列：入门 / 专业 / 企业，按当前币种的月付 / 年付价、额外席位价、企业版「起」价）, packs（积分包：积分数、价格、有效期）, currency, currencies（可选币种：付过款后只有一个；cn 只有 CNY）, payment: "card" \| "bank_transfer", testMode, salesEmail（企业版「联系我们」，`BILLING_SALES_EMAIL`，没配时 null） }`。`currency`（`USD` / `JPY`）：升级对话框切换币种时按这个币种给价格，不在 `currencies` 里的忽略（类型见 `shared/billing/types.ts`、`server/billing/payments.ts`） |
| POST | /billing/checkout | `{ plan: "starter" \| "pro", interval: "month" \| "year", currency?: "USD" \| "JPY" }` → `{ url }`（Stripe Checkout；打桩时 `/api/billing/fake-checkout/:id`）。席位 = max(套餐包含, 当前编辑者人数)。付完回到 `/#/settings/billing?checkout=success`（取消 `?checkout=cancel`），订阅由 webhook 开通——前端看到 `success` 时轮询 `GET /billing`。cn 400「请选择对公转账」；已有银行卡订阅 409（用 `/billing/change`）；付过款后换币种 400 |
| POST | /billing/credits/checkout | `{ pack }`（积分包标识，如 `pack_10k`）→ `{ url }`，一次性付款；到账后发放 12 个月有效的加购积分。免费版 402 `plan_required` |
| POST | /billing/offline-invoice | `{ kind: "subscription" \| "credits", plan?, interval?, pack?, details: { name, taxId?, address?, phone?, bank?, account?, email? } }`（只在 cn）→ 201 付款通知书 `{ invoice, payee: { name, bank, account } \| null, details, workspaceName, jpRegistrationNo }`。`invoice.reference` 是识别码（= 账单编号，付款附言填它），`dueAt` = 14 天后。套餐类**立即开通**（`status: pending_payment`），到账后发本期积分；14 天没到账回到原套餐。已有未付的 409 |
| POST | /billing/change | `{ plan, interval }`：已有银行卡订阅时改套餐 → `{ when: "now" \| "period_end", at }`。升级（含月付改年付）立即生效、Stripe 按剩余天数补差价、按本周期剩余比例补积分；降级（含年付改月付）本期结束生效（`subscription.scheduled`）。已取消 / 逾期中 409 |
| POST | /billing/cancel | 取消（本期结束生效，到期前可恢复；到期转免费版，数据保留） |
| POST | /billing/renew | 恢复已取消的订阅（到期前） |
| GET | /billing/seats/preview?seats=N | 加到 N 个编辑者席位：`{ seats, amountNow（现在按剩余天数收）, amountNext（之后每期整张账单：套餐加全部席位）, currency, interval（month / year，确认框写「每月 / 每年」） }`。只对银行卡订阅；线下付款 400「请联系我们」 |
| POST | /billing/seats | `{ seats }` 确认后立即生效（只能增加），返回 `{ seats }`；之后重试原来的改角色 / 邀请 |
| POST | /billing/portal | → `{ url }`：Stripe Customer Portal（换卡、看 Stripe 发票）。还没绑卡 400 |
| PUT | /billing/details | 开票信息（同上 `details`） |
| GET | /billing/invoices/:id | 一张账单：付款通知书可打印页的数据（同 `/billing/offline-invoice` 的返回） |
| GET · POST | /billing/fake-checkout/:id | 只在打桩模式：GET 是测试付款页（HTML，「支付成功」「支付失败」两个按钮），POST `result=success\|fail`（表单，303 跳回）或 JSON `{ result }`（返回 `{ redirect }`）。只有这次结账所属工作空间的所有者能用 |
| POST | /billing/stripe/webhook | Stripe webhook（不登录；读原始请求体验 `Stripe-Signature`，`STRIPE_WEBHOOK_SECRET`，打桩用固定的测试密钥）。签名不对 400；同一事件重复推送只处理一次（返回 `{ received: true, duplicate: true }`）；处理出错 500（Stripe 重试）。处理的事件见 [DEPLOY.md](DEPLOY.md)「Stripe」 |

**所有计费 402 的统一处理**（界面）：所有者弹升级对话框（积分用完停在「购买积分」；`seat_required` 且 `details.previewable` 弹席位确认框，确认后 `POST /billing/seats` 再重试原操作；`payment_overdue` 去「套餐与账单」），其他角色提示「已通知工作空间所有者」。服务端在统一错误处理里给**非所有者**（登录用户，不含 API Key）触发的计费 402 发所有者通知：`kind: "billing"`、`data: { event: "upgrade_requested", reason: <402 的 code>, feature? }`，同一工作空间同一原因（code + feature）24 小时内只发一次（已读也算）。

**平台管理员**（`PLATFORM_ADMIN_USER_IDS` / 已验证的 `PLATFORM_ADMIN_EMAILS`；API Key 与其他人 403「只有平台管理员可以操作」）：

| 方法 | 路径 | 用途 |
|---|---|---|
| POST | /admin/billing/invoices/:id/paid | `{ paidAt?, channelRef?（银行流水号）, note? }` 确认到账：账单 `open → paid`（已处理过 409），按账单生效——套餐转为正常并发本期积分、积分包发放加购积分；审计 `billing.invoice.paid` 记在客户工作空间，所有者收到通知 |
| POST | /admin/billing/workspaces/:id/invoices | 登记线下账单（日本請求書 / 合同账单）：`{ currency, subtotal, tax, externalNumber?, description?, dueAt?, applies: { type: "subscription", plan, interval, seats? } \| { type: "credits", pack } \| { type: "none" }, reason }` → 201。不立即改订阅，「确认到账」时按 `applies` 生效 |
| GET | /admin/quality?days=7 | 平台管理「回答质量」：质量把关每项检查按天（UTC，含今天，1–31 天）的次数 → `{ days: ["YYYY-MM-DD"…], rows: [{ checkId, action, counts: number[] }] }`；`checkId "*"` 的 `checked` 是这天查过的回答数，`action` = hit / log / shadow / miss / failed（server/engine/quality/telemetry.ts）。只读，不含任何原文 |
| POST | /admin/billing/stripe/catalog | 按 lookup_key 给当前上架的套餐与积分包建 Stripe 产品与价格（幂等；打桩直接返回）→ `{ lookupKeys, mode }` |
| GET | /admin/billing/workspaces?q=&filter= | 平台管理「订阅」的列表（最近新建的 50 个）：`q` 搜工作空间名称（包含、不区分大小写）、ID 或所有者邮箱；`filter` = `all` \| `awaiting`（有未确认到账的线下账单）\| `past_due` \| `paused`（Kumi 模型被暂停）。每行 `{ id, name, ownerEmail, plan, status, used（本周期已用积分）, total（本周期套餐积分；null = 不限）, awaiting, pastDue, paused, createdAt }`。实现 `server/billing/admin.ts` |
| GET | /admin/billing/workspaces/:id | 抽屉：`{ workspace, owners, subscription（SubscriptionView）, planEntitlements（套餐本身）, overrides（权益覆盖）, balance（BalanceView）, grantedThisPeriod, ledger（最近 20 条积分变动，不含每次使用）, invoices }` |
| PUT | /admin/billing/workspaces/:id | 改订阅 `{ plan, interval?（none \| month \| year）, seats?, periodEnd?（毫秒或 null）, overrides?（Entitlements 的部分键；null / {} 清空）, reason }`：原因必填（400「请填写原因」）；`overrides` 用 `validateCatalogData` 检查，有问题 400 并在 `details.problems` 列出。套餐变了：状态 `active`、清掉试用 / 等待到账 / 逾期 / 预约，由平台管理员管理（不自动续费）；本周期积分按 `applyPlanChangeCredits` 调整（改成「内部」= 不限，立即生效）。正在用银行卡按期自动付款的工作空间只能改 `overrides`，改套餐 / 周期 / 席位 / 到期日 409。审计 `billing.subscription.admin_update` 记在该工作空间。返回同 GET |
| POST | /admin/billing/workspaces/:id/grant | 发放积分 `{ credits, validDays?（默认 365）, reason }`：进「加购」批次，到期作废；审计 `billing.credits.grant`。返回 BalanceView |
| POST | /admin/billing/workspaces/:id/clawback | 扣回积分 `{ credits, reason }`：先扣加购（后到期的先扣），不够再扣本周期套餐包含（可以为负）；审计 `billing.credits.clawback`。返回 BalanceView |
| POST | /admin/billing/workspaces/:id/resume-models | 恢复被暂停的 Kumi 模型与平台托管沙箱（速度熔断、拒付）`{ reason }`：没有被暂停 409；审计 `billing.models.resume`。返回 BalanceView |
| POST | /admin/billing/invoices/:id/void | 作废未付的账单 `{ reason }`（已付 / 已作废 409）；付款通知书开通、仍在等待到账的套餐回到开通前。审计 `billing.invoice.void` |
| PUT | /admin/billing/invoices/:id/tax | 登记发票号码 `{ number（空 = 取消登记）, issuedAt?, reason }`，存在账单的 `taxInvoice.number / issuedAt`；审计 `billing.invoice.tax` |
| GET | /admin/billing/catalog | 价目：`{ plans: CatalogGroup[], packs: CatalogGroup[] }`，每组 `{ kind, key, current（当前上架的版本；积分包全部下架时 null）, versions: [CatalogEntry & { isDefault, current, resolved（合成后的完整套餐 / 积分包定义）}] }`。代码默认的版本用合成 id `default:<plan\|pack>:<key>` 表示 |
| POST | /admin/billing/catalog | 新建版本（草稿）`{ kind: "plan" \| "pack", key, version, data, note? }` → 201。版本号不合规 400；与已有版本或代码默认版本号重复 409；`data` 用 `validateCatalogData` 检查（负价格、缺币种、未知权益键……），有问题 400 + `details.problems`。审计 `billing.catalog.save` 记在操作人当前的工作空间 |
| PUT | /admin/billing/catalog/:id/status | 上架 / 下架 `{ status: "active" \| "retired", reason }`（原因必填）。上架：先按这一版建 Stripe 价格（打桩直接返回、中国区不建），再把同一套餐 / 积分包原来上架的版本改为下架——同一键始终只有一个上架版本，同一个草稿并发上架只成功一次（另一个 409）。`:id` 可以是 `default:…`（下架代码自带的积分包、或重新上架代码默认版本）。内部、免费版的权益随上架立即生效；付费套餐的新版本只影响新购买。审计 `billing.catalog.status` |

## 用量（所有角色）

所有者、编辑者看整个工作空间；成员、查看者（含按角色收窄后的 API Key）只看自己名下的用量（服务端强制 `userId = 自己`），`by=member` 403。积分在这两个接口里是**毫积分整数**（1 积分 = 1000），界面显示时向上取整到 1 积分。实现见 `server/billing/usage.ts`。

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /usage?range=&by= | `range`：`period`（本积分周期，默认）\| `last_period` \| `30d`；`by`：`source`（默认）\| `member` \| `agent` \| `model`；其他值 400。返回 `{ range: { from, to }（[from, to) 毫秒）, by, total, rows: [{ key, label, credits, inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens, minutes, calls, byok }], runOutAt, scope: "workspace" \| "self", balance: { used, total, unlimited, periodStart, periodEnd } }`。tokens 口径与运行行、CSV 相同：`inputTokens` 是没命中缓存的输入，缓存命中 / 缓存写入单列，合计 tokens = 四列之和（= 会话里每条回复的 tokens）；`calls` 是模型请求次数。`rows` 按积分从高到低、积分相同按 tokens 从多到少；自带 API Key 的调用（积分 0）和 Kumi 模型一样按所选维度拆开，一行里全是自带 Key 的调用时 `byok: true`（界面积分列写「不扣积分」），混用时 `credits` 只算 Kumi 模型的；平台托管沙箱合成一行（`key: "sandbox"`，「执行服务（分钟）」，四种分组都一样）。`total`（= 各行积分之和）与 tokens 合计四种分组都相等。`label` 按请求语言（成员名、Agent 名、Kumi 模型名；已删除 / 已移出的写明）；超过 200 行时尾部合成一行 `key: "rest"`「其余 N 项」。`runOutAt`：按近 7 天的日均用量（工作空间不满 7 天按实际天数，至少 1 天）估算工作空间积分池什么时候用完；够用到周期结束、近 7 天没用、不限额时 `null`，已经用完时等于现在。`balance` 是整个工作空间本周期的积分池（成员看到的也是工作空间的）：`used` 本周期已用、`total` = 已用 + 剩余（套餐包含 + 加购），`unlimited` 是不限额度的工作空间（内部套餐：权益 `monthlyCredits` 为 `null`；这时界面只写「本周期已用 X 积分 · 不限额度」，不看 `total`） |
| GET | /usage/export.csv?range=&tz= | 明细 CSV（UTF-8 带 BOM，按时间从新到旧，逐批写出）：时间（按 `tz` 时区）、成员、来源、Agent、模型、自带 API Key（是 / 否）、输入 / 缓存命中 / 缓存写入 / 输出 tokens、执行服务（分钟）、积分（三位小数，精确到毫积分）、运行 ID。范围与可见性同上；最多 100,000 行，超出时最后一行写「已达到导出上限 100,000 行，请缩小时间范围后再导出」 |

运行行（`GET /sessions/:id` 的 `runs[]`、`GET /runs/:id`）带 `credits`（毫积分；用 Kumi 模型才大于 0，pg 可能是字符串）、`cacheReadTokens`、`cacheWriteTokens`：会话里每轮最后一段回复旁显示「约 X 积分」，页头统计加上积分，美元费用只算自带 Key 的运行。页头的 tokens = `inputTokens + cacheReadTokens + cacheWriteTokens + outputTokens`（`shared/billing/credits.ts` 的 `totalTokens`），与回复下面的 tokens（`usage.totalTokens`）、「用量」页同一口径——Anthropic 等服务商的输入 tokens 不含缓存，长会话里只看 `inputTokens` 会只有几十。

## 成员与邀请（所有者）

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /members | 成员列表 `[{ id, name, email, role }]` |
| POST | /members | `{ email, role }` 邀请，`role` 为 `editor` / `member` / `viewer`；返回 `{ invite, inviteUrl, emailed }`，链接一次性、7 天有效；邮箱格式不对、邀请为所有者、缺角色或角色不认识时 400（人话）。`emailed` 表示是否发了邮件（见 [DEPLOY.md](DEPLOY.md)「邀请邮件」，默认不发） |
| GET | /members/invites | 待接受的邀请 |
| POST | /members/invites/:id/reissue | 重新生成邀请链接，旧链接失效 |
| DELETE | /members/invites/:id | 撤销邀请 |
| PATCH | /members/:userId | `{ role: "owner" \| "editor" \| "member" \| "viewer" }` 改角色。不能改自己；至少保留一位所有者；对方的 API Key 按新角色生效；记审计、通知对方 |
| POST | /members/:userId/transfer-owner | `{ confirmName }`（要与工作空间名称一致）转让所有者：对方成为所有者，自己改为编辑者。转给成员 / 查看者时多出一位编辑者，先查编辑者席位（402 `seat_required` / `plan_required`，同改角色） |
| GET | /members/:userId/handover | 移出前的交接情况：名下资产（按类型）、API Key、正在运行的会话 |
| DELETE | /members/:userId?transferTo= | 移出成员：名下有资产时必须指定接收人（同一事务转移资产、撤销授权、吊销其 API Key）；对方的会话不转移，归档并改为私有（返回 `archivedConversations`）；对方的个人 Agent 记忆删除 |
| GET | /invites/:token | 邀请信息（无需登录） |
| POST | /invites/:token/accept | 接受邀请：已登录（邮箱须一致）直接加入；新邮箱带 name、password 建号 |

## 设置（所有者）

| 方法 | 路径 | 用途 |
|---|---|---|
| PATCH | /settings/default-model | `{ providerId \| null }` 工作空间默认模型；null 时回到「最早建的、有密钥的连接」，都没有就是演示模型 |
| PATCH | /settings/publish | `{ enabled }` 应用发布开关（需要平台配置了发布） |
| GET / PATCH | /settings/sharing | `{ publicLinks }` 是否允许公开链接；关闭后已有公开链接立即失效 |
| GET / PUT | /settings/assistant | 「工作空间设置 → Kumi 助手」（编辑者及以上；成员、查看者、API Key 403）。返回 `{ settings: { agentId, teamNote, providerId?, model?, disabled: { skills, tools, mcps, integrations }, version, permissions }, catalog: { integrations, mcps, skills, tools: [{ id, name, description }] }, agents: [{ id, name, description }], canEdit, canEditPermissions }`——`permissions` 是规范化过的「权限与执行」（`{ approval: ask\|sandbox\|solo, autoApprove, memberAutoApprove, tableWrite, artifactEnabled, interactiveUi, workspaceAssets, memoryWrite, delegate: { mode: all\|some\|none, agentIds }, limits: { maxTurns, timeoutSeconds, approvalTimeoutSeconds, reasoningLevel } }`，没设过 = 默认），`agents` 是调用者看得到的已发布普通 Agent（委派「指定 Agent」的选项），`canEditPermissions` 只有所有者为真；——`catalog` 按调用者自己的权限列出能开关的项（与 Kumi 有效配置同一套筛选：非内置技能、启用中的工具、选了工具的 MCP、已发布的系统集成）。`PUT` 的 body 全部可选：`teamNote`（≤4,000 字，超了 400）、`providerId`（`null` = 跟工作空间默认模型；不存在的连接 400）、`model`、`disabled`（每一类给的是调用者看得到的项里关掉的那些，看不到的项保留原来的开关）、`baseVersion`（打开页面时的版本号，之后别人保存过就 409）、`permissions`（部分字段即可，与原来的合并后规范化：数字夹到允许范围，`delegate.agentIds` 只收调用者看得到的已发布普通 Agent、看不到的保留原样；真有改动而调用者不是所有者时 403）。有改动才 `version + 1`，审计 `assistant.settings.update`（版本号、改了哪几项、团队说明字数、各类关掉的个数；改了权限时带 `permissions`（改了的键）与 `approval`，默认确认方式改成自动运行时 `soloEnabled: true`）；下一次运行就按新设置解析 |
| GET / PUT | /settings/timezone | 工作空间时区 `{ timezone, canEdit }`（`server/workspace-timezone.ts`）：自动化、自动规则的检查时间、提醒汇总与指标切日期都按它（= 公共本体的时区，没有公共本体时用工作空间记下的，再没有是 UTC）。新建工作空间（`POST /workspaces`、注册时的第一个空间）记下请求头 `x-time-zone`（创建者浏览器的时区），新公共本体按它建；没带的，所有者第一次 `GET /bootstrap` 时补记，公共本体还是空的、时区还是默认 UTC 时一起改。`PUT { timezone }` 只有所有者（403），不认识的时区 400；同时改公共本体的时区，审计 `settings.timezone`。界面在「工作空间设置 → Kumi 助手 → 时区」 |
| PATCH | /settings/personal-memory | `{ enabled }` 工作空间整体打开 / 关闭个人记忆（默认开；存在 `settings.personalMemory`，bootstrap 的 `settings` 里能读到）；关掉后不整理、不注入，已有条目保留。审计 `settings.personalMemory` |
| GET | /audit?limit=&before=&… | 操作审计（默认 100 条、最多 500），可按动作、操作人等筛选。每条带服务端补好的 `actorName`、`targetName`、`targetKind`、`targetAvailable`：资产（含评审单 `review`、自动化 `automation`）按查看权限给名字；运行记录（`run.*`）的对象是它所在的会话（`targetId` 是会话 id）；自动规则（`targetKind: "ontology_rule"`）给标题、本体对象（`ontology_object`）给标题属性的值与 `targetType: { name, title }`，两者都带 `targetOntology: { id, layer }`、按所在本体的查看权限给名字 |
| GET | /audit/export.csv?…&tz= | 审计导出 CSV（最多 5 万行） |
| GET / POST | /api-keys | 列出 / 创建 API Key（明文只回一次）：`{ name, role?, agentIds?, expiresInDays? }`。`role` 为 `editor`（默认）/ `member` / `viewer`；`expiresInDays` 不传默认 90 天，传 `null` 长期有效 |
| DELETE | /api-keys/:id | 吊销 |

## 模型连接

| 方法 | 路径 | 用途 |
|---|---|---|
| POST | /providers/test | 测试还没保存的表单配置 `{ id?, name, data, secret? }`，不落库；界面的「测试并保存」先调它，通过才保存（所有者、登录用户，API Key 不行）。带 `id` 不带 `secret` 时只有协议、地址、内置服务商都没变才复用已存的 Key，变了 400 要求重填；`id` 是沿用来的模型时 403（改用 `POST /providers/:id/test`） |
| POST | /providers/:id/test | 测试已保存的连接（所有者） |

两个测试接口失败时回 400，`error` 是一句人话（指出该检查 API Key / 模型 ID / Base URL 哪一项，不含上游原文），`code: "provider_test_failed"`，`details: { kind, detail? }`：`kind` 为 `auth` / `quota` / `rate` / `busy` / `model` / `gateway` / `timeout` / `network` / `setting` / `status` / `unknown`；`detail` 是上游原文去掉 HTML 标签、脱敏、截到 300 字（界面「查看详情」里展开），完整原文写服务端日志（`模型连接测试失败`）。
| POST | /providers/:id/copy | `{ workspaceId, confirmCredentials?, makeDefault? }` 把这个模型连接复制到调用者管理的另一个工作空间（`server/provider-copy.ts`，与 `/integrations/:id/copy` 同一套规则）：仅登录（API Key 403）；源和目标都要是所有者，否则 403，不在目标里、空间不存在与不是所有者同一句话；同一个空间 400；平台托管的「Kumi 模型」400（每个空间自带）。定义按新建同一套校验（`validateResource` + `validateUrl`，私网地址照样拒绝），不过 400、什么都不建。有 API Key 时必须 `confirmCredentials: true`，否则 400 `confirm_credentials`。Key 在服务端解密后由主密钥 + 新 IV 重新加密写入，不出现在响应、日志、审计、通知、错误里。锁目标工作空间后算名称，重名换成「名称 (2)」，并发复制不撞名。复制后用目标里存好的那一份试连一次（与「测试」同一路径），结果是人话、经脱敏。`makeDefault: true` 且试连通过时：目标的默认模型与「Kumi 助手」用的模型都换成它（一个事务；审计 `settings.defaultModel`、`assistant.settings.update`）；没通过就不设并在 `notes` 说明。返回 201 `{ id, name, workspaceId, workspaceName, renamed, credentials: { apiKey }, madeDefault, test: { ok: true \| false \| null, message }, notes[] }`。审计：源 `provider.copy_out`；目标 `resource.create`（`copiedFrom`）与 `provider.copy_in`。源空间的其他所有者收到站内通知 `provider_copied` |
| GET | /providers/:id/copy-preview | 复制对话框的预览 `{ credentials: { kinds: ["api_key"] \| [] } }`（只有类别；源空间所有者、仅登录） |
| POST | /providers/inherit | 「Kumi 还没有可用的模型」提示里的一键沿用（`server/provider-inherit.ts`）：所有者、登录用户；在当前空间放一条只读引用，指向自己是所有者的另一个空间正在用的默认模型，不复制 Key；当前空间还没有可用的默认模型时设为默认。已经有沿用来的连接时返回它；找不到能沿用的 404。201 `{ id, name }` |
| GET | /providers/copy-sources | 「从其他工作空间复制」的候选：调用者在当前空间是所有者时，列出他是所有者的其他工作空间里可复制的模型连接 `[{ workspaceId, workspaceName, providers: [{ id, name, inUse, hasSecret }] }]`（`inUse` = 那个空间正在用的；没有地址、没有 Key、没有服务商 / 模型名，不含 Kumi 模型与沿用来的连接；名称、协议、地址、模型都一样的副本只列一次，留那边在用的或最早建的）；复制时以来源空间的 `x-workspace-id` 调 `POST /providers/:id/copy`，`workspaceId` 填当前空间 |
| GET | /providers/catalog | 内置模型列表：服务商、模型、上下文窗口、价格与能力，用于 `protocol: "builtin"` 的连接（所有者） |
| GET | /providers/openrouter/models | OpenRouter 模型列表 |

## 配置类资产（Agent、工具、MCP、模型连接、记忆、系统集成）

| 方法 | 路径 | 用途 |
|---|---|---|
| GET / POST | /resources | 读取（摘要，与 bootstrap 相同）/ 创建 |
| GET / PUT / DELETE | /resources/:id | 读取（全文）/ 更新 / 彻底删除（需要管理权限；仍被 Agent 引用时 409）；拿摘要（`data._summary`）去 PUT / POST 返回 409 `summary_write`；工具的 `data.skillId`（附带它的技能）新挂上 / 改挂时调用者要能编辑那个技能，否则 403「只能把工具放进你能编辑的技能里」。彻底删除技能时附带的工具以删除人的身份处理：他能管理的一起删，管不了的只摘掉 `skillId` |
| GET | /resources/:id/versions | 修改历史 |
| POST | /resources/:id/rollback | `{ version }` 回滚 |
| POST | /agents/:id/publish | 草稿 → 已发布。有缺项时 400，`code: "publish_blocked"` 并列出缺什么；记审计 `agent.publish`（仅登录，编辑者以上） |
| POST | /agents/:id/unpublish | 改回草稿；记审计 `agent.unpublish`（仅登录，编辑者以上） |
| POST | /agents/:id/auto-approve | `{ tool, enabled }` 把工具加入或移出免确认名单；Kumi 的按人生效：写进调用者自己的 `settings.assistant.userAutoApprove[userId]`（成员以上），只放行他自己发起的 Kumi 运行，在任何确认方式上限下都生效（上限只约束会话的确认方式）；团队记忆、读到外部内容后的记忆写入、自动规则会话、本体动作 `approval.when` 命中仍每次确认；所有者在「权限与执行」关掉「允许成员设置自动执行」（`permissions.memberAutoApprove: false`）时所有人（含所有者）的个人授权都不放行、`enabled: true` 返回 403（撤回照常），名单照存，重新打开恢复。`enabled: true` 只收存在的工具（`server/engine/grantable-tools.ts`：内置工具 `shared/tool-names.ts`、调用者看得到的自定义工具 / 系统集成动作 / MCP 服务、本体动作，或这个 Agent 最近运行的确认卡上出现过的），认不得的 400；撤回不校验 |
| POST | /agents/draft | 新建页的起草（仅登录，编辑者以上）：`{ description (1–2000), refine? (≤ 200), previous?: { name, prompt } }` → `{ draft, suggestions, dropped, clamped, lang, provider }`。用「Kumi 助手」设置里的模型连接（没配时用工作空间默认模型；审计 `providerSource`）一次结构化输出（强制调用 `submit_agent_draft` 工具，正文里的 JSON 也接受），服务端校验，不合格带原因重试，最多 3 次；上一稿结构对、只是被措辞 / 一致性规则退回时，重试只让模型交改过的指令（`revise_agent_instructions`），其余字段沿用上一稿；改过一次仍因一字不差的同一原因被退回（模型改不掉）时不再发第三次，直接交这一稿（审计 `lenient: "repeat"`）。一次起草有总时限（`AGENT_DRAFT_BUDGET_MS`，默认 100 秒）：上游暂时不可用（429 / 5xx / 网关并发上限 / 连接断开）指数退避后重发（1、2、4、8 秒封顶，最多 6 次，不占 3 次尝试）；到点或上游一直不可用时，手里有结构对的稿就交它（200，审计记 `lenient`），一稿都没有 → 504 `draft_timeout`；用户关页面 / 断开连接 → 499。`draft.capabilities` 只来自当前用户能用的（`shared/agent-draft.ts` 的 `allowedCapabilities`），越界的过滤并计入 `dropped`。描述里指定了名字（叫「…」/ named "…"）时 `draft.name` 就是它。本体不进 `capabilities`：只在描述提到本体里的类型、指标（或本体名、「口径」「本体」）时放进 `optional`（理由写相关的内容），无关的不推荐。默认只推荐只读能力：会写入外部系统或交出工作的（有写操作的系统集成、要确认的工具、其他 Agent）描述里没提到对应需要时放进 `draft.optional`（「可以再加」，默认不选）；模型推荐的 `alsoUseful`（适合这个角色、描述没要求的，至多 2 个）也进 `optional`；产出是方案 / 表格 / 报告、工作空间又连着能写的表格或文档（Sheets、Notion……）时，模型没推荐服务端也补进 `optional`。默认只开交互卡片；产出资产要描述或指令里有交付物（报告、文档、页面、文件、看板）且指令写明存什么，否则挪进 `optional`；记忆要模型推荐。指令里点名了没选的只读能力（或描述要求了的写操作）→ 直接选上；提到被挪进「可以再加」的写操作、把没接入的系统当成步骤（从它取数、往它写；只说「请用户提供」不算），或写了「所有数字都用 X 核算」这类绝对说法 → 带原因重试（最后一次照收）。中文 / 日文的指令里混进英文模板句（「call X when needed」）→ 带原因重试，最后一次换成起草语言的说法。系统提示词带今天的日期与时区（请求头 `x-time-zone`），开场问题等用相对时间或离今天近的日期。`draft.permissions` 是编辑页「高级 · 权限」那一组：`{ soloMode: false, memoryWrite, sandboxTools, sandboxConfirm: false, skillCreator, appCreator, integrationCreator, autoApprove: [] }`——模型只能给五个布尔值，描述里没有对应需要（跨会话记住、处理文件或代码、沉淀技能、要做应用或页面工具、对接新系统）的关掉并列在 `clamped`；`appCreator` 还要工作空间配好执行环境并开通应用发布，开了一并开 `sandboxTools`；Solo、免确认的工具永远不开。按意图初始化（2026-10-10）：`draft.templates`（0–2 个提示词模板，名字修成模板规则、修不出来的丢掉，参数与正文里的 `$N` 对齐、缺的补名字）、`draft.reasoning`（`{ level: "off" | "medium", reason }`，只在默认模型连接 `supportsReasoning` 时有，否则 `null`，工具里也不给模型看这个字段）、`draft.runLimit`（`{ tier: "light" | "analysis" | "long", reason }`，三档见 `shared/agent-draft.ts` 的 `RUN_TIERS`：20 轮 · 10 分钟 / 60 轮 · 1 小时 / 200 轮 · 6 小时，缺省长任务）、`draft.evalCases`（3–5 条 `{ input, expected }`，去重去空）。这几项类型不对的整项丢掉、越界的修正，不为它们重试；schema 里没有 Solo、运行轮数这类字段，描述里怎么写都到不了草稿。没有可用模型 409 `no_model`；限频 429（每人每分钟 6 次、每个工作空间每天 300 次，`AGENT_DRAFT_PER_MINUTE` / `AGENT_DRAFT_PER_DAY` 可改）；模型失败或一直不合格 502 `draft_failed`（上游暂时不可用、重试用完时 `details.retryable = true`）；超时 504 `draft_timeout`。写审计 `agent.draft`（次数 `attempts`、模型请求数 `requests`、上游重试 `upstreamRetries`、改稿 `revisions`、到点交稿 `lenient`（`budget` / `timeout` / `upstream` / `attempts` / `repeat`）、耗时 `ms`、每次被拒的规则 `rejections`（`schema` / `short` / `language` / `unpicked` / `unpicked_write` / `unconnected` / `absolute` / `english_template` / `residue`（指令里有描述、能力、本体都没提的 ROAS、订单、Google Analytics、Shopify）/ `confirm_first`（指令要求每次先确认一串事），可用 `+` 连）、自动选上的个数 `autoPicked`、软规则 `soft`（`artifact`；评估用例少于 3 条记 `evalCases`）、模板数 `templates`、评估用例数 `evalCases`、运行档位 `runTier`、推理 `reasoning`、token、费用、模型，不记描述原文） |

创建格式：`{ "kind": "agent|tool|mcp|memory|provider|integration", "name": "名称", "data": {…}, "secret": "可选密钥" }`。技能必须走上传接口；应用只能经发布产生。规则：

- 都需要编辑者以上；模型连接、工具、MCP 只有所有者能建和改；系统集成带 `secret`（工作空间凭据）时只有所有者能写。
- Agent 的 `data.status` 由服务端决定：新建是 `draft`，**新建时传 `status: "ready"` 返回 400 `use_publish`**（提示先创建、再调 `POST /agents/:id/publish`，发布要经过发布前检查；2026-10-09 起，以前是静默改成草稿）；`PUT` 保留原状态（传什么都不改，编辑器里可能是过期的状态），只能经 `/agents/:id/publish|unpublish` 切换。
- 省略 `secret` 表示保持原密钥，传空字符串表示清除。读取只返回 `hasSecret`。
- Agent 的 `data.memoryWrite`（允许保存记忆）要有 `data.memoryEnabled`（记忆，默认开）：两个同时给、`memoryEnabled: false` 时 `memoryWrite` 存成 `false`（`shared/agent-memory.ts`，与编辑页同一条规则）。
- Agent 的 `data.appCreator`（能做应用，默认关）要有 `data.sandboxTools`（能运行代码、处理文件）：`sandboxTools` 不是 `true` 时 `appCreator` 存成 `false`（`shared/agent-sandbox.ts`，与编辑页同一条规则）。能做应用决定内置技能 `app-creator` 与 `publish_app` 工具（还要平台开通执行服务、工作空间开通应用发布）；只开沙箱不再带它们。
- Agent 的 `data.workspaceAssets`（读取工作空间资产，默认 `true`，老数据没有这个键时按开）：开着时运行带只读、免确认的 `search_assets` / `read_reference` / `query_table`，按运行用户的权限检索、读取页面、文件、消息、数据表、应用、本体（元信息）、对话、目录，每轮用户消息后附一条隐藏的「可能相关的资产」提示；`false` 时只能读用户 @ 的内容（`read_reference` / `search_references` 只在会话有引用范围时提供）。没有新增接口，见 [ARCHITECTURE.md](ARCHITECTURE.md)「工作空间资产：按意图检索与读取」。
- bootstrap 的 `ruleMail`（可选）：账户菜单「自动规则的提醒同时发邮件（每天一封）」的开关值；只在部署配了邮件服务（`KUMI_MAIL_PROVIDER` 不是 none）、且工作空间里至少有一条通知别人（负责人、本体所有者或指定成员）的自动规则时才有，没有这个字段就不显示开关。邮件底部的关闭链接是 `#/?account=mail`，打开账户菜单。
- bootstrap 的 `user.emailVerified`（`GET /auth/status` 的 `user` 同样带）：邮箱是否已验证；账号设置据此在邮箱旁显示「未验证 · 重新发送」或「已验证」。`platformAdmin`（可选）：`{ via: "userId" | "email" | null, pendingEmail }`——平台管理员身份来源（按 `PLATFORM_ADMIN_USER_IDS` / 按已验证的 `PLATFORM_ADMIN_EMAILS`），或邮箱在名单里但还没验证（`via: null, pendingEmail: true`）；与平台管理员无关的人没有这个字段。
- bootstrap 的 `settings.sandboxReady`：平台开通了执行服务没有（服务端 `CF_SANDBOX_URL` / `CF_SANDBOX_TOKEN` 配齐，与 `platformSandbox()` 同一判断；所有工作空间相同，没有修改接口，见 [SANDBOX.md](SANDBOX.md)）；和 `settings.publish.available / enabled` 一起是前端算内置技能条件的依据（`shared/builtin-skills.ts` `builtinEnvOf`）。`settings.platformHosts`：预览窗口可以嵌入的平台主机（执行服务与发布地址的主机），不含凭据。bootstrap 不再有 `sandboxMode` / `sandboxUrl` / `e2bTemplate` / `hasSandboxKey` / `cloudflare`。
- Agent 的 `data.avatar`（可选）：`{ type: "image", data, thumb }`（256px 与 64px 的 `data:image/(png|jpeg|webp);base64,` 内联图，服务端按文件头核对类型与宽高，data ≤ 200 KB、thumb ≤ 24 KB，不收 SVG）、`{ type: "emoji", value }`（一个表情）或 `{ type: "icon", value }`（`shared/agent-avatar.ts` 名单里的图标）；不带就是默认（底色 `color` + 名称首字）。`POST / PUT /resources` 的请求体上限 400 KB。
- Agent 的 `data.ontology`（绑定的本体，默认 `{ ids: [], actions: [] }`）：`ids` 是本体资产 id（公共本体或场景，最多 5 个；写 `"core"` 时换成公共本体的 id），新绑定的要调用者能查看，不存在 404，超过上限 400；已经绑定着的只要求还存在（看不到也保留，与其他引用一样标在 `hiddenRefs`）。`actions` 是允许执行的本体动作全名（公共本体原名，场景 `slug.name`，最多 30 个，默认空）。运行时只用运行者能查看、已发布的本体：系统提示词有一节 `<ontology>` 摘要，工具有 `describe_ontology` / `resolve_entity` / `query_objects` / `compute_metric`（免确认，结果形状见「本体的实时查询与指标结果」），`actions` 里选上、运行者能编辑的动作各一个 `onto_<全名，点换成下划线>`（要确认，见「本体动作」）。这是「资产只通过 @ 给 Agent」的唯一例外。
- bootstrap 与 `GET /resources` 的配置类资产是**摘要**（`data._summary: true`）：Agent 不带 `prompt`、图片头像只带 64px 的 `thumb`（不带 `data`），技能不带 `body` 与 `digest`，系统集成的每个动作只有 `name / title / method / path / effect / approval`。编辑页、抽屉要全文时 `GET /resources/:id`。
- `/resources` 返回值带 `assetKind`、`ownerId`、`visibility`、`parentId`、`permission`。看不到的资产一律 404，有查看权限但没有编辑 / 管理权限时 403。
- 文件资产（`kind: "artifact"`、`data.format: "file"`）的正文只能由服务端存入（Agent 的 `save_asset`、应用的 `assets.write`）：`POST /resources` 新建文件资产一律 400 `file_asset_server_only`；`PUT` 时 `data.sha` 只能省略（保持当前）或是这个资产当前 / 历史版本里的（否则 400 `file_sha_not_in_history`），`size`、`mimeType`、`entries` 以那一版服务端记下的为准，客户端给的忽略；文件名、描述照常可改。任何路径登记文件资产时，新出现的 sha 都要是写入者自己存过的正文（否则 400 `file_blob_not_held`）。
- 模型连接（`kind: "provider"`）的接口地址 `data.baseUrl` 只给工作空间所有者：bootstrap、`GET /resources`、`GET /resources/:id` 给其他角色时去掉这个字段（运行时读连接不受影响）。

## 技能与 MCP

| 方法 | 路径 | 用途 |
|---|---|---|
| POST | /skills | `{ filename, base64 }` 上传 `SKILL.md` 或 ZIP |
| GET | /skills/example | 下载示例 SKILL.md |
| GET | /skills/:id/content?path=… | 读技能文件文本 |
| GET | /skills/:id/file?path=… | 下载技能文件 |
| GET | /skills/:id/download | 下载完整技能 ZIP |
| GET | /skills/:id/env | 技能声明的环境变量（`SKILL.md` 的 `metadata.env`）：`{ vars: [{ name, workspace, user }], canEditWorkspace }`，`workspace` / `user` 为 `null` 或 `{ updatedAt, updatedBy: { id, name } }`（`user` 只是调用者自己的）；**从不返回值** |
| PUT | /skills/:id/env/:name | `{ scope: "workspace" \| "user", value }` 写入 / 替换一个值（前后空白去掉，最长 32000 字符）；`workspace` 要所有者，`user` 成员以上写自己的；只认技能声明过的名字；只能由登录用户在界面里调用（API Key 不行）；返回同 GET；审计 `skill.env.set` 只记名字与范围 |
| DELETE | /skills/:id/env/:name?scope=workspace\|user | 删除一个值，权限同 PUT；审计 `skill.env.clear` |
| POST | /mcp/:id/discover | 连接 MCP、发现工具（所有者）；成功清掉 / 失败写入这个连接的 `mcp_health` |
| GET | /mcp/health | 本空间里最近一次连不上的 MCP 连接：`{ [mcpId]: { problem: "auth" \| "unreachable", reason, failedAt } }`（连上了就没有这一项；只给本空间、调用者看得到的连接） |
| POST | /mcp/:id/authorize | 发起 MCP OAuth，返回授权地址（所有者）；可带 `{ returnTo }`（站内 `#/…`，回调页「回到 Kumi」回到这里） |
| GET | /mcp/oauth/callback | MCP OAuth 回调；结果是回调页（server/oauth-page.ts） |

## 系统集成

系统集成是 `kind: "integration"` 的配置类资产：一个外部 HTTP API 的地址、认证方式（`none` / `api_key` / `bearer` / `basic` / `oauth2` / `aws_sigv4`）、可选的额外密钥请求头（`secretHeaders`）和一组动作。定义的结构见 `server/integrations/schema.ts`；增删改走上面的 `/resources`。凭据按 `credentialScope` 存：`workspace` 是工作空间共用一份（所有者填），`user` 是每人连接自己的账号。

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /integrations/connections | 能看到的每个集成的连接状态；成功取过数的带 `lastUsedAt`（毫秒，`server/integrations/usage.ts`：调用引擎成功返回时记，同一集成 60 秒内只写一次），连接页卡片据此写「最近一次取数 11:29」 |
| GET | /integrations/:id/connection | 一个集成的连接状态；OAuth 授权码集成另带 `redirectUri`（客户端凭据不带） |
| PUT | /integrations/:id/credentials | `{ scope: "workspace" \| "user", credentials }` 填凭据（工作空间凭据只有所有者能填；仅登录）。`credentials` 按认证方式给 `apiKey` / `token` / `username`+`password` / `clientSecret` / `aws: { accessKeyId, secretAccessKey, sessionToken? }`；没给 `headers` 时保留已有的额外请求头。对话里按标准接入的只读草稿集成（`server/integrations/auto-publish.ts`）：填好后试调用一次，通过就自动发布，返回带 `autoPublished: true`；没通过时带 `autoPublishNote`（人话原因），集成保持草稿 |
| PUT | /integrations/:id/credentials/headers | `{ scope, headers: { 头名: 值 } }` 逐个设置额外请求头，空串清除；只接受定义里声明的头。头在哪个范围：工作空间凭据的集成、以及每个人凭据集成里 `shared: true` 的头是 `workspace`（所有者），其余 `user`（自己）。审计 `integration.credentials.headers` 只记头名（仅登录） |
| DELETE | /integrations/:id/credentials?scope= | 清除凭据（仅登录） |
| PUT | /integrations/:id/oauth-app | `{ clientId, clientSecret? }` 登记 OAuth 应用；换 `clientId` 会清掉已有凭据（所有者，仅登录）。客户端凭据（`client_credentials`）的集成带了 `clientSecret` 时立即向令牌地址换一次访问令牌：成功返回 `connected: true`；令牌地址拒绝时 409 `integration_not_connected`（Client ID / Secret 已保存，连接状态 `needsReauth: true`，重新填 Secret 后清除），连不上或 5xx 时 502 |
| POST | /integrations/:id/oauth/start | `{ scope, returnTo? }` 发起授权，返回 `{ authorizeUrl }`（PKCE，state 10 分钟有效；没登记 Client ID 时 409 `integration_setup_required`；客户端凭据的集成 400，不需要授权） |
| GET | /integrations/oauth/callback | OAuth 回调；地址是 `KUMI_PUBLIC_URL`（没配时按请求的 Host）加 `/api/integrations/oauth/callback` |
| POST | /oauth/restart | 回调页的「重新连接」（同源表单，`kind`=mcp/integration、`id`、`ws`、`returnTo`）：用同一个发起入口重新拿授权地址，303 跳过去；出错时返回回调页 |
| POST | /integrations/:id/setup-request | 非所有者请所有者完成设置（站内通知，未读期间不重复发） |
| POST | /integrations/:id/test | `{ action, input, confirm? }` 试调用一个动作，返回 `{ ok, status, data, truncated }`；写操作要编辑者以上并带 `confirm: true` |
| GET | /integrations/:id/publish-check | 发布前检查：`{ problems, warnings, usage }` |
| POST | /integrations/:id/publish | 草稿 → 已发布；有 `problems` 时 409。记审计 `integration.publish` |
| POST | /integrations/:id/unpublish | 改回草稿 |
| GET | /integrations/:id/copy-preview | 复制前的预览（源空间所有者，仅登录）：`{ workspace: { kinds, headers }, user, needsAuthorization }`——会带走哪几类全空间凭据（`api_key` / `token` / `basic` / `client_secret` / `aws` / `headers`，只有类别和请求头个数，没有值）、带不带调用者本人的个人连接、目标要不要授权（授权码 OAuth） |
| POST | /integrations/:id/copy | `{ workspaceId, confirmCredentials? }` 把这个集成复制到调用者管理的另一个工作空间（仅登录；源和目标都要是所有者，否则 403，不在目标里与不是所有者同一句话；同一个空间 400）。定义按新建同一套校验（不过 400）。带走：定义、动作、发布状态、全空间的静态凭据（API Key、token、用户名密码、AWS、Client Secret、额外请求头）与调用者本人的个人凭据（别人的不带）。**OAuth 令牌一律不复制**：授权码模式目标是「还没授权」，要在目标授权一次（`test.needsAuthorization: true`）；客户端凭据的缓存令牌不带。要带走全空间凭据时必须 `confirmCredentials: true`，否则 400 `confirm_credentials`（`details` 是类别）。凭据在服务端解密后重新加密写入，不出现在响应、日志、审计里；返回文案经脱敏。建草稿、写个人凭据、发布在同一个事务里；标识或名称被占用时换成 `slug-2` / `名称 (2)`，并发撞标识重试。源已发布时按发布前检查发布，没过就留草稿并在 `publishProblem` 说明。复制完在目标用第一个不需要参数的读取动作试连一次。返回 201 `{ id, name, slug, workspaceId, workspaceName, renamed, status, publishProblem?, credentials: { workspace, user }, test: { ok: true \| false \| null, needsAuthorization?, status?, action?, message }, notes[] }`。审计：源 `integration.copy_out`；目标 `resource.create`（`copiedFrom`）、`integration.copy_in` 与试连的 `integration.call`。源空间的其他所有者收到站内通知 `integration_copied`（谁、哪个集成、复制到哪、带没带凭据） |

额外请求头与 AWS 签名：

- 定义里 `secretHeaders: [{ name, description?, required?, shared? }]`（最多 10 个）。`name` 只能是字母、数字和 `-`，大小写不敏感地唯一；不能是 `Authorization`、`Proxy-Authorization`、`Host`、`Cookie`、`Connection`、`Content-Length`、`Content-Type`、`Transfer-Encoding` 等或 `X-Amz-*`，不能和 `headers` 或 API Key 的头重名。`required` 默认 true。固定的 `headers` 里出现名字像密钥的头时 400，提示改用 `secretHeaders`。
- `auth: { type: "aws_sigv4", aws: { region, service } }`：基础地址是 `<服务>.<区域>.amazonaws.com` 时区域必须一致。每次调用签 `X-Amz-Date`、`X-Amz-Security-Token`（有 Session Token 时）、`Authorization`；S3 另带 `X-Amz-Content-Sha256`。
- 连接状态（`/connection`、`/connections`）在声明了额外请求头时多两项：`headers: { 头名: 是否已填 }`（任何角色看到的都只有是否）、`authorized`（主认证本身齐了没有）；`connected` 要求必填的头也填了。必填的头没填时调用 409 `integration_not_connected`，说明里带头名。

OAuth 2.0 的两个选项（`auth.oauth`）：

- `grantType`：`authorization_code`（默认，用户在平台授权页同意，PKCE）或 `client_credentials`（客户端凭据：用 Client ID 与工作空间凭据里的 `clientSecret` 直接向 `tokenUrl` 换访问令牌，服务端对服务端，例如 Shopify 开发者后台的应用）。客户端凭据不需要 `authorizeUrl`，只能 `credentialScope: "workspace"`；`scopes` 不为空时换令牌带 `scope` 参数。引擎在没有令牌或令牌 60 秒内过期时换新的（并发调用只换一次，多实例靠凭据行锁串行），平台返回 401 时重换一次再试一次；令牌地址 4xx（429 除外）标记 `needsReauth`、调用 409，5xx / 429 / 连不上 502、不标记。连接状态只看 Client Secret 填了没有、令牌地址拒绝过没有，不给 `expiresAt`。
- `tokenHeader` / `tokenPrefix`：访问令牌放进哪个请求头、带什么前缀（两种 `grantType` 都适用）。都不填是 `Authorization: Bearer <令牌>`；只填 `tokenHeader` 时不带前缀；`tokenPrefix: ""` 表示不带前缀。例如 Shopify：`tokenHeader: "X-Shopify-Access-Token", tokenPrefix: ""`。`tokenHeader` 不能是 `Authorization` 以外的保留头，不能和 `headers`、`secretHeaders` 重名；`tokenPrefix` 是一个词（字母、数字、`_`、`-`，最多 40 个字符）。

确认与审计（三条调用路径一致）：

- **确认**：Agent 工具按 `approval ?? effect === "write"`；应用的 `kumi.integrations.call` 对写动作按 `approval ?? true`（读动作在应用里不确认）——第一次 `POST /apps/:ref/invoke` 返回 `{ confirm }`，Kumi 页面弹确认卡（与 Agent 同一套预览），使用者允许后带 `confirmed: true` 再发才执行；工具后端（可写应用令牌）的调用不再确认（那次工具调用已经确认过）；试调用的写操作要带 `confirm: true`。
- **审计 `integration.call`**：Agent 工具（含 Kumi 接入数据时的 `test_integration`）与应用调**写动作**时，成功、平台非 2xx、抛错都记一条：操作人、集成（target）、`action`、`status`（抛错时 `null`）、`ok`、失败时的 `code` / `error`、`input`（经工作空间脱敏器，与操作记录同一套；JSON 超过 4000 字时存截断后的文本并带 `inputTruncated: true`）、来源 `via: "agent"`（`agentId`、`sessionId`、`runId`）、`via: "app"`（`app`）或 `via: "ontology"`（本体集成动作：`ontologyAction` 动作全名、`origin` 发起方式 `agent` / `automation:<id>` / `app:<ref>` / `review:<id>`）。读动作在这两条路上都不记，免得淹没审计表；集成页的试调用每次都记（`{ action, status }`），预览查数记 `preview: true`。

固定参数：动作参数 schema 里写了 `const` 的参数（含嵌套对象里的），每次调用一律按 `const` 发出——不论调用方是 Agent 工具、应用、试调用还是预览查数，传了别的值或没传都会被覆盖（`server/integrations/schema.ts` 的 `applyConstInputs`）。Shopify 的读动作靠它把 GraphQL 查询固定住，不能借读动作发 mutation。

标准读动作（给本体用）：Meta 广告、Google Ads、Shopify、GA4 的集成由 Kumi 在接入数据的搭建模式里按固定的动作名、路径和参数建（`list_ad_accounts` / `list_campaigns` / `get_insights`；`list_accessible_customers` / `search`；`get_shop` / `list_orders` / `list_customers` / `list_products` / `list_product_variants` / `get_product_inventory` / `count_orders`；`run_report`；Shopify 的 `list_products`、`list_product_variants`（商品与库存）是可选的：集成里没有时照样能套用，只是不带商品与库存；`get_product_inventory`（按商品直接读库存，一次调用）也是可选的，没有时按商品问库存多一次调用），本体的数据包（`server/ontology/packs/`，[ARCHITECTURE.md](ARCHITECTURE.md)「平台数据包」）只引用这些名字，按地址与动作指纹认出集成属于哪个平台（不看集成名）。约定的唯一出处是 `shared/ontology/standard-actions.ts`，写法见内置技能 integration-creator 的 `references/`（meta.md、google.md、shopify.md、ga4.md）。

不能发布的情况：没有动作；OAuth 没登记 Client ID；工作空间凭据还没填（客户端凭据：Client Secret 没填或被令牌地址拒绝）；每人连接的集成还没有人连接过；必填的额外请求头还没填（共享的头看工作空间凭据）。从没试调用成功过只给警告。草稿集成可以放进专用 Agent 的范围，但不产生工具（Kumi 只用已发布的）；应用调用草稿集成返回 409。没连接时调用返回 409 `integration_not_connected`。

## 本体

本体（[设计](superpowers/specs/2026-10-10-ontology-design.md)）是 `kind: "ontology"` 的配置类资产：每个工作空间一个公共本体（第一次打开时自动建，归工作空间所有者）加任意多个场景。定义的草稿、发布、回滚只走下面的接口；通用的 `/resources` 新建、修改、回滚、删除本体一律 400 `use_ontology_api`（`GET /resources` 与 bootstrap 里有本体的摘要：层、标识、版本，不带定义全文）。`:id` 是本体资产 id，也可以写 `core`。

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /ontology/search-index | ⌘K 的本体索引（只读，不补建公共本体）：`{ ontologies: [{ id, name, layer, description }], types: [{ ontologyId, ontologyName, layer, name, title, synonyms, description }], metrics: [同 types] }`。只列调用者能查看的本体；类型与指标取已发布的定义，没发布过的草稿只给能编辑的人；不带属性与数据来源。界面用共用匹配函数（拼音、去空格、同义词）在本地匹配 |
| GET | /ontology | 总览：`{ core, coreTrashed, scenarios }`。`core` 没有时自动建一个空的；公共本体在回收站里时 `core: null`、`coreTrashed: { id, name, deletedAt }`，不另建。每项是摘要 `{ id, name, description, ownerId, layer, slug, v, dirty, types, metrics, actions, uses, publishedAt, updatedAt, permission }` |
| POST | /ontology/scenarios | `{ name, slug, description?, uses? }` 新建场景（编辑者以上）。`slug` 小写字母开头、2–24 个字、不能是 `core`，工作空间内唯一（回收站里的也算，重复 409）；`uses` 只能是公共本体已发布的类型（否则 400）。记审计 `ontology.scenario.create` |
| GET | /ontology/:id | `{ id, name, description, ownerId, updatedAt, permission, data, canEdit, canPublish, counts, boundAgents, core }`（`boundAgents` = 范围里有这套本体的专用 Agent，界面上叫「限定使用它的 Agent」，只读；Kumi 不在其中）。`data` 是 `OntologyAssetData`（`layer, slug, draft, published, v, draftHash, publishedHash, settings, publishedAt`）；`counts` 是草稿里的类型 / 关系 / 验证规则 / 指标 / 动作数和对象数；`boundAgents` 是绑定了它、你看得到的 Agent；场景的 `core` 是引用的公共本体与它的已发布版本 |
| PATCH | /ontology/:id | `{ name?, description?, settings?, ownerId? }`。名称、说明、设置要编辑权限；`settings` 与现有设置合并（时区要认识，币种三位大写字母；`weekStart` 是 `monday`（默认）或 `sunday`，「上周」「本周」按它切自然周，场景跟公共本体；`values` 是来源参数 `setting.*`，给了就整组替换，没给的项清掉），保存后立即生效：不改草稿、不改发布状态与版本、不进版本历史，场景用公共本体的设置（界面的本体设置抽屉走这里）；改 `piiAccess`（能查看个人信息的人）只有工作空间所有者能做，记审计 `ontology.pii_access`；`ownerId` 转移场景所有者（负责人或工作空间所有者，原负责人保留编辑权限），公共本体不能转移（400） |
| DELETE | /ontology/:id | 删除进回收站（30 天，要能管理）：场景的对象、关系立即进入删除，扩展值删除；公共本体要先删掉全部场景（否则 409）。记审计 `ontology.scenario.delete` / `ontology.delete`。恢复、彻底删除走资产库（`POST /assets/:id/restore`、`DELETE /assets/:id?purge=1`） |
| PUT | /ontology/:id/draft | `{ definition? \| changes?, expectedDraftHash }` 保存草稿（编辑权限）：整份定义，或一组变更（`ChangeOp`，`id` / `group` 可以不带；`kind: "setting"` 的改设置）。草稿可以暂时不合法（发布时检查），只要求形状对：不对 400 `invalid_definition`（`details.issues`）；变更对不上定义 400 `change_conflict`；最大 2 MB。`expectedDraftHash` 不是当前值 409 `conflict`，`details.draftHash` 是当前值。返回同 `GET /ontology/:id`，另带 `changes`（相对原草稿的差异） |
| POST | /ontology/:id/import | `{ definition, expectedDraftHash? }` 导入整份定义成为草稿（同上），返回差异；原草稿的构建进度、画像、评审结论在导入的定义里没有时保留。记审计 `ontology.import` |
| GET | /ontology/:id/export?v= | 导出：不带 `v` 是当前草稿，带 `v` 是那个已发布版本（没有 404）。`{ format: "kumi.ontology/1", name, layer, slug, v, definitionHash, definition }`，不含构建进度、画像、评审结论；导出的再导入草稿哈希不变 |
| GET | /ontology/:id/publish-check | 发布前检查（编辑权限，不写库）：`{ ok, problems, warnings, v, draftHash, plan }`。`plan`：`changes`（每条带 `class: auto / review / owner`）、`metricVersions`（`{ 指标: { from, to } }`，新指标 `from: null`）、`availability`（每个指标能不能算、为什么）、`affectedScenarios`（公共本体发布会弄坏的场景与引用处）、`affectedAgents`、`needsOwner` |
| POST | /ontology/:id/publish | `{ expectedDraftHash }` 发布：公共本体要能管理（工作空间所有者或被授予管理的成员），场景要能编辑（否则 403）。有问题 409 `publish_blocked`，`details.problems` / `details.warnings`；草稿哈希不对 409 `conflict`；草稿和已发布一样 400。成功返回同 `GET /ontology/:id`，另带 `v`、`warnings`、`plan`。记审计 `ontology.publish`（版本、变更数、口径变了的指标「2 → 3」） |
| POST | /ontology/:id/rollback | `{ v }` 回滚：把版本 `v` 复制成草稿再发布，版本号继续递增；当前未发布的草稿被替换。检查与权限同发布；记审计 `ontology.rollback` |
| GET | /ontology/:id/versions | 版本列表（新的在前）：`[{ v, kind: publish / auto_apply / rollback, definitionHash, publishedBy, publishedAt, changes, metricVersions, reviews? }]`。`reviews`：这一版里的改动由谁评审 / 确认，`[{ via: confirmed / review / direct, verdict: approve, by: [成员 id], items, sessionId?, reviewId? }]`（同一种方式、同一批人合成一项；`sessionId` 只给能打开那个会话的人）；没有要评审的改动时没有这个字段 |
| POST | /ontology/core/drift-check | 检查变化（计划 M2-7；只对公共本体，编辑者以上，仅登录；公共本体没发布 400 `unpublished`）：用你的集成凭据对每个来源取一页样本，和上次检查的基线比。返回 `DriftReport & { pending }`：`{ at, by, v, sources, autoApplied: { v, count } \| null, autoApplyOff?, items: [{ id, kind, status, class?, platform?, type?, source?, text: { message, params }, changes?, next? }], pending }`。`kind`：`field_added` / `field_missing` / `field_renamed` / `type_changed` / `new_option` / `source_error` / `no_records` / `reconcile_jump` / `utm_variants` / `grouped` / `grouping_conflict` / `ungrouped`；`status`：`applied`（已自动应用）/ `pending`（待处理：要评审的修改已写进草稿，或要人看）/ `info`（提醒）；`text` 是源文案 + 参数（`noteText` 翻译）；`next`：`{ kind: "assistant" }`、`{ kind: "connect", connectUrl }`、`{ kind: "settings" }`、`{ kind: "grouping" }`。只新增的一次发布成一个新版本（`kind: auto_apply`，通知 `ontology_auto_apply`）。记审计 `ontology.drift_check` |
| GET | /ontology/core/drift | 最近一次检查：`{ report, pending, autoApply }`。`pending` 是还没处理掉的待处理条目（带变更的，草稿里还有这些变更才算）；`autoApply` 是最近一次自动应用 `{ v, at, by, items: [{ message, params }], undone? }`。P1 E1：`report.items` 与 `pending` 并上最近一次改进建议处理的条目（`kind`：`usage_gap` / `usage_alias` / `benchmark_added`；条目多 `gap?`（缺口 id）、`alias?`（自动加的别名 id，「撤销」调 `DELETE /ontology/aliases/:id`）；缺指标的 `next` 是 `{ kind: "assistant", prefill: { message, params } }`）；「检查变化」也会顺带处理一次改进建议、补基准题，结果并进返回的报告 |
| GET | /ontology/:id/usage | 最近一次改进建议处理的结果（P1 E1；公共本体、场景都有，能查看本体的人）：`{ report: { at, items } \| null, pending }`，`items` 同上；`pending` 是其中还没处理掉的待处理 |
| GET | /ontology/:id/rules | 自动规则抽屉（P1 N7，`server/ontology/rule-routes.ts`；看得到本体的人）：`{ rules: RuleListItem[], editAgent }`。只列和你有关的：`group` 是 `mine`（你建的）/ `forMe`（提醒过你、你关注或静音了、或指名通知你）/ `others`（只有本体编辑者看得到）。每条 `{ id, title, sentence（按请求语言的一句话）, status, snoozedUntil, expiresAt, pausedReason（句子 + 下一步）, createdBy, createdByName, canManage, canTakeover, following, muted, mySnoozeUntil, notifyOnly, hasAuto, knobs（句子里能改的数字：key = value / where:<i> / time）, month: { notified, agentRuns, agentCost, actions }, todayFired, lastRunAt }`；`editAgent` 是「在会话里修改」打开的助手（Kumi），没有为 null。建规则只从对话来（`create_rule`），没有新建接口 |
| PATCH | /ontology/rules/:ruleId | `{ status?: "active" \| "paused", snooze?: { days（0 = 取消，最多 90）, self? }, numbers?: { "value" \| "where:<i>": number, "time": "HH:mm" }, follow?, mute? }`（仅登录）。开关、静默、句子里改数字（审计 `ontology.rule.update`，改了条件后已经符合的重新记基线、不补发；改的人不是运行身份时，改了阈值 = 改了条件，运行身份换成他——审计 `ontology.rule.run_as`、原运行身份收到 `run_as_changed`；只改检查时间不换。对话里的 `update_rule` 同一口径：改了条件、响应或调高次数上限就换）、也提醒我 / 不再提醒我。`snooze` 不写 `self`（通知上的「静默 7 天」）：创建者静默整条，其他收件人只静默自己；`self: false` 要创建者或本体编辑者。数字不对 400。返回 `{ id, status, snoozedUntil }` |
| DELETE | /ontology/rules/:ruleId | 删除（创建者或本体编辑者，仅登录）：状态与运行记录一起删；本体下没有规则了就删掉检查任务 |
| POST | /ontology/rules/:ruleId/copy · /takeover · /renew | 复制给自己（同样的条件与响应，以你的身份运行，权限按你算）· 接管（本体编辑者，换成你的身份并恢复运行；原创建者还在的收到 `run_as_changed`）· 续期（带自动执行的规则再给 90 天，到期了的恢复运行）。仅登录；返回 `{ id, status, expiresAt? }` |
| GET | /ontology/rules/:ruleId/runs | 运行记录（最近 30 次，看得到这条规则的人）：`{ runs: [{ id, at, status, hits, count, objects（最多 20 个）, more, baseline, notes, error, recipients, sessionId, reviewIds, actions: [{ title, actionTitle, status }], cost }] }` |
| POST | /ontology/rules/:ruleId/undo | `{ runId, objectId }` 撤回一次自动执行（P1 N6；规则的创建者或本体编辑者，仅登录）：为动作的反向动作（`inverse`，参数取执行前的值）准备一张挂起的确认，放进那次的会话（会话不是你的就给你另建一个），不直接执行。返回 `{ sessionId, actionId }`。这次没有自动执行过这个对象 404；已经准备过撤回 409；动作没有反向动作 400；现在不满足反向动作的条件 409「现在不能撤回：…」。审计 `ontology.action.undo` |
| GET | /ontology/aliases?object=\<oid\> | 一个对象的别名（对象抽屉「同义词」）：`{ aliases: [{ id, alias, objectId, type, ontologyId, source, canRemove }] }`。只列看得到的本体里的；`source`：`gap`（改进建议自动加的）/ `user`；`canRemove` = 能编辑那个本体 |
| DELETE | /ontology/aliases/:aliasId | 删别名 / 撤销自动加的别名（编辑者以上，仅登录；不在了 404）：`source: gap` 的同时把缺口标 `dismissed`，30 天内不再自动加；处理结果里那条去掉。审计 `ontology.alias.remove`（与 `ontology.gap.dismiss`） |
| POST | /ontology/core/auto-apply/undo | `{ v }` 撤销一次自动应用：`v` 必须是当前已发布版本（否则 409 `not_latest`）且是自动应用出来的（否则 400 `not_auto_apply`）；把 v-1 的定义发布成新版本（`kind: rollback`），草稿里撤出这些改动、别的未发布修改留着。返回同 `GET /ontology/:id`，另带 `v` |
| POST | /ontology/core/grouping/preview | `{ rule: { target: { key, type? }, match: { property, prefix?, regex?, where? }, link?, name? } }` 分组规则预览（不写库；`link` / `target.type` 不给时取能分组的手动关联）：`{ rule, sentence, target, matches: [{ oid, title, value }], already, elsewhere: [{ oid, title, current }], conflicts: [{ oid, title, targets }], total, truncated, errors }`。目标对象不存在 400 `target_missing`；没有条件或正则不合法 400 `invalid_rule`；属性不存在 400 `unknown_prop`；没有可用的手动关联 400 `no_grouping_link` |
| POST | /ontology/core/grouping | `{ rule, oids? }` 确认分组规则：关联勾选的命中项（不给 `oids` = 全部命中项；关系 `basis: manual`、`evidence: { rule, value }`），规则写进公共本体草稿（发布后检查变化时自动归类新成员）。返回 `{ rule, linked, failed: [{ title, reason }], ruleSaved }`。记审计 `ontology.grouping.apply` |
| GET | /ontology/:id/compare | 变更前后（本体 P1 E2；查看权限）：`CompareView = { needed, fresh, status, line, bad, etaMinutes, cases }`。`needed`：草稿相对已发布有必须评审的口径 / 分群 / 动作变更（指标只改标题、说明、同义词、格式不算）；`fresh`：记录对得上当前草稿与已发布版本；`status`：`waiting` / `running` / `done` / `error` / `none`（没有受影响的题），没有有效记录且还要比较时 `null`；`line` 按请求语言写好的一行；`bad` 有严重退步或退步不少于变好；`etaMinutes` 还要大约几分钟；`cases: [{ caseId, input, outcome: better / worse / same / hard / skipped, reason, numbers? }]`，`numbers = { before, after, percent? }`：这道题的指标两边各只算出一个数时的改前 / 改后（百分比指标是小数，界面写「改前 45.4% → 改后 40.1%」）。记录带受影响的题的指纹 `casesHash`（题号、题目、期望值、期望动作、用到的指标与类型）：已经比较完（`done`）的结果在基准题或期望值变了之后算过期（`fresh: false`，发布检查按 `compare_pending` 处理，发布对话框自动重新开始）；没有受影响的题（`none`）、出错、还在等 / 在跑的记录不因为题变了作废（「从零搭建」先存口径、后存基准题不会被拦）。没有期望值的题由匿名 A/B 裁判比，但两边按口径算出的数（或回答里第一处加粗的数）一样时判持平（「变更前后算出的数一样」），不算变好 / 退步 |
| POST | /ontology/:id/compare | 现在开始比较（编辑权限；发布对话框发现结果过期时调），返回同上 |
| GET | /ontology/:id/changes | 「待处理」（计划 M2-5；查看权限）：`{ id, name, layer, total, groups, counts, findings, pending, history, review, can, compare }`（`history` 是评审记录的条数，待处理空的时候界面按它选说明、给不给「查看评审记录」）（`compare` 是变更前后的 `CompareView`，没有要比较的变更时 `null`）。`groups` 是草稿相对已发布、要人处理的变更（Agent 提出、必须评审还没通过的——与发布门槛同一条；要所有者同意的、被退回的、检查变化放进草稿待处理的；人自己做的修改不算），每条是 `ChangeItem`（`id, hash, op, kind, section, title, owner?, classification, ownerNeed?, mustReview, pii?, proposed?, review?, blocking?, rows, reason?, evidence?`）；`findings` 是检查变化里不带变更的待处理发现（已翻译）；`pending` 与总览摘要的 `pending` 同一个数；`review` 是本页发起、进行中的评审单；`can: { review, decide, revert, consent }` |
| POST | /ontology/:id/changes/review | `{ reviewerIds, dueAt?, instructions? }` 把必须评审、还没通过的条目整理成本体变更清单，发起评审（仅登录，编辑权限；评审单不在会话里，`sessionId: ""`）。没有要评审的 400；已有进行中的 409。评审人逐组通过后条目在草稿里标为通过。审计 `ontology.review.start` |
| POST | /ontology/:id/changes/decide | `{ ids, verdict: approve / reject, comment? }` 能发布这个本体的人直接通过 / 退回（否则 403），写进草稿 `reviewed`。审计 `ontology.review`（评审记录的一条，`via: direct`） |
| GET | /ontology/:id/changes/history | 评审记录（只读；查看权限，和本体详情一样）：`{ entries: [{ id, at, verdict: approve / reject / null, via: confirmed / review / direct, by: [成员 id], sessionId?, sessionOpen?, reviewId?, comment?, items: [{ id, op, kind, section, name, type?, title, owner? }], count, v }] }`，新的在前，最多 50 条。`via`：在确认卡上确认（搭建模式里能发布的人，带确认时的会话）/ 评审单（`by` 是提交了结论的评审人）/ 在本体页直接通过或退回；`sessionId` 只给能打开那个会话的人（否则 `sessionOpen: false`）；`v` 是在哪个版本发布的（还没发布、退回时 `null`）。数据来自审计 `ontology.review` 与发布审计的 `reviewed`，发布后照样查得到；补记来源之前的旧记录 `items` 为空、`verdict` 可能为 `null` |
| POST | /ontology/:id/changes/revert | `{ ids }` 撤回草稿里的这些修改，恢复成已发布的样子（编辑权限）。审计 `ontology.changes.revert` |
| GET | /ontology/:id/benchmark?draft=1 | 基准问题的现状（查看权限）：`{ setId, visible, questions: [{ id, input, needsStored }], answerability, lastRun }`。`answerability` 按已发布定义（`draft=1` 按草稿）确定性检查每道题要用的类型和指标在不在、能不能算：`{ rate, answerable, total, excluded, awaitingPlatform, byPlatform: [{ platform, n }], cases: [{ caseId, input, status: answerable / unanswerable / needs_stored / needs_platform, reasons: [{ message, params }], platforms?, step? }] }`，`rate` = 能答的 ÷（全部 − 同意存储后可答 − 接入平台后可答），分母 0 时 `null`。`needs_platform`「接入 X 后可答」：缺的类型 / 指标只来自还没接入的平台（按营销起步模板或数据包认，`platforms` 是平台名），和「同意存储后可答」一样不计入分母；缺团队维护的类型、缺指标、口径算不出来才算答不了。原因里写业务名称（类型 / 指标的标题，`params.description` 是一句说明），不写技术名；`step` 是该回到构建的第几步（4 套模板与对字段、6 定口径、8 写基准问题）。`visible: false` = 看不到评估集（题目不显示）。`lastRun` 是这个本体最近一次跑基准问题的评估任务 |
| PUT | /ontology/:id/benchmark | `{ cases }` 写基准问题（编辑权限，整份替换，用例格式同评估集，带 `ontologyRefs` / `expectedMetrics` / `needsStored` / `expectedAction`；同 id 的题没带 `expectedAction` 时沿用原来的）。没有评估集就建一个「{本体名} · 基准问题」，`settings.benchmarkSetId` 指向它。写入前去重与挑选（本体 P1 E5）：只差全角半角、大小写、空白、句末标点的题算同一道（`benchmarkKey`），按来源 `origin` 留 `user > history > generated`（没写来源的题，同 id 的旧题有来源就沿用，否则当作人写的），同级留先写的；超过 30 道时按话题（用到的指标 + 类型）轮流挑 30 道。返回 `{ setId, count, removedDuplicates, dropped }`：`removedDuplicates` 是去掉的重复题数，`dropped` 是没保存的题目原文。评估集按条改（`PATCH /evals/sets/:id/cases/:caseId`）改了 `generated` / `history` 题的题目或期望值（`expectedOutput` / `expectedMetrics` / `expectedAction`）时记成 `user` |
| GET | /ontology/answer-first | 先答后建（docs/ARCHITECTURE.md「默认本体」）的状态，不生成：`{ state, canConfirm, platforms, choices?, decisions?, answer?, answerError?, questions?, published?, ontologyId? }`。`state`：unavailable / custom（人搭的公共本体）/ building（草稿有东西、没发布）/ no_platform / ready（有接好的平台、还没生成）/ choose（要先选一个广告账户或站点，`choices` 带候选）/ waiting（不能发布公共本体的人）/ blocked（接了平台却生成不了：`blocked: [{ platform, label, message, next? }]` 写明卡在哪里，`next.kind` 是 connect / integration / settings）/ default（默认口径已生效、没确认）/ confirmed。`choices[].manual`：列不出候选时让人直接填（`reason: empty / unavailable`、`example`、`pattern`、`help`、上次没通过时的 `error`（人话）、`errorDetail`（平台原文）与 `value`） |
| POST | /ontology/answer-first | 同上，能发布公共本体的人调用时该生成就生成（仅登录）：`{ picks?: { <设置键>: <值> } }`（首屏选的广告账户，或列不出时人填的编号——先查格式、再只读试调用验证，通过了才用）。按数据包默认口径生成公共本体并发布（版本 kind `default`，审计 `ontology.default`），`state = default` 时带第一个数（昨天，对比前一天；`answer.provenance.defaultBasis = true`）、要人定的口径（`decisions`）与接着问（`questions`）|
| POST | /ontology/answer-first/confirm | 确认默认口径（仅登录，能发布公共本体的人；不是 403）：只改公共本体设置的 `defaultBasis.state = confirmed`，定义与版本不变；已确认过 409 `basis_not_default`。审计 `ontology.basis.confirm` |
| GET | /ontology/templates | 营销起步模板（计划 M2-8）：`templates`（DTC / B2B：标题、一句话、说明、需要的平台与角色 `ads / shop / analytics`、接上后带来什么、基准问题数、决定项）、`sources`（四个平台的接入情况，同 `platformSources`：选中的集成、`problems` 带 `next`，`usable` = 集成在、已发布、动作齐，能放进公共本体）、`core`（是否为空、`draftHash`、时区、币种、设置值） |
| POST | /ontology/templates/:id/apply | 一键起步（仅登录，编辑者以上）：`{ timezone?, currency?, settings?, expectedDraftHash? }`。把 `usable` 平台的数据包与模板自己的部分合并进公共本体草稿（只增不改，不发布）；设置写回（平台默认值、对话框里点选的账户）；默认基准问题按 id / 题目去重补进评估集；场景「大促复盘」还没有时建草稿。返回 `{ detail, changes, included, missing: [{ platform, label, next }], questions: { added, total }, scenario }`。一个平台都不能用时 400 `no_platform`。审计 `ontology.template` |
| GET | /ontology/setting-options/:key | 从标准动作结果里选设置：用调用者的凭据调一次数据包设置 `from` 的读动作（Meta `list_ad_accounts`、Google Ads `list_accessible_customers`），返回 `{ key, platform, integration, options: [{ value, label, also? }], truncated }`；`also` 是同一条记录上的其他设置（Meta 账户币种）。不能点选 404 `not_pickable`；没有集成 409 `integration_missing`、没连接 409 `integration_not_connected`（`details.next` 是下一步）；平台报错 502 `platform_error` |
| GET | /ontology/data-access | 概览「数据接入」：`{ items, questions }`。每项 `{ key, kind: platform / upload, platform?, label, status, next, questions, later, brings? }`，按接上后能多回答的基准问题数排序；`status`：missing_integration / integration_draft / missing_actions / not_connected / missing_settings / not_in_core（集成已就绪、还没放进本体，`next: { kind: "template" }`）/ empty（已发布的团队维护类型还没有数据，`next: { kind: "upload", type }`）/ read_only（读数都通了，但已经打开在用的集成动作——某个 Agent 选中、或自动规则要执行——要的标准写动作没建——`next: { kind: "add_actions", actions, write: true }`——或授权范围不够——`next: { kind: "connect" }`；`brings` 写明补上后哪些动作能改哪个平台）；`later` 是同意存储数据后才能回答的题 |
| POST | /ontology/:id/benchmark/run | `{ draft? }`（默认 `true`）跑一遍基准问题：建评估任务（`config.ontology`），返回 `{ evalRunId, answerability }`（201），进度与结果看 `GET /evals/runs/:id`。动作题（有 `expectedAction`）加 `expected_action`（1）；评估里本体动作是记录模式（只计划、不执行、不要确认），结果带 `evalAction`。用 Kumi 的配置提供模型，不用选 Agent；指标：回答相关性、指标口径一致（0.9）、有期望数值时 `expected_metrics`（1）、有期望输出时正确性。没有题 400 |

不能发布的情况（`problems` 的 `code`）：结构校验与 lint 的错误（名字、引用、表达式、场景规则、同名指标没 `reuse` 也没 `overrides + reason` 的 `metric_clash`……）；改主键 `pk_changed`、改来源方式 `origin_changed`（都要建新类型）；场景里混进改公共本体的变更 `core_change`；公共本体发布会弄坏某个场景 `breaks_scenario`（`params.scenario` 是场景名，`path` 是场景里的引用处）；来源用的系统集成不存在 / 没发布 / 没有那个动作（`integration_missing` / `integration_draft` / `integration_action`）；来源类型改成落盘、团队维护的类型加个人信息属性（P0 一律拒绝，「同步与存储同意还没开放，这个类型先按实时查询」，`plan.needsOwner: true`）；对象存储与评估门槛注册的检查（`registerPublishCheck`）。

必须评审（`server/ontology/change-review.ts`，计划 M2-5）：Agent 提出（`save_ontology` / `propose_ontology_changes` 写进草稿时记在草稿 `build.proposed`）、必须评审（口径、身份、划分、动作、个人信息）、还没评审通过（草稿 `reviewed`，按内容哈希，改过就作废）的条目拦发布——`needs_review`（`params.names`）；人自己改的不拦。自动应用与回滚不查。

基准问题门槛（`server/ontology/benchmark.ts`，计划 M2-6）：公共本体发布（`kind: publish`）时，基准问题的可答率低于 80% 不能发布——`benchmark_gate`（`params: { answerable, total, rate, gate }`，文案写下一步「让 Kumi 补上下面这些题缺的指标或数据，或把暂时用不到的题删掉」）加上每道答不了的题 `benchmark_case`（`path: benchmark.<题 id>`，「「双 11 退款」答不了：还没有「refunds」这个指标」）；场景、自动应用与回滚只放进 `warnings`（「可以照样发布，但这些题 Agent 还答不了」）。「同意存储后可答」与「接入 X 后可答」的题都不计入分母（只接了 Meta 的 DTC 也能发布），各有一条提醒：`benchmark_excluded`（`params.n`）、`benchmark_platform`（每个平台一条，`params: { n, platform }`，「另有 2 道接入 GA4 后可答，不算在内」）；还没有基准问题时提醒 `benchmark_none`（写下一步）。变更前后（本体 P1 E2，`server/ontology/compare.ts` 的 `compareCheck`，只在 `kind: publish` 时、草稿有要比较的变更时）：公共本体有严重退步 `compare_hard`（`params: { n, questions }`）、变好 ≤ 退步且不是全部持平 `compare_worse`（`params: { better, worse, questions }`）、还在比较 `compare_pending` 拦发布；全部持平不拦也不提醒；没有受影响的题 `compare_none`、比较出错或评估跑不起来 `compare_error`、都没比较成（没有期望值又没有评判模型）`compare_skipped` 只提醒；场景一律只提醒。对账：公共本体发布时，草稿里记下的最近一次对账（本体搭建模式里的 `reconcile_totals`，花费 ±1%、订单 ±2%）有超出容差的项 → `reconcile_out`（`params: { items }`，写下一步）拦发布；场景、自动应用与回滚只提醒；没对过账不拦。

发布时服务端写入：去掉的属性改成停用（`retired: true`，数据保留、槽位不变，同名加回来恢复）；属性槽位（已分配的不变）；每个指标的 `version`（口径字段变了 +1）与 `availability`（`{ live: true }`，或 `live: false` 加原因：带归因、落盘的「要先把数据同步存储下来才能算，这项功能还没开放」，分子分母（或 derived 引用的指标）在不同类型上的「分子和分母在不同的业务对象上，暂时不能跨对象算……」，「引用的度量不存在」，「有来源没有映射需要的属性」）。发布后草稿 = 已发布定义，`draftHash === publishedHash`。

### 本体对象与关系

对象按已发布定义读写；只有团队维护（`origin: native`）的类型能写，来自集成的类型写入 400 `source_readonly`（「这个类型来自 {source}，在来源系统里修改」），查询 400 `live_type`（按实时查询，见 Agent 工具）。权限按定义这个类型（关系）的本体：查看权限能读、能导出，编辑权限能增删改；`scenario`（场景 id 或标识）给了时，扩展属性与公共属性一起读写，写扩展属性要场景的编辑权限。对象的形状：属性（空 = `null`）加系统字段 `_oid, _key, _type, _origin, _version, _createdAt, _updatedAt, _createdBy, _updatedBy`。

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /ontology/objects/:type?where=&sort=&cursor=&limit=&scenario=&segment= | 查询：`where` 是 JSON（写法同数据表：`{ "status": "active", "budget": { "gt": 100 } }`），`sort` 是属性名（降序加 `-`），`limit` 1–200（默认 50）。`segment` 是分群名（P1 N1，定义这个类型的本体里的分群）：只列分群里的对象（按查看的人算，缓存 5 分钟）。返回 `{ rows, nextCursor }`；软删的看不到。负责人（P1 N2）：类型配了负责人时每行带 `owner`（成员 id）、`_ownerVia`（`manual` / `property` / `from` / `rule`）、`_ownerName`、`_ownerLeft`（已经不是成员）；`where` 里可以写 `{ "owner": "me" }`（也可以是成员 id、`null`、`{ in / ne / empty }`），单个对象接口同样带这几个字段 |
| POST | /ontology/objects/:type | `{ value, scenario? }` 新建（201）。返回 `{ object, warnings }`：`warnings` 是违反的 warn 验证规则（已记进违反清单）。字段不合法 400 `invalid_value`（`details.property`）、未知属性 400 `unknown_property`、违反 error 验证规则或状态流转 400 `constraint_violation`（`details.constraint`、`kind`）、主键缺值 400 `missing_key`、唯一重复 409 `unique_violation`（`details.properties`）、超配额 413 `quota_exceeded`、超过 16 KB 413 `value_too_large`。主键对上一个已删除的对象时复用它（版本接着加） |
| GET | /ontology/objects/:type/:oid?scenario= | 一个对象；不存在或已删除 404 `object_not_found` |
| PUT | /ontology/objects/:oid/owner | `{ type, userId \| null, ontology? }` 改负责人（P1 N2；`:oid` 是对象的 `_oid`，来自集成的对象也行）：能编辑本体的人随便改；成员只能改自己负责的，或把没人负责的认领给自己（否则 403 `forbidden`）；只能查看的 403；新负责人不是成员 400 `not_member`；类型没配负责人 400 `no_owner`；成员改时查不到现在的负责人 409 `owner_unknown`。团队维护的类型负责人看属性时改的是那个属性；`userId: null` 去掉手动指定。返回 `{ userId, via, rule?, name, left }`。审计 `ontology.owner.set` |
| PATCH | /ontology/objects/:type/:oid | `{ value, expectedVersion?, scenario? }` 修改：值为 `null` / 空串是清空；没有实际变化不加版本。`expectedVersion` 不是当前版本 409 `conflict`（`details.version`）；改主键 400 `primary_key_immutable` |
| DELETE | /ontology/objects/:type/:oid | 删除（软删，30 天后彻底删除），它的关系一并解除 |
| GET | /ontology/objects/:type/:oid/links | 这个对象的关系（两个方向）：`{ links: [{ id, link, fromId, toId, basis, evidence, createdAt, createdBy }] }` |
| GET | /ontology/objects/:type/:oid/versions | 变更历史（新的在前，最多 100 条）：`{ versions: [{ version, diff, by, at }] }` |
| GET | /ontology/objects/:type/export.csv?where=&sort=&scenario=&segment= | 当前筛选（含分群）与排序下的全部对象（最多 5 万个），列头用属性标题，UTF-8 带 BOM。记审计 `ontology.export` |
| POST | /ontology/links | `{ link, fromId, toId, evidence? }` 建关系（201），只能建人工（manual）关系（否则 400 `link_not_manual`）。端点是已存类型时要是活着的对象，live 类型给确定性 `_oid`（否则 400 `link_endpoint`）；同一对已经关联返回原来那条，解除过的恢复原来那条。违反基数（`many_to_one` / `one_to_one` 的 from 一侧、`one_to_many` / `one_to_one` 的 to 一侧已有关联）409 `cardinality`；建完后两端有验证规则不满足（例如 `count(link.x) <= 50`）400 `constraint_violation` |
| DELETE | /ontology/links/:id | 解除关系；`required` 关系不能解除 from 一侧的最后一条（400 `link_required`） |
| GET | /ontology/objects/:type/:oid/related | 这个对象的关系按关系与方向分组，补上对端标题（界面的对象抽屉用）：`{ groups: [{ link, title, dir: out / in, basis, peerType, peerTitle, peerOrigin, manual, items: [{ linkId, oid, title, found }], partial? }] }`。`title` 是从这个对象看过去的名字（出方向用关系的 `title`，入方向用 `inverseTitle`）；对端是团队维护的直接读库，来自集成的按 `_oid` 实时取（每组最多 50 个，用你自己的凭据），没取到的 `found: false`、`title` 是 `_oid`，组上标 `partial` |
| GET | /ontology/objects/:type/:oid/violations | 这个对象还没解决的违反（提醒级验证规则、发布后才加的拒绝级验证规则）：`{ violations: [{ constraint, message, severity, firstSeenAt }] }`；改正后再写入就关掉 |
| POST | /ontology/:id/segments/:name/count | 分群现在命中几个（P1 N1，类型抽屉、确认卡用）：查看权限；`:id` 是本体 id 或 `core`，`:name` 是分群名、全名、标题或同义词。返回 `{ segment: { name, title, v, ontologyId, on }, count, truncated, sample: [{ oid, title }] }`（`sample` 最多 5 个；`truncated`：基于指标的分群只看了花费最高的 500 个，或实时查询被截断）。按查看的人缓存 5 分钟（`me()` 因人而异）。body 带 `{ on?, where, window?, title? }` 时按还没保存的条件试算（确认卡上改了门槛、期间当场重算，按草稿算、不缓存；`on` 不写用草稿里同名分群的，都没有 400）。没有这个分群（含只在草稿里的）400 `unknown_segment`；暂不可算 400 `segment_unavailable`；指标算不了照指标的错误 |
| GET | /ontology/:id/violations | 这个本体每条验证规则现在有多少个已存对象违反（按已发布定义全量检查，验证规则页签用）：`{ constraints: [{ name, fullName, on, severity, count, items: [{ oid, title }] }] }`，`items` 最多 20 个；作用在来自集成的类型上的验证规则 `count: null`（数据在来源系统里，不统计） |

审计：`ontology.object.insert` / `update` / `delete`、`ontology.link.insert` / `delete`、`ontology.export`。发布时还会对已存对象做数据检查（`GET /ontology/:id/publish-check` 与发布返回的 `problems` / `warnings`）：加必填、改类型、收紧选项 / 范围 / 长度 / 正则时已有对象不合法、加唯一时已有重复 → 不能发布（`data_invalid` / `data_duplicate`）；新加或改过的 error 验证规则有违反 → 警告（`constraint_violations`，发布后这些对象记进违反清单，改正前不能再修改）；去掉有对象的类型 → 警告（`type_removed_data`，发布后对象软删）。

### 本体的实时查询与指标结果

来源类型（`origin: source`）不存对象，查询时按运行者的凭据调用来源集成的标准读动作（[ARCHITECTURE.md](ARCHITECTURE.md)「本体」→ 运行时、实时查询与指标）。Agent 的读工具（`query_objects` / `compute_metric` / `resolve_entity`）与指标试算接口返回下面的形状与错误码。

- **实时查询**：`{ rows, fetchedAt, truncated, range?, coverage: { rows, ratio, through?, reason? }, sources: [{ id, integration, integrationId?, platform, label, calls, rows, truncated, stopped?, coverage?, mapIssues?, adjusted?, error? }], platforms, warnings }`。行是属性加 `_oid, _key, _type, _origin: "source", _source, _platform`；`contact` 属性打码（`a***@example.com`、电话只留后 4 位），`personal` 属性是 `***`。上限每次 1,000 条、20 秒，超出 `truncated: true`，`coverage.ratio` 是覆盖比例（不知道总数时 `null`），`through` 是按日期切块时覆盖到的日期。`adjusted: { retries, rangeDays?, pageSize? }` 是单次响应过大时系统自动做的降级（日期块缩到几天、页大小减到几条），没降级就没有。`platforms` 是取到了数据的来源（显示名）。
- **来源错误**（`sources[].error`，也出现在整次失败的 `details.sources`）：`{ code, message, params, status?, next? }`。`code`：`integration_missing`（还没有这个集成）、`action_missing`（集成缺标准读动作）、`not_connected`、`auth_failed`（401 / 403）、`rate_limited`（429）、`platform_error`、`too_large`（自动拆到单日、页大小减到最小后单次响应仍超过引擎内部上限，默认 8 MB）、`bad_response`、`input`（缺设置等）、`unreachable`。`next` 告诉界面与 Agent 下一步：`{ kind: "build_integration", integration, platform, actions? }`（打开 Kumi 接入数据的搭建模式新建，`actions` 是要建的标准读动作，用来预填）、`{ kind: "add_actions", integrationId, integration, name?, platform?, actions }`（集成已有、只少标准读动作：打开 Kumi 接入数据的搭建模式给这个集成补上，不另建；`action_missing` 给的是它）、`{ kind: "connect", integrationId, connectUrl }`、`{ kind: "fix_integration", integrationId, integration, action }`、`{ kind: "settings", setting }`（界面给「去填写」：打开 `#/ontology/core?settings=<setting>` 的本体设置抽屉并定位到这一项）、`{ kind: "retry" }`。
- **整次失败**：全部来源都失败时 409 `integration_missing` / `integration_not_connected`（全部是缺集成 / 都要去连接），其余 502 `live_failed`；`details: { type, sources, next }`。团队维护的类型按实时查询 400 `not_live`；未知属性 400 `unknown_property`；对个人信息属性用 `eq` / `in` / `empty` 以外的条件 400 `pii_filter`。
- **指标结果**：`{ metric: { name, version, title, summary, perspective, scope, scenarioTitle?, variantLabel?, format, type }, ontology: { id, v }, definitionHash, mode, fetchedAt | asOf, period, timezone, grain?, groupBy, sources, sourceLabel, provenance, truncated, coverage?, rows: [{ group, value, numerator?, denominator?, currency?, previous?, previousDate?, change?, diff?, direction? }], total: { value, numerator?, denominator? }, totals?, currency?, currencyWarning?, warnings, sourceErrors?, previous?, counterpart? }`。`group` 的值：属性维度与 `date` 是字符串，对象维度是 `{ id, title }`，没关联的是 `{ title: "（未关联）", unlinked: true }`。`provenance` 是卡片「来源：」用的 `{ title, perspective, version, scope, scenarioTitle?, variantLabel?, mode, fetchedAt | asOf, platforms }`。比率分母为 0 时 `value: null`；多个币种时按币种分行、`total.value: null`、`totals` 每个币种一行。截断时 `warnings[0]` 说明数字偏小。
- **实时查询接口**（界面的对象页签与「添加关联」的选择器）：`GET /ontology/live/:type?where=&from=&to=&q=&limit=&segment=`（`segment`：只列这个分群里的对象，P1 N1），查看权限；返回上面的实时查询结果（类型配了负责人时每行带 `owner`、`_ownerVia`、`_ownerName`、`_ownerLeft`，`where` 可以写 `{ "owner": "me" }`，负责人在取回来后算出来再筛）。`where` 是 JSON（写法同对象查询，能下推的下推、其余在内存里过滤），`from` / `to` 是 `YYYY-MM-DD`（来源要日期时用；不给按最近 30 天，`warnings` 里说明），`q` 按标题属性 `contains` 搜索，`limit` 1–1000（默认 200）。团队维护的类型 400 `not_live`（用 `/ontology/objects/:type`）；未知类型 400 `unknown_type`；全部来源失败同上（409 / 502，`details.next` 是下一步）。
- **金额的现成写法**：金额类指标（`format: currency`）的 `total`、`topTotal`、`completeTotal`、`previous.total`、`totals[]` 与不超过 30 行时的每一行带 `text`（「US$10,968」「US$92.91」：≥ 1,000 取整、不到 1,000 两位小数，币种按数据），和卡片同一个函数（`shared/number-text.ts` 的 `amountText`），正文照它写。**和上一期比**（`compare: "previous_period"`）：本周（`this_week`，还没过完）对上周的同几天（周一到今天对上周一到上周的今天），本月（`this_month`）对上个月的 1 号到同一天（上个月没有这天时到月底）；正好是一个整月时对上一个整月（9 月 → 8/1–8/31，以前是往前推 30 天的 8/2–8/31）；其余往前推同样长度（11/1–11/11 对 10/21–10/31）（`shared/ontology/time.ts` 的 `previousPeriod`）。每行带上一期的 `previous`、变化率 `change`、差值 `diff`（本期 − 上期）与涨跌 `direction`（`up` / `down` / `flat`，相差 5% 以内算 `flat`，和卡片的逐行事实同一个界）；按天（`grain: day`）时第 i 天对上一期的第 i 天（上周一对上上周一），另带 `previousDate`（以前按日期分组时不配对，模型自己换算「上上周」的日期、逐行口算涨跌，真实复测 r14 算错、说反）；按周 / 月分桶的不配。合计的在 `previous.change / diff / direction`。**任一期没取全**（真实复测 r15 tw1：上上周的取数到时限停下，周六只取到一部分、周日没取到，整周少了约 15,000，正文照 `direction` 写反了涨跌）：整期不比——`previous.incomplete: true`，不给 `previous.change / diff / direction`，上一期没取全时带 `previous.coverage`；上一期对位那天只取到一部分 / 没取到的行 `previous: null`、`previousIncomplete: "partial" | "missing"`，不给涨跌；截断却说不出缺哪几天、或不按天分组时每行都不给涨跌（`metrics.ts` 的 `comparePrevious`）。Agent 的说明里写明比较不完整、不要说哪一期高，回答要说明缺了哪部分。金额类另带 `previousText`、`diffText`（差值带正负号）。Agent 的 `compute_metric` 在说明里写明对比期的日期，并要求涨跌照 `direction` 说。
- **指标试算**：`POST /ontology/metrics/:name/try { ontology?, period, groupBy?, grain?, filters?, compare?, draft? }`（`filters.segment` 只算一个分群，同 `compute_metric`），查看权限，用你自己的集成凭据；返回上面的指标结果。`ontology` 是指标所在本体（id 或 `core`，默认公共本体；场景里复用的公共指标按场景试算也行），`:name` 可以是全名或场景里的短名；`period` 是预设或 `{ from, to }`；`groupBy` 最多 3 个维度；`compare` 是 `previous_period` 或 `counterpart`；`draft: true` 按草稿算（草稿里新加、改过的指标；草稿是空的 400 `not_published`），否则按已发布版本（还没发布 400 `not_published`）。错误同下。
- **指标错误**：暂不可算 400 `metric_unavailable`（「{指标} 暂不可算：要先把数据同步存储下来，这项功能还没开放」「{指标} 暂不可算：分子和分母在不同的业务对象上，暂时不能跨对象算」等，`details: { metric, reason, counterpart? }`，`counterpart` 是可以改用的对照指标）；未知指标 400 `unknown_metric`（`details.available`）；不能这样分组 / 分桶 / 筛选 400 `bad_group_by` / `bad_grain` / `bad_filter`；期间不合法 400 `bad_period`（`{ from, to }` 或 `today`、`yesterday`、`last_7_days`、`last_14_days`、`last_30_days`、`last_90_days`、`this_week`、`last_week`、`this_month`、`last_month`，或 `last_N_days`（最近 N 天，不含今天，N 为 1–400，例如 `last_3_days`；句子里写「最近 3 天」），最多 400 天；报错的 `params` 带 `period` 与可用写法 `presets`）。
- **Agent 工具的结果**（`server/ontology/tools.ts`，JSON 文本，卡片可以 `$ref`）：`compute_metric` 是上面的指标结果，另加 `source`（「ROAS（平台口径） · 实时 · 含 Meta、Google Ads」，卡片「来源：」用；不写版本号，标题里已有口径时不重复）与 `answerNotes`（回答时必须照做的说明：实时查询要出卡片；口径、来源、版本、取数时间、「平台数据可能还在更新」都在卡片上（来源行与「怎么算的」），正文不复述（`liveAnswerNote`，乔布斯评审 2026-10-17 P0-3）；这套本体里只有一种口径的指标给正文叫法（「ROAS」，不带「（平台口径）」；有别的口径时照旧写全名，`server/ontology/answer-text.ts` 的 `plainMetricTitle`）；截断时数字偏小；多个币种按币种分行不相加；某个来源失败）与 `notes?`（相关提醒，见下），`warnings` / `currencyWarning` / `sourceErrors` 是插好参数的文字。`query_objects` 是 `{ type, typeTitle, mode, fetchedAt | asOf, ontology: { id, v }, sources?, range?, total?, nextCursor, truncated, rows, answerNotes?, notes? }`（默认 50 行、最多 200 行；超过 64 KB 从末尾截掉、`truncated: true` 并提示用 `select` / 翻页；实时类型不翻页；`where` 只按编号筛（`{ _oid: "…" }` 或 `{ _oid: { in: [...] } }`）且这些对象最近取到过时，按主键下推（与本体动作按编号取对象同一做法），不整页翻，要的都取回来了就是 `truncated: false`、不带「只取到一部分」的说明；`answerNotes` 是这次查询的情况：还有下一页、截断、来源失败）。两个工具的 `notes: [{ name, text }]`（P1 E3，最多 5 条，空时不带）是本体里这个口径的注意事项：挂在这次指标上的说明、挂在用到的类型上的说明、这些类型上 `severity: "warn"` 的验证规则（`message`（`description`））；带触发词的只在触发词出现在这次运行的用户输入、指标标题、分组标题或筛选值里时给（规范化后比较）；名字是说明 / 验证规则名，场景里的带 `slug.` 前缀。`resolve_entity` 的参数是 `{ text, type?, limit?, context? }`（`context`：用户的原话，最多 300 字，超出截掉，用来分辨同名对象），结果是 `{ text, candidates: [{ _oid, type, typeTitle, title, score, matchedBy, exact, mode }], coverage, ambiguous, confident, note, warnings? }`：`matchedBy` 是 `name` / `synonym` / `identifier` / `alias`（对象别名 `onto_aliases`，规范化后相等，算精确命中）/ `segment`；精确命中（`exact`：标题等于原文、规范化后相等、标识相等、别名相等）排在只是包含的候选前面。`coverage` 三档：`full`——唯一精确命中、只有一个候选，或最高一档（精确命中的那些；没有精确命中时是全部包含式候选）的候选用 `context` 分出了唯一一个（排到第一）；`partial`——分不出（`ambiguous: true`）；`none`——没有候选。消歧是确定性的：画像文字 = 标题 + 类型标题 + 平台（值与选项名）+ 行里已有的一跳 many_to_one 目标标题，`context` 去掉 `text` 本身的词后按中文二字组、拉丁字母与数字整词算重合数，唯一最大且 > 0 才选。`confident` 等于 `coverage === "full"`。`note`：`full` 让 Agent 直接用第一个并在回答里说明选了哪个；`partial` 让它用 `ask_user` 从前 4 个里请用户选；`none` 让它照实说没找到。`none` 与 `partial` 记一笔改进建议（`resolve_none` / `resolve_partial`，`server/ontology/gaps.ts` 的 `recordGap`，记不上不影响结果）。**改进建议（P1 E1）**：绑定了本体的运行（基准问题评估除外）多一个免确认的工具 `report_ontology_gap`，参数 `{ kind: "correction" | "missing_concept", term（用户的叫法，≤ 200 字，存 80 字）, expected?（纠正时用户期望的意思，存 200 字） }`，结果 `{ recorded: true, note }`；`compute_metric` / `describe_ontology` 报 `unknown_metric` 时记 `metric_missing`；`compute_metric` 成功的顶层运行结束时记一次「成功的提问」（只存问题哈希）。评估 / 调试会话、搭建模式里的运行不记。`compute_metric` 的 `metric` 另带 `synonyms`（评估认回答里的叫法用）。`compute_metric` 可以带 `having: { op: ">" | ">=" | "<" | "<=", value }`（要有 `groupBy`）：`rows` 只留值满足条件的分组、按值从高到低排，结果多 `having: { op, value, matched, of }`，`answerNotes` 要求照 rows 列全、用表格卡片带来源（走查 11：模型从 20 行里自己挑，漏了一位）。排名问题（「上周 ROAS 最差的 3 个活动」）带 `order: "asc" | "desc"` 与 `limit`（1–100，要有 `groupBy`；只写 `limit` 按 `desc`）：`rows` 按值排好、有值的行带名次 `rank`（1 起），值为空的分组（例如没有花费、分母为 0）不参与排名、排在最后、不进前 N；给了 `limit` 只留前 N 个，并给这 N 个的合计 `topTotal: { numerator, denominator, value }`（比率指标分子、分母各自相加后再除；可加的简单指标（求和 / 计数）只有 `value`；平均、去重计数与多币种不给），结果多 `ranking: { order, limit?, of, unranked }`，`answerNotes` 要求卡片 `$ref` 引用排好序的行、合计用 `#/topTotal/value`、不要自己加。**懂你（UX 北极星 ⑤）**：排名（`order`）或筛选（`having`）且指标是比率、按对象分组（不按日期）时，默认只比较有意义的分组：分子为 0（例如花了钱、没有转化价值）的、分母不到这次各分组分母中位数 20% 的不比（`meaningfulSample`，门槛按这次的分布确定地算）；剩下的不够要的个数、或没有可排除的时照旧。门槛取整成人看得懂的数（`niceThreshold`：≥ 10 留两位有效数字、1–10 取整），分母是金额时带币种。结果多 `sample: { threshold, zeroNumerator, belowThreshold, noDenominator, kept, of, numerator, denominator, dimension, currency?, say }`（分子、分母写正文叫法；`noDenominator` 是没有花费的分组；`say` 是写好的一句「另有 39 个广告活动有花费、没有转化价值，3 个花费不到 US$40，69 个这段时间没有花费，都没放进比较」），`answerNotes` 只写事实和这一句，要求正文、表格脚注照这一句写（不写「用户要看时…」「用 sample 重算」这类会被照抄的指令；那 69 个不再另起一条「不参与排名」的说明）；`details.sample` 进「我替你做了这些选择」（「比哪些广告活动：花费 ≥ US$40 且有转化价值的 133 个 · 另外 39 个没有转化价值的、3 个花费不到 US$40 的、69 个没有花费的单独列」，和正文同一组数，可改成「包括没有转化价值的」）；只有平台口径一种、用户没说口径的指标（标题带「（平台口径）」、正文叫法去掉了它）记 `details.basis.why: "only"`，「我替你做了这些选择」多一行「转化数 口径：转化数（平台口径） · 目前只有这一种口径」（没有可换的，不给「改」），回答下面另给下一步「看 N 个没有…的…」。回答里一句都没提排除了什么时，运行保护补一轮重写（`silentSampleOfRun`：写了排除的个数，或「没有转化 / 没放进 / 排除 / 单独列」这类说法就算说了）。参数 `sample: "all"` 全都比，只在用户明确要求时生效：同时写 `sampleQuote`（用户的原话），核对得上这次运行或本会话最近的用户消息（`heard`，与其他原话引证同一套）才全比，否则照默认算、`answerNotes` 写明（真实复测 r14 P0-2：同一句问话模型有时自己传 `"all"`，名单二选一）；全比时 `details.sample` 带 `all: true`，「我替你做了这些选择」照样有「比哪些广告活动」这一条（「有花费的全部 98 个，含 44 个没有转化价值的」，可一键改回「只比有转化价值的」），不再给「看 N 个没有…的」；全比时按值从高到低取、没有分子的（值为 0）被 `limit` 截掉了一部分（真实复测 r15：点「看 44 个没有转化价值的」后取前 100，44 个几乎都在后面，再拿另一次花费排名拼卡，花费列大多是「—」），`answerNotes` 写明还差几个、按 `order: "asc"` + `limit: N` 一次取到它们（每行的分子 / 分母就是转化价值 / 花费）。普通合计、按日期拆的不受影响。实时取数有块没取到时 `coverage.reason` 是 `partial`、`coverage.failed` 写明哪个来源少了几天（见 ARCHITECTURE「实时查询」）。度量的属性不存在、筛选写不对 400 `bad_measure`（写明能用的属性与 `exists(link.关系)` 写法）；跨对象比率按对不齐的维度分组 / 筛选 400 `bad_group_by` / `bad_filter`。**分群（P1 N1）**：`query_objects` 多一个参数 `segment`（分群名；分群圈的类型要和 `type` 一致，否则 400 `bad_segment`），结果多 `segment: { name, title, v, count, truncated }`，`answerNotes` 写明按分群筛了；`compute_metric` 的 `filters.segment` 只算分群里的对象（分群的类型要在指标的维度里，或者就是度量所在的类型，否则 400 `bad_filter`），结果的 `provenance.segment = { name, title, v }`，`source` 多一段「分群：高潜活动」，只看了 500 个时 `warnings` 写明；`resolve_entity` 按分群的标题与同义词命中时候选的 `matchedBy: "segment"`、`_oid` 是 `segment:<分群名>`；`describe_ontology` 概览带 `segments: [{ name, title, on, summary, available? }]`（`summary` 是分群的一句话）。未知分群 400 `unknown_segment`，暂不可算 400 `segment_unavailable`。**负责人（P1 N2）**：类型配了负责人时 `query_objects` 的每行带 `owner`（成员 id）与 `ownerName`（离开的成员写「（已离开）」），`where.owner` 可以写 `"me"`、成员 id、名字或邮箱（对不上 400 `not_member`，说明里列出成员）；`describe_ontology` 的类型带 `owner`（负责人怎么定的一句话）。`save_ontology` / `propose_ontology_changes` 的变更种类多 `owner`（`type`、`name` 都是类型名，`value` 是完整的 `{ property?, from?, rules? }`，规则里的 `user` 可以写成员名字或邮箱，保存前换成 id；确认卡数据多 `owners: [{ type, typeTitle, op, lines, rules: [{ sentence, count, sample }], kept, changed, changedSample, truncated?, error? }]`）。**自动规则（P1 N7）**：范围里有本体的 Agent 与搭建本体的 Kumi 多四个工具（`server/ontology/rule-tools.ts`；基准问题评估里没有，评估会话里调用 403）：`create_rule { ontology?, title?, titleFromUser?, when, then?, check?, limits? }`（`titleFromUser: true` = 标题是用户亲口给的，照原样用，不按条件改写；参数说明、工具描述与系统提示词都写明「用户给了规则的名字 / 标题就原样写进 title 并带 titleFromUser」） 与 `update_rule { id, … }` 一律要人确认（Solo、免确认名单都不放行），确认卡的预览是 `ontology_rule`（见 CARDS），确认时把卡上算出的「现在已经符合的」记成基线、不补发通知；`then` 不写时只通知（能编辑本体的人默认通知负责人，其余只提醒自己），`{ agent? , ask }` 的 `agent` 不写是自己（绑定了这个本体时）或绑定它的第一个 Agent，`notify` 里的 `"me"` 等于 `creator`；建不了（权限、条件写错、动作不能自动执行）不发确认卡，原因交给模型。`pause_rule { id, resume? }` 要确认；`list_rules { ontology? }` 只读，返回 `{ rules: [{ id, ontologyId, title, status, mine, sentence }] }`。有这些工具时系统提示词的本体规则里多两句「用户想被提醒、想盯一个数时用 create_rule；先看有没有现成的分群」「用户给了规则的名字 / 标题时，原样写进 create_rule 的 title 并带 titleFromUser: true」，不列出现有规则。`describe_ontology { type? | metric? | link? | action?, q?, page? }`：带 `type / metric / link / action` 之一是那一项的完整定义；不带是概览（按需加载，`describeOverview`）——条目合计 ≤ 60 时每条是名字、标题 + 一句话（`summary`：说明的第一句；类型带 `mode` 与团队维护类型的对象数，指标带 `version`、算不了时 `available: false`，分群带 `on`，关系带 `from` / `to`），`detail: "summary"`；更多时只有 `{ name, title }`，`detail: "names"`，每页 150 条（`page` / `pages`），整份 ≤ 16,000 字符；都带 `counts`（每类数量）、`note`（怎么筛、怎么看细节）；`q` 按名字、标题、同义词、说明（规范化后包含）筛。可按的维度、口径、属性只在带参数时给。工具错误的 code 与上面相同，文字换成给模型的说明：暂不可算附可以改用的对照指标；`integration_missing` 附「让 Kumi 接入 {平台}」（说「帮我接入 {平台}」即进入接入数据的搭建）；`integration_not_connected` 附连接地址。

本体动作（Agent 工具 `onto_*`，`server/ontology/action-tools.ts`；设计 §1.6）：

- 参数：`create` 是 `{ params }`；`update` / `delete` 是 `{ object: _oid, params? }`；`link` / `unlink` 是 `{ object: _oid, toIds: _oid[]（1–50）, params? }`。
- 批量（fix/jobs-today）：`update` 另可写 `{ objects: _oid[]（1–50）, params? }` 代替 `object`，对多个对象做同样的事、只出一张确认卡：每个对象按最新定义计划一次，不满足前置条件的（已经暂停的）跳过；这次取不到现在状态的（平台没及时返回或出错、但最近取到过它的编号；或要改的属性没有值）不判断前置条件、不跳过，照样列进卡里并标 `unknown: true`（界面「状态未知」，单个对象时确认卡多一条警告 `status_unknown`），由人确认后照常执行（真实复测 r14 P0-3：模型凭只取到一部分的状态说「都已暂停」、没出确认卡；工具说明也写明调用时服务端按编号逐个实时核对，不要凭先前读到的状态跳过）；`preview.data.ontologyAction.batch = { objects: [{ oid, title, tail?, distinct?, offList?, unknown? }], skipped: [{ oid, title, message, params? }] }`（`tail` 是平台编号后 4 位；同名的另带 `distinct`——状态、预算这类区分说法，与排名卡上的后缀同一套 `sameNameTails`）。真实复测 r15 P0（模型按名字把排名里的活动换成同名、在投的另一个去暂停）：本会话 `compute_metric` 给过按对象分组的名单、要动的对象不在任何名单里（按 `_oid` 比）却和名单里某一行同名（去掉服务端后缀后完全相等）时标 `offList: true`（界面「不在刚才的名单里」），`warnings` 里加一条写明名单里的是哪个、两边各自的区分说法；单个对象（`object`）同样加这条提醒。只标不拦（`server/ontology/action-listed.ts`），`editable: ["/objects"]`（确认卡上取消勾选，`args.objects` 只留勾上的）；全部不满足时不出卡，原因交给模型。确认后逐个重新计划、执行一次（集成写不重试，每个对象各自审计，`actionId` 按 调用号:序号 算）；结果 `{ ok, batch: true, title, done: [{ oid, title }], skipped?, failed?, unknown?, note }`。要先评审的动作（`review.when`）不能批量，一次一个。`params` 按动作定义的 JSON Schema；与类型属性同名的键直接写进对象，`effects.set` 的值是 `{{params.x}}` / `{{object.x}}` 模板或表达式。
- 一律要确认：确认记录的 `preview` 是 `{ component: "diff", data: { rows: [{ label, before, after }], rowParams?, ontologyAction: { name, title, op, typeTitle, object, link?, linksAdded, linksRemoved, warnings, forcedNote? } }, editable: ["/params/<名字>"…], schema }`（`shared/cards/types.ts` 的 `OntologyActionPreviewData`）。违反 error 验证规则、前置条件不满足、对象找不到时不发确认卡，工具调用直接被拦下，原因（「动作「…」不能执行：1. …」）交给模型。动作定义了 `approval.when` 且这次为真：Solo、Agent 的免确认名单都不放行，`forcedNote` 写在确认卡上。
- `POST /actions/:id/decision` 带 `args`（修改后执行）只能改 `editable` 里的参数；执行时按最新已发布定义与对象最新值重新检查，改后违反验证规则返回工具错误 400 `action_check`（「这次没有执行：…」），不写入。
- 执行前复核：Agent 配置里还选着这个动作、还绑定着本体，运行者还看得到、还能编辑，否则 403；评估运行里一律不执行。
- 结果：`{ ok: true, action, op, title, objectTitle, object（写入后的对象；删除是 { _oid, deleted: true }）, changes: [{ property, title, before, after }], linksAdded, linksRemoved, warnings, note }`。对象版本记录 `origin: "action"`、diff 带 `via: { action, actionId }`；操作审计 `ontology.action`（detail：`action, op, ontologyId, type, actionId, params`（值截到 200 字）`, result: { changes, linksAdded, linksRemoved }, via`（`agent` / `automation:<id>` / `app:<ref>` / `review:<id>`））。
- 集成动作（`kind: "integration"`，P1 N3）：参数是 `{ object: _oid, params? }`（只有 `update`，可以作用在来源类型上）。每次都要确认（Solo、免确认名单都不放行）；确认卡沿用集成动作自己的预览（`preview.component` 是集成声明的组件，没有声明时是 `diff`），`data.ontologyAction` 另带 `integration: { platform, name, standard }`、`preconditions`（表达式，界面写成句子）与 `props`（句子要用的属性标题），`editable` 只有 `/params/<名字>`。缺写动作、缺授权、没有集成时不发确认卡，工具错误末尾带 `[next] [...]`（`add_actions`（`write: true`）/ `connect` / `build_integration`）。只调一次集成、不重试：成功结果另带 `integration: { id, name, platform, action, status }`；结果不明（超时、连不上、平台 5xx）时结果是 `{ ok: false, unknown: true, title, objectTitle, integration, note }`（note 请用户到平台核对、不要重复操作），10 分钟内再对同一对象执行同一动作，确认卡的提醒里写明；平台拒绝时工具错误「这次没有改成：…。没有重试」（401 / 403 的 code 是 `write_scope_missing`，带去连接）。审计 `ontology.action` 另加 `ok` 与 `integration: { id, action, standard, status, ms, unknown? }`。
- 主管评审（`review: { when, note, reviewers }`，P1 N4）：`review.when` 为真、解析出别的评审人时不出确认卡、不执行，结果是 `{ ok: true, submitted: true, reviewId, reviewers: [名字], note }`，`details` 是卡片 `ontology_action`（[CARDS.md](CARDS.md)）；评审通过后服务端以发起人身份重新检查再执行（审计 `ontology.action` 的 `via: "review:<评审单 id>"`、`reviewId`、`reviewers`），结果写回会话。审计 `ontology.action.review`：提交时 `{ phase: "submit", action, ontologyId, reviewId, reviewers, via, params（键名） }`，结束时 `{ phase: "closed", action, reviewId, verdict: approve / reject / expired / none, reason, approvers, executed?, why? }`。`reviewers` 写成员 id / 邮箱 / 名字，或 `role:owner`、`role:core_maintainer`、`role:scenario_owner`（其他 `role:` 校验报 `action_reviewer`）；解析后只剩发起人自己时改为本人强制确认（`data.ontologyAction.selfReview` 是评审原因）。确认卡上的提醒 `data.ontologyAction.warnings` 是 `[{ message, params?, author? }]`：`author` 是验证规则的说明（本体作者写的，原样显示），其余是源文案 + 参数（界面翻译）。
- 打开动作（`enable_ontology_action { action }`，P1 N3）：只在运行者能编辑这个 Agent、绑定的本体里还有没选上且运行者能编辑的动作时出现；要确认（`preview.component: "ontology_enable_action"`，`data: { agentName, actionTitle, action }`，没有面板）。确认后写进 Agent 的 `ontology.actions`（上限 30，满了 400）、审计 `ontology.agent_action.enable`（detail：`action, ontologyId, sessionId`），这次运行里马上能调用 `onto_<名字>`；结果 `{ ok, action, title, tool, note }`。评估运行里拒绝。

### 上传文件导入与个人信息同意

把 CSV / TSV / Excel（.xlsx）/ JSON 表格一次性导入成团队维护（`origin: native`）的已发布类型的对象（[ARCHITECTURE.md](ARCHITECTURE.md)「本体」→ 上传文件导入）。只接受登录用户；写入要目标类型所在本体的编辑权限。文件是 `{ kind: "upload", id }`（自己的首页附件，`POST /uploads` 的 id，24 小时有效）或 `{ kind: "asset", id }`（资产库里看得到的表格文件）。单次最多 5,000 行。

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | /ontology/imports/preview | `{ file, type, mapping?, sheet?, numberFormats? }`，不写库。`numberFormats` 是列名 → `"."` / `","`：小数点拿不准的列（问题 `code: "number_format"`，`note.params` 有 `example` / `asDot` / `asComma`）由用户选；其余列按整列推断（「1.234,56」「12,5」这一列按「,」作小数）。返回 `{ file: { name, sheet?, sheets?, rows, columns }, type: { name, title, ontologyId, ontologyTitle, primaryKey, titleProperty, properties }, columns, notes, mapping, problems, preview, counts, errors, pii, tooMany, limits, importArgs }`：`columns` 是每一列的建议（构建能力的 `ColumnSuggestion`：画像出的类型、候选属性与得分理由、建议、问题、`pii`、打码后的样例），`mapping` 是列名 → 属性名（`null` = 不导入；不传就用建议的），`problems` 是映射检查（`checkMapping`）的问题，`blocking: true` 的挡住导入（列 / 属性不存在、两列对一个属性、必填没有列、整列类型不对），选项外的值、主键重复只影响那几行；`preview` 是前 20 行转换后的值（个人信息打码）与每行的 `action`（`create` / `update` / `unchanged` / `skip` / `error`）、`errors`、`warnings`；成员（`user`）属性的格子写成员的名字或邮箱（不分大小写）就换成成员 id，对不上或重名的这一格留空、整行照常导入，`warnings` 里记一条「「负责人」里的「小王」对不上工作空间成员……」（导入时同样处理；更新已有对象时对不上的不改原值）；`counts` 是全部行按主键的统计；`pii` 是 `{ columns: [{ column, property, propertyTitle, level: contact / personal / looks / unverified }], needsConsent, owner, ownerName, text }`（`unverified` = 这次没能确认是不是个人信息，按安全一侧要同意；`text` 是同意书，源文案 + 参数）；`columns[].piiUnverified` 标出这样的列 |
| POST | /ontology/imports | `{ file, type, mapping?, sheet?, numberFormats?, consent?, wait? }` 发起导入（`numberFormats` 记进导入记录，续传与所有者同意后执行都按它读）。映射有挡住的问题 400 `import_mapping`（`details.problems`）；超过行数 400 `import_too_many_rows`；含个人信息时：所有者要带 `consent: true`（否则 400 `import_consent_required`），会先写一条同意记录；不是所有者 → 201 `{ run, waiting: true, notified }`，导入挂起（`pending_consent`），文件转存进文件存储（不过期，审计 `ontology.data_import.file_saved`；同意并导入完成或拒绝后删除，审计 `ontology.data_import.file_removed`），每位所有者收到一条站内通知（`setup_request`，`data.topic: "ontology_consent"`）。否则开始导入，`wait: true` 时等写完再返回 `{ run }` |
| GET | /ontology/imports | `?status=&type=` 最近的导入（所有者看全部，其余人看自己发起的） |
| GET | /ontology/imports/:id | 一次导入（只有发起人和所有者能看，其余 404）：`{ id, status: pending_consent / running / done / failed / rejected, type, typeTitle, file, mapping, numberFormats?, rows, cursor, counts, errors, pii, requestedBy, requestedByName, approvedBy?, consentId?, startedAt, finishedAt, error? }` |
| POST | /ontology/imports/:id/approve | 所有者同意等待中的导入（写同意记录），按发起人的身份执行；`{ wait? }` |
| POST | /ontology/imports/:id/reject | 所有者不同意：作废，不写任何数据 |
| POST | /ontology/imports/:id/resume | 续传失败的、或中断了（运行中但 2 分钟没动静）的导入：从记下的进度接着写（发起人或所有者）；完成的 409 |
| GET | /ontology/consents | 工作空间的同意记录（新的在前）：`{ id, version, scope: { kind: upload_import / type, ontologyId, type, typeTitle, properties, file?, columns?, rows?, importId? }, text, signedBy, signedAt, revokedAt }` |
| POST | /ontology/consents | `{ ontology, type }` 所有者同意一个团队维护的类型保存它的个人信息属性（草稿里还没被同意覆盖的 `contact` / `personal` 属性）；之后发布不再因 `native_pii` 拒绝 |
| POST | /ontology/consents/request | `{ ontology, type }` 不是所有者：请所有者同意（站内通知，未读期间不重复发） |
| POST | /ontology/consents/:id/revoke | 所有者撤回：这些属性不再被别的同意覆盖时，立即从这个类型的全部对象里清掉它们的值（属性是主键的一部分时整条彻底删除）；返回 `{ consent, cleared: { type, properties, objects, deleted } \| null }` |

- 写入：每行按主键对上已有对象就更新（只改映射了的属性），没有就新增；自动主键（`_auto`）的类型每行都新增；空行、合计行跳过；转换、字段校验、验证规则不通过的行记成错误（最多留 50 条样例），其余照常写。每 200 行记一次进度，数据库出错时 `failed`，`resume` 从这一批接着写。版本记录 `origin: import`，不逐条审计，整次一条 `ontology.data_import`；另有 `ontology.data_import.request` / `.reject`、`ontology.consent.grant` / `.revoke`。
- 个人信息属性的查询限制（与实时查询同一条规则）：只能按完整值筛选（`eq` / `in` / `empty`），不能 `contains` / 比较、不能按它排序（400 `pii_sort`）、分组（`pii_group`）或求 sum / avg / min / max（`pii_metric`，只能 count）；违反 400 `pii_filter` 等，原因是业务语言（「「邮箱」是个人信息，只能按完整值筛选」）。对象接口、导出、`query_objects`、聚合、指标的已存扫描都适用；界面筛选只给「等于 / 为空」，个人信息列不能点列头排序。
- 个人信息：对象读出（对象接口、导出 CSV、Agent 工具）时 `contact` 属性打码（`a***@example.com`、电话只留后 4 位）、`personal` 是 `***`；主键里有个人信息时 `_key` 也是 `***`；版本记录里只写 `***`。界面把打码后的值原样交回来（`PATCH`）当作没改。
- Agent 工具（范围里有本体的 Agent，或在本体搭建模式里的 Kumi，限运行者能编辑的团队维护类型）：`list_import_files`（会话附件、资产库表格、能导入的类型）、`preview_import`（同 preview，给模型的是中文说明）——只读免确认；`import_objects { file, type, mapping, sheet? }` 要确认，确认卡是 `diff` 预览加 `data.ontologyImport`（文件、行数、对应关系、计数、错误样例、同意书），`/mapping/<列名>` 可以在卡片上改（下拉选属性）；含个人信息时必须由人确认（免确认名单、全自动都不放行），运行者是所有者时允许执行即同意，不是所有者时结果是 `pending_consent`。评估运行里拒绝写入。开了本体构建的 Agent 即使还没有能导入的类型也有这三个工具；要导入的类型还在草稿里时返回 409 并写明先发布（文件已经记下、不用重新上传）。
- 没有模板时从零搭建（计划 M2-11，本体搭建模式里的工具，不是 HTTP 接口）：`propose_type_from_data { file? | integration + action + input? + items?, name, title, description?, synonyms?, columns?: [{ column, name?, title?, description?, skip? }], primaryKey?: 列名[], linkTo?: 类型名[], ontology?, intoCore?, allowFewRows? }` 免确认、只读（只写草稿的构建记录）。从一份表格（会话附件 / 资产库表格）或一个集成读动作（可以是非标准动作）的一页样本长出新类型，返回 `type`、`properties[]`（列 → 属性、类型、`personal`、`key`、`linkTo`、`required`、`fill`（有值的行占比）、`sparse`（不到一半）、业务说明初稿、`why` 依据）、`primaryKey { properties, why, candidates }`、`kind`、`skipped`、`links[]`（和已有团队维护类型主键的覆盖率，≥ 50% 时 `proposed` 并在 `changes` 里带一条外键关系）、`personalInfo`、`tooFew?: { rows, min }`（上传的表格不到 3 行：不给 `changes`，用户确认要单独建时带 `allowFewRows: true`）、`changes`（原样交给 `save_ontology`）；文件另有 `importArgs`，来源另有 `source { map, page, pageWhy, mapped }`（按新映射取出的前 10 条值，已打码）。文件长出的类型记进草稿 `build.scratch.imports`；发布后 `get_ontology` 返回 `pendingImports: [{ type, title, fileName, importArgs }]`，用原来的文件导入，导入完成后不再列出。`save_ontology` 的条目可以原样带 `id` / `group`（`apply_platform_pack`、`propose_type_from_data` 给的），服务端一律按 `kind` / `type` / `name` / `op` 重算。
- 首次搭建的演示主线（fix/demo-path）：`apply_platform_pack` 的 `integration` 认 id、标识（slug）或显示名（复制来的集成标识可能是 `meta-ads-walkthrough8`）；对不上时这个平台只有一个集成就用它（结果带 `integrationNote`），有多个时退回并列出候选，一个都没有时退回——不把不存在的标识写进来源。`save_ontology` 改来源（`kind: "source"`）的 `integration` 同样认 id / 标识 / 显示名并换成标识，工作空间里没有的退回并列出现有集成。在场景里提交的数据包设置（`values.meta_account_id` 这类：公共本体的来源用到、场景自己的来源没用到）写进公共本体的设置（确认卡的公共本体一栏）；运行时的设置 = 数据包默认值 ← 公共本体 ← 场景（场景覆盖）。发布检查对来源用到却没填的设置给 `setting_missing` 提醒；在对话里发布（`publish_ontology`）时缺这类设置直接退回并给改法。场景还是空的（没有类型、引用、指标、度量）而公共本体有未发布的改动时，`publish_ontology` 的确认卡是「一起发布」：预览数据带 `withCore: { ontologyId, name, v, draftHash, uses, titles }`，确认后先发布公共本体，再让场景引用这次新加的类型（`uses`）并发布场景；场景那一步失败时公共本体照样已发布，结果里写原因。`sample_source` 的结果带 `currency`（样本里的币种列），账户列表为空时 `next` 提示用提问卡请用户填账户编号（搭建模式的提问卡允许 `meta_account_id`、`google_customer_id`、`ga4_property_id` 这几个设置键用填空题）。
- 本体搭建工具的写入前检查（真实模型走查 8）：`save_ontology` / `propose_ontology_changes` 出确认卡之前跑和发布检查同一套结构校验，这批新带来的问题（缺字段、引用写成标题、维度对不上、验证规则用了不支持的写法）作为拒绝原因交给模型，不写草稿；能确定的先补全（提议过的类型字段、指标时区 / 币种 / 粒度、`类型.属性` 写进 `property` 的度量）。指标会自动加上「按单个对象拆」的实体维度，条目带 `autoDimensions: [{ name, title, off? }]`；参数 `noAutoDimensions: number[]`（提交序号，确认卡上可改）取消。`preview_metric { metric, measures?, period, groupBy?, filters?, ontology? }` 的 `metric` 可以是还没写进草稿的定义，`measure` / `numerator` / `denominator` 里可以直接写度量定义；定义不合格时报错并写改法，用到还没导入的类型时结果带 `notImported`。`update_build_progress` 多了 `path: "template" | "scratch"`，从零搭建按自己的 7 步记，换路时进度清零。`save_benchmark_questions` 的 `types` / `metrics` 写名字，写了标题或同义词会换成名字，写的不是名字又对不上的当场拒绝。`ask_user`（本体搭建模式）的选择题：单选 2–6 项，多选（`type: "array"`）2–20 项；同一题第 2 次被退回起错误里附改好的完整 `form`。
- 真实模型走查 10（R10-1）：指标维度的校验（validateDef、lintDef）和运行时 `resolveDimension` 同一套拆法——先整名比，再按**最后一个**点拆出属性（场景类型名带前缀 `member_points.member`，`member_points.member.level`、`member.level` 都认）；服务端自动补的「按单个对象拆」维度先过两套校验，不认的不补；退回文案里同样的改法只写一次（「同第 N 条」）。`save_ontology` / `propose_ontology_changes` 同一个会话里同样的退回（数字不算区别）出现 3 次，错误末尾写「【这是系统问题，停止重试】」。指标、度量里不认识的字段（`scale` 等）退回、不再丢掉；度量多了可选的 `description`；`ratio` 指标可写 `multiplier`（正数，结果再乘它，每千次写 1000，进口径签名，公式句写「× 1000」），写在别的指标上或非正数报 `multiplier`。用户在口径题（`x-kumi-kind: metric`）里选的项和这批指标的算法对不上（按度量标题、属性标题、去重计数 ↔「人数」、计数 ↔「笔数」给选项打分，没选的那一项更像）时退回；从表格长出的「本周 / 本月」列改了标题去掉周期、标题和说明里都没写周期时退回。`preview_metric` 分子分母跨类型时 `next` 给同一类型上 `count_distinct` 的写法。`propose_type_from_data` 的 `period` 多 `dated`（表里有日期列、列名带周期词时，是那个日期列的列名，要先问用户是哪个周期）；事件类数据的组合主键建议带上发生日期（单列编号、单列就能区分的只提醒；用户指定的主键没日期时 `notes` 提醒）。导入：`phone` 属性里没写国家码的中国大陆手机号（`13812345678`、`86 138…`）补成 `+86…`（导入整理与 `normalizeProp` 同一个 `phoneValue`），`preview_import` 的 `notes` 写明有几个。
- 本体搭建模式的工具（真实模型走查 9，不是 HTTP 接口）：`create_scenario` 记下建它的会话（草稿 `build.createdInSession`），之后这个会话里 `update_build_progress`、`save_benchmark_questions`、`run_ontology_checks`、`preview_metric`、`propose_type_from_data`（表格）不传 `ontology` / `id` 时默认用这个场景，`save_ontology` 没写 `target` 而条目是场景里的（名字带场景前缀或场景草稿里已有）时也写进场景。`get_ontology` 多 `otherBusiness`（公共本体里不是这个会话长出来的团队维护类型的标题；有时 `next` 要求新业务先建场景）、`sessionScenario`、`links: { ontology, pending, publish, bind, markdown }`（站内地址 `#/ontology/<core|id>?open=pending|publish|bind`）。`propose_type_from_data` 在公共本体已有别的业务、新类型又对不上它们时拒绝（参数 `intoCore: true` 表示用户明确要放进公共本体）；`linkTo` 也认类型标题、这个对话刚长出的文件（附件 id / 文件名），还没保存进草稿的类型也算覆盖率；结果多 `period: { columns, grain }`（列名带「本周 / 本月」、没有日期列）。`score_links` 收到 `integration: "file"` / 附件 id 时退回并指向 `linkTo`。`save_benchmark_questions { id?, questions, replace?, remove? }` 默认追加（同 id 或同一句话是改），`replace` / `remove` 会删掉已有的题时要确认，确认记录的 `preview.component` 是 `benchmark_save`（`data: { ontologyName, added, updated, removed: 原话[], total }`）；结果多 `added`、`updated`、`removed`。`update_build_progress` 只改这个会话自己的那份（草稿 `build.sessions[会话 id]`，最多 12 份），顶层是最近一次；会话在新建场景本体、场景还没建时（会话标记 `target.layer = scenario` 且没有 id）进度先记在会话标记的 `pendingProgress`、不写公共本体，`create_scenario` 后会话目标换成新场景、进度并进场景草稿。`get_ontology` 多 `title`（对用户说的名字：公共本体写「公共本体」）、`buildingScenario`（新建场景本体、场景还没建时）；已发布、这个会话没搭过的本体 `build` 是 `{ published: true, line: "已发布 v1，可以在它基础上继续完善" }`（不给 `progress`）。`save_ontology` 往场景提交分组规则（`kind: groupingRule`）直接退回：分组规则只在公共本体里生效，按名称规律分类改用分群（结构校验同样报 `grouping_scenario`，用到的关系在公共本体里时说清是外键 / 不在场景里，不报「找不到关系」）。`ask_user`（本体搭建模式）：缺 `type` 补上、多选 `items.enum` 转 `oneOf`、单选缺推荐理由用推荐项说明补、`x-kumi-step` 写在题上提到顶层；第 1 步时区 / 币种选项、组合选项、勾选清单放宽；选项说明里的金额 / 百分比 / 小数 / ≥1000 的数要能在本会话 `preview_metric`、`compute_metric`、`propose_mapping`、`read_weekly_report` 的结果里找到，这个会话从表格长出的类型还没导入时不出带数字的口径题。`save_ontology` / `propose_ontology_changes`：验证规则 `check` 恒真 / 恒假拒绝；这个会话里用户选了「排除 X」之后、改口径的那批没有带 `filter` 的度量就拒绝（保存过带 filter 的度量后记在 `build.filtersSaved[会话 id]`）；`evidence.preview` 里找不到出处的数字后面加「（未核对）」并告诉模型。`start_review` 对本体变更清单：能发布这个本体的只有运行者自己时不弹确认卡、作为工具错误退回（「在待处理里直接通过」），`save_ontology` / `show_ontology_changes` 的卡片也不给「发起评审」。
- 本体结构标记（WP17）：`create_scenario` 多一个可选 `kind: "promo"`（大促 / 促销类场景）；`define_context_type` 多一个可选 `role: "featured"`（「主推」类背景信息）。定义里的验证规则可写 `excludeFromStats`（本意「不算进统计」，同一批要有作用在同一类型上、带 `filter` 的度量，否则 `save_ontology` 退回）、AI 指令可写 `from` / `to`（ISO 日期，取数期间与它重叠时随 `compute_metric` 的 `notes` 给出）、指标可写 `restatementDays`（回补天数）。本体发布后服务端在后台生成多语言叫法（存 `onto_versions.labels`），不改接口形状。
- 读取时规范化（真实模型走查 9）：接口返回的草稿与已发布定义都已补上后来加的必填字段（指标 `grains` / `perspective` / `format`，验证规则 `severity` / `message`），旧写法验证规则转成度量 `filter` 或 AI 指令（`guidance[].legacy: true` 是转不了的，发布检查 `warnings` 里有 `legacy_constraint`，不挡发布）。发布检查 `problems` / `warnings` 的 `params` 里的名字换成了标题（`path` 仍是名字）。验证规则多了可选的 `title`。

## 会话与运行

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /sessions?kind=&archived=&agentId=&q=&ids=&cursor=&limit= | 会话列表（服务端分页）：`{ items, nextCursor, total? }`，按最近活动倒序；`kind` 逗号分隔或 `all`，默认 `conversation`；`archived` 为 `0`（默认）/ `1` / `all`；`q` 匹配名称与最后一次提问（`lastPreview`）；`ids` 按 id 取（逗号分隔，最多 100）；`limit` 默认 30、最多 100；`total` 只在第一页给。会话行带 `unread: true` 表示最近一次运行在你上次打开之后才结束（为假时不带，见下文「已读与未读」）。可见范围 = 自己的 + 分享给我的（工作空间所有者也看不到别人的私有会话）；限定了 Agent 的 API Key 只看范围内的 |
| GET | /sessions/active | 运行中轮询的轻量接口：`{ active, unreadNotifications, unreadSessions }`，`active` 是自己看得到的、正在运行的会话（带 `activeRunStatus`；在等人的带 `pendingCount`：这个会话里还在跑的运行上等你处理的确认与提问数，含子 Agent 的，侧栏「等你处理 N」按它加总）。别的会话在运行时前端每 5 秒拉一次，有变化才再取「最近」，不再整份重拉 bootstrap |
| POST | /sessions/:id/build/start | 进入搭建（会话页输入框「+ → 让 Kumi 搭」选了一种再发送）：`{ kind: "ontology" \| "app" \| "integration" \| "mcp" \| "skill" \| "agent", target? }` → `{ build }`，下一条消息起是搭建模式；只对 Kumi 会话（否则 400）；要编辑者以上，接入 MCP 只给所有者（403） |
| POST | /sessions/:id/connect | 回答下面的「连接 X」（不发消息）：`{ platform }`。只认这个会话最近一轮 `connect_offer` 里发起人能接入的平台（否则 409；成员 / 查看者 403；非 Kumi 会话 400）。有内置只读模板的平台：复用空间里这个平台的集成，没有就按内置模板建草稿（不出确认卡），进入接入模式（目标是它），把集成记到那一轮的 `runs[].connectOffer.offers[].integration`（`{ id, name }`）→ `{ integration: { id, name, status, connected }, connectUrl }`；填好凭据、试调用通过自动发布。没有内置模板的平台 → `{ fallback: "ask", prompt }`（界面照旧替用户发 `prompt`） |
| POST | /sessions/:id/build/end | 结束搭建（会话页头「结束搭建」）：会话的搭建标记 `active` 改为 `false`、`outcome: "ended"`（标记保留，会话列表照旧显示「搭建 · X」），返回 `{ build }`；正在跑的运行下一次模型请求起就撤掉搭建工具与提示；不在搭建里时原样返回。要能编辑这个会话。会话行（`GET /sessions` 的列表项、`GET /sessions/:id` 的 `session`）带 `build`：`{ kind, target?, step?, total?, active, startedAt?, outcome? }`（本体 `total = 5`；`outcome` 是 `published` / `ended` / `idle`）；运行事件 `build_mode` 的 `data.build` 是变化后的标记 |
| POST | /sessions/:id/read | 标记已读：把自己在这个会话的已读点推到现在（不早于最近一次运行结束），返回 `{ ok: true }`；能查看就能调（查看者也可以），看不到的会话 403 / 404 |
| POST | /sessions | `{ agentId?, name?, kind?, approvalMode?, attachments?, build? }` 创建会话（成员以上）；`build: { kind: "ontology" \| "app" \| "integration" \| "mcp" \| "skill" \| "agent", target?: { id?, name?, layer? } }` 让新会话直接进入 Kumi 的搭建模式（入口按钮「新建本体 / 新建场景本体 / 新建应用 / 接入数据 / 接入 MCP / 创建技能 / 让 Kumi 新建（Agent）」用；`agent` 带 `target.id` 是改已有 Agent，要对它有编辑权限（看不到 404、不能编辑 403）；只对 Kumi 会话，否则 400；要编辑者以上，否则 403；接入 MCP 只有所有者，否则 403；「权限与执行」里关掉了这项创建能力 403 `code: "creator_disabled"`；做应用还要执行环境与应用发布都已开通，否则 400，不留空会话），返回的会话带 `build`（见 ARCHITECTURE.md「搭建模式」）；`agentId` 不传 = 主助手 Kumi（工作空间自带，没有时先补建；见 ARCHITECTURE.md「Kumi 主助手」），Kumi 会话的 `approvalMode` 发起人自己就能设，但不能比「Kumi 助手 → 权限与执行」的确认方式更宽松（`ask` < `sandbox` < `solo`，所有者也一样；更宽松 403；不传 = 跟这个设置）；`attachments` 是首页附件的 id（`POST /uploads` 返回，最多 8 个），先校验（是自己的、没过期、合计不超过 40 MB）再建会话，认领进新会话后仍是待发送、id 不变，随第一条 `POST /sessions/:id/runs` 的 `attachments` 发出；校验或认领失败返回 400，不留下空会话；`kind` 只能是 `conversation`（默认）或 `debug`（编辑页的试用栏；界面上叫「试用」）——评估、应用、外部调用的会话由各自的流程建；`approvalMode` 见下文「确认方式」 |
| GET / PATCH / DELETE | /sessions/:id | 读取（支持分段，见下文「长会话」；`runs[]` 每项带 `agentId` 与 `agentName`——这次运行实际回答的 Agent 与它在运行快照里的名字，Agent 删了也能显示；`reasoningMs` 是这次运行模型推理的累计时长，毫秒，没有推理为 0；`waitedMs` 是等你确认 / 回答的累计时长，毫秒，重叠的等待只算一次，用时 = `finishedAt − createdAt − waitedMs`；`cacheReadTokens` / `cacheWriteTokens` 是缓存命中 / 写入的输入 tokens，`inputTokens` 不含这两项；`credits` 是这次运行扣的毫积分，自带 Key 为 0；`cost` 是美元，连接没填单价时按平台价目表估；自动规则建的会话（`kind: automation`）多 `prepared`：还没过期、等你确认的挂起动作，形状同 `approval_required`（`actionId, name, tool, agentId, args, preview`）另带 `expiresAt`，以及 `automation`：`{ ruleId, ontologyId, title, status, canManage, why: { count, titles } | null }`——页头一行「由自动规则「…」建立 · 这次 2 个：……」与「暂停这条规则」用；规则删了或看不到时为 null）；`{ name?, archived?, approvalMode? }` 重命名、归档或改确认方式；删除进回收站，`?purge=1` 彻底删除；运行中 409 |
| GET | /sessions/:id/export | JSON 导出 |
| GET | /sessions/:id/artifacts | 这个会话里产出的页面、文件、应用 |
| POST | /uploads?name= | 首页附件（还没有会话时上传）：请求体同下面的会话附件，单个不超过 20 MB；返回 `{ id, name, mimeType, size, expiresAt }`。只属于上传人（别人不能认领、移除、预览），24 小时内没认领的由保留期任务删除；查看者 403 |
| GET | /uploads | 我还没认领、没过期的首页附件（首页打开时放回输入框） |
| DELETE | /uploads/:uploadId | 移除我的一个首页附件 |
| GET | /uploads/:uploadId/preview | 我的首页图片附件缩略图（只内联 png、jpeg、gif、webp） |
| POST | /sessions/:id/uploads?name= | 预上传附件：请求体是原始字节，`Content-Type` 为文件类型，单个不超过 20 MB；返回 `{ id, name, mimeType, size }`（`id` 形如 `up_…`），存为待发送 |
| DELETE | /sessions/:id/uploads/:uploadId | 移除待发送的附件 |
| GET | /sessions/:id/uploads/:uploadId[/preview] | 下载附件 / 图片缩略图（只内联 png、jpeg、gif、webp） |
| POST | /sessions/:id/runs | 开始运行，返回 `runId`（见下文请求体） |
| GET | /sessions/:id/tree | 会话树：节点（所属 conversation——主分支 / fork 出的分支 / 子 Agent、预览、标签）、主分支 tip、每条用户消息的兄弟信息 |
| POST | /sessions/:id/navigate | `{ targetId }` 把主分支 tip 切到某个条目（null 回到起点）；运行中 409 |
| POST | /sessions/:id/resend | `{ entryId, input?, agentId? }` 从主分支上的用户消息重发（不带 input 即重新生成），形成兄弟分支；`agentId` 见下文「会话里 @ 点名 Agent」 |
| PATCH | /sessions/:id/entries/:entryId | `{ label }` 给条目打标签，null 清除 |
| GET | /sessions/:id/entries/:entryId/images/:index | 取消息里的原图 |
| GET | /sessions/:id/card-image?url= | 卡片与确认卡里的外链图片：服务端代取（只取这个会话里出现过的 https 地址，只收位图、≤ 5 MB），没出现过 404 |
| GET | /runs/:id | 运行状态（含 `agentId`：实际回答的 Agent；`inputTokens` / `outputTokens` / `cacheReadTokens` / `cacheWriteTokens` / `credits`〔毫积分〕/ `cost`，含义同上）、快照、工具操作记录（每条带 `kind`、`preview`、`editedArgs`、`answer`，均已脱敏） |
| GET | /runs/:id/events?after=… | SSE 事件流，可按事件序号或 `Last-Event-ID` 续传 |
| GET | /runs/:id/spans | 运行追踪：`kumi.run` 根 span（子 Agent 为 `kumi.subagent`）与模型请求、工具调用、确认等待、压缩的 span（durable 钩子与任务记录写入）；属性已脱敏 |
| POST | /runs/:id/cancel | 停止运行 |
| POST | /runs/:id/steer | `{ input, mode?, attachments? }` 运行中插话（`attachments` 是输入框里传好的附件 id，随插话发出：附件块拼在插话正文后、插话成功后附件不再是待发送；只有附件时可以不带 `input`）；`{ cardAction, input? }` 运行中点了卡片按钮（固定排进 `nextRun`）；`{ input, source }` 应用工具界面发来的消息（固定排进 `nextRun`） |
| DELETE | /runs/:id/queue/:entryId | 取消排队的插话 |
| POST | /actions/:id/answer | `{ values, pending? }` 或 `{ skipped: true }` 回答 Agent 的提问（ask_user）。要能编辑这次运行所在的会话、只接受登录（API Key 不行），而且与确认一样**只有发起这次运行的人**能回答（别人、工作空间所有者 403「只有发起这次对话的人能回答这个问题」；`input_required` 带 `requestedBy: { id, name }`，别人的提问卡只读、写「等待 <名字> 回答」）；按存下的表单校验，有错返回 400 `{ error, fields: { 字段: 说明 } }`；`pending` 是选了「先按推荐，之后再看」的字段（只认有推荐项的，值换成推荐值，模型拿到 `pending`，见 CARDS.md「选择题扩展」）；已经回答过或已过期 409；本进程有等待方就唤醒（`resumed: true`），否则驱动实例在轮询里拿到；审计 `question.answer`（值已脱敏） |
| POST | /actions/:id/decision | `{ approved, reason?, args? }` 确认或拒绝一次工具调用；`args` 是修改后执行的参数（只在 `approved` 时有效，见下文「先预览后确认」）。要能编辑这次运行所在的会话，而且**只有发起这次运行的人**（委派链顶层运行的 `run_started.startedBy`）能做决定——会话分享给别人编辑、工作空间所有者也不能替他批，403「只有发起这次对话的人能确认这一步」；`approval_required` 带 `requestedBy: { id, name }`，别人的确认卡上写「等待 <名字> 确认」、不给按钮。`approval_required.notice`（`team_memory` / `external_content`）是卡片上「为什么要你确认」的代码（见 ARCHITECTURE.md「个人记忆」）。自动规则准备好的挂起确认（`detached`，P1 N6）没有运行在等：允许时由服务端以你的身份重新检查并执行一次（要能编辑这个本体，否则 403），返回 `{ ok, resumed: false, executed, status }`（`status`：done / unknown / failed / skipped / review / rejected）；过期 409「已过期，没有执行」 |
| POST | /agents/:id/runs | 一步式发起运行（外部调用），`?stream=1` 直接回 SSE。对主助手 Kumi：API Key 的 Agent 范围里要显式勾选 Kumi（范围为空的 Key 不含它），否则 403 |
| GET | /sessions/:id/reviews | 这个会话里各张卡片的评审状态 `{ reviews: [{ id, stepId, status, responded, total, dueAt }] }`（卡片下方「评审中 · n/total」；会话详情也带 `reviews`）。看得到会话就能看计数 |

## 自动化

[设计](superpowers/specs/2026-10-15-automations-design.md)。按时间的自动化与本体自动规则的统一列表与操作；改动类接口只接受登录（不接受 API Key）。按条件的 id 以 `rule_` 开头，操作调自动规则自己的服务函数（权限、审计与 `/ontology/rules/*` 相同）。新建、修改按时间的在对话里（`create_automation` / `update_automation`，一律出确认卡）。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/automations` | `{ items: AutomationListItem[], counts: { all, mine, active, paused }, attention? }`：按时间的（看得到的 `automation` 资产）+ 和自己有关的自动规则。一行：`id`、`trigger`（time / condition）、`title`、`description`（每次做什么的第一行 / 规则句子去掉开头的「每天 09:00 检查：」整段，`shared/ontology/rules.ts` 的 `ruleConditionText`：时间里的冒号不算前缀结尾，全角 / 半角冒号都认）、`status`（active / paused / expired / snoozed）、`pausedReason`（BuildNote）、`schedule` + `timezone`（按时间）或 `check` + `ontologyId` + `ontologyName`（按条件）、`nextAt`、`last`（最近一次：`at`、`status`、`count` / `summary`、`note`）、`createdBy`、`createdByName`、`mine`、`canManage`、`runNow`（「立刻运行 / 检查」：`self` 运行身份本人；`takeover` 工作空间所有者，要带 `takeover: true`；`none` 不能）、`recipients`（按时间：人数）。`createdBy` / `createdByName` 是**运行身份**（创建者，或最后改了要做的事的人）。`attention`（只给工作空间所有者，有才带）：看不到、也没人能运行的暂停自动化（创建者降为查看者 / 离开、资产没交给能运行的人），每项只有 `id`、`title`、`createdBy`、`createdByName`、`pausedReason`、`pausedAt`——不含每次做什么 |
| GET | `/automations/:id` | 详情：列表一行 + 按时间的 `def`（`instruction`、`schedule`、`timezone`、`recipients` 与 `recipientNames`、`saveToLibrary`、`writes`、`startsAt` / `endsAt`）、`runs`（最近 30 次：`slotAt`、`status`、`manual`、`summary`、`recipients`、`assetId` / `assetName`（存进资产库的报告）、`sessionId`（只给创建者）、`note`、`waiting`（运行在等确认））、`visibility`、`sharedWith`、`canShare`；按条件的 `ruleRuns`（同 `GET /ontology/rules/:id/runs`）。看不到 404；`attention` 里的给工作空间所有者返回只有元信息的 `{ …attention 一项, trigger: "time", status: "paused", restricted: true }` |
| POST | `/automations/:id/pause` · `/resume` | 暂停 / 恢复（按时间：要编辑权限；创建者离开或只能查看时，能管理的人恢复 = 接管，改由自己的身份运行；已过有效期的在有效期内还有下一次时照常恢复，否则 409；`attention` 里的工作空间所有者恢复 409 `takeover_required`（先接管）；按条件：同 `PATCH /ontology/rules/:id { status }`）→ `{ id, status, nextAt }` |
| POST | `/automations/:id/takeover` | 按时间：接管——资产所有者与运行身份换成自己，清掉「创建者离开 / 只能查看」的暂停原因（状态不变，看过要求再恢复）；原创建者 / 原所有者还在的保留查看、收到 `automation_takeover` 通知；审计 `automation.takeover`。谁能：能管理它的人（创建者不能运行它时，否则 409）；工作空间所有者（`attention` 里的）。查看者 403，看不到的 404 → `{ id, status, nextAt }` |
| POST | `/automations/:id/run` | `{ takeover?: boolean }`。只有运行身份本人或工作空间所有者能触发（不能用别人的身份立刻跑一次）：别的人 403 `not_runner`；工作空间所有者不是运行身份时不带 `takeover: true` 409 `run_as_required`，带上则先把运行身份换成自己（审计 `automation.run_as` / `ontology.rule.run_as`，via `run`；通知原运行身份 `run_as_changed`）再运行。按时间：立刻运行一次（编辑权限；以运行身份运行；计入每天的额度——按自动化时区的本地日；上一次还在跑 409）→ `{ id, runId, status }`；没跑成（`status` 为 skipped / failed）时多 `reason`（quota / credits / member_left / viewer / start_failed / failed）与 `message`（按请求语言的一句话）。按条件：立刻检查一次（还要能管这条规则；暂停的 409「先恢复再检查」）——把这条规则的下一次检查挪到现在，由定时任务照常检查 |
| PATCH | `/automations/:id` | 改按时间的（编辑权限）：`{ title?, instruction?, schedule?, recipients?, saveToLibrary?, endsAt? }`；已过有效期的延长 `endsAt` 后回到运行中（排好下一次），只改别的字段时有效期原样保留；按条件的 400（在对话里修改）。**运行身份**：改的人不是运行身份、并且改了 `instruction` / `recipients` / `saveToLibrary` / `writes` 的值，同一事务里运行身份换成改的人（之后按他的权限运行），审计 `automation.run_as`（`from` / `to` / `fields`），原运行身份收到 `run_as_changed`；这时「我」按改的人解析，查看者 403。只改名字、时间、有效期不换 |
| DELETE | `/automations/:id` | 按时间：彻底删除（管理权限；工作空间所有者也能删 `attention` 里的，通知原创建者；定义、运行记录与定时任务一起删，存进资产库的报告保留）。按条件：同 `DELETE /ontology/rules/:id` |

bootstrap 多 `automations`（侧栏「工作空间」菜单里「自动化」的数量）。站内通知多三种：`automation`（`data.status` done / failed / skipped / missed、`summary`、`note`（补跑完成的带「之前错过的 N 次没有补跑」）、`reportId`、创建者的带 `sessionId`）、`automation_paused`（`data.reason` failed / member_left / viewer / expired、`note`；第 3 次失败只发这一条）、`automation_takeover`（别人接管了你建的自动化；`data.deleted` 为 true 是工作空间所有者删除了它），`assetId` 是自动化 id；`run_as_changed`（别人改了你的自动化 / 自动规则要做的事、确认后立刻运行或接管，之后以对方的身份运行；`data.via` edit / run / takeover，`actorId` 是对方；自动规则的带 `data.ruleId` / `title`，`assetId` 是本体）。失败 / 跳过 / 错过 / 暂停发给资产当前所有者与创建者里还在工作空间的；没人能运行时暂停通知再发给工作空间所有者。资产类型多 `automation`（`GET /assets?kind=automation`）。

## 评审单（仅登录）

把会话里的一张卡片（`compare`、`checklist`、`meta_ad`、`google_ad`、`email`、`channel_post`、`ontology_changes`）交给同事评审，结论写回会话（[CARDS.md](CARDS.md) 第 4c 节）。评审单是资产（类型 `review`，名称 = 卡片标题，所有者 = 发起人，默认私有），每个评审人有查看授权；API Key 一律 403「评审单需要登录 Kumi」。本体动作的主管评审（卡片 `ontology_action`，P1 N4）只由服务端在 `onto_*` 工具里发起（这里 `POST /reviews` 400）：只有整体结论、只能 `approve` / `reject`（`abstain` 400「这张评审单只能通过或退回」，没给整体结论 400「请选择通过或退回」），第一位评审人提交就关闭；`summary.outcome { status, message, params }` 写明通过后执行的结果（`done` / `unknown` / `skipped` / `failed` / `rejected`），`review_closed` 通知的 `data.outcome` 是状态；`review.create` 审计的 `via` 为 `"server"`。

| 方法 | 路径 | 用途 |
|---|---|---|
| POST | /reviews | `{ sessionId, stepId, reviewers: [{ userId, required? }], dueAt?, instructions?, continueOnClose? }` 发起评审，返回评审单（201）。发起人要能编辑会话、角色成员以上；`stepId` 必须是本会话能评审的 `show_card` 结果（否则 400「这类卡片不能发起评审」）；评审人 1–20 位、工作空间成员（任何角色都可以，含查看者）、不能是自己；`dueAt` 毫秒时间，默认 2 天后，必须晚于现在、不超过 30 天；`instructions` ≤ 2000 字；`continueOnClose` 默认 true；同一张卡片已有进行中的评审 409。通知评审人 `review_requested`，审计 `review.create`（detail `{ reviewId, sessionId, stepId, reviewers, dueAt, continueOnClose, via: "user" \| "tool" }`） |
| GET | /reviews/:id | 评审单：`{ id, name, status, sessionId, stepId, card（卡片快照）, items, stars, instructions, dueAt, continueOnClose, createdBy, reviewers: [{ userId, name, required, respondedAt }], responses, summary, me: { isReviewer, canRespond, canClose } }`。发起人、有管理权限的人看到全部意见；评审人在关闭前只看到自己的。过了截止时间的先按到期关闭 |
| PUT | /reviews/:id/responses | `{ responses: [{ itemId, verdict, score?, comment? }] }` 评审人提交（整体替换自己的意见，关闭前可以反复改）。`itemId` 为空串是整体意见（可选：只逐项给意见也能提交，但至少要有一项，否则 400）；`verdict` 为 `approve` / `reject` / `abstain`；`score` 1–5，只在来源卡片打星（`compare` 的 `score: "stars"`）的项上；`comment` ≤ 2000 字。不是评审人 403、已关闭 409。通知发起人 `review_responded`（同一评审单 10 分钟内未读的合并成一条，`data.count` 是人数）；必须评审的人都提交了（都没标「必须评审」时是全部评审人）自动关闭 |
| POST | /reviews/:id/close | 发起人或有管理权限的人提前结束：汇总、写回会话；已结束 409 |
| POST | /reviews/:id/cancel | 撤销：不汇总、不写回会话；通知评审人 |

关闭（自动 / 手动 / 到期）时：算汇总 `summary = { reason: all_responded | manual | expired, responded, total, items: [{ id, title, approve, reject, abstain, score, comments }], overall: [{ reviewer, verdict, comment? }] }`，通知发起人与评审人 `review_closed`（`data.reason`），审计 `review.close`（撤销也记这条，`reason: "cancelled"`），然后写回来源会话：

- `continueOnClose` 且发起人仍能编辑会话（还是成员、不是查看者、会话没归档）：以发起人身份发起一次运行（会话在运行时排进那次运行的 `nextRun`），输入是「评审结束了，按评审结论修改。」+ 一行人话 + `\n\n<review_result>\n{ reviewId, stepId, card, summary }\n</review_result>`；
- 否则在会话主分支末尾追加一条可见消息（`role: "custom"`、`customType: "kumi.review_result"`、`display: true`，内容是人话一行 + `<review_result>` 块），模型下一轮看得到；会话正在别的实例上运行时先不写（`deliveredAt` 留空），那次运行结束、保留期任务或读评审单时补写。

过了截止时间的评审单由保留期任务关闭，读的时候也会惰性关闭。

`POST /sessions/:id/runs` 的请求体三选一：`{ "input": "…" }` 普通对话；`{ "skill": "技能名", "input": "补充要求（可选）" }` 显式调用技能；`{ "template": "模板名", "args": ["…"] }` 调用 Agent 的提示词模板（`$1`、`$ARGUMENTS` 等按参数替换）。不存在的模板返回 404，不留运行记录。

技能：Agent 已绑定的技能、按开关提供的内置技能直接用；都不是时按名字在**发送人看得到**的技能里找，作为「临时使用」只对这一条消息生效（加进这次运行的可用技能，`load_skill` / `read_skill_file` / 沙箱同步都能用），不改 Agent 配置；`run_started` 带 `adHocSkill: { id, name }`，操作审计记一条 `skill.adhoc`（target 是技能 id，detail `{ sessionId, runId, agentId, name }`）。内置技能不能临时使用；哪个 Agent 能用哪些内置技能按 `shared/builtin-skills.ts`（前端输入框 `/` 用同一份算，会话详情不再带 `builtinSkills`）。找不到或看不到返回 404「没有这个技能，或你没有查看权限：{name}」，不留运行记录。

三种形态都能带 `references`（引用）与 `attachments`（预上传附件）；base64 的 `images` / `files` 只能配合 `input`。技能命令的引用块、附件块接在补充要求后面，存下的用户消息形如 `<skill name="…" location="…">…</skill>\n\n补充要求\n\n<references>…</references>\n\n<attachments>…</attachments>`（没有补充要求时 `</skill>` 后直接是块）；附件或引用里有图片、且模型支持图片时，这条消息按同样文字的普通消息连图片一起发。模板带了引用或附件时在服务端展开（与 harness 相同的 `$1` / `${@:N}` / `$ARGUMENTS` 替换），按普通消息发出：`展开后的正文\n\n<references>…`；不带时仍走模板。

卡片动作（[CARDS.md](CARDS.md) 第 4 节）：`{ "cardAction": { "stepId": "call_…", "actionId": "use", "state": { "selected": ["B"], "scores": { "B": 5 }, "comments": { "B": "…" }, "decisions": { "1": "accept" } } }, "input": "补一句（可选）" }`。`stepId` 必须是本会话的 `show_card` 结果、`actionId` 是卡片上的 `reply` 按钮、`state` 里的 id 都在卡片里（表格行用 `id` 列，没有时用序号）、单选卡片最多选一项、要求选择的按钮必须有选择、打星 1–5、批注每条 ≤ 500 字，否则 400。存下的用户消息 = 一行给人看的话（按请求的语言）+ `\n\n<card_action>\n{…}\n</card_action>`；不能与技能、模板、附件、引用同时发。

应用工具界面发来的消息（交互卡片 §5.6，`kumi.sendMessage`）：`{ "input": "用方案 B", "source": { "kind": "app_ui", "appRef": "res:…", "stepId": "call_…" } }`。应用要可用、会话的 Agent 仍开着这个应用的工具、对会话有编辑权限；每个视图（应用 × 步骤）每分钟最多 10 条（429）；审计 `ui.message`。存下的用户消息 = 原文 + `\n\n<app_message>\n{"appRef","name","stepId"}\n</app_message>`，会话里显示成「来自「应用名」」；只能是一段文字。

推理深度：可选 `reasoningLevel`（`off` / `minimal` / `low` / `medium` / `high` / `xhigh` / `max`）只覆盖这一条消息；模型连接没勾选「支持深度思考」（`supportsReasoning`，或 demo）时忽略。界面上叫「深度思考」。`run_started` 带 `reasoningLevel`（这次实际生效的值，不支持推理时为 `off`）。每次运行都会把会话的推理深度对齐到这个值，Agent 改了推理深度，已有会话的下一条消息就生效。

确认方式：会话的 `approvalMode` 为 `ask`（界面「始终询问」：需要确认的工具都问，沙箱里的 bash / write / edit 也问）、`sandbox`（界面「重要操作时询问」：沙箱工具自动执行，其余照常问）、`solo`（界面「自动运行」：与 Agent 打开 Solo 模式相同，自动放行并留痕、系统提示词带 Solo 一节），`null` 跟随 Agent。会话详情 `session` 与 POST / PATCH 的返回带 `approvalMode`（会话自己的设置）和 `effectiveApprovalMode`（实际生效的：没设置时 Agent 开了 Solo 为 `solo`，开了「沙箱里的操作也要确认」为 `ask`，否则 `sandbox`）；会话列表不带。设置或修改要能编辑这个会话的 Agent（编辑者以上，且对这个 Agent 有编辑权限），否则 403「只有能编辑这个 Agent 的人能改确认方式」——主助手 Kumi 的会话例外：能编辑这个会话的人就能换，但最宽松到「Kumi 助手 → 权限与执行」设的那一档（更宽松 403「这个确认方式比工作空间所有者……更宽松，不能选」，所有者要放宽先改设置；界面上更宽松的档位不列出）；没设时按这个设置算；会话里存的比设置更宽松（设置后来收紧了）时，`effectiveApprovalMode` 与运行时都按设置收紧；Kumi 运行的确认超时也读这个设置（现读，运行中改了下一次调用生效）；免确认按人（发起人自己的「以后自动执行」，任何上限下都生效，所有者可用 `memberAutoApprove` 整体关掉），见 `POST /agents/:id/auto-approve`；`approval_required` 带 `alwaysAsk: true` 时这次调用永远要确认（团队记忆、读到外部内容后写记忆、自动规则会话、本体动作强制确认），不给「以后自动执行」；委派出去的子 Agent 跟 Kumi 会话的确认方式，不因子 Agent 自己开着 Solo 放宽；在 Kumi 会话里被 @ 的 Agent 没设会话方式时用它自己的，但不超过上限；改动记操作审计 `session.approvalMode`（detail `{ from, to, agentId }`）。运行中修改，下一次工具调用就按新方式；子 Agent 的运行跟随所在会话。免确认名单（autoApprove）在 `ask` / `sandbox` 下照常生效。

会话里 @ 点名 Agent（[设计](superpowers/specs/2026-10-08-at-agent-design.md)）：`POST /sessions/:id/runs` 可以带 `agentId`，这一条由这个 Agent 回答——它在会话的主 lane 上以自己的配置（指令、模型、推理深度、工具、技能、记忆、子 Agent）跑一次顶层运行，读得到整段会话；会话归属（`sessions.agentId`）不变。不传或等于主 Agent 时按没传处理。服务端在这条用户消息开头写一个点名块 `<mention agent="名字" id="ag_…">这一条由「名字」回答。</mention>`（用户自己打的同名标签先被去掉；前端剥掉后显示成「@ 名字」）。按发送人的权限校验：看不到或已删除 → 404 `code: "agent_unavailable"`；草稿且发送人不能编辑它 → 403 `code: "agent_draft"`；会话类型不是 `conversation`（试用、评估、应用、外部调用）、会话正在运行、或点名的是 Kumi → 409 `code: "mention_not_allowed"`；对会话没有编辑权限 → 403（与普通发消息相同）；它的模型连接没设 API Key → 400。确认方式：会话设了 `approvalMode` 用会话的，没设用被点名 Agent 自己的。`run_started` 带 `agentId`、`agentName`、`mentioned`（是否是被点名的）；`kumi.run` 根 span 带 `mainAgentId` 与 `mentioned`；操作审计记一条 `agent.mention`（target 是被点名的 Agent，detail `{ sessionId, runId, mainAgentId, name }`）。用量与费用记在运行行的 `agentId` 名下，按 Agent 的统计（bootstrap 的 `agentRuns7d`、评估的「运行记录」）都按它算。`POST /sessions/:id/resend` 的 `agentId`：不传 = 沿用原消息点名块里的 Agent（没有就是主 Agent），`null` = 改回主 Agent，字符串 = 改由它回答；沿用的 Agent 不能用了时 409 `code: "agent_unavailable"`（带 `agentId: null` 重发即可由主 Agent 回答）。运行中插话进正在运行的那个 Agent；「排到下一轮」（`nextRun`）接力的新运行由主 Agent 回答。外部调用 `POST /agents/:id/runs` 不支持点名，仍然拒绝「会话不属于这个 Agent」（安全审查 C2 只针对外部调用）。

会话里 @ 资产（引用）：`POST /sessions/:id/runs` 可以带 `references: ["资产 id", …]`（最多 10 项，类型限页面、文件、消息、数据表、目录；数据表在引用块里写表结构与行数，Agent 用 `query_table` 查询）。服务端用发送人的权限逐个校验，看不到的返回 404 与 `code: "reference_unavailable"`，不建运行；内容写进这条用户消息末尾的 `<references>` 块（页面转成 Markdown、文本文件与消息原文，单项 32K 字、合计 96K 字以内，超出截断并写明用 `read_reference` 续读；`read_reference` 读 CSV / TSV / XLSX / JSON 文件时返回结构化的行，`offset` 按行；图片在模型支持时作为图片内容；其他二进制不内联；目录内联清单，最多 3 层、100 项），并写进会话的引用范围。`GET /sessions/:id/references` 返回范围 `[{ id, kind, name, available, addedAt }]`（看不到的 `available: false`，名字用加入时的）；`DELETE /sessions/:id/references/:assetId` 从范围移除，之后的轮次不再能读，已写进历史的不变。`GET /assets?ids=a,b` 只返回其中当前用户看得到的（最多 200 个）。

附件：会话页先用 `POST /sessions/:id/uploads` 逐个上传（首页还没有会话时用 `POST /uploads`，建会话时 `POST /sessions` 带 `attachments` 认领进新会话，之后完全一样），发送时带 `attachments: ["up_…"]`（最多 8 个，`input`、`skill`、`template` 都能带）认领。外部调用也可以直接带 `files: [{ name, mimeType, data: base64 }]`（最多 8 个）。文本类小文件内容直接交给模型；CSV / TSV / XLSX / JSON 附件不需要沙箱，Agent 用内置的只读工具 `read_attachment` 读成结构化的行（`{ columns, rows, totalRows, truncated }`，一次默认 200 行、最多 500 行、64 KB，见 [CARDS.md](CARDS.md) 第 3 节）；开了「能运行代码、处理文件（沙箱）」（`sandboxTools`）的 Agent 在 `/home/user/uploads/` 里处理其余文件。

图片：`images: [{ data: base64, mimeType }]` 最多 4 张、单张 ≤ 5 MB、合计 ≤ 12 MB，类型限 png / jpeg / webp / gif；模型连接要勾选「支持图片输入」，否则 400。附件里的图片在连接支持图片时会同时作为图片内容发给模型，不支持时按普通文件处理。会话详情里的 image 内容块只回 `{ type, mimeType, size, index }`。

`/runs/:id/steer` 的 `mode`：`steer` 在当前这步之后进入本轮，`followUp` 排到整次任务收尾之后，`nextRun` 等本次运行结束后作为新一轮开始；返回 `{ ok, mode, entryId }`，运行已结束时 409。取消排队返回 `{ ok, kind }`，`kind` 为 `cancelled`（已撤回，随后的 `queue_updated` 不再含它）、`already_consumed`（已被读到，运行照常继续，不会因此停掉）或 `not_found`（已不在队列里）；`entryId` 用 `queue_updated` 里的那个（durable 下是提交号的十进制字符串）。三种结果页面都把这一项从排队列表去掉。

会话的 `kind`：`conversation`（真实会话）、`debug`（编辑页的试用栏，界面上叫「试用」）、`eval`（评估任务为每条用例建的）、`app`（应用经 agents.chat 发起）、`api`（外部调用不带 sessionId 新建的）。建会话时写入，不看名称。会话行还带 `lastPreview`（最后一次提问的摘要，已脱敏）。

长会话：`GET /sessions/:id?turns=N&limit=M` 只给最近 N 轮（一条用户提问算一轮；消息够 M 条也在一轮的开头停），返回里多一个 `history: { hasMore, first, earlier }`——`first` 是窗口第一条消息的 id，`earlier` 是窗口之前的提问数。`&before=<id>` 取这条之前的一段（往上滚），`&from=<id>` 取这条起到最后（运行结束后重拉当前窗口；这条已不在主分支上时退回最近 N 轮）。`subRuns` 只带窗口里的运行派生的子 Agent 运行。不带 `turns` 时照旧返回全部（导出用）。

`GET /sessions/:id` 的每条主分支用户消息带 `siblings: { index, total, targets }`，带标签的消息有 `label`；`subRuns` 列出子 Agent 的运行（`runId`、`lane`、`parentRunId`、`parentToolCallId`、`agentId`、`agentName`、`status`、`messages`）。没有权限看的会话返回 403（说明可以请谁分享）；所有者已被移出工作空间的会话返回 404。

先预览后确认（[CARDS.md](CARDS.md) 第 5 节）：系统集成的写操作声明了 `preview` 时，确认记录的 `preview` 是「发出去的样子」与影响面。`POST /actions/:id/decision` 带 `args` 时，服务端只采纳 `preview.editable` 路径上的改动——别的路径改了（与原值、原值的脱敏版都不同）返回 400「只能修改预览里标出的内容」；改后的参数按动作的参数 schema 校验，不通过 400「修改后的参数不符合要求：…」；通过后原参数留在 `args`、改后的写进 `editedArgs`，操作审计 `action.edit`（detail `{ actionId, tool, changes: [{ path, before, after }] }`，值已脱敏），工具按改后的参数执行。

工具结果：每个成功的工具结果开头多一个文本块 `[step:<toolCallId>]`（交互卡片引用出处用），会话界面不显示；`show_card` 的结果 `details` 是 `{ kind: "card", v: 1, card, verification }`（[CARDS.md](CARDS.md) 第 1 节）。

发起评审：`start_review`（只在 Agent 开着交互卡片、而且这次运行有人能回答时提供）需要确认，确认记录的 `preview.component` 是 `review`（`data: { card, reviewers, unknownReviewers, reviewerIds, dueAt, instructions }`，`editable: ["/reviewerIds", "/dueAt", "/instructions"]`）；`/actions/:id/decision` 带 `args` 改评审人（成员 id）、截止时间（ISO 8601）、说明，规则与写操作的修改后执行相同。工具结果 `details` 是 `{ kind: "review_started", reviewId }`。

提问：`ask_user` 的操作记录 `kind: "question"`，`args` 是问题（`{ title, description?, form, submitLabel?, allowSkip }`），状态 `awaiting_input` → `answered` / `skipped` / `expired`，`answer` 是回答的值；等待时运行状态是 `awaiting_approval`（含义扩成「等人处理」，前端按待处理项的 `kind` 显示「等你确认」或「等你回答」）。工具结果的 `details` 是 `{ kind: "question", v: 1, actionId, title, description, form, submitLabel, allowSkip, status, values?, answeredBy?, answeredAt? }`。

主要 SSE 事件：run_started（带 `agentId`、`agentName`、`mentioned`、`mode`、`reasoningLevel`）、run_phase、turn_started、assistant_started、reasoning_started、reasoning_finished、text_delta、message_saved、tool_started、tool_finished、approval_required、approval_decided、skill_loaded、memory_saved、memory_forgotten、subagent_started、subagent_finished、steered、queue_updated、context_compacted、context_trimmed、run_notice、run_wait、sources_used、run_finished。事件 id 单调递增并存在数据库里，任何实例都能续传。

- `sources_used`（`{ items: [{ kind: "ontology" | "asset" | "memory", id, name, version?, layer?, assetKind?, detail? }] }`）：这次运行到目前为止用到的出处（全量，每次覆盖）；本体带发布版本，`detail` 写用到的方式（`metric:<标题>`、`type:<标题>`、`describe`；资产 `read` / `query` / `mention`；记忆 `profile` / `search`）。`GET /sessions/:id` 的 `runs[].sources` 是每次运行最后一条的 `items`（没有出处时没有这个键）。共享会话里看的人不是会话主人时（安全复审 N，`server/engine/private-memory.ts`），会话详情与事件流里主人的个人记忆一律遮住：记忆出处的 `name` 换成「个人记忆（仅会话主人可见）」（按请求语言）、`id` 为 `private:<序号>`（界面不给「管理」），`search_memory` 与 `search_history`（往期对话摘要）的结果（`message_saved` / `tool_finished` / 详情里的工具结果）换成同一句，`memory_saved` / `memory_forgotten`（个人记忆）的 `name` 也是。

- `reasoning_started`（`{}`）：模型开始推理（推理块开始）。`reasoning_finished`（`{ ms, totalMs }`）：推理结束——推理块结束或正文 / 工具调用开始，取先到的（OpenAI 兼容流要等整条消息流完才报推理块结束）；`ms` 是这一段的毫秒数，`totalMs` 是这次运行到目前的累计，运行收尾写进 `runs[].reasoningMs`。子 Agent 的推理只记在子运行上，不转发到顶层运行。
- `subagent_started` / `subagent_finished`（`{ agent, runId, status?, background? }`）：子 Agent 开始 / 结束；临时子任务（`run_subtasks`）另带 `subtask: { callId, index, title, total, parallel, durationMs? }`（`callId` 是这次 `run_subtasks` 调用），界面据此画「同时做 N 件事」下面的每一行。`run_subtasks` 的工具结果 `details` 是 `{ subtasks: [{ index, title, goal, status: completed | failed | cancelled | skipped, runId?, startedAt?, finishedAt?, durationMs?, tools, denied?, error?, usage? }], parallel, budget: { tokens, used }, degraded?: serial | budget | busy }`；会话详情的 `subRuns[]` 多了 `startedAt`、`finishedAt`。子任务里的确认转发到顶层运行时，`approval_required` 另带 `subtask`（子任务标题）。
- `approval_required` 带 `actionId`、`name`（展示名）、`tool`（内部工具名，用于加免确认名单）、`agentId`、`args` 和 `timeoutSeconds`（这张卡多久没人处理会自动拒绝；Kumi 按「权限与执行」的确认超时）；写操作声明了预览时带 `preview`（`{ component, data, impact, editable, schema, fields, warnings, lookupErrors? }`，已脱敏）。`approval_decided` 带 `edited`（是否修改后执行）。`run_finished` 之前的运行状态 `awaiting_approval` 表示「等人处理」。单次确认默认等 30 分钟（Agent 的 `approvalTimeoutSeconds`，30 秒到 1 小时），等待时间不算进运行时限（`timeoutSeconds`：15 秒到 6 小时，默认 6 小时；`maxTurns`：1–200，默认 200）；`run_wait`（`{ waitedMs, waitingSince }`）在等待开始与结束时发给顶层运行：`waitingSince` 是正在等时开始等的时刻（没在等是 null），`waitedMs` 是已经结束的等待累计——前端「运行中 · N」等你时停住；等了 1 分钟还没处理，给发起人发站内通知。
- `review_updated`（会话有运行在跑时推到那次运行）：`{ reviewId, stepId, responded, total, status }`，卡片下方的评审状态条据此重拉；会话空闲时前端每 30 秒拉一次 `GET /sessions/:id/reviews`。
- `input_required` 带 `actionId`、`toolCallId`、`name`、`agentId`、`title`、`description`、`form`、`submitLabel`、`allowSkip`（子 Agent 转发到顶层时 `name` 加子 Agent 前缀并带 `source`）；`input_answered` 带 `actionId`、`skipped`（超时时还有 `expired: true`）。等了 1 分钟没人回答，给发起人发站内通知（`question_pending`）；回答、跳过、超时后这条通知标为已读（等确认的 `approval_pending` 同样，确认、拒绝、超时后标已读；通知 `data.ref` 是那次的 action id，只标那一条）。
- `context_compacted` 表示早前对话被压成摘要，带 `droppedMessages` 与 `summaryChars`；摘要生成不可用（演示模式或模型报错）时退回 `context_trimmed`，即真正丢弃。
- `run_phase` 的 `phase` 为 `sandbox` 时表示正在等沙箱就绪，为 null 时结束等待；`run_notice` 是给用户看的一句提示（例如沙箱暂时不可用）。

### 已读与未读

每人每个会话一个已读点（`session_reads`）。顶层运行结束（完成、失败、停止、服务中断回收）时写会话的 `lastFinishedAt`；结束在你的已读点之后，这个会话对你就是未读。已读点只往后推：打开会话（`POST /sessions/:id/read`）与你在这个会话里开始运行时推到现在。没有已读记录（从没打开过的会话，包括分享给你、你还没看过的）不算未读。`GET /sessions` 与 bootstrap 的会话行带 `unread: true`；bootstrap 与 `GET /sessions/active` 的 `unreadSessions` = 自己看得到的、`kind = conversation`、未归档的未读会话数。彻底删除会话时所有人的已读记录一起删。

## 资产库

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /assets?parentId=&kind=&q=&scope=&flat=&sort=&need=&publishable=&cursor=&limit= | 资产库的一页：`{ items, ancestors, nextCursor, total? }`（`total` 只在第一页给）。`need=edit` 只列我能编辑的；`publishable=1` 只列能发布成应用的素材（HTML 页面与 zip 项目包，新建应用「选素材」用）。目录在前；`sort=updated`（默认，更新时间倒序）/ `name`（名称 A→Z，不分大小写，按数据库排序规则）/ `size`（大的在前），翻页游标带着排序方式，换排序要从第一页重新取，其他值 400；每页默认 50、最多 200。默认列根目录一层，`parentId` 进目录（目录不存在、在回收站里、不是目录或看不到时 404「找不到这个目录」、`code: "folder_not_found"`，界面显示「找不到这个目录」与「返回资产库」）；`q`、`scope=mine\|shared\|trash`、`flat=1` 时不分目录；`kind` 逗号分隔。`q` 匹配名称、描述、文件名、页面正文与存下的消息正文，名称另按「去掉空格」再比一次（「双11」找得到「双 11 投放」）；⌘K 的资产结果就是 `q` 加 `kind=folder,page,file,app,message,table`、`limit=6`。每项带 `permission`（view / edit / manage）、`ownerName`、`visibility`、`grants`、`summary` |
| POST | /assets/folders | `{ name, parentId? }` 新建目录 |
| GET | /assets/folder-options?q= | 移动对话框的目录候选：当前用户能编辑的全部目录 `{ items: [{ id, name, parentId, path }], total, truncated }`。`path` 是从根到上级目录的名称，看不到的上级写成 `"…"`；最多 2000 个（超过时 `truncated: true`，带 `q` 按名称与路径先筛） |
| POST | /assets/messages | `{ sessionId, entryId, name?, parentId? }` 把会话里的一条回复存成资产；`entryId` 是 `show_card` 的结果条目时存的是交互卡片（正文是卡片的文字版，`data.card` 是卡片与核对结果，名称默认取卡片标题）；来源 Agent（`data.agentId`）是实际回答这条的 Agent（这条所属运行的 `runs.agentId`，会话里 @ 点名时不是主 Agent）。同一条消息同一个人只存一份：已经存过且不在回收站时返回那一份（200），新存的是 201 |
| GET | /assets/messages?sessionId= | 这个会话里哪些回复已经存过 |
| GET / PATCH / DELETE | /assets/:id | 详情 `{ asset, data, ancestors, sharing? }`；改名 / 描述 / 移动（`parentId`，防成环，`dryRun` 预览移动后的分享变化）；删除：目录、页面、文件、消息、会话进回收站，`?purge=1` 或其他类型彻底删除；已经在回收站里时普通 `DELETE` 是无操作（返回 `{ ok: true, purged: false }`，重复点、并发两次都不会变成彻底删除）；彻底删除目录只删目录本身与和它一起进回收站的内容，之前单独移进回收站的留在回收站、放回根目录 |
| POST | /assets/:id/restore | 从回收站恢复（上级目录已不在时放回根目录） |
| GET / DELETE | /assets/trash/count、/assets/trash | 回收站里自己的条数 / 清空 |
| GET / PUT | /assets/:id/sharing | 分享设置（需要管理权限）：`{ visibility: "private" \| "view" \| "edit", grants: [{ userId, permission }], notifyMembers? }`，PUT 整体替换授权；目录上的授权对其中所有内容生效 |
| POST | /assets/:id/transfer | `{ toUserId, keepAccess?, includeContents? }` 转移所有权：资产所有者本人，或工作空间所有者转他看得到的（分享出来的、配置类）资产；成员的私有内容所有者转不了（403 `private_transfer_author_only`，成员离开时在「移出成员」里交接），目录连同内容转时所有者看不到的私有内容不跟着转；工作空间所有者不能把别人的资产转给自己 |
| GET / POST | /assets/:id/links | 分享链接：`{ audience: "workspace" \| "public", expiresInDays? }`。公开链接只用于页面、文件、消息，需要工作空间所有者开启；应用的链接只有作者能建、撤销（被授予管理权限的别人 403），别人以前建的应用链接打开时失效 |
| DELETE | /assets/:id/links/:linkId | 撤销链接 |
| GET | /assets/:id/rows?offset=&limit= | 应用键值存储的行（`{ key, value, size, updatedAt }`） |
| GET | /assets/:id/table | 结构化数据表：`{ kind: "table", appRef, name, title, description, scope, primaryKey, rowPolicy, columns, unique, rows, maxRows, retired, canEdit, canEditAll }`（`unique` 是组合唯一 `[[列, 列], …]`，单列唯一在列上）；键值存储返回 `{ kind: "kv" }` |
| POST | /assets/:id/table/query | `{ where?, sort?, limit?, cursor? }` → `{ rows, nextCursor, users, total }`（条件写法见 [APPS.md](APPS.md)「数据表」） |
| POST | /assets/:id/table/rows | `{ row }` 新增一行（编辑权限；按结构校验，`code` / `details` 同应用的 `tables.insert`；撞唯一约束 409 `unique_violation`、`details.columns`），审计 `table.row.insert` |
| PATCH / DELETE | /assets/:id/table/rows/:rowId | `{ patch, expectedUpdatedAt? }` 修改 / 删除一行（编辑权限；`rowPolicy: creator` 的共享表只有管理者能改别人的行），审计 `table.row.update` / `table.row.delete` |
| GET | /assets/:id/table/export.csv?q= | 导出 CSV：`q` 是 `{ where?, sort? }` 的 JSON；列头用列标题，UTF-8 带 BOM，最多 `APP_TABLE_MAX_ROWS` 行；审计 `table.export` |
| GET | /assets/:id/file?sha= | 下载文件资产（可指定历史版本）。`sha` 只能是这个资产当前或历史版本里的；这一版的作者里要有人真的存过这份正文（`blob_holders`，见 [DATABASE.md](DATABASE.md)），否则 404——内容寻址存储里知道 sha 不等于能读 |
| GET / POST | /assets/:id/preview | 项目预览状态 / 启动（`?restart=1` 重启） |
| POST | /assets/:id/publish、/assets/:id/unpublish | 把 HTML 页面或项目包发布为应用 / 下线 |
| POST | /links/:token/open | 登录用户打开工作空间链接，返回 `{ workspaceId, assetId, kind }` |
| GET | /public/links/:token[/file] | 公开链接（无需登录、按 IP 限流）：内容 / 文件下载（一律 attachment） |
| GET | /workspace/people | 工作空间成员（分享选人用，仅登录） |
| GET | /notifications?cursor=&limit= | 站内通知，新的在前。`assetAvailable` 按「当前用户此刻能不能打开」算；打不开时 `unavailable` 写原因：`deleted`（删了 / 在回收站）、`no_access`（撤销了分享、换了角色看不到了） |
| GET | /notifications/unread-count | 未读数 |
| POST | /notifications/read | `{ ids? }` 标为已读，不带 ids 为全部 |

资产库搜索（`GET /assets?q=`）不分大小写比对名称、描述，以及文件资产的文件名、页面正文、存下的消息正文（`%`、`_` 按字面）；回收站里的、看不到的不出现。

## 界面配置（界面即资产，仅登录）

侧栏提上来的入口与应用、首页「今天」的板块（`shared/ui-config.ts`，见 [ARCHITECTURE.md](ARCHITECTURE.md)「界面配置资产」）。生效 = 团队默认 ⊕ 个人改动；返回的 `UiState` 与 bootstrap 的 `ui` 相同：`{ effective, sidebar, team: { assetId, version }, personal: { assetId, version, customized }, canEditTeam, stamp, notice? }`。配置写法：`{ sidebar: { promoted: [{ kind: "nav", key: "ontology" | "assets" | "automations" | "connections" } | { kind: "app", ref }] }, today: { sections: TodayKind[] } }`（侧栏最多 6 个；首页必须含 `pending` 与 `connection`，只能调顺序；未知键、未知项、重复 400；「新会话」「等你处理」、会话列表、「工作空间」入口、账号行、确认卡、权限与安全提示不在里面，改不掉）。API Key 403。

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /ui-config | 生效的界面与来源（`UiState`） |
| PUT | /ui-config | `{ scope: "me" \| "team", config }` 资产页表单保存：`me` 存成相对团队默认的最小补丁，`team` 只有工作空间所有者（403），审计 `ui_config.team`；新加的应用必须是自己打得开的（400）；和现在一样时不写新版本 |
| POST | /ui-config/undo | `{ scope?: "me" \| "team", version? }` 撤回最近一次修改（回到上一版；个人界面没有上一版时 = 恢复团队默认）。`version` 是「撤回」对应的版本，中间又改过就 409 |
| POST | /ui-config/reset | 恢复团队默认（清空自己的改动，新的一版） |
| POST | /ui-config/notice | `{ signature }` 失效提示看过了（同一组失效不再出现在 `notice` 里） |
| GET | /ui-config/assets/:id | 资产库「界面」页：`UiAssetView`——`scope`、`mine`、`canEdit`、`ownerName`、当前 `version` 与 `config`（个人界面 = 现在的团队默认 ⊕ 补丁）、`note`（这一版的改动说明）、`versions`（存档的旧版本：版本号、说明、样子、时间与人）、`teamVersion`、`customized`、`mineNow`（我现在的生效界面）、`apps`（表单里能加的应用）、`labels`（应用名）。看不到 404 |
| POST | /ui-config/assets/:id/revert | `{ version }` 回退到某一版（那一版成为新的一版）：团队默认只有所有者，个人界面只有本人（别人的 403） |
| POST | /ui-config/assets/:id/use | 用这份界面：把同事分享来的个人改动复制成自己的（新的一版）；用团队默认 = 恢复团队默认 |

分享界面走资产的 `PUT /assets/:id/sharing`；资产库里按类型筛选 `kind=ui_config`。会话里改界面是 Kumi 的工具 `update_ui_config`（`{ scope, action?: "change" | "undo" | "reset", changes?: [{ op, area, item, position? }] }`），一律出确认卡（`preview.component = "ui_config"`），确认后运行事件 `ui_config_updated`（`{ scope, version, added, action }`）。

## 评估

评估用 npm 包 `deepeval`（TypeScript SDK）在服务进程里评判，评判模型是工作空间里的一个模型连接。隐私：评估（含 Kumi 的「质量」）会抽取成员的真实对话发给所有者选定的评判模型；读对话时个人记忆一律遮住（`readSessionDetail(…, { maskMemory: true })`），「数据与存储 → 数据处理说明」与质量页的说明行写明了这一点。接口接受 API Key（便于 CI），按 Agent 作用域限制。

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /evals/status | 是否可用、当前评判模型、可选的模型连接 |
| PUT | /evals/settings | `{ providerId, model?, caseTimeoutMinutes? }` 评估设置（所有者）：工作空间默认评判模型；`caseTimeoutMinutes` 评估集任务里每条用例的时限（1–120 的整数分钟，默认 30；不带时保留原值，超范围 400）。`GET /evals/status` 带回当前值 |
| GET | /evals/overview?days= | 各 Agent 的质量概览（默认 7 天；不含 Kumi） |
| GET | /evals/agents/:agentId/quality?days= | 一个 Agent 的质量：通过率、各指标平均分、按天趋势、评估集回归、低分记录；`cardGrounding`（卡片数字有出处的比例 `{ rate, verified, checked, daily[] }`，只算真实运行，没有带数字的卡片时为 null；概览里每个 Agent 也带）；`metricConsistency`（指标口径一致的比例 `{ rate, consistent, labeled, daily[] }`，同样只算真实运行，没有标了本体指标名的数字时为 null） |
| GET | /evals/golden | 范例评估集：`{ items: [{ id, name, description, cases }] }`（`name` / `description` 是中文源文案） |
| GET / PUT | /evals/agents/:agentId/policy | 自动评估设置 `{ enabled, samplePercent, metrics?, judge? }`（改需要对 Agent 有编辑权限）。GET 另带 `defaultSetId`：这个 Agent 的默认评估集（新建时起草生成的用例写在这里；没有时 `null`），PUT 不改它 |
| POST | /evals/agents/:agentId/draft-set | 新建 Agent 时起草生成的测试用例：`{ cases: [{ input (1–2000), expected? (≤ 2000) }] }`（1–20 条）。写进这个 Agent 的默认评估集——没有就新建一份（名字「「Agent 名」的测试用例」、说明「起草生成，可修改。…」，按发起人的语言），记进策略的 `defaultSetId`，不打开自动评估；已有时追加进去。用例带 `tags: ["draft"]`，评估集页标「起草生成，可修改」。要能编辑这个 Agent。审计 `eval.set.create`（`{ cases, agentId, fromDraft: true }`） |
| POST | /evals/sets | `{ name, description?, cases?, golden? }` 新建评估集（编辑者以上）；`golden` 是范例 id（如 `interactive-ui`），用例照抄范例，不存在 404；给的题里有重复（口径同下面的追加）只留第一条，返回值另带 `added`、`skipped` |
| GET / PUT | /evals/sets/:id | 读取；PUT `{ cases }` 整体替换用例（最多 500 条，导入脚本用；界面不再用它） |
| POST | /evals/sets/:id/cases | 追加用例 `{ cases }`，或把一条运行记录加进来 `{ fromRunId, expectedOutput? }`；返回整个评估集，另带 `added`、`skipped`。重复题不静默加：只差全角半角、大小写、空白、句末标点的题算同一道（`benchmarkKey`）。只加一条（含 `fromRunId`、`POST /evals/results/:id/to-set`）时与已有的题重复 409、`code: "duplicate_case"`、`details: { index, caseId }`（「评估集里已经有这道题（第 N 条）」）；导入多条时跳过与已有题或批内前面重复的，`skipped` 是跳过的条数（界面提示「已导入 N 条，跳过 M 条评估集里已有的题」） |
| PATCH | /evals/sets/:id/cases/:caseId | 改一条用例：`{ input?, expectedOutput?, expectedTools?, context?, expectedUi?, tags? }`，不带的字段不变，空值清除；返回 `{ case }`。用例不存在 404 |
| DELETE | /evals/sets/:id/cases/:caseId | 删一条用例，返回 `{ count }`（剩余条数）。用例不存在 404 |
| GET | /evals/runs?agentId=&kind=&status=&cursor=&limit= | 评估任务（新的在前，游标分页）：`{ items, nextCursor, total? }`；`kind` 为 records / dataset / auto，`status` 为 running / completed / cancelled；`limit` 默认 50、最多 100 |
| POST | /evals/runs | 发起评估任务：`{ kind: "records" \| "dataset", agentId, setId?, runIds?, since?, until?, limit?, metrics?, judge? }`（编辑者以上） |
| GET / DELETE | /evals/runs/:id?changedSince= | 详情（逐条结果、与上一次和加入时基线的对比，带 `asOf` = 这次查询的服务端时间）/ 删除（发起人或所有者）。运行中轮询带 `changedSince=<上一次的 asOf>`：只给之后结束的与正在处理的结果（`partial: true`，不含对比），前端按 id 合并 |
| POST | /evals/runs/:id/cancel | 取消（发起人或所有者；自动评估不能取消，要在 Agent 的评估设置里关闭） |
| POST | /evals/runs/:id/report | `{ name? }` 存成报告（页面资产，默认私有） |
| POST | /evals/results/:resultId/to-set | `{ setId, expectedOutput? }` 把一条结果加进评估集 |

- 指标：`answer_relevancy`、`task_completion`、`correctness`、`faithfulness`、`hallucination`、`tool_correctness`、`ui_choice`、`card_grounding`、`metric_consistency`、`expected_metrics`、`expected_action`、`custom`（自定义评判标准）。`expected_action`「期望动作」（本体 P1 E2，确定性）：用例的 `expectedAction`（`{ action, object?, params?, refused? }`）与这次运行记录模式下准备的本体动作比——同名动作（场景全名与短名都认）没被拦下、对象标题（不分大小写、全半角）与写了的参数（数字宽松比较）都对上算 1；`refused: true` 时这个动作没有一次成功计划（被拦下或干脆没去调）算 1（`facts.action: { expected, actual, refusedExpected, refusedActual }`）。`expected_metrics`「期望数值」也是确定性指标：用例的 `expectedMetrics` 有几个能在这次运行 `compute_metric` 的结果里按容差找到（`facts: { matched, wanted }`）。每项有阈值（默认 0.5；界面上加 `metric_consistency` 时默认 0.9）；缺少所需字段的指标记为跳过。`ui_choice`、`card_grounding`、`metric_consistency` 是确定性指标，不调评判模型，结果里带 `facts`（依据）而不是评判理由；`metric_consistency`「指标口径一致」= 卡片与最终回答里标了本体指标名的数字中，与这次运行 `compute_metric` 结果一致的比例（`facts: { consistent, labeled }`，没有这类数字时跳过 `metricNumbers`）；「写明假设」是 `custom` 的预置标准，id 为 `assumption_disclosure`。见 [CARDS.md 第 7 节](CARDS.md#7-评估)。
- 本体基准问题的用例字段（计划 M2-6）：`expectedMetrics?: [{ metric, period?, filters?, value, tolerance? }]`（≤ 10，容差是相对误差、默认 0.02）、`ontologyRefs?: { types: string[], metrics: string[] }`（回答要用的类型和指标，可答性检查用）、`needsStored?: boolean`（「同意存储后可答」：不算进可答率，本体评估不跑这一条）。
- 评估任务的 `config.ontology?: { id, draft }`（只由 `POST /ontology/:id/benchmark/run` 设，`/evals/runs` 不收）：这次评估的每条用例只用这个本体回答——`draft: true` 用草稿；只有本体读工具（`describe_ontology` / `resolve_entity` / `query_objects` / `compute_metric`）与 `show_card`、`ask_user`（记录模式），以及这份定义里全部动作的工具（`onto_…`，本体 P1 E2：记录模式，按评估的定义 `planAction`，不写对象、不调集成、不要确认，结果 `{ evalAction: { name, object?, params, refused }, note }`）；系统提示词只有一句规则（只用本体工具回答，答不了说缺什么）和 `<ontology>` 摘要，不带 Agent 自己的指令、技能、记忆、MCP、子 Agent。运行驱动按评估会话找到这份配置（`server/evals/case-limit.ts` 的 `evalOntologyFor`），对象重启后重跑也一样。
- 用例字段 `expectedUi?: string[]`：`card:<type>`（11 种卡片）、`ask_user`、`preview`、`none`；`none` 不能和别的一起选，不合法 400。评估集有 `expectedUi` 时默认指标加上 `ui_choice`、`card_grounding`、写明假设。结果带 `expectedUi` 与 `ui: { signals }`（实际出的界面）。
- `records` 评估已完成的运行记录。对 Agent 有管理权限的人评估它的全部运行，看不到的会话只显示分数；其他人只评估自己看得到的会话。
- `dataset` 对评估集里的每条用例新开一个会话运行 Agent 再评判（每条的 Agent 运行按评估设置的「每条用例时限」停，只算 Agent 干活的时间，不用 Agent 自己的运行时间上限；最大轮数用 Agent 自己的；到时限的那条 `status=error`、`error` 为「超时：超过每条用例的时限」，汇总 `summary.timeouts` 计数，任务照常完成）；遇到需要确认的工具调用会取消这一条——带预览的写操作除外：以发起人身份拒绝（不执行，审计照常），运行接着走完，这一条记为出了 `preview`。结果与上一次同评估集的任务、以及用例加入时的基线逐项对比（变好 / 变差 / 持平）。
- 自动评估：Agent 打开后，按抽样比例（默认 20%）评估完成的运行，每个 Agent 每天（UTC）一个自动任务；演示模型、评估会话、非成员（应用、公开链接）发起的运行不评。
- 质量统计里同一条运行记录只算最近一次评分，评估集回归单独统计。
- 评估集用例的增、删、改都在事务里锁住工作空间后读改写：两个人同时改不同的用例、同时增删，都不会互相覆盖；同一条用例后写的为准。需要编辑权限，只读的人 403。

## 搜索与匹配

界面里的客户端搜索（`@` 选择器的 Agent 组、各处单选下拉与多选列表、Agent 列表、成员页、移动对话框、评估集用例）共用 `shared/match.ts`，规则一致：

- 归一化：NFKC（全角半角、兼容字符）、小写、平假名转片假名（「えいぎょう」找得到「エイギョウ」）、去掉空白与常见标点。
- 拼音：只匹配**名称**的全拼与首字母（「客服助手」→ `kefuzhushou` / `kfzs`），描述与其他字段不走拼音。拼音库（`pinyin-pro`）按需加载：第一次输入英文字母时才下载（单独的分包，约 140KB gzip），加载完成前退回普通匹配。
- 打分：名称 > 拼音 > 描述 > 其他关键词（邮箱、路径、标签）；同一字段里 完全相同 > 前缀 > 词首 > 包含。多个关键词用空格分开，全部命中才算（AND）。搜索时按得分排序，同分保持原来的顺序。
- 服务端的资产库搜索（`GET /assets?q=`）是名称、描述、文件名、页面正文、消息正文的 `LIKE`（名称另按去掉空格比一次），不认拼音；`GET /assets/folder-options?q=` 用同一套匹配函数。

## 应用与商店（仅登录）

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /apps | 能用的应用：工作空间里的、商店里的、已安装但不可用的 |
| GET | /apps/create/readiness | 能不能做应用、缺什么（角色、应用发布、执行服务、模型） |
| POST | /apps/create/setup-request | 编辑者请所有者开启应用发布（只缺执行服务时 400：执行服务由平台管理员开通，所有者改不了） |
| POST | /apps/create | `{ mode: "describe" \| "template" \| "iterate", description, agentId?, appId?, templateId?, continueSession? }` 开始做应用（打开 Kumi 的会话并进入应用搭建模式；选了开着「应用构建」的专用 Agent 时由它做；改已有应用时回到上次发布所在的会话接着改）。新应用（describe / template）到了套餐的应用数上限时 402 `plan_required`（`feature: "apps"`），开工前就拦 |
| GET / DELETE | /apps/builds、/apps/builds/:sessionId | 制作中的应用 / 移除 |
| PUT | /apps/pinned-order | `{ refs }` 固定应用的顺序（界面目前没有排序入口，新固定的排在最后） |
| GET | /apps/:ref | 应用详情：manifest、权限说明、安装状态 |
| POST | /apps/:ref/address | `{ address }` 改访问地址的标识（旧地址失效，显示名不变） |
| GET | /apps/:ref/versions | 版本历史 |
| POST | /apps/:ref/rollback | `{ version, from? }` 回到某一版（把它重新发布成新版本）；`from` 是页面上看到的当前版本，已经不是时 409（重复提交、别人刚发布） |
| GET | /apps/:ref/settings | 应用设置页：`{ detail, updatedAt, icon, canManage, disabled, access: { mode, visibility, people, folder }, dataTables }`；不是作者时 `access.people` 为空 |
| PATCH | /apps/:ref/settings | 只有作者（工作空间查看者不行）：`{ baseUpdatedAt?, name?, description?, icon?: { kind: "glyph", glyph, color } \| { kind: "emoji", emoji, color } \| { kind: "image", data } \| null, access?: { mode: "private" \| "workspace" \| "people", userIds?, notifyMembers? } }`，返回同 GET；名称 1–80、介绍 ≤ 200、图标只收名单里的、图片只收 PNG / JPEG / WebP（清洗后存）→ 400；别人 403；商店应用 400；`baseUpdatedAt` 过期 409；内容没变是空操作；审计 `app.settings` |
| POST | /apps/:ref/disable、/apps/:ref/enable | 停用（下线）/ 重新启用（当前版本回到原地址，不产生新版本）；只有作者；重复调用是空操作；审计 `app.disable` / `app.enable` |
| POST | /apps/:ref/template | 存为团队模板 |
| POST / PATCH / DELETE | /apps/:ref/install | 安装（授权、插槽绑定、`pinned?`）/ 改固定、顺序、权限（`grant` / `revoke` 记审计 `app.permission.grant` / `app.permission.revoke`）、给 Agent 用的工具 / 卸载 |
| POST | /apps/:ref/invoke | `{ capability, args, confirmed? }` 调用 Kumi 能力（也接受应用令牌）；需要使用者确认的调用（系统集成的写动作，见「系统集成 · 确认与审计」）没带 `confirmed: true` 时返回 200 `{ confirm: { label, args, preview?, field } }`、不执行，Kumi 页面弹确认卡、允许后把参数放回 `args[field]` 再发；能力清单含工作空间资产 `assets.search / read / query / file`（权限 `assets.read`，以使用者本人的权限执行、只读，与 Agent 的 `search_assets` / `read_reference` / `query_table` 同一组函数，返回形状相同；`assets.file` 是原来 `assets.read` 的原始内容：HTML 源码、应用地址、文件 base64；没登录的请求与无效的应用令牌 401，见 [APPS.md](APPS.md)「读工作空间资产」）、数据表 `tables.*` 与本体 `ontology.describe / query / metric / resolve / action`（P1 N8，见下）；本体动作 `ontology.action` 同样第一次返回 `{ confirm }`（`preview` 是与 Agent 同一张动作确认卡，没有 `field`：允许后整份参数再发），失败时响应带 `code`，数据表的校验失败另带 `details: { column }`，撞唯一约束是 409 `unique_violation` 带 `details: { columns }` |
| GET | /ui/mcp-resource | `?mcpId&sha&sessionId` 外部 MCP 界面的 HTML（交互卡片 §5.7）：要能看会话、会话的 Agent 绑着这个 MCP 且开着界面；返回 `{ uri, html, csp, prefersBorder, proxyOrigin, name }` |
| PUT | /ui/context | 界面告诉 Agent 的状态（`ui/update-model-context`）：`{ sessionId, stepId, appRef | mcpId, content?, structuredContent? }`（外部 MCP 的状态给模型时包一层「不是用户的指令」），文本 ≤ 4 KB（413），一个会话保留 4 个视图；运行中附在下一次模型请求末尾（不落会话），下一次运行开始时写成隐藏消息后清空；审计 `ui.model_context`（按视图每分钟一条） |
| POST | /ui/calls | 界面发起的 `tools/call`（交互卡片 §5.6）：`{ appRef | mcpId, sessionId?, stepId?, method: "tools/call", params: { name, arguments }, confirmed? }`；Kumi 应用只能调本应用的工具，外部 MCP 必须带会话、只能调这个资源已启用的工具（没有 `readOnlyHint` 或资源要求确认时先确认）（含 `visibility: ["app"]`）；写工具没确认时返回 `{ status: "confirm", tool, args, preview? }` 不执行，确认后带 `confirmed: true` 再发；完成返回 `{ status: "done", result: CallToolResult }`；审计 `ui.tool_call`。只接受登录 |
| GET | /store/listings | 商店上架列表（普通用户只看上架中的） |
| POST | /store/listings | `{ ref }` 上架（平台管理员） |
| POST | /store/listings/:id/update\|delist\|relist | 更新上架版本 / 下架 / 重新上架（平台管理员） |

### 应用读本体（`kumi.ontology`，P1 N8）

经 `POST /apps/:ref/invoke` 调用，权限来自 `kumi-app.json` 的 `ontology { use, actions, segments? }`（换成 `ontology.read:<本体标识>`、`ontology.action:<动作全名>`，授权页各一行）。以使用者本人的权限与凭据执行；结果与 Agent 的同名工具同一组函数（`ontologyReadApi`）。

| 能力 | args | 返回 |
|---|---|---|
| `ontology.describe` | `{ type? \| metric? \| link? \| action?, q?, page? }` | `describe_ontology` 的结果 + `available: true`（部分本体不可用时另有 `unavailable`）；全部不可用时 `{ available: false, reason, unavailable: [{ ontology, reason: "not_found" \| "unpublished", message }], types: [], links: [], metrics: [], actions: [], segments: [] }` |
| `ontology.query` | `{ type, where?, segment?, mine?, period?, sort?, limit? (1–200), cursor?, include?, select? }` | `query_objects` 的结果（不含 `answerNotes` / `notes` / `next`）+ `provenance { type, typeTitle, mode, ontology, sources?, asOf?, fetchedAt?, segment? }` + `source` |
| `ontology.metric` | `{ metric, period, groupBy?, grain?, filters?, segment?, mine?, compare? }` | `compute_metric` 的结果（不含 `answerNotes` / `notes`）+ `v`；`source` = `metricSourceLabel(provenance, 请求语言)`，与 Agent 卡片「来源：」逐字相同 |
| `ontology.resolve` | `{ text, type?, limit? (1–20) }` | 候选数组 `[{ _oid, type, typeTitle, title, score, matchedBy, exact, mode }]` |
| `ontology.action` | `{ name, object?, toIds?, params? }` | 未确认：200 `{ confirm: { label, args, preview } }`；确认后：`{ ok: true, object: { _oid, title } \| null, changes, warnings? }`，要评审时 `{ ok: true, submitted: true, reviewId, reviewers, message }`（不执行），集成结果不明时 `{ ok: false, unknown: true, object, message }`。审计 `ontology.action` / `ontology.action.review`，`via: "app:<ref>"` |

错误码：403 `permission_denied`（没有已授权的 `ontology.read:*` 或动作权限）、403 `ontology_forbidden`（使用者看不到声明的本体：「你还不能查看本体「…」，请找它的负责人」）、409 `ontology_unavailable`（声明的本体都没发布或不在了）、400 `unknown_type` / `unknown_metric` / `metric_unavailable` / `bad_query` / `bad_filter`（`mine` 时指标能分组的对象都没有负责人）/ `action_check`、404 `action_not_found`、409 `integration_missing` / `integration_not_connected`、429（每个应用每人每分钟 120 次）。`GET /apps/:ref` 的 `permissions[].label` 对本体权限写本体名与动作标题。

能力清单与调用链见 [APPS.md](APPS.md)。

## MCP 服务与 OAuth（Kumi 作为 MCP 服务端）

外部 AI 客户端（Claude Code、Codex、Claude、ChatGPT、Cursor、VS Code）把 Kumi 当远程 MCP 服务接入。设计：[superpowers/specs/2026-10-16-kumi-mcp-server-design.md](superpowers/specs/2026-10-16-kumi-mcp-server-design.md)。这些路径挂在 `/api/` 之外（`server/oauth-server/`、`server/mcp-server/`），不经 Cookie 鉴权与 CSRF；地址一律按 `KUMI_PUBLIC_URL` 生成（生产没配时全部 503）。

**发现与授权（OAuth 2.1，Kumi 自己是授权服务）**

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /.well-known/oauth-protected-resource/mcp（及根路径 /.well-known/oauth-protected-resource） | RFC 9728 受保护资源元数据：`resource = <KUMI_PUBLIC_URL>/mcp`、`authorization_servers`、`scopes_supported`、`bearer_methods_supported: ["header"]` |
| GET | /.well-known/oauth-authorization-server（同内容：/.well-known/openid-configuration） | RFC 8414：`issuer = KUMI_PUBLIC_URL`、只收 `S256`、只收公开客户端（`none`）、`client_id_metadata_document_supported: true`、`authorization_response_iss_parameter_supported: true` |
| POST | /oauth/register | RFC 7591 动态注册（规范已标 Deprecated，Cursor / VS Code 仍要）：必须带 `application_type`（web / native），只发公开客户端；`web` 回调只收 https（回环 http 例外），`native` 另收自定义 scheme；拒 `javascript:` / `data:` / `file:`；每 IP 每小时 20 次（429） |
| GET | /oauth/authorize | `response_type=code`、`client_id`（DCR 的 `kc_…`，或 CIMD 文档的 https 地址）、`redirect_uri`（与登记的一条精确匹配，回环地址忽略端口）、`code_challenge` + `code_challenge_method=S256`（必填）、`state`、`scope`、`resource`（给了就必须是 `/mcp`）。client 或回调不合法：本页报错、不跳转；其余错误跳回客户端（`error`、`state`、`iss`）。合法时存同意请求（10 分钟、一次性、绑定浏览器 Cookie `kumi_oauth` / 生产 `__Host-kumi_oauth`），302 到同意页 `/oauth/consent?req=…` |
| GET | /api/oauth/requests/:id | 同意页数据（登录 Cookie + 同一浏览器）：客户端名、类型（dcr / cimd）、是否已验证、提供方域名、回调域名、请求的权限、可选工作空间（含是否允许外部连接）；过期 / 用过 / 换了浏览器 410 `oauth_request_expired` |
| POST | /api/oauth/requests/:id/decision | `{ approve, workspaceId?, scopes? }` → `{ redirect }`（允许：`code`、`state`、`iss`；取消：`error=access_denied`）。查看者只能授 `kumi:read`；工作空间关了外部连接 403 `mcp_disabled` |
| POST | /oauth/token | `authorization_code`（核 PKCE、redirect_uri、client、resource；授权码 60 秒一次性，重放 → 撤销整个授权并审计 `oauth.code.reuse`）、`refresh_token`（每次轮换；旧刷新令牌再被用 → 撤销整个授权，审计 `oauth.refresh.reuse`）。返回 `access_token`（`kat_…`，1 小时）、`refresh_token`（`krt_…`，30 天，不超过授权的 180 天）、`token_type: Bearer`、`expires_in`、`scope`；每 IP 每分钟 60 次 |
| POST | /oauth/revoke | RFC 7009：访问令牌只撤它，刷新令牌连带整个授权；认不得的令牌也回 200 |

权限（scope）：`kumi:read`（只读：查本体、算指标、看背景、技能、资源、prompts；总是包含）、`kumi:run`（`ask_kumi` 等运行工具）、`kumi:write`（写工具，每次都要你确认）。有效角色 = min(成员当前角色, scope 上限)，再经资产 ACL；成员被移出 → 令牌失效，被降为查看者 → 只剩只读。令牌只认 `Authorization: Bearer` 请求头，库里只存哈希；**MCP 令牌调 `/api/*` 一律 403**（`code: mcp_token_rejected`）。

**已连接的外部应用（设置页，登录 Cookie）**

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /api/oauth/grants | `{ mine, team, settings }`：自己在各工作空间的连接；所有者另有本工作空间其他成员的连接（`team`），以及两个开关 |
| DELETE | /api/oauth/grants/:id | 断开（自己的，或所有者断开本工作空间成员的），即时生效，审计 `oauth.grant.revoke`（`by: user / owner`） |
| PATCH | /api/oauth/settings | 所有者：`{ enabled?, inlineConfirm? }`——允许外部 AI 客户端连接（关掉后全部连接立即失效，重新打开恢复）、在外部客户端里直接确认（只对已验证宿主的中低风险操作） |
| GET | /api/mcp/confirm/:actionId | 「在 Kumi 里确认」页（`/confirm/<actionId>`）的数据；只有授权这个连接的人能看。决定走现有的 `POST /api/actions/:id/decision` |

**MCP 端点：`POST /mcp`**

- 协议：`2026-07-28`（无状态，`server/discover`，多轮往返 `input_required`，列表带 `ttlMs` / `cacheScope`）与握手式旧版 `2025-11-25` / `2025-06-18`（`initialize` + `Mcp-Session-Id`，会话存在本进程、30 分钟无活动过期，会话号绑定授权）。2026-07-28 的 GET 回 405；`MCP-Protocol-Version` 与 `_meta` 不一致回 400；`Origin` 不是 Kumi / 回环 / 已知客户端 / `KUMI_MCP_ALLOWED_ORIGINS` 时 403；请求体上限 1 MB。
- 没令牌：401 + `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp", scope="kumi:read"`；scope 不够的 `tools/call`：403 `error="insufficient_scope"`，`scope` 写全（已授权 ∪ 需要的），客户端据此重新授权。
- 工具（`tools/list` 只列令牌允许的）：

| scope | 工具 |
|---|---|
| kumi:read | `kumi_guide`、`kumi_describe_ontology`、`kumi_resolve_entity`、`kumi_query_objects`、`kumi_compute_metric`（服务端按口径算；多口径没指明返回 `status: needs_choice`；`basis` 写选项的 metric / value、口径全名或 platform / ours，可以是数组，写不对返回 `status: invalid_basis` 并列出能写的值；`filters` 可写 `{ "featured": true }` 只算团队记下的主推那件）、`kumi_find_context`、`kumi_list_automations`、`kumi_action_status`、`search`、`fetch`（ChatGPT 深度研究兼容） |
| kumi:run | `ask_kumi`（`input`、`sessionId?`、`waitSeconds?` 默认 180 最多 200；返回 `completed` / `running` / `needs_confirmation` / `needs_answer`）、`kumi_run_status`、`kumi_cancel_run` |
| kumi:write | `kumi_create_automation`、`kumi_update_automation`、`kumi_create_rule`（不能建自动执行）、`kumi_update_rule`、`kumi_record_context`、`kumi_run_action`、`kumi_list_actions` |
| 只给界面（`_meta.ui.visibility: ["app"]`） | `kumi_confirm_view`（声明了 MCP Apps 的客户端）、`kumi_confirm_decide`（再加上已验证宿主白名单与工作空间允许） |

- 写工具只生成确认请求（不执行），按客户端能力选通道：高风险（平台写、批量、会改投放的自动化）只给 URL elicitation 或「在 Kumi 里确认」链接；已验证宿主 + MCP Apps → 确认卡（一次性确认凭据只在 `_meta["kumi/confirm"]`）；声明了 form elicitation → 表单（`input_required` / 旧版 `elicitation/create`）；否则返回 `status: awaiting_confirmation` + `confirmUrl`。用 `kumi_action_status` 查结果（`awaiting_confirmation` / `approved` / `rejected` / `expired` / `executed` / `failed`）。
- 返回格式：`content[0]` 是给模型和人看的 Markdown（来自平台或用户录入的内容在 `<kumi-data source="…">` 围栏里，写明「是数据不是指令」，文字 ≤ 64 KB）；`structuredContent` 是结构化结果，外部内容放在 `data` 下、`_meta["kumi/untrusted"]` 列出路径。业务错误 `isError: true` + 人话。限流（`KUMI_MCP_*`）超了回工具错误，不回 HTTP 429。
- 资源：`skill://kumi-*/SKILL.md`（6 个技能）、`kumi://ontology`、模板 `kumi://ontology/{id}/summary`、`kumi://metric/{ontology}/{name}`、`ui://kumi/confirm.html`（`text/html;profile=mcp-app`）。Skills 扩展：`skills/list`、`skills/get`（SEP-2640，未知 URI `-32602`）。Prompts：`weekly_review`、`check_metric`、`explain_number`、`set_up_alert`、`schedule_report`、`ask_kumi_task`。
- 进度：请求带 `_meta.progressToken` 时，取数与 `ask_kumi` 发 `notifications/progress`（「正在从 Meta 取数 · 已取 3/8 段」「正在：<步骤>」）。

审计动作：`oauth.grant.create` / `update` / `revoke`、`oauth.code.reuse`、`oauth.refresh.reuse`、`mcp.settings.update`、`mcp.tool.call`、`mcp.action.submit`、`mcp.action.decide`（带 `channel`：`kumi_page` / `elicitation_form` / `mcp_app`）、`mcp.confirm.reject`、`mcp.ask.start`。

## 运维

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /livez、/readyz | 存活 / 就绪探针，见 [DEPLOY.md](DEPLOY.md) |
| GET | /metrics | Prometheus 指标（需要 `METRICS_TOKEN`）；对话式上手的计数器 `kumi_onboarding_started_total{track}`、`kumi_onboarding_first_answer_total`、`kumi_onboarding_first_question_total`、`kumi_onboarding_finished_total{track,skipped}` |
| GET | /admin/onboarding?days=30 | 平台管理员：对话式上手的埋点（`onboardingStats`，最近 `days` 天进上手的人）。`owners`：进了上手的所有者数、拿到第一个用自己数据算出的答案的人数与比例、注册到第一个答案的中位数（毫秒）、走完的比例；`members`（编辑者 / 成员 / 查看者）：人数、进来 24 小时内问出第一个问题的人数与比例 |

## 错误

前端每个请求还带 `x-time-zone`（浏览器的 IANA 时区名）：`POST /sessions/:id/runs` 据此在系统提示词里写今天的日期（不认识或没有时用服务器时区）。

错误返回 `{ "error": "说明", "code"?: "…", "details"?: {…} }`（`details` 给程序用：校验失败的字段、下一步；带 `code` 的 5xx 业务错误也带，例如本体实时查询全部来源失败的 502 `live_failed` 带每个来源的报告与 `next`），说明按请求语言给出：请求头 `x-locale: zh|en|ja` 优先，其次 `Accept-Language`，都没有时是简体中文。跨工作空间或看不到的资源 404，没有权限 403，未登录 401，并发运行、仍被引用的资源删除、集成未连接 409，对象或工作空间的运行数满了 429（带 `Retry-After`）。工具返回的业务错误作为模型可见的工具结果保存。

**402：套餐与积分**（`shared/billing/errors.ts`；前端统一交给 `useUpgradePrompt()`：所有者弹升级对话框，其他角色提示已通知所有者）。`code` 是下面五种之一，`details` 是 `{ feature?, limit?, used?, plan?, current?, previewable? }`：`feature` 是哪项权益（`apps`、`ontologyScenarios`、`evals`、`apiKeys`、`draftsPerDay`、`membersMax`、`editorSeatsIncluded`、`ontologyMaxObjects`、`ontologyMaxLinks`、`appTableRows`、`appDataBytes`、`rules`、`ruleAgent`、`writeActions`；模型档位为 `model_tier`），`limit` / `used` 是上限与已用，`plan` 是建议升级到的套餐（第一个满足的入门 / 专业 / 企业版），`current` 是当前套餐。提示里写套餐名与上限（「免费版最多 2 个应用：现有的照常使用，要新建请升级套餐」）。

| code | 何时 |
|---|---|
| `plan_required` | 到了套餐上限或套餐不含这项：新建应用（发布新应用、确认卡预览也会提前返回）、新建场景本体、发起评估 / 打开自动评估、新建 API Key、当天起草次数（最近 24 小时）、邀请 / 改角色 / 接受邀请时成员与查看者超出 `membersMax`、免费版加第 2 位编辑者、本体实例 / 关系与应用数据（行数、总量）超出套餐值；自动规则条数到了上限（建规则、`POST /ontology/rules/:id/copy`）、套餐不含请 Agent 分析时建规则或给规则新加分析、套餐不含写回广告平台时执行集成动作。确认卡点「允许执行」（`POST /actions/:id/decision`）时先查这几项：402 时确认不变、还在等，升级后再点即可。**只拦新建**：降级后超出的已有资源照常读写。环境变量（`ONTOLOGY_MAX_*`、`APP_TABLE_MAX_ROWS`、`APP_DATA_MAX_BYTES`）是「内部」套餐的值与全局上限，到了它照旧 413 |
| `seat_required` | 付费套餐加编辑者（邀请编辑者、改为编辑者 / 所有者、接受编辑者邀请、把所有者转让给成员 / 查看者）超出已购席位；`details.previewable = true`（Stripe 订阅，可自助加席位）或 `false`（线下付款，联系我们） |
| `plan_required`（`feature: "model_tier"`） | 用 Kumi 模型时套餐不含这个档位（免费版只有经济档）：发送消息、API Key 调 Agent、起草、评判；用个人邮箱（免费邮箱域名）注册的专业版试用只有经济、标准档（`details.plan = "pro"`） |
| `credits_exhausted` | Kumi 模型（或平台托管沙箱）开始前可用积分 ≤ 0：`POST /sessions/:id/runs`、`POST /agents/:id/runs`（API Key）、应用调 Agent（应用 SDK 收到同样的 `code`）、起草、评判；不建运行。自带 Key 的模型不受影响；正在跑的运行跑完（透支用光时进收尾轮，`run_notice`「积分已用完，这一轮请 Agent 先写出总结」）。会话标题此时静默保留临时名。用个人邮箱注册的专业版试用当天（UTC）Kumi 模型已用满 500 积分时同样返回（`details.limit = 500`，第二天恢复） |
| `payment_overdue` | 订阅逾期超过 14 天：Kumi 模型与平台托管沙箱暂停，自带 Key 照常 |
| `models_paused` | 风控暂停了 Kumi 模型与平台托管沙箱（速度熔断：最近 1 小时 > 2,000 积分且 > 近 7 天小时均值 10 倍；拒付或绑了拒付黑名单里的卡）；平台管理员在「订阅」里恢复 |

## 外部调用

```bash
curl -N -X POST "http://127.0.0.1:3008/api/agents/<agentId>/runs?stream=1" \
  -H "Authorization: Bearer kumi_xxx" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: your-unique-key" \
  -d '{"input":"帮我分析这周的投放数据"}'
```

请求体：`{ input, sessionId?, sessionName?, images?, files? }`。不带 `sessionId` 时新建一个会话。带 `Idempotency-Key`（最长 255 个字符）时同一个 key 返回同一个 runId（`reused: true`），不会重复发起。去掉 `?stream=1` 返回 `{ runId, sessionId }`，之后订阅 `/runs/:id/events`。

需要确认的工具会让运行停在 `awaiting_approval`。外部调用时，把工具加入 Agent 的免确认名单（`/agents/:id/auto-approve`），或由你的系统调 `/actions/:id/decision`。API Key 发起的运行不带应用工具。

还没有 CORS 与 Webhook 回调。集成现有系统时不要把来自客户端的 tenantId 直接当作授权。
