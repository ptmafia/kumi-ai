# Kumi Headless：让 Ptengine 直接使用 Kumi 能力（2026-10-27）

> 状态：**设计与接口契约草案，待用户与 Ptengine 团队评审**。这一阶段不写产品代码。
> 契约草案：[`2026-10-27-headless.openapi.yaml`](2026-10-27-headless.openapi.yaml)（OpenAPI 3.1，只写契约、未实现；实现后迁到 `help/api/`，并照 `tests/help-openapi.test.ts` 的做法加契约测试）。
> 给评审看的静态方案页：`~/Downloads/kumi-research/2026-10-27-Kumi-headless-方案.html`。
> 依据：用户 2026-10-27 决定「kumi headless 化，ptengine 可以直接使用 kumi 能力」（方案页 `2026-10-27-Kumi作为Ptengine背后的AI-方案.html` 里的 B「无界面后端」）；`2026-10-25-Ptengine集成需求.md`；仓库 main `50557bb6` 的对外能力（REST、MCP 服务端、决策台、试点指标）；技能 `ptengine-custom-app`、`ptengine-mcp-multi-profile`。
> 凡是写「**需 Ptengine 确认**」的，都是公开资料和开发文档里看不出、也没法实测的，没有替 Ptengine 编。

---

## 0. 一句话与范围

**一句话**：把 Kumi 的四件事——**算对的数**（问数、口径）、**主动发现**（「今天」）、**确认后执行**（暂停、调预算，可撤回）、**团队口径与背景**——做成一套有版本、有身份、有计量的合作方接口（Partner API），Ptengine 的界面和 Ptengine 的 AI 直接调用；广告凭据、写操作、确认闸、审计只留在 Kumi 一处。

**按「Ptengine 团队是 Kumi 的第一个开发者客户」来做**：契约先行、只加不改、错误码稳定、有 SDK、有沙箱、有变更日志。

**在范围内**：能力面与优先级、合作方凭据、租户开通、用户身份断言、广告与 Ptengine 数据的授权位置、确认闸的 headless 做法、白标、结果格式、推送、计量、试点指标、合规、SLA 与限流、版本与 SDK、差距清单、分阶段路线。

**不在范围内**：价格与两家公司之间的结算价（只做到计量）；Kumi 新界面（Kumi 自己的工作台继续保留，作为参考客户端和试点工具）；Ptengine 的界面设计（只给可嵌入的确认卡、接入页和参考实现）；Ptengine 写类工具（暂停弹窗、切 A/B 流量）——等 Ptengine 开放后按同一道确认闸接入，见 §16 第三阶段。

---

## 1. 设计原则

1. **一套能力，两扇门**。
   - **REST 门**（`/partner/v1/*`）：给 Ptengine 的界面和后端用——拿结构化的卡片、发现、确认，自己画。
   - **MCP 门**（现有 `/mcp`，加一种合作方令牌）：给 Ptengine 的 AI（PT AI Insight、右侧 AI 助手）用——像现在的 Claude、ChatGPT 一样调 Kumi 的确定性工具。
   - 两扇门落到同一层服务（`computeMetric`、`todayFor`、`decideApproval`、决策台回执……），不各写一套。MCP 服务端今天已经是「给 AI 客户端用的 headless Kumi」，REST 门是把同一批能力换成「给宿主程序用」的形状。
2. **写操作只在 Kumi**。广告平台凭据、执行、审计、撤回只有一份。Ptengine 不存广告令牌、不直接调广告平台。
3. **宿主可以画，不能批**。宿主可以自己画确认卡，但「允许」要带着 Kumi 能验证的「这个人此刻在场」的证据；模型（不管是 Kumi 的还是 Ptengine 的）永远拿不到批准的钥匙；高风险操作的最后一下默认发生在 Kumi 的源（嵌入式确认卡）里。
4. **数字带出处，不只给文字**。每个数都有结构化的口径、期间、来源、取数时间和「替你做了哪些选择」，宿主照原样展示；自由文字只是补充。
5. **先证明，再隐身**。白标开关存在，但受质量门槛约束；试点期默认联合署名，数字出处行写明由谁计算。
6. **Kumi 不失明**。所有回答、发现、确认都在 Kumi 的会话和审计里；宿主侧的「看了 / 点开 / 忽略」经埋点回传；试点三个数在 headless 下照样算得出来。
7. **不过度设计**。第一阶段只做问数、发现、确认执行三件 + 撑起它们的身份、推送、计量；其余按优先级排后面，契约先占位（标 `x-stability: planned`）。

---

## 2. 方案页里 B 的三条风险，怎么正面解决

| 风险（方案页原话） | 这份设计里的解法 | 剩下的风险 |
|---|---|---|
| **界面、确认卡、广告接入要 Ptengine 来做，排期在别人手里** | ① Kumi 提供三个「可直接用」的件：**嵌入式确认卡**（复用 MCP Apps 的 confirm-app，Kumi 源 iframe）、**托管接入页**（接广告平台，按宿主品牌显示）、**参考卡片渲染**（用 Ptengine 设计组件写的 React 参考实现，可整段拷走）。② **第一阶段的试点入口由 Kumi 团队用 Ptengine 自定义应用平台做成官方应用**（Ptengine 只需审核、上架给试点工作空间），不占 Ptengine 下半年排期；第二阶段 Ptengine 团队再把 PT AI Insight、首页提示位接上同一套接口。③ 宿主侧需要写的只剩「调接口、按卡片数据画」——确认卡和接入页都可以不画。 | 第二阶段原生接入仍看 Ptengine 排期；但那时契约已被第一阶段的官方应用跑通 |
| **Kumi 看不到用户，试点指标量不到** | ① 所有回答、发现、确认、执行都落在 Kumi 的会话、`actions`、`decision_receipts` 与审计里，`server/pilot` 原样能读（§11 列了要补的三处小改）。② 宿主埋点接口 `POST /telemetry`：发现显示 / 点开 / 忽略、卡片出处展开、确认卡显示（只传编号不传内容）。③ 「这条回答不对」接口直通现有 `answer.feedback`。④ 试点协议里写明 Kumi 团队可以看试点租户的会话（数据处理协议允许的范围内），出错能复盘。⑤ 第一阶段入口是 Kumi 自己做的官方应用，界面埋点完全在 Kumi 手里。 | 第二阶段 Ptengine 原生界面的埋点靠 Ptengine 按契约回传；不回传时「在用」只能按服务端调用估（写进契约的必选埋点） |
| **还没验证过的引擎挂在 Ptengine 品牌下** | ① **白标开关受质量门槛约束**（§7）：试点期默认联合署名，出处行写「由 Kumi 计算」；达到门槛（真实问题基准 ≥ 90% 算对、首问 p90 ≤ 15 秒、两周无一票否决的错数）后才允许全白标。② 每个回答带**核对状态**（`verification.status`：`verified` / `degraded` / `no_numbers`）与**假设**（期间、口径、样本门槛、默认口径），宿主必须原样显示假设，`degraded` 时显示提示。③ 分不清就问不猜（`needs_choice` 原样交给宿主问用户）。④ 按能力的开关与租户级熔断：某项能力出问题可以只关这一项（例如只关自动执行，保留问数）。⑤ 「这条回答不对」直通 Kumi，有修复时限（§13）。⑥ 所有写操作都先确认、可撤回，错了也落在一张确认卡上，不会悄悄改投放。 | 门槛达到前 Ptengine 客户会看到「由 Kumi 计算」；这是有意的 |

---

## 3. 总体架构

```
Ptengine 的界面                      Kumi（headless）                         数据源 / 执行
┌─────────────────────────┐   REST  ┌──────────────────────────────────┐   ┌─────────────────┐
│ 试点官方应用（阶段 1，Kumi 做）│──────▶│ /partner/v1  合作方网关            │   │ Meta / Google /  │
│ 首页 AI 发现位（阶段 2）     │ 合作方令牌│  · 合作方令牌 + 用户断言 → ctx.partner │──▶│ Shopify（凭据只  │
│ PT AI Insight / 右侧助手    │+用户断言 │  · 租户 / 站点 / 用户映射               │   │ 在 Kumi，写操作  │
│   （阶段 2）              │──MCP──▶│ /mcp  合作方令牌交换出的 kat_           │   │ 只经 Kumi 确认闸）│
└──────────┬──────────────┘        │                                    │   └─────────────────┘
           │ iframe（Kumi 源）       │ 同一层服务：                          │   ┌─────────────────┐
           ├────────────────────────▶│  问数（运行 + compute_metric + 卡片）  │──▶│ Ptengine 数据     │
           │ 嵌入式确认卡 / 托管接入页 │  今天（todayFor + 检测）               │   │ （组织级服务令牌， │
           │                        │  确认闸（detached 确认 + 回执 + 撤回）  │   │  用户不再授权）   │
           ◀── webhook（签名、重试）──│  口径 / 背景 / 自动规则 / 同步存储       │   └─────────────────┘
               或 GET /events 拉取    │  计量（usage）· 审计 · 试点指标          │
                                    └──────────────────────────────────┘
```

**组件**（新做的标「新」，其余复用）：

