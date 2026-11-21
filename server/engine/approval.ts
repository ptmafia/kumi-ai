// 人在回路审批：挂在 durable 的 beforeTool 上（server/engine/durable/kumi-run.ts 的审批 port 构造 before_tool 事件调用这里的 handler）。
//
//   - 事件：{ lane, runId（Kumi 运行号）, toolCallId, toolName, args, actionId?, abortSignal? }；动作号按运行号 + 工具名 + 参数内容寻址
//     （computeActionId），重启后 beforeTool 重跑时由 api.memo 定下的同一个号接着等（恢复批 V2）。
//   - 返回值：放行 undefined / { args }（修改后执行），拒绝 { block: { reason } }——不抛错（pi-durable 会吞掉钩子的异常）。
//   - 崩溃语义：beforeTool 在工具执行之前；重开后钩子重跑，先查 actions 表，已有 approved / rejected 的决定直接采用，不必再问人。
//   - needsApproval(toolName, args) 为 false 的工具压根不经过审批（不查不写 actions、不发 approval_required），
//     与 autoApprove 命中（自动批准，落一条 decidedBy='auto' 的记录）不同。
//
// 必须保留的人在回路能力（B 端合规要求）：拒绝理由、autoApprove 白名单、单动作审批超时（approvalTimeoutSeconds，默认 1800s）、
// 决策落库（actions 表的 decidedBy / reason）、中断重试守卫（结果未知的同参数重调先问人，Solo 下直接拒绝）。
//
// 历史坑：INSERT INTO actions(...) 必须写显式列名（曾经省略列名，给表加列后导致全部工具执行中断）。

