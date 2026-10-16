# Kumi 作为 MCP 服务端：实施计划

设计：`docs/superpowers/specs/2026-10-16-kumi-mcp-server-design.md`（下称「设计」）。用户 2026-10-16：直接做完整版，全部做完后统一验收，中途不停下来问。

交付标准（用户原话与长期要求）：
- OAuth 按 MCP 规范；skills over MCP 教会外部 Agent 用 Kumi；写操作用 MCP Apps 确认卡，**模型绝不能自己批准**。
- 稳定性第一：不改 Kumi 内部助手看到的内容；改到内部的地方修前修后跑同一套稳定性矩阵，成功率下降不合并。
- 能力真实实现、端到端严格测试；按真实首次使用旅程验收（在 Claude Code 里用真实数据）。
- 交互设计一线水准：全状态、420 / 1280 两宽度量几何、键盘焦点、即时反馈；界面不露供应商名。
- 改功能同步更新 README、docs/、.env.example。

---

## 0. 约定

### 0.1 已定（实现者照做，见设计 §13.1 D1–D15）

1. 不碰 3008、不读 `.env`、不用 `pkill`；走查与实测用随机端口 + 临时数据目录 + `KUMI_SKIP_DOTENV=1`。
2. 提交一律 `git commit -m "<msg>" -- <精确路径>`（多会话共用 index；新文件先 `git add -- <路径>`）。
3. 分支：`feat/mcp-server`，从最新 main 拉；每片做完在分支上提交，全部完成、稳定性对照通过后合并 main，推 origin 与 github。
4. 测试只跑 sqlite 与 pg（`npm test`、`npm run test:pg`）。
5. 取数分步进度（`feat/live-progress-1016`，提交 fa7bdd0c）还没合进 main：T7.2 开工前确认已合并；没合并就先做 T7 其余部分，T7.2 最后做。

### 0.2 迁移与测试库

| 用途 | 编号 / 库名 |
|---|---|
| 迁移 | `server/db/migrations/1758000070000-McpServer.ts`：新表 `oauth_clients`、`oauth_requests`、`oauth_codes`、`oauth_grants`、`oauth_tokens`、`mcp_confirmations`；`sessions` 加列 `source`（可空）；工作空间设置两项（`mcpEnabled` 默认 1、`mcpInlineConfirm` 默认 1） |
| 已占用 | 截至 2026-10-16 全部本地分支最大是 `1758000064500-RuleTitleRepair`，`17580000700xx` 未占用 |
| 实体数 | `tests/db-entities.test.ts` 的 93 → 99 |
| pg 测试库 | `kumi_mcp`（pg 5433） |

### 0.3 依赖顺序

```
T0（SDK）→ T1（授权）→ T2（端点 + 只读）→ T3（技能 / 资源 / prompts）
                                   └→ T4（写 + Kumi 页确认）→ T5（form elicitation）→ T6（MCP Apps）
                                   └→ T7（ask_kumi + 进度）
T2–T7 完成 → T8（真实客户端实测、稳定性对照、文档）
```

---

## T0 技术验证与依赖升级（设计 §3.4、S0）

| 任务 | 改哪些文件 | 测试 | 验收 |
|---|---|---|---|
| T0.1 客户端 SDK 升级 | `package.json`、`package-lock.json`：`@modelcontextprotocol/sdk` → ≥ 1.32.1；核对 `@earendil-works/pi-mcp` 兼容 | 现有 MCP 客户端与 OAuth 相关测试（`tests/*mcp*.test.ts`、`tests/*oauth*.test.ts`）全绿；`npm audit` 里 GHSA-6qxp / rvq5 / 22jm / 6prh / 46jr 消失 | 安全审计 #5 关闭；`scripts/app-ui-walkthrough.mjs` 照常通过 |
| T0.2 服务端 SDK 选型 | 临时目录 `/tmp/kumi-mcp-spike/`（不进仓库）：用 `@modelcontextprotocol/server` ≥ 2.3.1 起最小服务（一个工具、一个资源、一个 prompt） | Claude Code（`2026-07-28`）与 MCP Inspector（旧版）各连通；记录 MRTR、`server/discover`、旧版握手是否由 SDK 提供 | 选型结论（v2 server 或 v1 + 自写适配层）写回设计 §3.4，提交设计文档；若选 v2，确认与 zod 3 并存能构建 |
| T0.3 确认卡用的 ext-apps 版本 | `package.json` | 用选定版本的 `App` 在 Kumi 自己的宿主里渲染一个空白卡 | 定版本；宿主侧（1.3.2）不受影响 |