| 组件 | 做什么 | 复用 |
|---|---|---|
| 合作方网关（新） | 验合作方令牌与用户断言，造 `ctx.partner`，限流、计量、品牌、审计 | 模仿 `ctx.mcp` 的做法：业务代码不按它分支 |
| 合作方注册表（新） | 合作方、客户端、密钥 / JWKS、断言签发方、Webhook 端点、品牌默认值、配额 | — |
| 租户映射（新） | Ptengine 组织 → Kumi 工作空间；站点 → Ptengine 数据源档案；Ptengine 用户 → Kumi 用户 | 工作空间、成员、角色、`workspace-delete` 全复用 |
| 问数 | 一次 Kumi 运行，把内部 SSE 事件规整成稳定的 `answer.*` 事件和 `Answer` 对象 | `POST /sessions/:id/runs`、`ask_kumi`、`show_card` 的 `CardDetails`、`compute_metric` |
| 发现 | 读「今天」，服务端按语言和品牌写好句子，按站点过滤 | `todayFor`、`todayView`（纯函数，前后端共用）、`today-answer` 代答 |
| 确认闸 | 准备确认、宿主自画决定、嵌入式确认、回执、撤回 / 重做 | MCP 的 detached 确认（`createConfirmation`、`decideMcp`、一次性确认凭据）、`decideApproval`、决策台 `decision_receipts` 的 revert / redo |
| 推送（新） | Webhook 端点、签名、投递队列、重试、事件日志与拉取 | 定时任务 `ensureJob` |
| 嵌入件 | 确认卡、接入页（Kumi 源，可被合作方源嵌入） | `src/mcp-app/confirm/`（MCP Apps 确认卡）、`connect-first` 的标准接入 |

---

## 4. 能力面（按优先级）

「现状」一列：**直接可用** = 现有接口不改就能给 Ptengine 用；**小改** = 服务层现成，要开放给合作方身份、换形状或补字段；**新做** = 没有现成实现。

| 优先级 | 能力 | 合作方接口（契约） | 现在有什么 | 现状 | 缺什么 |
|---|---|---|---|---|---|
| P0 | **问数**（带口径、出处，流式） | `POST /ask`（SSE 或 JSON）、`GET /answers/{id}`、`POST /answers/{id}/cancel`、`POST /questions/{id}/answer`；直取：`POST /metrics/{name}/compute`、`POST /entities/resolve`、`GET /metrics` | `POST /agents/:id/runs?stream=1`（API Key）、`/runs/:id/events`（SSE，事件多达 30 种、卡片埋在 `tool_finished` 里）；MCP 的 `kumi_compute_metric` / `kumi_resolve_entity` / `ask_kumi` | 小改 | ① API Key 是「创建者本人」，代表不了 Ptengine 的每个人；② 内部事件太细且会变，要规整成稳定的 `answer.*`；③ 外部会话 `kind: api` 不计入试点；④ 回答提问（`/actions/:id/answer`）仅登录；⑤ 文字里带 Kumi 品牌；⑥ 宿主页面上下文（正在看哪个落地页、哪段时间）没有入口 |
| P0 | **「今天」的主动发现**（广告 × 网站） | `GET /findings`、`POST /findings/{id}/feedback`、`POST /findings/{id}/prepare`；推送 `finding.created` / `finding.resolved` | `GET /home/today`（仅登录）、`today/detect.ts`（含 `site` 广告落地页检测）、`today_brief` 与首页按钮代答 | 小改 | ① 仅登录；② 句子在前端按语言拼，headless 要服务端写好（`todayView` 是纯函数，可直接在服务端调用）；③ 按站点过滤；④ 稳定的发现编号与「已处理」状态；⑤ 推送 |
| P0 | **确认后执行 + 撤回 / 恢复原样** | `POST /findings/{id}/prepare`、问数里的 `confirmation.required`；`GET /confirmations`、`GET /confirmations/{id}`、`POST /confirmations/{id}/decision`、`POST /confirmations/{id}/embed`；`GET /receipts/{id}`、`POST /receipts/{id}/revert`、`/redo` | MCP 写工具的 detached 确认 + 一次性凭据 + `decideMcp`（以点按钮的人重新计划、执行一次不重试、审计）；`POST /actions/:id/decision`；决策台 `rule_action` 来源的反向动作撤回与重做 | 小改 + 新做 | ① 合作方通道与断言校验（新）；② 嵌入式确认卡要能被合作方源嵌入（现在 `frame-ancestors 'self'`）；③ 普通确认执行后没有回执和「恢复原样」（只有自动规则那条有），要把反向动作撤回推广到所有带 `inverse` 的本体动作 |
| P1 | **口径**：查、纠正即沉淀、认证 | `GET /metrics`、`GET /metrics/{name}`（定义 + 一句话 + 认证状态）；`POST /metrics/{name}/corrections`（→ 确认）、`POST /metrics/{name}/certify`（→ 确认）；`POST /answers/{id}/feedback` | `describe_ontology`、`kumi_describe_ontology`、`kumi://metric/...`；纠正靠对话里 `propose_ontology_changes`（确认卡 `ontology_changes`）、`report_ontology_gap`；认证（T 流 `certified`） | 小改 | 纠正与认证现在只在对话 / 界面里；要给结构化入口，落到同一张 `ontology_changes` 确认卡（宿主画通用确认卡即可） |
| P1 | **同步存储** | `GET /tenants/{t}/sync`（只读状态） | S 流按需同步、`syncPartial` 出处 | 直接可用（服务层）/ 小改（接口） | 只需开放状态；同步由 Kumi 自己按需开，不让宿主管 |
| P2 | **学一下 / 背景信息** | `POST /context`（→ 确认，低风险）、`POST /learn`（→ 确认，结果可逐条撤回）、`GET /context` | MCP `kumi_record_context`、`kumi_find_context`；学一下 `server/learn`（批次、逐条撤回） | 小改 | 学一下现在只在对话和决策台里；要把「交一段文字 / 文件 → 出一批待确认条目」做成接口 |
| P2 | **自动规则与自动化** | `GET /rules`、`POST /rules`（→ 确认）、`PATCH /rules/{id}`（暂停 / 恢复）、推送 `rule.fired` | MCP `kumi_create_rule` / `kumi_update_rule` / `kumi_create_automation`；`/automations`、`/ontology/rules/*`（部分仅登录） | 小改 | 规则命中的提醒现在走站内通知和邮件，要改成推送给宿主；带自动执行的规则仍只能在 Kumi 里建（外部不能建 `mode: auto`，沿用 MCP 的限制） |

**能力面结论**：P0 三件的服务层全部现成，缺的是「以 Ptengine 的某个人的身份调用」「稳定的结构化形状」「推送」「合作方确认通道」四样；没有一项需要重写引擎。P1、P2 都能落在已有的确认卡上（宿主画一种通用确认卡就够），先在契约里占位。

---

## 5. 身份与租户

### 5.1 对象

| 对象 | 说明 | Kumi 里怎么存 |
|---|---|---|
| **合作方**（Partner） | Ptengine。由 Kumi 平台管理员登记，不自助注册 | 新表 `partners`：名字、状态、品牌默认值、可开通的区域、配额、断言签发方、Webhook 端点 |
| **合作方客户端**（Partner client） | 一个合作方可以有多个客户端，按用途分 `kind`：`backend`（宿主后端）、`ai_runtime`（宿主的 AI 运行时）、`provisioning`（开通系统） | 新表 `partner_clients`：`kind`、scope 上限、公钥集（JWKS 地址或内联）、可选 IP 白名单、状态 |
| **租户**（Tenant） | 一个 Ptengine 组织（Ptengine 的工作空间，自定义应用里的 `workspaceId`）= 一个 Kumi 工作空间 | 工作空间加 `partnerId`、`externalRef`（Ptengine 组织编号）、`region`、品牌与写操作设置 |
| **站点**（Site） | Ptengine 的站点 / 档案（`sid` / `profileId`），绑定到租户 | 租户的 Ptengine 数据源设置（数据包的站点设置项），可绑多个 |
| **合作方用户**（Partner user） | Ptengine 的一个人 | `users` 加 `partnerId` + `externalRef`（Ptengine 用户编号），没有密码、不能直接登录 Kumi 界面；成员关系与角色照常 |

**为什么按组织开空间、不按站点**：Kumi 的口径、背景、自动规则、决策台都是「团队」级的；一个团队常有多个站点（品牌站、活动站）。站点作为数据源绑定，回答和发现按站点过滤即可。

### 5.2 合作方凭据（服务端到服务端）

- **拿令牌**：`POST /partner/v1/oauth/token`，`grant_type=client_credentials`，客户端认证用 **`private_key_jwt`**（RFC 7523：Ptengine 用自己的私钥签一个 5 分钟内过期、`jti` 一次性、`aud` = 令牌端点的 JWT）。返回不透明访问令牌 `kpt_…`，**10 分钟**有效，库里只存哈希。
  - 为什么不用共享密钥：私钥不出 Ptengine，Kumi 这边泄露不了；轮换只是在 JWKS 里加一个 `kid`。
  - 第一阶段 Ptengine 来不及做时，退回 `client_secret`（`kps_…`，只显示一次，最长 180 天，同时最多两条有效以便轮换）。
- **限定权限**：scope 按能力切（`ask`、`metrics:read`、`findings:read`、`confirmations:create`、`confirmations:decide`、`receipts:manage`、`context:write`、`rules:write`、`definitions:write`、`tenants:manage`、`connections:manage`、`events:read`、`webhooks:manage`、`usage:read`、`telemetry:write`、`audit:read`）。客户端的 scope 上限在登记时定，令牌请求只能在上限内收窄。
  - **硬规则**：`kind: ai_runtime` 的客户端**永远拿不到** `confirmations:decide`、`receipts:manage`、`tenants:manage`、`connections:manage`（登记时拒绝、签令牌时拒绝、调用时再拒一次）。Ptengine 的 AI 和 Ptengine 的界面后端必须用两个客户端。
