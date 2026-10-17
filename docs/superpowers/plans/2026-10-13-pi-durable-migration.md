# pi 1.x（pi-durable）一步到位迁移：实施计划

调研：`docs/research/2026-10-12-pi-1.1-upgrade.md`（下称「调研」，在 `chore/pi-1.1` 分支）。分支 `feat/pi-durable`（worktree `/Users/nathan/Downloads/kumi-durable`，基于 `chore/pi-1.1` 7da4fae6）。

交付标准（用户原话）：
- 「早晚要升级到 1.1 版本之上，早处理后续迭代更方便，历史包袱也小」。
- 「不管怎么做，核心目的是升级一步到位，用到最新的特性」。

所以本计划的终点不是「功能对等」，而是：**pi 最新版（目前 1.1.0）+ 调研第 4 节里有用的新特性全部用上 + 旧 harness 与 pi-agent-core 0.x 全部删除**。中间版本（0.99.2、1.0.4）都不单独合进 main。

---

## 0. 已拍板事项

1. **终点版本**：`@earendil-works/pi-durable`、`pi-ai`、`chord`、`pi-mcp` 统一锁 **1.1.0**（精确版本，不用 `^`；pi-durable 标 Experimental，升级要人看 CHANGELOG）。`pi-agent-core` 删除（1.x 只剩 `Agent` 循环，Kumi 不用）。
2. **一次合并**：基础 / 运行 / 恢复 / 收尾四批在 `feat/pi-durable` 上连续做，全部完成、统一验收后才合进 main。批与批之间不发版。
3. **不做兼容**（系统未上线）：旧会话格式（session_meta.storageVersion = 1 的提交日志、JSONL 会话目录）不迁移；收尾批删掉读取它们的代码。旧的 `transport: "sse"` MCP 连接选项删掉。
4. **适配层**：所有 pi-durable 接触点收进 `server/engine/durable/`（storage、tools、generation-params、extensions、events-map、ownership…），业务代码只 import 这一层。Experimental API 漂移时只改这一处。
5. **单一 Storage 粒度**：一个 Kumi 会话 = 一个 durable Storage（`session_commits` 里一个 sessionId，`storageVersion = 2`）。会话里的子 Agent、分支、压缩都是这个 Storage 里的不同 conversation / task。
6. **原型批的依赖别名**（`pi-ai-next`）只存在于本分支的原型阶段；基础批把 `@earendil-works/pi-ai` 本身升到 1.1.0 后删掉别名。

---

## 1. 原型批结果（本批，已完成）

代码：`server/engine/durable/{storage,tools,generation-params}.ts`（不接入任何现有运行路径）；测试：`tests/durable-spike.test.ts`。

依赖：`@earendil-works/pi-durable@1.1.0`、`@earendil-works/chord@1.1.0`、`pi-ai-next`（= `@earendil-works/pi-ai@1.1.0` 的别名）与现有 0.99.2 并存（`pnpm-workspace.yaml` 的 `minimumReleaseAge` 为 2 天，1.1.0 已满期，正常安装，无例外）。

| 用例 | 结果（sqlite 与 pg kumi_on9 都通过） |
|---|---|
| A 正常调用：模拟审批的 beforeTool 放行 → defineTool 包装的 Kumi 工具（`replay: "unsafe"`）执行一次 → 作答 | 通过（MemoryStorage、DurableDbStorage 各一遍） |
| B beforeTool 等审批时关闭 → 重开 resume | 通过：钩子重跑 1 次（asked = 2），工具只执行 1 次；审批动作号用 `api.memo` 首写者胜，两次拿到同一个 |
| C execute 中关闭 → 重开 | 通过：模型得到 `isError` 结果「Tool record_order was interrupted and may have partially run」，工具不重跑（runs = 1） |
| D `registerStorageConformance`（1.1.0 套件 24 例，含双向分页） | 通过；外加「一轮完整运行后重开、会话 / 条目 / 任务 / 提交 / 文档逐项相同」与「落后实例提交被 `(sessionId, seq)` 主键拒绝、内存不变」 |
| E provider 层注入 temperature / maxTokens | 通过（见 1.3） |
| F 积分不足的请求前拦截 | **钩子做不到，provider 层可以**（见 1.4） |

### 1.2 pi-ai 1.x 与 `createKumiModels` 的兼容结论

- **接口层兼容**：Kumi 用到的 pi-ai 符号（`createModels`、`createProvider`、`ApiKeyAuth`、`Model`、`Provider`、`normalizeContext`、`getCurrentTools`、`validateToolArguments`、`api/openai-completions|anthropic-messages|openai-responses` 的 `stream / streamSimple`、`providers/all` 的 `builtinProviders / getBuiltinProviders`、`utils/event-stream` 的 `AssistantMessageEventStream`）在 1.1.0 全部还在，签名不变。`createProvider({ id, name, auth: { apiKey }, models, api: { [api]: { stream, streamSimple } } })` 的形状与 0.99.2 相同，硬约束 1–3（provider 主键、safeFetch 绑在闭包、apiKey 只在 resolve 里取）照旧成立。
- **1.1.0 的破坏性变更**「流函数必须返回 `AssistantMessageEventStream`」：Kumi 的三个包装层（`withSamplingGuard`、`withMandatoryReasoningRetry`、`kumi-catalog` 的 responses 包装）都是 `new AssistantMessageEventStream()`，满足。原型 E 用 0.99.2 版的包装层包 1.x 的 `openaiStreamSimple`、交给 1.x 的 Models / pi-durable 跑通，说明运行时也是鸭子类型兼容（pi-ai 内部没有 `instanceof` 检查）。基础批统一到一个 pi-ai 后这个问题消失。
- **要改的一处（安全）**：1.0.3 起 `azure` provider（原 `azure-openai-responses`）也提供 `openai-completions` 模型，会通过 `catalog.ts` 的 `ALLOWED_BUILTIN_APIS` 白名单，而它的 endpoint 来自运营方的 `AZURE_OPENAI_*` 环境变量——**必须把 `azure` 加进 `EXCLUDED_BUILTIN_PROVIDERS`**（基础批 F1，带测试）。
- **白送的**：`AssistantMessage.durationMs`（每次模型响应耗时，单调时钟）；`server_busy`、Mistral `finish_reason: error` 自动重试；输出上限按 3.5 字符/token 估算（减少超上下文失败）；Claude Haiku 5.5 进目录；Anthropic `inline-tools` beta（中途改工具不打掉缓存，1.0.1）。
- **pi-durable 与 Models 的关系**：Harness 只用 `models.getModel(provider, modelId)` 与 `models.streamSimple(...)`；`createKumiModels(ctx)` 返回的 Models 直接作为 `HarnessOptions.models`。但它现在每次运行新建一份（按工作空间读 provider 资源），而 durable 的 Harness 是长期对象——基础批改为「每个工作空间一份 Models，provider 资源变更时 `setProvider` 热替换」（Models 本身支持增删 provider）。

### 1.3 before_payload 的替代：可行

- pi-ai 1.x 的 `StreamOptions` 自带 `temperature`、`maxTokens`、`toolChoice`、`onPayload`；各 API 实现自己把它们落到请求体的正确字段（openai-completions 按 `compat.maxTokensField` 写 `max_tokens / max_completion_tokens`，anthropic 处理 thinking 与 temperature 互斥）。所以**不需要改请求体**，在 Kumi 构造 Provider 的闭包里把参数并进 options 即可（`server/engine/durable/generation-params.ts` 的 `withGenerationParams`，与 `withSamplingGuard` 同一层叠法）。
- 「按会话」靠 `options.sessionId`：pi-durable 每个 conversation 有持久的 `pi.provider` 文档（UUIDv7），每次请求作为 `sessionId` 传下来，跨重启 / 重试 / 压缩不变。运行开始时读出（或建出）它，登记 `sessionId → Agent 生成参数`；恢复时重登记。
- 原型 E 证明：经 Kumi 的 `modelFor()` + 采样 / 推理重试包装 + 真实 `openai-completions` 实现，登记过的会话请求体里 `temperature: 0.3, max_tokens: 777`，没登记的不带温度、`max_tokens` 用目录值。
- 其余 before_payload 用途：loop-guard 收尾轮的 `tool_choice: none` 用 `toolChoice` 参数；更紧的 `max_tokens` 用 `maxTokens`；Anthropic「历史有工具块、本轮无工具」的占位工具用 `onPayload`（仍是 provider 层，按 api 改写，代码从 `generation.ts` 原样搬）。**轮数上限**不在这里：`afterTools` 计数，达到上限时登记「收尾轮」参数（`toolChoice: none`），收尾轮仍调工具就 `conversation.abort()`。

### 1.4 积分不足的请求前拦截：钩子不行，provider 层行

