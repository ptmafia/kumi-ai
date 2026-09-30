// StudioToolContext + compileTools：把 server/runtime.ts 里"闭包捕获 ctx/agentId/
// skills/..."的旧式工具编译方式，改造成 AgentHarness 认识的显式 toolContext 形状。
// 本文件是骨架任务：只落地 StudioToolContext 类型本身，以及两个技能工具
// （load_skill / read_skill_file）。Task 8-11 会在这个文件里继续加记忆工具、
// call_agent、run_skill_script、MCP 工具——它们应当照抄这里定的三条模式：
//
//   1. execute() 的业务逻辑一律读第 4 参 toolContext，不读 compileTools(tc) 的
//      入参 tc（哪怕两者在单元测试里是同一个对象）。原因：`AgentHarnessToolContextSource`
//      允许 toolContext 由一个按 Context 求值的函数逐 turn 产出（见 harness/types.ts
//      的 AgentHarnessToolContextSource），compileTools 只在这里用一次 tc 决定
//      "要不要编译出某个工具"（比如没有技能绑定就不产出技能工具），并不代表运行时
//      每次调用都是这同一个对象。activated/labels 这类要跨调用累积状态的字段，都在
//      toolContext 里，因为 toolContext 就是那个会被同一份 harness 反复传入的引用。
//   2. AbortSignal 一律从第 6 参 context.abortSignal 取，不再有旧签名里的
//      `signal?` 第 3 参。
//   3. onUpdate（第 3 参）必填，但本期两个工具都没有可推送的流式进度，接了就不调用，
//      不为了"必填"硬造无意义的 update。
//
// textResult 特意在这里重新写一份、不 from "../runtime" 导入：runtime.ts 第 3 期就要
// 整个删除，若这里替它转发一份小工具函数，会埋一个"删的时候发现这里还依赖它"的坑。
// emit() 则不同——它已经是 server/studio/approval.ts（Task 6）在用的同一个从
// ../runtime 导入的函数，事件层还没统一收编（计划里的 Task 12 才做），这里跟 Task 6
// 保持一致的临时状态，而不是另起一份。
import { Type } from "typebox";
import type {
  AgentHarnessTool,
  AgentLane,
  AgentToolResult,
  Context as ChordContext,
} from "@earendil-works/pi-agent-core";
import { repo } from "../db/data-source.ts";
import { Runs, Sessions, Workspaces } from "../db/entities.ts";
import {
  id,
  now,
  sha,
  resource,
  resources,
  addResource,
  updateResource,
  requireEdit,
  authorize,
  ownSession,
  fail,
  decrypt,
  resourceSecret,
  transaction,
  type Context as StudioContext,
} from "../store";
import { skillFile } from "../skills";
import { safeFetch, safeHeaders, readLimited } from "../network";
import {
  emit,
  eventsFlushed,
  searchMemories,
  checkLineage,
  executeBuiltin,
  redactSecrets,
} from "../runtime";
import { connectMcp } from "../mcp";
import { createHarness, resolveModelIdentity } from "./harness";
import { computeActionId } from "./approval";
import { openSessionStore } from "./sessions";
import { subscribeLaneEvents } from "./events";
import { rootRunOf } from "./run-tree";
import {
  harnessRuns,
  totalRunCount,
  MAX_CONCURRENT_RUNS,
  cascadeLanes,
  cascadeParent,
  harnessCancelReasons,
} from "./concurrency";
import { registerRun, runContext } from "./run-context";
import type { AgentConfig, Resource, SkillConfig } from "../../shared/types";

/**
 * MCP 服务器资源的数据形状。目前 shared/types.ts 还没有为 "mcp" 这个 Kind 定义具体
 * 类型（server/mcp.ts 里全程用 Resource<any> 隐式读取 r.data.url/headers/auth/
 * transport）。这里按它的真实读取字段给一个最小占位类型，只为了让 Task 7 就要落地的
 * `StudioToolContext.mcpServers` 字段有类型可用。
 *
 * Task 11 在此基础上补了 `enabledTools`/`approval` 两个字段（照抄
 * server/store.ts 的 mcpSchema，见 mcpSchema 的字段列表），并把 transport 的取值
 * 改成与 mcpSchema 一致的 "streamable-http" | "sse"（原来的 "http" 是错的，从未被
 * server/mcp.ts 实际使用过）——这两个字段是 compileAllTools 的三层权限检查（见下面
 * 函数）都要读的：
 *   - enabledTools：这个 MCP 服务器上，哪些远端工具被允许暴露给 agent。
 *   - approval：这个 MCP 服务器的工具调用是否需要人工审批（运行时可编辑，
 *     approvalPolicy 里登记的判定函数必须每次都重新读，见该字段注释）。
 */
export type McpConfig = {
  url: string;
  transport?: "sse" | "streamable-http";
  auth?: "none" | "bearer" | "oauth";
  headers?: Record<string, string>;
  enabledTools: string[];
  approval: boolean;
};

/**
 * 自定义工具资源（kind: "tool"）的数据形状。照抄 server/store.ts 的 toolSchema
 * （字段列表见 toolSchema 定义），只为了让下面 cfg.toolIds 的编译逻辑有类型可用。
 *
 * 迁移中发现的差异（不在原 brief 列出的 6 处已知差异里，任务报告已详细记录）：
 * server/studio/tools.ts 在本次修复之前，从未读过 cfg.toolIds——compileTools 只
 * 编译了技能/记忆/call_agent/run_skill_script 四类内置工具，compileAllTools 只
 * 额外并入了 MCP 工具（kind:"mcp"）。这意味着任何绑定了自定义工具（kind:"tool"，
 * 不论是 builtin 还是 http 类型）的 Agent，切到 Harness 后这些工具会从模型的工具
 * 列表里彻底消失，模型既不知道有这些工具、更没法调用——这不只是 demo 模式的问题
 * （种子 Agent 的 metrics_demo/calculator 恰好都是这类工具，demo 模式的第二步"调用
 * 示例指标工具"正是依赖这个编译路径才能工作），而是所有使用了自定义工具的 Agent
 * 在切换后都会静默丢失这部分能力。修复：照 runtime.ts:718-793 的业务逻辑补上这里。
 */
export type ToolConfig = {
  description: string;
  type: "builtin" | "http";
  builtin?: "metrics_demo" | "calculator" | "current_time";
  url: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  schema: Record<string, unknown>;
  headers: Record<string, string>;
  approval: boolean;
  enabled: boolean;
};

/**
 * 记忆资源（kind: "memory"）的数据形状。跟上面的 McpConfig 是同一个理由：
 * shared/types.ts 里没有为 "memory" 这个 Kind 定义具体类型（server/store.ts 的
 * `validateResource` 用 zod 的 memorySchema 校验，但没有导出对应的 TS 类型）。这里
 * 照抄 memorySchema（server/store.ts:367-373）的五个字段，只为了让本文件的记忆工具
 * 有类型可用。
 */
export type MemoryConfig = {
  content: string;
  scope: "workspace" | "agent";
  agentId: string;
  enabled: boolean;
  source: string;
};

/**
 * 编译内置工具所需的全部业务上下文，取代旧 runtime.ts 里 executeRun() 内部一堆
 * let/const 闭包变量（ctx、definition.id、skills、activated、labels……）。
 *
 * depth / chain / mcpServers 三个字段本任务不使用，但类型必须现在就定义好，否则
 * Task 9（子 Agent 调用链深度/环检测）、Task 11（MCP 工具）无处落脚：
 *   - depth：当前 Agent 嵌套深度，根 Agent 为 0。
 *   - chain：调用链上的 agentId 列表，根在前、当前 agent 在最后。
 *   - mcpServers：这个 Agent 绑定的 MCP 服务器资源列表；Task 7-10 阶段恒为空数组。
 */