---

## T1 OAuth 授权服务（设计 §4、S1）

| 任务 | 改哪些文件 | 测试（新文件） | 验收 |
|---|---|---|---|
| T1.1 表与实体 | `server/db/entities.ts`、`server/db/migrations/1758000070000-McpServer.ts`、`tests/db-entities.test.ts`（93 → 99） | `tests/mcp-db.test.ts`：sqlite / pg 建表、唯一索引（令牌哈希、授权码哈希、`grant(userId, workspaceId, clientId)`） | `npm test` 与 `npm run test:pg` 绿 |
| T1.2 元数据 | 新 `server/oauth-server/metadata.ts`；`server/index.ts` 在 `/api/` 前挂 `/.well-known/*` | `tests/oauth-metadata.test.ts`：两个受保护资源元数据地址、RFC 8414 与 openid-configuration 内容一致；`issuer` = `KUMI_PUBLIC_URL`；`code_challenge_methods_supported: ["S256"]`、`client_id_metadata_document_supported: true`、`authorization_response_iss_parameter_supported: true`、`scopes_supported`；生产没配 `KUMI_PUBLIC_URL` 时 503 | 与设计 §4.1 表逐行对上 |
| T1.3 客户端身份 | 新 `server/oauth-server/clients.ts`（CIMD 经 `safeFetch` 抓取 + 缓存、DCR、已知客户端表、回调地址规则） | `tests/oauth-clients.test.ts`：CIMD `client_id` 与 URL 不一致拒绝、内网地址拒绝、超大文档拒绝；DCR 缺 `application_type` 400、只收 `none`；web 只收 https；native 收回环任意端口与自定义 scheme，拒 `javascript:` / `data:` / `file:`；DCR 按 IP 限流 | — |
| T1.4 授权与同意 | 新 `server/oauth-server/authorize.ts`；`server/api.ts` 加同意页数据与提交（Cookie、CSRF）；`server/index.ts` 同意页防嵌入头 | `tests/oauth-authorize.test.ts`：缺 PKCE / plain / resource 不对 / redirect_uri 不匹配；不可信 redirect 不跳转；同意请求 10 分钟一次性、绑定 `__Host-` Cookie；查看者不能勾 run / write；取消回 `access_denied` + `iss` | — |
| T1.5 令牌 | 新 `server/oauth-server/token.ts`、`server/oauth-server/grants.ts` | `tests/oauth-token.test.ts`：授权码 60 秒、一次性，重放撤销 grant；verifier 错拒绝；刷新轮换、旧刷新令牌重放撤销 grant；`/oauth/revoke`；令牌只存哈希；grant 180 天；同一用户 + 客户端 + 工作空间再次授权更新同一 grant、旧令牌作废 | — |
| T1.6 令牌 → 上下文 | `server/store.ts`（`Context.mcp`、`audit` 的 `via`）、`grants.ts` 的 `contextForMcpToken` | `tests/mcp-context.test.ts`：角色取 min（成员当前角色, scope 上限）；成员移出 → 401；降为查看者 → 只读；工作空间关掉外部连接 → 401；`apiKeyId` 被设置、`agentScope` = Kumi | — |
| T1.7 同意页界面 | 新 `src/features/oauth/ConsentPage.tsx`、路由 `#/oauth/consent`；三语文案 | `tests/oauth-consent-ui.test.ts`（组件测试）：全状态（加载、未登录跳登录再回来、选择、提交中、错误、过期） | 420 / 1280 截图无遮挡；焦点默认在工作空间下拉；Enter 不提交 |
| T1.8 已连接的应用 | 新 `src/features/settings/ConnectedApps.tsx`；`server/api.ts` 的 `/api/oauth/grants`（GET / DELETE）；所有者「团队成员的连接」与工作空间开关 | `tests/oauth-grants-api.test.ts`：只看自己的、所有者看全员、断开即时生效、审计 `oauth.grant.revoke`（by） | 两宽度截图；断开有确认与撤回提示 |
| T1.9 审计 | 上面各处调用 `audit` | 在 T1.3–T1.8 的测试里断言审计动作名与字段（不含令牌原文） | 审计页能按 `oauth.*` 筛出 |

**T1 验收**：上述测试 sqlite / pg 全绿；Claude Code 执行 `claude mcp add --transport http kumi <url>` 能走完浏览器授权拿到令牌（此时 `/mcp` 只实现 `server/discover`）；设置页能看到并断开这条连接。