- **实测**：pi-durable 的钩子抛错一律「报告后吞掉」（`scheduler.ts` `hooks.each`：`catch → report`，只有任务已中止时才往上抛）。`beforeRequest` 抛「积分不足」后模型请求**照样发出**（原型 F 第 1 例）。唯一例外是 `beforeTool`：它的抛错会被当成 block（`tool.ts`）。
- **结论（影响运行批的所有钩子）**：不能靠钩子抛错来拦截或中止。要拦截就用 hook 的返回值（`beforeTool` 的 `block`、`onYield` 的 `continue`），要中止就调 `conversation.abort()`，要在请求前拒绝就放在 provider 层。
- **做法**：`generation-params` 的 `deny`。登记了 deny 的会话，provider 包装层不发请求，直接返回一条 `stopReason: "error"` 的消息。这条文字不能命中 pi-ai 的可重试模式，pi-durable 把它记成本轮回答，并以 `unanswered / model_error` 结束运行。补足积分、清掉 deny 后可以接着提交（原型 F 第 2 例）。计量模块在 `afterResponse` 里看到余额不足时设 deny，在加购或续费时清掉。

### 1.5 pi-ai 能否直接升到 1.1.0（基础批 F1 的前提）

`pi-agent-core@0.99.2` 对 pi-ai 是普通依赖 `^0.99.2`，不会解析到 1.x。所以根上的 `@earendil-works/pi-ai` 可以直接升到 1.1.0，旧 harness 在过渡期继续用它自己的 0.99.2。Kumi 传给旧 harness 的 Models 改由 1.1.0 构造（原型 E 已证明两版包装层之间按鸭子类型兼容）。这要在 F1 跑全量确认；跑不通就退回别名并存（`pi-ai-legacy`）。

---

## 2. 版本差异：1.0.4 → 1.1.0（影响后续批次）

原型直接在 1.1.0 上跑。下表记的是 1.0.x 到 1.1.0 的变化，以及各自要在哪一批处理：

| 差异 | 包 | 影响 | 处理批次 |
|---|---|---|---|
| **破坏**：Storage 必须支持 `ConversationQuery / EntryQuery / TaskQuery / SubmissionQuery` 的新 `order` 字段，游标按返回方向续页 | durable | `DurableDbStorage` 的全部查询都交给公开的 `MemoryStorage`，已经满足：1.1.0 套件 24 例在 sqlite 和 pg 上都通过 | 已完成 |
| **破坏**：`TaskRuntime.context(id, ctx, at)` → `context(id, ctx, { at })` | durable | 原型没用；自定义任务（子 Agent 后台任务、审批轮询任务）按新签名写 | 恢复 |
| **破坏**：流函数必须返回 `AssistantMessageEventStream` | pi-ai | 已满足（1.2 节） | 基础 |
| 首条 system 消息与压缩 / reset 后的基线放在上下文最前（#10542） | durable | 中途改工具（deferred-tools / 搭建模式）不再整段重写 Anthropic 缓存——**这是「按需加载工具保住缓存」能成立的前提，1.0.4 上不成立** | 运行 |
| `pi.tool-result` 与 `AssistantMessage` 带 `durationMs` | durable / pi-ai / agent | 运行详情显示模型耗时、工具耗时 | 运行 |
| 任务记录带 `startedAt / endedAt`，`inspect()` 可见 | durable | 运行详情、卡住的任务排查 | 运行 / 恢复 |
| `ToolExecutionApi.models`、`HookApi.models` | durable | 工具 / 钩子里直接发模型请求（会话标题、起草、分类器路由）用同一份 Models、同一套凭据与包装，替代 `meteredStream(streamFor(provider))` 的旁路 | 运行 |
| `Conversation.context(ctx, { at })` | durable | 分支预览 / 「从这里重新生成」前看某条之前的上下文，不用先 fork | 收尾 |
| `ScanOrder`（最新的任务 / 提交优先） | durable | 运行列表、任务面板分页 | 运行 |
| `settings.contextRetentionMs` 与增量 `runtime.context()` | durable | 长会话每次请求不再重读全部条目；多实例下内存占用要设上限（建议 2 分钟） | 运行 |
| `openDurableObjectSqliteStorage` | durable | 与 Cloudflare 平台部署相关，暂不用（理由：Kumi 主库是 sqlite / pg） | — |
| openai-decisions 分类器（`gpt-6-luna`）、`ClassifierContext.images` | pi-ai | 分类器路由（第 3 节） | 运行（评估） |
| MCP：OAuth 函数可中止（`signal`）、`close()` 不再刷新 token | pi-mcp | 授权页取消、断开连接更快 | 运行（MCP） |
| codemode `console: true` 标记 | pi-codemode | 不用（理由见第 3 节） | — |

---

## 3. 新特性逐条纳入

| 新特性 | 版本 | Kumi 用法 | 替代 / 简化的自研 | 批次 |
|---|---|---|---|---|
| 持久化：提交前不显示、部分输出 100ms 落盘 | durable 1.0 | 会话正文、进行中的生成与工具输出全部在 `session_commits` | `db-session/storage.ts`（深引用内部路径）、`events.ts` 自己落进行中状态 | 基础 / 运行 |
| 恢复：任务检查点 + `resume()` + `replay` | durable 1.0 | 重启 / 发版不打断运行；非幂等工具得到 interrupted | `recovery.ts` 大部分（约 400 行） | 恢复 |
| 插话排队：inbox `whenBusy: steer / followUp / reject`、可撤回 | durable 1.0 | 运行中发消息、排队、撤回 | wiring 的 steer / followUp / nextRun 队列（约 300 行） | 运行 |
| 幂等提交 `requestId` | durable 1.0 | HTTP `Idempotency-Key` → `requestId` | 运行层去重（HTTP 层保留） | 运行 |
| 后台压缩、超长自动压缩重试一次、`beforeCompact` | durable 1.0 | 按 Agent 的压缩设置走 `settings.compaction` getter | 同步压缩与 `compactionSettingsFor` 的调用方 | 运行 |
| 子会话委派（任务拥有的 conversation、取消自下而上、后台任务） | durable 1.0 | `call_agent` 改为任务拥有的子会话；长任务子 Agent 用后台锚任务 | `call_agent` 的 `harness.lane / accept / drive`、用量上卷、子运行恢复 | 恢复 |
| 内置用量 `pi.usage` + `afterResponse` | durable 1.0 | 每次尝试（含失败 / 中断）在 `afterResponse` 计量写 `usage_events`；`pi.usage` 供运行详情汇总 | events.ts 的 usage 分支、lane 名过滤、子 lane 重复计 | 运行 |
| 中途改工具且保住提示缓存（`configure({tools})` 位置条目 + Anthropic inline-tools） | durable 1.0 + 1.1 修复 / pi-ai 1.0.1 | deferred-tools、搭建模式、本体动作「打开后马上能用」都改 `configure({ tools })` | `lane.setActiveTools` 及运行开始时的重置（durable 的 configure 是持久的，按会话保存） | 运行 |
| system prompt section（只重发变了的） | durable 1.0 | Agent 指令、技能目录、本体目录、子 Agent 列表、「关于你」各一节 | `harness.ts` systemPrompt 回调整段拼接 | 运行 |
| `durationMs`（模型 / 工具耗时）、任务 `startedAt / endedAt` | 1.1.0 | 运行详情每步显示耗时；计量记录模型耗时 | events 里自己打的时间戳 | 运行 |
| `watchEvents` / `viewState` / `watch` | durable 1.0 | `watchEvents` 映射写 events 表，run-follow / SSE 不变；任务面板用 `taskGraph` | `events.ts` 的 lane.watch 映射重写 | 运行 |
| `fork(at)`、`context({ at })` | durable 1.0 / 1.1 | 分支 = 同一 Storage 里的 fork conversation | `branches.ts` 的 `navigateTree` | 收尾 |
| ExecutionEnv（openBinaryReader / openDirReader / watch / argv exec）+ `registerEnvConformance` | durable 1.0.3 | 远端沙箱 env 补齐新方法，跑一致性套件 | `sandbox-env.ts` 现有实现补齐 | 运行 |
| pi-mcp：OAuth（iss、application_type、step-up、CIMD、可中止）+ streamable-http / stdio | 0.99–1.1 | 换掉 `server/mcp.ts` 的 SDK 传输与 `server/oauth.ts` 的 SDK OAuth 底层；去掉 `transport: "sse"` 选项 | 约 30–60 行 + 后端去掉 `@modelcontextprotocol/sdk`（前端 ext-apps 仍要它） | 运行（MCP 子任务，可与主线并行） |
| 分类器模型 `models.classify()`（choice / score / bool） | pi-ai 0.99 / 1.1 | **评估后再定**：意图路由（搭建模式触发、本体选择、资产提示）。现有分类器 API 只有 openai-decisions、Cloudflare Clef、typesafe、llama.cpp，都不在租户连接白名单里；可行做法是平台托管（Kumi 模型）一个分类器、计量来源「意图判断」。评估标准：比关键词规则准确率高、延迟 < 300ms、单次成本 < 0.05 积分；达不到就继续用关键词 + 主模型 | 关键词触发（`createOntologyIntentHint`、资产提示） | 运行（评估任务 R9） |
| `ToolExecutionApi.models` / `HookApi.models` | 1.1.0 | 工具与钩子里发模型请求共用同一 Models | `meteredStream` 在运行内的用法 | 运行 |
| 每会话 provider sessionId（提示缓存 / 会话亲和） | durable 1.0.2 | 白送；OpenRouter 等会话亲和 | — | 基础 |
| `samplingParamsByThinkingLevel` | pi-ai 1.0.2 | 不用：Kumi 没有按思考档位调温度的需求 | — | — |
| `onProviderStreamEvent` | pi-ai 0.99 | 不用：暂无核对 service_tier 的需求 | — | — |
| codemode（QuickJS 脚本调工具） | 0.99+ | 不用：与「按意图加载工具」路线重复，新执行面安全评审成本高 | — | — |
| pi-env（远端 ExecutionEnv + SSH 守护进程） | 1.0.4 | 不用：Kumi 沙箱是平台托管 HTTP 服务，不走 SSH | — | — |
| JSONL / node SQLite / Cloudflare DO 存储 | durable | 不用：Kumi 存储在主库（sqlite / pg），自写 `DurableDbStorage` | — | — |
| 扩展注册表热替换（`registry.install` 同名替换） | durable 1.0 | 技能 / 工具配置变更时替换扩展，新请求立即用新代码 | 每次运行重编译工具表的一部分 | 运行 |

