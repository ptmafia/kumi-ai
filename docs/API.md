# API 概览

前缀 `/api`，JSON 请求与响应。路由是手写分发：入口 `server/api.ts`，按前缀交给各模块——资产库 `server/assets/api.ts`、评估 `server/evals/routes.ts`、应用与商店 `server/engine/apps/routes.ts`、本体 `server/ontology/routes.ts`（及同目录的 `*-routes.ts`）、计费 `server/billing/routes.ts`、个性化 `server/memory/routes.ts`、自动化 `server/automations/routes.ts`、界面配置 `server/ui-config/routes.ts`、对话式上手 `server/onboarding/routes.ts`。MCP 服务端与 OAuth 授权服务挂在 `/api` 之外（见「MCP 服务与 OAuth」）。精确字段以各处的 Zod schema 与 `shared/` 下的类型为准。

认证有三种：

- **登录 cookie**（管理界面）：工作空间请求带 `x-workspace-id`。这个头只是工作空间选择，服务端同时验证登录用户的成员关系。非 GET 请求校验 Origin（CSRF）。
- **API Key**（外部系统）：`Authorization: Bearer kumi_...`。Key 自带工作空间、角色与 Agent 作用域，不需要 `x-workspace-id`。限定了 Agent 的 Key 只能访问这些 Agent 的会话、运行、审批、评估，只能修改这些 Agent 本身，不能建其他资源；任何 Key 都不能建工作空间。Bearer 请求跳过 Origin 校验，但每个 Key 每分钟限 60 次。下面标「仅登录」的接口不接受 API Key。
- **应用令牌**（`Bearer app_…`，应用工具回调 Kumi 用）：只能调 `POST /apps/:ref/invoke`，其他接口一律 401。

请求头：`x-locale: zh|en|ja` 决定说明文字的语言（其次 `Accept-Language`，都没有时简体中文）；`x-time-zone`（浏览器的 IANA 时区名）用于新建工作空间时记下时区、在系统提示词里写今天的日期。

响应压缩：≥ 1KB 的 JSON 与静态资源按 `Accept-Encoding` 用 br（优先）或 gzip 压缩，带 `Vary: Accept-Encoding`；SSE 事件流不压缩（`server/compress.ts`）。

## 角色

工作空间角色从高到低：所有者（owner）、编辑者（editor）、成员（member）、查看者（viewer）。

| 角色 | 能做的事 |
|---|---|
| 所有者 | 全部，包括模型连接、工具、MCP、成员、API Key、审计、分享设置、默认模型、评判模型、「Kumi 助手」设置 |
| 编辑者 | 建和改 Agent、技能、记忆、系统集成、评估集，发起评估，发布 / 改回草稿，进入 Kumi 的搭建模式 |
| 成员 | 使用已发布的 Agent 与应用：开会话、运行、处理自己会话里的确认、整理自己的产出；不能改配置 |
| 查看者 | 只能查看自己看得到的内容，不能运行 Agent |

服务端的判定：`requireOwner`（所有者）、`requireEdit`（编辑者以上）、`requireRun`（成员以上）、`requireInteractive`（仅登录，不接受 API Key）；单个资产再按 view / edit / manage 判定（`server/assets/acl.ts`）。草稿 Agent 只有对它有编辑或管理权限的人能开会话（在编辑页试用）；已发布的 Agent 能看到就能用。平台管理员（`PLATFORM_ADMIN_USER_IDS` / 已验证的 `PLATFORM_ADMIN_EMAILS`）另有 `/admin/*` 接口。

## 账号与工作空间

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /auth/status | `{ setupRequired, user, allowSignup, setupTokenRequired }`；`user.emailVerified` 是邮箱是否已验证 |
| POST | /auth/setup | 首次创建所有者：name、email、password；生产环境或设了 `SETUP_TOKEN` 时还要 `setupToken` |
| POST | /auth/login | email、password |
| POST | /auth/signup | 仅 `ALLOW_SIGNUP=true` 时开放 |
| POST | /auth/logout | 退出 |
| PATCH | /auth/locale | `{ locale: "zh" \| "en" \| "ja" }` 保存界面语言 |
| PATCH | /auth/profile | 改显示名 |
| POST | /auth/password | 改密码；其他设备上的登录失效，当前这个保留 |
| POST | /auth/email | `{ email, password }`（当前密码）改邮箱：改后变回未验证、给新邮箱发验证邮件，返回 `{ email, emailed }`（`emailed=false`：没配发信，链接写在服务端日志里）。当前密码不对 400，邮箱已被占用 409 |
| POST | /auth/verify-email | 验证邮件链接（`#/verify-email/<token>`）打开后由前端提交 `{ token }`，**不需要登录**（令牌即凭据，按 IP 限流）。成功返回 `{ email }`，审计 `user.email.verified`；令牌无效 404，用过 / 过期（24 小时）/ 邮箱已改过 410 |
| POST | /auth/verify-email/resend | 重新发送验证邮件：返回 `{ email, emailed }`；已验证 409；1 分钟内发过、24 小时内已发 5 次 429 |
| GET | /bootstrap | 进入工作空间时的一次读取，见下 |
| POST | /workspaces | `{ name, plan?: "internal" }` 创建工作空间（仅登录）。同时建订阅与积分余额：套餐按 `KUMI_BILLING_DEFAULT_PLAN`（非生产默认「内部」）；`plan: "internal"` 只对平台管理员生效。记下请求头 `x-time-zone` 作为工作空间时区 |
| DELETE | /workspaces/:id | 删除工作空间，见下 |
| GET | /billing/status | 账号菜单那一行（所有角色）：`{ plan, status, trialEndsAt, available }`——`plan` 为 `free / starter / pro / enterprise / agency_client / internal`，`available` 是可用积分（向上取整，可为负 = 透支中；「内部」套餐不限额度为 `null`） |

**`GET /bootstrap`** 返回：

- `user`、`workspaces`、`workspace`、`settings`（工作空间设置）、`isPlatformAdmin`；`platformAdmin`（可选）：`{ via: "userId" | "email" | null, pendingEmail }`——平台管理员身份来源，或邮箱在名单里但还没验证（`via: null, pendingEmail: true`），与平台管理员无关的人没有这个字段。
- `resources`：配置类资产的**摘要**（见「配置类资产」）。
- `recentSessions`：侧栏对话列表（`kind` 是 `conversation` 或 `automation`，未归档、最近 30 个）；`activeSessions`：正在运行的会话（带 `activeRunStatus`，在等人的带 `pendingCount`）。全部会话、⌘K 走 `GET /sessions`。
- `agentRuns7d`（近 7 天各 Agent 的顶层运行数，只数自己看得到的会话）、`agentLastUsed`；`popularAgentIds`：`@` 选择器「交给 Agent 回答」组的团队常用（最近 30 天按 `runs.agentId` 统计、被最多人用来回答的已发布 Agent，≤ 5，只数 `kind = conversation`，不含 Kumi）。
- `assistant`：主助手 `{ agentId, canEdit, version, approval, autoApprove, memberAutoApprove, demoModel, inheritFrom? }`。`canEdit` = 所有者（能改「工作空间设置 → Kumi 助手」）；`approval` = Kumi 会话的默认确认方式；`autoApprove` = 自己的「以后自动执行」名单，`memberAutoApprove` = 是否允许成员设置自动执行；`demoModel` = Kumi 现在会落到演示模型（与运行时同一个选择顺序 `kumiModelChoice`：「Kumi 助手」里选的 → 工作空间默认 → 演示模型；所选模型不可用也算），界面据此提示「Kumi 还没有可用的模型」；`inheritFrom`（只在 `demoModel` 且是所有者时可能有）= 自己管着的另一个空间名，那里有能一键沿用的模型。团队说明在 `settings.assistant.teamNote`，所有角色可读。没有 Kumi 行时先补建。
- `apps: { pinned }`；`ui`：界面配置（见「界面配置」，API Key 没有）。
- `unreadNotifications`、`unreadSessions`（见「已读与未读」）、`automations`（自动化总数）。
- `ruleMail`（可选）：账户菜单「自动规则的提醒同时发邮件（每天一封）」的开关值；只在部署配了邮件服务（`KUMI_MAIL_PROVIDER` 不是 none）、且工作空间里至少有一条通知别人的自动规则时才有。邮件底部的关闭链接是 `#/?account=mail`。
- `settings.sandboxReady`：平台是否开通了执行服务（`CF_SANDBOX_URL` / `CF_SANDBOX_TOKEN` 配齐，与 `platformSandbox()` 同一判断，所有工作空间相同，见 [SANDBOX.md](SANDBOX.md)）；与 `settings.publish.available / enabled` 一起是前端算内置技能条件的依据（`shared/builtin-skills.ts` `builtinEnvOf`）。`settings.platformHosts`：预览窗口可以嵌入的平台主机，不含凭据。`settings.helpUrl`：帮助站地址（`KUMI_HELP_URL`，没配时 `null`），界面里「怎么修 / 怎么解除」等按原因跳到帮助站的稳定锚点（`src/lib/help.ts`），没配时退回产品内的说明。

**`DELETE /workspaces/:id`**（仅登录，只有这个工作空间的所有者；按路径里的 id 判定，不看 `x-workspace-id`）：

- 请求体 `{ confirmName }` 必须与工作空间名**完全一致**，否则 400 `workspace_name_mismatch`；不是成员或不是所有者 403，API Key 403。
- 有运行在跑（运行中、等确认、排队）时 409 `workspace_busy`，`details.sessions = [{ id, name }]` 是要先停止的会话——服务端不替你取消；后台任务（自动化、自动规则检查、评估）正在执行时同样 409。线上付款的订阅还在续费时 409 `workspace_subscription_active`（先在「套餐与账单」取消）。已发布的应用先下线，失败 409 `workspace_app_unpublish_failed`。
- 通过后在一个事务里删掉这个工作空间在所有表里的数据（清单与理由在 `server/workspace-delete.ts`，只保留 `trial_claims` 试用防重领记录）。凭据先清空再删（sqlite 打开 secure_delete 并截断 WAL）；数据目录下这个工作空间的文件正文、上传、技能文件一并删除。平台级审计（`workspaceId = "_platform"`）记一条 `workspace.delete`。
- 删完后自己或其他成员一个工作空间都没有了的，按注册时的逻辑给他建一个「<名字>的工作空间」。返回 `{ deleted: { id, name }, next: { id, name } }`，`next` 是调用者接下来该切到的工作空间。

## 个性化

个人记忆「关于你」与开关（`server/memory/routes.ts`）。只给登录的本人（API Key 403），别人（包括所有者）的看不到。

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /me/memory | `{ settings: { workspaceEnabled, memory, chatHistory }, items }`。`items` 是自己在这个工作空间的条目（新确认的在前）：`{ id, content, category: role \| project \| preference \| routine \| other, origin: auto \| agent \| user, confidence, createdAt, confirmedAt, structure, source }`。`structure` 是写入时模型声明的结构 `{ kind: preference \| definition \| format_rule \| fact, term?, aliases?, rule?, role? }`，用户自己写的、还没补声明的为 `null`；`role` 是对话式上手里点选的「负责什么」（`ads` / `ecommerce` / `content` / `lead`，类别 `role`），只用来挑推荐问题与「今天」的默认板块。`source`：`{ sessionId, title }`、`{ deleted: true }` 或 `null` |
| POST | /me/memory | `{ content, sessionId? }` 自己存一条（对话里纠正口径后「存成我的记忆」）：`origin = user`、`category = preference`；`sessionId` 是自己的会话时记成来源。空内容 400；记忆开关关着 409；内容不适合记（密钥、个人信息、一次性数字……）400（`code` 是原因）。返回 201 `{ id, action: created \| updated }`（和已有的相似条目合并时是 `updated`） |
| PATCH | /me/memory/settings | `{ memory?, chatHistory? }` 自己的「参考已保存的记忆」「参考聊天记录」开关；审计 `memory.settings` |
| PATCH | /me/memory/:id | `{ content?, category? }` 改自己的一条（内容过格式规则：像密钥的串、邮箱、电话、证件号、卡号 400）；改完 `origin = user`，内容变了 `structure` 清空（后台整理再补） |
| DELETE | /me/memory/:id | 删自己的一条；不是自己的 404 |
| DELETE | /me/memory?confirm=1 | 清空全部：删条目、清空对话摘要正文（整理进度保留）；不带 `confirm=1` 400。返回 `{ memories, summaries }`；审计 `memory.clear`（只记条数） |
| GET | /me/memory/export | 导出自己的条目与对话摘要（JSON 附件 `kumi-memory.json`） |
| GET | /me/memory/notice?sessionId= | 这段对话有没有「已更新记忆」的提示：`{ notice: { count, at } \| null }`（只给对话的主人） |
| POST | /me/memory/notice/dismiss | `{ sessionId }` 看过了，清掉提示 |
| PATCH | /settings/personal-memory | `{ enabled }`（所有者）工作空间整体打开 / 关闭个人记忆（默认开，存在 `settings.personalMemory`）；关掉后不整理、不注入，已有条目保留。审计 `settings.personalMemory` |
| PATCH | /me/membership | `{ ruleMail: boolean }` 自己在当前工作空间收不收自动规则的每日汇总邮件（`memberships.ruleMail`）；返回 `{ ruleMail }` |

## 建议补上（缺什么自己提）

Kumi 补得上的缺口（`server/suggestions/`，设计 `docs/superpowers/specs/2026-10-26-g-design.md`）：记从哪来见上面 `report_ontology_gap`；另外回答下面「X 的数据还没接入」那一刻、本体动作因为缺写动作被拦下那一刻服务端也记一笔。过门槛（最近 7 天第 2 次 / 2 个人 / 明说想要，同时最多 3 条）的进所有者的「等你处理」（来源 `suggestion`：`GET /decisions`、`POST /decisions/decide` 的 `actionId` 是 `fill`（补上）/ `as_report`（看板改成每周一发给你）/ `not_now`（30 天不再提）/ `mute`（不再提），都能 `POST /decisions/receipts/:id/revert` 撤回）。会话详情 `runs[].suggestions` 是那一轮的进展（`SuggestionLineView`：`state` 是 `proposed` / `building` / `done` / `failed`，`owners`、`week`、`by`、`at`，所有者另有 `fillSessionId`、`canFill`）。

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /suggestions/muted | 「设置 → 个性化 → 不再提的建议」（所有者，别的角色 403）：`{ items: [{ id, kind, title, at }] }`，`title` 是 `DecisionText`（`{ m, p }`，前端按语言写） |
| POST | /suggestions/:id/unmute | 恢复一条「不再提」（所有者）：回到 `open`、从头算；不是「不再提」的 404 |

「学一下」（流 l）读到材料依赖还没有的东西时调 `proposeSuggestion(ctx, { kind, term, need?, via: { kind: "learn", title, sessionId? } })`（服务端函数，不是接口），算明说想要。

## 首页

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /home/suggestions | 首页「试试」：`{ suggestions, scope, hasPublishedOntology }`，用现有数据就地拼、不调模型（`server/home-suggestions.ts`）。有调用者看得到的已发布本体时，`suggestions` 依次是本体的基准问题（`{ kind: "ontology", text, ontologyId, ontologyName }`，各本体轮流取，最多读前 6 个本体）→ 自己最近 7 天的会话（`{ kind: "session", sessionId, name }`）→ 自己建的、生效中的自动规则（`{ kind: "rule", ruleId, title, ontologyId }`）→ 不够 4 条再用基准问题补（个人记忆里有 `role` 时先放这个角色常问的问题）；没有已发布本体时是 `{ kind: "starter", starter }`（`ontology` / `upload` / `connect` / `about`）。最多 4 条。`scope` = `{ ontologies: [{ id, name }], integrations, skills, tools }`：Kumi 这次按哪些本体回答、能用多少能力，与运行时同一份 `resolveKumiConfig`（按调用者权限）。文案由前端按语言给 |
| GET | /home/today | 首页「今天」（`server/today/service.ts`，类型 `shared/today.ts` `TodayResponse`，仅登录）：`{ status, items, computedAt, partial, gaps, hasData }`。**只读后台检测好的结果，不现算**。第一次打开时建行并把检测排到现在，返回 `status: "pending"`（界面每 4 秒再取，最多 1 分钟）；之后 `status: "ready"`，`items` 是按偏好挑出的最多 3 条 `TodayItem`（`{ key, kind, score, tone, data }`，`kind` 是 `connection` / `stock` / `rule` / `pending` / `goal` / `anomaly`，句子与按钮由前端 `todayView` 按界面语言写），按 `score` 从高到低、同一类最多 2 条，读时按调用者现在的权限再滤一遍。`partial: true` = 有的检测这次没取到数据，`gaps` 是 `TodayGap[]`（`{ check, platform, reason: timeout \| rate_limited \| auth \| error, whole }`）；`hasData: false` 时界面不显示这一块。查看者返回空的 `ready`，不建行、不检测 |
| POST | /home/today/seen | `{ keys: string[] }`（≤ 20）：这几条显示出来了。每类每天第一次显示时结算降频（上一次出现后没点过 → 连续忽略 + 1）。返回 `{ ok: true }` |
| POST | /home/today/feedback | `{ action, kind, key? }`：`open`（点了按钮，连续忽略清零）、`dismiss`（今天先不看，带 `key`，算一次忽略）、`mute`（不再提醒这类）、`unmute`、`reset`（恢复每天）。返回 `TodayPrefsView` |
| GET | /home/today/prefs | 「个性化 → 首页「今天」」：`{ kinds: [{ kind, muted, cadence }] }`，`cadence` 是现在多少天最多出现一次（1 / 3 / 7：连续忽略 3 次起 3 天、6 次起 7 天） |

对话里复用「今天」（`server/engine/today-answer.ts`）：Kumi 的只读工具 `today_brief { key? }` 读同一份结果（`server/today/brief.ts`，没算过或一天多没算时才现算一次）。首页按钮发的句子（`todayView` 的 `prompt`）逐字对上这个人「今天」里某条时，头一两轮由系统代答：`today_brief` → 名单表卡片（「看看」）/ 对名单里的对象调一次批量暂停（「准备暂停」）；问「今天有什么要注意的」（`todayIntent`）时先代答 `today_brief`。`KUMI_TODAY_ANSWER=off` 关掉代答。

## 对话式上手

`server/onboarding/service.ts`，类型 `shared/onboarding.ts`；仅登录（API Key 403）。条线按身份：所有者 `owner`、编辑者 / 成员 `member`、查看者 `viewer`。

| 方法 | 路径 | 用途 |
|---|---|---|
| POST | /onboarding/start | 首页打开时调用。这个人第一次进这个工作空间、还没有自己发起过会话（`sessions.createdBy` = 本人、`kind = conversation`）→ 在 Kumi 名下建会话「开始使用 Kumi」（按请求的界面语言），写入第一步，返回 `{ sessionId, created: true }`（界面换过去）；已经有这一行的返回 `{ sessionId \| null, created: false }`。并发的两次只有一次建会话 |
| GET | /onboarding | `{ sessionId, state }`：`OnboardingState` = `{ track, current（null = 走完）, done, skipped, role, via, await（在等的那次运行或正在接的平台）, rev（每次推进 +1） }`；没有时都是 `null` |
| POST | /onboarding/act | 点选，只认当前这一步（不是当前步骤原样返回状态，重复点、两个标签页同时点都不跳步）。`{ step, choice, … }`：`role` + `pick`（`role`：`ads` / `ecommerce` / `content` / `lead`，成员那条线没有 `lead`；存成个人记忆）；任一步 + `skip`；`connect` + `platform`（`meta` / `shopify` / `ptengine`，只给所有者：有内置只读模板的建好集成、返回 `connect: { integrationId, name }` 让界面打开填凭据的抽屉，没有的返回 `send` 让 Kumi 在对话里接）/ `check`（接好了就往下走）/ `upload`（返回 `prefill`）/ `sample`（示例数据）/ `resume`；`answer` + `pick`（`{ key, value, label? }`，多个广告账户时选一个）/ `retry`；`today` + `accept`（`{ time: "HH:mm" }`，返回 `send`：建「今天」规则的那句话，这次运行由服务端代答 `create_rule`）；`try` + `ask`（`{ text }` 必须是这一步给的问题之一，否则 400）；`invite` + `done`。返回 `{ state, send?, connect?, prefill? }`。参数不认识 400，没有上手会话 404 |
| POST | /onboarding/resume | 输入框上方「接着做」：把当前一步在会话最后再问一次（在等运行时原样返回）。返回 `{ state }` |

平台管理员的埋点见「运维」。

## 套餐与账单（所有者）

只接受登录的所有者（其他角色与 API Key 403；`GET /billing/status` 所有角色可读）。金额一律是**最小货币单位整数**（cent / 円），积分向上取整。付款用 Stripe 收卡，没配 `STRIPE_SECRET_KEY` 时是打桩——结账地址是 Kumi 自己的测试付款页，不发生收款；线下账单（日本請求書 / 合同账单）由平台管理员登记、确认到账。类型见 `shared/billing/types.ts`，实现 `server/billing/payment-routes.ts`。

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /billing?currency= | 总览：`{ subscription: SubscriptionView, balance: BalanceView \| null, invoices（最近 24 张）, plans（升级对话框三列：入门 / 专业 / 企业，按当前币种的月付 / 年付价、额外席位价、企业版「起」价）, packs（积分包）, currency, currencies（可选币种 `USD` / `JPY`：付过款后只有一个）, testMode, salesEmail（`BILLING_SALES_EMAIL`，没配时 null） }`。`currency`（`USD` / `JPY`）切换价格币种，不在 `currencies` 里的忽略 |
| POST | /billing/checkout | `{ plan: "starter" \| "pro", interval: "month" \| "year", currency? }` → `{ url }`（Stripe Checkout；打桩时 `/api/billing/fake-checkout/:id`）。席位 = max(套餐包含, 当前编辑者人数)。付完回到 `/#/settings/billing?checkout=success`（取消 `?checkout=cancel`），订阅由 webhook 开通，前端轮询 `GET /billing`。已有银行卡订阅 409（用 `/billing/change`）；付过款后换币种 400 |
| POST | /billing/credits/checkout | `{ pack }`（如 `pack_10k`）→ `{ url }`，一次性付款；到账后发放 12 个月有效的加购积分。免费版 402 `plan_required` |
| POST | /billing/change | `{ plan, interval }` 已有银行卡订阅时改套餐 → `{ when: "now" \| "period_end", at }`。升级（含月付改年付）立即生效、按剩余天数补差价与积分；降级本期结束生效（`subscription.scheduled`）。已取消 / 逾期中 409 |
| POST | /billing/cancel | 取消（本期结束生效，到期前可恢复；到期转免费版，数据保留） |
| POST | /billing/renew | 恢复已取消的订阅（到期前） |
| GET | /billing/seats/preview?seats=N | 加到 N 个编辑者席位：`{ seats, amountNow（按剩余天数收）, amountNext（之后每期整张账单）, currency, interval }`。只对银行卡订阅；线下付款 400 |
| POST | /billing/seats | `{ seats }` 立即生效（只能增加），返回 `{ seats }`；之后重试原来的改角色 / 邀请 |
| POST | /billing/portal | → `{ url }`：Stripe Customer Portal。还没绑卡 400 |
| PUT | /billing/details | 开票信息 `{ name, taxId?, address?, phone?, bank?, account?, email? }` |
| GET | /billing/invoices/:id | 一张账单：付款通知书可打印页的数据 `{ invoice, payee（收款账户，线下账单才有）, details, workspaceName, jpRegistrationNo }`。`invoice.reference` 是识别码（付款附言填它） |
| GET · POST | /billing/fake-checkout/:id | 只在打桩模式：GET 是测试付款页（HTML），POST `result=success\|fail`（表单，303 跳回）或 JSON `{ result }`（返回 `{ redirect }`）。只有这次结账所属工作空间的所有者能用 |
| POST | /billing/stripe/webhook | Stripe webhook（不登录；按原始请求体验 `Stripe-Signature`，`STRIPE_WEBHOOK_SECRET`）。签名不对 400；同一事件重复推送只处理一次（`{ received: true, duplicate: true }`）；处理出错 500（Stripe 重试）。处理的事件见 [DEPLOY.md](DEPLOY.md)「Stripe」 |

**计费 402 的统一处理**（界面 `useUpgradePrompt()`）：所有者弹升级对话框（积分用完停在「购买积分」；`seat_required` 且 `details.previewable` 弹席位确认框，确认后 `POST /billing/seats` 再重试原操作；`payment_overdue` 去「套餐与账单」），其他角色提示「已通知工作空间所有者」。服务端给**非所有者**登录用户触发的计费 402 发所有者通知：`kind: "billing"`、`data: { event: "upgrade_requested", reason: <402 的 code>, feature? }`，同一工作空间同一原因 24 小时内只发一次。402 的 `code` 见「错误」。

**平台管理员**（API Key 与其他人 403「只有平台管理员可以操作」；实现 `server/billing/admin.ts`）：

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /admin/billing/workspaces?q=&filter= | 「订阅」列表（最近新建的 50 个）：`q` 搜工作空间名称、ID 或所有者邮箱；`filter` = `all` \| `awaiting`（有未确认到账的线下账单）\| `past_due` \| `paused`（Kumi 模型被暂停）。每行 `{ id, name, ownerEmail, plan, status, used, total（null = 不限）, awaiting, pastDue, paused, createdAt }` |
| GET | /admin/billing/workspaces/:id | 抽屉：`{ workspace, owners, subscription, planEntitlements, overrides, balance, grantedThisPeriod, ledger（最近 20 条，不含每次使用）, invoices }` |
| PUT | /admin/billing/workspaces/:id | 改订阅 `{ plan, interval?（none \| month \| year）, seats?, periodEnd?（毫秒或 null）, overrides?（Entitlements 的部分键；null / {} 清空）, reason }`：原因必填；`overrides` 用 `validateCatalogData` 检查，有问题 400 + `details.problems`。改了套餐：状态 `active`、清掉试用 / 逾期 / 预约，由平台管理员管理（不自动续费），本周期积分按 `applyPlanChangeCredits` 调整。正在用银行卡自动付款的工作空间只能改 `overrides`，其余 409。审计 `billing.subscription.admin_update`。返回同 GET |
| POST | /admin/billing/workspaces/:id/grant | `{ credits, validDays?（默认 365）, reason }` 发放加购积分，到期作废；审计 `billing.credits.grant`。返回 BalanceView |
| POST | /admin/billing/workspaces/:id/clawback | `{ credits, reason }` 扣回：先扣加购（后到期的先扣），不够再扣本周期套餐包含（可以为负）；审计 `billing.credits.clawback` |
| POST | /admin/billing/workspaces/:id/resume-models | `{ reason }` 恢复被暂停的 Kumi 模型与平台托管沙箱（速度熔断、拒付）：没有被暂停 409；审计 `billing.models.resume` |
| POST | /admin/billing/workspaces/:id/invoices | 登记线下账单（日本請求書 / 合同账单）：`{ currency, subtotal, tax, externalNumber?, description?, dueAt?, applies: { type: "subscription", plan, interval, seats? } \| { type: "credits", pack } \| { type: "none" }, reason }` → 201。确认到账时按 `applies` 生效 |
| POST | /admin/billing/invoices/:id/paid | `{ paidAt?, channelRef?, note? }` 确认到账：`open → paid`（已处理 409），按账单生效（套餐转正常并发本期积分、积分包发放加购积分）；审计 `billing.invoice.paid` 记在客户工作空间，所有者收到通知 |
| POST | /admin/billing/invoices/:id/void | `{ reason }` 作废未付的账单（已付 / 已作废 409）。审计 `billing.invoice.void` |
| PUT | /admin/billing/invoices/:id/tax | `{ number（空 = 取消登记）, issuedAt?, reason }` 登记发票号码（`taxInvoice`）；审计 `billing.invoice.tax` |
| POST | /admin/billing/stripe/catalog | 按 lookup_key 给当前上架的套餐与积分包建 Stripe 产品与价格（幂等；打桩直接返回）→ `{ lookupKeys, mode }` |
| GET | /admin/billing/catalog | 价目：`{ plans, packs }`，每组 `{ kind, key, current, versions: [CatalogEntry & { isDefault, current, resolved }] }`。代码默认的版本用合成 id `default:<plan\|pack>:<key>` |
| POST | /admin/billing/catalog | 新建版本（草稿）`{ kind: "plan" \| "pack", key, version, data, note? }` → 201。版本号不合规 400；重复 409；`data` 不合规 400 + `details.problems`。审计 `billing.catalog.save` |
| PUT | /admin/billing/catalog/:id/status | `{ status: "active" \| "retired", reason }` 上架 / 下架。上架先按这一版建 Stripe 价格（打桩时不建），再把同一键原来上架的版本改为下架——同一键始终只有一个上架版本，并发上架只成功一次（另一个 409）。`:id` 可以是 `default:…`。内部、免费版的权益随上架立即生效；付费套餐的新版本只影响新购买。审计 `billing.catalog.status` |

## 用量（所有角色）

所有者、编辑者看整个工作空间；成员、查看者（含按角色收窄后的 API Key）只看自己名下的用量（服务端强制 `userId = 自己`），`by=member` 403。积分在这两个接口里是**毫积分整数**（1 积分 = 1000），界面显示时向上取整。实现 `server/billing/usage.ts`。

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /usage?range=&by= | `range`：`period`（本积分周期，默认）\| `last_period` \| `30d`；`by`：`source`（默认）\| `member` \| `agent` \| `model`；其他值 400。返回 `{ range: { from, to }（[from, to) 毫秒）, by, total, rows: [{ key, label, credits, inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens, minutes, calls, byok }], runOutAt, scope: "workspace" \| "self", balance: { used, total, unlimited, periodStart, periodEnd } }`。`inputTokens` 是没命中缓存的输入，合计 tokens = 四列之和；`calls` 是模型请求次数。`rows` 按积分、再按 tokens 从高到低；自带 API Key 的调用（积分 0）同样按维度拆开，全是自带 Key 的行 `byok: true`；平台托管沙箱合成一行（`key: "sandbox"`）。`total` 与 tokens 合计四种分组都相等。超过 200 行时尾部合成 `key: "rest"`。`runOutAt`：按近 7 天日均用量估算积分池什么时候用完，够用、没用、不限额时 `null`。`balance` 是整个工作空间本周期的积分池：`total` = 已用 + 剩余，`unlimited` 是内部套餐（`monthlyCredits` 为 `null`） |
| GET | /usage/export.csv?range=&tz= | 明细 CSV（UTF-8 带 BOM，按时间从新到旧，逐批写出）：时间（按 `tz`）、成员、来源、Agent、模型、自带 API Key、输入 / 缓存命中 / 缓存写入 / 输出 tokens、执行服务（分钟）、积分（三位小数）、运行 ID。范围与可见性同上；最多 100,000 行，超出时最后一行写明已达上限 |

运行行（`GET /sessions/:id` 的 `runs[]`、`GET /runs/:id`）带 `credits`（毫积分，用 Kumi 模型才大于 0，pg 可能是字符串）、`cacheReadTokens`、`cacheWriteTokens`。页头的 tokens = `inputTokens + cacheReadTokens + cacheWriteTokens + outputTokens`（`shared/billing/credits.ts` 的 `totalTokens`），与回复下面的 tokens、「用量」页同一口径——Anthropic 等服务商的输入 tokens 不含缓存，只看 `inputTokens` 会严重偏小。

## 成员与邀请（所有者）

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /members | 成员列表 `[{ id, name, email, role }]` |
| POST | /members | `{ email, role }` 邀请，`role` 为 `editor` / `member` / `viewer`；返回 `{ invite, inviteUrl, emailed }`，链接一次性、7 天有效；邮箱格式不对、邀请为所有者、角色缺失或不认识 400。`emailed` 表示是否发了邮件（见 [DEPLOY.md](DEPLOY.md)「邀请邮件」） |
| GET | /members/invites | 待接受的邀请 |
| POST | /members/invites/:id/reissue | 重新生成邀请链接，旧链接失效 |
| DELETE | /members/invites/:id | 撤销邀请 |
| PATCH | /members/:userId | `{ role }` 改角色。不能改自己；至少保留一位所有者；对方的 API Key 按新角色生效；记审计、通知对方 |
| POST | /members/:userId/transfer-owner | `{ confirmName }`（与工作空间名称一致）转让所有者：对方成为所有者，自己改为编辑者。转给成员 / 查看者时多一位编辑者，先查编辑者席位（402 `seat_required` / `plan_required`） |
| GET | /members/:userId/handover | 移出前的交接情况：名下资产（按类型）、API Key、正在运行的会话 |
| DELETE | /members/:userId?transferTo= | 移出成员：名下有资产时必须指定接收人（同一事务转移资产、撤销授权、吊销其 API Key）；对方的会话不转移，归档并改为私有（返回 `archivedConversations`）；对方的个人 Agent 记忆删除 |
| GET | /invites/:token | 邀请信息（无需登录） |
| POST | /invites/:token/accept | 接受邀请：已登录（邮箱须一致）直接加入；新邮箱带 name、password 建号 |
| GET | /workspace/people | 工作空间成员（分享选人用，仅登录，所有角色） |

## 设置（所有者）

