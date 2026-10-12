// createHarness：把 workspace 级的 KumiModels（Task 3）、会话仓库（Task 4）与一个
// 具体 Agent 的配置拼成一份可用的 AgentHarness。第 1 期收尾任务，不注册任何业务工具
// （那是第 2 期 server/engine/tools.ts 的事），只保证 AgentHarness.create() 能成功
// 构造、且能跑通一次 lane.prompt() 单轮对话并把消息落进会话文件。
//
// 三条来自 spike / Task 3 review 的硬约束，实现时必须处理，否则会在运行时报错或
// 静默回归（详见 .superpowers/sdd/2026-09-22-harness-migration-phase1-3/spike-findings.md
// 和 progress.md 里 Task 3 交接给 Task 5 的三条记录）：
//
//   [T5-A] Models 静态目录里的 maxTokens 是一个与 agent 无关的兜底常量（models.ts 的
//   CATALOG_MAX_TOKENS=4096）。实测确认：AgentHarnessStreamOptions 没有 maxTokens
//   字段，且 pi-agent-core 的普通对话轮（harness/runtime/drive/generation.js）从不
//   往 options 里塞 maxTokens——options.maxTokens 恒为 undefined，params.max_tokens
//   干脆不会进请求体。唯一还在起作用的是 pi-ai 的 resolveClampedThinkingBudget()
//   （openai-completions.js:773-779）：reasoning 模型的 thinking 预算 ceiling =
//   params.max_tokens ?? params.max_completion_tokens ?? model.maxTokens，而这个
//   ceiling 是在 buildParams() 内部、before_payload 钩子触发之前就算完的。所以
//   before_payload 单独用不够——必须让 Models 目录里查到的 model.maxTokens 本身就是
//   对的。本文件的做法：createHarness 拿到具体 agent 后，用 modelFor(provider,
//   cfg.model, cfg.maxTokens) 重新算一个模型对象，覆盖进这次调用私有的 Models 实例
//   （见 resolveAgentModel）。这同时顺带修了 Task 3 遗留的另一个问题：
//   createKumiModels() 的目录只按 provider.data.model 注册了一个 Model，agent 自
//   己的 cfg.model（如果和 provider.data.model 不同）在目录里原本查不到。
//
//   [T5-B] streamOptionsFor(provider, cfg) 的结果（OpenRouter 归属 header /
//   cacheRetention / maxRetries）目前没有任何调用方真正接上：createKumiModels(ctx)
//   是 workspace 级构造、拿不到 cfg，harness.ts 在本任务之前也不存在。这里必须把它
//   真正传进 AgentHarnessOptions.streamOptions，且拆出 reasoning 字段单独映射到
//   AgentHarnessOptions.thinkingLevel（AgentHarnessStreamOptions 里没有 reasoning
//   字段，两者是不同的选项面）。
//
//   [T5-C] RetryPolicy 的真实字段是 {enabled, maxRetries, baseDelayMs}，不是 spec
//   最初写的 {maxAttempts}——spike 实测过传错字段名会导致 AgentHarness.create() 直接
//   抛 RangeError（RetryPolicy 校验读到 undefined）。
import { ontologyCatalog, ontologySummary } from "../ontology/summary.ts";
import { createOntologyIntentHint } from "../ontology/kumi-scope.ts";
import { createSourcesAfterTool, createSourcesBeforeRun } from "./sources.ts";
// i18n-ignore：给模型看的固定指令（基准问题评估，计划 M2-6）
const ONTOLOGY_EVAL_PROMPT = "你在回答本体的基准问题。只用本体工具（describe_ontology、resolve_entity、query_objects、compute_metric）回答；数字要来自工具结果。答不了时直接说缺什么（哪个指标、哪类数据、哪个集成），不要编。问题要你改东西（暂停、调预算等）时，先找到对象，再调对应的本体动作工具（onto_…）：评估只记录计划、不执行；被拦下就说明原因。";
import { createLanguageReminderHook } from "./language-reminder";
import { createAssetHintsBeforeRun, createAssetHintsTransform } from "./workspace-assets";
import {
  AgentHarness,
  BACKGROUND_CONTEXT,
  type Context as ChordContext,
  type AgentHarnessStreamOptions,
  type AgentHarnessTool,
  type ModelIdentity,
} from "@earendil-works/pi-agent-core";
import {
  createModels,
  createProvider,
  type Api,
  type Model,
  type MutableModels,
  type ProviderStreams,
  type RetryPolicy,
} from "@earendil-works/pi-ai";
import { openSessionStore } from "./sessions";
import { createKumiModels } from "./models";
import { createApprovalHook, type ApprovalPolicy, type ApprovalRunInfo } from "./approval";
import { runOf, runIdOf } from "./run-context";
import { sessionApprovalMode } from "./approval-mode";
import { toolNeedsApproval } from "./tools";
import { createPayloadHook, createTurnGuard } from "./generation";
import { createUiContextBeforeRun, createUiContextTransform } from "./ui/context";
import { createAfterToolHook } from "./tool-hooks";
import { createAskNudgeHook, createLoopGuardAfterTool, createLoopGuardBeforeTool, createLoopGuardPayload, createLoopGuardTransform } from "./loop-guard";
import { NO_ONE_TO_ANSWER_PROMPT } from "./interactive";
import { builtinSkillsFor, INTERACTIVE_SKILL_NAMES } from "./builtin-skills";
import { skillResourcesFor, promptTemplatesFor } from "./skills-resources";
import {
  modelFor,
  streamOptionsFor,
  compactionSettingsFor,
  buildSystemPrompt,
  agentMemories,
} from "../runtime";
import { demoStream } from "../demo";
import { createChatHistoryBeforeRun, personalMemoryPrompt } from "../memory/inject";
import { resource, fail, type Context } from "../store";
import type { AgentConfig, Resource, SkillConfig } from "../../shared/types";

