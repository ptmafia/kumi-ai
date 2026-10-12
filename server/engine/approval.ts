// 人在回路审批：把 server/runtime.ts 里内联在工具执行路径中的做法（`perform` 函数，
// 见 runtime.ts:611-694）改造为挂在 AgentHarness 的 before_tool 钩子上。业务逻辑
// "照搬"，只改外壳——三处语义变化见下方函数内注释，逐行对照见
// .superpowers/sdd/2026-09-22-harness-migration-phase2/task-6-brief.md。
//
// 已确认的接口事实（来自 pi-agent-core dist 里的真实类型/实现，不是待验证的假设）：
//
//   1. before_tool 钩子的 event 是
//      `HookMap["before_tool"]["event"] & {lane: string; runId: string}`
//      （agent-harness.d.ts:605-609），运行时真实传入的字段见
//      harness/runtime/drive/tools.js:314-320：
//      `{lane, runId: drive.operationId, toolCallId, toolName, args}`。
//      `runId`/`toolName`/`args` 三项齐全，足够重算现有的内容寻址 actionId
//      （公式与 runtime.ts:621 完全相同，只是 rid 换成 event.runId）。
//
//   2. before_tool 的返回值形状是
//      `{args?: Record<string, JsonValue>; block?: {reason: string; terminate?: boolean}} | undefined`
//      （agent-harness.d.ts:550-563）。拒绝用 `return {block:{reason}}`，不 throw——
//      spec 早期版本写的"抛出带理由的错误"是 execute() 方案下的写法，这里不适用。
//
//   3. 钩子不是通过 `AgentHarnessOptions.hooks` 注册的——AgentHarnessOptions 这个
//      接口（agent-harness.d.ts 里 `interface AgentHarnessOptions`）根本没有 hooks
//      字段。真实注册方式是构造完 harness 之后调用
//      `harness.hooks.on("before_tool", handler)`（Hooks 接口见
//      agent-harness.d.ts:611-614）。本文件因此把"产出"定义成一个可以直接传给
//      `harness.hooks.on(...)` 的 handler，用 HookRegistration 包一层，方便
//      harness.ts 取用，也方便测试直接调 `.handler(event, context)`。
//      （brief 里"注册进 AgentHarnessOptions.hooks"的表述以此为准做了修正，见
//      task-6-report.md。）
//
//   4. 崩溃语义：before_tool 钩子在 `publishToolIntent()` 把这次调用持久化为
//      effect_pending **之前**跑（tools.js 305-338 行）。进程崩溃重启后，只要这次
//      工具调用还没跑完，`startToolInvocation` 就会从头重跑，钩子也就跟着从头重跑
//      一遍——这正是"崩溃后不重复问人"的机制来源：钩子重跑时先查 actions 表，
//      已有 approved/rejected 决策直接采用，不必再等一次人类。
//
// 语义变化（相对 runtime.ts 的 perform，不是机械照抄）：
//   - 删除了"查到 old.status==='completed' 就返回缓存结果"的分支：幂等由 Harness
//     自己的操作模型承担，`actions` 表不再兼任幂等账本（这正是 spec §3.2 要解决的
//     "actions 表身兼二职"问题）。
//   - "查到 old 为其它状态就抛错"改成了崩溃去重：old.status==='approved' 直接放行，
//     'rejected' 直接 block；其余状态（例如崩溃发生在真正等待人类决策的当口，决策
//     从未落地）视同"还没问过"，往下走同一条"向人发起审批"的路径，但不重新
//     INSERT（id 是主键，重复 INSERT 会冲突）。
//   - 拒绝从 `throw new Error(...)` 改成 `return {block:{reason}}`。
//
// Task 8b 补的一处架构级缺口：createApprovalHook 最初把"是否需要审批"焊死成
// "所有工具都需要，只有 autoApprove 能跳过"，这跟 runtime.ts 的 perform() 不等价——
// 后者的 approval 是调用方按工具类别传入的布尔参数，load_skill/read_skill_file/
// 四个记忆工具/call_agent 根本不调 perform，天然不需要审批。接入 compileTools 编译
// 出的真实工具后，若照旧对每次调用都走审批，会是每次 search_memory 都要人工点确认
// 的严重体验倒退。修法：createApprovalHook 新增第三个可选参数 needsApproval
// (toolName) => boolean，返回 false 时钩子在最前面直接 `return undefined`——不做权限
// 复核、不查/写 actions 表、不发 approval_required、不进入等待，是"这类工具压根不
// 经过审批流程"，不是"自动批准"（自动批准专指 autoApprove 命中，仍会落一条
// decidedBy='auto' 的记录）。省略第三参时默认 `() => true`，所以 harness.ts 现有的
// `createApprovalHook(ctx, agent)` 调用点不用跟着改，行为保持原样。
//
// 必须原样保留的四项人在回路能力（B 端合规要求）：拒绝理由、autoApprove 白名单、
// 单动作审批超时（approvalTimeoutSeconds，默认 1800s）、决策落库（actions 表的
// decidedBy / reason 两列）。
//
// 历史坑：INSERT INTO actions(...) 必须写显式列名（曾经用 VALUES(?,?,...) 省略列
// 名，给表加列后导致全部工具执行中断）。

