// 运行级保护：重复调用检测与到上限时的收尾轮（docs/ARCHITECTURE.md「运行保护」）。
//
// 背景（第四轮真实模型走查，deepseek-flash）：Agent 连续 8 轮发出同一批 6 个计算器调用（参数完全相同、结果全对），
// 直到「已达到最大轮数」被停下，用户一个字都没拿到。两件事都挂在 durable 的钩子上（server/engine/durable/kumi-run.ts 的 kumi-guard / kumi-run 扩展：beforeTool / afterTool /
// afterTools / beforeRequest / onYield 构造这里的事件），不另起一套循环；下文的 before_tool / after_tool / turn_end / transform_context
// 是这些钩子对应的 Kumi 内部事件名（server/engine/agent-types.ts 的 KumiHookMap）：
//
//   1. 重复检测（before_tool / after_tool / turn_end / transform_context）
//      - 键 = 工具名 + 规范化参数（键排序、字符串去首尾空白）。after_tool 记下这次运行里每个**成功**的调用。
//      - 再次出现同一个键 = 一次重复。只读工具直接复用之前的结果（不再执行）：before_tool 记下「这次复用第 N 步」，
//        工具外壳（withReusedResults，compileAllTools 统一套上）返回之前的结果，前面加一句说明。写操作 / 需要确认的
//        工具从不复用，但照样计入重复次数。
//      - 只读分两类（ToolContext.readOnly）：本地的（计算器、读引用 / 附件 / 技能 / 记忆）在运行期间结果确定，
//        一重复就复用；远端的（HTTP GET、集成的 GET 动作、MCP 声明 readOnlyHint 的工具）可能是在轮询，只在已经
//        提醒过之后才复用。会变的（current_time）不登记为只读，永不复用。
//      - 提醒：同一批调用连续两轮完全相同，或这次运行累计重复达到 REPEAT_THRESHOLD 次，从下一次请求起在上下文
//        最后追加一句提醒（transform_context，只改请求、不进会话记录）。
//      - 提醒之后模型又重复了：进入收尾轮（下面 2），这一轮不给工具。
//      - 提醒之后有了进展（一整轮没有重复、没有失败），或人做了决定（拒绝 / 批准确认、回答提问），回到正常、重复计数清零：
//        之后偶尔一次重复不再直接进收尾轮（真实模型走查 10：提醒过一次后隔了好几轮的一次复用，把用户要求改名后的重建也拦了）。
//      - 同一个工具反复出错（turn_end 看全部工具结果，含被拦下的、参数校验没过的）：同样的错误累计 FAIL_REPEAT_THRESHOLD 次，
//        或同一个工具连续失败 FAIL_STREAK_THRESHOLD 次（中间没成功过、没有人做决定；这次运行里头一回见到的错误只算半次——
//        参数换了、报的也是新错，是在换做法试），提醒换做法；提醒后这个工具又失败 → 收尾轮。
//        参数每次都改、键对不上「重复」的退回循环也拦得住（走查 10：一个校验错误退回 147 次）。人拒绝的不算失败。
//   2. 收尾轮（turn_end 计数 / 运行时间计时器 → 这里的 enterFinal）
//      达到最大轮数或运行时间上限时不直接停：再给模型一轮，不提供工具（provider 层的生成参数登记 wrapUp → toolChoice none，server/engine/durable/generation-params.ts；
//      transform_context 追加「已达到运行上限……」），这一轮有自己的时间上限（finalTurnTimeoutMs，按运行时间上限算）与输出上限
//      （FINAL_TURN_MAX_TOKENS）。模型仍调工具（before_tool 一律拦下）或超时，就按原来的停止文案结束。
//      不适用：评估运行（rec.noWrapUp——评估照原上限打分）、用户停止的运行（取消原因已记下，不进收尾）。
//
// 状态都挂在运行注册表的记录上（rec.guard），运行注销即释放；子 Agent 运行有自己的记录，同样适用。
// 运行收尾时 summarizeGuard() 写进 runs.guard（界面据此在重新打开后也能显示「重复调用，已复用结果」「已提醒收尾」
// 「已达到上限 · 已给出总结」），并记指标与审计。
import { isFetchTool } from "../../shared/final-answer.ts";
import { type KumiTool, type HookHandler } from "./agent-types.ts";
import { runOf, type RunRecord } from "./run-context";
import { harnessCancelReasons, requestRunCancel } from "./concurrency";
import { appendToLastMessage } from "./language-reminder";
import { rootRunOf } from "./run-tree";
import { emit } from "../runtime";
import { inc } from "../metrics";
import { defaultAgent, RUN_LIMITS, type RunGuard } from "../../shared/types";
import { ASK_REMINDERS, CREDITS_REMINDERS, isCountReminder, isCurrencyReminder, CREDITS_STOP_REASON, FAIL_REMINDERS, FINAL_BLOCK_TEXT, isFinalBlockText, LOOP_REMINDERS, LOOP_STOP_REASON, stripLanguageAnchor, withLanguageAnchor, approvedResultNote, MAX_TURNS_REASON, NOTICE_ASK, NOTICE_FINAL_CREDITS, NOTICE_FINAL_LOOP, NOTICE_FINAL_TIME, NOTICE_FINAL_TURNS, NOTICE_REMIND, NOTICE_REMIND_FAIL, NOTICE_REWRITE, NOTICE_SWALLOWED, NOTICE_TOOL, REUSED_DETAILS_KEY, TIME_LIMIT_REASON, TOOL_REMINDERS } from "../../shared/run-guard.ts";
export { claimsConfirmCard, claimsPendingConfirm, metaNarration, stripCardClaims } from "../../shared/claim-text.ts";
import { numberPool, type NumberPool, type PoolEntry, type UngroundedNumber } from "../../shared/cards/text-grounding.ts";
import { assistantText, nudgeOf, qualityNudge, qualityRound, runRuleChecks, type QualityOptions } from "./quality/pipeline.ts";
import { ungroundedItems } from "./quality/checks/facts.ts";
import type { AskNudge, Msg } from "./quality/types.ts";
// 回答写完以后的检查搬进了 server/engine/quality/（有序管线，设计 §3.7）；这里照旧导出，调用方与测试不用改
export type { AskNudge } from "./quality/types.ts";
export { saysWillAsk, saysWillUseTool } from "./quality/checks/follow-through.ts";
export { swallowedToolCall } from "./quality/checks/delivery.ts";
export { cardTextProblem, claimProblemsOfRun, kpiProblemsOfRun } from "./quality/checks/facts.ts";

