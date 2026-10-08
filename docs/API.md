# API 概览

前缀 `/api`，JSON 请求与响应。认证有两种：

- **登录 cookie**（管理界面）：工作空间请求带 `x-workspace-id`。该头只是工作空间选择，服务端必须同时验证登录用户的成员关系。
- **API Key**（外部系统）：`Authorization: Bearer kumi_...`。Key 自带工作空间、角色与 Agent 作用域，不需要 `x-workspace-id`。限定了 Agent 的 Key 只能访问这些 Agent 的会话、运行、审批，只能修改这些 Agent 本身，不能建或改其他资源；任何 Key 都不能建工作空间。Bearer 请求跳过 Origin 校验（CSRF 只对浏览器 Cookie 有意义），但受每分钟 60 次的限流。

| 方法                 | 路径                         | 用途                                     |
| -------------------- | ---------------------------- | ---------------------------------------- |
| GET                  | /auth/status                 | 是否需要初始化及当前用户                 |
| POST                 | /auth/setup                  | 首次创建账户：name、email、password      |
| POST                 | /auth/login                  | email、password                          |
| POST                 | /auth/logout                 | 退出                                     |
| POST                 | /auth/signup                 | 仅 ALLOW_SIGNUP=true 时开放              |
| PATCH                | /auth/locale                 | `{ locale: "zh"|"en"|"ja" }` 保存当前用户的界面语言 |
| GET                  | /bootstrap                   | 当前用户、工作空间、资源与最近会话、运行；首页 Agent 选择器用的 `recommendedAgentId`、`popularAgentIds`（团队常用：最近 30 天发起会话的人数最多的已发布 Agent，≤5）、`recentAgentIds`（本人最近 30 天发起会话的 Agent，新的在前，≤5）。只数正常会话，不含构建助手 |
| POST                 | /workspaces                  | 创建工作空间：name                       |
| GET / POST           | /members                     | 所有者读取成员 / 邀请成员：email、role，返回一次性 inviteUrl（7 天有效） |
| GET                  | /members/invites             | 所有者查看待接受的邀请                   |
| DELETE               | /members/invites/:id         | 所有者撤销邀请                           |
| PATCH                | /members/:userId             | 所有者改成员角色：`{ role: "owner" \| "editor" \| "viewer" }`。不能改自己；工作空间至少保留一位所有者；降级后对方的 API Key 按新角色生效；记审计、通知对方 |
| POST                 | /members/:userId/transfer-owner | 所有者把所有者身份转让给另一位成员：`{ confirmName }` 要与工作空间名称一致；对方成为所有者，自己改为编辑者 |
| DELETE               | /members/:userId?transferTo= | 所有者移除成员：名下有资产时必须指定接收人（同一事务转移资产、撤销授权、吊销其 API Key）；他的会话不转移，归档并改为私有（谁都看不到，返回 archivedConversations）；他的个人 Agent 记忆删除 |
| GET                  | /invites/:token              | 邀请信息（无需登录）                     |
| POST                 | /invites/:token/accept       | 接受邀请：已登录（邮箱须一致）直接加入；新邮箱带 name、password 建号 |
| PATCH                | /settings                    | 所有者配置脚本隔离服务                   |
| GET / POST           | /resources                   | 读取 / 创建资源                          |
| GET / PUT / DELETE   | /resources/:id               | 读取 / 更新 / 删除资源                   |
| GET                  | /assets?parentId=&kind=&q=&scope=&flat=&sort=&cursor=&limit= | 资产库的一页：`{ items, ancestors, nextCursor }`。目录在前；`sort=updated`（默认，更新时间倒序）/ `name`（名称 A→Z，不分大小写，按数据库排序规则）/ `size`（大的在前），翻页游标带着排序方式，换排序要从第一页重新取，其他值 400；`nextCursor` 为 null 表示没有更多（每页默认 50、最多 200）。默认列根目录一层，`parentId` 进目录；`q`、`scope=mine|shared|trash`、`flat=1` 时不分目录；`kind` 逗号分隔，可与目录叠加。权限过滤在数据库里完成。每项带 `permission`（view / edit / manage）、`ownerName`、`visibility`、`summary` |
| POST                 | /assets/folders              | `{ name, parentId? }` 新建目录 |
| GET                  | /assets/folder-options?q=    | 移动对话框的目录候选：当前用户能编辑的全部目录 `{ items: [{ id, name, parentId, path }], total, truncated }`。`path` 是从根到上级目录的名称，看不到的上级写成 `"…"`；最多 2000 个（超过时 `truncated: true`，带 `q` 按名称与路径先筛） |
| POST                 | /assets/messages             | `{ sessionId, entryId, name?, parentId? }` 把会话里的一条回复存成资产（默认名字取第一行文字） |
| GET / PATCH / DELETE | /assets/:id                  | 详情 `{ asset, data, ancestors, sharing? }`；改名 / 描述 / 移动（`parentId`，防成环）；删除：页面、文件、消息、会话、目录进回收站，`?purge=1` 或其他类型彻底删除 |
| POST                 | /assets/:id/restore          | 从回收站恢复（上级目录已不在时放回根目录） |
| GET / PUT            | /assets/:id/sharing          | 分享设置（需要管理权限）：`{ visibility: "private"|"view"|"edit", grants: [{ userId, permission }] }`，PUT 整体替换授权 |
| GET                  | /assets/:id/rows?offset=&limit= | 应用数据表的行（按键排序，最多 500 行一页） |
| GET                  | /workspace/people            | 本空间成员（分享选人用，所有成员可读） |
| POST                 | /assets/:id/transfer         | `{ toUserId, keepAccess?, includeContents? }` 转移所有权：所有者或工作空间所有者；接收人须是非查看者成员；`keepAccess`（默认 true）原所有者保留可编辑；目录可连同其中原所有者的内容；接收人已有同名应用时 409 |
| GET / POST           | /assets/:id/links            | 分享链接（需要管理权限）：`{ audience: "workspace"|"public", expiresInDays? }`。空间内链接：本空间成员打开即获可查看；公开链接：只用于页面、文件、消息，需空间所有者开启 |
| DELETE               | /assets/:id/links/:linkId    | 撤销链接 |
| POST                 | /links/:token/open           | 登录用户打开空间内链接，返回 `{ workspaceId, assetId, kind }` |
| GET                  | /public/links/:token[/file]  | 公开链接（无需登录、按 IP 限流）：内容 / 文件下载（一律 attachment） |
| PATCH                | /settings/sharing            | `{ publicLinks }` 是否允许公开链接（工作空间所有者）；关闭后已有公开链接立即失效 |
| GET                  | /notifications?cursor=&limit= | 站内通知（分享给你、转给你、交接给你），新的在前 |
| GET                  | /notifications/unread-count  | 未读数（bootstrap 里也有 `unreadNotifications`） |
| POST                 | /notifications/read          | `{ ids? }` 标为已读，不带 ids 为全部 |
| GET                  | /members/:userId/handover    | 移出前的交接情况：名下资产（按类型）、API Key、正在运行的会话 |
| POST                 | /skills                      | filename + base64 上传 Skill             |
| GET                  | /skills/example              | 下载示例 SKILL.md                        |
| GET                  | /skills/:id/content?path=…   | 读取技能文件文本                         |
| GET                  | /skills/:id/file?path=…      | 下载技能文件                             |
| GET                  | /skills/:id/download         | 下载完整技能 ZIP                         |
| POST                 | /mcp/:id/discover            | 初始化 MCP、发现工具                     |
| GET                  | /providers/catalog           | pi-ai 内置 provider 目录（所有者）：39 家 provider 的模型、上下文窗口、价格与能力，用于 `protocol: "builtin"` 的连接 |
| POST                 | /providers/:id/test          | 对配置的模型发起小型真实请求             |
| POST                 | /sessions                    | 用 agentId 创建会话                      |
| GET / PATCH / DELETE | /sessions/:id                | 读取、重命名或归档、删除                 |
| GET                  | /sessions/:id/export         | JSON 导出                                |
| POST                 | /sessions/:id/runs           | input 字符串开始运行，返回 runId         |
| GET                  | /runs/:id/spans              | 这次运行的遥测 span：`kumi.run` 根 span（子 Agent 为 `kumi.subagent`）与挂在其下的 harness 钩子 span；属性已脱敏 |
| GET                  | /sessions/:id/tree           | 会话树：节点（lane 归属、预览、标签）、主分支 tip、每条用户消息的兄弟信息 |
| POST                 | /sessions/:id/navigate       | `{ targetId }` 把主分支 tip 切到某个条目（null 回到起点）；运行中 409 |
| POST                 | /sessions/:id/resend         | `{ entryId, input? }` 从主分支上的用户消息重发（input 缺省 = 原文，即重新生成），形成兄弟分支，返回 runId |
| PATCH                | /sessions/:id/entries/:entryId | `{ label }` 给条目打标签，null 清除 |
| GET                  | /runs/:id                    | 运行状态、快照、工具操作记录             |
| GET                  | /runs/:id/events?after=…     | SSE 事件流，可按事件序号重连             |
| POST                 | /runs/:id/cancel             | 停止运行                                 |
| POST                 | /actions/:id/decision        | approved 布尔值确认或拒绝，可带 reason   |
| POST                 | /agents/:id/runs             | 一步式发起运行，`?stream=1` 直接回 SSE   |
| POST                 | /agents/:id/auto-approve     | 把工具加入或移出免审批白名单             |
| GET / POST           | /api-keys                    | 列出、创建 API Key（明文只回一次）：`{ name, role?, agentIds?, expiresInDays? }`；`expiresInDays` 不传默认 90 天，传 `null` 长期有效 |
| DELETE               | /api-keys/:id                | 吊销 API Key                             |
| GET                  | /resources/:id/versions      | 列出资源修改历史                         |
| POST                 | /resources/:id/rollback      | 回滚到指定 version                       |
| POST                 | /mcp/:id/authorize           | 发起 MCP OAuth，返回授权跳转地址         |
| GET                  | /mcp/oauth/callback          | OAuth 回调，用 state + code 换取 token   |
| GET                  | /audit?limit=&before=        | 操作审计日志，仅所有者                   |
| GET                  | /providers/openrouter/models | OpenRouter 模型目录，仅所有者            |
| POST                 | /evals/sets                  | `{ name, description?, cases? }` 新建评估集（用例最多 500 条） |
| GET / PUT            | /evals/sets/:id              | 读取评估集；PUT `{ cases }` 整体替换用例（导入脚本用；界面不再用它） |
| POST                 | /evals/sets/:id/cases        | `{ cases }` 追加用例，或 `{ fromRunId, expectedOutput? }` 把一次运行加入评估集；返回整个评估集 |
| PATCH                | /evals/sets/:id/cases/:caseId | 改一条用例：`{ input?, expectedOutput?, expectedTools?, context?, tags? }`，不带的字段不变，空值清除；返回 `{ case }`。用例不存在 404 |
| DELETE               | /evals/sets/:id/cases/:caseId | 删一条用例，返回 `{ count }`（剩余条数）。用例不存在 404 |

