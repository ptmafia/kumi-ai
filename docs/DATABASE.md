# 数据库

持久层基于 TypeORM，实体一律用 `EntitySchema` 纯对象声明（仓库禁止装饰器：`tsconfig.json`
未开 `experimentalDecorators` / `emitDecoratorMetadata`，esbuild 也不支持后者）。只支持两种方言：
sqlite（默认）与 PostgreSQL。相关代码在 `server/db/`：`config.ts`（方言判定）、
`data-source.ts`（初始化、事务、锁）、`entities.ts`（实体定义）、`migrations/`（迁移）。

## 1. 配置形态

方言的唯一判定来源是环境变量 `DATABASE_URL` 的协议（scheme），不引入 `DB_DIALECT` 或分离的
host/port/user 变量：

| 配置 | 方言 | 说明 |
| --- | --- | --- |
| 不设置 `DATABASE_URL` | sqlite | 默认行为，库文件在 `${DATA_DIR}/kumi.sqlite` |
| `DATABASE_URL=file:./data/kumi.sqlite` | sqlite | 显式指定路径 |
| `DATABASE_URL=postgres://user:password@host:5432/db`（或 `postgresql://`） | PostgreSQL | |

协议认不出会直接抛错退出（`server/db/config.ts` 的 `resolveDbConfig`），**不会**静默回退到 sqlite——
生产环境协议写错时，启动失败远比悄悄用错数据库更安全。配成 `mysql://` / `mariadb://` 时启动报错「只支持 sqlite 与 postgres」。
用单个 URL 而不是分离变量，是因为分离变量配得出自相矛盾的状态，URL 的协议本身就是唯一真相来源。

本地开发零依赖：不配置 `DATABASE_URL` 时用 sqlite（`better-sqlite3`），不需要启动任何数据库服务。

连接池（pg）：`DB_POOL_MAX`（默认 10）、`DB_CONNECT_TIMEOUT_MS`（默认 10 秒）、
`DB_STATEMENT_TIMEOUT_MS`（语句超时，默认 60 秒；另有 2 分钟的事务空闲超时）。
TLS 只能写在 URL 的查询参数里（如 `?sslmode=require`，由 `pg` 解析连接串）。

### `DATA_DIR` 在所有方言下都必须是持久存储

`DATABASE_URL` 只把**表数据**换到外部数据库，`DATA_DIR`（默认 `./data`）里还有这些不在数据库里，
丢了就无法恢复：

| 路径 | 内容 | 代码位置 |
| --- | --- | --- |
| `${DATA_DIR}/.encryption-key` | 32 字节主密钥，首次启动自动生成；设了 `KUMI_ENCRYPTION_KEY` 时用环境变量、不读这个文件。配置类资产明细表的 `secret` 列（模型连接、工具、MCP、系统集成的凭据与 OAuth 令牌）、`integration_credentials`、`skill_env_values` 都用它做 AES-256-GCM 加密——数据库备份里只有密文，没有这把密钥就解不开。库里记着密钥指纹（`system_meta`），启动时核对 | `server/store.ts`、`server/key-check.ts` |
| `${DATA_DIR}/sessions/<workspaceId>/<sessionId>.jsonl` | 旧格式的会话正文，只供启动时迁移老会话读取（`server/engine/durable/legacy-read.ts`），新会话不再写；上线前删除（[LAUNCH-CHECKLIST.md](LAUNCH-CHECKLIST.md)「个人信息与数据」→ 会话存储）。会话正文都在数据库的 `session_meta` / `session_commits` 里 | `server/engine/durable/migrate-sessions.ts` |
| `${DATA_DIR}/artifacts/<workspaceId>/<sha256>` | **仅 `BLOB_STORE=fs`（默认）时**：统一对象存储层的内容（文件 / 图片字节、应用包与源码快照、落地页 / 表单的草稿与版本、修订快照、组件代码、HTML 资产正文、资产版本快照、技能正文、MCP 工具清单、单条超过 64 KB 的载荷），技能包文件（技能配置 `files[i].sha`）、会话附件与首页附件（`session_uploads.sha`），按内容寻址、同内容一份；`artifacts/__store__/` 是应用商店的快照。`BLOB_STORE=s3` 时这些在桶里（键同样是 `<workspaceId>/<sha256>`），不在 `DATA_DIR`。没有引用、最后写入超过 7 天的由保留期任务回收 | `server/blobs/*`、`server/engine/assets.ts`、`server/engine/retention.ts` |

此外还有缺省实例 id 文件 `${DATA_DIR}/.instance-id`（没设 `INSTANCE_ID` 时用，见 §3「多实例的前提」）。因此：

- 用 pg 时，`DATA_DIR` 同样必须挂在持久卷上（容器部署尤其注意：不能留在容器的可写层）。
- 备份要**同时**覆盖数据库和整个 `DATA_DIR`（含 `.encryption-key`），并在同一个停机窗口里
  做，保证两边一致；恢复时两边一起恢复。

## 2. 迁移

启动时（`initDb()`，`server/db/data-source.ts`）自动执行 `source.runMigrations()`。
多实例部署设 `MIGRATE_ON_START=false`，由发布流程单独执行 `npm run migrate`（生产镜像：
`node dist/migrate.js`，持有跨实例锁、可重复执行）；这时实例发现有待执行的迁移会拒绝启动，见
[DEPLOY.md](DEPLOY.md) 第 5 节。两种方言共用同一份迁移类列表（`data-source.ts` 里显式 `import`，因为生产构建用
esbuild 打包，glob 在打包后找不到迁移文件）。`synchronize` 在所有环境下都是 `false`。

写迁移的约定：建表 / 加列前查存在，索引 `IF NOT EXISTS` 或重复忽略，全部可重复执行；pg 上建索引用 `CONCURRENTLY`；
实体（`entities.ts`）与迁移的列定义必须一致，改列时两处同改。改数据的迁移只改当前配置，不改历史版本快照。

当前迁移（`server/db/migrations/`，按时间戳顺序）：

**基础与运行**

- `1758000000000-Baseline`：全部基线表结构。
- `1758000001000-MessageAuditSeq`：只在存量 sqlite 上执行，给 `messages` / `audit` 补自增 `seq` 主键并补齐早期缺的列；新库跳过。
- `1758000002000-InterruptedEffects`：`interrupted_effects`（中断时还没确认结果的外部效应）。
- `1758000003000-RunLanes`：`runs.lane / parentRunId / parentToolCallId`（子运行标识；子 Agent 的 `lane` 记 `conv:<子 conversation 号>`）。
- `1758000004000-RunCost`：`runs.cost`（按目录价格累计的费用）。
- `1758000005000-Spans`：`spans`（运行追踪）。
- `1758000006000-RunCommands`：`run_commands`（跨实例的插话 / 停止命令）。
- `1758000007000-SessionStore`：`session_meta` / `session_commits`（会话正文的提交日志；每个会话是一个 pi-durable Storage，`session_meta.storageVersion = 2`）。
- `1758000008000-RunInstance`：`runs.instanceId / heartbeatAt`。
- `1758000014000-HotIndexes`：运行回收、启动收尾、会话详情、过期清理等热路径索引。
- `1758000015000-SessionSandboxes`：`session_sandboxes`，已由 `1758000052000-SandboxPlatformOnly` 删除。
- `1758000017000-SystemMeta`：`system_meta`（系统级键值，存主密钥指纹）。
- `1758000018000-IdempotencyScope`：重建 `idempotency`，主键 `(workspaceId, key)`。
- `1758000027000-KumiRename`：删掉按旧标签记的主密钥指纹（指纹的 HMAC 标签改为 `kumi-encryption-key-check`），下次启动由 `server/key-check.ts` 试解一条密文后重新记下。
- `1758000028500-SessionKind`：`sessions.kind`（`conversation` / `debug` / `eval` / `app` / `api` / `automation`，默认 `conversation`）与发起人 `sessions.createdBy`，按旧规则回填一次；索引 `idx_sessions_kind`、`idx_sessions_creator`。之后类型只在建会话时写入。
- `1758000028700-SessionApprovalMode`：`sessions.approvalMode`（`ask` / `sandbox` / `solo`，可空 = 跟随 Agent）。
- `1758000029000-InteractiveUi`：`actions.kind`（`approval` / `question`）、`actions.preview`（写操作的预览快照，脱敏）、`actions.editedArgs`、`actions.answer`、`asset_messages.card`。
- `1758000029100-RunAgent`：`runs.agentId`（这次运行实际回答的 Agent，@ 点名时 ≠ `sessions.agentId`）与索引 `idx_runs_agent`；顶层运行取会话的、子运行从快照回填。
- `1758000033000-RunStatus`：`session_reads`（每人每个会话的已读点，主键 `(userId, sessionId)`）、`sessions.lastFinishedAt`、`runs.reasoningMs`。
- `1758000034500-RunWait`：`runs.waitedMs`（等人确认 / 回答的累计毫秒，重叠只算一次；`server/engine/human-wait.ts` 写）。
- `1758000034600-RunLimitDefaults`：把 `asset_agents.config` 里恰好是旧默认值的 `maxTurns: 12`、`timeoutSeconds: 180` 改成 200 / 21600；其他值不动；`down` 不回退。
- `1758000034700-RunGuard`：`runs.guard`（运行保护的摘要 JSON `RunGuard`，`server/engine/loop-guard.ts` 收尾时写）。
- `1758000057000-SingleAssistant`：`sessions.build`（搭建模式标记 JSON，`shared/assistant.ts` `parseSessionBuild`）与 `eval_runs.targetVersion`（评估对象是 Kumi 时记 `settings.assistant.version`）。建 Kumi 行、清理旧的内置助手等数据改动在启动时幂等的 `ensureKumiAgents()`（`server/engine/kumi-migrate.ts`）里做，迁移拿不到资产层。
- `1758000058000-SessionOwners`：`session_owners`（会话所有权租约：`ownerInstance`、单调递增的 `epoch`、`leaseUntil`），见 §3。
- `1758000062000-RunQueue`：`runs.queued`（JSON 文本：开始时要用的请求、发起人、会话主 Agent）。工作空间 / 实例的并发名额满了时建 `status = "queued"` 的运行，有空位时由任意实例按先后认领（`server/engine/run-queue.ts`），开始时清空。
- `1758000075100-ReasoningAuto`：把 `workspaces.settings` 里 `assistant.permissions.limits.reasoningLevel` 为 `off` 的改成 `auto`（引入「自动」档之前 `off` 是保存时一起写进去的默认值）。

**资产、应用与协作**