/** 累计重复几次就提醒：3——一次重复可能是模型核对，两次可能是巧合，三次基本是在打转 */
export const REPEAT_THRESHOLD = 3;
/** 同一个工具得到同样的错误累计几次就提醒换做法 */
export const FAIL_REPEAT_THRESHOLD = 3;
/** 同一个工具连续失败几次（错误文字不同也算）就提醒换做法 */
export const FAIL_STREAK_THRESHOLD = 4;
/**
 * 收尾轮自己的时间上限（毫秒）：按 Agent 的运行时间上限算——十分之一，夹在 15～45 秒之间（一轮不带工具的作答足够；
 * 上限很长的 Agent（几小时）也只给 45 秒，且始终小于运行看门狗的宽限 60 秒）。RUN_WRAPUP_TIMEOUT_MS 可整体覆盖（测试用）。
 */
export function finalTurnTimeoutMs(timeoutSeconds: number): number {
  const env = Number(process.env.RUN_WRAPUP_TIMEOUT_MS);
  if (env > 0) return Math.max(1000, env);
  // Agent 的运行时间上限，按 RUN_LIMITS 夹在合法范围内；没有或不合法时用默认值（shared/types.ts）
  const { min, max } = RUN_LIMITS.timeoutSeconds;
  const seconds = Number(timeoutSeconds) > 0 ? Math.min(max, Math.max(min, Number(timeoutSeconds))) : defaultAgent.timeoutSeconds;
  const limitMs = seconds * 1000;
  return Math.min(45_000, Math.max(15_000, Math.round(limitMs / 10)));
}
/** 收尾轮的输出上限（token）：写总结用不了更多；Agent 自己的输出上限（maxTokens）更小时用它的 */
export const FINAL_TURN_MAX_TOKENS = 4096;

// 停止文案（runs.error）：shared/run-guard.ts
export { MAX_TURNS_REASON, TIME_LIMIT_REASON, LOOP_STOP_REASON };

// 界面上的提示（run_notice；前端 serverText 翻译）：shared/run-guard.ts
export { NOTICE_REMIND, NOTICE_REMIND_FAIL, NOTICE_FINAL_LOOP, NOTICE_FINAL_TURNS, NOTICE_FINAL_TIME, NOTICE_ASK, NOTICE_TOOL, NOTICE_SWALLOWED };

// 给模型看的提醒：shared/run-guard.ts（没有副作用，测试与走查的假模型直接引用它来剥掉提醒）。
// 一律用英文那一份（fix/reply-language）：不再按猜测的用户语言挑；英文提醒里写明「按用户的语言写，不按这条提醒的语言」，
// 系统提示词最前面的回复语言规则也写明系统提醒不是用户的话。中文 / 日文那几份只留着认出旧会话记录里的提醒（isNudgeText 等）。
export { LOOP_REMINDERS, FAIL_REMINDERS, ASK_REMINDERS, TOOL_REMINDERS };
/** 给模型看的提醒用哪一份（固定英文，见上） */
const NOTE_LANG = "en" as const;
// i18n-ignore：给模型看的工具结果说明
const reusedNote = (n: number) => `This call is identical to step ${n}, so the earlier result is returned as is. Continue with the results you have; do not repeat the call.`;
const FINAL_BLOCK = FINAL_BLOCK_TEXT[NOTE_LANG];

export type ReadOnlyKind = "local" | "remote";
/** 不是只读、但也不改数据的工具：成功之后不让之前的只读结果失效 */
const NOT_WRITES = new Set(["show_card", "ask_user", "set_task_title"]);
type Wrap = NonNullable<RunGuard["wrapUp"]>;