- **轮换**：JWKS 里同时挂新旧两把钥匙 → Ptengine 改用新钥匙签 → 撤掉旧 `kid`。Kumi 缓存 JWKS 10 分钟，遇到不认识的 `kid` 立即重取一次（限频）。
- **撤销**：撤销客户端立即生效（每次请求查客户端状态，进程内缓存 ≤ 30 秒）；合作方整体暂停（总开关）；单个租户暂停。撤销都写平台级审计。
- **可选加固**：IP 白名单；第二阶段视需要上 mTLS。

### 5.3 开通工作空间

- `PUT /tenants/{tenantRef}`（`tenants:manage`，幂等）：按 Ptengine 组织编号建或更新 Kumi 工作空间。请求体：名字、区域（`jp` 等，开通后不能改）、时区、语言、币种、套餐（`partner_pilot` / `partner`）、品牌覆盖、写操作开关（`off` / `low_medium` / `all`）、高风险确认方式（`kumi_embed` / `host_attested`）。
- `PUT /tenants/{tenantRef}/sites/{siteRef}`：绑定站点。绑定后 Kumi 用租户的 Ptengine 服务令牌（§5.7）配好数据源，按数据包默认口径生成公共本体（复用「先答后建」，`kind: default`），站点按广告落地页域名自动对上（P 流已做）。
- `GET /tenants/{tenantRef}`：状态 + 上手进度（Ptengine 数据接好没有、广告接了哪些、默认口径状态），宿主据此决定显示「接广告」还是直接显示发现。
- `DELETE /tenants/{tenantRef}`：立即停用（所有调用 410 `tenant_deleted`），宽限 7 天后用现有 `workspace-delete` 彻底删除；`?immediate=true` 立即删（数据主体请求用）；完成后推 `tenant.deleted`。
- `DELETE /tenants/{tenantRef}/users/{userRef}`：移出成员（个人记忆、私有会话一起删；团队资产保留，审计里的人名换成假名）。
- 一个 Ptengine 组织已经在独立使用 Kumi 时的「关联已有工作空间」放第二阶段（要 Kumi 所有者在 Kumi 里同意）。

### 5.4 Ptengine 用户在 Kumi 里怎么表示：身份断言

每个「代表某个人」的调用都带请求头 **`Kumi-User-Assertion: <JWT>`**。它和合作方令牌是**两把不同的钥匙**：合作方令牌证明「是 Ptengine 的服务器在调」，用户断言证明「是这个人、此刻在用」。

**签发方**（拍板事项 4）：推荐用 **Ptengine 平台的签名**，而不是合作方客户端的私钥——
- 首选：Ptengine 自定义应用平台的 **App Token**（EdDSA、有 JWKS、`aud` 绑应用，已知带 `userId` / `workspaceId` / `sid`；`ctx.auth.userId` 等）。Kumi 登记 Ptengine 的 JWKS 地址与 Kumi 官方应用的 `aud`，直接验。**需 Ptengine 确认**：JWKS 是否对外可取、App Token 的声明名与有效期、能否给 Kumi 一个固定的 `aud`。
- 其次：Ptengine 账号体系的 OIDC `id_token`（第二阶段单点登录时顺带有）。
- 兜底（只在第一阶段、上面两种都没有时）：合作方客户端用另一把专用签名钥匙签。审计里标 `assurance: partner_signed`（低一档），高风险只能走嵌入式确认。

**声明**（契约 `UserAssertionClaims`）：

| 声明 | 必填 | 说明 |
|---|---|---|
| `iss` | 是 | 登记过的签发方 |
| `aud` | 是 | Kumi 登记的受众 |
| `sub` | 是 | Ptengine 用户编号 |
| `org` | 是 | Ptengine 组织编号（= `tenantRef`）。用 App Token 时取它的 `workspaceId` |
| `iat` / `exp` | 是 | `exp − iat` ≤ 15 分钟；Kumi 允许 60 秒时钟偏差 |
| `jti` | 是 | 决定类调用（确认、撤回、重做）要求一次性，Kumi 记 30 分钟防重放 |
| `role` | 否 | Ptengine 角色，按租户的映射表换成 Kumi 角色；不给时用上一次的，首次默认 `member` |
| `sid` / `sids` | 否 | 当前站点 / 这个人能看的站点（第二阶段按人过滤站点，§5.7） |
| `email` / `name` | 否 | 只用于显示（「等待 Aya 确认」）；不发给模型 |
| `locale` / `tz` | 否 | 回答语言与时区；也可以每次请求带 `Accept-Language` |
| `auth_time` / `acr` / `nonce` | 否 | 高风险「宿主自画」通道的加强断言用（§6.4 第 4 条） |

**校验顺序**：签名（按 `iss` 取 JWKS）→ `aud` → 时间 → 签发方属于当前合作方令牌的合作方 → `org` 对得上一个属于该合作方、状态正常的租户 → 决定类调用查 `jti` 未用过。任何一步不过 401 `assertion_invalid`（`details.reason` 写哪一步，不回显断言内容）。

**角色映射**（租户可改，默认）：Ptengine 所有者 / 管理员 → Kumi `owner`（接广告平台要所有者）；成员 → `member`；只读 → `viewer`。每次断言都按声明刷新：降级立即生效，升级也立即生效（Ptengine 是身份的权威来源）。合作方租户里，Kumi 的成员管理、API Key、模型连接设置一律对合作方用户关闭（由合作方管）。

**首次出现（JIT）**：断言验过、租户存在、`sub` 没见过 → 建合作方用户和成员关系，`onboarding` 记一行 `track: partner`（试点「第一次拿到算对的数」的起点，§11）。

### 5.5 合作方上下文 `ctx.partner`

```ts
// 示意：与 ctx.mcp 同一思路——业务代码不按它分支，只用于审计、限流、计量、品牌、确认通道
type Context = {
  workspaceId: string; userId: string;               // 映射后的 Kumi 用户
  role: "owner" | "editor" | "member" | "viewer";      // min(成员角色, 客户端 scope 上限换算出的角色)
  apiKeyId?: string;                                   // = "partner:<clientId>"：现有「仅登录」判断默认照样拦住
  partner?: { partnerId: string; clientId: string; clientKind: "backend" | "ai_runtime" | "provisioning";
              assertion?: { iss: string; jti: string; assurance: "platform_signed" | "partner_signed"; authTime?: number; acr?: string };
              channel?: "host_card" | "kumi_embed" };
};
```

- **默认拦住，按接口放开**：`apiKeyId` 置成合作方客户端，现有 `requireInteractive`、`requireUser`（今天、决策台）照样拦；合作方网关只对契约里列出的接口按 `allowPartner(ctx)` 放开。不会因为加了一种身份而意外开放别的接口。
- 权限、资产 ACL、「只有发起人能确认」全部沿用：发起人就是映射后的这个人。

### 5.6 广告平台的授权放在 Kumi

- **用户方向不变**：广告凭据和所有写操作只在 Kumi，一道确认闸、一份审计，Ptengine 侧不另存。
- **接入怎么做**：`POST /connect-sessions`（用户断言，所有者 / 编辑者）`{ platform: meta | google_ads | shopify, returnUrl }` → `{ url, expiresAt }`（一次性、10 分钟）。宿主在新标签页打开（沙箱 iframe 里能否弹窗未知，**需 Ptengine 确认**；新标签页一定可行）。这是 Kumi 托管的接入页，按租户品牌显示，走 Kumi 自己的平台授权应用（Google、Shopify 已在准备；Meta 现在是填凭据的抽屉）。完成后跳回 `returnUrl`（必须在合作方登记的白名单里）并推 `connection.updated`。
- 授权过期、取不到数时推 `connection.needs_reauth`，宿主显示「重新连接」，再开一次接入页。
- 宿主永远拿不到广告平台令牌；`GET /tenants/{t}/connections` 只给平台、账号名、状态、权限范围（有没有写权限）。

### 5.7 Ptengine 数据：服务端直连，用户不再授权

- **现状**：Kumi 取 Ptengine 数据走用户本人的 MCP OAuth（`query:read`，按人签发），每个站点还要单独开通查询权限。
- **headless 下**：Kumi 用**租户级的 Ptengine 服务凭据**取数，用户不再点授权。这一条完全依赖 Ptengine（需求清单 #1、#2）：
  - **第一阶段**（拍板事项 5）：Ptengine 给每个试点组织签发一个**组织级只读服务令牌**（能读这个组织的试点站点、`query:read`），由 Ptengine 的开通系统调 `PUT /tenants/{t}/ptengine-access { mode: "service_token", token, expiresAt }` 交给 Kumi（加密存，与集成凭据同一套；永不回显）。试点站点的查询权限由 Ptengine 一次开好。
  - **第二阶段**：RFC 8693 令牌交换——Kumi 在 Ptengine 授权服务登记为机密客户端，按需用「组织」为主体换 15 分钟的访问令牌；撤销在 Ptengine 侧一处完成。
- **Kumi 侧**：`server/ontology/mcp-source.ts` 加一种传输「合作方服务凭据」，其余（分页、分块、缓存、限流、数据包、漂移检查）全复用。
- **按人过滤站点**：第一阶段按租户——绑定到租户的站点租户里的人都能看（和 Kumi 团队共享数据源的现状一致）；第二阶段断言带 `sids` 时按人过滤。**需 Ptengine 确认**：Ptengine 的站点权限是否按人细分、试点客户里是否有「有人只能看部分站点」的情况。
- **不碰个人明细**：合作方租户的数据包不含 `user_*` 一类单人明细查询（§12）。

