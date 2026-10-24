# 数据库

持久层基于 TypeORM，实体一律用 `EntitySchema` 纯对象声明（仓库禁止装饰器：`tsconfig.json`
未开 `experimentalDecorators` / `emitDecoratorMetadata`，esbuild 也不支持后者）。支持两种方言：
sqlite（默认）、PostgreSQL。MySQL 支持已于 2026-10-12 移除。相关代码在 `server/db/`：`config.ts`（方言判定）、
`data-source.ts`（初始化、事务、锁）、`entities.ts`（实体定义）、`migrations/`（迁移）。

## 1. 配置形态

方言的唯一判定来源是环境变量 `DATABASE_URL` 的协议（scheme），不引入 `DB_DIALECT` 或分离的
host/port/user 变量：

| 配置 | 方言 | 说明 |
| --- | --- | --- |
| 不设置 `DATABASE_URL` | sqlite | 默认行为，库文件在 `${DATA_DIR}/kumi.sqlite` |
| `DATABASE_URL=file:./data/kumi.sqlite` | sqlite | 显式指定路径 |
| `DATABASE_URL=postgres://user:password@host:5432/db`（或 `postgresql://`） | PostgreSQL | |

二选一，互斥。协议认不出会直接抛错退出（`server/db/config.ts` 的 `resolveDbConfig`），
**不会**静默回退到 sqlite——生产环境如果协议写错，启动失败远比悄悄用错数据库更安全。配成 `mysql://`（或 `mariadb://`）
时启动报错「只支持 sqlite 与 postgres」。

为什么用单变量而不是分离的 host/port/user 参数：分离变量配得出自相矛盾的状态；单个 URL 的协议
本身就是唯一真相来源，不存在这种组合。

本地开发默认零依赖：不配置 `DATABASE_URL` 时用 sqlite（`better-sqlite3`），不需要额外启动
任何数据库服务。

连接池（pg）：`DB_POOL_MAX`（默认 10）、`DB_CONNECT_TIMEOUT_MS`（默认 10 秒）、
`DB_STATEMENT_TIMEOUT_MS`（pg 的语句超时，默认 60 秒；pg 另有 2 分钟的事务空闲超时）。
postgres 的 TLS 只能写在 URL 的查询参数里（如 `?sslmode=require`，由 `pg` 解析连接串）。

### `DATA_DIR` 在所有方言下都必须是持久存储

`DATABASE_URL` 只把**表数据**换到外部数据库，`DATA_DIR`（默认 `./data`）里还有这些不在数据库里，
丢了就无法恢复：

| 路径 | 内容 | 代码位置 |
| --- | --- | --- |
| `${DATA_DIR}/.encryption-key` | 32 字节主密钥，首次启动自动生成；设了 `KUMI_ENCRYPTION_KEY` 时用环境变量、不读这个文件。配置类资产明细表的 `secret` 列（模型连接、工具、MCP、系统集成的凭据与 OAuth 令牌）、`integration_credentials`（每个人的集成凭据）都用它做 AES-256-GCM 加密——数据库备份里只有密文，没有这把密钥就解不开。库里记着密钥指纹（`system_meta`），启动时核对 | `server/store.ts`、`server/key-check.ts` |
| `${DATA_DIR}/sessions/<workspaceId>/<sessionId>.jsonl` | 迁移前旧格式的会话正文，只供启动时迁移老会话读取（`server/engine/durable/legacy-read.ts`），新会话不再写；上线前删除（[LAUNCH-CHECKLIST.md](LAUNCH-CHECKLIST.md) 第 23 节）。会话正文现在都在数据库的 `session_meta` / `session_commits` 里 | `server/engine/durable/migrate-sessions.ts` |
| `${DATA_DIR}/skills/<workspaceId>/<skillId>/…` | 上传的技能包文件。数据库里只有技能的元数据 | `server/skills.ts` |
| `${DATA_DIR}/artifacts/<workspaceId>/<sha256>` | 文件资产正文（按内容寻址，历史版本不覆盖）；`artifacts/__store__/` 是应用商店的快照 | `server/engine/assets.ts` |
| `${DATA_DIR}/uploads/<workspaceId>/<sessionId>/` | 会话附件与 `index.json` 元数据 | `server/engine/uploads.ts` |
| `${DATA_DIR}/uploads/<workspaceId>/.pending/<userId>/` | 首页附件（还没有会话时上传、只属于上传人），建会话时搬进会话目录；24 小时没认领由保留期任务删除 | `server/engine/uploads.ts`、`server/engine/retention.ts` |

此外还有缺省实例 id 文件 `${DATA_DIR}/.instance-id`（没设 `INSTANCE_ID` 时用，见 §3「多实例的前提」）。因此：

- 用 pg 时，`DATA_DIR` 同样必须挂在持久卷上（容器部署尤其注意：不能留在容器的可写层）。
- 备份要**同时**覆盖数据库和整个 `DATA_DIR`（含 `.encryption-key`），并在同一个停机窗口里
  做，保证两边一致；恢复时两边一起恢复。

## 2. 迁移

启动时（`initDb()`，`server/db/data-source.ts`）自动执行 `source.runMigrations()`。
多实例部署设 `MIGRATE_ON_START=false`，由发布流程单独执行 `npm run migrate`（生产镜像：
`node dist/migrate.js`，持有跨实例锁、可重复执行）；这时实例发现有待执行的迁移会拒绝启动，见
[DEPLOY.md](DEPLOY.md) 第 5 节。两种方言共用同一份迁移类列表（显式 `import` 而非 glob，因为生产构建用
esbuild 打包，glob 字符串在打包后找不到迁移文件所在目录）。`synchronize` 在所有环境下都是
`false`，不依赖它做表结构同步或重建。

当前迁移：

- `1758000000000-Baseline`：建立全部基线表结构，两种方言通用。
- `1758000001000-MessageAuditSeq`：只在 sqlite 上执行，给存量库的 `messages` / `audit` 补
  自增 `seq` 主键（继承原 `rowid`），并补齐历史版本缺失的若干列（`actions.decidedBy` /
  `reason`、`sessions.storagePath` / `activeBranch` / `lastPreview` / `needsResume` /
  `migratedAt`）。新建的库（含 pg）基线里已是新结构，这个迁移直接跳过。
