// 运行级保护：重复调用检测与到上限时的收尾轮（docs/ARCHITECTURE.md「运行保护」）。
//
// 背景（第四轮真实模型走查，deepseek-flash）：Agent 连续 8 轮发出同一批 6 个计算器调用（参数完全相同、结果全对），
// 直到「已达到最大轮数」被停下，用户一个字都没拿到。两件事都用 harness 自己的挂点做，不另起一套循环：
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
//   2. 收尾轮（turn_end 计数 / 运行时间计时器 → 这里的 enterFinal）
//      达到最大轮数或运行时间上限时不直接停：再给模型一轮，不提供工具（before_payload 写 tool_choice none、
//      transform_context 追加「已达到运行上限……」），这一轮有自己的时间上限（finalTurnTimeoutMs，按运行时间上限算）与输出上限
//      （FINAL_TURN_MAX_TOKENS）。模型仍调工具（before_tool 一律拦下）或超时，就按原来的停止文案结束。
//      不适用：评估运行（rec.noWrapUp——评估照原上限打分）、用户停止的运行（取消原因已记下，不进收尾）。
//
// 状态都挂在运行注册表的记录上（rec.guard），运行注销即释放；子 Agent 运行有自己的记录，同样适用。
// 运行收尾时 summarizeGuard() 写进 runs.guard（界面据此在重新打开后也能显示「重复调用，已复用结果」「已提醒收尾」
// 「已达到上限 · 已给出总结」），并记指标与审计。
import type { AgentHarnessTool, HarnessEvent, HookHandler } from "@earendil-works/pi-agent-core";
import { runOf, type RunRecord } from "./run-context";
import { harnessCancelReasons, requestRunCancel } from "./concurrency";
import { appendToLastMessage, messagesLanguage, type ReplyLanguage } from "./language-reminder";
import { rootRunOf } from "./run-tree";
import { emit } from "../runtime";
import { inc } from "../metrics";
import type { RunGuard } from "../../shared/types";
import { FINAL_BLOCK_TEXT, NOTICE_FINAL_LOOP, NOTICE_FINAL_TIME, NOTICE_FINAL_TURNS, NOTICE_REMIND, REUSED_DETAILS_KEY } from "../../shared/run-guard.ts";

/** 累计重复几次就提醒：3——一次重复可能是模型核对，两次可能是巧合，三次基本是在打转 */
export const REPEAT_THRESHOLD = 3;
/**
 * 收尾轮自己的时间上限（毫秒）：按 Agent 的运行时间上限算——十分之一，夹在 15～45 秒之间（一轮不带工具的作答足够；
 * 上限很长的 Agent（几小时）也只给 45 秒，且始终小于运行看门狗的宽限 60 秒）。RUN_WRAPUP_TIMEOUT_MS 可整体覆盖（测试用）。
 */
export function finalTurnTimeoutMs(timeoutSeconds: number): number {
  const env = Number(process.env.RUN_WRAPUP_TIMEOUT_MS);
  if (env > 0) return Math.max(1000, env);
  const limitMs = (Number(timeoutSeconds) > 0 ? Number(timeoutSeconds) : 180) * 1000;
  return Math.min(45_000, Math.max(15_000, Math.round(limitMs / 10)));
}
/** 收尾轮的输出上限（token）：写总结用不了更多；Agent 自己的输出上限（maxTokens）更小时用它的 */
export const FINAL_TURN_MAX_TOKENS = 4096;

export const MAX_TURNS_REASON = "已达到最大轮数";
export const TIME_LIMIT_REASON = "已达到运行时间上限";
/** 收尾轮里模型仍在调工具（因重复调用进入收尾时）：停止文案 */
export const LOOP_STOP_REASON = "Agent 一直在重复同样的调用，已停止";

// 界面上的提示（run_notice；前端 serverText 翻译）：shared/run-guard.ts
export { NOTICE_REMIND, NOTICE_FINAL_LOOP, NOTICE_FINAL_TURNS, NOTICE_FINAL_TIME };

