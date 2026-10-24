> 已过时：旧运行时已于 pi-durable 迁移收尾批删除，现状见 [ARCHITECTURE.md](../ARCHITECTURE.md)（已知限制见 [known-limitations.md](../known-limitations.md)）。

# 切到 Harness 运行时之后的已知限制

本文列出把默认运行时从自建的 `server/runtime.ts` 切换到 Pi Core `AgentHarness`
（`server/engine/`）之后**仍然存在**的行为差异与缺陷。每条都标注了机制、影响面和
当前是否有缓解手段。

已经在切换前修掉的问题不在此列（强制推理端点失败 → 26c8dfb / a8b376b；
MCP 认证失败时密钥进服务器日志 → 824a861）。

---

## A. 非幂等工具可能被重复触发（已修：收尾路径 A-1，模型自行重试 A-2；剩余边界见下）

**严重度：最高。这是本清单里唯一可能造成对外副作用的一条。**

### 机制

原先这里写的是"`resume()` 继续驱动就意味着重新执行那个工具"——**机制写错了**。
对照 pi-agent-core 源码（`node_modules/@earendil-works/pi-agent-core/dist/harness/runtime/`）
核实后的完整链条：

1. 服务器在某个工具执行到一半时终止（崩溃、`SIGKILL`、工具不响应中止信号被强杀）
2. 该 lane 的状态停在"工具调用已发出、结果未回"（`effect_pending`），并且这个状态是
   **持久化在 JSONL 里的**，重启不会清除它；此后 `lane.accept()` 返回 `LaneBusy`
3. **恢复本身不会重跑工具**：工具的 `replay` 默认是 `"never"`（`drive/tools.js:338`），
   恢复时只有调用与工具都标了 `"safe"` 才重跑（`:345-359`），否则合成一条
   `isError` 的中断结果，文案是 "the external outcome is unknown"（`:7`、`:103-109`）。
   本仓库没有任何工具设置 `replay`
4. 重复执行来自**别处**：
   - **`resume()` 继续驱动**（`lane.js:1014-1048`）：合成中断结果之后循环会**再发一轮
     模型请求**，模型可能再次调用同一个工具——这是一次全新的真实执行。A-1 之前
     `acceptPromptWithLaneBusyRecovery` 正是用 `resume()` 收尾的；探针
     （`mcpCallCount` 1→2）测到的就是这一步，模型"爱重试"时次数还会继续涨
   - **崩溃发生在等审批时**（调用还是 `planned`）：`resume()` 会从审批钩子重新开始，
     `approval_required` 发在**旧** runId 上，前端只跟新运行，卡片看不见，卡满审批超时
   - **用户的下一条消息**：模型看到"结果未知"，可能自己在新运行里重试同一个调用；
     幂等键（`computeActionId(operationId, …)`）随运行变化，远端无法去重

### 修复（A-1）

- **收尾改用 `lane.abort()`**（`server/engine/recovery.ts` 的 `settleStaleOperation`）。
  abort 把操作标成 `cancel_requested` 再驱动（`lane.js:1050-1085`），驱动器对它一律走
  `reconcileOperation`（`drive.js:35-36`、`drive/reconcile.js:102-139`）：`effect_pending`
  的调用落为中断结果、`planned` 的调用落为 "cancelled before completion"
  （`drive/tools.js:372-381`、`:437-438`），**不需要工具定义、不联系模型**。所以收尾
  阶段不会再有任何模型请求，也不会有看不见的审批卡片；毫秒级落定，原先 20 秒的
  `LANE_RESUME_TIMEOUT_MS` 与"放弃等待后 resume 仍在后台跑"的问题一并删除
- 收尾前从 `lane.watch().snapshot.operation.runningTools` 读出执行中被打断的调用，
  陈旧运行的 `runs.error` 点名这些工具（"……的结果未知，系统不会自动重试"），并在
  陈旧 runId 下记一条 `interrupted_effects` 事件