/** kumi-demo provider/model 的固定 id，与 server/runtime.ts:1104-1120 里旧运行时
 * 兜底 demo 模型的字段完全一致（id/name/api/provider/baseUrl/reasoning/input/cost/
 * contextWindow 逐项照抄，只是 maxTokens 换成 cfg.maxTokens）。
 * 唯一有意义的差异：api 字段旧代码写的是 "openai-completions"（对旧架构的 Agent
 * 类无意义——它直接拿 streamFn 字面量，根本不查 provider.api 表），这里必须改成
 * 一个专属的协议名，因为 Harness 下的 Models/Provider 会按 model.api 去 provider
 * 的 api 映射表里查真正调用哪个 stream 函数（pi-ai 的 Api 类型是
 * `KnownApi | (string & {})`，允许任意字符串，不要求是内置协议名）。 */
const DEMO_PROVIDER_ID = "kumi-demo";

/**
 * 切换前最后一批修复·问题 1：AgentHarness.lane("main", ctx) 只在会话第一次建
 * lane 时把当前 model/provider 写进持久化的 pi.lane.config（已用源码实测定位：
 * dist/harness/runtime/harness.js:73-82，`stored.kind === "lane"` 分支直接复用
 * 已持久化的旧配置，只有 `stored.kind === "absent"`（首次建 lane）分支才写
 * `this.seed.model`）。之后每次调用只读这份持久化配置，完全忽略这次
 * createHarness() 新传入的 model——换 provider/model 后在已有会话继续对话，或者
 * provider 失败切换重试，都会因此继续打旧地址，且这个坏状态是持久化进 JSONL 的，
 * 不是内存态，重启进程依然复现。
 *
 * 修法：调用方（wiring.ts driveKumiRun / tools.ts call_agent）在拿到 lane 之后，
 * 用这个函数独立算出"这次调用真正应该用哪个 model/provider"，与 lane 当前配置
 * （`lane.inspectExecution(ctx).configuredModel`）比对，不同就调用
 * `lane.setModel()` 覆盖。
 *
 * 这里没有让 createHarness 顺带把解析出的 Model 一起返回（那样调用方就不用重新
 * 算一遍）：createHarness 现在的返回值就是裸 AgentHarness 实例，
 * tests/engine-harness.test.ts 等一大批既有测试都在用
 * `const harness = await createHarness(...)` 这种写法直接拿 harness 用；改成
 * `{harness, model}` 会连带改掉一大片与本次改动无关的测试断言写法，得不偿失。
 * 独立导出这个函数，让它与 createHarness 内部 resolveAgentModel() /
 * buildDemoModels() 计算 provider/modelId 的逻辑保持同一份真相来源（demo 固定用
 * 两次 DEMO_PROVIDER_ID；非 demo 用 providerResource.id 作 provider、
 * cfg.model || providerResource.data.model 作 modelId，与 resolveAgentModel()
 * 的 `provider: providerResource.id` 覆盖、modelFor() 的
 * `id: modelId || provider.data.model` 逐字段对应）。
 */
export async function resolveModelIdentity(
  ctx: Context,
  agent: Resource<AgentConfig>,
): Promise<ModelIdentity> {
  const cfg = agent.data;
  if (cfg.providerId === "demo") {
    return { provider: DEMO_PROVIDER_ID, modelId: DEMO_PROVIDER_ID };
  }
  const providerResource = await resource(ctx, cfg.providerId, "provider");
  return {
    provider: providerResource.id,
    modelId: cfg.model || providerResource.data.model,
  };
}

/**
 * 构造一份只包含 demo 模型的 Models 注册表，stream/streamSimple 都直接复用
 * server/demo.ts 的 demoStream()——它的签名 `(model, context, options) =>
 * AssistantMessageEventStream` 与 pi-ai `ProviderStreams.stream`/`streamSimple`
 * 完全一致（demoStream 的类型注解用的是 pi-agent-core 的 StreamFn，但两个包的
 * `Model`/`Context`/`AssistantMessageEventStream` 都从同一处 `@earendil-works/pi-ai`
 * 类型重新导出，是同一个类型，不是需要适配的两套接口），因此不需要任何适配层，
 * 直接把它注册进 provider 的 api 映射表即可。
 *
 * demo 不需要任何 API Key——auth.apiKey.resolve() 恒定返回一个占位凭据，只为满足
 * `ProviderAuth` 接口"每个 provider 至少要有一种 auth 方式，哪怕是无密钥的本地/
 * 环境凭据"的约束（models.ts 顶部注释同一句话的另一处体现）；这个占位值从不会被
 * demoStream 使用（demoStream 完全不发起网络请求）。
 */