---

## 4. 自研机制在新运行时下的对应做法

| Kumi 机制 | 现在（0.99.2） | durable 1.1 的做法 |
|---|---|---|
| **deferred-tools**（`server/engine/deferred-tools.ts`，load_mcp_tools，main 上已加 ontology 家族；single-assistant 批 2 加 load_integration） | 工具全部编译进 harness，`lane.setActiveTools` 只激活一部分；每次运行开始重置 | 工具全部装进 Kumi 扩展（`defineExtension({ tools })`），会话的 `pi.agent.tools` 用 `configure({ tools: [...] })` 选出当前可用的；`load_mcp_tools` 在 `execute` 里 `api.commit(tx => configure(tx, convId, { tools }))`，**下一次请求**生效（与现在「下一轮」一致）；变化以位置 system 条目写进记录，Anthropic 走 inline-tools，缓存保住。「只在本次运行有效」改为「运行结束时（`onYield` 或运行收尾）`configure` 回初始集」；也可以决定保留到会话结束（更省缓存，产品决定，默认保持现语义） |
| **sampling.ts** | provider 闭包包装 + 能力表 + 400 自愈 | **不变**，原样保留在 provider 层（它本来就不是 harness 钩子）；`generation-params` 包在它外面，先并参数再由它按能力表去掉不接受的字段 |
| **出处 sources**（`server/engine/sources.ts`，main：after_tool 记录、before_run 清零、`sources_used` 事件；`tool-hooks.ts` 的 `[step:id]`） | 钩子 + 运行注册表 | `afterTool` 钩子记录（同一个 `sourcesFromTool`），写进一个会话文档 `kumi.sources`（`defineDoc`，scope conversation、history latest），与工具结果同一次提交；`sources_used` 由 `watchEvents` 看到文档变化时发；`[step:id]` 标注仍在 `afterTool` 改写结果。崩溃恢复后出处不丢（现在在内存里） |
| **隐藏提示钩子**（asset hints、chat history、本体意图、UI 上下文、语言提醒、loop-guard 提醒、提问提醒） | `before_run` 追加 `role: custom, display: false` 消息；`transform_context` 每次请求改上下文 | 两类：①**一次性、要进记录的**（chat history、asset hints、本体意图、UI 上下文快照、重试提示）→ 自定义条目 `defineEntry("kumi.hidden")`，`model` 为 user 消息、前端不渲染；与用户输入同一次提交（submit 前 `conversation.commit(tx => tx.entry(...))`，或 `submit({ type: "write" })` 排在输入前）。②**每次请求都变的**（语言提醒、日期、loop-guard 重复提醒、UI 状态尾巴）→ `beforeRequest` 改 messages（只影响本次请求，不入记录）；日期放 section 会打掉缓存，所以放 `beforeRequest` 追加在末尾。③**提问提醒**（before_run_end ask nudge）→ `onYield` 返回 `{ continue: "…" }`（会写成一条用户消息；需要不显示时前端按 `kumi.nudge` 标记隐藏——实现时验证 `continue` 能否带自定义条目，不能就改为 `onYield` 里 `tx.entry(kumi.hidden)` + `continue: ""`） |
| **个人记忆注入**（`server/memory/inject.ts`） | 「关于你」拼进 systemPrompt；chat history 用 before_run 隐藏消息 | 「关于你」→ section `about-you`（内容只在记忆变化时变，缓存友好）；chat history → 第一类隐藏条目；`runEligibility` 不变（按会话 kind / 所有者） |
| **计量 meteredStream**（`server/billing/meter.ts`） | 运行内：events.ts 看 lane usage 行；运行外：`meteredStream(streamFor(provider))` | 运行内：`afterResponse` 钩子（每次尝试计一次，含失败和中断）调 `meterModelUsage`。积分不足时登记 provider 层的 `deny`：钩子抛错拦不住请求，原型 F 已验证 deny 能让运行干净结束。子会话用量各自计一次（子会话有自己的 afterResponse，父不重复计——修掉 spec §12 的重复计）。运行外（会话标题、起草、评估、记忆整理）：继续 `meteredStream`，但底层换成 1.1 的 Models（同一 provider 包装）；在工具 / 钩子里发的改用 `api.models` |
| approval.ts + human-wait.ts | before_tool 进程内等待；重启后 expired | `beforeTool` 里等（原型 B 验证：关闭时钩子被中止、重开重跑，审批动作号用 `api.memo` 首写者胜保持不变，决定在 actions 表里就直接放行）；等待改为「轮询 actions 表 + 进程内唤醒」，跨实例、跨重启有效；超时 / 提醒 / waitedMs 仍由 Kumi 管 |
| loop-guard.ts（重复检测、轮数上限、收尾轮） | before_tool / after_tool / transform_context / before_payload / turn_end / before_run_end | `beforeTool`（重复调用拦截）、`afterTool`、`afterTools`（计轮数）、`beforeRequest`（提醒）、provider 层 `toolChoice: none`（收尾轮）、`onYield`（提问提醒） |
| tool-hooks.ts | after_tool | `afterTool` |
| call_agent | 子 lane | 任务拥有的子会话（`api.commit` 里 `tx.createConversation({ ownership: { kind: "task", taskId } })`，`replay: "safe"` + `requestId`），见上游 example 22 / 23 |
| recovery.ts | 启动时标 interrupted、`lane.abort()` | 拿到所有权后 `harness.resume()`；只保留「所有者失联」的接管与提示 |
| events.ts / run-follow.ts | `lane.watch()` → events 表 | `watchEvents()` → events 表（形状映射重写）；run-follow 不变 |
| telemetry.ts | pi-agent-core 的 TelemetryContext | 自己在 `beforeRequest / afterResponse / beforeTool / afterTool` 打 span 写 spans 表（用 `durationMs`、`startedAt / endedAt`） |
| branches.ts | `navigateTree` | `fork(at)`，分支 = fork conversation；前端兄弟分支列表读 Storage 里的 fork 关系 |
| sandbox-env.ts | ExecutionEnv（0.99） | 补 `openBinaryReader / openDirReader / watch / argv exec`，跑 `registerEnvConformance` |
| 多实例（process-lock、instance.ts、`activeRun IS NULL`） | 运行级条件更新 | 会话所有权租约（基础批） |

---

## 5. 分批计划

工作量按一人全职估；总计约 **5–7 周**（比调研估的 4–6 周多出新特性部分）。

### 5.1 基础批（约 1.5 周串行，并行拆成 5 个子任务后约 3–4 天）

**共同约定**：
- 子任务之间只通过下面列出的接口交接，文件边界不重叠。
- 共享清单文件只追加：`server/db/entities.ts`、`server/db/data-source.ts`、`package.json`。`package.json` 只由 B0 改。
- 每个子任务完成时都要满足：`npm run check` 0 错误；sqlite 全量 `npm test` 0 失败；碰到 DB 的子任务另跑 pg。
- pg 库槽：B1 用 `kumi_on9`，B2 用 `kumi_on10`，B3 用 `kumi_on11`；B4 与 B5 不碰 DB。

