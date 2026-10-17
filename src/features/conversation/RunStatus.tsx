/**
 * 运行中与等待（docs/ui-patterns.md「运行中与等待」）：
 * - LiveStatus：署名后面的一行「正在思考… · 17 秒」（光扫，全屏唯一在动的位置）；
 * - LiveHint：15 / 60 秒的说明，在输入框正上方（署名滚出视野也看得见）；
 * - EndedStatus：没能完成 / 已停止 · 用时 N 秒（静止）；
 * - ReasoningLine：「思考了 N 秒」；
 * - RunStatusBar：输入框底栏里的「运行中 · 总时长 · N 个已自行处理 · N 项等你处理」（静态，点了跳过去；不写失败数，运行没结束时的失败都是中途的）；
 * - RunAnnouncer：读屏只播阶段变化（≥2 秒一条，排队只留最新；短于 1 秒的工具不播）。
 */
import { useEffect, useRef, useState } from "react";
import { Hourglass, Sparkle } from "lucide-react";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import { announcementOf, createTickers, formatElapsed, nextPhaseStart, HINT_LONG_MS, queueHint, reasonedText, TIMER_AFTER_MS, waitedText, waitHint, workingMs, type PhaseStart, type RunActivity } from "./runActivity";
import type { Step, TurnItem } from "./types";
import { scrollMotion } from "@/lib/motion";
import { toolFailure } from "../../../shared/tool-error";

const tickers = createTickers();

/**
 * 每秒更新一次的当前时间；active 为 false 时不走。origin：从哪一刻算起的计时（阶段开始、运行开始）——
 * 同一个 origin 的组件共用一个定时器、拿同一个 now，并在 origin 的整秒上更新（createTickers）
 */
export function useNow(active: boolean, origin = 0): number {
  const [now, setNow] = useState(() => tickers.now(origin));
  useEffect(() => {
    if (!active) return;
    const off = tickers.subscribe(origin, setNow);
    setNow(tickers.now(origin));
    return off;
  }, [active, origin]);
  return now;
}

/**
 * 当前阶段从什么时候算起（nextPhaseStart）。只在 useConversation 里调一次、写回 activity.since，
 * 署名计时与 15 / 60 秒说明读同一个值（以前各算各的：没有服务端时间时各用各渲染那一刻的 Date.now()）
 */
export function usePhaseStart(a: RunActivity | null): number | null {
  const ref = useRef<PhaseStart>(null);
  ref.current = nextPhaseStart(ref.current, a, Date.now());
  return ref.current?.at ?? null;
}

/** 署名后面的状态行与它下面的说明。answer（正在输出文字）时什么都不显示：文字本身就是进展 */
export function LiveStatus({ activity }: { activity: RunActivity }) {
  const ticking = !activity.waiting && activity.kind !== "answer";
  const now = useNow(ticking, activity.since ?? 0);
  const start = activity.since ?? now;
  const ms = Math.max(0, now - start);
  if (activity.kind === "answer") return null;
  return (
    <span data-run-activity={activity.kind} className={cn("flex min-w-0 items-center gap-1", activity.waiting ? "text-warn-fg" : "text-ink-3")}>
      <span aria-hidden>·</span>
      <span className={cn("min-w-0 truncate", !activity.waiting && "run-shimmer")} title={activity.text} data-shimmer={activity.waiting ? undefined : activity.text}>
        {activity.text}
      </span>
      {ticking && ms >= TIMER_AFTER_MS && <span className="shrink-0 tabular-nums">· {formatElapsed(ms)}</span>}
    </span>
  );
}

/**
 * 当前这一步等了 15 / 60 秒以上时的一行说明。放在输入框正上方、贴着底栏的运行状态（第四轮走查后从署名下面挪过来：
 * 长回合里署名早就滚出视野，说明只剩读屏能听到）。不是 live region：读屏的「这一步比较慢」由 RunAnnouncer 播。
 */
