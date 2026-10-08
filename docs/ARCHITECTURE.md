# 架构与边界

## 运行拓扑

```mermaid
flowchart TD
  UI[React 管理与会话界面] --> API[Node API 与身份校验]
  API --> DB[数据库（默认 SQLite，可选 Postgres/MySQL）与技能文件]
  API --> Runtime[Pi Core Agent 运行器]
  Runtime --> Model[Pi AI 模型适配]
  Runtime --> Tools[受控工具与确认记录]
  Tools --> MCP[MCP 服务]
  Tools --> HTTP[业务 API]
  Tools --> Skills[Skill 文件与记忆]
  Tools --> Sandbox[执行服务沙箱（ExecutionEnv）]
  Model --> Provider[配置的模型服务]
```

界面和 API 使用同一端口；开发环境使用 Vite 中间件，构建版本直接由 Node 提供静态文件。数据库和密钥只存在服务端。前端 localStorage 仅保存上次选择的工作空间 ID；服务端独立校验该工作空间的成员身份。

## 请求身份与权限

登录产生随机会话令牌。浏览器通过 HttpOnly / SameSite=Strict cookie 发送令牌，数据库只保存令牌摘要。每次 API 请求将当前用户与工作空间成员关系绑定为可信 Context，查询同时限定资源 ID 和 workspaceId。

所有者管理模型、工具、MCP、执行服务和成员。编辑者可以管理 Agent、Skills、记忆和会话并运行任务；查看者只有读取权限。

**资产与权限**（[设计](superpowers/specs/2026-10-07-asset-model-design.md)）：一切可以列表、分享的对象都是资产——目录（可嵌套）、页面、文件、应用、存下来的消息、应用数据表、会话、Agent、技能、工具、MCP、模型连接、记忆。`assets` 主表冗余列表要展示的通用字段（名称、描述、类型、所有者、可见性、上级目录、摘要、大小、时间、回收站标记），明细放在每种类型自己的表里，经 `locatorId` 关联。权限只看资产（`server/assets/acl.ts`）：所有者 = 管理；工作空间所有者角色管理全部配置类资产与非私有内容，**别人的私有内容同样看不到**；其余成员按可见性（private / view / edit）与授权（view / edit / manage，目录上的授权对其中所有内容生效）取最大值，再按角色封顶（查看者最多查看，API Key 按其角色与 Agent 范围）。内容默认私有，团队配置（Agent、技能、工作空间级记忆）默认成员可编辑，带密钥的连接默认成员可查看。运行内部（`ctx.trusted`）只能免检读取配置类资产，读不到别人私有的内容；系统维护（`ctx.system`）完全免检。页面、文件、消息、会话、目录删除后进回收站，30 天后由保留期任务彻底删除。

上级目录的继承靠闭包表 `asset_paths`（每个资产到自己与每一级上级目录各一行），一批资产的权限固定两次查询；资产库列表把同一套规则翻译成 SQL 在数据库里过滤、按游标分页（`server/assets/query.ts`，与内存规则逐条对照测试）。所有权可以转移；移出成员时必须指定接收人，同一事务里转移资产、撤销授权、吊销他的 API Key（API Key 每次鉴权都校验创建者仍是成员，并按成员当前角色封顶）。分享还可以用链接：空间内链接让持链接的成员获得查看权限，公开链接只读、只用于页面 / 文件 / 消息，需工作空间所有者开启。Agent 级记忆按用户隔离：运行时只读写运行者自己的，别人（包括工作空间所有者）看不到。分享给你、转给你、交接给你时有站内通知（`notifications`）。

外部请求只接受 HTTP(S)，默认拒绝本地与私有地址；显式主机白名单可开启内网集成。DNS 解析结果绑定到实际连接，不跟随重定向。API Key 使用服务端加密字段，不通过前端 bootstrap 返回，也不写入系统提示词。

## 一次运行