- `1758000002000-InterruptedEffects`：中断的外部效应记录（限制 A-2）。
- `1758000003000-RunLanes`：`runs.lane / parentRunId / parentToolCallId`（子运行标识；现在子 Agent 的 `lane` 记 `conv:<子 conversation 号>`）。
- `1758000004000-RunCost`：`runs.cost`（按 pi-ai 目录价格累计的费用）。
- `1758000005000-Spans`：`spans` 表（运行 telemetry）。
- `1758000006000-RunCommands`：`run_commands` 表（跨实例命令）。
- `1758000007000-SessionStore`：`session_meta` / `session_commits`（会话正文的提交日志；现在每个会话是一个 pi-durable Storage，`session_meta.storageVersion = 2`）。
- `1758000008000-RunInstance`：`runs.instanceId / heartbeatAt`（实例标识与心跳）。
- `1758000009000-Apps`：`app_installs`（谁在哪个工作空间装了哪个应用：固定、已授权的权限、Agent 插槽）、`app_data`（后来并入资产模型）、`sessions.appRef / appUserId`（应用发起的会话）。
- `1758000010000-StoreListings`：`store_listings`（平台级的应用商店上架快照）。
- `1758000011000-AppTokens`：`app_tokens`（应用工具回调 Kumi 的短期令牌，只存 sha256）。
- `1758000012000-AppToolGuards`：`app_installs.toolsDigest`（工具与出网主机变了就暂停、等重新确认）、`app_tokens.readOnly`。
- `1758000013000-AppsHardening`：`store_listings.sourceAppId` 唯一，补齐早期版本漏掉的列。
- `1758000014000-HotIndexes`：运行回收、启动收尾、会话详情、过期清理等热路径索引（pg 上 `CONCURRENTLY`）。
- `1758000015000-SessionSandboxes`：`session_sandboxes` 表（会话的内置 E2B 沙箱 id）。已由 `1758000052000-SandboxPlatformOnly` 删除。
- `1758000015100-PublishLocks`：`publish_locks` 表（应用发布的跨实例互斥锁，带过期时间）。
- `1758000016000-Invites`：`invites`（一次性邀请链接，只存令牌摘要，绑定邮箱与角色，7 天过期）。
- `1758000017000-SystemMeta`：`system_meta`（系统级键值，目前存主密钥指纹）。
- `1758000018000-IdempotencyScope`：重建 `idempotency`，主键改为 `(workspaceId, key)`。
- `1758000019000-AssetModel`：资产模型——`assets` 主表、各类型明细表（`asset_agents` / `asset_skills` / `asset_tools` / `asset_mcps` / `asset_providers` / `asset_memories` / `asset_pages` / `asset_files` / `asset_apps` / `asset_messages` / `asset_tables`）、`asset_grants`、`asset_versions`、`table_rows`；把旧的 `resources` / `resource_versions` / `app_data` 搬进来后删掉旧表（上线前的一次性破坏性迁移）。
- `1758000020000-UserLocale`：`users.locale`（界面语言）。
- `1758000021000-AssetPaths`：`asset_paths`（目录闭包表）与资产库翻页索引。
- `1758000022000-LinksAndNotifications`：`asset_links`（分享链接）、`notifications`（站内通知）。
- `1758000023000-AgentMemoryPerUser`：已有的 Agent 级记忆归创建者、设为私有（按用户隔离）。
- `1758000024000-AppCreation`：`asset_templates`（团队模板）、`app_builds`（应用制作中的记录）。
- `1758000025000-AgentEval`：`asset_evalsets`（评估集）、`eval_runs`（评估任务）、`eval_results`（逐条结果，兼作队列）、`eval_policies`（Agent 的自动评估设置）。
- 额外密钥请求头与 AWS SigV4（2026-10-08）没有改表：定义的 `secretHeaders`、`auth.aws` 在资产 config 里，值在原来的加密凭据信封里（`headers`、`aws` 两个字段），不需要迁移。
- `1758000026000-Integrations`：`asset_integrations`（系统集成定义与工作空间凭据）、`integration_credentials`（每个人的凭据，一人一份）、`oauth_states.data`（PKCE verifier 与发起类型）。
- `1758000028500-SessionKind`：`sessions.kind`（`conversation` / `debug` / `eval` / `app` / `api`，默认 `conversation`）与发起人
  `sessions.createdBy`。存量会话按旧规则回填（带 `appRef` → `app`；名称以三种语言的「调试 · 」开头 → `debug`；以「[评估]」开头 → `eval`），
  发起人取会话资产的所有者（应用会话是使用者）；只动 `createdBy` 为空的旧行，重复执行不会把新会话按名字改类型。
  索引 `idx_sessions_kind (workspaceId, kind, archived, updatedAt)`（会话列表、侧栏对话列表）与
  `idx_sessions_creator (workspaceId, createdBy, kind, updatedAt)`（按发起人查），pg 上 `CONCURRENTLY`。之后类型只在建会话时写入，不再看名称。
- `1758000028600-EvalRunsList`：索引 `idx_eval_runs_ws_created (workspaceId, createdAt)`（pg 上 `CONCURRENTLY`），评估任务列表不限定 Agent 时按时间倒序翻页。
- `1758000028700-SessionApprovalMode`：`sessions.approvalMode`（`ask` / `sandbox` / `solo`，可空；空 = 跟随 Agent 的 Solo 与沙箱确认设置），会话的确认方式。只加列，存量会话为空、行为不变；列已存在时跳过。
- `1758000031000-EvalUiStats`：交互界面的评估。`eval_results.uiStats`（可空小文本）：这次运行实际出的界面 `{ signals, cards, verified, degraded }`（卡片类型、提问、预览，带数字的卡片核对通过 / 降级的张数）。结果里展示「实际界面」，质量页按天算「卡片数字有出处的比例」时只读这一列、不读 `data`。旧行为空，不参与统计。只加列，加之前查存在，可重复执行。用例的 `expectedUi` 在 `asset_evalsets` 的用例 JSON 里，不改结构。
- `1758000029000-InteractiveUi`：交互卡片 P0。`actions.kind`（`approval` 工具确认 / `question` 提问，默认 `approval`，旧行由默认值回填）、`actions.preview`（写操作的预览快照，含参数 schema，脱敏后存）、`actions.editedArgs`（修改后执行的参数；原参数仍在 `args`）、`actions.answer`（提问的回答）、`asset_messages.card`（存成资产的卡片：卡片与核对结果的 JSON），都是可空的大文本。新状态值 `awaiting_input` / `answered` / `skipped` 不改结构。只加列，加之前查存在，可重复执行。
- `1758000029100-RunAgent`：会话里 @ 点名 Agent。`runs.agentId`（这次运行实际回答的 Agent；被点名时不是 `sessions.agentId`；`TEXT`，`NOT NULL DEFAULT ''`）与索引 `idx_runs_agent (workspaceId, agentId, createdAt)`。回填：顶层运行取 `sessions.agentId`，子运行（`call_agent`）逐行从 `snapshot` 的 `id` 取（分批），取不到的留 `''`。所有插入点（顶层运行、子运行）都写；按 Agent 的统计（近 7 天运行、评估的「运行记录」）按这一列算。不新增表：会话的主 Agent 仍是 `sessions.agentId`，「被点名」= `runs.agentId ≠ sessions.agentId`。加列、建索引前查存在，可重复执行。
- `1758000030000-Reviews`：评审单（交互卡片 P1.4）。`asset_reviews`（id = 资产 id；`sessionId`、`stepId`、`agentId`、`snapshot` 卡片快照（大文本）、`items`、`instructions`、`status` 默认 `open`、`dueAt`、`continueOnClose`、`closedAt`、`closedBy`、`summary`（大文本）、`deliveredAt`（结论写回会话的时间，写不进去时留空待补写）、`createdBy`、`createdAt`、`updatedAt`；索引 `(sessionId)`、`(status, dueAt)`）、`review_reviewers`（主键 `(reviewId, userId)`，`required`、`respondedAt`、`reviewerKind` 默认 `member`，`link` 预留给以后的外部评审人；索引 `(userId, reviewId)`）、`review_responses`（主键 `(reviewId, userId, itemId)`，`itemId` 空串是整体意见；`verdict`、`score`、`comment`、`updatedAt`）。`assets.kind` 新值 `review` 不改结构。建表前查存在，索引重复忽略，可重复执行。
- `1758000032000-UiHost`：MCP Apps 宿主（交互卡片 §5.6、§5.7）。`session_ui_context`（主键 `sessionId + viewId`：界面经 `ui/update-model-context` 告诉 Agent 的最新状态，`viewKind` app / mcp、`source`（appRef 或 MCP 资源 id）、`label`、`content` ≤ 4 KB、`updatedAt`；一个会话最多 4 行）、`mcp_ui_resources`（主键 `workspaceId + sha`：外部 MCP 界面的 HTML与资源元数据 `meta`（csp / domain / prefersBorder），索引 `workspaceId + mcpId + uri`）。建表前查存在，可重复执行。
- `1758000033000-RunStatus`：运行状态。新表 `session_reads`（每人每个会话的已读点：`userId`、`sessionId`、`workspaceId`、`readAt` 毫秒；主键 `(userId, sessionId)`，索引 `idx_session_reads_ws (workspaceId, userId)`）；`sessions.lastFinishedAt`（最近一次顶层运行结束的时间，可空；运行收尾释放会话时与 `run_finished` 同一事务写入，服务中断回收时也写）；`runs.reasoningMs`（模型推理累计毫秒，`INTEGER NOT NULL DEFAULT 0`，顶层与子运行收尾时写）。未读 = 有已读记录且 `lastFinishedAt > readAt`；不回填（没有已读记录不算未读）。已读点由 `POST /sessions/:id/read` 与开始运行（发起人）推进，只往后推；两种数据库都用「先查后插、撞主键改条件更新」。彻底删除会话（回收站清理、删除 Agent 连带、外部调用建会话失败回滚）时一起删。建表、加列前查存在，可重复执行；`down` 删两列与表。