### 5.8 Ptengine 的 AI 走 MCP 门

- PT AI Insight / 右侧助手遇到「钱」类问题时调 Kumi MCP。拿令牌：`ai_runtime` 客户端带用户断言，向 `/partner/v1/oauth/token` 做 `grant_type=urn:ietf:params:oauth:grant-type:token-exchange`，换出一个现有格式的 MCP 访问令牌（`kat_…`，绑定这个人和租户，scope 只有 `kumi:read kumi:run`）。
- 写工具对它不开放（没有 `kumi:write`）；Ptengine 的 AI 想「准备暂停」时，由宿主后端（`backend` 客户端）调 `POST /findings/{id}/prepare` 或在问数里拿到 `confirmation.required`，确认卡由界面画——模型这一侧永远只看到「已生成确认请求，等用户确认」。
- 现有 MCP 的工具、技能、返回格式、`<kumi-data>` 围栏、限流全部原样复用。

---

## 6. 确认闸怎么 headless

### 6.1 风险分级（沿用现有）

| 风险 | 什么操作（现有判定） | 默认允许的确认通道 |
|---|---|---|
| `low` | 记背景信息（`record_context`） | 宿主自画卡、嵌入式卡 |
| `medium` | 单个本体动作（非平台写）、自动规则、不带写操作的自动化 | 宿主自画卡、嵌入式卡 |
| `high` | 平台写（暂停、改预算等集成动作）、批量、带写操作的自动化、没有预览的未知操作 | **嵌入式卡**；宿主自画卡只在租户开了 `host_attested` 且断言满足加强条件时（§6.4 第 4 条） |

判定在 Kumi 服务端（`write.ts`、`runApprovalRisk`），宿主不能改风险等级。

### 6.2 三种通道

1. **宿主自画卡（`host_card`）**：宿主用 `Confirmation` 对象（标题、一句话、前后对比、影响、提醒、可改的参数与 schema、过期时间）按自己的设计画卡；用户点「允许 / 拒绝 / 不，改成…」后，宿主**后端**调 `POST /confirmations/{id}/decision`，带新签的用户断言和一次性的 `uiToken`。
2. **嵌入式确认卡（`kumi_embed`，默认实现）**：宿主后端调 `POST /confirmations/{id}/embed`（带用户断言）拿一次性地址（60 秒），放进 iframe。卡片是 Kumi 源的页面，复用 `src/mcp-app/confirm/` 的确认卡组件（同一份卡片渲染、同一份三语文案），按租户品牌显示。用户在 iframe 里点，决定直接从 Kumi 源提交；结果用 `postMessage`（`kumi:confirm:ready` / `resize` / `decided`）告诉宿主。
   - 一次性地址里的代码在页面里换成一个只对这一条确认有效的内存令牌（不靠第三方 Cookie，Safari 也能用）。
   - Kumi 要为合作方登记的源放开 `frame-ancestors`（只对 `/embed/*` 路径，其余页面仍是 `'self'`）。
3. **退回链接**：宿主什么都画不了时，用嵌入地址整页打开（同一个页面，顶层打开）。

### 6.3 责任划分

| 环节 | 宿主（Ptengine）负责 | Kumi 负责 |
|---|---|---|
| 要不要确认、风险多高 | 不能改 | 服务端判定；低于门槛的操作不出确认 |
| 卡上写什么 | 原样显示 `title`、`summary`、`preview` 的每一行、`warnings`、过期时间；不能删提醒、不能改数字 | 生成内容（按点卡的人的语言与租户品牌）；内容来自对象和平台的部分标为不可信数据 |
| 谁能点 | 只给 `requestedBy` 本人显示按钮；别人看到「等待 X 确认」 | 服务端再核一次：断言的 `sub` 必须是发起人 |
| 点了之后 | 后端立即带**新签的**断言和 `uiToken` 提交；不缓存、不批量、不替人点；`uiToken` 不进任何模型上下文、不写日志 | 验断言、验 `uiToken`（一次性、绑定这条确认 + 参数哈希 + 这个人）、按点卡的人重新计划（权限、前置条件、对象现状）、执行一次不重试、审计、出回执 |
| 改参数 | 只能改 `editable` 列出的路径 | 只采纳 `editable` 路径上的改动，按 schema 校验，改后重新检查（现有规则） |
| 执行后 | 显示结果与「恢复原样」；高风险执行后显示一条「你刚确认了 X · 不是你？恢复原样」 | 推 `action.executed`；回执里给撤回入口与期限 |
| AI | Ptengine 的 AI 运行时只用 `ai_runtime` 客户端；模型能看到的只有「已生成确认请求」 | `ai_runtime` 客户端拿不到 `confirmations:decide`；`uiToken` 只在 `backend` 客户端的响应里出现 |
| 违约 | 合作协议里写明上述义务；Kumi 发现异常可以暂停该租户的写操作 | 审计、异常标记、熔断 |

### 6.4 防止宿主越权替用户点「允许」

威胁分三类，分别处理（详见 §6.7 威胁模型）：

**A. 宿主的 AI（模型）自己批准**——技术上堵死：
1. **钥匙不进模型那一侧**：`uiToken` 只在 `backend` 客户端的 REST 响应里给；MCP 门（`ai_runtime`）的结果里永远没有；契约要求宿主不把它放进模型上下文。
2. **scope 硬隔离**：`ai_runtime` 客户端没有 `confirmations:decide`，三处都拒。
3. **决定要用户断言**：模型拿不到 Ptengine 平台的签名钥匙；用 App Token 当断言时，它只能由用户浏览器里的 Ptengine 会话签出。

**B. 宿主实现有 bug / 合作方凭据泄露**——技术上拦住，并留痕：
4. **高风险默认只能在嵌入式卡上确认**：点击发生在 Kumi 源的 iframe 里，宿主页面的脚本按浏览器同源策略点不到、也读不到里面的内容。租户想对高风险用宿主自画卡（`host_attested`），断言必须是平台签名（`assurance: platform_signed`），且带 `nonce` = 这条确认的 `challenge`、`auth_time` 在 15 分钟内——也就是要 Ptengine 平台在用户点按钮的那一刻、针对这一条确认签一次（**需 Ptengine 做**：例如 `PtApp.auth.getConfirmAssertion(challenge)`）。做不到就不开。
5. **一次性、绑死的 `uiToken`**：绑定确认编号、参数哈希、发起人；10 分钟；用过即废；不合格写审计 `partner.confirm.reject` 并 403（沿用 `consumeConfirmToken` 的做法）。
6. **断言新鲜、一次性**：决定类调用的断言 `iat` 在 2 分钟内、`jti` 没用过。
7. **只有发起人**：`sub` ≠ 确认的发起人 → 403 `not_requester`（工作空间所有者也不行，沿用现有规则）。
8. **执行前按点卡的人重新计划**：权限变了、对象状态变了、参数不合法都不执行（沿用 `decideMcp`）。
9. **租户写操作开关与熔断**：`writes: off | low_medium | all`；Kumi 平台管理员可以一键停掉某个合作方或租户的全部写操作。

**C. 宿主本身恶意**（Ptengine 平台被攻破、或故意代点）——技术上不能完全阻止，写明并兜底：
- Ptengine 是这些用户的身份来源；一个能签用户身份的一方，在技术上总能冒充用户。这和任何「用某家账号登录」的产品一样，靠合同和事后发现兜底。
- 兜底：每次决定的完整审计（下一节）；嵌入式卡记录点击是否是真实用户手势（`isTrusted`）、显示到点击的毫秒数、浏览器标识；显示到点击 < 800 毫秒或没有显示记录的决定标 `suspicious`；高风险执行后通知本人（宿主必须显示的「不是你？恢复原样」，可选 Kumi 发白标邮件）；回执可以撤回；异常时熔断该租户写操作。

### 6.5 高风险操作仍必须由真人确认，并且可审计

每次决定写审计 `partner.action.decide`，字段：

| 字段 | 内容 |
|---|---|
| `actionId`、`tool`、`risk`、`argsHash`、`edited` | 哪一条、改了什么、有没有改参数 |
| `channel` | `host_card` / `kumi_embed` / `kumi_page` |
| `partnerId`、`clientId`、`clientKind` | 哪个合作方的哪个客户端提交的 |
| `assertion` | `iss`、`kid`、`jti`、`assurance`、`auth_time`、`acr`、`nonce` 是否匹配 |
| `user` | Kumi 用户 + Ptengine 用户编号 |
| `shownAt` / `decidedAt` / `gestureTrusted` | 显示时间（嵌入式卡自动记；宿主自画卡由宿主在 `shownAt` 里报）、决定时间、是否真实手势（只有嵌入式卡有） |
| `ip`、`userAgent` | 提交方 |
| `suspicious` | 命中的异常规则 |
| `status` | `rejected` / `executed` / `skipped` / `failed` / `unknown` |

租户可以用 `GET /tenants/{t}/audit?type=action.decide` 导出；Kumi 平台管理员能看全部。**可审计的结论**：任何一次平台写，都能回答「谁、在哪个界面、凭什么证据、几点点的、执行了什么、结果如何、有没有撤回」。

### 6.6 撤回 / 恢复原样