- **启动时主动收尾**：`server/index.ts` 在 `server.listen` 之前调用
  `settleInterruptedRunsAtStartup`——先查出 running / awaiting_approval 的运行所在会话、
  标 `sessions.needsResume`，运行 → interrupted；已批准/执行中的动作 → unknown
  （可能已生效），等审批的动作 → `expired`（一定未执行，原因写明）；然后在时间预算内（`STARTUP_SETTLE_BUDGET_MS`，默认 10 秒）逐会话落定，逐会话
  try/catch，坏 JSONL 不挡启动。没处理完的会话保留 `needsResume`，下次发消息时由
  `driveKumiRun` 懒收尾。driveKumiRun 在建 harness **之前**先等这个会话仍在进行的
  收尾（lane 状态是每个 harness 的内存快照，收尾结束前建好的 harness 会一直以为陈旧
  操作还在），最多等 `SETTLE_WAIT_MS`
- abort 时仍排在陈旧运行队列里的插话会丢失：`runs.error` 写明条数并提示重发
- 懒收尾发生在订阅事件**之前**，旧运行的工具事件不会出现在新运行的事件流里

测试：`tests/engine-wiring.test.ts` 的"限制 A(a)/(a')/(b)/(c)/(d)"。

### 修复（A-2）：模型自行重试时强制人工确认

A-1 之后剩下的是上面第 4 条的最后一种：用户发下一条消息后，模型看到"结果未知"，在
新运行里用同样的参数再调一次。新运行的 runId 不同，幂等键（`computeActionId`、HTTP
工具的 `X-Idempotency-Key`、技能脚本的 `executionId`）也不同，远端去不了重。

- **中断记录落库**：新表 `interrupted_effects`（迁移
  `server/db/migrations/1758000002000-InterruptedEffects.ts`，两种方言）。
  `settleStaleOperation` 在 **`lane.abort` 之前**用单独的 `tx()` 为每个执行中被打断的调用写一行
  （工具名、参数的稳定哈希 `argsHashOf`、陈旧 runId、toolCallId）。明确幂等的内置
  工具不记；`tool_*` / `mcp_*` 收尾时不知道配置与 annotations，一律记下，由调用时判断
- **工具幂等性分类**（`server/engine/tools.ts`，与 `approvalPolicy` 同处登记到
  `tc.idempotent`，`toolIsIdempotent` 读取）：load_skill / read_skill_file /
  search_memory / 三个记忆写入工具 / builtin 自定义工具 / HTTP GET 幂等；
  create_artifact、HTTP POST/PUT/PATCH/DELETE、run_skill_script、call_agent 非幂等；
  MCP 工具看 `annotations.readOnlyHint || idempotentHint`，都没有按非幂等。
  **未登记的工具一律按非幂等**
- **before_tool 守卫**（`server/engine/approval.ts` 的 `createApprovalHook`，排在"不需
  审批直接放行"之前）：非幂等工具、本会话存在同工具同参数哈希且未确认的中断记录 →
  **强制走审批**，工具本来不需要审批、或在 autoApprove 白名单里都一样。
  `approval_required` 带 `reason: "retry_after_interrupt"` 与 `interruptedAt`。人批准或
  拒绝后记录标记 `acknowledgedAt`；审批超时、运行被终止的强制拒绝不算确认，下次同样
  的重调仍会问
- **给模型的说明**：abort 落定后 lane 空闲，`lane.appendMessage`（`lane.js:1487-1520`，
  `state.operation === null` 时直接提交）追加一条 `role:"custom", display:false` 的消息
  （"……结果未知。如需再次执行其中有副作用的操作，先向用户说明情况并征得确认"——措辞有条件，因为 `tool_*` / `mcp_*` 要到调用时才分得出是否幂等）。Core 的 `convertToLlm`
  （`harness/messages.js:57-73`）把它作为 user 消息送给模型；会话详情接口与事件映射
  不展示 `display:false` 的消息。写入失败只记日志，守卫才是真正的防线
- **前端**：陈旧 runId 上的 `interrupted_effects` 前端看不见（它只跟当前运行，启动
  收尾时甚至还没有新运行），所以新运行开始时（`driveKumiRun`，accept 成功后）由
  `announceInterruptedEffects` 把还没提示过的记录认领到新 runId（`announcedRunId`）并
  补发一条——每条记录只在崩溃后的第一次运行上提示一次。审批卡片在
  `retry_after_interrupt` 时标题改为"上次执行结果未知，确认再执行一次？"并给出醒目说明，
  不再提供"以后自动允许"