- `1758000034500-RunWait`：`runs.waitedMs`（`INTEGER NOT NULL DEFAULT 0`）——这次运行里等人确认 / 回答的累计毫秒，重叠的等待只算一次；`server/engine/human-wait.ts` 每次等待结束时写（子运行的等待同时记在顶层运行上）。前端「用时」= `finishedAt − createdAt − waitedMs`。不回填（旧运行按 0）。可重复执行；`down` 删列。
- `1758000034600-RunLimitDefaults`：运行限制的新默认值（2026-10-09 用户裁定：200 轮、6 小时）。只改 `asset_agents.config`：`maxTurns` 恰好是旧默认值 12 的改成 200、`timeoutSeconds` 恰好是旧默认值 180 的改成 21600，两个字段各自判断；其他值是用户设的，不动（代价：特意填了 12 / 180 的也会被改）；坏 JSON 跳过；历史版本快照不改。可重复执行；`down` 不回退。
- `1758000034700-RunGuard`：`runs.guard`（`TEXT NULL`）——运行保护的摘要 JSON（`repeats` / `reused` / `reminded` / `wrapUp` / `summarized`，`shared/types.ts` 的 `RunGuard`；`server/engine/loop-guard.ts` 收尾时写，顶层与子运行都写，什么都没发生时为空）。界面重新打开会话时据此补「已提醒收尾」等提示与「已达到上限 · 已给出总结」。不回填。可重复执行；`down` 删列。
- Agent 头像（2026-10-09，[新建 Agent 设计](superpowers/specs/2026-10-09-agent-create-design.md) §5）**没有迁移**：`AgentConfig.avatar` 就在 `asset_agents.config` 里（两种库都是大文本列），图片是浏览器裁好的 256px 与 64px 两份 data URL；版本快照 `asset_versions.snapshot` 同样是大文本，回滚恢复头像。bootstrap / `GET /resources` 的摘要去掉 256px 的 `data`、只带 64px 的 `thumb`。起草（`POST /agents/draft`）不落库，只写审计。

- `1758000036000-AppTables`：应用的结构化数据表（[设计](superpowers/specs/2026-10-09-app-tables-design.md) §3）。`asset_tables` 加 `name`（manifest 里的表名，`''` 是应用的键值存储）、`schema`（当前生效的表结构 JSON，大文本、可空）、`schemaHash`；唯一索引从 `(workspaceId, appRef, userId)` 改为 `uq_asset_tables_name (workspaceId, appRef, name, userId)`。`table_rows` 加 `createdAt`（旧行取 `updatedAt`）、`createdBy`、`updatedBy`，与索引槽位 `t1..t4`（文本）、`n1..n4`（`DOUBLE` / `DOUBLE PRECISION` / `REAL`）、`u1`、`u2`（唯一），索引 `idx_table_rows_t1..n4 (tableId, 槽位)`、`idx_table_rows_created (tableId, createdAt)`、唯一 `uq_table_rows_u1/u2 (tableId, 槽位)`。文本槽位与 `key` 改成二进制排序：pg `COLLATE "C"`（sqlite 本来就是 BINARY），两种数据库的比较与排序因此一致（区分大小写、按码点）。加列、建索引前查存在，可重复执行。

- `1758000039000-Ontology`：本体（[设计](superpowers/specs/2026-10-10-ontology-design.md) §1.7.1，[P0 计划](superpowers/plans/2026-10-10-ontology-p0.md) §A.8），新建 13 张表，见 §5「本体的表」。P0 读写前 7 张，`onto_identities` / `onto_sync_states` / `onto_sync_runs` / `onto_quarantine` / `onto_consents` / `onto_suppressions` 先建好、P1 才用。建表前查存在，索引重复忽略，可重复执行；`down` 删掉 13 张表。
- `1758000040000-OntologyP1`：本体 P1（[设计](superpowers/specs/2026-10-11-ontology-p1-design.md)，[P1 计划](superpowers/plans/2026-10-11-ontology-p1.md) §A.9），新建 7 张表（`scheduled_jobs`、`onto_owners`、`onto_rules`、`onto_rule_states`、`onto_rule_runs`、`onto_gaps`、`onto_aliases`，见 §5「本体 P1 的表」），旧表加列：`actions.detached`（INT NOT NULL DEFAULT 0，脱离会话、等人处理的动作，例如自动规则准备好的动作）与 `actions.expiresAt`（毫秒，可空），索引 `idx_actions_detached (workspaceId, detached, expiresAt)`；`memberships.ruleMail`（INT NOT NULL DEFAULT 1，自动规则每日汇总邮件的个人开关）。旧行由默认值回填。建表 / 加列前查存在，索引重复忽略，可重复执行；`down` 先删索引再删列（sqlite 不能删带索引的列），再删 7 张表。
- `1758000050000-Billing`：计费（[设计](superpowers/specs/2026-10-11-billing-design.md) 第 10 节，[计划](superpowers/plans/2026-10-11-billing.md) §A.4），新建 9 张表（含价目表 `billing_catalog`），见 §5「计费的表」；`users` 加 `emailVerifiedAt`（可空，平台管理员按邮箱识别时只认已验证的）；`runs` 加 `cacheReadTokens`、`cacheWriteTokens`（`INT NOT NULL DEFAULT 0`）与 `credits`（`BIGINT NOT NULL DEFAULT 0`，这次运行扣的毫积分）。同时给每个已有工作空间补一行「内部」套餐的订阅（`plan = internal`、`status = active`、`interval = none`、`channel = none`、`seats = 0`、`periodStart` = 迁移时间；`KUMI_REGION=cn` 时币种 CNY，否则 USD）与一行余额（一个月周期、全 0）——不计费、不设限，行为与计费前一致；已有的不重复补。建表 / 加列前查存在，索引重复忽略，可重复执行；`down` 删掉 9 张表与 `runs` 的 3 列、`users.emailVerifiedAt`。时间戳 `1758000050000` 与本体 P1 的 `1758000040000` 错开。
- `1758000052000-SandboxPlatformOnly`：执行服务只留平台托管（[SANDBOX.md](SANDBOX.md)）。删表 `session_sandboxes`（只给内置 E2B 记会话沙箱 id）、删列 `workspaces.secret`（只存过自建执行服务的 Token / E2B API Key），并从 `workspaces.settings` 的 JSON 里去掉 `sandboxMode` / `sandboxUrl` / `e2bTemplate`（其余设置原样保留，读不懂的 JSON 不动）。表 / 列不存在时跳过，可重复执行；`down` 只把空表和空列建回来，删掉的值不恢复。实体数 88 → 87。
- `1758000057000-SingleAssistant`：单一主助手 Kumi（[设计](superpowers/specs/2026-10-12-single-assistant-design.md) §3.7 / §7）。只加列：`sessions.build`（`TEXT`，可空：搭建模式标记 JSON `{ kind: ontology | app | integration | mcp | skill, target?, step?, total?, active, startedAt?, outcome?, paused?, pendingProgress? }`，`shared/assistant.ts` `parseSessionBuild`；`paused` = 运行被停止 / 失败后暂停（侧栏「可继续」），`pendingProgress` = 新建场景本体、场景还没建时的构建进度；退出搭建后保留，会话列表的「搭建 · X」按它显示）与 `eval_runs.targetVersion`（`INTEGER`，可空：评估对象是 Kumi 时记 `settings.assistant.version`）；列已存在时跳过。数据（建 Kumi 行、删示例 Agent 与原来三个内置搭建助手、把它们的会话改归 Kumi）放在启动时幂等的 `ensureKumiAgents()`（`server/engine/kumi-migrate.ts`），迁移里拿不到资产层。
- `1758000058000-SessionOwners`：`session_owners`（会话所有权租约：`sessionId` 主键、`ownerInstance`、单调递增的 `epoch`、`leaseUntil`、`updatedAt`）。每次往会话写提交时在同一个事务里按 `(sessionId, ownerInstance, epoch)` 条件更新这一行，影响 0 行就拒绝（fencing）；释放只把 `leaseUntil` 清零、不删行，`epoch` 永不回退。删除会话时一起删。
- `1758000060000-Automations`：按时间的自动化（[设计](superpowers/specs/2026-10-15-automations-design.md)）。`automations`（定义：`id` = 资产 id，资产类型 `automation`；`instruction`、`schedule` JSON、`timezone`、`recipients` JSON、`saveToLibrary`、`writes`、`status` active / paused / expired、`pausedReason` JSON、`failures`、`startsAt` / `endsAt`、`nextRunAt` / `lastRunAt`）与 `automation_runs`（每次运行：`slotAt` 应到时间、`manual`、`status` queued / running / done / failed / skipped / missed、`sessionId`、`runId`、`summary`、`recipients`、`assetId`、`note`、`missed`、`cost`），唯一 `uq_automation_runs_slot (automationId, slotAt)`——同一次到点只跑一次。不动已有的表（`onto_rules` 照旧）。
- `1758000064000-BlobHolders`：文件正文的持有人（产品稳定性审查 C1：知道 sha 就能借壳读到别人的文件）。`blob_holders`（主键 `(workspaceId, sha, userId)`、`createdAt`）：谁真的把这份内容存进过本空间的文件存储（`storeAssetBytes` 写入时登记，正文被保留期回收时一并删）。登记 / 改写文件资产时新出现的 sha 必须是写入者持有的；读文件时这一版的作者里要有持有人。回填：已有文件资产的当前正文与历史版本快照里的正文，按资产创建人、最后修改人、版本记录人登记（快照在 JS 里解析，坏快照跳过）。
- `1758000064500-RuleTitleRepair`：只修数据。7504743a 之前 create_rule 自动起的规则标题在「09:00」的冒号处截断，存成了「00 检查：当出现…」；把 `onto_rules.title` 开头的这一段去掉（只认「一两位数字 + 检查 + 冒号」这一种形状，可重复执行）。