| 子任务 | 内容 | 只改这些文件 | 依赖 | 退出标准 |
|---|---|---|---|---|
| **B0 依赖**（主线，先做，约 1 小时） | 根 `@earendil-works/pi-ai` 升 1.1.0（1.5 节）；保留 `pi-durable` / `chord` 1.1.0；删 `pi-ai-next` 别名，原型 import 改回 `@earendil-works/pi-ai`；新增 `@earendil-works/pi-mcp@1.1.0`。跑全量；若旧 harness 在 1.1.0 的 Models 上失败，就改用别名 `pi-ai-legacy` 只给旧代码用 | `package.json`、`pnpm-lock.yaml`、`server/engine/durable/generation-params.ts`、`tests/durable-spike.test.ts`，以及因类型变化要改的 `server/engine/{models,catalog,sampling,model-retry}.ts`、`server/billing/kumi-*.ts`、`server/runtime.ts`、`server/demo.ts` | — | sqlite + pg 全量 0 失败；spike 35 例通过 |
| **B1 所有权租约 + fencing** | 新表 `session_owners(sessionId PK, ownerInstance, epoch, leaseUntil, updatedAt)`，一个迁移，sqlite / pg 写法与 SessionStore 迁移相同；`server/engine/durable/ownership.ts` 提供 `acquire / renew / release / takeover`（过期接管时 epoch+1）；`DurableDbStorage` 增加可选 `fence: { ownerInstance, epoch }`，`commit` 在同一 SQL 事务里先做 `UPDATE session_owners … WHERE sessionId=? AND ownerInstance=? AND epoch=?`，影响 0 行就拒绝并毒化存储；心跳并进 `instance.ts` 现有心跳 | `server/db/migrations/1758000058000-SessionOwners.ts`（新）、`server/db/entities.ts`（追加）、`server/db/data-source.ts`（追加）、`server/engine/durable/ownership.ts`（新）、`server/engine/durable/storage.ts`、`server/engine/instance.ts`、`tests/durable-ownership.test.ts`（新）、`tests/db-entities.test.ts`（表数 +1） | B0 | 两个 Storage 实例（模拟两个进程）同开一个会话，只有持租约的能提交；租约过期后另一个接管，epoch+1，旧所有者的下一次提交被拒；sqlite + pg |
| **B2 Harness 宿主** | `server/engine/durable/host.ts`：每个会话一个 Harness（DurableDbStorage + 工作空间 Models + Kumi 注册表）；`openSession / closeIdle / LRU 上限`；空闲 N 分钟关闭；`settings` 用 getter（compaction / progress / contextRetentionMs 2 分钟）；接 B1 的 `acquire` 接口（先按签名写桩，B1 合入后接真实实现） | `server/engine/durable/host.ts`（新）、`server/engine/durable/settings.ts`（新）、`tests/durable-host.test.ts`（新） | B0；接口依赖 B1 | 打开 / 关闭 / 重开同一会话状态一致；LRU 驱逐后重开能 resume；faux provider 跑通一轮 |
| **B3 工作空间 Models + 生成参数** | `createKumiModels` 改为每工作空间一份长期 Models，provider 资源增删改时 `setProvider / removeProvider` 热替换（订阅资源变更）；`withGenerationParams` 接进 `buildProvider`（models.ts）、`buildBuiltinProvider`（catalog.ts）、`buildKumiProvider`（kumi-provider.ts）三处，包在 `withSamplingGuard` 外面；`GenerationParamsRegistry` 做成每个 Models 一份 | `server/engine/models.ts`、`server/engine/catalog.ts`、`server/billing/kumi-provider.ts`、`server/engine/durable/generation-params.ts`、`tests/durable-models.test.ts`（新） | B0 | 改 provider 资源后同一份 Models 立即生效；三类 provider 的请求体都带上登记的温度和 maxTokens；deny 生效；现有 `engine-catalog`、`billing-kumi-*`、`model-sampling` 测试不变 |
| **B4 Kumi 工具包装** | `toDurableTool` 定稿：`replay` 由 `markIdempotent / markReadOnly` 决定；`compileTools` 的结果整体转成一个 `defineExtension({ name: "kumi-tools" })`；`executionMode` 透传；用 `api.details` 给出进度。只做转换函数和测试，不改 `tools.ts` | `server/engine/durable/tools.ts`、`server/engine/durable/extensions.ts`（新）、`tests/durable-tools.test.ts`（新） | B0 | 用真实 `compileTools`（种子工作空间）转出的扩展装进 Harness，faux 调一个只读工具和一个写工具；replay 标记正确 |
| **B5 事件映射草案** | `server/engine/durable/events-map.ts`：`watchEvents()` 的事件转成现有 events 表的行（字段清单逐项对照 `events.ts`，`durationMs` 和任务时间作为新字段）；本批只写纯函数和测试，不接 wiring | `server/engine/durable/events-map.ts`（新）、`tests/durable-events-map.test.ts`（新） | B0 | faux 跑一轮（含工具），映射出的行与旧运行时同一场景的行字段一致；只允许多出新增的耗时字段 |

基础批退出标准：B0 到 B5 全部合入，全量 sqlite + pg 0 失败，双进程租约测试通过。运行批从 B2 的宿主与 B4 的扩展开始接 wiring。

风险：
- pg 下每次提交多一条 UPDATE，而部分输出默认 100ms 提交一次。用 `settings.progress` 放宽到 250ms，并在 B1 测提交延迟。
- B0 里旧 harness 吃 1.1.0 的 Models 有可能失败，退路是别名并存，B0 当场决定。

### 5.2 运行批（约 2–2.5 周）

任务：
- R1 Kumi 扩展：`server/engine/durable/extensions.ts`——把 `compileTools` 的结果用 `toDurableTool` 包进扩展（`replay` 由 `markIdempotent / markReadOnly` 决定）；技能 / 本体 / 集成配置变化时 `registry.install` 同名替换。
- R2 系统提示词 section：Agent 指令、运行约束、技能目录、Agent 记忆、子 Agent 列表、本体目录（single-assistant 的 `ontologyCatalog`）、「关于你」、搭建模式各一节；语言 / 日期改 `beforeRequest`。
- R3 wiring：`accept / drive / steer` → `submit({ whenBusy, requestId })` / `wait` / `abort`；排队与撤回用 inbox。
- R4 事件：`watchEvents()` 映射写 events 表（含 `durationMs`、任务 `startedAt / endedAt`）；run-follow / SSE 不变；运行详情显示每步耗时（前端一列）。
- R5 计量：`afterResponse` → `meterModelUsage`；积分不足 `beforeRequest` 抛错；`meteredStream` 底层换 1.1 Models。
- R6 钩子迁移：approval（运行内部分）、loop-guard、tool-hooks、sources、隐藏提示（第 4 节两类做法）、提问提醒 `onYield`。
- R7 deferred-tools 与搭建模式的工具切换改 `configure({ tools })`；测 Anthropic 请求里出现 `tool_addition`、缓存读 tokens 不归零（faux provider 的缓存估算 + 一次真实模型走查）。
- R8 压缩：`settings.compaction` getter 按会话的 Agent 取；后台压缩开。
- R9 分类器评估（1–2 天）：按第 3 节标准评估，结论写进本文件；可行则接搭建模式触发 / 本体选择 / 资产提示，否则写理由。
- R10 pi-mcp：OAuth 换 `authorizeMcp`（传 `iss`、`signal`）、传输换 streamable-http / stdio、会话过期重握手一次、去掉 `transport: "sse"`；用现有 MCP fixture 回归。可与 R1–R8 并行（不依赖 durable）。
- R11 sandbox-env 补齐 ExecutionEnv 新方法 + `registerEnvConformance`。
- 双轨：`KUMI_RUNTIME=durable` 开关只在本批存在，便于逐个测试文件切换；收尾批删除。
涉及文件：`server/engine/{wiring,harness,events,tools,toolsets,deferred-tools,loop-guard,tool-hooks,approval,generation,language-reminder,workspace-assets,sources,sandbox-env}.ts`、`server/engine/ui/context.ts`、`server/memory/inject.ts`、`server/billing/meter.ts`、`server/mcp.ts`、`server/oauth.ts`、`server/api.ts`（MCP 回调）、`server/ontology/*`（工具形状）、约 30 个测试。
退出标准：现有 e2e、计费、审批、loop-guard、MCP、本体测试在 durable 轨道全部通过；一次真实模型走查确认 load_mcp_tools 后缓存读 tokens > 0；运行详情显示模型 / 工具耗时。
风险：events 形状映射（前端依赖的事件字段）——先列字段清单逐项对；慢消费者被合并成快照（run-follow 要能处理 snapshot 事件）；`configure` 是持久的，忘记复位会把按需工具带到下一次运行。