1. 检查用户编辑权限与资源归属，原子地设置 session.activeRun，阻止同会话并发运行。
2. 持久化 Agent 配置快照与运行记录，读取本工作空间的模型连接和允许的工具。
3. 建立 MCP 客户端，转换选中工具的 JSON Schema；加入 Skill 加载、记忆等工具。开启了「沙箱工具」的 Agent 在这一步打开这个会话的沙箱（`server/engine/sandbox.ts`：执行服务的 `/env/open`，key 为 `workspaceId/sessionId`），把绑定的技能包同步进去、用 harness 的 `loadSkills` 从沙箱目录加载技能，并编译 harness 内置的 `bash / read / write / edit`（沙箱打不开时工具仍在，调用返回 isError，并向会话发一条 `run_notice`）。
4. 多实例部署下先看这个会话上一次运行是否由别的实例驱动（`runs.instanceId`），是则淘汰本实例缓存的 harness 与会话内存态。然后从会话级注册表（`server/engine/registry.ts`）取得这个会话的 Pi Core `AgentHarness`：同一会话的多次运行复用同一个实例，hooks 只在构造时注册一次；每次运行 `setTools` 并把 lane 的活动工具集对齐到本次工具名；模型目录变化时重建实例。运行本身登记进运行注册表（`server/engine/run-context.ts`），harness 的 `toolContext` / `systemPrompt` 以及审批、生成参数、轮数守卫等钩子都按 Context 里的 runId 反查这次运行的配置。
5. `before_payload` 钩子把 Agent 的 temperature / max_tokens 写进 provider 请求体；`turn_end` 计数达到 maxTurns 即中止运行。
6. 持久化消息与工具事件，经 SSE 向页面推送。浏览器可按事件序号重连，后台任务不依赖页面存活。运行中的插话走 harness 的 steer / followUp / nextRun 队列，可取消排队项；收到插话 / 停止请求的实例若不是驱动实例，请求先写 `run_commands` 表，驱动实例每 `COMMAND_POLL_MS` 认领执行（`server/engine/commands.ts`）。每次运行的 Context 带 telemetry：`kumi.run` 根 span 与 harness 钩子 span 落进 `spans` 表（`server/engine/telemetry.ts`），会话菜单「查看运行追踪」按父子层级展示。
7. 需要确认的工具先写操作记录，再暂停等待：先登记进程内 resolver，同时每 `APPROVAL_POLL_MS` 读一次自己的 `actions` 行——决策可以由任一实例写库（`decideApproval` 没有本地等待者时只写库、发 `approval_decided`），驱动实例在轮询里落定。确认后重新校验用户、Agent 绑定和连接配置，才发出实际请求。Agent 开了 Solo 模式（或委派链顶层运行的 Agent 开了）时，需要审批的调用直接记为 `approved / decidedBy=solo` 并放行；中断后结果未知的重调记为 `rejected / decidedBy=solo` 并把原因告诉模型，不挂起等人。
8. 完成、失败、达到限制或取消后写最终状态（含按 pi-ai 目录价格累计的 `cost`）、清除会话锁、关闭本次运行的沙箱与 MCP 客户端；harness 释放引用，空闲 10 分钟（`HARNESS_IDLE_MS`）后关闭，会话删除、归档或进程停机时立即关闭。

上下文超过阈值时由 harness 的 compaction 把早前对话压成摘要条目，原始会话仍在会话文件里。当前提示词与已加载 Skill 大小需要合理控制。

## Agent Skills

Skill 元数据先进入提示词，正文通过 load_skill 按需加载，引用文件通过 read_skill_file 读取。已激活 Skill 在当前运行中持续注入。路径规范化与 ZIP 解压大小检查在保存前执行。Skill ID 和文件列表都由服务端解析，不能读取技能包之外的宿主机文件。

Agent 开启「允许创建技能」（`skillCreator`）时，运行开始前确保工作空间里装着内置技能 `skill-creator`（源文件在 `server/engine/builtin-skills/`，`npm run gen:skills` 内嵌进 `builtin-skills.generated.ts`，`frontmatter.metadata.builtin = "true"`，不进 Agent 的 `skillIds`、按开关授权），并编译需确认的 `create_skill` 工具：从沙箱目录（`source_dir`）或直接给出的文件表打包，走与上传 ZIP 相同的校验（`saveSkillFiles`），同名可 `replace_existing` 覆盖（留版本），保存后绑定到当前 Agent，并更新本次运行的技能表、系统提示词与沙箱 `skills/` 目录，当场可用。

`allowed-tools` 是保留的元数据，不会触发自动授予权限。脚本只有在配置隔离服务后才能通过专用工具请求执行；始终需要人工确认。