import { inflateRows } from "../blobs/payload.ts";
import { type HookHandler, type ChordContext } from "./agent-types.ts";
import { In, IsNull } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Actions, Events, InterruptedEffects, Runs, Sessions, Users } from "../db/entities.ts";
import {
  resource,
  sha,
  now,
  fail,
  requireEdit,
  requireRun,
  authorize,
  isInteractive,
  type Context,
} from "../store";
import { emit } from "../runtime";
import { rootRunOf } from "./run-tree";
import { runApprovalMode, runIsAutomation } from "./approval-mode";
import { runOf } from "./run-context";
import { liveRedactor } from "../redact.ts";
import { msg } from "../../shared/i18n/index.ts";
import { isKumiConfig, kumiApprovalFlags } from "../../shared/assistant.ts";
import type { AgentConfig, Resource as ResourceRecord } from "../../shared/types";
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
export type ApprovalVerdict = { approved: boolean; reason: string; human?: boolean; editedArgs?: Record<string, unknown>; /** 「不，改成…」：拒绝并要模型按 reason 重新准备（T 可信与可控） */ revise?: boolean };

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
   * 这次调用必须由人确认（本体动作的 approval.when、团队记忆）：返回说明时 Solo 与 autoApprove 免确认名单都不放行，
   * 确认卡不给「以后自动执行」（approval_required.alwaysAsk）。排在所有自动放行之前（「这个工具平时不用确认」也不越过它）。返回 null = 照常。
   */
  forcedFor?: (toolName: string, args: unknown) => Promise<string | null>;
  /** 确认卡上一句「为什么要你确认」的代码（approval_required.notice；记忆写入：团队记忆 / 读到过外部内容）。有说明时 autoApprove 免确认名单不放行（Solo 照常） */
  noticeFor?: (toolName: string, args: unknown) => Promise<string | { code: string; vars: string[] } | null>;
  /** 确认卡要不要给「这次搭建里不再询问构建命令」（走查 s4b，server/engine/build-modes.ts buildGrantOffer）：给时 approval_required.buildScope = "app" */
  buildScopeFor?: (toolName: string, args: unknown) => Promise<boolean>;
  /** 这次调用不认个人「以后自动执行」（应用搭建里的沙箱构建类工具，build-modes.ts personalGrantSuspended）：true 时免确认名单不放行 */
  personalGrantSuspendedFor?: (toolName: string) => Promise<boolean>;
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
    // 强制确认（本体动作的 approval.when 为真、团队记忆、沙箱里的系统级安装）：排在**所有**自动放行之前——
    // 「这个工具平时不用确认」（沙箱内自动、Solo 下的沙箱工具）、Solo、免确认名单都不能越过它（安全审计 AI-4：
    // 以前先判断 needsApproval 为否就直接放行，读 forcedFor 的代码根本走不到，apt-get / sudo 在沙箱内自动下不出卡）
    let forced: string | null = null;
    try {
      forced = (await info.forcedFor?.(name, event.args)) ?? null;
    } catch {
      forced = null;
    }
    // 完全放行分支必须排在权限复核之前：这类工具（目前是
    // load_skill/read_skill_file/四个记忆工具）在旧架构里根本不经过 perform()，
    // 它们自己的 execute() 里有独立的权限检查（server/engine/tools.ts 的 check()
    // 及其变体），这里不重复做一次，也不产生任何 actions/事件副作用。
    if (!isRetry && !forced && !(await needsApproval(name, event.args))) return undefined;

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
    let cfg = (await resource(ctx, agent.id, "agent")).data as AgentConfig;
    // Kumi：行上的免确认名单、审批时限不算数，按「权限与执行」现读（所有者运行中改了，下一次调用就生效）；
    // 确认方式由 runApprovalMode 按同一份设置收紧（会话不能比设置更宽松），这里的 Solo 开关只是兜底。
    // 免确认名单按人（UX 审查 #17）：只用运行发起人自己勾过的「以后自动执行」，别人的授权不放行他的运行；
    // 个人授权是发起人对这类动作的显式同意，任何确认方式上限下都生效（上限只管会话级确认方式，主控裁定 2026-10-14）；
    // 所有者关了「允许成员设置自动执行」时为空（kumiAutoApproveFor）
    if (isKumiConfig(cfg)) {
      const kumi = await import("./kumi.ts");
      const perm = await kumi.kumiPermissions(ctx.workspaceId);
      const by = (await runInitiator(ctx.workspaceId, event.runId)) ?? ctx.userId;
      cfg = { ...cfg, ...kumiApprovalFlags(perm.approval), autoApprove: await kumi.kumiAutoApproveFor(ctx.workspaceId, by), approvalTimeoutSeconds: perm.limits.approvalTimeoutSeconds };
    }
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
          // 「不，改成…」的拒绝（T 可信与可控）：重放时同样按「改成」交给模型
          block: { reason: old.decidedBy && isReviseRow(old) && old.reason ? reviseReason(old.reason) : old.reason || "用户拒绝了本次工具调用" },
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
      // 稳定性 S4：同一轮里（顶层运行与它的子任务 / 子 Agent）用户刚拒绝过同工具、同参数（规范化后）的调用：直接拦下，不再出卡，告诉模型不要重试。
      // 参数改了是新的提议，照常出卡；超时 / 运行终止的强制拒绝不算（不是人的决定）。
      const refused = await humanRejected(ctx.workspaceId, rid, labelFor(name), args);
      if (refused) return { block: { reason: rejectedRetryReason(refused.reason) } };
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
      // 免确认名单不放行带「为什么要你确认」说明的调用（团队记忆、本轮读到外部内容后的记忆写入）：这类永远问人
      let grantBlocked = false;
      if (!solo && (cfg.autoApprove || []).includes(name)) {
        try {
          grantBlocked = !!(await info.noticeFor?.(name, args)) || !!(await info.personalGrantSuspendedFor?.(name));
        } catch {
          grantBlocked = true;
        }
      }
      // 缺什么自己提（流 g）：所有者在「等你处理」里点了「补上」，Kumi 在那个搭建会话里建的那一样（看板发布、技能保存、集成补写动作）不再问第二次；
      // 只认这一张，别的写操作照常问（server/suggestions/fill.ts fillToolAllowed）
      const filling = !isRetry && !forced && !strict && !solo && (await import("../suggestions/fill.ts").then((m) => m.fillToolAllowedForRun(ctx.workspaceId, rid, name, args)).catch(() => false));
      const autoApproved = !isRetry && !forced && !strict && (solo || filling || ((cfg.autoApprove || []).includes(name) && !grantBlocked));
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

    // 发起这次运行的人（安全复审 K）：只有他能做决定；别人看到「等待 <名字> 确认」
    const requestedBy = { id: ctx.userId, name: await userName(ctx.userId) };
    let notice: string | { code: string; vars: string[] } | null = null;
    try {
      notice = (await info.noticeFor?.(name, args)) ?? null;
    } catch {
      notice = null;
    }
    // 「这次搭建里不再询问构建命令」：强制确认、自动规则会话、带说明、结果未知的重试都不给
    let buildScope = false;
    if (!forced && !strict && !notice && !isRetry) {
      try {
        buildScope = !!(await info.buildScopeFor?.(name, args));
      } catch {
        buildScope = false;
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
        // 确认卡上的说明代码（前端出三语文案）：团队记忆、读到过外部内容后写记忆
        // 带名单的说明（技能脚本第一次拿到环境变量：skill_env + 变量名，卡片写明「将拿到 X、Y」）
        ...(notice ? (typeof notice === "string" ? { notice } : { notice: notice.code, noticeVars: notice.vars }) : {}),
        // 这次调用永远要人确认（强制确认、自动规则会话、带说明的记忆写入）：确认卡不给「以后自动执行」（勾了也不会放行）
        ...(forced || strict || notice ? { alwaysAsk: true } : {}),
        ...(buildScope ? { buildScope: "app" } : {}),
        requestedBy,
        // 这张卡多久没人处理会自动拒绝（Kumi 按「权限与执行」的确认超时现读）：卡片照它写，不用前端去猜 Agent 行上的值
        timeoutSeconds: Math.round(windowMs / 1000),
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
          // 临时子任务（run_subtasks）里的确认：卡片写「来自子任务 · <标题>」（子运行的委派链最后一段是 subtask:<序号>）
          ...(runOf(rid)?.tc.chain.at(-1)?.startsWith("subtask:") ? { subtask: agent.name } : {}),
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
      onTimeout: () => ({ approved: false, reason: APPROVAL_TIMEOUT_REASON }),
      remind,
      poll: async () => {
        const row = await repo(Actions).findOneBy({ id: aid });
        if (row?.status === "approved")
          return { approved: true, reason: row.reason || "", human: row.decidedBy !== "auto", ...(row.editedArgs ? { editedArgs: JSON.parse(row.editedArgs) } : {}) };
        if (row?.status === "rejected") return { approved: false, reason: row.reason || "用户拒绝了本次工具调用", human: true, ...(isReviseRow(row) ? { revise: true } : {}) };
        return undefined;
      },
    });

    // 等确认的提醒处理过了（确认、拒绝、超时、运行终止）：标已读（走查 11 G7）
    // 结果写进提醒（走查 12 G7）：铃铛里改成「已同意 / 已拒绝 / 已过期」
    const noticeOutcome = verdict.approved ? "approved" : verdict.human ? "rejected" : verdict.reason === APPROVAL_TIMEOUT_REASON ? "expired" : "cancelled";
    await import("../assets/notifications").then((m) => m.settlePendingNotice({ workspaceId: ctx.workspaceId, userId: ctx.userId, kind: "approval_pending", ref: aid, outcome: noticeOutcome }));

    // 人做过决定（批准或拒绝）才算确认过这条中断记录；超时、运行终止的强制拒绝
    // 不算，下次同样的重调仍要问。
    if (isRetry && verdict.human)
      await repo(InterruptedEffects).update(
        { id: In(retryOf.map((e) => e.id)), acknowledgedAt: IsNull() },
        { acknowledgedAt: now() },
      );

    // 人做了决定：运行保护算进展；拒绝后改了参数再调是正常的重试，不算重复或反复出错（真实模型走查 10）
    if (verdict.human) noteHumanDecision(rid, event.toolCallId, verdict.approved);
    if (!verdict.approved && !verdict.human) {
      // 超时 / 运行终止（不是人的决定）：只改还在等的那一行。超时那一刻人刚好点了（本进程的计时器先到、或别的实例刚写库），
      // 行已经是人的决定——按人的来，不覆盖成拒绝（调研 ③：用户已经确认的内容不能丢）
      const changed = await repo(Actions).update({ id: aid, status: "awaiting_approval" }, { status: "rejected", reason: verdict.reason || null, updatedAt: now() });
      if (!changed.affected) {
        const row = await repo(Actions).findOneBy({ id: aid });
        if (row?.status === "approved") {
          noteHumanDecision(rid, event.toolCallId, true);
          // 铃铛里那条等确认的提醒刚按超时写成「已过期」：改回「已同意」
          await import("../assets/notifications").then((m) => m.settlePendingNotice({ workspaceId: ctx.workspaceId, userId: ctx.userId, kind: "approval_pending", ref: aid, outcome: "approved" }));
          return row.editedArgs ? runEdited(JSON.parse(row.editedArgs)) : undefined;
        }
        if (row?.status === "rejected" && row.decidedBy) return { block: { reason: isReviseRow(row) && row.reason ? reviseReason(row.reason) : humanRejectedReason(row.reason) } };
      }
      // 告诉界面这张卡已经不等了：超时的卡片换成「已过期、没有执行」，不再挂着能点的按钮、也不显示成通过（approval_decided 原来只在人决定时发）
      const expired = verdict.reason === APPROVAL_TIMEOUT_REASON;
      const decided = { actionId: aid, approved: false, reason: verdict.reason || "", ...(expired ? { expired: true } : { cancelled: true }) };
      emit(ctx, rid, "approval_decided", decided);
      const root = rootRunOf(rid);
      if (root !== rid) emit(ctx, root, "approval_decided", decided);
      return { block: { reason: expired ? APPROVAL_TIMEOUT_TOOL_TEXT : verdict.reason || "运行已终止，这一步没有执行" } };
    }
    if (!verdict.approved) {
      await repo(Actions).update(
        { id: aid },
        { status: "rejected", reason: verdict.reason || null, updatedAt: now() },
      );
      return {
        block: { reason: verdict.revise && verdict.reason ? reviseReason(verdict.reason) : humanRejectedReason(verdict.reason) },
      };
    }
    if (verdict.editedArgs) return runEdited(verdict.editedArgs);
    return undefined;
  };
  return { handler };
}