export type LoopGuardState = {
  /** 这次运行的工具调用序号（第 N 步，从 1 起） */
  step: number;
  stepOf: Map<string, number>;
  keyOf: Map<string, string>;
  /** 键 -> 第一次成功的调用（只读工具同时留结果，供复用） */
  done: Map<string, { step: number; content?: unknown[] }>;
  /** toolCallId -> 这次要复用的结果（before_tool 判定、工具外壳取走） */
  reuse: Map<string, { step: number; content: unknown[] }>;
  /** 这一轮调用的键（turn_end 时比较整批是否与上一轮相同） */
  batch: string[];
  lastBatch: string | null;
  turnRepeats: number;
  repeats: number;
  /** 上次有进展之后的重复次数（判提醒用；repeats 是整次运行的累计，写进 runs.guard） */
  recentRepeats: number;
  reused: number;
  phase: "normal" | "reminded" | "final";
  /** 因重复调用提醒过收尾（到上限直接进收尾轮的不算） */
  reminded: boolean;
  /** 因反复出同样的错提醒过换做法 */
  remindedFail: boolean;
  /** 这次提醒 / 收尾是因为重复调用还是反复出错（决定给模型的提醒文字） */
  remindKind: "repeat" | "fail";
  /** 错误签名（工具名 + 错误文字）→ 累计次数 */
  fails: Map<string, number>;
  /** 工具名 → 连续失败次数（这个工具成功一次、或人做了决定就清零） */
  toolFails: Map<string, number>;
  /** 人做了决定的调用（拒绝的结果不算失败） */
  human: Set<string>;
  /** 人在确认卡上允许了的调用（这一轮的卡已经确认：回答不能再说「确认后生效」） */
  approved: Set<string>;
  /** 提醒已经进过一次模型请求（之后的重复才算「提醒后仍重复」） */
  remindSeen: boolean;
  wrapUp?: Wrap;
  /** 收尾轮的请求已经发出（这之后 turn_end 还带工具结果 = 收尾失败） */
  finalRequested: boolean;
  summarized: boolean;
  finalTimer?: ReturnType<typeof setTimeout>;
  /** 说要提问却没调 ask_user，补过一轮提醒（每次运行最多一次，与 toolNudged 共用这一次） */
  askNudged: boolean;
  /** 补过一轮调用工具的提醒：说要出卡片 / 调工具却没调（intent），或模型生成的调用没有送达（swallowed） */
  toolNudged?: "intent" | "swallowed" | "confirm" | "grounding" | "copyRule" | "count" | "total" | "fetch" | "markup" | "cardText" | "leak" | "phantomCard" | "confirmedCard";
  /** 用户这次的问题（最后一条用户说的话；运行保护核对「最差 3 个」与卡片、实现细节时用） */
  question?: string;
  /** 出处池（这次请求的上下文里全部工具结果与用户说的话里的数；transform_context 时算好，核对正文数字用） */
  numbers?: NumberPool;
  /** 正文数字找不到出处，补过一轮重写（单独一次，不占 toolNudged 的那一次） */
  groundNudged?: 1 | 2;
  /** 正文数字的重写已经提醒过的那几个数（重写稿里又冒出别的找不到出处的数时，再给一次） */
  groundRaws?: string[];
  /** 刚补了一轮重写：被重写替换掉的那段（它的 message_saved 晚到时不再算进回答） */
  rewriteOf?: string;
  /** 这次回答已经写出的文字：最后一次取数之后、夹着出卡片（show_card）的助手文字（核对计数说法用，门槛 H01-2；与 supersededEntries 的「整段回答」同口径） */
  answerTexts?: string[];
};

function newState(rec: RunRecord): LoopGuardState {
  return {
    step: 0,
    stepOf: new Map(),
    keyOf: new Map(),
    done: new Map(),
    reuse: new Map(),
    batch: [],
    lastBatch: null,
    turnRepeats: 0,
    repeats: 0,
    recentRepeats: 0,
    reused: 0,
    phase: "normal",
    reminded: false,
    remindedFail: false,
    remindKind: "repeat",
    fails: new Map(),
    toolFails: new Map(),
    human: new Set(),
    approved: new Set(),
    remindSeen: false,
    finalRequested: false,
    summarized: false,
    askNudged: false,
  };
}

export function guardOf(rec: RunRecord): LoopGuardState {
  return (rec.guard ??= newState(rec));
}

/** 规范化参数：键排序、字符串去首尾空白（模型重复调用时空白常有出入） */
function normalize(v: unknown): unknown {
  if (typeof v === "string") return v.trim();
  if (Array.isArray(v)) return v.map(normalize);
  if (v && typeof v === "object")
    return Object.fromEntries(
      Object.keys(v as Record<string, unknown>)
        .sort()
        .map((k) => [k, normalize((v as Record<string, unknown>)[k])]),
    );
  return v;
}

export function callKey(toolName: string, args: unknown): string {
  return toolName + "\0" + JSON.stringify(normalize(args ?? {}));
}

/** 能不能进收尾轮：评估运行不进（照原上限打分）；已有取消原因（用户停止、排空等）不进 */
export function canWrapUp(rec: RunRecord): boolean {
  return !rec.noWrapUp && !harnessCancelReasons.has(rec.runId);
}

