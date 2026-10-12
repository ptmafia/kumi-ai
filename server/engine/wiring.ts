// 接线层：把 engine 各层（Task 3-12 建好、至今没有任何生产调用方驱动过的
// createKumiModels / openSessionStore / compileAllTools / createHarness /
// createApprovalHook / subscribeLaneEvents）接成一个 server/api.ts 可以直接调用
// 的单一入口 runWithHarness。
//
// 接口语义（与 server/runtime.ts 的 createRun 对齐，这是执行期间被订正过的一处
// 设计错误，记录下来避免下一个任务重蹈）：
//
//   createRun（server/runtime.ts:374）是同步函数：做完鉴权/并发上限/会话互斥/
//   建 run 行这几件"必须在 HTTP 响应前就确定"的事情后立即返回 runId，真正的模型
//   对话在后台 `void executeRun(...)` 里跑，进度全靠 SSE（events 表）推送给前端。
//   本文件最初的实现把 runWithHarness 写成了"await 到 lane.drive() 落定才
//   resolve"——这与 createRun 的对外语义不等价：一次含审批等待（默认超时 300 秒）
//   的运行会把发起它的 HTTP 请求活活拖住到审批处理完或超时，是一次实质性的行为
//   回归，不是"更简单的实现"。修正后的版本只 await 那几件必须在返回前确定的同步
//   校验/占位，然后把真正的 lane.accept/drive 丢给 driveKumiRun() 在后台跑，
//   不 await 它，立即返回 { runId, status: "running" }。
//
// 本文件必须逐条处理设计文档「接线必须处理的五个前置项」，每一条在代码里都有对应
// 注释标注，测试见 tests/engine-wiring.test.ts。
import { BACKGROUND_CONTEXT, type ChordContext, type Skill, formatPromptTemplateInvocation, formatSkillInvocation } from "./agent-types.ts";
import { isKumi, resolveKumiConfig } from "./kumi.ts";
import { providerSupportsImages } from "../billing/kumi-catalog.ts";
import { fireRunFinished } from "./run-hooks";
import { type AgentLane, type OperationRequest, withTelemetryContext } from "@earendil-works/pi-agent-core";
import { In, IsNull, LessThan, Not } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Actions, Events, Runs, Sessions } from "../db/entities.ts";
import {
  resource,
  resources,
  resourceSecret,
  sha,
  ownSession,
  ownRun,
  requireEdit,
  requireRun,
  requireAgentScope,
  transaction,
  fail,
  id,
  now,
  ApiError,
  audit,
  authorize,
  type Context,
} from "../store";
import { emit, eventsFlushed, redactSecrets } from "../runtime";
import { createHarness, harnessStreamConfig, resolveModelIdentity } from "./harness";
import { agentContextWindow, answeredAgentIds, assertMentionable, compactionForRun, contextFloor, sessionParticipants, type MentionPrompt } from "./mention";
import { scrubMentions, stripMentionBlock, withMention } from "../../shared/mention";
import {
  compileAllTools,
  toolNeedsApproval,
  type ToolContext,
  type McpConfig,
} from "./tools";
import { approvalWaitMs, clearApprovalWait, decideApproval, runTimeLeftMs } from "./approval";
import { subscribeLaneEvents } from "./events";
import { registerRun, runContext, runOf } from "./run-context";
import { RULE_AGENT_MAX_TURNS, RULE_AGENT_TIMEOUT_MS } from "../../shared/ontology/rules.ts";
import { canWrapUp, enterFinal, summarizeGuard, TIME_LIMIT_REASON } from "./loop-guard";
import { evalCaseTimeoutSeconds, evalOntologyFor } from "../evals/case-limit";
import type { RunGuard } from "../../shared/types";
import { markSessionRead } from "./session-reads";
import { acquireHarness, closeSessionHarness } from "./registry";
import { skillResourcesFor, promptTemplatesFor } from "./skills-resources";
import { mergeSkillLists, platformSandbox, prepareSandbox } from "./sandbox";
import { builtinNamesFor, builtinSkillsFor, isBuiltinSkill } from "./builtin-skills";
import { listAssets } from "../assets/repo";
import { attachmentsBlock, claimUploads, peekPendingUploads, readUpload, saveUploads, syncUploadsToEnv, validateRunFiles, SANDBOX_UPLOADS_DIR, type RunFile, type UploadMeta } from "./uploads";
import { addToScope, isImageReference, referenceImage, referenceSize, referencesBlock, resolveReferences } from "./references";
import type { LoadedAsset } from "../assets/repo";
import { applyRunCommand, enqueueRunCommand, nextRunQueuers, pollRunCommands, recordHandledCommand, waitForCommandResult } from "./commands";
import { INSTANCE_ID, RUNNING_STATUSES } from "./instance";
import { ONTOLOGY_READ_TOOLS } from "../ontology/tools.ts";
import { evalActionToolNames } from "../ontology/action-tools.ts";
import { USER_TEXT_MAX } from "../ontology/notes.ts";
/** 本体的基准问题评估里留下的工具（计划 M2-6） */
const ONTOLOGY_EVAL_TOOLS = new Set<string>([...ONTOLOGY_READ_TOOLS, "show_card", "ask_user"]);
import { compileSubToolsets, mergeTools, reachableSubAgents } from "./toolsets";
import { initialActiveTools } from "./deferred-tools";
import { openRootSpan } from "./telemetry";
import { durableRuntime } from "./durable/run-state.ts";
import { closeDurableSession, drainDurableNextRun, driveDurableRun, type DurableRunResult } from "./durable/kumi-run.ts";
import { openSessionStore, closeSessionStore } from "./sessions";
import {
  awaitInflightSettle,
  settleStaleOperation,
  announceInterruptedEffects,
  withTimeout,
  SETTLE_WAIT_MS,
} from "./recovery";
import {
  harnessRuns,
  totalRunCount,
  MAX_CONCURRENT_RUNS,
  cascadeLanes,
  cascadeParent,
  abortRunCascade,
  harnessCancelReasons,
  SERVER_RESTART_REASON,
  runAbortControllers,
  runWorkspaces,
  workspaceRunCount,
  MAX_RUNS_PER_WORKSPACE,
} from "./concurrency";
import { assertAcceptingRuns, isDraining } from "../lifecycle";
import { inc } from "../metrics";
import { runMeterFor } from "../billing/meter.ts";
import { canStartWithProvider } from "../billing/credits.ts";
import { msg, type Locale } from "../../shared/i18n/index.ts";
import { defaultAgent, EVAL_CASE_LIMIT_MINUTES, type AgentConfig, type Resource, type SkillConfig } from "../../shared/types";

/** 等待某次运行真正落定（成功/失败都算）。如果这个 runId 已经不在飞行中（要么
 * 从未启动过、要么早就跑完了），返回 undefined——调用方应改为直接查 runs 表当前
 * 状态，那才是权威来源。 harnessRuns 这张表定义在 ./concurrency（不是本文件），
 * 因为 call_agent（server/engine/tools.ts）的子运行也要挂进同一张表参与并发计数
 * ——见该模块文件头注释。 */
export function whenRunSettles(runId: string): Promise<void> | undefined {
  return harnessRuns.get(runId);
}

/** 仅供测试观察：这次运行建立/关闭了一个 MCP 连接（与 server/engine/approval.ts
 * 的 onApprovalRequired 同一个先例，那里已经解释过这类"生产代码不应订阅"的观察
 * 点为什么值得留在正式模块里，而不是散落在测试文件里手搓）。用于验证前置项 4：
 * MCP 连接必须在 try/finally 里全部关闭，包括异常路径、包括长期运行多轮之后
 * 连接数不应递增。 */
const mcpLifecycleListeners = new Set<
  (event: { kind: "opened" | "closed"; runId: string }) => void
>();
export function onMcpConnectionLifecycle(
  cb: (event: { kind: "opened" | "closed"; runId: string }) => void,
): () => void {
  mcpLifecycleListeners.add(cb);
  return () => mcpLifecycleListeners.delete(cb);
}
function notifyMcp(kind: "opened" | "closed", runId: string) {
  for (const cb of mcpLifecycleListeners) cb({ kind, runId });
}

/**
 * 统一审批决策入口。第 3 期删除旧运行时之前，这里需要用 `liveRuns.has(a.runId)`
 * 分辨待批动作属于哪一套状态机，再精确分发到 runtime.ts 的 decideAction（旧）或
 * approval.ts 的 decideApproval（新）——两套决策函数不能"都试一遍"：decideApproval
 * 一旦发现 pending 里没有对应 resolver，会把 actions 行直接改写成 'expired'，
 * 后调用的 decideAction 就会因为 status !== 'awaiting_approval' 报错。
 *
 * 旧运行时删除后只剩一套状态机，分辨器失去意义，这里直接调用 decideApproval。
 * 保留上面这段说明是因为：如果将来再次引入第二套审批状态机，"不能都试一遍"
 * 这个约束会重新生效，而它不是从代码本身能看出来的。
 */
export async function decideKumiAction(
  ctx: Context,
  actionId: string,
  approved: boolean,
  reason = "",
  args?: Record<string, unknown>,
) {
  const a = await repo(Actions).findOne({
    where: { id: actionId, workspaceId: ctx.workspaceId },
    select: { id: true, runId: true },
  });
  if (!a) fail(404, "审批不存在");
  return decideApproval(ctx, actionId, approved, reason, args);
}

/**
 * 问题 3 修复（切换前最后一批修复）：cancel/steer 对 harness 运行此前是静默空
 * 操作——server/api.ts 硬编码只调用旧运行时的 cancelRun/steerRun，它们只查旧的
 * liveRuns 表，harness 运行永远不在那张表里，函数直接返回 {ok:true} 但什么也不做，
 * 用户点"停止"界面显示成功、运行照跑。
 *
 * 这张表登记"顶层 harness 运行 runId -> 它正在使用的 AgentLane"，供 cancel/steer
 * 的 HTTP 端点（发生在另一次调用里，与 driveKumiRun 不是同一个调用栈）找到目标
 * lane，以及 driveKumiRun 顶部的整体超时计时器（问题 2）复用同一个入口触发
 * 取消。只登记顶层运行——call_agent（server/engine/tools.ts）派生的子运行不在
 * 这张表里，也就不能被单独 cancel/steer；这是本次改动明确不覆盖的已知缺口（旧
 * 运行时的子运行走真正的 createRun，天然可被单独 cancel/steer，两者在这一点上
 * 不对等），见任务报告。
 */
const harnessRunLanes = new Map<string, AgentLane>();
// harnessCancelReasons 已挪到 ./concurrency（轮数守卫也要写它），这里从那边导入。
/** 本进程里还在飞行的顶层运行 runId，从 runWithHarness 登记到驱动 Promise 落定。
 * 比 harnessRunLanes 登记得早：lane 要等 compileAllTools/createHarness/setModel
 * 都跑完才有，这段窗口里到达的取消只能靠这张表认出"是个在途的顶层运行"，先把
 * 原因记进 harnessCancelReasons，由 driveKumiRun 在 accept 前后补发。 */
const harnessTopLevelRuns = new Set<string>();

/**
 * 崩溃后的陈旧操作兜底（限制 A，docs/harness-switch-known-limitations.md）。
 *
 * `LaneBusy` 的触发条件是 `state.operation !== null`（pi-agent-core
 * dist/harness/runtime/lane.js:393），这是持久化进会话 JSONL 的状态：进程在工具
 * 执行中途退出后，此后每次 accept 都会拿到 LaneBusy。
 *
 * 这里拿到 LaneBusy 时调用 settleStaleOperation（./recovery）——它用
 * `lane.abort()` 落定陈旧操作：不驱动工具、不联系模型，effect_pending 的调用落为
 * "结果未知"的中断结果，planned 的调用落为 cancelled。**不能改回 `lane.resume()`**：
 * resume 会继续驱动那个操作、再发一轮模型请求，模型可能再次调用同一个非幂等工具
 * （详见 recovery.ts 文件头的源码核实）。abort 在毫秒级落定，因此原先给 resume
 * 准备的 20 秒等待预算与"放弃等待后 resume 仍在后台跑"的问题一并消失。
 *
 * 正常情况下 driveKumiRun 在订阅事件**之前**就已经按 inspectExecution /
 * needsResume 预先收尾过（见那里），这个函数里的 LaneBusy 分支只是兜底；兜底时
 * 事件订阅已经挂上，调用方传入的 settle 负责先摘掉订阅、落定后再挂回，保证旧运行
 * 的事件不进新运行的事件流。
 */
/**
 * 一次运行的三种发起方式（spec §4 Phase 3）——全部映射到 harness 的 OperationRequest：
 *   prompt   → { kind:"prompt", prompt: text }
 *   skill    → { kind:"skill", name, additionalInstructions }（harness 用 formatSkillInvocation
 *              把 resources.skills 里的正文注入为用户消息）
 *   template → { kind:"prompt_template", name, args }（harness 用 substituteArgs 做 $1/$ARGUMENTS 替换）
 * 字符串入参等价于 prompt，兼容既有调用方。
 */
/** 消息里随附的附件与 @ 引用：普通消息、技能命令都能带（模板带了就在服务端展开成普通消息，见 runWithHarness）。 */
export type RunAttachments = {
  /** 会话页预先上传的待发送附件（POST /sessions/:id/uploads 返回的 id）；driveKumiRun 开始时认领 */
  uploadIds?: string[];
  /** 已存盘的附件（server/engine/uploads.ts），driveKumiRun 拼进附件清单块 */
  uploads?: UploadMeta[];
  /** 附件里已作为图片内容直接发给模型的那些（附件说明里写明"已直接看到"） */
  imageUploadIds?: string[];
  /** 这条消息 @ 的资产 id（server/engine/references.ts）；runWithHarness 用发送人的权限校验后换成 references */
  referenceIds?: string[];
  /** 校验过的引用：driveKumiRun 写进会话的引用范围、拼进引用块 */
  references?: LoadedAsset[];
  /** 引用里已作为图片内容直接发给模型的图片文件 */
  imageReferenceIds?: string[];
  /** 模型连接是否支持图片（引用块里图片的说明用） */
  supportsImages?: boolean;
  /** 随消息直接发给模型的图片（base64）；技能命令带图片时 driveKumiRun 改按普通消息发出 */
  images?: RunImage[];
};

/** 推理深度：只覆盖这一条消息（输入框底栏）；模型连接不支持推理时忽略。 */
export type ReasoningLevel = AgentConfig["reasoningLevel"];