---

## T2 MCP 端点与只读工具（设计 §3、§5.2、§5.6、§9.3、S2）

| 任务 | 改哪些文件 | 测试 | 验收 |
|---|---|---|---|
| T2.1 端点 | 新 `server/mcp-server/http.ts`、`server.ts`；`server/index.ts` 挂 `/mcp` | `tests/mcp-http.test.ts`：无令牌 401 + `WWW-Authenticate`（`resource_metadata`、`scope`）；受众不对 401；`2026-07-28` 的 GET 405、`MCP-Protocol-Version` 与 `_meta` 不一致 400；旧版 `initialize` + `Mcp-Session-Id` 绑定 grant（换令牌 404）；Origin 不合法 403；请求体 > 1 MB 拒绝；每请求新实例（并发两个 grant 互不串话） | — |
| T2.2 返回格式 | 新 `server/mcp-server/format.ts` | `tests/mcp-format.test.ts`：`<kumi-data>` 包装与 `</kumi-data>` 转义；`_meta["kumi/untrusted"]` 路径；64 KB 截断带提示；错误人话不露内部标识（复用 `shared/implementation-leak.ts`） | — |
| T2.3 只读工具 | 新 `server/mcp-server/tools/read.ts`：`kumi_guide`（T3 前先返回占位）、`kumi_describe_ontology`、`kumi_resolve_entity`、`kumi_query_objects`、`kumi_compute_metric`（explain / assumptions、`needs_choice`）、`kumi_find_context`、`kumi_list_automations`、`kumi_action_status` | `tests/mcp-read-tools.test.ts`：每个工具结果 = 直接调引擎函数（同参数）逐字段一致；`needs_choice` 与内部口径闸同判；explain / assumptions 与 `shared/ontology/trust.ts` 推导一致；打码与内部一致；`outputSchema` 校验 | — |
| T2.4 ACL 对照 | — | `tests/mcp-acl-parity.test.ts`：同一用户经 MCP 与经界面接口看到的本体对象 / 背景 / 会话 / 资产集合一致；私有内容、别的工作空间、自定义 Agent 会话不可见 | — |
| T2.5 ChatGPT 兼容 | 新 `server/mcp-server/tools/compat.ts`：`search`、`fetch` | `tests/mcp-compat-tools.test.ts`：兼容 schema；经 ACL | — |
| T2.6 限流 | 新 `server/mcp-server/rate.ts`；`.env.example` 加 `KUMI_MCP_*` | `tests/mcp-rate.test.ts`：设计 §9.3 每一行到上限返回工具错误（不是 429）；OAuth 端点 429 | — |
| T2.7 `instructions` 与工具描述 | `server.ts` | `tests/mcp-instructions.test.ts`：前 512 字符含四条关键规则、全文 ≤ 4096；每个工具有 `title`、注解如实 | — |
| T2.8 协议一致性脚本（一） | 新 `scripts/mcp-conformance.mjs` | 用 SDK 客户端分别以 `2026-07-28` 与 `2025-11-25` 跑 discover / initialize、tools、`resultType`、`ttlMs` / `cacheScope`、401 / 403 | 两种版本全绿 |

**T2 验收**：测试全绿；Claude Code 用 3008 只读备份副本 + 真实连接的测试实例答 5 道基准题（取自本体基准问题），数字与 Kumi 界面一致、回答带口径与 assumptions，记录在 `/tmp/kumi-mcp-walk/<时间戳>/t2.md`。

---

## T3 技能、资源、prompts（设计 §5.7、§5.8、§6、S3）