会话列表（`GET /sessions`，`server/engine/session-list.ts`）是 `sessions` 连上会话资产（`assets`），可见性与资产库同一套 SQL 规则
（自己的、授权给我的、所在目录授权给我的、对全员可见的），按 `(updatedAt, id)` 倒序做游标分页；搜索是 `LOWER(name)` / `LOWER(lastPreview)`
的 `LIKE`（转义 `% _ !`）。`lastPreview` 在每次运行开始时写入（最后一次提问的前 200 字）。

**新加表要在删除工作空间里归类**（`server/workspace-delete.ts`）：删除工作空间按实体元数据逐张删——带 `workspaceId` 列的按列删（`RETAINED` 里的保留，写明理由，目前只有 `trial_claims`）；没有 `workspaceId` 的要写进 `VIA_PARENT`（经哪张父表的哪一列找到）或 `NOT_WORKSPACE_DATA`（不属于任何工作空间）。`tests/workspace-delete.test.ts` 检查每张表都归了类，并给每张表造数据核对「删的工作空间一行不剩、另一个一行不动」。平台级审计记在 `audit` 表 `workspaceId = "_platform"` 的行里（工作空间自己的审计随工作空间删除）。

### 存量 sqlite 升级注意事项

只有当 `showMigrations()` 判断确实有待执行的迁移时，`initDb()` 才会在跑迁移之前对 sqlite
库做一次备份；没有待跑迁移的库完全跳过，既不备份也不做任何 checkpoint。全新安装（本次启动
前库文件还不存在）同样不备份——没有可丢的数据，留一份空库备份只会让人误以为那是可用的备份。
备份文件与库文件一样收紧为 `0600`（它是库的完整副本，含加密后的 secret）。

备份路径按**待跑的迁移**决定（`server/db/config.ts` 的 `migrationBackupPath`），一次迁移
一份快照，后来的迁移**永远不覆盖**前一次迁移留下的备份：

- 待跑迁移里有 `1758000001000-MessageAuditSeq`：`${database}.pre-seq.bak`（沿用原路径）；
- 否则取第一个待跑迁移：`${database}.pre-<时间戳>-<迁移名>.bak`，例如
  `kumi.sqlite.pre-1758000002000-InterruptedEffects.bak`。

同一个迁移重试（上次备份成功、迁移本身失败）时目标文件相同，按下面的方式原子替换。
备份用 `VACUUM INTO`（不是简单复制文件）做快照，过程：先 `VACUUM INTO` 到同目录下的
`<备份路径>.tmp`，成功后 `renameSync` 原地替换为最终备份文件——同一文件系统内的 rename
是原子操作，`VACUUM INTO` 半路失败或进程被杀掉，旧备份都不会丢，不会出现两头都没有效备份
的中间状态。`VACUUM INTO` 本身是内部一致的完整快照，含 WAL 里已提交但未 checkpoint 的
数据，不需要独占锁，也不会被其他连接的只读事务卡住。备份失败会直接抛错拒绝迁移，不会在
没有备份的前提下改库。

升级一个较老版本的存量 sqlite 库时，预期看到：启动日志里迁移执行、库同目录下出现
`kumi.sqlite.pre-seq.bak`、`messages` / `audit` 表多出 `seq` 列。已经跑过 seq 迁移的库
升级到带 `interrupted_effects` 的版本时，`pre-seq.bak` 保持原样，另外出现
`kumi.sqlite.pre-1758000002000-InterruptedEffects.bak`。之后重启（迁移已跑过）不会再生成
新的备份文件。备份文件不会自动清理，确认升级无误后可以自行删除旧的。

## 3. 并发与锁语义

- **sqlite**：全部数据库访问在进程内串行化（`better-sqlite3` 只有一个连接/一个
  `queryRunner`）。`tx()` 事务持有一把进程内互斥锁贯穿整个事务，事务外的单条语句也排
  同一把锁。等锁超过 `DB_LOCK_WARN_MS`（默认 5000ms，仅供测试/排障调整）会打印一次
  `console.error`，附等待方与当前持有方的调用栈，只记日志不抛错。
- **隐式事务在 sqlite 上被拒绝**：TypeORM 的 `repo().save()` / `remove()` /
  `softRemove()` 等方法会在没有显式事务时自己开一个隐式事务；sqlite 下这类调用如果不在
  `tx()` 里会直接报错（"sqlite 下禁止在 tx() 之外开启事务"），因为并发的隐式事务会打乱
  上面这把进程内锁的语义。需要写操作的地方要么显式 `tx(m => …)`，要么传
  `{ transaction: false }`。
- **`tx()` 回调里只允许数据库调用**，不能 `await` 网络请求、文件读写、定时器等任何非
  数据库的异步操作。sqlite 下事务体内多等一毫秒，全站所有数据库访问就多排队一毫秒；
  pg 下同样会长时间占住连接与行锁。需要外部调用的，放到事务之前算好、或提交之后
  再做。
- **pg** 没有这把进程内锁，并发由数据库自身的连接池与隔离级别兜底；`tx()` 支持
  `{ serializable: true }` 用 `SERIALIZABLE` 隔离级别开事务，供少数"先查后写、且没有唯一
  约束可以裁决冲突"的场景使用，冲突方以 `isSerializationFailure()` 识别错误后由调用方
  重试。

### 多实例的前提（pg）

sqlite 仍然只能一个进程（单连接）。pg 下可以多个应用实例连同一个数据库，前提与机制见
[ARCHITECTURE.md](ARCHITECTURE.md)「多实例部署」：每个实例设 `INSTANCE_ID`、共享 `DATA_DIR` 卷。
数据库层面涉及的几点：

- **启动接管按实例范围**（`server/engine/recovery.ts`）：只处理 `runs.instanceId` 是本实例的、
  为空的、或 `heartbeatAt` 超过 `INSTANCE_STALE_MS` 的运行，先拿会话所有权（`session_owners`）再接着跑；
  别的实例租约有效的会话、心跳新鲜的运行、它们占的会话锁与待批审批一律不动。滚动发布可行。
- **跨实例协调靠表**：审批决策写 `actions` 行由驱动实例轮询；插话 / 停止写 `run_commands`；
  会话正文在 `session_meta` / `session_commits`（每次提交一行，`(sessionId, seq)` 主键）。谁能写由
  `session_owners` 的租约决定，提交在同一个事务里校验 `epoch`（fencing）：被接管的旧所有者的提交一律被拒；
  主键本身也是一道闸，落后的写入撞主键失败、不会破坏日志。
- **仍按实例计的**：并发上限 `harnessRuns`、按 API Key 限流与登录失败计数（`server/auth.ts`）。
- **没有目录锁**：不再用 `DATA_DIR/.server-lock` 拦第二个进程。sqlite 不要在同一个 `DATA_DIR` 上起两个进程；
  pg 多实例靠 `INSTANCE_ID` 区分实例（不设时缺省值存在 `DATA_DIR/.instance-id`，共享卷时会撞，生产多实例必须设）。

## 4. 测试

三条命令，脚本已内置各自需要的环境变量：

```bash
npm test          # sqlite，全量
npm run test:pg   # postgres，全量（DB_SMOKE=1 + --test-concurrency=1，脚本内置）
npm run test:all  # 依次跑完上面两条
```