| 方法 | 路径 | 用途 |
|---|---|---|
| PATCH | /settings/default-model | `{ providerId \| null }` 工作空间默认模型；null 时回到「最早建的、有密钥的连接」，都没有就是演示模型 |
| PATCH | /settings/publish | `{ enabled }` 应用发布开关（需要平台配置了发布） |
| GET / PATCH | /settings/sharing | `{ publicLinks }` 是否允许公开链接；关闭后已有公开链接立即失效 |
| GET / PUT | /modules、/modules/:id | Kumi 官方模块（表单、落地页；总览见 [MODULES.md](MODULES.md)；`server/modules/settings.ts`，注册表 `shared/modules/registry.ts`）。**GET** `{ modules: [{ id: "landing_page" \| "form", enabled, count }] }`，顺序即入口顺序，`count` 是调用者看得到的该类资产数，默认都开。**PUT /modules/:id** `{ enabled }` 只有所有者（其他人 403），未知模块 404，审计 `settings.modules`；关掉后入口与 Agent 工具不出现，已有资产保留。表单 / 落地页搭建会话（`POST /sessions` 的 `build.kind = "form" \| "landing_page"`，`target.id` 是资产 id，模块关着时 403 `module_disabled`）里 Kumi 用 `module_*` 工具改它们，每笔改动发运行事件 `module_edited { assetId, module, rev, baseRev, label, ops? \| form? }`（见 ARCHITECTURE.md「官方模块的 AI 编辑层」） |
| GET | /modules/:id/session?assetId= | 编辑器右侧 AI 面板绑定的 Kumi 会话（`server/modules/session.ts`），只读：`{ session: { id, name, updatedAt } \| null, sessions: [{ id, name, updatedAt }] }`。`session` 是这份资产最近的搭建会话（调用者自己建的、没归档、不在回收站，`build.kind` = 模块且 `build.target.id` = assetId），没有时 `null`——打开编辑器不建会话，面板在第一次发送时走 `POST /sessions` 带 `build { kind, target: { id } }` 新建（同一页面并发发送只建一个）。`sessions` 是调用者在这份资产上的搭建会话（新的在前，最多 20）。编辑者以上（成员 / 查看者 403），要能编辑这份资产，模块关着 403 `module_disabled` |
| GET / POST / PUT / DELETE | /forms、/forms/:id、/forms/:id/{draft,settings,publish,status,versions,versions/:v/diff,rollback,preview-link,submit-key,test-submit,preview-html,preview-image} | 表单（`server/forms/api.ts`，契约 `shared/forms/api.ts`）。登录或 API Key + 工作空间，读按资产权限，写 = 编辑者以上（查看者 403）。**GET /forms** `{ forms: FormSummary[] }`（状态、题数、完成答卷数、`ownerName`、更新时间，新的在前）。**POST /forms** `{ name, template?, def?, locale? }` 建表单（资产 kind `form`，默认分享到工作空间可编辑；`def.settings` 里的答卷转发与推送到 Shopify 一律不带入——导入、AI 新建同样——出站设置只能经 `PUT /forms/:id/settings` 打开）。**GET /forms/:id** 含 `draft`（设置已覆盖进去）、`draftRev`、`status`（draft / collecting / paused / closed）、`code`（首次发布时生成，10 位小写字母数字，之前 null）、`publishedVersion`、`settings`（`{ collect, events, ontology }`，立即生效不进版本）、`hasSubmitKey`，不含密钥哈希；没有编辑权限的人看到的转发请求头值是打码的。差异摘要、确认卡、修订标签按请求语言（Agent 工具按用户的界面语言）写；`form_not_publishable` 的 `details.issues[]` 是 `{ code, text, vars?, parts?, questionId? }`（`text` 为词表里的源文案，界面 `t(text, vars)`；`parts` 是要先翻译再填进去的短语 `{ 名字: { text, vars? } }`，引用 / 继承的问题用它拼「位置」与「原因」）。并发发布时后到的 409 `stale_rev`。**PUT /draft** `{ baseRev, def }` → `{ rev }`，修订号过期 409 `stale_rev`（每次保存记一条 `source: "user"` 的修订）。**POST /publish** `{ note? }` → `{ version, url }`（`<KUMI_PUBLIC_URL>/f/<code>`，有 lint 问题 400 `form_not_publishable`，`details.issues`）。**POST /status** `{ status: "collecting" \| "paused" }`（没发布过 400 `form_not_published`）。**GET /versions** `{ versions: [{ version, publishedAt, publishedBy, note, responses }] }`（新的在前；`publishedBy` 是发布人的名字，账号已删时为空；`responses` 是这一版收到的完整答卷数）。**GET /versions/:v/diff** 与上一版比（`:v = draft` 时草稿与最新发布版比）→ `{ changes, summary }`。**POST /rollback** `{ version }` 把该版设为草稿并发布成新版本。**POST / DELETE /preview-link** 取 / 重置预览链接 `{ url }`（`/f/p/<token>`）。**POST /submit-key** 生成新的提交密钥，明文 `{ key }` 只返回这一次。**POST /test-submit**（编辑者以上）发送测试答卷：按线上版本用一份示例答案（`shared/forms/sampleAnswers.ts`，每道题都答上）走一遍公开提交的检查（暂停 / 截止 / 收满、答案校验、跳转路径），**不入库**——不计入分析、不进本体、不转发、不推送 Shopify（survey-form 把测试答卷记进「预览数据」，Kumi 没有这一路，所以不存）→ `{ status, ms, code, message }`（`status` 是同样的答卷走公开提交会得到的状态码，200 = 能收下；没发布过 `409 form_not_published`；`message` 按请求语言）。**GET /preview-html** → `{ html, rev }`：编辑器中间的预览（`server/forms/preview.ts`），草稿用填写端同一个渲染器画好（预览模式，不发请求、提交不保存），带选中协议（`kumi-form:select` / `focus` / `update` / `goto` / `ready`，`server/forms/runtime/src/editor.ts`）；能查看即可，前端放进 AssetFrame。**GET /preview-image?url=** → `{ dataUrl }`：预览帧（沙箱 srcdoc）继承主应用的 img-src，画不了外链图片，编辑器把草稿里写着的 https 图片换成 data: 地址再推给预览；只取这份草稿里出现的地址、走 safeFetch（不连内网、不跟随跳转）、只收图片类型、最多 3MB（400 / 415 / 413 / 502） |
| GET / POST / DELETE | /forms/:id/{stats,responses,responses/:rid,export,translate,reports,reports/:rid,reports/:rid/followup,reports/:rid/html}、/forms/import | 表单分析、AI 翻译与报告、导入（`server/forms/{analytics,export,translate,report,import}.ts`，契约 `shared/forms/api.ts`「分析」）。筛选参数 `from` / `to`（YYYY-MM-DD，按 `tz` 分钟偏移的本地日）、`status`、`locale`、`source`、`filters`（JSON `[{ key, value }]`，按答案）、`q`（答案文字检索）；没有按答案筛选 / 检索时份数、漏斗、时长、每天、分布与答卷列表（数据库游标分页）都是全量，逐题分布只读最新 20,000 份（`truncated`）；有这两种筛选时在最新 20,000 份上算。**GET /stats** → `{ total, complete, partial, completionRate, avgDurationMs, medianDurationMs, funnel: [{ kind, label, count }], biggestDrop, daily, breakdown, questions, truncated }`（漏斗：有答卷的人 → 走完第 k 步 → 提交；逐题默认只算完成的答卷；打开时后台补写本体）。**GET /responses** `?cursor&limit` → `{ total, items, nextCursor, truncated }`；**GET / DELETE /responses/:rid**（删 = 资产编辑权限，同时删本体里的「表单答卷」对象）。**GET /export?format=json[&responses=1]** → ImportFile（整份表单导出，照 survey-form 1.11：当前草稿的定义 + 可选的已完成答卷，最新 5,000 份；答卷转发与推送到 Shopify 的配置不导出；带 `kind: "kumi-form-export"`，拿去 `POST /forms/import` 能往返——这种文件里和当前题目对不上的答案跳过、不带答卷时建成草稿）。**GET /export?format=csv\|xlsx** 下载（CSV 带 UTF-8 BOM，列按题目 key；答案翻成文字——按每份答卷填写时的那一版与语言取选项文字，同意条款仍是 true / false，多值用「; 」分隔；一次最多 100,000 份，超过 400 `export_too_large`）。**POST /translate** `{ locales, baseRev? }` → `{ rev, translated, missing }`（把草稿里缺这门语言的文字用 AI 补上并启用该语言，记一条修订；用量来源 `form_translate`）。**POST /reports** `{ ask }` → `{ reply, report }`（AI 只出分析规格 → 程序按原始完成答卷计算 → AI 只写洞察，存成页签；AI 要先问清楚时 `report: null`；少于 3 份完成答卷 400 `not_enough_data`；用量来源 `form_report`）；**POST /reports/:rid/followup** `{ ask }` 追问或改报告；**GET /reports**、**DELETE /reports/:rid**（编辑权限）、**GET /reports/:rid/html**（自包含 HTML 下载，不带脚本）。生成与追问要成员以上。**POST /forms/import** `{ json }`（ImportFile 或其 JSON 文本；编辑者以上）建表单、发布第 1 版（默认暂停收集，`status: "live"` 继续收集），按原时间写入答卷（`source: "import"`，最多 5,000 份，任一份不合法整次不生效）→ FormRecord |
| GET / POST | /forms/:id/shopify/{status,customer-fields,preview,records,records/:rid/retry} | 表单推送到 Shopify（`server/forms/shopify.ts`，类型 `shared/forms/shopify.ts`；照 survey-form 1.14）：完整答卷保存后按邮箱题找 Shopify 顾客，追加标签、写顾客自定义字段（查不到时按配置跳过或新建）。**店铺连接不另存**：用工作空间里已有的 Shopify 集成（按地址与动作指纹认出；凭据、换令牌、出站防护都走集成那一套），配置在 `PUT /forms/:id/settings` 的 `collect.shopify`（`{ enabled, integrationId?, emailQuestionId, createIfMissing, constTags, bindings, pushTestData }`；公开端与预览下发前去掉）。打开推送或换集成时集成要是**操作人自己看得到**的 Shopify 集成（400 `shopify_integration_invalid`）；没选时操作人只看得到一个就用它并存下 id，多个 400 `shopify_integration_required`，一个都没有 400 `shopify_not_connected`；记审计 `form.shopify_push`。推送时只用存下的那个集成。每份答卷一条推送记录（表 `form_shopify_sync`），后台定时任务 `form_shopify` 推送，失败按 1 / 4 / 16 / 64 分钟退避、最多 5 次。**GET /status** → `{ integrations, integrationId, connected, ok, granted, missing, error }`（只列操作人看得到的集成，配置的集成操作人看不到时 `integrationId: null`、`hiddenIntegration: true`；真去 Shopify 查权限 `read_customers` / `write_customers` 只给编辑者以上，只读成员不触发出站调用）；**GET /customer-fields** → `{ fields }`（店里建好的顾客字段，编辑者以上、集成要操作人看得到，看不到 403 `shopify_integration_forbidden`；没接 Shopify 409 `shopify_not_connected`，平台出错 502 `shopify_error`）；**POST /preview** `{ settings, answers? }` → `{ plan }`（按草稿和编辑中的配置换算，不推送）；**GET /records** `?take`（默认 50，最多 200）→ `{ records }`（新的在前，邮箱打码）；**POST /records/:rid/retry**（编辑者以上）重置后当场推一次 → `{ record }`，不能重推 409 `not_retryable` |
| GET / POST / PUT | /landing-pages、/landing-pages/:id、/landing-pages/:id/{draft,settings,versions,versions/:v/html,versions/:v/source,versions/:v/restore,check,publish,unpublish,address,media,zip,copy-to-assets,stats,plan-kickoff} | 落地页（`server/landing-pages/api.ts`，契约 `shared/landing-pages/api.ts`）。从企划做成的页面：GET 带 `plan: { planAssetId, name, missing, changed, act, at, kickoffPending, summary } \| null`（「来自企划」与「企划案信息」卡），**POST /plan-kickoff** → `{ text \| null, send, blocked: { code: no_model\|no_credits, message } \| null }`（读走开场指令，读一次即清，只给做成页面的那个人）。读按资产权限，写 = 编辑者以上；资产 kind `landing_page`，默认私有。草稿是 v4 源，**PUT /draft** `{ baseRev, source }` → `{ rev, source? }`：服务端 normalize（补 id）+ 结构校验（缺格式标记、脚本 / 可执行内容、id 重复或不合规、结构错误 → 400 `invalid_source`，内联样式、占位图等留给页面检查），外链 https 图片下载存成图片资产（归页面所有者、来源 `url`、服务端转 WebP）并改写成图片资产地址（改写过时带回 `source`），按源重算这份页面引用的图片（`module_media`），修订号过期 409 `stale_rev`。版本只在 **POST /versions** `{ note? }`（存为版本）与发布时生成，成品一律服务端编译（lp-editor-core + jsdom，启动后第一次用到时跑包内 golden 自检，不一致 503 `lp_core_mismatch`），留最近 50 个、发布过的不淘汰；**GET /versions/:v/html** → `{ html }`（预览成品），**GET /versions/:v/source** → `{ source }`（那一版的源，读权限同成品；编辑器区块数据层按 `data-pt-id` 逐块比对草稿与线上版，标出画布上改过的区块），**POST /versions/:v/restore** 把源换回草稿。**PUT /settings** `{ settings: { goal?, previewFrames?, seo?, analysisGoal? } }`：`analysisGoal` 是算转化率用的 Ptengine 转化目标编号（档案 List-Catalog 的 goal_id，uuid 或数字；`null` = 默认档案里名为 kumi_form_submit 的目标），发布页「Ptengine 分析」与编辑器区块数据层共用，有页面 edit 才能改、大家看到同一个（计划 Task 14）。**GET /check** → `{ rev, issues, blocking: [{ rule, text, count }] }`（阻止项 = core 的 PUBLISH_BLOCKING_RULES + `MEDIA_MISSING` + `COMPILE_FAILED`；`IMAGE_EXTERNAL` 只提醒）。**POST /publish** `{ version?, note? }` → `{ version, url, host }`：不给 version 把草稿存成新版本（与最新版本源相同则复用）；有阻止项 409 `lp_publish_blocked`（`details.blocking`）；平台配齐且工作空间开了应用发布 → 边缘（脚本 `lp-<slug>`，`index.html` + `img/*`），否则 Kumi 托管 `<KUMI_PUBLIC_URL>/s/<slug>/`；成品注入数据信标，用到动效（data-pt-anim / -emph / -loop / -hover）时另补 core 的动效样式与进入视口时触发的小脚本（编辑器 `#/landing-pages/:id/edit` 的动画页签只给入场 / 强调 / 循环 / 悬停）。**POST /unpublish**（没发布过 400 `lp_not_published`；进回收站同样下线，恢复后保持未发布；平台关了应用发布时边缘副本下不了线 503 `lp_takedown_unavailable`，下线 / 回收 / 删除都不继续）。托管页、预览、ZIP 都用版本里存下的成品，读的时候从不重编，**POST /address** `{ slug }`（`invalid_slug` / 409 `slug_taken`；已发布的发到新地址、旧地址下线）。**POST /media** 图片原始字节 / multipart / `{ dataUrl }` / `{ url }`（https 图片地址：服务端先下载，编辑器里贴地址用它；取不到 400 `media_fetch_failed`）→ `{ url, sha, mime, bytes, assetId }`：存成图片资产并登记为这份页面的引用，`url` 是 `/api/files/<图片资产>/<sha>.<ext>`（≤ 10MB；只收 png/jpeg/gif/webp/avif，SVG 等别的类型 415 `media_type`；外链图片只下载新出现的、单次约 6 秒内、失败的 10 分钟内不重试）。发布成品里缺 alt 的 `<img>` 用图片资产的替代文字补上，图片地址改成 `img/<sha>.<ext>`。**GET /zip?version=**（index.html + img/*，带信标），**POST /copy-to-assets?version=** → `{ id }`（页面资产，图片内联、不带信标），**GET /stats?from&to** 或 **?days=N** → `{ from, to, days, totals: { views, clicks, submits, submitRate }, clicksByKey, submitsByKey }`（默认最近 30 天；`days` 按工作空间时区的今天往回数 N 天；`submitsByKey[].key` 是表单公开码，同一工作空间里找得到的带 `name`）。**GET /:id** 已发布且本体里有落地页地址同主机同路径的对象时带 `adMatch: { count, types }`。发布后在公共本体确保原生类型「落地页」(`landing_page`) 与「落地页每日数据」(`landing_page_daily_stats`，避开 GA4 数据包的 `landing_page_daily`) 并写对象 |
| GET / POST | /files/:assetId/:file、/images | 图片资产（`server/images/{service,api}.ts`，规则 `shared/images.ts`；设计 `docs/superpowers/specs/2026-11-19-plan-and-assets-design.md` §3）。图片 = `file` 资产（mime 为 png / jpeg / gif / webp / avif，SVG 不收），明细 `asset_files.image` 与资产 summary 记 `width / height / alt / tags / origin`（`upload` / `paste` / `figma` / `url` / `ai` / `migrated`）。**GET /files/:assetId/<sha>.<ext>** 图片正文：能看这张图片资产、或能看任一引用这份字节的资产（`module_media`）才回，否则 404；sha 要是这张图当前或历史版本的、扩展名要和类型一致；`Cache-Control: private, max-age=31536000, immutable`、`nosniff`。**POST /images**（编辑者以上，查看者 403）图片原始字节 / multipart / `{ dataUrl }` / `{ url }` → `{ assetId, url, sha, ext, mime, width, height, bytes, reused }`：同一用户同一张图复用已有资产（200、`reused: true`），否则新建（201）；`url` 来源的服务端下载并转 WebP。新建的图片资产在后台用 Kumi 的模型看图写替代文字（模型不收图片时不写；用量来源 `image_alt`）。上传可带 `?name=`（原文件名）、`?originalBytes=`（浏览器压缩前的大小，资产库显示压缩前后）。登录用户属于多个工作空间时，`GET /files` 按图片所在的工作空间认（`<img>` 带不了 `x-workspace-id`） |
| GET / POST | /fonts、/files/:assetId/<sha>.<woff2\|woff\|ttf\|otf> | 字体资产（`server/fonts/{service,api,declare,subset,publish}.ts`，规则 `shared/fonts/*`；设计 2026-11-19 §7）。字体 = `file` 资产（mime `font/ttf` / `font/otf` / `font/woff` / `font/woff2`），明细 `asset_files.font` 记元信息。**POST /fonts?name=&family=&weight=&style=**（编辑者以上；正文是字体原始字节，≤ 20MB，按文件头认格式）→ `StoredFont { assetId, name, url, sha, bytes, family, weight, style, glyphs, kind, reused }`，201 新建 / 200 同一个人同一份字节复用；family / weight / style 不给按文件里解析的（415 `font_type`、400 `font_invalid`、413 `font_too_large`）。**GET /fonts** → `{ items: FontItem[] }`：调用人看得到的字体资产（字体选择器的「字体库」）。`url` 是 `<KUMI_PUBLIC_URL>/api/files/<id>/<sha>.<ext>` 的绝对地址（编辑器包的字体声明只收 https）；读权限同图片（能看字体资产或任一引用它的页面）。发布时子集化，托管页 `GET /s/:slug/fonts/<file>`（`Access-Control-Allow-Origin: *`、长缓存）。Agent：落地页 `module_read part=fonts`、`module_edit { fonts: { add?: [{ family, source?, weights? }], resolveMissing? } }`。 |
| GET / PATCH / POST | /images?scope&q&source&usedBy&cursor&limit&sort、/images/groups、/images/:id、/images/:id/replace、/images/replace/undo | 资产库「图片」视图（`server/images/library.ts`；界面 `src/features/images`）。**GET /images** → `{ items: ImageItem[], nextCursor, total?, counts? }`：资产库同一套权限 SQL（`scope` = all / mine / shared / trash），`source` = all / unused / upload（含粘贴、没记来源的旧图片文件）/ page（外链下载、迁移）/ figma / ai，`usedBy` = 被这份资产引用；搜索比对名字、替代文字、标签与用着它的资产名；每项带 `uses`（看得到的引用资产）与 `hiddenUses`；第一页带各来源数量 `counts`。**GET /images/groups** → `{ groups: [{ owner, count, previews }], truncated }`（按引用分组，未使用一组在最后，最多看 5000 张）。**GET /images/:id** → 一项 + `refs: [{ id, kind, name, inDraft, published, canEdit }]`、`hiddenInDraft`。**PATCH /images/:id** `{ alt?, tags? }`（编辑权限；回收站里 409）。**POST /images/:id/replace** `{ with, dryRun? }` → `{ changed: [{ id, kind, name, rev, count }], failed, plan: { change, noEdit, historyOnly, republish, hidden } }`：把每份草稿里用着、你能改的官方模块资产里这张图（任一版本的地址）换成另一张，每份资产一笔修订（`module_revisions`，source user）；已发布版本不动。**POST /images/replace/undo** `{ items: [{ id, rev }] }` → `{ undone, skipped }`（修订号已变的不撤）。**DELETE /assets/:id**（移到回收站）对图片：草稿里还用着时 409 `image_in_use`（`details.uses`、`details.hidden`）；只在已发布版本 / 历史里用着的可以删 |
| GET / POST | /images/generate、/images/generate/:taskId | 出图（`server/images/generate.ts`、`server/engine/images-gen.ts`；设计 `docs/superpowers/specs/2026-11-19-plan-and-assets-design.md` §6）。**GET /images/generate** → `{ available, canConfigure }`：调用人有没有能出图的连接（自带的，或平台托管 `KUMI_IMAGE_MODEL`）、能不能去设置开通（所有者）（连接 `data.imageGeneration` + `data.imageModel`，只有 openai / openrouter 协议或内置列表里的这两家；查看者恒为 false）。**POST /images/generate**（编辑者以上）`{ prompt (≤1000), count (1–3), aspect: "1:1"\|"4:3"\|"3:4"\|"16:9"\|"9:16"\|"og", reference?: { assetId }\|{ url }, products?: 同上 ≤3, style?: "photo"\|"wireframe", wireframeKind?: "ui"\|"draw", designSpecId?, ownerAssetId? }` → 202 任务 `{ id, status: "running", aspect, items: [{ status: "pending" }…], startedAt }`；没有能出图的连接 400 `image_gen_unavailable`（说明去「工作空间设置 → 模型连接」开「图像生成」），`ownerAssetId` 要有编辑权，按人限流 10 分钟 30 次（429 `image_gen_rate_limited`）。**GET /images/generate/:taskId**（只给发起人，别人 404）→ 任务：每格 `pending` / `done`（`image: { assetId, url, width, height }`，已存成 origin `ai` 的图片资产，归发起人，用上之后才登记为页面引用）/ `failed`（`error`）；整轮失败时 `status: "failed"`、`error`、`code`（`reference_unusable` / `product_image_unusable` / `image_gen_failed` / `image_gen_no_image`）。结果保留一小时 |
| GET / POST / PUT | /landing-pages/:id/settings（seo）、/landing-pages/:id/seo/ai-write、/landing-pages/:id/ai-check、/landing-pages/:id/ai-check/optimize、/landing-pages/:id/revisions/:rev/undo、/landing-pages/:id/audit | 落地页的 SEO 与分享 + 页面体检（设计 2026-11-19 §2；`server/landing-pages/seo.ts`、`audit.ts`，字段与计分 `shared/landing-pages/seo.ts`）。**PUT /settings** `{ settings: { seo: { title?, description?, keywords?, faviconUrl?, og?: { title?, description?, imageUrl? }, noIndex?, canonical? } } }`：服务端归一（标题 ≤ 80、描述 ≤ 160、关键词中英文逗号分隔原样去重保序 ≤ 20 个、图片字段只收图片资产地址、规范地址只收 http(s)），SEO 改动修订号 +1 并记一条 user 修订；新建页面的标题默认是页面名称。页面标题没填是阻止项 `SEO_TITLE_MISSING`（**GET /check** 这时带 `suggestedTitle`：草稿里第一个标题或页面名称），其余缺项只是提醒。存版本时 SEO 快照进对象存储（`landing_page_versions.settingsSha`，网站图标生成 32 / 180 两档 PNG 也在对象存储，地址带 `?v=<sha 前 8 位>`），发布 / 托管 / ZIP 按版本快照注入 title、description / keywords / robots、og:* 与 twitter:*（og:image 绝对地址）、网站图标、canonical、JSON-LD（关闭收录时不注入）与一键优化的修补；Kumi 托管 `GET /s/:slug/favicon-32.png`、`/s/:slug/apple-touch-icon.png`，关闭收录时页面带 `X-Robots-Tag: noindex`。**GET /:id** 多 `draftHash`（AI 体检按它判过时）与 `defaultFaviconUrl`（设计规范 Logo，没有时 null），`hasUnpublishedChanges` 也看 SEO。**AI 写 / AI 体检 / 一键优化都是后台任务**（`server/landing-pages/seo-ai.ts`，定时任务种类 `lp_seo_ai`，worker 认领、心跳过期换节点重跑）：**POST /seo/ai-write**、**POST /ai-check** `{ kinds? }`（不给 = 只跑没跑过或过时的项；关闭收录 400 `lp_noindex`）、**POST /ai-check/optimize** `{ faq? }` 立即 202 `{ op, task }`（正文不足 100 字 400 `lp_seo_thin`）；**GET /ai-check** → `{ draftHash, draftRev, results: { seo?, geo? }, stale: { seo, geo }, noIndex, tasks: { write?, check?, optimize? } }`（任务 `{ id, status: running \| done \| failed, kinds?, faq?, revisions?: [{ rev, label }], undone?, notes?, error? }`；结果正文在对象存储，`settings.aiCheck` 只记 sha / 分数 / 草稿哈希）。写入时重读修订号：AI 写只写发起后没被人改过的字段，一键优化插入常见问题前核对草稿没变（变了不插，写进 `notes`）。没有模型时任务 failed。**POST /revisions/:rev/undo**、**POST /revisions/undo** `{ revs }` → 记录：撤回 AI 改动（一键优化的两笔一起撤；这几笔之后没有别的改动才行，否则 409 `undo_blocked`；中途被并发改动打断 409 `undo_partial`（`details.undone` 已撤笔数）；找不到 / 不是 AI 的 / 本身是撤回的 404 `revision_not_found`）。**PUT /draft** 期间只有 SEO 与分享设置的改动时不算冲突（接着在新修订号上存）。**GET /audit?fresh=** → 页面体检（读权限；按草稿 + SEO 快照缓存 5 分钟，`fresh=1` 不用缓存；按工作空间限流 10 分钟 20 次，429 `rate_limited`；草稿现编的发布产物：外部请求按主机归组并分第三方 / 只加载资源 / Kumi、预连接与内联统计代码、外链脚本库、阻塞的脚本与样式表、体积精确 / 探测 / 未知带原因、可优化项；外链经 safeFetch 只取响应头，最多 60 个、整轮 8 秒）。Agent：`module_read { part: "settings" }` 读设置与预检，`module_edit { change: { settings: {…} } }` 写（同样一笔可撤回，`module_edited` 带 `settingsOnly`） |
| GET / POST / PUT / DELETE | /plans、/plans/methodologies、/plans/sources、/plans/:id、/plans/:id/{draft,outdated,candidates/:act,candidates/:act/adopt,revisions,revisions/:rev/restore,ai/:op,ai/:taskId,ai/:taskId/apply,save-context,basics,handoff,wireframe-html} | 企划（资产 `plan`，`server/plans/{service,adapter,oneshot,context,api}.ts`，结构 `shared/plans/*`；设计 2026-11-19 §5、§5.4）。**GET /plans** → `{ plans: [{ id, name, stage, updatedAt, ownerId, ownerName, parentId, broken? }] }`（看得到的，新的在前）。**GET /plans/sources?q=** → `{ objects: [{ oid, type, typeTitle, title, mode, detail? }] }`（新建页槽位的跨类型搜索，与 kumi_resolve_entity 同一套匹配，只找团队维护的类型（含背景记录），至少 2 个字；`?recent=1` 列全部背景类型里最近修改的背景记录；没有本体返回空）。**GET /:id/revisions** 每条带 `restoredFrom`（撤回 / 重做写出的那一笔回到了第几笔之前）。**POST /plans** `{ name?, initial?: { intake }, copyFrom?, parentId?, uploads? }` → 201 企划（`copyFrom` 复制整份内容、不带交接；`uploads` 是首页附件 id，存成这个人的图片 / 文件资产写进 `intake.attachments`，之后会话照旧认领同一批）。**GET /plans/methodologies** → 16 个方法预设（名字按请求语言）。**GET /plans/:id** → `{ id, name, draft, draftRev, stage, leave: { messaging, outline, wireframe }, gaps, candidates: { [act]: { hash, label, trigger, prompt, stale, items, gaps, content } }, outdated, skills, missingRefs, teamMethod: { title, missing? } \| null, permission }`（`teamMethod`：方法是团队的背景记录时它现在的名字）。**PUT /:id/draft** `{ baseRev, intake?, messaging?, outline?, wireframe? }`（给了哪部分换哪部分；线框过 lp-editor-core 校验 400 `invalid_wireframe`；修订号过期 409 `stale_rev`）→ `{ rev, draft }`。**GET /:id/outdated** → `{ outline, wireframe }`。**GET / DELETE /:id/candidates/:act**（`?hash=` 只删这一份）；**POST /:id/candidates/:act/adopt** `{ hash, items? }` → `{ rev, draft, adopted }`（409 `candidate_hash_mismatch` / `candidate_stale`；404 `candidate_missing`）。**GET /:id/revisions**；**POST /:id/revisions/:rev/restore** `{ baseRev }`（回到那一笔之前 = 再写一笔）。**POST /:id/ai/:op**（`copies { direction? }`、`classify`、`refine { target, instruction, versions: 1\|3 }`、`explain { act, text, label?, scopeTitle?, scopeText? }`、`rewrite { act: messaging\|outline, path, text, instruction, url? }`（path 只能指向文案字段，400 `plan_path_not_editable`）、`sim { act, persona?, stance, question }`）→ 202 任务（后台任务 `plan_ai`，按人限流 10 分钟 40 次 429 `plan_ai_rate_limited`）；**GET /:id/ai** → `{ tasks: [{ task, input }] }`（这个人在这份企划上最近的任务，最多 20 个，离开再回来接上）；**GET /:id/ai/:taskId**（只给发起人）→ `{ id, op, status, result?, error?, code? }`，结果留一小时；**POST /:id/ai/:taskId/apply** `{ variant }`（refine / rewrite 的结果写进定稿，一笔修订；那一项被别处改过 409 `plan_item_changed`，只能应用一次）。**POST /:id/save-context** `{ kind: "persona", name } \| { kind: "card", facet: competitor\|channel\|goal\|data }` → `{ type, inserted, updated }`（记成背景记录「市场与受众洞察」；同一企划同一方面同一对象再存时改写那一条）。**GET /:id/basics** → `{ basics: { planAssetId, name, planRev, text } \| null }`（01 前提信息摘要）。**POST /:id/handoff** `{ mode?: "new" \| "update", pageId? }` → `{ pageId, name, kind: created|updated|same|kickoff, created, changed, act, rev, revision, flattened, specUnavailable, planRev, plan }`（做成页面，`server/plans/handoff.ts`：线框画完了把整页转成 v4 落地页并套企划的设计规范，否则空白页；两种都存一段开场指令等编辑器预填；`update` 往之前做的那页写一笔 source ai 的修订，企划没变时 `changed: false` 不写；线框有没采用的提案 409 `candidate_pending`（details 带 hash），构成不到 3 块 409 `plan_step_locked`，那页删了 / 看不到 404 `handoff_page_missing`）。**GET /plans/:id** 另带 `handoffPages: [{ pageId, name, missing, changed, canEdit, at, act }]`。**GET /:id/wireframe-html** → `{ html }`（公共骨架 + 各块）；`?compiled=1` → `{ html, css, canvasCss, bodyClass }`（`html` 是用 lp-editor-core 编译好的自包含单文件，只含定稿，「导出 HTML」下载它；`css` 是定稿与线框提案各块合起来编译的样式，画布逐块渲染用；`canvasCss` 是画布附加样式：占位图位、悬停描边） |
| GET / PUT / POST | /landing-pages/:id/code、/landing-pages/folder-code/:folderId、/landing-pages/folder-code/:folderId/redeploy | 代码标签（设计 2026-11-19 §7「代码继承」、§10-4；`server/landing-pages/code.ts`，模型 / 校验 / 渲染 `shared/landing-pages/code.ts`）。一条标签 `{ id, name, enabled, type: gtm \| custom, position?: head \| bodyStart \| bodyEnd, code?, containerId?, managed? }`：GTM 只填容器 ID（`/^GTM-[A-Z0-9]+$/`，服务端展开官方片段 + body 开头的 noscript），自定义原样注入，head 位置的代码不能把 head 提前闭合（jsdom 按哨兵判，`<noscript>` 整块先剥掉）；只校验新的 / 改过的条目（没动过的老条目原样放行），每份最多 30 条、合计 64KB；`managed`（系统管理，以后的追踪代码）原样保留、不能手动加改删。**GET /landing-pages/folder-code/:folderId** → `{ folder, snippets, sha, canEdit, affected: { total, hosted, edge, others: [{ id, name, ownerName }], othersMore, othersHidden }, redeploy }`（看文件夹的权限）。**PUT** 同址 `{ snippets, baseSha, confirmed? }` → 同上 + `changed`：整份覆盖、按 `baseSha` 乐观锁（409 `folder_code_stale`，`details` 带现在的 `sha` 与 `snippets`）；要对文件夹有编辑权且工作空间编辑者以上；会影响别人已发布的页面且没带 `confirmed` → 409 `folder_code_confirm`（`details.affected`，看不到的页面只给个数）；校验不过 400 `code_invalid`（`details.rule`：`gtm_invalid` / `code_required` / `head_unsafe` / `too_many` / `too_large` / `managed`）；写审计 `landing_page.folder_code`。列表整份存在对象存储，文件夹资产 `summary.code` 只记 `{ sha, size, n }`。**POST …/redeploy** `{ mode: retry \| continue }` → 重新部署状态（`continue` 只在截断时，否则 409 `redeploy_nothing`）。**GET /landing-pages/:id/code** → `{ inherited（从根到叶，含 folderId、folderName、disabledOnPage；你看不到的上级文件夹里的条目标 `hidden`，只给 id、类型、位置、启用，不给文件夹名、标签名、代码、容器 ID）, snippets, disabledInherited, hash, canEdit, published, host, address: { kumi, url } }`（`address`：页面实际的地址——发布了是线上地址、没发布是发布会发到的地址；`kumi` = Kumi 托管 /s/，代码标签在那里读写不了 Cookie，编辑器「代码」据此写一行说明）；**PUT** 同址 `{ snippets?, disabledInherited?, baseHash? }` → 同上 + `{ rev, apply }`（页面 `settings.code`，修订号 +1、记 user 修订，可撤回；`baseHash` 与现在的不同 409 `code_stale`（`details` 带现在的代码与 `hash`）；草稿保存期间只有代码改动不算冲突；编辑器、Agent、撤回的每次改动都写审计 `landing_page.code`，`detail.via` = user / ai / undo）。重新部署结果里看不到的页面不给名字（只算个数）。ZIP 导出：看不到的上级文件夹里的代码只给对这页有编辑权的人。**改了即时生效、不用重新发布、不出新版本**：Kumi 托管页出页时注入（缓存经跨节点失效通道清），有生效的代码标签时 CSP 的 script-src 放开为 `'unsafe-inline' 'unsafe-eval' https:`、connect-src 加 `https:`（仍带 sandbox）；发布在边缘的页面用已发布版本重新部署——页面的改动当场一页，文件夹的改动是后台任务（定时任务种类 `lp_code_redeploy`，键 = 子树根，每次最多 200 页、截断给「继续」，结果 `{ status: none \| queued \| running \| done \| partial \| truncated \| failed, total, processed, ok, failed: [{ id, name }], error?, hosted, seq }` 留 7 天）；工作空间关了应用发布时失败并说明，不悄悄改成托管。页面或目录挪动后同样按新的继承链更新线上。ZIP 导出带合并后的代码，预览与编辑器画布不带。Agent：`module_read { part: "code" }`、`module_edit { change: { code: { snippets?, disabledInherited? } } }`（已发布的页面一律出确认卡 `module_publish` 的 `action: code`，`module_undo` 撤回这类改动同样出卡；文件夹上的代码不经 Agent 改）。文件夹移到回收站时留下移回根目录的、恢复时放回根目录的、彻底删除时留下的，与移动一样按新位置更新线上代码；后台任务每趟有时间预算（到点先收手马上接着跑），写回时期间来了新请求不推迟 |
| GET / POST / DELETE | /landing-pages/imports、/landing-pages/imports/:id、…/:id/preview、…/:id/retry、…/:id/commit、/landing-pages/:id/import-risks/dismiss | 导入网页（设计 2026-11-19 §7「导入」；`server/landing-pages/import.ts`，类型 `shared/landing-pages/import.ts`）。**POST /landing-pages/imports?kind=html\|zip&name=** 正文是文件原始字节（HTML ≤ 10MB、ZIP ≤ 50MB，超了 413 `too_large`；不像 HTML 400 `not_html`；不是 ZIP 400 `zip_unsupported`），或 JSON `{ url }`（网址不对 400 `import_bad_url`）→ 202 `ImportView`（立即返回，后台任务 `lp_import` 解析；编辑者以上，查看者 403；每个工作空间 10 分钟 20 次，429 `rate_limited`）。**GET /landing-pages/imports** → `{ imports }`（我最近没转成页面的，最多 10 条）。**GET …/:id** → `ImportView { id, status: queued \| running \| ready \| failed \| committed, phase?, progress?: { done, total }, source, error?: { code, message }, result?: { title, lang, sections, images: { stored, failed }, fonts, scripts, pageScripts, risks, entry?, files? }, pageId?, expiresAt, domainSuggestion? }`（只给发起的人，别人 404 `import_missing`；24 小时过期）。`domainSuggestion { domainId, host, unicode, status, exact, path }`：网址导入处理完、源网址的主机就是工作空间里看得到的某个没过期的客户域名（`exact`），或与它同一个主域（先挑已连接的）时才有；`path` 是原网页的路径（规范化、去掉结尾的 index.html，不合路径规则时 `null`）——审阅页据此预选「发布到哪里」，转成页面后用 `POST /landing-pages/:id/address` 记下（域名不是已连接、或 `path` 为 `null` 时只提示、不预设；路径被占用时不预设）。**GET …/:id/preview** → `{ html }`（去掉脚本、事件、iframe 的原页，图片内联成 data:，合计 12MB 以内）。**POST …/:id/retry** → 回到排队。**DELETE …/:id** 删掉（处理中的收手）。**POST …/:id/commit** `{ name, decisions?: { [scriptId]: boolean }, keepPageScripts?, copyright: true }` → `{ pageId }`（没勾版权 400 `copyright_required`；没处理完 409 `import_not_ready`；初稿过不了结构校验 409 `import_invalid`（不建任何资产）；正在提交 409 `import_busy`；已提交过返回同一页）。**POST /landing-pages/:id/import-risks/dismiss** → 落地页记录（清掉页面检查里的导入风险）。落地页记录多带 `import: { source, at, kickoffPending, risks } \| null`；开场指令走同一个 `POST /landing-pages/:id/plan-kickoff`；页面检查多出 `IMPORT_RISK`（warning、不阻止）。Agent 工具 `import_page { section?, pageId? }`（只在落地页搭建里） |
| GET / POST / PUT | /design-specs、/design-specs/:id、/design-specs/:id/parse、/design-specs/:id/restore、/landing-pages/:id/design-spec | 设计规范资产（`design_spec`，设计 2026-11-19 §4；`server/design-spec/{service,parse,landing}.ts`，契约 `shared/design-spec/api.ts`，字段与校验 `shared/design-spec/schema.ts`，主题映射 `shared/design-spec/theme.ts`）。**GET /design-specs** → `{ specs, latestId }`（调用人看得到的，最近改过的在前；`latestId` = 新建落地页不选时用的那套）。**POST /design-specs** `{ mode: "blank" \| "url" \| "file", url?, fileName?, text?, imageAssetIds?, name?, parentId? }` → 201 规范：`url` / `file` 立即进解析中（后台任务 `design_spec_parse`，worker 认领；官网经 safeFetch 取 HTML 与最多 8 个外链样式表、jsdom 统计颜色 / 字体 / Logo 候选，`completeOnce` 生成后服务端再校验：hex 只取自候选、占比合计 100、最多 8 色、字体只取自候选、Logo 地址逐字取自候选并存成图片资产；品牌手册的 PDF 文字由浏览器抽出随请求送来、存对象存储，首页图走图片上传）。**GET /design-specs/:id** → 规范（状态 draft / generating / generated / failed，`version` 资产版本号、`logoUrl`、`usedBy`；解析中但任务已不在的当失败）。**PUT /design-specs/:id** `{ name, data, expectedVersion }`：归一后校验（400 `invalid_spec`，`details.errors` 是 `name_required` / `brand_required` / `allocation`），版本号不对 409 `stale_version`，解析中 409 `spec_parsing`；每次保存存一版。**POST /:id/parse** `{ url? }` → 202（重新解析 / 用官网更新；没有来源 400 `spec_no_source`）。**POST /:id/restore** `{ version, expectedVersion }`（回到某一版 = 用旧内容再存一版）。版本列表、删除、分享、移动走通用资产接口。**POST /landing-pages/:id/design-spec** `{ specId, baseRev }` → `{ rev, ops, label, changed, fonts, designSpec }`：颜色合进主题块（brand-N 按占比、primary、accent = CTA 色；同名覆盖、新的追加、重复套用不改），一笔 ai 修订（可经 `/revisions/:rev/undo` 撤回），页面记下 `settings.designSpecId / designSpecVersion`；字体由编辑器声明。**POST /landing-pages** 多 `designSpecId?`（不给 = 最近的一套，`"none"` = 不用；带着源复制时默认不用），**GET /landing-pages/:id** 多 `designSpec`（`stale` = 规范比套用时新）；**POST /sessions** 的 `build.designSpecId` 给 `module_create` 用。Agent：`search_assets` / `read_reference` 能读设计规范，`module_read` 结构摘要与 `module_create` 结果带页面所用规范的摘要（配色、字体、语气与禁用） |
| GET / POST / PATCH / DELETE | /domains、/domains/:id、/domains/:id/check、/domains/:id/reissue、/domains/:id/restart | 客户自定义域名（资产 `domain`，设计 2026-11-22-domains §3.3–§3.9；`server/domains/{service,jobs,api}.ts`，契约 `shared/domains/api.ts`）。平台没配齐（`CF_SAAS_ZONE_ID` / `CF_SAAS_CNAME_TARGET` / `CF_EDGE_KV_NAMESPACE_ID` + 应用发布）时列表 `enabled: false`、其余 409 `domains_unavailable`。**GET /domains** → `{ enabled, items: [{ id, host, unicode, status, profileAssetId, ptengineReg, lastCheckCode, activeAt, pages, permission, createdAt, checkAt, checkDetail, nextAction, expiresAt, redirectHost, validation }], used, limit, rules: { reserved, allowLocalhost }, edge: { protocol, port }, ptengineApi, canAdd }`（`canAdd` = 调用人能添加域名，编辑者以上）（`used` 不含回收站，`limit` = 20；`rules` 是添加对话框即时校验用的格式规则，与服务端同一份——Kumi 自己的主机名、本地云是否放行 `*.localhost`；`edge` 是客户域名对外的协议与端口（生产恒为 `https:` + 默认端口；本地云跟本地边缘、取自应用发布地址模板，例 `http:` + `8788`），页面地址、canonical、表单允许来源与发布页的完整地址都按它拼（`shared/domains/path.ts` `fullUrl` / `domainOrigin`）；`ptengineApi` = 登记接口开关 `PTENGINE_TRACKING_DOMAINS_API`；资产库的「域名」列表只用这一个接口，不逐个取详情）。资产列表里 Ptengine 档案的摘要多 `domains`（前 20 个采集域名，添加域名时的档案选择器与按域名推荐用）。**POST /domains** `{ host, profileAssetId? }`（编辑者以上；选了档案要对档案有编辑权限）：服务端按公共后缀表规范化（接受整条 URL、Unicode 转 punycode），400 `domain_host_invalid`（`details.reason`：empty / too_long / invalid / ip / localhost / wildcard / port / reserved），409 `domain_taken_kumi`（别的工作空间已证明所有权）/ `domain_exists` / `domain_in_trash` / `domain_limit`；建资产（资产名 = 主机名）与明细，状态 `dns_pending`，排检测任务 `domain_check`（马上跑一次），记审计 → 详情。**GET /domains/:id** → 详情：`records`（TXT `_kumi-verify.<host>` = `kumi-verify=<token>` 与 CNAME → 平台目标，含 DNS 后台里填的 `hostLabel`）、`check: { at, code, detail: { ownership, cname, cnameValue, a, dnsFailed? } }`、`cert: { cfStatus, sslStatus }`、`isApex`、`ownershipAt`、`activeAt`、`profile`、`ptengineReg`、`pages`（看得到的已发布页面与路径）+ `hiddenPages` + `offlinePages`（下线了但还记着这个域名地址的、看得到的页面）、`nextAction`（set_dns / wait / publish / fix_dns / reissue / restart / contact_support / resolve_conflict）、`nextCheckAt`、`expiresAt`（没连上时 7 天到期）。**POST /domains/:id/check**（成员以上、能看到）：同一域名 10 秒一次（跨节点，429 `domain_check_throttled` 带 `retryAfter`；后台正在检测时 409 `domain_busy`、不占名额），在请求里同步检测一次 → 详情（服务出错 502 `domain_service_error`）。**POST /domains/:id/reissue**（编辑权限；只在证书类问题 SSL_FAILED / SSL_EXPIRED / CAA_BLOCKED 时放行：CNAME 类 409 `domain_fix_dns_first`，被封禁 409 `domain_blocked`，其余 409 `domain_reissue_not_needed`）：重新验证，不行就删了重建，回到 `issuing`；服务暂时不通 503 `domain_service_busy`。**GET /domains/:id/path-check?path=&pageId=**（域名 view）→ `{ path, status }`：路径实时检查（规范化后的路径；`available` / `taken` 被别的在线页面占着 / `invalid` / `reserved` / `too_long`），不透露占用的是哪一页，`pageId` 是正在改的那一页（自己占着不算），规则同发布时的 `lp_path_taken`。**POST /domains/:id/redeploy** `{ mode: retry | continue }`（权限同改档案：编辑者以上 + 域名 edit + 所绑档案 edit）：换档案后页面的后台重新部署，失败 / 部分失败从头重试，截断时继续（没有截断的批次 409 `redeploy_nothing`）→ 详情。**POST /domains/:id/restart**（只对 `expired`，否则 409 `domain_not_expired`）：回到 `dns_pending`，7 天重新计时。**PATCH /domains/:id** `{ profileAssetId, confirm? }`（编辑权限 + 原档案与新档案的编辑权限；原档案已删除不要求）：有已发布页面时先 409 `domain_profile_confirm`（`details.pages` / `hidden`），带 `confirm: true` 再改，并在同一事务里排后台重新部署（与代码标签同一任务 `lp_code_redeploy`，任务键 = 域名 id），详情的 `redeploy` 给进度。**DELETE /domains/:id[?takeDownAll=1]**（编辑者以上 + 管理权限 + 对所绑档案的编辑权限，经 `DELETE /assets/:id` 或删目录同样要求；`takeDownAll` 在一个事务里把这些页面标成下线、清掉地址并让路径表 routesRev + 1，提交后同步路径表，旧脚本的墓碑交后台任务 `lp_script_down`（多节点可恢复））：移到回收站；有已发布页面 409 `domain_has_pages`（`details.pages`、`hidden`），`takeDownAll` 先全部下线（有看不到的页面 403 `domain_pages_forbidden`）。进回收站后后台释放自定义主机名、路径表与认领；恢复时重新检测（主机名可能已被别人认领 → `HOSTNAME_TAKEN_KUMI`）、上限照算；彻底删除时还持有主机名就先释放（失败 409 `domain_release_failed`）。档案下还有域名时档案进回收站 409 `profile_has_domains`。没连上的域名 7 天过期；曾连上过或有已发布页面的不过期，转 `attention`。档案与它的域名在同一个目录里一起删时同一批放行（回收站钩子与恢复钩子对称收 `{ batch }`，档案钩子排除本批域名、域名钩子排除本批页面）。通知：`domain_active`（第一次连上，发给添加人）、`domain_attention`、`domain_expired`（发给添加人与所有者），每次状态迁移只发一次。冲突的检测码：主机名已被别的工作空间认领时，后来的那一行不管查到的 TXT 是谁的都直接给 `HOSTNAME_TAKEN_KUMI`（不报 `OWNERSHIP_MISMATCH`）；CNAME 已指向 Kumi、域名服务过了 15 分钟宽限期（`TAKEN_EXTERNAL_AFTER_MS`，从认领 / 重新计时算）仍说没 CNAME 到本区（主机名在别的 SaaS 区生效，例如 Ptengine 落地页）→ 仍是 `issuing`、检测码 `HOSTNAME_TAKEN_EXTERNAL`、`nextAction` = `resolve_conflict`。还没连上过的域名不写路径表（路径表同步 `skipped`，`reason: not_connected`）。状态机与检测节奏见 `server/domains/service.ts` 文件头 |
| PUT / GET | /domains/:id/routing、/domains/:id（validation / records / redirectHost / redirectedFrom / notFoundPage） | 第 1 期整改 C2 / C3 / C4（`docs/superpowers/specs/2026-11-22-native-p1-no-compromise.md`；契约 `shared/domains/api.ts`）。**PUT /domains/:id/routing** `{ redirectHost?: 主机 \| null, notFoundPageId?: 页面 id \| null }`（编辑者以上 + 域名 edit；给了的字段才改，null = 取消）→ 详情；同一事务改行并 routesRev + 1，提交后同步路径表（KV `redirect` / `notFound`）。`redirectHost` 只能是同一工作空间另一个已连接（active）的域名（不在回收站；事务里锁住两行后再查）：跳自己 409 `domain_redirect_self`、目标不合格 409 `domain_redirect_target`；不连跳——目标自己在跳转 409 `domain_redirect_chain`（`details.next`）、已有别的域名跳到这个域名 409 `domain_redirected_here`（`details.from`），因此也不会成环；域名上还有在线页面 409 `domain_has_pages`；设了跳转就清掉 404 页，发布到它 409 `lp_domain_redirects`（`details.redirectHost`），`nextAction` = `redirecting`；目标域名进回收站 / 彻底删除 / 过期释放时跳到它的跳转自动取消。跳转是 301 + `Cache-Control: public, max-age=300`（搜索引擎把收录并到目标，浏览器 5 分钟后重新问——跳转可能取消）。`notFoundPageId` 必须是发布在本域名上的在线页面（要能看到），否则 409 `domain_not_found_page_invalid`；设了跳转的域名 409 `domain_redirects`；页面下线、换域名、进回收站、彻底删除、「全部下线后删除」时自动清空。**C3 预验证**：添加时主机名已经解析到别处（CNAME 指向别处或有 A / AAAA = 正在用的网站）→ `validation: "txt"`：分两步（评审 I-1）：先只给 `verify`（`_kumi-verify`）与 `cname`（`afterCert: true`：证书签好再切），Kumi 的 TXT 通过、认领之后才建自定义主机名（`ssl.method = txt`），这时 `records` 才出现 `cf_ownership`（`_cf-custom-hostname`）与 `ssl`（`_acme-challenge`，再晚几秒）；`pendingRecords` 列出还没出现的（`cf_ownership` / `ssl`）。添加前（`POST /domains` 与 Agent 的 `domain_add` 确认卡共用的检查）就看一次 DNS：主机名已解析到别处时确认卡与添加后第一屏已按 `txt` 给记录（CNAME 带 `afterCert`），不用等第一次检测；这次看到的 DNS 存进 `check.detail`（`check.at` 仍为空）。列表项同样带 `validation`。主域上查到的同一工作空间主域自己的 `_kumi-verify` 值，对子域名不算「值不一致」（www 与根域名都接入时）。不验证所有权不建主机名、不消耗 SaaS 配额。自定义主机名只由持有认领（`domain_claims`）的那一行建 / 删 / 重建（评审 C-1）：没认领的行不记 `cfHostnameId`，被别的工作空间认领时清掉自己的引用；释放、过期、彻底删除、删工作空间、重新签发的删后重建都经同一个入口，只在本行持有认领且没有别的行登记同一主机名时才删。重新签发沿用建主机名时的验证方式（`cfValidation.method`）；状态 `dns_pending` →（Kumi TXT 通过、认领）`issuing`（检测码 `CF_OWNERSHIP_PENDING` → `SSL_TXT_PENDING`，`nextAction` = `set_dns`）→ 主机名与证书都生效但 CNAME 还没指向 Kumi `cert_ready`（检测码 `CNAME_SWITCH_PENDING`，`nextAction` = `switch_cname`，7 天从这时重新计时，通知 `domain_cert_ready` 一次，此前不写路径表）→ CNAME 指向 Kumi（或根域拉平后解析到 CNAME 目标的地址）`active`。主机名在客户自己的 Cloudflare 区里（官方：预验证不支持）→ 自动改 http 验证，检测码 `PREVALIDATION_UNSUPPORTED`（直接切 CNAME）。提前签发途中客户已经把 CNAME 切到 Kumi（还在 `issuing`、证书 TXT 没加）→ 证书改 http 验证（`validation` 变 `http`），切过来后自动签好，不再等证书 TXT。新子域名（没有记录）照旧 `validation: "http"`：Kumi TXT + CNAME 两条。7 天过期对 `dns_pending` / `issuing` / `cert_ready` 都算。主机名被删后按名重建：已连接 / 需要处理的转回 `issuing`（7 天重新计时）并在 10 秒后再检测。 |
| POST / DELETE | /domains/:id/ptengine/recheck、/domains/:id/ptengine/register、POST /domains 与 PATCH /domains/:id 的 `registerPtengine`、DELETE /domains/:id 的 `removeFromProfile` | 域名的 Ptengine 采集登记（计划 Task 6，设计 2026-11-22-domains §3.5、§5，检查点 CP-1 / CP-2 / CP-3；`server/domains/ptengine-reg.ts`）。添加域名、换档案时按库里档案的采集域名算 `ptengineReg`：主机的任一上级域名在档案采集域名里（与 Ptengine SDK 同一口径，`https://` 写法也算）→ `covered`（`ptengineRegDomain` = 命中的那条），没命中 → `needs_action`（`ptengineRegDomain` = 要登记的主域，按公共后缀表），没绑档案 → `none`。详情多 `ptengine { apiEnabled, delayMinutes, settingsUrl, profileStatus, canRegister, removeOption, remindedAt }`（`delayMinutes` 是「通常 N 分钟」的 N，常量 `PTENGINE_REG_DELAY_MIN` = 5）。**POST /domains/:id/ptengine/recheck**（成员以上、能看到域名与档案；同一域名 10 秒一次，跨节点，429 `domain_ptreg_throttled`；没绑档案 409 `domain_no_profile`）：重新取档案的采集域名（开关关：`profilesByPermission`；开关开：`profileTrackingDomains`），经唯一写口 `setProfileDomains` 写回档案并在同一事务里重算这个档案下的域名（只收比库里那份读得晚的列表：并发两次检查时后返回的旧列表写不进，按旧列表算的结论也写不进；Kumi 登记过的也照列表算：Ptengine 那边删掉了这个主域就退回 `needs_action`、清掉 `ptengineRegisteredAt` 并重新计时提醒）；登记 / 移除返回的列表、重复导入与重新连接读到的列表也经这个写口→ 详情 + `recheck { result: covered \| not_found \| reconnect \| not_visible, domain, seen, message }`，`message` 按请求语言写好，只说「Ptengine 档案设置里看到了 / 还没看到」，不承诺一定在采集；Ptengine 不认凭证时档案标需要重新连接并通知管理者。**POST /domains/:id/ptengine/register** `{ confirm: true }`（手动登记 / 重试登记）与添加 / 换档案时的 `registerPtengine: true`：开关 `PTENGINE_TRACKING_DOMAINS_API` 关着时 409 `ptengine_reg_unavailable`（添加 / 换档案时勾了也只记 `needs_action`），任何路径都不调用写接口；打开后是「服务端内部写」：编辑者以上 + 对档案有编辑权限（403）+ 明确勾选（400 `ptengine_reg_confirm_required`）+ 审计 `domain.ptengine_register`（Kumi 用户、档案、sid、主域、请求、结果），正文不收 sid（服务端只用档案自己的）；只在 `needs_action` / `failed` 时可登记（否则 409 `ptengine_reg_not_needed`），同一域名 10 秒一次；结果 `covered` + `ptengineRegisteredAt`（Kumi 登记的；Ptengine 说本来就覆盖时只有 `covered`）/ `failed`（域名照常可用，可重试）；覆盖状态 `ptengineReg` 只有 none / covered / needs_action / failed，「是不是 Kumi 登记的」看详情的 `ptengineRegisteredAt`。**DELETE /domains/:id?removeFromProfile=1**：删除后再从档案移除 `ptengineRegDomain`，只在开关开、Kumi 登记的（`ptengineRegisteredAt` 有值且仍 `covered`）、工作空间里（含回收站）没有同主域的别的域名时可选（`ptengine.removeOption`，否则 409 `ptengine_remove_not_allowed`），默认不移除；结果 `{ ok, ptengineRemove: removed \| failed }`，审计 `domain.ptengine_remove`。添加 / 换档案 24 小时后仍是 `needs_action` 时，`domain_check` 顺带发一次 `domain_ptengine_reg` 通知（`data.domain`，发给添加人与所有者；`ptengineRemindedAt` 条件更新，多节点只发一次）。采集域名接口（`profileTrackingDomains` / `addProfileTrackingDomain` / `removeProfileTrackingDomain`）不进代理白名单，经 `/ptengine/:id/graphql` 一律 403，只能由服务端 `callInternalGraphql` 调用 |
| POST / GET | /landing-pages/:id/publish、/landing-pages/:id/address、/landing-pages/:id/form-origins | 落地页发布到客户自定义域名（计划 Task 5，设计 2026-11-22-domains §3.3、§3.5–§3.7；`server/landing-pages/publish.ts`，契约 `shared/landing-pages/api.ts` 的 `LandingPagePublishResult` / `LandingPageFormOrigins`）。**POST /publish** 多收 `{ domainId?, path? }`：`domainId` 是域名资产 id = 发到 `https://<host><path>/`（path 规范化：补开头的 /、去结尾的 /，根路径存 `/`；不给 path 时同一域名沿用原路径、换域名用根路径），`null` = 回到 Kumi 默认地址，不给 = 照页面记着的地址（不在域名上的页面与原来逐字节一致）。发到域名只要求平台配齐自定义域名（`platformDomainsConfig`），不看工作空间的应用发布开关；页面是按页面 id 稳定的 `lpp-<hex>` 脚本（与应用发布地址同一个），canonical / og:url 用客户地址（自填的 canonical 优先）；域名绑了 Ptengine 档案就在 `<head>` 最前面注入档案的追踪代码（代码标签里已有同一 sid 的不注入；档案需要重新连接时照样注入），代码标签改了 / 域名换档案后的重新部署走同一条路。结果多 `domain { id, host, path }`、`routes`（路径表 `synced` 已生效 / `queued` 撞上 KV 限流或不通，已排 `domain_sync` 稍后写好——界面说「稍后生效」，不报错 / `skipped`）、`routesRetryAt`、`tracking`（`injected` / `code_tag` / `none`）。权限：页面 edit + 域名至少 view（看不到 404）。错误：平台没配齐 409 `domains_unavailable`；域名不是已连接（`dns_pending` / `issuing` / `attention` 含被封禁 / `expired`）409 `lp_domain_not_ready`（`details.status`），在回收站 404；路径非法 / 保留首段（`__kumi`、`.well-known`）/ 超长 400 `lp_path_invalid`（`details.reason`：`invalid` / `reserved` / `too_long`）；被别的在线页面占用 409 `lp_path_taken`（下线的页面只是记着地址，别人要用时让出；并发时唯一索引 `(domainId, path)` 兜底）；每个域名最多 500 个在线页面 409 `lp_domain_full`（写库事务里锁住域名行后再数一次，并发不会超）。域名状态：新地址要已连接；页面原址重发（已发布发新版本、改 slug、下线页恢复上线回原址）时「需要处理」也放行（被封禁 `HOSTNAME_BLOCKED` 除外），结果带 `domainStatus { status: "attention", code }`，确认卡多一行「已发布，但域名需要处理，访客暂时可能打不开」；写库事务里再复查域名没进回收站、状态仍能发布（pg 锁域名行）。写库后域名换了档案（部署时用的追踪代码过时）会再重新部署一次；提交后的路径表同步出任何错都改排 `domain_sync`、返回 `queued`；页面记着的域名已不在时重新部署 409 `lp_domain_missing`（不退回应用发布地址）。改 slug 只换应用发布地址的映射（边缘 KV `alias:<新>` → 同一个脚本、删 `alias:<旧>`，旧的应用发布地址随之 404；各地缓存最多 1 分钟才生效，释放的旧 slug 冷却 60 秒内别的页面拿不走，409 `slug_cooling`，`details.retryAfter` = 冷却还剩的秒数，发布页就地倒计时）：发在客户域名上的不重新部署、路径表不变；发在应用发布地址上的按新地址把线上那一版重新部署到同一个脚本（canonical 跟上）。页面在客户域名上时边缘 KV `script:<脚本>` 让应用发布地址 301 到客户地址（保留子路径与查询串；带 `Cache-Control: public, max-age=300`，页面换回应用发布地址时浏览器 5 分钟内跟上）；工作空间关了「应用发布」时这些页面的应用发布地址 404（后台任务 `lp_alias_sweep` 增删映射），客户域名照常；下线、离开域名、进回收站、彻底删除时对应的键删掉。原址判断要求页面在线或发布过（从没发布过的草稿记着的地址不算原址）；确认卡在页面记着域名时就走同一套校验（域名不在也给阻止项）。确认卡（`publishPreview`）复用同一套地址校验，不满足时给阻止项。写库在同一事务里改 `landing_pages.domainId / path / publishedUrl` 并让涉及的域名 `routesRev + 1`，提交后 `syncDomainRoutes`；每次发布写 `landing_page_versions.publishedAt`。**POST /address** `{ slug }` 或 `{ domainId, path? }`（两者给且只给一种，否则 400 `invalid_address`）→ 页面记录（多 `domain`），发到了新地址时另带 `publish`（同上）：没发布过只记下地址；已发布的把线上那一版发过去，原来在 `/s/<slug>/` 的（含图片、字体、图标）301 到客户地址（带查询串，缓存 5 分钟），原来在别的域名 / 路径的旧路由删掉，回到 Kumi 默认地址时删路由（工作空间没开应用发布时边缘脚本写墓碑）。**下线**删路由、写墓碑，页面记着的地址保留（恢复上线回到原地址）；**进回收站**清掉地址（路径表由 `domain_sync` 在提交后写），**彻底删除**先下线再删路由；域名进回收站 / 彻底删除时清掉下线页面记着的这个域名上的地址。页面记录（GET /landing-pages/:id）多 `domain { id, host, path } \| null`，`planned` 按记着的地址，`kumi { host, url }` 是不在客户域名上时的地址（发布页「换回 Kumi 地址」写完整网址）。**GET /form-origins?domainId=** → `{ origin, forms: [{ id, name, allowedOrigins, allowed, canEdit }] }`：页面（草稿 + 线上那一版）里内嵌的 Kumi 表单设了「允许的来源」却不含 `https://<host>` 的会挡住提交（只列设了允许来源、看得到的表单；`domainId` 不给 = 页面记着的域名，都没有时 `origin: null`）；一键加入用 **POST /forms/:id/allowed-origins** `{ origin }` → `{ allowedOrigins }`（权限同改设置；服务端按读到的设置原文条件写、并发改动重读再追加，不整份覆盖；已有同一来源不动；网址不对 400 `invalid_origin`，连续冲突 409 `form_settings_busy`）。Agent 的 `module_publish` 确认卡（`publishPreview`）在页面记着客户域名时写明发到哪个域名、旧地址怎么处理（/s/ 301 / 旧地址下线）、装哪个档案的追踪代码。本体「落地页」对象多 `domain`（客户域名）、`ptengine_profile`（所属档案名），`host` 多一个取值 `domain` |
| GET / POST | /admin/measure-probe、/admin/measure-probe/run | 平台管理 · 离线沙箱出口自检（平台管理员；`server/landing-pages/measure-probe.ts`，显示在「域名健康」页）：→ `{ configured, writeEnabled, maxAgeMs, probe: { ok, at, checks: [{ name: https_example \| http_ip \| udp_dns \| metadata, blocked, detail }], error } \| null, problem }`。**POST /run** 在离线沙箱里直接试四条出口（外网 https、直连 IP、UDP 53、云实例元数据），全部被挡住才 `ok`，结果存库（`system_meta`）；没开通执行服务 409 `sandbox_unconfigured`。区块坐标测量前最近一次没通过或超过 24 小时会先补测，仍不通过就拒绝测量（`measure_unavailable`） |
| （后台）+ POST | 落地页发布 / 改地址 / 重新部署之后；/landing-pages/:id/block-config/takeover | Ptengine 区块配置（计划 Task 12 与评审修正、检查点 CP-4；`server/landing-pages/blocks.ts`、`block-measure.ts`、`server/integrations/ptengine/blocks.ts`）。成品里每个顶层区块（从 `<body>` 穿过普通包裹层，与导入网页同一规则）带 `data-pt-block="<块 id>"`（= `data-pt-id`）；存版本时区块清单 `{ v: 1, blocks: [{ id, name, selector, section }] }` 进对象存储（`landing_page_versions.blocksSha`；`name` = `data-pt-name` > 企划段落 > 第一个 h1–h3 > `#序号`，页内唯一，`section` 来自做成页面时记下的 `settings.plan.sections`）。发布、改地址、域名换档案后的重新部署都排后台任务 `lp_block_config`（键 = 页面 id，不阻塞、不进发布结果），状态在 `landing_page_block_configs`。开关 `PTENGINE_BLOCK_CONFIG_WRITE` 默认关：只算区块清单（`computed`），不测坐标、不调 Ptengine。打开后：以发布人的身份（编辑者以上 + 档案 edit，否则 `denied`；不收 API Key），先在执行服务的离线沙箱里用 Chromium 量 PC 1440 / 手机 375 的坐标（`block-measure.ts`：worker 准备资源包——成品与 Kumi 表单的公开资源、响应头照线上——交给桥接 Worker 的 `MeasureSandbox`（`enableInternet: false`、不带凭据、实例规格限内存）跑 `measure/runner.mjs`，读回坐标、销毁沙箱；页面脚本受控执行，浏览器层出口另外全关；全集群名额 `MEASURE_CONCURRENCY`，拿不到就推迟重排；连续 3 次超时 / 崩溃落 `failed`（`measure_timeout` / `measure_crash`）并审计；执行服务没开通或不支持离线沙箱 → `failed` / `measure_unavailable`，见 DEPLOY.md「区块坐标测量」），再写 Ptengine page-analysis：`getSlpoConfigs`（档案自己的 sid、不带 blockScreenshot）→ 没有配置时 `createSlpoConfig`（只建索引）→ `updateSlpoConfig({ id, name, blocks })` 整份覆盖（每块 `{ name, yStart, yEnd, elements: [{ selector, content, bottom }] }`，返回 true 才算写成）→ `written` + 审计 `landing_page.block_config`。地址上已有不是 Kumi 写的区块（块的 elements 里没有 `[data-pt-block]` 选择器）→ `conflict`，一份都不写；**POST /landing-pages/:id/block-config/takeover** `{ confirm: true }`（页面 edit、编辑者以上、档案 edit，不收 API Key）在 `conflict` 时记下接管（`takeoverBy` / `takeoverAt`，审计 `landing_page.block_config_takeover`）并排一次写入（整份覆盖），不在冲突时原样返回 `{ status }`。**POST /landing-pages/:id/block-config/keep** `{ keep: boolean }`（权限同接管）在 `conflict` 时记下 / 撤回「保留」原有配置（`keptBy` / `keptAt`，迁移 1758000082800；审计 `landing_page.block_config_keep`，`detail.keep`）：保留期间后台任务不测量、不写入（状态跟到新版本、仍是 `conflict`），接管、写成、换地址 / 档案时清掉；分析状态里是 `kept: { by, at }`，动作只剩 `takeover_blocks`；不在冲突时原样返回 `{ status }`。只有最终结论落库与审计：Ptengine 5xx / 限流、测量超时抛出交给定时任务退避重试。输入摘要没变且已写成 / 冲突待定时不再测、不再写。页面换档案 / 地址、下线、离开域名、彻底删除后，旧地址上 Kumi 写的块由 `lp_block_cleanup` 用 `deletePageAnalysisBE` 删掉（别人配的不动；地址又被别的 Kumi 页面用上时不删），审计 `landing_page.block_config_cleanup`。这几个接口与 `getLpoConfigs` / `getSlpoConfigs` 不在代理白名单（`/ptengine/:id/graphql` 一律 403：读接口带 blockScreenshot 时 Ptengine 会截图并回写库），`callInternalGraphql` 只收逐字一致的文档、正文只收区块配置字段与 Kumi 区块选择器 |
| GET / POST | /landing-pages/:id/analysis、/landing-pages/:id/analysis/recheck、/landing-pages/:id/block-metrics、/landing-pages/:id/block-config/retry、/landing-pages/:id/heatmap-link | 落地页的 Ptengine 分析状态与区块数据（计划 Task 13，检查点 CP-3 / CP-4 / CP-5；`server/landing-pages/block-metrics.ts`，类型 `shared/landing-pages/block-metrics.ts`）。**GET /analysis** → `AnalysisState`（对页面 view）：`state` 按优先级取第一个成立的——`not_published` / `kumi_address` / `domain_issue` / `no_profile` / `no_access`（看不到域名所属的档案）/ `reconnect` / `awaiting_registration` / `v5_not_enabled` / `blocks_pending`（`pending` = 后台正在写，否则给 `retry_blocks`）/ `blocks_waiting_ptengine`（写区块配置的开关没开）/ `blocks_conflict` / `blocks_denied` / `blocks_failed`（`reason`：`measure_timeout` / `measure_crash` / `measure_unavailable` / `SAVE_REJECTED` / `reconnect` …）/ `collecting`（写进去不到 `BLOCK_DATA_DELAY_MIN` = 30 分钟，`readyAt`）/ `ready`；`level` = 此刻能取到的数（`none` / `page` / `blocks`）；`actions` 第一个是主按钮，每个带 `allowed`（调用者能不能做）、不能做时 `contact.name`（该找谁）、`api`（POST 路径）或 `href`（Ptengine）；另有 `version` / `url` / `publishedAt` / `draftChanged` / `domain` / `profile`（看不到时 null）/ `blocks`；`domain.id` 只给对域名有 view 的人（打开域名 / 重新检查登记按域名 view 给 `allowed`，不能做时找域名所有者；看不到档案时找页面所有者或工作空间所有者）。档案取法：页面 → 域名 → 档案 sid；Ptengine 里放着线上这一版的配置（`writtenVersion`）时即使最近一次写入没成也给区块级。**POST /analysis/recheck** `{}`（对页面与档案 view）：在 `v5_not_enabled` 时只读探测一次新版分析开通情况并写回档案，同一档案每分钟一次（跨节点，429 `lp_v5_recheck_throttled`）；返回 `AnalysisState`。**GET /block-metrics?device=pc\|phone[&range=since_version\|7d\|30d\|custom&from=&to=][&version=][&goal=][&fresh=1]** → `BlockMetricsResult`（对页面 view；状态取不到数或看不到档案时 `level: none` 并带状态，不报错）：服务端用档案的连接凭证调 Ptengine data-query（`page_block_metrics` 按块名返回，用写进去的配置快照对回 `data-pt-block`；`page_insight` 给页面级，全部设备）；时间默认这一版 `publishedAt` 那天到今天（档案时区，只到日，两端都含），`range.spansVersions` = 起点早于上线日；每块 `status`（`ok` / `low_sample` 曝光 < 100 / `no_data` / `not_tracked`）、`isNew`、`metrics`（曝光、曝光率、平均停留秒、流失、流失率、选了 `goal` 时的转化率）、`previous`；`average`（全页平均，停留按曝光加权）、`page`、`previous`（上一版：页面级按它在线的日期实时取，区块级用改版写入新配置前冻结的 `landing_page_versions.blockMetricsSha`；上一版不在现在这个地址（`liveUrl`）时都不给；跨两天以上时结束日取这一版上线前一天，否则 `overlap: true`）、`draftChanged`、`insufficient`、`fetchedAt`；区块配置不是 written 或块名对不上时 `level: page`，`fallback` 写原因（状态名 / `no_config` Ptengine 里没有区块配置 / `unmatched` 有配置但块名对不上 / `frozen_missing`）。`version` = 以前上线过的版本时只用冻结的区块数据与它在线的日期（`range` 只能省略）。不收别的参数（`sid` 之类 400：站点从页面推，调用方不能指定）；400 `invalid_range` / `invalid_goal`（格式不对，或 Ptengine 在 warnings 里列出认不出这个编号）/ `invalid_version`；档案标着未开通且上次检查超过 `V5_RECHECK_STALE_MIN`（30）分钟时先顺带只读探测；Ptengine 出错 502 / 429 `ptengine_query_failed`。取数时发现没开通新版分析 → 记到档案（`v5Status`）并返回 `v5_not_enabled`；凭证被拒 → 档案标需要重新连接并返回 `reconnect`。同参数缓存 5 分钟（键不含调用者），`fresh=1` 让所有节点一起丢掉这页的缓存（跨节点失效通道 `live-scope`）；走 Ptengine 代理的共享限流与在途名额。**POST /block-config/retry** `{}`（登录、编辑者以上、页面与档案都 edit，不收 API Key）：在 `blocks_denied` / `blocks_failed` / 需要触发的 `blocks_pending` 时以调用者身份重排 `lp_block_config`，其余原样返回状态；返回 `AnalysisState`。**POST /heatmap-link** `{ device: pc \| phone }` → `HeatmapLink { url, device, from, to }`（计划 Task 14，`server/landing-pages/heatmap.ts`；开关 `PTENGINE_HEATMAP_LINK` 关着 409 `ptengine_heatmap_link_off`、不调 Ptengine）：页面级热图深链——照 Ptengine 前端的做法，服务端生成一次性令牌（区域前缀 + md5，前缀按 `PTENGINE_BACKEND_URL` 推或 `PTENGINE_HEATMAP_AREA`），以档案连接凭证经内部写调 `setHeatMapWithToken(input: { token, config })`（点击热图、合并地址、这一版上线那天零点到今天结束、档案时区；Ptengine 往热图缓存表加一行并回原始地址），回 `<原始地址>?ptengine_heatmap_token=…&pt_sid=…&pt_lang=…`。权限按「读」：对页面与档案 view 即可（不改档案设置；令牌就是读这份热图的凭据，看得到档案的人本来就能读热图数据），要登录（不收 API Key），每人每页每分钟 6 次（429 `lp_heatmap_throttled`），审计 `landing_page.heatmap_link`；分析状态 level 为 none（含看不到档案）时 409 `ptengine_heatmap_not_ready`；Ptengine 回错 502 `ptengine_heatmap_failed`（`details.upstream`）。开关开着时分析状态里页面级以上的状态多一个动作 `open_heatmap`（就绪时代替 `open_ptengine`）。内部写白名单：`setHeatMapWithToken` 只收逐字一致的文档与生成的字段（`heatmapLinkInputProblem`），sid 必须是档案自己的（Ptengine 自己不比对） |
| GET / POST | /ptengine/profiles/:id/init、/ptengine/init?ids=、/ptengine/profiles/:id/init/retry、/ptengine/profiles/:id/init/undo | 导入 Ptengine 档案后一键初始化（计划 2026-11-22-ptengine-native Task 10；`server/integrations/ptengine/init.ts`，契约 `shared/ptengine.ts` `PtengineInitView`）。只收登录（API Key 读能看到即可，写 403）。导入（`POST /ptengine/import`）给每个新档案建初始化记录（定时任务 `ptengine_init`，键 = 档案 id）并排后台步骤：自动归属（工作空间里已有、未归属档案、主域与采集域名相同的域名归到这个档案，同一事务排 `lp_code_redeploy` 重新部署其页面）、新版分析探测（只读 `POST /api/v1/data-query`，回 `PROFILE_NOT_AUTHORIZED` 记 `not_enabled`、2xx 正常回答记 `enabled`，其他错误判不出、这一步失败可重试，CP-5；写回 `ptengine_profiles.v5Status` / `v5CheckedAt`）；本体数据包沿用导入时的套包，失败可重试。**GET /init**（能看到档案）→ 清单，全部从库里推导：`connection`、`ontology`（running / ready / review + `changes`（与本体页同一数法）/ later / other + `sourceName` / failed + `error`）、`domain`（off / connected / pending / suggest（`host` = `lp.<主域>`，被占用时 null；`covered` / `regDomain` 按采集域名）/ none）、`assigned[]`（`domainId`、`host`、`undone`、`pages`、`redeploy`）、`assign`、`pages: { onProfile, onKumi }`、`v5: { state: enabled / not_enabled / checking / failed / unchecked, checkedAt, error, enableUrl }`、`startedAt` / `finishedAt`、`canEdit`、`canUndo`。**GET /ptengine/init?ids=a,b**（最多 50 个）→ `{ items }`，每个是清单或 `{ profileId, error }`（看不到的、别的工作空间的只给错误；完成页轮询用这一个请求）。推荐域名是可选项，不计入「需要你」。**POST /init/retry** `{ step: ontology \| assign \| v5 }`（编辑者以上 + 档案编辑权限）：标成待做、马上排给定时任务（另一节点接手也行）→ 清单；撤回过的、或归属后被人在域名详情里解绑的域名，重试归属时都不再归回来（清单照实写「已改回」）。**POST /init/undo** `{ domainId, redo? }`（编辑者以上 + 档案管理权限 + 域名编辑权限）：撤回（`redo` = 撤销撤回）初始化自动归属的域名，先在记录里记下撤回再改域名（没改成就退回），只在域名此刻仍在这个档案（撤回）/ 仍未归属（撤销）时改，页面重新部署 → 清单；不是初始化归属的 404 `ptengine_init_not_assigned`，域名被别处改过 409 `ptengine_init_changed`。初始化记录全部结束后留 30 天（这期间可撤回），彻底删除档案时一起删；不调用 Ptengine 的任何写接口。对话里同一份清单与重试：Agent 工具 `ptengine_init`（见 [CARDS.md](CARDS.md)「在对话里接着完成 Ptengine 档案初始化」） |
| GET / POST / * | /ptengine/login、/ptengine/login/verify、/ptengine/login/profiles、/ptengine/import、/ptengine/profiles/:id、/ptengine/profiles/:id/reconnect、/ptengine/:profileId/graphql、/ptengine/:profileId/rest/* | Ptengine 档案（资产 `ptengine_profile`，设计 2026-11-19 §14、§15；`server/integrations/ptengine/{client,auth,profiles,proxy,source,tool,api}.ts`，契约 `shared/ptengine.ts`）。只收登录（API Key 403）。**POST /ptengine/login** `{ email, password }`（查看者 403；每人 / 每邮箱 10 分钟 10 次，429 `ptengine_login_rate`）：服务端 md5 后调 Ptengine `newPtengineLogin`，密码不落库 → `{ step: "verify", ticket, email }`（开了二次验证）或 `{ step: "pick", ticket, email, area, profiles: [{ sid, name, area, domains, imported? }] }`；`ticket` 是主密钥加密的登录票据（绑定发起人与工作空间，15 分钟）。错误：400 `ptengine_login_failed`（邮箱或密码不对，不区分账号是否存在）/ `ptengine_only_pti`（旧版账号）/ `ptengine_account_inactive`，403 `ptengine_ip_blocked`，502 `ptengine_unavailable`。**POST /ptengine/login/verify** `{ ticket, code }` → pick（400 `ptengine_code_invalid`；错 5 次票据作废）；没过二次验证的票据做什么都是 401 `ptengine_verify_required`，过期 401 `ptengine_login_expired`。**POST /ptengine/import** `{ ticket, sids, parentId? }` → `{ imported, skipped: [{ sid, reason: exists \| trashed \| not_visible, assetId? }], ontology: { status: set \| kept \| none \| failed, sid? }, pack?: { status: ready \| review \| failed, changes? } }`：sid 以服务端重新列出的为准；每个档案建资产（成员可查看；资产摘要 `summary` 是 `{ sid, area, status, domains }`，`domains` 为前 20 个采集域名）并加密存档案连接凭证、排续期任务 `ptengine_renew`；已经导入过的（`exists` / `trashed`）不重复建，但读到的采集域名经 `setProfileDomains` 写回、重算它下面域名的 Ptengine 登记状态；同一工作空间同一 sid 只导入一次；公共本体还没选 Ptengine 站点时选上第一个导入的；公共本体里还没有 Ptengine 的类型时补套数据包（`pack`：ready = 按默认口径发布、能取数，review = 放进草稿、要在本体里确认 `changes` 项后发布，见 ARCHITECTURE「默认本体」）。**GET /ptengine/profiles/:id** → 详情（连接状态与原因、区域、时区、采集域名、追踪代码、凭证到期、导入 / 最近连接、`dependents` 用着它的本体、`canReconnect`、`ptengineUrl`；不含凭证）。**POST /ptengine/profiles/:id/reconnect** `{ ticket }`（管理者）：必须是导入时的同一个 Ptengine 账号（否则 409 `ptengine_account_mismatch`），且这个账号还能看到这个 sid（否则 409 `ptengine_profile_not_visible`），换上新凭证、状态回到已连接、「需要重新连接」的提醒标已读；读到的采集域名经 `setProfileDomains` 写回并重算它下面域名的 Ptengine 登记状态。**代理（本期只读、白名单）** `POST /ptengine/:id/graphql`、`POST /ptengine/:id/rest/<path>`：能看到档案就能读；**没有写**——mutation、白名单外的 REST、非 POST 一律 403 `ptengine_denied`（以后写功能按功能逐项加进白名单，届时要编辑权限 + 确认 + 审计）。白名单（`server/integrations/ptengine/proxy.ts` 的 `READ_GRAPHQL_FIELDS` / `READ_REST`，逐个核对过 backend 源码只读、按入参 sid 取数）：GraphQL 只收一个 `query` 操作，根字段限 `getHeatMapData`、`getHeatMapBaseDetail`、`getCurveData`、`getPtiHeatMapUrlList`、`getPtiHeatMapUrlListByPageGroupId`、`getHomeUrlTerminalDetail`、`getHeatMapPageMetricsReport`、`getHeatMapPageInsightReport`、`listBlockMetricsReport`、`listElementMetricsReport`、`getBaseMetricsBySelectors`、`getDetailByClickSelectors`、`getDetailByAttentionTime`、`listFilter`、`getFilterDictDetail`、`getHeatMapPageConversionConfig`、`getHistoryHeatMapConfigs`、`getHeatmapPrivilege`、`getAiPackageInfo`、`getEventsWithProperties`、`dictData`、`__typename`（区块配置读 `getLpoConfigs` / `getSlpoConfigs` 不经代理：带 `blockScreenshot` 时 Ptengine 会截图并回写库；其余字段逐个核对过没有写副作用。`profilesByPermission` 不经代理：会列出导入账号下没导入的档案，只给服务端导入 / 凭证探测用）；不收块字符串、变量默认值、片段、多个操作（400 `ptengine_graphql_unsupported`）。REST 只收 `POST /api/v1/data-query`、`/api/v1/data-query/{catalog,stream,dispatch}`、`/schema-query/user-list`、`/insight`，正文只收 JSON（415）；页面分析的流式读（`/api/page-analysis/*/stream`）本期不开放（按 summaryId / blockId 取数核对不了归属、消耗 Ptengine AI 额度）。服务端补 `Authorization` / `uid` / `sid` / `ts` / `ptengine-page-path`，调用方只有 `content-type` / `accept` / `accept-language` / `traceid` / `x-request-id` 会转发；请求头、查询串（按 qs 语义：`sid[0]=`、`a[b][profileId]=`、`a.siteId=` 都查）、JSON 正文任意深度、GraphQL 字面量与变量里的站点编号（站点编号类参数直接引用的变量不管叫什么都核对，变量没给也拒绝；字面量里带反斜杠转义的不收）（`sid`、`sids`、`profileId(s)`、`profile_id(s)`、`siteId`、`sourceProfileId`、`targetProfileId`、`masterProfileId`、`virtualProfileId`）必须是这个档案的（403 `ptengine_sid_mismatch`）；正文 ≤ 2MB（413）；到响应头 120 秒；SSE 与非 JSON 原样边收边转（非 JSON、非 SSE 的加 `Content-Security-Policy: sandbox` 与 `Content-Disposition: attachment`），JSON 只缓冲前 4MB 看错误码、更大的照样转发；一律 `Cache-Control: no-store`；凭证失效（正文错误码 `PTX_UNAUTHORIZED` / `UNAUTHENTICATED`；只回 401 或 `PTX_FORBIDDEN` 时先用这份凭证探 `profilesByPermission`，探也被拒才算）→ 档案标需要重新连接、通知管理者、回 409 `ptengine_reconnect`；`PTX_PROFILE_2FA_*` 原样交回并带 `X-Kumi-Ptengine-Notice: profile_2fa`；限流按工作空间与档案、每个工作空间同时在途的请求有上限（共享计数，429 `ptengine_rate_limited` / `ptengine_busy`）。本体的 Ptengine 数据源优先经它取数（`server/ontology/mcp-source.ts`），Agent 只读工具 `ptengine_query`。 |
| GET / POST / PUT | /lp-components、/lp-components/:id、/landing-pages/:id/components?ids= | 落地页组件是资产（设计 §16，`server/landing-pages/components.ts`）：资产 kind `lp_component`（明细 `lp_components`，默认私有，改 = 新资产版本），内容是 v4 库组件目录项 `{ html, css, js, settings（core 的 ComponentSettingSpec[]）, defaultSettings }`。**GET /lp-components?q=** → `{ components: [{ id, name, settings, hasJs, ownerName, updatedAt }] }`（看得到的）；**POST** `{ name, html, css?, js?, settings?, defaultSettings? }` → `{ id }`、**PUT /:id** 同正文 → `{ id, version? }`（编辑者以上；HTML / CSS / JS 各 ≤ 200KB，HTML 单根、不许脚本与事件属性，JS 不许加载外部脚本，设置项按契约校验，否则 400 `invalid_component`）；**GET /:id** 含 `usedBy`（用到它的、你看得到的落地页）。**GET /landing-pages/:id/components?ids=a,b** → `{ entries, missing }`（编辑器 `provideLibraryComponents` 的答复；按调用者可见性，不存在 / 没权限 / 回收站算 missing；内置 `kumi-form` 总在）。保存草稿与发布后按源里的库组件壳重算引用（`landing_page_components`，Kumi 表单组件引用的表单也记）；编译时组件按当时内容展开进成品（重新发布才更新），缺的组件 `COMPONENT_MISSING`、Kumi 表单组件（设置 `form` = 表单资产 id）的表单没发布 `FORM_NOT_PUBLISHED` 都阻止发布；发布时 Kumi 表单换成 `/f/embed.js` 挂载的内嵌表单 |
| GET / PUT | /settings/assistant | 「工作空间设置 → Kumi 助手」（`server/engine/kumi.ts`；仅登录）。**GET** 编辑者及以上可读，返回 `{ settings: { agentId, teamNote, providerId?, model?, disabled: { skills, tools, mcps, integrations }, version, permissions }, catalog: { integrations, mcps, skills, tools: [{ id, name, description }] }, agents: [{ id, name, description }], canEdit, canEditPermissions }`：`permissions` 是规范化过的「权限与执行」`{ approval: ask\|sandbox\|solo, autoApprove, memberAutoApprove, tableWrite, artifactEnabled, interactiveUi, workspaceAssets, memoryWrite, delegate: { mode: all\|some\|none, agentIds }, limits: { maxTurns, timeoutSeconds, approvalTimeoutSeconds, reasoningLevel（含 auto）, parallelSubtasks } }`；`catalog` 按调用者权限列出能开关的项（与 Kumi 有效配置同一套筛选）；`agents` 是委派「指定 Agent」的选项；`canEdit` / `canEditPermissions` 只有所有者为真。**PUT** 只有所有者（其他人 403），body 全部可选：`teamNote`（≤ 4,000 字）、`providerId`（`null` = 跟工作空间默认模型；不存在 400）、`model`、`disabled`（每一类给调用者看得到的项里关掉的那些，看不到的保留原开关）、`baseVersion`（之后别人保存过就 409）、`permissions`（部分字段，与原来的合并后规范化：数字夹到允许范围，`delegate.agentIds` 只收看得到的已发布普通 Agent）。有改动才 `version + 1`，审计 `assistant.settings.update`（改了哪几项；改了权限时带 `permissions` 与 `approval`，改成自动运行时 `soloEnabled: true`）；下一次运行就按新设置解析 |
| GET / PUT | /settings/timezone | 工作空间时区 `{ timezone, canEdit }`（`server/workspace-timezone.ts`）：自动化、自动规则的检查时间、提醒汇总与指标切日期都按它（= 公共本体的时区，没有公共本体时用工作空间记下的，再没有是 UTC）。新建工作空间记下请求头 `x-time-zone`，没带的由所有者第一次 `GET /bootstrap` 补记。`PUT { timezone }` 只有所有者，不认识的时区 400；同时改公共本体的时区，审计 `settings.timezone` |
| GET | /audit?limit=&before=&… | 操作审计（默认 100 条、最多 500），可按动作、操作人等筛选。每条带服务端补好的 `actorName`、`targetName`、`targetKind`、`targetAvailable`：资产（含评审单、自动化）按查看权限给名字；运行记录（`run.*`）的对象是它所在的会话；自动规则（`ontology_rule`）给标题，本体对象（`ontology_object`）给标题属性的值与 `targetType: { name, title }`，两者都带 `targetOntology: { id, layer }` |
| GET | /audit/export.csv?…&tz= | 审计导出 CSV（最多 5 万行） |
| GET / POST | /api-keys | 列出 / 创建 API Key（明文只回一次）：`{ name, role?, agentIds?, expiresInDays? }`。`role` 为 `editor`（默认）/ `member` / `viewer`，按创建者当前角色封顶；`agentIds` 最多 50；`expiresInDays` 不传默认 90 天，传 `null` 长期有效。审计 `apikey.create` |
| DELETE | /api-keys/:id | 吊销；审计 `apikey.revoke` |

## 模型连接

模型连接是 `kind: "provider"` 的配置类资产，增删改走 `/resources`。

| 方法 | 路径 | 用途 |
|---|---|---|
| POST | /providers/test | 测试还没保存的表单配置 `{ id?, name, data, secret? }`，不落库；界面的「测试并保存」先调它（所有者、仅登录）。带 `id` 不带 `secret` 时只有协议、地址、内置服务商都没变才复用已存的 Key，变了 400 要求重填；`id` 是沿用来的连接时 403（改用 `POST /providers/:id/test`） |
| POST | /providers/:id/test | 测试已保存的连接（所有者） |
| GET | /providers/catalog | 内置模型列表：服务商、模型、上下文窗口、价格与能力，用于 `protocol: "builtin"` 的连接（所有者） |
| GET | /providers/openrouter/models | OpenRouter 模型列表 |
| POST | /providers/inherit | 「Kumi 还没有可用的模型」提示里的一键沿用（`server/provider-inherit.ts`，所有者、仅登录）：在当前空间放一条只读引用，指向自己是所有者的另一个空间正在用的默认模型，不复制 Key；当前空间还没有可用的默认模型时设为默认。已经有沿用来的连接时返回它；找不到能沿用的 404。201 `{ id, name }` |
| GET | /providers/copy-sources | 「从其他工作空间复制」的候选（当前空间的所有者）：`[{ workspaceId, workspaceName, providers: [{ id, name, inUse, hasSecret }] }]`，只列他是所有者的其他空间里可复制的连接（不含 Kumi 模型与沿用来的连接；完全相同的副本只列一次）。复制时以来源空间的 `x-workspace-id` 调 `POST /providers/:id/copy`，`workspaceId` 填当前空间 |
| GET | /providers/:id/copy-preview | 复制对话框的预览 `{ credentials: { kinds: ["api_key"] \| [] } }`（只有类别；源空间所有者、仅登录） |
| POST | /providers/:id/copy | `{ workspaceId, confirmCredentials?, makeDefault? }` 复制到调用者管理的另一个工作空间（`server/provider-copy.ts`，规则同 `/integrations/:id/copy`）：仅登录；源和目标都要是所有者（403，不在目标里与不是所有者同一句话）；同一个空间 400；平台托管的「Kumi 模型」400。定义按新建同一套校验（私网地址照样拒绝）。有 API Key 时必须 `confirmCredentials: true`，否则 400 `confirm_credentials`；Key 在服务端解密后重新加密写入，不出现在响应、日志、审计、通知、错误里。重名换成「名称 (2)」。复制后用目标里存好的那一份试连一次。`makeDefault: true` 且试连通过时，目标的默认模型与「Kumi 助手」用的模型都换成它（一个事务）；没通过就不设并在 `notes` 说明。返回 201 `{ id, name, workspaceId, workspaceName, renamed, credentials: { apiKey }, madeDefault, test: { ok: true \| false \| null, message }, notes[] }`。审计：源 `provider.copy_out`；目标 `resource.create`（`copiedFrom`）与 `provider.copy_in`；源空间的其他所有者收到通知 `provider_copied` |

两个测试接口失败时回 400，`error` 是一句人话（指出该检查 API Key / 模型 ID / Base URL 哪一项，不含上游原文），`code: "provider_test_failed"`，`details: { kind, detail? }`：`kind` 为 `auth` / `quota` / `rate` / `busy` / `model` / `gateway` / `timeout` / `network` / `setting` / `status` / `unknown`；`detail` 是上游原文去掉 HTML 标签、脱敏、截到 300 字（界面「查看详情」），完整原文写服务端日志。

`data.baseUrl`（接口地址）只给工作空间所有者：bootstrap、`GET /resources`、`GET /resources/:id` 给其他角色时去掉这个字段（运行时读连接不受影响）。删除连接时把指着它的默认模型与「Kumi 助手」的模型清掉。

## 配置类资产（Agent、工具、MCP、模型连接、记忆、系统集成）

| 方法 | 路径 | 用途 |
|---|---|---|
| GET / POST | /resources | 读取（摘要，与 bootstrap 相同）/ 创建 |
| GET / PUT / DELETE | /resources/:id | 读取（全文）/ 更新 / 彻底删除（需要管理权限；仍被 Agent 引用时 409）。拿摘要（`data._summary`）去 PUT / POST 返回 409 `summary_write`。工具的 `data.skillId`（附带它的技能）新挂上 / 改挂时调用者要能编辑那个技能，否则 403。彻底删除技能时附带的工具以删除人的身份处理：他能管理的一起删，管不了的只摘掉 `skillId` |
| GET | /resources/:id/versions | 修改历史 |
| POST | /resources/:id/rollback | `{ version }` 回滚 |
| POST | /agents/:id/publish | 草稿 → 已发布。有缺项时 400 `publish_blocked` 并列出缺什么；审计 `agent.publish`（仅登录，编辑者以上） |
| POST | /agents/:id/unpublish | 改回草稿；审计 `agent.unpublish`（仅登录，编辑者以上） |
| POST | /agents/:id/auto-approve | `{ tool, enabled }` 把工具加入或移出免确认名单，见下 |

创建格式：`{ "kind": "agent|tool|mcp|memory|provider|integration", "name": "名称", "data": {…}, "secret": "可选密钥" }`。技能必须走上传接口；应用只能经发布产生；本体走 `/ontology` 接口（`/resources` 新建、修改、回滚、删除本体一律 400 `use_ontology_api`）。规则：

- 都需要编辑者以上；模型连接、工具、MCP 只有所有者能建和改；系统集成带 `secret`（工作空间凭据）时只有所有者能写。`POST / PUT` 请求体上限 400 KB。
- Agent 的 `data.status` 由服务端决定：新建一律是 `draft`，新建时传 `status: "ready"` 返回 400 `use_publish`（先创建、再 `POST /agents/:id/publish`，发布要经过发布前检查）；`PUT` 保留原状态，只能经 `/agents/:id/publish|unpublish` 切换。
- 省略 `secret` 表示保持原密钥，传空字符串表示清除。读取只返回 `hasSecret`。
- 返回值带 `assetKind`、`ownerId`、`visibility`、`parentId`、`permission`。看不到的资产一律 404，有查看权限但没有编辑 / 管理权限时 403。
- bootstrap 与 `GET /resources` 是**摘要**（`data._summary: true`）：Agent 不带 `prompt`、图片头像只带 64px 的 `thumb`，技能不带 `body` 与 `digest`，系统集成的每个动作只有 `name / title / method / path / effect / approval`，本体只有层、标识、版本。编辑页要全文时 `GET /resources/:id`。
- 文件资产（`kind: "artifact"`、`data.format: "file"`）的正文只能由服务端存入（Agent 的 `save_asset`、应用的 `assets.write`）：`POST /resources` 新建文件资产 400 `file_asset_server_only`；`PUT` 时 `data.sha` 只能省略或是这个资产当前 / 历史版本里的（否则 400 `file_sha_not_in_history`），`size`、`mimeType`、`entries` 以服务端记下的为准；任何路径登记文件资产时，新出现的 sha 都要是写入者自己存过的正文（否则 400 `file_blob_not_held`）。

Agent 的 `data` 里由服务端约束的字段：

- `memoryWrite`（允许保存记忆）要有 `memoryEnabled`（默认开）：`memoryEnabled: false` 时 `memoryWrite` 存成 `false`（`shared/agent-memory.ts`）。
- `appCreator`（能做应用，默认关）要有 `sandboxTools`（能运行代码、处理文件）：否则存成 `false`（`shared/agent-sandbox.ts`）。它决定内置技能 `app-creator` 与 `publish_app` 工具（还要平台开通执行服务、工作空间开通应用发布）。
- `workspaceAssets`（读取工作空间资产，默认 `true`）：开着时运行带只读、免确认的 `search_assets` / `read_reference` / `query_table`，按运行用户的权限检索、读取页面、文件、消息、数据表、应用、本体（元信息）、对话、目录，每轮用户消息后附一条隐藏的「可能相关的资产」提示；`false` 时只能读用户 @ 的内容。见 [ARCHITECTURE.md](ARCHITECTURE.md)「工作空间资产：按意图检索与读取」。
- `avatar`（可选）：`{ type: "image", data, thumb }`（256px 与 64px 的 `data:image/(png|jpeg|webp);base64,`，服务端按文件头核对类型与宽高，data ≤ 200 KB、thumb ≤ 24 KB，不收 SVG）、`{ type: "emoji", value }` 或 `{ type: "icon", value }`（`shared/agent-avatar.ts` 名单里的图标）；不带就是默认（底色 `color` + 名称首字）。
- `ontology`（绑定的本体，默认 `{ ids: [], actions: [] }`）：`ids` 是本体资产 id（最多 5 个；`"core"` 换成公共本体的 id），新绑定的要调用者能查看，不存在 404，超过上限 400；已经绑定着的只要求还存在（看不到也保留，标在 `hiddenRefs`）。`actions` 是允许执行的本体动作全名（公共本体原名，场景 `slug.name`，最多 30 个）。运行时只用运行者能查看、已发布的本体：系统提示词有一节 `<ontology>` 摘要，工具有 `describe_ontology` / `resolve_entity` / `query_objects` / `compute_metric`（免确认），`actions` 里选上、运行者能编辑的动作各一个 `onto_<全名，点换成下划线>`（要确认，见「本体动作」）。这是「资产只通过 @ 给 Agent」的唯一例外。

**免确认名单**（`POST /agents/:id/auto-approve`）：`enabled: true` 只收存在的工具（`server/engine/grantable-tools.ts`：内置工具、调用者看得到的自定义工具 / 系统集成动作 / MCP 服务、本体动作，或这个 Agent 最近运行的确认卡上出现过的），认不得的 400；撤回不校验。普通 Agent 要编辑者以上，写进 Agent 的 `autoApprove`（最多 40 个）。Kumi 按人生效：写进调用者自己的 `settings.assistant.userAutoApprove[userId]`（成员以上），只放行他自己发起的 Kumi 运行，在任何确认方式上限下都生效；团队记忆、读到外部内容后的记忆写入、自动规则会话、本体动作 `approval.when` 命中仍每次确认。所有者在「权限与执行」关掉「允许成员设置自动执行」（`permissions.memberAutoApprove: false`）时所有人的个人授权都不放行、`enabled: true` 返回 403（撤回照常），名单照存，重新打开恢复。

## 技能与 MCP

| 方法 | 路径 | 用途 |
|---|---|---|
| POST | /skills | `{ filename, base64 }` 上传 `SKILL.md` 或 ZIP |
| GET | /skills/example | 下载示例 SKILL.md |
| GET | /skills/:id/content?path=… | 读技能文件文本 |
| GET | /skills/:id/file?path=… | 下载技能文件 |
| GET | /skills/:id/download | 下载完整技能 ZIP |
| GET | /skills/:id/env | 技能声明的环境变量（`SKILL.md` 的 `metadata.env`，`server/skill-env.ts`）：`{ vars: [{ name, workspace, user }], canEditWorkspace }`，`workspace` / `user` 为 `null` 或 `{ updatedAt, updatedBy: { id, name } }`（`user` 只是调用者自己的）；**从不返回值** |
| PUT | /skills/:id/env/:name | `{ scope: "workspace" \| "user", value }` 写入 / 替换一个值（去掉前后空白，最长 32000 字符，加密存）；`workspace` 要所有者，`user` 成员以上写自己的；只认技能声明过的名字；仅登录；返回同 GET；审计 `skill.env.set` 只记名字与范围 |
| DELETE | /skills/:id/env/:name?scope=workspace\|user | 删除一个值，权限同 PUT；审计 `skill.env.clear` |
| POST | /mcp/:id/discover | 连接 MCP、发现工具（所有者）；成功清掉 / 失败写入这个连接的 `mcp_health` |
| GET | /mcp/health | 本空间里最近一次连不上的 MCP 连接：`{ [mcpId]: { problem: "auth" \| "unreachable", reason, failedAt } }`（连上了就没有这一项；只给调用者看得到的连接） |
| POST | /mcp/:id/authorize | 发起 MCP OAuth，返回授权地址（所有者）；可带 `{ returnTo }`（站内 `#/…`，回调页「回到 Kumi」回到这里） |
| GET | /mcp/oauth/callback | MCP OAuth 回调；结果是回调页（`server/oauth-page.ts`） |
| POST | /oauth/restart | 回调页的「重新连接」（同源表单，`kind`=mcp/integration、`id`、`ws`、`returnTo`）：用同一个发起入口重新拿授权地址，303 跳过去；出错时返回回调页 |