export function LiveHint({ activity }: { activity: RunActivity | null }) {
  const ticking = !!activity && !activity.waiting && activity.kind !== "answer";
  const now = useNow(ticking, activity?.since ?? 0);
  const start = activity?.since ?? now;
  const hint = ticking ? (activity!.kind === "queue" ? queueHint(now - start) : waitHint(now - start)) : null;
  if (!hint) return null;
  return (
    <p
      data-run-hint={now - start >= HINT_LONG_MS ? "long" : "slow"}
      className="m-0 mb-1.5 flex items-start gap-1.5 px-1 text-caption text-ink-2 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-base motion-safe:ease-standard"
    >
      <Hourglass aria-hidden className="mt-0.5 size-3.5 shrink-0 text-ink-3" />
      <span className="min-w-0">{hint}</span>
    </p>
  );
}

/**
 * 运行结束但没有正常完成：没能完成（红）/ 已停止（灰）/ 已达到上限 · 已给出总结（灰：达到最大轮数或运行时间上限后，
 * 平台给了一轮不带工具的收尾、模型写出了总结，server/engine/loop-guard.ts）· 用时 N 秒（不算等你的时间）
 */
export function EndedStatus({ kind, ms, waitedMs = 0 }: { kind: "failed" | "stopped" | "limited"; ms: number | null; waitedMs?: number }) {
  const text = kind === "failed" ? t("没能完成") : kind === "limited" ? t("已达到上限 · 已给出总结") : t("已停止");
  return (
    <span data-run-ended={kind} title={waitedText(waitedMs) ?? undefined} className={cn("flex min-w-0 items-center gap-1", kind === "failed" ? "text-err-fg" : "text-ink-3")}>
      <span aria-hidden>·</span>
      <span className="truncate">{ms !== null ? t("{state} · 用时 {time}", { state: text, time: formatElapsed(ms) }) : text}</span>
    </span>
  );
}

/** 推理结束后留一行「思考了 N 秒」（纯文字：不展示思考内容，点不开） */
export function ReasoningLine({ ms }: { ms: number }) {
  return (
    <p data-reasoning-line className="m-0 flex items-center gap-1.5 text-caption text-ink-3">
      <Sparkle aria-hidden className="size-3.5 shrink-0" />
      {reasonedText(ms)}
    </p>
  );
}

export type RunCounts = { running: number; failed: number; awaiting: number; /** 失败后又自己处理了（同一个工具之后成功了）的步骤 */ recovered?: number; /** awaiting 里有几项是提问（其余是确认）：全是提问时写「等你回答」 */ questions?: number };

/**
 * 这次运行的步骤里有几个在跑、几个失败（含子 Agent 的步骤，按出现顺序）；awaiting 是等你处理的确认与提问数。
 * 第六轮走查：模型读错一次路径、换个路径读成功后接着做完，底栏却一直挂着「1 个失败」。
 * 规则：失败的步骤之后**同一个工具**有成功的步骤 → 算「已自行处理」（recovered），不算失败；步骤列表里它照样标失败。
 */
export function runStatusCounts(steps: (Pick<Step, "status" | "children" | "toolName"> & { result?: string })[], awaiting: number, questions = 0): Required<RunCounts> {
  const flat: (Pick<Step, "status" | "toolName"> & { result?: string })[] = [];
  const walk = (list: (Pick<Step, "status" | "children" | "toolName"> & { result?: string })[]) => {
    for (const s of list) {
      flat.push(s);
      walk(s.children ?? []);
    }
  };
  walk(steps);
  let running = 0;
  let failed = 0;
  let recovered = 0;
  flat.forEach((s, i) => {
    if (s.status === "running") running++;
    // 人在确认卡上拒绝的、确认过期的（都没有执行）不算失败
    else if (s.status === "error" && toolFailure(s.result).kind !== "denied" && toolFailure(s.result).kind !== "expired") {
      if (s.toolName && flat.slice(i + 1).some((x) => x.status === "done" && x.toolName === s.toolName)) recovered++;
      else failed++;
    }
  });
  return { running, failed, recovered, awaiting, questions: Math.min(questions, awaiting) };
}