沙箱有两种来源（`server/engine/sandbox.ts` 按工作空间设置选择）：内置 E2B（`E2bExecutionEnv`，主进程直接用 e2b SDK，按会话复用、空闲回收）或自建执行服务（`SandboxExecutionEnv`，HTTP `/env/*` 协议）。开启「沙箱工具」的 Agent 走另一条路：技能包被同步到沙箱的 `skills/<name>/`，系统提示词里的技能位置是沙箱里的真实路径，模型用内置 `read` 直接读 SKILL.md 与引用文件（`load_skill / read_skill_file` 仍可用）。`bash / write / edit` 每次都经审批，`read` 免审批。Kumi 主进程永远只向执行服务发 HTTP 请求（`SandboxExecutionEnv`，`server/engine/sandbox-env.ts`），不在宿主机上执行模型给出的命令；协议见 [SANDBOX.md](SANDBOX.md)。

## 子 Agent 与会话分支

子 Agent（`call_agent`）不再另开会话：它跑在父会话同一个 `AgentHarness` 的 `sub:<runId>` lane 上。父运行开始时预编译所有可达子 Agent 的工具集并合并进 harness（`server/engine/toolsets.ts`），主 lane 只激活父自己的工具，子 lane 用 `setActiveTools` 挑自己的子集；子 Agent 的模型一并注册进同一份模型目录。子 lane 从根建，不继承父会话的历史（否则会带着悬空的工具调用）。`runs` 表用 `lane` / `parentRunId` / `parentToolCallId` 标识子运行；会话详情（`server/engine/session-read.ts`）主转录只读 `main` 分支，子运行以 `subRuns` 返回，前端据 `parentToolCallId` 把子步骤挂回 `call_agent` 步骤下，刷新后仍可见。

会话是一棵树（`server/engine/branches.ts`）：`navigateTree` 把主 lane 的 tip 移到任一条目，之后的对话从那里长出新分支；"编辑重发 / 重新生成"就是退到那条用户消息的父条目再发起一次运行。树读取按 lane 归属区分主分支、子 Agent 分支与备选分支，主分支上每条用户消息给出兄弟信息（切换目标是那条分支的叶子）。条目标签用 `Session.setLabel`。所有分支操作在会话运行中一律 409。

技能目录用 harness 原生的 `formatSkillsForSystemPrompt` 格式注入系统提示词，技能与提示词模板作为 harness `resources` 随每次运行刷新；`POST /sessions/:id/runs` 可以直接调用技能（`skill`）或模板（`template`），输入框里用 `/名字 参数` 触发。

## 会话里 @ 资产（引用）

资产给 Agent 用的方式是用户在会话里 @：不在 Agent 构建时圈定访问范围，也不给 Agent 开放整个资产库的搜索（`server/engine/references.ts`）。发送时用发送人的权限校验每个引用，内容写进用户消息的 `<references>` 块（与附件的 `<attachments>` 同一种写法，附件块在最后，前端先剥附件块再剥引用块，`shared/references.ts`），引用写进 `session_references`（会话的引用范围，持久化）。会话有引用范围时编译出两个只读、免确认的工具：`read_reference(id, offset?)` 读范围内的资产（直接被引用的、或在被引用目录下的），`search_references(query)` 只在范围里按名称、描述、正文搜；每次调用都用当前运行用户的权限复查（资产被移出目录、取消分享、删除后读不到；会话分享给别人继续时按那个人的权限）。二进制文件不内联，`read_reference` 在开了沙箱工具时把它放进 `/home/user/references/` 返回路径（按需进沙箱，与附件一致）。子 Agent 跑在同一会话、同一用户的权限下，工具按会话编译，委派时继承同一个引用范围。

前端（`src/features/conversation/`）：输入框里 `@` 或「引用资产」打开资产选择（`ReferencePicker.tsx`，复用 `GET /assets` 的分页与搜索，只列能查看的；「最近使用」存在本机并按 `GET /assets?ids=` 校验）；发送时请求带 `references`（资产 id），首页经 outbox 随第一条输入带过去，「重试」重发同样的引用。历史消息从引用块解析出引用标签，看不到的显示为灰色；页头「本会话引用」读写引用范围（`ReferenceScope.tsx`）。引用工具的步骤名与展开后的摘要（`references.ts` 的 `referenceStepName` / `referenceStepSummary`，接在 `stepSummary.ts` 里）写读了哪一段、搜到了哪些。

## 幂等、失败和恢复