// i18n-ignore：给模型看的提醒。写成「（提醒：……）」的形式，与回复语言提醒同一种外形（测试与走查的假模型统一剥掉）
type Texts = Record<ReplyLanguage, string>;
export const LOOP_REMINDERS: { remind: Texts; finalLimit: Texts; finalLoop: Texts } = {
  remind: {
    zh: "（提醒：你在重复同样的调用。现在根据已有结果直接给出最终回答；如果缺信息，说明缺什么。）",
    en: "(Reminder: you are repeating the same calls. Give your final answer now from the results you already have; if information is missing, say what is missing.)",
    ja: "（リマインダー：同じ呼び出しを繰り返しています。今ある結果をもとに最終回答をしてください。情報が足りない場合は、何が足りないかを書いてください。）",
  },
  finalLimit: {
    zh: "（提醒：已达到运行上限：请根据目前已有的结果写出总结和下一步建议，不要再调用工具。）",
    en: "(Reminder: the run limit has been reached. Write a summary of the results so far and suggest next steps. Do not call any more tools.)",
    ja: "（リマインダー：実行の上限に達しました。ここまでの結果をもとにまとめと次の一手を書いてください。ツールはもう呼ばないでください。）",
  },
  finalLoop: {
    zh: "（提醒：你仍在重复同样的调用，这一轮不再提供工具。根据已有结果直接给出最终回答；如果缺信息，说明缺什么。）",
    en: "(Reminder: you are still repeating the same calls, so no tools are available in this turn. Give your final answer from the results you already have; if information is missing, say what is missing.)",
    ja: "（リマインダー：まだ同じ呼び出しを繰り返しているため、このターンではツールを使えません。今ある結果をもとに最終回答をしてください。情報が足りない場合は、何が足りないかを書いてください。）",
  },
};
// i18n-ignore：给模型看的工具结果说明
const REUSED_NOTE: Record<ReplyLanguage, (step: number) => string> = {
  zh: (n) => `这次调用与第 ${n} 步完全相同，已直接返回之前的结果；请用已有结果继续，不要重复调用。`,
  en: (n) => `This call is identical to step ${n}, so the earlier result is returned as is. Continue with the results you have; do not repeat the call.`,
  ja: (n) => `この呼び出しはステップ ${n} とまったく同じなので、前の結果をそのまま返します。今ある結果で続けてください。同じ呼び出しを繰り返さないでください。`,
};
const FINAL_BLOCK: Record<ReplyLanguage, string> = FINAL_BLOCK_TEXT;

export type ReadOnlyKind = "local" | "remote";
/** 不是只读、但也不改数据的工具：成功之后不让之前的只读结果失效 */
const NOT_WRITES = new Set(["show_card", "ask_user"]);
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
  reused: number;
  phase: "normal" | "reminded" | "final";
  /** 因重复调用提醒过收尾（到上限直接进收尾轮的不算） */
  reminded: boolean;
  /** 提醒已经进过一次模型请求（之后的重复才算「提醒后仍重复」） */
  remindSeen: boolean;
  wrapUp?: Wrap;
  /** 收尾轮的请求已经发出（这之后 turn_end 还带工具结果 = 收尾失败） */
  finalRequested: boolean;
  summarized: boolean;
  lang: ReplyLanguage;
  finalTimer?: ReturnType<typeof setTimeout>;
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
    reused: 0,
    phase: "normal",
    reminded: false,
    remindSeen: false,
    finalRequested: false,
    summarized: false,
    lang: rec.locale ?? "zh",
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

function remind(rec: RunRecord, st: LoopGuardState): void {
  if (st.phase !== "normal") return;
  st.phase = "reminded";
  st.reminded = true;
  inc("run_guard_total", { action: "remind" });
  notice(rec, NOTICE_REMIND);
}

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
  notice(rec, cause === "loop" ? NOTICE_FINAL_LOOP : cause === "timeout" ? NOTICE_FINAL_TIME : NOTICE_FINAL_TURNS);
  const timer = setTimeout(() => {
    if (runOf(rec.runId) === rec) requestRunCancel(rec.runId, stopReason(st));
  }, finalTurnTimeoutMs(rec.agent.data.timeoutSeconds));
  timer.unref?.();
  st.finalTimer = timer;
}