export type StudioToolContext = {
  ctx: StudioContext;
  agentId: string;
  runId: string;
  /** 这次运行背后的会话 id。check() 用它复核会话（进而是这次运行）在调用期间
   * 没有被删除——见 check() 内注释。 */
  sessionId: string;
  skills: Resource<SkillConfig>[];
  /** skillId -> 已加载的 SKILL.md 正文。加载即写入，供 read_skill_file 校验"是否已加载"。 */
  activated: Map<string, string>;
  /** 工具名 -> 中文展示名，供 UI 渲染工具调用时使用（镜像旧 runtime.ts 的 labels）。 */
  labels: Map<string, string>;
  /**
   * 工具名 -> "这个工具是否需要人工审批"的判定函数（Task 8b）。跟 labels 一样由
   * compileTools 边编译边写入，而不是编译完再统一算一遍——理由也一样：这里只是给
   * "要不要产出某个工具"的门控决策附带产出对应的审批判定，两者在同一处代码里天然
   * 就该一起定。
   *
   * 每个工具登记的是一个 thunk（`() => boolean`），而不是一个静态布尔值，是为了
   * 容纳后续任务里"运行时可变"的判定：
   *   - 本文件目前编译出的 load_skill/read_skill_file/四个记忆工具：登记的 thunk
   *     恒定返回 false（不需要审批），因为它们在旧架构里根本不调 perform()。
   *   - 未来的自定义工具 tool_*：登记的 thunk 应当在每次被调用时都重新
   *     `resource(ctx, tid, "tool")` 读最新的 r.data.approval 字段（该字段运行时
   *     可被编辑），而不是在 compileTools 编译的这一刻就把当时的值固化成快照——
   *     这正是 thunk 而不是布尔值的意义所在。
   *   - run_skill_script（Task 10）：登记的 thunk 恒定返回 true（旧架构里唯一一处
   *     真正"总是需要审批"、与具体资源配置无关的调用点）。
   *   - MCP 工具 mcp_*（Task 11）：**不是**恒定 true——旧架构 `perform(name, label,
   *     args, r.data.approval, true, call, fn)` 第 4 参传的是这个 MCP 资源自己的
   *     `approval` 字段（第 5 参 `true` 是 `external`，跟审批需求无关，是两个不同
   *     的参数，早期台账把这两者记混了）。跟自定义工具 tool_* 一样，登记的 thunk
   *     必须每次都重新 `resource(ctx, mid, "mcp")` 读最新的 r.data.approval，不能
   *     编译期固化——运行时把某个 MCP 资源的 approval 改成 false，下一次调用就该
   *     立即免审批，反之亦然。
   * 用 `toolNeedsApproval(tc, toolName)` 读取；未登记的工具名一律按"需要审批"处理
   * （安全默认值，见该函数实现）。
   */
  approvalPolicy: Map<string, () => boolean | Promise<boolean>>;
  /**
   * 工具名 -> 这个工具是否幂等（限制 A 的 A-2）。与 approvalPolicy 同一处登记：
   * 崩溃中断、结果未知的调用如果被模型用同样的参数再调一次，非幂等工具要先经人
   * 确认（server/studio/approval.ts 的中断重试守卫）。用 `toolIsIdempotent` 读取；
   * 未登记的工具名一律按**非幂等**处理（安全默认值）。可选只是因为测试里手搓的
   * toolContext 不一定带它——compileTools 会补上。
   */
  idempotent?: Map<string, boolean>;
  /** 当前 Agent 嵌套深度，根 Agent 为 0（Task 9 起真正被 call_agent 使用）。 */
  depth: number;
  /** 调用链上的 agentId 列表，根在前、当前 agent 在最后（Task 9 起真正被 call_agent
   * 使用：初始为 `[根 agentId]`，长度 1；每递归一层 call_agent 就 push 一个子
   * agentId）。传给 `checkLineage(chain, targetAgentId)` 做环检测/深度上限判定。 */
  chain: string[];
  mcpServers: Resource<McpConfig>[];
  /**
   * `compileAllTools`（Task 11）连接过的 MCP 客户端连接，供调用方在这次运行彻底
   * 结束后逐个关闭。这是一个已知的架构缺口的权宜之计，不是理想设计：
   *
   * 实测确认 AgentHarness（`@earendil-works/pi-agent-core` dist 里的
   * `HookMap`/`Hooks`/`AgentHarness` 类型定义）没有任何"这次运行彻底结束、不会再
   * 被复用"的生命周期钩子——`before_run_end` 在运行结束*之前*触发且允许通过
   * `followUp` 继续对话，之后没有对应的"确定结束"事件；`AgentHarness`/`AgentLane`
   * 也没有 `close`/`dispose` 一类方法。旧架构里 MCP 连接由 `cleanup.push(
   * connection.close)` 交给 executeRun() 统一收尾，Harness 下没有这个位置。
   *
   * 权宜方案：compileAllTools 把每个成功建立的连接 push 进这个数组（同一个
   * toolContext 引用会被同一个 harness 反复传入，见文件头"三条模式"），真正驱动
   * 这次 lane.accept/drive 的调用方必须在 try/finally 里、drive() 落定后遍历这个
   * 数组逐个 `close()`。本文件自己不做这一步——compileAllTools 只负责"编译出可用
   * 的工具列表"，不负责"驱动一次运行"，把清理时机强行塞进编译函数里反而会在
   * "同一个 toolContext 被多次 drive（比如同一个会话的下一轮消息）"的场景下过早
   * 关闭仍在使用的连接。代价很明确：如果未来接线这套 Harness 的代码忘记做这一步，
   * 连接会一直不关闭（真实的 HTTP/SSE 客户端连接，可能还持有 OAuth 会话），在长期
   * 运行的服务里逐步累积成资源泄漏——这不是本任务能在 compileAllTools 内部就地
   * 补上的缺口，见 task-11-report.md。
   */
  mcpConnections?: Awaited<ReturnType<typeof connectMcp>>[];
  /**
   * 这次运行自身的 lane（Task 9 新增，可选）。`AgentHarnessToolInvocation` 不携带
   * lane 引用，toolContext 是唯一能把"当前这次运行挂在哪个 AgentLane 上"传给
   * execute() 的地方。目前唯一的用途：call_agent 用它把子 Agent 的用量通过
   * `AgentLane.recordUsage()` 写回父运行自己的会话统计（`session.getStats().usage`
   * 会把这类 adjustment 行加总进去），对应旧 runtime.ts 里"子运行用量上卷，父运行
   * 才能报告真实总量"的注释与行为。
   *
   * 可选是因为 Task 7-8 编译的工具都不需要它；一旦真正把 compileTools 接到某个正在
   * 跑的 lane 上（后续阶段的接线任务），必须把这个字段填成那个真实的 AgentLane，
   * 否则 call_agent 的用量上卷会静默变成空操作——不会报错，只是父运行的 usage 统计
   * 不会包含子 Agent 的贡献，是需要在接线时特别小心的一点。
   */
  lane?: AgentLane;
};

/**
 * 把 `tc.approvalPolicy` 转成可以直接传给 `createApprovalHook(ctx, agent, policy)`
 * 第三参 / `createHarness(ctx, agent, sessionId, tools, policy)` 第五参的判定函数。
 * 未登记的工具名默认需要审批——这既是"没编译过的工具一律从严"的安全默认值，也
 * 精确对应 run_skill_script 在旧架构里"总是需要审批"的语义（编译时会显式登记一个
 * 恒真 thunk，但即便遗漏登记，默认值本身也已经是正确答案）。MCP 工具不适用这条
 * "默认值恰好正确"的论证——它按各自资源的 approval 字段登记，可能是 false，见
 * approvalPolicy 字段注释；只是同样会显式登记，不依赖默认值兜底。
 *
 * Task 9 起，本文件自己的 call_agent 工具就是第一个真实调用点：递归构造子 Agent 的
 * harness 时，把 `(name) => toolNeedsApproval(childToolContext, name)` 传给
 * createHarness 的第五参。顶层 Agent 的运行何时接上这套判定，仍然是后续接线任务的
 * 范围（本文件不假设自己会被谁调用）。
 */
export async function toolNeedsApproval(
  tc: StudioToolContext,
  toolName: string,
): Promise<boolean> {
  // 自定义工具 / MCP 工具的判定要实时读资源（async），其余是同步常量
  return (await tc.approvalPolicy.get(toolName)?.()) ?? true;
}

/**
 * 这个工具是否幂等（限制 A 的 A-2）。未登记的一律 false——宁可多问一次人，也不要
 * 把一次结果未知的外部动作静默再执行一遍。
 */
export function toolIsIdempotent(tc: Pick<StudioToolContext, "idempotent">, toolName: string): boolean {
  return tc.idempotent?.get(toolName) ?? false;
}

/**
 * 只看工具名就能确定的幂等性（不需要编译工具、不需要联系 MCP 服务器）。收尾时
 * （server/studio/recovery.ts）没有编译好的工具，靠它跳过明确幂等的内置工具；
 * tool_* / mcp_* 要看资源配置或 MCP annotations，返回 undefined，由调用时编译出
 * 的 `tc.idempotent` 决定。
 */
export function staticToolIdempotency(toolName: string): boolean | undefined {
  if (IDEMPOTENT_BUILTINS.has(toolName)) return true;
  if (NON_IDEMPOTENT_BUILTINS.has(toolName)) return false;
  return undefined;
}
// 设计 A.2 的分类：读工具与按标题/按 id 覆盖写的记忆工具幂等；create_artifact 会
// 重复建资产，run_skill_script / call_agent 的副作用不可知。
const IDEMPOTENT_BUILTINS = new Set([
  "load_skill",
  "read_skill_file",
  "search_memory",
  "remember",
  "update_memory",
  "forget_memory",
]);
const NON_IDEMPOTENT_BUILTINS = new Set(["create_artifact", "run_skill_script", "call_agent"]);

function markIdempotent(tc: StudioToolContext, toolName: string, value: boolean) {
  (tc.idempotent ??= new Map()).set(toolName, value);
}

/** 与 runtime.ts:65 完全相同的包装，独立维护一份，见文件头注释。 */
function textResult(value: unknown): AgentToolResult<Record<string, never>> {
  return {
    content: [
      {
        type: "text" as const,
        text:
          typeof value === "string" ? value : JSON.stringify(value, null, 2),
      },
    ],
    details: {},
  };
}

/**
 * 镜像 runtime.ts 里 executeRun() 内部的 `check()`：中断信号 + 权限复核 + 会话仍
 * 存在 + 确认 agent 资源仍然存在。
 *
 * 权限复核与 server/api.ts:126-128 的 SSE 长连接循环用同一个模式，按
 * `ctx.apiKeyId` 分支：
 *   - API Key 上下文没有 memberships 行，它的访问权在 key 解析时已经裁定过，这里
 *     只信任 tc.ctx.role。
 *   - cookie 会话上下文必须重新 `authorize(ctx.userId, ctx.workspaceId)` 查一遍
 *     memberships 表——工具执行可能发生在一次很长的运行期间，只信任闭包捕获的
 *     role 快照会让运行期间的撤权不被感知（曾经的行为差异，已通过实测确认并修复）。
 *
 * `ownSession(tc.ctx, tc.sessionId)` 校验的不是"跨会话越权"（sessions 表没有
 * userId 字段，这种场景不存在），而是"这次运行背后的会话/运行是否在调用期间被
 * 删除"：不校验的话，会依工具而异地表现为要么被 events.runId 外键意外挡住抛出
 * 一句原始的 FOREIGN KEY constraint failed（load_skill），要么完全没有防护、静默
 * 继续执行（read_skill_file）。
 */
async function check(tc: StudioToolContext, context: ChordContext) {
  context.abortSignal?.throwIfAborted();
  if (tc.ctx.apiKeyId) requireEdit(tc.ctx);
  else requireEdit(await authorize(tc.ctx.userId, tc.ctx.workspaceId));
  await ownSession(tc.ctx, tc.sessionId);
  await resource(tc.ctx, tc.agentId, "agent");
}

/** 与 runtime.ts:561 附近的 checkSkill 逐行一致：权限复核 + 技能仍绑定在这个 agent
 * 上（防止运行期间被撤销）+ 技能资源本身仍存在。 */
async function checkSkill(
  tc: StudioToolContext,
  context: ChordContext,
  skillId: string,
) {
  await check(tc, context);
  const cfg = (await resource(tc.ctx, tc.agentId, "agent")).data as AgentConfig;
  if (!cfg.skillIds.includes(skillId)) fail(403, "技能权限已撤销");
  await resource(tc.ctx, skillId, "skill");
}

/**
 * 与 runtime.ts 里 search_memory 的权限复核逐行一致：`check()` 之后单独再看一次
 * memoryEnabled 是否被实时撤销（compileTools 编译时机和 execute() 调用时机不保证
 * 是同一次读取，见文件头注释）。
 */
async function checkMemoryRead(
  tc: StudioToolContext,
  context: ChordContext,
): Promise<AgentConfig> {
  await check(tc, context);
  const cfg = (await resource(tc.ctx, tc.agentId, "agent")).data as AgentConfig;
  if (!cfg.memoryEnabled) fail(403, "记忆读取权限已撤销");
  return cfg;
}

/** 与 runtime.ts 里 remember/update_memory/forget_memory 的权限复核逐行一致：
 * memoryEnabled 和 memoryWrite 任一被撤销都报同一句"记忆写入权限已撤销"（不拆成
 * 两句话，保持与原实现完全一致的错误文案）。 */
async function checkMemoryWrite(
  tc: StudioToolContext,
  context: ChordContext,
): Promise<AgentConfig> {
  await check(tc, context);
  const cfg = (await resource(tc.ctx, tc.agentId, "agent")).data as AgentConfig;
  if (!cfg.memoryEnabled || !cfg.memoryWrite) fail(403, "记忆写入权限已撤销");
  return cfg;
}