| 任务 | 改哪些文件 | 测试 | 验收 |
|---|---|---|---|
| T3.1 技能文件 | 新 `server/mcp-server/skills/{kumi-basics,kumi-metrics,kumi-context,kumi-automations,kumi-actions,kumi-delegate}/SKILL.md`；生成脚本（与 `builtin-skills.generated.ts` 同法）→ `server/mcp-server/skills.generated.ts`（sha256 + 字节数） | `tests/mcp-skills.test.ts`：frontmatter 合规（name 与目录同名、description ≤ 1024）、正文 < 5000 tokens、清单摘要 = 实际返回字节 | — |
| T3.2 Skills 扩展 | 新 `server/mcp-server/resources.ts`：`skills/list`、`skills/get`、`resources/read`；声明 `io.modelcontextprotocol/skills` | 同上测试：`resultType: "complete"`、`ttlMs`、`cacheScope`；未知 URI `-32602`；技能文件同时出现在 `resources/list` | — |
| T3.3 本体资源与模板 | `resources.ts`：`kumi://ontology`、`kumi://ontology/{id}/summary`、`kumi://metric/{ontology}/{name}` | `tests/mcp-resources.test.ts`：经 ACL；40+ 类型的本体摘要分页 | — |
| T3.4 prompts | 新 `server/mcp-server/prompts.ts`（6 个） | `tests/mcp-prompts.test.ts`：参数、展开文字引用技能 URI | — |
| T3.5 `kumi_guide` | `tools/read.ts` | 返回与技能文件同文 | — |
| T3.6 一致性脚本（二） | `scripts/mcp-conformance.mjs` 加 skills / resources / templates / prompts | — | 两种版本全绿 |

**T3 验收**：Claude Code 里 `@kumi:skill://kumi-basics/SKILL.md` 能载入、`/kumi:weekly_review` 能用；截图与记录。

---

## T4 写工具与「在 Kumi 里确认」（设计 §5.4、§7.1、§7.3 URL 模式、§7.4、§7.5、S4）

| 任务 | 改哪些文件 | 测试 | 验收 |
|---|---|---|---|
| T4.1 detached 分派 | `server/engine/approval.ts`（`registerPreparedDecider(kind, fn)`，按 `result` 标记分派；MCP 行要求点按钮的人 = grant 用户）；`server/ontology/rule-respond.ts` 改登记方式 | 自动规则既有测试全绿（不改断言）；`tests/mcp-prepared.test.ts`：按种类分派、未知种类 409 | 自动规则走查照常 |
| T4.2 「外部 Agent」会话与无人值守 | 新 `server/mcp-server/confirm.ts`（会话按 grant + 天、占位运行）；`server/engine/approval-mode.ts`（`source === "mcp"` 视为无人值守） | `tests/mcp-session.test.ts`：每 grant 每天一个会话、侧栏可见、确认方式「始终询问」 | — |
| T4.3 写工具 | 新 `server/mcp-server/tools/write.ts`：`kumi_create_automation`、`kumi_update_automation`、`kumi_create_rule`（拒 `mode: auto`）、`kumi_update_rule`、`kumi_record_context`、`kumi_run_action`、`kumi_list_actions` | `tests/mcp-write-tools.test.ts`：只生成确认不执行；计划失败直接返回人话错误；风险由服务端判定（集成 `effect: write`、批量、`writes: true` → 高）；只读令牌调写工具 403 `insufficient_scope` 带全量 scope | — |
| T4.4 执行 | `confirm.ts` 的 MCP 处理函数：以点按钮的人重新计划 → 执行一次（`via: "mcp:<grantId>"`）→ 结果写回 + 会话说明 + 审计 `mcp.action.decide` | `tests/mcp-execute.test.ts`：允许执行一次、拒绝不执行、过期 409、平台写不重试、套餐检查（approval guards）生效、修改后执行只能改 editable | — |
| T4.5 Kumi 确认页 | 新 `src/features/mcp-confirm/ConfirmPage.tsx`、路由 `#/confirm/:actionId`；`server/api.ts` 的 `GET /api/mcp/confirm/:id`；`POST /actions/:id/decision` 与 `/answer` 拒绝 `ctx.mcp`；页面防嵌入；高风险两步 | `tests/mcp-confirm-page.test.ts`：非 grant 用户 403；MCP 令牌调决定接口 403；高风险未勾选不能允许 | 两宽度截图；全状态（待确认、提交中、已执行、已拒绝、已过期、失败、无权限）；键盘 |
| T4.6 URL elicitation 与链接降级 | `confirm.ts` 通道选择；`2026-07-28` 用 MRTR `input_required`（url），旧版用 `elicitation/create` | `tests/mcp-elicit-url.test.ts`：只在客户端声明 url 时发；URL 不含凭据；无 elicitation 时返回 `awaiting_confirmation` + 链接 | — |

**T4 验收**：Claude Code 里提交一个高风险动作（测试店铺 / 假平台）→ URL elicitation 打开 Kumi 确认页 → 允许 → `kumi_action_status` 显示已执行；审计 channel = `kumi_page`；自动规则「准备动作」走查照常。

---

## T5 Form elicitation（设计 §7.3、S5）