`test:pg` 连接的是本项目专用的测试容器 `kumi-pg`（映射到本机 5433），不是系统默认端口，
**不会**碰 5432；`TEST_PG_URL` 可改目标库。sqlite-only 的用例（比如验证 `VACUUM INTO` 备份、
进程内锁看门狗）在 pg 套件下会被跳过而不是失败。

旧的手工调用形式 `DB_SMOKE=1 DATABASE_URL=… npx tsx --test …` 已被测试夹具主动拒绝，
现在只支持上面这三条 `npm run` 命令。

写跨方言稳定的用例（pg 下测试的读和被测代码的写走不同连接，sqlite 上碰巧成立的先后顺序不再成立）：

- **等你真正要读的那个东西**，不等它的前一步。审批钩子先 INSERT `actions`、await 返回后才发
  `approval_required`，事件再排队异步落库——看到 `awaiting_approval` 的行就去读事件，多连接数据库上时有时无。
  `tests/engine-wiring.test.ts` / `engine-approval.test.ts` 的 `waitForAwaitingApproval` 等的是「行 + 它的事件」。
- **不用固定睡眠代替条件**：`setTimeout(r, 80)` 之后断言「某件事已经发生」，负载一高就失败。改成轮询条件、
  带一个只在真卡住时才触发的上限；「到点之后不应发生某事」才需要让时间流逝（计时器只会晚到不会早到）。
- **用例里启动的运行要在用例里等它落定**。`engine-wiring` 的 `afterEach` 会停掉遗留运行并让那条用例失败；
  `teardownTestDb` 关库前同样先排空在途运行，避免断言失败后运行继续写已关闭的库、连坐后面的用例。
  文件的 `after` 钩子要停运行时用 `stopInflightRuns()`（requestRunCancel，先记原因），不要用裸的 `abortRunCascade`：
  运行还没登记好、审批等待还没登记时裸中止什么也拦不住，运行随后进入审批一等 30 分钟，文件挂住。
- 要把竞态窗口确定性地打开，可以挂 TypeORM 订阅者（`afterInsert` / `beforeUpdate` 返回一个闸门 Promise，
  TypeORM 会等它），见上述两个文件里的「审批窗口」「确认得快就不发」用例。

老会话（JSONL、旧 `db://` 提交日志、`messages` 表）在每次启动时由 `server/engine/durable/migrate-sessions.ts`
迁成 durable 格式（幂等，sqlite 与 pg 都支持；测试见 `tests/durable-migrate-sessions.test.ts`）。原来的
`scripts/migrate-sessions.ts` 已删除。

## 5. 已知的方言差异

### 数据表（应用的结构化数据）怎么在两种数据库上一致

不按表动态建表、不在运行时做 DDL：每行一条 `table_rows`，`value` 是这一行的 JSON；声明为索引 / 唯一的列另外写进固定的槽位列（见上面的迁移），复合索引 `(tableId, 槽位)` 让等值、范围、排序走索引，唯一由数据库的唯一索引判定（两种数据库的唯一索引都允许多个 NULL）。组合唯一（manifest 表上的 `unique: [["email", "session"]]`）不加列、不加迁移：和单列唯一共用 `u1` / `u2` 两个槽位，槽位里存「规范化后的各列值按列名排序」的 sha256 十六进制（64 字符），任何一列为空时存 NULL（不参与）；并发的重复写入由 `uq_table_rows_u1/u2` 拒绝，错误按索引名对回是哪个约束（`unique_violation` 带 `details.columns`）。没有索引的列用各自的 JSON 函数在这张表的行里过滤（`server/engine/tables/query.ts`）：

| | sqlite | postgres |
|---|---|---|
| 文本 | `json_extract(value, '$."c"')` | `(value::jsonb ->> 'c') COLLATE "C"` |
| 数值 | `json_extract(…)` | `(value::jsonb ->> 'c')::double precision` |
| 多选含某项 | `EXISTS (SELECT 1 FROM json_each(value, '$."c"') …)` | `(value::jsonb -> 'c') @> '["x"]'::jsonb` |
| 空 | `json_type(…) IS NULL` | `(value::jsonb -> 'c') IS NULL` |

- 空值不写进 JSON（没有 JSON null），所以「空」在两种数据库上都是 SQL NULL；排序时空值一律排最后（`CASE WHEN e IS NULL THEN 1 ELSE 0 END` 作第一排序键），同值按 `key` 兜底，游标翻页稳定。
- `contains` 是 `LOWER(e) LIKE '%…%' ESCAPE '!'`：拉丁字母不区分大小写；sqlite 与 pg（`COLLATE "C"`）的 `LOWER` 只处理 ASCII——带重音的字母、西里尔字母等区分大小写。中日文没有大小写，不受影响。
- 聚合放在子查询里再排序。
- 日期、时间按规范字符串存（`YYYY-MM-DD`、UTC 的 `…T…Z`），字符串顺序就是时间顺序；按月分桶是 `SUBSTR(…, 1, 7)`（UTC）。
- 规模：每表默认 5 万行、每应用每空间默认 20 MB，没有索引的过滤在这个量级内是本表扫描。首访迁移在一个事务里改写整张表（5 万行在 pg 上约几秒，期间这张表的写入等待）。

### 本体的表（迁移 `1758000039000-Ontology`）

和应用数据表同一个原则：一份迁移建好，运行时不做 DDL。所有类型的对象共用 `onto_objects`，靠以 `workspaceId` 开头的复合索引隔开；每个索引都以 `workspaceId` 开头，查询一律带它。

| 表 | 用途 | 唯一索引 | 普通索引 |
|---|---|---|---|
| `asset_ontologies` | 本体资产明细（id = 资产 locator）：`layer`（core / scenario）、`slug`、`draft` / `published`（定义 JSON）、`v`（0 = 没发布过）、`draftHash` / `publishedHash`、`settings`、`publishedAt` | `uq_asset_ontologies_slug (workspaceId, slug)`；`uq_asset_ontologies_core (workspaceId, coreMarker)`——公共本体行 `coreMarker = 1`、场景为 NULL，每个工作空间只有一个公共本体 | — |
| `onto_versions` | 每次发布 / 自动应用 / 回滚（`kind`）的不可变快照：定义、哈希、变更清单、各指标口径版本 | `uq_onto_versions_v (workspaceId, ontologyId, v)` | — |
| `onto_objects` | 对象。`id` 是确定性的 `_oid`（`VARCHAR(24)`）；`value` 非个人信息属性 JSON、`sealed` 加密原值、`sources` 出处；槽位 `t1..t6`（文本）、`n1..n4`（DOUBLE）、`d1` / `d2`（毫秒）、`u1` / `u2`（唯一） | `uq_onto_objects_key (workspaceId, type, key)`、`uq_onto_objects_u1` / `u2 (workspaceId, type, u1 / u2)` | `idx_onto_objects_t1..d2 (workspaceId, type, 槽位)` 共 12 个、`idx_onto_objects_updated (workspaceId, type, updatedAt)`、`idx_onto_objects_expires (workspaceId, expiresAt)`、`idx_onto_objects_ontology (workspaceId, ontologyId)` |
| `onto_links` | 关系对象：`link`、`fromId`、`toId`、`basis`、`evidence`、软删 `deletedAt` | `uq_onto_links_pair (workspaceId, link, fromId, toId)` | `idx_onto_links_to (workspaceId, link, toId)` |
| `onto_extensions` | 场景对公共本体对象的扩展值，槽位 `t1..t3`、`n1..n2` | `uq_onto_extensions_object (workspaceId, ontologyId, objectId)` | `idx_onto_extensions_t1..n2 (workspaceId, ontologyId, 槽位)` |
| `onto_object_versions` | 对象的变更历史，自增主键（同 `messages.seq`） | — | `idx_onto_object_versions_object (workspaceId, objectId, version)` |
| `onto_violations` | 验证规则违反；`constraint` 是保留字，列名 `constraintName` | — | `idx_onto_violations_constraint (workspaceId, constraintName, resolvedAt)`、`idx_onto_violations_object (workspaceId, objectId)` |
| `onto_identities` | （P1）ID 映射：类型 + namespace + 规范化或哈希后的值 → 对象 | `uq_onto_identities_value (workspaceId, type, namespace, value)` | `idx_onto_identities_object (workspaceId, objectId)` |
| `onto_sync_states` | （P1）每个来源一行：游标、状态、同步账号、失败次数、上次 / 下次时间 | `uq_onto_sync_states_source (workspaceId, ontologyId, source)` | — |
| `onto_sync_runs` | （P1）每次同步一行：计数 JSON、调用次数、游标前后、错误 | — | `idx_onto_sync_runs_source (workspaceId, source, startedAt)` |
| `onto_quarantine` | （P1）转换失败的来源记录（脱敏片段、原因） | — | `idx_onto_quarantine_source (workspaceId, source, createdAt)` |
| `onto_consents` | （P1）存储同意的每个版本：范围 JSON、当时展示的全文、签署人、撤回时间 | `uq_onto_consents_version (workspaceId, version)` | — |
| `onto_suppressions` | （P1）个人删除后不再同步的标识哈希 | `uq_onto_suppressions_value (workspaceId, namespace, value)` | — |