/** 超时没人处理时记在确认行上的原因（界面按 serverText 翻译） */
export const APPROVAL_TIMEOUT_REASON = "审批超时未处理";
/** 超时后给模型的工具结果：照实说没执行、没保存，并让用户可以重新发起（不要说成已保存 / 已通过） */
// i18n-ignore：给模型看的工具结果
export const APPROVAL_TIMEOUT_TOOL_TEXT =
  "审批超时未处理：确认卡等到时限也没有人点，这一步没有执行，要保存的内容也没有保存（不是被拒绝，也没有通过评审）。告诉用户「确认已过期，刚才的内容还没保存」，并说明重新提交就会再出一张确认卡；用户说要（或点了「重新发起」）时用同样的参数再调用一次。";

/**
 * 参数规范化（键排序、字符串去首尾空白、去掉值为空的键——null、{}、[]）：同参数的判断不受键顺序、多余空白、
 * 多写一个空参数影响（稳定性复测 ds W2：第二次多带了 params: {}，又出了一张卡）
 */
export function normalizedArgs(v: unknown): string {
  const empty = (x: unknown) => x === undefined || x === null || (Array.isArray(x) && !x.length) || (!!x && typeof x === "object" && !Array.isArray(x) && !Object.keys(x).length);
  const norm = (x: unknown): unknown => {
    if (typeof x === "string") return x.trim();
    if (Array.isArray(x)) return x.map(norm);
    if (x && typeof x === "object")
      return Object.fromEntries(
        Object.keys(x as object)
          .sort()
          .map((k) => [k, norm((x as Record<string, unknown>)[k])] as const)
          .filter(([, val]) => !empty(val)),
      );
    return x;
  };
  return JSON.stringify(norm(v ?? {}));
}