测试：`tests/engine-wiring.test.ts` 的"限制 A-2(a)/(a')/(b)/(c)/(d)"与分类用例，
`tests/engine-tools.test.ts` 的 HTTP/builtin 分类，`tests/session-migration-read.test.ts`
的 `display:false` 过滤。

### 剩余边界

- **参数略有不同的"重试"识别不了**：守卫按参数的稳定哈希精确匹配（键顺序无关），
  模型换了一个字段值、多带一个可选参数，就是一次新调用，不会被拦
- **跨会话不识别**：记录按会话匹配，用户在新会话里让模型做同一件事不会被拦
- **HTTP GET 与 MCP 的 annotations 是信约定**：远端声明只读/幂等却有副作用时，重调
  不会被拦
- **记录不会过期**：模型一直不重调，记录就一直在（守卫一直有效）；只有人对一次重调
  做出决定才会确认它
- 收尾时 abort 成功、写库前进程又崩溃：中断记录**不会**丢——它在 abort 之前单独落库
  （id 由陈旧 runId + toolCallId 决定，重复收尾不重复写）；但陈旧运行的 `runs.error`
  与动作状态更新在 abort 之后，这种情况下仍停在启动清理写的通用文案

### 实测（A-1 之前）

探针复现：`mcpCallCount` 从 1 变成 2。

- **并发**重发不会叠加：会话级互斥（`activeRun IS NULL`）在 `resume()` 开始等待
  **之前**就同步占位，第二次请求被 409 直接拦住
- **顺序**重发会叠加：等超时失败后再点，每一次都触发独立的 `resume()`

### 影响面

所有**非幂等**工具。对外写入的 HTTP 工具首当其冲；MCP 工具同样中招
（探针就是用 MCP 复现的）。纯读取的工具不受影响。

### 触发概率

需要两个条件同时成立：

1. 服务器在工具执行中途终止
2. 用户随后重发

条件 2 是用户必然会做的——界面卡住了当然会重试。所以实际概率约等于条件 1 的概率。

**开发环境下很高**：`npm run dev` 是 `node --watch-path=./server`，改一行服务端代码
就会重启。生产环境取决于部署节奏和崩溃率。

准确的描述不是"异常路径下偶发"，也不是"某种常规操作必然"，而是
**"重启撞上工具执行窗口就必然发生"**。

> ### 关于"终止"到底包括什么（G 条修复后的现状）
>
> 上面写"服务器在工具执行中途终止"时，隐含假设是优雅停机会先把在途运行收干净。
> 这个假设一度**不成立**——`stop()` 只中止旧运行时的运行，harness 的在途运行完全
> 不被通知，于是每一次正常停机（含 Ctrl-C 和 `--watch` 热重启）都会触发 A。
>
> 这一条已经修掉（见下面的 G 条）：停机现在会发中止信号并**等待**在途运行落定，
> 默认宽限 5 秒。所以触发条件回到了真正的异常路径：
>
> - **崩溃**、`SIGKILL`、断电——handler 根本没机会执行
> - **工具不响应中止信号**，等满宽限期后仍被强杀
>
> 换句话说，G 的修复降低的是"能响应中止的运行"那部分概率，**不是全部**。
> A 仍然存在，只是不再是日常路径。
>
> **第二种情况比预想的更罕见**：端到端验证时用一个故意挂起 15 秒的 HTTP 工具
> 去构造它，没能触发——Kumi 侧的 `safeFetch` 接了 abort signal，中止信号一发
> 那次 fetch 立刻断开、运行随即落定。要真正走到超时分支，需要一个**在 Node 层面
> 阻塞、不响应 `AbortSignal`** 的调用（例如同步阻塞的原生扩展），一般的 HTTP 工具
> 和 MCP 工具都不是这种。

### 缓解