技能脚本第一次带着环境变量执行时要用户确认，同意记在 `skill_env_consents`（变量集合变了要重新确认）。

## 系统集成

系统集成是 `kind: "integration"` 的配置类资产：一个外部 HTTP API 的地址、认证方式（`none` / `api_key` / `bearer` / `basic` / `oauth2` / `aws_sigv4`）、可选的额外密钥请求头（`secretHeaders`）和一组动作。定义的结构见 `server/integrations/schema.ts`；增删改走 `/resources`。凭据按 `credentialScope` 存：`workspace` 是工作空间共用一份（所有者填），`user` 是每人连接自己的账号。

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /integrations/connections | 能看到的每个集成的连接状态；成功取过数的带 `lastUsedAt`（毫秒，`server/integrations/usage.ts`，同一集成 60 秒内只写一次） |
| GET | /integrations/:id/connection | 一个集成的连接状态；授权码 OAuth 的集成另带 `redirectUri` |
| PUT | /integrations/:id/credentials | `{ scope: "workspace" \| "user", credentials }` 填凭据（工作空间凭据只有所有者能填；仅登录）。`credentials` 按认证方式给 `apiKey` / `token` / `username`+`password` / `clientSecret` / `aws: { accessKeyId, secretAccessKey, sessionToken? }`；没给 `headers` 时保留已有的额外请求头。对话里按标准接入的只读草稿集成（`server/integrations/auto-publish.ts`）：填好后试调用一次，通过就自动发布，返回带 `autoPublished: true`；没通过时带 `autoPublishNote`（人话原因），集成保持草稿 |
| PUT | /integrations/:id/credentials/headers | `{ scope, headers: { 头名: 值 } }` 逐个设置额外请求头，空串清除；只接受定义里声明的头。工作空间凭据的集成、以及每人凭据集成里 `shared: true` 的头是 `workspace`（所有者），其余 `user`（自己）。审计 `integration.credentials.headers` 只记头名（仅登录） |
| DELETE | /integrations/:id/credentials?scope= | 清除凭据（仅登录） |
| PUT | /integrations/:id/oauth-app | `{ clientId, clientSecret? }` 登记 OAuth 应用；换 `clientId` 会清掉已有凭据（所有者，仅登录）。客户端凭据（`client_credentials`）的集成带了 `clientSecret` 时立即换一次访问令牌：成功返回 `connected: true`；令牌地址拒绝时 409 `integration_not_connected`（连接状态 `needsReauth: true`），连不上或 5xx 时 502 |
| POST | /integrations/:id/oauth/start | `{ scope, returnTo? }` 发起授权，返回 `{ authorizeUrl }`（PKCE，state 10 分钟有效；没登记 Client ID 时 409 `integration_setup_required`；客户端凭据的集成 400） |
| GET | /integrations/oauth/callback | OAuth 回调；地址是 `KUMI_PUBLIC_URL`（没配时按请求的 Host）加 `/api/integrations/oauth/callback` |
| POST | /integrations/:id/setup-request | 非所有者请所有者完成设置（站内通知，未读期间不重复发） |
| POST | /integrations/:id/test | `{ action, input, confirm? }` 试调用一个动作，返回 `{ ok, status, data, truncated }`；写操作要编辑者以上并带 `confirm: true` |
| GET | /integrations/:id/publish-check | 发布前检查：`{ problems, warnings, usage }` |
| POST | /integrations/:id/publish | 草稿 → 已发布；有 `problems` 时 409。审计 `integration.publish` |
| POST | /integrations/:id/unpublish | 改回草稿 |
| GET | /integrations/:id/copy-preview | 复制前的预览（源空间所有者，仅登录）：`{ workspace: { kinds, headers }, user, needsAuthorization }`——会带走哪几类全空间凭据（`api_key` / `token` / `basic` / `client_secret` / `aws` / `headers`，只有类别与请求头个数）、带不带调用者本人的个人连接、目标要不要授权 |
| POST | /integrations/:id/copy | `{ workspaceId, confirmCredentials? }` 复制到调用者管理的另一个工作空间，见下 |