- `1758000009000-Apps`：`app_installs`（谁在哪个工作空间装了哪个应用：固定、已授权的权限、Agent 插槽）、`sessions.appRef / appUserId`。
- `1758000010000-StoreListings`：`store_listings`（平台级的应用商店上架快照）。
- `1758000011000-AppTokens`：`app_tokens`（应用工具回调 Kumi 的短期令牌，只存 sha256）。
- `1758000012000-AppToolGuards`：`app_installs.toolsDigest`（工具与出网主机变了就暂停、等重新确认）、`app_tokens.readOnly`。
- `1758000013000-AppsHardening`：`store_listings.sourceAppId` 唯一。
- `1758000015100-PublishLocks`：`publish_locks`（应用发布的跨实例互斥锁，带过期时间）。
- `1758000016000-Invites`：`invites`（一次性邀请链接，只存令牌摘要，绑定邮箱与角色，7 天过期）。
- `1758000019000-AssetModel`：资产模型——`assets` 主表、各类型明细表（`asset_agents` / `asset_skills` / `asset_tools` / `asset_mcps` / `asset_providers` / `asset_memories` / `asset_pages` / `asset_files` / `asset_apps` / `asset_messages` / `asset_tables`）、`asset_grants`、`asset_versions`、`table_rows`。
- `1758000020000-UserLocale`：`users.locale`。
- `1758000021000-AssetPaths`：`asset_paths`（目录闭包表）与资产库翻页索引。
- `1758000022000-LinksAndNotifications`：`asset_links`（分享链接）、`notifications`（站内通知）。
- `1758000023000-AgentMemoryPerUser`：已有的 Agent 级记忆归创建者、设为私有。
- `1758000024000-AppCreation`：`asset_templates`（团队模板）、`app_builds`（制作中的应用）。
- `1758000026000-Integrations`：`asset_integrations`（系统集成定义与工作空间凭据）、`integration_credentials`（每人一份）、`oauth_states.data`（PKCE verifier 与发起类型）。额外密钥请求头与 AWS SigV4 的值放在原来的加密凭据信封里（`headers`、`aws`），不改表。
- `1758000028000-SessionReferences`：`session_references`（会话的引用范围：主键 `(sessionId, assetId)`，`kind` / `name` 是加入时的快照）。
- `1758000030000-Reviews`：评审单 `asset_reviews`、`review_reviewers`（主键 `(reviewId, userId)`）、`review_responses`（主键 `(reviewId, userId, itemId)`，`itemId` 空串是整体意见）。`asset_reviews.deliveredAt` 是结论写回会话的时间，写不进去时留空待补写。
- `1758000032000-UiHost`：`session_ui_context`（主键 `(sessionId, viewId)`：界面经 `ui/update-model-context` 告诉 Agent 的最新状态，`content` ≤ 4 KB，一个会话最多 4 行）、`mcp_ui_resources`（主键 `(workspaceId, sha)`：外部 MCP 界面的 HTML 与元数据）。
- `1758000036000-AppTables`：应用的结构化数据表——`asset_tables` 加 `name`（`''` 是键值存储）、`schema`、`schemaHash`，唯一索引 `uq_asset_tables_name (workspaceId, appRef, name, userId)`；`table_rows` 加 `createdAt`、`createdBy`、`updatedBy` 与索引槽位 `t1..t4`、`n1..n4`、`u1`、`u2`，见 §5。
- `1758000037000-AppCreatorSwitch`：「能做应用」改由 `AgentConfig.appCreator` 决定：`sandboxTools = true`、还没有这个键、所在工作空间开着应用发布的 Agent 补 `appCreator = true`。
- `1758000064000-BlobHolders`：`blob_holders`（主键 `(workspaceId, sha, userId)`）：谁真的把这份内容存进过本空间的文件存储（`storeAssetBytes` 写入时登记，正文被保留期回收时一并删）。登记 / 改写文件资产时新出现的 sha 必须是写入者持有的；读文件时这一版的作者里要有持有人——知道 sha 不等于能读。按已有文件资产的作者回填。
- `1758000076600-UiConfigs`：`asset_ui_configs`，见 §5。
- `1758000080000-OfficialModules`：Kumi 自带模块（表单、落地页）的 9 张表，见 §5「官方模块的表」。
- `1758000080100-FormResponseStep`：`form_responses.step`（走完了几步，漏斗用）、`form_responses.device`（`desktop` / `mobile` / `tablet` / `unknown`，默认 `unknown`）与索引 `idx_form_responses_updated (formId, updatedAt)`。
- `1758000080200-FormShopifySync`：`form_shopify_sync`（表单推送到 Shopify 的推送记录），见 §5。
- `1758000080300-LpComponents`：组件资产的明细 `lp_components`、引用关系 `landing_page_components`，`landing_page_versions.trackKeys`（这一版的埋点名白名单，信标按它收 `key`；之前的版本为 NULL）。
- `1758000080400-ModuleMediaUnique`：`module_media` 先按 `(ownerAssetId, sha256)` 去重，再建唯一索引 `uq_module_media_owner_sha`（同一页面同一张图只登记一次）。
- `1758000080500-PlanAndDesignSpec`：企划 `plans`、`plan_versions`，设计规范明细 `asset_design_specs`，`module_media.fileAssetId`（图片对应的图片资产，旧行为空）与索引 `idx_module_media_file`、`idx_plans_ws`。
- `1758000080600-ImageAssets`：`asset_files.image`（图片资产的附加属性 JSON：宽高、替代文字、标签、来源）；旧 `module_media` 行（`fileAssetId` 为空）转成图片资产——归引用它的资产的所有者、私有、来源 `migrated`，同一所有者同一份字节一个资产，所有者记为字节持有人，回填 `fileAssetId`；草稿、版本（源与成品）、修订快照里的旧地址 `/api/landing-pages/<页面>/media/<sha>.<ext>` 改写成 `/api/files/<图片资产>/<sha>.<ext>`。引用的资产已不在的孤儿行不处理；只改写每份页面自己的旧地址（写着别的页面媒体地址的原本就读不到，保持原样，页面检查报找不到）。同一迁移加 `module_media.seenAt`（引用在源里最后一次出现的时间，按源重算引用时的删除余地按它算）。
- `1758000080700-ModuleContentBlobs`：官方模块的大内容搬进对象存储（`server/blobs/store.ts`，[DEPLOY.md](DEPLOY.md)「对象存储」）——`landing_pages.draft`、`landing_page_versions.source` / `compiled`、`module_revisions.snapshot`、`forms.draft`、`form_versions.def`、`lp_components.html` / `css` / `js` 各换成 `…Sha`（内容的 sha256）+ `…Size`（字节数）；逐批把旧列内容存进对象存储并回填，核对没有漏填、每个 sha 都在存储里之后才删旧列。可重复执行；`down` 把内容从对象存储写回旧列。
- `1758000080800-AssetContentBlobs`：其余资产的大字段搬进对象存储——`asset_pages.content` 换成 `contentSha` / `contentSize`，另加 `searchText`（正文转成的文字，截到 32k 字；资产库搜索、`search_assets` / `search_references` 按词比对它）；`asset_versions.snapshot` 换成 `snapshotSha` / `snapshotSize`，另加 `refs`（快照里出现的 sha，空格分隔；保留期回收按它算引用，不用逐份读快照）；`asset_skills.config` 里的 `body`（SKILL.md 正文）换成 `bodySha` / `bodySize`，`asset_mcps.config` 里的 `tools`（工具清单）换成 `toolsSha` / `toolsSize`（资产层读写时透明换算，对外的 `data` 不变）；`eval_results.data` 单条超过 64 KB 的换成引用 `{"$blob":"<sha>","$size":…,…顶层短字段}`（`server/blobs/payload.ts`，读的地方透明还原）。页面、技能、MCP 的明细没有 `workspaceId`，按 `assets.locatorId` 找工作空间。可重复执行；`down` 写回。
- `1758000080900-CoreContentBlobs`：核心路径的大内容搬进对象存储——`asset_ontologies.draft` / `published` 换成 `draftSha` / `draftSize`、`publishedSha` / `publishedSize`（`draftHash` / `publishedHash` 不变），`onto_versions.definition` 换成 `definitionSha` / `definitionSize`；对话引擎的 `events.data`、`session_commits.writes`、`actions.result`、旧表 `messages.content` / `data` 单条超过 64 KB 的换成引用 `{"$blob":"<sha>","$size":…,…顶层短字段}`（摘要里留着 `id`、`role`、`type` 之类，按字段查库照常），不超的不动。写入处（`emit`、会话提交、工具结果落 `actions`）同一规则，对象存储暂时写不进去时照旧整条存库；读的地方（事件流、会话回放 / 恢复、运行详情、迁移旧会话等）透明还原。可重复执行；`down` 写回。
- `1758000081000-ClusterState`：多节点就绪（Task 3C）——新表 `rate_windows`（跨节点共享的限流窗口，`server/cluster/ratelimit.ts`），`forms` 加 `ontoSweep`（答卷补写进本体的进度，原来记在进程内）。可重复执行。
- `1758000081100-SessionUploads`：会话附件与首页附件进库——新表 `session_uploads`（替代 `DATA_DIR/uploads/` 下的目录、`index.json` 与文件锁，字节在对象存储）。技能包文件同时改存对象存储（配置里每个文件带 `sha`，不再写 `DATA_DIR/skills/`）。可重复执行。
- `1758000081200-LegacyFilesToBlobs`：把已有的旧文件搬进对象存储——技能配置里缺 `sha` 的文件从 `DATA_DIR/skills/<工作空间>/<技能资产 id>/` 读出、存进对象存储并回填 `sha`；`DATA_DIR/uploads/` 下各会话与 `.pending/<用户>/` 的 `index.json` 记录导入 `session_uploads`（字节存进对象存储）。读不到的文件跳过并记日志，会话已经不在的附件不导入；已有 `sha` / 已在表里的不再处理，可重复执行；旧目录不删，确认无误后可手动清掉。**升级时这条迁移必须在挂着旧 `DATA_DIR` 的环境里跑**（它只读执行迁移那个节点的磁盘）；日志里「读不到跳过」不为 0 时，在挂着旧目录的节点上手动调用 `moveLegacyFiles` 重跑。
- `1758000081300-LandingPageSeo`：落地页 SEO 与分享——`landing_page_versions` 加 `settings`（快照 JSON，下一个迁移搬走）与 `icon32Sha` / `icon180Sha`；已有页面 `settings.seo.title` 补成页面名称（有标题的不改）。可重复执行。
- `1758000081400-LandingPageSeoBlobs`：版本的 SEO 快照搬进对象存储（`settings` → `settingsSha` + `settingsSize`，搬完删旧列）；发布过但没有快照的版本按页面现在的设置补一份（老页面不会一律显示「有没发布的修改」）。可重复执行。
- `1758000081500-PlanContent`：企划草稿搬进对象存储（`plans.draft` → `draftSha` + `draftSize`，核对每个 sha 都在存储里才删旧列）；删掉 `plan_versions`（不做「存为版本」，修订在 `module_revisions`）；新表 `plan_candidates`（每份企划每一幕最多一份待采用候选：`contentSha` 正文、`baseRev`、`baseKey`、`hash`、`inputDigest`、`label`、`trigger`、`prompt`、`sessionId`、`createdBy`、`createdAt`；主键 `(planId, act)`，索引 `idx_plan_candidates_ws`）。可重复执行。
- `1758000081600-RevisionRestoredFrom`：`module_revisions` 加 `restoredFrom`（可空整数）：这一笔是「回到第 N 笔之前」写出来的（撤回 / 重做），企划编辑器沿这条链找撤回与重做的目标。可重复执行。
- `1758000081700-PlanHandoffs`：`plans` 加 `handoffs`（文本，默认 `[]`）：企划做过的页面 `[{ pageId, planRev, at, act }]`。「做成页面」按整格条件更新这一列、进度记成 done，不动 `draftRev`（打开着的企划编辑器不会因此撞 409）；读企划时合进 `draft.handoffs`，草稿正文里不再存。可重复执行。
- `1758000081800-FontAssets`：字体（设计 2026-11-19 §7）——`asset_files` 加 `font`（字体资产的元信息 JSON：家族名、字重、样式、字形数、格式；上传时解析）；`landing_page_versions` 加 `fonts`（这一版发布产物带的字体清单 JSON `[{ src, file, subset, bytes }]`：发布时子集化的 WOFF2 或回退的整字体，字节在对象存储，保留期按这一列认引用；只在为空时条件写）。可重复执行。
- `1758000081900-PtengineProfiles`：Ptengine 档案（设计 2026-11-19 §14、§15）——新表 `ptengine_profiles`（资产类型 `ptengine_profile` 的明细，`id` = 资产 id）：`sid`、`area`（登录账号的区域，决定追踪代码域）、连接账号（`accountId` / `accountUid` / `accountEmail`）、`timeZone`、`domains`（Ptengine 那边登记的采集域名 JSON，只读）、`status`（connected / reconnect）与 `statusReason`、`secret`（档案连接凭证：主密钥加密的 Ptengine JWT；密码从不落库）、`tokenVer`（每换一次凭证 +1，续期与重新连接按它条件更新）、`tokenIssuedAt` / `tokenExpiresAt`、`renewingUntil`（续期认领租约，多节点只一个节点去换）、导入与最近连接的人和时间；唯一索引 `uq_ptengine_profiles_sid (workspaceId, sid)`（同一工作空间同一档案只导入一次），索引 `idx_ptengine_profiles_renew`。可重复执行。
- `1758000082000-Domains`：客户自定义域名（设计 2026-11-22-domains §3.2）——新表 `domains`（资产类型 `domain` 的明细，`id` = 资产 id，资产名 = 主机名）与 `domain_claims`（通过所有权验证的主机名认领，`host` 主键：谁先证明所有权谁得到）；`landing_pages` 加 `domainId` / `path`（发到客户域名时的域名与规范化路径，NULL = Kumi 默认地址）与唯一索引 `uq_landing_pages_domain_path (domainId, path)`（NULL 互不相等，没发到域名的页面不冲突）；`landing_page_versions` 加 `publishedAt`（最近一次发布这一版的时间，之前发布的为 NULL）。第 1 期整改（未上线，直接改本迁移）：`domains` 建表即带 `verifySince`、`profileAssignedVia` / `profileAssignedAt` / `profileAssignedBy`、`autoProfileId` / `autoAssignedAt`、`ptengineRegisteredAt`、`redirectHost`、`notFoundPageId`、`cfValidation`。可重复执行。
- `1758000082100-DomainsPtengineReg`：Ptengine 采集登记的 24 小时提醒（计划 Task 6）——`domains` 加 `ptengineRegAt`（`ptengineReg` 最近一次变化的时间）与 `ptengineRemindedAt`（`needs_action` 的提醒发过的时间：条件更新 `WHERE ptengineRemindedAt IS NULL` 抢到的那一路才发，多节点只发一次）。可重复执行。
- `1758000082200-PtengineProfilesV5`：新版分析开通情况（计划 Task 10、检查点 CP-5）——`ptengine_profiles` 加 `v5Status`（enabled / not_enabled；null = 还没探测过）与 `v5CheckedAt`（最近一次只读探测的时间）。导入后的初始化与「重新检查」写回。可重复执行。
- `1758000082300-LandingPageVersionNoIndex`：`landing_page_versions` 加 `noIndex`（0 / 1：这一版的 SEO 快照关闭了搜索引擎收录；发布时从快照抄进版本行，客户域名路径表同步一条查询读出，sitemap 跳过它）。可重复执行。
- `1758000082450-PtengineDomainsReadAt`：档案采集域名的读取时间（整改 A6）——`ptengine_profiles` 加 `domainsReadAt`（这份采集域名是什么时候开始从 Ptengine 读的）。唯一写口 `setProfileDomains`（`server/integrations/ptengine/profiles.ts`）只收读得更晚的一份，在同一事务里重算档案下域名的 Ptengine 登记状态；按旧列表算的结论（读取时间对不上）写不进。可重复执行。
- `1758000082500-LandingPageBlocks`：落地页的区块与 Ptengine 区块配置（计划 Task 12 与评审修正、检查点 CP-4）——`landing_page_versions` 加 `blocksSha`（这一版的区块清单 `{ v: 1, blocks: [{ id, name, selector, section }] }` 在对象存储里的 sha，没有区块为 NULL；保留期按它认引用）；新表 `landing_page_block_configs`（一页一行，`pageId` 主键）：`version`、`profileAssetId` / `sid`、`url`、`inputSha`（档案、地址、版本、区块清单、页面名的摘要：没变且已有结论时不重新测量）、`configSha`（配置快照，对象存储：开关关着时只有区块清单，写入时多各设备每块的 yStart / yEnd）、`blocks`、`status`（computed 开关关着只算了区块 / written Ptengine page_block_config 里有这份配置 / conflict 地址上已有别人配的区块、等人接管 / denied 发布人不是编辑者或对档案没有 edit / reconnect / failed 最终失败，含 measure_unavailable）、`reason`、`requestedBy`（以谁的身份写）、`writtenAt`（在当前档案 + 地址上写成的时间；换了档案 / 地址就清掉、旧地址排 `lp_block_cleanup`）、`writtenVersion` / `writtenConfigSha`（Ptengine 里现在放着的是哪一版、哪份配置快照；之后的 denied / reconnect / conflict 等结论不动它们，覆盖前据此冻结上一版的区块数据）、`takeoverBy` / `takeoverAt`（接管冲突配置的人与时间）、`updatedAt`。页面不在绑了档案的客户域名上时没有这一行；彻底删除页面时随行删（写过的地址排清理）。可重复执行。
- `1758000082700-LandingPageBlockMetrics`：冻结的区块数据（计划 Task 13；`server/landing-pages/block-metrics.ts` `freezeVersionMetrics`）——`landing_page_versions` 加 `blockMetricsSha`：这一版的区块数据（PC / 手机各块的曝光、曝光率、停留、流失；`shared/landing-pages/block-metrics.ts` `FrozenBlockMetrics`）在对象存储里的 sha。Ptengine 按当前区块配置的坐标现算区块数据，改版写入新配置后就算不出上一版的了，所以覆盖前冻结一份供「与上一版对比」；冻结按「版本 + 这段在线起点（`since` = 当时的 `publishedAt`）」认，回滚后再上线重新冻结覆盖；带档案的转化目标（最多 20 个，Kumi 表单提交在前）存原始计数（曝光、流失、反推的设备浏览数、各目标次数与比率）；冻结不了时 JSON 里记 `unavailable` 原因（`reconnect` 不算定论，连上后再冻结；暂时性错误到上限记 `transient_exhausted`）；那一版在线时没写过区块配置为 NULL。保留期按它认引用。同一迁移加 `liveUrl`：这一版最近一次上线的地址（与 `publishedAt` 同时写；`publishedAt` 只在线上版本真的换了时更新，原样再发布不重置）。可重复执行。
- `1758000082800-LandingPageBlockKeep`：区块配置冲突时「保留」（计划 2026-11-22-ptengine-native Task 14）——`landing_page_block_configs` 加 `keptBy` / `keptAt`：地址上已有不是 Kumi 写的区块配置时，选了保留它的人与时间（记在服务端，全团队、各设备同一个结论）；保留期间发布不再测量、不写入（`server/landing-pages/blocks.ts` `runBlockConfig`），可随时改为接管（接管、写成、换地址 / 档案时清掉）。列已在就跳过，可重复执行。
- `1758000083100-RevisionOrigin`：`module_revisions` 加 `origin`（可空，≤ 160）：这一笔来自哪条建议（区块数据建议 `lpbs:<调用号>:<建议编号>`，计划 Task 16）。采用那一笔与撤回它的那一笔记同一个，对话里的建议卡据此显示「已采用 / 已撤回」。可重复执行。
- `1758000083500-AbTests`：A/B 测试（计划 2026-11-22-ptengine-native Task 19，设计 §4.5）——新表 `ab_tests`（资产类型 `ab_test` 的明细，`id` = 资产 id，资产名 = 测试名）：`pageId`（来源落地页）、`activePageId`（只在没结束、也不在回收站时等于 `pageId`，唯一索引 `uq_ab_tests_active`：同一页同时只有一个没结束的测试，检查点 CP-11）、`profileAssetId` / `sid` / `engageVersion`（v5 / v4，建测试时按前提检查定下、之后不变）、`engageId`（Ptengine 体验记录编号，发布后才有）、`status`（draft / publishing / running / promoting / promoted / kept / stopped）与 `stage` / `error`（进行中的阶段与最近一次错误 JSON）、`variantDraftSha` / `variantDraftSize`（版本 B 草稿在对象存储）与 `variantDraftRev`（版本 B 的修订号，条件写）、`baseVersion`（建测试时页面线上的版本）、`settings`（设置 JSON，没有受众）、`idemKey`（发布的幂等键，唯一 `uq_ab_tests_idem`）、`planId` / `origin`（来源企划、来源建议）、`createdBy` / `createdAt` / `updatedAt` / `publishedAt` / `endedAt`；索引 `idx_ab_tests_page (workspaceId, pageId)`。可重复执行。
- `1758000083900-AbTestsRunning`：A/B 测试进行中（计划 2026-11-22-ptengine-native Task 23）——`ab_tests` 加 `conclusion`（测试结论 JSON：停止时可选记「未判出胜者」，Task 24 推全 / 保留原版记谁胜出）与 `variantBlocksSha`（版本 B 在 Ptengine 里的区块配置快照，对象存储哈希，保留期认引用；区块成绩按版本切时把版本 B 的块名对回 data-pt-block）、`wonAt`（第一次判出胜者的时间，之后不清掉：判出胜者的提醒按它对每个测试只发一次）与 `rebases`（测试期间原版发布过的新版本 JSON `[{ from, to, at }]`，报告与本体标注「测试期间原版发布过第 N 版」）。可重复执行。
- `1758000084300-AbTestsPromote`：A/B 测试收尾（计划 2026-11-22-ptengine-native Task 24）——`ab_tests` 加 `promotedVersion`（推全时版本 B 写成的页面版本：去重样式只跟着这一版、撤回推全时核对线上仍是它）与 `undoneAt`（撤回推全完成的时间：页面回到原版，测试不会重新开始）。`conclusion` 里多 `record`（写进本体的背景记录 `AbLearning`，`find_context` 的一个来源）。只写 sqlite 与 pg，可重复执行。
- `1758000085100-OnsiteMessages`：站内触达（计划 2026-11-22-ptengine-native Task 26，设计 §9）——新表 `onsite_messages`（资产类型 `onsite_message` 的明细，`id` = 资产 id）：`profileAssetId` / `sid`（所属档案，属于且只属于一个，建草稿时由页面所在域名或客户站网址推出、之后不变）、`engageId` / `engageVersion`（v4 / v5，第一次发布时才有）、`form`（popup / sticky_bar）、`status`（draft / publishing / scheduled / live / updating / stopped，条件写）与 `stage` / `error`（进行中的阶段与最近一次错误 JSON）、`start`（segment / persona / sentence）、`brief`（一句话）、`audience`（人群 JSON：来源 + 引用）、`personaRef`（企划画像 JSON `{ planId, name }`）、`pageRefs`（投放的 Kumi 页 JSON 数组）、`siteUrl` / `siteCheck` / `siteCheckedAt`（客户站网址与追踪代码检测 found / missing / manual，Task 28 写）、`rules`（投放规则 JSON，Task 28）、`creativeSha` / `creativeRev`（创意在对象存储与修订号，Task 27；0 = 还没有）、`publishedRev`（已投放的修订号）、`idemKey`（发布的幂等键，唯一 `uq_onsite_messages_idem`，Task 29）、`createdBy` / `createdAt` / `updatedAt` / `publishedAt` / `stoppedAt`；索引 `idx_onsite_messages_profile (workspaceId, profileAssetId)`、`idx_onsite_messages_status (workspaceId, status)`。只写 sqlite 与 pg，可重复执行。
- `1758000085500-OnsitePublish`：站内触达的发布、更新投放、停止（计划 2026-11-22-ptengine-native Task 29）——`onsite_messages` 加 `publishedSpec`（最近一次写进 Ptengine 并生效的内容：比对用的关键字段、人群、规则、创意修订号、文案、带页面事件触发脚本的页；几 KB，信封只记哈希）、`publishedInputSha`（那一次写进 Ptengine 的完整内容在对象存储里的哈希：放弃一次没做完的更新时把 Ptengine 原样恢复；保留期按这一列登记）、`drift`（同步时发现在 Ptengine 里被改过的字段 `{ fields, at }`）、`syncedAt`（最近一次同步时间）。列已在就跳过，可重复执行。
- `1758000085900-OnsiteReport`：站内触达的数据、结论与回流（计划 2026-11-22-ptengine-native Task 31）——`onsite_messages` 加 `learnings`（记下的结论 JSON 数组：停止时或手动记，那一刻的数冻结 + 一句话 + 人群 / 画像 / 页面；一条最多 20 条，`find_context` 的来源 `onsite.conclusion`）、`quietAt`（「24 小时没有曝光」第一次判出的时间，条件写只记一次；早于这一轮 `publishedAt` 的不算）、`recentStats`（「近 7 天」三项，日成绩同步时按数据页签「近 7 天」同一口径算好，资产库专用列读它）、`insights`（AI 解读的最近一次：建议、依据、每条的状态，采用时从这里取）。列已在就跳过，可重复执行。
- `1758000085950-OnsiteOrigin`：`onsite_messages` 加 `origin`（可空 JSON `{ kind: today_proposal, signal, key, product, handle, ontologyId }`：「今天」方案卡「生成草稿」建的记下按哪张卡、哪件商品；投放中商品卖完时「今天」提醒停掉；复制为新草稿不带）。列已在就跳过，可重复执行。
- `1758000086200-OnsiteAbTest`：`onsite_messages` 加 `abStartedAt`（这一轮可选 A/B 开始生效的时刻：开着 A/B 的发布 / 更新投放做完时写，换方式 / 换版本时重算，结束 A/B 后清空；报告的日期范围与天数按它）、`abWonAt`（这一轮第一次判出胜者的时刻，条件写只记一次，本体「A/B 判出胜者时间」与「判出胜者」提醒按它只发一次）、`abEnd`（正在结束 A/B 时人确认的那一份 JSON `{ keep, learning }`：留下哪一版、确认那一刻冻结的结论；后台步骤与重试按它做，做完 / 放弃 / 停止后清空）（计划 2026-11-22-ptengine-native Task 32）。列已在就跳过，可重复执行。