操作 ID 来自运行 ID、工具名称和规范化参数的摘要；同一次运行中的相同调用不会重复发出，已完成结果可复用。HTTP 工具将 ID 传为 X-Idempotency-Key，但远端仍需实现真正的幂等处理。MCP 无法统一保证外部系统幂等。

网络异常可能发生在外部服务已经执行之后，因此记录为 unknown，不会自动重试。服务重启将未完成运行标记为 interrupted，并填补缺失工具结果为错误提示。新运行具有新的操作 ID；人或模型在后续运行中再次请求同一业务动作仍可能重复，业务层必须校验。

运行队列、全局业务幂等、不可篡改审计及租户计费不在此版本中。并发上限（12）按实例计。多实例下的运行归属与恢复见下节。

## 国际化

界面、服务端错误与新工作空间的示例内容支持简体中文（源语言）、English、日本語（[设计](superpowers/specs/2026-10-07-i18n-design.md)）。
gettext 式：中文源文案就是键——前端 `t("删除「{name}」？", { name })`（`src/lib/i18n.ts`），服务端 `fail(409, "请先在 {names} 中解除绑定", { names })`；
译文按模块放在 `shared/i18n/locales/{en,ja}/<模块>.ts`，缺译回落中文。同一句中文在不同位置意思不同时用「语境::原文」区分（`t("kind::工具")`）。
语言：账号上保存的（`users.locale`，个人菜单切换）→ 本机 → 浏览器语言（zh / ja，其余 en）；切换后整页刷新。前端每个请求带 `x-locale`，服务端按它（其次 Accept-Language，再次中文）渲染错误信息。
服务端写进运行记录的固定句子（中断原因、排队提示）保持中文原文，前端显示时翻译（`src/features/conversation/serverText.ts`）。
新增文案：照写中文并包进 `t()`，在两个语言的字典里补上译文；`tests/i18n.test.ts` 会检查缺译、多余的键、占位符与漏包的中文，`node --import tsx scripts/i18n-report.ts <路径>` 列出某个目录的缺口，`node scripts/i18n-walkthrough.mjs` 三种语言各走一遍界面。

## 持久化对象

| 表 / 目录                | 主要内容                                   |
| ------------------------ | ------------------------------------------ |
| users / auth_sessions    | 本地账户和登录会话                         |
| workspaces / memberships | 租户工作空间和角色                         |
| assets / asset_grants / asset_versions | 资产主表（列表字段冗余）、成员授权、版本历史 |
| asset_agents / asset_skills / asset_tools / asset_mcps / asset_providers / asset_memories | 配置类资产明细（配置 JSON + 加密密钥） |
| asset_pages / asset_files / asset_apps / asset_messages | 页面正文、文件元数据、已发布应用、存下来的消息 |
| asset_tables / table_rows | 应用的持久化数据表（按应用 × 用户 / 共享）与行 |
| sessions / messages      | 会话及完整 Pi 消息结构                     |
| runs / events            | 运行状态、配置快照和可重放事件             |
| actions                  | 工具参数、确认状态、执行结果               |
| spans                    | 每次运行的 telemetry span（脱敏属性）      |
| run_commands             | 跨实例的插话 / 停止 / 取消排队命令与处理结果 |
| session_meta / session_commits | `SESSION_STORE=db` 时的会话正文（提交日志，按 seq 回放） |
| workspaces.settings.publish | 应用发布配置（Cloudflare Account ID / dispatch namespace / 地址模板 / 加密的 API 令牌）；发布的应用记为 `format: "app"` 的资产（地址、脚本名、文件数、下线时间），脚本名 `a-<工作空间哈希>-<应用名>` 按租户隔离（`server/engine/cloudflare-publish.ts`） |
| data/artifacts           | 文件资产正文（按工作空间、按 sha256 内容寻址；`asset_files` 只记文件名 / MIME / 大小 / sha / zip 清单，历史版本按 sha 读取；没有任何资产引用且超过 7 天的正文由保留期任务回收） |
| data/uploads             | 消息附件（按工作空间 / 会话分目录，index.json 记元数据） |
| data/sessions            | 默认（`SESSION_STORE=jsonl`）的会话正文 JSONL |
| data/skills              | 原始技能包文件                             |

默认所有持久化数据共享本地 SQLite 文件和同一进程；持久层基于 TypeORM（`server/db/`），设置 `DATABASE_URL` 可切换到 PostgreSQL 或 MySQL 而不改代码，方言判定与已知差异见 [DATABASE.md](DATABASE.md)。迁移到正式 SaaS 时，应将身份 Context 接入现有系统，并让数据层、密钥层和执行层分别遵守现有租户边界。