/**
 * 同一轮的运行：顶层运行和它派出的子运行（run_subtasks 的子任务、call_agent 的子 Agent，按 runs.parentRunId，重启后也认得）。
 * 用户在子任务转发的确认卡上拒绝了，Kumi 自己或别的子任务再提同样的调用也要拦下（集成 2026-10-15）。
 */
export async function runFamily(workspaceId: string, runId: string): Promise<string[]> {
  let root = runId;
  const up = new Set([root]);
  for (let i = 0; i < 6; i++) {
    const r = await repo(Runs).findOne({ where: { id: root, workspaceId }, select: { id: true, parentRunId: true } });
    if (!r?.parentRunId || up.has(r.parentRunId)) break;
    root = r.parentRunId;
    up.add(root);
  }
  const out = new Set([root, runId]);
  let frontier = [root];
  for (let i = 0; i < 6 && frontier.length && out.size < 200; i++) {
    const kids = await repo(Runs).find({ where: { workspaceId, parentRunId: In(frontier) }, select: { id: true } });
    frontier = kids.map((k) => k.id).filter((x) => !out.has(x));
    for (const k of frontier) out.add(k);
  }
  return [...out];
}

/** 这一轮（顶层运行与它的子运行）里人拒绝过的同工具、同参数的调用（decidedBy 是一个人；超时、运行终止、Solo 的拒绝不算） */
async function humanRejected(workspaceId: string, runId: string, label: string, args: unknown): Promise<{ reason: string | null } | null> {
  const runIds = await runFamily(workspaceId, runId).catch(() => [runId]);
  const rows = await repo(Actions).find({ where: { workspaceId, runId: In(runIds), name: label, status: "rejected", kind: "approval" }, select: { id: true, args: true, decidedBy: true, reason: true } });
  const want = normalizedArgs(args);
  for (const r of rows) {
    if (!r.decidedBy || r.decidedBy === "solo" || r.decidedBy === "auto") continue;
    let a: unknown;
    try {
      a = JSON.parse(r.args ?? "{}");
    } catch {
      continue;
    }
    if (normalizedArgs(a) === want) return { reason: r.reason ?? null };
  }
  return null;
}