### 本体 P1 的表（迁移 `1758000040000-OntologyP1`）

自动规则、负责人、改进建议与别名、通用定时任务。除 `scheduled_jobs` 的认领索引外，索引都以 `workspaceId` 开头。`when`、`check`、`key` 是保留字或容易冲突的列名：迁移里一律加双引号，实体照写列名（TypeORM 生成的 SQL 自带转义）。

| 表 | 内容 | 唯一索引 | 其他索引 |
|---|---|---|---|
| `scheduled_jobs` | 通用定时任务（`server/engine/scheduler.ts`）：`kind`（`ontology_rules` / `ontology_daily` / `ontology_mail_digest` / `ontology_compare` / `automation`——按时间的自动化，`key` = 自动化 id，`payload.slot` = 应到时间）、`key`、`nextRunAt`、`status`（idle / running）、认领的 `instanceId` 与心跳、`attempts`、`lastError`、`payload` | `uq_scheduled_jobs_key (workspaceId, kind, key)` | `idx_scheduled_jobs_claim (status, nextRunAt)`：全局认领，唯一不以 `workspaceId` 开头的索引。另有 `kind = 'quota'`、`status = 'counter'` 的行是按天的额度计数（`attempts` 当计数，`key` = `<名字>@<UTC 日期>`，例如 `rule_checks@2026-10-11`、`rule_agent:<规则 id>@…`、`automation_runs@…`），不会被认领，两天后由定时任务清掉 |
| `onto_owners` | 平台对象的手动负责人（优先于类型上的 `owner` 规则） | `uq_onto_owners_object (workspaceId, objectId)` | `idx_onto_owners_user (workspaceId, userId)` |
| `onto_rules` | 自动规则：`title`、`when` / `then` / `limits`（JSON）、`check`（`daily@HH:mm` / `hourly`）、`status`（active / paused / snoozed / expired）、静默到期、自动执行到期 `expiresAt`、暂停原因、连续失败次数、`followers` / `muted` / `snoozes`（JSON）、`nextCheckAt` / `lastCheckAt` | — | `idx_onto_rules_status (workspaceId, ontologyId, status)`、`idx_onto_rules_creator (workspaceId, createdBy)`、`idx_onto_rules_next (workspaceId, nextCheckAt)` |
| `onto_rule_states` | 规则 × 对象的进出状态（进入时间、离开时间、上次触发，用来防抖和判断进入 / 离开） | `uq_onto_rule_states_object (workspaceId, ruleId, objectId)` | — |
| `onto_rule_runs` | 规则每次检查一行：`status`（ok / skipped / failed / paused / queued）、命中数、触发的对象与动作（JSON；`actions` 是每个对象一项 `RuleActionEntry`——准备 / 自动执行 / 评审 / 没做的原因 / 执行前的值 / 撤回——外加请 Agent 分析的 `{ analysis: { runId, agentId } }`）、automation 会话、评审单、错误、花费（`DOUBLE`，请 Agent 分析的运行结束后加上 `runs.cost`）；每条规则保留最近 30 条 | — | `idx_onto_rule_runs_rule (workspaceId, ruleId, at)` |
| `blob_holders` | 文件正文的持有人（迁移 1758000064000）：`(workspaceId, sha, userId)` 表示这个人把这份内容存进过本空间的文件存储；文件资产只能引用写入者持有的正文，读文件时这一版的作者里要有持有人 | — | 主键即索引 |
| `automations` | 按时间的自动化的定义（迁移 1758000060000）：`id` = 资产 id（资产类型 `automation`：名字、所有者、可见范围、分享在 `assets` / `asset_grants`）、创建者（按他当前的权限运行）、每次的要求、计划（JSON：daily / weekly + days / monthly + days，`time` HH:mm）、时区（工作空间时区）、收件人（成员 id 的 JSON）、存不存资产库、会不会改投放（只决定确认卡怎么说）、状态与暂停原因、连续失败次数、有效期、下一次 / 上一次 | — | `idx_automations_ws (workspaceId, createdBy)` |
| `automation_runs` | 每次运行一行：应到时间 `slotAt`（手动运行是点击时间）、`manual`、`status`（queued / running / done / failed / skipped / missed）、automation 会话与运行、摘要（回答的第一段结论）、发给了谁、存进资产库的消息、原因（BuildNote JSON，人话）、期间错过了几次、花费 | `uq_automation_runs_slot (automationId, slotAt)`：同一次到点只跑一次 | `idx_automation_runs_list (workspaceId, automationId, slotAt)`、`idx_automation_runs_run (workspaceId, runId)` |
| `onto_gaps` | 改进建议：`kind`（resolve_none / resolve_partial / metric_missing / correction / asked）、`key`（`asked` 是整句提问的 sha256，其余是规范化后的词）、叫法 `term`（≤ 80 字；`asked` 为空，不存原话）、次数、提问人（JSON 数组，最多 20 个）、`detail`（JSON：`expected` ≤ 200 字 / `metric` / `candidates`；`asked` 是 `{ runIds（最近 3 个）, metrics（规范名） }`）、`status`（open / proposed / applied / dismissed）、首次 / 最近出现、`processedAt`（处理 / 撤销时间；dismissed 后 30 天冷却按它算）、`proposal`（评判模型的提议 JSON）与 `changeIds`（生成的变更 id） | `uq_onto_gaps_key (workspaceId, ontologyId, kind, key)` | `idx_onto_gaps_status (workspaceId, ontologyId, status, lastSeenAt)` |
| `onto_aliases` | 对象别名：原文 `alias`、规范化后的 `aliasNorm`、`source`（gap / user） | `uq_onto_aliases_norm (workspaceId, ontologyId, aliasNorm)` | `idx_onto_aliases_object (workspaceId, objectId)` |

- 保留期（`runRetention` 的 `pruneOntology`，由各任务补上）：`onto_rule_runs` 每条规则只留最近 30 条；`onto_gaps` 中 `open` / `dismissed` 且 90 天没再出现的删掉，`asked` 的 `open` 行 30 天没再出现的删掉、补成题的（`applied`）补题 30 天后删掉（`pruneGaps`，已实现）；`actions` 中 `detached` 且过期的标 `expired`（`expirePreparedActions`，已实现；挂起的确认挂在一个已经结束的运行上，`result` 在处理前暂存规则上下文）。

方言说明：

- `onto_objects.key`、文本槽 `t*`、唯一槽 `u*`、`onto_extensions.t*`、`onto_identities.value`、`onto_suppressions.value` 是二进制排序（pg `COLLATE "C"`、sqlite 本来就是 BINARY）：两种数据库都区分大小写、按码点排序，`A@x.com` 与 `a@x.com` 是两个键。
- 数值槽 sqlite `REAL` / pg `DOUBLE PRECISION`；时间槽与所有时间列是 BIGINT 毫秒（sqlite `INTEGER`），按天 / 周 / 月分桶用整数运算，不用各库的日期函数。
- 两种数据库的唯一索引都允许多个 NULL，所以 `u1` / `u2` 为空、场景的 `coreMarker` 为空的行互不冲突。
- 唯一冲突用 `isUniqueViolation`（`server/db/data-source.ts`）识别。软删的关系再建时撤销软删、不插新行（唯一索引不看 `deletedAt`）。