**评估**

- `1758000025000-AgentEval`：`asset_evalsets`、`eval_runs`、`eval_results`（逐条结果，兼作队列）、`eval_policies`。
- `1758000028600-EvalRunsList`：索引 `idx_eval_runs_ws_created (workspaceId, createdAt)`。
- `1758000031000-EvalUiStats`：`eval_results.uiStats`（这次运行实际出的界面 `{ signals, cards, verified, degraded }`；质量页按天算「卡片数字有出处的比例」只读这一列）。
- `1758000038000-EvalDefaultSet`：`eval_policies.defaultSetId`（新建 Agent 时起草生成的用例所在的评估集）。

**本体与自动化**

- `1758000039000-Ontology`：本体的 13 张表，见 §5「本体的表」。
- `1758000040000-OntologyP1`：`scheduled_jobs`、`onto_owners`、`onto_rules`、`onto_rule_states`、`onto_rule_runs`、`onto_gaps`、`onto_aliases`（见 §5「自动规则、负责人与改进建议的表」）；`actions.detached`（脱离会话、等人处理的动作，例如自动规则准备好的）与 `actions.expiresAt`，索引 `idx_actions_detached`；`memberships.ruleMail`（自动规则每日汇总邮件的个人开关，默认 1）。
- `1758000060000-Automations`：`automations`、`automation_runs`，见 §5「自动化的表」。
- `1758000064500-RuleTitleRepair`：只修数据：去掉 `onto_rules.title` 开头被截断留下的「两位数字 + 检查 + 冒号」。
- `1758000075700-OntologyLabels`：`onto_versions.labels`（发布后由模型生成的多语言叫法 JSON `{ langs, at, items, src }`，`server/ontology/name-labels.ts`；没生成过是 NULL）。

**账号、计费与个性化**

- `1758000050000-Billing`：计费的 9 张表，见 §5「计费的表」；`users.emailVerifiedAt`；`runs.cacheReadTokens`、`cacheWriteTokens`、`credits`。给每个已有工作空间补一行「内部」套餐的订阅与一行余额（不计费、不设限）。
- `1758000051000-EmailVerifications`：`email_verifications`（验证链接：令牌是「id.密文」，只存 `tokenHash`，绑定发出时的邮箱，24 小时过期，用过即作废）。
- `1758000052000-SandboxPlatformOnly`：执行服务只留平台托管（[SANDBOX.md](SANDBOX.md)）：删表 `session_sandboxes`、删列 `workspaces.secret`，从 `workspaces.settings` 去掉 `sandboxMode` / `sandboxUrl` / `e2bTemplate`；`down` 只建回空表空列。
- `1758000056000-PersonalMemory`：`user_memories`、`session_digests`、`memberships.memoryOn / chatRefOn`，见 §5「个人记忆的表」。
- `1758000059050-UsageMeterKey`：`usage_events.meterKey` 与唯一索引 `uq_usage_events_meter_key`（计费幂等键，见 §5「计费的表」）。
- `1758000074400-MemoryStructure`：`user_memories.kind`（preference / definition / format_rule / fact）与 `structure`（JSON `{ term?, aliases?, rule? }`）。

