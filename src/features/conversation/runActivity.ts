/**
 * 运行中「现在在做什么」（docs/ui-patterns.md「运行中与等待」）：署名后面那一行状态、计时从哪里算、读屏播什么，
 * 都从这里推出来（纯函数，不依赖 React）。同一时间只有一个当前阶段。
 */
import type { Step } from "./types";
import { t } from "@/lib/i18n";

/**
 * think 正在思考 · prepare 正在准备运行环境 · reason 模型在推理 · tool 调用工具 · sub 子 Agent 在工作 ·
 * approval 等你确认 · question 等你回答 · answer 正在输出文字（状态行让位给文字本身）·
 * queue 排队中（工作空间同时运行的任务满了，有空位自动开始，server/engine/run-queue.ts）
 */
export type ActivityKind = "think" | "prepare" | "reason" | "tool" | "sub" | "approval" | "question" | "answer" | "queue";

export type RunActivity = {
  kind: ActivityKind;
  /** 署名后面的那一行（answer 时为空：文字本身就是进展） */
  text: string;
  /** 阶段换了没有：换了就重新计时、读屏播一次 */
  key: string;
  /** 这一阶段从什么时候开始（服务端时间）；不知道时为 null，由调用方用看到它的时刻 */
  since: number | null;
  /** 在等你处理：一切循环动画停下 */
  waiting: boolean;
};

export type ActivityInput = {
  running: boolean;
  /** 已经发出、运行还没建立（乐观显示的那一轮） */
  sending?: boolean;
  /** 等我确认的数（别人发起的运行里的不算） */
  approvals: number;
  /** 这一步在等别人确认（只有运行发起人能确认）：他的名字 */
  waitingFor?: string | null;
  /** 等我回答的提问数（别人发起的运行里的不算） */
  questions: number;
  /** 提问在等别人回答（只有运行发起人能回答）：他的名字 */
  questionWaitingFor?: string | null;
  /** run_phase："sandbox" = 正在准备运行环境 */
  phase: string | null;
  reasoning: { since: number } | null;
  /** 最后一轮的顶层步骤（含子 Agent 的 children） */
  steps: Step[];
  /** 正在流式输出文字 */
  streaming: boolean;
  /**
   * 「正在思考」从什么时候算起（服务端时间）：这次运行开始、最近一个工具结束、最近一条消息落库里最晚的那个。
   * 刷新页面后计时接着算，不从打开页面那一刻重来
   */
  thinkSince?: number | null;
  /** 工具开始的时间（实时事件里的 startedAt），按步骤 id 查 */
  toolStartedAt?: (stepId: string) => number | undefined;
  /** 排队中：前面还有几个、从什么时候开始排 */
  queued?: { position: number; since: number } | null;
};

/** 步骤的名字：系统集成的动作只写集成名（「正在调用 Google Analytics…」），其余写步骤名 */
const stepTarget = (s: Step) => s.integrationTool?.name ?? s.name;