**查询引擎参数化（计划 M1-5）**：数据表与本体对象共用 `server/engine/tables/query.ts` 的 where / sort / 游标 / count / 聚合。查哪张表由 `QueryTarget` 给出——主表（别名 `r`）、范围列（数据表 `tableId`；本体 `workspaceId` + `type`）、软删列（本体 `deletedAt IS NULL`）、系统字段到列的映射（数据表 `_id → key`；本体 `_oid → id`、`_key`、`_type`、`_version`、`_createdAt` 等）、属性到槽位列的映射、兜底排序与游标用的唯一列（数据表 `key`、本体 `id`），以及可选的左连（本体按场景左连 `onto_extensions`，扩展属性的 JSON 取自 `x.value`）。数据表经 `tableTarget(tableId, schema)`，本体经 `objectTarget(workspaceId, type, scenario?)`（`server/ontology/target.ts`），SQL 与原来一致。

**本体对象的槽位与写入**：

- 槽位在发布时按 `assignSlots`（`shared/ontology/slots.ts`）分配、已分配的不变：唯一属性与组合唯一占 `u1` / `u2`，index、主键分量、标题属性依次占 `t*`（文本、phone、identifier）、`n*`（数字、布尔存 1 / 0）、`d*`（日期按 UTC 零点、时间按时刻，存毫秒；event 的时间属性固定 `d1`）。组合唯一与数据表一样存「各列规范化后的值按列名排序」的 sha256，任一列为空存 NULL。
- 查询时时间槽的比较与排序走毫秒列（条件值 `YYYY-MM-DD` / ISO 时间先换成毫秒），聚合、按天 / 月分桶仍取 JSON 里的 ISO 文本；没有槽位的属性同数据表走 JSON 函数。
- 写入（`server/ontology/objects.ts`）在事务里：`valueHash`（规范化 JSON 的 sha256）没变就不写；每次真实变更 `version + 1` 并写一条 `onto_object_versions`（`diff` 记 `{ op, changes: { 属性: [旧, 新] } }`）。唯一先查一次给友好错误，并发时由 `uq_onto_objects_u1/u2`、主键冲突由 `uq_onto_objects_key` / 主键兜底，错误按索引名对回属性（409 `unique_violation`，`details.properties`）；pg 串行化失败 / 死锁自动重试。
- 软删写 `deletedAt` / `deletedReason`，同时清掉 `u1` / `u2`（不挡后来的同值），关系一并软删；同一主键再建时撤销软删、复用这一行，版本接着加。
- 关系（`server/ontology/links.ts`）的基数检查与建关系在 SERIALIZABLE 事务里（pg；sqlite 本来串行），并发冲突重试。
- 配额按工作空间：`ONTOLOGY_MAX_OBJECTS`（默认 2,000,000）、`ONTOLOGY_MAX_LINKS`（默认 4,000,000），软删的行在彻底删除前仍占配额；单个对象 `value` ≤ 16 KB（`server/ontology/quota.ts`）。
- 保留期（`server/ontology/retention.ts`，`runRetention` 调用）：软删 30 天或 `expiresAt` 到期的对象连同关系、扩展值、历史、违反记录彻底删除；软删 30 天的关系、关闭 30 天的违反记录、7 天的隔离区记录删除；每批 500 个。

### 计费的表（迁移 `1758000050000-Billing`）

单位一律整数（BIGINT，sqlite `INTEGER`）：积分是**毫积分**（1 积分 = 1000），成本是**微美元**（$1 = 1,000,000），账单金额是**最小货币单位**（分 / 円 / cent）。禁止浮点累加。JSON 列（`price`、`overrides`、`scheduled`、`previous`、`paymentMethod`、`billingDetails`、`notified`、`lines`、`applies`、`taxInvoice`、`billing_catalog.data`）是大文本。`interval`、`key`、`number`、`by` 是保留字或易冲突，迁移里一律加引号，实体照常用（TypeORM 自己加引号）。

| 表 | 用途 | 唯一索引 / 主键 | 普通索引 |
|---|---|---|---|
| `billing_subscriptions` | 每个工作空间一行订阅：`plan` / `planVersion`、价格快照 `price`、企业合同的权益覆盖 `overrides`、`status`（trialing / active / pending_payment / past_due / canceled）、`interval`、`currency`、`region`、`seats`、周期、试用 / 取消 / 逾期时间、计划中的变更 `scheduled`、线下开通的回退点 `previous`、渠道与渠道 id、付款方式摘要、开票信息、`freeMailTrial` | `uq_billing_subscriptions_ws (workspaceId)` | 全局（例外）：`idx_billing_subscriptions_status (status, periodEnd)`（`billingTick` 扫）、`idx_billing_subscriptions_ref (subscriptionRef)`（webhook 查） |
| `credit_balances` | 每个工作空间一行余额（毫积分）：本周期起止、`monthly` / `included` / `purchased` / `overdraftLimit` / `usedThisPeriod`、已发的阈值通知 `notified`、暂停 `pausedAt` / `pausedReason`、乐观锁 `version` | 主键 `workspaceId` | — |
| `credit_grants` | 每次发放一批积分（`kind`：period / purchase / trial / grant），`amount` / `remaining`、`expiresAt`、来源账单、原因、操作人 `by` | — | `idx_credit_grants_kind (workspaceId, kind, expiresAt)` |
| `credit_ledger` | 余额的每一次变化（只追加）：`delta`、`bucket`（included / purchased）、`reason`、关联的发放 / 用量、`balanceAfter` | — | `idx_credit_ledger_at (workspaceId, at)` |
| `usage_events` | 每次模型请求 / 每段沙箱分钟（只追加）：谁（`userId`，记在谁名下见 ARCHITECTURE「计费 · 计量」）、来源（`source`：conversation / app / api / eval / builder（会话在搭建模式里，界面名「搭建」）/ draft / title / sandbox / rule（自动规则）/ compare（变更前后对比）/ gap（整理没对上的叫法）/ memory（个人记忆的后台整理））与 `sourceRef`（应用引用 / API Key id / 评估任务 id / 会话 id / 一次起草）、运行、Agent、连接与模型、是否 Kumi 模型（`managed`）、四类 tokens（`inputTokens` 是未命中缓存的输入）、分钟、成本（微美元，自带 Key 也算作参考）、毫积分（自带 Key 为 0）、计费幂等键 `meterKey`（迁移 1758000059050：运行里正常结束〔stop / toolUse / length〕的模型响应「<runId>:<会话轨道>:g:<哈希>」，压缩请求「<runId>:<会话轨道>:cmp:<哈希>」；哈希只取记录里已定的上下文，不含系统消息、时间戳与逐次追加的提醒，见 `server/engine/durable/generation-params.ts` `meterKeyFor`。同一个键只记一行、只扣一次——崩溃恢复重放、多实例同时写都不重复扣；运行外的调用与出错 / 中止结束的响应为空） | — | `(workspaceId, at)`、`(workspaceId, userId, at)`、`(workspaceId, source, at)`、`(workspaceId, runId)`；唯一 `uq_usage_events_meter_key (meterKey)`（空值不参与） |
| `model_prices` | 计费用的模型目录价（全局表，微美元 / 百万 tokens，带生效时间）：启动时从 `shared/billing/models.ts` 同步，目录 id 与上游模型名各一行，单价变了插新行、不改旧行；用量按发生时的生效价算 | `uq_model_prices_effective (model, effectiveFrom)`（全局，例外） | — |
| `billing_invoices` | Kumi 侧的每一笔应收（Stripe 账单的镜像 + 线下付款通知书）：编号 `number`（`KM-<yyMM>-<4 位>`）、种类、渠道、状态、金额、明细 `lines`、到账后生效的内容 `applies`、线下识别码 `reference`、到期 / 到账时间、渠道 id、托管页 `hostedUrl`（`TEXT`）、发票登记 `taxInvoice` | `uq_billing_invoices_number (number)`（全局，例外） | `idx_billing_invoices_created (workspaceId, createdAt)`；全局（例外）：`idx_billing_invoices_due (status, dueAt)`、`idx_billing_invoices_channel_ref (channelRef)` |
| `trial_claims` | 试用一次的判定键（`email:…`、`domain:…`、`card:…`），插入撞主键 = 已经试用过 | 主键 `key` | — |
| `billing_catalog` | 价目表（全局）：平台管理员建的套餐 / 积分包版本（`kind` plan / pack、`key` 套餐 id / 积分包 id、`version`、`status` draft / active / retired、版本数据 `data`），覆盖代码默认目录；每个键同一时间只有一个上架版本（上架时条件更新把旧的改成 retired） | `uq_billing_catalog_version (kind, key, version)`（全局，例外） | `idx_billing_catalog_status (kind, status)` |
| `runs`（加列） | `cacheReadTokens` / `cacheWriteTokens`：这次运行（不含子运行，子运行在自己那一行）缓存命中 / 缓存写入的输入 tokens，`inputTokens` 不含这两项；`credits`：这次运行扣的毫积分（自带 Key、演示模型为 0）。三列等于这次运行 `usage_events` 之和，运行收尾时写；默认 0，旧运行不回填 | — | — |
| `users`（加列） | `emailVerifiedAt`（毫秒，可空）：`PLATFORM_ADMIN_EMAILS` 只认已验证邮箱的账号 | — | — |