**首页、连接与 MCP**

- `1758000070000-McpServer`：Kumi 作为 MCP 服务端的 6 张表与 `sessions.source`，见 §5「MCP 服务端的表」。
- `1758000071500-HomeToday`、`1758000072500-HomeTodayGaps`：`home_today` 及其 `gaps` 列，见 §5。
- `1758000073200-IntegrationUsage`：`integration_usage`（系统集成最近一次成功取数）。
- `1758000073600-McpHealth`：`mcp_health`（MCP 连接最近一次连不上）。
- `1758000075200-QualityDaily`：`quality_daily`（质量把关按天的计数）。
- `1758000076000-SkillEnv`：`skill_env_values`、`skill_env_consents`，见 §5「技能环境变量的表」。
- `1758000077300-Onboarding`：`onboarding`，见 §5「对话式上手的表」。
- `1758000077500-BillingGlobalOnly`：删 `billing_subscriptions.region`、`billing_subscriptions.previous`（只有一套部署后没有区域；线下付款不再「先开通、没到账回退」）。

**新加表要在删除工作空间里归类**（`server/workspace-delete.ts`）：删除工作空间按实体元数据逐张删——带 `workspaceId` 列的按列删（`RETAINED` 里的保留并写明理由，目前只有 `trial_claims`）；没有 `workspaceId` 的要写进 `VIA_PARENT`（经哪张父表的哪一列找到）或 `NOT_WORKSPACE_DATA`（不属于任何工作空间）。`tests/workspace-delete.test.ts` 检查每张表都归了类，并给每张表造数据核对「删的工作空间一行不剩、另一个一行不动」。平台级审计记在 `audit` 表 `workspaceId = "_platform"` 的行里。

### 迁移清单核对（Ptengine 原生接入，2026-11-24）

Ptengine 原生接入（计划 `docs/superpowers/plans/2026-11-22-ptengine-native.md`）新增 17 个迁移，号段 `1758000082000` – `1758000086200`，全部接在 main 最后一个迁移 `1758000081900-PtengineProfiles` 之后：

| 迁移 | 新表 | 新列 |
|---|---|---|
| `1758000082000-Domains` | `domains`、`domain_claims` | `landing_pages.domainId` / `path`、`landing_page_versions.publishedAt` |
| `1758000082100-DomainsPtengineReg` | — | `domains.ptengineRegAt` / `ptengineRemindedAt` |
| `1758000082200-PtengineProfilesV5` | — | `ptengine_profiles.v5Status` / `v5CheckedAt` |
| `1758000082300-LandingPageVersionNoIndex` | — | `landing_page_versions.noIndex` |
| `1758000082450-PtengineDomainsReadAt` | — | `ptengine_profiles.domainsReadAt` |
| `1758000082500-LandingPageBlocks` | `landing_page_block_configs` | `landing_page_versions.blocksSha` |
| `1758000082700-LandingPageBlockMetrics` | — | `landing_page_versions.blockMetricsSha` / `liveUrl` |
| `1758000082800-LandingPageBlockKeep` | — | `landing_page_block_configs.keptBy` / `keptAt` |
| `1758000083100-RevisionOrigin` | — | `module_revisions.origin` |
| `1758000083500-AbTests` | `ab_tests` | — |
| `1758000083900-AbTestsRunning` | — | `ab_tests.conclusion` / `variantBlocksSha` / `wonAt` / `rebases` |
| `1758000084300-AbTestsPromote` | — | `ab_tests.promotedVersion` / `undoneAt` |
| `1758000085100-OnsiteMessages` | `onsite_messages` | — |
| `1758000085500-OnsitePublish` | — | `onsite_messages.publishedSpec` / `publishedInputSha` / `drift` / `syncedAt` |
| `1758000085900-OnsiteReport` | — | `onsite_messages.learnings` / `quietAt` / `recentStats` / `insights` |
| `1758000085950-OnsiteOrigin` | — | `onsite_messages.origin` |
| `1758000086200-OnsiteAbTest` | — | `onsite_messages.abStartedAt` / `abWonAt` / `abEnd` |

核对结论：

- **登记**：17 个都在 `server/db/data-source.ts` 显式 `import`，并按时间戳顺序接在 `migrations` 数组末尾（`import` 语句的先后不影响执行顺序，执行按数组）；文件、`import`、数组三处一一对应，没有漏登记、没有重复。
- **号段**：迁移文件名时间戳全库唯一；与 main（最大 `1758000081900`）不撞。号段内有空号（如 82400、82600），时间戳只要求递增、不要求连续。
- **方言**：每个迁移都按 `q.connection.options.type` 区分 sqlite（`better-sqlite3`：`sqlite_master` / `PRAGMA table_info`、毫秒列 `INTEGER`）与 pg（`hasTable` / `getTable`、毫秒列 `BIGINT`），两种都有实现；建表前查存在、加列前查列、索引 `IF NOT EXISTS`，可重复执行。不写 MySQL。
- **表数**：新增 5 张表（`domains`、`domain_claims`、`landing_page_block_configs`、`ab_tests`、`onsite_messages`），`tests/db-entities.test.ts` 断言 `buildEntities(...)` 从 129 → 134，与 `server/db/entities.ts` 一致；5 张都带 `workspaceId`，删除工作空间时按列删。

### 存量 sqlite 升级注意事项

只有当 `showMigrations()` 判断确实有待执行的迁移时，`initDb()` 才会在跑迁移之前对 sqlite
库做一次备份；没有待跑迁移的库完全跳过。全新安装（本次启动前库文件还不存在）同样不备份。
备份文件与库文件一样收紧为 `0600`（它是库的完整副本，含加密后的 secret）。

备份路径按**待跑的迁移**决定（`server/db/config.ts` 的 `migrationBackupPath`），一次迁移
一份快照，后来的迁移**永远不覆盖**前一次迁移留下的备份：

- 待跑迁移里有 `1758000001000-MessageAuditSeq`：`${database}.pre-seq.bak`；
- 否则取第一个待跑迁移：`${database}.pre-<时间戳>-<迁移名>.bak`，例如
  `kumi.sqlite.pre-1758000002000-InterruptedEffects.bak`。

备份用 `VACUUM INTO` 做快照：先写到同目录下的 `<备份路径>.tmp`，成功后 `renameSync` 原地替换为最终备份文件——
同一文件系统内的 rename 是原子操作，`VACUUM INTO` 半路失败或进程被杀掉，旧备份都不会丢。
`VACUUM INTO` 是内部一致的完整快照（含 WAL 里已提交但未 checkpoint 的数据），不需要独占锁。
备份失败会直接抛错拒绝迁移，不会在没有备份的前提下改库。同一个迁移重试时目标文件相同，按上面的方式原子替换。
备份文件不会自动清理，确认升级无误后可以自行删除。

### 从 sqlite 迁到本地 pg

`scripts/sqlite-to-pg.mjs` 把一个 sqlite 库整库拷进一个**空的** pg 库：目标库任何业务表有数据就拒绝；先用 Kumi 自己的迁移建表
（`initDb()`，与正常启动同一条路径），再把两边都有的表逐表拷贝（每表一个事务、加载期间 `session_replication_role = replica` 关掉外键触发器，
按 pg 列类型转换：`0/1` → boolean，整数按 BigInt 读不丢精度，JSON / 正文原样文本，主键原样保留），然后把自增序列
（`events.id`、`audit.seq`、`messages.seq`、`onto_object_versions.id`）对齐到 `max + 1`，最后逐表核对行数，不一致或有 pg 里缺的表 / 列就以非零退出。
源库只读打开。需要超级用户（关外键触发器），本地 Docker 的 `postgres` 用户即可。450 MB、21.7 万行的库约 30 秒。

```bash
# 1. 停掉正在用这个 sqlite 的服务（停机后再拷，切换期间不会有新写入丢掉）
# 2. 建一个新的空库（不要用测试库 kumi，测试会清空它）
docker exec pi-studio-pg psql -U postgres -c "CREATE DATABASE kumi_local"
# 3. 拷贝
node --import tsx scripts/sqlite-to-pg.mjs --from data/kumi.sqlite \
  --to postgres://postgres:postgres@127.0.0.1:5433/kumi_local
# 4. .env 里加上（DATA_DIR 不变：密钥、文件资产、上传仍在 ./data）
DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5433/kumi_local
# 5. 重新启动服务
```

服务还在运行时只能拷在线备份：`sqlite3 data/kumi.sqlite ".backup /tmp/kumi-copy.sqlite"` 再 `--from /tmp/kumi-copy.sqlite`（备份之后的写入不在里面，适合试跑）。

回滚：把 `.env` 里的 `DATABASE_URL` 注释掉再重启，就回到 `data/kumi.sqlite`——脚本不改 sqlite 文件；但切到 pg 之后产生的数据只在 pg 里，不会回到 sqlite。

## 3. 并发与锁语义

- **sqlite**：全部数据库访问在进程内串行化（`better-sqlite3` 只有一个连接 / 一个
  `queryRunner`）。`tx()` 事务持有一把进程内互斥锁贯穿整个事务，事务外的单条语句也排
  同一把锁。等锁超过 `DB_LOCK_WARN_MS`（默认 5000ms，仅供测试 / 排障调整）会打印一次
  `console.error`，附等待方与当前持有方的调用栈，只记日志不抛错。
- **隐式事务在 sqlite 上被拒绝**：TypeORM 的 `repo().save()` / `remove()` /
  `softRemove()` 等方法会在没有显式事务时自己开一个隐式事务；sqlite 下这类调用不在
  `tx()` 里会直接报错（"sqlite 下禁止在 tx() 之外开启事务"）。需要写操作的地方要么显式
  `tx(m => …)`，要么传 `{ transaction: false }`。
- **`tx()` 回调里只允许数据库调用**，不能 `await` 网络请求、文件读写、定时器等任何非
  数据库的异步操作。sqlite 下事务体内多等一毫秒，全站所有数据库访问就多排队一毫秒；
  pg 下同样会长时间占住连接与行锁。需要外部调用的，放到事务之前算好、或提交之后再做。
- **pg** 没有这把进程内锁，并发由数据库自身的连接池与隔离级别兜底；`tx()` 支持
  `{ serializable: true }` 用 `SERIALIZABLE` 隔离级别开事务，供少数「先查后写、且没有唯一
  约束可以裁决冲突」的场景使用，冲突方以 `isSerializationFailure()` 识别错误后由调用方重试。
- **条件更新代替锁**：多实例只处理一次的写入用「`WHERE version = ?` / `WHERE state = 旧值`，影响 0 行就放弃」，两种数据库都按改了的行数判断（`session_digests`、`onboarding`、`credit_balances` 等）；首次建行用 `INSERT … ON CONFLICT DO NOTHING`（`orIgnore`）。

### 多实例的前提（pg）

sqlite 只能一个进程（单连接）。pg 下可以多个应用实例连同一个数据库，前提与机制见
[ARCHITECTURE.md](ARCHITECTURE.md)「多实例部署」：每个实例设 `INSTANCE_ID`、共享 `DATA_DIR` 卷。
数据库层面涉及的几点：

- **启动接管按实例范围**（`server/engine/recovery.ts`）：只处理 `runs.instanceId` 是本实例的、
  为空的、或 `heartbeatAt` 超过 `INSTANCE_STALE_MS` 的运行，先拿会话所有权（`session_owners`）再接着跑；
  别的实例租约有效的会话、心跳新鲜的运行、它们占的会话锁与待批审批一律不动。滚动发布可行。
- **跨实例协调靠表**：审批决策写 `actions` 行由驱动实例轮询；插话 / 停止写 `run_commands`；
  排队的运行（`runs.status = queued`）由任意实例认领；定时任务由 `scheduled_jobs` 的认领索引分配。
  会话正文在 `session_meta` / `session_commits`（每次提交一行，`(sessionId, seq)` 主键）。谁能写由
  `session_owners` 的租约决定：每次提交在同一个事务里按 `(sessionId, ownerInstance, epoch)` 条件更新租约行，
  影响 0 行就拒绝（fencing），被接管的旧所有者的提交一律被拒；释放只把 `leaseUntil` 清零、不删行，`epoch` 永不回退。
  主键本身也是一道闸，落后的写入撞主键失败、不会破坏日志。
- **跨节点共享的限流**：表单匿名提交、落地页信标、Kumi MCP 服务端的计数在 `rate_windows`（`server/cluster/ratelimit.ts`）：
  一个键一行（`id` = 键，`n` = 窗口内次数，`resetAt` = 窗口结束），`INSERT … ON CONFLICT DO UPDATE … RETURNING` 一条语句开窗或 +1，
  并发安全；过期行由各节点顺手删（按 `idx_rate_windows_reset`）。