export type RunRequest = (
  /** navigateTo（可选）：发起前先从主分支的这个条目 fork 出新分支（null = 新建空分支，收尾批 E1）——编辑重发 /
   *  重新生成用。放在运行请求里而不是单独的接口，是为了让导航发生在会话锁之内、accept 之前：
   *  预检（归档 / API Key / 并发）失败时树不会被动过（第二部分评审 I1 / I2）。 */
  | ({
      kind: "prompt";
      text: string;
      navigateTo?: string | null;
      /** 随消息上传的任意文件（base64）；runWithHarness 存盘后换成 uploads */
      files?: RunFile[];
    } & RunAttachments)
  | ({
      kind: "skill";
      name: string;
      additionalInstructions?: string;
      /** 临时使用的技能（没绑定在 Agent 上、发送人看得到）：只对这次运行生效，runWithHarness 校验后填写 */
      adHoc?: { id: string; name: string };
    } & RunAttachments)
  | ({ kind: "template"; name: string; args?: string[] } & RunAttachments)
) & {
  /** 这一条消息的推理深度（覆盖 Agent 的设置）；runWithHarness 换算成实际生效值写回这里 */
  reasoningLevel?: ReasoningLevel;
  /** 发送人的界面语言：判断不出这条消息的语言（只有数字、只发了附件）时，回复语言提醒按它写 */
  locale?: Locale;
  /** 发送人的时区（IANA 名）：系统提示词里「今天」按它算 */
  timeZone?: string;
};

/**
 * 这次运行实际生效的推理深度：只有模型连接声明支持推理（demo 不算）时才有意义，否则恒为 off；
 * 消息里指定了就用它，没指定用 Agent 的设置（与 streamOptionsFor 的规则一致）。
 */
export function effectiveReasoningLevel(
  provider: { data: { supportsReasoning?: boolean } } | null | undefined,
  cfg: { providerId: string; reasoningLevel?: ReasoningLevel },
  override?: ReasoningLevel,
): ReasoningLevel {
  if (cfg.providerId === "demo" || !provider?.data.supportsReasoning) return "off";
  return override ?? cfg.reasoningLevel ?? "off";
}

/** 运行开始前最多等沙箱多久（热沙箱来得及；冷启动不等，后台继续打开） */
const sandboxPrepWaitMs = () => Math.max(0, Number(process.env.SANDBOX_PREP_WAIT_MS ?? 1500) || 0);

/** 随 prompt 一起发给模型的图片（spec §4 Phase 8）：base64 正文 + MIME。存在会话正文里，不另建对象存储。 */
export type RunImage = { data: string; mimeType: string };
export const IMAGE_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
export const IMAGE_MAX_COUNT = 4;
export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const IMAGE_MAX_TOTAL_BYTES = 12 * 1024 * 1024;

/** base64 解码后的字节数（不真的解码） */
const base64Bytes = (b64: string) => Math.floor((b64.replace(/=+$/, "").length * 3) / 4);

/** 图片校验：数量、类型白名单、单张与合计大小；provider 必须声明支持图片（demo 除外）。 */
export function validateRunImages(images: RunImage[] | undefined, providerSupportsImages: boolean): void {
  if (!images?.length) return;
  if (!providerSupportsImages) fail(400, "当前模型连接未声明支持图片输入，请在模型连接里勾选「支持图片输入」");
  if (images.length > IMAGE_MAX_COUNT) fail(400, "一次最多 {n} 张图片", { n: IMAGE_MAX_COUNT });
  let total = 0;
  for (const img of images) {
    if (!IMAGE_MIME_TYPES.has(img.mimeType)) fail(400, "不支持的图片类型：{type}（支持 png / jpeg / webp / gif）", { type: img.mimeType });
    if (typeof img.data !== "string" || !img.data) fail(400, "图片内容为空");
    const bytes = base64Bytes(img.data);
    if (bytes > IMAGE_MAX_BYTES) fail(400, "单张图片不能超过 {mb} MB", { mb: IMAGE_MAX_BYTES / 1024 / 1024 });
    total += bytes;
  }
  if (total > IMAGE_MAX_TOTAL_BYTES) fail(400, "图片合计不能超过 {mb} MB", { mb: IMAGE_MAX_TOTAL_BYTES / 1024 / 1024 });
}

export function normalizeRunRequest(input: string | RunRequest): RunRequest {
  return typeof input === "string" ? { kind: "prompt", text: input } : input;
}

/** 给会话标题、日志用的一句话概括。 */
export function runRequestSummary(req: RunRequest): string {
  if (req.kind === "prompt") return stripMentionBlock(req.text).text;
  if (req.kind === "skill") {
    const extra = req.additionalInstructions ? stripMentionBlock(req.additionalInstructions).text.trim() : "";
    return `/${req.name}${extra ? " " + extra : ""}`;
  }
  return `/${req.name}${req.args?.length ? " " + req.args.join(" ") : ""}`;
}

function toOperationRequest(req: RunRequest, runId: string): OperationRequest {
  switch (req.kind) {
    case "prompt":
      return req.images?.length
        ? { kind: "prompt", operationId: runId, prompt: req.text, images: req.images.map((i) => ({ type: "image" as const, data: i.data, mimeType: i.mimeType })) }
        : { kind: "prompt", operationId: runId, prompt: req.text };
    case "skill":
      return {
        kind: "skill",
        operationId: runId,
        name: req.name,
        ...(req.additionalInstructions ? { additionalInstructions: req.additionalInstructions } : {}),
      };
    case "template":
      return { kind: "prompt_template", operationId: runId, name: req.name, ...(req.args ? { args: req.args } : {}) };
  }
}

async function acceptPromptWithLaneBusyRecovery(
  lane: AgentLane,
  runId: string,
  request: RunRequest,
  settle: () => Promise<unknown>,
  // 带 runId 值的 Context（server/engine/run-context.ts）：harness 的 toolContext /
  // systemPrompt 函数按它反查这次运行；传 BACKGROUND_CONTEXT 会让第二次运行退回到
  // 构造期（第一次运行）的 toolContext，工具事件全记到旧 runId 上。
  context: ChordContext,
): Promise<Awaited<ReturnType<AgentLane["accept"]>>> {
  const admission = await lane.accept(
    toOperationRequest(request, runId),
    context,
  );
  if (admission.ok || admission.error._tag !== "LaneBusy") return admission;
  try {
    await settle();
  } catch (e) {
    // 收尾本身失败：交给下面的重试 accept 判定——仍是 LaneBusy 时调用方给出
    // 一句人话，而不是把内部错误甩给用户。
    console.warn(
      "[wiring] 落定陈旧操作失败：" + (e instanceof Error ? e.message : String(e)),
    );
  }
  return lane.accept(
    toOperationRequest(request, runId),
    context,
  );
}

/**
 * cancel 对新旧运行时的分发，模式与上面的 decideKumiAction 完全一致：
 * `liveRuns.has(runId)` 足以分辨这个 runId 属于哪一套运行时（两者的 runId 互斥，
 * 理由见 decideKumiAction 的注释）。
 *
 * harness 分支：调用 `AgentLane.requestAbort(runId, ctx)`——库内部经
 * `drive.gate.signal` 一路传导到具体的 provider fetch 的 AbortSignal（已用
 * pi-agent-core dist/harness/runtime/drive/generation.js:133-137 的源码核实），
 * 与旧运行时 `AbortController.abort()` 中断网络请求的效果等价，是同一层级的取消
 * 原语。不 await 它落定（镜像旧 cancelRun 的"发信号就返回"语义）——真正让
 * driveKumiRun 里那次 `lane.drive()` 落定的是它自己内部的 await，不是这里。
 *
 * 切换前最后一批修复·第四轮·问题 1/2：这里不能只调 `lane.requestAbort()`，
 * 必须换成 `abortRunCascade()`（./concurrency）——原因两条：(a) 如果这次运行
 * 正卡在等待人工审批，`requestAbort` 单独发出去毫无作用（gate.admit() 只在调用
 * 发起那一刻做同步检查，不会去 race 一个已经在途、卡在裸 Promise 里的审批
 * 等待，见 approval.ts 的 releasePendingWaits 注释），必须同时强制拒绝
 * 该 runId 名下所有待决审批；(b) 如果这次运行卡在 call_agent 派生的子运行上，
 * 子运行用的是 tools.ts 自建的另一个独立 AgentLane，只对父运行的 lane 调用
 * requestAbort 完全触达不到它，子运行会变成孤儿、永久占用并发槽位。
 * abortRunCascade 把这两件事、以及对多层委派子孙的递归都做了。
 *
 * 镜像旧 cancelRun 的容错策略：找不到对应运行（已经跑完/这次进程从未跑过这个
 * runId 的 harness 运行）时静默返回 {ok:true}，不报错——"停止一个可能已经结束的
 * 运行"是幂等语义，不是存在性校验（存在性由 ownRun 负责，找不到运行本身会在那里
 * fail(404)）。
 */
export async function cancelKumiRun(ctx: Context, runId: string) {
  const run = await ownRun(ctx, runId);
  requireRun(ctx);
  // 不能只看 harnessRunLanes：lane 登记之前到达的取消曾经在这里被静默丢弃——
  // 接口照样返回 ok，运行却一路跑到 completed（这就是限制 H 的真正根因，不是
  // "流上没有检查点"）。现在只要运行还在途就记下原因，lane 已在就立即级联中止，
  // 还没有 lane 的由 driveKumiRun 读到原因后处理。
  if (harnessTopLevelRuns.has(run.id)) {
    harnessCancelReasons.set(run.id, "用户停止了运行");
    if (harnessRunLanes.has(run.id)) abortRunCascade(run.id);
    void recordHandledCommand(ctx, run.id, { kind: "cancel" }, { ok: true });
    return { ok: true };
  }
  // 运行不在本实例，但库里仍在途：由驱动它的实例在轮询里执行（Phase 10 命令跨实例）
  if (run.status === "running" || run.status === "awaiting_approval") {
    await enqueueRunCommand(ctx, run.id, { kind: "cancel" });
    return { ok: true, queued: true };
  }
  return { ok: true };
}

/**
 * steer 对新旧运行时的分发，同样支持 steer/followUp 两种模式。
 *
 * 语义核对（旧实现 server/runtime.ts:420-435）：旧运行时的 `Agent.steer`/
 * `Agent.followUp` 与 AgentLane 的 `steer`/`followUp` 是同名同义的方法——两者
 * 都是"把一条消息塞进当前运行的待处理队列"：steer 尝试在当前轮次的下一个可打断点
 * 插入（能否立即打断取决于 steeringMode，本仓库 createHarness 未覆盖这个选项，
 * 使用库默认值 "all"，即歧义最小的"总是接受"策略），followUp 排到当前轮次结束
 * 之后。两种模式在 Harness 下都有名字、语义都对应的方法，不存在"某种模式没有
 * 对应机制"的情况，不需要退化实现。
 *
 * 运行已结束（harnessRunLanes 里查不到）时 fail(409)——镜像旧 steerRun 的
 * `if (!live?.agent) fail(409, "这个运行已经结束，无法继续插话")`：旧实现要求
 * `live.agent` 存在（这个 runId 还在本进程飞行中），harnessRunLanes 里存在一条
 * 记录同样意味着"这个 runId 的 driveKumiRun 还没跑到 finally 清理这一步"，是
 * 对等的存在性判定。
 */
export type SteerMode = "steer" | "followUp" | "nextRun";

export async function steerKumiRun(
  ctx: Context,
  runId: string,
  input: string,
  mode: SteerMode,
  uploadIds?: string[],
) {
  const run = await ownRun(ctx, runId);
  requireRun(ctx);
  const lane = harnessRunLanes.get(run.id);
  // 运行中加的附件随插话发出（走查 11 S7）：附件清单块拼在插话正文后面（与发消息同一种块，前端照样剥成附件）；
  // 插话成功后再认领（去掉待发送），插话失败附件仍留在输入框
  const uploads = uploadIds?.length ? await peekPendingUploads(ctx, run.sessionId, uploadIds) : [];
  if (uploads.length) input = `${input}\n\n${await attachmentsBlock(ctx, run.sessionId, uploads, {})}`;
  const claim = async () => {
    if (uploads.length) await claimUploads(ctx, run.sessionId, uploads.map((u) => u.id));
  };
  const cmd = { kind: "steer", input, mode } as const;
  if (!lane) {
    // 运行不在本实例：库里仍在途就写命令行交给驱动实例，等一小会儿拿结果（Phase 10）
    if (run.status !== "running" && run.status !== "awaiting_approval") fail(409, "这个运行已经结束，无法继续插话");
    const cid = await enqueueRunCommand(ctx, run.id, cmd);
    const remote = await waitForCommandResult(cid);
    if (!remote) {
      await claim();
      return { ok: true as const, mode, queued: true as const };
    }
    if (!remote.ok) fail(409, remote.source ?? remote.error, remote.params);
    await claim();
    return { ok: true as const, mode, entryId: remote.entryId };
  }
  // 三种队列都是 harness 原生能力：steer 在当前轮的下一个可打断点插入；followUp 排到本次
  // 运行收尾之后、同一次运行里继续；nextRun 等本次运行彻底结束后作为新一轮开始。
  const result = await applyRunCommand(ctx, run.id, lane, cmd);
  void recordHandledCommand(ctx, run.id, cmd, result);
  if (!result.ok) fail(409, result.source ?? result.error, result.params);
  await claim();
  return { ok: true as const, mode, entryId: result.entryId };
}

/** 取消一条还没被消费的排队项（steer / followUp / nextRun 都行）。已消费返回
 * already_consumed、找不到返回 not_found——两者都不是错误，前端据 kind 提示即可。 */
export async function cancelQueuedKumiRun(
  ctx: Context,
  runId: string,
  entryId: string,
): Promise<{ ok: true; kind: "cancelled" | "already_consumed" | "not_found" }> {
  const run = await ownRun(ctx, runId);
  requireRun(ctx);
  const lane = harnessRunLanes.get(run.id);
  const cmd = { kind: "cancelQueued", entryId } as const;
  if (!lane) {
    if (run.status !== "running" && run.status !== "awaiting_approval") fail(409, "这个运行已经结束，队列已清空");
    const cid = await enqueueRunCommand(ctx, run.id, cmd);
    const remote = await waitForCommandResult(cid);
    if (!remote) return { ok: true, kind: "not_found" };
    if (!remote.ok) fail(409, remote.source ?? remote.error, remote.params);
    return { ok: true, kind: (remote.kind as "cancelled" | "already_consumed" | "not_found") ?? "not_found" };
  }
  const result = await applyRunCommand(ctx, run.id, lane, cmd);
  void recordHandledCommand(ctx, run.id, cmd, result);
  if (!result.ok) fail(409, result.source ?? result.error, result.params);
  return { ok: true, kind: (result.kind as "cancelled" | "already_consumed" | "not_found") ?? "not_found" };
}

/**
 * 临时使用的技能（输入框 `/` 里「其他技能」）：按名字在发送人**本人**有查看权限的技能里找（不用运行内部的 trusted，
 * 那会跳过权限检查）。内置技能不算——它们只按 Agent 的开关提供（builtin-skills.ts）。
 */