function registerDemoProvider(
  models: MutableModels,
  cfg: AgentConfig,
  skillName: string | undefined,
  metricsTool: string | undefined,
): Model<Api> {
  const demoModel: Model<Api> = {
    id: DEMO_PROVIDER_ID,
    name: "演示模型",
    api: DEMO_PROVIDER_ID,
    provider: DEMO_PROVIDER_ID,
    baseUrl: "",
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128000,
    maxTokens: cfg.maxTokens,
  };
  // demoStream() 的类型注解（pi-agent-core 的 StreamFn）允许返回值是
  // `AssistantMessageEventStream | Promise<AssistantMessageEventStream>`，比
  // pi-ai 的 `ProviderStreams["stream"/"streamSimple"]`（只允许同步返回
  // AssistantMessageEventStream）更宽——但看它的真实实现（server/demo.ts）：从来
  // 只会同步返回 `new AssistantMessageEventStream()` 这个对象本身，内部靠一个不被
  // 外部 await 的 `void (async () => {...})()` 异步任务往里推事件，函数体自己永远
  // 不会经过任何 `await` 才 return，因此实际运行时值必然是同步的
  // AssistantMessageEventStream，从未也不可能是 Promise。这里的类型断言只是让
  // 两个包各自的类型注解（宽窄不同但运行时行为完全兼容）对齐，不掩盖真实的行为
  // 差异。
  const stream = demoStream(skillName, metricsTool) as unknown as ProviderStreams["stream"];
  models.setProvider(
    createProvider({
      id: DEMO_PROVIDER_ID,
      name: "演示模式",
      auth: {
        apiKey: {
          name: "演示模式",
          async resolve() {
            return { auth: { apiKey: "demo" }, source: "resource-secret" };
          },
        },
      },
      models: [demoModel],
      api: {
        [DEMO_PROVIDER_ID]: { stream, streamSimple: stream },
      },
    }),
  );
  const resolved = models.getModel(DEMO_PROVIDER_ID, DEMO_PROVIDER_ID);
  if (!resolved) fail(500, "演示模型不可用");
  return resolved;
}

/**
 * 在（本次调用私有的）Models 实例上，把这个 agent 实际要用的 provider 的模型列表
 * 换成一个按 cfg.model / cfg.maxTokens 重新计算出的 Model——覆盖 workspace 级目录
 * 里的兜底 maxTokens，同时用 cfg.model（而不是 provider.data.model）作为查找 id。
 *
 * 只替换 getModels()，provider 的 auth/stream/streamSimple（models.ts 里已经把
 * safeFetch 烘焙进这些闭包）原样复用，不重新构造——不需要、也不应该在这里重新实现
 * safeFetch/apiKey 那套硬约束。
 */
function resolveAgentModel(
  models: MutableModels,
  providerResource: Resource,
  cfg: AgentConfig,
): Model<Api> {
  const provider = models.getProvider(providerResource.id);
  if (!provider) fail(500, "这个模型连接不可用，请检查配置后重试");
  const agentModel: Model<Api> = {
    ...(modelFor(providerResource, cfg.model, cfg.maxTokens) as Model<Api>),
    // 与 models.ts 的硬约束 1 一致：查找主键必须是 provider 资源 id，不是协议名。
    provider: providerResource.id,
  };
  const otherModels = provider.getModels().filter((m) => m.id !== agentModel.id);
  models.setProvider({
    ...provider,
    getModels: () => [...otherModels, agentModel],
  });
  const resolved = models.getModel(providerResource.id, agentModel.id);
  if (!resolved) fail(500, "这个模型连接不可用，请检查配置后重试");
  return resolved;
}

/**
 * 构造一份可用的 AgentHarness：session 来自 Task 4 的 openSessionStore，models 来自
 * Task 3 的 createKumiModels 并按本 agent 的配置覆盖 maxTokens/model id，
 * streamOptions 来自现有 streamOptionsFor()。不注册任何工具（第 2 期做）。
 */
/** 审批钩子的运行上下文来源：运行注册表（server/engine/run-context.ts）。每次调用都
 * 现读 rec.tc 的 approvalPolicy / labels / idempotent，与 compileTools 登记的判定一致。 */
export function approvalInfoFromRegistry(runId: string): ApprovalRunInfo | undefined {
  const rec = runOf(runId);
  if (!rec) return undefined;
  return {
    ctx: rec.ctx,
    agent: rec.agent,
    needsApproval: (name, args) => toolNeedsApproval(rec.tc, name, args),
    labelFor: (name) => rec.tc.labels.get(name) ?? name,
    previewFor: (name, args, context) => rec.tc.previews?.get(name)?.(args, context) ?? Promise.resolve(undefined),
    forcedFor: (name, args) => rec.tc.forced?.get(name)?.(args) ?? Promise.resolve(null),
    retryGuard: {
      sessionId: rec.sessionId,
      isIdempotent: (name) => rec.tc.idempotent?.get(name) ?? false,
    },
  };
}

/**
 * B7：Harness 层的整轮重试策略。pi-ai 内层已按 provider 的 maxRetries 重试建连失败
 * （尊重 Retry-After、带抖动），这一层只为"流中途断开"再整轮重来最多 1 次——两层相乘
 * 原先最多会有 (2+1)×(2+1)=9 次计费请求。baseDelayMs 每个 harness 随机抖动到
 * [1000, 2000)，避免多会话/多实例在同一时刻齐刷刷重试。
 *
 * Task 6 审查建议从框架的 DEFAULT_RETRY_POLICY 导入这个字面量，避免将来
 * 框架调整默认值时这里静默失配。实测发现行不通：DEFAULT_RETRY_POLICY
 * 定义在 pi-agent-core/dist/harness/config.js，但该文件既不在包根
 * index.d.ts 的 re-export 列表里，也没有出现在 package.json 的
 * "exports" 字段里——两种方式导入都会失败（根导入拿不到这个名字；直接按
 * dist 路径导入会被 Node 的 exports 白名单拒绝，报
 * ERR_PACKAGE_PATH_NOT_EXPORTED）。这个值目前只能作为字面量常量维护，
 * 与框架当前的 DEFAULT_RETRY_POLICY.baseDelayMs（同为 1000）手动保持
 * 一致；一旦框架把这个默认值放进公开导出，再切回导入。
 */