- **跨节点缓存失效**：pg 的 `LISTEN/NOTIFY`（频道 `kumi_invalidate`，`server/cluster/invalidate.ts`），每个节点一条单独的长连接；事务里发起的通知排在事务落定之后。
- **仍按实例计的**：进程内的运行表 `harnessRuns`（每个实例的运行名额）。API Key、登录、改密码、OAuth、应用能力调用等的限流与失败计数也在 `rate_windows`（`peekRate` 只读看一眼、失败计一次、成功 `clearRate` 清零）。
- **没有目录锁**：sqlite 不要在同一个 `DATA_DIR` 上起两个进程；pg 多实例靠 `INSTANCE_ID` 区分实例
  （不设时缺省值存在 `DATA_DIR/.instance-id`，共享卷时会撞，生产多实例必须设）。

## 4. 测试

三条命令，脚本已内置各自需要的环境变量：

```bash
npm test          # sqlite，全量
npm run test:pg   # postgres，全量（TEST_DB=pg DB_SMOKE=1 --test-concurrency=1，脚本内置）
npm run test:all  # 依次跑完上面两条
```

`test:pg` 连接的是本项目专用的测试容器 `kumi-pg`（映射到本机 5433），**不会**碰 5432；`TEST_PG_URL` 可改目标库
（`tests/helpers/db.ts`）。sqlite-only 的用例（比如验证 `VACUUM INTO` 备份、进程内锁看门狗）在 pg 套件下跳过，
只在 pg 下有意义的多实例用例在 sqlite 下跳过。手工的 `DB_SMOKE=1 DATABASE_URL=… npx tsx --test …`（不设 `TEST_DB`）会被测试夹具拒绝。

写跨方言稳定的用例（pg 下测试的读和被测代码的写走不同连接，sqlite 上碰巧成立的先后顺序不再成立）：

- **等你真正要读的那个东西**，不等它的前一步。审批钩子先 INSERT `actions`、await 返回后才发
  `approval_required`，事件再排队异步落库——看到 `awaiting_approval` 的行就去读事件，多连接数据库上时有时无。
  `tests/engine-wiring.test.ts` / `engine-approval.test.ts` 的 `waitForAwaitingApproval` 等的是「行 + 它的事件」。
- **不用固定睡眠代替条件**：改成轮询条件、带一个只在真卡住时才触发的上限；「到点之后不应发生某事」才需要让时间流逝。
- **用例里启动的运行要在用例里等它落定**。`engine-wiring` 的 `afterEach` 会停掉遗留运行并让那条用例失败；
  `teardownTestDb` 关库前同样先排空在途运行。文件的 `after` 钩子要停运行时用 `stopInflightRuns()`（requestRunCancel，先记原因），
  不要用裸的 `abortRunCascade`：运行还没登记好时裸中止拦不住，运行随后进入审批一等 30 分钟，文件挂住。
- 要把竞态窗口确定性地打开，可以挂 TypeORM 订阅者（`afterInsert` / `beforeUpdate` 返回一个闸门 Promise，
  TypeORM 会等它），见上述两个文件里的「审批窗口」「确认得快就不发」用例。

老会话（JSONL、旧 `db://` 提交日志、`messages` 表）在每次启动时由 `server/engine/durable/migrate-sessions.ts`
迁成 durable 格式（幂等，sqlite 与 pg 都支持；测试见 `tests/durable-migrate-sessions.test.ts`）。

## 5. 表与方言差异

两种方言的通用写法：时间列是 BIGINT 毫秒（sqlite `INTEGER`）；JSON 与正文列是普通 `text`；数值槽 sqlite `REAL` / pg `DOUBLE PRECISION`；
保留字或易冲突的列名（`when`、`check`、`key`、`interval`、`number`、`by`）迁移里一律加双引号，实体照写列名（TypeORM 生成的 SQL 自带转义）；
唯一冲突用 `isUniqueViolation`（`server/db/data-source.ts`）识别。除少数全局表外，索引都以 `workspaceId` 开头，查询一律带它。

会话列表（`GET /sessions`，`server/engine/session-list.ts`）是 `sessions` 连上会话资产（`assets`），可见性与资产库同一套 SQL 规则
（自己的、授权给我的、所在目录授权给我的、对全员可见的），按 `(updatedAt, id)` 倒序做游标分页；搜索是 `LOWER(name)` / `LOWER(lastPreview)`
的 `LIKE`（转义 `% _ !`）。`lastPreview` 在每次运行开始时写入（最后一次提问的前 200 字）。

### 数据表（应用的结构化数据）怎么在两种数据库上一致

不按表动态建表、不在运行时做 DDL：每行一条 `table_rows`，`value` 是这一行的 JSON；声明为索引 / 唯一的列另外写进固定的槽位列（`t1..t4` 文本、`n1..n4` 数值、`u1` / `u2` 唯一），复合索引 `(tableId, 槽位)` 让等值、范围、排序走索引，唯一由数据库的唯一索引判定（两种数据库的唯一索引都允许多个 NULL）。组合唯一（manifest 表上的 `unique: [["email", "session"]]`）和单列唯一共用 `u1` / `u2` 两个槽位，槽位里存「规范化后的各列值按列名排序」的 sha256 十六进制，任何一列为空时存 NULL；并发的重复写入由 `uq_table_rows_u1/u2` 拒绝，错误按索引名对回是哪个约束（`unique_violation` 带 `details.columns`）。文本槽位与 `key` 是二进制排序（pg `COLLATE "C"`，sqlite 本来就是 BINARY），两种数据库都区分大小写、按码点比较。没有索引的列用各自的 JSON 函数在这张表的行里过滤（`server/engine/tables/query.ts`）：

| | sqlite | postgres |
|---|---|---|
| 文本 | `json_extract(value, '$."c"')` | `(value::jsonb ->> 'c') COLLATE "C"` |
| 数值 | `json_extract(…)` | `(value::jsonb ->> 'c')::double precision` |
| 多选含某项 | `EXISTS (SELECT 1 FROM json_each(value, '$."c"') …)` | `(value::jsonb -> 'c') @> '["x"]'::jsonb` |
| 空 | `json_type(…) IS NULL` | `(value::jsonb -> 'c') IS NULL` |

- 空值不写进 JSON（没有 JSON null），所以「空」在两种数据库上都是 SQL NULL；排序时空值一律排最后（`CASE WHEN e IS NULL THEN 1 ELSE 0 END` 作第一排序键），同值按 `key` 兜底，游标翻页稳定。
- `contains` 是 `LOWER(e) LIKE '%…%' ESCAPE '!'`：拉丁字母不区分大小写；两种数据库的 `LOWER` 在这里只处理 ASCII——带重音的字母、西里尔字母等区分大小写。中日文不受影响。
- 聚合放在子查询里再排序。
- 日期、时间按规范字符串存（`YYYY-MM-DD`、UTC 的 `…T…Z`），字符串顺序就是时间顺序；按月分桶是 `SUBSTR(…, 1, 7)`（UTC）。
- 规模：每表默认 5 万行、每应用每空间默认 20 MB，没有索引的过滤在这个量级内是本表扫描。

**查询引擎参数化**：数据表与本体对象共用 `server/engine/tables/query.ts` 的 where / sort / 游标 / count / 聚合。查哪张表由 `QueryTarget` 给出——主表（别名 `r`）、范围列（数据表 `tableId`；本体 `workspaceId` + `type`）、软删列（本体 `deletedAt IS NULL`）、系统字段到列的映射（数据表 `_id → key`；本体 `_oid → id`、`_key`、`_type`、`_version`、`_createdAt` 等）、属性到槽位列的映射、兜底排序与游标用的唯一列，以及可选的左连（本体按场景左连 `onto_extensions`）。数据表经 `tableTarget(tableId, schema)`，本体经 `objectTarget(workspaceId, type, scenario?)`（`server/ontology/target.ts`）。

### 本体的表（迁移 `1758000039000-Ontology`）

和应用数据表同一个原则：一份迁移建好，运行时不做 DDL。所有类型的对象共用 `onto_objects`，靠以 `workspaceId` 开头的复合索引隔开。

| 表 | 用途 | 唯一索引 | 普通索引 |
|---|---|---|---|
| `asset_ontologies` | 本体资产明细（id = 资产 locator）：`layer`（core / scenario）、`slug`、`draftSha` / `draftSize` 与 `publishedSha` / `publishedSize`（定义 JSON 在对象存储里，资产层读写时透明换算；没发布过时 `publishedSha` 为 NULL）、`v`（0 = 没发布过）、`draftHash` / `publishedHash`、`settings`、`publishedAt` | `uq_asset_ontologies_slug (workspaceId, slug)`；`uq_asset_ontologies_core (workspaceId, coreMarker)`——公共本体行 `coreMarker = 1`、场景为 NULL，每个工作空间只有一个公共本体 | — |
| `onto_versions` | 每次发布 / 自动应用 / 回滚 / 默认口径（`kind`）的不可变快照：定义（`definitionSha` / `definitionSize`，在对象存储，运行时按版本缓存）、哈希、变更清单、各指标口径版本、多语言叫法 `labels` | `uq_onto_versions_v (workspaceId, ontologyId, v)` | — |
| `onto_objects` | 对象。`id` 是确定性的 `_oid`（`VARCHAR(24)`）；`value` 非个人信息属性 JSON、`sealed` 加密原值、`sources` 出处；槽位 `t1..t6`（文本）、`n1..n4`（数值）、`d1` / `d2`（毫秒）、`u1` / `u2`（唯一） | `uq_onto_objects_key (workspaceId, type, key)`、`uq_onto_objects_u1` / `u2 (workspaceId, type, u1 / u2)` | `idx_onto_objects_t1..d2 (workspaceId, type, 槽位)` 共 12 个、`idx_onto_objects_updated`、`idx_onto_objects_expires`、`idx_onto_objects_ontology` |
| `onto_links` | 关系对象：`link`、`fromId`、`toId`、`basis`、`evidence`、软删 `deletedAt` | `uq_onto_links_pair (workspaceId, link, fromId, toId)` | `idx_onto_links_to (workspaceId, link, toId)` |
| `onto_extensions` | 场景对公共本体对象的扩展值，槽位 `t1..t3`、`n1..n2` | `uq_onto_extensions_object (workspaceId, ontologyId, objectId)` | `idx_onto_extensions_t1..n2` |
| `onto_object_versions` | 对象的变更历史，自增主键 | — | `idx_onto_object_versions_object (workspaceId, objectId, version)` |
| `onto_violations` | 验证规则违反；`constraint` 是保留字，列名 `constraintName` | — | `idx_onto_violations_constraint`、`idx_onto_violations_object` |
| `onto_consents` | 个人信息存储同意的每个版本：范围 JSON、当时展示的全文、签署人、撤回时间（`server/ontology/consents.ts`） | `uq_onto_consents_version (workspaceId, version)` | — |
| `onto_sync_runs` | 每次导入 / 同步一行：`source`（上传导入是 `import:…`）、`status`、计数 JSON、调用次数、游标前后、错误（`server/ontology/import.ts` 记导入进度） | — | `idx_onto_sync_runs_source (workspaceId, source, startedAt)` |
| `onto_quarantine` | 转换失败的来源记录（脱敏片段、原因），保留 7 天 | — | `idx_onto_quarantine_source` |
| `onto_identities` / `onto_sync_states` / `onto_suppressions` | 预留给落盘同步（ID 映射、每个来源的同步游标、个人删除后不再同步的标识哈希），目前没有代码读写 | 各一个 `uq_…` | — |

方言说明：`onto_objects.key`、文本槽 `t*`、唯一槽 `u*`、`onto_extensions.t*`、`onto_identities.value`、`onto_suppressions.value` 是二进制排序（同数据表），`A@x.com` 与 `a@x.com` 是两个键。按天 / 周 / 月分桶用整数运算，不用各库的日期函数。唯一索引允许多个 NULL，所以 `u1` / `u2` 为空、场景的 `coreMarker` 为空的行互不冲突。软删的关系再建时撤销软删、不插新行（唯一索引不看 `deletedAt`）。

**本体对象的槽位与写入**：