评估集用例的增、删、改都在事务里锁住工作空间后读改写：两个人同时改不同的用例、同时增删，都不会互相覆盖；同一条用例后写的为准。需要编辑权限，只读的人 403。

### 搜索与匹配

界面里的客户端搜索（首页 Agent 选择器、各处单选下拉与多选列表、Agent 列表、成员页、移动对话框、评估集用例）共用 `shared/match.ts`，规则一致：

- 归一化：NFKC（全角半角、兼容字符）、小写、平假名转片假名（「えいぎょう」找得到「エイギョウ」）、去掉空白与常见标点。
- 拼音：只匹配**名称**的全拼与首字母（「客服助手」→ `kefuzhushou` / `kfzs`），描述与其他字段不走拼音。拼音库（`pinyin-pro`）按需加载：第一次输入英文字母时才下载（单独的分包，约 140KB gzip），加载完成前退回普通匹配。
- 打分：名称 > 拼音 > 描述 > 其他关键词（邮箱、路径、标签）；同一字段里 完全相同 > 前缀 > 词首 > 包含。多个关键词用空格分开，全部命中才算（AND）。搜索时按得分排序，同分保持原来的顺序。
- 服务端的资产库搜索（`GET /assets?q=`）仍是名称与描述的 `LIKE`，不认拼音；`GET /assets/folder-options?q=` 用同一套匹配函数。