- 每次执行出一张**回执**（复用 `decision_receipts`）：改了哪些对象的哪些属性、前后值、谁、几点；`revert: { available, label, expiresAt }`。
- `POST /receipts/{id}/revert`（新签的断言，发起人或同租户编辑者以上）：用动作的反向动作（`inverse`，参数取执行前的值）做一次，和决策台「恢复投放」同一条路；`POST /receipts/{id}/redo` 再做一次（p2 已做的重做）。
- 契约建议宿主照决策台的交互：点「允许」或「恢复」后先显示 5 秒「撤销」，5 秒后才提交（`undo: delay`）。
- 小改：现在只有自动规则那条来源有回执与撤回；要推广到所有带 `inverse` 的本体动作（暂停 ↔ 恢复、改预算 ↔ 改回原值）。没有反向动作的操作，回执里 `revert.available: false`，并写明原因。

### 6.7 威胁模型

| # | 威胁 | 对策 |
|---|---|---|
| H1 | 宿主的 AI 被注入，替用户批准 | `uiToken` 不进模型侧；`ai_runtime` 无决定 scope；决定要平台签的用户断言；高风险默认嵌入式卡 |
| H2 | 合作方令牌泄露（日志、配置） | 10 分钟令牌；私钥不出 Ptengine；决定还要另一把钥匙签的断言；IP 白名单；立即撤销 |
| H3 | 用户断言泄露 / 重放 | 15 分钟有效；决定类 `jti` 一次性；绑定合作方与租户；高风险自画卡还要绑这条确认的 `nonce` |
| H4 | 跨租户：用 A 组织的断言操作 B 组织 | `org` 必须对上属于该合作方的租户；所有资源按工作空间隔离（现有）；跨租户一律 404 |
| H5 | 宿主改了卡上的数字或删了提醒，诱导用户点 | 契约义务 + 高风险默认嵌入式卡（内容由 Kumi 渲染）；审计里存的是 Kumi 生成的预览，事后可对照 |
| H6 | 嵌入式卡被点击劫持（宿主在上面盖透明层） | 卡片要求 iframe 可见区域足够（IntersectionObserver v2 可用时检查可见性），否则按钮置为「在新窗口确认」；「允许」需两步（勾选 + 点击，沿用 MCP 设计 D7） |
| H7 | 宿主恶意或 Ptengine 平台被攻破 | 写明为残余风险；审计 + 异常标记 + 执行后通知 + 撤回 + 熔断 + 合同 |
| H8 | 数据里藏指令，劫持宿主的 AI | MCP 门沿用 `<kumi-data>` 围栏与 `_meta["kumi/untrusted"]`；REST 门在字段上标 `untrusted` 路径；写操作都要人确认 |
| H9 | Webhook 被伪造 / 重放 | 签名 + 时间戳 5 分钟窗口 + 事件编号去重（§9） |
| H10 | 合作方滥用开通接口建大量空间 | `tenants:manage` 只给 `provisioning` 客户端；开通配额；平台审计 |

---

## 7. 品牌（白标）

**一个开关**：租户级 `brand.mode`（合作方给默认值）：

| 模式 | 用户看到的 | 什么时候用 |
|---|---|---|
| `kumi` | Kumi 自己的品牌 | Kumi 独立售卖 |
| `co`（试点默认） | 宿主品牌为主；数字出处行写「由 Kumi 计算」，嵌入式卡和接入页角落写「Kumi 提供」 | 试点、门槛达到前 |
| `white` | 全部换成宿主品牌（`brand.name`，例如「Ptengine AI」）；不出现 Kumi | 质量门槛达到后，由 Kumi 平台管理员按租户或合作方打开 |

**换掉的地方**：

| 输出 | 怎么换 |
|---|---|
| 卡片出处行、发现句子、确认卡文案、错误说明 | 源文案里出现「Kumi」的地方改成 `{brand}` 参数（现有约 158 条 `msg()` 带「Kumi」，其中出处、今天、本体、决策台约 60 条是 headless 会用到的，先改这些）；`decisionText` / `todayView` / 出处标签按租户品牌填参数 |
| 回答正文 | 系统提示里的助手名按品牌换；`white` 模式下助手不自称 Kumi，自称 `brand.assistantName` 或不自称 |
| 错误 | 合作方接口的错误体 `{ error, code, details }`：`error` 是品牌中立的人话，`code` 稳定；不出现 Kumi |
| 嵌入式卡、接入页 | 按租户品牌出名字、标识（`brand.logoUrl`，只收 https）、主色（只收一个品牌色，按现有设计令牌自动配深浅，保证 WCAG AA） |
| 邮件 | 合作方租户默认**不由 Kumi 给最终用户发邮件**（提醒走 Webhook，由宿主送达）；确需发时用宿主品牌模板与 `brand.emailFrom`（要宿主完成发信域名验证） |
| 模型自报身份 | `white` 模式下问「你是谁」答宿主品牌；技术说明页和 AI 透明度页仍要写明由谁提供（合规，§12） |

**质量门槛（开 `white` 的前提，拍板事项 3）**：真实问题基准 ≥ 90% 算对；首问 p90 ≤ 15 秒；连续两周没有一票否决的错数（口径错、对象错、期间错）；「这条回答不对」每周 ≤ 5% 的回答。由 Kumi 平台管理员按租户打开，打开与关闭都审计。

---

## 8. 结果格式：给宿主渲染的结构

原则：**数字、出处、前提都是字段**，宿主照字段画；`text` 只是补充（Markdown，品牌中立）。复用现有卡片 schema（`shared/cards/types.ts`），不另起一套。

### 8.1 `Answer`

```jsonc
{
  "id": "ans_…", "conversationId": "cnv_…", "status": "completed",   // running | completed | needs_confirmation | needs_answer | failed | cancelled
  "text": "跳出主要来自 2611_retarget……",                              // Markdown，可以不显示
  "blocks": [
    { "type": "card", "card": { /* ResolvedCard：type/title/subtitle/data/sources/actions/note/warnings/gaps */ },
      "verification": { "status": "verified", "checked": 6, "unverified": [] } },
    { "type": "confirmation", "confirmation": { /* §8.4 */ } },
    { "type": "question", "question": { "id": "q_…", "title": "…", "form": { /* ask_user 的表单 */ } } }
  ],
  "provenance": [ { "label": "ROAS（平台口径）· 实时 · 含 Meta", "metric": { /* CardSourceMetric */ } } ],
  "assumptions": [ { "kind": "period", "text": "「上周」按 10/19–10/25（周一起，Asia/Tokyo）" },
                   { "kind": "sample", "text": "花费不到 ¥2,000 的 3 个活动没参与比较" } ],
  "followUps": [ "按落地页拆开看？" ],
  "usage": { "credits": 412, "ms": 7300 },
  "untrusted": [ "/blocks/0/card/data" ]
}
```

- **`card`** = 现有 `CardDetails` 里的 `ResolvedCard` + `verification`，原样给（`v: 1`）。宿主要支持的卡片类型：第一阶段 `kpi`、`table`、`chart`、`diff`（够问数与确认用）；其余类型给不认识的宿主退化成表格（契约写明退化规则）。
- **`provenance`**：每个出处给一句服务端按语言和品牌写好的 `label`（与 Kumi 卡片底部「来源：」同一个函数 `metricSourceLabel`）和结构化的 `metric`（`CardSourceMetric`：口径名、版本、视角、实时 / 已同步、取数时间、平台、跨平台的每一边来自哪里、认证人、「怎么算的」`explain`）。
- **`assumptions`**：「我替你做了这些选择」——期间、口径（只有一种 / 按默认口径）、样本门槛（`sample.say`）、对象消歧选了哪个、截断、多币种。**宿主显示卡片里的数字时，必须同时显示 `assumptions` 与 `provenance.label`**（契约义务，参考实现照做）。
- 金额的显示文字：卡片与指标结果里已带 `text`（`amountText`，「US$10,968」），宿主不要自己格式化金额。

### 8.2 流式事件（`POST /ask` 带 `Accept: text/event-stream`）

稳定的 9 种事件，内部的 30 种事件不外露：

| 事件 | 数据 | 说明 |
|---|---|---|
| `answer.started` | `{ answerId, conversationId }` | 1 秒内到 |
| `answer.status` | `{ phase: understanding \| fetching \| computing \| writing \| waiting, label }` | 给「正在看本页访问来源和广告花费…」用；`label` 已按语言与品牌写好 |
| `answer.text.delta` | `{ delta }` | 正文增量 |
| `answer.card` | `{ index, block }` | 一张卡片完整给出（不给半张）；可以先给骨架 `{ skeleton: true }` 再给完整卡 |
| `answer.assumption` | `{ assumption }` | |
| `answer.confirmation` | `{ confirmation }` | 运行停在确认上 |
| `answer.question` | `{ question }` | 运行停在提问上 |
| `answer.completed` | `{ answer }` | 完整 `Answer` |
| `answer.failed` | `{ error: { code, message } }` | |

每个事件带单调递增的 `id`，断线用 `Last-Event-ID` 续传（复用现有事件表）。

### 8.3 `Finding`（「今天」的一条）

```jsonc
{
  "id": "fnd_site_2611_retarget_2026-10-27",  "kind": "site", "tone": "bad", "score": 80,
  "siteRef": "pt_site_123",
  "title": "「2611_retarget」落地页跳出率升到 78%，广告还在花钱",
  "detail": "昨天花费 ¥32,000 · 前 7 天跳出率 52% · Meta × 网站",
  "numbers": [ { "key": "spend", "label": "昨天花费", "value": 32000, "text": "¥32,000", "period": "2026-10-26" },
               { "key": "bounce", "label": "跳出率", "value": 0.78, "text": "78%", "previous": 0.52 } ],
  "provenance": [ /* 同 Answer */ ],
  "actions": [ { "id": "look", "kind": "ask", "label": "看看" },
               { "id": "prepare_pause", "kind": "prepare", "label": "准备暂停", "risk": "high" },
               { "id": "dismiss", "kind": "feedback", "label": "今天先不看" } ],
  "state": { "handled": null },               // 处理后 { by, at, receiptId, label: "已暂停 · Aya · 10:42" }
  "data": { /* TodayData 原样，给要自己拼句子的宿主 */ },
  "computedAt": 1793000000000
}
```