- 槽位在发布时按 `assignSlots`（`shared/ontology/slots.ts`）分配、已分配的不变：唯一属性与组合唯一占 `u1` / `u2`，index、主键分量、标题属性依次占 `t*`（文本、phone、identifier）、`n*`（数字、布尔存 1 / 0）、`d*`（日期按 UTC 零点、时间按时刻，存毫秒；event 的时间属性固定 `d1`）。组合唯一与数据表一样存 sha256，任一列为空存 NULL。
- 查询时时间槽的比较与排序走毫秒列（条件值先换成毫秒），聚合、按天 / 月分桶仍取 JSON 里的 ISO 文本；没有槽位的属性同数据表走 JSON 函数。
- 写入（`server/ontology/objects.ts`）在事务里：`valueHash`（规范化 JSON 的 sha256）没变就不写；每次真实变更 `version + 1` 并写一条 `onto_object_versions`（`diff` 记 `{ op, changes: { 属性: [旧, 新] } }`）。唯一先查一次给友好错误，并发时由 `uq_onto_objects_u1/u2`、`uq_onto_objects_key` / 主键兜底，错误按索引名对回属性（409 `unique_violation`）；pg 串行化失败 / 死锁自动重试。
- 软删写 `deletedAt` / `deletedReason`，同时清掉 `u1` / `u2`（不挡后来的同值），关系一并软删；同一主键再建时撤销软删、复用这一行，版本接着加。
- 关系（`server/ontology/links.ts`）的基数检查与建关系在 SERIALIZABLE 事务里（pg；sqlite 本来串行），并发冲突重试。
- 配额按工作空间：`ONTOLOGY_MAX_OBJECTS`（默认 2,000,000）、`ONTOLOGY_MAX_LINKS`（默认 4,000,000），软删的行在彻底删除前仍占配额；单个对象 `value` ≤ 16 KB（`server/ontology/quota.ts`）。套餐的上限见 [API.md](API.md)「错误」。
- 保留期（`server/ontology/retention.ts`，`runRetention` 调用）：软删 30 天或 `expiresAt` 到期的对象连同关系、扩展值、历史、违反记录彻底删除；软删 30 天的关系、关闭 30 天的违反记录、7 天的隔离区记录删除；每批 500 个。

### 自动规则、负责人与改进建议的表（迁移 `1758000040000-OntologyP1`）

| 表 | 内容 | 唯一索引 | 其他索引 |
|---|---|---|---|
| `scheduled_jobs` | 通用定时任务（`server/engine/scheduler.ts`）：`kind`（`ontology_rules` / `ontology_daily` / `ontology_mail_digest` / `ontology_compare` / `automation`（`key` = 自动化 id，`payload.slot` = 应到时间）、`lp_daily`（落地页每日数据写进本体，`key` = `<页面 id>:<日期>`）、`lp_onto_rewrite`（域名换档案 / 档案改名后重写本体里的落地页对象，`key` = `domain:<域名 id>` / `profile:<档案 id>`，只改已有的对象）、`heavy`（重计算任务，`key` = 随机 id，`payload` 带入参与结果，超过 64 KB 的转存对象存储）、`domain_check`（客户自定义域名的检测，`key` = 域名 id）、`domain_sync`（边缘 KV 键没写成后的重试，平台级：`workspaceId` = `_platform`、`key` = `k:` + KV 键的哈希，`payload` = `{ key, seq }`；键是 `host:<主机>` 路径表、`alias:<slug>` / `script:<脚本>` 落地页的应用发布地址）、`lp_script_down`（删除域名「全部下线」后给页面的边缘脚本写墓碑，`key` = 页面 id）、`lp_alias_sweep`（工作空间开关应用发布后增删发在客户域名上的页面的 alias 键，`key` = 工作空间 id，payload 带游标）、`domain_reconcile`（路径表每日对账，平台级：`workspaceId` = `_platform`、`key` = `daily`，`payload.report` = 最近一次对账报告：查过的域名数、修过的路径表、孤儿主机名、区里不见了的主机名、分发 Worker 的 EDGE_KV 绑定检查，平台管理「域名健康」读它））、`key`、`nextRunAt`、`status`（idle / running）、认领的 `instanceId` 与心跳、`attempts`、`lastError`、`payload`。`kind = 'quota'`、`status = 'counter'` 的行是按天的额度计数（`attempts` 当计数，`key` = `<名字>@<UTC 日期>`，例如 `rule_checks@…`、`rule_agent:<规则 id>@…`、`automation_runs@…`），不会被认领，两天后清掉 | `uq_scheduled_jobs_key (workspaceId, kind, key)` | `idx_scheduled_jobs_claim (status, nextRunAt)`：全局认领，不以 `workspaceId` 开头 |
| `session_uploads` | 会话附件与首页附件（迁移 `1758000081100-SessionUploads`，`server/engine/uploads.ts`）：`sessionId`（NULL = 首页附件，只属于 `userId`、24 小时没认领由保留期删掉）、`name`、`sandboxName`（沙箱里的文件名，同一会话去重）、`mimeType`、`size`、`sha`（字节在对象存储；保留期回收时算作引用）、`pending`（1 = 待发送）、`seq`（同一组里的上传顺序）、`createdAt`。同一组的「数待发送 + 写入」在一个事务里，pg 另加事务级 advisory lock（多节点不越过 32 个上限） | `id` | `idx_session_uploads_session (workspaceId, sessionId, seq)`、`idx_session_uploads_home (workspaceId, userId, createdAt)` |
| `rate_windows` | 跨节点共享的限流窗口（迁移 `1758000081000-ClusterState`，`server/cluster/ratelimit.ts`）：`id` = 键（`form:…` / `lp:…` / `mcp:…` / `key:…` / `login:…` / `pwd:…` / `oauth:…` / `app:…`，里面是 IP、表单码、页面、授权 id 等）、`n`（窗口内次数）、`resetAt`（窗口结束，毫秒）。不属于任何工作空间，过期行顺手删 | `id` | `idx_rate_windows_reset (resetAt)` |
| `onto_owners` | 平台对象的手动负责人（优先于类型上的 `owner` 规则） | `uq_onto_owners_object (workspaceId, objectId)` | `idx_onto_owners_user` |
| `onto_rules` | 自动规则：`title`、`when` / `then` / `limits`（JSON）、`check`（`daily@HH:mm` / `hourly`）、`status`（active / paused / snoozed / expired）、静默到期、自动执行到期 `expiresAt`、暂停原因、连续失败次数、`followers` / `muted` / `snoozes`（JSON）、`nextCheckAt` / `lastCheckAt` | — | `idx_onto_rules_status`、`idx_onto_rules_creator`、`idx_onto_rules_next` |
| `onto_rule_states` | 规则 × 对象的进出状态（进入、离开、上次触发，用来防抖和判断进入 / 离开） | `uq_onto_rule_states_object (workspaceId, ruleId, objectId)` | — |
| `onto_rule_runs` | 每次检查一行：`status`（ok / skipped / failed / paused / queued）、命中数、触发的对象与动作（JSON；`actions` 每个对象一项 `RuleActionEntry`——准备 / 自动执行 / 评审 / 没做的原因 / 执行前的值 / 撤回——外加请 Agent 分析的 `{ analysis: { runId, agentId } }`）、automation 会话、评审单、错误、花费；每条规则保留最近 30 条 | — | `idx_onto_rule_runs_rule (workspaceId, ruleId, at)` |
| `onto_gaps` | 改进建议：`kind`（resolve_none / resolve_partial / metric_missing / correction / asked）、`key`（`asked` 是整句提问的 sha256，其余是规范化后的词）、叫法 `term`（≤ 80 字；`asked` 为空，不存原话）、次数、提问人（最多 20 个）、`detail`（JSON）、`status`（open / proposed / applied / dismissed）、首次 / 最近出现、`processedAt`（dismissed 后 30 天冷却按它算）、`proposal`、`changeIds` | `uq_onto_gaps_key (workspaceId, ontologyId, kind, key)` | `idx_onto_gaps_status` |
| `onto_aliases` | 对象别名：原文 `alias`、规范化后的 `aliasNorm`、`source`（gap / user）、`gapId` | `uq_onto_aliases_norm (workspaceId, ontologyId, aliasNorm)` | `idx_onto_aliases_object` |

保留期：`onto_rule_runs` 每条规则只留最近 30 条；`onto_gaps` 中 `open` / `dismissed` 且 90 天没再出现的删掉，`asked` 的 `open` 行 30 天没再出现的删掉、补成题的（`applied`）30 天后删掉（`pruneGaps`）；`actions` 中 `detached` 且过期的标 `expired`（`expirePreparedActions`）。

### 自动化的表（迁移 `1758000060000-Automations`）

| 表 | 内容 | 唯一索引 | 其他索引 |
|---|---|---|---|
| `automations` | 按时间的自动化的定义：`id` = 资产 id（资产类型 `automation`：名字、所有者、可见范围、分享在 `assets` / `asset_grants`）、`createdBy`（运行身份，按他当前的权限运行）、`instruction`、`schedule`（JSON：daily / weekly + days / monthly + days，`time` HH:mm）、`timezone`、`recipients`（成员 id 的 JSON）、`saveToLibrary`、`writes`（会不会改投放，只决定确认卡怎么说）、`status`（active / paused / expired）与 `pausedReason`、`failures`、`startsAt` / `endsAt`、`nextRunAt` / `lastRunAt` | — | `idx_automations_ws (workspaceId, createdBy)` |
| `automation_runs` | 每次运行一行：应到时间 `slotAt`（手动运行是点击时间）、`manual`、`status`（queued / running / done / failed / skipped / missed）、automation 会话与运行、`summary`、`recipients`、存进资产库的 `assetId`、`note`（BuildNote JSON）、`missed`（期间错过了几次）、`cost` | `uq_automation_runs_slot (automationId, slotAt)`：同一次到点只跑一次 | `idx_automation_runs_list`、`idx_automation_runs_run` |

### 计费的表（迁移 `1758000050000-Billing`）

单位一律整数（BIGINT，sqlite `INTEGER`）：积分是**毫积分**（1 积分 = 1000），成本是**微美元**（$1 = 1,000,000），账单金额是**最小货币单位**（cent / 円）。禁止浮点累加。JSON 列（`price`、`overrides`、`scheduled`、`previous`、`paymentMethod`、`billingDetails`、`notified`、`lines`、`applies`、`taxInvoice`、`billing_catalog.data`）是大文本。几张平台级表的唯一索引不以 `workspaceId` 开头（下面标「全局」）。

| 表 | 用途 | 唯一索引 / 主键 | 普通索引 |
|---|---|---|---|
| `billing_subscriptions` | 每个工作空间一行订阅：`plan` / `planVersion`、价格快照 `price`、企业合同的权益覆盖 `overrides`、`status`（trialing / active / past_due / canceled）、`interval`、`currency`（USD / JPY）、`seats`、周期、试用 / 取消 / 逾期时间、计划中的变更 `scheduled`、渠道与渠道 id、付款方式摘要、开票信息、`freeMailTrial` | `uq_billing_subscriptions_ws (workspaceId)` | 全局：`idx_billing_subscriptions_status (status, periodEnd)`（`billingTick` 扫）、`idx_billing_subscriptions_ref (subscriptionRef)`（webhook 查） |
| `credit_balances` | 每个工作空间一行余额（毫积分）：本周期起止、`monthly` / `included` / `purchased` / `overdraftLimit` / `usedThisPeriod`、已发的阈值通知 `notified`、暂停 `pausedAt` / `pausedReason`、乐观锁 `version` | 主键 `workspaceId` | — |
| `credit_grants` | 每次发放一批积分（`kind`：period / purchase / trial / grant），`amount` / `remaining`、`expiresAt`、来源账单、原因、操作人 `by` | — | `idx_credit_grants_kind (workspaceId, kind, expiresAt)` |
| `credit_ledger` | 余额的每一次变化（只追加）：`delta`、`bucket`（included / purchased）、`reason`、关联的发放 / 用量、`balanceAfter` | — | `idx_credit_ledger_at (workspaceId, at)` |
| `usage_events` | 每次模型请求 / 每段沙箱分钟（只追加）：`userId`（记在谁名下见 ARCHITECTURE「计费」）、`source`（conversation / app / api / eval / builder / draft / title / sandbox / rule / compare / gap / memory）与 `sourceRef`、运行、Agent、连接与模型、`managed`（是否 Kumi 模型）、四类 tokens（`inputTokens` 是未命中缓存的输入）、分钟、成本（微美元）、毫积分（自带 Key 为 0）、计费幂等键 `meterKey` | 唯一 `uq_usage_events_meter_key (meterKey)`（空值不参与） | `(workspaceId, at)`、`(workspaceId, userId, at)`、`(workspaceId, source, at)`、`(workspaceId, runId)` |
| `model_prices` | 计费用的模型目录价（全局，微美元 / 百万 tokens，带生效时间）：启动时从 `shared/billing/models.ts` 同步，单价变了插新行、不改旧行；用量按发生时的生效价算 | 全局：`uq_model_prices_effective (model, effectiveFrom)` | — |
| `billing_invoices` | Kumi 侧的每一笔应收（Stripe 账单的镜像 + 线下付款通知书）：编号 `number`（`KM-<yyMM>-<4 位>`）、种类、渠道、状态、金额、明细 `lines`、到账后生效的内容 `applies`、线下识别码 `reference`、到期 / 到账时间、渠道 id、托管页 `hostedUrl`、发票登记 `taxInvoice` | 全局：`uq_billing_invoices_number (number)` | `idx_billing_invoices_created (workspaceId, createdAt)`；全局：`idx_billing_invoices_due (status, dueAt)`、`idx_billing_invoices_channel_ref (channelRef)` |
| `trial_claims` | 试用一次的判定键（`email:…`、`domain:…`、`card:…`），插入撞主键 = 已经试用过；删除工作空间时保留 | 主键 `key` | — |
| `billing_catalog` | 价目表（全局）：平台管理员建的套餐 / 积分包版本（`kind` plan / pack、`key`、`version`、`status` draft / active / retired、`data`），覆盖代码默认目录；每个键同一时间只有一个上架版本（上架时条件更新把旧的改成 retired） | 全局：`uq_billing_catalog_version (kind, key, version)` | `idx_billing_catalog_status (kind, status)` |
| `runs`（加列） | `cacheReadTokens` / `cacheWriteTokens`：这次运行（不含子运行）缓存命中 / 写入的输入 tokens，`inputTokens` 不含这两项；`credits`：这次运行扣的毫积分。三列等于这次运行 `usage_events` 之和，运行收尾时写 | — | — |
| `users`（加列） | `emailVerifiedAt`（毫秒，可空）：`PLATFORM_ADMIN_EMAILS` 只认已验证邮箱的账号 | — | — |