`/resources` 是资产的兼容视图（Agent、技能、工具、MCP、模型连接、记忆、页面 / 文件 / 应用统称 `artifact`），返回值多了 `assetKind`、`ownerId`、`visibility`、`parentId`、`permission`。`/bootstrap` 里的页面不带正文（`data.content` 为空），正文用 `GET /resources/:id` 取。看不到的资产一律 404，有查看权限但没有编辑 / 管理权限时 403。

创建资源格式为 `{ "kind": "agent|tool|mcp|memory|provider", "name": "名称", "data": {…}, "secret": "可选密钥" }`。精确字段和范围以 `server/store.ts` 中的 Zod schema、`shared/types.ts` 为准。Skills 必须通过上传接口创建。

省略 secret 表示保持原密钥；显式传空字符串表示清除。读取只返回 hasSecret，不返回原文或密文。模型、工具和 MCP 的创建及修改仅允许所有者。

主要 SSE 事件包括 run_started、turn_started、assistant_started、text_delta、message_saved、tool_started、tool_finished、approval_required、approval_decided、skill_loaded、memory_saved、memory_forgotten、subagent_finished、steered、queue_updated、context_compacted、context_trimmed、run_finished。事件 id 单调递增且保存在数据库中。

`approval_required` 带 `actionId`、`name`（展示名）、`tool`（内部工具名，用于加白名单）、`agentId` 和 `args`。

