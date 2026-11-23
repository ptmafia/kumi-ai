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
import { inflateRows } from "../blobs/payload.ts";
import { sessionPreview } from "../../shared/session-preview.ts";
import { type Skill, formatPromptTemplateInvocation, formatSkillInvocation } from "./agent-types.ts";
import { isKumi, resolveKumiConfig } from "./kumi.ts";
import { warmIntentConnection } from "./intent-classifier.ts";
import { activeBuild, expireIdleBuild, pauseBuild, readSessionBuild, resumeBuild, withBuildFlags, writeSessionBuild } from "./build-modes.ts";
import { parseSessionBuild } from "../../shared/assistant.ts";
import { providerSupportsImages } from "../billing/kumi-catalog.ts";
import { fireRunFinished } from "./run-hooks";
import { In, IsNull, LessThan } from "typeorm";
import { afterTx, repo } from "../db/data-source.ts";
import { signalRun } from "./run-signal.ts";
import { Actions, Events, Runs, Sessions } from "../db/entities.ts";
import {
  resource,
  resourceSecret,
  ownSession,
  ownRun,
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
import { agentContextWindow, answeredAgentIds, assertMentionable, compactionForRun, contextFloor, sessionParticipants, type MentionPrompt } from "./mention";
import { scrubMentions, stripMentionBlock, withMention } from "../../shared/mention";
import { editorContextBlock, scrubEditorContext, type EditorContext } from "../../shared/editor-context.ts";
import { stripSyncDoneBlock } from "../../shared/sync-done";
import {
  compileAllTools,
  type ToolContext,
  type McpConfig,
} from "./tools";
import { approvalWaitMs, clearApprovalWait, decideApproval, runTimeLeftMs } from "./approval";
import { runOf } from "./run-context";
import { RULE_AGENT_MAX_TURNS, RULE_AGENT_TIMEOUT_MS } from "../../shared/ontology/rules.ts";
import { canWrapUp, enterFinal, summarizeGuard, TIME_LIMIT_REASON } from "./loop-guard";
import { evalCaseTimeoutSeconds, evalOntologyFor } from "../evals/case-limit";
import type { RunGuard } from "../../shared/types";
import { markSessionRead } from "./session-reads";
import { skillResourcesFor, promptTemplatesFor } from "./skills-resources";
import { mergeSkillLists, platformSandbox, prepareSandbox } from "./sandbox";
import { builtinNamesFor, builtinSkillsFor, isBuiltinSkill } from "./builtin-skills";
import { listAssets } from "../assets/repo";
import { attachmentsBlock, claimUploads, peekPendingUploads, readUpload, saveUploads, syncUploadsToEnv, validateRunFiles, SANDBOX_UPLOADS_DIR, type RunFile, type UploadMeta } from "./uploads";
import { isTableUpload, noteModelMoment } from "./model-hint.ts";
import { noteTableRead } from "../ontology/grounding.ts";
import { addToScope, isImageReference, referenceImage, referenceSize, referencesBlock, resolveReferences } from "./references";
import type { LoadedAsset } from "../assets/repo";
import { applyRunCommand, enqueueRunCommand, pollRunCommands, recordHandledCommand, waitForCommandResult } from "./commands";
import { INSTANCE_ID, RUNNING_STATUSES, noteDrivenHere } from "./instance";
import { ONTOLOGY_READ_TOOLS } from "../ontology/tools.ts";
import { evalActionToolNames } from "../ontology/action-tools.ts";
import { USER_TEXT_MAX } from "../ontology/notes.ts";
/** 本体的基准问题评估里留下的工具（计划 M2-6） */
const ONTOLOGY_EVAL_TOOLS = new Set<string>([...ONTOLOGY_READ_TOOLS, "show_card", "ask_user"]);
import { compileSubToolsets, mergeTools } from "./toolsets";
import { openRootSpan } from "./telemetry";
import { closeDurableSession, drainDurableNextRun, driveDurableRun, releaseAfterRun, type DurableRunResult } from "./durable/kumi-run.ts";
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
  type RunLane,
} from "./concurrency";
import { assertAcceptingRuns, isDraining } from "../lifecycle";
import { hasRole } from "../cluster/roles.ts";
import { announceQueued, assertQueueRoom, forgetQueued, limitReached, pumpRunQueueSoon, queuedCount, queuePosition, QUEUE_LOST, QUEUE_MEMBER_GONE, QUEUE_SESSION_GONE, QUEUED_STATUS, type QueuedPayload } from "./run-queue";
import { inc } from "../metrics";
import { runMeterFor } from "../billing/meter.ts";
import { canStartWithProvider } from "../billing/credits.ts";
import { msg, type Locale } from "../../shared/i18n/index.ts";
import { startupRunStarted, startupStep, withStartupTrace } from "./run-startup.ts";
import { defaultAgent, EVAL_CASE_LIMIT_MINUTES, type AgentConfig, type Resource, type SkillConfig } from "../../shared/types";
// i18n-ignore：服务端写进 run_notice 的固定句子（前端 serverText 按语言出）
const SANDBOX_OPEN_FAILED = msg("执行环境暂时打不开，这次运行用不了文件和命令工具，可以稍后再试。");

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
  o: { revise?: boolean } = {},
) {
  const a = await repo(Actions).findOne({
    where: { id: actionId, workspaceId: ctx.workspaceId },
    select: { id: true, runId: true },
  });
  if (!a) fail(404, "审批不存在");
  return decideApproval(ctx, actionId, approved, reason, args, o);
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
const harnessRunLanes = new Map<string, RunLane>();
// harnessCancelReasons 已挪到 ./concurrency（轮数守卫也要写它），这里从那边导入。
/** 本进程里还在飞行的顶层运行 runId，从 runWithHarness 登记到驱动 Promise 落定。
 * 比 harnessRunLanes 登记得早：lane 要等 compileAllTools/createHarness/setModel
 * 都跑完才有，这段窗口里到达的取消只能靠这张表认出"是个在途的顶层运行"，先把
 * 原因记进 harnessCancelReasons，由 driveKumiRun 在 accept 前后补发。 */
const harnessTopLevelRuns = new Set<string>();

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
  /** 这次运行可以按决策服务自动升档（WP21）：Kumi 思考等级「自动」、这条消息没指定档位、模型连接支持推理时 runWithHarness 打开 */
  reasoningAuto?: boolean;
  /** 发送人的界面语言：判断不出这条消息的语言（只有数字、只发了附件）时，回复语言提醒按它写 */
  locale?: Locale;
  /** 发送人的时区（IANA 名）：系统提示词里「今天」按它算 */
  timeZone?: string;
  /**
   * 编辑器上下文（shared/editor-context.ts）：落地页编辑器的 AI 面板说明人现在看的是原版还是 A/B 测试的版本 B。
   * runWithHarness 校验后拼一个只给模型看的块，并记在 ToolContext 上（module_* 对这一页没写 variant 时按它默认）
   */
  editorContext?: EditorContext;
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
  // 回填完接着回答（shared/sync-done.ts）：用户说的原话是原来的问题，不是给模型的那句说明
  if (req.kind === "prompt") return syncDoneQuestion(stripMentionBlock(req.text).text);
  if (req.kind === "skill") {
    const extra = req.additionalInstructions ? stripMentionBlock(req.additionalInstructions).text.trim() : "";
    return `/${req.name}${extra ? " " + extra : ""}`;
  }
  return `/${req.name}${req.args?.length ? " " + req.args.join(" ") : ""}`;
}