## 多实例部署

单实例仍是默认形态（sqlite、JSONL 会话文件、一个 `DATA_DIR` 一个进程）。要横向扩展成多个应用实例共用一个数据库，需要同时满足：

1. `DATABASE_URL` 指向 PostgreSQL / MySQL；
2. `SESSION_STORE=db`：会话正文写 `session_meta` / `session_commits`（`server/engine/db-session/`），不再落在某台机器的文件里；
3. 每个实例显式设置 `INSTANCE_ID`（容器编排里用 StatefulSet 序号这类**重启后不变**的名字；不设时缺省值持久化在 `DATA_DIR/.instance-id`，同一个数据目录重启后仍是同一个实例）；`DATA_DIR` 挂同一个共享卷（技能包文件与加密主密钥在那里），进程锁按实例分文件（`.server-lock-<INSTANCE_ID>`）；
4. 执行服务（若启用沙箱工具）对所有实例可达。

在此前提下，各实例之间靠数据库协调：

| 关切 | 机制 |
|---|---|
| 谁在驱动哪次运行 | `runs.instanceId`，每 `HEARTBEAT_MS`（默认 15s）刷新 `runs.heartbeatAt`（`server/engine/instance.ts`） |
| 启动收尾 | 只把本实例的、没有 `instanceId` 的（升级前遗留）、以及心跳超过 `INSTANCE_STALE_MS`（默认 60s）的运行标成 `interrupted`；只释放这些运行占着的会话锁；活着的实例正在驱动的运行、它们的会话锁与待批审批一律不动（`server/engine/recovery.ts`） |
| 失联实例的运行 | 活着的实例在每次心跳后回收心跳过期的运行（`reclaimStaleRuns`）：落 `interrupted`、释放会话锁、审批过期、会话标 `needsResume`（lane 上的陈旧操作在下一次发消息时懒收尾）。一个实例死掉后，它的运行最长 `INSTANCE_STALE_MS + HEARTBEAT_MS` 内被接管 |
| 审批 | 决策写 `actions` 行；驱动实例的 `before_tool` 钩子每 `APPROVAL_POLL_MS`（默认 1s）轮询落定，不再有"运行不在当前进程"的 expired 分支（`server/engine/approval.ts`） |
| 插话 / 停止 / 取消排队 | 非驱动实例写 `run_commands`，驱动实例每 `COMMAND_POLL_MS`（默认 500ms）认领执行；API 最多等 `COMMAND_WAIT_MS`（默认 2s）拿结果，否则返回 `queued:true`（`server/engine/commands.ts`） |
| 会话内存态 | 会话锁（`sessions.activeRun`）保证同一会话同时只有一个实例在跑；`SESSION_STORE=db` 下每次取缓存的会话都比对 `session_commits` 的 max(seq)，别的实例写过（运行、导航、标签）就关掉重开；实例发现上一次运行由别的实例驱动时，还会先淘汰自己缓存的 harness（`driveKumiRun`）。JSONL 存储没有这个校验，**不支持多实例** |
| SSE 事件流 | 事件是 `events` 表的行，任一实例都能按序号回放给页面 |

仍按实例计、不跨实例汇总的：并发上限 `MAX_CONCURRENT_RUNS`、按 API Key 限流与登录失败计数、harness 空闲淘汰。这些是容量与防护参数，多实例时按实例数折算即可。

发布时可以滚动、零停机（完整手册见 [DEPLOY.md](DEPLOY.md)）：新实例启动收尾不会碰旧实例正在驱动的运行；旧实例收到 SIGTERM 后先把 `/api/readyz` 变成 503、不再接新运行，**让在途运行自然跑完**（`finishHarnessRuns`，最多 `DRAIN_TIMEOUT_MS`），到期仍没跑完的才以「服务升级」原因中止并落成 `interrupted`（`drainHarnessRuns`），最后通知事件流去别的实例续传。心跳只续本进程内存里真在跑的运行；被别的实例回收的运行会在下一次心跳时本地停止，收尾写库带状态条件，不会覆盖回收结果。升级前已有 JSONL 正文的会话在切到 `SESSION_STORE=db` 后继续用 JSONL（历史不迁移），这些老会话同样只能由单实例访问。