`context_compacted` 表示早前对话被压成摘要保留，带 `droppedMessages` 与 `summaryChars`；只有在摘要生成不可用（演示模式或模型报错）时才会退回 `context_trimmed`，即真正丢弃。

`GET /sessions/:id` 的每条主分支用户消息带 `siblings: { index, total, targets }`（同一位置的兄弟分支数、当前序号、切换到各分支要 `navigate` 到的叶子条目 id），带标签的消息有 `label`；`subRuns` 列出子 Agent 的运行（`runId`、`lane`、`parentRunId`、`parentToolCallId`、`agentId`、`agentName`、`status`、`messages`）。

图片输入：`POST /sessions/:id/runs` 与外部 `POST /agents/:id/runs` 都可以带 `images: [{ data: base64, mimeType }]`（只能配合 `input`），最多 4 张、单张 ≤ 5 MB、合计 ≤ 12 MB，类型限 png / jpeg / webp / gif；模型连接需勾选「支持图片输入」，否则 400。会话详情里的 image 内容块只回 `{ type, mimeType, size, index }`，原图用 `GET /sessions/:id/entries/:entryId/images/:index` 取。

`POST /sessions/:id/runs` 的请求体有三种形态：`{ "input": "…" }` 普通对话；`{ "skill": "技能名", "input": "补充要求（可选）" }` 显式调用 Agent 已绑定的技能（harness 会把技能正文注入为这一轮的用户消息）；`{ "template": "模板名", "args": ["…"] }` 调用 Agent 配置的提示词模板（`$1`、`$ARGUMENTS` 等占位符按参数替换）。未绑定的技能或不存在的模板返回 404，不会留下运行记录。

`/runs/:id/steer` 的 `mode` 有三种：`steer` 在当前这步之后进入本轮，`followUp` 排到整次任务收尾之后（同一次运行里继续），`nextRun` 等本次运行彻底结束后作为新一轮开始；返回 `{ ok, mode, entryId }`。运行已结束时返回 409。排队项可用 `DELETE /runs/:id/queue/:entryId` 取消，返回 `{ ok, kind }`，`kind` 为 `cancelled`、`already_consumed` 或 `not_found`。队列每次变化都会发 `queue_updated` 事件，`items` 为 `{ entryId, kind, text }` 列表。

错误返回 `{ "error": "说明" }`，说明按请求语言给出：请求头 `x-locale: zh|en|ja` 优先，其次 `Accept-Language`，都没有时是简体中文。跨空间资源返回 404，没有工作空间成员身份返回 403，未登录返回 401，并发运行和仍被引用的资源删除返回 409。工具返回的业务错误也会作为模型可见的工具结果保存。

### 外部调用

```bash
curl -N -X POST "http://127.0.0.1:3008/api/agents/<agentId>/runs?stream=1" \
  -H "Authorization: Bearer kumi_xxx" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: your-unique-key" \
  -d '{"input":"帮我分析这周的投放数据"}'
```

带 `Idempotency-Key` 时同一个 key 返回同一个 runId（`reused: true`），不会重复发起。去掉 `?stream=1` 返回 `{runId, sessionId}`，之后订阅 `/runs/:id/events`。

需要审批的工具会让运行停在 `awaiting_approval`。外部调用场景下，把工具加入 Agent 的 `autoApprove` 白名单，或由你的系统调 `/actions/:id/decision`。

仍未提供 CORS 与 Webhook 回调。集成现有系统时可以复用 runtime；不要把来自客户端的 tenantId 直接当作授权。