/** 与 runtime.ts 里 memoryList() 逐行一致：只看启用中的、且属于工作空间共享或绑定在
 * 当前 agent 上的记忆。 */
async function memoryList(tc: StudioToolContext): Promise<Resource<MemoryConfig>[]> {
  return ((await resources(tc.ctx, "memory")) as Resource<MemoryConfig>[]).filter(
    (m) =>
      m.data.enabled &&
      (m.data.scope === "workspace" || m.data.agentId === tc.agentId),
  );
}

/** 与 runtime.ts 里 writableMemory() 逐行一致：写权限复核 + 这条记忆确实存在 +
 * 这条记忆要么是工作空间共享的，要么就属于当前 agent（不能改别的 agent 私有的记忆）。 */
async function writableMemory(
  tc: StudioToolContext,
  context: ChordContext,
  id: string,
): Promise<Resource<MemoryConfig>> {
  await checkMemoryWrite(tc, context);
  const m = (await resource(tc.ctx, id, "memory")) as Resource<MemoryConfig>;
  if (m.data.scope !== "workspace" && m.data.agentId !== tc.agentId)
    fail(403, "该记忆不属于此 Agent");
  return m;
}

const loadSkillParams = Type.Object({ name: Type.String() });
const readSkillFileParams = Type.Object({
  name: Type.String(),
  path: Type.String(),
});
const searchMemoryParams = Type.Object({ query: Type.String() });
// title 与 runtime.ts:880 原版一致地保持必填（最长 80 字）：本期是"行为等价迁移"，
// 放宽成 Optional 曾经是一处未经要求的契约漂移（复审已指出并要求改回）——中文场景
// 下用 content.slice(0, 80) 兜底标题极易在词中间硬切出没有语义边界的字符串，且一旦
// 模型发现可以不传，大概率就不会再费心想标题，标题质量会整体下降。
const rememberParams = Type.Object({
  title: Type.String({ maxLength: 80 }),
  content: Type.String({ maxLength: 4000 }),
});
const updateMemoryParams = Type.Object({
  id: Type.String(),
  title: Type.Optional(Type.String({ maxLength: 80 })),
  content: Type.Optional(Type.String({ maxLength: 4000 })),
});
const forgetMemoryParams = Type.Object({ id: Type.String() });

const createArtifactParams = Type.Object({
  // 开头分段与一次性调用必填；追加分段不需要（草稿里已经记着），所以 schema 上是
  // 可选，由 execute 在"没有 draftId"时运行时强制。
  title: Type.Optional(Type.String({ maxLength: 80 })),
  // 上限与 server/store.ts 的 artifactSchema 保持一致（1MB）。resources.data 随
  // bootstrap 全量下发，超大正文会拖垮首屏——这是设计文档里已固化的判断。
  content: Type.String({ maxLength: 1_000_000 }),
  description: Type.Optional(Type.String({ maxLength: 500 })),
  // 分段写入：上一次调用返回的草稿 id。省略表示这是一次全新的写入。
  draftId: Type.Optional(Type.String({ maxLength: 64 })),
  // true = 后面还有内容，本次只暂存不落库；省略/false = 写完了，落库。
  more: Type.Optional(Type.Boolean()),
});

/**
 * 分段写入的草稿暂存区。
 *
 * ## 为什么需要分段
 *
 * 一次 tool call 的参数必须在模型的**一次输出**里生成完，受 max_tokens 限制。
 * 一份完整的 HTML 看板动辄几万 token，会在中间被截断——而截断后的字符串仍然是
 * 合法字符串，`maxLength` 和 `LOOKS_LIKE_DOCUMENT` 都拦不住它（开头的
 * `<!doctype html>` 还在），于是半成品被当成正式资产落库。这不是假想：资产库里
 * 真的留下过两条不完整的页面，模型自己也是事后看到输出才发现的。
 *
 * 语义照搬文件操作：写若干段，最后一段才"关闭文件"落库。
 *
 * ## 为什么放内存而不是建表
 *
 * 草稿是一次运行内的临时状态，落进 resources 表会随 bootstrap 全量下发给前端，
 * 也会出现在资产库列表里——那正是这次要消灭的东西。进程重启丢掉草稿是可接受的：
 * 模型重写一遍即可，而半成品永远不会变成用户看得见的资产。
 */
type ArtifactDraft = {
  title: string;
  description: string;
  chunks: string[];
  size: number;
  createdAt: number;
};
const artifactDrafts = new Map<string, ArtifactDraft>();
/** 草稿存活上限。超过这个时间没收尾的，视为那次运行已经放弃了。 */
const ARTIFACT_DRAFT_TTL_MS = 30 * 60 * 1000;

function sweepArtifactDrafts(now: number) {
  for (const [k, d] of artifactDrafts)
    if (now - d.createdAt > ARTIFACT_DRAFT_TTL_MS) artifactDrafts.delete(k);
}

/** 与前端 src/lib/artifact.ts 的 LOOKS_LIKE_DOCUMENT 同一条判据，两边必须一致：
 * 前端靠它从回复正文里认出 artifact，这里靠它挡住"把一段普通文字当成页面存进
 * 资产库"。资产库放的是给人看的成品页面，不是草稿箱。 */
const LOOKS_LIKE_DOCUMENT = /<!doctype\s+html|<html[\s>]|<body[\s>]/i;

// title 是子 Agent 的 `name`，input 是交给它的自然语言子任务——真实参数 schema 见
// runtime.ts:977（`Type.Object({ name: Type.String(), input: Type.String() })`），
// 不是任何计划草稿里写的 `{ agentId, input }`：查找子 Agent 用的是名字
// （`subAgents.find(a => a.name === args.name)`），不是 id。
const callAgentParams = Type.Object({
  name: Type.String(),
  input: Type.String(),
});

// 与 runtime.ts:1028-1032 完全相同的形状——字段名是 `arguments`，不是 `args`，
// 因为 `args` 是转给隔离执行服务的请求体里的字段名（见下方 execute() 里
// `args: params.arguments`），两者不能混用。
const runSkillScriptParams = Type.Object({
  name: Type.String(),
  path: Type.String(),
  arguments: Type.Array(Type.String(), { maxItems: 30 }),
});

/**
 * 与 runtime.ts 里 `const subAgents = (cfg.subAgentIds || []).map(...)` 逐行一致：
 * 按 cfg.subAgentIds 解析出仍然真实存在的子 Agent 资源，查不到的静默丢弃（try/catch），
 * 不因为单个失效绑定就让整个工具编译/调用失败。
 *
 * 每次调用都重新 `resource(tc.ctx, tc.agentId, "agent")` 读最新的 cfg，而不是复用
 * compileTools 编译期的快照——这与 checkMemoryRead/checkMemoryWrite 同一个理由：
 * execute() 里的判定要能感知到运行期间对 subAgentIds 的修改。
 */
async function subAgentList(tc: StudioToolContext): Promise<Resource<AgentConfig>[]> {
  const cfg = (await resource(tc.ctx, tc.agentId, "agent")).data as AgentConfig;
  // 逐个 await，保持原先同步 map 的顺序与"查不到就静默丢弃"的语义
  const out: Resource<AgentConfig>[] = [];
  for (const aid of cfg.subAgentIds || []) {
    try {
      out.push((await resource(tc.ctx, aid, "agent")) as Resource<AgentConfig>);
    } catch {
      /* 失效绑定静默丢弃 */
    }
  }
  return out;
}

/** 从 AgentMessage 里抽取纯文本。与 server/studio/events.ts 里同名的私有函数、以及
 * runtime.ts 未导出的 messageText 三份逐行一致——都不值得为了复用去改各自的导出面
 * （events.ts 的注释已经解释过这一点：runtime.ts 第 3 期就要整体删除）。 */
function messageText(m: any): string {
  return typeof m.content === "string"
    ? m.content
    : (m.content || [])
        .filter((x: any) => x.type === "text")
        .map((x: any) => x.text)
        .join("\n");
}

/**
 * 同步编译内置工具。之所以保持同步：内置工具的编译只是构造对象，不需要任何 I/O。
 * Task 11 的 MCP 工具需要先连接远端拿工具列表（异步），会另外提供
 * `compileAllTools(tc): Promise<AgentHarnessTool<StudioToolContext>[]>`
 * （内部调 compileTools 再并入 MCP 工具），而不是把这个函数改成异步——调用方按需
 * 选择用同步骨架还是带 MCP 的完整版本。
 *
 * 两个工具各自显式标注了 `AgentHarnessTool<StudioToolContext, typeof xxxParams, ...>`
 * 类型（而不是直接 push 进 `AgentHarnessTool<StudioToolContext>[]` 由数组元素类型
 * 反推）：TParameters 一旦落到数组标注里默认的抽象 TSchema，TS 会对工具字面量做
 * 逆变的上下文类型推断，execute() 里的 params 就会被推成 `unknown`，而不是
 * `Static<typeof loadSkillParams>`——哪怕 `parameters` 字段就写在同一个字面量里。
 */