收尾路径的重复执行由 A-1 修掉，模型以同样参数自行重试由 A-2 的守卫拦下、交给人确认
（见上）。上面"剩余边界"里的情况仍只能靠用户自己核实：`runs.error` 与新运行里的提示
会点名是哪个工具的结果未知。

### 与旧运行时的对比

这条限制是新路径独有的，但旧路径有它自己的等价缺陷，而且更隐蔽：旧的 `LiveRun`
是纯内存对象，服务器一重启整个运行直接凭空消失，用户连"重发会不会重复"这个问题
都没机会问——消息就是没了。

---

## B. call_agent 子运行拿不到 MCP 工具（已修）

`server/engine/tools.ts` 把子运行的 `mcpServers` 硬编码成 `[]`，而且用的是同步的
`compileTools`，根本不建立 MCP 连接。主 Agent 能用 MCP 工具，它委派出去的子 Agent
用不了，并且**没有任何报错**，那些工具在子 Agent 眼里直接不存在。

已修：`mcpServers` 取目标子 Agent 自己的 `mcpIds`，改用 `compileAllTools`，连接在
`call_agent` 的 finally 里关闭。测试让子 Agent 的模型真的去调用 fixture MCP 工具，
断言远端收到调用、子运行 `toolCalls = 1`。

> ⚠️ 连接关闭这一步没有专门的断言，只是照 `driveKumiRun` 的同一写法接上。

---

## C. call_agent 子运行的事件没人订阅（已修）

原先的描述是"子运行的工具调用不出现在 SSE 流上"，只说对了表象。实际后果有三层：

1. **子运行里的审批没人能批**。`approval_required` 只发在子 runId 上，前端只订阅
   顶层 runId。子运行里任何要审批的工具（自定义工具、技能脚本，B 修好后还有默认
   `approval: true` 的 MCP 工具）都会干等到 `approvalTimeoutSeconds` 被拒
2. **批准过的动作停在 approved**。`tool_end` 负责把 actions 行推进到终态，靠的就是
   `subscribeLaneEvents`，子运行从没调用过它
3. 看不见子 Agent 在做什么

已修：

- 新增 `server/engine/run-tree.ts`，存放 `cascadeParent`（从 concurrency.ts 挪过来）和
  `rootRunOf`。单独成文件是因为 concurrency.ts 已经 import 了 approval.ts，approval.ts
  反过来 import 就会成环
- `approval_required` / `approval_decided` 除了发给子 runId，也发给顶层 runId
- 子 lane 调用 `subscribeLaneEvents`，事件完整记在子 runId 下；`tool_started` /
  `tool_finished` 额外转发到顶层，标签加 `子 Agent 名 · ` 前缀。**`text_delta`、
  `message_saved`、`assistant_started` 不转发**，否则子 Agent 的话会混进父 Agent 的
  回复里
- 父运行收到 `subagent_started { agent, runId }`，前端显示一条提示

测试：子运行审批出现在顶层 → 批准 → MCP 真的被调用 → actions 行落 `completed`；
工具事件转发、文本不转发、子运行自己的事件记在子 runId 下。三处转发分别做了靶向
篡改，各自精确打中对应用例。

**仍未覆盖**：子运行依然不能被单独 cancel/steer（只能随父运行级联中止），这一点
没变。

---

## D. 多层用量不上卷（已修）

第一层子运行的用量一直是上卷的（`toolContext.lane.recordUsage`，有测试守着）。缺的是
`childToolContext` 没有 `lane`，所以**孙运行**的用量在子运行那一层就断了。

已修：拿到子 lane 后赋给 `childToolContext.lane`。测试构造真实的 A→B→C 三层委派
（B 的模型真的去调 `call_agent`），断言 A 的会话用量是 21/9（B 两轮 14/6 + C 一轮
7/3），修复前停在 14/6。

---

> **关于 B / C / D 同源**：原计划的收敛方式是把 `call_agent` 和 `driveKumiRun`
> 抽成一个共享驱动函数。这次**没有做这项重构**，三条都是定点修复。原因是修复本身
> 只需要十几行，而重构要把两条已经各自打过多轮补丁的路径合并，回归面大得多。
> 两份驱动逻辑重复的问题仍然存在：以后改其中一条路径，要记得对照另一条。