export function runActivity(i: ActivityInput): RunActivity | null {
  if (!i.running && !i.sending) return null;
  // 排队中：还没开始，没有步骤与确认；计时从开始排算（位置变了不重新计时）
  if (i.queued) return { kind: "queue", text: queueText(i.queued.position), key: "queue", since: i.queued.since, waiting: false };
  if (i.approvals > 0) return { kind: "approval", text: t("等待你确认"), key: "approval", since: null, waiting: true };
  if (i.questions > 0) return { kind: "question", text: t("等待你回答"), key: "question", since: null, waiting: true };
  if (i.questionWaitingFor) return { kind: "question", text: t("等待 {name} 回答", { name: i.questionWaitingFor }), key: "question", since: null, waiting: true };
  const running = i.steps.filter((s) => s.status === "running");
  const awaiting = i.steps.some((s) => s.status === "awaiting" || s.children.some((c) => c.status === "awaiting"));
  if (awaiting || i.waitingFor) return { kind: "approval", text: i.waitingFor ? t("等待 {name} 确认", { name: i.waitingFor }) : t("等待你确认"), key: "approval", since: null, waiting: true };
  const step = running.at(-1);
  if (step) {
    const since = i.toolStartedAt?.(step.id) ?? null;
    if (step.kind === "subagent") {
      const child = step.children.filter((c) => c.status === "running").at(-1);
      return child
        ? { kind: "sub", text: t("{agent}正在调用 {name}…", { agent: step.name, name: stepTarget(child) }), key: `sub:${step.id}:${child.id}`, since: i.toolStartedAt?.(child.id) ?? since, waiting: false }
        : { kind: "sub", text: t("{agent}正在工作…", { agent: step.name }), key: `sub:${step.id}`, since, waiting: false };
    }
    const text = step.toolName === "show_card" ? t("正在生成卡片…") : t("正在调用 {name}…", { name: stepTarget(step) });
    return { kind: "tool", text, key: `tool:${step.id}`, since, waiting: false };
  }
  if (i.streaming) return { kind: "answer", text: "", key: "answer", since: null, waiting: false };
  if (i.reasoning) return { kind: "reason", text: t("正在深入思考…"), key: `reason:${i.reasoning.since}`, since: i.reasoning.since, waiting: false };
  const since = i.thinkSince ?? null;
  if (i.phase === "sandbox") return { kind: "prepare", text: t("正在准备运行环境…"), key: "prepare", since, waiting: false };
  return { kind: "think", text: t("正在思考…"), key: "think", since, waiting: false };
}

/** 排队中的一句：前面还有 N 个 / 下一个就是你 */
export function queueText(position: number): string {
  return position > 0 ? t("排队中，前面还有 {n} 个", { n: position }) : t("排队中，有空位就开始");
}

/** 长等待的阈值：≥3 秒出现计时，≥15 秒一行说明，≥60 秒换一句 */
export const TIMER_AFTER_MS = 3_000;
export const HINT_SLOW_MS = 15_000;
export const HINT_LONG_MS = 60_000;

/** 当前这一步等了多久时，状态行下面的说明（不到 15 秒没有） */
export function waitHint(ms: number): string | null {
  if (ms >= HINT_LONG_MS) return t("已经等了 1 分多钟。可以继续等，也可以停止后换个问法。");
  if (ms >= HINT_SLOW_MS) return t("这一步比较慢。可以先去做别的，运行会在后台继续，完成后侧栏会标出来。");
  return null;
}

/** 排队等了 15 秒以上时的说明（不到 15 秒没有） */
export function queueHint(ms: number): string | null {
  return ms >= HINT_SLOW_MS ? t("同时运行的任务满了，前面的完成后会自动开始。可以先去做别的，不想等可以停止。") : null;
}

/** 计时的写法：59 秒以内「N 秒」，之后「N 分 MM 秒」 */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return t("{n} 秒", { n: s });
  return t("{m} 分 {s} 秒", { m: Math.floor(s / 60), s: String(s % 60).padStart(2, "0") });
}

/**
 * 运行用时不算等你的时间（第四轮走查后裁定）：从开始到现在（正在等你时到开始等的那一刻）减去已经结束的等待。
 * waitedMs / waitingSince 来自服务端的 run_wait 事件（server/engine/human-wait.ts），刷新后重放，计时一致。
 */
export function workingMs(o: { startedAt: number; now: number; waitedMs: number; waitingSince: number | null }): number {
  const end = o.waitingSince !== null ? Math.min(o.now, o.waitingSince) : o.now;
  return Math.max(0, end - o.startedAt - Math.max(0, o.waitedMs));
}

/** 「另等你 N」：等你的时间（悬停提示与读屏用；不到 1 秒不写） */
export function waitedText(ms: number): string | null {
  return ms >= 1000 ? t("另等你 {time}", { time: formatElapsed(ms) }) : null;
}

