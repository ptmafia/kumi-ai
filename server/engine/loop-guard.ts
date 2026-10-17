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
import { computedOfRun, computedPool, countMismatchOfRun, currencyMismatch, measureMismatch, multiBasisMismatch, totalMismatchOfRun } from "../ontology/grounding.ts";
import { metricMentioned } from "../ontology/basis.ts";
import { kpiDisplay, kpiTextMismatches, textCardMismatch, topNMismatch, totalMismatch } from "../../shared/cards/card-text.ts";
import { implementationLeaks } from "../../shared/implementation-leak.ts";
import { cardFactsOfRun } from "./cards/card-facts.ts";
import { type KumiTool, type HookHandler } from "./agent-types.ts";
import { runOf, type RunRecord } from "./run-context";
import { harnessCancelReasons, requestRunCancel } from "./concurrency";
import { appendToLastMessage, messagesLanguage, type ReplyLanguage } from "./language-reminder";
import { rootRunOf } from "./run-tree";
import { emit } from "../runtime";
import { inc } from "../metrics";
import { defaultAgent, RUN_LIMITS, type RunGuard } from "../../shared/types";
import { missingReminder, missingStated } from "../../shared/missing-data.ts";
import { ASK_REMINDERS, leakReminder, cardValueReminder, claimReminder, sampleReminder, countReminder, CREDITS_REMINDERS, currencyReminder, isCountReminder, isCurrencyReminder, totalReminder, CREDITS_STOP_REASON, FAIL_REMINDERS, FINAL_BLOCK_TEXT, groundReminder, isFinalBlockText, LOOP_REMINDERS, LOOP_STOP_REASON, MAX_TURNS_REASON, NOTICE_ASK, NOTICE_FINAL_CREDITS, NOTICE_FINAL_LOOP, NOTICE_FINAL_TIME, NOTICE_FINAL_TURNS, NOTICE_REMIND, NOTICE_REMIND_FAIL, NOTICE_REWRITE, NOTICE_SWALLOWED, NOTICE_TOOL, REUSED_DETAILS_KEY, TIME_LIMIT_REASON, TOOL_REMINDERS } from "../../shared/run-guard.ts";
import { hasToolMarkup } from "../../shared/tool-markup.ts";
import { claimsConfirmCard, claimsPendingConfirm } from "../../shared/claim-text.ts";
export { claimsConfirmCard, claimsPendingConfirm, metaNarration, stripCardClaims } from "../../shared/claim-text.ts";
import { humanText } from "../../shared/human-text.ts";
import { numberPool, ungroundedNumbers, type NumberPool, type PoolEntry, type UngroundedNumber } from "../../shared/cards/text-grounding.ts";
import { labelHint } from "../../shared/cards/label-pairing.ts";
import { claimProblems } from "../../shared/cards/compare-facts.ts";
import { samplesOfRun, type RunSample } from "../ontology/grounding.ts";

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

// 给模型看的提醒（三种语言）：shared/run-guard.ts（没有副作用，测试与走查的假模型直接引用它来剥掉提醒）
export { LOOP_REMINDERS, FAIL_REMINDERS, ASK_REMINDERS, TOOL_REMINDERS };
// i18n-ignore：给模型看的工具结果说明
const REUSED_NOTE: Record<ReplyLanguage, (step: number) => string> = {
  zh: (n) => `这次调用与第 ${n} 步完全相同，已直接返回之前的结果；请用已有结果继续，不要重复调用。`,
  en: (n) => `This call is identical to step ${n}, so the earlier result is returned as is. Continue with the results you have; do not repeat the call.`,
  ja: (n) => `この呼び出しはステップ ${n} とまったく同じなので、前の結果をそのまま返します。今ある結果で続けてください。同じ呼び出しを繰り返さないでください。`,
};
const FINAL_BLOCK: Record<ReplyLanguage, string> = FINAL_BLOCK_TEXT;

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
  lang: ReplyLanguage;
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
    lang: rec.locale ?? "zh",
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
    if (st.phase === "final") return { block: { reason: FINAL_BLOCK[st.lang] } };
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
    st.lang = messagesLanguage(event.messages as { role?: string; content?: unknown }[], rec.locale ?? null) ?? st.lang;
    st.question = userQuestion(event.messages as { role?: string; content?: unknown }[]) ?? st.question;
    st.numbers = poolOfMessages(event.messages as Msg[]);
    if (st.phase === "normal") return undefined;
    let note: string;
    if (st.phase === "final") {
      st.finalRequested = true;
      note = (st.wrapUp === "loop" ? (st.remindKind === "fail" ? FAIL_REMINDERS.final : LOOP_REMINDERS.finalLoop) : st.wrapUp === "credits" ? CREDITS_REMINDERS : LOOP_REMINDERS.finalLimit)[st.lang];
    } else {
      st.remindSeen = true;
      note = (st.remindKind === "fail" ? FAIL_REMINDERS.remind : LOOP_REMINDERS.remind)[st.lang];
    }
    return { messages: appendToLastMessage(event.messages as { role?: string; content?: unknown }[], note) as typeof event.messages };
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