- `title` / `detail` 由服务端用 `todayView`（`shared/today.ts`，纯函数）按语言与品牌写好；写进句子的每个数在 `numbers` 里都找得到（现有的 `todayUnbacked` 核对保证）。
- 没有发现时 `GET /findings` 返回 `allClear: { text }`（「广告和网站都正常 · 昨天花费 ¥… · 到站访问 …」），不让宿主那一块空着。
- `look` → 宿主调 `POST /ask { findingId }`，头一两轮由系统代答（`today-answer`，不调模型，快且稳）；`prepare_pause` → `POST /findings/{id}/prepare { actionId }` 出一条确认。

### 8.4 `Confirmation`

```jsonc
{
  "id": "cfm_…", "status": "pending", "risk": "high", "expiresAt": 1793086400000,
  "title": "暂停 1 个广告活动", "summary": "2611_retarget · Meta · 今天预算 ¥35,000",
  "preview": { "component": "diff", "data": { "rows": [ { "label": "状态", "before": "投放中", "after": "已暂停" } ] },
               "impact": [ … ], "warnings": [ … ], "editable": [], "schema": { … } },
  "requestedBy": { "userRef": "pt_user_9", "name": "Aya" },
  "channels": { "hostCard": false, "embed": true },     // 按风险与租户设置算好，宿主照着走
  "challenge": "chl_…",                                // 高风险自画卡的 nonce；其余情况可忽略
  "uiToken": "kct_…",                                  // 只给 backend 客户端；一次性；不进模型
  "origin": { "kind": "finding", "id": "fnd_…" },
  "outcome": null, "receiptId": null,
  "untrusted": [ "/summary", "/preview/data" ]
}
```

`preview` 就是现有确认卡的 `PreviewView`（`diff` 前后对比、影响、提醒、可改字段与 schema），宿主画法与 Kumi 自己的确认卡一致。

---

## 9. 主动推送：Webhook 与拉取

### 9.1 比较

| | Webhook（推荐主路） | 拉取 `GET /events`（兜底与对账） |
|---|---|---|
| 时效 | 秒级 | 取决于轮询间隔 |
| 宿主要做 | 一个公开的 https 接收端、验签、去重 | 一个定时任务、记游标 |
| 丢失 | 重试约 2 天；之后要靠拉取补 | 游标在 7 天保留期内不会丢 |
| 适合 | 首页发现位、确认状态、执行结果、规则命中 | 宿主宕机后补齐、每天对账、没有公网接收端的环境 |

**结论**：两种都给，同一份事件、同一个编号；Webhook 是主路，`GET /events` 用于补齐与对账。

### 9.2 事件信封

```jsonc
{ "id": "evt_01J…", "type": "finding.created", "version": "2026-11", "createdAt": 1793000000000,
  "partnerId": "ptengine", "tenantRef": "pt_org_42", "sequence": 18234,
  "data": { /* 事件的瘦对象：编号 + 渲染一行要的最少字段；完整状态请再 GET */ } }
```

事件类型：`finding.created` / `finding.updated` / `finding.resolved`、`answer.completed`（只对 `async` 提交的问数）、`confirmation.created` / `confirmation.decided` / `confirmation.expired`、`action.executed` / `action.failed` / `action.unknown` / `action.reverted`、`rule.fired`、`connection.updated` / `connection.needs_reauth`、`tenant.provisioned` / `tenant.deleted`、`usage.threshold`。

### 9.3 签名、重试、幂等

- **签名**：按 Standard Webhooks 规范——请求头 `webhook-id`（= 事件 `id`）、`webhook-timestamp`（秒）、`webhook-signature: v1,<base64(HMAC-SHA256(secret, id + "." + timestamp + "." + body))>`。密钥 `whsec_…` 每个端点一把；轮换时 24 小时内同时用新旧两把签（头里两个签名用空格隔开）。接收方拒绝时间戳偏差超过 5 分钟的请求。
- **重试**：只有 2xx 算送达；其余（含超时 10 秒）按 10 秒、1 分、5 分、30 分、2 小时、6 小时、12 小时、24 小时重试（合计约 45 小时）；之后记为失败。连续 3 天全失败的端点自动停用并通知合作方；`POST /webhook-endpoints/{id}/replay { from }` 重放。
- **幂等**：同一事件重试时 `webhook-id` 不变，接收方按它去重；不保证顺序，按 `sequence`（每租户单调递增）判断新旧，需要最新状态时再 `GET`。
- **Kumi 收宿主请求的幂等**：所有 `POST` 接受 `Idempotency-Key`（24 小时内同 key 同请求体返回同一结果；请求体不同 422 `idempotency_key_reused`），沿用 `POST /agents/:id/runs` 现有的做法。

---

## 10. 计量与结算（只做到计量）

- **按租户、按天、按能力**计量：请求数、问数次数、模型调用次数、四种 tokens（不含缓存的输入、缓存读、缓存写、输出，按模型分）、积分（毫积分，与现有 `/usage` 同口径）、执行的平台写次数、同步行数、Webhook 投递次数。
- 接口：`GET /usage?from&to&groupBy=tenant|day|capability|model&tenantRef=`（合作方看自己全部租户）；`GET /usage/statements/{yyyy-mm}`（CSV，UTF-8 带 BOM，与现有 `export.csv` 同一套写法）。
- **模型费用**：Kumi 托管模型，按现有积分与 tokens 记；**两种原始量都给**（tokens 按模型、积分），两家公司以后按任一种定价都不用改计量。不走 Ptengine 的 `ai:invoke`（那条按 Ptengine 套餐计量，Kumi 的 Agent 不在那条链上）。
- **配额**：租户月度积分上限（合作方开通时定），到 80% / 100% 推 `usage.threshold`；到上限后问数 402 `quota_exceeded`（发现、确认、撤回不受影响——不能因为没额度而撤不回）。
- 套餐：合作方租户用新的 `partner_pilot` / `partner` 套餐位（不对最终用户收费、不弹升级），权益按合作方协议配置。

---

## 11. 试点指标在 headless 下怎么量

三个数仍由 `server/pilot/service.ts` 算，按来源（Kumi 界面 / 合作方）分开显示。

| 指标 | 现在怎么算 | headless 下的信号 | 要改什么（小改） |
|---|---|---|---|
| 第一次拿到算对的数要多久 | `onboarding.firstAnswerAt − users.createdAt`（所有者、上手里第一个用自己数据算出的答案） | 合作方用户首次出现时建 `onboarding` 行（`track: partner`，起点 = 首次断言）；第一次 `answer.completed` 且含 `verification.status = verified`、来自本租户数据的卡片时写 `firstAnswerAt` | JIT 建行 + 问数完成时写一次（只写第一次）；试点页按 `track` 分来源 |
| 每周真的拍板几次 | `actions` 里人点的「允许」+ `decision_receipts` 里的处理 | 合作方的决定落在同一张 `actions`（`decidedBy` = 映射后的人），撤回、重做落在 `decision_receipts` | 不用改；试点页加「通道」分布（宿主自画 / 嵌入式） |
| 两周后还在不在用 | 有人发起对话的日子（顶层运行、会话类型对话）或有拍板的日子 | 问数会话建成 `kind: conversation`、`source: partner`（不是 `api`），自然计入；另加宿主埋点 `finding.opened` 的日子 | 会话类型；在用的日子并入埋点 |
| 卡点 | 失败、超时、被纠正、点踩 | 同上；`POST /answers/{id}/feedback` 写现有 `answer.feedback` 审计 | 不用改 |

**埋点接口** `POST /telemetry`（批量，最多 100 条，只收编号不收内容）：`entry.opened`（打开了试点入口）、`finding.shown`、`finding.opened`、`finding.dismissed`、`answer.shown`、`provenance.expanded`、`confirmation.shown`（宿主自画卡必须报，§6.5 的 `shownAt`）。`finding.shown` / `opened` / `dismissed` 同时落到现有 `today/seen` 与 `today/feedback`，降频逻辑照常。

**多一个数**：「从 Ptengine 里点开的发现被处理的比例」（方案页 D 提过的），由 `finding.opened` 与确认 / 回执关联算出，作为第二阶段门槛之一。

---

## 12. 合规

- **数据驻留**（拍板事项 6）：Ptengine 客户主力在日本。推荐 **Kumi 生产（只有一套）部署在东京区域**，合作方租户的数据（会话、审计、同步存储、凭据）都存在那里；契约里租户带 `region` 字段，现在只接受 `jp`，开通后不能改，不支持的区域 409 `region_unavailable`。不做多区域（与「只留全球一套」的现有决定一致）。
- **模型推理跨境**：托管模型的推理可能在日本以外。日本个人信息保护法下的境外提供要告知或有同等措施；在数据处理协议与 Ptengine 的 AI 透明度页写明「由 Kumi（Ptmind）在 X 处理、模型来自 Y、Y 不用于训练」。以后有需要再评估日本区域的模型端点（只换模型连接，不改架构）。
- **数据处理协议**：Ptengine 客户（控制者）→ Ptengine（处理者）→ Kumi（再处理者）。若 Kumi 与 Ptengine 是同一法律主体，则改为内部数据处理记录。要写清：数据类别（广告表现、网站聚合分析、店铺订单聚合、对话内容）、目的限定（不用于训练）、再处理者清单（托管、模型服务商、发信）、保留期、删除时限、事故通知时限（72 小时）。**需 Ptengine 法务确认**。
- **个人信息打码**：
  - 默认不碰个人：合作方数据包不含单人明细（Ptengine `user_*`、Shopify 客户联系方式）；本体里 `contact` / `personal` 属性照现有规则打码。
  - 用户断言里的邮箱、名字只用于显示，不进模型。
  - 合作方租户对用户输入的自由文字在发给模型前做确定性打码（邮箱、电话、卡号这类格式确定的模式，与语言无关）——对齐 Ptengine AI 透明度页「发送前做个人信息遮盖」的承诺。
  - 日志与事件流的密钥脱敏照现有 `redact.ts`。