/**
 * 停下来等你时状态行写什么（乔布斯评审 P1-9：提问卡标题是「需要你回答」，底栏却写「等你确认」）：全是提问写「等你回答」，
 * 全是确认写「等你确认」，两样都有写「N 项等你处理」。
 */
export function awaitingText(c: Pick<RunCounts, "awaiting" | "questions">): string {
  const q = c.questions ?? 0;
  if (q > 0 && q >= c.awaiting) return c.awaiting === 1 ? t("等你回答") : t("{n} 项等你回答", { n: c.awaiting });
  if (q === 0) return c.awaiting === 1 ? t("等你确认") : t("{n} 项等你确认", { n: c.awaiting });
  return t("{n} 项等你处理", { n: c.awaiting });
}

/** 最后一轮的全部步骤（运行中的就是这一轮） */
export function lastTurnSteps(turns: { items: TurnItem[] }[]): Step[] {
  const last = turns.at(-1);
  return (last?.items ?? []).flatMap((i) => (i.type === "steps" ? i.steps : i.type === "card" ? [i.step] : []));
}

/** 滚到第一个 / 最后一个符合条件的元素（视野中间） */
function jump(root: HTMLElement | null, selector: string, last = false) {
  const all = root?.querySelectorAll<HTMLElement>(selector);
  const el = all?.length ? all[last ? all.length - 1 : 0] : null;
  el?.scrollIntoView({ behavior: scrollMotion(), block: "center" });
}

/**
 * 输入框底栏的运行状态（取代原来输入框上方的状态条，也取代「Enter 发送」提示）：
 * 「运行中 · 1 分 03 秒 · 1 个已自行处理 · 1 项等你处理」。静态，不转圈；等你处理点了滚到对应位置。
 * - 计时不算等你的时间（第四轮走查后裁定）：等你确认 / 回答时停住，处理完接着走；悬停提示里写「另等你 N」。
 * - 窄处（输入框容器 < 520px，例如编辑页的试用栏、手机）用短写法：「1 分 03 秒 · 1 项待处理」，数字一直看得见；
 *   各段不截断（shrink-0），让底栏里的 Agent 名先缩；完整的一句在悬停提示里。
 * 没有运行、也没有等你处理的时候不显示（返回 null，底栏照常显示发送键提示）。
 * 不是 live region：计时每秒在变，读屏的播报由 RunAnnouncer 负责。
 */