/** 运行级提示：记在这次运行上；子 Agent 的同时转到顶层运行（前端只跟随那一条流），前缀子 Agent 名 */
function notice(rec: RunRecord, text: string): void {
  emit(rec.ctx, rec.runId, "run_notice", { text, tone: "info" });
  if (rec.parentRunId) emit(rec.ctx, rootRunOf(rec.runId), "run_notice", { text: `${rec.agent.name} · ${text}`, tone: "info" });
}

function remind(rec: RunRecord, st: LoopGuardState, kind: "repeat" | "fail" = "repeat"): void {
  if (st.phase !== "normal") return;
  st.phase = "reminded";
  st.remindKind = kind;
  if (kind === "fail") st.remindedFail = true;
  else st.reminded = true;
  inc("run_guard_total", { action: kind === "fail" ? "remind_fail" : "remind" });
  notice(rec, kind === "fail" ? NOTICE_REMIND_FAIL : NOTICE_REMIND);
}

/** 有了进展：提醒阶段回到正常，重复计数清零（收尾轮不回头） */
function progressed(st: LoopGuardState, o: { clearFails?: boolean } = {}): void {
  if (st.phase === "reminded") {
    st.phase = "normal";
    st.remindSeen = false;
  }
  st.recentRepeats = 0;
  st.fails.clear();
  if (o.clearFails) st.toolFails.clear();
}

/**
 * 人对某个调用做了决定（确认卡的允许 / 拒绝，approval.ts 调）：算进展；拒绝的结果不算失败（拒绝后改了参数再调是正常的重试）。
 */
export function noteHumanDecision(runId: string, toolCallId: string, approved?: boolean): void {
  const rec = runOf(runId);
  if (!rec) return;
  const st = guardOf(rec);
  st.human.add(toolCallId);
  if (approved) st.approved.add(toolCallId);
  progressed(st, { clearFails: true });
}

/** 错误签名用的文字：去掉 [step:…] 标记与多余空白，只取开头一段 */
const errorText = (content: unknown): string =>
  (Array.isArray(content) ? (content as { type?: string; text?: string }[]).filter((b) => b?.type === "text").map((b) => b.text ?? "").join("") : String(content ?? ""))
    .replace(/\[step:[^\]]+\]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 400);

/**
 * 进入收尾轮：之后的工具调用一律拦下，下一次请求不给工具、追加收尾提醒；收尾轮有自己的时间上限，到点按停止文案结束。
 * 已经在收尾轮时不重复进入（时间上限与轮数上限可能先后到）。
 */
export function enterFinal(rec: RunRecord, cause: Wrap): void {
  const st = guardOf(rec);
  if (st.phase === "final") return;
  st.phase = "final";
  st.wrapUp = cause;
  inc("run_guard_total", { action: "final", cause });
  notice(rec, cause === "loop" ? NOTICE_FINAL_LOOP : cause === "timeout" ? NOTICE_FINAL_TIME : cause === "credits" ? NOTICE_FINAL_CREDITS : NOTICE_FINAL_TURNS);
  const timer = setTimeout(() => {
    if (runOf(rec.runId) === rec) requestRunCancel(rec.runId, stopReason(st));
  }, finalTurnTimeoutMs(rec.agent.data.timeoutSeconds));
  timer.unref?.();
  st.finalTimer = timer;
}

/** 收尾失败时的停止文案：沿用原来的上限文案；因重复调用进入收尾的用自己的 */
export function stopReason(st: LoopGuardState): string {
  return st.wrapUp === "timeout" ? TIME_LIMIT_REASON : st.wrapUp === "loop" ? LOOP_STOP_REASON : st.wrapUp === "credits" ? CREDITS_STOP_REASON : MAX_TURNS_REASON;
}

/** 最多等上一次回复的扣减多久（毫秒）：事件送达、写库通常是几毫秒；超时就按当时的余额判，下一轮再接上 */
const USAGE_WAIT_MS = 5000;

/**
 * 等这次运行里已经有的回复都处理完 usage（计费 B3）：上下文里的回复条数减去第一次请求前已有的条数 = 应该收到的 usage 数。
 * 第一次请求前只记下基数。压缩后条数变少、或个别回复没有 usage 事件时最多等 USAGE_WAIT_MS。
 */
async function usageSettled(rec: RunRecord, messages: { role?: string }[]): Promise<void> {
  const replies = messages.filter((m) => m?.role === "assistant").length;
  if (rec.assistantBase === undefined) {
    rec.assistantBase = replies;
    return;
  }
  const want = replies - rec.assistantBase;
  const deadline = Date.now() + USAGE_WAIT_MS;
  while ((rec.usageDone ?? 0) < want || (rec.usageDone ?? 0) < (rec.usageSeen ?? 0)) {
    const left = deadline - Date.now();
    if (left <= 0) return;
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, left);
      (rec.usageWaiters ??= []).push(() => {
        clearTimeout(t);
        resolve();
      });
    });
  }
}

/**
 * 积分用完（计费 B3，设计 3.4）：计量的扣减报告透支用光（rec.creditsOut，server/engine/events.ts）后，下一次模型请求前进收尾轮
 * （原因 credits，提示 NOTICE_FINAL_CREDITS，收尾轮照常记账）。进不了收尾轮的（评估运行、已有取消原因）直接按 CREDITS_STOP_REASON 停。
 * 已经在收尾轮的不再进入。
 */