**复制集成**（`POST /integrations/:id/copy`，仅登录）：源和目标都要是所有者（403，不在目标里与不是所有者同一句话）；同一个空间 400；定义按新建同一套校验。带走定义、动作、发布状态、全空间的静态凭据（API Key、token、用户名密码、AWS、Client Secret、额外请求头）与调用者本人的个人凭据（别人的不带）；**OAuth 令牌一律不复制**（授权码模式在目标要重新授权，`test.needsAuthorization: true`）。要带走全空间凭据时必须 `confirmCredentials: true`，否则 400 `confirm_credentials`（`details` 是类别）。凭据在服务端解密后重新加密写入，不出现在响应、日志、审计里。建草稿、写个人凭据、发布在同一个事务里；标识或名称被占用时换成 `slug-2` / `名称 (2)`。源已发布时按发布前检查发布，没过就留草稿并在 `publishProblem` 说明。复制完在目标用第一个不需要参数的读取动作试连一次。返回 201 `{ id, name, slug, workspaceId, workspaceName, renamed, status, publishProblem?, credentials: { workspace, user }, test: { ok, needsAuthorization?, status?, action?, message }, notes[] }`。审计：源 `integration.copy_out`；目标 `resource.create`（`copiedFrom`）、`integration.copy_in` 与试连的 `integration.call`；源空间的其他所有者收到通知 `integration_copied`。

额外请求头与 AWS 签名：

- 定义里 `secretHeaders: [{ name, description?, required?, shared? }]`（最多 10 个）。`name` 只能是字母、数字和 `-`，大小写不敏感地唯一；不能是 `Authorization`、`Proxy-Authorization`、`Host`、`Cookie`、`Connection`、`Content-Length`、`Content-Type`、`Transfer-Encoding` 等或 `X-Amz-*`，不能和 `headers` 或 API Key 的头重名。`required` 默认 true。固定的 `headers` 里出现名字像密钥的头时 400，提示改用 `secretHeaders`。
- `auth: { type: "aws_sigv4", aws: { region, service } }`：基础地址是 `<服务>.<区域>.amazonaws.com` 时区域必须一致。每次调用签 `X-Amz-Date`、`X-Amz-Security-Token`（有 Session Token 时）、`Authorization`；S3 另带 `X-Amz-Content-Sha256`。
- 声明了额外请求头时连接状态多两项：`headers: { 头名: 是否已填 }`（只有是否）、`authorized`（主认证齐了没有）；`connected` 要求必填的头也填了。必填的头没填时调用 409 `integration_not_connected`，说明里带头名。

OAuth 2.0 的选项（`auth.oauth`）：

- `grantType`：`authorization_code`（默认，PKCE）或 `client_credentials`（用 Client ID 与工作空间凭据里的 `clientSecret` 直接向 `tokenUrl` 换访问令牌，例如 Shopify 开发者后台的应用）。客户端凭据不需要 `authorizeUrl`，只能 `credentialScope: "workspace"`；`scopes` 不为空时换令牌带 `scope` 参数。引擎在没有令牌或令牌 60 秒内过期时换新的（并发调用只换一次，多实例靠凭据行锁串行），平台返回 401 时重换一次再试一次；令牌地址 4xx（429 除外）标记 `needsReauth`、调用 409，5xx / 429 / 连不上 502、不标记。
- `tokenHeader` / `tokenPrefix`：访问令牌放进哪个请求头、带什么前缀。都不填是 `Authorization: Bearer <令牌>`；只填 `tokenHeader` 时不带前缀；`tokenPrefix: ""` 表示不带前缀。例如 Shopify：`tokenHeader: "X-Shopify-Access-Token", tokenPrefix: ""`。`tokenHeader` 不能是 `Authorization` 以外的保留头，不能和 `headers`、`secretHeaders` 重名；`tokenPrefix` 是一个词（字母、数字、`_`、`-`，最多 40 个字符）。

确认与审计（Agent、应用、本体动作三条调用路径一致）：

- **确认**：Agent 工具按 `approval ?? effect === "write"`；应用的 `kumi.integrations.call` 对写动作按 `approval ?? true`（读动作在应用里不确认）——第一次 `POST /apps/:ref/invoke` 返回 `{ confirm }`，Kumi 页面弹确认卡（与 Agent 同一套预览），使用者允许后带 `confirmed: true` 再发才执行；工具后端（可写应用令牌）的调用不再确认；试调用的写操作要带 `confirm: true`。
- **审计 `integration.call`**：Agent 工具（含接入数据时的 `test_integration`——它也认 Ptengine 档案 / MCP 连接作为来源的 id，即 `list_sources`、`apply_platform_pack` 交给模型的 `integration.id`：按来源同一条路试调（档案经代理）并回样本，要不要确认按来源自己的动作定义判，档案的读动作不出确认卡）与应用调**写动作**时，成功、平台非 2xx、抛错都记一条：操作人、集成、`action`、`status`（抛错时 `null`）、`ok`、失败时的 `code` / `error`、`input`（经工作空间脱敏器；超过 4000 字时截断并带 `inputTruncated: true`）、来源 `via: "agent"`（`agentId`、`sessionId`、`runId`）/ `"app"`（`app`）/ `"ontology"`（`ontologyAction`、`origin`：`agent` / `automation:<id>` / `app:<ref>` / `review:<id>`）。读动作不记；集成页的试调用每次都记，预览查数记 `preview: true`。

固定参数：动作参数 schema 里写了 `const` 的参数（含嵌套对象里的），每次调用一律按 `const` 发出，调用方传的值被覆盖（`server/integrations/schema.ts` 的 `applyConstInputs`）。Shopify 的读动作靠它把 GraphQL 查询固定住，不能借读动作发 mutation。

标准动作（给本体用）：Meta 广告、Google Ads、Shopify、GA4 的集成由 Kumi 在接入数据的搭建模式里按固定的动作名、路径和参数建（`list_ad_accounts` / `list_campaigns` / `get_insights`；`list_accessible_customers` / `search`；`get_shop` / `list_orders` / `list_customers` / `list_products` / `list_product_variants` / `get_product_inventory` / `count_orders`；`run_report`；Shopify 的商品、库存几项可选）。本体的数据包（`server/ontology/packs/`，[ARCHITECTURE.md](ARCHITECTURE.md)「平台数据包」）只引用这些名字，按地址与动作指纹认出集成属于哪个平台（不看集成名）。约定的唯一出处是 `shared/ontology/standard-actions.ts`，写法见内置技能 integration-creator 的 `references/`。