async function findAdHocSkill(sender: Context, name: string): Promise<{ id: string; name: string } | undefined> {
  const rows = await listAssets({ ...sender, trusted: false, system: false }, { kinds: ["skill"], q: name, withData: true });
  return rows.find((r) => r.name === name && !isBuiltinSkill({ name: r.name, data: r.data }));
}

/**
 * 发起一次运行：完成全部"必须在 HTTP 响应前就确定"的同步校验与占位后立即返回
 * `{ runId, status: "running" }`，真正的模型对话在 driveKumiRun() 里后台跑
 * （见文件头关于接口语义的注释）。与 createRun（server/runtime.ts:374）逐条对齐
 * 的五件事：
 *   1. requireEdit(ctx) 鉴权。
 *   2. 归档检查：会话已归档时拒绝。
 *   3. 非 demo provider 时的 API Key 预检——在建 run 行之前就拦住，避免产生一个
 *      注定失败的运行。
 *   4. 全局并发上限：旧运行时的 liveRuns、新运行时顶层运行与 call_agent 派生的
 *      子运行（server/engine/tools.ts）三者合计不超过 MAX_CONCURRENT_RUNS（见
 *      ./concurrency）——三方共享同一个资源上限，不能因为切到新运行时、或因为是
 *      子运行而不是顶层运行，就让这个上限形同虚设。
 *   5. 会话级互斥：与建 run 行在同一个事务里原子占用 `sessions.activeRun`
 *      （`WHERE activeRun IS NULL` 保证并发安全），运行结束时释放（见
 *      driveKumiRun 结尾）。
 *
 * runId 在这个事务里就已经写入 runs 表，随后原样作为 operationId 传给
 * `lane.accept`/`lane.drive`（前置项 1）——次序不能反，否则 actions 表的外键仍会
 * 失败。
 */
export async function runWithHarness(
  ctx: Context,
  agentId: string,
  sessionId: string,
  input: string | RunRequest,
): Promise<{ runId: string; status: string }> {
  requireRun(ctx);
  requireAgentScope(ctx, agentId);
  assertAcceptingRuns();
  // 浅拷贝：下面会改写 request（点名块、附件、临时技能），不动调用方的对象
  let request = { ...normalizeRunRequest(input) } as RunRequest;
  const session = await ownSession(ctx, sessionId, "edit");
  if (session.archived) fail(409, "请先取消归档再继续会话");
  // 会话里 @ 点名（docs/superpowers/specs/2026-10-08-at-agent-design.md）：agentId 不是会话的主 Agent = 这一条由它回答。
  // 会话归属不变；按发送人的权限校验能不能点名（server/engine/mention.ts）。
  const mainAgentId = session.agentId;
  const mentioned = agentId !== mainAgentId;
  // 运行者要能看到这个 Agent（资产权限）；之后按 Agent 的配置加载它引用的技能、工具、模型连接、子 Agent、记忆，
  // 不再逐个校验运行者的权限——分享出去的 Agent 才能正常运行（内容类资产照常检查，server/assets/repo.ts）
  const loadedAgent = mentioned ? await assertMentionable(ctx, session, agentId) : ((await resource(ctx, agentId, "agent")) as Resource<AgentConfig>);
  // 主助手 Kumi（单一主助手设计 §3.1）：按发起人的权限算出这次运行的有效配置，作为 agent.data 传下去（runs.snapshot 存的就是它）。
  // API Key 默认不含 Kumi：要在 Key 的 Agent 范围里显式勾选（设计 §3.6）；Kumi 会话不能是 Solo（写操作每次确认）
  let resolved = loadedAgent;
  if (!mentioned && isKumi(loadedAgent)) {
    if (ctx.apiKeyId && !ctx.agentScope?.includes(loadedAgent.id)) fail(403, "这个 API Key 没有勾选 Kumi");
    if ((session as { approvalMode?: string | null }).approvalMode === "solo") fail(400, "Kumi 的写操作每次都要确认，不能用全自动");
    resolved = { ...loadedAgent, data: await resolveKumiConfig(ctx, loadedAgent) };
  }
  // 自动规则建的会话（本体 P1 N6，无人值守）：轮数取 min(Agent, 20)、超时取 min(Agent, 10 分钟)
  const agent = (session as { kind?: string }).kind === "automation" ? automationCapped(resolved) : resolved;
  /** 发送人本人的权限（临时技能是否看得到、审计记谁） */
  const senderCtx = ctx;
  ctx = { ...ctx, trusted: true };
  const cfg = agent.data;
  // skill / template 在建 run 行之前预检：harness 的 accept 也会以 UnknownSkill /
  // UnknownTemplate 拒绝，但那时运行行已经建好、会留下一次 failed 运行。
  if (request.kind === "skill") {
    let bound = false;
    for (const sid of cfg.skillIds || []) {
      try {
        const sk = await resource(ctx, sid, "skill");
        if (sk.name === request.name) bound = true;
      } catch {
        /* 失效绑定跳过 */
      }
    }
    // 内置技能（app-creator / skill-creator）不进 skillIds：提供条件满足就能直接用斜杠命令运行
    if (!bound && !(await builtinNamesFor(ctx, cfg)).includes(request.name)) {
      // 临时使用：发送人看得到的其他技能（内置技能不算，仍按上面的开关规则），只对这次运行生效
      const adHoc = await findAdHocSkill(senderCtx, request.name);
      if (!adHoc) fail(404, "没有这个技能，或你没有查看权限：{name}", { name: request.name });
      request.adHoc = { id: adHoc!.id, name: adHoc!.name };
    }
  }
  if (request.kind === "template") {
    const tplName = request.name;
    const tpl = promptTemplatesFor(cfg).find((t) => t.name === tplName);
    if (!tpl) fail(404, "没有这个模板「{name}」", { name: tplName });
    // 模板带了附件、@ 引用或点名：在这里展开成普通消息（与 harness 的 $1 / $ARGUMENTS 替换同一份实现），
    // 附件、引用、点名块按普通消息的流程处理；不带时仍走 harness 的模板操作
    if (request.uploadIds?.length || request.referenceIds?.length || mentioned) {
      const { name: _n, args, kind: _k, ...rest } = request;
      request = { ...rest, kind: "prompt", text: formatPromptTemplateInvocation(tpl!, args ?? []) };
    }
  }
  // 点名块（shared/mention.ts）：被点名时写在这一条的开头，模型据此知道「这一条由谁回答」；用户自己打的同名标签一律先清掉
  if (request.kind === "prompt") request = { ...request, text: mentioned ? withMention(request.text, agent) : scrubMentions(request.text) };
  else if (request.kind === "skill" && (mentioned || request.additionalInstructions))
    request = { ...request, additionalInstructions: mentioned ? withMention(request.additionalInstructions ?? "", agent).trimEnd() : scrubMentions(request.additionalInstructions!) };
  // 会话里 @ 的资产：用发送人的权限逐个校验（看不到的拒绝，不建运行）
  const referenced = request.kind !== "template" && request.referenceIds?.length ? await resolveReferences(ctx, request.referenceIds) : [];
  /** 附件里能作为图片内容发给模型的个数（连接支持图片时；保存 / 认领后据此标出是哪几个） */
  let attachedImageSlots = 0;
  const runFiles = request.kind === "prompt" ? request.files : undefined;
  if (request.kind !== "template" && (request.images?.length || runFiles?.length || request.uploadIds?.length)) {
    const supports =
      cfg.providerId === "demo" || providerSupportsImages(await resource(ctx, cfg.providerId, "provider"), cfg.model);
    validateRunImages(request.images, supports);
    validateRunFiles(runFiles);
    if (runFiles?.length && request.uploadIds?.length) fail(400, "files 与 attachments 只能选一种");
    const pending = request.uploadIds?.length ? await peekPendingUploads(ctx, sessionId, request.uploadIds) : [];
    // 附件里的图片：连接支持图片时另作为图片块直接发给模型（数量 / 大小在图片上限内的才算），不必等沙箱；
    // 不支持时只当普通文件
    if (supports) {
      const room = Math.max(0, IMAGE_MAX_COUNT - (request.images?.length ?? 0));
      const extra: RunImage[] = [];
      for (const f of runFiles ?? [])
        if (extra.length < room && IMAGE_MIME_TYPES.has(f.mimeType) && base64Bytes(f.data) <= IMAGE_MAX_BYTES) extra.push({ data: f.data, mimeType: f.mimeType });
      const seen: string[] = [];
      for (const u of pending)
        if (seen.length < room && IMAGE_MIME_TYPES.has(u.mimeType) && u.size <= IMAGE_MAX_BYTES) {
          extra.push({ data: (await readUpload(ctx, sessionId, u.id)).bytes.toString("base64"), mimeType: u.mimeType });
          seen.push(u.id);
        }
      attachedImageSlots = extra.length;
      if (seen.length) request.imageUploadIds = seen;
      const images = [...(request.images ?? []), ...extra];
      if (images.length) request.images = images;
    }
  }
  if (request.kind !== "template" && referenced.length) {
    const supports = cfg.providerId === "demo" || providerSupportsImages(await resource(ctx, cfg.providerId, "provider"), cfg.model);
    request.references = referenced;
    request.supportsImages = supports;
    // 引用的图片文件：连接支持图片时作为图片内容发给模型（与附件里的图片共用张数上限）
    if (supports) {
      const images = [...(request.images ?? [])];
      const seen: string[] = [];
      for (const a of referenced)
        if (images.length < IMAGE_MAX_COUNT && isImageReference(a) && referenceSize(a) <= IMAGE_MAX_BYTES) {
          images.push(await referenceImage(ctx, a));
          seen.push(a.id);
        }
      if (seen.length) {
        request.images = images;
        request.imageReferenceIds = seen;
      }
    }
  }
  const provider = cfg.providerId !== "demo" ? await resource(ctx, cfg.providerId, "provider") : null;
  // 必须 await：resourceSecret 是 async，漏掉的话 Promise 恒为 truthy，这道预检永不触发
  // Kumi 模型（计费 B1）的 Key 在平台，不在连接上
  if (provider && provider.data?.protocol !== "kumi" && !(await resourceSecret(ctx, provider.id))) fail(400, "这个模型连接还没有设置 API Key");
  // 积分（计费 B3，设计 3.4）：Kumi 模型在写 runs 行之前检查档位、暂停、逾期与余额，不允许时 402 原样抛给调用方
  // （会话发送接口、API Key、应用调 Agent 都带着 code 返回）。自带 Key 不拦
  await canStartWithProvider(ctx, provider, cfg.model);
  // 这次运行实际生效的推理深度（消息里指定的只覆盖这一次；driveKumiRun 据此对齐 lane 的设置）
  request.reasoningLevel = effectiveReasoningLevel(provider, cfg, request.reasoningLevel);
  // ↓ 从并发检查到预留槽位必须在同一个同步区间内完成（spec §6.3 第三类）：上限是
  // 纯内存聚合判断（harnessRuns.size），数据库约束表达不了。下面的建行事务是让出
  // 点，若等它提交后才登记，并发请求会同时读到旧的 totalRunCount 双双通过、静默
  // 超限。所以检查通过后立刻写入占位，事务提交后再换成真正的驱动 Promise。
  if (totalRunCount() >= MAX_CONCURRENT_RUNS) {
    inc("runs_rejected_total", { reason: "instance_limit" });
    throw new ApiError(429, msg("当前运行数量已达上限，请稍后重试"), { retryAfter: 5 });
  }
  if (workspaceRunCount(ctx.workspaceId) >= MAX_RUNS_PER_WORKSPACE) {
    inc("runs_rejected_total", { reason: "workspace_limit" });
    throw new ApiError(429, msg("这个工作空间同时运行的任务已达上限（{n} 个），请等当前任务结束后再试"), { retryAfter: 5, params: { n: MAX_RUNS_PER_WORKSPACE } });
  }
  const runId = id("run");
  // 附件存盘（预检都过了才落盘；base64 不再随请求对象在内存里流转）。存盘是让出点，但不影响上面的
  // 并发判断——下面的占位在同一个同步区间里重新检查上限。
  if (request.kind === "prompt" && request.files?.length) {
    const { files, ...rest } = request;
    const uploads = await saveUploads(ctx, sessionId, files);
    Object.assign(request, rest, { uploads });
    delete (request as { files?: RunFile[] }).files;
    if (attachedImageSlots)
      request.imageUploadIds = uploads.filter((u) => IMAGE_MIME_TYPES.has(u.mimeType) && u.size <= IMAGE_MAX_BYTES).slice(0, attachedImageSlots).map((u) => u.id);
    if (totalRunCount() >= MAX_CONCURRENT_RUNS) throw new ApiError(429, msg("当前运行数量已达上限，请稍后重试"), { retryAfter: 5 });
    if (workspaceRunCount(ctx.workspaceId) >= MAX_RUNS_PER_WORKSPACE)
      throw new ApiError(429, msg("这个工作空间同时运行的任务已达上限（{n} 个），请等当前任务结束后再试"), { retryAfter: 5, params: { n: MAX_RUNS_PER_WORKSPACE } });
  }
  // 占位是 deferred Promise（与 tools.ts call_agent 的先例一致），不是特殊值：
  // whenRunSettles / drainHarnessRuns 在占位期间拿到它都会正确等待，它在运行落定
  // 或预留失败时 resolve。
  let resolveReserved: () => void = () => {};
  harnessRuns.set(
    runId,
    new Promise<void>((resolve) => {
      resolveReserved = resolve;
    }),
  );
  // 与占位同一 tick 登记为在途顶层运行：事务提交后、驱动开始前到达的取消靠这张表
  // 认出来并记下原因（限制 H 的修复，584fa91）；若等事务提交后才登记，恰好落在
  // 那个间隙里的取消会被静默丢弃。
  harnessTopLevelRuns.add(runId);
  runWorkspaces.set(runId, ctx.workspaceId);
  // ↑ 以上不得有 await
  const release = () => {
    harnessRuns.delete(runId);
    runAbortControllers.delete(runId);
    runWorkspaces.delete(runId);
    harnessTopLevelRuns.delete(runId);
    // driveKumiRun 的 finally 已经删过一次；这里兜住在那之后、收尾落库期间
    // 到达的取消重新写入的那一条，否则会永久留在表里。
    harnessCancelReasons.delete(runId);
    resolveReserved();
  };

  // 会话互斥的唯一防线（spec §6.3）：一条带 `activeRun IS NULL` 条件的 UPDATE，
  // 以受影响行数裁决谁抢到会话；与 runs 的 INSERT 在同一事务里，抢到了但 INSERT
  // 失败时占位一并回滚。不能拆成"先查再改"——那是 check-then-act。
  // IsNull()：TypeORM 1.x 拒绝 where 对象里的 null。
  // 预留必须在每条失败路径上释放（409、写库失败），否则槽位泄漏。
  try {
    await transaction(async () => {
      const changed = await repo(Sessions).update(
        { id: sessionId, workspaceId: ctx.workspaceId, activeRun: IsNull() },
        // lastPreview：最后一次提问（会话列表与搜索用，规模化审查 S-10）
        { activeRun: runId, updatedAt: now(), lastPreview: runRequestSummary(request).replace(/\s+/g, " ").trim().slice(0, 200) || null },
      );
      if (!changed.affected)
        fail(409, "这个会话正在运行，请等待完成或停止当前任务");
      await repo(Runs).insert({
        id: runId,
        workspaceId: ctx.workspaceId,
        sessionId,
        status: "running",
        mode: cfg.providerId === "demo" ? "demo" : "live",
        snapshot: JSON.stringify(agent),
        inputTokens: 0,
        outputTokens: 0,
        turns: 0,
        toolCalls: 0,
        error: null,
        createdAt: now(),
        finishedAt: null,
        // Phase 10：驱动实例与心跳（server/engine/instance.ts）
        instanceId: INSTANCE_ID,
        heartbeatAt: now(),
        // 这次运行实际回答的 Agent（被点名时不是会话的主 Agent）；按 Agent 的统计、评估都按这一列算
        agentId: agent.id,
      });
    });
  } catch (e) {
    release();
    throw e;
  }
  // 发起人看着这次运行开始：已读点推到现在（运行状态的未读只算这之后结束的运行）。失败不挡运行
  await markSessionRead(senderCtx, sessionId).catch((e) => console.warn("[wiring] 标记已读失败：" + (e instanceof Error ? e.message : String(e))));

  // 临时使用技能留痕（操作审计；运行事件见 driveKumiRun 的 run_started）
  if (request.kind === "skill" && request.adHoc)
    await audit(senderCtx, "skill.adhoc", request.adHoc.id, { sessionId, runId, agentId: agent.id, name: request.adHoc.name });
  // 点名留痕（§3.7）：会话内容流向另一个 Agent（及其工具）的唯一入口
  if (mentioned) await audit(senderCtx, "agent.mention", agent.id, { sessionId, runId, mainAgentId, name: agent.name });

  const driving = driveKumiRun(ctx, runId, sessionId, agent, request, mainAgentId).finally(
    release,
  );
  // 用真正的驱动 Promise 替换占位；此前已拿到占位的等待方由 release 一并放行。
  harnessRuns.set(runId, driving);

  return { runId, status: "running" };
}