### 个人记忆的表（迁移 `1758000056000-PersonalMemory`）

[设计](superpowers/specs/2026-10-12-personal-memory-design.md) §3。两张新表的 `userId` 外键到 `users(id)`（删用户级联），与 `users.id` 同类型；时间是毫秒 BIGINT（sqlite `INTEGER`）。

| 表 | 用途 | 主键 | 普通索引 |
|---|---|---|---|
| `user_memories` | 「关于你」：一句话的 `content`（≤ 300 字）、`category`（role / project / preference / routine / other）、来源会话 `sourceSessionId`（对话删了保留）、`origin`（auto / agent / user）、`confidence`（0–100）、`createdAt` / `confirmedAt` / `updatedAt`；写入时声明的结构 `kind`（preference / definition / format_rule / fact，可空）与 `structure`（JSON：`term` / `aliases` / `rule`，可空；迁移 1758000074400）；每人每个工作空间最多 200 条 | `id` | `idx_user_memories_owner (workspaceId, userId, confirmedAt)` |
| `session_digests` | 对话摘要与整理进度，一段对话一行：`summary`、`keywords`、整理到的消息时间 `upTo`、条件更新的 `version`、「已更新记忆」提示 `noticeCount` / `noticeAt`；删会话时由清理钩子删 | `sessionId` | `idx_session_digests_owner (workspaceId, userId, updatedAt)` |
| `memberships`（加列） | `memoryOn` / `chatRefOn`（INT，默认 1）：个性化里的两个开关 | — | — |

多实例只处理一次：`UPDATE session_digests SET version = version + 1, … WHERE sessionId = ? AND version = ?`，影响 0 行就放弃（两种数据库都按「改了的行数」判断；version 每次都变）。

### 首页「今天」的表（迁移 `1758000071500-HomeToday`）

`server/today/service.ts`。一人一个工作空间一行；JSON 存文本；时间是毫秒 BIGINT（sqlite `INTEGER`）。工作空间删除时按 `workspaceId` 一起删，成员离开时由成员移除钩子删，90 天没打开首页的行由保留期任务删。

| 表 | 用途 | 主键 | 普通索引 |
|---|---|---|---|
| `mcp_health` | MCP 连接最近一次连不上（迁移 `1758000073600-McpHealth`，`server/mcp-health.ts`）：`mcpId`、`workspaceId`、`problem`（`auth` / `unreachable`）、`reason`（给人看的一句，简体中文原文）、`failedAt`。运行里预连 / 调用、连接测试失败时写；连上、连接测试通过、OAuth 授权完成时删；同一连接同一状态 60 秒内只写一次；删连接时一起删 | `mcpId` | `idx_mcp_health_ws (workspaceId)` |
| `quality_daily` | 质量把关按天的次数（迁移 `1758000075200-QualityDaily`，`server/engine/quality/telemetry.ts`）：`day`（UTC 的 YYYY-MM-DD）、`checkId`（检查的标识；`*` 是查过的回答数）、`action`（checked / hit / log / shadow / miss / failed）、`n`。平台级，不分工作空间、不含原文；内存里攒 15 秒合并写一次。平台管理「回答质量」读 | `(day, checkId, action)` | — |
| `integration_usage` | 系统集成最近一次成功取数（迁移 `1758000073200-IntegrationUsage`，`server/integrations/usage.ts`）：`integrationId`、`workspaceId`、`lastUsedAt`。调用引擎成功返回时记，同一集成 60 秒内只写一次；删集成时一起删 | `integrationId` | `idx_integration_usage_ws (workspaceId)` |
| `home_today` | `items`：后台检测出的候选（`shared/today.ts` `TodayItem[]`，已排序，最多 12 条）；`prefs`：降频与关掉的类（`TodayPrefs`：`muted`、每类的连续忽略次数与上次出现的日子、今天先不看的键）；`partial`（INT 0/1）：有的检测没取到数据；`gaps`（TEXT，可空，迁移 `1758000072500-HomeTodayGaps` 加的列）：没取到的是哪些（`TodayGap[]`）；`computedAt` 最近一次检测（整点增量也算）、`fullAt` 最近一次全量；`seenAt` 最近一次打开首页（只给 14 天内打开过的人检测；最多 10 分钟写一次）；`createdAt` | `(workspaceId, userId)` | `idx_home_today_seen (workspaceId, seenAt)` |

后台任务只改 `items` / `partial` / `computedAt` / `fullAt`，接口只改 `prefs` / `seenAt`（各自按列更新，不整行覆盖），两边并发互不覆盖。第一次打开时用 `INSERT … ON CONFLICT DO NOTHING`（`orIgnore`）建行。

### 界面配置资产的表（迁移 `1758000076600-UiConfigs`）

`server/ui-config/service.ts`，规则 `shared/ui-config.ts`。资产类型 `ui_config` 的明细表，资产主表一行对一行明细（`assets.locatorId`）；版本沿用 `asset_versions`（在 `VERSIONED_KINDS` 里，最近 20 份）。

| 表 | 用途 | 主键 | 普通索引 |
|---|---|---|---|
| `asset_ui_configs` | `workspaceId`；`scope`（`team` 团队默认 / `personal` 个人界面）；`userId`（个人界面的主人，团队默认为空串）；`content`（TEXT，JSON：团队默认 `{ config, note }`、个人界面 `{ patch, note }`，`note` 是这一版的改动说明）；`noticeAck`（TEXT，可空：已经提示过的失效项签名，按列更新、不进版本） | `id` | `idx_asset_ui_configs_owner (workspaceId, scope, userId)` |

按 `(workspaceId, scope, userId)` 找明细，再取没进回收站的那份资产（同一个人有几份时取最新建的）。删工作空间、资产彻底删除时随资产的清理一起删（明细表在 `DETAIL_TABLE` 里）。

### 对话式上手的表（迁移 `1758000077300-Onboarding`）

`server/onboarding/service.ts`（[ARCHITECTURE.md](ARCHITECTURE.md)「对话式上手」）。一人一个工作空间一行；工作空间删除时按 `workspaceId` 一起删，成员离开时由成员移除钩子删。

| 表 | 用途 | 主键 | 普通索引 |
|---|---|---|---|
| `onboarding` | `sessionId`：「开始使用 Kumi」那段会话（空 = 第一次进来时已经用过 Kumi，不出现上手）；`track`：`owner` / `member` / `viewer`；`state`（JSON，`shared/onboarding.ts` `OnboardingState`：当前步骤、做过 / 跳过的、角色、在等的那次运行、`rev`），按「比较后写」更新（`WHERE state = 旧值`）；`locale`：建会话时的界面语言；埋点 `firstAnswerAt`（所有者第一个用自己数据算出的答案）、`firstQuestionAt`（第一次提问）、`finishedAt`（走完）；`createdAt` / `updatedAt` | `(workspaceId, userId)` | — |

### 其他差异

- **大 JSON / 正文列在两种方言下都是普通 `text`**：运行快照、消息、事件、工具参数与结果、
  资产摘要与版本快照、各类资产明细、数据表的行值等，sqlite / postgres 的 `text` 没有长度上限。
- **key 列（主键 / 唯一 / 外键 / 索引列）是 `TEXT`**：基线迁移建的是 `TEXT`
  （`1758000000000-Baseline.ts` 的 `KEY`），实体定义里的 `length: 255` 只是元数据，
  不改变实际列类型，数据库本身不限长。
- **`Idempotency-Key` 请求头限长 255 个字符**（`server/api.ts`）：超过会在应用层直接返回 400，
  而不是写进幂等表（两种方言统一按这个上限校验）。
- **key 列区分大小写**：sqlite / postgres 上 `Idempotency-Key` 的 `abc` 与 `ABC` 是两个键，
  `users.email` 的唯一约束也区分大小写。