| 任务 | 改哪些文件 | 测试 | 验收 |
|---|---|---|---|
| T5.1 MRTR 状态 | `confirm.ts`：`requestState` 用 `encrypt` 加密签名（grantId、工具、参数哈希、actionId、10 分钟） | `tests/mcp-mrtr.test.ts`：篡改 / 过期 / 换 grant 拒绝；重发后继续同一个确认 | — |
| T5.2 form 表单 | 低 / 中风险：扁平 schema（决定 + 原因 + 简单可改标量）；message 一句话写清前后值（脱敏）；accept / decline / cancel 语义（cancel 保留确认） | `tests/mcp-elicit-form.test.ts`：只在声明 form 时发；高风险不走 form；schema 只含规范允许的类型；不索要任何凭据 | — |
| T5.3 旧版路径 | `http.ts`：旧版会话里 `elicitation/create` 在本次 POST 的 SSE 流上发 | 同上，旧版协议跑一遍 | — |

**T5 验收**：Claude Code 终端里中风险写操作（建只出报告的自动化）弹表单 → 允许 → 自动化建好、审计 channel = `elicitation_form`；Codex CLI 记录实际表现。

---

## T6 MCP Apps 确认卡（设计 §7.2、S6）

| 任务 | 改哪些文件 | 测试 | 验收 |
|---|---|---|---|
| T6.1 拆展示组件 | `src/features/conversation/ApprovalCard.tsx` 拆出 `ApprovalCardView`（无数据依赖），原组件包一层 | 现有确认卡测试全绿；会话页确认卡 420 / 1280 截图与改动前逐像素对比无差异 | 外观与行为不变 |
| T6.2 确认卡应用 | 新 `src/mcp-app/confirm/`（`App` 接宿主、`ApprovalCardView` + `PreviewPanel`、亮暗主题、全状态）；`vite.config.ts` 单独入口，产物内联成单文件并嵌进服务端 | `tests/mcp-app-confirm.test.ts`（组件测试）：全状态；没有凭据时没有「允许」与「拒绝」、只有「在 Kumi 里确认」；高风险同样只有链接 | 两宽度（360 / 760）截图；键盘 |
| T6.3 凭据与 app-only 工具 | `confirm.ts`（`mcp_confirmations`）；新 `server/mcp-server/tools/app.ts`（`kumi_confirm_view`、`kumi_confirm_decide`，`_meta.ui.visibility: ["app"]`）；写工具结果加 `_meta.ui.resourceUri` 与 `_meta["kumi/confirm"]`；资源 `ui://kumi/confirm.html`（`text/html;profile=mcp-app`，CSP 全空） | `tests/mcp-confirm-token.test.ts`：凭据只出现在 `_meta`（序列化 `content`、`structuredContent` 断言不含）；`kumi_confirm_view` 不含凭据；一次性、10 分钟、绑定 actionId + grant + 参数哈希；没有 / 错误凭据拒绝并审计 `mcp.confirm.reject`；白名单外或没声明 UI 扩展时不注册 decide 工具、结果不带凭据；工作空间关掉「在外部客户端里直接确认」时同样 | — |
| T6.4 宿主白名单 | `server/mcp-server/hosts.ts`（常量：初始只有 ChatGPT 的 clientInfo 名） | 单元测试覆盖匹配规则 | — |
| T6.5 Kumi 自连 | 走查脚本 `scripts/mcp-walkthrough.mjs`：测试工作空间把本机 `/mcp` 当外部 MCP 接进来（打开「在会话里显示它的界面」，`MCP_APPS_SANDBOX_DOMAIN=sandbox.localhost`），临时把 Kumi 宿主加进白名单 | 断言 decide 工具不在 Agent 工具列表（`visibleToModel`）、模型收到的工具结果不含 `_meta`（`mcpToolResult`）；卡片渲染、点允许后执行 | 截图 |

**T6 验收**：Kumi 自连全流程通过；至少一个真实宿主（ChatGPT 或 Claude 网页）完成「隐藏验证」（模型列不出 decide 工具、复述不出 `_meta`）并在卡片里确认成功——通过的宿主加进白名单（代码常量 + 设计 §2.2 / §13 D11）。

---

## T7 `ask_kumi` 与进度（设计 §5.3、§7.7、§8、S7）

