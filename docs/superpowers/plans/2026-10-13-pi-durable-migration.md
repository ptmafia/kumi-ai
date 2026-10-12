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

### 5.3 恢复批（约 1 周）

任务：
- V1 recovery 改「拿到所有权 → `harness.resume()`」，删掉标 interrupted 的大部分；保留所有者失联接管与提示。
- V2 审批跨重启：`beforeTool` 等待改为轮询 actions 表 + 进程内唤醒；审批卡在重启后仍有效。
- V3 call_agent → 任务拥有的子会话（`replay: "safe"` + `requestId: subagent:<taskId>`），子会话用量各自计量；长任务子 Agent 用后台锚任务（example 23）。
- V4 自定义任务按 1.1.0 的 `runtime.context(id, ctx, { at })` 写。
涉及文件：`server/engine/{recovery,approval,human-wait,tools(call_agent),toolsets,concurrency}.ts`、`server/index.ts`（启动接管）。
退出标准：kill -9 测试——运行中被杀，重启后续完；审批卡等待中被杀，重启后批准仍生效且工具只执行一次；非幂等工具执行中被杀，模型得到 interrupted、不重复执行；子 Agent 运行中被杀，父子都续完、用量不重复。
风险：等审批期间会话一直 busy（inbox 排队用户新消息，这是期望行为，但要在界面提示）；后台任务的取消语义与现有「停止」按钮对齐。

### 5.4 收尾批（约 1 周）

任务：
- E1 branches 改 `fork(at)`；前端兄弟分支按 fork 关系读；「从这里重新生成」用 `context({ at })` 预览。
- E2 telemetry 自建（钩子打 span 写 spans 表）。
- E3 删除旧运行时（第 6 节删除清单），删 `KUMI_RUNTIME` 开关与 `pi-ai-legacy` 别名。
- E4 文档：`docs/ARCHITECTURE.md`（运行时一节重写）、`docs/DEPLOY.md`（多实例租约、重启不打断）、`docs/known-limitations.md`、`README.md`、`.env.example`（删 `SESSION_STORE`，加租约 / 进度间隔配置）。
- E5 统一验收：sqlite + pg 全量、31 个走查、kill -9 场景、真实模型走查（缓存、耗时显示、分支）。
退出标准：仓库里 `grep pi-agent-core` 为 0；全量与走查通过；界面走查（分支、运行详情耗时、审批卡跨重启）通过。
风险：分支改 fork 是用户可见变化，走查重点看兄弟分支切换。

---

## 6. 终态删除清单（收尾批 E3 完成后不应存在）

- 依赖：`@earendil-works/pi-agent-core`、`pi-ai-legacy` / `pi-ai-next` 别名、后端对 `@modelcontextprotocol/sdk` 的传输 / OAuth 用法（前端 ext-apps 仍依赖 SDK，包本身保留）。
- 文件：`server/engine/db-session/storage.ts`、`server/engine/db-session/repo.ts`（旧格式提交日志与 `InMemoryStorageState` 深引用）、`server/engine/registry.ts`（AgentHarness 注册）、`server/engine/run-context.ts` 中按 runId 查旧 harness 的部分、`server/engine/generation.ts` 的 before_payload 钩子（`patchPayload` 迁到 provider 层 `onPayload`）、`server/engine/harness.ts`（由 `server/engine/durable/host.ts` + `extensions.ts` 取代）、`server/engine/telemetry.ts` 的 pi TelemetryContext 实现、`server/engine/filesystem.ts` 里只为旧 JSONL 会话服务的 `openTextLineReader` 等、`server/engine/sessions.ts` 的 JSONL / DbSessionRepo 分支、`server/demo.ts` 的 `StreamFn`（改 1.x 流函数）。
- 代码段：`recovery.ts` 的标 interrupted 主流程、`wiring.ts` 的 accept / drive / steer / 排队实现与 `lane.setActiveTools` 初始化、`events.ts` 的 `lane.watch` 映射、`branches.ts` 的 `navigateTree`、`tools.ts` call_agent 的子 lane、`concurrency.ts` 的 `AgentLane` 中止、`process-lock.ts` 的 DATA_DIR 单进程锁（租约取代）、`SESSION_STORE` 配置与 JSONL 会话目录。
- 测试：`tests/engine-db-storage.test.ts`（旧 Storage 一致性）及所有直接 import `pi-agent-core` 的测试（37 个文件，改写或删除）。
- 数据：旧格式会话（storageVersion = 1）不迁移；上线前库是空的（不做兼容）。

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

## 附：原型批验证记录（2026-10-13）

- 安装：`pnpm install`（策略 2 天，无例外）新增 `@earendil-works/pi-durable 1.1.0`、`@earendil-works/chord 1.1.0`、`pi-ai-next → @earendil-works/pi-ai 1.1.0`。
- `node --import tsx --test tests/durable-spike.test.ts`：sqlite 35 / 35 通过；`TEST_DB=pg DB_SMOKE=1 TEST_PG_URL=…/kumi_on9`：35 / 35 通过（其中一致性套件 24 例）。
- `tests/engine-catalog.test.ts`：azure 排除断言通过。用 1.1.0 的 `builtinProviders()` 实测，`azure` 的模型 api 为 `azure-openai-responses` 和 `openai-completions`。
- `npm run check` 0 错误；sqlite 全量 `npm test`：4253 项 / 4248 通过 / 0 失败 / 5 跳过。
- 日志：`/tmp/kumi-durable/{spike-sqlite,spike-pg,check,full-sqlite}.log`。