export function creditsOutReached(rec: RunRecord): void {
  if (!rec.creditsOut) return;
  const st = guardOf(rec);
  if (st.phase === "final") return;
  if (canWrapUp(rec)) enterFinal(rec, "credits");
  else if (!harnessCancelReasons.has(rec.runId)) requestRunCancel(rec.runId, CREDITS_STOP_REASON);
}

export function createLoopGuardBeforeTool(
  needsApproval: (rec: RunRecord, toolName: string, args: unknown) => Promise<boolean>,
): HookHandler<"before_tool"> {
  return async (event) => {
    const rec = runOf(event.runId);
    if (!rec) return undefined;
    const st = guardOf(rec);
    const key = callKey(event.toolName, event.args);
    const step = ++st.step;
    st.stepOf.set(event.toolCallId, step);
    st.keyOf.set(event.toolCallId, key);
    st.batch.push(key);
    if (st.phase === "final") return { block: { reason: FINAL_BLOCK } };
    const prior = st.done.get(key);
    if (!prior) return undefined;
    st.repeats += 1;
    st.recentRepeats += 1;
    st.turnRepeats += 1;
    inc("run_guard_total", { action: "repeat" });
    const kind = rec.tc.readOnly?.get(event.toolName);
    const reusable = !!prior.content && (kind === "local" || (kind === "remote" && st.phase !== "normal"));
    if (reusable && !(await needsApproval(rec, event.toolName, event.args).catch(() => true))) {
      st.reuse.set(event.toolCallId, { step: prior.step, content: prior.content! });
      st.reused += 1;
      inc("run_guard_total", { action: "reuse" });
    }
    if (st.recentRepeats >= REPEAT_THRESHOLD) remind(rec, st);
    return undefined;
  };
}

/** after_tool：记下成功的调用。要排在加 [step:id] 标记的钩子之前注册，留的是工具的原始结果 */
export function createLoopGuardAfterTool(): HookHandler<"after_tool"> {
  return (event) => {
    const rec = runOf(event.runId);
    const st = rec?.guard;
    if (!rec || !st || event.isError) return undefined;
    // 用户回答了提问：人做了决定，算进展
    if (event.toolName === "ask_user") progressed(st, { clearFails: true });
    const key = st.keyOf.get(event.toolCallId);
    if (!key) return undefined;
    const kind = rec.tc.readOnly?.get(event.toolName);
    // 写操作成功之后，之前读到的结果可能已经过时（例如 remember 之后再 search_memory）：不再复用，再读算正常调用
    // （交互卡片、提问不改数据，不算）
    if (!kind && !NOT_WRITES.has(event.toolName)) for (const [k, v] of st.done) if (v.content) st.done.delete(k);
    if (st.done.has(key)) return undefined;
    st.done.set(key, { step: st.stepOf.get(event.toolCallId) ?? st.step, ...(kind ? { content: event.content as unknown[] } : {}) });
    return undefined;
  };
}

/** transform_context：提醒 / 收尾阶段在上下文最后追加一句（只改这次请求）。排在回复语言提醒之后注册 */
export function createLoopGuardTransform(): HookHandler<"transform_context"> {
  return async (event) => {
    const rec = runOf(event.runId);
    if (!rec) return undefined;
    const st = guardOf(rec);
    // Kumi 模型：先等上一次回复的扣减落库（usage 事件经 lane.watch 异步送达 events.ts），再判积分是否用完，
    // 这样「第 N 轮扣到透支用光 → 第 N + 1 轮就是收尾轮」是确定的，不看事件送达与写库快慢
    if (rec.meter?.managed && !rec.creditsOut && st.phase !== "final")
      // durable 轨道：计量在 provider 层，等这个会话在途的扣减落库（generation-params 的 settled）
      await (rec.durable ? rec.durable.params.settled(rec.durable.providerSid) : usageSettled(rec, event.messages as { role?: string }[]));
    creditsOutReached(rec);
    st.question = userQuestion(event.messages as { role?: string; content?: unknown }[]) ?? st.question;
    st.numbers = poolOfMessages(event.messages as Msg[]);
    if (st.phase === "normal") {
      // 人在确认卡上允许过的调用刚执行完（最后一条是它的结果）：这次请求末尾加一句「按用户的语言告诉他结果」并附用户原文
      // （fix/reply-language，WP2：批准后的回答跟着中文的执行结果切成中文）。只改这次请求，不入记录
      const last = (event.messages as { role?: string; toolCallId?: string; isError?: boolean }[]).at(-1);
      if (last?.role === "toolResult" && !last.isError && last.toolCallId && st.approved.has(last.toolCallId))
        return { messages: appendToLastMessage(event.messages as { role?: string; content?: unknown }[], approvedResultNote(st.question)) as typeof event.messages };
      return undefined;
    }
    let note: string;
    if (st.phase === "final") {
      st.finalRequested = true;
      note = (st.wrapUp === "loop" ? (st.remindKind === "fail" ? FAIL_REMINDERS.final : LOOP_REMINDERS.finalLoop) : st.wrapUp === "credits" ? CREDITS_REMINDERS : LOOP_REMINDERS.finalLimit)[NOTE_LANG];
    } else {
      st.remindSeen = true;
      note = (st.remindKind === "fail" ? FAIL_REMINDERS.remind : LOOP_REMINDERS.remind)[NOTE_LANG];
    }
    return { messages: appendToLastMessage(event.messages as { role?: string; content?: unknown }[], withLanguageAnchor(note, st.question)) as typeof event.messages };
  };
}

