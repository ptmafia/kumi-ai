// createHarness：把 workspace 级的 StudioModels（Task 3）、会话仓库（Task 4）与一个
// 具体 Agent 的配置拼成一份可用的 AgentHarness。第 1 期收尾任务，不注册任何业务工具
// （那是第 2 期 server/studio/tools.ts 的事），只保证 AgentHarness.create() 能成功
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
//   createStudioModels() 的目录只按 provider.data.model 注册了一个 Model，agent 自
//   己的 cfg.model（如果和 provider.data.model 不同）在目录里原本查不到。
//
//   [T5-B] streamOptionsFor(provider, cfg) 的结果（OpenRouter 归属 header /
//   cacheRetention / maxRetries）目前没有任何调用方真正接上：createStudioModels(ctx)
//   是 workspace 级构造、拿不到 cfg，harness.ts 在本任务之前也不存在。这里必须把它
//   真正传进 AgentHarnessOptions.streamOptions，且拆出 reasoning 字段单独映射到
//   AgentHarnessOptions.thinkingLevel（AgentHarnessStreamOptions 里没有 reasoning
//   字段，两者是不同的选项面）。
//
//   [T5-C] RetryPolicy 的真实字段是 {enabled, maxRetries, baseDelayMs}，不是 spec
//   最初写的 {maxAttempts}——spike 实测过传错字段名会导致 AgentHarness.create() 直接
//   抛 RangeError（RetryPolicy 校验读到 undefined）。
import {
  AgentHarness,
  BACKGROUND_CONTEXT,
  type AgentHarnessStreamOptions,
  type AgentHarnessTool,
} from "@earendil-works/pi-agent-core";
import type { Api, Model, MutableModels, RetryPolicy } from "@earendil-works/pi-ai";
import { openSessionStore } from "./sessions";
import { createStudioModels } from "./models";
import { createApprovalHook, type ApprovalPolicy } from "./approval";
import { modelFor, streamOptionsFor, compactionSettingsFor } from "../runtime";
import { resource, fail, type Context } from "../store";
import type { AgentConfig, Resource } from "../../shared/types";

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
  if (!provider) fail(500, "模型连接未在 Models 目录中注册");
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
  if (!resolved) fail(500, "模型注册失败");
  return resolved;
}

/**
 * 构造一份可用的 AgentHarness：session 来自 Task 4 的 openSessionStore，models 来自
 * Task 3 的 createStudioModels 并按本 agent 的配置覆盖 maxTokens/model id，
 * streamOptions 来自现有 streamOptionsFor()。不注册任何工具（第 2 期做）。
 */