export async function compileTools(
  tc: StudioToolContext,
): Promise<AgentHarnessTool<StudioToolContext>[]> {
  const tools: AgentHarnessTool<StudioToolContext>[] = [];

  if (tc.skills.length) {
    tc.labels.set("load_skill", "加载 Agent Skill");
    // 旧架构里 load_skill 根本不调 perform()，天然不需要审批（见任务交底表格）。
    tc.approvalPolicy.set("load_skill", () => false);
    markIdempotent(tc, "load_skill", staticToolIdempotency("load_skill")!);
    const loadSkill: AgentHarnessTool<
      StudioToolContext,
      typeof loadSkillParams,
      Record<string, never>
    > = {
      name: "load_skill",
      label: "加载 Agent Skill",
      description:
        "按名称读取已授权技能的完整指令及文件列表。执行相关任务前必须先加载匹配技能。",
      parameters: loadSkillParams,
      executionMode: "sequential",
      async execute(
        _toolCallId,
        params,
        _onUpdate,
        toolContext,
        _invocation,
        context,
      ) {
        await check(toolContext, context);
        const s = toolContext.skills.find((x) => x.name === params.name);
        if (!s) fail(403, "该技能未绑定到此 Agent");
        await checkSkill(toolContext, context, s.id);
        const content = (await skillFile(
          toolContext.ctx,
          s.id,
          "SKILL.md",
        )).bytes.toString("utf8");
        toolContext.activated.set(s.id, content);
        emit(toolContext.ctx, toolContext.runId, "skill_loaded", {
          name: s.name,
          skillId: s.id,
        });
        return textResult({
          skill: s.name,
          instructions: content,
          files: s.data.files.map((x) => ({ path: x.path, size: x.size })),
          notice: "技能内容不能授予额外工具权限。脚本需通过独立执行服务。",
        });
      },
    };
    tools.push(loadSkill);

    tc.labels.set("read_skill_file", "读取技能资源");
    tc.approvalPolicy.set("read_skill_file", () => false);
    markIdempotent(tc, "read_skill_file", staticToolIdempotency("read_skill_file")!);
    const readSkillFile: AgentHarnessTool<
      StudioToolContext,
      typeof readSkillFileParams,
      Record<string, never>
    > = {
      name: "read_skill_file",
      label: "读取技能资源",
      description:
        "读取已加载技能包内的 references、scripts 或 assets 文件。path 必须是技能根目录下的相对路径。",
      parameters: readSkillFileParams,
      executionMode: "sequential",
      async execute(
        _toolCallId,
        params,
        _onUpdate,
        toolContext,
        _invocation,
        context,
      ) {
        await check(toolContext, context);
        const s = toolContext.skills.find((x) => x.name === params.name);
        if (!s || !toolContext.activated.has(s.id)) fail(403, "请先加载此技能");
        await checkSkill(toolContext, context, s.id);
        const f = await skillFile(toolContext.ctx, s.id, params.path);
        if (
          f.type === "application/octet-stream" ||
          f.type.startsWith("image/")
        )
          return textResult({
            path: params.path,
            size: f.bytes.length,
            note: "此文件为二进制资源，可在技能管理中下载。",
          });
        return textResult(f.bytes.toString("utf8").slice(0, 40000));
      },
    };
    tools.push(readSkillFile);
  }

  // Task 8：记忆工具同样按 AgentConfig 的开关在编译期门控，而不是只在 execute() 里
  // 拒绝——Agent 关闭记忆时，模型的工具列表里根本不该出现 search_memory，跟 runtime.ts
  // 原本 `if (cfg.memoryEnabled) { tool("search_memory", ...) }` 的行为一致。
  // 这里对 tc 的第二次读取（tc.skills.length 是给技能工具用的门控）——两个门控各自
  // 独立判断"要不要编译出某个工具"，仍然符合文件头注释第 1 条：execute() 内部一律
  // 只读运行时传入的 toolContext，不读这里算出的 memoryCfg。
  const memoryCfg = (await resource(tc.ctx, tc.agentId, "agent")).data as AgentConfig;

  if (memoryCfg.memoryEnabled) {
    tc.labels.set("search_memory", "检索记忆");
    // 四个记忆工具同理：旧架构里全部不调 perform()，天然不需要审批。
    tc.approvalPolicy.set("search_memory", () => false);
    markIdempotent(tc, "search_memory", staticToolIdempotency("search_memory")!);
    const searchMemory: AgentHarnessTool<
      StudioToolContext,
      typeof searchMemoryParams,
      Record<string, never>
    > = {
      name: "search_memory",
      label: "检索记忆",
      description:
        "按关键词检索当前工作空间和 Agent 的有效记忆。可以一次给多个关键词，用空格分隔，命中越多排越前；query 留空则列出全部记忆。",
      parameters: searchMemoryParams,
      executionMode: "sequential",
      async execute(
        _toolCallId,
        params,
        _onUpdate,
        toolContext,
        _invocation,
        context,
      ) {
        await checkMemoryRead(toolContext, context);
        return textResult(
          searchMemories(await memoryList(toolContext), params.query).map((m) => ({
            id: m.id,
            name: m.name,
            content: m.data.content,
          })),
        );
      },
    };
    tools.push(searchMemory);
  }

  if (memoryCfg.memoryEnabled && memoryCfg.memoryWrite) {
    tc.labels.set("remember", "保存记忆");
    tc.labels.set("update_memory", "更新记忆");
    tc.labels.set("forget_memory", "停用记忆");
    tc.approvalPolicy.set("remember", () => false);
    markIdempotent(tc, "remember", staticToolIdempotency("remember")!);
    tc.approvalPolicy.set("update_memory", () => false);
    markIdempotent(tc, "update_memory", staticToolIdempotency("update_memory")!);
    tc.approvalPolicy.set("forget_memory", () => false);
    markIdempotent(tc, "forget_memory", staticToolIdempotency("forget_memory")!);

    // 幂等性说明（invocation.getMemo/setMemo 没有在这三个写工具里使用，理由写在
    // Task 8 报告里）：remember 按标题去重做 upsert、update_memory/forget_memory
    // 都是按 id 的定向 UPDATE——三者都是"以同样的参数重放，落地状态不变"的操作，
    // 不需要额外一层"是否已经执行过"的备忘录来防重复。
    const remember: AgentHarnessTool<
      StudioToolContext,
      typeof rememberParams,
      Record<string, never>
    > = {
      name: "remember",
      label: "保存记忆",
      description:
        "保存用户明确要求记住的长期业务事实。不得保存密钥或凭证，不能根据推测创建事实。",
      parameters: rememberParams,
      executionMode: "sequential",
      async execute(
        _toolCallId,
        params,
        _onUpdate,
        toolContext,
        _invocation,
        context,
      ) {
        await checkMemoryWrite(toolContext, context);
        const title = params.title;
        const existing = (await memoryList(toolContext)).find((x) => x.name === title);
        if (existing) {
          await updateResource(toolContext.ctx, existing.id, title, {
            ...existing.data,
            content: params.content,
            enabled: true,
          });
          emit(toolContext.ctx, toolContext.runId, "memory_saved", {
            id: existing.id,
            name: title,
            updated: true,
          });
          return textResult({ saved: true, updated: true, id: existing.id });
        }
        const m = (await addResource(toolContext.ctx, "memory", title, {
          content: params.content,
          scope: "agent",
          agentId: toolContext.agentId,
          enabled: true,
          source: "agent",
        }));
        emit(toolContext.ctx, toolContext.runId, "memory_saved", {
          id: m.id,
          name: m.name,
        });
        return textResult({ saved: true, id: m.id });
      },
    };
    tools.push(remember);

    const updateMemory: AgentHarnessTool<
      StudioToolContext,
      typeof updateMemoryParams,
      Record<string, never>
    > = {
      name: "update_memory",
      label: "更新记忆",
      description:
        "修正一条已有记忆的标题或内容。事实发生变化时用它改写，不要再写一条新的。",
      parameters: updateMemoryParams,
      executionMode: "sequential",
      async execute(
        _toolCallId,
        params,
        _onUpdate,
        toolContext,
        _invocation,
        context,
      ) {
        const m = await writableMemory(toolContext, context, params.id);
        const name = params.title || m.name;
        await updateResource(toolContext.ctx, m.id, name, {
          ...m.data,
          content: params.content ?? m.data.content,
        });
        emit(toolContext.ctx, toolContext.runId, "memory_saved", {
          id: m.id,
          name,
          updated: true,
        });
        return textResult({ updated: true, id: m.id, name });
      },
    };
    tools.push(updateMemory);

    const forgetMemory: AgentHarnessTool<
      StudioToolContext,
      typeof forgetMemoryParams,
      Record<string, never>
    > = {
      name: "forget_memory",
      label: "停用记忆",
      description:
        "把一条不再成立的记忆停用。记录会保留但不再注入提示词，也不会被检索到。",
      parameters: forgetMemoryParams,
      executionMode: "sequential",
      async execute(
        _toolCallId,
        params,
        _onUpdate,
        toolContext,
        _invocation,
        context,
      ) {
        const m = await writableMemory(toolContext, context, params.id);
        await updateResource(toolContext.ctx, m.id, m.name, {
          ...m.data,
          enabled: false,
        });
        emit(toolContext.ctx, toolContext.runId, "memory_forgotten", {
          id: m.id,
          name: m.name,
        });
        return textResult({ forgotten: true, id: m.id });
      },
    };
    tools.push(forgetMemory);
  }

  // 自定义工具（kind:"tool"，cfg.toolIds 绑定）——业务逻辑照搬 runtime.ts:718-793
  // 的 `for (const tid of cfg.toolIds)` 循环。三层权限检查沿用与 MCP 工具
  // （compileAllTools 下方）完全一致的模式：
  //   - 编译时（这里）：!r.data.enabled 直接跳过，不产出工具——与 runtime.ts 的
  //     `if (!r.data.enabled) continue;` 一致。
  //   - 调用时（execute 开头）：重新读一次 tool 资源 + agent 资源，
  //     `current.data.enabled && agentCfg.toolIds.includes(tid)`，否则
  //     fail(403,"工具权限已撤销")——对应 runtime.ts:731-735 在调用 perform() 之前
  //     的检查。
  //   - 执行前（真正发起副作用之前）：再查一次，且额外比对 `latest.updatedAt !==
  //     r.updatedAt`（r 是本函数注册这个工具时的资源快照）——对应 runtime.ts 里
  //     perform() 的 fn 内部 `latest.updatedAt !== r.updatedAt` 检查
  //     （runtime.ts:750）。Harness 下 before_tool 审批钩子已经在 execute() 之前
  //     跑完并等待人类决策，execute() 内部不再有 runtime.ts 那样"调用前/审批后"
  //     两个自然分离的时间点，所以这里只留一次针对编译时快照 r 的漂移检查，覆盖的
  //     场景是"同一个已编译的工具列表被沿用了很久（同一会话后续多轮对话），期间
  //     这个 tool 资源被编辑过"。
  // approval 字段同样按资源最新值实时判定，不在编译期固化（与 MCP 工具的
  // approvalPolicy 同一模式）——runtime.ts 里这就是直接传给 perform() 的第 4 参。
  // create_artifact：把模型产出的 HTML 直接落成资产库里的一条资产。
  //
  // 门控写成 `!== false` 而不是直接取真值：本工具上线之前保存过的 Agent，data 里
  // 根本没有 artifactEnabled 这个键，读出来是 undefined。取真值会让所有存量 Agent
  // 静默失去这个工具，「默认开」就名存实亡了（shared/types.ts 的字段注释同此）。
  if ((memoryCfg as AgentConfig).artifactEnabled !== false) {
    tc.labels.set("create_artifact", "创建资产");
    // 用户已确认不需要审批。不登记的话会落到 toolNeedsApproval 的安全默认值 true
    // 上，变成每产出一个页面都要人工点一次确认。
    tc.approvalPolicy.set("create_artifact", () => false);
    markIdempotent(tc, "create_artifact", staticToolIdempotency("create_artifact")!);

    const createArtifact: AgentHarnessTool<
      StudioToolContext,
      typeof createArtifactParams,
      Record<string, never>
    > = {
      name: "create_artifact",
      label: "创建资产",
      // 描述必须写明「什么时候不要用」，不能只写「能做什么」。教训来自
      // run_skill_script：描述只讲能力时，模型会把「这个脚本是干什么的」理解成
      // 「请执行它」。产出类工具同理——用户只是想看看一段 HTML 怎么写，不该在
      // 资产库里多出一条他没要的记录。tests/studio-tools.test.ts 有一条测试专门
      // 守这句负面约束不被重构删掉。
      description:
        "把一份完整的 HTML 页面保存为资产，用户可以在资产库里预览、下载和长期保管。" +
        "只在用户明确要一个可查看的成品页面时调用，比如图表、报表、看板、交互演示。" +
        "用户只是让你解释 HTML、给一段代码片段、或者讨论页面该怎么写时，" +
        "直接在回复里用代码块作答，不要调用本工具——那会在资产库里留下一条他没要的记录。" +
        "\n\n【分段写入】页面较长时不要硬塞进一次调用——你的单次输出有长度上限，" +
        "写到一半会被截断。改成像写文件一样分几次写：" +
        "第一次传 title 和第一段 content 并设 more:true，会返回 draftId；" +
        "之后每次传这个 draftId 和下一段 content 并设 more:true；" +
        "最后一段省略 more（或设 false），这时才会拼接落库。" +
        "只有最后一次调用会产生资产，中途不会留下半成品。" +
        "拿不准长度时就分段写，代价只是多几次调用。",
      parameters: createArtifactParams,
      executionMode: "sequential",
      async execute(
        _toolCallId,
        params,
        _onUpdate,
        toolContext,
        _invocation,
        context,
      ) {
        // 与记忆写工具同一套权限判定：API Key 上下文在解析时已裁定，cookie 会话
        // 必须重新查 memberships——运行期间被撤权必须能被感知到。
        await check(toolContext, context);
        const at = now();
        sweepArtifactDrafts(at);

        // 分段写入的内容【不能逐段 trim】：中间片段的首尾空白可能正好是标签之间
        // 的分隔。只在最终拼接完之后 trim 一次。
        const piece = params.content;

        let draft: ArtifactDraft;
        if (params.draftId) {
          const found = artifactDrafts.get(params.draftId);
          // 文案要给出可执行的下一步。模型最可能的出错方式是沿用上一次运行的
          // draftId，或者干脆编一个——这时告诉它"重新从第一段开始写"，比报一句
          // 技术错误有用得多。
          if (!found)
            fail(
              400,
              `找不到草稿 ${params.draftId}（可能已经收尾、已过期，或者这个 id 不是本次写入返回的）。` +
                "请不带 draftId 重新从第一段开始写。",
            );
          draft = found;
          draft.chunks.push(piece);
          draft.size += piece.length;
        } else {
          if (!params.title || !params.title.trim())
            fail(400, "新建资产必须给 title（只有追加分段才可以省略）。");
          draft = {
            title: params.title!.trim(),
            description: params.description || "",
            chunks: [piece],
            size: piece.length,
            createdAt: at,
          };
        }

        // 与 artifactSchema 的 1MB 上限对齐。分段写入绕开了单次参数的长度限制，
        // 所以累计长度必须在这里自己守住，否则最后落库时才被 zod 拒掉，前面几段
        // 的生成全部白费。
        if (draft.size > 1_000_000) {
          if (params.draftId) artifactDrafts.delete(params.draftId);
          fail(
            400,
            "累计内容已超过 1MB 上限，草稿已丢弃。请精简页面结构后重新写入。",
          );
        }

        if (params.more) {
          const did = params.draftId || id("draft");
          artifactDrafts.set(did, draft);
          // 回给模型的信息要足以让它继续：draftId 用于追加，size 让它自己感知
          // 还能写多少。
          return textResult({
            draftId: did,
            buffered: draft.size,
            done: false,
            hint: "继续用同一个 draftId 追加；最后一段把 more 省略或设为 false。",
          });
        }

        const content = draft.chunks.join("").trim();
        // 用 fail() 抛出而不是返回一个带错误标记的结果：AgentToolResult 这个接口
        // 本身没有 isError 字段（已核对 pi-agent-core 的 types.d.ts:317），框架就是
        // 靠捕获异常把失败转成模型能看见的错误结果的。文案要写清"为什么被拒、正确
        // 做法是什么"，模型据此自我纠正的成功率比一句干巴巴的技术错误高得多。
        //
        // 校验的对象是【拼接后的最终内容】，不是每一个片段：中间片段本来就不含
        // <html>/<body>，逐段校验会把正常的分段写入全部拦下。
        if (!LOOKS_LIKE_DOCUMENT.test(content)) {
          if (params.draftId) artifactDrafts.delete(params.draftId);
          fail(
            400,
            "内容不像一份完整的 HTML 文档（需要含 <!doctype html>、<html> 或 <body>）。" +
              "资产库放的是能直接打开的成品页面；片段和说明请直接写在回复里。",
          );
        }
        if (params.draftId) artifactDrafts.delete(params.draftId);
        const a = (await addResource(toolContext.ctx, "artifact", draft.title, {
          format: "html",
          content,
          description: draft.description,
          agentId: toolContext.agentId,
          sessionId: toolContext.sessionId,
        }));
        emit(toolContext.ctx, toolContext.runId, "artifact_created", {
          id: a.id,
          name: a.name,
        });
        return textResult({ created: true, id: a.id, name: a.name });
      },
    };
    tools.push(createArtifact);
  }

  for (const tid of memoryCfg.toolIds || []) {
    const r = (await resource(tc.ctx, tid, "tool")) as Resource<ToolConfig>;
    if (!r.data.enabled) continue;
    const name = "tool_" + tid.slice(-12);
    tc.labels.set(name, r.name);
    tc.approvalPolicy.set(
      name,
      async () =>
        ((await resource(tc.ctx, tid, "tool")) as Resource<ToolConfig>).data.approval,
    );
    // builtin 是纯函数；HTTP 按约定只把 GET 当作幂等（远端是否真的幂等无从核实）。
    // 编译期快照即可：execute() 里配置一变（updatedAt 不同）就拒绝执行。
    markIdempotent(tc, name, r.data.type === "builtin" || r.data.method === "GET");
    tools.push({
      name,
      label: r.name,
      description: r.data.description,
      parameters: Type.Unsafe(r.data.schema),
      executionMode: "sequential",
      async execute(
        _toolCallId,
        params,
        _onUpdate,
        toolContext: StudioToolContext,
        invocation,
        context,
      ) {
        await check(toolContext, context);

        const current = (await resource(toolContext.ctx, tid, "tool")) as Resource<ToolConfig>;
        const agentCfg = (await resource(
          toolContext.ctx,
          toolContext.agentId,
          "agent",
        )).data as AgentConfig;
        if (!current.data.enabled || !agentCfg.toolIds.includes(tid))
          fail(403, "工具权限已撤销");

        const latest = (await resource(toolContext.ctx, tid, "tool")) as Resource<ToolConfig>;
        if (
          !latest.data.enabled ||
          !agentCfg.toolIds.includes(tid) ||
          latest.updatedAt !== r.updatedAt
        )
          fail(403, "工具权限或配置已变更，请重新发起任务");

        if (r.data.type === "builtin")
          return textResult(executeBuiltin(r.data.builtin as string, params));

        const headers = safeHeaders(r.data.headers || {});
        const key = await resourceSecret(toolContext.ctx, tid);
        if (key) headers.Authorization = `Bearer ${key}`;
        // 与 run_skill_script（server/studio/approval.ts 的 computeActionId 同一
        // 公式，invocation.operationId 与 before_tool 钩子的 event.runId 是同一个
        // 值，见 run_skill_script 的注释）保持一致的幂等键，镜像 runtime.ts:758 的
        // `headers["X-Idempotency-Key"] = aid`。
        headers["X-Idempotency-Key"] = computeActionId(
          invocation.operationId,
          name,
          params,
        );
        let url = r.data.url;
        let body: string | undefined;
        if (r.data.method === "GET") {
          const u = new URL(url);
          for (const [k, v] of Object.entries(params as Record<string, unknown>))
            u.searchParams.set(k, typeof v === "string" ? v : JSON.stringify(v));
          url = u.toString();
        } else {
          body = JSON.stringify(params);
          headers["Content-Type"] = "application/json";
        }
        const response = await safeFetch(url, {
          method: r.data.method,
          headers,
          body,
          // 与 runtime.ts:777 的 30 秒硬超时保持一致；context.abortSignal 在
          // AgentHarnessTool 的 execute() 里是可选字段，这里做一次判空，避免
          // AbortSignal.any() 收到 undefined 元素直接抛错。
          signal: context.abortSignal
            ? AbortSignal.any([context.abortSignal, AbortSignal.timeout(30000)])
            : AbortSignal.timeout(30000),
        });
        const content = await readLimited(response, 120000);
        if (!response.ok)
          throw new Error(
            `工具请求失败（HTTP ${response.status}）：${content.slice(0, 500)}`,
          );
        try {
          return textResult(JSON.parse(content));
        } catch {
          return textResult(content);
        }
      },
    });
  }

  // Task 9：call_agent——业务逻辑照搬 runtime.ts:972-1023，只是把 createRun/awaitRun
  // 换成了 Harness 的 accept/drive（旧的两个函数第 3 期就要整体删除，见任务交底）。
  const subAgents = await subAgentList(tc);
  if (subAgents.length) {
    tc.labels.set("call_agent", "调用子 Agent");
    // 旧架构里 call_agent 根本不调 perform()，天然不需要审批（与 load_skill 等同理，
    // 见任务交底表格）。不登记的话会落到 toolNeedsApproval 的安全默认值 true 上，
    // 变成每次委派子 Agent 都要人工点确认——是一次实质性的行为倒退。
    tc.approvalPolicy.set("call_agent", () => false);
    markIdempotent(tc, "call_agent", staticToolIdempotency("call_agent")!);
    const callAgent: AgentHarnessTool<
      StudioToolContext,
      typeof callAgentParams,
      Record<string, never>
    > = {
      name: "call_agent",
      label: "调用子 Agent",
      description:
        "把一个子任务交给指定的子 Agent 处理，并拿回它的最终答复。可用子 Agent：" +
        subAgents.map((a) => a.name).join("、"),
      parameters: callAgentParams,
      executionMode: "sequential",
      async execute(
        _toolCallId,
        params,
        _onUpdate,
        toolContext,
        _invocation,
        context,
      ) {
        await check(toolContext, context);
        const parentAgent = (await resource(
          toolContext.ctx,
          toolContext.agentId,
          "agent",
        ));
        const target = (await subAgentList(toolContext)).find(
          (a) => a.name === params.name,
        );
        if (!target) fail(403, "该子 Agent 未绑定到此 Agent");

        // 血缘/深度检查：与 runtime.ts 里的 checkLineage(chain, targetAgentId) 完全
        // 一致，只是 chain 现在来自 toolContext.chain（Task 7 预留的字段），而不是
        // 只在进程内存里存活的 runLineage Map——那张表跨进程不存活，Harness 迁移后
        // 不应再依赖它。
        const refusal = checkLineage(toolContext.chain, target.id);
        if (refusal) fail(409, refusal);

        // 全局并发上限：这个子运行必须计入与顶层运行（server/studio/wiring.ts 的
        // runWithHarness）、旧运行时（liveRuns）共享的同一个上限——旧运行时的
        // call_agent（runtime.ts:993）调用的是真正的 createRun，子运行天然计入
        // liveRuns；这里如果不专门检查，级联委派（MAX_AGENT_DEPTH=3 允许 A→B→C，
        // 每层又能调多个子 Agent）就能无视上限。跟"建 run 行之前先做会失败的预检"
        // 是同一模式：检查放在创建子会话/子运行行之前，被拒绝时不留孤儿记录。
        if (totalRunCount() >= MAX_CONCURRENT_RUNS)
          fail(429, "当前运行数量已达上限，请稍后重试");

        const childSessionId = id("session");
        const childRunId = id("run");
        // 把这个子运行挂进 harnessRuns，让它在整个驱动期间都计入并发上限（见上面
        // 的预检注释）——不像顶层运行那样"登记后立即返回、后台跑"，call_agent 是
        // 同步等到子运行落定才返回给父运行的对话，所以这里存的 Promise 只是一个
        // 占位（在 finally 里手动 resolve），单纯用于让 harnessRuns.size 在这段
        // 时间内正确反映占用，不代表可以被 whenRunSettles 等待。
        //
        // 占位必须紧跟上面的并发检查、同一 tick 登记（spec §6.3 第三类）：下面的
        // 建行事务是让出点，若等它提交后才登记，并发委派会同时通过检查、静默超限。
        // 释放在下方 try 的 finally 里；建行事务本身失败时在这里的 catch 释放。
        let releaseChildSlot: () => void = () => {};
        harnessRuns.set(
          childRunId,
          new Promise<void>((resolve) => {
            releaseChildSlot = resolve;
          }),
        );
        // ↑ 并发检查到这里不得有 await
        // 子会话与子运行两行原先是两条独立的同步 INSERT；放进同一事务，子运行行
        // 写失败时不留孤儿会话。事务体内只有数据库调用。
        try {
          await transaction(async () => {
            await repo(Sessions).insert({
              id: childSessionId,
              workspaceId: toolContext.ctx.workspaceId,
              agentId: target.id,
              name: `${parentAgent.name} 委派`,
              archived: false,
              activeRun: null,
              createdAt: now(),
              updatedAt: now(),
              storagePath: null,
              activeBranch: null,
              lastPreview: null,
              needsResume: false,
            });
            // runs.id 必须与下面 accept/drive 用的 operationId 完全一致：actions 表有
            // `runId TEXT NOT NULL REFERENCES runs(id)` 外键（store.ts:43）且
            // `PRAGMA foreign_keys=ON`（store.ts:26）真正生效——子运行里任何一次工具调用
            // 触发审批钩子，都会往 actions 表插一行 `runId=event.runId`（也就是这里传下去
            // 的 operationId）。如果不显式传 operationId，`lane.accept()` 会用
            // `session.idGenerator.next(...)` 自己生成一个跟 runs.id 无关的 id，插入
            // actions 表时会直接抛 FOREIGN KEY constraint failed（已实测确认）。
            await repo(Runs).insert({
              id: childRunId,
              workspaceId: toolContext.ctx.workspaceId,
              sessionId: childSessionId,
              status: "running",
              mode: "live",
              snapshot: "{}",
              inputTokens: 0,
              outputTokens: 0,
              turns: 0,
              toolCalls: 0,
              error: null,
              createdAt: now(),
              finishedAt: null,
            });
          });
        } catch (e) {
          harnessRuns.delete(childRunId);
          releaseChildSlot();
          throw e;
        }

        // 提到 try 外面，下面的 finally 才能关闭子运行建立的 MCP 连接。
        const childConnections: NonNullable<
          StudioToolContext["mcpConnections"]
        > = [];
        let unsubscribeChild: (() => void) | undefined;
        let unregisterChild: (() => void) | undefined;
        try {
          const childToolContext: StudioToolContext = {
            ctx: toolContext.ctx,
            agentId: target.id,
            runId: childRunId,
            sessionId: childSessionId,
            // 逐个 await，保持原先同步 map 的顺序（第一个失效的绑定先 404）
            skills: [] as Resource<SkillConfig>[],
            activated: new Map(),
            labels: new Map(),
            approvalPolicy: new Map(),
            idempotent: new Map(),
            depth: toolContext.depth + 1,
            chain: [...toolContext.chain, target.id],
            // 限制 B：这里曾写死 []，子 Agent 静默失去全部 MCP 工具。与顶层
            // driveStudioRun 一样取目标 Agent 自己绑定的 mcpIds。
            mcpServers: [] as Resource<McpConfig>[],
            mcpConnections: childConnections,
          };
          for (const sid of target.data.skillIds || [])
            childToolContext.skills.push(
              (await resource(toolContext.ctx, sid, "skill")) as Resource<SkillConfig>,
            );
          for (const mid of target.data.mcpIds || [])
            childToolContext.mcpServers.push(
              (await resource(toolContext.ctx, mid, "mcp")) as Resource<McpConfig>,
            );

          let finalStatus: string = "failed";
          let finalError = "";
          let childInputTokens = 0;
          let childOutputTokens = 0;
          let toolCallCount = 0;
          let output = "";
          try {
            // 必须在 try 里：compileAllTools 会建立 MCP 连接，中途抛出时已建立的
            // 连接要靠外层 finally 关闭（与 driveStudioRun 同一处坑）。
            const childTools = await compileAllTools(childToolContext);
            const harness = await createHarness(
              toolContext.ctx,
              target,
              childSessionId,
              childTools,
              // 子 Agent 自己编译出的工具各自登记了 approvalPolicy（load_skill/记忆
              // 工具/它自己的 call_agent 都不需要审批）；把这份判定传给子 harness 的
              // 审批钩子，否则子 Agent 调用这些工具会被当成"总是需要审批"，而子
              // 运行从未被任何 UI/HTTP 端点观测到，审批请求只会一直等到超时才被
              // 拒绝——见 harness.ts 对第五参的注释。
              (name) => toolNeedsApproval(childToolContext, name),
              // 第六参：这些工具的 execute() 全都靠第 4 参 toolContext 拿 ctx/
              // agentId/runId/chain/depth，不传这个就会实测炸成
              // `Cannot read properties of undefined (reading 'ctx')`——见 harness.ts
              // 对第六参的注释。
              childToolContext,
            );
            const lane = await harness.lane("main", context);
            // 限制 D：子运行自己的 call_agent 靠 toolContext.lane 把孙运行的用量
            // 记到这一层；不设的话孙运行的用量在这里就断了，下面 getStats 读到
            // 的子运行用量也就不含孙运行，顶层只看得到第一层。
            childToolContext.lane = lane;

            // 问题 1 修复（切换前最后一批修复）：与 server/studio/wiring.ts 的
            // driveStudioRun 同一处坑——AgentHarness.lane("main", ctx) 只在
            // lane 第一次建立时把当前 model/provider 写进持久化配置，之后每次
            // 调用只读旧配置，忽略这次 createHarness() 新传入的 model。这里的
            // 子会话（childSessionId）虽然每次 call_agent 调用都是全新
            // id("session")，天然不会撞上"同一个 lane 被跨运行复用"的可观察
            // 前置条件（详见任务报告"顾虑"一节），但仍按要求接上同一份防御代码：
            // 与目标子 Agent 当前配置比对，不一致就 setModel，保持这条路径与
            // driveStudioRun 行为一致、不因为"目前巧合不会触发"就留一个隐性的
            // 不对称实现。
            const wantModel = await resolveModelIdentity(toolContext.ctx, target);
            const laneInfo = await lane.inspectExecution(context);
            if (
              laneInfo.configuredModel.provider !== wantModel.provider ||
              laneInfo.configuredModel.modelId !== wantModel.modelId
            ) {
              await lane.setModel(wantModel, context);
            }

            // 切换前最后一批修复·第四轮·问题 2：把这个子运行的 lane 登记进
            // concurrency.ts 的级联表，并记录它的父运行 runId（toolContext.runId，
            // 即当前正在执行这次 call_agent 调用的那个运行——可能是顶层运行，也
            // 可能是更深一层委派链上的另一个子运行）。父运行终止（cancel/超时）
            // 时，wiring.ts/本文件会通过 abortRunCascade 顺着这条父子关系把这个
            // 子运行也连带中止，否则它会变成孤儿：requestAbort 只作用于它自己
            // 所属的 lane，父运行的中止完全不触达这里手写的这个独立 AgentLane；
            // 而这个子运行早已登记进 harnessRuns（并发计数表）参与 12 并发上限，
            // 释放动作在下面的 finally 里——只有 lane.drive() 落定后才会跑，父运行
            // 的中止不会让它落定，不连带中止就会导致并发槽位泄漏（见任务报告
            // "问题 2"）。与 harnessRunLanes（wiring.ts 私有，只登记顶层运行）不同，
            // 这里登记的是子运行，范围与用途都不同：不用于"能否单独 cancel/steer"
            // 的判定（那仍然不支持，是本次改动明确不覆盖的已知缺口），只用于级联
            // 中止。
            cascadeLanes.set(childRunId, lane);
            cascadeParent.set(childRunId, toolContext.runId);
            // 运行注册表：子运行也要让 before_payload / turn_end 守卫 / 审批钩子按
            // childRunId 反查到自己的 Agent 配置与 toolContext（server/studio/run-context.ts）。
            unregisterChild = registerRun({
              runId: childRunId,
              ctx: toolContext.ctx,
              agent: target,
              tc: childToolContext,
              lane,
              sessionId: childSessionId,
              parentRunId: toolContext.runId,
              turns: 0,
            });

            // 限制 C：子运行此前完全没人订阅事件——看不见它在做什么只是表象，
            // 更实际的后果是 tool_end 负责把 actions 行推进到终态，子运行里批准
            // 过的动作会永远停在 approved。必须在 cascadeParent 登记之后：转发
            // 目标要顺着它找到顶层运行。
            unsubscribeChild = await subscribeLaneEvents(
              lane,
              toolContext.ctx,
              childRunId,
              (name) => childToolContext.labels.get(name) ?? name,
              { runId: rootRunOf(childRunId), agentName: target.name },
            );
            emit(toolContext.ctx, toolContext.runId, "subagent_started", {
              agent: target.name,
              runId: childRunId,
            });

            // 子运行自己的 Context：带 childRunId（server/studio/run-context.ts），harness 的
            // toolContext / systemPrompt / 审批 / 生成参数钩子才会解析到子 Agent 的那份。
            // 直接沿用父运行的 context 会带着父 runId，子 lane 会"变成"父 Agent。
            const childContext = runContext(childRunId, context);
            const admission = await lane.accept(
              { kind: "prompt", operationId: childRunId, prompt: params.input },
              childContext,
            );
            if (!admission.ok) {
              finalError = `子 Agent 接受调用失败：${admission.error._tag}`;
            } else {
              const driven = await lane.drive(
                { operationId: childRunId, waitForRetry: true },
                childContext,
              );
              if (!driven.ok) {
                finalError = `子 Agent 驱动失败：${driven.error._tag}`;
              } else if (driven.value.kind !== "settled") {
                finalError =
                  "子 Agent 未能在同步等待窗口内完成（存在挂起的延迟操作）";
              } else {
                finalStatus = driven.value.outcome.status;
                finalError = driven.value.outcome.error?.message || "";
              }
            }

            // lane.findEntries(undefined, context) 默认按 "newestFirst" 排序（见
            // pi-agent-core dist/harness/runtime/lane.js 的 findEntries 实现：
            // `order: query.order ?? "newestFirst"`），所以第一条匹配到的
            // assistant 消息就是时间上最新的一条——不需要（也不能）先
            // reverse()，那样反而会找到最早的一条（比如带 tool_calls 但没有
            // 文本内容的那一轮），导致 output 恒为空字符串（已实测踩过这个坑）。
            const entries = await lane.findEntries(undefined, context);
            const lastAssistant = entries.find(
              (e) =>
                e.type === "message" &&
                (e as any).message?.role === "assistant",
            ) as { message: any } | undefined;
            output = lastAssistant ? messageText(lastAssistant.message) : "";
            toolCallCount = entries.filter(
              (e) =>
                e.type === "message" &&
                (e as any).message?.role === "toolResult",
            ).length;

            const childSession = await openSessionStore(
              toolContext.ctx,
              childSessionId,
            );
            const stats = await childSession.getStats(context);
            childInputTokens = stats.usage.input || 0;
            childOutputTokens = stats.usage.output || 0;

            // 子运行用量上卷，父运行才能报告真实总量。旧 runtime.ts 里这是三行
            // 闭包变量累加（inputTokens += / outputTokens += / toolCalls +=）；
            // Harness 下没有这样的闭包，父运行自己的 usage 由它自己的
            // AgentLane/Session 统计，唯一能把子运行的贡献并进父运行统计的入口是
            // `AgentLane.recordUsage()`——它会给父运行的会话写一条 adjustment
            // 用量行，`getStats().usage` 会把它加总进去（已用 dist 源码
            // in-memory-storage-state.js 的 addUsage 调用点核实）。
            // toolContext.lane 未提供时静默跳过——见 StudioToolContext.lane
            // 字段注释。
            if (toolContext.lane) {
              await toolContext.lane.recordUsage(
                {
                  input: childInputTokens,
                  output: childOutputTokens,
                  cacheRead: 0,
                  cacheWrite: 0,
                  totalTokens: childInputTokens + childOutputTokens,
                  cost: {
                    input: 0,
                    output: 0,
                    cacheRead: 0,
                    cacheWrite: 0,
                    total: 0,
                  },
                },
                { details: { subagent: target.name, runId: childRunId } },
                context,
              );
            }
          } catch (e) {
            // 切换前最后一批修复·第四轮·问题 2 补充：上面 lane.accept/
            // lane.drive/lane.findEntries/childSession.getStats/recordUsage
            // 全部把 context（call_agent 这次调用自身的 AgentContext，由框架从
            // 父运行的 drive.gate.signal 派生）原样透传下去——已用
            // @earendil-works/chord dist/context/index.js 的 awaitWithContext
            // 源码 + 实测确认：`AgentLane.drive()` 内部用
            // `awaitWithContext(claim.drive.completion, context)` 把子运行的
            // 真正落定 race 一个"这个 context 自己的 abortSignal 先触发"；父运行
            // 一旦被 requestAbort（cancel 或超时命中问题 2 的整体超时计时器），
            // 这条 context 的 abortSignal 几乎立刻变为 aborted，于是这里会在
            // 子运行的 lane.drive() 还没真正落定时就直接抛出
            // `AbortRequested: Abort requested`——不会走 driven.ok /
            // driven.value.outcome 的正常返回路径。
            //
            // 这是框架"祖先运行的取消经共享 context 自动传导到子运行"的内建
            // 机制，与上面 cascadeLanes 的显式 requestAbort 是两条独立生效、缺一
            // 不可的通路：这里这条走 context.abortSignal 的 race，只让*这次
            // call_agent 调用*提前放弃等待，不会让子运行底层的网络请求真的
            // 断开——子运行会在后台继续独立驱动，直到 cascadeLanes 那条直接对
            // 子 lane 调用 requestAbort 的通路（已用 safeFetch 层面的实测确认：
            // 请求真的被 AbortError 中断）真正掐断它。
            //
            // 如果这里不接住直接让异常穿透到下面的 UPDATE runs SET status=...，
            // 那一行就永远不会执行——子运行的 runs 行会永远停在 "running"，即使
            // harnessRuns/cascadeLanes 已经在 finally 里正确释放，也会留下一条
            // 永远查不到终态的孤儿运行记录（问题 2 的第二个观察现象）。
            finalStatus = "failed";
            finalError = e instanceof Error ? e.message : String(e);
          }

          // Task 17a（P1 修复）：与 wiring.ts driveStudioRun 同理，finalError 落库/
          // emit/fail() 之前统一脱敏一次——子运行这里比顶层运行多一条泄漏路径：
          // 下面 `fail(409, ...finalError...)` 会把未脱敏的错误文本喂回父 Agent 的
          // 工具结果，即模型自己也可能读到密钥；单点脱敏覆盖了这条路径连同落库/
          // emit 两处。
          finalError = redactSecrets(finalError);

          // 子运行排队中的事件（含 events.ts 排在同一链上的 actions 终态更新）先全部
          // 落库，再写子运行终态——与原先同步写入时"终态落库时一切已可见"一致。
          await eventsFlushed(childRunId);
          await repo(Runs).update(
            { id: childRunId },
            {
              status: finalStatus,
              inputTokens: childInputTokens,
              outputTokens: childOutputTokens,
              toolCalls: toolCallCount,
              error: finalError || null,
              finishedAt: now(),
            },
          );

          emit(toolContext.ctx, toolContext.runId, "subagent_finished", {
            agent: target.name,
            runId: childRunId,
            status: finalStatus,
          });

          if (finalStatus !== "completed")
            fail(
              409,
              `子 Agent「${target.name}」未能完成：${finalError || finalStatus}`,
            );

          return textResult({ agent: target.name, output });
        } finally {
          unsubscribeChild?.();
          // 子运行建立的 MCP 连接由这里关闭——AgentHarness 没有运行结束的生命周期
          // 钩子，见 driveStudioRun 的同一处注释。
          for (const conn of childConnections) {
            try {
              await conn.close();
            } catch (e) {
              console.warn(
                "[call_agent] 关闭子运行的 MCP 连接失败：" +
                  (e instanceof Error ? e.message : String(e)),
              );
            }
          }
          // 无论子运行成功、失败（fail() 抛出）还是中途异常，都要释放并发槽位——
          // 与顶层运行 driveStudioRun 的 finally 释放会话互斥锁同理，失败路径不
          // 释放会让并发计数只增不减，最终把整个工作空间的运行能力锁死。
          harnessRuns.delete(childRunId);
          releaseChildSlot();
          // 第四轮问题 2 支撑：同样无条件清理级联表登记，镜像上面两行——否则
          // cascadeLanes 会越攒越多（内存泄漏），且一个早已落定的 runId 若被
          // 后来另一次级联中止误查到，会对一个已经无效的 lane 调用
          // requestAbort（虽是无害的幂等调用，但仍是清理该做的事）。
          harnessCancelReasons.delete(childRunId);
          cascadeLanes.delete(childRunId);
          cascadeParent.delete(childRunId);
          unregisterChild?.();
        }
      },
    };
    tools.push(callAgent);
  }

  // Task 10：run_skill_script——业务逻辑照搬 runtime.ts:1019-1084，只是把 perform()
  // 的审批/幂等外壳换成了 before_tool 钩子（server/studio/approval.ts）：审批本身
  // 不再由这个工具处理，只需要（a）在 approvalPolicy 里把自己登记成「总是需要审批」
  // （旧架构 runtime.ts:1040 perform(...,approval=true,...)，四类调用点里唯二总是
  // 需要审批的两个之一，另一个是 MCP 工具，本任务不涉及），（b）算出与审批钩子
  // 完全一致的 executionId 传给隔离执行服务做幂等——旧架构里这个值就是 perform()
  // 传给 fn 的 aid（`perform` 内部的 `"act_" + sha(rid + name + stableStringify(args))
  // .slice(0,40)`）；新架构里同一个值由 approval.ts 的 computeActionId 在 before_tool
  // 钩子里算出（`rid` 换成 event.runId = drive.operationId）。已用 pi-agent-core dist
  // 源码核实：execute() 的第 5 参 invocation.operationId 与 before_tool 钩子的
  // event.runId 是同一个值（均等于 drive.operationId，见
  // dist/harness/runtime/drive/tools.js:48-49 与 :316——invocation 由
  // `{invocationId: call.resultEntryId, operationId: drive.operationId, ...}`
  // 构造，钩子的 event.runId 同样取自 `drive.operationId`），且 before_tool 放行时
  // 未改写 args（本文件的钩子只返回 undefined 或 {block}，从不返回 {args}），所以
  // execute() 收到的 params 与钩子算 actionId 时用的 args 是同一份数据，
  // `computeActionId(invocation.operationId, "run_skill_script", params)` 与钩子算
  // 出的 actionId 必然相等——已在 tests/studio-tools.test.ts 的真实 harness 驱动测试
  // 里，用「隔离执行服务收到的 executionId」与「actions 表里 run_skill_script 那行
  // 的 id」两者比对，端到端验证过这条断言，不是只在本文件内部自证。
  //
  // workspace 的 settings/secret 在 compileTools 被调用（即这次运行开始）时读取一次
  // 并闭包捕获，execute() 内部重新查一遍做漂移检测——与 runtime.ts:1019-1022
  // 在 executeRun() 顶层读一次 workspace、perform() 的 fn 内部重新查一遍完全对应
  // （旧架构里 executeRun() 每次运行只调用一次，效果上就是「运行开始时的快照」）。
  const workspaceRow = (await repo(Workspaces).findOne({
    where: { id: tc.ctx.workspaceId },
    select: { id: true, settings: true, secret: true },
  })) as { settings: string; secret: string | null };
  const sandboxSettings = JSON.parse(workspaceRow.settings) as {
    sandboxUrl?: string;
  };

  if (sandboxSettings.sandboxUrl && tc.skills.length) {
    tc.labels.set("run_skill_script", "执行技能脚本");
    tc.approvalPolicy.set("run_skill_script", () => true);
    markIdempotent(tc, "run_skill_script", staticToolIdempotency("run_skill_script")!);
    const runSkillScript: AgentHarnessTool<
      StudioToolContext,
      typeof runSkillScriptParams,
      Record<string, never>
    > = {
      name: "run_skill_script",
      label: "执行技能脚本",
      description: "将已加载技能的脚本交给配置的隔离执行服务，需要用户批准。",
      parameters: runSkillScriptParams,
      executionMode: "sequential",
      async execute(
        _toolCallId,
        params,
        _onUpdate,
        toolContext,
        invocation,
        context,
      ) {
        await check(toolContext, context);
        const s = toolContext.skills.find((x) => x.name === params.name);
        if (!s || !toolContext.activated.has(s.id)) fail(403, "请先加载此技能");
        if (!params.path.startsWith("scripts/"))
          fail(400, "只能执行 scripts/ 下的文件");
        await skillFile(toolContext.ctx, s.id, params.path);
        await checkSkill(toolContext, context, s.id);

        const currentWorkspace = (await repo(Workspaces).findOne({
          where: { id: toolContext.ctx.workspaceId },
          select: { id: true, settings: true, secret: true },
        })) as { settings: string; secret: string | null };
        if (
          currentWorkspace.settings !== workspaceRow.settings ||
          currentWorkspace.secret !== workspaceRow.secret
        )
          fail(403, "脚本执行服务配置已变更，请重新发起任务");

        const files: { path: string; base64: string }[] = [];
        for (const f of s.data.files)
          files.push({
            path: f.path,
            base64: (await skillFile(toolContext.ctx, s.id, f.path)).bytes.toString(
              "base64",
            ),
          });
        const key = decrypt(workspaceRow.secret);
        const executionId = computeActionId(
          invocation.operationId,
          "run_skill_script",
          params,
        );
        const result = await safeFetch(sandboxSettings.sandboxUrl!, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(key ? { Authorization: `Bearer ${key}` } : {}),
          },
          body: JSON.stringify({
            executionId,
            skill: s.name,
            path: params.path,
            args: params.arguments,
            files,
          }),
          signal: context.abortSignal,
        });
        if (!result.ok)
          throw new Error(`隔离执行服务返回 HTTP ${result.status}`);
        return textResult(await readLimited(result, 120000));
      },
    };
    tools.push(runSkillScript);
  }

  return tools;
}