---

## E. redactSecrets 不是通用密钥检测器（错误文案仍如此；展示层已另有脱敏，见 F）

`server/runtime.ts` 的 `redactSecrets` 只识别两种形状：`sk-` 前缀和 `Bearer <token>`，
外加 1200 字符截断。它现在只用于错误文案（`runs.error`、`run_finished`、`call_agent`
的失败消息、接口错误响应），这些地方的行为没有变。

工具输出、消息正文等展示路径改由 `server/redact.ts` 处理（见 F）：那边认识应用自己
知道的全部密钥明文，外加 Basic、JWT、GitHub/Slack/AWS 令牌、`kumi_` API Key、查询串
token 等常见格式，且不截断。两者都不是万能防护：不在应用密钥清单里、又不符合任何
常见格式的凭据仍会原样显示。

---

## F. 工具输出里的密钥进了事件流 / 数据库 / 会话接口（已修：展示层脱敏）

原先 `tool_finished.result`、`message_saved` 的消息正文、`actions.result` 与
`GET /sessions/:id` 都把工具输出原样交给浏览器。当初不修，是因为工具输出必须原样
到达模型、盲目套用 `redactSecrets` 会改坏它。

### 修法：只在展示层脱敏，模型输入一字不变

`server/redact.ts`：
- `makeRedactor(secrets)`：递归遍历 JSON，只替换字符串叶子，保持形状、不截断、不原地
  修改输入（输入常常就是模型那一侧的内存消息对象），幂等。替换成 `[已隐藏]`。
- 已知密钥（≥ 8 字符，长的先换）：原值、URL 编码形式、base64 / base64url 形式。
- 模式：`sk-…`、`Bearer …`（值须像令牌：≥ 20 个令牌字符且含数字）/ `Basic …`（值须
  能解码成 `user:pass`），两者大小写不敏感、保留前缀只遮值；JWT、`gh[pousr]_` /
  `github_pat_`、`xox[abpr]-`、`AKIA…`、`kumi_` + 43 位（本应用 API Key 的生成长度，库里
  只存哈希）；查询串里 `token/key/secret/password/api_key` 之类参数的值（`page_token`、
  `sort_key` 等分页 / 排序游标除外）。
- `collectWorkspaceSecrets(workspaceId)`：解密后的全部资源密钥（provider API Key、
  HTTP 工具 bearer、MCP bearer）、OAuth JSON 里的 access/refresh/id token 与 client
  secret、工作区沙箱密钥、工具与 MCP 资源 `data.headers` 里**名字像凭据**的 header 值
  （`authorization`、`cookie`、`set-cookie`，或名字含 key/token/secret/auth/password/
  session/signature）。`Accept: application/json`、日期之类的值不收集，否则正常输出会被
  遮得面目全非。
- 缓存：按工作区缓存，显式失效（`addResource` / `updateResource`、沙箱密钥写入、
  `oauth.ts` 的 `patchAuth`，失效后在事务上下文之外后台重载；在事务体里失效时重载推迟到
  事务落定之后（`data-source.ts` 的 `afterTx`），pg 不会读到提交前的旧值）+ 60 秒 TTL 兜底（多实例
  部署时别的进程改了密钥收不到通知）。重载时不在新清单里的旧值（轮换掉的 OAuth token、
  删掉的资源的密钥）再保留 10 分钟。资源删除本身不触发重载——多遮不会漏遮。事件回调是
  同步的，拿到的是"活"函数，每次调用都读缓存里的最新条目。