/** 收尾失败时的停止文案：沿用原来的上限文案；因重复调用进入收尾的用自己的 */
export function stopReason(st: LoopGuardState): string {
  return st.wrapUp === "timeout" ? TIME_LIMIT_REASON : st.wrapUp === "loop" ? LOOP_STOP_REASON : MAX_TURNS_REASON;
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
    st.turnRepeats += 1;
    inc("run_guard_total", { action: "repeat" });
    const kind = rec.tc.readOnly?.get(event.toolName);
    const reusable = !!prior.content && (kind === "local" || (kind === "remote" && st.phase !== "normal"));
    if (reusable && !(await needsApproval(rec, event.toolName, event.args).catch(() => true))) {
      st.reuse.set(event.toolCallId, { step: prior.step, content: prior.content! });
      st.reused += 1;
      inc("run_guard_total", { action: "reuse" });
    }
    if (st.repeats >= REPEAT_THRESHOLD) remind(rec, st);
    return undefined;
  };
}

/** after_tool：记下成功的调用。要排在加 [step:id] 标记的钩子之前注册，留的是工具的原始结果 */
export function createLoopGuardAfterTool(): HookHandler<"after_tool"> {
  return (event) => {
    const rec = runOf(event.runId);
    const st = rec?.guard;
    if (!rec || !st || event.isError) return undefined;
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
  return (event) => {
    const rec = runOf(event.runId);
    if (!rec) return undefined;
    const st = guardOf(rec);
    st.lang = messagesLanguage(event.messages as { role?: string; content?: unknown }[], rec.locale ?? null) ?? st.lang;
    if (st.phase === "normal") return undefined;
    let note: string;
    if (st.phase === "final") {
      st.finalRequested = true;
      note = (st.wrapUp === "loop" ? LOOP_REMINDERS.finalLoop : LOOP_REMINDERS.finalLimit)[st.lang];
    } else {
      st.remindSeen = true;
      note = LOOP_REMINDERS.remind[st.lang];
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

export function createLoopGuardPayload(): HookHandler<"before_payload"> {
  return (event) => {
    const rec = runOf(event.runId);
    const st = rec?.guard;
    if (!rec || !st || st.phase !== "final") return undefined;
    const limit = rec.agent.data.maxTokens > 0 ? Math.min(rec.agent.data.maxTokens, FINAL_TURN_MAX_TOKENS) : FINAL_TURN_MAX_TOKENS;
    return { payload: finalTurnPayload(event.payload, String(event.model.api), limit) };
  };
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
  event: Extract<HarnessEvent, { type: "turn_end" }>,
  limitReached: boolean,
): { stop?: string } {
  const st = guardOf(rec);
  const batch = st.batch.slice().sort().join("\n");
  const sameBatch = batch !== "" && batch === st.lastBatch && st.turnRepeats === st.batch.length;
  const repeatedThisTurn = st.turnRepeats > 0;
  st.lastBatch = batch || null;
  st.batch = [];
  st.turnRepeats = 0;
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
  if (st.phase === "reminded" && st.remindSeen && repeatedThisTurn) enterFinal(rec, "loop");
  else if (sameBatch) remind(rec, st);
  // 已因重复进了收尾轮时不重复进入（enterFinal 自己判）
  if (limitReached) enterFinal(rec, "max_turns");
  return {};
}

/** 运行收尾：要写进 runs.guard 的摘要（什么都没发生时为 null），顺带停掉收尾计时器 */
export function summarizeGuard(rec: RunRecord | undefined): RunGuard | null {
  const st = rec?.guard;
  if (!st) return null;
  if (st.finalTimer) clearTimeout(st.finalTimer);
  if (!st.repeats && st.phase === "normal") return null;
  return {
    repeats: st.repeats,
    reused: st.reused,
    reminded: st.reminded,
    ...(st.wrapUp ? { wrapUp: st.wrapUp, summarized: st.summarized } : {}),
  };
}

/** 工具结果 details 里的复用标记（界面显示「重复调用，已复用结果」，shared/run-guard.ts） */
export { REUSED_DETAILS_KEY };

/**
 * 工具外壳：before_tool 判定为复用的调用，不执行，直接返回之前的结果（前面加一句说明）。其余调用原样执行。
 * compileAllTools 统一套上（顶层 Agent 与子 Agent 的工具集都经过它）。
 */
export function withReusedResults<T extends AgentHarnessTool<any>>(tools: T[]): T[] {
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