export function harnessRetryPolicy(
  providerMaxRetries: number | undefined,
  random: () => number = Math.random,
): RetryPolicy {
  return {
    enabled: true,
    maxRetries: Math.min(providerMaxRetries ?? 2, 1),
    baseDelayMs: 1000 + Math.floor(random() * 1000),
  };
}
/**
 * 一个 Agent 的请求选项（harness 级的 streamOptions / retry 与 lane 级的 thinkingLevel）：createHarness 构造时用主 Agent 的，
 * 之后每次运行 wiring 按「这次运行的 Agent」用 harness.setStreamOptions / setRetryPolicy 对齐——@ 点名的 Agent 可能是另一个
 * 服务商（OpenRouter 归属 header、缓存保留、重试次数都跟连接走）。
 *
 * streamOptionsFor() 的返回类型是 pi-ai 的 SimpleStreamOptions（给旧运行时的 streamFn 用），字段集合比
 * AgentHarnessStreamOptions 更宽——尤其 headers 的类型是 ProviderHeaders（值允许 string|null，用 null 表示删除某个
 * header），而 AgentHarnessStreamOptions.headers 要求纯 Record<string,string>。这里逐字段显式挑出 Harness 认识的那几个，
 * 而不是整体展开/断言，避免类型不匹配掩盖真实的字段差异。reasoning 属于 AgentHarnessOptions 顶层的 thinkingLevel，
 * 不是 AgentHarnessStreamOptions 的字段——两者是不同的选项面，必须拆开传。
 */
export function harnessStreamConfig(
  providerResource: Resource | null,
  cfg: AgentConfig,
): { streamOptions: AgentHarnessStreamOptions; thinkingLevel: ReturnType<typeof streamOptionsFor>["reasoning"]; retry: RetryPolicy } {
  // demo 从不发起真实网络请求，重试没有意义
  if (!providerResource || cfg.providerId === "demo") return { streamOptions: {}, thinkingLevel: undefined, retry: { enabled: true, maxRetries: 0, baseDelayMs: 1000 } };
  const raw = streamOptionsFor(providerResource, cfg);
  return {
    streamOptions: {
      ...(raw.cacheRetention !== undefined ? { cacheRetention: raw.cacheRetention } : {}),
      ...(raw.maxRetries !== undefined ? { maxRetries: raw.maxRetries } : {}),
      ...(raw.headers ? { headers: raw.headers as Record<string, string> } : {}),
    },
    thinkingLevel: raw.reasoning,
    retry: harnessRetryPolicy(providerResource.data.maxRetries),
  };
}