/**
 * 停止一次运行：本实例在跑的，记下原因后 abortRunCascade（./concurrency）——中止 durable 会话里的运行（把手的 requestAbort）、
 * 强制拒绝这次运行名下待决的审批（卡在等人时单发中止不够）、递归中止 call_agent 派生的子运行（不让它们变成孤儿占着槽位）。
 * 运行不在本实例但库里仍在途：写命令行交给驱动它的实例。找不到在途运行时静默返回 {ok:true}——「停止一个可能已经结束的运行」
 * 是幂等语义（存在性由 ownRun 负责）。
 */
export async function cancelKumiRun(ctx: Context, runId: string) {
  const run = { ...(await ownRun(ctx, runId)) };
  requireRun(ctx);
  // 还在排队：直接落 cancelled、释放会话（没开始，没有要中止的）；恰好被认领开始了就按在途运行停止
  if (run.status === QUEUED_STATUS) {
    if (await cancelQueuedRun(run)) return { ok: true };
    run.status = (await repo(Runs).findOne({ where: { id: run.id }, select: { id: true, status: true } }))?.status ?? run.status;
  }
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
    if (run.status === QUEUED_STATUS) fail(409, "上一条消息还在排队，开始后才能补充；也可以先停止，再重新发送");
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
/** queue：名额满了时排队而不是 429（会话页发消息、自动化用；规则见 server/engine/run-queue.ts）。排队时 status = "queued"、position = 前面还有几个 */
export type RunStartOptions = { queue?: boolean };
export type RunStarted = { runId: string; status: string; position?: number };

export function runWithHarness(
  ctx: Context,
  agentId: string,
  sessionId: string,
  input: string | RunRequest,
  opts: RunStartOptions = {},
): Promise<RunStarted> {
  // 启动打点（server/engine/run-startup.ts）：从这里到第一条消息提交进会话
  return withStartupTrace(() => startRun(ctx, agentId, sessionId, input, opts));
}

/** 名额满了：429（不排队的调用方） */
function rejectFull(limit: "instance" | "workspace"): never {
  if (limit === "instance") {
    inc("runs_rejected_total", { reason: "instance_limit" });
    throw new ApiError(429, msg("当前运行数量已达上限，请稍后重试"), { retryAfter: 5 });
  }
  inc("runs_rejected_total", { reason: "workspace_limit" });
  throw new ApiError(429, msg("这个工作空间同时运行的任务已达上限（{n} 个），请等当前任务结束后再试"), { retryAfter: 5, params: { n: MAX_RUNS_PER_WORKSPACE } });
}

async function startRun(
  ctx: Context,
  agentId: string,
  sessionId: string,
  input: string | RunRequest,
  opts: RunStartOptions = {},
): Promise<RunStarted> {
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
  // API Key 默认不含 Kumi：要在 Key 的 Agent 范围里显式勾选（设计 §3.6）。确认方式照常：会话设了就按会话，没设跟「权限与执行」的默认
  let resolved = loadedAgent;
  if (!mentioned && isKumi(loadedAgent)) {
    if (ctx.apiKeyId && !ctx.agentScope?.includes(loadedAgent.id)) fail(403, "这个 API Key 没有勾选 Kumi");
    resolved = { ...loadedAgent, data: await startupStep("resolveKumiConfig", () => resolveKumiConfig(ctx, loadedAgent, { ensureDefaultOntology: true })) };
    // 多场景时的意图判断（server/ontology/ontology-pick.ts）：先把到分类器的连接热起来，目录算出来时发请求不用再握手
    warmIntentConnection(ctx, resolved.data);
    // 搭建模式（server/engine/build-modes.ts）：空闲 24 小时的先退出；进行中的按模式打开有效配置里的搭建开关（首轮就有搭建工具）
    let build = parseSessionBuild((session as { build?: string | null }).build ?? null);
    const idle = expireIdleBuild(build, Number(session.updatedAt) || 0, Date.now());
    if (idle) {
      await writeSessionBuild(ctx.workspaceId, sessionId, idle);
      build = idle;
    }
    resolved = { ...resolved, data: withBuildFlags(resolved.data, activeBuild(build)?.kind, ctx.role) };
    // 企划搭建：按目标企划挂类型技能与品味技能（server/plans/skills.ts）
    resolved = { ...resolved, data: await (await import("./target-skills.ts")).withTargetSkills(ctx, resolved.data, activeBuild(build)) };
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
    if (request.uploadIds?.length || request.referenceIds?.length || mentioned || request.editorContext) {
      const { name: _n, args, kind: _k, ...rest } = request;
      request = { ...rest, kind: "prompt", text: formatPromptTemplateInvocation(tpl!, args ?? []) };
    }
  }
  // 点名块（shared/mention.ts）：被点名时写在这一条的开头，模型据此知道「这一条由谁回答」；用户自己打的同名标签一律先清掉。
  // 编辑器上下文块（shared/editor-context.ts）同样只由服务端写：用户自己打的先清掉
  if (request.kind === "prompt") request = { ...request, text: mentioned ? withMention(scrubEditorContext(request.text), agent) : scrubMentions(scrubEditorContext(request.text)) };
  else if (request.kind === "skill" && (mentioned || request.additionalInstructions))
    request = { ...request, additionalInstructions: mentioned ? withMention(scrubEditorContext(request.additionalInstructions ?? ""), agent).trimEnd() : scrubMentions(scrubEditorContext(request.additionalInstructions!)) };
  // 编辑器上下文：用发送人的权限校验（看得到这一页；版本 B 时测试属于这一页且没结束），不对就不建运行
  if (request.editorContext) await checkEditorContext(senderCtx, request.editorContext);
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
  // 自动升档（WP21）：用户在这条消息里指定了档位就按用户的；设置里选了具体档位（含「关闭」）时 cfg.reasoningAuto 为假
  request.reasoningAuto = !!cfg.reasoningAuto && request.reasoningLevel === undefined && !!provider?.data.supportsReasoning;
  request.reasoningLevel = effectiveReasoningLevel(provider, cfg, request.reasoningLevel);
  // 附件存盘（预检都过了才落盘；base64 不再随请求对象在内存里流转）
  const persistFiles = async () => {
    if (request.kind !== "prompt" || !request.files?.length) return;
    const { files, ...rest } = request;
    const uploads = await saveUploads(ctx, sessionId, files);
    Object.assign(request, rest, { uploads });
    delete (request as { files?: RunFile[] }).files;
    if (attachedImageSlots)
      request.imageUploadIds = uploads.filter((u) => IMAGE_MIME_TYPES.has(u.mimeType) && u.size <= IMAGE_MAX_BYTES).slice(0, attachedImageSlots).map((u) => u.id);
  };
  const queueUp = async () => {
    await persistFiles();
    return enqueueRun(ctx, senderCtx, sessionId, agent, request, mainAgentId);
  };
  // 排队（server/engine/run-queue.ts）：名额满了，或这个工作空间已经有人在排队（先来先开始，新消息不插队）。
  // 本节点不跑 Agent（按角色部署时没有 worker 角色，server/cluster/roles.ts）：一律排进队列，由 worker 节点认领开始（事件流照常按库里的事件跟随）
  const runsHere = hasRole("worker");
  if (!runsHere) return queueUp();
  if (opts.queue && (limitReached(ctx.workspaceId) || (await queuedCount(ctx.workspaceId)) > 0)) return queueUp();
  // ↓ 从并发检查到预留槽位必须在同一个同步区间内完成（spec §6.3 第三类）：上限是
  // 纯内存聚合判断（harnessRuns.size），数据库约束表达不了。下面的建行事务是让出
  // 点，若等它提交后才登记，并发请求会同时读到旧的 totalRunCount 双双通过、静默
  // 超限。所以检查通过后立刻写入占位，事务提交后再换成真正的驱动 Promise。
  let full = limitReached(ctx.workspaceId);
  if (full) rejectFull(full);
  const runId = id("run");
  // 存盘是让出点，但不影响上面的并发判断——这里在同一个同步区间里重新检查上限，下面紧接着占位。
  if (request.kind === "prompt" && request.files?.length) {
    await persistFiles();
    full = limitReached(ctx.workspaceId);
    if (full) {
      if (opts.queue) return enqueueRun(ctx, senderCtx, sessionId, agent, request, mainAgentId);
      rejectFull(full);
    }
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
    // 名额空出来了：排队的接着开始
    pumpRunQueueSoon();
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
        { activeRun: runId, updatedAt: now(), lastPreview: sessionPreview(runRequestSummary(request)) || null },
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
  // 本进程驱动的运行：启动接管与同 id 冲突检查据此认出「自己写的心跳」（instance.ts，稳定性审查 I4）
  noteDrivenHere(runId);

  return { runId, status: "running" };
}

/**
 * Kumi 运行开始 / 接着跑之前，按发起人**现在**的角色与权限、会话**现在**的搭建标记重算有效配置（不沿用快照里的能力清单：
 * 排队或重启期间被降级、被收回的资产、退出的搭建都要生效）。不是 Kumi（被 @ 的 Agent）时原样返回快照。
 */
async function refreshKumiAgent(ctx: Context, session: { id: string; agentId: string; kind?: string | null }, agent: Resource<AgentConfig>): Promise<Resource<AgentConfig>> {
  const fresh = (await resource({ ...ctx, trusted: true }, session.agentId, "agent")) as Resource<AgentConfig>;
  if (!isKumi(fresh)) return agent;
  if (ctx.apiKeyId && !ctx.agentScope?.includes(fresh.id)) throw new Error("这个 API Key 没有勾选 Kumi");
  const build = await readSessionBuild(ctx.workspaceId, session.id);
  const cfg = withBuildFlags(await resolveKumiConfig(ctx, fresh, { ensureDefaultOntology: true }), activeBuild(build)?.kind, ctx.role);
  const out = { ...fresh, data: await (await import("./target-skills.ts")).withTargetSkills(ctx, cfg, activeBuild(build)) };
  return session.kind === "automation" ? automationCapped(out) : out;
}

/**
 * 排队（server/engine/run-queue.ts）：名额满了，建一行 status = queued 的运行并占住会话，消息原文随 run_queued 事件落库
 * （刷新不丢），有空位时由 startQueuedRun 开始。预检（权限、附件、积分）都已经在 startRun 里做过；排队数到上限时 429 queue_full。
 */
async function enqueueRun(
  ctx: Context,
  senderCtx: Context,
  sessionId: string,
  agent: Resource<AgentConfig>,
  request: RunRequest,
  mainAgentId: string,
): Promise<RunStarted> {
  await assertQueueRoom(ctx.workspaceId);
  const runId = id("run");
  const cfg = agent.data;
  const payload: QueuedPayload = { request, startedBy: senderCtx.userId, ...(senderCtx.apiKeyId ? { apiKeyId: senderCtx.apiKeyId } : {}), mainAgentId };
  await transaction(async () => {
    const changed = await repo(Sessions).update(
      { id: sessionId, workspaceId: ctx.workspaceId, activeRun: IsNull() },
      { activeRun: runId, updatedAt: now(), lastPreview: sessionPreview(runRequestSummary(request)) || null },
    );
    if (!changed.affected) fail(409, "这个会话正在运行，请等待完成或停止当前任务");
    await repo(Runs).insert({
      id: runId,
      workspaceId: ctx.workspaceId,
      sessionId,
      status: QUEUED_STATUS,
      mode: cfg.providerId === "demo" ? "demo" : "live",
      snapshot: JSON.stringify(agent),
      inputTokens: 0,
      outputTokens: 0,
      turns: 0,
      toolCalls: 0,
      error: null,
      createdAt: now(),
      finishedAt: null,
      instanceId: null,
      heartbeatAt: null,
      agentId: agent.id,
      queued: JSON.stringify(payload),
    });
  });
  inc("runs_queued_total", {});
  await markSessionRead(senderCtx, sessionId).catch((e) => console.warn("[wiring] 标记已读失败：" + (e instanceof Error ? e.message : String(e))));
  if (request.kind === "skill" && request.adHoc)
    await audit(senderCtx, "skill.adhoc", request.adHoc.id, { sessionId, runId, agentId: agent.id, name: request.adHoc.name });
  if (agent.id !== mainAgentId) await audit(senderCtx, "agent.mention", agent.id, { sessionId, runId, mainAgentId, name: agent.name });
  const position = await queuePosition(ctx.workspaceId, runId);
  announceQueued(ctx, runId, { position, input: runRequestSummary(request), agentId: agent.id, agentName: agent.name, mentioned: agent.id !== mainAgentId });
  // 刚好有空位（只是因为前面有人在排才排进来的）：马上泵一次，按先后开始
  pumpRunQueueSoon();
  return { runId, status: QUEUED_STATUS, position };
}

/**
 * 没开始就结束的运行（排队中被停止 / 开始时接不上）：运行落终态、发 run_finished、释放它占着的会话锁、触发运行结束钩子
 * （自动化据此记结果）。条件更新：只处理还在 fromStatus 的（别的实例同时认领 / 停止也不重复）。返回是否由这里落定。
 */
async function settleUnstartedRun(
  run: { id: string; workspaceId: string; sessionId: string; agentId?: string | null; startedBy?: string | null; mode?: string | null },
  fromStatus: string,
  status: "cancelled" | "failed",
  error: string,
): Promise<boolean> {
  let done = false;
  await transaction(async () => {
    const r = await repo(Runs).update({ id: run.id, status: fromStatus }, { status, error, finishedAt: now(), queued: null });
    if (!r.affected) return;
    done = true;
    await repo(Events).insert({
      workspaceId: run.workspaceId,
      runId: run.id,
      type: "run_finished",
      data: JSON.stringify({ status, error, inputTokens: 0, outputTokens: 0, toolCalls: 0 }),
      createdAt: now(),
    });
    await repo(Sessions).update({ id: run.sessionId, activeRun: run.id }, { activeRun: null, updatedAt: now(), lastFinishedAt: now() });
    afterTx(() => signalRun(run.id));
  });
  if (!done) return false;
  forgetQueued(run.id);
  fireRunFinished({ workspaceId: run.workspaceId, userId: run.startedBy ?? "", runId: run.id, sessionId: run.sessionId, agentId: run.agentId ?? "", status, demo: run.mode === "demo" });
  pumpRunQueueSoon();
  return true;
}

/** 排队中被停止（cancelKumiRun）：已经被认领开始的返回 false，按在途运行停止 */
async function cancelQueuedRun(run: { id: string; workspaceId: string; sessionId: string }): Promise<boolean> {
  const row = await repo(Runs).findOne({ where: { id: run.id }, select: { id: true, agentId: true, mode: true, queued: true } });
  let by: string | null = null;
  try {
    by = row?.queued ? (JSON.parse(row.queued) as QueuedPayload).startedBy : null;
  } catch {
    by = null;
  }
  return settleUnstartedRun({ ...run, agentId: row?.agentId, mode: row?.mode, startedBy: by }, QUEUED_STATUS, "cancelled", "用户停止了运行");
}

/**
 * 开始一条排队中的运行（server/engine/run-queue.ts 的泵调用）。先在同一个同步区间里检查名额并占位，再条件认领
 * （queued → running，抢到的才开始；多实例下同一条只开始一次），然后按发起人现在的权限重建上下文、重算 Kumi 配置、
 * 再查一次积分，交给 driveKumiRun（与直接发起的运行同一条路，用户消息这时才提交进会话）。
 *   started：开始了；full：名额满（不认领）；busy：别的实例 / 别的泵已经认领；gone：接不上（已落 failed 并释放会话）。
 */
export async function startQueuedRun(runId: string, workspaceId: string): Promise<"started" | "full" | "busy" | "gone"> {
  if (harnessRuns.has(runId)) return "busy";
  if (limitReached(workspaceId)) return "full";
  // ↓ 占位与检查在同一个同步区间（同 startRun）
  let resolveReserved: () => void = () => {};
  harnessRuns.set(runId, new Promise<void>((r) => (resolveReserved = r)));
  harnessTopLevelRuns.add(runId);
  runWorkspaces.set(runId, workspaceId);
  // ↑ 以上不得有 await
  const release = () => {
    harnessRuns.delete(runId);
    runAbortControllers.delete(runId);
    runWorkspaces.delete(runId);
    harnessTopLevelRuns.delete(runId);
    harnessCancelReasons.delete(runId);
    resolveReserved();
  };
  let row: Awaited<ReturnType<typeof loadQueuedRow>>;
  try {
    // 开始时间从认领算（运行用时、超时都从这里起）
    const claimed = await repo(Runs).update({ id: runId, workspaceId, status: QUEUED_STATUS }, { status: "running", instanceId: INSTANCE_ID, heartbeatAt: now(), createdAt: now() });
    if (!claimed.affected) {
      release();
      return "busy";
    }
    row = await loadQueuedRow(runId);
  } catch (e) {
    release();
    throw e;
  }
  const giveUp = async (error: string) => {
    release();
    await settleUnstartedRun({ id: runId, workspaceId, sessionId: row?.sessionId ?? "", agentId: row?.agentId, mode: row?.mode, startedBy: row?.payload?.startedBy }, "running", "failed", error).catch((e) =>
      console.warn("[run-queue] 排队的运行收尾失败：" + (e instanceof Error ? e.message : String(e))),
    );
    return "gone" as const;
  };
  if (!row?.payload) return giveUp(QUEUE_LOST);
  const { payload } = row;
  try {
    const { contextFor } = await import("./recovery");
    const ctx = await contextFor(workspaceId, row.sessionId, { startedBy: payload.startedBy, apiKeyId: payload.apiKeyId });
    if (!ctx) return giveUp(QUEUE_MEMBER_GONE);
    const session = await repo(Sessions).findOne({ where: { id: row.sessionId, workspaceId }, select: { id: true, agentId: true, activeRun: true, kind: true } });
    if (!session || session.activeRun !== runId) return giveUp(QUEUE_SESSION_GONE);
    let agent = JSON.parse(row.snapshot) as Resource<AgentConfig>;
    if (agent.id === session.agentId) agent = await refreshKumiAgent(ctx, session, agent);
    const cfg = agent.data;
    const provider = cfg.providerId !== "demo" ? await resource({ ...ctx, trusted: true }, cfg.providerId, "provider") : null;
    // 排队期间积分可能用完了：开始前再查一次（不允许时按失败收尾，原因写清）
    await canStartWithProvider(ctx, provider, cfg.model);
    // 这次排队已经结束：清掉存着的请求（附件的 base64 等不再留在运行行上）
    await repo(Runs).update({ id: runId }, { queued: null });
    forgetQueued(runId);
    const driving = driveKumiRun({ ...ctx, trusted: true }, runId, row.sessionId, agent, payload.request as RunRequest, payload.mainAgentId).finally(() => {
      release();
      pumpRunQueueSoon();
    });
    harnessRuns.set(runId, driving);
    return "started";
  } catch (e) {
    return giveUp(e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e));
  }
}

async function loadQueuedRow(runId: string) {
  const r = await repo(Runs).findOne({ where: { id: runId }, select: { id: true, sessionId: true, snapshot: true, agentId: true, mode: true, queued: true } });
  if (!r) return null;
  let payload: QueuedPayload | null = null;
  try {
    payload = r.queued ? (JSON.parse(r.queued) as QueuedPayload) : null;
  } catch {
    payload = null;
  }
  return { sessionId: r.sessionId, snapshot: r.snapshot, agentId: r.agentId, mode: r.mode, payload };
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
  const session = await repo(Sessions).findOne({ where: { id: row.sessionId, workspaceId: ctx.workspaceId }, select: { id: true, agentId: true, activeRun: true, kind: true } });
  if (!run || !session || !RUNNING_STATUSES.includes(run.status)) return "gone";
  // 会话锁：这次运行仍占着（或已被释放、没人占）才接着跑；被别的运行占了说明会话已经往下走了
  if (session.activeRun && session.activeRun !== runId) return "gone";
  let agent: Resource<AgentConfig>;
  try {
    agent = JSON.parse(run.snapshot) as Resource<AgentConfig>;
  } catch {
    agent = (await resource(ctx, session.agentId, "agent")) as Resource<AgentConfig>;
  }
  // Kumi 运行：不沿用快照里的能力清单，按发起人**现在**的角色与权限、会话**现在**的搭建标记重新算（重启期间被降级、
  // 被收回的资产、退出的搭建都要生效）；ctx 是 initiatorContext 按 memberships 现读的。算不出来就不接着跑（按中断收尾）
  if (agent.id === session.agentId) {
    try {
      agent = await refreshKumiAgent(ctx, session, agent);
    } catch (e) {
      console.warn(`[recovery] 运行 ${runId} 重算 Kumi 的有效配置失败，不接着跑：` + (e instanceof Error ? e.message : String(e)));
      return "gone";
    }
  }
  const { kumiHost } = await import("./durable/kumi-run.ts");
  const { SessionBusyError } = await import("./durable/host.ts");
  // 认领期间持有会话，不被空闲回收关掉
  let use: Awaited<ReturnType<ReturnType<typeof kumiHost>["use"]>>;
  try {
    use = await kumiHost().use({ workspaceId: ctx.workspaceId, sessionId: row.sessionId }, { resume: false });
  } catch (e) {
    if (e instanceof SessionBusyError) return "busy";
    throw e;
  }
  let claimed: { affected?: number | null };
  try {
    claimed = await repo(Runs).update(
      { id: runId, status: In(RUNNING_STATUSES), ...(opts.staleBefore ? { heartbeatAt: LessThan(opts.staleBefore) } : {}) },
      { instanceId: INSTANCE_ID, heartbeatAt: now() },
    );
  } catch (e) {
    use.release();
    throw e;
  }
  if (!claimed.affected) {
    use.release();
    // 只关自己这次新打开的：会话原本就开着（本进程别的运行 / 后台子 Agent 在用）时不能关
    if (use.created) await closeDurableSession(row.sessionId).catch(() => undefined);
    return "busy";
  }
  // 认领到了：之后交给运行自己持有（driveDurableRun 的 use）。这里不留着，否则运行收尾时 releaseAfterRun 关不掉会话；
  // 会话有未落定的输入时回收本来就不关，没有时被关了也无妨，运行会重新打开
  use.release();
  noteDrivenHere(runId);
  if (!session.activeRun) await repo(Sessions).update({ id: row.sessionId, activeRun: IsNull() }, { activeRun: runId });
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
    pumpRunQueueSoon();
  };
  const { RESUMED_NOTICE, TAKEOVER_NOTICE } = await import("./recovery");
  const notice = why === "takeover" ? TAKEOVER_NOTICE : RESUMED_NOTICE;
  // 这次运行用户说的原话（工具上下文的 userText）：口径、场景、时段、提醒的判断都按它。续跑不重新提交消息，从这次运行记下的用户消息里取回
  // （稳定性 S7：以前续跑时是空串，口径卡一直要问、ambiguous 来回撞，sonnet 续跑要多跑好几轮，约 40 秒）
  const userText = await resumedUserText(ctx.workspaceId, runId).catch(() => "");
  const driving = driveKumiRun(ctx, runId, row.sessionId, agent, { kind: "prompt", text: "" }, session.agentId, { notice, userText }).finally(release);
  harnessRuns.set(runId, driving);
  return "resumed";
}