/**
 * 恢复批 V1（durable 轨道）：接着跑一次重启 / 实例失联前没跑完的运行（server/engine/recovery.ts resumeDurableRuns 调用）。
 * 顺序：先拿到会话所有权（宿主 open，暂不调度）→ 条件认领运行行（还在途；接管时要求心跳仍过期）→ 占并发槽位 → driveKumiRun
 * 以 resume 方式驱动（登记好运行之后才 harness.resume()）。不检查并发上限：这些运行早就被接受过。
 *   resumed：已接着跑；busy：别的实例持有这个会话 / 已认领这次运行（不动它）；gone：会话或运行已不在，接不上。
 */
export async function resumeKumiRun(
  ctx: Context,
  row: { id: string; sessionId: string },
  why: "restart" | "takeover",
  opts: { staleBefore?: number } = {},
): Promise<"resumed" | "busy" | "gone"> {
  const runId = row.id;
  if (harnessRuns.has(runId)) return "busy";
  const run = await repo(Runs).findOne({ where: { id: runId, workspaceId: ctx.workspaceId }, select: { id: true, sessionId: true, status: true, snapshot: true } });
  const session = await repo(Sessions).findOne({ where: { id: row.sessionId, workspaceId: ctx.workspaceId }, select: { id: true, agentId: true, activeRun: true } });
  if (!run || !session || !RUNNING_STATUSES.includes(run.status)) return "gone";
  // 会话锁：这次运行仍占着（或已被释放、没人占）才接着跑；被别的运行占了说明会话已经往下走了
  if (session.activeRun && session.activeRun !== runId) return "gone";
  const { kumiHost } = await import("./durable/kumi-run.ts");
  const { SessionBusyError } = await import("./durable/host.ts");
  try {
    await kumiHost().open({ workspaceId: ctx.workspaceId, sessionId: row.sessionId }, { resume: false });
  } catch (e) {
    if (e instanceof SessionBusyError) return "busy";
    throw e;
  }
  const claimed = await repo(Runs).update(
    { id: runId, status: In(RUNNING_STATUSES), ...(opts.staleBefore ? { heartbeatAt: LessThan(opts.staleBefore) } : {}) },
    { instanceId: INSTANCE_ID, heartbeatAt: now() },
  );
  if (!claimed.affected) {
    await closeDurableSession(row.sessionId).catch(() => undefined);
    return "busy";
  }
  if (!session.activeRun) await repo(Sessions).update({ id: row.sessionId, activeRun: IsNull() }, { activeRun: runId });
  let agent: Resource<AgentConfig>;
  try {
    agent = JSON.parse(run.snapshot) as Resource<AgentConfig>;
  } catch {
    agent = (await resource(ctx, session.agentId, "agent")) as Resource<AgentConfig>;
  }
  let resolveReserved: () => void = () => {};
  harnessRuns.set(runId, new Promise<void>((r) => (resolveReserved = r)));
  harnessTopLevelRuns.add(runId);
  runWorkspaces.set(runId, ctx.workspaceId);
  const release = () => {
    harnessRuns.delete(runId);
    runAbortControllers.delete(runId);
    runWorkspaces.delete(runId);
    harnessTopLevelRuns.delete(runId);
    harnessCancelReasons.delete(runId);
    resolveReserved();
  };
  const { RESUMED_NOTICE, TAKEOVER_NOTICE } = await import("./recovery");
  const notice = why === "takeover" ? TAKEOVER_NOTICE : RESUMED_NOTICE;
  const driving = driveKumiRun(ctx, runId, row.sessionId, agent, { kind: "prompt", text: "" }, session.agentId, { notice }).finally(release);
  harnessRuns.set(runId, driving);
  return "resumed";
}

/** 自动规则会话里的运行上限（设计 §4.5）：轮数 ≤ RULE_AGENT_MAX_TURNS、超时 ≤ RULE_AGENT_TIMEOUT_MS；Agent 自己的更小就用 Agent 的 */
function automationCapped(a: Resource<AgentConfig>): Resource<AgentConfig> {
  const turns = Number(a.data.maxTurns) > 0 ? Math.min(Number(a.data.maxTurns), RULE_AGENT_MAX_TURNS) : RULE_AGENT_MAX_TURNS;
  const capS = RULE_AGENT_TIMEOUT_MS / 1000;
  const secs = Number(a.data.timeoutSeconds) > 0 ? Math.min(Number(a.data.timeoutSeconds), capS) : capS;
  return { ...a, data: { ...a.data, maxTurns: turns, timeoutSeconds: secs } };
}

/**
 * 真正驱动一次运行到底：编译工具、构造 harness、用固定的 operationId=runId
 * 接受并驱动这一轮 prompt，无论成功/失败/中途抛出异常，都在 finally 里关闭这次
 * 运行建立的全部 MCP 连接，最后把结果落库、发 run_finished、释放会话互斥锁。
 *
 * 这个函数自己不对外抛错——这是本函数返回的 Promise 永不 reject 的硬约束，不是
 * 顺带效果：runWithHarness 不 await 这个函数，只是把它的 Promise 挂进
 * harnessRuns，生产环境 server/api.ts 也不会 await，一旦这里 reject 就是一次无人
 * 捕获的 unhandledRejection（Node 现代版本默认会让整个进程崩溃）。主体部分的
 * 异常都被最外层 catch 住转成 `runs.status='failed'` 并记录错误文案；尾部落库/
 * 释放会话锁/发 run_finished 那几行同样可能抛出（本地同步 SQLite 写入失败、或
 * emit() 内部异常），因此单独包了一层 try/catch，出错时只 console.error，不让
 * 异常带着这个函数的 Promise 一起 reject（见该段落自己的注释）。
 */