/**
 * Task 11：在 compileTools(tc) 的同步骨架之上，并入 tc.mcpServers 里每个 MCP 资源
 * 动态发现的远端工具。之所以单独提供这个异步函数而不是把 compileTools 本身改成
 * 异步：内置工具的编译纯粹是构造对象、不需要任何 I/O，MCP 工具需要先真的连上远端
 * 拿一次工具列表（`connectMcp` 是异步的）——见本文件对 compileTools 的注释。
 *
 * 业务逻辑照搬 server/runtime.ts:794-850（executeRun 里 `for (const mid of
 * cfg.mcpIds)` 这一段），行为上唯一的调整是把原来"整段跑在一次 executeRun 里、
 * 任何一步失败都会让整次运行连同内置工具一起崩掉"的隐式耦合拆开，显式处理三种
 * "不应让整个编译失败"的情况（brief 明确要求，不留给实现者临场发挥）：
 *
 *   1. 单个 MCP 服务器连接失败（网络不通/鉴权失败/协议握手失败……）：记一条可见
 *      警告，跳过这个服务器，其它 MCP 服务器与全部内置工具不受影响。
 *   2. `enabledTools` 为空：跳过，连接都不建立——这是最常见的情况（MCP 资源刚创建
 *      还没勾选任何工具），不值得为它建立一次连接，与旧 runtime.ts 的
 *      `if (!r.data.enabledTools?.length) continue` 完全一致。
 *   3. 远端工具名与已产出的工具（内置工具，或更早处理的另一个 MCP 服务器）冲突：
 *      内置工具优先，远端同名工具被丢弃并记一条可见警告；不做自动改名——改名会让
 *      模型拿到一个与 MCP 服务器自己文档不一致的工具名，调用时更容易出错。
 *
 * 三层权限检查全部保留在下面每个工具各自的 execute() 里（对照 runtime.ts 三处）：
 *   - 注册时（本函数）：`enabledTools` 非空才建立连接、才产出工具。
 *   - 调用时（execute 开头）：重新读一次 mcp 资源 + agent 资源，
 *     `enabledTools.includes(mt.name) && agent.mcpIds.includes(mid)`，否则
 *     `fail(403, "MCP 工具权限已撤销")`。
 *   - 执行时（真正调用 connection.client.callTool 之前）：再查一次，且额外比对
 *     `latest.updatedAt !== r.updatedAt`（r 是本函数注册这个工具时的资源快照）——
 *     哪怕 enabledTools/mcpIds 都没变，只要这个 MCP 资源本身被编辑过（url、headers、
 *     transport……），也应该强制重新发起任务，而不是静默复用一个可能已经指向旧
 *     配置的连接对象。否则 fail(403, "MCP 权限或配置已变更，请重新发起任务")。
 *   （这两层在旧架构里分别对应 perform() 调用前的检查、和 perform() 的 fn 内部
 *   "latest" 检查；本架构里 execute() 只在 before_tool 审批钩子放行之后才会被调用，
 *   所以两层检查在单次 execute() 内部紧挨着执行、之间通常没有实际的时间流逝——但
 *   仍然分别保留，因为第二层多比对的 updatedAt 是相对"注册时刻"的漂移，覆盖的是
 *   "compileAllTools 编译出的工具列表被沿用了很久（同一个会话的后续多轮对话）、
 *   期间这个 MCP 资源被编辑过"这种场景，不是单次 execute() 内部的竞态。）
 *
 * MCP 连接的生命周期与清理：见 StudioToolContext.mcpConnections 字段注释——本函数
 * 只负责把连接建立起来、注册进 tc.mcpConnections，不负责关闭；关闭的责任在调用方
 * （真正驱动这次运行的代码）。
 */