**运行批 R1–R8 落地记录（2026-10-13）**
- 入口：`KUMI_RUNTIME=durable` 时 `wiring.ts` 的 driveKumiRun 把「建 harness → accept → drive」交给 `server/engine/durable/kumi-run.ts` 的 `driveDurableRun`（进程内 `kumiHost()` 单例，一会话一 Harness）；运行前校验 / 占位、收尾落库 / run_finished / nextRun 接力两轨共用。钩子按 `run-state.ts` 的 `currentRun(sessionId)` 取运行登记。
- 扩展顺序：kumi-tools（每次运行 `registry.install` 同名替换）→ kumi-guard（运行保护 beforeTool / afterTool）→ kumi-approval（port 接 approval.ts 的审批钩子）→ kumi-edit-note → kumi-sources → kumi-step-order → kumi-system-prompt（`prompt.ts`：13 个 section；回复语言规则与今天在 beforeRequest 复制首条 system 消息前置，只改请求）→ kumi-prompt（界面状态尾巴）→ kumi-run（actions 终态、afterTools 轮数与收尾轮、beforeRequest 提醒 / wrapUp、onYield 提问提醒）。
- cancel / steer / followUp / 撤回走「lane 外形把手」（登记进 harnessRunLanes / cascadeLanes，命令轮询与 abortRunCascade 不改）；steer / followUp = inbox 提交（运行号传当前运行）；nextRun 本进程排队、收尾接力。
- 计量与积分闸在 provider 层（generation-params 按 provider sessionId 登记）；runs 的 tokens / 成本按会话 `pi.usage` 前后对比；运行外的 meteredStream 底层改用工作空间 Models。
- 偏离：一次性隐藏提示（界面状态）在记录里排在用户输入前，每次请求挪回用户消息后；提问提醒 onYield continue 写成普通用户消息，读路径 / 事件按固定文字隐藏；call_agent 过渡做法是独立子会话 `<父会话>~<子运行号>`（无 sessions 行，删除父会话不清，V3 改任务拥有的子会话）；编辑重发 / 重新生成（navigateTo）在 durable 下报错（E1）；只验证旧运行时内部实现的 36 个用例在 durable 轨道跳过（`tests/helpers/runtime.ts` 的 oldRuntimeOnly，写明 V1 / V3 / E1 / E2 / E3）。
- 结果：sqlite 全量 durable 4374 通过 / 0 失败 / 41 跳过，旧轨道 4410 / 0 / 5；pg（kumi_single）全量 durable 0 失败（63 跳过），旧轨道 pg 0 失败。

### 5.3 恢复批（约 1 周）

任务：
- V1 recovery 改「拿到所有权 → `harness.resume()`」，删掉标 interrupted 的大部分；保留所有者失联接管与提示。
- V2 审批跨重启：`beforeTool` 等待改为轮询 actions 表 + 进程内唤醒；审批卡在重启后仍有效。
- V3 call_agent → 任务拥有的子会话（`replay: "safe"` + `requestId: subagent:<taskId>`），子会话用量各自计量；长任务子 Agent 用后台锚任务（example 23）。
- V4 自定义任务按 1.1.0 的 `runtime.context(id, ctx, { at })` 写。
涉及文件：`server/engine/{recovery,approval,human-wait,tools(call_agent),toolsets,concurrency}.ts`、`server/index.ts`（启动接管）。
退出标准：kill -9 测试——运行中被杀，重启后续完；审批卡等待中被杀，重启后批准仍生效且工具只执行一次；非幂等工具执行中被杀，模型得到 interrupted、不重复执行；子 Agent 运行中被杀，父子都续完、用量不重复。
风险：等审批期间会话一直 busy（inbox 排队用户新消息，这是期望行为，但要在界面提示）；后台任务的取消语义与现有「停止」按钮对齐。

**V5 老会话迁移（2026-10-13 新增，`server/engine/durable/migrate-sessions.ts`）**：3008 上有真实会话，§6「旧格式会话不迁移」改为一次性迁移。durable 轨道启动时（`server/index.ts`，排在启动收尾前）幂等执行：有旧正文（JSONL / db:// 旧提交日志 / messages 表）且没有 storageVersion = 2 的会话，主分支进根 conversation（user / assistant / toolResult → pi.*；显示的 custom → kumi.note；不显示的 → kumi.hidden；compaction → pi.compaction，head = retainedTail 首条；顺序同旧读法给人看的顺序，工具结果由 durable 的 orderToolResults 挪回调用后），子 Agent lane 与兄弟分支各成 ownerless conversation（兄弟分支是从分叉点 fork 的），映射与标签记 session 文档 `kumi.legacy`；先在内存建好全部提交，再一个事务落库（db:// 旧日志改挂 `<id>~legacy`），资产库「存下的消息」的 entryId 换新号。旧数据不删（JSONL、messages 表、~legacy），删除会话时一并清；`DurableDbStorage.create` 前先补迁，失败就报错、不从空白开始。3008 库副本演练：201 个会话、6104 条，1 秒，0 失败；会话列表 / 详情 / 运行详情 / 子 Agent 逐项一致，只有带兄弟分支的 2 个会话页头轮数少算备选分支、不显示分支切换（E1 前 durable 没有树）。收尾批确认后删迁移代码与旧数据。

**恢复批 V1 / V2 落地记录（2026-10-13）**
- 恢复入口：启动 `settleInterruptedRunsAtStartup`（server/index.ts）与活实例回收 `reclaimStaleRuns → takeOverStaleRuns` 在 durable 轨道下先走 `resumeDurableRuns`（recovery.ts）：durable 存储已建的顶层运行 → `resumeKumiRun`（wiring.ts）：宿主 `open(..., { resume: false })` 拿所有权（别的实例租约有效 = busy，不动）→ 条件认领 runs 行（instanceId / heartbeat）→ `driveKumiRun(..., { notice })` → `driveDurableRun({ resume: true })`：登记运行后按 requestId `run:<runId>` 找回那条提交、`HostedSession.resume()`、等它落定，收尾与普通运行同一段。会话里一条 run_notice（重启 / 接管两种文案）。接不上的（发起人不是成员、Key 吊销、会话已删、恢复抛错）`abortDurableLeftover` 中止会话剩下的任务后按旧语义落 interrupted；旧格式会话、子运行仍走旧路径。
- 发起人身份：run_started 事件新增 `startedBy` / `apiKeyId`，恢复时按它重建 ctx（老运行退回会话 createdBy）。
- 审批跨重启：kumi-approval 的动作号候选改为运行号寻址（`ApprovalPort.actionIdFor`，与旧轨道同一公式），`api.memo` 首个写入者生效；审批钩子收 `actionId` / `abortSignal`，`waitForHuman` 的 `signal` 中止时抛 `WaitAbortedError`、不落拒绝、不改 runs 状态——ToolTask 看到 signal 已中止就把错误抛出，任务留着，重开后钩子重跑、接着等同一张卡（重新发 approval_required）。停着时做的决定由轮询 actions 表直接放行。
- 被打断的工具：resume 前 `noteInterruptedCalls` 从任务检查点找出停在 execute、不能重跑的调用：审批记录改 unknown、非幂等的写 interrupted_effects（announcedRunId = 本运行，重试守卫照旧生效）、发 interrupted_effects 提示。
- 停机交接：durable 轨道的排空第二阶段不再中止运行，`suspendHarnessRuns → suspendDurableHost`：关宿主，运行落成 suspended（wiring 不收尾、不放会话锁、不发 run_finished），新进程接着跑。所有权被接管（宿主 lost）同样按 suspended 处理。
- 等审批时的新消息：照旧走 steer / followUp → inbox 排队（queue_updated），QueuePanel 在有待确认 / 提问时加一行提示。
- 测试：tests/durable-recovery.test.ts（进程内，15 例，覆盖 engine-wiring 里 12 条「恢复批 V1」oldRuntimeOnly 用例的语义，旧用例的跳过理由改为指向它）、tests/durable-kill9.test.ts（子进程真 kill -9，3 例）；sqlite / pg 均 0 失败。