/**
 * 给模型的话：用户刚在确认卡上拒绝了（pause-no-action：原来带理由时只给理由——「Tool call blocked: 不要这样做」——模型说成「系统拦下了」、又提议再试）。
 * 以「用户拒绝了本次工具调用」开头：界面的步骤行按它认成「你拒绝了」（shared/tool-error.ts toolFailure）。
 */
export function humanRejectedReason(reason: string | null | undefined): string {
  const why = reason && reason !== "用户拒绝了本次工具调用" ? `，理由：「${reason}」` : "";
  // i18n-ignore：给模型看的工具错误
  return `用户拒绝了本次工具调用（用户在确认卡上没有确认${why}）：没有执行，不是被系统拦下，也不是执行失败。这件事到此为止：不要再调用，也不要换参数重新发起（理由里说了要怎么改的除外）；回答里照实告诉用户他没有确认、所以没有执行，不提议再试。`;
}

/** 确认行是不是「不，改成…」的拒绝（answer 列记 { revise: true }；确认行的 answer 本来不用） */
function isReviseRow(row: { answer?: string | null }): boolean {
  try {
    return !!row.answer && (JSON.parse(row.answer) as { revise?: unknown }).revise === true;
  } catch {
    return false;
  }
}

/**
 * 给模型的话：用户在确认卡上点了「不，改成…」（T 可信与可控，设计 §4）。以「用户拒绝了本次工具调用」开头（步骤行按它认成拒绝、
 * 不算失败；shared/tool-error.ts 取出原话写「你让 Kumi 改成：…」）；同样参数再调照旧被拦（rejectedRetryReason）。
 */
export function reviseReason(text: string): string {
  // i18n-ignore：给模型看的工具错误
  return `用户拒绝了本次工具调用，并要求改成：「${text}」。这一步没有执行。按用户说的改好后重新调用这个工具（会再出一张确认卡让用户确认，这不算重试）；用户说的改法不清楚、或改了以后不再需要这一步时，先用一句话问清楚，不要猜。`;
}