export async function createHarness(
  ctx: Context,
  agent: Resource<AgentConfig>,
  sessionId: string,
  // 业务工具编译（server/engine/tools.ts）尚未接进本函数——那是另一批任务的范围
  // （见 progress.md 对 harness.ts 尚缺 ToolContext.sessionId 真实调用点的
  // 记录）。这里先加一个可选参数，只为让 Task 12 的事件映射测试能构造出真实的
  // tool_start/tool_end 场景，不改变现有 3 参调用点的行为（默认空数组）。
  tools: AgentHarnessTool<any>[] = [],
  // Task 9 新增：call_agent 递归构造子 Agent 的 harness 时，子 Agent 自己编译出的
  // 工具（compileTools(childToolContext)）各自登记了自己的 approvalPolicy（哪些
  // 工具不需要审批，见 server/engine/tools.ts 的 toolNeedsApproval）。若这里不把
  // 这份判定传下去，下面的 createApprovalHook 调用会退回默认的 `() => true`——
  // 子 Agent 的 search_memory/load_skill 等工具会被当成"总是需要审批"，而子运行
  // 从未被任何 UI/HTTP 端点观测到（这一层观测线路是后续阶段的工作），审批请求会
  // 一直等到 approvalTimeoutSeconds 超时才被拒绝——这是一次实质性的行为倒退，不是
  // 无害的保守默认值。省略此参数时仍默认 undefined，createApprovalHook 自己的默认
  // 参数会接管，行为与本参数加入前完全一致，现有三参/四参调用点不受影响。
  needsApproval?: ApprovalPolicy,
  // Task 9 新增：`AgentHarnessOptions.toolContext` 此前从未被本函数设置过——
  // Task 12 的事件映射测试用的 fixedStringTool 从不读它的 4 参 toolContext（签名里
  // 干脆写成 `_toolContext`），这条线路缺失一直没被撞到。call_agent 撞上了：
  // compileTools(childToolContext) 编译出的每个工具（load_skill/记忆工具/它自己的
  // call_agent）的 execute() 全都依赖第 4 参 toolContext 拿真实的 ctx/agentId/
  // runId/chain/depth/lane 等信息（见 server/engine/tools.ts 文件头"三条模式"的第
  // 1 条）；不传这个字段，Harness 会以 `toolContext: undefined` 调用它们的
  // execute()，实测直接在 checkMemoryRead 里炸成
  // `TypeError: Cannot read properties of undefined (reading 'ctx')`。
  // 传一个返回同一个引用的函数（而不是直接传值）：跟 tools.ts 文件头注释里说的
  // "activated/labels 这类要跨调用累积状态的字段都在 toolContext 里，因为
  // toolContext 就是那个会被同一份 harness 反复传入的引用"对齐——用函数形式而不是
  // 静态值，保证 Harness 每次都解析到同一个对象引用，而不是（哪怕语义上等价）每次
  // 都拷贝出一个新对象，跨调用累积的 Map 字段才不会被悄悄断开。
  toolContext?: unknown,
  // Phase 4：可达子 Agent（server/engine/toolsets.ts 的 reachableSubAgents）。它们在同一个
  // harness 的 sub lane 上运行，各自的模型必须也在这份 Models 目录里，否则 setModel 报
  // model_unavailable。
  extraAgents: Resource<AgentConfig>[] = [],
  // strict（会话级注册表构造时为 true）：不带构造期回退——解析不到 runId 的调用一律
  // 拒绝审批、toolContext 为 undefined。回退只留给直接用 lane.prompt() 驱动的调用方
  // （测试、recovery），它们的 operationId 是 harness 自生成的，注册表里必然没有。
  options: { strict?: boolean } = {},
): Promise<AgentHarness> {
  const cfg = agent.data;
  const isDemo = cfg.providerId === "demo";

  // Task 17a（P0 修复）：只读分析发现本函数此前把 AgentHarnessOptions.systemPrompt
  // 直接设成裸 cfg.prompt——运行约束防注入文案、技能目录、记忆注入这三段完全缺失
  // （详见 .superpowers/sdd/2026-09-22-harness-migration-phase3/task-17-analysis.md
  // D2 一节）。这里把 skills 的计算提到 isDemo 分支之外（原来只有 demo 分支算过
  // 一次，供 demoStream() 的 skillName 参数用），因为系统提示词的技能目录在 demo/
  // 非 demo 两条路径下都需要；下面 buildDemoModels() 调用处改为直接复用这份已经
  // 算好的 skills，不再各算一次。memories 同理，两条路径都要塞进系统提示词。
  // 逐个 await，保持原先同步 map 的查找顺序（第一个失效的技能先报 404）
  const skills: Resource[] = [];
  for (const sid of cfg.skillIds || []) skills.push(await resource(ctx, sid, "skill"));
  const session = await openSessionStore(ctx, sessionId);

  let models: MutableModels;
  let model: Model<Api>;
  let streamOptions: AgentHarnessStreamOptions;
  let thinkingLevel: ReturnType<typeof streamOptionsFor>["reasoning"];
  let retry: RetryPolicy;

  if (isDemo) {
    // P0-2 修复：demo provider 在 Harness 下曾被这里的 `fail(400, ...)` 直接拒绝——
    // 而新工作空间的种子 Agent（server/seed.ts 的"落地页诊断助手"）默认就是
    // providerId==="demo"，切换后新用户第一次进来就用不了，连试都试不了。
    //
    // 接入方式：mirror 旧运行时 server/runtime.ts:1103-1143 的做法——demo 模式压根
    // 不经过任何真实 provider/HTTP 请求，`demoStream()` 直接在内存里合成一段
    // AssistantMessageEventStream。旧架构里这靠"Agent 类接受一个字面量 streamFn，
    // 完全绕过 provider/model 的 api 查找表"做到；Harness 没有对应的"绕过 Models
    // 查找表，直接给一个 streamFn"的入口（AgentHarnessOptions 只接受 model+models，
    // 没有 streamFn 字段），所以这里改用注册一个专属的"kumi-demo"协议 Provider/
    // Model（buildDemoModels()），把 demoStream() 接进 provider.api 映射表——
    // 已确认 demoStream() 的签名与 pi-ai 的 ProviderStreams.stream/streamSimple
    // 完全一致（见 buildDemoModels 的注释），不需要任何适配层。
    //
    // skillName/metricsTool 两个参数的计算逐行对应旧运行时：
    //   - skillName = skills[0]?.name（runtime.ts:1143 的 `skills[0]?.name`）。
    //   - metricsTool：旧运行时在编译 cfg.toolIds 时，遇到
    //     `r.data.builtin === "metrics_demo"` 就把这个工具的编译期工具名记下来
    //     （runtime.ts:722）。Harness 下同一条自定义工具编译逻辑现在也搬到了
    //     server/engine/tools.ts 的 compileTools（"tool_" + tid.slice(-12)，
    //     与这里的命名公式完全一致）——这里独立重新计算一遍（而不是从 tools 参数
    //     反查），因为 AgentHarnessTool 对象本身不携带"这是不是 metrics_demo"这个
    //     标记，cfg.toolIds 才是唯一权威来源。若绑定的 tool 资源已失效
    //     （被删除），compileAllTools 在这之前已经会因为同样的 resource() 查找
    //     失败而抛错，不会走到这里——两处对同一份 cfg.toolIds 的假设是一致的。
    const toolResources: { tid: string; r: Resource }[] = [];
    for (const tid of cfg.toolIds || [])
      toolResources.push({ tid, r: await resource(ctx, tid, "tool") });
    const metricsToolResource = toolResources.find(
      ({ r }) => r.data.builtin === "metrics_demo",
    );
    const metricsTool = metricsToolResource
      ? "tool_" + metricsToolResource.tid.slice(-12)
      : undefined;

    // 模型目录一律从工作空间 provider 起步（子 Agent 可能用真实模型），再挂上 demo provider。
    models = (await createKumiModels(ctx)) as MutableModels;
    model = registerDemoProvider(models, cfg, skills[0]?.name, metricsTool);
    streamOptions = {};
    thinkingLevel = undefined;
    // demo 从不发起真实网络请求，重试没有意义；保持字段齐全只是满足
    // RetryPolicy 的类型要求（{enabled, maxRetries, baseDelayMs} 三个字段都是
    // 必填，见 harness.ts 顶部 [T5-C] 的注释）。
    retry = { enabled: true, maxRetries: 0, baseDelayMs: 1000 };
  } else {
    const providerResource = await resource(ctx, cfg.providerId, "provider");
    // createKumiModels(ctx) 每次调用都构造全新的 Models/Provider/Model 对象
    // （不是缓存共享实例），所以下面对这份实例的 setProvider 覆盖只影响这次
    // createHarness 调用，不会串扰到其它并发会话/agent。
    models = (await createKumiModels(ctx)) as MutableModels;
    model = resolveAgentModel(models, providerResource, cfg);

    ({ streamOptions, thinkingLevel, retry } = harnessStreamConfig(providerResource, cfg));
  }

  for (const extra of extraAgents) {
    if (extra.data.providerId === "demo") {
      if (!models.getProvider(DEMO_PROVIDER_ID)) registerDemoProvider(models, extra.data, undefined, undefined);
      continue;
    }
    // 模型连接已删除 / 不可用的参与者或子 Agent：不注册它的模型（真用到它时 setModel 报 model_unavailable），
    // 不让一个旧参与者拖垮整个会话（会话里 @ 点名：参与者是会话里回答过的所有 Agent）
    const extraProvider = await resource(ctx, extra.data.providerId, "provider").catch(() => null);
    if (extraProvider) resolveAgentModel(models, extraProvider, extra.data);
  }

  const { harness } = await AgentHarness.create(
    {
      session,
      // 过渡期：models 由根 pi-ai 1.1.0 构造，pi-agent-core 0.99.2 的类型指向它自带的 pi-ai 0.99.2。
      // 差异只在类型层（TranscriptContext 的 unique symbol 品牌、事件流私有字段），运行时兼容。
      models: models as unknown as Parameters<typeof AgentHarness.create>[0]["models"],
      model,
      // Task 17a（P0 修复）：四段拼接（cfg.prompt + 运行约束 + 技能目录 + 记忆
      // 注入），公式与旧运行时逐字符一致——buildSystemPrompt() 现在是两条运行时
      // 共用的同一份实现（server/runtime.ts），不是这里另抄的一份。
      // 系统提示词按"这次运行"解析（会话级 harness 被多次运行复用，Agent 配置、
      // 记忆、技能绑定都可能在两次运行之间变化）：从 Context 里的 runId 反查运行
      // 注册表，查不到就退回本次 createHarness 拿到的 agent/ctx。每次模型请求都会
      // 重算一遍——记忆工具在运行中途写入的记忆下一轮就能进提示词，这是原先构造期
      // 一次性拼接做不到的。
      // 这个回调在 lane.drive 内部执行，抛错会让整个 harness 进入永久 HarnessFault
      // （评审 C2），所以任何一步失败都退化处理：技能查不到就跳过，记忆读失败就为空。
      systemPrompt: async (_tc: unknown, context: ChordContext) => {
        const rec = runOf(runIdOf(context) ?? "");
        const a = rec?.agent ?? agent;
        const c = rec?.ctx ?? ctx;
        const sk: Resource[] = [];
        for (const sid of a.data.skillIds || []) {
          try {
            sk.push(await resource(c, sid, "skill"));
          } catch (e) {
            console.warn(`[harness] 技能 ${sid} 读取失败，系统提示词跳过它：` + (e instanceof Error ? e.message : String(e)));
          }
        }
        try {
          // 没有卡片的运行（API Key、应用 / 外部发起）不列交互卡片的技能：它们教的工具这次用不了
          const noCards = rec?.tc.showCard === false;
          for (const builtin of await builtinSkillsFor(c, a.data))
            if (!sk.some((s) => s.name === builtin.name) && !(noCards && (INTERACTIVE_SKILL_NAMES as readonly string[]).includes(builtin.name))) sk.push(builtin);
        } catch {
          /* 读不到就不列，不让系统提示词拼接失败 */
        }
        // 这次运行临时使用的技能（输入框 `/` 选的、没绑定在 Agent 上的）也列进技能目录
        for (const s of rec?.tc.skills ?? []) if (rec?.tc.adHocSkillIds?.has(s.id) && !sk.some((x) => x.name === s.name)) sk.push(s);
        // 会话的确认方式（server/engine/approval-mode.ts）决定要不要 Solo 一节；没设置时跟随 Agent
        const mode = rec ? await sessionApprovalMode(c.workspaceId, rec.sessionId) : null;
        const promptCfg = mode ? { ...a.data, soloMode: mode === "solo" } : a.data;
        let mem: { name: string; content: string }[] = [];
        if (a.data.memoryEnabled) {
          try {
            mem = (await agentMemories(c, a.id)).slice(0, 20).map((m) => ({ name: m.name, content: m.data.content }));
          } catch (e) {
            console.warn("[harness] 记忆读取失败，本轮不注入记忆：" + (e instanceof Error ? e.message : String(e)));
          }
        }
        const subs: { name: string; description: string }[] = [];
        for (const aid of a.data.subAgentIds || []) {
          try {
            const child = (await resource(c, aid, "agent")) as Resource<AgentConfig>;
            subs.push({ name: child.name, description: child.data.description ?? "" });
          } catch {
            /* 失效绑定跳过 */
          }
        }
        // 绑定的本体摘要（运行开始时固定的版本，内容确定）：任何一步失败都不加这一节，不影响运行
        let ontologySection = "";
        try {
          // 主助手 Kumi 的目录模式（server/ontology/kumi-scope.ts）：场景多于一个时只放目录，细节用 describe_ontology 按需取
          if (rec?.tc.ontologyCatalog) ontologySection = ontologyCatalog(rec.tc.ontologyCatalog.entries, rec.locale ?? "zh", { rt: rec.tc.ontology, reportGaps: rec.tc.labels.has("report_ontology_gap"), rules: rec.tc.labels.has("create_rule") });
          else if (rec?.tc.ontology) ontologySection = ontologySummary(rec.tc.ontology, rec.locale ?? "zh", { reportGaps: rec.tc.labels.has("report_ontology_gap"), rules: rec.tc.labels.has("create_rule") });
        } catch (e) {
          console.warn("[harness] 本体摘要生成失败，本轮不加：" + (e instanceof Error ? e.message : String(e)));
        }
        // 本体的基准问题评估（计划 M2-6）：只有 <ontology> 和一句规则，不带 Agent 自己的指令、技能、记忆
        if (rec?.tc.ontologyEval) return ONTOLOGY_EVAL_PROMPT + (ontologySection ? "\n\n" + ontologySection : "");
        // 个人记忆「关于你」（server/memory/inject.ts）：本人在自己的真实会话里才有，独立追加在最后；读不到就不加
        const aboutYou = await personalMemoryPrompt(runIdOf(context));
        try {
          const prompt = buildSystemPrompt(promptCfg, sk, mem, subs, rec?.tc.sandboxSkills, rec?.mention, ontologySection || undefined) + aboutYou;
          // 没有人能回答问题（API Key、应用 / 外部发起；Solo 已有自己的一节）：按合理假设继续并写明假设（交互卡片 §3.1）
          return rec?.tc.noOneToAnswer && promptCfg.soloMode !== true ? prompt + NO_ONE_TO_ANSWER_PROMPT : prompt;
        } catch (e) {
          console.warn("[harness] 系统提示词拼接失败，退回纯指令：" + (e instanceof Error ? e.message : String(e)));
          return a.data.prompt;
        }
      },
      // 技能与提示词模板走 harness 原生 resources：lane.skill(name) / promptFromTemplate(name)
      // 按这里查找（server/engine/skills-resources.ts）。每次运行 wiring 会 setResources 刷新。
      resources: {
        skills: await skillResourcesFor(ctx, skills as Resource<SkillConfig>[]),
        promptTemplates: promptTemplatesFor(cfg),
      },
      streamOptions,
      thinkingLevel,
      compaction: compactionSettingsFor(model.contextWindow, cfg.maxTokens),
      toolExecution: "sequential",
      tools,
      // 同上：toolContext 按 runId 解析（每条 lane / 每次运行各自的 ToolContext），
      // 查不到退回本次调用传入的 toolContext（lane.prompt() 直接驱动的调用方）。
      toolContext: (context: ChordContext) =>
        runOf(runIdOf(context) ?? "")?.tc ?? (options.strict ? undefined : toolContext),
      retry,
    },
    BACKGROUND_CONTEXT,
  );

  // P1-1 修复：`actions.name` / `approval_required` 事件的 name 字段应当是人类
  // 可读标签（镜像 server/runtime.ts 的 perform()），不是内部原始工具名。
  // `ToolContext.labels` 已经在 compileTools 编译期边编译边 populate
  // （server/engine/tools.ts），但此前从未有人读过它。这里用一个 duck-typing
  // 的方式从 toolContext 里取 labels——不直接 import ToolContext 类型，
  // 保持本文件与 server/engine/tools.ts 的解耦（call_agent 递归构造子 harness
  // 时传的是 childToolContext，同样具备 .labels 字段，同一套读取逻辑天然适用）。

  // 人在回路审批：挂在 before_tool 钩子上，而不是传给 AgentHarness.create() 的
  // options（AgentHarnessOptions 这个接口本身就没有 hooks 字段——构造完 harness 后
  // 才能拿到 harness.hooks.on(...) 去注册，见 server/engine/approval.ts 顶部注释里
  // 的接口事实 3）。钩子内部判定与落库一律读 before_tool 事件自带的 event.runId
  // （drive.operationId），所以即便未来同一个 harness 实例被复用于多次
  // lane.prompt() 调用（各自有不同的 operationId），审批的正确性也不受影响。
  // 解析顺序：先查运行注册表（wiring / call_agent 都会在 accept 之前 registerRun）；
  // 查不到时回退到本次 createHarness 调用拿到的 ctx / agent / needsApproval /
  // toolContext——这是 Task 4 之前闭包捕获的同一份信息，保证直接用 lane.prompt()
  // （harness 自生成 operationId，注册表里必然没有）驱动的调用方行为不变。
  // 第一部分 Task 6 起，registry 构造的会话级 harness 不再经过本函数的这条回退。
  const fallback: ApprovalRunInfo = {
    ctx,
    agent,
    needsApproval: needsApproval ?? (() => true),
    labelFor: (toolName) =>
      (toolContext as { labels?: Map<string, string> } | undefined)?.labels?.get(toolName) ??
      toolName,
    retryGuard: {
      sessionId,
      isIdempotent: (toolName) =>
        (toolContext as { idempotent?: Map<string, boolean> } | undefined)?.idempotent?.get(
          toolName,
        ) ?? false,
    },
  };
  // 运行保护（server/engine/loop-guard.ts）：重复调用判定排在审批之前——判定为复用的只读调用不需要确认（复用只给
  // 不需要确认的工具）；收尾轮里的调用在这里就拦下，不再去问人。
  harness.hooks.on("before_tool", createLoopGuardBeforeTool((rec, name, args) => toolNeedsApproval(rec.tc, name, args)));
  harness.hooks.on(
    "before_tool",
    createApprovalHook((runId) =>
      approvalInfoFromRegistry(runId) ?? (options.strict ? undefined : fallback),
    ).handler,
  );
  // 生成参数与轮数守卫（server/engine/generation.ts）：before_payload 把
  // temperature / max_tokens 写进请求体；turn_end 计数达到 maxTurns 即中止。两者都
  // 按 event.runId 到运行注册表（server/engine/run-context.ts）反查这次运行的配置，
  // 所以同一个 harness 被多次运行复用也不会串。
  // 每个成功的工具结果前加 [step:id]（卡片引用出处）；修改后执行的说明（server/engine/tool-hooks.ts）
  // 运行保护记下成功的调用：排在加 [step:id] 标记之前，留的是工具的原始结果
  harness.hooks.on("after_tool", createLoopGuardAfterTool());
  harness.hooks.on("after_tool", createAfterToolHook());
  // 回答的出处（server/engine/sources.ts）：读过的资产、检索命中的记忆记下来，发 sources_used（不改结果）
  harness.hooks.on("after_tool", createSourcesAfterTool());
  // 「可能相关的资产」提示挪到用户消息前面（server/engine/workspace-assets.ts）：排在回复语言提醒之前，提醒仍追加在用户消息末尾
  harness.hooks.on("transform_context", createAssetHintsTransform());
  // 每次请求模型前在上下文最后加一句回复语言的提醒（server/engine/language-reminder.ts；只改这次请求，不进会话记录）
  // 判断不出用户消息的语言时按发送人的界面语言（运行注册表里的 locale，见 server/engine/run-context.ts）
  // 同一个钩子在系统提示词开头加用户语言写的「回复语言」规则与今天的日期（按发送人的时区），技能目录的框架文字换成用户的语言
  harness.hooks.on("transform_context", createLanguageReminderHook((runId) => runOf(runId)));
  harness.hooks.on("before_payload", createPayloadHook());
  // 收尾轮：不让调工具、输出上限收紧（排在生成参数之后，覆盖它写的 max_tokens）
  harness.hooks.on("before_payload", createLoopGuardPayload());
  // before_run 的顺序（单一主助手计划 §0.3-3）：资产提示 → 参考聊天记录 → 本体意图提示（S1-2）→ 界面状态；语言提醒在 transform_context。
  // 前两种由 createAssetHintsTransform 挪到用户消息前面（请求里也是这个先后），界面状态留在用户消息后面
  // 按意图提示（server/engine/workspace-assets.ts）：用户消息进来时按名称、描述找可能相关的资产，作为隐藏消息写在用户消息后面
  harness.hooks.on("before_run", createAssetHintsBeforeRun());
  // 参考聊天记录（server/memory/inject.ts）：新会话第一条消息、或话题明显变了时，把往期对话里最相关的摘要作为隐藏消息附上
  harness.hooks.on("before_run", createChatHistoryBeforeRun());
  // 本体意图提示（server/ontology/kumi-scope.ts，S1-2）：Kumi 的目录模式下，用户的话命中场景的触发词时插一行隐藏提示
  harness.hooks.on("before_run", createOntologyIntentHint());
  // 出处（server/engine/sources.ts）：这条消息 @ 的资产、注入的个人记忆（不加消息）
  harness.hooks.on("before_run", createSourcesBeforeRun());
  // 界面告诉 Agent 的状态（交互卡片 §5.6）：运行开始时附在用户消息后、运行中附在每次模型请求末尾（server/engine/ui/context.ts）
  harness.hooks.on("before_run", createUiContextBeforeRun());
  harness.hooks.on("transform_context", createUiContextTransform());
  // 提醒收尾 / 收尾轮的说明追加在上下文最后（排在其它追加之后，离模型的下一句最近）
  harness.hooks.on("transform_context", createLoopGuardTransform());
  harness.events.on("turn_end", createTurnGuard());
  // 说要提问 / 出卡片 / 调工具却没调，或生成的工具调用没送达：运行结束前补一轮隐藏的提醒（server/engine/loop-guard.ts，每次运行最多一次）
  harness.hooks.on("before_run_end", createAskNudgeHook());
  return harness;
}