/** 收尾轮的请求体：不让调工具（tool_choice none，工具列表保留——历史里有工具块的请求必须带着工具定义）、输出上限收紧 */
export function finalTurnPayload(payload: unknown, api: string, maxTokens: number): unknown {
  if (!payload || typeof payload !== "object") return payload;
  const p = { ...(payload as Record<string, unknown>) };
  const cap = (field: string) => {
    const cur = Number(p[field]);
    p[field] = Number.isFinite(cur) && cur > 0 ? Math.min(cur, maxTokens) : maxTokens;
  };
  switch (api) {
    case "openai-completions": {
      if (Array.isArray(p.tools) && p.tools.length) p.tool_choice = "none";
      cap(p.max_completion_tokens !== undefined ? "max_completion_tokens" : "max_tokens");
      return p;
    }
    case "openai-responses": {
      if (Array.isArray(p.tools) && p.tools.length) p.tool_choice = "none";
      cap("max_output_tokens");
      return p;
    }
    case "anthropic-messages": {
      if (Array.isArray(p.tools) && p.tools.length) p.tool_choice = { type: "none" };
      // 开了 extended thinking 时 max_tokens 必须大于思考预算，不收紧
      if (p.thinking === undefined || (p.thinking as { type?: string })?.type === "disabled") cap("max_tokens");
      return p;
    }
    default:
      return payload;
  }
}


/**
 * turn_end：比较整批调用、决定提醒 / 收尾 / 停止。返回 "stop" 时调用方中止运行（原因已记下）。
 * 轮数上限也在这里判：达到上限且这一轮还要继续（有工具结果）时，能收尾就进收尾轮，否则照旧中止。
 */
export function loopGuardTurnEnd(
  rec: RunRecord,
  /** 这一轮的工具结果与助手消息（durable 的 afterTools / onYield 给出） */
  event: { toolResults: { toolCallId?: string; toolName?: string; isError?: boolean; content?: unknown }[]; message?: unknown },
  limitReached: boolean,
): { stop?: string } {
  const st = guardOf(rec);
  const batch = st.batch.slice().sort().join("\n");
  const sameBatch = batch !== "" && batch === st.lastBatch && st.turnRepeats === st.batch.length;
  const repeatedThisTurn = st.turnRepeats > 0;
  st.lastBatch = batch || null;
  st.batch = [];
  st.turnRepeats = 0;
  // 这一轮的失败（人拒绝的、收尾轮拦下的不算）：同样的错误累计、同一个工具连续失败
  const failedTools = new Set<string>();
  let failHit = false;
  for (const r of event.toolResults as { toolCallId?: string; toolName?: string; isError?: boolean; content?: unknown }[]) {
    const tool = r.toolName ?? "";
    if (r.toolCallId && st.human.has(r.toolCallId)) continue;
    if (!r.isError) {
      st.toolFails.delete(tool);
      continue;
    }
    const text = errorText(r.content);
    if (isFinalBlockText(text)) continue;
    failedTools.add(tool);
    const sig = tool + "\0" + text;
    const n = (st.fails.get(sig) ?? 0) + 1;
    st.fails.set(sig, n);
    // 这次运行里头一回见到的错误（参数换了、报的也是新的错）是在换做法试，只算半次连续失败：同一个工具 6 次各不相同的报错不收尾，
    // 8 次才提醒（真实复测 r4 q4b：按 handle、product_id 换着试了 6 次，第 5 次就被当成重复收掉了）；同样的错误照旧按次数算
    const streak = (st.toolFails.get(tool) ?? 0) + (n === 1 ? 0.5 : 1);
    st.toolFails.set(tool, streak);
    if (n >= FAIL_REPEAT_THRESHOLD || streak >= FAIL_STREAK_THRESHOLD) failHit = true;
  }
  const continues = event.toolResults.length > 0;
  if (!continues) {
    if (st.phase === "final" && assistantText(event.message as { content?: unknown })) st.summarized = true;
    return {};
  }
  if (st.phase === "final") {
    // 收尾轮的请求已经发出、模型仍在调工具：收尾失败，按原来的停止文案结束
    if (st.finalRequested) return { stop: stopReason(st) };
    return {};
  }
  // 评估运行（或已有取消原因）到上限照旧直接停
  if (limitReached && !canWrapUp(rec)) return { stop: MAX_TURNS_REASON };
  // 积分用完（扣减已落库的情况；没落库的由下一次请求前的 transform_context 接上）
  if (rec.creditsOut) {
    if (!canWrapUp(rec)) return { stop: CREDITS_STOP_REASON };
    enterFinal(rec, "credits");
    return {};
  }
  // 一整轮没有重复、没有失败：有进展，提醒阶段回到正常（反复出错的工具还没成功过时不回头）
  const stuck = [...st.toolFails.values()].some((n) => n >= FAIL_STREAK_THRESHOLD);
  if (!repeatedThisTurn && !failedTools.size && !(st.remindKind === "fail" && stuck)) progressed(st);
  else if (st.phase === "reminded" && st.remindSeen && (repeatedThisTurn || failHit)) enterFinal(rec, "loop");
  else if (sameBatch) remind(rec, st);
  else if (failHit) remind(rec, st, "fail");
  // 已因重复进了收尾轮时不重复进入（enterFinal 自己判）
  if (limitReached) enterFinal(rec, "max_turns");
  return {};
}