/** 给模型的话：用户已经拒绝过这个调用 */
export function rejectedRetryReason(reason: string | null): string {
  // i18n-ignore：给模型看的工具错误
  return `用户已经拒绝过这个调用（同一个操作、同样的参数）${reason ? `，理由：「${reason}」` : ""}：不要重试。没有执行，也不会再出确认卡。向用户说明这件事没有做；要换做法（例如改参数、换一种处理方式），先问用户。`;
}

/** 用户的显示名（确认卡上「等待 <名字> 确认」）；读不到时空串 */
export async function userName(userId: string): Promise<string> {
  try {
    return (await repo(Users).findOne({ where: { id: userId }, select: { id: true, name: true } }))?.name ?? "";
  } catch {
    return "";
  }
}

/**
 * 运行的发起人：委派链顶层运行的 run_started.startedBy（本进程在跑的先看运行登记）；老运行没记的退回会话创建人。
 * 查不到返回 null（不拦）。
 */
export async function runInitiator(workspaceId: string, runId: string): Promise<string | null> {
  const live = runOf(rootRunOf(runId));
  if (live) return live.ctx.userId;
  type Row = { id: string; sessionId: string; parentRunId: string | null };
  let id = runId;
  let found: Row | null = null;
  for (let i = 0; i < 16; i++) {
    const next = (await repo(Runs).findOne({ where: { id, workspaceId }, select: { id: true, sessionId: true, parentRunId: true } })) as Row | null;
    if (!next) break;
    found = next;
    if (!next.parentRunId) break;
    id = next.parentRunId;
  }
  if (!found) return null;
  const row: Row = found;
  const ev = await repo(Events).findOne({ where: { runId: row.id, type: "run_started" }, select: { id: true, data: true } });
  if (ev) await inflateRows(workspaceId, [ev], "data");
  try {
    const by = ev ? (JSON.parse(ev.data) as { startedBy?: string }).startedBy : undefined;
    if (by) return by;
  } catch {
    /* 落到会话创建人 */
  }
  return (await repo(Sessions).findOne({ where: { id: row.sessionId, workspaceId }, select: { id: true, createdBy: true } }))?.createdBy ?? null;
}

/** 原参数 → 改后参数的逐条改动（值经脱敏；给 after_tool 的说明与审计 action.edit 用） */
export function editChanges(before: unknown, after: unknown, hide: (v: unknown) => unknown = (v) => v): { path: string; before: unknown; after: unknown }[] {
  return changedPaths(before, after).map((path) => ({ path, before: hide(getPointer(before, path) ?? null), after: hide(getPointer(after, path) ?? null) }));
}

/**
 * 外部 AI 客户端带来的确认（MCP 提交的挂起确认、ask_kumi 运行里的确认）由谁决定（G0）：
 *   - 高风险只认本人登录后在 Kumi 里点：API Key、MCP 令牌（含卡片 / 表单通道）、服务端内部调用都 403 high_risk_kumi_only；
 *   - 中低风险只认本人：登录后在 Kumi 里，或 MCP 客户端里的卡片 / 表单（带通道的 MCP 上下文）；API Key 与内部调用 403 interactive_only。
 * 允许与拒绝都算。改过参数时按改后的参数判风险。别的确认（站内会话、API Key 发起的运行、自动规则准备好的动作）不受影响。
 * 风险怎么判见 server/mcp-server/confirm.ts externalRisk。
 */