export async function createHarness(
  ctx: Context,
  agent: Resource<AgentConfig>,
  sessionId: string,
  // 业务工具编译（server/studio/tools.ts）尚未接进本函数——那是另一批任务的范围
  // （见 progress.md 对 harness.ts 尚缺 StudioToolContext.sessionId 真实调用点的
  // 记录）。这里先加一个可选参数，只为让 Task 12 的事件映射测试能构造出真实的
  // tool_start/tool_end 场景，不改变现有 3 参调用点的行为（默认空数组）。
  tools: AgentHarnessTool<any>[] = [],
  // Task 9 新增：call_agent 递归构造子 Agent 的 harness 时，子 Agent 自己编译出的
  // 工具（compileTools(childToolContext)）各自登记了自己的 approvalPolicy（哪些
  // 工具不需要审批，见 server/studio/tools.ts 的 toolNeedsApproval）。若这里不把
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
  // runId/chain/depth/lane 等信息（见 server/studio/tools.ts 文件头"三条模式"的第
  // 1 条）；不传这个字段，Harness 会以 `toolContext: undefined` 调用它们的
  // execute()，实测直接在 checkMemoryRead 里炸成
  // `TypeError: Cannot read properties of undefined (reading 'ctx')`。
  // 传一个返回同一个引用的函数（而不是直接传值）：跟 tools.ts 文件头注释里说的
  // "activated/labels 这类要跨调用累积状态的字段都在 toolContext 里，因为
  // toolContext 就是那个会被同一份 harness 反复传入的引用"对齐——用函数形式而不是
  // 静态值，保证 Harness 每次都解析到同一个对象引用，而不是（哪怕语义上等价）每次
  // 都拷贝出一个新对象，跨调用累积的 Map 字段才不会被悄悄断开。
  toolContext?: unknown,
): Promise<AgentHarness> {
  const cfg = agent.data;
  if (cfg.providerId === "demo")
    fail(400, "演示模式暂不支持通过 Harness 运行，请先配置真实的模型连接");
  const providerResource = resource(ctx, cfg.providerId, "provider");

  const session = await openSessionStore(ctx, sessionId);
  // createStudioModels(ctx) 每次调用都构造全新的 Models/Provider/Model 对象（不是
  // 缓存共享实例），所以下面对这份实例的 setProvider 覆盖只影响这次 createHarness
  // 调用，不会串扰到其它并发会话/agent。
  const models = createStudioModels(ctx) as MutableModels;
  const model = resolveAgentModel(models, providerResource, cfg);

  const rawStreamOptions = streamOptionsFor(providerResource, cfg);
  // streamOptionsFor() 的返回类型是 pi-ai 的 SimpleStreamOptions（给旧运行时的
  // streamFn 用），字段集合比 AgentHarnessStreamOptions 更宽——尤其 headers 的类型
  // 是 ProviderHeaders（值允许 string|null，用 null 表示删除某个 header），而
  // AgentHarnessStreamOptions.headers 要求纯 Record<string,string>。这里逐字段
  // 显式挑出 Harness 认识的那几个，而不是整体展开/断言，避免类型不匹配掩盖真实的
  // 字段差异。reasoning 属于 AgentHarnessOptions 顶层的 thinkingLevel，不是
  // AgentHarnessStreamOptions 的字段——两者是不同的选项面，必须拆开传。
  const streamOptions: AgentHarnessStreamOptions = {
    ...(rawStreamOptions.cacheRetention !== undefined
      ? { cacheRetention: rawStreamOptions.cacheRetention }
      : {}),
    ...(rawStreamOptions.maxRetries !== undefined
      ? { maxRetries: rawStreamOptions.maxRetries }
      : {}),
    ...(rawStreamOptions.headers
      ? { headers: rawStreamOptions.headers as Record<string, string> }
      : {}),
  };
  const thinkingLevel = rawStreamOptions.reasoning;

  const retry: RetryPolicy = {
    enabled: true,
    maxRetries: providerResource.data.maxRetries ?? 2,
    // Task 6 审查建议从框架的 DEFAULT_RETRY_POLICY 导入这个字面量，避免将来框架调整
    // 默认值时这里静默失配。实测发现行不通：DEFAULT_RETRY_POLICY 定义在
    // pi-agent-core/dist/harness/config.js，但该文件既不在包根 index.d.ts 的
    // re-export 列表里，也没有出现在 package.json 的 "exports" 字段里——两种方式
    // 导入都会失败（根导入拿不到这个名字；直接按 dist 路径导入会被 Node 的 exports
    // 白名单拒绝，报 ERR_PACKAGE_PATH_NOT_EXPORTED）。这个值目前只能作为字面量常量
    // 维护，与框架当前的 DEFAULT_RETRY_POLICY.baseDelayMs（同为 1000）手动保持一致；
    // 一旦框架把这个默认值放进公开导出，再切回导入。
    baseDelayMs: 1000,
  };

  const { harness } = await AgentHarness.create(
    {
      session,
      models,
      model,
      systemPrompt: cfg.prompt,
      streamOptions,
      thinkingLevel,
      compaction: compactionSettingsFor(model.contextWindow, cfg.maxTokens),
      toolExecution: "sequential",
      tools,
      ...(toolContext === undefined ? {} : { toolContext: () => toolContext }),
      retry,
    },
    BACKGROUND_CONTEXT,
  );

  // 人在回路审批：挂在 before_tool 钩子上，而不是传给 AgentHarness.create() 的
  // options（AgentHarnessOptions 这个接口本身就没有 hooks 字段——构造完 harness 后
  // 才能拿到 harness.hooks.on(...) 去注册，见 server/studio/approval.ts 顶部注释里
  // 的接口事实 3）。钩子内部判定与落库一律读 before_tool 事件自带的 event.runId
  // （drive.operationId），所以即便未来同一个 harness 实例被复用于多次
  // lane.prompt() 调用（各自有不同的 operationId），审批的正确性也不受影响。
  harness.hooks.on(
    "before_tool",
    createApprovalHook(ctx, agent, needsApproval).handler,
  );
  return harness;
}