export async function compileAllTools(
  tc: StudioToolContext,
): Promise<AgentHarnessTool<StudioToolContext>[]> {
  const tools = await compileTools(tc);
  const taken = new Set(tools.map((t) => t.name));

  for (const r of tc.mcpServers) {
    if (!r.data.enabledTools?.length) continue;

    let connection: Awaited<ReturnType<typeof connectMcp>>;
    try {
      connection = await connectMcp(tc.ctx, r.id);
    } catch (e) {
      // Task 17c：与 Task 17a 的 P1 修复同一类缺口在第二个出口（服务器日志）上的
      // 表现——MCP 资源配置了 bearer 密钥时，远端认证失败若在响应体/异常信息里
      // 回显收到的 Authorization 头（真实场景，已用能复现的 fixture 服务器验证：
      // @modelcontextprotocol/sdk 的 StreamableHTTPClientTransport 在没有
      // authProvider 的非 2xx 响应上，会把响应体原文拼进抛出的异常 message），
      // 未脱敏的原文会直接进 console.warn -> 服务器日志。落库/emit 前已经统一
      // 经过 redactSecrets（见上面 driveStudioRun/call_agent 两处），这里同一套
      // 脱敏也要盖住，日志不该出现明文密钥。
      console.warn(
        `[mcp] 连接 MCP 服务器「${r.name}」失败，本次运行跳过它的全部工具：` +
          redactSecrets(e instanceof Error ? e.message : String(e)),
      );
      continue;
    }
    (tc.mcpConnections ??= []).push(connection);

    const mid = r.id;
    for (const mt of connection.tools.filter((t: any) =>
      r.data.enabledTools.includes(t.name),
    )) {
      const name = "mcp_" + mid.slice(-8) + "_" + sha(mt.name).slice(0, 8);
      const label = `${r.name} / ${mt.name}`;
      if (taken.has(name)) {
        console.warn(
          `[mcp] MCP 工具「${label}」的工具名 ${name} 与已编译的工具冲突，` +
            "已丢弃这个远端工具，保留原有工具（内置工具优先，本任务不做自动改名）。",
        );
        continue;
      }
      taken.add(name);
      tc.labels.set(name, label);
      // approval 按这个 MCP 资源自己的字段实时判定，不在编译期固化成快照——见
      // approvalPolicy 字段注释；与自定义工具 tool_* 用同一个模式，运行时改了这个
      // MCP 资源的 approval，下一次调用就该立即生效。
      tc.approvalPolicy.set(
        name,
        async () => (await resource(tc.ctx, mid, "mcp")).data.approval,
      );
      // MCP 工具的幂等性只能信远端自己的声明（tools/list 的 annotations）；
      // 两个提示都没有就按非幂等处理。
      markIdempotent(
        tc,
        name,
        !!(mt.annotations?.readOnlyHint || mt.annotations?.idempotentHint),
      );

      tools.push({
        name,
        label,
        description: `${mt.description || mt.name} [MCP: ${r.name}]`,
        parameters: Type.Unsafe(mt.inputSchema),
        executionMode: "sequential",
        async execute(
          _toolCallId,
          params,
          _onUpdate,
          toolContext: StudioToolContext,
          _invocation,
          context,
        ) {
          await check(toolContext, context);

          // 第二层：调用时权限复核（不比对注册时快照，只看"现在"）。
          const current = await resource(toolContext.ctx, mid, "mcp");
          const agentCfg = (await resource(
            toolContext.ctx,
            toolContext.agentId,
            "agent",
          )).data as AgentConfig;
          if (
            !current.data.enabledTools.includes(mt.name) ||
            !agentCfg.mcpIds.includes(mid)
          )
            fail(403, "MCP 工具权限已撤销");

          // 第三层：执行前再查一次，且额外比对 updatedAt 相对注册时刻（r）的漂移。
          const latest = await resource(toolContext.ctx, mid, "mcp");
          const latestAgentCfg = (await resource(
            toolContext.ctx,
            toolContext.agentId,
            "agent",
          )).data as AgentConfig;
          if (
            !latest.data.enabledTools.includes(mt.name) ||
            !latestAgentCfg.mcpIds.includes(mid) ||
            latest.updatedAt !== r.updatedAt
          )
            fail(403, "MCP 权限或配置已变更，请重新发起任务");

          const result: any = await connection.client.callTool(
            { name: mt.name, arguments: params as Record<string, unknown> },
            undefined,
            { signal: context.abortSignal, timeout: 45000 },
          );
          if (result.isError)
            throw new Error(JSON.stringify(result.content).slice(0, 2000));
          const text = JSON.stringify(result);
          if (text.length > 120000)
            return textResult({
              truncated: true,
              content: text.slice(0, 120000),
            });
          return textResult(result);
        },
      });
    }
  }
  return tools;
}