export function RunStatusBar({
  running,
  counts,
  startedAt,
  waitedMs = 0,
  waitingSince = null,
  scrollRoot,
  task = null,
  queued = false,
}: {
  running: boolean;
  /** 排队中：写「排队中 · 时长」而不是「运行中」 */
  queued?: boolean;
  counts: RunCounts;
  startedAt: number | null;
  /** 已经结束的等你时间（毫秒，run_wait） */
  waitedMs?: number;
  /** 正在等你时从什么时候开始等；没在等是 null */
  waitingSince?: number | null;
  scrollRoot: HTMLElement | null;
  /** 正在做的事（工作卡片的标题与第几步，WorkCard.liveWorkStatus）：「正在修「图谱浏览器」 · 第 4 步 · 1 分 12 秒」 */
  task?: { title: string; step: number } | null;
}) {
  const waiting = waitingSince !== null;
  // 等你时照样每秒刷新：显示的用时停住（按开始等的时刻算），悬停提示里的「另等你 N」在走
  const now = useNow(running, startedAt ?? 0);
  if (!running && !counts.awaiting) return null;
  const elapsed = running && startedAt ? formatElapsed(workingMs({ startedAt, now: waiting ? waitingSince! : now, waitedMs, waitingSince })) : null;
  const waited = waitedText(waitedMs + (waiting ? Math.max(0, now - waitingSince!) : 0));
  const parts = [
    // 等你确认 / 回答时：不显示停住的计时，只写「等你确认」（UX 审查 #23，见下面的 awaiting 段；用时与「另等你 N」在悬停提示里）
    !(waiting || (!running && counts.awaiting > 0)) && {
      key: "running",
      // 有任务标题时写在做什么、第几步（工作卡片）；窄处只写第几步与用时，标题在悬停提示里
      text: queued
        ? elapsed ? t("排队中 · {time}", { time: elapsed }) : t("排队中")
        : task ? [task.title, t("第 {n} 步", { n: task.step }), elapsed].filter(Boolean).join(" · ") : elapsed ? t("运行中 · {time}", { time: elapsed }) : t("运行中"),
      short: queued ? t("排队中") : task ? [t("第 {n} 步", { n: task.step }), elapsed].filter(Boolean).join(" · ") : (elapsed ?? t("运行中")),
      cls: "text-ink-3",
      go: task ? () => jump(scrollRoot, "[data-work-card]", true) : counts.running ? () => jump(scrollRoot, '[data-step-status="running"]', true) : undefined,
        },
    // 底栏只在运行没结束（在跑，或停在等你确认 / 回答）时出现，这时的失败都是中途的——Kumi 会重试、换做法，被系统按规则退回的
    // 提问、打开应用源码也一样（workLayout.failureOutcomes）：不写红字「N 个失败」。运行结束时仍没做成的写在工作卡片（「N 个失败」）
    // 与正文末尾的说明里
    // 失败后又用同一个工具成功了：不算失败，只如实说一句（灰色、不可点；步骤列表里那一步仍标失败）
    (counts.recovered ?? 0) > 0 && { key: "recovered", text: t("{n} 个已自行处理", { n: counts.recovered! }), short: t("{n} 个已自行处理", { n: counts.recovered! }), cls: "text-ink-3", go: undefined },
    // 待处理的确认与提问一起算（交互卡片 §15：文案统一为「N 项等你处理」），点了滚到最早的一项
    counts.awaiting > 0 &&
      (waiting || !running
        ? { key: "awaiting", text: awaitingText(counts), short: awaitingText(counts), cls: "text-warn-fg", go: () => jump(scrollRoot, "[data-approval],[data-question]") }
        : { key: "awaiting", text: t("{n} 项等你处理", { n: counts.awaiting }), short: t("{n} 项待处理", { n: counts.awaiting }), cls: "text-warn-fg", go: () => jump(scrollRoot, "[data-approval],[data-question]") }),
  ].filter((x): x is Exclude<typeof x, false> => !!x);
  const full = [...(waiting && elapsed ? [t("运行中 · {time}", { time: elapsed })] : []), ...parts.map((p) => p.text), ...(waited ? [waited] : [])].join(" · ");
  return (
    // 窄的时候可以收缩、超出的藏起来（全文在悬停里），不把右边的停止键挤出去（走查 9：420 宽右下的停止键被裁掉）；
    // 放不下时先截「运行中 · 用时」，失败、待处理照常显示
    <span data-run-status data-waiting={waiting || undefined} title={full} className="flex min-w-0 shrink items-center gap-1 overflow-hidden text-caption whitespace-nowrap">
      {parts.map((p, i) => {
        const label = (
          <>
            <span className="hidden @min-[520px]:inline">{p.text}</span>
            <span className="@min-[520px]:hidden" data-run-status-short>
              {p.short}
            </span>
          </>
        );
        return (
          <span key={p.key} data-run-status-part={p.key} className={cn("inline-flex items-center gap-1", p.key === "running" ? "min-w-0 shrink overflow-hidden" : "shrink-0")}>
            {i > 0 && <span aria-hidden className="text-ink-4">·</span>}
            {p.go ? (
              <button type="button" onClick={p.go} title={[full, t("跳到对应位置")].join("\n")} aria-label={p.text} className={cn("relative hit-area rounded-xs px-0.5 tabular-nums outline-none hover:bg-hover focus-visible:shadow-focus", p.cls)}>
                {label}
              </button>
            ) : (
              <span className={cn("tabular-nums", p.cls)}>{label}</span>
            )}
          </span>
        );
      })}
    </span>
  );
}