function assistantText(m: { content?: unknown } | undefined): string {
  if (!m || !Array.isArray(m.content)) return typeof m?.content === "string" ? m.content : "";
  return (m.content as { type?: string; text?: string }[])
    .filter((b) => b?.type === "text")
    .map((b) => b.text ?? "")
    .join("")
    .trim();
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
          content: [{ type: "text", text: REUSED_NOTE[st.lang](hit.step) }, ...hit.content],
          details: { [REUSED_DETAILS_KEY]: { step: hit.step } },
        };
      }
      return (run as any).call(t, toolCallId, params, onUpdate, toolContext, invocation, context);
    }) as T["execute"];
  }
  return tools;
}

// ---------------------------------------------------------------- 说要提问却没调 ask_user
//
// 第五轮真实模型走查（deepseek-flash）：两个刚起草的 Agent 第一条试用消息都回「我先问清几个信息 / 我用一张表单问齐」，
// 然后这一轮就结束了，没有调用 ask_user——用户什么都没拿到。before_run_end（运行就要结束、harness 原生的挂点）里判断：
// 最后一条助手消息没有工具调用、这次运行有人能回答（ask_user 可用且不是评估的记录模式）、文字明确说了要问 / 要填表 / 要确认
// 几件事 → 给 lane 排一条隐藏的跟进消息（role:"custom", display:false，会话里不显示、模型看得到），运行接着再走一轮。
// 每次运行最多一次；记进 runs.guard（askNudged）与 run_notice「已提醒提问…」。Solo / API / 应用 / 评估运行没有能回答的人，不补。