不能发布的情况：没有动作；OAuth 没登记 Client ID；工作空间凭据还没填（客户端凭据：Client Secret 没填或被令牌地址拒绝）；每人连接的集成还没有人连接过；必填的额外请求头还没填。从没试调用成功过只给警告。草稿集成可以放进专用 Agent 的范围，但不产生工具（Kumi 只用已发布的）；应用调用草稿集成返回 409。没连接时调用返回 409 `integration_not_connected`。

## 本体

本体（[设计](superpowers/specs/2026-10-10-ontology-design.md)）是 `kind: "ontology"` 的配置类资产：每个工作空间一个公共本体（第一次打开时自动建，归工作空间所有者）加任意多个场景。定义的草稿、发布、回滚只走下面的接口（`server/ontology/routes.ts` 及同目录的 `*-routes.ts`、`change-review.ts`、`compare.ts`）；通用的 `/resources` 写本体一律 400 `use_ontology_api`。`:id` 是本体资产 id，也可以写 `core`。

**定义与发布**

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /ontology | 总览：`{ core, coreTrashed, scenarios }`。`core` 没有时自动建一个空的；公共本体在回收站里时 `core: null`、`coreTrashed: { id, name, deletedAt }`。每项是摘要 `{ id, name, description, ownerId, layer, slug, v, dirty, types, metrics, actions, uses, publishedAt, updatedAt, permission }` |
| GET | /ontology/search-index | ⌘K 的本体索引（只读，不补建公共本体）：`{ ontologies: [{ id, name, layer, description }], types: [{ ontologyId, ontologyName, layer, name, title, synonyms, description }], metrics: [同 types] }`。类型与指标取已发布的定义，没发布过的草稿只给能编辑的人；界面用共用匹配函数在本地匹配 |
| POST | /ontology/scenarios | `{ name, slug, description?, uses? }` 新建场景（编辑者以上）。`slug` 小写字母开头、2–24 个字、不能是 `core`，工作空间内唯一（回收站里的也算，重复 409）；`uses` 只能是公共本体已发布的类型。套餐上限 402。审计 `ontology.scenario.create` |
| GET | /ontology/:id | `{ id, name, description, ownerId, updatedAt, permission, data, canEdit, canPublish, counts, boundAgents, core }`。`data` 是 `OntologyAssetData`（`layer, slug, draft, published, v, draftHash, publishedHash, settings, publishedAt`）；`counts` 是草稿里的类型 / 关系 / 验证规则 / 指标 / 动作数和对象数；`boundAgents` 是范围里有这套本体、你看得到的专用 Agent（界面叫「限定使用它的 Agent」，不含 Kumi）；场景的 `core` 是引用的公共本体与它的已发布版本 |
| PATCH | /ontology/:id | `{ name?, description?, settings?, ownerId? }`。名称、说明、设置要编辑权限；`settings` 与现有设置合并（时区要认识，币种三位大写字母；`weekStart` 是 `monday`（默认）或 `sunday`；`values` 是来源参数 `setting.*`，给了就整组替换），保存后立即生效，不改草稿、发布状态与版本，场景用公共本体的设置；改 `piiAccess`（能查看个人信息的人）只有工作空间所有者，审计 `ontology.pii_access`；`ownerId` 转移场景所有者（原负责人保留编辑权限），公共本体不能转移（400） |
| DELETE | /ontology/:id | 删除进回收站（30 天，要能管理）：场景的对象、关系立即进入删除，扩展值删除；公共本体要先删掉全部场景（否则 409）。审计 `ontology.scenario.delete` / `ontology.delete`。恢复、彻底删除走资产库（`POST /assets/:id/restore`、`DELETE /assets/:id?purge=1`） |
| PUT | /ontology/:id/draft | `{ definition? \| changes?, expectedDraftHash }` 保存草稿（编辑权限）：整份定义，或一组变更（`ChangeOp`；`kind: "setting"` 的改设置）。草稿可以暂时不合法（发布时检查），只要求形状对：不对 400 `invalid_definition`（`details.issues`）；变更对不上定义 400 `change_conflict`；最大 2 MB。`expectedDraftHash` 不是当前值 409 `conflict`（`details.draftHash`）。返回同 `GET /ontology/:id`，另带 `changes` |
| POST | /ontology/:id/import | `{ definition, expectedDraftHash? }` 导入整份定义成为草稿，返回差异；原草稿的构建进度、画像、评审结论在导入的定义里没有时保留。审计 `ontology.import` |
| GET | /ontology/:id/export?v= | 导出：不带 `v` 是当前草稿，带 `v` 是那个已发布版本（没有 404）。`{ format: "kumi.ontology/1", name, layer, slug, v, definitionHash, definition }`，不含构建进度、画像、评审结论；导出的再导入草稿哈希不变 |
| GET | /ontology/:id/publish-check | 发布前检查（编辑权限，不写库）：`{ ok, problems, warnings, v, draftHash, plan }`。`plan`：`changes`（每条带 `class: auto / review / owner`）、`metricVersions`（`{ 指标: { from, to } }`）、`availability`（每个指标能不能算、为什么）、`affectedScenarios`、`affectedAgents`、`needsOwner` |
| POST | /ontology/:id/publish | `{ expectedDraftHash }` 发布：公共本体要能管理，场景要能编辑（否则 403）。有问题 409 `publish_blocked`（`details.problems` / `details.warnings`）；草稿哈希不对 409 `conflict`；草稿和已发布一样 400。返回同 `GET /ontology/:id`，另带 `v`、`warnings`、`plan`。审计 `ontology.publish`（版本、变更数、口径变了的指标「2 → 3」） |
| POST | /ontology/:id/rollback | `{ v }` 回滚：把版本 `v` 复制成草稿再发布，版本号继续递增；未发布的草稿被替换。检查与权限同发布；审计 `ontology.rollback` |
| GET | /ontology/:id/versions | 版本列表（新的在前）：`[{ v, kind: publish / auto_apply / rollback / default, definitionHash, publishedBy, publishedAt, changes, metricVersions, reviews? }]`。`reviews`：这一版的改动由谁评审 / 确认，`[{ via: confirmed / review / direct, verdict: approve, by: [成员 id], items, sessionId?, reviewId? }]`（`sessionId` 只给能打开那个会话的人） |

**检查变化、自动应用与分组**（只对公共本体，`server/ontology/drift-routes.ts`）

| 方法 | 路径 | 用途 |
|---|---|---|
| POST | /ontology/core/drift-check | 检查变化（编辑者以上，仅登录；没发布 400 `unpublished`）：用你的集成凭据对每个来源取一页样本，和上次的基线比，顺带处理一次改进建议、补基准题。返回 `DriftReport & { pending }`：`{ at, by, v, sources, autoApplied: { v, count } \| null, autoApplyOff?, items: [{ id, kind, status, class?, platform?, type?, source?, text: { message, params }, changes?, next? }], pending }`。`kind`：`field_added` / `field_missing` / `field_renamed` / `type_changed` / `new_option` / `source_error` / `no_records` / `reconcile_jump` / `utm_variants` / `grouped` / `grouping_conflict` / `ungrouped`；`status`：`applied`（已自动应用）/ `pending`（要评审的修改已写进草稿，或要人看）/ `info`；`next`：`{ kind: "assistant" }`、`{ kind: "connect", connectUrl }`、`{ kind: "settings" }`、`{ kind: "grouping" }`。只新增的一次发布成一个新版本（`kind: auto_apply`，通知 `ontology_auto_apply`）。审计 `ontology.drift_check` |
| GET | /ontology/core/drift | 最近一次检查：`{ report, pending, autoApply }`。`pending` 是还没处理掉的待处理条目；`autoApply` 是最近一次自动应用 `{ v, at, by, items, undone? }`。`report.items` 与 `pending` 并上最近一次改进建议处理的条目（`kind`：`usage_gap` / `usage_alias` / `benchmark_added`；带 `gap?`、`alias?`（「撤销」调 `DELETE /ontology/aliases/:id`）；缺指标的 `next` 是 `{ kind: "assistant", prefill }`） |
| POST | /ontology/core/auto-apply/undo | `{ v }` 撤销一次自动应用：`v` 必须是当前已发布版本（否则 409 `not_latest`）且是自动应用出来的（否则 400 `not_auto_apply`）；把 v-1 的定义发布成新版本（`kind: rollback`），草稿里撤出这些改动、别的未发布修改留着。返回同 `GET /ontology/:id`，另带 `v` |
| POST | /ontology/core/grouping/preview | `{ rule: { target: { key, type? }, match: { property, prefix?, regex?, where? }, link?, name? } }` 分组规则预览（不写库）：`{ rule, sentence, target, matches: [{ oid, title, value }], already, elsewhere, conflicts, total, truncated, errors }`。目标对象不存在 400 `target_missing`；没有条件或正则不合法 400 `invalid_rule`；属性不存在 400 `unknown_prop`；没有可用的手动关联 400 `no_grouping_link` |
| POST | /ontology/core/grouping | `{ rule, oids? }` 确认分组规则：关联勾选的命中项（不给 `oids` = 全部；关系 `basis: manual`、`evidence: { rule, value }`），规则写进公共本体草稿（发布后检查变化时自动归类新成员）。返回 `{ rule, linked, failed, ruleSaved }`。审计 `ontology.grouping.apply` |
| GET | /ontology/:id/usage | 最近一次改进建议处理的结果（能查看本体的人）：`{ report: { at, items } \| null, pending }` |
| GET | /ontology/aliases?object=\<oid\> | 一个对象的别名（对象抽屉「同义词」）：`{ aliases: [{ id, alias, objectId, type, ontologyId, source: gap \| user, canRemove }] }` |
| DELETE | /ontology/aliases/:aliasId | 删别名 / 撤销自动加的别名（编辑者以上，仅登录）：`source: gap` 的同时把缺口标 `dismissed`，30 天内不再自动加。审计 `ontology.alias.remove`（与 `ontology.gap.dismiss`） |

**待处理、评审与变更前后**

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /ontology/:id/changes | 「待处理」（查看权限）：`{ id, name, layer, total, groups, counts, findings, pending, history, review, can, compare }`。`groups` 是草稿相对已发布、要人处理的变更（Agent 提出、必须评审还没通过的；要所有者同意的、被退回的、检查变化放进草稿的；人自己做的修改不算），每条是 `ChangeItem`（`id, hash, op, kind, section, title, owner?, classification, ownerNeed?, mustReview, pii?, proposed?, review?, blocking?, rows, reason?, evidence?`）；`findings` 是检查变化里不带变更的待处理发现；`history` 是评审记录条数；`review` 是本页发起、进行中的评审单；`can: { review, decide, revert, consent }`；`compare` 是 `CompareView` 或 `null` |
| POST | /ontology/:id/changes/review | `{ reviewerIds, dueAt?, instructions? }` 把必须评审、还没通过的条目整理成本体变更清单，发起评审（仅登录，编辑权限；评审单 `sessionId: ""`）。没有要评审的 400；已有进行中的 409。审计 `ontology.review.start` |
| POST | /ontology/:id/changes/decide | `{ ids, verdict: approve / reject, comment? }` 能发布这个本体的人直接通过 / 退回（否则 403），写进草稿 `reviewed`。审计 `ontology.review`（`via: direct`） |
| GET | /ontology/:id/changes/history | 评审记录（查看权限）：`{ entries: [{ id, at, verdict, via: confirmed / review / direct, by, sessionId?, sessionOpen?, reviewId?, comment?, items: [{ id, op, kind, section, name, type?, title, owner? }], count, v }] }`，新的在前，最多 50 条。数据来自审计 `ontology.review` 与发布审计的 `reviewed`；`v` 是在哪个版本发布的（还没发布、退回时 `null`） |
| POST | /ontology/:id/changes/revert | `{ ids }` 撤回草稿里的这些修改，恢复成已发布的样子（编辑权限）。审计 `ontology.changes.revert` |
| GET | /ontology/:id/compare | 变更前后（查看权限）：`CompareView = { needed, fresh, status, line, bad, etaMinutes, cases }`。`needed`：草稿相对已发布有必须评审的口径 / 分群 / 动作变更（只改标题、说明、同义词、格式不算）；`fresh`：记录对得上当前草稿与已发布版本；`status`：`waiting` / `running` / `done` / `error` / `none`（没有受影响的题），没有有效记录且还要比较时 `null`；`line` 是按请求语言写好的一行；`bad` 有严重退步或退步不少于变好；`cases: [{ caseId, input, outcome: better / worse / same / hard / skipped, reason, numbers? }]`，`numbers = { before, after, percent? }`。记录带受影响的题的指纹 `casesHash`：已比较完的结果在基准题或期望值变了之后算过期（`fresh: false`）。没有期望值的题由匿名 A/B 裁判比，两边算出的数一样时判持平 |
| POST | /ontology/:id/compare | 现在开始比较（编辑权限；发布对话框发现结果过期时调），返回同上 |

**基准问题与起步**

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /ontology/:id/benchmark?draft=1 | 基准问题的现状（查看权限）：`{ setId, visible, questions: [{ id, input, needsStored }], answerability, lastRun }`。`answerability` 按已发布定义（`draft=1` 按草稿）确定性检查每道题要用的类型和指标在不在、能不能算：`{ rate, answerable, total, excluded, awaitingPlatform, byPlatform: [{ platform, n }], cases: [{ caseId, input, status: answerable / unanswerable / needs_stored / needs_platform, reasons, platforms?, step? }] }`，`rate` = 能答的 ÷（全部 − 同意存储后可答 − 接入平台后可答），分母 0 时 `null`。原因里写业务名称；`step` 是该回到构建的第几步。`visible: false` = 看不到评估集。`lastRun` 是最近一次跑基准问题的评估任务 |
| PUT | /ontology/:id/benchmark | `{ cases }` 写基准问题（编辑权限，整份替换，用例格式同评估集，带 `ontologyRefs` / `expectedMetrics` / `needsStored` / `expectedAction`）。没有评估集就建一个「{本体名} · 基准问题」，`settings.benchmarkSetId` 指向它。写入前去重与挑选：只差全角半角、大小写、空白、句末标点的题算同一道（`benchmarkKey`），按来源 `origin` 留 `user > history > generated`；超过 30 道时按话题轮流挑 30 道。返回 `{ setId, count, removedDuplicates, dropped }`。经评估集改了 `generated` / `history` 题的题目或期望值时记成 `user` |
| POST | /ontology/answer-first/unconfirm | 撤回刚才「确认 / 认证为团队口径」：能发布公共本体的人；只撤点确认得来的、之后没发布过新版本的（否则 409 `basis_not_undoable`），回到默认口径；审计 `ontology.basis.unconfirm` |
| GET | /ontology/basis | 默认口径的现状（只读、不取数）：`{ state: none \| default \| confirmed, canConfirm, defaults, confirmed?: { by, left?, at, id? }, me }`；卡片据此把确认前算的出处也显示成已认证 |
| POST | /ontology/:id/benchmark/verify | `{ input, metrics }`「答对了，存为基准问题」（编辑权限）：团队真实问过、有人确认答对的题。同一句话（`benchmarkKey`）已有就补 `verified: { by, at }` 并合并指标，返回 `{ caseId, added: false }`；题库已满 30 道时 `{ full: true }`、不存、不挤掉已有的题；否则追加 `origin: history` + `verified`，返回 `{ caseId, added: true }`。不写期望数值。变更前后对比优先挑 `verified` 的题，逐题结果带 `verified` |
| POST | /ontology/:id/benchmark/verify/undo | `{ caseId, added }` 撤回：`added` 为真删掉这道题，否则只去掉 `verified` |
| POST | /ontology/:id/benchmark/run | `{ draft? }`（默认 `true`）跑一遍基准问题：建评估任务（`config.ontology`），返回 201 `{ evalRunId, answerability }`，进度看 `GET /evals/runs/:id`。用 Kumi 的配置提供模型；指标：回答相关性、指标口径一致（0.9）、有期望数值时 `expected_metrics`（1）、有期望动作时 `expected_action`（1）、有期望输出时正确性。没有题 400 |
| GET | /ontology/answer-first | 先答后建（[ARCHITECTURE.md](ARCHITECTURE.md)「默认本体」）的状态，不生成：`{ state, canConfirm, platforms, choices?, decisions?, answer?, answerError?, questions?, published?, ontologyId?, blocked? }`。`state`：`unavailable` / `custom`（人搭的公共本体）/ `building` / `no_platform` / `ready` / `choose`（先选广告账户或站点，`choices` 带候选；列不出候选时 `choices[].manual` 让人直接填）/ `waiting`（不能发布公共本体的人）/ `blocked`（`[{ platform, label, message, next? }]`，`next.kind` 是 connect / integration / settings）/ `default`（默认口径已生效、没确认）/ `confirmed` |
| POST | /ontology/answer-first | 同上，能发布公共本体的人调用时该生成就生成（仅登录）：`{ picks?: { <设置键>: <值> } }`（首屏选的广告账户或人填的编号——先查格式、再只读试调用验证）。按数据包默认口径生成公共本体并发布（版本 `kind: default`，审计 `ontology.default`）；`state = default` 时带第一个数（昨天对比前一天，`answer.provenance.defaultBasis = true`）、要人定的口径（`decisions`）与接着问（`questions`） |
| POST | /ontology/answer-first/confirm | 确认默认口径（仅登录，能发布公共本体的人）：只改公共本体设置的 `defaultBasis.state = confirmed`；已确认过 409 `basis_not_default`。审计 `ontology.basis.confirm` |
| GET | /ontology/templates | 营销起步模板：`templates`（DTC / B2B：标题、说明、需要的平台与角色 `ads / shop / analytics`、带来什么、基准问题数、决定项）、`sources`（四个平台的接入情况：选中的集成、`problems` 带 `next`，`usable` = 集成在、已发布、动作齐）、`core`（是否为空、`draftHash`、时区、币种、设置值） |
| POST | /ontology/templates/:id/apply | 一键起步（仅登录，编辑者以上）：`{ timezone?, currency?, settings?, expectedDraftHash? }`。把 `usable` 平台的数据包与模板自己的部分合并进公共本体草稿（只增不改，不发布）；设置写回；默认基准问题去重补进评估集；场景「大促复盘」还没有时建草稿。返回 `{ detail, changes, included, missing: [{ platform, label, next }], questions: { added, total }, scenario }`。一个平台都不能用时 400 `no_platform`。审计 `ontology.template` |
| GET | /ontology/setting-options/:key | 从标准动作结果里选设置：用调用者的凭据调一次数据包设置 `from` 的读动作（Meta `list_ad_accounts`、Google Ads `list_accessible_customers`），返回 `{ key, platform, integration, options: [{ value, label, also? }], truncated }`（`also`：同一条记录上的其他设置，例如 Meta 账户币种）。不能点选 404 `not_pickable`；没有集成 409 `integration_missing`、没连接 409 `integration_not_connected`（`details.next`）；平台报错 502 `platform_error` |
| GET | /ontology/data-access | 概览「数据接入」：`{ items, questions }`。每项 `{ key, kind: platform / upload, platform?, label, status, next, questions, later, brings? }`，按接上后能多回答的基准问题数排序；`status`：`missing_integration` / `integration_draft` / `missing_actions` / `not_connected` / `missing_settings` / `not_in_core`（`next: { kind: "template" }`）/ `empty`（团队维护类型还没有数据，`next: { kind: "upload", type }`）/ `read_only`（在用的集成动作要的标准写动作没建——`next: { kind: "add_actions", actions, write: true }`——或授权范围不够——`next: { kind: "connect" }`；`brings` 写明补上后哪些动作能改哪个平台）；`later` 是同意存储数据后才能回答的题 |

**不能发布的情况**（`problems` 的 `code`）：结构校验与 lint 的错误（名字、引用、表达式、场景规则、同名指标没 `reuse` 也没 `overrides + reason` 的 `metric_clash`……）；改主键 `pk_changed`、改来源方式 `origin_changed`（都要建新类型）；场景里混进改公共本体的变更 `core_change`；公共本体发布会弄坏某个场景 `breaks_scenario`（`params.scenario`，`path` 是场景里的引用处）；来源用的系统集成不存在 / 没发布 / 没有那个动作（`integration_missing` / `integration_draft` / `integration_action`）；来源类型改成落盘、团队维护的类型加没有同意覆盖的个人信息属性（`native_pii`，`plan.needsOwner: true`）；对已存对象的数据检查（见「本体对象与关系」）；`registerPublishCheck` 注册的其他检查。来源用到却没填的设置给 `setting_missing` 提醒。`params` 里的名字已换成标题（`path` 仍是名字）。

**发布门槛**：

- 必须评审（`server/ontology/change-review.ts`）：Agent 提出（`save_ontology` / `propose_ontology_changes` 写进草稿时记在 `build.proposed`）、属于必须评审的类别（口径、身份、划分、动作、个人信息）、还没评审通过（草稿 `reviewed`，按内容哈希，改过就作废）的条目拦发布——`needs_review`（`params.names`）；人自己改的不拦。自动应用与回滚不查。
- 基准问题（`server/ontology/benchmark.ts`）：公共本体发布（`kind: publish`）时可答率低于 80% 不能发布——`benchmark_gate`（`params: { answerable, total, rate, gate }`）加上每道答不了的题 `benchmark_case`（`path: benchmark.<题 id>`）；场景、自动应用与回滚只放进 `warnings`。「同意存储后可答」「接入 X 后可答」的题不计入分母，各有提醒 `benchmark_excluded`（`params.n`）、`benchmark_platform`（`params: { n, platform }`）；还没有基准问题时提醒 `benchmark_none`。
- 变更前后（`server/ontology/compare.ts` 的 `compareCheck`，只在 `kind: publish`、草稿有要比较的变更时）：公共本体有严重退步 `compare_hard`、变好 ≤ 退步且不是全部持平 `compare_worse`、还在比较 `compare_pending` 拦发布；全部持平不拦也不提醒；`compare_none`、`compare_error`、`compare_skipped`（没有期望值又没有评判模型）只提醒；场景一律只提醒。
- 对账：公共本体发布时，草稿里记下的最近一次对账（搭建模式里的 `reconcile_totals`，花费 ±1%、订单 ±2%）有超出容差的项 → `reconcile_out`（`params: { items }`）拦发布；场景、自动应用与回滚只提醒；没对过账不拦。

**发布时服务端写入**：去掉的属性改成停用（`retired: true`，数据保留、槽位不变，同名加回来恢复）；属性槽位（已分配的不变）；每个指标的 `version`（口径字段变了 +1）与 `availability`（`{ live: true }`，或 `live: false` 加原因：要先同步存储才能算、分子分母在不同类型上、引用的度量不存在、来源没有映射需要的属性）。发布后 `draftHash === publishedHash`。发布后在后台生成多语言叫法（存 `onto_versions.labels`），不改接口形状。

**读取时规范化**：接口返回的草稿与已发布定义都已补上后来加的必填字段（指标 `grains` / `perspective` / `format`，验证规则 `severity` / `message`）；旧写法的验证规则转成度量 `filter` 或 AI 指令（转不了的是 `guidance[].legacy: true`，发布检查给 `legacy_constraint` 提醒）。定义里可选的结构标记：场景 `kind: "promo"`（大促类）、背景类型 `role: "featured"`（主推）、验证规则 `title` / `excludeFromStats`（不算进统计，要有同一类型上带 `filter` 的度量）、AI 指令 `from` / `to`（ISO 日期，取数期间与它重叠时随 `compute_metric` 的 `notes` 给出）、指标 `restatementDays`（回补天数）、`ratio` 指标 `multiplier`（正数，结果再乘它）。

### 本体对象与关系

对象按已发布定义读写；只有团队维护（`origin: native`）的类型能写，来自集成的类型写入 400 `source_readonly`，用对象接口查询 400 `live_type`（改用实时查询）。权限按定义这个类型（关系）的本体：查看权限能读、能导出，编辑权限能增删改；`scenario`（场景 id 或标识）给了时扩展属性与公共属性一起读写，写扩展属性要场景的编辑权限。对象的形状：属性（空 = `null`）加系统字段 `_oid, _key, _type, _origin, _version, _createdAt, _updatedAt, _createdBy, _updatedBy`。类型配了负责人时每行另带 `owner`（成员 id）、`_ownerVia`（`manual` / `property` / `from` / `rule`）、`_ownerName`、`_ownerLeft`（已经不是成员）。

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /ontology/objects/:type?where=&sort=&cursor=&limit=&scenario=&segment= | 查询：`where` 是 JSON（写法同数据表：`{ "status": "active", "budget": { "gt": 100 } }`；`{ "owner": "me" }`，也可以是成员 id、`null`、`{ in / ne / empty }`），`sort` 是属性名（降序加 `-`），`limit` 1–200（默认 50）。`segment` 是分群名：只列分群里的对象（按查看的人算，缓存 5 分钟）。返回 `{ rows, nextCursor }`；软删的看不到 |
| POST | /ontology/objects/:type | `{ value, scenario? }` 新建（201）。返回 `{ object, warnings }`（`warnings` 是违反的 warn 验证规则，已记进违反清单）。字段不合法 400 `invalid_value`（`details.property`）、未知属性 400 `unknown_property`、违反 error 验证规则或状态流转 400 `constraint_violation`（`details.constraint`、`kind`）、主键缺值 400 `missing_key`、唯一重复 409 `unique_violation`（`details.properties`）、超配额 413 `quota_exceeded`、超过 16 KB 413 `value_too_large`；套餐上限 402。主键对上一个已删除的对象时复用它（版本接着加） |
| GET | /ontology/objects/:type/:oid?scenario= | 一个对象；不存在或已删除 404 `object_not_found` |
| PATCH | /ontology/objects/:type/:oid | `{ value, expectedVersion?, scenario? }` 修改：值为 `null` / 空串是清空；没有实际变化不加版本。`expectedVersion` 不是当前版本 409 `conflict`（`details.version`）；改主键 400 `primary_key_immutable` |
| DELETE | /ontology/objects/:type/:oid | 删除（软删，30 天后彻底删除），它的关系一并解除 |
| PUT | /ontology/objects/:oid/owner | `{ type, userId \| null, ontology? }` 改负责人（`:oid` 是 `_oid`，来自集成的对象也行）：能编辑本体的人随便改；成员只能改自己负责的，或把没人负责的认领给自己（否则 403）；新负责人不是成员 400 `not_member`；类型没配负责人 400 `no_owner`；成员改时查不到现在的负责人 409 `owner_unknown`。团队维护的类型负责人看属性时改的是那个属性；`userId: null` 去掉手动指定。返回 `{ userId, via, rule?, name, left }`。审计 `ontology.owner.set` |
| GET | /ontology/objects/:type/:oid/links | 这个对象的关系（两个方向）：`{ links: [{ id, link, fromId, toId, basis, evidence, createdAt, createdBy }] }` |
| GET | /ontology/objects/:type/:oid/related | 关系按关系与方向分组、补上对端标题（对象抽屉用）：`{ groups: [{ link, title, dir: out / in, basis, peerType, peerTitle, peerOrigin, manual, items: [{ linkId, oid, title, found }], partial? }] }`。对端来自集成的按 `_oid` 实时取（每组最多 50 个，用你自己的凭据），没取到的 `found: false`，组上标 `partial` |
| GET | /ontology/objects/:type/:oid/versions | 变更历史（新的在前，最多 100 条）：`{ versions: [{ version, diff, by, at }] }` |
| GET | /ontology/objects/:type/:oid/violations | 这个对象还没解决的违反：`{ violations: [{ constraint, message, severity, firstSeenAt }] }`；改正后再写入就关掉 |
| GET | /ontology/objects/:type/export.csv?where=&sort=&scenario=&segment= | 当前筛选与排序下的全部对象（最多 5 万个），列头用属性标题，UTF-8 带 BOM。审计 `ontology.export` |
| POST | /ontology/links | `{ link, fromId, toId, evidence? }` 建关系（201），只能建人工（manual）关系（否则 400 `link_not_manual`）。端点是已存类型时要是活着的对象，live 类型给确定性 `_oid`（否则 400 `link_endpoint`）；同一对已经关联返回原来那条，解除过的恢复原来那条。违反基数 409 `cardinality`；建完后两端有验证规则不满足 400 `constraint_violation` |
| DELETE | /ontology/links/:id | 解除关系；`required` 关系不能解除 from 一侧的最后一条（400 `link_required`） |
| GET | /ontology/live/:type?where=&from=&to=&q=&limit=&segment= | 来源类型的实时查询（对象页签与「添加关联」的选择器；查看权限），返回下一节的实时查询结果。`where` 能下推的下推、其余在内存里过滤（`{ "owner": "me" }` 在取回来后算）；`from` / `to` 是 `YYYY-MM-DD`（来源要日期时用；不给按最近 30 天，`warnings` 里说明）；`q` 按标题属性 `contains` 搜索；`limit` 1–1000（默认 200）。团队维护的类型 400 `not_live`；未知类型 400 `unknown_type`；全部来源失败 409 / 502 |
| GET | /ontology/same-name/:type?title=&oid= | 同名的其他几件（回答里「我替你做了这些选择」点「改」时取；查看权限）：`{ alternatives }`，只读、限时，取不到就是空列表 |
| POST | /ontology/:id/segments/:name/count | 分群现在命中几个（类型抽屉、确认卡用；查看权限；`:name` 是分群名、全名、标题或同义词）：`{ segment: { name, title, v, ontologyId, on }, count, truncated, sample: [{ oid, title }] }`（`sample` 最多 5 个；`truncated`：基于指标的分群只看了花费最高的 500 个，或实时查询被截断）。按查看的人缓存 5 分钟。body 带 `{ on?, where, window?, title? }` 时按还没保存的条件试算（按草稿算、不缓存）。没有这个分群 400 `unknown_segment`；暂不可算 400 `segment_unavailable` |
| GET | /ontology/:id/violations | 每条验证规则现在有多少个已存对象违反（按已发布定义全量检查）：`{ constraints: [{ name, fullName, on, severity, count, items: [{ oid, title }] }] }`，`items` 最多 20 个；作用在来源类型上的 `count: null` |

审计：`ontology.object.insert` / `update` / `delete`、`ontology.link.insert` / `delete`、`ontology.export`。发布时还对已存对象做数据检查（发布检查与发布返回的 `problems` / `warnings`）：加必填、改类型、收紧选项 / 范围 / 长度 / 正则时已有对象不合法、加唯一时已有重复 → 不能发布（`data_invalid` / `data_duplicate`）；新加或改过的 error 验证规则有违反 → 警告（`constraint_violations`，发布后这些对象记进违反清单，改正前不能再修改）；去掉有对象的类型 → 警告（`type_removed_data`，发布后对象软删）。

### 本体的实时查询与指标结果

来源类型（`origin: source`）不存对象，查询时按运行者的凭据调用来源集成的标准读动作（[ARCHITECTURE.md](ARCHITECTURE.md)「本体」→ 运行时、实时查询与指标）。Agent 的读工具、应用的 `kumi.ontology`、MCP 工具与下面的接口返回同样的形状与错误码。

- **实时查询**：`{ rows, fetchedAt, truncated, range?, coverage: { rows, ratio, through?, reason?, failed? }, sources: [{ id, integration, integrationId?, platform, label, calls, rows, truncated, stopped?, coverage?, mapIssues?, adjusted?, error? }], platforms, warnings }`。行是属性加 `_oid, _key, _type, _origin: "source", _source, _platform`；`contact` 属性打码（`a***@example.com`、电话只留后 4 位），`personal` 属性是 `***`。上限每次 1,000 条、20 秒，超出 `truncated: true`；`coverage.ratio` 是覆盖比例（不知道总数时 `null`），`through` 是按日期切块时覆盖到的日期，有块没取到时 `reason: "partial"`、`failed` 写明哪个来源少了几天。`adjusted: { retries, rangeDays?, pageSize? }` 是单次响应过大时自动做的降级。
- **来源错误**（`sources[].error`，也出现在整次失败的 `details.sources`）：`{ code, message, params, status?, next? }`。`code`：`integration_missing`、`action_missing`（缺标准读动作）、`not_connected`、`auth_failed`（401 / 403）、`rate_limited`（429）、`platform_error`、`too_large`（拆到单日、页大小减到最小后单次响应仍超过上限，默认 8 MB）、`bad_response`、`input`（缺设置等）、`unreachable`。`next`：`{ kind: "build_integration", integration, platform, actions? }`（打开接入数据的搭建模式新建）、`{ kind: "add_actions", integrationId, integration, name?, platform?, actions }`（只少标准读动作：给这个集成补上）、`{ kind: "connect", integrationId, connectUrl }`、`{ kind: "fix_integration", integrationId, integration, action }`、`{ kind: "settings", setting }`（打开 `#/ontology/core?settings=<setting>`）、`{ kind: "retry" }`。
- **整次失败**：全部来源都失败时 409 `integration_missing` / `integration_not_connected`（全是缺集成 / 都要去连接），其余 502 `live_failed`；`details: { type, sources, next }`。团队维护的类型按实时查询 400 `not_live`；未知属性 400 `unknown_property`；对个人信息属性用 `eq` / `in` / `empty` 以外的条件 400 `pii_filter`。
- **指标结果**：`{ metric: { name, version, title, summary, perspective, scope, scenarioTitle?, variantLabel?, format, type, synonyms }, ontology: { id, v }, definitionHash, mode, fetchedAt | asOf, period, timezone, grain?, groupBy, sources, sourceLabel, provenance, truncated, coverage?, rows: [{ group, value, numerator?, denominator?, currency?, previous?, previousDate?, change?, diff?, direction? }], total: { value, numerator?, denominator? }, totals?, currency?, currencyWarning?, warnings, sourceErrors?, previous?, counterpart? }`。`group`：属性维度与 `date` 是字符串，对象维度是 `{ id, title }`，没关联的是 `{ title: "（未关联）", unlinked: true }`。`provenance` 是卡片「来源：」用的 `{ title, perspective, version, scope, scenarioTitle?, variantLabel?, mode, fetchedAt | asOf, platforms, segment? }`。比率分母为 0 时 `value: null`；多个币种时按币种分行、`total.value: null`、`totals` 每个币种一行。截断时 `warnings[0]` 说明数字偏小。
- **金额的现成写法**：金额类指标（`format: currency`）的 `total`、`topTotal`、`previous.total`、`totals[]` 与不超过 30 行时的每一行带 `text`（「US$10,968」「US$92.91」：≥ 1,000 取整、不到 1,000 两位小数），与卡片同一个函数（`shared/number-text.ts` 的 `amountText`）；另带 `previousText`、`diffText`（差值带正负号）。
- **和上一期比**（`compare: "previous_period"`，`shared/ontology/time.ts` 的 `previousPeriod`）：本周对上周的同几天，本月对上个月的 1 号到同一天，正好一个整月时对上一个整月，其余往前推同样长度。每行带 `previous`、变化率 `change`、差值 `diff` 与涨跌 `direction`（`up` / `down` / `flat`，相差 5% 以内算 `flat`）；按天（`grain: day`）时第 i 天对上一期的第 i 天，另带 `previousDate`；按周 / 月分桶的不配对；合计在 `previous.change / diff / direction`。任一期没取全时整期不比：`previous.incomplete: true`，不给合计的涨跌，上一期没取全时带 `previous.coverage`；对位那天只取到一部分 / 没取到的行 `previous: null`、`previousIncomplete: "partial" | "missing"`（`metrics.ts` 的 `comparePrevious`）。`compare: "counterpart"` 对照另一口径的指标。
- **指标试算**：`POST /ontology/metrics/:name/try { ontology?, period, groupBy?, grain?, filters?, compare?, draft? }`（查看权限，用你自己的集成凭据），返回上面的指标结果。`ontology` 默认公共本体；`:name` 可以是全名或场景里的短名；`groupBy` 最多 3 个维度；`filters.segment` 只算一个分群；`draft: true` 按草稿算（草稿是空的 400 `not_published`），否则按已发布版本（还没发布 400 `not_published`）。
- **指标错误**：暂不可算 400 `metric_unavailable`（`details: { metric, reason, counterpart? }`，`counterpart` 是可以改用的对照指标）；未知指标 400 `unknown_metric`（`details.available`）；不能这样分组 / 分桶 / 筛选 400 `bad_group_by` / `bad_grain` / `bad_filter`；度量的属性不存在 400 `bad_measure`；期间不合法 400 `bad_period`（`{ from, to }` 或预设 `today`、`yesterday`、`last_7_days`、`last_14_days`、`last_30_days`、`last_90_days`、`this_week`、`last_week`、`this_month`、`last_month`、`last_N_days`（N 为 1–400，不含今天），最多 400 天；`params` 带可用写法 `presets`）。未知分群 400 `unknown_segment`，暂不可算 400 `segment_unavailable`。