**计费幂等键**（`1758000059050-UsageMeterKey`）：运行里正常结束（stop / toolUse / length）的模型响应记 `<runId>:<会话轨道>:g:<哈希>`，压缩请求记 `<runId>:<会话轨道>:cmp:<哈希>`；哈希只取记录里已定的上下文，不含系统消息、时间戳与逐次追加的提醒（`server/engine/durable/generation-params.ts` 的 `meterKeyFor`）。同一个键只记一行、只扣一次——崩溃恢复重放、多实例同时写都不重复扣（`server/billing/meter.ts`）；运行外的调用与出错 / 中止结束的响应为空。

### 个人记忆的表（迁移 `1758000056000-PersonalMemory`）

两张表的 `userId` 外键到 `users(id)`（删用户级联）。

| 表 | 用途 | 主键 | 普通索引 |
|---|---|---|---|
| `user_memories` | 「关于你」：一句话的 `content`（≤ 300 字）、`category`（role / project / preference / routine / other）、来源会话 `sourceSessionId`（对话删了保留）、`origin`（auto / agent / user）、`confidence`（0–100）、`createdAt` / `confirmedAt` / `updatedAt`；写入时声明的结构 `kind`（preference / definition / format_rule / fact，可空）与 `structure`（JSON，可空）；每人每个工作空间最多 200 条 | `id` | `idx_user_memories_owner (workspaceId, userId, confirmedAt)` |
| `session_digests` | 对话摘要与整理进度，一段对话一行：`summary`、`keywords`、整理到的消息时间 `upTo`、条件更新的 `version`、「已更新记忆」提示 `noticeCount` / `noticeAt`；删会话时由清理钩子删 | `sessionId` | `idx_session_digests_owner (workspaceId, userId, updatedAt)` |
| `memberships`（加列） | `memoryOn` / `chatRefOn`（INT，默认 1）：个性化里的两个开关 | — | — |

多实例只处理一次：`UPDATE session_digests SET version = version + 1, … WHERE sessionId = ? AND version = ?`，影响 0 行就放弃。

### 首页「今天」的表（迁移 `1758000071500-HomeToday`）

`server/today/service.ts`。一人一个工作空间一行；工作空间删除时按 `workspaceId` 一起删，成员离开时由成员移除钩子删，90 天没打开首页的行由保留期任务删。

| 表 | 用途 | 主键 | 普通索引 |
|---|---|---|---|
| `home_today` | `items`：后台检测出的候选（`shared/today.ts` `TodayItem[]`，已排序，最多 12 条）；`prefs`：降频与关掉的类（`TodayPrefs`）；`partial`（INT 0/1）：有的检测没取到数据；`gaps`（可空，`1758000072500-HomeTodayGaps`）：没取到的是哪些（`TodayGap[]`）；`computedAt` 最近一次检测（整点增量也算）、`fullAt` 最近一次全量；`seenAt` 最近一次打开首页（只给 14 天内打开过的人检测；最多 10 分钟写一次）；`createdAt` | `(workspaceId, userId)` | `idx_home_today_seen (workspaceId, seenAt)` |

后台任务只改 `items` / `partial` / `gaps` / `computedAt` / `fullAt`，接口只改 `prefs` / `seenAt`（各自按列更新，不整行覆盖），两边并发互不覆盖。第一次打开时用 `INSERT … ON CONFLICT DO NOTHING` 建行。

### 连接健康与质量计数的表

| 表 | 用途 | 主键 | 普通索引 |
|---|---|---|---|
| `integration_usage` | 系统集成最近一次成功取数（`1758000073200-IntegrationUsage`，`server/integrations/usage.ts`）：`integrationId`、`workspaceId`、`lastUsedAt`。调用引擎成功返回时记，同一集成 60 秒内只写一次；删集成时一起删 | `integrationId` | `idx_integration_usage_ws (workspaceId)` |
| `mcp_health` | MCP 连接最近一次连不上（`1758000073600-McpHealth`，`server/mcp-health.ts`）：`mcpId`、`workspaceId`、`problem`（`auth` / `unreachable`）、`reason`（给人看的一句，简体中文原文）、`failedAt`。运行里预连 / 调用、连接测试失败时写；连上、测试通过、OAuth 授权完成时删；同一连接同一状态 60 秒内只写一次；删连接时一起删 | `mcpId` | `idx_mcp_health_ws (workspaceId)` |
| `quality_daily` | 质量把关按天的次数（`1758000075200-QualityDaily`，`server/engine/quality/telemetry.ts`）：`day`（UTC 的 YYYY-MM-DD）、`checkId`（`*` 是查过的回答数）、`action`（checked / hit / log / shadow / miss / failed）、`n`。平台级，不分工作空间、不含原文；内存里攒 15 秒合并写一次 | `(day, checkId, action)` | — |

### 界面配置资产的表（迁移 `1758000076600-UiConfigs`）

`server/ui-config/service.ts`，规则 `shared/ui-config.ts`。资产类型 `ui_config` 的明细表，资产主表一行对一行明细（`assets.locatorId`）；版本沿用 `asset_versions`（在 `VERSIONED_KINDS` 里）。

| 表 | 用途 | 主键 | 普通索引 |
|---|---|---|---|
| `asset_ui_configs` | `workspaceId`；`scope`（`team` 团队默认 / `personal` 个人界面）；`userId`（个人界面的主人，团队默认为空串）；`content`（JSON：团队默认 `{ config, note }`、个人界面 `{ patch, note }`，`note` 是这一版的改动说明）；`noticeAck`（可空：已经提示过的失效项签名，按列更新、不进版本） | `id` | `idx_asset_ui_configs_owner (workspaceId, scope, userId)` |

按 `(workspaceId, scope, userId)` 找明细，再取没进回收站的那份资产（同一个人有几份时取最新建的）。删工作空间、资产彻底删除时随资产的清理一起删（明细表在 `server/assets/codecs.ts` 的 `DETAIL_TABLE` 里）。

### 官方模块的表（迁移 `1758000080000` – `1758000080700`）

表单（`server/forms/`）、落地页与组件（`server/landing-pages/`）、编辑层（`server/modules/`），说明见 [MODULES.md](MODULES.md)。资产主表各一行（`form` / `landing_page` 明细为 null、业务数据在自有表；`lp_component` 的明细是 `lp_components`），所有表都带 `workspaceId`，删除工作空间时按列删；资产彻底删除时由资产钩子清业务表。大内容（草稿、版本、快照、组件代码）不在表里：存在对象存储（键 `<workspaceId>/<sha>`），表里只有 `…Sha` 与 `…Size`；写入先存内容、再条件更新 sha，读的时候按 sha 取（进程内缓存），没人引用的由保留期回收。