/** 运行收尾：要写进 runs.guard 的摘要（什么都没发生时为 null），顺带停掉收尾计时器 */
export function summarizeGuard(rec: RunRecord | undefined): RunGuard | null {
  const st = rec?.guard;
  if (!st) return null;
  if (st.finalTimer) clearTimeout(st.finalTimer);
  if (!st.repeats && st.phase === "normal" && !st.reminded && !st.remindedFail && !st.askNudged && !st.toolNudged) return null;
  return {
    repeats: st.repeats,
    reused: st.reused,
    reminded: st.reminded,
    ...(st.remindedFail ? { remindedFail: true } : {}),
    ...(st.wrapUp ? { wrapUp: st.wrapUp, summarized: st.summarized } : {}),
    ...(st.askNudged ? { askNudged: true } : {}),
    ...(st.toolNudged ? { toolNudged: st.toolNudged } : {}),
  };
}

/** 工具结果 details 里的复用标记（界面显示「重复调用，已复用结果」，shared/run-guard.ts） */
export { REUSED_DETAILS_KEY };

/**
 * 工具外壳：before_tool 判定为复用的调用，不执行，直接返回之前的结果（前面加一句说明）。其余调用原样执行。
 * compileAllTools 统一套上（顶层 Agent 与子 Agent 的工具集都经过它）。
 */
export function withReusedResults<T extends KumiTool<any>>(tools: T[]): T[] {
  for (const t of tools) {
    const run = t.execute;
    t.execute = (async (toolCallId: string, params: unknown, onUpdate: unknown, toolContext: { runId?: string } | undefined, invocation: { operationId?: string } | undefined, context: unknown) => {
      const runId = invocation?.operationId ?? toolContext?.runId ?? "";
      const st = runOf(runId)?.guard;
      const hit = st?.reuse.get(toolCallId);
      if (st && hit) {
        st.reuse.delete(toolCallId);
        return {
          content: [{ type: "text", text: reusedNote(hit.step) }, ...hit.content],
          details: { [REUSED_DETAILS_KEY]: { step: hit.step } },
        };
      }
      return (run as any).call(t, toolCallId, params, onUpdate, toolContext, invocation, context);
    }) as T["execute"];
  }
  return tools;
}

/** 每条消息收进出处池的数（按消息对象缓存：每次请求只算新加的消息） */
const poolCache = new WeakMap<object, NumberPool>();
function poolOfMessages(messages: Msg[]): NumberPool {
  const pool: number[] = [];
  const heads: number[] = [];
  const rows: NonNullable<NumberPool["rows"]> = [];
  const free: number[] = [];
  let tools = 0;
  for (const m of messages) {
    if (!m || typeof m !== "object" || (m.role !== "user" && m.role !== "toolResult")) continue;
    let got = poolCache.get(m);
    if (!got) {
      const text = plain(m.content);
      // 运行保护自己的提醒、往期对话参考不算出处
      const entry: PoolEntry | null =
        m.role === "user" ? (/^<(chat_history|asset_hints|ontology_hint)>/.test(text.trim()) || REMINDER_TEXTS.has(text.trim()) || isCountReminder(text) || isCurrencyReminder(text) ? null : { role: "user", text }) : { role: "tool", tool: (m as { toolName?: string }).toolName, text, details: (m as { details?: unknown }).details };
      got = entry ? numberPool([entry]) : { pool: [], heads: [], tools: 0 };
      poolCache.set(m, got);
    }
    for (const x of got.pool) pool.push(x);
    for (const x of got.heads) heads.push(x);
    for (const x of got.rows ?? []) rows.push(x);
    for (const x of got.free ?? []) free.push(x);
    tools += got.tools;
  }
  return { pool, heads, tools, rows, free };
}

/** 正文里明显没有出处的数（shared/cards/text-grounding.ts）；这次没取过数时不判断 */
export function ungroundedOfRun(rec: RunRecord, answer: string): string[] {
  return ungroundedItemsOfRun(rec, answer).map((x) => x.raw);
}

/** 同上，带每个数的详情（配错了标签的写明那一行该是多少：真实复测 r9 q8「周五 … 1.97」而 1.97 是周二的数） */
export function ungroundedItemsOfRun(rec: RunRecord, answer: string): UngroundedNumber[] {
  return ungroundedItems(guardOf(rec), answer);
}

/** 隐藏的跟进消息的类型（会话里不显示；convertToLlm 转成用户消息给模型） */
export const ASK_NUDGE_TYPE = "kumi.ask_nudge";