### 本体的 Agent 工具

范围里有本体的 Agent 与 Kumi 带下面的工具（`server/ontology/tools.ts` 等，结果是 JSON 文本，卡片可以 `$ref`）。工具错误的 code 与上一节相同，文字换成给模型的说明：暂不可算附可以改用的对照指标；`integration_missing` 附「让 Kumi 接入 {平台}」；`integration_not_connected` 附连接地址。

- **`describe_ontology { type? | metric? | link? | action?, q?, page? }`**：带参数是那一项的完整定义；不带是概览（`describeOverview`）——条目合计 ≤ 60 时每条是名字、标题与一句话（类型带 `mode` 与团队维护类型的对象数，指标带 `version`、算不了时 `available: false`，分群带 `on`，关系带 `from` / `to`），`detail: "summary"`；更多时只有 `{ name, title }`，`detail: "names"`，每页 150 条，整份 ≤ 16,000 字符；都带 `counts`、`note`；`q` 按名字、标题、同义词、说明筛。类型带 `owner`（负责人怎么定的一句话），概览带 `segments`。
- **`compute_metric`**：上一节的指标结果，另加 `source`（卡片「来源：」用，例如「ROAS（平台口径） · 实时 · 含 Meta、Google Ads」）、`answerNotes`（回答必须照做的说明：实时查询要出卡片；口径、来源、取数时间在卡片上，正文不复述；只有一种口径的指标正文用去掉「（平台口径）」的叫法（`server/ontology/answer-text.ts` 的 `plainMetricTitle`）；截断、多币种、来源失败的说明）与 `notes?`（最多 5 条本体里的注意事项：挂在指标或用到的类型上的说明、`severity: "warn"` 的验证规则；带触发词的只在触发词出现在用户输入、指标标题、分组或筛选值里时给）。
  - `having: { op: ">" | ">=" | "<" | "<=", value }`（要有 `groupBy`）：`rows` 只留满足条件的分组、按值从高到低，结果多 `having: { op, value, matched, of }`。
  - 排名：`order: "asc" | "desc"` 与 `limit`（1–100，要有 `groupBy`；只写 `limit` 按 `desc`）：有值的行带名次 `rank`，值为空的分组排在最后、不进前 N；给了 `limit` 只留前 N 个并给合计 `topTotal`（比率指标分子分母各自相加后再除；平均、去重计数与多币种不给），结果多 `ranking: { order, limit?, of, unranked }`。
  - 有意义的样本：排名或筛选、指标是比率、按对象分组时，默认不比较分子为 0 的、分母不到这次各分组分母中位数 20% 的分组（`meaningfulSample`；门槛取整成人看得懂的数 `niceThreshold`，分母是金额时带币种）。结果多 `sample: { threshold, zeroNumerator, belowThreshold, noDenominator, kept, of, numerator, denominator, dimension, currency?, say }`，`say` 是写好的一句说明，`answerNotes` 要求正文照这一句写；回答里没提排除了什么时运行保护补一轮重写（`silentSampleOfRun`）。参数 `sample: "all"` 全都比，只在同时写 `sampleQuote`（用户原话）且核对得上本会话最近的用户消息时生效。
  - 只有一种口径、用户没说口径的指标，「我替你做了这些选择」记 `details.basis.why: "only"`。
- **`query_objects`**：`{ type, typeTitle, mode, fetchedAt | asOf, ontology: { id, v }, sources?, range?, total?, nextCursor, truncated, rows, segment?, answerNotes?, notes? }`（默认 50 行、最多 200 行；超过 64 KB 从末尾截掉、`truncated: true`；实时类型不翻页；`where` 只按编号筛且这些对象最近取到过时按主键下推，要的都取回来了就是 `truncated: false`）。参数 `segment`（分群的类型要和 `type` 一致，否则 400 `bad_segment`）；类型配了负责人时每行带 `owner` 与 `ownerName`，`where.owner` 可以写 `"me"`、成员 id、名字或邮箱（对不上 400 `not_member`）。
- **`resolve_entity { text, type?, limit?, context? }`**（`context`：用户的原话，最多 300 字，用来分辨同名对象）：`{ text, candidates: [{ _oid, type, typeTitle, title, score, matchedBy, exact, mode }], coverage, ambiguous, confident, note, warnings? }`。`matchedBy` 是 `name` / `synonym` / `identifier` / `alias`（对象别名，规范化后相等）/ `segment`（`_oid` 是 `segment:<分群名>`）；精确命中排在包含式候选前面。`coverage`：`full`（唯一精确命中、只有一个候选，或用 `context` 分出了唯一一个）/ `partial`（分不出，`ambiguous: true`）/ `none`；`confident` 等于 `coverage === "full"`。消歧是确定性的（画像文字与 `context` 的词重合数，唯一最大且 > 0 才选）。`note`：`full` 直接用第一个并在回答里说明选了哪个；`partial` 用 `ask_user` 从前 4 个里请用户选；`none` 照实说没找到。
- **改进建议与建议补上**：绑定了本体的运行（基准问题评估除外）多一个免确认的 `report_ontology_gap { kind, term（≤ 200 字，存 80 字）, expected?, wish? }`，结果 `{ recorded: true, note }`。`kind` 是 `correction` / `missing_concept`（本体改进建议）或 Kumi 能自己补上的五种（`connection` / `action` / `dashboard` / `report` / `skill`，记进 `suggestions`，见下面「建议补上」；`wish: true` = 用户明说想要，一次就提；连接只认有内置模板的平台、已接好的不记）；`resolve_entity` 的 `none` / `partial` 记 `resolve_none` / `resolve_partial`，`unknown_metric` 记 `metric_missing`，`compute_metric` 成功的顶层运行结束时记一次「成功的提问」（只存问题哈希）（`server/ontology/gaps.ts` 的 `recordGap`）。评估 / 调试会话、搭建模式里的运行不记。
- **自动规则**（`server/ontology/rule-tools.ts`；基准问题评估里没有）：`create_rule { ontology?, title?, titleFromUser?, when, then?, check?, limits? }` 与 `update_rule { id, … }` 一律要人确认（Solo、免确认名单都不放行），确认卡是 `ontology_rule`（见 [CARDS.md](CARDS.md)），确认时把「现在已经符合的」记成基线、不补发通知；`titleFromUser: true` = 标题是用户亲口给的，原样用。`then` 不写时只通知（能编辑本体的人默认通知负责人，其余只提醒自己）；`{ agent?, ask }` 请 Agent 分析；`notify` 里的 `"me"` 等于 `creator`。建不了时不发确认卡，原因交给模型。`pause_rule { id, resume? }` 要确认；`list_rules { ontology? }` 只读，返回 `{ rules: [{ id, ontologyId, title, status, mine, sentence }] }`。
- **负责人与分群的写法**：`save_ontology` / `propose_ontology_changes` 的变更种类有 `owner`（`value` 是完整的 `{ property?, from?, rules? }`，规则里的 `user` 可以写成员名字或邮箱，保存前换成 id）与分群；确认卡数据带 `owners: [{ type, typeTitle, op, lines, rules: [{ sentence, count, sample }], kept, changed, changedSample, truncated?, error? }]`。

### 本体动作

Agent 工具 `onto_*`（`server/ontology/action-tools.ts`）：

- 参数：`create` 是 `{ params }`；`update` / `delete` 是 `{ object: _oid, params? }`；`link` / `unlink` 是 `{ object: _oid, toIds: _oid[]（1–50）, params? }`。`params` 按动作定义的 JSON Schema；与类型属性同名的键直接写进对象，`effects.set` 的值是 `{{params.x}}` / `{{object.x}}` 模板或表达式。
- 批量：`update` 可写 `{ objects: _oid[]（1–50）, params? }` 代替 `object`，只出一张确认卡。每个对象按最新定义计划一次，不满足前置条件的跳过；这次取不到现在状态的（平台没及时返回、或要改的属性没有值）不判断前置条件，照样列进卡里并标 `unknown: true`（界面「状态未知」），由人确认后照常执行——工具说明写明服务端会按编号逐个实时核对，不要凭先前读到的状态跳过。`preview.data.ontologyAction.batch = { objects: [{ oid, title, tail?, distinct?, offList?, unknown? }], skipped: [{ oid, title, message, params? }] }`（`tail` 是平台编号后 4 位；同名的带区分说法 `distinct`）。本会话 `compute_metric` 给过按对象分组的名单、要动的对象不在名单里却和名单里某一行同名时标 `offList: true`（界面「不在刚才的名单里」）并在 `warnings` 里说明两边的区分（`server/ontology/action-listed.ts`，只标不拦）。`editable: ["/objects"]`（确认卡上取消勾选）；全部不满足时不出卡。确认后逐个重新计划、执行一次（集成写不重试，每个对象各自审计）；结果 `{ ok, batch: true, title, done, skipped?, failed?, unknown?, note }`。要先评审的动作（`review.when`）不能批量。
- 一律要确认：确认记录的 `preview` 是 `{ component: "diff", data: { rows: [{ label, before, after }], rowParams?, ontologyAction: { name, title, op, typeTitle, object, link?, linksAdded, linksRemoved, warnings, forcedNote? } }, editable: ["/params/<名字>"…], schema }`（`shared/cards/types.ts` 的 `OntologyActionPreviewData`）。违反 error 验证规则、前置条件不满足、对象找不到时不发确认卡，原因交给模型。动作定义了 `approval.when` 且这次为真：Solo、免确认名单都不放行，`forcedNote` 写在确认卡上。确认卡上的提醒 `warnings` 是 `[{ message, params?, author? }]`（`author` 是验证规则的说明，原样显示）。
- `POST /actions/:id/decision` 带 `args`（修改后执行）只能改 `editable` 里的参数；执行时按最新已发布定义与对象最新值重新检查，改后违反验证规则返回工具错误 400 `action_check`，不写入。执行前复核：Agent 配置里还选着这个动作、还绑定着本体，运行者还看得到、还能编辑，否则 403；评估运行里不执行（记录模式）。
- 结果：`{ ok: true, action, op, title, objectTitle, object（删除是 { _oid, deleted: true }）, changes: [{ property, title, before, after }], linksAdded, linksRemoved, warnings, note }`。对象版本记录 `origin: "action"`、diff 带 `via: { action, actionId }`；审计 `ontology.action`（`action, op, ontologyId, type, actionId, params`（值截到 200 字）`, result, via`：`agent` / `automation:<id>` / `app:<ref>` / `review:<id>`）。
- 集成动作（`kind: "integration"`）：参数是 `{ object: _oid, params? }`（只有 `update`，可以作用在来源类型上）。每次都要确认；确认卡沿用集成动作自己的预览（没有声明时是 `diff`），`data.ontologyAction` 另带 `integration: { platform, name, standard }`、`preconditions` 与 `props`。缺写动作、缺授权、没有集成时不发确认卡，工具错误末尾带 `[next] [...]`（`add_actions`（`write: true`）/ `connect` / `build_integration`）。只调一次集成、不重试：成功结果另带 `integration: { id, name, platform, action, status }`；结果不明（超时、连不上、平台 5xx）时 `{ ok: false, unknown: true, title, objectTitle, integration, note }`（请用户到平台核对），10 分钟内再对同一对象执行同一动作时确认卡写明；平台拒绝时工具错误「这次没有改成：…。没有重试」（401 / 403 的 code 是 `write_scope_missing`）。审计另加 `ok` 与 `integration: { id, action, standard, status, ms, unknown? }`。套餐不含写回广告平台时 402。
- 主管评审（`review: { when, note, reviewers }`）：`review.when` 为真、解析出别的评审人时不出确认卡、不执行，结果是 `{ ok: true, submitted: true, reviewId, reviewers: [名字], note }`（卡片 `ontology_action`，见 [CARDS.md](CARDS.md)）；评审通过后服务端以发起人身份重新检查再执行，结果写回会话。审计 `ontology.action.review`：提交时 `{ phase: "submit", … }`，结束时 `{ phase: "closed", verdict: approve / reject / expired / none, executed?, why? }`。`reviewers` 写成员 id / 邮箱 / 名字，或 `role:owner`、`role:core_maintainer`、`role:scenario_owner`（其他 `role:` 报 `action_reviewer`）；解析后只剩发起人自己时改为本人强制确认（`data.ontologyAction.selfReview`）。
- 打开动作（`enable_ontology_action { action }`）：只在运行者能编辑这个 Agent、绑定的本体里还有没选上且运行者能编辑的动作时出现；要确认（`preview.component: "ontology_enable_action"`）。确认后写进 Agent 的 `ontology.actions`（上限 30）、审计 `ontology.agent_action.enable`，这次运行里马上能调用；评估运行里拒绝。
- 撤回自动执行：`POST /ontology/rules/:ruleId/undo`（见「自动化」），为反向动作（`inverse`）准备一张挂起的确认，不直接执行。

### 上传文件导入与个人信息同意

把 CSV / TSV / Excel（.xlsx）/ JSON 表格一次性导入成团队维护（`origin: native`）的已发布类型的对象（[ARCHITECTURE.md](ARCHITECTURE.md)「本体」→ 上传文件导入；`server/ontology/import-routes.ts`）。只接受登录用户；写入要目标类型所在本体的编辑权限。文件是 `{ kind: "upload", id }`（自己的首页附件，24 小时有效）或 `{ kind: "asset", id }`（资产库里看得到的表格文件）。单次最多 5,000 行。

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | /ontology/imports/preview | `{ file, type, mapping?, sheet?, numberFormats? }`，不写库。返回 `{ file: { name, sheet?, sheets?, rows, columns }, type, columns, notes, mapping, problems, preview, counts, errors, pii, tooMany, limits, importArgs }`：`columns` 是每一列的建议（画像出的类型、候选属性与理由、问题、`pii`、打码后的样例）；`mapping` 是列名 → 属性名（`null` = 不导入；不传用建议的）；`problems` 是映射检查，`blocking: true` 的挡住导入；`preview` 是前 20 行转换后的值（个人信息打码）与每行的 `action`（`create` / `update` / `unchanged` / `skip` / `error`）；`counts` 是全部行按主键的统计；`pii` 是 `{ columns: [{ column, property, propertyTitle, level: contact / personal / looks / unverified }], needsConsent, owner, ownerName, text }`（`unverified` = 没能确认是不是个人信息，按要同意处理；`text` 是同意书）。`numberFormats` 是列名 → `"."` / `","`：小数点拿不准的列（问题 `code: "number_format"`）由用户选，其余列按整列推断。成员（`user`）属性的格子写成员的名字或邮箱就换成成员 id，对不上的留空并在 `warnings` 记一条；`phone` 属性里没写国家码的中国大陆手机号补成 `+86…` |
| POST | /ontology/imports | `{ file, type, mapping?, sheet?, numberFormats?, consent?, wait? }` 发起导入。映射有挡住的问题 400 `import_mapping`；超过行数 400 `import_too_many_rows`；含个人信息时：所有者要带 `consent: true`（否则 400 `import_consent_required`），会先写一条同意记录；不是所有者 → 201 `{ run, waiting: true, notified }`，导入挂起（`pending_consent`），文件转存进文件存储（审计 `ontology.data_import.file_saved`；完成或拒绝后删除），每位所有者收到站内通知（`setup_request`，`data.topic: "ontology_consent"`）。否则开始导入，`wait: true` 时等写完再返回 `{ run }`。要导入的类型还在草稿里 409 |
| GET | /ontology/imports?status=&type= | 最近的导入（所有者看全部，其余人看自己发起的） |
| GET | /ontology/imports/:id | 一次导入（只有发起人和所有者能看，其余 404）：`{ id, status: pending_consent / running / done / failed / rejected, type, typeTitle, file, mapping, numberFormats?, rows, cursor, counts, errors, pii, requestedBy, requestedByName, approvedBy?, consentId?, startedAt, finishedAt, error? }` |
| POST | /ontology/imports/:id/approve | 所有者同意等待中的导入（写同意记录），按发起人的身份执行；`{ wait? }` |
| POST | /ontology/imports/:id/reject | 所有者不同意：作废，不写任何数据 |
| POST | /ontology/imports/:id/resume | 续传失败的、或中断了（运行中但 2 分钟没动静）的导入：从记下的进度接着写（发起人或所有者）；完成的 409 |
| GET | /ontology/consents | 工作空间的同意记录（新的在前）：`{ id, version, scope: { kind: upload_import / type, ontologyId, type, typeTitle, properties, file?, columns?, rows?, importId? }, text, signedBy, signedAt, revokedAt }` |
| POST | /ontology/consents | `{ ontology, type }` 所有者同意一个团队维护的类型保存它的个人信息属性（草稿里还没被同意覆盖的 `contact` / `personal` 属性）；之后发布不再因 `native_pii` 拒绝 |
| POST | /ontology/consents/request | `{ ontology, type }` 不是所有者：请所有者同意（站内通知，未读期间不重复发） |
| POST | /ontology/consents/:id/revoke | 所有者撤回：这些属性不再被别的同意覆盖时，立即从这个类型的全部对象里清掉它们的值（属性是主键的一部分时整条彻底删除）；返回 `{ consent, cleared: { type, properties, objects, deleted } \| null }` |

- 写入：每行按主键对上已有对象就更新（只改映射了的属性），没有就新增；自动主键（`_auto`）的类型每行都新增；空行、合计行跳过；转换、字段校验、验证规则不通过的行记成错误（最多留 50 条样例），其余照常写。每 200 行记一次进度（`onto_sync_runs`），数据库出错时 `failed`，`resume` 从这一批接着写。版本记录 `origin: import`，不逐条审计，整次一条 `ontology.data_import`；另有 `ontology.data_import.request` / `.reject`、`ontology.consent.grant` / `.revoke`。
- 个人信息属性的查询限制（与实时查询同一条规则）：只能按完整值筛选（`eq` / `in` / `empty`），不能 `contains` / 比较、不能按它排序（400 `pii_sort`）、分组（`pii_group`）或求 sum / avg / min / max（`pii_metric`，只能 count）；违反 400 `pii_filter` 等，原因是业务语言。对象接口、导出、`query_objects`、聚合、指标的已存扫描都适用。
- 读出时打码：对象接口、导出 CSV、Agent 工具里 `contact` 属性打码、`personal` 是 `***`；主键里有个人信息时 `_key` 也是 `***`；版本记录里只写 `***`。界面把打码后的值原样交回来（`PATCH`）当作没改。
- Agent 工具（范围里有本体的 Agent，或在本体搭建模式里的 Kumi，限运行者能编辑的团队维护类型）：`list_import_files`、`preview_import`（只读免确认）；`import_objects { file, type, mapping, sheet? }` 要确认，确认卡是 `diff` 预览加 `data.ontologyImport`（文件、行数、对应关系、计数、错误样例、同意书），`/mapping/<列名>` 可以在卡片上改；含个人信息时必须由人确认（免确认名单、全自动都不放行），运行者是所有者时允许执行即同意，不是所有者时结果是 `pending_consent`。评估运行里拒绝写入。

### 本体搭建工具

Kumi 在本体搭建模式里的工具（不是 HTTP 接口；`server/ontology/builder-tools.ts` 等），写法要点：

- `save_ontology` / `propose_ontology_changes`：出确认卡之前跑和发布检查同一套结构校验，这批新带来的问题作为拒绝原因交给模型、不写草稿；能确定的先补全（提议过的类型字段、指标时区 / 币种 / 粒度、写进 `property` 的 `类型.属性`）。指标自动加上「按单个对象拆」的实体维度（条目带 `autoDimensions`，参数 `noAutoDimensions: number[]` 取消）。条目可以原样带 `id` / `group`，服务端一律按 `kind` / `type` / `name` / `op` 重算。拒绝的情况还有：恒真 / 恒假的验证规则、用户选了「排除 X」后改口径却没带 `filter` 的度量、往场景提交分组规则（`grouping_scenario`，分组规则只在公共本体里生效，改用分群）、口径题里用户选的项和这批指标的算法对不上；同一个会话里同样的退回出现 3 次时错误末尾写明停止重试。`evidence.preview` 里找不到出处的数字后面加「（未核对）」。
- 维度的拆法：指标维度的校验与运行时 `resolveDimension` 同一套——先整名比，再按**最后一个**点拆出属性（场景类型名带前缀，`member_points.member.level`、`member.level` 都认）。
- `apply_platform_pack` 的 `integration` 认 id、标识或显示名；对不上时这个平台只有一个集成就用它（结果带 `integrationNote`），有多个时退回并列出候选。`save_ontology` 改来源的 `integration` 同样认这三种写法。在场景里提交的数据包设置写进公共本体的设置；运行时的设置 = 数据包默认值 ← 公共本体 ← 场景。
- `publish_ontology`：缺来源用到的设置时退回并给改法。场景还是空的而公共本体有未发布的改动时，确认卡是「一起发布」（预览数据带 `withCore: { ontologyId, name, v, draftHash, uses, titles }`），确认后先发布公共本体，再让场景引用新加的类型并发布场景。
- `propose_type_from_data { file? | integration + action + input? + items?, name, title, description?, synonyms?, columns?, primaryKey?, linkTo?, ontology?, intoCore?, allowFewRows? }`（免确认、只写草稿的构建记录）：从一份表格或一个集成读动作的一页样本长出新类型，返回 `type`、`properties[]`（列 → 属性、类型、`personal`、`key`、`linkTo`、`required`、`fill`、`sparse`、业务说明初稿、`why`）、`primaryKey`、`links[]`（和已有团队维护类型主键的覆盖率，≥ 50% 时带一条外键关系）、`personalInfo`、`period`（列名带周期词时的 `columns` / `grain` / `dated`）、`tooFew?`（不到 3 行时不给 `changes`）、`changes`（原样交给 `save_ontology`）；文件另有 `importArgs`，来源另有 `source { map, page, pageWhy, mapped }`。公共本体已有别的业务、新类型又对不上它们时拒绝（`intoCore: true` 表示用户明确要放进公共本体）。文件长出的类型发布后，`get_ontology` 的 `pendingImports` 列出待导入的文件。
- `preview_metric { metric, measures?, period, groupBy?, filters?, ontology? }`：`metric` 可以是还没写进草稿的定义；用到还没导入的类型时结果带 `notImported`；分子分母跨类型时 `next` 给同一类型上 `count_distinct` 的写法。
- `create_scenario { …, kind? }` 记下建它的会话（草稿 `build.createdInSession`），之后这个会话里的构建工具不传 `ontology` / `id` 时默认用这个场景。`update_build_progress { path?: "template" | "scratch", … }` 只改这个会话自己的那份进度（`build.sessions[会话 id]`，最多 12 份），场景还没建时先记在会话标记的 `pendingProgress`。`get_ontology` 带 `title`、`otherBusiness`、`sessionScenario`、`buildingScenario`、`links: { ontology, pending, publish, bind, markdown }`，已发布、这个会话没搭过的本体 `build` 是 `{ published: true, line }`。
- `save_benchmark_questions { id?, questions, replace?, remove? }`：默认追加（同 id 或同一句话是改），`types` / `metrics` 写名字（标题或同义词会换成名字）；`replace` / `remove` 会删题时要确认（`preview.component: "benchmark_save"`）。结果带 `added`、`updated`、`removed`。
- `sample_source` 的结果带 `currency`；账户列表为空时 `next` 提示用提问卡请用户填账户编号（`meta_account_id`、`google_customer_id`、`ga4_property_id` 允许填空题）。`ask_user`（搭建模式）的选择题：单选 2–6 项，多选 2–20 项；选项说明里的金额、百分比等数字要能在本会话的取数结果里找到。
- `start_review` 对本体变更清单：能发布这个本体的只有运行者自己时作为工具错误退回（「在待处理里直接通过」）。

## 会话与运行

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /sessions?kind=&archived=&agentId=&q=&ids=&cursor=&limit= | 会话列表（服务端分页，`server/engine/session-list.ts`）：`{ items, nextCursor, total? }`，按最近活动倒序；`kind` 逗号分隔或 `all`，默认 `conversation`；`archived` 为 `0`（默认）/ `1` / `all`；`q` 匹配名称与最后一次提问（`lastPreview`）；`ids` 按 id 取（最多 100）；`limit` 默认 30、最多 100；`total` 只在第一页给。会话行带 `lastPreview`、`build`（见下）与 `unread: true`（见「已读与未读」）。可见范围 = 自己的 + 分享给我的（工作空间所有者也看不到别人的私有会话）；限定了 Agent 的 API Key 只看范围内的 |
| GET | /sessions/active | 运行中轮询的轻量接口：`{ active, unreadNotifications, unreadSessions }`，`active` 是自己看得到的、正在运行的会话（带 `activeRunStatus`；在等人的带 `pendingCount`：等你处理的确认与提问数，含子 Agent 的，侧栏「等你处理 N」按它加总）。别的会话在运行时前端每 5 秒拉一次 |
| POST | /sessions | 创建会话（成员以上），见下 |
| GET / PATCH / DELETE | /sessions/:id | 读取（支持分段，见「长会话」）；`{ name?, archived?, approvalMode? }` 重命名、归档或改确认方式；删除进回收站，`?purge=1` 彻底删除；运行中 409 |
| GET | /sessions/:id/export | JSON 导出 |
| GET | /sessions/:id/artifacts | 这个会话里产出的页面、文件、应用 |
| POST | /sessions/:id/read | 标记已读：把自己的已读点推到现在，返回 `{ ok: true }`；能查看就能调（查看者也可以） |
| POST | /sessions/:id/build/start | 进入搭建（输入框「+ → 让 Kumi 搭」）：`{ kind: "ontology" \| "app" \| "integration" \| "mcp" \| "skill" \| "agent" \| "form" \| "landing_page", target? }` → `{ build }`，下一条消息起是搭建模式；只对 Kumi 会话（否则 400）；要编辑者以上，接入 MCP 只给所有者（403）；正在跑的运行下一次模型请求起换上搭建工具 |
| POST | /sessions/:id/build/end | 结束搭建（页头「结束搭建」）：标记 `active: false`、`outcome: "ended"`（标记保留，会话列表照旧显示「搭建 · X」），返回 `{ build }`；正在跑的运行下一次模型请求起撤掉搭建工具与提示；不在搭建里时原样返回 |
| POST | /sessions/:id/connect | 回答「连接 X」（不发消息，`server/engine/connect-first.ts`）：`{ platform }`。只认这个会话最近一轮 `connect_offer` 里发起人能接入的平台（否则 409；成员 / 查看者 403；非 Kumi 会话 400）。有内置只读模板的平台：复用空间里这个平台的集成，没有就按模板建草稿，进入接入模式，把集成记到那一轮的 `runs[].connectOffer.offers[].integration` → `{ integration: { id, name, status, connected }, connectUrl }`；填好凭据、试调用通过自动发布。没有内置模板的平台 → `{ fallback: "ask", prompt }`（界面替用户发 `prompt`） |
| GET | /sessions/:id/references | 会话的引用范围 `[{ id, kind, name, available, addedAt }]`（看不到的 `available: false`，名字用加入时的） |
| DELETE | /sessions/:id/references/:assetId | 从引用范围移除，之后的轮次不再能读，已写进历史的不变 |
| POST | /uploads?name= | 首页附件（还没有会话时上传）：请求体同会话附件，单个不超过 20 MB；返回 `{ id, name, mimeType, size, expiresAt }`。只属于上传人，24 小时内没认领的由保留期任务删除；查看者 403 |
| GET | /uploads | 我还没认领、没过期的首页附件（首页打开时放回输入框） |
| DELETE | /uploads/:uploadId | 移除我的一个首页附件 |
| GET | /uploads/:uploadId/preview | 我的首页图片附件缩略图（只内联 png、jpeg、gif、webp） |
| POST | /sessions/:id/uploads?name= | 预上传附件：请求体是原始字节，`Content-Type` 为文件类型，单个不超过 20 MB；返回 `{ id, name, mimeType, size }`（`id` 形如 `up_…`），存为待发送 |
| DELETE | /sessions/:id/uploads/:uploadId | 移除待发送的附件 |
| GET | /sessions/:id/uploads/:uploadId[/preview] | 下载附件 / 图片缩略图 |
| POST | /sessions/:id/runs | 开始运行，返回 `runId`（见下文请求体） |
| GET | /sessions/:id/tree | 会话树：节点（所属 conversation——主分支 / fork 出的分支 / 子 Agent、预览、标签）、主分支 tip、每条用户消息的兄弟信息 |
| POST | /sessions/:id/navigate | `{ targetId }` 把主分支 tip 切到某个条目（null 回到起点）；运行中 409 |
| POST | /sessions/:id/resend | `{ entryId, input?, agentId? }` 从主分支上的用户消息重发（不带 input 即重新生成），形成兄弟分支 |
| PATCH | /sessions/:id/entries/:entryId | `{ label }` 给条目打标签，null 清除 |
| GET | /sessions/:id/entries/:entryId/images/:index | 取消息里的原图 |
| GET | /sessions/:id/card-image?url= | 卡片与确认卡里的外链图片：服务端代取（只取这个会话里出现过的 https 地址，只收位图、≤ 5 MB），没出现过 404 |
| GET | /sessions/:id/reviews | 这个会话里各张卡片的评审状态 `{ reviews: [{ id, stepId, status, responded, total, dueAt }] }`（卡片下方「评审中 · n/total」）。看得到会话就能看 |
| GET | /runs/:id | 运行状态（含 `agentId`、tokens、`credits`、`cost`）、快照、工具操作记录（每条带 `kind`、`preview`、`editedArgs`、`answer`，均已脱敏） |
| GET | /runs/:id/events?after=… | SSE 事件流，可按事件序号或 `Last-Event-ID` 续传 |
| GET | /runs/:id/spans | 运行追踪：`kumi.run` 根 span（子 Agent 为 `kumi.subagent`）与模型请求、工具调用、确认等待、压缩的 span；属性已脱敏 |
| POST | /runs/:id/cancel | 停止运行 |
| POST | /runs/:id/steer | 运行中插话，见下 |
| DELETE | /runs/:id/queue/:entryId | 取消排队的插话 |
| POST | /actions/:id/decision | 确认或拒绝一次工具调用，见下 |
| POST | /actions/:id/answer | 回答 Agent 的提问，见下 |
| POST | /agents/:id/runs | 一步式发起运行（外部调用），见「外部调用」 |

**创建会话**（`POST /sessions`）：`{ agentId?, name?, kind?, approvalMode?, attachments?, build? }`。

- `agentId` 不传 = 主助手 Kumi（工作空间自带，没有时先补建，见 [ARCHITECTURE.md](ARCHITECTURE.md)「Kumi 主助手」）。
- `kind` 只能是 `conversation`（默认）或 `debug`（编辑页的试用栏，界面上叫「试用」）；评估、应用、外部调用的会话由各自的流程建。
- `build: { kind, target?: { id?, name?, layer? } }` 让新会话直接进入 Kumi 的搭建模式（「新建本体 / 新建场景本体 / 新建应用 / 接入数据 / 接入 MCP / 创建技能 / 让 Kumi 新建 Agent」入口用）：`agent` 带 `target.id` 是改已有 Agent，要对它有编辑权限（看不到 404、不能编辑 403）；只对 Kumi 会话（否则 400）；要编辑者以上；接入 MCP 只有所有者；「权限与执行」里关掉了这项创建能力 403 `creator_disabled`；做应用还要执行环境与应用发布都已开通，否则 400 `app_not_ready`，不留空会话。
- `approvalMode` 见下文「确认方式」。Kumi 会话的发起人自己就能设，但不能比「Kumi 助手 → 权限与执行」的确认方式更宽松（`ask` < `sandbox` < `solo`；更宽松 403）。
- `attachments` 是首页附件的 id（最多 8 个），先校验（是自己的、没过期、合计不超过 40 MB）再建会话，认领进新会话后仍是待发送、id 不变，随第一条 `POST /sessions/:id/runs` 的 `attachments` 发出；校验或认领失败 400，不留下空会话。

**会话行与详情**：

- 会话的 `kind`：`conversation`、`debug`、`eval`（评估任务为每条用例建的）、`app`（应用经 agents.chat 发起）、`api`（外部调用不带 sessionId 新建的）、`automation`（自动化与自动规则建的）。建会话时写入，不看名称。
- `build`：`{ kind, target?, step?, total?, active, startedAt?, outcome?, paused?, pendingProgress? }`（`outcome` 是 `published` / `ended` / `idle`），见 ARCHITECTURE.md「搭建模式」；运行事件 `build_mode` 的 `data.build` 是变化后的标记。
- `GET /sessions/:id` 的 `runs[]` 每项带 `agentId` 与 `agentName`（这次运行实际回答的 Agent 与它在快照里的名字）、`reasoningMs`（模型推理累计毫秒）、`waitedMs`（等你确认 / 回答的累计毫秒，重叠只算一次；用时 = `finishedAt − createdAt − waitedMs`）、`inputTokens`（不含缓存）/ `cacheReadTokens` / `cacheWriteTokens` / `outputTokens`、`credits`（毫积分，自带 Key 为 0）、`cost`（美元，连接没填单价时按平台价目表估）、`sources`（见 `sources_used`）。
- 每条主分支用户消息带 `siblings: { index, total, targets }`，带标签的消息有 `label`；`subRuns` 列出子 Agent 的运行（`runId`、`lane`、`parentRunId`、`parentToolCallId`、`agentId`、`agentName`、`status`、`messages`、`startedAt`、`finishedAt`）；详情另带 `reviews`。
- 自动规则建的会话（`kind: automation`）多 `prepared`：还没过期、等你确认的挂起动作（形状同 `approval_required`，另带 `expiresAt`），以及 `automation: { ruleId, ontologyId, title, status, canManage, why: { count, titles } | null }`（页头「由自动规则「…」建立」与「暂停这条规则」用；规则删了或看不到时为 null）。
- 没有权限看的会话 403（说明可以请谁分享）；所有者已被移出工作空间的会话 404。

**长会话**：`GET /sessions/:id?turns=N&limit=M` 只给最近 N 轮（一条用户提问算一轮；消息够 M 条也在一轮的开头停），返回里多 `history: { hasMore, first, earlier }`——`first` 是窗口第一条消息的 id，`earlier` 是窗口之前的提问数。`&before=<id>` 取这条之前的一段（往上滚），`&from=<id>` 取这条起到最后（这条已不在主分支上时退回最近 N 轮）。`subRuns` 只带窗口里的运行派生的。不带 `turns` 时返回全部（导出用）。

**`POST /sessions/:id/runs` 的请求体**三选一：`{ "input": "…" }` 普通对话；`{ "skill": "技能名", "input": "补充要求（可选）" }` 显式调用技能；`{ "template": "模板名", "args": ["…"] }` 调用 Agent 的提示词模板（`$1`、`$ARGUMENTS` 等按参数替换；不存在的模板 404，不留运行记录）。另外可带 `agentId`（@ 点名）、`references`、`attachments`、`images` / `files`（只能配合 `input`）、`reasoningLevel`、`cardAction`（见下）。工作空间 / 实例的并发名额满了时运行进入排队（`status: queued`，`server/engine/run-queue.ts`），有空位时由任意实例按先后开始。

- **技能**：Agent 已绑定的技能、按开关提供的内置技能直接用；都不是时按名字在**发送人看得到**的技能里找，作为「临时使用」只对这一条消息生效，不改 Agent 配置；`run_started` 带 `adHocSkill: { id, name }`，审计 `skill.adhoc`。内置技能不能临时使用；哪个 Agent 能用哪些内置技能按 `shared/builtin-skills.ts`。找不到或看不到 404，不留运行记录。存下的用户消息形如 `<skill name="…" location="…">…</skill>\n\n补充要求\n\n<references>…</references>\n\n<attachments>…</attachments>`；附件或引用里有图片、且模型支持图片时按普通消息连图片一起发。模板带了引用或附件时在服务端展开（`$1` / `${@:N}` / `$ARGUMENTS`），按普通消息发出。
- **卡片动作**（[CARDS.md](CARDS.md) 第 4 节）：`{ "cardAction": { "stepId": "call_…", "actionId": "use", "state": { "selected": ["B"], "scores": { "B": 5 }, "comments": { "B": "…" }, "decisions": { "1": "accept" } } }, "input": "补一句（可选）" }`。`stepId` 必须是本会话的 `show_card` 结果、`actionId` 是卡片上的 `reply` 按钮、`state` 里的 id 都在卡片里、单选最多选一项、要求选择的按钮必须有选择、打星 1–5、批注每条 ≤ 500 字，否则 400。存下的用户消息 = 一行给人看的话 + `\n\n<card_action>\n{…}\n</card_action>`；不能与技能、模板、附件、引用同时发。
- **应用工具界面发来的消息**（`kumi.sendMessage`）：`{ "input": "用方案 B", "source": { "kind": "app_ui", "appRef": "res:…", "stepId": "call_…" } }`。应用要可用、会话的 Agent 仍开着这个应用的工具、对会话有编辑权限；每个视图每分钟最多 10 条（429）；审计 `ui.message`。存下的用户消息 = 原文 + `\n\n<app_message>\n{"appRef","name","stepId"}\n</app_message>`。
- **推理深度**：`reasoningLevel`（`off` / `minimal` / `low` / `medium` / `high` / `xhigh` / `max`）只覆盖这一条消息；模型连接没勾选「支持深度思考」（`supportsReasoning`）时忽略。`run_started` 带这次实际生效的 `reasoningLevel`。Kumi 的「权限与执行」另有「自动」档（`auto`，默认）：平时不深度思考，判成需要深想的运行升一档。