接入点（只动展示数据）：
- `server/engine/events.ts` 的 `subscribeLaneEvents`：`tool_started.args`、
  `tool_finished.result`、`message_saved.content/data`、`text_delta`、写
  `actions.result`。`text_delta` 不能逐段脱敏——真实 provider 一次只吐几个字符，每段
  单独落一行 events，拼起来就是原文。改用保留缓冲（`createStreamRedactor`）：只发出到
  最后一个安全边界（空白含换行、引号、括号、逗号分号，以及中文标点「，。！？；：、」）为止的文本，末尾没写完的词留着（最长
  max(最长已知密钥形式 + 16, 128) 字符），切点不落在已识别的匹配中间；文本块结束、
  退订时，以及**真正结束或打断文本块**的事件（显式白名单 `endsTextBlock`：消息
  开始/结束、文本/思考/工具调用内容块边界、流 done/error、tool_start、轮次/运行结束、
  挂起、中止、重试、压缩、导航开始）到来时把剩余部分发出，发出的各段拼起来等于全文
  脱敏。`queue_update`（插话 steer/followUp）、`config_update`、`value_update`、
  `usage` 等来自独立异步命令、可能夹在流式输出中间的事件，以及未知的新事件类型，都
  **不**冲缓冲——否则正在输出的密钥会被劈成两段发出。顶层运行（`wiring.ts`）与 `call_agent` 子运行（`tools.ts`）两个
  调用点都经过它，转发到顶层运行的那份用的是同一个已脱敏对象。
- `server/engine/approval.ts`：`approval_required.args`（含转发到顶层的那份）。
  `actions.args` 列保留原文（重试守卫按原参数比对）。
- `server/api.ts`：SSE `GET /runs/:id/events` 读出时再过一遍（幂等，兼顾历史事件）；`GET /sessions/:id`（含 `/export`）返回的每条消息的 `content/data`
  （JSONL 与旧 messages 表两个来源都覆盖）；`GET /runs/:id` 的 `actions[].args/result`。
- `interrupted_effects` 事件只带工具名 / 标签 / toolCallId，不带参数，无需处理；中断
  说明消息是 `display:false` 的 custom 消息，本来就不推给浏览器。

不动的（模型输入）：会话 JSONL、`lane.*` 调用、`after_tool`、`call_agent` 返回给父
Agent 的文本。`tests/redact-display.test.ts` 用回显 Authorization 头的 HTTP 工具跑真实
运行，断言密钥不出现在 events 表 / SSE / `actions.result` / 会话与运行接口，同时仍出现
在 JSONL 的 toolResult 与聊天 fixture 下一轮收到的请求体里（顶层与 `call_agent` 两条
路径）。

### 边界

- **JSONL 在磁盘上仍是原文**：那是模型每一轮重读的记录，不能改。它的保密性依赖
  `DATA_DIR` 的文件权限（与 `.encryption-key` 同一目录）。
- **只认识应用自己知道的密钥和常见格式**：工具从别处拿到、应用不知道的密钥，只有符合
  上面某个模式才会被遮住。误伤只影响展示（例如一段长度 ≥ 8 的 header 值恰好出现在
  普通文本里也会被遮），不影响模型。
- 冲缓冲白名单是对照当前 pi-agent-core / pi-ai 的事件类型定的；升级后新增的事件类型
  默认不冲（最坏只是文本晚一点显示，退订时兜底），但如果新增的是"结束文本块"类事件，
  需要补进白名单，否则那一段文本要等到下一个白名单事件才显示。
- `text_delta` 保留缓冲的边界：本身含空白 / 引号 / 中文标点的密钥还没写完时，前半截可能已经
  发出；超过上限仍没有边界的超长令牌会被强制切开，只能靠已知值 / 模式各段分别认。
- **模型根据工具输出创建的记忆（memory）与资产（artifact）原样返回**：它们是资源，不走
  上面的展示路径。这是有意的——对它们脱敏的话，用户编辑保存时会把 `[已隐藏]` 写回去，
  下一轮再喂给模型，等于改了模型输入。
- 失效后到后台重载完成之间（毫秒级），新密钥只靠模式兜底；OAuth token 轮换后，旧
  token 不再在已知清单里（它已失效）。
- 本次改动之前落库的历史数据：SSE 回放、`GET /runs/:id` 与会话接口读出时会再脱敏一遍，
  但 events / actions 表里存的仍是原文。

---

## G. 优雅停机不中止 harness 的在途运行（已修）

`server/index.ts:113` 的 `stop()` 只遍历 `liveRuns`（旧运行时的表），把它们逐个
abort 并拒掉待审批。`index.ts` 对 `server/engine/` 下的任何东西**没有一个引用**。

所以切换之后，服务停止时：