- **按租户删除**：§5.3。删除用现有 `workspace-delete`（一个事务删掉所有表里这个工作空间的数据、凭据先清空、文件一起删）；备份在轮换周期（≤ 30 天）内自然过期，协议里写明。
- **审计保留**：随租户；租户可导出；删除租户时一起删（平台级审计只留一条 `tenant.delete`）。

---

## 13. SLA、限流与配额

### 13.1 延迟目标（服务端测量，不含宿主网络）

| 接口 | 第一阶段（试点） | 第二阶段（白标门槛） | 说明 |
|---|---|---|---|
| `GET /findings` | p95 ≤ 300 ms | 同 | 只读预先算好的结果 |
| `POST /metrics/{name}/compute` | p50 ≤ 2 s，p90 ≤ 6 s | p90 ≤ 4 s | 取决于平台接口；已同步的 ≤ 1 s |
| `POST /ask` 第一个事件 | ≤ 1 s | 同 | `answer.started` |
| `POST /ask` 第一张卡 | p50 ≤ 10 s，p90 ≤ 25 s | p50 ≤ 6 s，**p90 ≤ 15 s** | 现在实测首问 p90 约 60 秒；**与 sp 流衔接**：sp 流（`fix/sp-speed-model`）在做追问与周报不重等、新工作空间默认推荐模型；headless 再加三条快路：发现「看看」由系统代答不调模型、直取指标不走模型、合作方租户默认用推荐的强模型 |
| 确认决定 → 执行结果 | p90 ≤ 5 s | 同 | 平台慢时返回 `executing`，结果走推送 |
| 可用性 | 99.5% | 99.9% | 按月 |

### 13.2 限流与配额

| 维度 | 默认 | 超出 |
|---|---|---|
| 每个合作方客户端 | 1,200 次 / 分钟 | 429 + `Retry-After` |
| 每个租户 | 300 次 / 分钟 | 429 |
| 每个用户 | 60 次 / 分钟 | 429 |
| 问数并发 | 每人 2、每租户 8、每合作方 100 | 429 `busy` + `Retry-After: 5`（不排队，宿主自己重试） |
| 月度积分 | 租户配额 | 402 `quota_exceeded`（只拦问数） |

响应头带 `RateLimit-Policy` 与 `RateLimit`（IETF httpapi 草案写法），宿主可以提前降速。现有 API Key 每分钟 60 次的限制不适用于合作方客户端。

### 13.3 「这条回答不对」的处理时限

试点期：一票否决的错数（口径、对象、期间错）2 个工作日内给出修复或临时绕开；其余 5 个工作日。

---

## 14. 版本管理与 SDK

- **路径带大版本**：`/partner/v1`。v1 内只做**只加不改**：加字段、加接口、加事件、给枚举加值（契约要求宿主忽略不认识的字段和枚举值，枚举都标 `x-extensible-enum`）。破坏性改动只进 v2。
- **稳定度标记**：每个接口带 `x-stability`：`stable`（废弃前至少 180 天通知）、`beta`（第一阶段的新接口，废弃前 30 天通知）、`planned`（契约占位、还没实现，调用 501 `not_implemented`）。
- **废弃**：响应头 `Deprecation`（RFC 9745）与 `Sunset`（RFC 8594）、合作方变更日志、邮件通知；废弃期内照常工作。
- **卡片与事件的版本**：卡片沿用 `v: 1`；事件信封带 `version`（日期）；新增卡片类型按 §8.1 的退化规则不破坏旧宿主。
- **SDK 形态**（TypeScript）：
  - **能不能只靠 OpenAPI 生成**：`openapi-typescript` 从 3.1 契约生成类型、`openapi-fetch` 做请求，能覆盖全部普通 REST 调用，类型完全跟着契约走——够用。**不够的四件**：SSE 流（`answer.*` 事件的解析与续传）、Webhook 验签、合作方令牌的获取与刷新（`private_key_jwt` 签名）、重试与 `Idempotency-Key`。
  - **结论**：生成 + 一层手写薄封装，包名 `@kumi/partner`（服务端用，约 400 行，只用 `fetch` 与 Web Crypto，Node 20+、Cloudflare Workers——Ptengine 自定义应用后端就是 Workers——、Deno 都能跑；不能在浏览器里用，因为要拿合作方凭据）。另给一个浏览器小包 `@kumi/confirm-embed`（约 100 行：放 iframe、收 `postMessage`、校验来源）。
  - 契约是唯一来源：CI 里从契约生成类型，契约测试照 `tests/help-openapi.test.ts` 的做法对真实测试服务器跑每个接口的正常请求和缺字段请求；改接口不改契约就失败。
- **沙箱**：Kumi 预发环境给 Ptengine 一个沙箱合作方（假 Ptengine 数据、假广告平台、写操作只记录不执行），开发和联调不碰真实投放。

---

## 15. 差距清单

工作量为 Kumi 侧粗估（人日，含测试与文档，按现有节奏）；「依赖」列写清 Kumi 侧与 Ptengine 侧。

| # | 项 | 状态 | 工作量 | 依赖（Kumi 侧） | 依赖（Ptengine 侧） | 阶段 |
|---|---|---|---|---|---|---|
| G1 | 合作方注册表、客户端、`private_key_jwt` / 密钥、令牌端点、scope、撤销、轮换 | 新做 | 5 | — | 提供 JWKS 地址或公钥 | 1 |
| G2 | 用户断言校验、JIT 合作方用户、角色映射、`ctx.partner`、默认拦住按接口放开 | 新做 | 4 | G1 | 断言签发方式（App Token JWKS / OIDC）与声明 | 1 |
| G3 | 租户开通、站点绑定、停用与删除（复用 `workspace-delete`）、合作方套餐位 | 小改 + 新做 | 4 | G1 | 开通系统调接口 | 1 |
| G4 | Ptengine 服务凭据传输（`mcp-source` 加一种）、`PUT /ptengine-access` | 新做 | 3 | G3 | **试点组织的组织级只读服务令牌**；试点站点开通查询权限 | 1 |
| G5 | 托管接入页（广告平台）、一次性地址、返回白名单、品牌化 | 小改 | 3 | G2、G9 | — | 1 |
| G6 | 问数：规整 SSE 事件、`Answer` 对象、`findingId` 入口、宿主页面上下文、会话 `source: partner`、回答提问 | 小改 | 5 | G2 | — | 1 |
| G7 | 直取：指标计算、对象消歧、指标目录（复用 MCP 读工具的实现） | 小改 | 2 | G2 | — | 1 |
| G8 | 发现：`todayFor` 开放给合作方、服务端写句子、按站点过滤、稳定编号与已处理状态、反馈、`prepare` | 小改 | 3 | G2 | — | 1 |
| G9 | 确认闸：合作方通道、`uiToken`、断言加强条件、嵌入式确认卡（复用 confirm-app，放开 `/embed/*` 的 `frame-ancestors`）、两步确认、显示记录、异常标记、审计 | 小改 + 新做 | 7 | G2 | 宿主自画卡的高风险加强断言（可选，第二阶段） | 1 |
| G10 | 回执与撤回 / 重做推广到所有带 `inverse` 的本体动作 | 小改 | 3 | G9 | — | 1 |
| G11 | Webhook：端点登记、签名、投递队列与重试、事件日志、`GET /events`、重放 | 新做 | 5 | G1 | 一个公开的 https 接收端 | 1 |
| G12 | 白标：约 60 条 headless 相关文案参数化、助手名、错误中立化、嵌入件品牌；其余约 100 条第二阶段 | 小改（面广） | 4 + 3 | — | 品牌素材 | 1 / 2 |
| G13 | 计量：按租户 / 能力汇总、月度对账单、配额与阈值推送 | 小改 | 2 | G3 | — | 1 |
| G14 | 试点指标：`track: partner`、`firstAnswerAt`、会话类型、埋点接口、按来源分开 | 小改 | 2 | G6、G8 | 宿主按契约报埋点 | 1 |
| G15 | 限流与并发：合作方 / 租户 / 用户三级、`RateLimit` 头 | 小改 | 2 | G1 | — | 1 |
| G16 | 契约测试、类型生成、`@kumi/partner` 与 `@kumi/confirm-embed`、沙箱合作方 | 新做 | 4 | 全部 | — | 1 |
| G17 | 合规：自由文字打码、个人明细查询关闭、删除接口、数据处理协议材料 | 小改 | 2 | G3 | 法务确认协议 | 1 |
| G18 | 试点入口：Ptengine 官方应用（发现列表、问一句、卡片渲染参考实现、嵌入式确认） | 新做 | 6 | G6–G11 | **审核上架给试点工作空间；出站白名单放行 Kumi 域名** | 1 |
| G19 | MCP 门：令牌交换（`ai_runtime` → `kat_`） | 小改 | 3 | G1、G2 | PT AI Insight / 右侧助手能调外部 MCP | 2 |
| G20 | Ptengine 数据令牌交换（RFC 8693）、按人过滤站点 | 新做 | 3 | G4 | **组织级授权服务**（需求清单 #1、#2） | 2 |
| G21 | 口径：目录与定义接口、纠正（→ `ontology_changes` 确认）、认证（→ 确认） | 小改 | 3 | G9 | — | 2 |
| G22 | 学一下 / 背景信息接口 | 小改 | 3 | G9 | — | 2 |
| G23 | 自动规则接口、`rule.fired` 推送代替站内通知 / 邮件 | 小改 | 3 | G9、G11 | — | 2 |
| G24 | 同步状态接口 | 小改 | 1 | — | — | 2 |
| G25 | 租户审计导出 | 小改 | 1 | G9 | — | 2 |
| G26 | 东京区域部署（若现在不在东京） | 运维 | 2–3 | — | — | 1（试点前） |