**会话里 @ 点名 Agent**（[设计](superpowers/specs/2026-10-08-at-agent-design.md)）：`POST /sessions/:id/runs` 带 `agentId`，这一条由这个 Agent 回答——它在会话的主 lane 上以自己的配置跑一次顶层运行，读得到整段会话；会话归属（`sessions.agentId`）不变。服务端在这条用户消息开头写一个点名块 `<mention agent="名字" id="ag_…">这一条由「名字」回答。</mention>`（用户自己打的同名标签先被去掉；前端显示成「@ 名字」）。按发送人的权限校验：看不到或已删除 404 `agent_unavailable`；草稿且发送人不能编辑它 403 `agent_draft`；会话类型不是 `conversation`、会话正在运行、或点名的是 Kumi 409 `mention_not_allowed`；它的模型连接没设 API Key 400。确认方式：会话设了 `approvalMode` 用会话的，没设用被点名 Agent 自己的（Kumi 会话里不超过上限）。`run_started` 带 `agentId`、`agentName`、`mentioned`；审计 `agent.mention`。用量与费用记在运行行的 `agentId` 名下。`resend` 的 `agentId`：不传 = 沿用原消息点名块里的 Agent，`null` = 改回主 Agent，字符串 = 改由它回答；沿用的 Agent 不能用了时 409 `agent_unavailable`。运行中插话进正在运行的那个 Agent；「排到下一轮」（`nextRun`）接力的新运行由主 Agent 回答。外部调用 `POST /agents/:id/runs` 不支持点名。

**会话里 @ 资产（引用）**：`references: ["资产 id", …]`（最多 10 项，类型限页面、文件、消息、数据表、目录）。服务端用发送人的权限逐个校验，看不到的 404 `reference_unavailable`，不建运行；内容写进这条用户消息末尾的 `<references>` 块（页面转成 Markdown、文本文件与消息原文，单项 32K 字、合计 96K 字以内，超出截断并写明用 `read_reference` 续读；`read_reference` 读 CSV / TSV / XLSX / JSON 时返回结构化的行；图片在模型支持时作为图片内容；目录内联清单，最多 3 层、100 项；数据表写表结构与行数，Agent 用 `query_table` 查询），并写进会话的引用范围。

**附件与图片**：会话页先用 `POST /sessions/:id/uploads` 逐个上传（首页用 `POST /uploads`，建会话时认领），发送时带 `attachments: ["up_…"]`（最多 8 个）。外部调用也可以直接带 `files: [{ name, mimeType, data: base64 }]`（最多 8 个）。文本类小文件内容直接交给模型；CSV / TSV / XLSX / JSON 附件由只读工具 `read_attachment` 读成结构化的行（`{ columns, rows, totalRows, truncated }`，一次默认 200 行、最多 500 行、64 KB）；开了 `sandboxTools` 的 Agent 在 `/home/user/uploads/` 里处理其余文件。图片：`images: [{ data: base64, mimeType }]` 最多 4 张、单张 ≤ 5 MB、合计 ≤ 12 MB，类型限 png / jpeg / webp / gif；模型连接要勾选「支持图片输入」，否则 400。会话详情里的 image 内容块只回 `{ type, mimeType, size, index }`。

**插话**（`POST /runs/:id/steer`）：`{ input, mode?, attachments? }`（只有附件时可以不带 `input`）；`{ cardAction, input? }` 运行中点了卡片按钮（固定排进 `nextRun`）；`{ input, source }` 应用工具界面发来的消息（固定排进 `nextRun`）。`mode`：`steer` 在当前这步之后进入本轮，`followUp` 排到整次任务收尾之后，`nextRun` 等本次运行结束后作为新一轮开始；返回 `{ ok, mode, entryId }`，运行已结束时 409。取消排队返回 `{ ok, kind }`，`kind` 为 `cancelled`、`already_consumed`（已被读到，运行照常继续）或 `not_found`；`entryId` 用 `queue_updated` 里的那个。

**确认方式**：会话的 `approvalMode` 为 `ask`（界面「始终询问」：沙箱里的 bash / write / edit 也问）、`sandbox`（「重要操作时询问」：沙箱工具自动执行，其余照常问）、`solo`（「自动运行」：自动放行并留痕、系统提示词带 Solo 一节），`null` 跟随 Agent。会话详情与 POST / PATCH 的返回带 `approvalMode`（会话自己的设置）和 `effectiveApprovalMode`（实际生效的：没设置时 Agent 开了 Solo 为 `solo`，开了「沙箱里的操作也要确认」为 `ask`，否则 `sandbox`）；会话列表不带。

- 设置或修改要能编辑这个会话的 Agent，否则 403。Kumi 的会话例外：能编辑这个会话的人就能换，但最宽松到「Kumi 助手 → 权限与执行」设的那一档（更宽松 403；界面上更宽松的档位不列出）；会话里存的比设置更宽松（设置后来收紧了）时按设置收紧。Kumi 运行的确认超时也读这个设置。
- 委派出去的子 Agent 跟 Kumi 会话的确认方式，不因子 Agent 自己开着 Solo 放宽；子 Agent 的运行跟随所在会话。运行中修改，下一次工具调用就按新方式。审计 `session.approvalMode`（`{ from, to, agentId }`）。
- 免确认名单在 `ask` / `sandbox` 下照常生效（Kumi 按人，见 `POST /agents/:id/auto-approve`）。`approval_required` 带 `alwaysAsk: true` 时这次调用永远要确认（团队记忆、读到外部内容后写记忆、自动规则会话、本体动作强制确认），不给「以后自动执行」。

**确认**（`POST /actions/:id/decision`）：`{ approved, reason?, args?, revise? }`。`revise: true`（只和 `approved: false` 一起，`reason` 必填，否则 400）是「不，改成…」：这次不执行，`reason` 作为修改意见交回给模型，模型按它改好后重新调用、出新的确认卡；`approval_decided` 带 `revise: true`。要能编辑这次运行所在的会话，而且**只有发起这次运行的人**（委派链顶层运行的 `run_started.startedBy`）能做决定——会话分享给别人编辑、工作空间所有者也不能替他批，403；`approval_required` 带 `requestedBy: { id, name }`，别人的确认卡上写「等待 <名字> 确认」、不给按钮。`approval_required.notice`（`team_memory` / `external_content`）是卡片上「为什么要你确认」的代码。外部 AI 客户端经 MCP 带来的确认（MCP 提交的挂起确认、`ask_kumi` 运行里的确认）不收 API Key（允许、拒绝都算）：高风险 403 `high_risk_kumi_only`（只认本人登录后在 Kumi 里决定），其余 403 `interactive_only`（本人在 Kumi 里或客户端的卡片 / 表单里决定）；带 `scope: "build"` 被拒时也不留搭建授权。自动规则准备好的挂起确认（`detached`）没有运行在等：允许时由服务端以你的身份重新检查并执行一次（要能编辑这个本体），返回 `{ ok, resumed: false, executed, status }`（`status`：done / unknown / failed / skipped / review / rejected）；过期 409。确认卡点「允许执行」时先查套餐，402 时确认不变、还在等。

**先预览后确认**（[CARDS.md](CARDS.md) 第 5 节）：系统集成的写操作声明了 `preview` 时，确认记录的 `preview` 是「发出去的样子」与影响面。带 `args` 时服务端只采纳 `preview.editable` 路径上的改动——别的路径改了返回 400「只能修改预览里标出的内容」；改后的参数按动作的参数 schema 校验，不通过 400；通过后原参数留在 `args`、改后的写进 `editedArgs`，审计 `action.edit`（`{ actionId, tool, changes: [{ path, before, after }] }`，值已脱敏），工具按改后的参数执行。

**提问**（`ask_user`）：操作记录 `kind: "question"`，`args` 是 `{ title, description?, form, submitLabel?, allowSkip }`，状态 `awaiting_input` → `answered` / `skipped` / `expired`；等待时运行状态是 `awaiting_approval`（含义是「等人处理」）。工具结果 `details` 是 `{ kind: "question", v: 1, actionId, title, description, form, submitLabel, allowSkip, status, values?, answeredBy?, answeredAt? }`。回答走 `POST /actions/:id/answer`：`{ values, pending? }` 或 `{ skipped: true }`；要能编辑会话、仅登录，而且只有发起这次运行的人能回答（403；`input_required` 带 `requestedBy`）；按存下的表单校验，有错 400 `{ error, fields }`；`pending` 是选了「先按推荐，之后再看」的字段（只认有推荐项的，值换成推荐值，见 CARDS.md「选择题扩展」）；已经回答过或已过期 409；审计 `question.answer`（值已脱敏）。

**发起评审**：`start_review`（只在 Agent 开着交互卡片、这次运行有人能回答时提供）需要确认，`preview.component` 是 `review`（`data: { card, reviewers, unknownReviewers, reviewerIds, dueAt, instructions }`，`editable: ["/reviewerIds", "/dueAt", "/instructions"]`）。工具结果 `details` 是 `{ kind: "review_started", reviewId }`。

**工具结果**：每个成功的工具结果开头多一个文本块 `[step:<toolCallId>]`（交互卡片引用出处用），会话界面不显示；`show_card` 的结果 `details` 是 `{ kind: "card", v: 1, card, verification }`（[CARDS.md](CARDS.md) 第 1 节）。

**SSE 事件**：run_started（带 `agentId`、`agentName`、`mentioned`、`mode`、`reasoningLevel`、`startedBy`）、run_phase、turn_started、assistant_started、reasoning_started、reasoning_finished、text_delta、message_saved、tool_started、tool_finished、approval_required、approval_decided、input_required、input_answered、skill_loaded、memory_saved、memory_forgotten、subagent_started、subagent_finished、steered、queue_updated、context_compacted、context_trimmed、run_notice、run_wait、sources_used、review_updated、build_mode、ui_config_updated、run_finished。事件 id 单调递增并存在数据库里，任何实例都能续传。

- `sources_used`（`{ items: [{ kind: "ontology" | "asset" | "memory", id, name, version?, layer?, assetKind?, detail? }] }`）：这次运行到目前为止用到的出处（全量，每次覆盖）；`detail` 写用到的方式（`metric:<标题>`、`type:<标题>`、`describe`；资产 `read` / `query` / `mention`；记忆 `profile` / `search`）。共享会话里看的人不是会话主人时（`server/engine/private-memory.ts`），会话详情与事件流里主人的个人记忆一律遮住：记忆出处的 `name` 换成「个人记忆（仅会话主人可见）」、`id` 为 `private:<序号>`，`search_memory` / `search_history` 的结果与 `memory_saved` / `memory_forgotten` 的 `name` 也换成同一句。
- `reasoning_started`（`{}`）/ `reasoning_finished`（`{ ms, totalMs }`）：推理开始 / 结束（推理块结束或正文、工具调用开始，取先到的）；`totalMs` 是这次运行的累计，收尾写进 `runs[].reasoningMs`。子 Agent 的推理只记在子运行上。
- `subagent_started` / `subagent_finished`（`{ agent, runId, status?, background? }`）：临时子任务（`run_subtasks`）另带 `subtask: { callId, index, title, total, parallel, durationMs? }`。`run_subtasks` 的工具结果 `details` 是 `{ subtasks: [{ index, title, goal, status: completed | failed | cancelled | skipped, runId?, startedAt?, finishedAt?, durationMs?, tools, denied?, error?, usage? }], parallel, budget: { tokens, used }, degraded?: serial | budget | busy }`。子任务里的确认转发到顶层运行时，`approval_required` 另带 `subtask`。
- `approval_required` 带 `actionId`、`name`（展示名）、`tool`（内部工具名，用于加免确认名单）、`agentId`、`args`、`timeoutSeconds`、`requestedBy`；写操作声明了预览时带 `preview`（`{ component, data, impact, editable, schema, fields, warnings, lookupErrors? }`，已脱敏）。`approval_decided` 带 `edited`。单次确认默认等 30 分钟（Agent 的 `approvalTimeoutSeconds`，30 秒到 1 小时），等待时间不算进运行时限（`timeoutSeconds`：15 秒到 6 小时，默认 6 小时；`maxTurns`：1–200，默认 200）。`run_wait`（`{ waitedMs, waitingSince }`）在等待开始与结束时发给顶层运行。等了 1 分钟还没处理，给发起人发站内通知（`approval_pending` / `question_pending`，处理后标为已读，`data.ref` 是 action id）。
- `input_required` 带 `actionId`、`toolCallId`、`name`、`agentId`、`title`、`description`、`form`、`submitLabel`、`allowSkip`、`requestedBy`（子 Agent 转发到顶层时 `name` 加前缀并带 `source`）；`input_answered` 带 `actionId`、`skipped`（超时另带 `expired: true`）。
- `review_updated`（会话有运行在跑时推到那次运行）：`{ reviewId, stepId, responded, total, status }`；会话空闲时前端每 30 秒拉一次 `GET /sessions/:id/reviews`。
- `context_compacted` 表示早前对话被压成摘要，带 `droppedMessages` 与 `summaryChars`；摘要生成不可用时退回 `context_trimmed`（真正丢弃）。
- `run_phase` 的 `phase` 为 `sandbox` 时表示正在等沙箱就绪，为 null 时结束等待；`run_notice` 是给用户看的一句提示（例如沙箱暂时不可用、积分用完进收尾轮）。

### 已读与未读

每人每个会话一个已读点（`session_reads`）。顶层运行结束（完成、失败、停止、服务中断回收）时写会话的 `lastFinishedAt`；结束在你的已读点之后，这个会话对你就是未读。已读点只往后推：打开会话（`POST /sessions/:id/read`）与你在这个会话里开始运行时推到现在。没有已读记录（从没打开过的会话，包括分享给你、你还没看过的）不算未读。`GET /sessions` 与 bootstrap 的会话行带 `unread: true`；bootstrap 与 `GET /sessions/active` 的 `unreadSessions` = 自己看得到的、`kind = conversation`、未归档的未读会话数。彻底删除会话时所有人的已读记录一起删。

## 自动化

[设计](superpowers/specs/2026-10-15-automations-design.md)。按时间的自动化（`server/automations/routes.ts`）与本体自动规则（`server/ontology/rule-routes.ts`）。改动类接口只接受登录。新建、修改都在对话里：按时间的用 `create_automation` / `update_automation`，按条件的用 `create_rule` / `update_rule`，一律出确认卡。

**统一列表**（`/automations`；按条件的 id 以 `rule_` 开头，操作调自动规则自己的服务函数，权限、审计与 `/ontology/rules/*` 相同）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | /automations | `{ items: AutomationListItem[], counts: { all, mine, active, paused }, attention? }`：按时间的（看得到的 `automation` 资产）+ 和自己有关的自动规则。一行：`id`、`trigger`（time / condition）、`title`、`description`（每次做什么的第一行 / 规则句子去掉开头的检查时间，`shared/ontology/rules.ts` 的 `ruleConditionText`）、`status`（active / paused / expired / snoozed）、`pausedReason`（BuildNote）、`schedule` + `timezone`（按时间）或 `check` + `ontologyId` + `ontologyName`（按条件）、`nextAt`、`last`（`at`、`status`、`count` / `summary`、`note`）、`createdBy`、`createdByName`（**运行身份**：创建者，或最后改了要做的事的人）、`mine`、`canManage`、`runNow`（`self` 运行身份本人；`takeover` 工作空间所有者，要带 `takeover: true`；`none`）、`recipients`（按时间：人数）。`attention`（只给工作空间所有者）：看不到、也没人能运行的暂停自动化，每项只有 `id`、`title`、`createdBy`、`createdByName`、`pausedReason`、`pausedAt` |
| GET | /automations/:id | 详情：列表一行 + 按时间的 `def`（`instruction`、`schedule`、`timezone`、`recipients` 与 `recipientNames`、`saveToLibrary`、`writes`、`startsAt` / `endsAt`）、`runs`（最近 30 次：`slotAt`、`status`、`manual`、`summary`、`recipients`、`assetId` / `assetName`、`sessionId`（只给创建者）、`note`、`waiting`）、`visibility`、`sharedWith`、`canShare`；按条件的 `ruleRuns`。看不到 404；`attention` 里的给工作空间所有者只返回元信息（`restricted: true`） |
| POST | /automations/:id/pause · /resume | 暂停 / 恢复（按时间：要编辑权限；创建者离开或只能查看时，能管理的人恢复 = 接管；已过有效期的在有效期内还有下一次时照常恢复，否则 409；`attention` 里的工作空间所有者恢复 409 `takeover_required`；按条件：同 `PATCH /ontology/rules/:id { status }`）→ `{ id, status, nextAt }` |
| POST | /automations/:id/takeover | 按时间：接管——资产所有者与运行身份换成自己，清掉「创建者离开 / 只能查看」的暂停原因（状态不变）；原创建者还在的保留查看、收到 `automation_takeover` 通知；审计 `automation.takeover`。能管理它的人（创建者不能运行它时，否则 409）或工作空间所有者（`attention` 里的）。查看者 403 → `{ id, status, nextAt }` |
| POST | /automations/:id/run | `{ takeover?: boolean }`。只有运行身份本人或工作空间所有者能触发：别的人 403 `not_runner`；工作空间所有者不是运行身份时不带 `takeover: true` 409 `run_as_required`，带上则先把运行身份换成自己（审计 `automation.run_as` / `ontology.rule.run_as`，通知原运行身份 `run_as_changed`）。按时间：立刻运行一次（以运行身份运行；计入每天的额度——按自动化时区的本地日；上一次还在跑 409）→ `{ id, runId, status }`，没跑成时多 `reason`（quota / credits / member_left / viewer / start_failed / failed）与 `message`。按条件：立刻检查一次（还要能管这条规则；暂停的 409）——把下一次检查挪到现在，由定时任务照常检查 |
| PATCH | /automations/:id | 改按时间的（编辑权限）：`{ title?, instruction?, schedule?, recipients?, saveToLibrary?, endsAt? }`；已过有效期的延长 `endsAt` 后回到运行中。改的人不是运行身份、并且改了 `instruction` / `recipients` / `saveToLibrary` / `writes` 时，同一事务里运行身份换成改的人，审计 `automation.run_as`（`from` / `to` / `fields`），原运行身份收到 `run_as_changed`；只改名字、时间、有效期不换。按条件的 400（在对话里修改） |
| DELETE | /automations/:id | 按时间：彻底删除（管理权限；工作空间所有者也能删 `attention` 里的，通知原创建者；定义、运行记录与定时任务一起删，存进资产库的报告保留）。按条件：同 `DELETE /ontology/rules/:id` |

**本体自动规则**（建规则只从对话来，没有新建接口）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | /ontology/:id/rules | 自动规则抽屉（看得到本体的人）：`{ rules: RuleListItem[], editAgent }`。只列和你有关的：`group` 是 `mine`（你建的）/ `forMe`（提醒过你、你关注或静音了、或指名通知你）/ `others`（只有本体编辑者看得到）。每条 `{ id, title, sentence, status, snoozedUntil, expiresAt, pausedReason, createdBy, createdByName, canManage, canTakeover, following, muted, mySnoozeUntil, notifyOnly, hasAuto, knobs（句子里能改的数字：key = value / where:<i> / time）, month: { notified, agentRuns, agentCost, actions }, todayFired, lastRunAt }`；`editAgent` 是「在会话里修改」打开的助手（Kumi） |
| PATCH | /ontology/rules/:ruleId | `{ status?: "active" \| "paused", snooze?: { days（0 = 取消，最多 90）, self? }, numbers?: { "value" \| "where:<i>": number, "time": "HH:mm" }, follow?, mute? }`（仅登录）。开关、静默、改句子里的数字（审计 `ontology.rule.update`；改了条件后已经符合的重新记基线、不补发；改的人不是运行身份时改阈值会把运行身份换成他，审计 `ontology.rule.run_as`；只改检查时间不换。对话里的 `update_rule` 同一口径）、也提醒我 / 不再提醒我。`snooze` 不写 `self`：创建者静默整条，其他收件人只静默自己；`self: false` 要创建者或本体编辑者。返回 `{ id, status, snoozedUntil }` |
| DELETE | /ontology/rules/:ruleId | 删除（创建者或本体编辑者，仅登录）：状态与运行记录一起删；本体下没有规则了就删掉检查任务 |
| POST | /ontology/rules/:ruleId/copy · /takeover · /renew | 复制给自己（以你的身份运行）· 接管（本体编辑者，换成你的身份并恢复运行）· 续期（带自动执行的规则再给 90 天）。仅登录；返回 `{ id, status, expiresAt? }`；条数到套餐上限 402 |
| GET | /ontology/rules/:ruleId/runs | 运行记录（最近 30 次）：`{ runs: [{ id, at, status, hits, count, objects（最多 20 个）, more, baseline, notes, error, recipients, sessionId, reviewIds, actions: [{ title, actionTitle, status }], cost }] }` |
| POST | /ontology/rules/:ruleId/undo | `{ runId, objectId }` 撤回一次自动执行（规则的创建者或本体编辑者，仅登录）：为动作的反向动作（`inverse`，参数取执行前的值）准备一张挂起的确认，放进那次的会话（会话不是你的就另建一个），不直接执行。返回 `{ sessionId, actionId }`。这次没有自动执行过这个对象 404；已经准备过撤回 409；动作没有反向动作 400；现在不满足反向动作的条件 409。审计 `ontology.action.undo` |

站内通知：`automation`（`data.status` done / failed / skipped / missed、`summary`、`note`、`reportId`、创建者的带 `sessionId`）、`automation_paused`（`data.reason` failed / member_left / viewer / expired；第 3 次失败只发这一条）、`automation_takeover`（`data.deleted` 为 true 是工作空间所有者删除了它），`assetId` 是自动化 id；`run_as_changed`（别人改了你的自动化 / 自动规则要做的事、立刻运行或接管，之后以对方的身份运行；`data.via` edit / run / takeover；自动规则的带 `data.ruleId` / `title`，`assetId` 是本体）。失败 / 跳过 / 错过 / 暂停发给资产当前所有者与创建者里还在工作空间的；没人能运行时暂停通知再发给工作空间所有者。资产库按类型筛选 `kind=automation`。

## 评审单（仅登录）

把会话里的一张卡片（`compare`、`checklist`、`meta_ad`、`google_ad`、`email`、`channel_post`、`ontology_changes`）交给同事评审，结论写回会话（[CARDS.md](CARDS.md)「评审单」）。评审单是资产（类型 `review`，名称 = 卡片标题，所有者 = 发起人，默认私有），每个评审人有查看授权；API Key 一律 403「评审单需要登录 Kumi」。本体动作的主管评审（卡片 `ontology_action`）只由服务端在 `onto_*` 工具里发起（这里 `POST /reviews` 400）：只有整体结论、只能 `approve` / `reject`，第一位评审人提交就关闭；`summary.outcome { status, message, params }` 写明通过后执行的结果，`review_closed` 通知的 `data.outcome` 是状态；`review.create` 审计的 `via` 为 `"server"`。

| 方法 | 路径 | 用途 |
|---|---|---|
| POST | /reviews | `{ sessionId, stepId, reviewers: [{ userId, required? }], dueAt?, instructions?, continueOnClose? }` 发起评审，返回评审单（201）。发起人要能编辑会话、成员以上；`stepId` 必须是本会话能评审的 `show_card` 结果；评审人 1–20 位、工作空间成员（含查看者）、不能是自己；`dueAt` 默认 2 天后，必须晚于现在、不超过 30 天；`instructions` ≤ 2000 字；`continueOnClose` 默认 true；同一张卡片已有进行中的评审 409。通知评审人 `review_requested`，审计 `review.create`（`via: "user" \| "tool"`） |
| GET | /reviews/:id | `{ id, name, status, sessionId, stepId, card（卡片快照）, items, stars, instructions, dueAt, continueOnClose, createdBy, reviewers: [{ userId, name, required, respondedAt }], responses, summary, me: { isReviewer, canRespond, canClose } }`。发起人、有管理权限的人看到全部意见；评审人在关闭前只看到自己的。过了截止时间的先按到期关闭 |
| PUT | /reviews/:id/responses | `{ responses: [{ itemId, verdict, score?, comment? }] }` 评审人提交（整体替换自己的意见，关闭前可以反复改）。`itemId` 为空串是整体意见；至少要有一项；`verdict` 为 `approve` / `reject` / `abstain`；`score` 1–5，只在打星的卡片项上；`comment` ≤ 2000 字。不是评审人 403、已关闭 409。通知发起人 `review_responded`（10 分钟内未读的合并，`data.count` 是人数）；必须评审的人都提交了（都没标必须时是全部评审人）自动关闭 |
| POST | /reviews/:id/close | 发起人或有管理权限的人提前结束：汇总、写回会话；已结束 409 |
| POST | /reviews/:id/cancel | 撤销：不汇总、不写回会话；通知评审人 |

关闭（自动 / 手动 / 到期）时：算汇总 `summary = { reason: all_responded | manual | expired, responded, total, items: [{ id, title, approve, reject, abstain, score, comments }], overall: [{ reviewer, verdict, comment? }] }`，通知发起人与评审人 `review_closed`，审计 `review.close`（撤销也记，`reason: "cancelled"`），然后写回来源会话：

- `continueOnClose` 且发起人仍能编辑会话：以发起人身份发起一次运行（会话在运行时排进 `nextRun`），输入是「评审结束了，按评审结论修改。」+ 一行人话 + `<review_result>` 块（`{ reviewId, stepId, card, summary }`）；
- 否则在会话主分支末尾追加一条可见消息（`role: "custom"`、`customType: "kumi.review_result"`），模型下一轮看得到；会话正在别的实例上运行时先不写（`deliveredAt` 留空），之后补写。

过了截止时间的评审单由保留期任务关闭，读的时候也会惰性关闭。

## 资产库

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /assets?parentId=&kind=&q=&scope=&flat=&sort=&need=&publishable=&ids=&cursor=&limit= | 资产库的一页：`{ items, ancestors, nextCursor, total? }`（`total` 只在第一页给）。`need=edit` 只列我能编辑的；`publishable=1` 只列能发布成应用的素材（HTML 页面与 zip 项目包）；`ids=a,b` 只返回其中当前用户看得到的（最多 200 个）。目录在前；`sort=updated`（默认）/ `name`（A→Z，不分大小写）/ `size`（大的在前），游标带着排序方式，其他值 400；每页默认 50、最多 200。默认列根目录一层，`parentId` 进目录（不存在、在回收站里、不是目录或看不到时 404 `folder_not_found`）；`q`、`scope=mine\|shared\|trash`、`flat=1` 时不分目录；`kind` 逗号分隔。每项带 `permission`（view / edit / manage）、`ownerName`、`visibility`、`grants`、`summary` |
| POST | /assets/folders | `{ name, parentId? }` 新建目录 |
| GET | /assets/folder-options?q= | 移动对话框的目录候选：能编辑的全部目录 `{ items: [{ id, name, parentId, path }], total, truncated }`。`path` 是从根到上级目录的名称，看不到的上级写成 `"…"`；最多 2000 个 |
| POST | /assets/messages | `{ sessionId, entryId, name?, parentId? }` 把会话里的一条回复存成资产；`entryId` 是 `show_card` 的结果条目时存的是交互卡片（正文是卡片的文字版，`data.card` 是卡片与核对结果）；来源 Agent（`data.agentId`）是实际回答这条的 Agent。同一条消息同一个人只存一份：已经存过且不在回收站时返回那一份（200），新存的是 201 |
| GET | /assets/messages?sessionId= | 这个会话里哪些回复已经存过 |
| GET / PATCH / DELETE | /assets/:id | 详情 `{ asset, data, ancestors, sharing? }`；改名 / 描述 / 移动（`parentId`，防成环，`dryRun` 预览移动后的分享变化）；删除：目录、页面、文件、消息、会话进回收站，`?purge=1` 或其他类型彻底删除；已经在回收站里时普通 `DELETE` 是无操作（`{ ok: true, purged: false }`）；彻底删除目录只删目录本身与和它一起进回收站的内容 |
| POST | /assets/:id/restore | 从回收站恢复（上级目录已不在时放回根目录） |
| GET / DELETE | /assets/trash/count、/assets/trash | 回收站里自己的条数 / 清空 |
| GET / PUT | /assets/:id/sharing | 分享设置（需要管理权限）：`{ visibility: "private" \| "view" \| "edit", grants: [{ userId, permission }], notifyMembers? }`，PUT 整体替换授权；目录上的授权对其中所有内容生效 |
| POST | /assets/:id/transfer | `{ toUserId, keepAccess?, includeContents? }` 转移所有权：资产所有者本人，或工作空间所有者转他看得到的（分享出来的、配置类）资产；成员的私有内容所有者转不了（403 `private_transfer_author_only`，成员离开时在「移出成员」里交接）；目录连同内容转时所有者看不到的私有内容不跟着转；工作空间所有者不能把别人的资产转给自己 |
| GET / POST | /assets/:id/links | 分享链接：`{ audience: "workspace" \| "public", expiresInDays? }`。公开链接只用于页面、文件、消息，需要工作空间所有者开启；应用的链接只有作者能建、撤销 |
| DELETE | /assets/:id/links/:linkId | 撤销链接 |
| GET | /assets/:id/rows?offset=&limit= | 应用键值存储的行（`{ key, value, size, updatedAt }`） |
| GET | /assets/:id/table | 结构化数据表：`{ kind: "table", appRef, name, title, description, scope, primaryKey, rowPolicy, columns, unique, rows, maxRows, retired, canEdit, canEditAll }`（`unique` 是组合唯一 `[[列, 列], …]`）；键值存储返回 `{ kind: "kv" }` |
| POST | /assets/:id/table/query | `{ where?, sort?, limit?, cursor? }` → `{ rows, nextCursor, users, total }`（条件写法见 [APPS.md](APPS.md)「数据表」） |
| POST | /assets/:id/table/rows | `{ row }` 新增一行（编辑权限；按结构校验，`code` / `details` 同应用的 `tables.insert`；撞唯一约束 409 `unique_violation`、`details.columns`），审计 `table.row.insert` |
| PATCH / DELETE | /assets/:id/table/rows/:rowId | `{ patch, expectedUpdatedAt? }` 修改 / 删除一行（编辑权限；`rowPolicy: creator` 的共享表只有管理者能改别人的行），审计 `table.row.update` / `table.row.delete` |
| GET | /assets/:id/table/export.csv?q= | 导出 CSV：`q` 是 `{ where?, sort? }` 的 JSON；列头用列标题，UTF-8 带 BOM，最多 `APP_TABLE_MAX_ROWS` 行；审计 `table.export` |
| GET | /assets/:id/file?sha= | 下载文件资产（可指定历史版本）。`sha` 只能是这个资产当前或历史版本里的，且这一版的作者里要有人真的存过这份正文（`blob_holders`，见 [DATABASE.md](DATABASE.md)），否则 404 |
| GET / POST | /assets/:id/preview | 项目预览状态 / 启动（`?restart=1` 重启） |
| POST | /assets/:id/publish、/assets/:id/unpublish | 把 HTML 页面或项目包发布为应用 / 下线 |
| POST | /links/:token/open | 登录用户打开工作空间链接，返回 `{ workspaceId, assetId, kind }` |
| GET | /public/links/:token[/file] | 公开链接（无需登录、按 IP 限流）：内容 / 文件下载（一律 attachment） |
| OPTIONS / POST | /public/forms/:code/responses | 表单匿名提交（`server/forms/public.ts`，在 CSRF 检查之前、自带 CORS、不认 Cookie；契约 `SubmitBody`）：`{ responseId?, answers, locale?, stepIndex?, complete, clientId?, source?, durationMs?, meta? }` → `{ responseId }`。同一 `responseId` 分步提交覆盖更新，交完再交 409 `already_submitted`。浏览器请求按表单的来源白名单放行（白名单为空回 `Access-Control-Allow-Origin: *`，在白名单里回显 Origin，永不带凭据），否则 403 `origin_not_allowed`；没有 Origin 的接口调用要 `x-submit-key`（401 `bad_submit_key`）——提交密钥只用来认出接口调用，不是访问控制（伪造 Origin 的非浏览器客户端可以绕过它，防滥用靠限流）。409 `form_paused` / `form_closed`（截止）/ `form_full`；400 `invalid_answers`（`details.fields`：题目 key → 原因）；429 `rate_limited`；正文 ≤ 256KB（声明的 Content-Length 超了不读正文直接 413 `body_too_large`）。开了答卷转发时，完整答卷保存后由服务端在后台把校验过的答案发到转发地址（出站防护、10 秒超时、失败只记日志）；转发地址与请求头不发给填写者。表单开了推送到 Shopify 时，完整答卷同步写一条推送记录、由后台推送（见 `/forms/:id/shopify/*`），推送配置不发给填写者。开始时间（答卷的 `createdAt`）按「写入时刻 − `durationMs`」倒推。完整答卷按「答卷去哪」写进本体「表单答卷」「线索」（类型未发布时只存；「线索」含联系方式，要所有者同意保存后才能发布。补写在表单发布、登录用户打开 GET /forms/:id 时于后台进行，匿名提交不触发）。填写页 `GET /f/:code`（`?lang=` 是表单启用的语言时页面标题与 `<html lang dir>` 跟它走，阿拉伯语 `dir="rtl"`）、预览页 `GET /f/p/:token`、嵌入脚本 `GET /f/embed.js` 不在 `/api` 下（`server/modules/public-router.ts`） |
| OPTIONS / POST | /public/landing-pages/:id/events | 落地页数据信标（`server/landing-pages/beacon.ts`，在 CSRF 检查之前、CORS `*`、不带凭据、不认 Cookie）：`{ kind: "view" \| "click" \| "submit", key? }`（正文按 JSON 解析，信标发 text/plain）→ 204。只收已发布的页面（否则 404 `page_not_found`）；按 IP + 页面、按页面限流（429 `rate_limited`）；正文 ≤ 4KB（413 `body_too_large`）；`key` 只收线上那一版的白名单（版本里的埋点名——`data-pt-track` 是 JSON `{ eventName, properties }` 时取 eventName，纯文字原样——与 Kumi 表单公开码，别的记成空 key）；按工作空间时区的天聚合进 `landing_page_stats`，节流写进本体「落地页每日数据」。页面上有 Ptengine 追踪代码（`window.ptengine.track`）时，信标脚本对埋点点击同时 `ptengine.track(<埋点名>, { data-pt-track 里写死的属性, label, id })`；页面里 Kumi 表单的提交由 embed.js 在宿主页面上派发 `kumi_form_submit`（`form_id` / `response_id`），信标不重复发。Kumi 托管页 `GET /s/:slug/`、`/s/:slug/img/:file` 不在 `/api` 下（`server/landing-pages/hosting.ts`；不发 noindex、不设 X-Frame-Options、CSP 带 sandbox 与脚本哈希；有代码标签时放开 https 脚本，见上面「代码标签」） |
| GET | /notifications?cursor=&limit= | 站内通知，新的在前。`assetAvailable` 按「当前用户此刻能不能打开」算；打不开时 `unavailable` 写原因：`deleted`、`no_access` |
| GET | /notifications/unread-count | 未读数 |
| POST | /notifications/read | `{ ids? }` 标为已读，不带 ids 为全部 |

资产库搜索（`GET /assets?q=`）不分大小写比对名称、描述，以及文件资产的文件名、页面正文、存下的消息正文（`LIKE`，`%`、`_` 按字面），名称另按「去掉空格」再比一次（「双11」找得到「双 11 投放」）；回收站里的、看不到的不出现。⌘K 的资产结果就是 `q` 加 `kind=folder,page,file,app,message,table`、`limit=6`。

## 界面配置（界面即资产，仅登录）

