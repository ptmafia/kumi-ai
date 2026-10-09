/**
 * 运行中与等待（docs/ui-patterns.md「运行中与等待」）：
 * - LiveStatus：署名后面的一行「正在思考… · 17 秒」（光扫，全屏唯一在动的位置）与 15 / 60 秒的说明；
 * - EndedStatus：没能完成 / 已停止 · 用时 N 秒（静止）；
 * - ReasoningLine：「思考了 N 秒」；
 * - RunStatusBar：输入框底栏里的「运行中 · 总时长 · N 个失败 · N 项等你处理」（静态，点了跳过去）；
 * - RunAnnouncer：读屏只播阶段变化（≥2 秒一条，排队只留最新；短于 1 秒的工具不播）。
 */
import { useEffect, useRef, useState } from "react";
import { Sparkle } from "lucide-react";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import { announcementOf, formatElapsed, reasonedText, TIMER_AFTER_MS, waitHint, type RunActivity } from "./runActivity";
import type { Step, TurnItem } from "./types";

/** 每 intervalMs 毫秒更新一次的当前时间；active 为 false 时不走 */
export function useNow(active: boolean, intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [active, intervalMs]);
  return now;
}

/** 阶段开始的时刻：阶段（key）换了就重新计时；事件带了服务端时间就用它，否则用看到它的那一刻 */
export function usePhaseStart(a: RunActivity | null): number {
  const ref = useRef<{ key: string; at: number } | null>(null);
  if (a && (!ref.current || ref.current.key !== a.key)) ref.current = { key: a.key, at: a.since ?? Date.now() };
  return ref.current?.at ?? Date.now();
}

/** 署名后面的状态行与它下面的说明。answer（正在输出文字）时什么都不显示：文字本身就是进展 */
export function LiveStatus({ activity }: { activity: RunActivity }) {
  const start = usePhaseStart(activity);
  const ticking = !activity.waiting && activity.kind !== "answer";
  const now = useNow(ticking);
  const ms = Math.max(0, now - start);
  if (activity.kind === "answer") return null;
  return (
    <span data-run-activity={activity.kind} className={cn("flex min-w-0 items-center gap-1", activity.waiting ? "text-warn-fg" : "text-ink-3")}>
      <span aria-hidden>·</span>
      <span className={cn("min-w-0 truncate", !activity.waiting && "run-shimmer")} title={activity.text}>
        {activity.text}
      </span>
      {ticking && ms >= TIMER_AFTER_MS && <span className="shrink-0 tabular-nums">· {formatElapsed(ms)}</span>}
    </span>
  );
}

/** 当前这一步等了 15 / 60 秒以上时，署名下面的一行说明 */
export function LiveHint({ activity }: { activity: RunActivity }) {
  const start = usePhaseStart(activity);
  const ticking = !activity.waiting && activity.kind !== "answer";
  const now = useNow(ticking);
  const hint = ticking ? waitHint(now - start) : null;
  if (!hint) return null;
  return (
    <p data-run-hint className="m-0 pl-7 text-caption text-ink-3 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-base motion-safe:ease-standard">
      {hint}
    </p>
  );
}

/**
 * 运行结束但没有正常完成：没能完成（红）/ 已停止（灰）/ 已达到上限 · 已给出总结（灰：达到最大轮数或运行时间上限后，
 * 平台给了一轮不带工具的收尾、模型写出了总结，server/engine/loop-guard.ts）· 用时 N 秒
 */
export function EndedStatus({ kind, ms }: { kind: "failed" | "stopped" | "limited"; ms: number | null }) {
  const text = kind === "failed" ? t("没能完成") : kind === "limited" ? t("已达到上限 · 已给出总结") : t("已停止");
  return (
    <span data-run-ended={kind} className={cn("flex min-w-0 items-center gap-1", kind === "failed" ? "text-err-fg" : "text-ink-3")}>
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

export type RunCounts = { running: number; failed: number; awaiting: number };

/** 这次运行的步骤里有几个在跑、几个失败（含子 Agent 的步骤）；awaiting 是等你处理的确认与提问数 */
export function runStatusCounts(steps: Pick<Step, "status" | "children">[], awaiting: number): RunCounts {
  let running = 0;
  let failed = 0;
  const walk = (list: Pick<Step, "status" | "children">[]) => {
    for (const s of list) {
      if (s.status === "running") running++;
      else if (s.status === "error") failed++;
      walk(s.children ?? []);
    }
  };
  walk(steps);
  return { running, failed, awaiting };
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
  el?.scrollIntoView({ behavior: "smooth", block: "center" });
}

/**
 * 输入框底栏的运行状态（取代原来输入框上方的状态条，也取代「Enter 发送」提示）：
 * 「运行中 · 1 分 03 秒 · 1 个失败 · 1 项等你处理」。静态，不转圈；失败与等你处理点了滚到对应位置。
 * 没有运行、也没有等你处理的时候不显示（返回 null，底栏照常显示发送键提示）。
 * 不是 live region：计时每秒在变，读屏的播报由 RunAnnouncer 负责。
 */
export function RunStatusBar({ running, counts, startedAt, scrollRoot }: { running: boolean; counts: RunCounts; startedAt: number | null; scrollRoot: HTMLElement | null }) {
  const now = useNow(running);
  if (!running && !counts.awaiting) return null;
  const elapsed = running && startedAt ? formatElapsed(now - startedAt) : null;
  const parts = [
    {
      key: "running",
      text: elapsed ? t("运行中 · {time}", { time: elapsed }) : t("运行中"),
      cls: "text-ink-3",
      go: counts.running ? () => jump(scrollRoot, '[data-step-status="running"]', true) : undefined,
    },
    counts.failed > 0 && { key: "failed", text: t("{n} 个失败", { n: counts.failed }), cls: "text-err-fg", go: () => jump(scrollRoot, '[data-step-status="error"]') },
    // 待处理的确认与提问一起算（交互卡片 §15：文案统一为「N 项等你处理」），点了滚到最早的一项
    counts.awaiting > 0 && { key: "awaiting", text: t("{n} 项等你处理", { n: counts.awaiting }), cls: "text-warn-fg", go: () => jump(scrollRoot, "[data-approval],[data-question]") },
  ].filter((x): x is Exclude<typeof x, false> => !!x);
  const full = parts.map((p) => p.text).join(" · ");
  return (
    <span data-run-status title={full} className="flex min-w-0 shrink items-center gap-1 overflow-hidden text-caption whitespace-nowrap">
      {parts.map((p, i) => (
        <span key={p.key} className={cn("inline-flex min-w-0 items-center gap-1", i === 0 && "shrink")}>
          {i > 0 && <span aria-hidden className="text-ink-4">·</span>}
          {p.go ? (
            <button type="button" onClick={p.go} title={t("跳到对应位置")} className={cn("min-w-0 truncate rounded-xs px-0.5 tabular-nums outline-none hover:bg-hover focus-visible:shadow-focus", p.cls)}>
              {p.text}
            </button>
          ) : (
            <span className={cn("min-w-0 truncate tabular-nums", p.cls)}>{p.text}</span>
          )}
        </span>
      ))}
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