- `harnessRuns` 里在途的运行不收到任何通知
- `cascadeLanes` 里的 lane 不被 `requestAbort`
- 待审批不被拒绝，直接被 `setTimeout` 强杀

**这是迁移时漏接的一根线，不是设计缺陷**，也不是新引入的 bug——旧路径一直做着这件事，
新路径只是没被接上。

**它的真正危害是放大 A 条**：停机时工具执行到一半被硬杀，lane 状态留在 JSONL，
那次调用的外部结果就成了未知。A-1 之前，下次用户发消息会触发 `resume()`，续接的
模型请求可能再调用一次同一个工具；A-1 之后改为用 `abort()` 落定（启动时或下次发消息
时），不再重跑，但"上一次到底生效没有"仍然只能靠人核实。详见 A 条。

### 修法

需要的东西都已经存在，缺的只是在 `index.ts` 里接上，大约十行：

- `server/engine/concurrency.ts` 导出 `harnessRuns`、`abortRunCascade(runId)`
- `server/engine/approval.ts` 导出 `forceRejectPendingApprovals`

遍历 `harnessRuns` 的 key，逐个 `abortRunCascade`，再拒掉待审批即可。

### 状态：已修

`server/engine/concurrency.ts` 新增 `drainHarnessRuns(graceMs)`——发中止信号，
然后 `await Promise.allSettled([...harnessRuns.values()])` 真正等待落定，超时则放弃
并打印警告（不静默）。`server/index.ts` 的 `stop()` 改为 async 并调用它，宽限期默认
5 秒，`SHUTDOWN_GRACE_MS` 可覆盖。

**关键在于"等待"而不是"发信号"**：`abortRunCascade` 只发信号就返回，如果紧接着
`process.exit`，对一个正在飞行中的工具调用来说和完全不发信号没有本质区别。

测试 5 条，三种形式的靶向篡改各自精确打中不同的测试：去掉等待 → 两条等待测试红；
去掉超时保护 → 测试挂住；不发信号 → 两条信号测试红。

### 端到端验证（由另一个会话独立执行）

用一个故意挂起 15 秒的 HTTP 工具 fixture，每次被调用往日志追加一行——跨服务重启
也能数出工具被调了几次，这是"是否重跑"的硬证据。单进程起服（不用 `--watch`，
避免父进程拉起新子进程造成"停机很快"的错觉），`kill -TERM` 精确命中工具飞行窗口。

| 检查项 | 结果 |
|---|---|
| drain 是否真的等待 | `停机：1 个在途运行已全部落定` —— 走 `settled: true` 分支，不是 700ms 兜底 |
| 运行是否干净落定 | `status = cancelled`，`activeRun` 为空，会话未被锁死 |
| **重发是否重跑工具** | **工具调用次数 = 0**，持续监控 50 秒；返回新 `runId` 而非 `LaneBusy` |

第三项是决定性的：重发的消息明确要求不要调用任何工具。如果陈旧操作还挂在 lane 上，
当时的 `resume()` 收尾会续接一轮模型请求并可能再调用工具；工具没被调用，说明 lane 是
干净的。（这次验证早于 A-1；A-1 之后收尾改用 `abort()`，不再联系模型。）

> ⚠️ **超时分支（`settled: false`）只有单元测试覆盖，未经端到端验证。**
> 原因见 A 条里的说明：构造不出会走到那里的真实工具。

---

## H. 早到的取消被静默丢弃（已修；原标题"取消对正在进行的模型流不生效"是误诊）

### 原先的诊断是错的

本条最初写的是"单轮纯文本生成中间没有 gate 检查点，所以取消要等整段输出结束"。
**这个机制判断不成立**：`requestAbort` 在库内部会 `drive.signalAbort()`，直接 abort
传给 `streamSimple` 的 `gate.signal`（`pi-agent-core` `lane.js` 的
`requestOperationAbort` → `effect-gate.js` 的 `signalAbort`），provider 的 fetch 与
demo provider 的逐 chunk `throwIfAborted()` 都接着这条信号。新增的用例
"取消能打断正在输出的模型流"在修复前就是绿的——等到第一条 `text_delta` 落库后再
取消，拿到的就是 `cancelled`。