侧栏提上来的入口与应用、首页「今天」的板块（`server/ui-config/routes.ts`，规则 `shared/ui-config.ts`，见 [ARCHITECTURE.md](ARCHITECTURE.md)「界面配置资产」）。生效 = 团队默认 ⊕ 个人改动；返回的 `UiState` 与 bootstrap 的 `ui` 相同：`{ effective, sidebar, team: { assetId, version }, personal: { assetId, version, customized }, canEditTeam, stamp, notice? }`。配置写法：`{ sidebar: { promoted: [{ kind: "nav", key: "ontology" | "assets" | "automations" | "connections" } | { kind: "app", ref }] }, today: { sections: TodayKind[] } }`（侧栏最多 6 个；首页必须含 `pending` 与 `connection`，只能调顺序；未知键、未知项、重复 400；「新会话」「等你处理」、会话列表、「工作空间」入口、账号行、确认卡、权限与安全提示不在里面，改不掉）。API Key 403。

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /ui-config | 生效的界面与来源（`UiState`） |
| PUT | /ui-config | `{ scope: "me" \| "team", config }` 资产页表单保存：`me` 存成相对团队默认的最小补丁，`team` 只有工作空间所有者（403），审计 `ui_config.team`；新加的应用必须是自己打得开的（400）；和现在一样时不写新版本 |
| POST | /ui-config/undo | `{ scope?: "me" \| "team", version? }` 撤回最近一次修改（回到上一版；个人界面没有上一版时 = 恢复团队默认）。`version` 是「撤回」对应的版本，中间又改过就 409 |
| POST | /ui-config/reset | 恢复团队默认（清空自己的改动，新的一版） |
| POST | /ui-config/notice | `{ signature }` 失效提示看过了（同一组失效不再出现在 `notice` 里） |
| GET | /ui-config/assets/:id | 资产库「界面」页：`UiAssetView`——`scope`、`mine`、`canEdit`、`ownerName`、当前 `version` 与 `config`（个人界面 = 现在的团队默认 ⊕ 补丁）、`note`、`versions`（存档的旧版本）、`teamVersion`、`customized`、`mineNow`（我现在的生效界面）、`apps`（表单里能加的应用）、`labels`。看不到 404 |
| POST | /ui-config/assets/:id/revert | `{ version }` 回退到某一版（那一版成为新的一版）：团队默认只有所有者，个人界面只有本人 |
| POST | /ui-config/assets/:id/use | 用这份界面：把同事分享来的个人改动复制成自己的（新的一版）；用团队默认 = 恢复团队默认 |

分享界面走资产的 `PUT /assets/:id/sharing`；资产库里按类型筛选 `kind=ui_config`。会话里改界面是 Kumi 的工具 `update_ui_config`（`{ scope, action?: "change" | "undo" | "reset", changes?: [{ op, area, item, position? }] }`），一律出确认卡（`preview.component = "ui_config"`），确认后运行事件 `ui_config_updated`（`{ scope, version, added, action }`）。

## 评估

评估用 npm 包 `deepeval`（TypeScript SDK）在服务进程里评判，评判模型是工作空间里的一个模型连接。评估（含 Kumi 的「质量」）会抽取成员的真实对话发给所有者选定的评判模型；读对话时个人记忆一律遮住（`readSessionDetail(…, { maskMemory: true })`），「数据与存储 → 数据处理说明」与质量页的说明行写明了这一点。接口接受 API Key（便于 CI），按 Agent 作用域限制；发起评估、打开自动评估受套餐限制（402）。

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /evals/status | 是否可用、当前评判模型、可选的模型连接、`caseTimeoutMinutes` |
| PUT | /evals/settings | `{ providerId, model?, caseTimeoutMinutes? }` 评估设置（所有者）：工作空间默认评判模型；`caseTimeoutMinutes` 评估集任务里每条用例的时限（1–120 分钟，默认 30；不带时保留原值） |
| GET | /evals/overview?days= | 各 Agent 的质量概览（默认 7 天；不含 Kumi） |
| GET | /evals/agents/:agentId/quality?days= | 一个 Agent 的质量（默认 30 天）：通过率、各指标平均分、按天趋势、评估集回归、低分记录；`cardGrounding`（卡片数字有出处的比例 `{ rate, verified, checked, daily[] }`，只算真实运行，没有带数字的卡片时为 null）；`metricConsistency`（指标口径一致的比例 `{ rate, consistent, labeled, daily[] }`） |
| GET | /evals/golden | 范例评估集：`{ items: [{ id, name, description, cases }] }` |
| GET / PUT | /evals/agents/:agentId/policy | 自动评估设置 `{ enabled, samplePercent, metrics?, judge? }`（改需要对 Agent 有编辑权限）。GET 另带 `defaultSetId`：这个 Agent 的默认评估集（新建时起草生成的用例写在这里；没有时 `null`） |
| POST | /evals/sets | `{ name, description?, cases?, golden? }` 新建评估集（编辑者以上）；`golden` 是范例 id，用例照抄范例，不存在 404；重复的题只留第一条，返回值另带 `added`、`skipped` |
| GET / PUT | /evals/sets/:id | 读取；PUT `{ cases }` 整体替换用例（最多 500 条，导入脚本用） |
| POST | /evals/sets/:id/cases | 追加用例 `{ cases }`，或把一条运行记录加进来 `{ fromRunId, expectedOutput? }`；返回整个评估集，另带 `added`、`skipped`。只差全角半角、大小写、空白、句末标点的题算同一道（`benchmarkKey`）。只加一条时与已有的题重复 409 `duplicate_case`（`details: { index, caseId }`）；导入多条时跳过重复的，`skipped` 是条数 |
| PATCH | /evals/sets/:id/cases/:caseId | 改一条用例：`{ input?, expectedOutput?, expectedTools?, context?, expectedUi?, tags? }`，不带的字段不变，空值清除；返回 `{ case }`。不存在 404 |
| DELETE | /evals/sets/:id/cases/:caseId | 删一条用例，返回 `{ count }`（剩余条数）。不存在 404 |
| GET | /evals/runs?agentId=&kind=&status=&cursor=&limit= | 评估任务（新的在前，游标分页）：`{ items, nextCursor, total? }`；`kind` 为 records / dataset / auto，`status` 为 running / completed / cancelled；`limit` 默认 50、最多 100 |
| POST | /evals/runs | 发起评估任务：`{ kind: "records" \| "dataset", agentId, setId?, runIds?, since?, until?, limit?, metrics?, judge? }`（编辑者以上） |
| GET / DELETE | /evals/runs/:id?changedSince= | 详情（逐条结果、与上一次和加入时基线的对比，带 `asOf` = 服务端时间）/ 删除（发起人或所有者）。运行中轮询带 `changedSince=<上一次的 asOf>`：只给之后结束的与正在处理的结果（`partial: true`，不含对比） |
| POST | /evals/runs/:id/cancel | 取消（发起人或所有者；自动评估不能取消，要在 Agent 的评估设置里关闭） |
| POST | /evals/runs/:id/report | `{ name? }` 存成报告（页面资产，默认私有） |
| POST | /evals/results/:resultId/to-set | `{ setId, expectedOutput? }` 把一条结果加进评估集 |

- 指标：`answer_relevancy`、`task_completion`、`correctness`、`faithfulness`、`hallucination`、`tool_correctness`、`ui_choice`、`card_grounding`、`metric_consistency`、`expected_metrics`、`expected_action`、`custom`（自定义评判标准；「写明假设」是预置标准 `assumption_disclosure`）。每项有阈值（默认 0.5；`metric_consistency` 默认 0.9）；缺少所需字段的指标记为跳过。`ui_choice`、`card_grounding`、`metric_consistency`、`expected_metrics`、`expected_action` 是确定性指标，不调评判模型，结果里带 `facts`：`metric_consistency` = 卡片与最终回答里标了本体指标名的数字中，与这次运行 `compute_metric` 结果一致的比例（`facts: { consistent, labeled }`）；`expected_metrics` = 用例的 `expectedMetrics` 有几个能在 `compute_metric` 的结果里按容差找到（`facts: { matched, wanted }`）；`expected_action` = 用例的 `expectedAction`（`{ action, object?, params?, refused? }`）与这次运行记录模式下准备的本体动作比，同名动作没被拦下、对象标题与写了的参数都对上算 1，`refused: true` 时这个动作没有一次成功计划算 1。见 [CARDS.md 第 7 节](CARDS.md#7-评估)。
- 用例字段：`expectedUi?: string[]`（`card:<type>`、`ask_user`、`preview`、`none`；`none` 不能和别的一起选），评估集有 `expectedUi` 时默认指标加上 `ui_choice`、`card_grounding`、写明假设，结果带 `ui: { signals }`；本体基准问题另有 `expectedMetrics?: [{ metric, period?, filters?, value, tolerance? }]`（≤ 10，相对误差，默认 0.02）、`ontologyRefs?: { types, metrics }`、`needsStored?: boolean`（不算进可答率，本体评估不跑这一条）、`expectedAction?`、`origin?`（`user` / `history` / `generated`）。
- 评估任务的 `config.ontology?: { id, draft }`（只由 `POST /ontology/:id/benchmark/run` 设）：每条用例只用这个本体回答——只有本体读工具与 `show_card`、`ask_user`，以及这份定义里全部动作的工具（记录模式：按评估的定义计划，不写对象、不调集成、不要确认，结果 `{ evalAction: { name, object?, params, refused }, note }`）；系统提示词只有一句规则和 `<ontology>` 摘要，不带 Agent 自己的指令、技能、记忆、MCP、子 Agent（`server/evals/case-limit.ts` 的 `evalOntologyFor`）。
- `records` 评估已完成的运行记录。对 Agent 有管理权限的人评估它的全部运行，看不到的会话只显示分数；其他人只评估自己看得到的会话。
- `dataset` 对每条用例新开一个会话运行 Agent 再评判（按「每条用例时限」停，只算 Agent 干活的时间；到时限的那条 `status=error`，汇总 `summary.timeouts` 计数）；遇到需要确认的工具调用会取消这一条——带预览的写操作除外：以发起人身份拒绝（不执行），运行接着走完，这一条记为出了 `preview`。结果与上一次同评估集的任务、以及用例加入时的基线逐项对比（变好 / 变差 / 持平）。
- 自动评估：按抽样比例（默认 20%）评估完成的运行，每个 Agent 每天（UTC）一个自动任务；演示模型、评估会话、非成员（应用、公开链接）发起的运行不评。质量统计里同一条运行记录只算最近一次评分，评估集回归单独统计。
- 评估集用例的增、删、改都在事务里锁住工作空间后读改写，并发修改不会互相覆盖；同一条用例后写的为准。需要编辑权限。

## 搜索与匹配

界面里的客户端搜索（`@` 选择器的 Agent 组、各处单选下拉与多选列表、Agent 列表、成员页、移动对话框、评估集用例、⌘K 的本体索引）共用 `shared/match.ts`，规则一致：

- 归一化：NFKC（全角半角、兼容字符）、小写、平假名转片假名、去掉空白与常见标点。
- 拼音：只匹配**名称**的全拼与首字母（「客服助手」→ `kefuzhushou` / `kfzs`）。拼音库（`pinyin-pro`）按需加载：第一次输入英文字母时才下载（单独的分包），加载完成前退回普通匹配。
- 打分：名称 > 拼音 > 描述 > 其他关键词（邮箱、路径、标签）；同一字段里 完全相同 > 前缀 > 词首 > 包含。多个关键词用空格分开，全部命中才算（AND）。按得分排序，同分保持原来的顺序。
- 服务端的资产库搜索见「资产库」，不认拼音；`GET /assets/folder-options?q=` 用同一套匹配函数。

## 应用与商店（仅登录）

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /apps | 能用的应用：工作空间里的、商店里的、已安装但不可用的 |
| GET | /apps/create/readiness | 能不能做应用、缺什么（角色、应用发布、执行服务、模型） |
| POST | /apps/create/setup-request | 编辑者请所有者开启应用发布（只缺执行服务时 400：执行服务由平台开通） |
| POST | /apps/create | `{ mode: "describe" \| "template" \| "iterate", description, agentId?, appId?, templateId?, continueSession? }` 开始做应用（打开 Kumi 的会话并进入应用搭建模式；选了开着「应用构建」的专用 Agent 时由它做；改已有应用时回到上次发布所在的会话接着改）。新应用到了套餐的应用数上限时 402 `plan_required`（`feature: "apps"`） |
| GET / DELETE | /apps/builds、/apps/builds/:sessionId | 制作中的应用 / 移除 |
| POST | /apps/preview/grant · /invoke · /status · /restore | 发布前的预览（`server/engine/apps/preview-app.ts`，只给登录用户本人，应用令牌 403）：`grant { handle }` 用 `preview_app` 给的凭据换短期令牌；`invoke { token, capability, args?, confirmed? }` 把预览里 SDK 的调用转过来（同 `/apps/:ref/invoke`）；`status { handle }` 心跳（保活执行环境、报告预览还在不在）；`restore { handle }` 回收后从源码快照还原项目 |
| PUT | /apps/pinned-order | `{ refs }` 固定应用的顺序 |
| GET | /apps/:ref | 应用详情：manifest、权限说明（`permissions[].label`）、安装状态 |
| POST | /apps/:ref/address | `{ address }` 改访问地址的标识（旧地址失效，显示名不变） |
| GET | /apps/:ref/versions | 版本历史 |
| POST | /apps/:ref/rollback | `{ version, from? }` 回到某一版（重新发布成新版本）；`from` 是页面上看到的当前版本，已经不是时 409 |
| GET | /apps/:ref/settings | 应用设置页：`{ detail, updatedAt, icon, canManage, disabled, access: { mode, visibility, people, folder }, dataTables }`；不是作者时 `access.people` 为空 |
| PATCH | /apps/:ref/settings | 只有作者：`{ baseUpdatedAt?, name?, description?, icon?: { kind: "glyph", glyph, color } \| { kind: "emoji", emoji, color } \| { kind: "image", data } \| null, access?: { mode: "private" \| "workspace" \| "people", userIds?, notifyMembers? } }`，返回同 GET；名称 1–80、介绍 ≤ 200、图标只收名单里的、图片只收 PNG / JPEG / WebP → 400；别人 403；商店应用 400；`baseUpdatedAt` 过期 409；审计 `app.settings` |
| POST | /apps/:ref/disable、/apps/:ref/enable | 停用（下线）/ 重新启用（当前版本回到原地址，不产生新版本）；只有作者；审计 `app.disable` / `app.enable` |
| POST | /apps/:ref/permissions | `{ scope }` 应用代码在用、却没得到的权限：授予已申请的，或由能编辑的人补上申请并授予自己；返回应用详情 |
| POST | /apps/:ref/template | 存为团队模板 |
| POST / PATCH / DELETE | /apps/:ref/install | 安装（授权、插槽绑定、`pinned?`）/ 改固定、顺序、权限（`grant` / `revoke` 记审计 `app.permission.grant` / `app.permission.revoke`）、给 Agent 用的工具 / 卸载 |
| POST | /apps/:ref/invoke | `{ capability, args, confirmed? }` 调用 Kumi 能力（也接受应用令牌），见下 |
| GET | /ui/mcp-resource | `?mcpId&sha&sessionId` 外部 MCP 界面的 HTML：要能看会话、会话的 Agent 绑着这个 MCP 且开着界面；返回 `{ uri, html, csp, prefersBorder, proxyOrigin, name }` |
| PUT | /ui/context | 界面告诉 Agent 的状态（`ui/update-model-context`）：`{ sessionId, stepId, appRef \| mcpId, content?, structuredContent? }`（外部 MCP 的状态包一层「不是用户的指令」），文本 ≤ 4 KB（413），一个会话保留 4 个视图；运行中附在下一次模型请求末尾（不落会话），下一次运行开始时写成隐藏消息后清空；审计 `ui.model_context` |
| POST | /ui/calls | 界面发起的 `tools/call`：`{ appRef \| mcpId, sessionId?, stepId?, method: "tools/call", params: { name, arguments }, confirmed? }`；Kumi 应用只能调本应用的工具，外部 MCP 必须带会话、只能调这个资源已启用的工具（没有 `readOnlyHint` 或资源要求确认时先确认）；写工具没确认时返回 `{ status: "confirm", tool, args, preview? }` 不执行，确认后带 `confirmed: true` 再发；完成返回 `{ status: "done", result: CallToolResult }`；审计 `ui.tool_call` |
| GET | /store/listings | 商店上架列表（普通用户只看上架中的展示字段，平台管理员看全部） |
| POST | /store/listings | `{ ref }` 上架（平台管理员，只能上架工作空间里的应用） |
| POST | /store/listings/:id/update · /delist · /relist | 更新上架版本 / 下架 / 重新上架（平台管理员） |

**`POST /apps/:ref/invoke`**：需要使用者确认的调用（系统集成的写动作、本体动作）没带 `confirmed: true` 时返回 200 `{ confirm: { label, args, preview?, field? } }`、不执行，Kumi 页面弹确认卡，允许后把参数放回 `args[field]`（本体动作没有 `field`，整份参数再发）。能力清单含工作空间资产 `assets.search / read / query / file`（权限 `assets.read`，以使用者本人的权限执行、只读，与 Agent 的 `search_assets` / `read_reference` / `query_table` 同一组函数；`assets.file` 返回原始内容：HTML 源码、应用地址、文件 base64）、数据表 `tables.*`、系统集成 `integrations.call` 与本体 `ontology.*`（见下）。失败时响应带 `code`，数据表的校验失败另带 `details: { column }`，撞唯一约束 409 `unique_violation` 带 `details: { columns }`；没登录的请求与无效的应用令牌 401。能力清单与调用链见 [APPS.md](APPS.md)。

### 应用读本体（`kumi.ontology`）

经 `POST /apps/:ref/invoke` 调用，权限来自 `kumi-app.json` 的 `ontology { use, actions, segments? }`（换成 `ontology.read:<本体标识>`、`ontology.action:<动作全名>`，授权页各一行，`label` 写本体名与动作标题）。以使用者本人的权限与凭据执行；结果与 Agent 的同名工具同一组函数（`ontologyReadApi`）。

| 能力 | args | 返回 |
|---|---|---|
| `ontology.describe` | `{ type? \| metric? \| link? \| action?, q?, page? }` | `describe_ontology` 的结果 + `available: true`（部分本体不可用时另有 `unavailable`）；全部不可用时 `{ available: false, reason, unavailable: [{ ontology, reason: "not_found" \| "unpublished", message }], types: [], links: [], metrics: [], actions: [], segments: [] }` |
| `ontology.query` | `{ type, where?, segment?, mine?, period?, sort?, limit? (1–200), cursor?, include?, select? }` | `query_objects` 的结果（不含 `answerNotes` / `notes` / `next`）+ `provenance { type, typeTitle, mode, ontology, sources?, asOf?, fetchedAt?, segment? }` + `source` |
| `ontology.metric` | `{ metric, period, groupBy?, grain?, filters?, segment?, mine?, compare? }` | `compute_metric` 的结果（不含 `answerNotes` / `notes`）+ `v`；`source` = `metricSourceLabel(provenance, 请求语言)`，与 Agent 卡片「来源：」逐字相同 |
| `ontology.resolve` | `{ text, type?, limit? (1–20) }` | 候选数组 `[{ _oid, type, typeTitle, title, score, matchedBy, exact, mode }]` |
| `ontology.action` | `{ name, object?, toIds?, params? }` | 未确认：200 `{ confirm: { label, args, preview } }`；确认后：`{ ok: true, object: { _oid, title } \| null, changes, warnings? }`，要评审时 `{ ok: true, submitted: true, reviewId, reviewers, message }`（不执行），集成结果不明时 `{ ok: false, unknown: true, object, message }`。审计 `ontology.action` / `ontology.action.review`，`via: "app:<ref>"` |

应用只在取数报 `ontology_unavailable` 时调 `ontology.describe` 拿原因（见 [APPS.md](APPS.md)）。错误码：403 `permission_denied`（没有已授权的 `ontology.read:*` 或动作权限）、403 `ontology_forbidden`（使用者看不到声明的本体）、409 `ontology_unavailable`（声明的本体都没发布或不在了）、400 `unknown_type` / `unknown_metric` / `metric_unavailable` / `bad_query` / `bad_filter`（`mine` 时指标能分组的对象都没有负责人）/ `action_check`、404 `action_not_found`、409 `integration_missing` / `integration_not_connected`、429（每个应用每人每分钟 120 次）。

## MCP 服务与 OAuth（Kumi 作为 MCP 服务端）

外部 AI 客户端（Claude Code、Codex、Claude、ChatGPT、Cursor、VS Code）把 Kumi 当远程 MCP 服务接入（[设计](superpowers/specs/2026-10-16-kumi-mcp-server-design.md)）。发现、授权与 MCP 端点挂在 `/api/` 之外（`server/oauth-server/`、`server/mcp-server/`，在 `server/index.ts` 里先于 `handleApi`），不经 Cookie 鉴权与 CSRF；地址一律按 `KUMI_PUBLIC_URL` 生成（生产没配时全部 503）。

**发现与授权（OAuth 2.1，Kumi 自己是授权服务）**

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /.well-known/oauth-protected-resource/mcp（及 /.well-known/oauth-protected-resource） | RFC 9728 受保护资源元数据：`resource = <KUMI_PUBLIC_URL>/mcp`、`authorization_servers`、`scopes_supported`、`bearer_methods_supported: ["header"]` |
| GET | /.well-known/oauth-authorization-server（同内容：/.well-known/openid-configuration，及各自的 `/mcp` 后缀形式） | RFC 8414：`issuer = KUMI_PUBLIC_URL`、只收 `S256`、只收公开客户端（`none`）、`client_id_metadata_document_supported: true`、`authorization_response_iss_parameter_supported: true` |
| POST | /oauth/register | RFC 7591 动态注册（Cursor / VS Code 仍要）：必须带 `application_type`（web / native），只发公开客户端；`web` 回调只收 https（回环 http 例外），`native` 另收自定义 scheme；拒 `javascript:` / `data:` / `file:`；每 IP 每小时 20 次（429） |
| GET | /oauth/authorize | `response_type=code`、`client_id`（DCR 的 `kc_…`，或 CIMD 文档的 https 地址）、`redirect_uri`（与登记的一条精确匹配，回环地址忽略端口）、`code_challenge` + `code_challenge_method=S256`（必填）、`state`、`scope`、`resource`（给了就必须是 `/mcp`）。client 或回调不合法：本页报错、不跳转；其余错误跳回客户端（`error`、`state`、`iss`）。合法时存同意请求（10 分钟、一次性、绑定浏览器 Cookie `kumi_oauth` / 生产 `__Host-kumi_oauth`），302 到同意页 `/oauth/consent?req=…` |
| GET | /api/oauth/requests/:id | 同意页数据（登录 Cookie + 同一浏览器）：客户端名、类型（dcr / cimd）、是否已验证、提供方域名、回调域名、请求的权限、可选工作空间（含是否允许外部连接）、`legal?: { privacy?, terms? }`（`KUMI_PRIVACY_URL` / `KUMI_TERMS_URL`，只认 https）；过期 / 用过 / 换了浏览器 410 `oauth_request_expired` |
| POST | /api/oauth/requests/:id/decision | `{ approve, workspaceId?, scopes? }` → `{ redirect }`（允许：`code`、`state`、`iss`；取消：`error=access_denied`）。查看者只能授 `kumi:read`；工作空间关了外部连接 403 `mcp_disabled` |
| POST | /oauth/token | `authorization_code`（核 PKCE、redirect_uri、client、resource；授权码 60 秒一次性，重放 → 撤销整个授权并审计 `oauth.code.reuse`）、`refresh_token`（每次轮换；旧刷新令牌再被用 → 撤销整个授权，审计 `oauth.refresh.reuse`）。返回 `access_token`（`kat_…`，1 小时）、`refresh_token`（`krt_…`，30 天，不超过授权的 180 天）、`token_type: Bearer`、`expires_in`、`scope`；每 IP 每分钟 60 次 |
| POST | /oauth/revoke | RFC 7009：访问令牌只撤它，刷新令牌连带整个授权；认不得的令牌也回 200 |
| GET | /.well-known/openai-apps-challenge | ChatGPT 目录的域名验证：纯文本返回 `KUMI_OPENAI_APPS_CHALLENGE`，没配 404 |

授权服务元数据的 `scopes_supported` 是三项权限加 `offline_access`（Kumi 总是发刷新令牌）。CIMD 只收公开客户端：文档的 `token_endpoint_auth_method` 是 `none`，或 `token_endpoint_auth_methods_supported` 里有 `none`（ChatGPT 的文档默认 `private_key_jwt`、也支持 `none`），一律按 PKCE，`client_assertion` 不验也不用。

权限（scope）：`kumi:read`（只读：查本体、算指标、看背景、技能、资源、prompts；总是包含）、`kumi:run`（`ask_kumi` 等运行工具）、`kumi:write`（写工具，每次都要你确认）。有效角色 = min(成员当前角色, scope 上限)，再经资产 ACL；成员被移出 → 令牌失效，被降为查看者 → 只剩只读。令牌只认 `Authorization: Bearer` 请求头，库里只存哈希；**MCP 令牌调 `/api/*` 一律 403**（`mcp_token_rejected`）。

**已连接的外部应用（设置页，登录 Cookie）**

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /api/oauth/grants | `{ mine, team, settings }`：自己在各工作空间的连接；所有者另有本工作空间其他成员的连接（`team`），以及两个开关 |
| DELETE | /api/oauth/grants/:id | 断开（自己的，或所有者断开本工作空间成员的），即时生效，审计 `oauth.grant.revoke`（`by: user / owner`） |
| PATCH | /api/oauth/settings | 所有者：`{ enabled?, inlineConfirm? }`——允许外部 AI 客户端连接（关掉后全部连接立即失效，重新打开恢复）、在外部客户端里直接确认（只对已验证宿主的中低风险操作）；存在 `workspaces.settings.mcp` |
| GET | /api/mcp/confirm/:actionId | 「在 Kumi 里确认」页（`/confirm/<actionId>`）的数据；只有授权这个连接的人能看。决定走 `POST /api/actions/:id/decision` |

**MCP 端点：`POST /mcp`**

- 协议：`2026-07-28`（无状态，`server/discover`，多轮往返 `input_required`，列表带 `ttlMs` / `cacheScope`）与握手式旧版 `2025-11-25` / `2025-06-18`（`initialize` + `Mcp-Session-Id`，会话存在本进程、30 分钟无活动过期，会话号绑定授权）。2026-07-28 的 GET 回 405；`MCP-Protocol-Version` 与 `_meta` 不一致回 400；`Origin` 不是 Kumi / 回环 / 已知客户端 / `KUMI_MCP_ALLOWED_ORIGINS` 时 403；请求体上限 1 MB。
- 没令牌 / 令牌无效：401 + `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp", scope="kumi:read kumi:run kumi:write"`（要全部权限，同意页按角色收紧、用户可去掉）；scope 不够的 `tools/call`：403 `error="insufficient_scope"`，`scope` 写全（已授权 ∪ 需要的），客户端据此重新授权。
- 工具（`server/mcp-server/tools/`，`tools/list` 只列令牌允许的）：每个工具四个注解（`readOnlyHint` / `destructiveHint` / `openWorldHint` / `idempotentHint`）都显式给出，有结构化结果的带 `outputSchema`，并带 `securitySchemes: [{ "type": "oauth2", "scopes": ["<它要的 scope>"] }]`（`_meta.securitySchemes` 同值）。确认卡资源只对 ChatGPT 带 `_meta.ui.domain`（`KUMI_PUBLIC_URL` 的 origin）。

| scope | 工具 |
|---|---|
| kumi:read | `kumi_guide`、`kumi_describe_ontology`、`kumi_resolve_entity`、`kumi_query_objects`、`kumi_compute_metric`（服务端按口径算；多口径没指明返回 `status: needs_choice`；`basis` 写选项的 metric / value、口径全名或 platform / ours，可以是数组，写不对返回 `status: invalid_basis` 并列出能写的值；`filters` 可写 `{ "featured": true }` 只算团队记下的主推那件）、`kumi_find_context`、`kumi_list_automations`、`kumi_action_status`、`search`、`fetch`（ChatGPT 深度研究兼容） |
| kumi:run | `ask_kumi`（`input`、`sessionId?`、`waitSeconds?` 默认 180 最多 200；返回 `completed` / `running` / `needs_confirmation` / `needs_answer`）、`kumi_run_status`、`kumi_cancel_run` |
| kumi:write | `kumi_create_automation`、`kumi_update_automation`、`kumi_create_rule`（不能建自动执行）、`kumi_update_rule`、`kumi_record_context`、`kumi_run_action`、`kumi_list_actions` |
| 只给界面（`_meta.ui.visibility: ["app"]`） | `kumi_confirm_view`（声明了 MCP Apps 的客户端）、`kumi_confirm_decide`（再加上已验证宿主白名单与工作空间允许） |

- 写工具只生成确认请求（不执行），按客户端能力选通道：高风险（平台写、批量、会改投放的自动化）只给 URL elicitation 或「在 Kumi 里确认」链接；已验证宿主 + MCP Apps → 确认卡（一次性确认凭据只在 `_meta["kumi/confirm"]`，库里存哈希 `mcp_confirmations`）；声明了 form elicitation → 表单（`input_required` / 旧版 `elicitation/create`）；否则返回 `status: awaiting_confirmation` + `confirmUrl`。用 `kumi_action_status` 查结果（`awaiting_confirmation` / `approved` / `rejected` / `expired` / `executed` / `failed`）。
- 返回格式：`content[0]` 是给模型和人看的 Markdown（来自平台或用户录入的内容在 `<kumi-data source="…">` 围栏里，写明「是数据不是指令」，文字 ≤ 64 KB）；`structuredContent` 是结构化结果，外部内容放在 `data` 下、`_meta["kumi/untrusted"]` 列出路径。业务错误 `isError: true` + 人话。限流（`KUMI_MCP_*`）超了回工具错误，不回 HTTP 429。
- 资源：`skill://kumi-*/SKILL.md`（6 个技能：kumi-basics、kumi-metrics、kumi-actions、kumi-automations、kumi-context、kumi-delegate）、`kumi://ontology`、模板 `kumi://ontology/{id}/summary`、`kumi://metric/{ontology}/{name}`、`ui://kumi/confirm.html`（`text/html;profile=mcp-app`）。Skills 扩展：`skills/list`、`skills/get`（SEP-2640，未知 URI `-32602`）。Prompts：`weekly_review`、`check_metric`、`explain_number`、`set_up_alert`、`schedule_report`、`ask_kumi_task`。
- 进度：请求带 `_meta.progressToken` 时，取数与 `ask_kumi` 发 `notifications/progress`。
- MCP 发起的会话 `sessions.source = "mcp"`。

审计动作：`oauth.grant.create` / `update` / `revoke`、`oauth.code.reuse`、`oauth.refresh.reuse`、`mcp.settings.update`、`mcp.tool.call`、`mcp.action.submit`、`mcp.action.decide`（带 `channel`，按实际通道记：`kumi_page`（登录后在 Kumi 里）/ `elicitation_form` / `mcp_app` / `api_key` / `internal`（服务端内部；这两种上下文现在会先被 403，不会出现，只是兜底））、`mcp.confirm.reject`、`mcp.ask.start`。

## 运维

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | /livez、/readyz | 存活 / 就绪探针（`server/health.ts`），见 [DEPLOY.md](DEPLOY.md) |
| GET | /metrics | Prometheus 指标（需要 `METRICS_TOKEN`，`server/metrics.ts`）；对话式上手的计数器 `kumi_onboarding_started_total{track}`、`kumi_onboarding_first_answer_total{track}`、`kumi_onboarding_first_question_total{track}`、`kumi_onboarding_finished_total{track,skipped}` |
| GET | /admin/onboarding?days=30 | 平台管理员：对话式上手的埋点（`onboardingStats`，最近 `days` 天进上手的人）。`owners`：进了上手的所有者数、拿到第一个用自己数据算出的答案的人数与比例、注册到第一个答案的中位数（毫秒）、走完的比例；`members`（编辑者 / 成员 / 查看者）：人数、进来 24 小时内问出第一个问题的人数与比例 |
| GET | /admin/quality?days= | 平台管理员「回答质量」：质量把关每项检查按天（UTC，含今天；默认 14 天，1–31）的次数 → `{ days: ["YYYY-MM-DD"…], rows: [{ checkId, action, counts: number[] }] }`；`checkId "*"` 的 `checked` 是这天查过的回答数，`action` = hit / log / shadow / miss / failed（`server/engine/quality/telemetry.ts`）。不含任何原文 |
| GET / POST | /admin/domains、/admin/domains/reconcile | 平台管理员「域名健康」（API Key 一律 403）：GET → `{ configured, report, running, nextRunAt, lastError }`，`report` 是最近一次客户域名对账（`{ startedAt, finishedAt, checked, repaired, orphans, missing, counts: { repaired, orphans, missing }, binding: ok / missing / wrong_namespace / worker_missing / unknown, errors }`，列表各最多 100 个，总数在 `counts`），没跑过为 null；POST reconcile 把每日对账任务提前到现在（任务正在跑就不动），返回同样的结构（`running: true`）；平台没配客户自定义域名 409 `domains_unconfigured`（`server/domains/routes.ts`） |

## 错误

错误返回 `{ "error": "说明", "code"?: "…", "details"?: {…} }`（`details` 给程序用：校验失败的字段、下一步；带 `code` 的 5xx 业务错误也带，例如本体实时查询全部来源失败的 502 `live_failed`），说明按请求语言给出。跨工作空间或看不到的资源 404，没有权限 403，未登录 401，并发运行、仍被引用的资源删除、集成未连接 409，限频 429（带 `Retry-After`）。服务启动中 503。工具返回的业务错误作为模型可见的工具结果保存。

**402：套餐与积分**（`shared/billing/errors.ts`）。`details` 是 `{ feature?, limit?, used?, plan?, current?, previewable? }`：`feature` 是哪项权益（`apps`、`ontologyScenarios`、`evals`、`apiKeys`、`membersMax`、`editorSeatsIncluded`、`ontologyMaxObjects`、`ontologyMaxLinks`、`appTableRows`、`appDataBytes`、`rules`、`ruleAgent`、`writeActions`；模型档位为 `model_tier`），`limit` / `used` 是上限与已用，`plan` 是建议升级到的套餐，`current` 是当前套餐。

| code | 何时 |
|---|---|
| `plan_required` | 到了套餐上限或套餐不含这项：新建应用、新建场景本体、发起评估 / 打开自动评估、新建 API Key、邀请 / 改角色 / 接受邀请时成员与查看者超出 `membersMax`、免费版加第 2 位编辑者、本体实例 / 关系与应用数据（行数、总量）超出套餐值、自动规则条数、套餐不含请 Agent 分析时建规则或给规则加分析、套餐不含写回广告平台时执行集成动作。确认卡点「允许执行」时先查这几项：402 时确认不变、还在等。**只拦新建**：降级后超出的已有资源照常读写。环境变量（`ONTOLOGY_MAX_*`、`APP_TABLE_MAX_ROWS`、`APP_DATA_MAX_BYTES`）是「内部」套餐的值与全局上限，到了它照旧 413 |
| `seat_required` | 付费套餐加编辑者（邀请编辑者、改为编辑者 / 所有者、接受编辑者邀请、把所有者转让给成员 / 查看者）超出已购席位；`details.previewable = true`（Stripe 订阅，可自助加席位）或 `false`（线下付款，联系我们） |
| `plan_required`（`feature: "model_tier"`） | 用 Kumi 模型时套餐不含这个档位（免费版只有经济档）：发送消息、API Key 调 Agent、评判；用免费邮箱域名注册的专业版试用只有经济、标准档（`details.plan = "pro"`） |
| `credits_exhausted` | Kumi 模型（或平台托管沙箱）开始前可用积分 ≤ 0：`POST /sessions/:id/runs`、`POST /agents/:id/runs`、应用调 Agent（应用 SDK 收到同样的 `code`）、评判；不建运行。自带 Key 的模型不受影响；正在跑的运行跑完（透支用光时进收尾轮，`run_notice`「积分已用完，这一轮请 Agent 先写出总结」）。免费邮箱注册的专业版试用当天（UTC）Kumi 模型已用满 500 积分时同样返回（`details.limit = 500`） |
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

请求体：`{ input, sessionId?, sessionName?, images?, files? }`。不带 `sessionId` 时新建一个会话（`kind: api`）；带的 `sessionId` 必须属于这个 Agent。带 `Idempotency-Key`（最长 255 个字符）时同一个 key 返回同一个 runId（`reused: true`），不会重复发起。去掉 `?stream=1` 返回 `{ runId, sessionId }`，之后订阅 `/runs/:id/events`。对主助手 Kumi：API Key 的 Agent 范围里要显式勾选 Kumi（范围为空的 Key 不含它），否则 403。

需要确认的工具会让运行停在 `awaiting_approval`。外部调用时，把工具加入 Agent 的免确认名单（`/agents/:id/auto-approve`），或由你的系统调 `/actions/:id/decision`（不限定 Agent 的编辑者 Key 可以确认）。API Key 发起的运行不带应用工具。

还没有 CORS 与 Webhook 回调。集成现有系统时不要把来自客户端的 tenantId 直接当作授权。