| 表 | 用途 | 主键 / 唯一 | 普通索引 |
|---|---|---|---|
| `forms` | `id` = 资产 id；`draftSha` / `draftSize`（JSON 表单定义，在对象存储）、`draftRev`（乐观锁）、`code`（公开码，首次发布时生成；之前是占位 `~<id>`）、`status`（draft / collecting / paused / closed）、`publishedVersion`、`settings`（JSON：收集规则、事件、转发、来源域名、本体开关、Shopify 推送，立即生效不进版本）、`submitKeyHash`、`previewToken`、`ontoSweep`（答卷补写进本体的进度 JSON `{ sig, after, at }`，所有节点共用，迁移 `1758000081000`） | `id`；`uq_forms_code (code)` | `idx_forms_ws` |
| `form_versions` | 每次发布一行：`defSha` / `defSize`（JSON 快照，在对象存储）、`publishedBy`、`publishedAt`、`note` | `(formId, version)` | — |
| `form_responses` | 答卷：`version`、`answers`（JSON）、`locale`、`status`（partial / complete）、`endingId`、`durationMs`、`source`（link / embed / popup / api / import）、`clientId`（浏览器去重）、`meta`（JSON：来源页、utm、ua 摘要）、`objectId`（本体对象，没写时 NULL）、`step`、`device` | `id` | `idx_form_responses_form (formId, createdAt)`、`idx_form_responses_client (formId, clientId)`、`idx_form_responses_updated (formId, updatedAt)` |
| `form_reports` | AI 报告页签：`title`、`spec`（分析规格）、`result`（程序算好的结果）、`markdown` | `id` | `idx_form_reports_form (formId, createdAt)` |
| `form_shopify_sync` | 每份完整答卷一条推送记录：`integrationId`、`email`、`plan`（JSON）、`state`、`attempts`、`lastError`、`customerId`、`createdCustomer`、`test`、`nextAt`、`sentAt` | `id`；`responseId` 唯一 | `idx_form_shopify_sync_form (formId, createdAt)`、`idx_form_shopify_sync_due (workspaceId, state, nextAt)` |
| `landing_pages` | `id` = 资产 id；`draftSha` / `draftSize`（v4 源 HTML，在对象存储）、`draftRev`、`slug`（地址标识）、`publishedVersion`、`publishedUrl`、`host`（edge / kumi）、`domainId` / `path`（发到客户域名时的域名资产 id 与规范化路径，根路径 `/`；NULL = Kumi 默认地址。下线后保留（恢复上线回到原地址），只有在线页面占用路径：别的页面要用时让出；进回收站、彻底删除、所在域名删除时清掉。改它与 `publishedVersion` 的同一事务里让域名 `routesRev + 1`，`server/landing-pages/publish.ts`）、`settings`（JSON：转化目标、SEO 与分享、页面自己的代码标签与本页停用的继承项 `code`（≤ 64KB，`shared/landing-pages/code.ts`）等；文件夹上的代码标签整份在对象存储，文件夹资产的 `assets.summary.code` 只记 `{ sha, size, n }`，回收按它算在用） | `id`；`uq_landing_pages_slug (slug)`；`uq_landing_pages_domain_path (domainId, path)` | `idx_landing_pages_ws` |
| `landing_page_versions` | `sourceSha` / `sourceSize`、`compiledSha` / `compiledSize`（服务端编译的成品，没编出来时 NULL；都在对象存储）、`compilerVersion`、`issues`（JSON）、`note`、`createdBy`、`published`、`trackKeys`、`settingsSha` / `settingsSize`（这一版的 SEO 与分享快照，在对象存储）、`icon32Sha` / `icon180Sha`（网站图标两档 PNG，在对象存储）、`fonts`（发布时子集化的字体清单，server/fonts/publish.ts）、`publishedAt`（最近一次发布这一版的时间；线上版本真的换了才更新）、`liveUrl`（这一版最近一次上线的地址，与 `publishedAt` 同时写）、`noIndex`（这一版关闭了搜索引擎收录）、`blocksSha`（这一版的区块清单，在对象存储；没有区块为 NULL）、`blockMetricsSha`（改版前冻结的这一版区块数据，在对象存储；在线时没写过区块配置为 NULL）；留最近 50 个，发布过的不淘汰 | `(pageId, version)` | — |
| `landing_page_block_configs` | 落地页的 Ptengine 区块配置，一页一行（`server/landing-pages/blocks.ts`；计划 2026-11-22-ptengine-native Task 12 / 14，CP-4）：`version`、`profileAssetId` / `sid`、`url`、`inputSha`（输入摘要：没变且已有结论时不重新测量）、`configSha`（配置快照，在对象存储）、`blocks`、`status`（computed / written / conflict / denied / reconnect / failed）与 `reason`、`requestedBy`（以谁的身份写）、`writtenAt` / `writtenVersion` / `writtenConfigSha`（在当前档案 + 地址上写成的时间、版本与配置快照）、`takeoverBy` / `takeoverAt`（接管冲突配置）、`keptBy` / `keptAt`（冲突时选了保留原有配置；保留期间不写入）、`updatedAt`。页面不在绑了档案的客户域名上时没有这一行；彻底删除页面时随行删（写过的地址排 `lp_block_cleanup`） | `pageId` | — |
| `landing_page_stats` | 按工作空间时区的天聚合：`kind`（view / click / submit）、`key`（埋点名或表单公开码，空串 = 没有）、`count` | `(pageId, day, kind, key)` | — |
| `landing_page_components` | 落地页引用了哪些组件（保存草稿与发布后按源里的库组件壳重算；Kumi 表单组件引用的表单也记） | `(pageId, componentId)` | `idx_landing_page_components_component` |
| `lp_components` | 组件资产的明细：`htmlSha`、`cssSha`、`jsSha`（+ 各自 `…Size`；代码在对象存储，资产层读写时透明换算）、`settingsSchema`、`defaultSettings`（JSON）、`thumbnail`；改动经资产版本（`asset_versions`） | `id` | — |
| `module_media` | 资产 → 图片的引用（落地页 / 表单 / 企划 / 设计规范用到的图片资产；保存草稿、AI 改动、存版本时按源重算，`server/images/service.ts`）：`ownerAssetId`、`sha256`（正文在文件存储，保留期回收时算作引用；托管页按它出 `img/*`）、`mime`、`bytes`、`fileAssetId`（对应的图片资产；图片资产彻底删除后置空，字节仍给已发布页面用）、`seenAt`（源里最后一次出现的时间） | `id`；`uq_module_media_owner_sha (ownerAssetId, sha256)` | `idx_module_media_owner`、`idx_module_media_file` |
| `plans` | 企划（第三个官方模块）：`id` = 资产 id；`draftSha` / `draftSize`（JSON 企划草稿在对象存储）、`draftRev`（乐观锁）、`stage`（列表进度 messaging / outline / wireframe / done） | `id` | `idx_plans_ws` |
| `plan_candidates` | 企划每一幕的待采用候选（AI 的提案，人采用后才进定稿）：`contentSha` / `contentSize`（正文在对象存储）、`baseRev`、`baseKey`（生成时这一幕定稿 + 输入的摘要，变了即作废）、`hash`（采用要带它）、`inputDigest`（构成 / 线框的过时判定）、`label`、`trigger`、`prompt`（用户原话）、`sessionId`、`createdBy`、`createdAt` | `(planId, act)` | `idx_plan_candidates_ws` |
| `asset_design_specs` | 设计规范资产（`design_spec`）的明细：`data`（JSON 规范字段：品牌名、Logo 文字 / 附文 / 图片资产 id / 使用规则、颜色（名称、hex、用途、占比合计 100）、字体、图片风格、语气与禁用、解析来源；品牌手册抽出的文字在对象存储，这里只记 `source.textSha`，保留期按它算引用）、`status`（draft / generating / generated / failed；状态变化只改这一行与资产摘要，不存版本）、`error`、`updatedAt`（状态时间：解析中超过时限或任务已不在时读的时候当失败）；内容改动经 `updateAsset` 存资产版本（`asset_versions`），保存的乐观锁按 `assets.version`。落地页的 `settings` 里记 `designSpecId` / `designSpecVersion`（不是新列；规范字体在建页时由服务端直接写进页面，原来的 `designSpecFontsPending` 已随 Task 12 删除） | `id` | — |
| `ptengine_profiles` | Ptengine 档案资产（`ptengine_profile`）的明细（server/integrations/ptengine）：`sid`、`area`、连接账号、`timeZone`、`domains`（只经 `setProfileDomains` 写：重新检查、登记 / 移除、导入、重新连接）与 `domainsReadAt`（这份采集域名开始读的时间，读得早的写不进）、`status` / `statusReason`、加密的档案连接凭证 `secret`、`tokenVer` / `tokenIssuedAt` / `tokenExpiresAt` / `renewingUntil`（续期定时任务 `ptengine_renew` 按剩余有效期过半续，认领 + 条件更新）、`importedBy` / `importedAt` / `connectedBy` / `connectedAt`、`v5Status` / `v5CheckedAt`（新版分析开通情况，只读探测，CP-5）。导入后一键初始化的记录是定时任务 `ptengine_init`（键 = 档案 id，payload 记三步状态与自动归属过的域名，结束后留 30 天）。彻底删除档案时连同续期任务、初始化记录一起删 | `id` | `uq_ptengine_profiles_sid`、`idx_ptengine_profiles_renew` |
| `domains` | 客户自定义域名资产（`domain`）的明细（server/domains；设计 2026-11-22-domains §3.2）：`host`（小写 punycode）、`profileAssetId`（所属 Ptengine 档案，最多一个，可空）、`status`（dns_pending / issuing / cert_ready / active / attention / expired；cert_ready = 预验证的证书已签好、等客户切 CNAME）、`ownershipAt`（TXT 通过的时间）、`cfHostnameId` / `cfStatus` / `sslStatus`（自定义主机名的原样状态）、`lastCheckAt` / `lastCheckCode` / `lastCheckDetail`（最近一次检测的结果码与细节）、`activeAt`（第一次可用）、`ptengineReg`（覆盖状态：none / covered / needs_action / failed）与 `ptengineRegisteredAt`（Kumi 经接口登记进档案的时间，删除时能否同时从档案移除看它；Ptengine 那边删掉后重新检查清空）与 `ptengineRegDomain`（要登记或已登记的主域；covered 时是命中的那条采集域名）、`ptengineRegAt` / `ptengineRemindedAt`（登记状态变化时间与 24 小时提醒）、`routesRev`（路径表版本，写 KV 的乐观锁）、`verifySince`（7 天验证窗口与检测节奏的起点：添加 / 恢复 / 重新开始 / 重新签发 / 进 cert_ready / 主机名按名重建时重置）、`profileAssignedVia` / `profileAssignedAt` / `profileAssignedBy`（所属档案最近一次怎么定的：`manual` 人为选择含解绑与撤回、`auto_init` 导入档案后的自动归属；空 = 从没定过，自动归属只认这种）、`autoProfileId` / `autoAssignedAt`（初始化自动归到的档案与时间：只由初始化写，人为操作不清；初始化清单的自动归属 / 已改回 / 已改到别处 / 撤销都按它判断，自动归属只挑它为空的域名）、`redirectHost`（整域 301 到同一工作空间的另一个域名）、`notFoundPageId`（自己的 404 页，页面下线 / 换域名时清空）、`cfHostnameId` 只记在持有主机名认领（`domain_claims`）的那一行上——认领之后才建主机名，删 / 重建只经一个入口且要求持有认领、`cfValidation`（自定义主机名的验证方式 http / txt 与要客户加的 TXT 记录，JSON）、`createdBy` / `createdAt` / `updatedAt`。彻底删除时连同认领一起删，落地页上的引用置空 | `id`；`uq_domains_host (workspaceId, host)` | `idx_domains_profile` |
| `domain_claims` | 主机名认领：只有通过所有权验证的域名占用主机名，验证通过时插入，主键冲突即被别的工作空间占用（HOSTNAME_TAKEN_KUMI）；过期、彻底删除时释放 | `host` | `idx_domain_claims_domain` |
| `ab_tests` | A/B 测试资产（`ab_test`）的明细（server/abtests；设计 2026-11-22-ptengine-native §4）：可见范围跟随来源落地页（`server/assets/acl.ts` / `query.ts`：权限 = 页面的权限，页面在回收站里时谁也看不到；测试自己的可见性与授权不起作用，分享被拦）。版本 B 是同一页的修订分支：草稿只存 `<body>` 里的区块，读时放进原版现在的外壳（`<head>`、页面设置两版共用）；它的修订记在 `module_revisions`（`assetId` = 测试的资产 id，`rev` = `variantDraftRev`）。状态转移一律条件写（`WHERE status = 原状态`），结束时清空 `activePageId`；进回收站也清空，恢复时这一页被占了就拒绝。进行中的（publishing / running / promoting）不能进回收站、不能彻底删除，页面也不能；彻底删除页面时它的测试一起删。版本 B 草稿的 sha 由保留期认引用 | `id` | `uq_ab_tests_active (activePageId)`、`uq_ab_tests_idem (idemKey)`、`idx_ab_tests_page` |
| `onsite_messages` | 站内触达资产（`onsite_message`）的明细（server/onsite；设计 2026-11-22-ptengine-native §9）：发布 / 更新投放 / 停止的步骤记在 `stage`（「动作:步骤」，Task 29），生效的内容在 `publishedSpec` / `publishedInputSha`，「在 Ptengine 里被改过」在 `drift`；可见范围是它自己的（默认工作空间成员可查看，编辑与发布要显式权限 + 编辑者以上）。属于且只属于一个档案；状态转移一律条件写（`WHERE status = 原状态`），从草稿 / 已停止出发时在目录结构锁里核对这条与档案都不在回收站。发布中 / 已排期 / 投放中 / 更新投放中的不能进回收站、不能彻底删除，档案也不能进回收站；彻底删除时它的创意修订（`module_revisions`，`assetId` = 这条的资产 id）一起删 | `id` | `uq_onsite_messages_idem (idemKey)`、`idx_onsite_messages_profile`、`idx_onsite_messages_status` |
| `module_revisions` | 编辑层的修订：一行存这笔改动**之前**的快照（`snapshotSha` / `snapshotSize`，在对象存储），`rev` 是改动之后的修订号；`label`、`source`（user / ai）、`sessionId`、`restoredFrom`、`origin`（来自哪条区块数据建议）；每个资产留最近 50 条 | `(assetId, rev)` | — |

### 对话式上手的表（迁移 `1758000077300-Onboarding`）

`server/onboarding/service.ts`（[ARCHITECTURE.md](ARCHITECTURE.md)「对话式上手」）。一人一个工作空间一行；工作空间删除时按 `workspaceId` 一起删，成员离开时由成员移除钩子删。

| 表 | 用途 | 主键 | 普通索引 |
|---|---|---|---|
| `onboarding` | `sessionId`：「开始使用 Kumi」那段会话（空 = 第一次进来时已经用过 Kumi，不出现上手）；`track`：`owner` / `member` / `viewer`；`state`（JSON，`shared/onboarding.ts` `OnboardingState`），按「比较后写」更新（`WHERE state = 旧值`）；`locale`：建会话时的界面语言；埋点 `firstAnswerAt`、`firstQuestionAt`、`finishedAt`；`createdAt` / `updatedAt` | `(workspaceId, userId)` | — |

### MCP 服务端的表（迁移 `1758000070000-McpServer`）

Kumi 作为 MCP 服务端的授权服务（`server/oauth-server/`，接口见 [API.md](API.md)「MCP 服务与 OAuth」）。令牌、授权码、确认凭据库里只存 sha256。工作空间的两个开关（允许外部 AI 客户端连接、在外部客户端里直接确认）在 `workspaces.settings.mcp`，不改表。

| 表 | 用途 | 主键 | 索引 |
|---|---|---|---|
| `oauth_clients` | 外部客户端：`kind` = `dcr`（`POST /oauth/register` 注册，id 是 `kc_…`）/ `cimd`（client_id 是 https 地址，id 是 `cimd_` + 地址 sha256 前 40 位，`clientUrl` 是原地址，文档最多缓存 24 小时）；`name`、`redirectUris` / `metadata`（JSON）、`applicationType`、`registrationIp` | `id` | — |
| `oauth_requests` | 同意请求（`/oauth/authorize` 存下、同意页读取）：10 分钟、一次性；`browserHash` 是绑定浏览器的 Cookie 的 sha256 | `id` | `idx_oauth_requests_expires` |
| `oauth_codes` | 授权码：60 秒、一次性（重放 → 撤销整个授权） | `hash` | `idx_oauth_codes_expires` |
| `oauth_grants` | 一次授权 = 用户 × 工作空间 × 客户端：`scopes`、180 天绝对寿命 `expiresAt`、`lastUsedAt`、撤销 `revokedAt` / `revokedBy` | `id`；唯一 `uq_oauth_grants_user_ws_client (userId, workspaceId, clientId)` | `idx_oauth_grants_ws` |
| `oauth_tokens` | 访问 / 刷新令牌（`kind`），`usedAt`（刷新令牌轮换后再被用 → 撤销整个授权） | `hash` | `idx_oauth_tokens_grant`、`idx_oauth_tokens_expires` |
| `mcp_confirmations` | MCP Apps 确认卡的一次性确认凭据：`grantId`、`tokenHash`、`argsHash`、过期与使用时间 | `actionId` | — |
| `sessions`（加列） | `source`：会话从哪来（`mcp` = 外部 AI 客户端） | — | — |

### 技能环境变量的表（迁移 `1758000076000-SkillEnv`）

`server/skill-env.ts`，接口见 [API.md](API.md)「技能与 MCP」。

| 表 | 用途 | 主键 | 普通索引 |
|---|---|---|---|
| `skill_env_values` | 技能 × 变量名 × 范围一行：`userId` 空串 = 工作空间共用；`secret` 是加密后的值（主密钥同 §1）；`updatedBy` / `updatedAt` | `(skillId, name, userId)` | `idx_skill_env_values_ws (workspaceId)` |
| `skill_env_consents` | 某人同意过「这个技能的脚本拿到这组环境变量」（第一次带着环境变量执行时确认）：`varsKey` 是变量集合的摘要，集合变了要重新确认 | `(skillId, userId)` | `idx_skill_env_consents_ws (workspaceId)` |

### 其他差异

- **大 JSON / 正文列在两种方言下都是普通 `text`**：运行快照、消息、事件、工具参数与结果、
  资产摘要与版本快照、各类资产明细、数据表的行值等，sqlite / postgres 的 `text` 没有长度上限。
- **key 列（主键 / 唯一 / 外键 / 索引列）是 `TEXT`**：基线迁移建的是 `TEXT`
  （`1758000000000-Baseline.ts` 的 `KEY`），实体定义里的 `length` 只是元数据，不改变实际列类型。
- **`Idempotency-Key` 请求头限长 255 个字符**（`server/api.ts`）：超过在应用层直接返回 400，
  而不是写进幂等表。
- **key 列区分大小写**：`Idempotency-Key` 的 `abc` 与 `ABC` 是两个键，`users.email` 的唯一约束也区分大小写。