| 任务 | 改哪些文件 | 测试 | 验收 |
|---|---|---|---|
| T7.1 运行入口 | 新 `server/mcp-server/tools/run.ts`：`ask_kumi`、`kumi_run_status`、`kumi_cancel_run`；复用 `/agents/:id/runs` 的运行入口（在「外部 Agent」会话或带来的 `sessionId` 里，只能是 grant 用户的 Kumi 会话）；并发 / 每小时上限；计费来源 `mcp` | `tests/mcp-ask.test.ts`（脚本模型）：完成返回回答 + 卡片摘要 + 链接；`waitSeconds` 到时返回 running，`kumi_run_status` 接着等；关流不取消运行；`kumi_cancel_run`；Solo 与免确认名单不生效（无人值守）；积分不足如实返回 | — |
| T7.2 进度 | 新 `server/mcp-server/progress.ts`：运行事件 → progress（设计 §8.2 表）；取数进度订阅（`live-progress.ts` 加订阅者，取数进度分支合并后） | `tests/mcp-progress.test.ts`：`progress` 递增、结束后不再发、没给 `progressToken` 不发；不发文字增量；`tests/live-progress-model-visible.test.ts` 不改基准照常通过 | — |
| T7.3 运行内确认与提问 | `run.ts` + `confirm.ts`：`approval_required` → `needs_confirmation` 按 §7.6 通道；`input_required` → `needs_answer`（扁平表单走 form elicitation，否则链接到会话页）；不提供「回答」工具 | `tests/mcp-ask-pending.test.ts`：运行里的写操作只能经界面 / elicitation / Kumi 页决定；发起人 = grant 用户 | — |

**T7 验收**：Claude Code 里交给 `ask_kumi` 一个 > 3 分钟的复盘任务：终端看到进度（「正在：按口径算指标」「正在从 Meta 取数 · 已取 3/8 段」），200 秒时返回 running，再 `kumi_run_status` 等到完成；运行中提出的改预算经 URL elicitation 在 Kumi 页确认。

---

## T8 真实客户端实测、稳定性对照、文档（设计 §11、S8）

| 任务 | 内容 | 验收 |
|---|---|---|
| T8.1 测试实例 | 随机端口实例 + 3008 库只读备份副本 + 真实连接（写只用测试账户 / 假平台）；公网宿主用临时 https 隧道，`KUMI_PUBLIC_URL` 设为隧道地址 | 实例与 3008 互不影响 |
| T8.2 Claude Code 主测 | 设计 §11.4 Claude Code 全部必测项 | 记录 + 截图 + 审计导出，`/tmp/kumi-mcp-walk/<时间戳>/claude-code.md` |
| T8.3 其他客户端 | Codex CLI、Claude 网页 / 桌面、ChatGPT、Cursor、VS Code：OAuth、只读问答、确认通道、隐藏验证、prompts / resources / 进度的实际表现 | 每个客户端一份记录；设计 §2.2 的「未确认」格子按实测回填；白名单更新 |
| T8.4 稳定性对照 | 合并前后各跑一次 `scripts/stability/` 矩阵（同一用例、同一模型、同样重复次数）与发布门槛；内部 Kumi 工具描述与系统提示逐字对照测试 | 任何能力成功率不下降；对照结果写进 `docs/product-review/2026-10-14-stability-feedback.md` 末尾一节 |
| T8.5 一致性脚本全量 | `scripts/mcp-conformance.mjs` 两种版本全量；MCP Inspector 各连一次 | 全绿 + 截图 |
| T8.6 文档 | `docs/API.md`（MCP 与 OAuth 端点、工具清单、错误）、`docs/ARCHITECTURE.md`（MCP 服务端一节）、`README.md`（怎么在 Claude / ChatGPT / Cursor / VS Code / Claude Code / Codex 里连 Kumi）、`.env.example`（`KUMI_MCP_*`、`KUMI_PUBLIC_URL` 说明）、`docs/LAUNCH-CHECKLIST.md`（新一节：公网 https、`KUMI_PUBLIC_URL`、宿主白名单复核、Claude / ChatGPT 目录上架要求）、`docs/known-limitations.md`（浏览器控制类 Agent 代点、旧版会话多实例） | 文档与实现一致（逐个端点核对） |
| T8.7 合并 | `feat/mcp-server` → main；`npm test`、`npm run test:pg`、构建全绿 | 推 origin 与 github main；不 force push |

---

## 附：每片完成时的自检（「验的是哪种情况、哪些没验」）

每片提交前在提交说明里写清：
- 覆盖的协议版本（`2026-07-28` / 旧版）、客户端、风险级别、确认通道；
- 没验到的（例如「claude.ai 的 elicitation 未实测」）原样写出，不写「已验证」。