async function driveKumiRun(
  ctx: Context,
  runId: string,
  sessionId: string,
  agent: Resource<AgentConfig>,
  request: RunRequest,
  /** 会话的主 Agent（sessions.agentId）；与 agent 不同 = 这次是被 @ 点名的 */
  mainAgentId: string = agent.id,
  /** 恢复批 V1（durable 轨道）：接着跑重启 / 接管前没跑完的这次运行（不提交新消息）；notice 是会话里的提示 */
  resume?: { notice: string },
): Promise<void> {
  const cfg = agent.data;
  const mentioned = agent.id !== mainAgentId;
  if (resume) emit(ctx, runId, "run_notice", { tone: "info", text: resume.notice });
  else emit(ctx, runId, "run_started", {
    // 发起人（恢复时按它重建权限上下文，server/engine/recovery.ts initiatorContext）
    startedBy: ctx.userId,
    ...(ctx.apiKeyId ? { apiKeyId: ctx.apiKeyId } : {}),
    runId,
    mode: cfg.providerId === "demo" ? "demo" : "live",
    agentId: agent.id,
    agentName: agent.name,
    mentioned,
    // 实际生效的推理深度（runWithHarness 已换算；内部调用方没经过时按 Agent 默认）
    reasoningLevel: request.reasoningLevel ?? "off",
    ...(request.kind === "skill" && request.adHoc ? { adHocSkill: request.adHoc } : {}),
  });

  const tc: ToolContext = {
    ctx,
    agentId: agent.id,
    runId,
    sessionId,
    // skills / mcpServers 在下面 try 里、compileAllTools 之前填充，见那里的注释
    skills: [],
    activated: new Map(),
    labels: new Map(),
    approvalPolicy: new Map(),
    depth: 0,
    chain: [agent.id],
    mcpServers: [],
    mcpConnections: [],
    // 本体工具匹配触发词用（P1 E3）：这次运行的用户输入，去掉 @ 点名块，截到 2,000 字
    userText: runRequestSummary(request).slice(0, USER_TEXT_MAX),
    // 主助手 Kumi：工具的门控与复核读这次运行的有效配置（server/engine/agent-cfg.ts agentCfgOf），不读行上的空列表
    ...(isKumi(agent) ? { effectiveCfg: cfg } : {}),
  };
  // 运行的中止信号：取消 / 超时 / 排空中止时由 abortRunCascade 触发（MCP 连接等跟随它）
  const runAbort = new AbortController();
  runAbortControllers.set(runId, runAbort);
  if (harnessCancelReasons.has(runId)) runAbort.abort();
  tc.abortSignal = runAbort.signal;

  let finalStatus = "failed";
  let finalError = "";
  /** 本实例把运行行条件收尾成终态了（别的实例已回收时为 false） */
  let settledHere = false;
  let inputTokens = 0;
  let outputTokens = 0;
  let unsubscribe: (() => void) | undefined;
  let unregisterRun: (() => void) | undefined;
  let releaseHarness: (() => void) | undefined;
  let mainLane: AgentLane | undefined;
  let runCost = 0;
  /** 计量（计费 B2）：本运行（不含子运行）的缓存读 / 写 tokens 与毫积分，收尾写进 runs */
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let runCredits = 0;
  /** 模型推理累计时长（毫秒，server/engine/events.ts 记在运行登记上），收尾写进 runs.reasoningMs */
  let reasoningMs = 0;
  /** 运行保护的摘要（server/engine/loop-guard.ts），收尾写进 runs.guard、run_finished 与审计 */
  let runGuard: RunGuard | null = null;
  let rootSpan: ReturnType<typeof openRootSpan> | undefined;
  let stopCommandPoll: (() => Promise<void>) | undefined;
  /** 会话的参与者（主 Agent + 回答过的 + 这次的，server/engine/mention.ts） */
  let participants: Resource<AgentConfig>[] = [agent];
  /** durable 轨道这次运行的结果（旧轨道为空） */
  let durableRun: DurableRunResult | undefined;
  /** 运行收尾了：后台还没打开完的沙箱打开后自己关掉 */
  let runEnded = false;

  // 问题 2 修复（切换前最后一批修复）：cfg.timeoutSeconds 在 harness 路径下此前
  // 完全没有实现——旧运行时 server/runtime.ts:506-512 有一个 setTimeout 在
  // cfg.timeoutSeconds 后强制中止运行（controller.abort() + agent.abort()），
  // harness 路径下没有对应物：一旦某次运行卡住（provider 只建立连接但永不返回
  // 数据、或单纯网络挂起），runs.status 会永远停在 "running"、
  // sessions.activeRun 永远不释放，会话被永久锁死，唯一恢复手段是重启整个服务。
  //
  // 计时器覆盖从这里开始到 lane.drive() 落定为止的整个窗口（与旧实现"从
  // executeRun 顶部就开始计时"对齐）。触发时调用与问题 3（cancel）完全同一条取消
  // 原语——AgentLane.requestAbort()，不额外发明一套"超时专用"的中止机制：
  //   - 如果这时 lane 已经建好、已经挂进 harnessRunLanes（下面 accept/drive 之前
  //     那几行），直接 requestAbort，会唤醒正在 `lane.drive()` 里等待的这次调用，
  //     使其带着 "aborted" outcome 落定（见下面 driven.value.outcome.status 的
  //     映射）。
  //   - 如果这时 lane 还没建好（compileAllTools/createHarness 阶段本身就卡住，
  //     比如某个 MCP 资源不可达）：harnessCancelReasons 里的原因会在拿到 lane 后被读到，直接跳过
  //     accept/drive（这时还没有 active operation 可以 requestAbort，发了也是
  //     no-op），避免再发起一整轮永远不会被外部信号打断的网络请求。这个分支下
  //     用户这一轮的输入不会被写进会话历史——可接受的取舍：能救回会话可用性，比
  //     "这一条消息有没有被记录"更要紧，与本文件另一处"统计数字算错是小事，会话
  //     被锁死用户完全没法用才是不可接受的"取舍一致。
  // 切换前最后一批修复·第四轮·问题 1/2：与上面 cancelKumiRun 同一处修正——
  // 单独 requestAbort 在"卡在审批等待"或"卡在 call_agent 子运行"这两种状态下
  // 都不够，必须换成 abortRunCascade（见该函数与 approval.ts
  // releasePendingWaits 的注释）。
  // 配置里没有或不合法的时间上限（老数据、内部建的 Agent）回落到默认值：NaN 会让计时器立刻触发、运行一开始就被中止
  // 评估会话（评估集任务的一条用例）用评估设置里的每条用例时限（默认 30 分钟），不用 Agent 自己的（server/evals/case-limit.ts）
  const sessionKindRow = await repo(Sessions).findOne({ where: { id: sessionId, workspaceId: ctx.workspaceId }, select: { id: true, kind: true } }).catch(() => null);
  const isEval = sessionKindRow?.kind === "eval";
  // 本体的基准问题评估（计划 M2-6）：这条用例只用评估配置里的本体回答（工具与系统提示词见 ToolContext.ontologyEval）
  if (isEval) {
    const o = await evalOntologyFor(ctx.workspaceId, sessionId).catch(() => null);
    if (o) tc.ontologyEval = o;
  }
  // 运行开始时会话的累计用量：收尾时 getStats 是整场会话的累计，减掉它才是这次运行的增量（runs.inputTokens / outputTokens）。
  // 真实模型走查 8：以前记的是累计值，页头又把各次运行加起来，显示成 5,271.8k
  // durable 轨道不碰旧会话存储（openSessionStore 会建出旧格式正文，撞 durable 的 session_meta）；用量由 driveDurableRun 前后对比
  const usageAtStart = durableRuntime() ? { input: 0, output: 0 } : await openSessionStore(ctx, sessionId)
    .then((s) => s.getStats(BACKGROUND_CONTEXT))
    .then((st) => ({ input: st.usage.input || 0, output: st.usage.output || 0 }))
    .catch(() => ({ input: 0, output: 0 }));
  const runTimeoutMs = isEval
    ? (await evalCaseTimeoutSeconds(ctx.workspaceId).catch(() => EVAL_CASE_LIMIT_MINUTES.default * 60)) * 1000
    : (Number(cfg.timeoutSeconds) > 0 ? Number(cfg.timeoutSeconds) : defaultAgent.timeoutSeconds) * 1000;
  // K-31：运行时间上限不算等人确认的时间（approvalWaitMs）——到点时先看扣掉等待后还剩多少，有剩余就顺延
  const runStartedAt = Date.now();
  const timeLeft = (extra = 0) => runTimeLeftMs({ startedAt: runStartedAt, limitMs: runTimeoutMs + extra, waitedMs: approvalWaitMs(runId), now: Date.now() });
  let timeoutTimer!: ReturnType<typeof setTimeout>;
  const armTimeout = (ms: number) => {
    timeoutTimer = setTimeout(() => {
      const left = timeLeft();
      if (left > 0) return armTimeout(left);
      // 运行保护（server/engine/loop-guard.ts）：先给模型一轮不带工具的收尾，收尾轮有自己的时间上限，到点再按原文案停止。
      // 评估运行、已有取消原因（用户停止等）、已经在收尾轮的不再进入。
      const rec = runOf(runId);
      if (rec && harnessRunLanes.has(runId) && rec.guard?.phase !== "final" && canWrapUp(rec)) return enterFinal(rec, "timeout");
      // 已经在收尾轮（轮数上限或一直重复）：收尾轮自己的时限会停它；评估运行照原上限立即停
      if (rec?.guard?.phase === "final" && !rec.noWrapUp) return;
      harnessCancelReasons.set(runId, TIME_LIMIT_REASON);
      if (harnessRunLanes.has(runId)) abortRunCascade(runId);
    }, ms);
  };
  armTimeout(runTimeoutMs);
  // 硬看门狗：中止只是信号——工具不理会中止（外部命令、没接信号的请求）时 drive 会一直等。
  // 超过上限再宽限 RUN_WATCHDOG_GRACE_MS 还没落定，就强制落定，释放会话锁与并发槽位。
  let watchdogTimer!: ReturnType<typeof setTimeout>;
  const armWatchdog = (ms: number) => {
    watchdogTimer = setTimeout(() => {
      const left = timeLeft(RUN_WATCHDOG_GRACE_MS);
      if (left > 0) return armWatchdog(left);
      if (harnessRuns.has(runId)) void forceFinishStuckRun(ctx, runId, sessionId);
    }, ms);
    watchdogTimer.unref();
  };
  armWatchdog(runTimeoutMs + RUN_WATCHDOG_GRACE_MS);

  // 限制 A：等收尾的上限。收尾卡住时让这次运行失败并保留 needsResume，而不是
  // 让这个会话之后的每条消息都无限期卡在收尾上。
  const settleWaitMs = Math.min(runTimeoutMs, SETTLE_WAIT_MS);
  const settleTimedOut = async (): Promise<never> => {
    await repo(Sessions).update(
      { id: sessionId, workspaceId: ctx.workspaceId },
      { needsResume: true },
    );
    throw new Error(
      "这个会话上一次运行的收尾还没有完成（可能是服务刚重启），请稍后重试；" +
        "如果反复出现，建议新建一个会话继续。",
    );
  };

  try {
    try {
      // 限制 A：必须在建 harness **之前**等这个会话正在进行的收尾（典型是超出
      // 启动预算、仍在后台跑的那次）。lane 状态是每个 harness 各自的内存快照，
      // 收尾结束前建好的 harness 会一直以为陈旧操作还在——见 awaitInflightSettle。
      if ((await awaitInflightSettle(ctx, sessionId, settleWaitMs)) === "timeout")
        await settleTimedOut();
      // 前置项 4 的一个具体坑（计划文档订正过）：compileAllTools(tc) 必须纳入
      // try 范围——它在建立 MCP 连接之后、harness 创建之前，放在 try 外面的话，
      // 一旦它中途抛出，已建立的连接就没人清理。
      //
      // 技能 / MCP 资源查找原先在本函数顶部同步执行（try 之外），查不到时 404
      // 会让本函数的 Promise reject——违反上面"永不 reject"的硬约束，且会话锁不
      // 释放。async 化时挪进 try：失败按普通运行失败落库，与其它异常同一条路径。
      // 技能绑定失效（资源被删、Agent 仍引用）不让整次运行失败：跳过并记日志，与
      // harness.ts 里 systemPrompt 回调的处理一致（评审 C2）。
      for (const sid of tc.ontologyEval ? [] : cfg.skillIds || []) {
        try {
          tc.skills.push((await resource(ctx, sid, "skill")) as Resource<SkillConfig>);
        } catch (e) {
          console.warn(`[wiring] 技能 ${sid} 不可用，本次运行跳过：` + (e instanceof Error ? e.message : String(e)));
        }
      }
      // 内置技能（skill-creator / app-creator）随运行带上：不进 skillIds，checkSkill 按 builtinSkillAllowed 放行
      if (!tc.ontologyEval) for (const builtin of await builtinSkillsFor(ctx, cfg)) if (!tc.skills.some((s) => s.id === builtin.id)) tc.skills.push(builtin);
      // 临时使用的技能：只加进这次运行的可用技能（harness resources、沙箱同步、load_skill 授权都从 tc.skills 来），不改 Agent 配置
      const adHoc = request.kind === "skill" ? request.adHoc : undefined;
      if (adHoc && !tc.skills.some((s) => s.id === adHoc.id)) {
        tc.skills.push((await resource(ctx, adHoc.id, "skill")) as Resource<SkillConfig>);
        tc.adHocSkillIds = new Set([adHoc.id]);
      }
      for (const mid of tc.ontologyEval ? [] : cfg.mcpIds || [])
        tc.mcpServers.push((await resource(ctx, mid, "mcp")) as Resource<McpConfig>);
      // 预先上传的附件：认领（去掉待发送标记），之后才会被同步进沙箱
      if (request.kind !== "template" && request.uploadIds?.length) {
        const { uploadIds, ...rest } = request;
        request = { ...rest, uploads: await claimUploads(ctx, sessionId, uploadIds) };
      }
      // Phase 9：开启沙箱工具的 Agent 打开这个会话的沙箱、同步技能包并 loadSkills，再把会话附件同步进 /home/user/uploads
      // （沙箱可能已被回收重建）。这一串放在后台做，不阻塞这一轮开始（冷启动的容器要十几秒）：
      //   - 只等一小会儿（SANDBOX_PREP_WAIT_MS）：热沙箱来得及，系统提示词照旧用沙箱里技能的真实路径；
      //     来不及就先开始，技能按 load_skill 方式读，附件说明写明首次用沙箱工具时放好；
      //   - 沙箱工具（及 preview_app 等）执行前等它完成（tc.sandboxReady）；
      //   - 打不开不让运行失败：工具照样编译，调用时返回 isError；用户在会话里看到一条提示。
      let sandboxPlanned = false;
      let lazySandbox = false;
      if (cfg.sandboxTools === true && !tc.ontologyEval && platformSandbox()) {
        sandboxPlanned = true;
        let loadedSkills: Skill[] | undefined;
        const openSandbox = () => (async () => {
          // 平台托管沙箱的分钟记在运行的发起者名下（与模型用量同一个人；运行登记晚于这里，记账时再取）
          const setup = await prepareSandbox(ctx, sessionId, tc.skills, runAbort.signal, { runId, userId: () => runOf(runId)?.meter?.userId });
          if (!("env" in setup)) {
            if (setup.creditsOut) tc.sandboxError = setup.error;
            console.warn(`[wiring] 运行 ${runId} 沙箱不可用：${setup.error}`);
            if (!runEnded) emit(ctx, runId, "run_notice", { text: `沙箱暂时不可用，这次运行用不了文件和命令工具：${setup.error}` });
            return;
          }
          // 运行已经结束（模型没用到沙箱）：直接关掉，服务端同 key 复用，下次运行再打开
          if (runEnded) return void (await setup.env.close().catch(() => undefined));
          tc.env = setup.env;
          loadedSkills = setup.skills;
          try {
            await syncUploadsToEnv(setup.env, ctx, sessionId);
          } catch (e) {
            console.warn(`[wiring] 运行 ${runId} 同步附件到沙箱失败：` + (e instanceof Error ? e.message : String(e)));
          }
        })().catch((e) => console.warn(`[wiring] 运行 ${runId} 准备沙箱失败：` + (e instanceof Error ? e.message : String(e))));
        if (cfg.system === "kumi") {
          // 主助手 Kumi：第一次用到沙箱工具（或 preview_app 等）时才打开（批 1 回归 S1-7）。Kumi 是每个人默认的助手，
          // 大多数问题用不到文件和命令；沙箱按醒着的分钟计费，运行开始就打开 = 每问一句多记 1 分钟、还要等冷启动。
          // 技能按 load_skill 方式读，附件说明写明首次用沙箱工具时放好（与「来不及」同一条路）。
          let started: Promise<void> | undefined;
          const start = () => (started ??= openSandbox());
          tc.sandboxReady = { then: (ok, bad) => start().then(ok, bad), catch: (bad) => start().catch(bad), finally: (f) => start().finally(f), [Symbol.toStringTag]: "Promise" } as Promise<void>;
          lazySandbox = true;
        } else {
          const ready = openSandbox();
          tc.sandboxReady = ready;
          emit(ctx, runId, "run_phase", { phase: "sandbox" });
          let timer: ReturnType<typeof setTimeout> | undefined;
          const inTime = await Promise.race([
            ready.then(() => true),
            new Promise<false>((r) => (timer = setTimeout(() => r(false), sandboxPrepWaitMs()))),
          ]);
          clearTimeout(timer);
          emit(ctx, runId, "run_phase", { phase: null });
          if (inTime) tc.sandboxSkills = loadedSkills;
          else lazySandbox = true;
        }
      }
      // 本条消息 @ 的资产：写进会话的引用范围（在编译工具之前，这一轮就有 read_reference / search_references），
      // 内容拼到用户正文后面（在附件块之前：附件块仍在最后，前端先剥附件块再剥引用块）
      // 技能命令带的引用 / 附件块接在补充要求后面（harness 把补充要求放在 </skill> 之后，前端照样能剥掉这些块）
      const appendBlock = (r: RunRequest, block: string): RunRequest =>
        r.kind === "prompt"
          ? { ...r, text: `${r.text}\n\n${block}` }
          : r.kind === "skill"
            ? { ...r, additionalInstructions: r.additionalInstructions ? `${r.additionalInstructions}\n\n${block}` : block }
            : r;
      if (request.kind !== "template" && request.references?.length) {
        await addToScope(ctx, sessionId, request.references);
        const block = await referencesBlock(ctx, request.references, {
          imageIds: new Set(request.imageReferenceIds ?? []),
          supportsImages: request.supportsImages,
          sandbox: sandboxPlanned,
        });
        request = appendBlock(request, block);
      }
      // 本条消息的附件清单拼到用户正文后面（图片写明模型已直接看到；文本类内联；其余给沙箱路径或写明无法读取）。
      if (request.kind !== "template" && request.uploads?.length) {
        const block = await attachmentsBlock(ctx, sessionId, request.uploads, {
          ...(sandboxPlanned ? { sandboxDir: SANDBOX_UPLOADS_DIR, lazySandbox } : {}),
          seenImages: new Set(request.imageUploadIds ?? []),
        });
        request = appendBlock(request, block);
      }
      let tools = await compileAllTools(tc);
      // 本体的基准问题评估：只留本体读工具与 show_card / ask_user，不委派子 Agent
      // 动作题（P1 E2）：本体动作工具留下，评估里是记录模式（只计划、不执行，server/ontology/action-tools.ts）
      if (tc.ontologyEval) {
        const recordTools = evalActionToolNames(tc);
        tools = tools.filter((t) => ONTOLOGY_EVAL_TOOLS.has(t.name) || recordTools.has(t.name));
      }
      // Phase 4：可达子 Agent 的工具集也在父运行开始时编译好，合并进 harness（工具表是
      // 实例级的），子 lane 再用 setActiveTools 挑自己的子集。主 lane 只激活父自己的工具。
      tc.subToolsets = tc.ontologyEval ? new Map() : await compileSubToolsets(tc);
      const allTools = mergeTools(tools, tc.subToolsets);
      const subAgents = [...tc.subToolsets.values()].map((s) => s.agent);
      for (const _conn of tc.mcpConnections || []) notifyMcp("opened", runId);

      if (durableRuntime()) {
        // ── durable 轨道（KUMI_RUNTIME=durable，迁移计划 §5.2）：建 harness / accept / drive 换成 DurableHost 的 submit / wait ──
        participants = await sessionParticipants(ctx, sessionId, mainAgentId, agent);
        // 消息正文：技能 / 模板在这里展开成普通消息（durable 没有技能 / 模板操作），附件、引用块已经拼好
        let text: string;
        if (request.kind === "prompt") text = request.text;
        else if (request.kind === "skill") {
          const { name: skName, additionalInstructions } = request;
          const runSkills = mergeSkillLists(tc.sandboxSkills, await skillResourcesFor(ctx, tc.skills));
          const sk = runSkills.find((x) => x.name === skName);
          if (!sk) throw new Error(`没有这个技能：${skName}`);
          text = formatSkillInvocation(sk, additionalInstructions);
        } else {
          const { name: tplName, args } = request;
          const tpl = promptTemplatesFor(cfg).find((t) => t.name === tplName);
          if (!tpl) throw new Error(`没有这个模板「${tplName}」`);
          text = formatPromptTemplateInvocation(tpl, args ?? []);
        }
        const images = request.kind !== "template" ? (request.images ?? []) : [];
        const content = images.length ? [{ type: "text" as const, text }, ...images.map((i) => ({ type: "image" as const, data: i.data, mimeType: i.mimeType }))] : text;
        let mention: MentionPrompt | undefined;
        if (mentioned) mention = { role: "mentioned", mainAgentName: participants.find((p) => p.id === mainAgentId)?.name ?? "" };
        else if ((await answeredAgentIds(ctx.workspaceId, sessionId)).some((id) => id !== mainAgentId)) mention = { role: "main" };
        const meter = await runMeterFor(ctx, agent, sessionId).catch((e) => void console.warn("[wiring] 计量信息读取失败：" + (e instanceof Error ? e.message : String(e))));
        rootSpan = openRootSpan(
          { workspaceId: ctx.workspaceId, runId },
          { name: "kumi.run", attributes: { runId, sessionId, agentId: agent.id, agentName: agent.name, kind: request.kind, mainAgentId, mentioned } },
        );
        const r = await driveDurableRun({
          ctx,
          runId,
          sessionId,
          agent,
          tc,
          tools,
          allTools,
          content,
          ...(resume ? { resume: true } : {}),
          // 编辑重发 / 重新生成（收尾批 E1）：navigateTo 是 fork 点（branches.ts 的 resendFrom 算好的），在会话锁内、预检之后 fork
          ...(request.kind === "prompt" && request.navigateTo !== undefined ? { forkAt: request.navigateTo } : {}),
          reasoningLevel: request.reasoningLevel ?? "off",
          compaction: compactionForRun(await agentContextWindow(ctx, agent), await contextFloor(ctx, participants)),
          ...(meter ? { meter } : {}),
          ...(mention ? { mention } : {}),
          ...(request.locale ? { locale: request.locale } : {}),
          ...(request.timeZone ? { timeZone: request.timeZone } : {}),
          ...(isEval ? { noWrapUp: true } : {}),
          onLane: (shim) => {
            const lane = shim as unknown as AgentLane;
            harnessRunLanes.set(runId, lane);
            cascadeLanes.set(runId, lane);
            stopCommandPoll = pollRunCommands(ctx, runId, lane);
          },
        });
        durableRun = r;
        unregisterRun = r.cleanup;
        inputTokens = r.inputTokens;
        outputTokens = r.outputTokens;
        if (r.status === "suspended") finalStatus = "suspended";
        else if (r.status === "aborted") {
          finalStatus = cancelledStatus(runId);
          finalError = harnessCancelReasons.get(runId) || r.error || "运行已停止";
        } else {
          finalStatus = r.status;
          finalError = r.error;
        }
      } else {
      // 会话级 harness（server/engine/registry.ts）：同一会话复用同一个实例。
      // configHash 只覆盖"模型目录"这一层——createHarness 构造的 Models 注册表是
      // 按当时工作空间里的 provider 资源建的，之后新增/修改 provider 就要重建；
      // 工具则每次运行都 setTools（MCP 工具的 execute 闭包持有本次运行的连接，不能
      // 让上一轮的闭包留在 harness 里）。
      // 前置项 2：createHarness 必须传 toolContext（tc），否则编译出的工具一进 harness
      // 就崩 `Cannot read properties of undefined (reading 'ctx')`，且会被包成 isError
      // 的 toolResult 静默吞掉。
      // configHash 覆盖 createHarness 构造期固化的全部输入（评审 C1）：模型目录（provider
      // 行）、这个 Agent 的模型身份与 maxTokens（resolveAgentModel / compaction）、推理档位
      // （thinkingLevel）、demo 模式下 demoStream 闭包捕获的技能/工具绑定。任何一项变了就重建。
      // 会话里 @ 点名（server/engine/mention.ts）：会话级 harness 一律以会话的主 Agent 构造，模型目录注册「参与者」
      // （主 Agent + 会话里回答过的 + 这次的）与它们的可达子 Agent。configHash 覆盖整个集合而不是「这次的 Agent」：
      // 第一次 @ 某个 Agent 时重建一次，之后主 Agent 与它交替回答不再重建。这次运行实际用哪个模型、推理深度、工具、
      // 请求选项、compaction 阈值，都在下面按「这次运行的 Agent」对齐（lane / harness 的原生 setter）。
      participants = await sessionParticipants(ctx, sessionId, mainAgentId, agent);
      // 主 Agent 读不到、或它的模型连接已经没了：以这次的 Agent 构造（构造期只用到主 Agent 的模型）
      const mainUsable = async (a: Resource<AgentConfig>) => a.data.providerId === "demo" || !!(await resource(ctx, a.data.providerId, "provider").catch(() => null));
      const mainAgent = participants[0]?.id === mainAgentId && (participants[0] === agent || (await mainUsable(participants[0]))) ? participants[0] : agent;
      const catalog = new Map<string, Resource<AgentConfig>>();
      for (const p of participants) {
        if (p.id !== mainAgent.id) catalog.set(p.id, p);
        for (const sub of p.id === agent.id ? subAgents : await reachableSubAgents(ctx, p)) if (sub.id !== mainAgent.id) catalog.set(sub.id, sub);
      }
      const extraAgents = [...catalog.values()];
      const providerRows = await resources(ctx, "provider");
      const mcfg = mainAgent.data;
      const wantHash = sha(
        JSON.stringify({
          providers: providerRows.map((p) => [p.id, p.updatedAt]).sort(),
          providerId: mcfg.providerId,
          model: mcfg.model,
          maxTokens: mcfg.maxTokens,
          reasoningLevel: mcfg.reasoningLevel,
          ...(mcfg.providerId === "demo" ? { skillIds: mcfg.skillIds, toolIds: mcfg.toolIds } : {}),
          // 参与者与子 Agent 的模型身份也注册进同一份 Models 目录，变了同样要重建
          subAgents: extraAgents.map((a) => [a.id, a.data.providerId, a.data.model, a.data.maxTokens]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
        }),
      );
      const build = async () => {
        const built = await createHarness(
          ctx,
          mainAgent,
          sessionId,
          allTools,
          (name, args) => toolNeedsApproval(tc, name, args),
          tc,
          extraAgents,
          // 注册表构造的实例不带构造期回退：解析不到 runId 的调用一律拒绝审批（评审 I4）。
          { strict: true },
        );
        // harness 一旦 fault 就永久不可用（所有 lane 被封、setTools/lane() 都抛），必须从
        // 注册表淘汰，下一次运行重建（评审 C2）。
        built.events.on("fault", (e) => {
          console.error(`[wiring] harness fault（session=${sessionId}）：${e.code} ${e.message}，实例将被淘汰`);
          void closeSessionHarness(ctx.workspaceId, sessionId);
        });
        return { harness: built, configHash: wantHash, mcpConnections: [] };
      };
      // Phase 10 多实例：这个会话上一次运行若由别的实例驱动，本实例缓存的 harness（连同它打开的
      // Session 内存态）就是陈旧的——先淘汰，重建时从数据库 / 文件重新读。会话锁保证此刻没有别的
      // 实例在跑它。
      const foreign = await repo(Runs).findOne({
        where: { sessionId, workspaceId: ctx.workspaceId, id: Not(runId), lane: IsNull() },
        order: { createdAt: "DESC" },
        select: { id: true, instanceId: true },
      });
      if (foreign?.instanceId && foreign.instanceId !== INSTANCE_ID) {
        await closeSessionHarness(ctx.workspaceId, sessionId);
        // 本实例没有 harness 条目、但读路径缓存过 Session 的情况（终审 C3）
        await closeSessionStore(ctx, sessionId);
      }
      let acquired = await acquireHarness(ctx, sessionId, build);
      if (acquired.entry.configHash !== wantHash) {
        if (acquired.entry.refs === 1) {
          // 只有本次运行在用：直接重建，拿到带新模型目录的实例。
          acquired.release();
          await closeSessionHarness(ctx.workspaceId, sessionId);
          acquired = await acquireHarness(ctx, sessionId, build);
        } else {
          // 别的运行还在用这个实例（不该发生：会话级互斥保证同一会话同时只有一次
          // 顶层运行），退化为只更新 hash，模型目录缺新 provider 时由 setModel 报错。
          acquired.entry.configHash = wantHash;
        }
      }
      releaseHarness = acquired.release;
      const harness = acquired.entry.harness;
      await harness.setTools(allTools, BACKGROUND_CONTEXT);
      // 上一次进程异常退出时留在 sub lane 上的陈旧操作：用 abort 落定（不重跑、不联系模型，
      // 与 recovery.ts 对主 lane 的处理一致），否则这些 lane 会一直 LaneBusy。
      for (const info of await harness.lanes(BACKGROUND_CONTEXT)) {
        if (info.name === "main" || !info.operation) continue;
        try {
          const stale = await harness.lane(info.name, BACKGROUND_CONTEXT);
          await stale.abort(BACKGROUND_CONTEXT);
        } catch (e) {
          console.warn(`[wiring] 落定陈旧子 lane ${info.name} 失败：` + (e instanceof Error ? e.message : String(e)));
        }
      }
      // 与 setTools 同一节奏刷新 resources：技能绑定与提示词模板都可能在两次运行之间变化。
      const runSkills = mergeSkillLists(tc.sandboxSkills, await skillResourcesFor(ctx, tc.skills));
      await harness.setResources({ skills: runSkills, promptTemplates: promptTemplatesFor(cfg) }, BACKGROUND_CONTEXT);
      // 技能命令带了图片（附件 / 引用里的）：harness 的技能操作只收文字，改成同样文字的普通消息连图片一起发
      if (request.kind === "skill" && request.images?.length) {
        const { name, additionalInstructions, images, reasoningLevel, locale, timeZone } = request;
        const sk = runSkills.find((x) => x.name === name);
        if (sk) request = { kind: "prompt", text: formatSkillInvocation(sk, additionalInstructions), images, reasoningLevel, locale, timeZone };
      }
      // harness 级的请求选项与 compaction 设置按「这次运行的 Agent」对齐（构造时是主 Agent 的）：
      // @ 点名的 Agent 可能是另一个服务商（请求头、缓存保留、重试次数跟连接走）；compaction 阈值取参与者里最小的上下文窗口
      // （A0 结论：harness 用「当前 lane 模型的窗口 − reserveTokens」判断，compaction 设置在接受操作时快照）。相同就不写。
      const runProvider = cfg.providerId === "demo" ? null : await resource(ctx, cfg.providerId, "provider");
      const wantStream = harnessStreamConfig(runProvider, cfg);
      if (JSON.stringify(await harness.getStreamOptions(BACKGROUND_CONTEXT)) !== JSON.stringify(wantStream.streamOptions))
        await harness.setStreamOptions(wantStream.streamOptions, BACKGROUND_CONTEXT);
      const retryNow = await harness.getRetryPolicy(BACKGROUND_CONTEXT);
      if (retryNow.enabled !== wantStream.retry.enabled || retryNow.maxRetries !== wantStream.retry.maxRetries) await harness.setRetryPolicy(wantStream.retry, BACKGROUND_CONTEXT);
      const wantCompaction = compactionForRun(await agentContextWindow(ctx, agent), await contextFloor(ctx, participants));
      const compactionNow = await harness.getCompactionSettings(BACKGROUND_CONTEXT);
      if (compactionNow.enabled !== wantCompaction.enabled || compactionNow.reserveTokens !== wantCompaction.reserveTokens || compactionNow.keepRecentTokens !== wantCompaction.keepRecentTokens)
        await harness.setCompactionSettings(wantCompaction, BACKGROUND_CONTEXT);
      const lane = await harness.lane("main", BACKGROUND_CONTEXT);
      mainLane = lane;
      // 前置项 3：ToolContext.lane 必须接到真实顶层 lane，否则 call_agent
      // 的用量上卷会静默变成空操作——父运行的 token 统计悄悄少算，不报错。
      tc.lane = lane;

      // 问题 1 修复：AgentHarness.lane("main", ctx) 只在会话第一次建 lane 时把
      // 当前 model/provider 写进持久化的 pi.lane.config，之后每次调用只读这份
      // 持久化配置，完全忽略这次 createHarness() 新传入的 model——换
      // provider/model 后在已有会话继续对话，或者 provider 失败切换重试，都会
      // 因此继续打旧地址，且这个坏状态是持久化进 JSONL 的，不是内存态，重启进程
      // 依然复现（见 harness.ts resolveModelIdentity 的详细注释）。这里用
      // lane.inspectExecution() 读到的 configuredModel（lane 状态里的原始
      // ModelIdentity，不经 Models 注册表解析，不受"旧 provider 是否还能在这次
      // 的 Models 实例里查到"影响）与这次调用真正应该用的 model 比对，不同才
      // setModel——避免每次运行都发一次无意义的配置写入。
      const wantModel = await resolveModelIdentity(ctx, agent);
      const laneInfo = await lane.inspectExecution(BACKGROUND_CONTEXT);

      // 限制 A：崩溃留下的陈旧操作必须在订阅事件**之前**落定——否则 abort 落定
      // 过程中产生的旧运行事件（中断的 toolResult 条目、recovery 的 turn_start、
      // tool_end）会被记到这次新运行的 runId 下。needsResume 是启动收尾没来得及
      // 处理（超出预算/失败）的会话留下的标记；lane 空闲时 settle 只清这个标记。
      // 启动收尾若仍在后台进行，settleStaleOperation 会复用同一个 Promise。
      const sessionRow = await repo(Sessions).findOne({
        where: { id: sessionId, workspaceId: ctx.workspaceId },
        select: { id: true, needsResume: true },
      });
      const settleOnLane = async () => {
        const r = await withTimeout(
          settleStaleOperation(ctx, sessionId, agent, lane),
          settleWaitMs,
        );
        if (r === "timeout") await settleTimedOut();
      };
      if (laneInfo.current || sessionRow?.needsResume) await settleOnLane();
      if (
        laneInfo.configuredModel.provider !== wantModel.provider ||
        laneInfo.configuredModel.modelId !== wantModel.modelId
      ) {
        await lane.setModel(wantModel, BACKGROUND_CONTEXT);
      }
      // 推理深度同理：lane 持久化配置里的 thinkingLevel 才是生成时用的（createHarness 的 thinkingLevel 只在首次建
      // lane 时写入），Agent 改了推理深度、或这条消息指定了别的深度，都要在这里对齐；相同就不写。
      const wantLevel = request.reasoningLevel ?? "off";
      if (((await lane.getThinkingLevel(BACKGROUND_CONTEXT)) ?? "off") !== wantLevel) await lane.setThinkingLevel(wantLevel, BACKGROUND_CONTEXT);
      // 同一个坑的另一面：lane 的 activeToolNames 也是首次建 lane 时按当时的工具列表
      // 写进持久化配置的（harness.js createAgentHarness 的 seed.activeToolNames）。
      // 之后 setTools 换了工具，lane 仍只激活旧名单——新绑定的工具模型看不见，被删掉
      // 的工具名还会被 generation 当成 missing。每次运行都对齐到本次编译出的工具名。
      // 工具超过安全上限时 MCP 工具按需加载（server/engine/deferred-tools.ts）：首轮不激活，上一次运行里加载过的也在这里撤掉
      const wantToolNames = initialActiveTools(tools, tc);
      const activeNow = await lane.getActiveTools(BACKGROUND_CONTEXT);
      if (
        activeNow.length !== wantToolNames.length ||
        [...activeNow].sort().join("\0") !== [...wantToolNames].sort().join("\0")
      ) {
        await lane.setActiveTools(wantToolNames, BACKGROUND_CONTEXT);
      }

      // 问题 2/3 支撑：登记这次运行的 lane，供上面的超时计时器、以及另一次调用里
      // 的 cancelKumiRun/steerKumiRun（本文件上方）找到它。
      harnessRunLanes.set(runId, lane);
      // Phase 10：开始轮询别的实例写进 run_commands 的命令（本实例的快路径不经过这里）
      stopCommandPoll = pollRunCommands(ctx, runId, lane);
      // 运行注册表（server/engine/run-context.ts）：harness 的 before_payload 钩子与
      // turn_end 守卫按 event.runId 反查这次运行的 Agent 配置，必须在 accept 之前登记。
      // 系统提示词里的点名一节（§3.1）：这次是被点名的；或主 Agent 回答、会话里点名过别人
      let mention: MentionPrompt | undefined;
      if (mentioned) mention = { role: "mentioned", mainAgentName: participants.find((p) => p.id === mainAgentId)?.name ?? "" };
      else if ((await answeredAgentIds(ctx.workspaceId, sessionId)).some((id) => id !== mainAgentId)) mention = { role: "main" };
      // 评估运行到上限时不进收尾轮（照原上限打分，server/engine/loop-guard.ts）；isEval 在上面定时间上限时已读过
      // 计量（计费 B2）：这次运行的用量记在谁名下、来源、模型（演示模型没有）。查不到只记日志，不挡运行
      const meter = await runMeterFor(ctx, agent, sessionId).catch((e) => void console.warn("[wiring] 计量信息读取失败：" + (e instanceof Error ? e.message : String(e))));
      unregisterRun = registerRun({ runId, ctx, agent, tc, lane, sessionId, turns: 0, ...(meter ? { meter } : {}), ...(mention ? { mention } : {}), ...(request.locale ? { locale: request.locale } : {}), ...(request.timeZone ? { timeZone: request.timeZone } : {}), ...(isEval ? { noWrapUp: true } : {}) });
      // 第四轮问题 2 支撑：同时登记进 concurrency.ts 的级联表——顶层运行也要能
      // 被 abortRunCascade 从自己开始摁停（它内部统一从 cascadeLanes 查 lane，
      // 不区分顶层/子运行），且需要作为 cascadeParent 的查找起点（某个 runId
      // 是不是别人的父运行）。
      cascadeLanes.set(runId, lane);

      // P1-1 修复：把 compileAllTools(tc) 边编译边 populate 的 tc.labels 接进事件
      // 映射层，tool_started/tool_finished 的 name 字段才会是人类可读标签，不是
      // 内部原始工具名（镜像 server/runtime.ts 的 labels.get(...) || event.toolName）。
      unsubscribe = await subscribeLaneEvents(lane, ctx, runId, (name) =>
        tc.labels.get(name) ?? name,
      );

      if (harnessCancelReasons.has(runId)) {
        // 超时或用户停止发生在拿到 lane 之前——见上面计时器回调与
        // cancelKumiRun 的注释，此时还没有 active operation 可以
        // requestAbort，直接跳过 accept/drive。
        finalStatus = cancelledStatus(runId);
        finalError = harnessCancelReasons.get(runId)!;
      } else {
        // 前置项 1：operationId 必须与上面 runWithHarness 已经插入的 runs.id 完全
        // 一致，且必须用 accept+drive、不能用 lane.prompt()——它内部会自己生成一个
        // 与 runs.id 无关的 operationId，审批钩子往 actions 表插入时会因为
        // `runId REFERENCES runs(id)` 外键约束静默失败（pi-agent-core 把这类异常
        // 包成 isError 的 toolResult，对话仍会"正常"收尾）。
        //
        // 不直接调 lane.accept()——改用 acceptPromptWithLaneBusyRecovery（本文件
        // 上方）：上面已经预先收尾过，这里的 LaneBusy 分支只是兜底，见该函数头部。
        // 运行级 Context：runId（run-context）+ telemetry（Phase 7）。harness 在 drive 的每一步
        // 用 getTelemetryContext(context) 开 span，落进 spans 表。
        rootSpan = openRootSpan(
          { workspaceId: ctx.workspaceId, runId },
          { name: "kumi.run", attributes: { runId, sessionId, agentId: agent.id, agentName: agent.name, kind: request.kind, mainAgentId, mentioned } },
        );
        const driveContext = runContext(runId, withTelemetryContext(rootSpan.span, BACKGROUND_CONTEXT));
        // 编辑重发 / 重新生成：在会话锁内、accept 之前把 tip 移到目标条目（评审 I1 / I2）。
        let navigationFailed: string | null = null;
        if (request.kind === "prompt" && request.navigateTo !== undefined) {
          const nav = await lane.navigateTree(request.navigateTo, { summarize: false }, driveContext);
          if (!nav.ok) navigationFailed = `切换分支失败：${nav.error._tag}`;
        }
        const admission = navigationFailed
          ? ({ ok: false, error: { _tag: "NavigationFailed" } } as unknown as Awaited<ReturnType<AgentLane["accept"]>>)
          : await acceptPromptWithLaneBusyRecovery(
          lane,
          runId,
          request,
          async () => {
            // 兜底路径：订阅已经挂上，收尾期间先摘掉，落定后再挂回——旧运行的
            // 事件（尤其不带 runId 的 entry_added）不能记到这次运行下。
            unsubscribe?.();
            unsubscribe = undefined;
            try {
              await settleOnLane();
            } finally {
              unsubscribe = await subscribeLaneEvents(lane, ctx, runId, (name) =>
                tc.labels.get(name) ?? name,
              );
            }
          },
          driveContext,
        );
        if (!admission.ok) {
          // LaneBusy 单独给一句人话：这是用户能理解、能照做的下一步（"稍后重试/
          // 新建会话"），不是让他们去猜 LaneBusy 这个内部技术术语是什么意思——
          // 任务要求"给用户一个能理解的失败，比给一个技术术语要好"。其它错误
          // tag（InvalidMessage/UnknownSkill/UnknownTemplate/Closed）维持原样，
          // 那些不是本任务要解决的问题，且信息量对排查更有用。
          finalError = navigationFailed ??
            (admission.error._tag === "LaneBusy"
              ? "这个会话上一次运行没有正常结束（可能是服务重启或进程异常退出），" +
                "系统已尝试自动收尾但未成功。请稍后重试；如果反复出现，建议新建一个会话继续。"
              : `运行接受失败：${admission.error._tag}`);
        } else {
          // 限制 A 的 A-2：两条收尾路径（启动收尾、这里的懒收尾/兜底收尾）到这里都
          // 已经结束。把还没提示过的中断记录补发到这次运行上——前端只跟随当前运行
          // 的事件流，挂在陈旧 runId 上的那条它看不见。提示失败不影响运行。
          await announceInterruptedEffects(ctx, sessionId, runId).catch((e) =>
            console.warn(
              "[wiring] 补发中断提示失败：" + (e instanceof Error ? e.message : String(e)),
            ),
          );
          // lane 登记之后、accept 落定之前到达的取消：那时 lane 上还没有这个
          // operation，requestAbort 返回 mismatch、什么也没中止。现在 operation
          // 已存在，补发一次并等它提交——drive 每一步开始前都检查
          // cancel_requested 标记，于是会直接落定为 aborted。必须 await：不等
          // 的话 drive 可能先读到未标记的状态、进入生成，这一轮又会跑完。
          if (harnessCancelReasons.has(runId))
            await lane.requestAbort(runId, BACKGROUND_CONTEXT).catch(() => {});
          const driven = await lane.drive(
            { operationId: runId, waitForRetry: true },
            driveContext,
          );
          if (!driven.ok) {
            finalError = `运行驱动失败：${driven.error._tag}`;
          } else if (driven.value.kind !== "settled") {
            finalError = "运行未能在同步等待窗口内完成（存在挂起的延迟操作）";
          } else if (driven.value.outcome.status === "aborted") {
            // 问题 2/3 落地：requestAbort（无论是超时计时器还是用户点停止触发）
            // 会让这次 drive() 以 "aborted" outcome 落定——统一映射成旧运行时的
            // "cancelled" 词汇（server/runtime.ts:1323/1333 用的就是这个词），
            // 前端/既有测试对 runs.status 的期望不用因为切运行时而分裂成两套
            // 词汇。错误文案优先用 harnessCancelReasons 记录的触发原因（"用户
            // 停止了运行"/"已达到运行时间上限"），镜像旧运行时
            // `failure = live.cancelReason || safeError(e)` 的优先级；两者都没有
            // 时退化到库自己的错误信息，最后兜底一个通用文案。
            finalStatus = cancelledStatus(runId);
            finalError =
              harnessCancelReasons.get(runId) ||
              driven.value.outcome.error?.message ||
              "运行已停止";
          } else {
            finalStatus = driven.value.outcome.status;
            finalError = driven.value.outcome.error?.message || "";
          }
        }

        const session = await openSessionStore(ctx, sessionId);
        const stats = await session.getStats(BACKGROUND_CONTEXT);
        inputTokens = Math.max(0, (stats.usage.input || 0) - usageAtStart.input);
        outputTokens = Math.max(0, (stats.usage.output || 0) - usageAtStart.output);
      }
      }
    } finally {
      clearTimeout(timeoutTimer);
      clearTimeout(watchdogTimer);
      clearApprovalWait(runId);
      if (stopCommandPoll) await stopCommandPoll().catch(() => undefined);
      if (unsubscribe) unsubscribe();
      // 前置项 4：MCP 连接必须由调用方在 try/finally 里关闭——AgentHarness 没有
      // "这次运行彻底结束"的生命周期钩子（before_run_end 在结束前触发且允许
      // followUp 续接；AgentHarness/AgentLane 都没有 close/dispose 方法），
      // tc.mcpConnections 是唯一的清理线索，且这里无论 try 块因为什么原因结束
      // 都会执行，异常路径同样会关闭。
      // Phase 9：关闭这次运行的沙箱（服务端同 key 复用，下次运行再 open；失败静默，有空闲回收兜底）
      runEnded = true;
      if (tc.env) {
        await tc.env.close();
        tc.env = undefined;
      }
      for (const conn of tc.mcpConnections || []) {
        try {
          await conn.close();
          notifyMcp("closed", runId);
        } catch (e) {
          console.warn(
            "[wiring] 关闭 MCP 连接失败：" +
              (e instanceof Error ? e.message : String(e)),
          );
        }
      }

      // ★ 这四张内存表必须在本 finally 的【最后】清理，尤其要排在上面那圈
      // `await conn.close()` 之后——它们的存在与否就是 cancelKumiRun /
      // steerKumiRun 判断"这次运行还在飞行中"的依据。
      //
      // 顺序写反会开出一个真实的竞态窗口：lane 一旦从表里删掉，而 runs 表的终态
      // 还要等下面的收尾段落才落库，这中间用户点"停止"会走进
      // `harnessRunLanes.get(runId) === undefined` 的分支，静默返回 {ok:true}
      // 什么也不做，界面上却显示着 running。窗口的宽度等于这之间所有代码的耗时，
      // 而 MCP 连接关闭是网络操作，可以长达几百毫秒。
      //
      // 这不是假想：Task 17 切换默认运行时之后，integration 的取消用例变成
      // flaky，诊断日志打出 `lane存在=false` 而 DB 状态仍是 running，才定位到
      // 删除排在了 MCP 关闭之前。现在窗口只剩下面几行同步代码。
      // 计量（计费 B2）：usage 事件的写库排在本运行的事件链上，等它们落库后运行登记上的积分 / 估算成本才完整。
      // 排在删 lane 之前：这期间到达的取消仍能找到 lane（对已落定的 lane 是空操作），不扩大「lane 已删、终态未落库」的窗口
      await eventsFlushed(runId).catch(() => undefined);
      const meterRec = runOf(runId);
      cacheReadTokens = meterRec?.cacheReadTokens ?? 0;
      cacheWriteTokens = meterRec?.cacheWriteTokens ?? 0;
      runCredits = meterRec?.credits ?? 0;
      harnessRunLanes.delete(runId);
      runCost = runOf(runId)?.cost ?? 0;
      if (durableRun) {
        // durable：缓存 tokens 与成本按会话 pi.usage 前后对比；连接上没填单价时用计量的参考成本
        cacheReadTokens = durableRun.cacheReadTokens;
        cacheWriteTokens = durableRun.cacheWriteTokens;
        runCost = durableRun.cost > 0 ? durableRun.cost : (runOf(runId)?.meterCostMicros ?? 0) / 1_000_000;
      }
      reasoningMs = Math.round(runOf(runId)?.reasoningMs ?? 0);
      runGuard = summarizeGuard(runOf(runId));
      if (rootSpan) {
        rootSpan.span.setAttributes({ status: finalStatus, turns: runOf(runId)?.turns ?? 0, cost: runCost, ...(runGuard ? { guard: JSON.stringify(runGuard) } : {}) });
        rootSpan.end(finalStatus === "failed" ? new Error(finalError || "failed") : undefined);
      }
      unregisterRun?.();
      releaseHarness?.();
      cascadeLanes.delete(runId);
      // 顶层运行永远不会作为 cascadeParent 的 key 出现（那张表只登记"子运行 ->
      // 父运行"），这里删除是无害的兜底，不依赖它一定命中。
      cascadeParent.delete(runId);
      harnessCancelReasons.delete(runId);
    }
  } catch (e) {
    finalStatus = "failed";
    finalError = e instanceof Error ? e.message : String(e);
  }

  // 收尾：查 toolCalls 计数 + 落库 runs/sessions + 发 run_finished。这段本身也可能
  // 抛出（本地同步 SQLite 写入失败、或 emit() 内部异常），且它就是本函数的最后一段
  // 代码——不包一层 try/catch 的话，异常会让 driveKumiRun() 返回的 Promise 真的
  // reject。runWithHarness 从不 await 这个函数（只是把它的 Promise 挂进
  // harnessRuns），生产环境 server/api.ts 也不会 await，于是这会是一次无人捕获的
  // unhandledRejection——Node 现代版本默认会让整个进程崩溃。触发条件很窄，且旧
  // runtime.ts 的 executeRun 尾部（同样在最外层 try/catch 的 finally 块里）有对称
  // 的既有风险，不是本次改动新引入的回归；但下一步就是不可逆切换，这种"极端情况下
  // 整个服务被拖下水"的缺口值得用几行代码堵上：出错时至少 console.error 记录，
  // 而不是让整个进程崩溃。
  //
  // Task 15 修复 3(a)：仅仅"不崩进程"不够——上一版把 activeRun 的释放和
  // toolCalls 统计/runs 落库放在同一个 try 里，任何一步先抛出（toolCalls 的
  // SELECT、runs 的 UPDATE、甚至 emit() 内部异常）都会导致 activeRun 永远不被
  // 释放，会话从此被永久锁死（用户再也发不出消息，只能重启服务或手改数据库）。
  // 修法：把"释放会话互斥锁"放进内层 try 的 finally，让它独立于统计数字/
  // run_finished 事件是否成功，无条件执行；外层 try/catch 仍然兜住一切（含释放
  // 本身抛出的情况），保证这个函数的 Promise 永不 reject。统计数字算错是小事，
  // 会话被锁死用户完全没法用才是不可接受的。
  //
  // async 化（ORM 迁移 Task 8）后的两处调整：
  // - emit() 不再同步落库，而是按 runId 串行排队。下面按 events 表计数前必须先
  //   await eventsFlushed(runId)，否则会漏数尚在队列里的 tool_started/turn_started
  //   （以及 events.ts 排在同一条链上的 actions 终态更新）。
  // - 原先 runs 落库、run_finished、会话释放三步同步连续执行，外部观察不到中间态。
  //   现在把三者放进同一个事务同时可见：SSE 循环（api.ts streamRunEvents）先读到
  //   终态再读事件时，run_finished 必然已经在表里，不会提前断流漏掉它；前端看到
  //   run_finished 立即再发消息时，会话锁也必然已经释放，不会误报 409。
  //   run_finished 因此不走 emit() 的排队链，而是在 eventsFlushed 之后于事务内直接
  //   INSERT（此时本运行的链已清空，id 顺序仍在所有先前事件之后）。事务失败时仍在
  //   finally 里单独释放（无条件释放的硬约束不变）。
  // C2 兜底：驱动过程抛出 HarnessFault / Closed 之类的实例级错误时，事件回调可能没来得及
  // 触发淘汰；这里按错误文案再淘汰一次，保证下一次运行拿到新实例。
  // 停机交接 / 所有权被接管（durable）：运行没有结束——不落库、不释放会话锁、不发 run_finished，下次启动或接管的实例 resume 接着跑
  if (finalStatus === "suspended") {
    await eventsFlushed(runId).catch(() => undefined);
    return;
  }
  if (/harness.*fault|HarnessFault|HarnessClosed|invariant fault/i.test(finalError))
    await closeSessionHarness(ctx.workspaceId, sessionId).catch(() => undefined);
  // 评审 M6：nextRun 队列在释放会话锁**之前**取出并取消——否则锁释放到接力之间的窗口里，
  // 别人对这个会话的导航会在 SDK 内部触发一次"续跑"，把排着的消息消费掉。
  let queuedNext: { text: string; by: string }[] = [];
  if (durableRun) queuedNext = drainDurableNextRun(runId);
  else if (mainLane) {
    try {
      queuedNext = await drainNextRunQueue(mainLane, ctx.userId);
    } catch (e) {
      console.warn("[wiring] 读取 nextRun 队列失败：" + (e instanceof Error ? e.message : String(e)));
    }
  }
  // 服务升级（排空中 / 被排空中止）不能接力新运行：把排队的消息原样还给用户，在会话里提示重新发送
  // （终审 I6：以前会被静默留在队列里）。在 run_finished 之前发，前端事件流还开着
  if (queuedNext.length && finalStatus !== "cancelled" && (isDraining() || finalStatus === "interrupted"))
    emit(ctx, runId, "run_notice", { text: `服务升级期间，排队的消息没有发出，请重新发送：\n${queuedNext.map((q) => q.text).join("\n\n")}` });

  const releaseSession = () =>
    repo(Sessions).update(
      { id: sessionId, activeRun: runId },
      // lastFinishedAt：结束在某人已读点之后 = 对他未读（server/engine/session-reads.ts）
      { activeRun: null, updatedAt: now(), lastFinishedAt: now() },
    );
  try {
    let released = false;
    try {
      await eventsFlushed(runId);
      // 顶层 runId 下的 tool_started 也包含 call_agent 子孙运行转发上来的那些
      // （events.ts 的 forward），于是这个数就是整棵委派树的工具调用总数——与旧
      // 运行时 `toolCalls += child.toolCalls` 的上卷口径一致。改转发逻辑时留意。
      const toolCalls = await repo(Events).count({
        where: { runId, type: "tool_started" },
      });
      // P1-2 修复：driveKumiRun 尾部此前从未写 runs.turns，harness 路径下这一列
      // 永远是 0（server/api.ts 的 runs 查询带着这一列，前端 Conversations.tsx
      // 用它显示"最近运行 N 轮"）。口径与旧运行时（server/runtime.ts:1263-1264，
      // 每次 "turn_start" 事件 `turns++`）完全一致：本运行产生的 turn_started SSE
      // 事件条数——server/engine/events.ts 的 subscribeLaneEvents 在每个
      // "turn_start" HarnessEvent 上都会 emit 恰好一条 turn_started，两者一一对应。
      const turns = await repo(Events).count({
        where: { runId, type: "turn_started" },
      });

      // Task 17a（P1 修复）：finalError 在落库/emit 之前统一脱敏一次——它可能来自
      // provider 错误体里回显的 Authorization 头（已实测复现：401 响应体带
      // `Bearer <真实 key>` 原样传到这里），镜像旧运行时
      // `failure = live.cancelReason || safeError(e)` 落库前必经 safeError() 脱敏
      // 的行为（server/runtime.ts:1447 附近）。只在这里脱敏一次、不在每个赋值点分
      // 别脱敏：finalError 在这之后只被下面这两处读取，单点脱敏既够用也不会漏改
      // 某个赋值分支。
      finalError = redactSecrets(finalError);

      await transaction(async () => {
        // 条件收尾（fencing）：行已经被别的实例回收成终态时（本实例失联期间），不能再改回来、也不重复发 run_finished
        const finalized = await repo(Runs).update(
          { id: runId, status: In(RUNNING_STATUSES) },
          {
            status: finalStatus,
            inputTokens,
            outputTokens,
            turns,
            toolCalls,
            cost: runCost,
            cacheReadTokens,
            cacheWriteTokens,
            credits: runCredits,
            reasoningMs,
            guard: runGuard ? JSON.stringify(runGuard) : null,
            error: finalError || null,
            finishedAt: now(),
          },
        );
        await releaseSession();
        if (!finalized.affected) return;
        settledHere = true;
        inc("runs_finished_total", { status: finalStatus });
        await repo(Events).insert({
          workspaceId: ctx.workspaceId,
          runId,
          type: "run_finished",
          data: JSON.stringify({
            status: finalStatus,
            error: finalError || null,
            inputTokens,
            outputTokens,
            toolCalls,
            ...(runGuard ? { guard: runGuard } : {}),
          }),
          createdAt: now(),
        });
      });
      released = true;
    } finally {
      // 无条件释放：哪怕上面任何一步（toolCalls 统计、runs 落库）抛出，这一行也
      // 必须跑到，否则这个会话就再也没有自救的办法。
      if (!released) await releaseSession();
    }
    // 兜底：收尾期间若还有迟到的 emit（理论上 lane 已落定、订阅已退订），也等它们
    // 落库再让 Promise 落定——whenRunSettles() 的调用方（停机等待、测试）落定之后
    // 读 events/actions 表，看到的必须是完整结果。
    await eventsFlushed(runId);
  } catch (e) {
    console.error(
      "[wiring] 运行收尾失败（结果落库/释放会话锁/发 run_finished 事件）：runId=" +
        runId +
        " " +
        (e instanceof Error ? e.message : String(e)),
    );
  }
  // 运行保护留痕（操作审计）：平台替用户干预了这次运行——复用了结果、提醒收尾或进了收尾轮
  if (settledHere && runGuard) await audit(ctx, "run.guard", runId, { sessionId, agentId: agent.id, status: finalStatus, ...runGuard });
  // 运行结束钩子（自动评估等）：只通知顶层运行、只由真正收尾了它的实例通知一次；订阅者出错不影响这里
  if (settledHere) fireRunFinished({ workspaceId: ctx.workspaceId, userId: ctx.userId, runId, sessionId, agentId: agent.id, status: finalStatus, demo: cfg.providerId === "demo" });
  // 评审 I2：nextRun 队列的语义是"本次运行结束后作为新一轮开始"。harness 本身不会驱动它
  // （落定后仍留在持久化 inbox，只会被用户下一条消息悄悄捕获拼在前面），所以这里接力：
  // 会话锁已释放，取出所有 nextRun 项、从队列里取消、合成一条新输入发起新一轮。
  // 用户停止运行（cancelled）时只丢弃，不接力。
  // 排空中（服务升级）不能接力新运行：把排队的消息原样还给用户，在会话里提示重新发送（终审 I6：以前会被静默留在队列里）
  // 接力的身份：新一轮以**排这条的人**的身份运行（他的权限、审计记他），不是原运行的发起人。连续同一个人排的合成一条；
  // 不同的人排的：第一个人的发起新一轮，其余的按顺序再排进这一轮的 nextRun（各自的身份），依次接力。
  if (queuedNext.length && finalStatus !== "cancelled" && finalStatus !== "interrupted" && !isDraining()) {
    // 接力的新一轮由会话的主 Agent 回答（没 @ 的消息都由主 Agent 回答，§2.5），以排这条的人的身份运行
    void relayNextRun(ctx.workspaceId, mainAgentId, sessionId, queuedNext).catch((e) =>
      console.warn("[wiring] nextRun 接力发起失败：" + (e instanceof Error ? e.message : String(e))),
    );
  }
}

/** 运行超过时间上限后再等多久仍未落定就强制收尾 */
const RUN_WATCHDOG_GRACE_MS = Math.max(1000, Number(process.env.RUN_WATCHDOG_GRACE_MS) || 60_000);

/**
 * 强制收尾一个卡死的运行（硬看门狗）：落 interrupted、释放会话锁、补发 run_finished（interruptRuns），
 * 关掉这个会话的 harness（下一次运行重建，不复用卡住的实例），并从在途表里摘掉释放并发槽位。
 * 卡住的驱动之后若终于返回，条件收尾不会再改这一行。
 */
export async function forceFinishStuckRun(ctx: Context, runId: string, sessionId: string): Promise<void> {
  console.warn(`[wiring] 运行 ${runId} 超过时间上限后仍未停止，强制结束`);
  harnessCancelReasons.set(runId, "已达到运行时间上限");
  abortRunCascade(runId);
  // 连同卡住的子运行（call_agent）一起：它们同样不会自己落定，会一直占槽位、续心跳
  const tree: string[] = [runId];
  for (let i = 0; i < tree.length; i++) for (const [child, parent] of cascadeParent) if (parent === tree[i] && !tree.includes(child)) tree.push(child);
  try {
    const { interruptRuns } = await import("./recovery");
    await interruptRuns(tree, [sessionId], "运行超过时间上限后仍未停止（可能有工具没有响应中止），已强制结束；外部动作是否生效请核实执行记录。");
  } catch (e) {
    console.warn("[wiring] 强制结束运行写库失败：" + (e instanceof Error ? e.message : String(e)));
  }
  await closeSessionHarness(ctx.workspaceId, sessionId).catch(() => undefined);
  if (durableRuntime()) await closeDurableSession(sessionId).catch(() => undefined);
  for (const id of tree) {
    harnessRuns.delete(id);
    runAbortControllers.delete(id);
    runWorkspaces.delete(id);
    harnessRunLanes.delete(id);
    cascadeLanes.delete(id);
    cascadeParent.delete(id);
  }
}

/** 被中止的运行落成什么状态：停机排空以「服务升级」原因中止的是 interrupted（前端提供「继续」），其余是 cancelled。 */
function cancelledStatus(runId: string): string {
  return harnessCancelReasons.get(runId) === SERVER_RESTART_REASON ? "interrupted" : "cancelled";
}

/** 取出并取消 lane 上所有排着的 nextRun 消息，返回它们的文本与排它的人（顺序保持；不知道是谁排的按原运行的发起人）。 */
async function drainNextRunQueue(lane: AgentLane, fallbackUserId: string): Promise<{ text: string; by: string }[]> {
  const w = await lane.watch(BACKGROUND_CONTEXT);
  const items = w.snapshot.queues.filter((q) => q.kind === "nextRun" && q.type === "message");
  w.unsubscribe();
  const out: { text: string; by: string }[] = [];
  for (const q of items) {
    const r = await lane.cancelQueued(q.entryId, BACKGROUND_CONTEXT);
    const by = nextRunQueuers.get(q.entryId) ?? fallbackUserId;
    nextRunQueuers.delete(q.entryId);
    if (r.ok && r.value.kind === "cancelled") out.push({ text: queuedMessageText((q as { message: unknown }).message), by });
  }
  return out;
}

/**
 * nextRun 接力：按排的人分组（连续同一个人的合成一条），第一组以那个人的身份发起新一轮，其余各组以各自的身份排进新一轮的 nextRun。
 * 身份按接力时的成员关系重新取（角色变了用新角色；已经不是成员的那一组丢弃）。
 */
async function relayNextRun(workspaceId: string, agentId: string, sessionId: string, items: { text: string; by: string }[]): Promise<void> {
  const groups: { by: string; texts: string[] }[] = [];
  for (const it of items) {
    const last = groups.at(-1);
    if (last && last.by === it.by) last.texts.push(it.text);
    else groups.push({ by: it.by, texts: [it.text] });
  }
  let newRunId: string | null = null;
  for (const g of groups) {
    const who = await authorize(g.by, workspaceId).catch(() => null);
    if (!who) {
      console.warn(`[wiring] nextRun 接力：排这条的人 ${g.by} 已经不是工作空间成员，丢弃`);
      continue;
    }
    const text = g.texts.join("\n\n");
    if (!newRunId) newRunId = (await runWithHarness(who, agentId, sessionId, text)).runId;
    else await steerKumiRun(who, newRunId, text, "nextRun");
  }
}
function queuedMessageText(m: unknown): string {
  const msg = m as { content?: unknown };
  if (typeof msg?.content === "string") return msg.content;
  return ((msg?.content as { type: string; text?: string }[] | undefined) ?? [])
    .filter((x) => x.type === "text")
    .map((x) => x.text ?? "")
    .join("\n");
}