import { In, IsNull } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Actions, InterruptedEffects, Runs } from "../db/entities.ts";
import {
  resource,
  sha,
  now,
  fail,
  requireEdit,
  requireRun,
  authorize,
  type Context,
} from "../store";
import { emit } from "../runtime";
import { rootRunOf } from "./run-tree";
import { runApprovalMode, runIsAutomation } from "./approval-mode";
import { runOf } from "./run-context";
import { liveRedactor } from "../redact.ts";
import { msg } from "../../shared/i18n/index.ts";
import type { AgentConfig, Resource as ResourceRecord } from "../../shared/types";
import type { HookHandler, Context as ChordContext } from "@earendil-works/pi-agent-core";
import type { PreviewView } from "../../shared/cards/types.ts";
import { changedPaths } from "../../shared/cards/preview.ts";
import { getPointer, setPointer as setPointerValue } from "../../shared/cards/values.ts";
import { validateToolArguments } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { recordEditNote } from "./tool-hooks";
import { openWait, takeWaiter, waitForHuman, type WaitHandle } from "./human-wait";
import { noteHumanDecision } from "./loop-guard";

/** human：这个决定来自人（decideApproval），而不是超时或运行终止时的强制拒绝。
 * 只有人的决定才算"确认过"一条中断记录（限制 A 的 A-2）。 */
export type ApprovalVerdict = { approved: boolean; reason: string; human?: boolean; editedArgs?: Record<string, unknown> };

/** 可以直接传给 `harness.hooks.on("before_tool", registration.handler)` 的注册体。 */
export type HookRegistration = {
  handler: HookHandler<"before_tool">;
};

export function stableStringify(x: unknown): string {
  return JSON.stringify(x, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>).sort(([a], [b]) =>
            a.localeCompare(b),
          ),
        )
      : v,
  );
}

/** 与 runtime.ts:621 完全相同的内容寻址公式，rid 改用 event.runId。导出供测试
 * 独立核对，不重复实现一份哈希逻辑。*/
/**
 * 一次工具调用的动作 id（审批记录的主键、HTTP 工具的 X-Idempotency-Key、执行服务的 executionId）。
 * 带上 toolCallId：同一运行里模型先后两次发出参数完全相同的调用是两个独立的动作，各自审批、各自执行；
 * 同一个调用在崩溃后重放时 toolCallId 不变，id 也不变，已有决策照常复用、远端照常去重。
 */
export function computeActionId(
  runId: string,
  toolCallId: string,
  toolName: string,
  args: unknown,
): string {
  return "act_" + sha(runId + "\0" + toolCallId + "\0" + toolName + "\0" + stableStringify(args)).slice(0, 40);
}

/** 工具参数的稳定哈希：收尾时记下的中断调用与之后的重调按它比对（限制 A 的 A-2）。
 * 键顺序不同的同一组参数得到同一个哈希。 */
export function argsHashOf(args: unknown): string {
  return sha(stableStringify(args ?? {}));
}

/**
 * 中断重试守卫的配置（限制 A 的 A-2）。createHarness 总是传；直接构造钩子的旧调用
 * 点不传，行为与守卫加入前完全一致。
 *   - sessionId：这次运行所在会话，中断记录按会话匹配。
 *   - isIdempotent：工具是否幂等（server/engine/tools.ts 的 toolIsIdempotent），
 *     幂等工具重调无害，不经守卫。
 */
export type RetryGuard = {
  sessionId: string;
  isIdempotent: (toolName: string) => boolean;
};

/** 同一会话里、同一工具、同样参数、还没被人确认过的中断记录（最新的在前）。 */
async function unacknowledgedInterruptions(
  ctx: Context,
  sessionId: string,
  toolName: string,
  args: unknown,
) {
  return repo(InterruptedEffects).find({
    where: {
      workspaceId: ctx.workspaceId,
      sessionId,
      tool: toolName,
      argsHash: argsHashOf(args),
      acknowledgedAt: IsNull(),
    },
    select: { id: true, createdAt: true, staleRunId: true },
    order: { createdAt: "DESC" },
  });
}

// 等人处理的机制（进程内 resolver、跨实例轮询、超时、提醒、等待时间不算进运行时限）在 server/engine/human-wait.ts，
// 提问（ask_user）与这里共用。这几个名字从这里转出，原来的调用方不用改。
export { approvalWaitMs, clearApprovalWait, runTimeLeftMs, _setApprovalPollMsForTests, _setApprovalRemindMsForTests, releasePendingWaits } from "./human-wait";

/** 正在被 decideApproval 处理的 actionId。decideApproval 异步化后，读行、取
 * resolver、落库之间有调度点：同一审批的两次并发决策必须只让一次生效（原先同步
 * 执行天然互斥），另一次按"已经处理"返回 409。 */
const deciding = new Set<string>();

/** 仅供测试观察："这一次是否真的向人发起了一轮新的审批请求"（跳过了 auto-approve
 * 与崩溃去重复用旧决策的路径）。生产代码不应订阅这个——SSE 的 approval_required
 * 事件才是真正的通知通道，这里只是给 before_tool 钩子补一个可观察点，方便验证
 * "崩溃重启后不重复询问"这条断言。*/