**恢复批 V3 / V4 落地记录（2026-10-13）**
- call_agent（durable 轨道，`server/engine/durable/subagent.ts`）= 任务拥有的子会话：在 call_agent 工具任务的 `api.commit` 里按所有权索引找回 / 新建子 conversation（`ownership: { kind: "task", taskId }`），同一次提交 configure 子 Agent 的模型、推理深度、工具；子运行号存任务 memo（首写者胜）；提交带 `requestId: subagent:<taskId>`；工具 `durableReplay: "safe"`（`KumiToolLike.durableReplay` 覆盖登记的 replay）。重跑（重启后）找回同一个子会话与提交，子任务只交一次。过渡做法的独立存储 `<会话>~<子运行号>` 去掉：子会话在父会话的 Storage 里，删除父会话时随正文一起清。runs.lane 记 `conv:<子 conversation 号>`（`durable/lanes.ts`），会话详情按它读子 Agent 的消息（subRuns）。
- 子 conversation 的钩子 / section / 工具上下文：`run-state.ts` 加 `setConversationRun(sessionId, conversationId, runId)`；`currentRun / activeRunId(sessionId, conversationId?)` 按钩子的 `api.conversationId`（section 的 `input.conversationId`）取，根 conversation 取顶层运行。kumi-tools 的工具按调用所在 conversation 取 tc（`toDurableTool` 的 `contextFor`），replay 登记合并子 Agent 工具集（`marks`）。重启后子 conversation 的生成 / 工具任务可能先于 call_agent 重跑补登记被调度：`awaitRun` 等登记（最多 30 秒，任务中止或子运行已收尾时立即放开）。
- 用量各自计量：子 conversation 有自己的 provider sessionId 与计量登记；子运行行记子 conversation 的 pi.usage；顶层运行只算根 conversation（`usageOf(s, conversationId)`），不再上卷（`DurableRunHandle.childUsage` 删除）。父运行详情另给 `subagents`（`shared/run-usage.ts`：全部 durable 子运行含孙级的 tokens / 成本 / 积分合计，会话详情 runs[] 与 GET /runs/:id），前端这次回答的积分与会话页头统计把它加进去。
- 事件：子 conversation 一条 watchEvents（`HostedSession.watchConversation`）按子运行号写 events 表；工具开始 / 结束照旧转发到顶层运行（名字带子 Agent 前缀），审批卡发到顶层运行。
- 后台子 Agent（`call_agent` 新参数 `background: true`，上游 example 23）：call_agent 一次提交建后台锚任务 `kumi.subagent-anchor`、它拥有的子 conversation、后台投递任务 `kumi.subagent-reporter`，记进会话文档 `kumi.subagents`（按工具任务号，重跑找回）后立即返回；投递任务 deliver 阶段按发起人身份重建子运行（编译子 Agent 工具集，钉进 kumi-tools `pinSessionTools`）、提交（requestId `subagent:<投递任务号>`）、等答完、收尾子运行行，report 阶段把结果写回会话（kumi.note，customType `kumi.subagent_report`，requestId 防重；界面显示成说明卡，模型下一轮看得到）。父运行的「停止」不停后台子 Agent（后台任务是边界）。
- 恢复：`resumeDurableRuns` 的启动查询补 lane / parentRunId；`conv:` 子运行的顶层运行接上了就原样留着（不落 interrupted、审批卡不过期，call_agent 重跑自己收尾）；父运行已结束的（后台子 Agent）打开会话让投递任务接着跑。
- V4（自定义任务按 1.1.0 写法）：迁移前 Kumi 没有自定义 durable 任务；会跑 Agent 的定时 / 后台任务（自动规则 rules / daily → rule-respond、变更对比 compare → 评估、评估队列）都经 runWithHarness → driveDurableRun 普通提交，不需要自定义任务；记忆整理、每日汇总、计费 tick 不跑 Agent（记忆整理经 meteredStream 一次补全，读正文走 durableMessages）。新增的自定义任务只有上面两个，投递任务读子 Agent 回答用 `runtime.context(id, context, { at })`。
- 测试：tests/durable-subagent.test.ts（10 例：往返、三层委派、换连接、父停止、删除会话、后台、search_memory 工具上下文、深度上限、并发上限 429、子 Agent 审批卡在顶层）、tests/durable-subagent-kill9.test.ts（真 kill -9：前台子 Agent 请求中被杀；后台子 Agent 做到一半被杀，父运行早已答完）；engine-wiring / engine-tools 里 V3 的 oldRuntimeOnly 改指向它们（另有 9 条直接调 execute 的子 lane 用例同样改为旧运行时专属）。sqlite / pg 均 0 失败。
- 限制：子 Agent 用父会话的 Harness 设置（压缩阈值、重试、请求头随父运行的连接）；后台子 Agent 不共享父运行的沙箱；子 Agent 绑定 MCP 的旧用例没有 durable 版。

### 5.4 收尾批（约 1 周）

任务：
- E1 branches 改 `fork(at)`；前端兄弟分支按 fork 关系读；「从这里重新生成」用 `context({ at })` 预览。
- E2 telemetry 自建（钩子打 span 写 spans 表）。
- E3 删除旧运行时（第 6 节删除清单），删 `KUMI_RUNTIME` 开关与 `pi-ai-legacy` 别名。
- E4 文档：`docs/ARCHITECTURE.md`（运行时一节重写）、`docs/DEPLOY.md`（多实例租约、重启不打断）、`docs/known-limitations.md`、`README.md`、`.env.example`（删 `SESSION_STORE`，加租约 / 进度间隔配置）。
- E5 统一验收：sqlite + pg 全量、31 个走查、kill -9 场景、真实模型走查（缓存、耗时显示、分支）。
退出标准：仓库里 `grep pi-agent-core` 为 0；全量与走查通过；界面走查（分支、运行详情耗时、审批卡跨重启）通过。
风险：分支改 fork 是用户可见变化，走查重点看兄弟分支切换。

**收尾批 E1 落地记录（2026-10-13）**
- 分支 = conversation：根 conversation 加上编辑重发 / 重新生成 / 切到某条消息时 fork 出的 ownerless conversation（迁来的老会话再并上 `kumi.legacy.forks`）。session 文档 `kumi.branch`（`durable/branch-doc.ts`）记主分支（当前显示、新消息提交到的那条）、fork 清单、标签；fork 与登记同一次提交。`HostedSession.root` 改为「主分支」，`forkMain(at)` / `switchMain(id)` 换主分支时重接事件流与出处文档；重开时按 `kumi.branch` 取主分支。读路径 `durableRootEntries` / `durableEntry` 读主分支。
- 编辑重发 / 重新生成：分叉点 = 这条用户消息前面紧挨着的隐藏提示（kumi.hidden）之前的条目（没有就新建空分支）；`resendPreview` 先用 `Conversation.context({ at })` 预览新分支起点，fork 放进运行请求（`forkAt`），在会话锁内、预检之后做，预检失败分支不动。主分支不是根时运行另用 `setConversationRun` 登记，钩子 / section / 工具上下文照常取到。
- 兄弟按 fork 关系读（`durable/branch.ts`）：每条分支在分叉点之后的那条用户消息是一个兄弟，按消息时间排序；切换目标 `branch:<n>`；迁来的兄弟分支各带一份分叉点之后的副本，按「时间 + 正文」认成同一条。页头「当前分支之外的提问数」同旧口径。子 Agent 的 conversation 标 sub，不参与兄弟。
- 顺带修：`message_saved.id` 改字符串（数字 id 让会话页在 `id.replace` 处崩溃）。
- 测试：tests/engine-branches.test.ts（8 例）、tests/durable-branches-legacy.test.ts（3 例，手写带兄弟分支与标签的旧格式 JSONL 迁移后读）、integration「分支 API」、at-agent「重新生成 / 编辑重发」；sqlite / pg 均通过。走查 scripts/branches-walkthrough.mjs（1280 / 420：编辑重发 2/2 → 重新生成 3/3 → 切到 2/3、1/3 → 在切到的分支上接着聊 → 刷新仍在 → 切回 3/3）与 at-agent 走查通过。
- 限制：迁来的老会话里「分支上再分支」（嵌套的备选分支）迁移时各自展开成从主分支分叉的副本，内层的兄弟切换不再出现；新建的分支没有这个问题。

---

## 6. 终态删除清单（收尾批 E3 完成后不应存在）

