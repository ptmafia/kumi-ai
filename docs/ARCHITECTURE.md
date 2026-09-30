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
  Model --> Provider[配置的模型服务]
```

界面和 API 使用同一端口；开发环境使用 Vite 中间件，构建版本直接由 Node 提供静态文件。数据库和密钥只存在服务端。前端 localStorage 仅保存上次选择的工作空间 ID；服务端独立校验该工作空间的成员身份。

## 请求身份与权限

登录产生随机会话令牌。浏览器通过 HttpOnly / SameSite=Strict cookie 发送令牌，数据库只保存令牌摘要。每次 API 请求将当前用户与工作空间成员关系绑定为可信 Context，查询同时限定资源 ID 和 workspaceId。

所有者管理模型、工具、MCP、执行服务和成员。编辑者可以管理 Agent、Skills、记忆和会话并运行任务；查看者只有读取权限。当前工作空间内成员共享历史与资源，未实现 Agent 级成员 ACL。

外部请求只接受 HTTP(S)，默认拒绝本地与私有地址；显式主机白名单可开启内网集成。DNS 解析结果绑定到实际连接，不跟随重定向。API Key 使用服务端加密字段，不通过前端 bootstrap 返回，也不写入系统提示词。

## 一次运行

1. 检查用户编辑权限与资源归属，原子地设置 session.activeRun，阻止同会话并发运行。
2. 持久化 Agent 配置快照与运行记录，读取本工作空间的模型连接和允许的工具。
3. 建立 MCP 客户端，转换选中工具的 JSON Schema；加入 Skill 加载、记忆等工具。
4. 从会话级注册表（`server/studio/registry.ts`）取得这个会话的 Pi Core `AgentHarness`：同一会话的多次运行复用同一个实例，hooks 只在构造时注册一次；每次运行 `setTools` 并把 lane 的活动工具集对齐到本次工具名；模型目录变化时重建实例。运行本身登记进运行注册表（`server/studio/run-context.ts`），harness 的 `toolContext` / `systemPrompt` 以及审批、生成参数、轮数守卫等钩子都按 Context 里的 runId 反查这次运行的配置。
5. `before_payload` 钩子把 Agent 的 temperature / max_tokens 写进 provider 请求体；`turn_end` 计数达到 maxTurns 即中止运行。
6. 持久化消息与工具事件，经 SSE 向页面推送。浏览器可按事件序号重连，后台任务不依赖页面存活。运行中的插话走 harness 的 steer / followUp / nextRun 队列，可取消排队项。
7. 需要确认的工具先写操作记录，再暂停等待。确认后重新校验用户、Agent 绑定和连接配置，才发出实际请求。
8. 完成、失败、达到限制或取消后写最终状态、清除会话锁并关闭本次运行的 MCP 客户端；harness 释放引用，空闲 10 分钟（`HARNESS_IDLE_MS`）后关闭，会话删除、归档或进程停机时立即关闭。

上下文超过阈值时由 harness 的 compaction 把早前对话压成摘要条目，原始会话仍在会话文件里。当前提示词与已加载 Skill 大小需要合理控制。

## Agent Skills

Skill 元数据先进入提示词，正文通过 load_skill 按需加载，引用文件通过 read_skill_file 读取。已激活 Skill 在当前运行中持续注入。路径规范化与 ZIP 解压大小检查在保存前执行。Skill ID 和文件列表都由服务端解析，不能读取技能包之外的宿主机文件。

`allowed-tools` 是保留的元数据，不会触发自动授予权限。脚本只有在配置隔离服务后才能通过专用工具请求执行；始终需要人工确认。

## 子 Agent 与会话分支

子 Agent（`call_agent`）不再另开会话：它跑在父会话同一个 `AgentHarness` 的 `sub:<runId>` lane 上。父运行开始时预编译所有可达子 Agent 的工具集并合并进 harness（`server/studio/toolsets.ts`），主 lane 只激活父自己的工具，子 lane 用 `setActiveTools` 挑自己的子集；子 Agent 的模型一并注册进同一份模型目录。子 lane 从根建，不继承父会话的历史（否则会带着悬空的工具调用）。`runs` 表用 `lane` / `parentRunId` / `parentToolCallId` 标识子运行；会话详情（`server/studio/session-read.ts`）主转录只读 `main` 分支，子运行以 `subRuns` 返回，前端据 `parentToolCallId` 把子步骤挂回 `call_agent` 步骤下，刷新后仍可见。

会话是一棵树（`server/studio/branches.ts`）：`navigateTree` 把主 lane 的 tip 移到任一条目，之后的对话从那里长出新分支；"编辑重发 / 重新生成"就是退到那条用户消息的父条目再发起一次运行。树读取按 lane 归属区分主分支、子 Agent 分支与备选分支，主分支上每条用户消息给出兄弟信息（切换目标是那条分支的叶子）。条目标签用 `Session.setLabel`。所有分支操作在会话运行中一律 409。

技能目录用 harness 原生的 `formatSkillsForSystemPrompt` 格式注入系统提示词，技能与提示词模板作为 harness `resources` 随每次运行刷新；`POST /sessions/:id/runs` 可以直接调用技能（`skill`）或模板（`template`），输入框里用 `/名字 参数` 触发。

## 幂等、失败和恢复

操作 ID 来自运行 ID、工具名称和规范化参数的摘要；同一次运行中的相同调用不会重复发出，已完成结果可复用。HTTP 工具将 ID 传为 X-Idempotency-Key，但远端仍需实现真正的幂等处理。MCP 无法统一保证外部系统幂等。

网络异常可能发生在外部服务已经执行之后，因此记录为 unknown，不会自动重试。服务重启将未完成运行标记为 interrupted，并填补缺失工具结果为错误提示。新运行具有新的操作 ID；人或模型在后续运行中再次请求同一业务动作仍可能重复，业务层必须校验。

运行队列、分布式锁、跨机器执行恢复、全局业务幂等、不可篡改审计及租户计费不在此本地版本中。当前总并发上限为 12，同一个数据目录只能有一个进程。

## 持久化对象

| 表 / 目录                | 主要内容                                   |
| ------------------------ | ------------------------------------------ |
| users / auth_sessions    | 本地账户和登录会话                         |
| workspaces / memberships | 租户工作空间和角色                         |
| resources                | Agent、模型、工具、MCP、Skill 元数据、记忆 |
| sessions / messages      | 会话及完整 Pi 消息结构                     |
| runs / events            | 运行状态、配置快照和可重放事件             |
| actions                  | 工具参数、确认状态、执行结果               |
| data/skills              | 原始技能包文件                             |

默认所有持久化数据共享本地 SQLite 文件和同一进程；持久层基于 TypeORM（`server/db/`），设置 `DATABASE_URL` 可切换到 PostgreSQL 或 MySQL 而不改代码，方言判定与已知差异见 [DATABASE.md](DATABASE.md)。迁移到正式 SaaS 时，应将身份 Context 接入现有系统，并让数据层、密钥层和执行层分别遵守现有租户边界。