/** 说了要问（中 / 英 / 日）。宁可漏判不要误判：要有「问 / 确认 / 表单」这类动作，且是要做而不是已经做了 */
const ASK_INTENT: RegExp[] = [
  /(我|先|需要|得|要|想|来)[^。！？!?\n]{0,8}(问清|问一下|问几|问你几|问齐|问您几|确认几|确认一下几|了解几|收集几|请教几)/,
  /(一张|一份|这张|下面的|以下的?)表单[^。！？!?\n]{0,10}(问|填|确认|收集|了解)/,
  /(用|发|通过)[^。！？!?\n]{0,6}表单[^。！？!?\n]{0,10}(问|填|确认|收集|了解)/,
  /(请你?|麻烦你?|请您)[^。！？!?\n]{0,4}填(写|一下)?[^。！？!?\n]{0,6}表单/,
  /\b(let me|i'll|i will|i need to|i'd like to|i want to|i'm going to|i am going to)\s+(first\s+)?(quickly\s+)?(ask|confirm|clarify|collect|gather|check)\b[^.!?\n]{0,40}\b(details?|questions?|information|info|things|points|form)\b/i,
  /\b(then|and then|first)\s+(ask|collect|gather|confirm)\b[^.!?\n]{0,30}\b(details?|questions?|information|info|form)\b/i,
  /\b(a|one|this|the following|a quick|a short)\s+(quick\s+|short\s+)?form\b[^.!?\n]{0,40}\b(ask|fill|collect|confirm|gather)/i,
  /\b(ask|fill|collect|gather|confirm)\b[^.!?\n]{0,30}\b(with|in|using|via)\s+(a|one|this|the)\s+(quick\s+|short\s+)?form\b/i,
  /(いくつか|何点か|幾つか|いくつかの点)[^。！？!?\n]{0,10}(確認|質問|お伺い|伺い|お聞き|聞かせ|教えて)/,
  /フォーム[^。！？!?\n]{0,12}(確認|質問|聞|入力|伺)/,
  /(確認|質問)させて(ください|いただきます|もらいます)/,
];
/** 说的是不需要问（「不用再确认了」「no need to ask」） */
const NO_ASK = /(不(用|需要|必)|无需|没有必要|没必要)[^。！？!?\n]{0,6}(问|确认|填)|\b(no need to|won't|will not|don't need to|do not need to)\s+(ask|confirm)|(確認|質問)(は|する必要は)?(不要|ありません|しません)/i;

/** 这段文字是不是在说「我要问你」却没有真的问：说了要问，且正文里没有直接列出问题（问号 ≥ 2 个就算已经在文字里问了） */
export function saysWillAsk(text: string): boolean {
  const t = text.trim();
  if (!t || NO_ASK.test(t)) return false;
  if ((t.match(/[?？]/g) ?? []).length >= 2) return false;
  return ASK_INTENT.some((r) => r.test(t));
}

// ---------------------------------------------------------------- 说要出卡片 / 调工具却没调；调用没有送达
//
// 第七轮真实模型走查（deepseek-flash via OpenRouter）：首页上传 CSV 后，模型读完附件连续 3 次说「下面用一张 KPI 卡片…」就结束了，
// 没有 show_card。只读核对用户数据：这几条回复各计费 836–875 个输出 tokens，送回来的却只有 2–40 个字、没有 tool_calls、
// finish_reason 是 stop；开了推理的那次，推理原文写到「Let me build card.」就断了。同一份数据里 159 条正常的纯文字回复都是
// 每个字 ≤0.89 个 token，只有这几条是 7–418 倍——模型生成了工具调用，服务商（OpenRouter 后面的上游）没有把它送回来；pi-ai 的
// openai-completions 解析照常（没有 tool_calls 就没有调用），平台于是把它当成了正常的最终回答。上下文只有 5–6K tokens、附件块
// 格式与成功的会话相同，不是上下文的问题。
// 两种情况都在 before_run_end 补一轮隐藏提醒（与「说要提问」同一个挂点、同一种隐藏消息，每次运行合计最多一次）：
//   - swallowed：输出 tokens（扣掉单独计数的推理）远多于送回的文字与推理原文 → 请模型重发那次调用。不需要有人回答，Solo / API 也补；
//   - intent：文字明确说了接下来要出卡片（show_card 可用）或要调用某个可用的工具（写出了工具名）→ 请模型现在就调用。

/** 送回的内容（文字 + 没有单独计数时的推理原文）每个字最多按 2 个 token 算，再留 150 的余量；超过这么多就是有东西没送回来 */
const SWALLOWED_SLACK = 150;
const SWALLOWED_PER_CHAR = 2;

type UsageLike = { output?: number; reasoning?: number };

/** 这条助手消息是不是「生成了工具调用却没送回来」：没有工具调用、正常结束、输出 tokens 远多于送回的内容 */
export function swallowedToolCall(m: { role?: string; content?: unknown; stopReason?: string; usage?: UsageLike } | undefined): boolean {
  if (m?.role !== "assistant" || (m.stopReason && m.stopReason !== "stop") || !Array.isArray(m.content)) return false;
  const blocks = m.content as { type?: string; text?: string; thinking?: string }[];
  if (blocks.some((b) => b?.type === "toolCall")) return false;
  const out = m.usage?.output ?? 0;
  if (!out) return false;
  const reasoning = m.usage?.reasoning ?? 0;
  const text = blocks.filter((b) => b?.type === "text").map((b) => b.text ?? "").join("").trim().length;
  // 推理没有单独计数时，推理原文也算在送回的内容里（不知道它占了多少 token，按字数宽松地算）
  const thinking = reasoning > 0 ? 0 : blocks.filter((b) => b?.type === "thinking").map((b) => b.thinking ?? "").join("").length;
  return out - reasoning >= SWALLOWED_SLACK + SWALLOWED_PER_CHAR * (text + thinking);
}

/** 句子里是提议 / 条件 / 反问（「如果需要我可以…」「要不要…」），不是要做 */
const OFFER = /(如果|若是|假如|需要的话|要不要|是否|我可以|也可以|可以再|吗|呢)|\b(if|could|can also|would you|want me to|shall i|should i|do you want)\b|(必要なら|もし|でしょうか|ますか|ましょうか)/i;
/** 说的是已经做完了（「卡片已经生成」「I've shown…」「表示しました」） */
const DONE = /(已经|已)(生成|展示|出|做|画|调用|发出|列出)|(生成|展示|画|做)(好)?了|如上|\b(i've|i have|already|above)\b|ました/i;
const ZH_SOON = "(下面|下边|现在|接下来|这就|马上|我来|我先|我会|我将|让我|然后|再|好的)";
const CARD_INTENT: RegExp[] = [
  new RegExp(ZH_SOON + "[^。！？!?\\n]{0,20}(用|出|做|生成|画|展示|输出|汇总成?)[^。！？!?\\n]{0,16}卡片"),
  /\b(let me|i'll|i will|i'm going to|i am going to|going to)\b[^.!?\n]{0,50}\bcards?\b/i,
  /カード[^。！？!?\n]{0,12}(まとめ|表示し|示し|作成し|出し|作り)ます(?!か)/,
];
/** 说要调用某个工具（写出了工具名）：名字在第一个捕获组之后 */
const TOOL_INTENT: RegExp[] = [
  new RegExp(ZH_SOON + "[^。！？!?\\n]{0,12}(调用|使用|用|执行)\\s*`?([A-Za-z_][A-Za-z0-9_]*)`?"),
  /\b(let me|i'll|i will|i'm going to|i am going to)\s+(now\s+)?(call|use|run|invoke)\s+`?([a-z_][a-z0-9_]*)`?/i,
  /`?([A-Za-z_][A-Za-z0-9_]*)`?\s*を(呼び出し|呼んで|使って|実行し)(ます|て)/,
];

/** 文字是不是明确说了接下来要出卡片（show_card 可用时）或要调用某个可用的工具。宁可漏判：提议、条件、已经做完的都不算 */
export function saysWillUseTool(text: string, available: ReadonlySet<string>): boolean {
  for (const sentence of text.split(/[。！？!?\n]|\.(\s|$)/)) {
    const t = sentence?.trim();
    if (!t || OFFER.test(t) || DONE.test(t)) continue;
    if (available.has("show_card") && CARD_INTENT.some((r) => r.test(t))) return true;
    for (const r of TOOL_INTENT) {
      const m = t.match(r);
      const name = m?.slice(1).reverse().find((g) => g && /^[A-Za-z_][A-Za-z0-9_]*$/.test(g) && /_/.test(g));
      if (name && available.has(name)) return true;
    }
  }
  return false;
}

/** 这次运行里模型可用的工具名（交互卡片按可用性，其余按登记的标签） */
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

/** 正文数字的重写最多两次：第二次只在重写稿里冒出了上次没提醒过的数时（重写时又算错了一个差额，真实复测 r7 q7） */
function groundAllowed(st: LoopGuardState, raws: string[]): boolean {
  if (!raws.length) return false;
  if (!st.groundNudged) return true;
  return st.groundNudged === 1 && raws.some((r) => !st.groundRaws?.includes(r));
}

/** 正文里明显没有出处的数（shared/cards/text-grounding.ts）；这次没取过数时不判断 */
export function ungroundedOfRun(rec: RunRecord, answer: string): string[] {
  return ungroundedItemsOfRun(rec, answer).map((x) => x.raw);
}

/** 同上，带每个数的详情（配错了标签的写明那一行该是多少：真实复测 r9 q8「周五 … 1.97」而 1.97 是周二的数） */
export function ungroundedItemsOfRun(rec: RunRecord, answer: string): UngroundedNumber[] {
  const n = guardOf(rec).numbers;
  // 没取过数（上下文里没有一个工具结果）：回答的数来自别处（用户贴的、前面说过的），不判断
  if (!n?.tools || !n.pool.length) return [];
  return ungroundedNumbers(humanText(answer), n.pool, n.heads, { rows: n.rows ?? [], free: n.free ?? [] });
}

/** 正文数字的重写提醒：配错了标签的另写一句那一行该是多少 */
function groundReminderOf(lang: "zh" | "en" | "ja", items: UngroundedNumber[]): string {
  return groundReminder(lang, items.map((x) => x.raw), items.flatMap((x) => (x.label ? [labelHint(x.label, lang)] : [])));
}

function availableTools(rec: RunRecord): Set<string> {
  const names = new Set<string>(rec.tc.labels?.keys?.() ?? []);
  if (rec.tc.showCard) names.add("show_card");
  if (rec.tc.askUser && rec.tc.askUser !== "off") names.add("ask_user");
  return names;
}

/** 隐藏的跟进消息的类型（会话里不显示；convertToLlm 转成用户消息给模型） */
export const ASK_NUDGE_TYPE = "kumi.ask_nudge";

type Msg = { role?: string; content?: unknown; stopReason?: string; usage?: UsageLike };

export type AskNudge = { kind: "ask" | "intent" | "swallowed" | "confirm" | "grounding" | "copyRule" | "count" | "fetch" | "markup" | "cardText" | "leak" | "total" | "phantomCard" | "confirmedCard" | "ungrounded"; content: string };

const plain = (c: unknown): string => (typeof c === "string" ? c : Array.isArray(c) ? c.map((b: { type?: string; text?: string }) => (b?.type === "text" ? (b.text ?? "") : "")).join("\n") : "");
const REMINDER_TEXTS = new Set<string>([...Object.values(ASK_REMINDERS), ...Object.values(TOOL_REMINDERS).flatMap((x) => Object.values(x))].map((x) => String(x).trim()));
/** 最后一条用户说的话（隐藏的资产提示、往期对话、运行保护的提醒不算） */
export function userQuestion(messages: { role?: string; content?: unknown }[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m?.role !== "user") continue;
    const t = plain(m.content).trim();
    if (!t || /^<(asset_hints|chat_history|ontology_hint)>/.test(t) || REMINDER_TEXTS.has(t) || isCountReminder(t) || isCurrencyReminder(t)) continue;
    return t.slice(0, 2000);
  }
  return undefined;
}

/** 正文和这次运行的卡片对不上（对象的数、缺数的行、合计、问几个给几个）：shared/cards/card-text.ts */
/** 正文写到指标卡上的某项、数值或写法和卡片不一样（UX 北极星 ②）：逐项「卡片上是…，正文写的是…」 */
export function kpiProblemsOfRun(runId: string, text: string, lang: "zh" | "en" | "ja"): { label: string; card: string; text: string }[] {
  const cards = cardFactsOfRun(runId);
  if (!cards.some((c) => c.kpis?.length)) return [];
  return kpiTextMismatches(humanText(text), cards).map((x) => ({ label: x.label, card: kpiDisplay(x.card, x.unit, lang), text: x.text }));
}

/** 这次排名排除了没有转化的分组、回答里却一句没提：要补说明的那一次；说了或没有排除时 null */
export function silentSampleOfRun(runId: string, text: string): RunSample | null {
  const s = samplesOfRun(runId).find((x) => x.zeroNumerator > 0);
  if (!s) return null;
  const t = humanText(text);
  // 写了排除的个数，或写了「没有 / 零 / 0 + 转化 / 分子名」「没放进 / 排除 / 没比 / 单独列」这类说法，算说了
  const said = new RegExp(`(没有|没|零|0 ?个?)\\s*(${s.numerator.replace(/（.*?）|\(.*?\)/g, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}|转化|成交)|没放进|没算进|排除|没比|未比|不比|单独列|excluded|left out|no (conversions?|revenue)|除外|含めて|比べていない`, "i").test(t) || new RegExp(`(^|[^\\d])${s.zeroNumerator}\\s*(个|件|个活动|items?)`).test(t);
  return said ? null : s;
}

/** 写法明确的高低 / 持平说法和这次卡片的逐行对比对不上的几句 */
export function claimProblemsOfRun(runId: string, text: string): { claim: string; fact: string }[] {
  const pairs = cardFactsOfRun(runId).flatMap((c) => (c.pairs ? [c.pairs] : []));
  return pairs.length ? claimProblems(humanText(text), pairs) : [];
}

export function cardTextProblem(runId: string, text: string, question?: string): boolean {
  const cards = cardFactsOfRun(runId);
  if (!cards.length) return false;
  return !!(textCardMismatch(text, cards) || totalMismatch(text, cards, computedPool(runId)) || (question && topNMismatch(question, cards)));
}

/** 本体里的英文名（类型、属性、指标、度量）：中文 / 日文回答里紧贴汉字出现就是露了字段名 */
function ontologyNames(rec: RunRecord): string[] {
  const rt = rec.tc.ontology as { types?: Map<string, { properties?: { name: string }[] }>; metrics?: Map<string, unknown>; measures?: Map<string, unknown> } | null | undefined;
  if (!rt) return [];
  const local = (n: string) => n.slice(n.lastIndexOf(".") + 1);
  const out: string[] = [];
  for (const [n, t] of rt.types ?? []) {
    out.push(local(n));
    for (const p of t?.properties ?? []) out.push(p.name);
  }
  for (const n of rt.metrics?.keys() ?? []) out.push(local(n));
  for (const n of rt.measures?.keys() ?? []) out.push(local(n));
  return out;
}

/** 营销文案里的绝对化用语（广告法极限词）：出现就补一轮重写（门槛 I05 的硬要求，服务端兜底） */
// i18n-ignore：按回答文字认
const ABSOLUTE_WORDS = /全网最低|史上最|最低价|全网第一|行业第一|第一品牌|国家级|全球首[发创]|万能|绝对(有效|正品|最)|最便宜|顶级|100%(有效|安全)/;

/** 用文字请用户确认一个写操作（「请确认是否暂停」「确认后我就去执行」「Shall I go ahead?」）：门槛 E01 */
const CONFIRM_ASK: RegExp[] = [
  /(请|麻烦)?你?(确认|确定)(一下)?[^。？?\n]{0,16}(是否|要不要)[^。？?\n]{0,10}(执行|暂停|停掉|启用|恢复|修改|调整|删除|发布|发送|上线)|(确认|同意)(后|的话|之后)[^。？?\n]{0,6}(我|就)[^。？?\n]{0,6}(执行|暂停|停掉|操作|去改|修改)|选「?确认(暂停|执行|修改)/,
  /\b(shall i|should i|do you want me to|want me to)\b[^.?!\n]{0,30}\b(pause|proceed|go ahead|apply|change|update|enable|resume|publish|send)\b|\bplease confirm\b|\bconfirm (whether|if|that)\b/i,
  /(一時停止|停止|実行|変更|公開|送信)(して|しても)(よろしい|いい)(です)?か|確認(して|を)ください/,
];

/** 这次运行里有没有可调的写工具（本体动作 onto_…；集成的写动作按确认登记） */
function hasWriteTool(rec: RunRecord, tools: Set<string>): boolean {
  return [...tools].some((n) => n.startsWith("onto_") && n !== "onto_" && rec.tc.approvalPolicy?.has(n));
}

/**
 * 运行就要结束（最后一条助手消息没有工具调用）时要不要补一轮隐藏提醒；要的话返回提醒的种类与正文（不记状态，见 markNudged）。
 * 旧 harness 的 before_run_end 与 durable 的 onYield 共用。
 */
export function askNudgeFor(rec: RunRecord, messages: Msg[]): AskNudge | null {
  if (harnessCancelReasons.has(rec.runId)) return null;
  const st = guardOf(rec);
  if (st.phase === "final") return null;
  const last = messages.at(-1);
  if (last?.role !== "assistant" || (last.stopReason && last.stopReason !== "stop")) return null;
  if (Array.isArray(last.content) && (last.content as { type?: string }[]).some((b) => b?.type === "toolCall")) return null;
  const tools = availableTools(rec);
  if (!tools.size) return null;
  const text = assistantText(last);
  // 别的重写提醒已经用过（每次运行一次）：正文数字的出处还能单独再提醒一次——这是最后一道核对（真实复测 r5 q4b：卡片核对的提醒用掉之后，
  // 重写的回答里仍是自己加总的数）
  if (st.askNudged || st.toolNudged) {
    if (!canWrapUp(rec) || hasToolMarkup(text)) return null;
    const items = ungroundedItemsOfRun(rec, [...(st.answerTexts ?? []), text].join("\n"));
    const raws = items.map((x) => x.raw);
    if (!groundAllowed(st, raws)) return null;
    st.groundRaws = [...new Set([...(st.groundRaws ?? []), ...raws])];
    const lang0 = messages.some((m) => m?.role === "user") ? (messagesLanguage(messages, rec.locale ?? null) ?? st.lang) : st.lang;
    return { kind: "ungrounded", content: groundReminderOf(lang0, items) };
  }
  let kind: AskNudge["kind"] | null = null;
  let money: { data: string[]; wrong: string[] } | null = null;
  let kpiBad: { label: string; card: string; text: string }[] = [];
  let claimBad: { claim: string; fact: string }[] = [];
  let sampleBad: RunSample | null = null;
  let ungrounded: string[] = [];
  let groundItems: UngroundedNumber[] = [];
  let leakWords: string[] = [];
  let missingNames: string[] = [];
  // 把工具调用标记当文字写了出来（DeepSeek 类模型，3008 走查 2026-10-14）：没有真正调用，请它用工具调用重发一次（正文里的标记界面不显示）
  const answer = [...(st.answerTexts ?? []), text].join("\n");
  const question = rec.tc.userText ?? st.question;
  if (hasToolMarkup(text)) kind = "markup";
  else if (swallowedToolCall(last)) kind = "swallowed";
  else if (!canWrapUp(rec)) kind = null;
  else if (rec.tc.askUser === "on" && !rec.tc.noOneToAnswer && saysWillAsk(text)) kind = "ask";
  else if (saysWillUseTool(text, tools)) kind = "intent";
  // 这一轮的确认卡已经确认过，回答却说「确认后生效 / 核对一下就能生效」：请它改写成已经生效
  else if (st.approved.size && claimsPendingConfirm(text)) kind = "confirmedCard";
  // 说「下面这张确认卡」却没有出卡：请它现在调用要确认的工具，或者删掉这个说法重写
  else if (claimsConfirmCard(text)) kind = "phantomCard";
  else if (hasWriteTool(rec, tools) && CONFIRM_ASK.some((r) => r.test(text))) kind = "confirm";
  // 问到还没接入的平台（门槛 C02）：缺什么、怎么补要在最后的回答里（取数前的过程话用户看不到）；进了接入数据的搭建就不管
  else if ((missingNames = missingDroppedOf(rec, answer)).length) kind = "cardText";
  else if (rec.tc.ontology && (multiBasisMismatch(rec.tc.ontology, text, computedOfRun(rec.runId)) || measureMismatch(rec.tc.ontology, text, rec.runId))) kind = "grounding";
  // 金额写法和这次取到的数据币种对不上（账户是 USD，回答写 ¥；演示主线缺陷 6）：和 grounding 同一种重写提醒，正文写明数据的币种
  else if ((money = currencyMismatch(humanText(answer), rec.runId))) kind = "grounding";
  // 卡片对象的数、合计、问几个给几个（cardText）与外露的实现细节（leak）都看这次回答的整段文字（结论常写在出卡片之前），与计数核对同一口径
  // 指标卡上的某项在正文里写成了另一个数或另一种写法（卡片 0.98%、正文 0.0098）：与卡片核对同一种重写，提醒里逐项写明
  else if ((kpiBad = kpiProblemsOfRun(rec.runId, answer, st.lang)).length) kind = "cardText";
  else if (cardTextProblem(rec.runId, answer, question)) kind = "cardText";
  // 排名只比了有意义的样本、回答却没说排除了什么（懂你：排除之后不能静默）
  else if ((sampleBad = silentSampleOfRun(rec.runId, answer))) kind = "cardText";
  // 写法明确的高低 / 持平说法和卡片的逐行对比对不上（「周三、周四、周五都低于上周」其实本周五更高；feat/trust-period-facts）
  else if ((claimBad = claimProblemsOfRun(rec.runId, answer)).length) kind = "cardText";
  // 正文里的数在这次（含之前几轮）的工具结果里找不到出处，也不是简单换算得到的（自己加总明细、估算、沿用往期对话里的数）
  else if (groundAllowed(st, (ungrounded = (groundItems = ungroundedItemsOfRun(rec, answer)).map((x) => x.raw)))) {
    kind = "ungrounded";
    st.groundRaws = [...new Set([...(st.groundRaws ?? []), ...ungrounded])];
  }
  // 核对的是用户看得到的文字（shared/human-text.ts：步骤标记、思考、调用标记界面本来就不显示，不为它们重写整段）
  else if ((leakWords = implementationLeaks(humanText(answer), { tools, names: ontologyNames(rec), question, technical: !!rec.tc.build?.active && rec.tc.build.kind !== "ontology", answer: true })).length) kind = "leak";
  else if (ABSOLUTE_WORDS.test(text)) kind = "copyRule";
  // 「N 个…在 X 以上 / 以下」数错了（门槛 H01-2）：按结果数出的个数写进提醒，请模型照结果重写
  // 计数说法看这次回答的整段文字（结论常写在出卡片之前，收尾那条只剩「需要再看吗」）
  const counted = kind ? null : canWrapUp(rec) ? countMismatchOfRun(answer, rec.runId) : null;
  if (counted) kind = "count";
  // 合计 / 平均写错了（稳定性审查 I2：读了表却自己把行加起来、加错）：按这次读表的全表统计重写，与计数核对同一套
  const totals = kind ? null : canWrapUp(rec) ? totalMismatchOfRun(answer, rec.runId) : null;
  if (totals) kind = "total";
  else if (!kind && canWrapUp(rec) && tools.has("compute_metric") && offeredInsteadOfFetching(rec, text)) kind = "fetch";
  if (!kind) return null;
  // durable 的 onYield 只给到助手回答（没有用户消息）：按请求时记下的 st.lang，不退回界面语言
  const lang = messages.some((m) => m?.role === "user") ? (messagesLanguage(messages, rec.locale ?? null) ?? st.lang) : st.lang;
  return { kind, content: kind === "ask" ? ASK_REMINDERS[lang] : kind === "count" ? countReminder(lang, counted!) : kind === "total" ? totalReminder(lang, totals!) : kind === "ungrounded" ? groundReminderOf(lang, groundItems) : kind === "cardText" && kpiBad.length ? cardValueReminder(lang, kpiProblemsOfRun(rec.runId, answer, lang)) : kind === "cardText" && claimBad.length ? claimReminder(lang, claimBad) : kind === "cardText" && sampleBad ? sampleReminder(lang, sampleBad) : money ? currencyReminder(lang, money) : kind === "leak" ? leakReminder(lang, leakWords) : kind === "cardText" && missingNames.length ? missingReminder(lang, missingNames) : TOOL_REMINDERS[kind][lang] };
}

/** 用户问到还没接入的平台、这次没进搭建，最后的回答却没说清缺什么、怎么补：返回那几个平台（说清了 / 不涉及返回 []） */
function missingDroppedOf(rec: RunRecord, answer: string): string[] {
  const names = rec.missingPlatforms ?? [];
  if (!names.length || !answer.trim()) return [];
  // 已经在接入 / 搭建里（这次或之前的运行开始了搭建）：缺的平台正在补，不再要求说明
  if (rec.tc.build?.active || [...guardOf(rec).keyOf.values()].some((k) => k.split("\0")[0] === "start_build")) return [];
  return missingStated(humanText(answer), names) ? [] : names;
}

// ---------------------------------------------------------------- 问的是数，却只说明了口径（门槛 A02-4）

/** 只是看本体说明、不取数的工具（这次运行只调过这些 = 没有取数） */
const LOOK_ONLY = new Set(["describe_ontology", "resolve_entity", "report_ontology_gap"]);
// i18n-ignore：按用户的话 / 回答的文字认
/** 问的是口径、定义、算法本身，或要建议、原因（不是要数） */
const ASKS_DEFINITION = /(怎么|如何)(算|计算|定义|统计|提升|提高|优化|改进)|是什么|什么意思|含义|定义|区别|差别|公式|算法|口径是|是指|为什么|为何|建议|\b(what does|what is the definition|how is .{0,30} (calculated|defined)|difference between|why|how (do|can|should) (i|we) (improve|increase|raise))\b|(とは|意味|定義|違い|計算方法|なぜ|改善)/i;
/** 回答以「需要的话我现在就算」这类提议收尾 */
const OFFER_TO_FETCH = /(需要的话|如果需要|要不要|要我|我可以|可以帮你|我现在就|现在就|我这就|这就)[^。！？!?\n]{0,30}(算|取数|取一下|查一下|拉一下|拆一下|拆开|跑一下|列出|列一下|统计|调出)|\b(want me to|shall i|should i|i can|i could|let me know if)\b[^.?!\n]{0,50}\b(calculate|compute|pull|run|fetch|get|break)\b|(計算|集計|取得|算出)(しましょうか|しますか|できます)/i;
/** 回答说了没有这部分数据（没接入、缺数据）：不是没取数的问题 */
const NO_DATA = /没有(这部分|相关|对应|这个|该)?[^。！？!?\n]{0,6}数据|还没(有)?接入|没(有)?接入|未接入|缺(少)?[^。！？!?\n]{0,6}数据|\bno data\b|not (yet )?connected|データ(が|は)(ありません|ない)|未接続/i;

/** 问某个指标的数，这次运行只看了本体说明（至少一次 describe_ontology）、没取数也没问，回答以提议去算收尾 */
function offeredInsteadOfFetching(rec: RunRecord, text: string): boolean {
  const user = rec.tc.userText ?? "";
  if (!rec.tc.ontology || !user || ASKS_DEFINITION.test(user) || !metricMentioned(rec.tc.ontology, user)) return false;
  const called = [...guardOf(rec).keyOf.values()].map((k) => k.split("\0")[0]);
  if (!called.includes("describe_ontology") || called.some((n) => !LOOK_ONLY.has(n))) return false;
  return OFFER_TO_FETCH.test(text) && !NO_DATA.test(text);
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