/** 这次运行记下的用户消息（message_saved 事件里第一条 role 为 user 的）：去掉点名块；找不到时空串 */
async function resumedUserText(workspaceId: string, runId: string): Promise<string> {
  const rows = await inflateRows(workspaceId, await repo(Events).find({ where: { workspaceId, runId, type: "message_saved" }, order: { id: "ASC" }, take: 20, select: { id: true, data: true } }), "data");
  for (const r of rows) {
    let d: { role?: string; content?: unknown };
    try {
      d = JSON.parse(r.data);
    } catch {
      continue;
    }
    if (d.role !== "user") continue;
    const text = typeof d.content === "string" ? d.content : Array.isArray(d.content) ? (d.content as { type?: string; text?: string }[]).filter((b) => b?.type === "text").map((b) => b.text ?? "").join("") : "";
    return syncDoneQuestion(stripMentionBlock(text).text);
  }
  return "";
}

const syncDoneQuestion = (text: string): string => stripSyncDoneBlock(text).info?.question ?? text;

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
  /** 恢复批 V1（durable 轨道）：接着跑重启 / 接管前没跑完的这次运行（不提交新消息）；notice 是会话里的提示；userText 是这次运行用户的原话 */
  resume?: { notice: string; userText?: string },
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
  if (!resume) startupRunStarted(runId);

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
    userText: (resume?.userText || runRequestSummary(request)).slice(0, USER_TEXT_MAX),
    // 主助手 Kumi：工具的门控与复核读这次运行的有效配置（server/engine/agent-cfg.ts agentCfgOf），不读行上的空列表
    ...(isKumi(agent) ? { effectiveCfg: cfg } : {}),
    // 多个场景本体时请意图判断选哪个（server/ontology/ontology-pick.ts）：只给 Kumi 自己回答的新消息
    ...(isKumi(agent) && !mentioned && !resume ? { pickOntology: true } : {}),
    // 重启续跑：之前读没读到过外部内容已经不知道了，按读到过算（写记忆先确认，server/engine/external-content.ts）
    ...(resume ? { externalSeen: true } : {}),
    // 显式选的技能（斜杠命令 / 输入框芯片）：跟着它来的按需工具首轮就激活（server/engine/deferred-tools.ts family "skill"）
    ...(request.kind === "skill" ? { invokedSkill: request.name } : {}),
    // 编辑器上下文：module_read / module_edit / module_undo 对这一页没写 variant 时按它默认（server/modules/tools.ts）
    ...(request.editorContext ? { editorContext: request.editorContext } : {}),
  };
  // 搭建模式标记（Kumi 自己回答时；被 @ 的 Agent 没有）：ask_user 的搭建规则、页头步数、start_build / end_build 读它
  // 上一次运行被停止 / 失败时暂停的搭建：这次运行开始就接着搭（清掉暂停，页头回到「正在搭建」）
  if (isKumi(agent) && !mentioned) tc.build = await startupStep("readSessionBuild", () => resumeBuild(ctx, sessionId, runId).catch(() => null));
  // Kumi 自带模块的开关：「做个表单 / 落地页」按它归模块或应用（提示词「搭建」一节与这条消息的强提示）
  if (isKumi(agent) && !mentioned) tc.modulesOn = await (await import("../modules/settings.ts")).getModuleSettings(ctx.workspaceId).catch(() => null);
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
  /** 这次运行的结果（driveDurableRun） */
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
  const sessionKindRow = await startupStep("sessionKind", () => repo(Sessions).findOne({ where: { id: sessionId, workspaceId: ctx.workspaceId }, select: { id: true, kind: true } }).catch(() => null));
  const isEval = sessionKindRow?.kind === "eval";
  // 本体的基准问题评估（计划 M2-6）：这条用例只用评估配置里的本体回答（工具与系统提示词见 ToolContext.ontologyEval）
  if (isEval) {
    const o = await evalOntologyFor(ctx.workspaceId, sessionId).catch(() => null);
    if (o) tc.ontologyEval = o;
  }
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

  try {
    try {
      // 前置项 4 的一个具体坑（计划文档订正过）：compileAllTools(tc) 必须纳入
      // try 范围——它在建立 MCP 连接之后、harness 创建之前，放在 try 外面的话，
      // 一旦它中途抛出，已建立的连接就没人清理。
      //
      // 技能 / MCP 资源查找原先在本函数顶部同步执行（try 之外），查不到时 404
      // 会让本函数的 Promise reject——违反上面"永不 reject"的硬约束，且会话锁不
      // 释放。async 化时挪进 try：失败按普通运行失败落库，与其它异常同一条路径。
      // 技能绑定失效（资源被删、Agent 仍引用）不让整次运行失败：跳过并记日志，与
      // harness.ts 里 systemPrompt 回调的处理一致（评审 C2）。
      await startupStep("skills", async () => {
        for (const sid of tc.ontologyEval ? [] : cfg.skillIds || []) {
          try {
            tc.skills.push((await resource(ctx, sid, "skill")) as Resource<SkillConfig>);
          } catch (e) {
            console.warn(`[wiring] 技能 ${sid} 不可用，本次运行跳过：` + (e instanceof Error ? e.message : String(e)));
          }
        }
      });
      // 内置技能（skill-creator / app-creator）随运行带上：不进 skillIds，checkSkill 按 builtinSkillAllowed 放行
      if (!tc.ontologyEval) for (const builtin of await startupStep("builtinSkills", () => builtinSkillsFor(ctx, cfg))) if (!tc.skills.some((s) => s.id === builtin.id)) tc.skills.push(builtin);
      // 临时使用的技能：只加进这次运行的可用技能（harness resources、沙箱同步、load_skill 授权都从 tc.skills 来），不改 Agent 配置
      const adHoc = request.kind === "skill" ? request.adHoc : undefined;
      if (adHoc && !tc.skills.some((s) => s.id === adHoc.id)) {
        tc.skills.push((await resource(ctx, adHoc.id, "skill")) as Resource<SkillConfig>);
        tc.adHocSkillIds = new Set([adHoc.id]);
      }
      await startupStep("mcpResources", async () => {
        for (const mid of tc.ontologyEval ? [] : cfg.mcpIds || []) tc.mcpServers.push((await resource(ctx, mid, "mcp")) as Resource<McpConfig>);
      });
      // 预先上传的附件：认领（去掉待发送标记），之后才会被同步进沙箱
      if (request.kind !== "template" && request.uploadIds?.length) {
        const { uploadIds, ...rest } = request;
        request = { ...rest, uploads: await claimUploads(ctx, sessionId, uploadIds) };
        // 带了表格：Kumi 的模型低于推荐水平时提示一句（server/engine/model-hint.ts；只是提示，不等它）
        if (isKumi(agent) && request.uploads?.some(isTableUpload)) void noteModelMoment(ctx, { runId, sessionId, cfg, moment: "table" });
      }
      // Phase 9：开启沙箱工具的 Agent 打开这个会话的沙箱、同步技能包并 loadSkills，再把会话附件同步进 /home/user/uploads
      // （沙箱可能已被回收重建）。这一串放在后台做，不阻塞这一轮开始（冷启动的容器要十几秒）：
      //   - 只等一小会儿（SANDBOX_PREP_WAIT_MS）：热沙箱来得及，系统提示词照旧用沙箱里技能的真实路径；
      //     来不及就先开始，技能按 load_skill 方式读，附件说明写明首次用沙箱工具时放好；
      //   - 沙箱工具（及 preview_app 等）执行前等它完成（tc.sandboxReady）；
      //   - 打不开不让运行失败：工具照样编译，调用时返回 isError；模型真的用到它（沙箱工具、preview_app 等因此没做成）时
      //     用户在会话里看到一条提示（tc.onSandboxMissing，同一运行一次）——没用到沙箱的问题不提醒（「提醒只在需要时」）。
      let sandboxPlanned = false;
      let lazySandbox = false;
      if (cfg.sandboxTools === true && !tc.ontologyEval && platformSandbox()) {
        sandboxPlanned = true;
        let loadedSkills: Skill[] | undefined;
        let missingNotice: string | undefined;
        let noticed = false;
        tc.onSandboxMissing = () => {
          if (noticed || !missingNotice || runEnded) return;
          noticed = true;
          emit(ctx, runId, "run_notice", { text: missingNotice });
        };
        const openSandbox = () => (async () => {
          // 平台托管沙箱的分钟记在运行的发起者名下（与模型用量同一个人；运行登记晚于这里，记账时再取）
          const setup = await prepareSandbox(ctx, sessionId, tc.skills, runAbort.signal, { runId, userId: () => runOf(runId)?.meter?.userId });
          if (!("env" in setup)) {
            if (setup.creditsOut) tc.sandboxError = setup.error;
            console.warn(`[wiring] 运行 ${runId} 沙箱不可用：${setup.error}`);
            // 给人看的是固定的一句（稳定性反馈 I11）：执行服务的原始报错只写日志；积分用完是人话，照写。用到时才发（onSandboxMissing）
            missingNotice = setup.creditsOut ? `沙箱暂时不可用，这次运行用不了文件和命令工具：${setup.error}` : SANDBOX_OPEN_FAILED;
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
      // 拼了块就记下（userText 是拼之前的原话）：回复语言提醒要附上用户原话（真实复测 r15：韩语附件把回答带成了韩语）
      const appendBlock = (r: RunRequest, block: string): RunRequest => {
        tc.messageBlocks = true;
        return r.kind === "prompt"
          ? { ...r, text: `${r.text}\n\n${block}` }
          : r.kind === "skill"
            ? { ...r, additionalInstructions: r.additionalInstructions ? `${r.additionalInstructions}\n\n${block}` : block }
            : r;
      };
      // 编辑器上下文块：拼在引用块、附件块之前（前端先剥附件、再剥引用、再剥它）
      if (request.kind !== "template" && request.editorContext) request = appendBlock(request, editorContextBlock(request.editorContext));
      if (request.kind !== "template" && request.references?.length) {
        await addToScope(ctx, sessionId, request.references);
        const block = await referencesBlock(ctx, request.references, {
          imageIds: new Set(request.imageReferenceIds ?? []),
          supportsImages: request.supportsImages,
          sandbox: sandboxPlanned,
          onTableStats: (r) => noteTableRead(runId, r),
        });
        request = appendBlock(request, block);
      }
      // 本条消息的附件清单拼到用户正文后面（图片写明模型已直接看到；文本类内联；其余给沙箱路径或写明无法读取）。
      if (request.kind !== "template" && request.uploads?.length) {
        // 上传的文件是外部内容：这次运行之后写记忆要确认（server/engine/external-content.ts）
        tc.externalSeen = true;
        const block = await attachmentsBlock(ctx, sessionId, request.uploads, {
          ...(sandboxPlanned ? { sandboxDir: SANDBOX_UPLOADS_DIR, lazySandbox } : {}),
          seenImages: new Set(request.imageUploadIds ?? []),
          onTableStats: (r) => noteTableRead(runId, r),
        });
        request = appendBlock(request, block);
      }
      let tools = await startupStep("compileAllTools", () => compileAllTools(tc));
      // 本体的基准问题评估：只留本体读工具与 show_card / ask_user，不委派子 Agent
      // 动作题（P1 E2）：本体动作工具留下，评估里是记录模式（只计划、不执行，server/ontology/action-tools.ts）
      if (tc.ontologyEval) {
        const recordTools = evalActionToolNames(tc);
        tools = tools.filter((t) => ONTOLOGY_EVAL_TOOLS.has(t.name) || recordTools.has(t.name));
      }
      // Phase 4：可达子 Agent 的工具集也在父运行开始时编译好，一起装进会话的 kumi-tools（call_agent 的子 conversation
      // 用 configure 选自己的子集）；本 Agent 的 conversation 只开放自己的工具。
      tc.subToolsets = tc.ontologyEval ? new Map() : await startupStep("compileSubToolsets", () => compileSubToolsets(tc));
      const allTools = mergeTools(tools, tc.subToolsets);
      for (const _conn of tc.mcpConnections || []) notifyMcp("opened", runId);

      {
        // 交给 durable 宿主（server/engine/durable/kumi-run.ts）：会话所有权、提交、等运行落定
        participants = await startupStep("participants", () => sessionParticipants(ctx, sessionId, mainAgentId, agent));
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
        else if ((await startupStep("answeredAgents", () => answeredAgentIds(ctx.workspaceId, sessionId))).some((id) => id !== mainAgentId)) mention = { role: "main" };
        const meter = await startupStep("meter", () => runMeterFor(ctx, agent, sessionId)).catch((e) => void console.warn("[wiring] 计量信息读取失败：" + (e instanceof Error ? e.message : String(e))));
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
          ...(request.reasoningAuto && !resume ? { reasoningAuto: true } : {}),
          compaction: await startupStep("compaction", async () => compactionForRun(await agentContextWindow(ctx, agent), await contextFloor(ctx, participants))),
          ...(meter ? { meter } : {}),
          ...(mention ? { mention } : {}),
          ...(request.locale ? { locale: request.locale } : {}),
          ...(request.timeZone ? { timeZone: request.timeZone } : {}),
          ...(isEval ? { noWrapUp: true } : {}),
          onLane: (lane) => {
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
      (await import("./mcp-notice.ts")).forgetMcpNotices(runId);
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
      // durable：provider 层的计量是异步写的（计费幂等键要先查一次库），等本运行在途的写完再读积分
      await durableRun?.meterSettled?.().catch(() => undefined);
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
  // 停机交接 / 所有权被接管（durable）：运行没有结束——不落库、不释放会话锁、不发 run_finished，下次启动或接管的实例 resume 接着跑
  if (finalStatus === "suspended") {
    // 进程内排着的 nextRun 消息跟着进程走：还给用户，提示重新发送
    const lost = durableRun ? drainDurableNextRun(runId) : [];
    if (lost.length) emit(ctx, runId, "run_notice", { text: `服务升级期间，排队的消息没有发出，请重新发送：\n${lost.map((q) => q.text).join("\n\n")}` });
    await eventsFlushed(runId).catch(() => undefined);
    return;
  }
  // 评审 M6：nextRun 队列在释放会话锁**之前**取出——锁释放之后才取的话，接力之前别人的新运行会先跑
  const queuedNext: { text: string; by: string }[] = durableRun ? drainDurableNextRun(runId) : [];
  // 服务升级（排空中 / 被排空中止）不能接力新运行：把排队的消息原样还给用户，在会话里提示重新发送
  // （终审 I6：以前会被静默留在队列里）。在 run_finished 之前发，前端事件流还开着
  if (queuedNext.length && finalStatus !== "cancelled" && (isDraining() || finalStatus === "interrupted"))
    emit(ctx, runId, "run_notice", { text: `服务升级期间，排队的消息没有发出，请重新发送：\n${queuedNext.map((q) => q.text).join("\n\n")}` });

  // 运行被停止 / 失败时搭建还开着：记成暂停（侧栏「可继续」，页头「已暂停」），不结束搭建，用户发消息就接着搭；在 run_finished 之前发 build_mode
  if ((finalStatus === "cancelled" || finalStatus === "failed") && isKumi(agent) && !mentioned)
    await pauseBuild(ctx, sessionId, runId).catch((e) => console.warn("[build-modes] 暂停搭建失败：" + (e instanceof Error ? e.message : String(e))));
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
      // 事务落定后唤醒本进程里跟随这次运行的 SSE（engine/run-signal.ts），不等下一次轮询
      afterTx(() => signalRun(runId));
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
  // 多实例：会话空闲就释放所有权，用户的下一条消息分到别的实例也能马上接着跑
  await releaseAfterRun(sessionId);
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
    await interruptRuns(tree, "运行超过时间上限后仍未停止（可能有工具没有响应中止），已强制结束；外部动作是否生效请核实执行记录。");
  } catch (e) {
    console.warn("[wiring] 强制结束运行写库失败：" + (e instanceof Error ? e.message : String(e)));
  }
  await closeDurableSession(sessionId).catch(() => undefined);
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

/** 编辑器上下文的校验：发送人看得到这一页；版本 B 时测试属于这一页、还没结束（不对 400） */
async function checkEditorContext(ctx: Context, c: EditorContext): Promise<void> {
  // 站内触达的弹窗画布（Task 32）：这条看得到就行（版本 B 在它自己的创意文档里）
  if (c.kind === "onsite_message") {
    const { loadOnsite } = await import("../onsite/service.ts");
    await loadOnsite(ctx, c.assetId, "view");
    if (c.abTestId) fail(400, "站内触达的编辑器上下文不带测试 id");
    return;
  }
  const { loadPage } = await import("../landing-pages/service.ts");
  await loadPage(ctx, c.assetId, "view");
  if (!c.abTestId) return;
  const { abTestView } = await import("../abtests/service.ts");
  const { AB_TEST_ACTIVE } = await import("../../shared/abtests/schema.ts");
  const t = await abTestView(ctx, c.abTestId).catch(() => null);
  if (!t || t.pageId !== c.assetId || !AB_TEST_ACTIVE.includes(t.status)) fail(400, "编辑器里看的 A/B 测试不在了，刷新编辑器后再发");
}