**汇总**：
- 现有直接可用：0 项能「不改就给 Ptengine 用」——因为全部要换成合作方身份；但服务层几乎全部现成，P0 的引擎能力没有一项要重写。
- 小改：16 项（G5–G8、G10、G12–G15、G17、G19、G21–G25），合计约 45 人日。
- 小改 + 新做：2 项（G3、G9），约 11 人日。
- 新做：7 项（G1、G2、G4、G11、G16、G18、G20），约 30 人日。
- 运维：1 项（G26），2–3 人日。
- **第一阶段**（G1–G18 与 G12 的前半、G26）约 **68 人日**；两条线并行约 **6–7 周**。第二阶段（G12 后半、G19–G25）约 **20 人日**，约 **3–4 周**，起点看 Ptengine 的组织级授权与 PT AI Insight 的排期。
- 第一阶段的关键路径：G1 → G2 → G9（确认闸）→ G18（试点入口）；Ptengine 侧的关键路径是「断言签发方式」与「试点组织的服务令牌」，第 0 阶段就要定。

---

## 16. 分阶段路线

### 第 0 阶段（约 1 周）：契约评审

- 和 Ptengine 团队过这份设计与契约；Ptengine 回答 §17 里「影响第一阶段」的确认项。
- Kumi 搭沙箱合作方，Ptengine 可以先对着契约写代码。

### 第一阶段（约 6–7 周）：最小可用的 headless

- **三件能力**：问数（流式、卡片、出处、假设）、「今天」发现（广告 × 网站）、确认后执行（暂停 / 调预算，可撤回）。
- **撑起它们的**：合作方凭据、用户断言、租户与站点开通、Ptengine 服务令牌（手工开通）、托管接入页、Webhook、计量、限流、埋点、联合署名品牌。
- **试点入口**（拍板事项 1）：Kumi 团队用 Ptengine 自定义应用平台做一个官方应用「广告 × 网站」——首页一张发现列表、一个「问一句」、卡片按契约画、确认用嵌入式卡。Ptengine 只需审核并上架给 2–3 个试点工作空间、放行出站到 Kumi 域名。这个应用同时是**宿主参考实现**，Ptengine 第二阶段可以照抄。
- **试点**：先 Ptmind 自己的市场团队，再 2–3 个 Ptengine 客户陪跑两周。
- **进入第二阶段的门槛**：第一次拿到算对的数 ≤ 10 分钟；每周真的拍板 ≥ 2 次；两周后 3 家里至少 2 家还在用；真实问题基准 ≥ 90% 算对；首问 p90 ≤ 15 秒；从 Ptengine 里点开的发现被处理的比例稳定。

### 第二阶段（约 3–4 周 Kumi 侧，起点看 Ptengine 排期）：Ptengine 原生接入

- Ptengine 团队：PT AI Insight / 右侧助手把「钱」类问题经 MCP 门交给 Kumi；首页原生「AI 发现」位（订阅 Webhook）。
- Kumi：MCP 令牌交换、Ptengine 数据令牌交换与按人过滤站点、口径 / 学一下 / 自动规则接口、全量白标（门槛达到后按租户打开）、审计导出、SDK 正式版、可用性 99.9%。
- 确认：Ptengine 能签「确认断言」后，高风险可以开宿主自画卡；在那之前继续用嵌入式卡。

### 第三阶段（视数据）：确认闸同时管网站

- Ptengine 开放写类工具（暂停弹窗、切 A/B 流量、建草稿体验）后，作为新的集成动作接入同一道确认闸、同一份回执和撤回。
- 同步存储的长周期口径、自动执行的规则（仍只能在有完整确认闸的界面里建）、按对账单结算。

---

## 17. 需要 Ptengine 团队做的事 / 确认的事

### 第一阶段要做

1. 给 Kumi 一个能签用户断言的方式：自定义应用 App Token 的 JWKS 对外可取，并给 Kumi 官方应用一个固定 `aud`（或另一种平台签名的身份断言）。
2. 给试点组织签发组织级只读服务令牌，试点站点一次开好查询权限。
3. 审核并上架 Kumi 做的官方应用给试点工作空间；出站白名单放行 Kumi 域名。
4. 一个开通系统（或手工脚本）调 `PUT /tenants`、`PUT /sites`、`PUT /ptengine-access`。
5. 用 `private_key_jwt` 登记两个客户端（`backend`、`provisioning`），提供 JWKS；第一阶段也可以先用密钥。
6. 法务：数据处理协议与 AI 透明度页的写法。

### 第一阶段要确认（先问）

- App Token 的声明名（`userId`、`workspaceId`、`sid`、角色？）、有效期、JWKS 地址、`aud` 规则。
- Ptengine 的站点权限是否按人细分；试点客户里有没有「只能看部分站点」的人。
- 沙箱 iframe 能否弹窗 / 打开新标签页；能否嵌入另一个源的 iframe（嵌入式确认卡要用）。
- 试点客户的组织编号与站点编号的格式与稳定性（用作 `tenantRef` / `siteRef`）。
- Kumi 与 Ptengine 是否同一法律主体（决定数据处理协议的形式）。

### 第二阶段要做 / 确认

- PT AI Insight / 右侧助手能否调用外部 MCP 工具、怎么路由「钱」类问题；`PtApp.ai.provideContext` 交给助手的是什么。
- 组织级授权服务与令牌交换（需求清单 #1、#2）。
- 首页能否放原生「AI 发现」位并订阅 Webhook。
- 高风险宿主自画卡要的「确认断言」（平台在用户点按钮时针对一条确认签一次）。
- Ptengine 写类工具的排期。

---

## 18. 需要拍板的事（最多 6 条，每条附推荐）

| # | 要定的事 | 选项 | 推荐 |
|---|---|---|---|
| 1 | 第一阶段的试点入口谁做 | Ptengine 团队做原生入口 / Kumi 团队用 Ptengine 自定义应用平台做官方应用 | **Kumi 团队做官方应用**：不占 Ptengine 下半年排期、Kumi 能直接看到用户、同时是宿主参考实现；Ptengine 第二阶段再接 PT AI Insight 与首页 |
| 2 | 高风险操作（平台写、批量）在 headless 下怎么确认 | 宿主自画卡 / Kumi 嵌入式确认卡 / 跳 Kumi 页面 | **默认嵌入式确认卡**（点击发生在 Kumi 源，宿主代点不了）；宿主自画卡只开给中低风险；Ptengine 能签「确认断言」后再允许高风险自画 |
| 3 | 品牌 | 一开始就全白标 / 联合署名 / Kumi 品牌 | **试点联合署名**（宿主品牌为主，出处行写「由 Kumi 计算」）；白标开关做好但默认关，达到质量门槛后按租户打开 |
| 4 | 用户身份断言谁签 | 合作方后端自己签 / Ptengine 平台签（App Token 或 OIDC） | **Ptengine 平台签**，与合作方凭据分成两把钥匙；平台签不了时第一阶段临时让合作方签，审计降一档、高风险只走嵌入式卡 |
| 5 | Ptengine 数据怎么给 Kumi | 用户自己授权一次（现状）/ 组织级服务令牌 / 令牌交换 | **第一阶段组织级只读服务令牌（手工开通试点组织）**，第二阶段换令牌交换；用户不再授权 |
| 6 | 生产部署区域与数据驻留 | 维持现状 / 东京单区域 / 多区域 | **东京单区域**（仍是只有一套）；模型推理跨境在协议和 AI 透明度页写明；不做多区域 |

以下按推荐默认、不单独拍板（有异议再提）：按 Ptengine 组织开空间、站点作为数据源绑定；广告凭据与写操作只在 Kumi；Webhook 为主、拉取兜底；路径大版本 `/partner/v1` + 只加不改；SDK 用 OpenAPI 生成 + 薄封装；只做计量、不定价。

---

## 19. 开放问题与已知限制

- **恶意宿主**无法在技术上完全阻止（§6.4 C）；写进合作协议与已知限制。
- 第一阶段按租户共享站点数据，不能做到「某人只能看某个站点」；有这种客户时先不进试点，或等第二阶段。
- Meta 目前是填凭据接入（Kumi 的 Meta 授权应用没在第一批），对小团队有门槛；试点客户优先选 Google Ads / Shopify 已接或 Meta 有人能拿到凭据的。
- 嵌入式确认卡在 Ptengine 沙箱 iframe 里再嵌一层 iframe 能否工作，要在平台上实测（§17）；不行时退回新标签页打开同一个确认页。
- 回答质量与速度是品牌风险的根：sp 流与本体实测里的 P0 修复是 headless 能否从联合署名走到白标的前提，不在本设计内解决。