const listeners = new Set<() => void>();
export function onApprovalRequired(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/**
 * 判定某次工具调用是否需要走人工审批。默认（不传，或省略第三参）恒为 true——即
 * "所有工具都需要审批，只有 autoApprove 白名单能跳过"，这是迁移前 runtime.ts 的
 * perform() 从未被跳过时的行为，也是本文件在 Task 8b 之前唯一支持的行为。
 *
 * 旧架构里 approval 是 perform() 的一个布尔参数，四类调用点各自不同（不是一个统一
 * 常量）：
 *   - load_skill / read_skill_file / 四个记忆工具 / call_agent：根本不调 perform，
 *     天然不需要审批。
 *   - 自定义工具 tool_*：按每个工具资源自己的 r.data.approval 字段，且这个字段运行
 *     时可被编辑——调用方（未来的 harness.ts）如果要覆盖这一类工具，判定函数内部
 *     应当每次调用都重新 `resource(ctx, tid, "tool")` 读最新值，不能在构造判定函数
 *     时就把结果固化成快照（server/engine/tools.ts 的 toolNeedsApproval 就是照这个
 *     约束设计的：它接受的是一个可能会变的 tc.approvalPolicy，而不是一份编译期定死
 *     的布尔表）。
 *   - MCP 工具 / run_skill_script：总是需要审批。
 * 这四类里，第一类已经由 server/engine/tools.ts 的 compileTools 产出（Task 8b），
 * 其余三类要等各自的编译任务落地后才会有真实的工具名可判定；在那之前，任何未登记
 * 的工具名都必须落到"需要审批"这个安全默认值上，本函数的默认参数 `() => true`
 * 正是这个安全默认值。
 */
/** args：这次调用的参数——同一个工具按参数决定要不要确认时用（例如 test_integration 按要试的动作）；多数工具不看它 */
export type ApprovalPolicy = (toolName: string, args?: unknown) => boolean | Promise<boolean>;

/**
 * 构造一份挂到某个 agent 执行上的 before_tool 审批钩子。
 *
 * ctx 是这次工具调用所在运行的上下文（workspaceId 等），agent 提供 autoApprove 白
 * 名单与 approvalTimeoutSeconds；钩子内部的判定与落库一律读 event.runId。
 *
 * needsApproval（第三参，可选）：对 event.toolName 判一次"这次调用是否需要走审批
 * 流程"。返回 false 时钩子完全放行——不查/写 actions 表、不发 approval_required、
 * 不进入等待，这是"这类工具压根不经过审批流程"，不是"自动批准"（自动批准专指
 * autoApprove 白名单命中，会落一条 decidedBy='auto' 的 actions 记录；完全放行不落
 * 任何记录，因为旧架构里这类工具根本不调 perform()，没有"记一笔"这个动作）。省略
 * 时默认为 `() => true`，与 Task 8b 之前的行为完全一致，harness.ts 现有的调用点
 * `createApprovalHook(ctx, agent)` 不需要跟着改就仍是原来的行为。
 *
 * （历史记录：这个函数曾经接受第三个 `runId` 参数，只被塞进 HookRegistration 记账，
 * handler 内部从不读它——判定用的 aid 始终由 event.runId 算出。这个死参数已经造成
 * 过实际的误导（让人误以为"构造参数与真实 operationId 需要对齐"是一个待解决的问
 * 题），所以直接删掉了，而不是留着加注释。）
 */
/**
 * 工具名 -> 人类可读标签的查询函数（Task 15b 修复 P1-1）。省略时默认恒等函数
 * （原样返回工具名），保持这个参数加入前的行为不变——`actions.name` 与
 * `approval_required` 事件的 `name` 字段会退回内部原始工具名。
 *
 * 旧运行时（server/runtime.ts 的 perform()）把 label（人类可读标签，如
 * "<mcp 资源名> / <远程工具名>"）写进 actions.name 列与 approval_required 事件的
 * name 字段，`tool` 字段才是原始工具名（两者从不相同）。Harness 下这两处此前都
 * 直接用了 event.toolName（原始工具名）：`ToolContext.labels`（Task 8b 起
 * 就已经边编译边 populate）从未被这里读过。用户在审批弹窗里看到的因此是
 * "mcp_74ca3248_519bd67e" 这样的哈希，而不是"Ptengine / 查询指标"——直接可见的
 * 体验退化，对比测试（tests/runtime-parity.test.ts）已实测确认。
 */
export type ToolLabelFor = (toolName: string) => string;

/** 一次运行在审批钩子里需要的全部上下文。由 resolver 按 event.runId 提供——
 * harness 现在按会话缓存、被多次运行与多条 lane 复用，钩子只注册一次，不能再闭包
 * 捕获某一次运行的 ctx/agent（第一部分计划 Task 4）。 */
export type ApprovalRunInfo = {
  ctx: Context;
  agent: ResourceRecord<AgentConfig>;
  needsApproval: ApprovalPolicy;
  labelFor: ToolLabelFor;
  retryGuard?: RetryGuard;
  /** 写操作的预览（交互卡片 §3.7.2）：插入确认记录前生成，存进 actions.preview、随 approval_required 发 */
  previewFor?: (toolName: string, args: unknown, context?: ChordContext) => Promise<PreviewView | undefined>;
  /**
   * 这次调用必须由人确认（本体动作的 approval.when）：返回说明时 Solo 与 autoApprove 免确认名单都不放行，
   * 说明写进确认卡（approval_required.forced）。返回 null = 照常。
   */
  forcedFor?: (toolName: string, args: unknown) => Promise<string | null>;
};
/**
 * 预览函数（ToolContext.previews）抛出它表示「这次调用不能执行」：审批钩子不发确认卡、不等人，
 * 直接以这个说明拦下调用（模型看到的就是它）。执行时工具自己仍要再查一次（预览与执行之间情况可能变了）。
 */
export class CallRefused extends Error {}

export type ApprovalInfoResolver = (
  runId: string,
) => ApprovalRunInfo | undefined | Promise<ApprovalRunInfo | undefined>;

/**
 * Solo 模式是否生效：本 Agent 开着，或者这条委派链的顶层运行的 Agent 开着（子 Agent 继承——否则子运行会卡在
 * 一个没人处理的审批上）。每次都重读顶层 Agent 的最新配置：运行中关掉 Solo，下一次工具调用就恢复确认。
 */
async function soloModeFor(ctx: Context, cfg: AgentConfig, runId: string): Promise<boolean> {
  // 会话设置了确认方式（输入框底栏「确认方式」）就以它为准，整条委派链一致；没设置才看 Agent 的 Solo 开关
  const mode = await runApprovalMode(ctx.workspaceId, runId);
  if (mode) return mode === "solo";
  if (cfg.soloMode === true) return true;
  const root = rootRunOf(runId);
  if (root === runId) return false;
  const rootAgentId = runOf(root)?.agent.id;
  if (!rootAgentId) return false;
  try {
    return ((await resource(ctx, rootAgentId, "agent")).data as AgentConfig).soloMode === true;
  } catch {
    return false;
  }
}

export function createApprovalHook(resolve: ApprovalInfoResolver): HookRegistration {
  const handler: HookHandler<"before_tool"> = async (event, context) => {
    const info = await resolve(event.runId);
    // 解析不到就拒绝，不能放行：放行等于"没有运行上下文的工具调用不需要审批"，
    // 这是安全默认值的反面。
    if (!info)
      return { block: { reason: "运行上下文缺失，工具调用已拒绝（runId=" + event.runId + "）" } };
    const { ctx, agent, needsApproval, labelFor, retryGuard } = info;
    const name = event.toolName;
    // 限制 A 的 A-2：中断重试守卫排在"完全放行"之前。上一次运行执行这个非幂等
    // 工具时服务中断、结果未知，模型现在用同样的参数再调一次——不管这个工具本来
    // 要不要审批、在不在 autoApprove 白名单里，都先问人。新运行的 runId 不同，
    // 幂等键（computeActionId、X-Idempotency-Key、executionId）也就不同，远端去不
    // 了重，这里是唯一能拦住的地方。
    const retryOf =
      retryGuard && !retryGuard.isIdempotent(name)
        ? await unacknowledgedInterruptions(ctx, retryGuard.sessionId, name, event.args)
        : [];
    const isRetry = retryOf.length > 0;
    // 完全放行分支必须排在权限复核之前：这类工具（目前是
    // load_skill/read_skill_file/四个记忆工具）在旧架构里根本不经过 perform()，
    // 它们自己的 execute() 里有独立的权限检查（server/engine/tools.ts 的 check()
    // 及其变体），这里不重复做一次，也不产生任何 actions/事件副作用。
    if (!isRetry && !(await needsApproval(name, event.args))) return undefined;

    // 与 server/engine/tools.ts 的 check() 用同一个模式（也与 server/api.ts:126-128
    // 的 SSE 长连接循环一致）：API Key 上下文没有 memberships 行，访问权在 key 解析
    // 时已经裁定过；cookie 会话上下文必须重新查一遍 memberships 表——审批是比工具
    // 执行更敏感的路径，运行期间被撤权必须能被这里感知到，不能只信任闭包捕获的
    // ctx.role 快照。
    if (ctx.apiKeyId) requireRun(ctx);
    else requireRun(await authorize(ctx.userId, ctx.workspaceId));

    const rid = event.runId;
    const args = event.args;
    // 每次都重新读 agent 资源的最新配置（而不是闭包捕获的 agent.data），与
    // runtime.ts 里 perform 内部 `resource(ctx, definition.id, "agent").data` 的
    // 做法一致：autoApprove 白名单可能在运行期间被编辑过。
    const cfg = (await resource(ctx, agent.id, "agent")).data as AgentConfig;
    // durable 轨道（恢复批 V2）：动作号由 kumi-approval 扩展用 api.memo 定下（首个写入者生效），重启后重跑钩子拿到的是同一个；
    // 等待随钩子的中止信号结束（Harness 关闭 / 进程退出时不落「拒绝」，重开后钩子重跑、接着等同一张审批卡）
    const durable = event as { actionId?: string; abortSignal?: AbortSignal };
    const aid = durable.actionId ?? computeActionId(rid, event.toolCallId, name, args);
    // 自动规则建的会话（本体 P1 N6）：确认方式固定「始终询问」——Solo、免确认名单都不放行，这类运行永远不会自己写平台
    const strict = await runIsAutomation(ctx.workspaceId, rid);
    const solo = !strict && (await soloModeFor(ctx, cfg, rid));

    // ★ resolver 必须在 actions 行以 awaiting_approval 可见**之前**登记（Ruling P /
    // N3，Task 9 / Ruling AA Minor 4 再前移）。原先整段同步执行，INSERT 与
    // pending.set 之间没有调度点；异步化后哪怕只排在 `await insert` 之后，决策也
    // 可能在钩子从 await 继续之前就查到这一行、落进 decideApproval 的 `!resolve`
    // 分支被改成 expired。所以先构造 Promise 与 settle、登记进 pending，再 INSERT；
    // INSERT 失败则撤销登记。行还不可见时 decideApproval 只会 404，不会误取 resolver。
    //
    // settle 是唯一的落定入口：计时器、releasePendingWaits（server/engine/human-wait.ts）、
    // decideApproval 都经它 resolve，重复调用无害。计时器只在 resolver 仍登记在
    // pending 里时才生效——decideApproval 取走 resolver（正在落库决策）期间计时器
    // 到点不抢跑，决策方保证之后一定会调用 settle。
    const windowMs = (cfg.approvalTimeoutSeconds || 1800) * 1000;
    let preview: PreviewView | undefined;
    const previewText = () => (preview ? JSON.stringify(liveRedactor(ctx.workspaceId)(preview)) : null);
    let wait: WaitHandle<ApprovalVerdict> | undefined;
    const register = () => {
      wait = openWait<ApprovalVerdict>({ actionId: aid, runId: rid, onRelease: (reason) => ({ approved: false, reason }) });
    };
    const settled = () => !!wait?.settled;

    /** 修改后执行：登记给 after_tool 的说明，把改后的参数交回 harness（applyBeforeToolDecision 会再校验一次） */
    const runEdited = (edited: Record<string, unknown>) => {
      recordEditNote(rid, event.toolCallId, editChanges(args, edited, liveRedactor(ctx.workspaceId)));
      return { args: edited as Record<string, any> };
    };
    const old = await repo(Actions).findOneBy({ id: aid });
    if (old) {
      // 崩溃重放：已批准且改过参数的，必须用改后的参数执行（返回 undefined 会退回原参数）
      if (old.status === "approved") return old.editedArgs ? runEdited(JSON.parse(old.editedArgs)) : undefined;
      if (old.status === "rejected")
        return {
          block: { reason: old.reason || "用户拒绝了本次工具调用" },
        };
      // 已经开始执行过（运行中 / 完成 / 失败 / 中断）：没有可等的决策，挂起等人只会让运行卡死、
      // 用户点批准也只会得到「已经处理或已过期」。直接拦下并告诉模型，不重复执行。
      if (["running", "completed", "failed", "interrupted"].includes(old.status))
        return {
          block: { reason: "这次调用已经执行过，不会重复执行。需要再执行一次的话，请重新发起这个调用。" },
        };
      // 其它状态（崩溃发生在真正等人类决策的当口，决策从未落地）：不能重新
      // INSERT（id 是主键），落到下面统一的"向人发起审批"分支继续等待。行早已
      // 可见，登记与上面的 findOneBy 之间没有 await。
      register();
    } else {
      // 写操作的预览：Solo、免确认名单命中时同样生成并存档（审计能看到当时「发出去的样子」），只是不等人。
      // 生成失败（定义读不到、lookup 全挂）不阻塞确认。
      try {
        preview = (await info.previewFor?.(name, args, context)) ?? undefined;
      } catch (e) {
        // 预览时就确定这次调用不能执行（例如 publish_app 的地址标识被别人的应用占用）：不发确认卡，直接拦下并把原因告诉模型
        if (e instanceof CallRefused) return { block: { reason: e.message } };
        console.warn("[approval] 预览生成失败：" + (e instanceof Error ? e.message : String(e)));
      }
      // 中断重试不走白名单：白名单表达的是"这个工具平时不用问"，不是"结果未知时
      // 再执行一遍也不用问"。
      // 强制确认（本体动作的 approval.when 为真）：Solo、免确认名单都不放行
      let forced: string | null = null;
      try {
        forced = (await info.forcedFor?.(name, args)) ?? null;
      } catch {
        forced = null;
      }
      const autoApproved = !isRetry && !forced && !strict && (solo || (cfg.autoApprove || []).includes(name));
      // Solo 下没人能回答"结果未知要不要再执行一次"：直接拒绝并告诉模型原因，不挂起、不重复执行
      if (solo && isRetry) {
        const reason = "Solo 模式：上次执行这个调用时服务中断、外部结果未知，为避免重复执行已自动拒绝。请先用只读方式核实结果，或换一种做法。";
        await repo(Actions).insert({
          id: aid,
          workspaceId: ctx.workspaceId,
          runId: rid,
          toolCallId: event.toolCallId,
          name: labelFor(name),
          args: JSON.stringify(args),
          status: "rejected",
          result: null,
          kind: "approval",
          preview: previewText(),
          decidedBy: "solo",
          reason,
          createdAt: now(),
          updatedAt: now(),
        });
        return { block: { reason } };
      }
      if (!autoApproved) register();
      try {
        await repo(Actions).insert({
          id: aid,
          workspaceId: ctx.workspaceId,
          runId: rid,
          toolCallId: event.toolCallId,
          name: labelFor(name),
          args: JSON.stringify(args),
          status: autoApproved ? "approved" : "awaiting_approval",
          result: null,
          kind: "approval",
          preview: previewText(),
          createdAt: now(),
          updatedAt: now(),
        });
      } catch (e) {
        wait?.unregister();
        throw e;
      }
      if (autoApproved) {
        await repo(Actions).update(
          { id: aid },
          { status: "approved", decidedBy: solo ? "solo" : "auto", updatedAt: now() },
        );
        return undefined;
      }
    }

    // 决策已经在 INSERT 之后、这里之前落定（只有机器客户端能这么快）：
    // approval_decided 已经入队，再发 approval_required 会排在它后面，前端会留下
    // 一张点了只能 409 的过期卡片，所以不再发起通知。
    if (!settled()) {
      for (const cb of listeners) cb();
      // 限制 C：前端只订阅顶层运行的事件流。call_agent 子运行里的审批只发在子
      // runId 上的话，没人看得见、也就没人能批，只能干等到超时被拒——所以同时
      // 发到顶层运行。决策接口按 actionId 定位，不关心事件挂在哪个 runId 上。
      //
      // emit 排在 UPDATE runs 的 await 之前：emit 按 runId 串行入队，这样
      // approval_required 一定排在同一运行后续的 approval_decided 之前，哪怕决策
      // 在 UPDATE runs 落库期间就已经到达。
      const required = {
        actionId: aid,
        name: labelFor(name),
        tool: name,
        agentId: agent.id,
        // 限制 F：审批卡片上的参数只做展示，脱敏；actions.args 列保留原文（重试守卫
        // 按原参数比对，GET /runs/:id 读出时再脱敏）。缓存已由本运行的
        // subscribeLaneEvents 预热，这里用同步版，不在"settled 检查 → emit"之间插 await。
        args: liveRedactor(ctx.workspaceId)(args),
        // 写操作的预览（已脱敏）：确认卡在参数表上方渲染「发出去的样子」；重放时用存档的那份
        ...(preview ? { preview: liveRedactor(ctx.workspaceId)(preview) } : old?.preview ? { preview: JSON.parse(old.preview) } : {}),
        // 前端据此在审批卡片上写明"上次执行结果未知"。
        ...(isRetry
          ? {
              reason: "retry_after_interrupt",
              interruptedAt: retryOf[0].createdAt,
              staleRunId: retryOf[0].staleRunId,
            }
          : {}),
      };
      emit(ctx, rid, "approval_required", required);
      const root = rootRunOf(rid);
      // 转发到顶层时标签加子 Agent 名前缀，与 events.ts 转发工具事件的口径一致——
      // 否则审批卡片看不出是哪个子 Agent 要执行这个工具。
      if (root !== rid)
        emit(ctx, root, "approval_required", {
          ...required,
          name: `${agent.name} · ${required.name}`,
        });
    }

    // K-31：一段时间还没人处理，进发起人的通知中心（点开回到会话）；处理了就不发
    const remind = async (stillWaiting: () => boolean) => {
      const run = await repo(Runs).findOne({ where: { id: rootRunOf(rid) }, select: { id: true, sessionId: true } });
      if (!run || !stillWaiting()) return;
      const { notify } = await import("../assets/notifications");
      if (!stillWaiting()) return;
      await notify({ workspaceId: ctx.workspaceId, userId: ctx.userId, actorId: "", kind: "approval_pending", assetId: run.sessionId, data: { name: labelFor(name), tool: name, assetKind: "conversation", ref: aid } });
    };
    // 跨实例落定：另一实例写库后本进程没人唤醒，轮询自己的 actions 行兜住（本进程 decideApproval 先改行再唤醒，
    // 轮询可能先一步看到 approved——settle 幂等，无害）
    const verdict: ApprovalVerdict = await waitForHuman<ApprovalVerdict>(wait!, {
      runId: rid,
      ...(durable.abortSignal ? { signal: durable.abortSignal } : {}),
      timeoutMs: windowMs,
      onTimeout: () => ({ approved: false, reason: "审批超时未处理" }),
      remind,
      poll: async () => {
        const row = await repo(Actions).findOneBy({ id: aid });
        if (row?.status === "approved")
          return { approved: true, reason: row.reason || "", human: row.decidedBy !== "auto", ...(row.editedArgs ? { editedArgs: JSON.parse(row.editedArgs) } : {}) };
        if (row?.status === "rejected") return { approved: false, reason: row.reason || "用户拒绝了本次工具调用", human: true };
        return undefined;
      },
    });

    // 等确认的提醒处理过了（确认、拒绝、超时、运行终止）：标已读（走查 11 G7）
    // 结果写进提醒（走查 12 G7）：铃铛里改成「已同意 / 已拒绝 / 已过期」
    const noticeOutcome = verdict.approved ? "approved" : verdict.human ? "rejected" : verdict.reason === "审批超时未处理" ? "expired" : "cancelled";
    await import("../assets/notifications").then((m) => m.settlePendingNotice({ workspaceId: ctx.workspaceId, userId: ctx.userId, kind: "approval_pending", ref: aid, outcome: noticeOutcome }));

    // 人做过决定（批准或拒绝）才算确认过这条中断记录；超时、运行终止的强制拒绝
    // 不算，下次同样的重调仍要问。
    if (isRetry && verdict.human)
      await repo(InterruptedEffects).update(
        { id: In(retryOf.map((e) => e.id)), acknowledgedAt: IsNull() },
        { acknowledgedAt: now() },
      );

    // 人做了决定：运行保护算进展；拒绝后改了参数再调是正常的重试，不算重复或反复出错（真实模型走查 10）
    if (verdict.human) noteHumanDecision(rid, event.toolCallId);
    if (!verdict.approved) {
      await repo(Actions).update(
        { id: aid },
        { status: "rejected", reason: verdict.reason || null, updatedAt: now() },
      );
      return {
        block: { reason: verdict.reason || "用户拒绝了本次工具调用" },
      };
    }
    if (verdict.editedArgs) return runEdited(verdict.editedArgs);
    return undefined;
  };
  return { handler };
}

/** 原参数 → 改后参数的逐条改动（值经脱敏；给 after_tool 的说明与审计 action.edit 用） */
export function editChanges(before: unknown, after: unknown, hide: (v: unknown) => unknown = (v) => v): { path: string; before: unknown; after: unknown }[] {
  return changedPaths(before, after).map((path) => ({ path, before: hide(getPointer(before, path) ?? null), after: hide(getPointer(after, path) ?? null) }));
}

/**
 * 人类对某个待批动作做出的决策——镜像 runtime.ts 里的 decideAction（同一份 HTTP
 * 接口未来应当同时喂给旧运行时的 liveRuns 路径与这里的 pending 路径，但接哪个具体
 * 端点不在本任务范围内）。决策先落库，再尝试唤醒内存中的等待者；如果本进程里已经
 * 没有等待者了（崩溃重启后，等待方是新进程里重跑的钩子，不是这个 resolver），
 * 就把状态改回 expired，决策仍然留痕，只是这次决策唤不醒任何东西。
 */
export async function decideApproval(
  ctx: Context,
  actionId: string,
  approved: boolean,
  reason = "",
  submittedArgs?: Record<string, unknown>,
) {
  requireRun(ctx);
  const a = await repo(Actions).findOneBy({ id: actionId, workspaceId: ctx.workspaceId });
  if (!a) fail(404, "审批不存在");
  // 「允许执行」前的检查（计费 B12 的套餐检查）：抛错时什么都不改，确认还在等（402 → 前端弹升级对话框，升级后再点一次）
  if (approved && a!.status === "awaiting_approval" && approvalGuards.length) {
    const args = (submittedArgs ? editedArgsFor(ctx, a!, submittedArgs)?.args : null) ?? (JSON.parse(a!.args || "{}") as Record<string, unknown>);
    for (const g of approvalGuards) await g(ctx, a!, args);
  }
  // 挂起的确认（detached，本体 P1 N6 自动规则准备好的动作）：没有运行在等，不唤醒运行；由服务端以点按钮的人的身份重新检查并执行
  if (a!.detached) {
    if (a!.status !== "awaiting_approval" || deciding.has(actionId) || !preparedDecider) fail(409, "这条审批已经处理或已过期");
    const edit = approved && submittedArgs ? editedArgsFor(ctx, a!, submittedArgs) : null;
    deciding.add(actionId);
    try {
      const out = await preparedDecider!(ctx, a!, { approved, reason, args: edit?.args ?? null });
      if (edit) {
        const { audit } = await import("../store");
        await audit(ctx, "action.edit", actionId, { actionId, tool: a!.name, changes: edit.changes });
      }
      return out;
    } finally {
      deciding.delete(actionId);
    }
  }
  if (a.status !== "awaiting_approval" || deciding.has(actionId))
    fail(409, "这条审批已经处理或已过期");
  // 修改后执行（交互卡片 §3.7.3）：只在允许执行时有效；改动只能落在预览声明的 editable 里，再按参数 schema 校验
  const edit = approved && submittedArgs ? editedArgsFor(ctx, a!, submittedArgs) : null;
  // 从这里到 resolve 之间有 await：先同步占住这次决策、取走 resolver（计时器与
  // releasePendingWaits（server/engine/human-wait.ts） 只认仍登记在 pending 里的 resolver，取走后不会
  // 抢跑），保证决策先落库、再唤醒等待方——等待方醒来就会执行工具，
  // events.ts 的 tool_end 只推进 status='approved' 的行，决策必须已经可见。
  deciding.add(actionId);
  const resolve = takeWaiter<ApprovalVerdict>(actionId);
  try {
    // 条件更新 + 受影响行数：行已不是 awaiting_approval（被别处改过）就按已处理返回
    const changed = await repo(Actions).update(
      { id: actionId, status: "awaiting_approval" },
      {
        status: approved ? "approved" : "rejected",
        decidedBy: ctx.userId,
        reason: reason || null,
        updatedAt: now(),
        ...(edit ? { editedArgs: JSON.stringify(edit.args) } : {}),
      },
    );
    if (!changed.affected) {
      resolve?.({ approved: false, reason: "这条审批已经处理或已过期" });
      fail(409, "这条审批已经处理或已过期");
    }
    // 本进程没有等待者（运行由另一个实例驱动，或崩溃重启后由新进程重跑钩子）：决策已落库，
    // 驱动方的钩子会在 APPROVAL_POLL_MS 内轮询到并继续执行——不再把状态改成 expired。
  } catch (e) {
    // 决策没能落库：等待方仍在等，不能让它挂到永远（计时器已经不认它了），按拒绝放行
    resolve?.({ approved: false, reason: "审批决策未能保存，本次工具调用已拒绝" });
    throw e;
  } finally {
    deciding.delete(actionId);
  }
  if (edit) {
    const { audit } = await import("../store");
    await audit(ctx, "action.edit", actionId, { actionId, tool: a!.name, changes: edit.changes });
  }
  resolve?.({ approved, reason: reason || "", human: true, ...(edit ? { editedArgs: edit.args } : {}) });
  const decided = { actionId, approved, reason, edited: !!edit };
  emit(ctx, a!.runId, "approval_decided", decided);
  // 与 approval_required 对称：顶层也要收到，前端才会把这条待批项移除。
  const root = rootRunOf(a!.runId);
  if (root !== a!.runId)
    emit(ctx, root, "approval_decided", decided);
  return resolve
    ? { ok: true, resumed: true }
    : { ok: true, resumed: false, message: msg("已记录你的选择，运行稍后会继续。") };
}

/**
 * 「允许执行」前的检查（按参数，修改后执行时是改后的参数）：抛错 = 不执行、不改确认的状态，错误原样返回给点按钮的人。
 * server/ontology/rule-respond.ts 登记计费 B12 的套餐检查（写回广告平台、自动规则条数、请 Agent 分析）；engine 不直接依赖本体与计费模块。
 */
export type ApprovalGuard = (ctx: Context, row: import("../db/entities.ts").ActionRow, args: Record<string, unknown>) => Promise<void>;
const approvalGuards: ApprovalGuard[] = [];
export function addApprovalGuard(fn: ApprovalGuard): void {
  if (!approvalGuards.includes(fn)) approvalGuards.push(fn);
}

/** 挂起的确认的处理函数（server/ontology/rule-respond.ts 登记；engine 不直接依赖本体模块） */
export type PreparedDecider = (ctx: Context, row: import("../db/entities.ts").ActionRow, d: { approved: boolean; reason: string; args: Record<string, unknown> | null }) => Promise<{ ok: true; resumed: false; executed: boolean; status: string; message?: undefined }>;
let preparedDecider: PreparedDecider | null = null;
export function setPreparedDecider(fn: PreparedDecider | null): void {
  preparedDecider = fn;
}

/**
 * 修改后执行的参数：以原参数为底，只取提交里 editable 路径上的值。
 *   - 提交的参数来自确认卡（展示时已脱敏）：非可编辑路径上的值等于原值或原值的脱敏版都算没改；别的改动一律 400；
 *   - 用预览里存的参数 schema 校验（与 harness 同一个 validateToolArguments），不通过 400 带原因；
 *   - 没有实际改动时返回 null（按普通的允许执行处理）。
 */
function editedArgsFor(ctx: Context, row: { args: string; preview?: string | null; name: string }, submitted: Record<string, unknown>): { args: Record<string, unknown>; changes: ReturnType<typeof editChanges> } | null {
  const original = JSON.parse(row.args) as Record<string, unknown>;
  const preview = row.preview ? (JSON.parse(row.preview) as PreviewView) : null;
  const editable = preview?.editable ?? [];
  const hide = liveRedactor(ctx.workspaceId);
  const shown = hide(original);
  const out = structuredClone(original);
  for (const path of changedPaths(original, submitted)) {
    if (editable.some((e) => path === e || path.startsWith(e + "/"))) continue;
    // 确认卡上看到的是脱敏后的参数：原样交回来的脱敏值不算改动
    if (JSON.stringify(getPointer(submitted, path)) === JSON.stringify(getPointer(shown, path))) continue;
    fail(400, "只能修改预览里标出的内容");
  }
  for (const e of editable) {
    const v = getPointer(submitted, e);
    if (v !== undefined) setPointerValue(out, e, v);
  }
  const changes = editChanges(original, out, hide);
  if (!changes.length) return null;
  try {
    validateToolArguments({ name: row.name, description: "", parameters: Type.Unsafe(preview!.schema as any) } as any, { type: "toolCall", id: "edit", name: row.name, arguments: out } as any);
  } catch (e) {
    fail(400, "修改后的参数不符合要求：{reason}", { reason: (e instanceof Error ? e.message : String(e)).slice(0, 500) });
  }
  return { args: out, changes };
}