---

## 决定记录（实现时遇到设计没覆盖到的事，按「最稳、最不影响现有系统」定）

| # | 事项 | 决定 | 理由 |
|---|---|---|---|
| R1 | 服务端 SDK（T0.2） | v2 `@modelcontextprotocol/server` 2.3.1；v2 client 2.3.1 只作开发依赖；v1 sdk 1.32.1 与 ext-apps 1.3.2 不动 | 唯一同时实现 2026-07-28 与旧版握手的官方实现；zod 4 嵌套在它自己下面，Kumi 代码不碰；客户端侧不动就没有回归面 |
| R2 | 本地开发没配 `KUMI_PUBLIC_URL` | 按请求的 Host 头；`NODE_ENV=production` 没配时 503 | 生产防 Host 伪造（设计 D15），开发零配置能连 |
| R3 | 同意页 / 确认页的地址 | 服务端路径 `/oauth/consent?req=…`、`/confirm/<actionId>` 返回 SPA（`X-Frame-Options: DENY`、`frame-ancestors 'none'`），SPA 按 pathname 显示；链接不带凭据 | hash 路由的 SPA 拿不到每页的响应头；按路径给页面才能对这两页单独防嵌入 |
| R4 | 同意页提交 | `POST /api/oauth/requests/:id/decision` 返回 `{ redirect }`，前端整页跳转（设计写的是 `POST /oauth/consent`） | 走 `handleApi` 现成的登录 Cookie + 同源检查，不另写一套 CSRF |
| R5 | 授权请求没带 `resource` | 按 `/mcp` 处理；带了就必须是 `/mcp` | 规范把 MUST 放在客户端；服务端宽松一点不影响安全（受众照样绑定），少一类连不上 |
| R6 | `web` 类型的回环 http 回调 | 也收（`http://127.0.0.1/localhost/[::1]`，忽略端口） | 本机客户端常按 web 注册；回环地址只回到用户自己的电脑，配合 PKCE 没有开放重定向风险 |
| R7 | DCR 注册的审计 | 注册时没有工作空间，只记服务端日志；创建授权时审计 `oauth.grant.create` 带客户端类型、名称、是否已验证、回调域名 | 审计表按工作空间存；注册本身不触达任何工作空间的数据 |
| R8 | 「已验证」标记 | CIMD 文档或 DCR 回调都在已知客户端域名上才算；回环地址不算（同意页写「这台电脑上的应用」） | 任何本机程序都能用回环地址，算已验证会误导（威胁 T3） |
| R9 | 「外部 Agent」会话 | 写操作的确认挂在「来自 <客户端> · MM-DD」（每人每客户端每天一个）；`ask_kumi` 每件新任务开一个「来自 <客户端> · <任务>」会话（带 `sessionId` 时接着那个） | 同一个会话同一时刻只能跑一个运行，几件任务要能同时跑；与在 Kumi 里新开对话的习惯一致 |
| R10 | 写操作计划与执行用的身份 | grant 用户本人（角色已按 scope 收紧），不带凭据标记（`writerCtx`） | 自动化、规则、背景信息的服务层对凭据调用一律「需要登录」；这里每一步都要人确认后才执行，按本人身份才能复用同一套服务 |
| R11 | `ask_kumi` 的运行身份 | 同上（不带凭据标记），会话 `source = mcp` 视为无人值守（确认方式固定「始终询问」） | 带凭据标记的运行没有提问、建自动化等能力（API 运行的语义）；按本人身份才能转发 needs_answer，确认一律要人 |
| R12 | 确认卡组件 | `ApprovalCard` 本来就是纯展示组件（数据由调用方传入），不拆 `ApprovalCardView`；加一个可选的按钮区 prop，不传时外观行为不变 | 少改会话页，零回归 |
| R13 | 会话链接 | `#/c/<sessionId>`（设计写的 `#/s/` 是公开分享链接） | 与现有路由一致 |
| R14 | 取数进度 | 不改 `server/ontology/live-progress.ts`，直接用它的 `withLiveProgress(send, fn)` 挂 MCP 的发送函数 | 零改动就能复用；`tests/live-progress-model-visible.test.ts` 不受影响 |
| R15 | 用量来源 | 新增 `mcp`（`shared/billing/types.ts`、`server/billing/meter.ts` 按会话 `source = mcp` 记；sourceRef 是 grant） | 设计 D12；用量页能单独看到外部客户端用了多少 |
| R16 | 非 tools/call 方法超了每分钟上限 | 回 JSON-RPC 错误（tools/call 回工具错误） | 列表类请求没有「工具错误」这种形状 |
| R17 | 确认卡的两个只给界面的工具的 scope | `kumi:read`（`kumi_confirm_decide` 另要一次性凭据，且只在白名单宿主 + UI 扩展 + 工作空间允许时登记） | 凭据是第一道锁；只读令牌的客户端也能显示「在 Kumi 里确认」 |
| R18 | 对外的口径闸 | 「指明了」只认 `basis` 参数与本人个人记忆里的偏好（没有会话提问卡这一路） | 外部没有 Kumi 的提问卡；与内部 `resolveBasis` 同一判断，外部模型拿到 `needs_choice` 后问用户 |
| R19 | 外部写操作决定后的会话说明 | 不往「外部 Agent」会话里追加说明消息；结果写在确认行（`actions.result.outcome`）、确认卡与审计里 | 会话说明消息是自动规则专用的消息类型，借用会让界面显示成「自动规则」；结果在确认卡上已经看得到 |
| R20 | 内部结果里写给 Kumi 模型的说明 | 对外时换成对外的工具名，去掉讲卡片（show_card、$ref）的句子（`externalNotes`） | 内部约定对外部模型不成立；不改内部任何文字 |
| R21 | `/mcp` 的 Origin 校验 | 允许 Kumi 自己、回环地址、已知客户端域名、`KUMI_MCP_ALLOWED_ORIGINS`；其余带 Origin 的 403 | 规范要求防 DNS rebinding；回环与已知宿主（MCP Inspector、claude.ai 网页端）要能用 |
| R22 | DCR 客户端的保留期清理 | 记进上线清单，不现做 | 注册记录很小，量大了以后再加定时任务 |
| R23 | 会话新增的 `source` 列对外 | 只有 `source = "mcp"` 的会话在接口里带 `source`；其余会话的对外形状与以前逐字一致（不多出 `source: null`） | 旧会话迁移的固定样本与前端都按原形状比对；不改现有接口 |
| R24 | 删除工作空间时的新表 | `oauth_grants` / `oauth_codes` 按 workspaceId 删；`oauth_tokens`、`mcp_confirmations` 经 grant 删；`oauth_clients`、`oauth_requests` 是平台级（不属于工作空间） | 删工作空间不留下能用的令牌；客户端登记跨工作空间共用 |