export async function assertExternalDecision(ctx: Context, row: import("../db/entities.ts").ActionRow, submittedArgs?: Record<string, unknown>): Promise<void> {
  if (isInteractive(ctx)) return;
  const { externalRisk } = await import("../mcp-server/confirm.ts");
  const risk = await externalRisk(ctx.workspaceId, row, submittedArgs, { viaMcp: !!ctx.mcp });
  if (risk === "high") fail(403, "这是高风险操作，只能在 Kumi 里确认", undefined, { code: "high_risk_kumi_only" });
  if (risk && !ctx.mcp?.channel) fail(403, "这个操作需要登录使用，不接受 API Key", undefined, { code: "interactive_only" });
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
  o: { revise?: boolean } = {},
) {
  requireRun(ctx);
  // 「不，改成…」（T 可信与可控）：只在拒绝时有效，必须写了要怎么改
  const revise = !approved && o.revise === true;
  if (revise && !reason.trim()) fail(400, "写一句要怎么改");
  if (revise) reason = reason.trim();
  const a = await repo(Actions).findOneBy({ id: actionId, workspaceId: ctx.workspaceId });
  if (!a) fail(404, "审批不存在");
  // 只有发起这次运行的人能对它挂起的操作做决定（安全复审 K）：会话分享给别人编辑，别人看得到卡片、不能替他批
  // 自动规则准备好的挂起动作（detached）没有运行发起人，照旧由能编辑会话的人处理
  if (!a!.detached) {
    const by = await runInitiator(ctx.workspaceId, a!.runId);
    if (by && by !== ctx.userId) fail(403, "只有发起这次对话的人能确认这一步");
  }
  await assertExternalDecision(ctx, a!, approved ? submittedArgs : undefined);
  // 「允许执行」前的检查（计费 B12 的套餐检查）：抛错时什么都不改，确认还在等（402 → 前端弹升级对话框，升级后再点一次）
  if (approved && a!.status === "awaiting_approval" && approvalGuards.length) {
    const args = (submittedArgs ? editedArgsFor(ctx, a!, submittedArgs)?.args : null) ?? (JSON.parse(a!.args || "{}") as Record<string, unknown>);
    for (const g of approvalGuards) await g(ctx, a!, args);
  }
  // 挂起的确认（detached，本体 P1 N6 自动规则准备好的动作）：没有运行在等，不唤醒运行；由服务端以点按钮的人的身份重新检查并执行
  if (a!.detached) {
    const decider = preparedDeciders.get(preparedKindOf(a!));
    if (a!.status !== "awaiting_approval" || deciding.has(actionId) || !decider) fail(409, "这条审批已经处理或已过期");
    const edit = approved && submittedArgs ? editedArgsFor(ctx, a!, submittedArgs) : null;
    deciding.add(actionId);
    try {
      const out = await decider!(ctx, a!, { approved, reason, args: edit?.args ?? null });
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
        ...(revise ? { answer: JSON.stringify({ revise: true }) } : {}),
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
  resolve?.({ approved, reason: reason || "", human: true, ...(edit ? { editedArgs: edit.args } : {}), ...(revise ? { revise: true } : {}) });
  const decided = { actionId, approved, reason, edited: !!edit, ...(revise ? { revise: true } : {}) };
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

/**
 * 挂起的确认的处理函数，按种类登记（engine 不直接依赖本体与 MCP 模块）：
 *   rule  自动规则准备好的动作（server/ontology/rule-respond.ts）——actions.result 里是 { rule }；
 *   mcp   外部 AI 客户端经 Kumi 的 MCP 服务提交的写操作（server/mcp-server/confirm.ts）——actions.result 里是 { mcp }。
 * decideApproval 判出 detached 后按行上的标记分派；认不出种类的按「已处理或已过期」拒绝。
 */
export type PreparedDecider = (ctx: Context, row: import("../db/entities.ts").ActionRow, d: { approved: boolean; reason: string; args: Record<string, unknown> | null }) => Promise<{ ok: true; resumed: false; executed: boolean; status: string; message?: undefined }>;
export type PreparedKind = "rule" | "mcp";
const preparedDeciders = new Map<PreparedKind, PreparedDecider>();
export function registerPreparedDecider(kind: PreparedKind, fn: PreparedDecider | null): void {
  if (fn) preparedDeciders.set(kind, fn);
  else preparedDeciders.delete(kind);
}
/** 挂起确认行的种类：result 里有 mcp 标记的是 MCP，其余（自动规则）是 rule */
export function preparedKindOf(row: Pick<import("../db/entities.ts").ActionRow, "result">): PreparedKind {
  try {
    const r = JSON.parse(row.result || "null") as Record<string, unknown> | null;
    if (r && typeof r === "object" && r.mcp && typeof r.mcp === "object") return "mcp";
  } catch {
    /* 解析不了按自动规则处理（它自己会按「已处理或已过期」拒绝） */
  }
  return "rule";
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