/** 「思考了 N 秒」：不足 1 秒按 1 秒算 */
export function reasonedText(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  return s < 60 ? t("思考了 {n} 秒", { n: s }) : t("思考了 {m} 分 {s} 秒", { m: Math.floor(s / 60), s: String(s % 60).padStart(2, "0") });
}

/**
 * 读屏要播的一句（只播阶段变化，docs/ui-patterns.md「运行中与等待」）：思考、调用、等你、慢。
 * answer（开始输出文字）不播——文字本身读屏会按需读；返回 null 表示这一阶段不播。
 */
export function announcementOf(a: RunActivity, agentName: string): string | null {
  switch (a.kind) {
    case "think":
      return t("{agent}正在思考", { agent: agentName });
    case "reason":
      return t("{agent}正在深入思考", { agent: agentName });
    case "prepare":
      return t("正在准备运行环境");
    case "tool":
    case "sub":
      return a.text.replace(/…$/, "");
    case "approval":
      return t("需要你确认");
    case "question":
      return t("需要你回答");
    case "queue":
      return a.text;
    case "answer":
      return null;
  }
}

/** 阶段开始的时刻：同一阶段（key 不变）只定一次，之后 since 再变也不动；换阶段用 since（服务端时间），不知道时用 now；没有阶段（运行结束）清掉 */
export type PhaseStart = { key: string; at: number } | null;
export function nextPhaseStart(prev: PhaseStart, a: RunActivity | null, now: number): PhaseStart {
  if (!a) return null;
  if (prev && prev.key === a.key) return prev;
  return { key: a.key, at: a.since ?? now };
}

type TickClock = { now: () => number; setTimeout: (fn: () => void, ms: number) => unknown; clearTimeout: (h: unknown) => void };
const realTickClock: TickClock = { now: () => Date.now(), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };

/**
 * 运行计时共用的时钟（署名后的「· N 秒」、15 / 60 秒说明、底栏的总时长）。按「从哪一刻算起」（origin）分组：
 * - 同一个 origin 只有一个定时器，每一下把同一个 now 发给所有订阅者（React 在同一个任务里的更新合成一次渲染），
 *   后挂上的组件也先拿这个 now —— 署名计时与 15 秒说明读同一个 now，不会一个到 15 秒、一个还停在 14 秒；
 * - 定时器对齐 origin 的整秒（origin + 1 秒、+ 2 秒……）触发：「15 秒」在第 15 秒那一刻就出现，不会晚到将近 1 秒。
 * 以前各组件各起一个 setInterval，相位随挂载时刻而定（run-status 走查偶发「15 秒时计时不对：· 14 秒」）。
 */
export function createTickers(clock: TickClock = realTickClock, periodMs = 1000) {
  type Ticker = { now: number; handle: unknown; subs: Set<(now: number) => void> };
  const all = new Map<number, Ticker>();
  const schedule = (origin: number, tk: Ticker) => {
    const n = clock.now();
    const next = origin + (Math.floor((n - origin) / periodMs) + 1) * periodMs;
    tk.handle = clock.setTimeout(() => {
      tk.now = clock.now();
      for (const f of tk.subs) f(tk.now);
      schedule(origin, tk);
    }, Math.max(1, next - n));
  };
  return {
    /** origin 这一组在走时是它共用的 now；没在走时是当前时间 */
    now: (origin: number) => all.get(origin)?.now ?? clock.now(),
    subscribe(origin: number, fn: (now: number) => void) {
      let tk = all.get(origin);
      if (!tk) {
        tk = { now: clock.now(), handle: null, subs: new Set() };
        all.set(origin, tk);
        schedule(origin, tk);
      }
      const own = tk;
      own.subs.add(fn);
      return () => {
        own.subs.delete(fn);
        if (!own.subs.size) {
          clock.clearTimeout(own.handle);
          if (all.get(origin) === own) all.delete(origin);
        }
      };
    },
  };
}