- 依赖：`@earendil-works/pi-agent-core`、`pi-ai-legacy` / `pi-ai-next` 别名、后端对 `@modelcontextprotocol/sdk` 的传输 / OAuth 用法（前端 ext-apps 仍依赖 SDK，包本身保留）。
- 文件：`server/engine/db-session/storage.ts`、`server/engine/db-session/repo.ts`（旧格式提交日志与 `InMemoryStorageState` 深引用）、`server/engine/registry.ts`（AgentHarness 注册）、`server/engine/run-context.ts` 中按 runId 查旧 harness 的部分、`server/engine/generation.ts` 的 before_payload 钩子（`patchPayload` 迁到 provider 层 `onPayload`）、`server/engine/harness.ts`（由 `server/engine/durable/host.ts` + `extensions.ts` 取代）、`server/engine/telemetry.ts` 的 pi TelemetryContext 实现、`server/engine/filesystem.ts` 里只为旧 JSONL 会话服务的 `openTextLineReader` 等、`server/engine/sessions.ts` 的 JSONL / DbSessionRepo 分支、`server/demo.ts` 的 `StreamFn`（改 1.x 流函数）。
- 代码段：`recovery.ts` 的标 interrupted 主流程、`wiring.ts` 的 accept / drive / steer / 排队实现与 `lane.setActiveTools` 初始化、`events.ts` 的 `lane.watch` 映射、`branches.ts` 的 `navigateTree`、`tools.ts` call_agent 的子 lane、`concurrency.ts` 的 `AgentLane` 中止、`process-lock.ts` 的 DATA_DIR 单进程锁（租约取代）、`SESSION_STORE` 配置与 JSONL 会话目录。
- 测试：`tests/engine-db-storage.test.ts`（旧 Storage 一致性）及所有直接 import `pi-agent-core` 的测试（37 个文件，改写或删除）。
- 数据：旧格式会话由 V5 一次性迁入 durable（见 5.3）；收尾批确认后删旧数据（JSONL 会话目录、messages 表、`<id>~legacy` 提交日志）与 `migrate-sessions.ts`。

---

## 7. 与 feat/single-assistant 的衔接

- **批 1 已合进 main**（1015b883），内容包括 Kumi 系统 Agent、`resolveKumiConfig` / `agentCfgOf`、本体目录 `ontologyCatalog` 与 `describe_ontology`、`sources.ts`、deferred-tools 的 ontology 家族、`createOntologyIntentHint`。main 已合进本分支（7925d50c），后续迁移都在批 1 之上做。
- 批 1 对迁移的影响（运行批照此迁移）：
  - `resolveKumiConfig` 的结果作为本次运行的 Agent 配置 → durable 下是会话的 `pi.agent`（`configure` 写入工具与指令）+ 生成参数登记；`agentCfgOf(tc)` 保留为复核入口，`tc` 从会话文档 / 工具上下文取。
  - 本体目录 → section `ontology-catalog`（40 行上限不变）；`describe_ontology` 是普通工具。
  - `sources.ts` → 第 4 节的 `afterTool` + `kumi.sources` 文档。
  - `createOntologyIntentHint` → 第一类隐藏条目（或 R9 分类器路由）。
  - deferred-tools 的 ontology 家族 → `configure({ tools })`。
- **批 2（搭建模式）、批 3（Agent 生成入口）等迁移完成后在新运行时上做**，并直接用新能力：
  - 搭建模式 = 会话文档 `kumi.build`（替代 `sessions.build` 列也可，二选一由批 2 定）+ `configure({ tools })` 切换搭建工具（保住缓存）+ section「搭建模式」（只在模式切换时变）；参考上游 example 27 plan-mode。退出条件（发布收尾 / 结束搭建 / 空闲 24 小时）由 `onYield` 与定时任务处理。
  - `load_integration` 与 load_mcp_tools 同一机制。
  - 批 3 的「存成 Agent」从 `kumi.sources` 文档读用过的范围；规则 Agent / 应用 Agent 的运行就是普通会话。
  - 评估对象 Kumi：评估运行用 `requestId` 幂等提交。

---

## 8. 阻塞项与风险总表

| 项 | 状态 | 处理 |
|---|---|---|
| 依赖发布时长策略 | 已解除（main 改为 2 天，合进本分支 7925d50c；1.1.0 正常安装） | — |
| 多实例所有权与 fencing | 原型证明主键闸有效，租约未做 | 基础批 F3，退出标准含双进程测试 |
| before_payload 无对应 | **已解决**（provider 层，原型 E） | 基础批 F4 接进三个 provider 构造处 |
| 积分不足的请求前拦截 | **已解决**（钩子做不到，改在 provider 层 `deny`，原型 F） | 运行批 R5 |
| 钩子抛错会被吞掉（fail-open） | 原型 F 实测 | 所有钩子迁移都按 1.4 的规则：拦截用返回值，中止用 `abort()` |
| 分支树改 fork | 用户可见 | 收尾批 E1 + 界面走查 |
| pi-durable Experimental API 漂移 | 持续 | 精确锁版本、适配层、升级前读 CHANGELOG |
| 等审批期间会话 busy | 设计取舍 | 恢复批 V2，界面提示「等待你的确认」时新消息会排队 |

---

## R9 结论：pi-ai 分类器能不能用在意图路由（2026-10-13）

**一句话**：搭建模式触发**不用**；资产提示重排**不用**；本体选择**条件用**，但要先用真实模型测过准确率和延迟、达标了才接（R9 不调用真实模型，这两项测不了）。所以本批不接入运行路径，只留下一个独立实验和一组标注样例。

### 上游能力（pi-ai 1.1.0 README「Classification」与 `dist/api/*`）

- 接口：`models.classify(model, { state, images?, questions })`。一次请求可以问多个问题，题型有三种：`choice`（返回选中项、每项概率、confidence）、`score`、`bool`（返回概率）。分类器不生成文字，只按**输入 tokens** 计价。这个调用永远不会抛错：出错时 `stopReason` 为 `"error"`，被中止时为 `"aborted"`。可以传 `signal / timeoutMs / maxRetries`（默认重试 2 次）和 `fetch`（能接 `llmFetch` 出口）。durable 的 `HookApi.models` / `ToolExecutionApi.models` 和对话用的是同一个 Models，钩子里可以直接调。
- 模型与目录价（美元 / 百万输入 tokens）：
  - OpenAI 直连：`gpt-6-luna`（`openai-decisions`）0.1，只能用 API Key，用 ChatGPT 登录不行。
  - 经 OpenRouter（`typesafe-system-one`）：Jev 1.13 0.042，Clef Flash 0.09，Luna Decisions 0.1，pplx-decider 0.02，等等。
  - 另外还有 Cloudflare Workers AI（Clef / Clef Flash）和本地 llama.cpp。
- **准确率和延迟上游都没给数字**，只写了输入超过约 60 万 tokens 时会撞 5 秒网关超时。`temperature` 对 Decisions / System One 无效。
- 走哪条路：Kumi 模型已经有平台托管的 `openai`、`openrouter` 上游 Key（global 区），所以分类器可以平台托管，不需要租户自己建连接。但 **cn 区不能用 openai / openrouter，目录里也没有国产分类器**，cn 区只能用关键词。结论是关键词路径一定要保留，分类器最多是 global 区上的一层增强。

### 成本估算（`estimateCredits`：输入 tokens × 目录价 × 1.3 ÷ $0.005；门槛是 0.05 积分）

| 用途 | 请求内容 | Luna | Jev 1.13 |
|---|---|---|---|
| 搭建模式 | 一句话 + 1 个四选一的 choice | 0.0046 | 0.0019 |
| 本体选择，8 个候选 | 一句话 + 1 个 choice（每项写名称、说明、触发词） | 0.0115 | 0.0048 |
| 本体选择，40 个候选 | 同上 | **0.0506（超门槛）** | 0.0213 |
| 资产重排，10 个候选 | 一句话 + 10 个 bool | 0.0168 | 0.0071 |

经济档一次分析大约 6 积分，分类器一次不到它的 0.3%。成本不是障碍；真正的问题是首字时间（延迟）和准确率能不能比现有做法好。

### 三个用途

1. **判断要不要进入搭建模式，以及是本体、应用还是接入：不用。**
   - 入口按钮建会话时已经带上搭建模式，不用判断。对话里说「帮我搭」，由主模型调 `start_build` 决定：这一步在同一轮里完成，不多发请求；durable 下 `configure({ tools })` 保住缓存，下一次请求就有搭建工具。主模型看得到整段上下文，判断应该比只看一句话的分类器准。
   - 对话里要搭建的情况本来就少。用分类器就得每条消息都跑一次，只为抓住这一小部分。误判进入搭建模式的代价用户看得见：页头会变，工具也会换。分类器最多只能省下 `start_build` 那一次工具调用。
   - 什么时候再议：批 2 上线后如果统计到明显漏判（例如超过 5% 的搭建对话靠用户事后点按钮补救），再考虑。即使用，也只在置信度 ≥ 0.9 时给一条隐藏提示，不自动进入搭建模式。