const plain = (c: unknown): string => (typeof c === "string" ? c : Array.isArray(c) ? c.map((b: { type?: string; text?: string }) => (b?.type === "text" ? (b.text ?? "") : "")).join("\n") : "");
const REMINDER_TEXTS = new Set<string>([...Object.values(ASK_REMINDERS), ...Object.values(TOOL_REMINDERS).flatMap((x) => Object.values(x))].map((x) => String(x).trim()));
/** 最后一条用户说的话（隐藏的资产提示、往期对话、运行保护的提醒不算） */
export function userQuestion(messages: { role?: string; content?: unknown }[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m?.role !== "user") continue;
    const t = plain(m.content).trim();
    if (!t || /^<(asset_hints|chat_history|ontology_hint)>/.test(t) || REMINDER_TEXTS.has(stripLanguageAnchor(t).trim()) || isCountReminder(t) || isCurrencyReminder(t)) continue;
    return t.slice(0, 2000);
  }
  return undefined;
}

/**
 * 运行就要结束（最后一条助手消息没有工具调用）时要不要补一轮隐藏提醒；要的话返回提醒的种类与正文（不记状态，见 markNudged）。
 * 检查本身是 server/engine/quality/ 的有序管线（设计 §3.7）：这里只跑确定性的那一段（同步，测试直接调）；
 * durable 的 onYield 调 qualityNudge（./quality/index.ts），在这之后再问决策服务、写记录。
 */
export function askNudgeFor(rec: RunRecord, messages: Msg[]): AskNudge | null {
  const r = qualityRound(rec, guardOf(rec), messages);
  const hit = r && runRuleChecks(r);
  return hit ? nudgeOf(hit, guardOf(rec)) : null;
}

/** 整条质量把关（确定性检查 + 决策服务 + 记录）：durable 的 onYield 调；结论与 askNudgeFor 相同，规则全部没命中时多问决策服务 */
export function qualityNudgeFor(rec: RunRecord, messages: Msg[], o?: QualityOptions): Promise<AskNudge | null> {
  return qualityNudge(rec, guardOf(rec), messages, o);
}

/**
 * 这次回答已经写出的文字（会话里保存的每条消息按顺序过一遍，durable 的事件投递调用）：助手消息的文字算进去；出卡片（show_card）的
 * 结果不打断；别的工具结果（取数）、用户消息（含提醒）清空重来——之前写的是取数前的话。与会话详情 supersededEntries 认「整段回答」同一口径。
 */
export function noteAnswerMessage(rec: RunRecord, role: string | undefined, m: { content?: unknown; toolName?: string } | undefined): void {
  const st = guardOf(rec);
  if (role === "assistant") {
    const text = assistantText(m);
    // 被重写替换掉的那段（隐藏了）不算回答
    if (st.rewriteOf && text.trim() === st.rewriteOf) return;
    if (text.trim()) st.answerTexts = [...(st.answerTexts ?? []), text];
  // 展示 / 提问 / 收尾 / 任务标题（PRESENT_TOOLS）的结果不打断：与界面的工作卡片、记忆整理的「最终回答」同一口径（shared/final-answer.ts）
  } else if (!(role === "toolResult" && m?.toolName && !isFetchTool(m.toolName))) st.answerTexts = [];
}

/** 重写整段回答的提醒（重写稿替换被提醒的那段） */
const REWRITE_KINDS = new Set<AskNudge["kind"]>(["grounding", "copyRule", "cardText", "leak", "count", "total", "phantomCard", "confirmedCard", "ungrounded"]);

/** 提醒已经排上：记进运行保护状态（每次运行合计最多一次）、计数、发 run_notice。answer：被提醒的那条回答（重写类提醒用来认出被替换的那段） */
export function markNudged(rec: RunRecord, kind: AskNudge["kind"], answer?: unknown): void {
  const st = guardOf(rec);
  // 重写整段回答：从上次取数之后写的几段都被替换（会话里藏起来，durable/read.ts supersededEntries）。提醒本身不作为消息保存、不经过
  // noteAnswerMessage，在这里清掉——不然藏起来的那几段还算在回答里（真实复测 r7 q7：正文数字的重写名额用在了已经被藏起来的
  // 「上周同期 58,152.71」上，重写稿里新写错的差额 694.77 就没人再管了）
  if (REWRITE_KINDS.has(kind)) {
    st.answerTexts = [];
    st.rewriteOf = assistantText(answer as never).trim() || undefined;
  }
  if (kind === "ask") st.askNudged = true;
  else if (kind === "ungrounded") st.groundNudged = st.groundNudged ? 2 : 1;
  else st.toolNudged = kind;
  inc("run_guard_total", { action: kind === "ask" ? "ask_nudge" : kind === "intent" || kind === "confirm" || kind === "grounding" || kind === "copyRule" || kind === "cardText" || kind === "leak" || kind === "count" || kind === "total" || kind === "fetch" || kind === "phantomCard" || kind === "confirmedCard" || kind === "ungrounded" ? "tool_nudge" : "swallowed_nudge" });
  notice(rec, kind === "ask" ? NOTICE_ASK : kind === "grounding" || kind === "copyRule" || kind === "cardText" || kind === "leak" || kind === "count" || kind === "total" || kind === "phantomCard" || kind === "confirmedCard" || kind === "ungrounded" ? NOTICE_REWRITE : kind === "intent" || kind === "confirm" || kind === "fetch" ? NOTICE_TOOL : NOTICE_SWALLOWED);
}