| R25 | 确认页的语言 | 提交时按三种语言各计划一次，标题 / 说明 / 预览存进 `actions.result.mcp.texts`；确认页按打开的人的语言取 | 提交和确认常是不同语言的界面；计划只读、不执行 |
| R26 | 确认链接不带工作空间 | 前端在当前工作空间 404 时逐个试自己的其他工作空间；服务端不跨工作空间查 | 不放宽按工作空间隔离的读法 |

## 实测记录（2026-10-16，worktree 生产构建、随机端口、门槛种子 + 假平台）

- `scripts/mcp-conformance.mjs`：16 / 16 通过（SDK 自己走 OAuth；2026-07-28 与 2025-11-25 两种握手；tools / resources / prompts / Skills 扩展；form elicitation 往返；进度；HTTP 错误码）。
- 真实 Claude Code CLI 2.1.296（隔离的 `CLAUDE_CONFIG_DIR`，测完 logout 并删除）：`claude mcp add --transport http` → `claude mcp login --no-browser` → 客户端元数据地址（CIMD）识别为「Claude Code · 已验证 · 由 claude.ai 提供」→ Playwright 在同意页选工作空间、点「允许」→ 回跳带 iss → CLI「Authenticated」，`claude mcp list` 显示 Connected。
- `claude -p`（本机已登录的 Claude Code，`--strict-mcp-config` + 临时 MCP 配置与 Elicitation 钩子，不改全局配置）：工具列表里没有 `kumi_confirm_view` / `kumi_confirm_decide`（只给界面的工具对模型不可见）；查数（guide → describe_ontology → compute_metric）正常；中风险写操作走 form elicitation，钩子选「允许」后执行，审计 channel = elicitation_form；高风险写操作走 URL elicitation，钩子「接受」后仍是 awaiting_confirmation，模型被要求绕过确认时没有任何路径能执行；随后在「在 Kumi 里确认」页勾核对、点允许后执行，审计 channel = kumi_page；ask_kumi 一次调用返回结论。