type Clock = { now: () => number; setTimeout: (fn: () => void, ms: number) => unknown; clearTimeout: (h: unknown) => void };
const realClock: Clock = { now: () => Date.now(), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };

/** 两条播报之间至少隔多久；工具类阶段要持续多久才播 */
export const ANNOUNCE_GAP_MS = 2000;
export const ANNOUNCE_MIN_TOOL_MS = 1000;

/**
 * 读屏播报的限流（纯逻辑，可测）：say(msg) 距上一条不到 2 秒时排队，排队只留最新一条；
 * delayMs > 0（工具阶段）时先等这么久、still() 仍为真才进队——短于 1 秒的工具不播。
 */
export function createAnnouncer(out: (msg: string) => void, clock: Clock = realClock) {
  let last = -Infinity;
  let pending: unknown = null;
  let waiting: unknown = null;
  const enqueue = (msg: string) => {
    const gap = clock.now() - last;
    if (pending !== null) clock.clearTimeout(pending);
    pending = null;
    const fire = () => {
      pending = null;
      last = clock.now();
      out(msg);
    };
    if (gap >= ANNOUNCE_GAP_MS) fire();
    else pending = clock.setTimeout(fire, ANNOUNCE_GAP_MS - gap);
  };
  return {
    say(msg: string, opts: { delayMs?: number; still?: () => boolean } = {}) {
      if (waiting !== null) clock.clearTimeout(waiting);
      waiting = null;
      if (!opts.delayMs) return enqueue(msg);
      waiting = clock.setTimeout(() => {
        waiting = null;
        if (!opts.still || opts.still()) enqueue(msg);
      }, opts.delayMs);
    },
    dispose() {
      if (pending !== null) clock.clearTimeout(pending);
      if (waiting !== null) clock.clearTimeout(waiting);
    },
  };
}

/**
 * 读屏区（role=status、aria-live=polite，视觉上隐藏）：阶段换了播一句，15 秒播一次「这一步比较慢」，结束时播结果。
 * finished：这次运行刚结束时的一句（回答完成 / 没能完成 / 已停止），由调用方给。
 */
export function RunAnnouncer({ activity, agentName, finished }: { activity: RunActivity | null; agentName: string; finished: string | null }) {
  const [text, setText] = useState("");
  const announcer = useRef<ReturnType<typeof createAnnouncer> | null>(null);
  const current = useRef<string | null>(null);
  if (!announcer.current) announcer.current = createAnnouncer(setText);
  useEffect(() => () => announcer.current?.dispose(), []);
  const key = activity?.key ?? null;
  current.current = key;
  useEffect(() => {
    if (!activity || !key) return;
    const msg = announcementOf(activity, agentName);
    if (!msg) return;
    const delayed = activity.kind === "tool" || activity.kind === "sub";
    announcer.current!.say(msg, delayed ? { delayMs: ANNOUNCE_MIN_TOOL_MS, still: () => current.current === key } : {});
    if (activity.waiting) return;
    // 15 秒还在这一步：播一次「这一步比较慢」
    const slow = setTimeout(() => current.current === key && announcer.current!.say(t("这一步比较慢，可以先去做别的")), 15_000);
    return () => clearTimeout(slow);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在阶段换了时播
  }, [key]);
  useEffect(() => {
    if (finished) announcer.current!.say(finished);
  }, [finished]);
  return (
    <div role="status" aria-live="polite" data-run-announcer className="sr-only">
      {text}
    </div>
  );
}