2. **多个场景本体都可能相关时选哪一个：条件用。**
   - 这是关键词最弱的地方。在实验的标注样例里关键词只答对 6 / 9：同义说法（老客回购 → 会员复购）和隐含说法（十一月那波活动）都接不住，「年中大促」还被选成了双 11，选错比不选更糟。选错本体就会用错口径。
   - 接入要同时满足这些条件：
     - (a) 只在目录模式（场景多于一个）下调用，而且关键词结果不是「唯一命中且名称说中（得分 ≥ 3）」；
     - (b) 候选最多 12 个，按「最近用过 → 关键词命中 → 名称」取。40 个全量在 Luna 上超门槛；如果要全量，只能用 Jev 一档的模型；
     - (c) 只在 global 区用；
     - (d) 预算 300ms：超时、出错、拿不准一律退回关键词（`classifyWithBudget` + `readOntologyPick`）。分类结果只写进 `ontology_hint` 隐藏提示：有一个明显相关的就提示它，几个都可能相关就让模型先 `ask_user`，不替模型做决定；
     - (e) **接之前**：先把标注集从现在 9 条扩到至少 100 条真实问法（从会话里抽），然后在真实模型上跑同一个 `accuracy()`。要求准确率比关键词高至少 10 个百分点，「选错」的条数不多于关键词，p95 延迟 < 300ms。
   - 延迟怎么放：`before_run` / 第一次 `beforeRequest` 是串行的，分类器的耗时会直接加到首字时间上。应该在 `submit` 前和 `resolveKumiConfig`、目录加载一起并行发起。计量要新增一个来源 `intent`（界面名「意图判断」）。
   - 达标后接入约 1 天：平台托管分类器 provider（复用 `kumi-catalog` 的上游 Key 和 `llmFetch`，不进租户连接）、计量来源、在 `kumi-scope` 算 `relevant` 的地方调用、计量来源名称的 i18n。
3. **资产提示的相关性重排：不用。**
   - 重排只能给 `assetHints` 按名称二字组已经找出来的候选排顺序。它的真正问题是漏召回，重排补不上。
   - 提示本身不超过 600 字，只供参考，多提示一条的代价是几十个 tokens。每条消息都带资产提示，重排就等于每条消息多一次请求、多一段延迟，换来的好处很小。
   - 要改进应该在召回这一侧（比如 `search_assets` 做语义检索），不在这次迁移范围内。

### 和现在关键词做法的对比

| | 关键词（现状） | 分类器 |
|---|---|---|
| 成本 | 0 | 每次 0.002–0.05 积分 |
| 延迟 | 本地或一次 SQL，毫秒级 | 一次外部请求，上游没给数字，要实测；预算 300ms |
| 同义和隐含说法 | 接不住（标注样例里 3 / 9 错） | 可能接得住，**未测** |
| cn 区 | 能用 | 没有可用模型 |
| 能不能解释 | 能（命中了哪个触发词） | 只有概率 |
| 失败时 | 不会失败 | 退回关键词 |

### 实验代码（不接入运行路径）

- `server/engine/durable/classifier.ts`：
  - 三个用途的问题构造和答案读取：`buildIntentContext / readBuildIntent`、`ontologyPickContext / readOntologyPick / keywordOntologyPick`、`assetRerankContext / readAssetRerank`；
  - 预算内调用：`classifyWithBudget(classify, model, context, { budgetMs, signal, options })`，不重试，超时、出错时 `result = null`；
  - 成本：`classifierCredits(usage)`、`estimateCredits(model, context)`；
  - 评估：`accuracy(cases, decide, same)`。
- `tests/durable-classifier.test.ts`（8 项）：
  - 脚本化 provider 走 `Models.classify`；
  - 脚本化 `fetch` 走真实的 `openai-decisions` 适配器，核对请求形状（choice / predicate）和用量折算出的积分；
  - 300ms 超时后放弃；
  - 关键词基线 6 / 9；分类器拿不准时退回关键词，组合结果 8 / 9（这是脚本化的结果，只用来证明组合逻辑，不代表真实准确率）；
  - 成本估算（上表的数字就是这项测试打印出来的）。
- 命令：`node --import tsx --test tests/durable-classifier.test.ts`（纯函数，不碰数据库，sqlite / pg 结果相同）。

### R9 补充：用真实 Jev 实测（2026-10-17，分支 eval/jev-decisions）

详细数据、脚本和标注规则见 `docs/product-review/jev-decisions/README.md`。这次用的模型是 OpenRouter 上的 `typesafe/jev-1.14-20261014`，key 是用户自己的 openrouter 连接。

**本体选择的门槛检查**：12 个候选场景，153 条标注，其中 113 条是真实问法。

| 门槛 | 结果 | 是否达到 |
|---|---|---|
| 准确率比关键词高 ≥ 10 个百分点 | Jev 85.0%，关键词 54.9%，高 30 个百分点 | 达到 |
| 选错不多于关键词 | Jev 4 次（调阈值后 1 次），关键词 18 次 | 达到 |
| p95 < 300 ms | p95 434–519 ms，偶有数秒的长尾；没有一次低于 300 ms | **没达到** |

- 准确率要靠 v2 提示：每个候选的说明里写上指标 / 类型叫法和时间段。原来 `ontologyPickContext` 的写法（v1）只有 68.6%，选错 10 次。
- 结论从「条件用」细化为**条件接**：
  - 预算改成约 600 ms，在 `submit` 前并行发起；
  - 候选 ≤ 12 个，说明按 v2 写；
  - 阈值 pick 0.8 / margin 0.1 / ask 0.1；
  - 拿不准、超时、出错一律退回关键词。
- 延迟大部分花在 OpenRouter 和 TypeSafe 的服务端（被拒的请求往返就约 230 ms），换部署位置省不下多少。TypeSafe 直连没测。

**其余用途**：
- 回答校验里的「写给模型的指令外露」**建议接**：规则 OR Jev 的召回从 25.8% 提到 96.8%，而且不在首字时间的关键路径上。
- 智能路由（要不要升档）**条件接**：留出集上 deep 精确率 100%、召回 94%。前提是先在主模型上 A/B，证明升档确实有用。
- 快速通道识别、记忆定义判断、复述来源、数字一致、自动批准门：**不接**。理由见 README。
- 用户明确不考虑中国区。关键词和规则仍然保留，作用只是 Jev 超时、出错、拿不准时的兜底。

### R9 接入：本体选择（2026-10-17，分支 feat/jev-ontology-pick）

- 按上面的条件接入：目录模式、关键词命中的场景不是都被点名说中时问 Jev（`typesafe/jev-1.14`，`KUMI_JEV_MODEL` 可改），候选 ≤ 12、v2 写法（说明改英文、名称保留原文）、阈值 0.8 / 0.1 / 0.1、预算 600ms；只改 `ontology_hint` 用的相关场景。按语言无关理解设计（2026-10-17）：拿不准、超时、出错、没有分类器时**交给主模型**（提示里列候选），不再退回关键词；封装成决策服务 `server/engine/decide/`，开关 `KUMI_DECIDE_ONTOLOGY_PICK=on|shadow|off`（`KUMI_DECIDE=off`、`KUMI_JEV_PICK=off` 也关）。
- 预算从 300ms 改为 600ms；R9 第 (c) 条「只在 global 区」按用户决定不再区分（平台托管只在 global 区有 Key，其余用工作空间自己的 OpenRouter 连接）。
- 平台托管分类器 provider：`kumi-catalog.ts` 的 `kumiClassify`（`KUMI_MODEL_KEY_OPENROUTER`），没有时用运行的 / 工作空间的 OpenRouter 连接；计量来源 `intent`（「意图判断」）。
- 接入时补的两处：分群的叫法进候选说明（评估里的主要漏判「高潜活动」）；冷连接与启动时事件循环被占住造成的假超时（专用长连接 + 预热 + 预算到点先让出事件循环）。
- 数据：`docs/product-review/jev-decisions/README.md`「a 项接入」、`docs/product-review/stability-jev-pick/report.md`。

---

## 附：原型批验证记录（2026-10-13）

- 安装：`pnpm install`（策略 2 天，无例外）新增 `@earendil-works/pi-durable 1.1.0`、`@earendil-works/chord 1.1.0`、`pi-ai-next → @earendil-works/pi-ai 1.1.0`。
- `node --import tsx --test tests/durable-spike.test.ts`：sqlite 35 / 35 通过；`TEST_DB=pg DB_SMOKE=1 TEST_PG_URL=…/kumi_on9`：35 / 35 通过（其中一致性套件 24 例）。
- `tests/engine-catalog.test.ts`：azure 排除断言通过。用 1.1.0 的 `builtinProviders()` 实测，`azure` 的模型 api 为 `azure-openai-responses` 和 `openai-completions`。
- `npm run check` 0 错误；sqlite 全量 `npm test`：4253 项 / 4248 通过 / 0 失败 / 5 跳过。
- 日志：`/tmp/kumi-durable/{spike-sqlite,spike-pg,check,full-sqlite}.log`。