### 真正的根因：两个竞态窗口

集成测试里的取消是 `begin` 之后**立刻**发出的，落在运行起步阶段：

| 窗口 | 当时的状态 | 旧行为 |
|---|---|---|
| ① lane 登记之前（`compileAllTools` / `createHarness` / `setModel` 期间） | `harnessRunLanes` 里查不到 | `cancelKumiRun` 什么都不做，返回 `{ok:true}` |
| ② lane 已登记、`accept` 未落定 | lane 上还没有这个 operation | `requestAbort` 返回 mismatch，被 `.catch` 吞掉 |

两种情况接口都返回 200，运行却一路跑到 `completed`。**超时计时器有同样的问题**：
超时恰好在窗口 ② 触发时同样被吞，那次运行就失去了时限保护。

### 修法

- `harnessTopLevelRuns`：从 `runWithHarness` 登记到驱动 Promise 落定，比 lane 早。
  `cancelKumiRun` 据此认出在途运行，**先记原因**，有 lane 才立即级联中止
- `driveKumiRun` 在 accept 之前检查 `harnessCancelReasons`（原先只检查超时专用的
  `timedOut` 标记，现合并），有原因就跳过 accept/drive，直接落 `cancelled`
- accept 成功之后、drive 之前再检查一次，有原因就 **await** 补发 `requestAbort`——
  drive 循环每一步开始前都检查 `cancel_requested` 标记，于是直接落定为 aborted

### 测试覆盖

- 集成测试的取消用例重新断言 `cancelled`（原先因 H 放宽成 `cancelled` 或 `completed`）；
  "取消接口返回 200"那一层保持不变
- 新增"流中途取消"用例，守住"信号能打断在飞的生成"
- 靶向篡改：`cancelKumiRun` 退回只看 lane → 用例红；accept 前检查与 accept 后补发
  **同时**去掉 → 用例红

> ⚠️ **两处检查单独去掉任意一处都不会变红**。它们互为兜底：对窗口 ① 的取消，
> accept 后补发也能接住。只由 accept 后补发处理的窗口 ② 在集成测试里构造不出来
> （那段只隔着几个 await），没有专门的测试守它。

仍然存在的一条极窄窗口：取消恰好在 `lane.drive()` 已被调用、但库内部还没把这次
drive 设为 active 的瞬间到达。这时是否会生效，取决于库内部命令的提交顺序，没有验证过。

---

## I. 删除会话不删除对话正文（已修）

迁移前 `messages.sessionId REFERENCES sessions(id) ON DELETE CASCADE`，删会话时数据库
连带删消息。迁移后正文搬进 `data/sessions/<ws>/<sid>.jsonl`，而 `DELETE /api/sessions/:id`
只执行 `DELETE FROM sessions`——**全仓库没有任何一处删除 JSONL 文件**。

结果：用户删掉会话，完整对话记录永久留在磁盘上。**这是隐私问题，不只是占空间。**
发现时本机就有 3 个孤儿 JSONL（sessions 表已无对应行）作为实证。

已修：`78745bb`（`deleteSessionStorage` + DELETE 分支调用）。范围仅此一处——
没有工作区删除端点，所以不存在"删工作区泄漏整个目录"的同类问题。

---

## 附：一条体验瑕疵（A-1 已消除）

原先 `LANE_RESUME_TIMEOUT_MS` 硬编码为 20000 毫秒：服务器在审批等待窗口期间崩溃时，
恢复分支必然走满这 20 秒然后超时，提示文案还写着"已尝试自动恢复"。

A-1 把收尾改成 `lane.abort()`，毫秒级落定，这个常量随之删除；等审批的调用直接落为
cancelled，对应的审批动作落为 `expired`（原因"服务重启，审批已失效，工具未执行"）。
现在唯一的等待上限是 `SETTLE_WAIT_MS`（默认 30 秒，与运行自身的 `timeoutSeconds`
取小者），只在收尾本身卡住时才会触发，超过就让这次运行失败并提示稍后重试，
`needsResume` 保留给下一条消息再试。
