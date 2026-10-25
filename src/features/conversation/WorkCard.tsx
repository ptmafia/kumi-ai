/**
 * 工作卡片（docs/ui-patterns.md「工作卡片」，轻量版效果图 worklight.html）：一次运行里最终回答之前的过程——Kumi 的过程话与工具步骤——
 * 收成一块。分组规则见 workLayout.ts（纯函数）。外观不是卡片：没有外框、白底、圆角、分隔线，是一行浅色小字加一列细线串起的步骤。
 * - 标题行：「<标题> · 第 N 步 · 用时 ›」，浅色常规字重（ink-3，悬停 ink-2）；进行中前面一个静态小点，完成一个低饱和的 ✓，
 *   失败 / 没做完用语义色的小图标。标题是任务标题（set_task_title 的 doing / done；模型没给时服务端的兜底，autoTask.ts）。
 * - 步骤：左侧 1px 细线串起，每步一行人话（ink-3，当前一步 ink-2、不加粗），右侧用时；不给每步挂图标，失败 / 等你确认写成文字；
 *   系统小字（自动恢复这类）附在那一步下面。点一步才展开它的详情（原来的步骤详情：人话摘要、「查看原始数据」）。
 * - 进行中展开、完成后收成一行；等你确认 / 回答时右侧写「等待你确认」（警示色），确认卡 / 提问卡在下面的正文里。
 * - 失败分轻重（workLayout.failureOutcomes）：中途失败、Kumi 已经重试 / 换了做法 / 还在处理的，右侧写「没成功，已重试」这类中性小字，
 *   详情里的原因也不用错误色；只有运行结束时仍没做成的才用错误色、计入「N 个失败」。
 * - 相邻的同一种步骤合成一行「构建应用 ×3」，右侧「共 N 秒」，点开是每一次（workLayout.mergeRows / groupSteps）。
 * - 长时间取数（指标、明细）：进行中这一步下面一行小字实时写它在做什么（「正在从 Meta 取数 · 已取 3/8 段 · 12 秒」「Meta 限流，等 5 秒后继续」，
 *   toolProgress.ts）；读屏只在「在做什么」变了时播一句（aria-live polite）。这一步结束后这一行消失，照常显示结果。
 * - 按先后分段（workLayout「分段」）：卡片 / 确认卡 / 提问 / 应用界面之后的新过程另起一张，排在那个块下面；多段时做完的一段
 *   收成一行「✓ <这段做了什么> · N 步 · 这段的用时 ›」（summary），「第 N 步」「N 个失败」按段各自数；在做的那一段标题照旧是任务标题。
 * - 当前这一步滚出视野时，输入框上方的「正在做」细条（LiveStrip.tsx）接过取数进度的读屏播报（LiveAnnounceContext），这里不再重复播。
 * 不加新的动效：高度直接切换、内容淡入（Collapse，减少动态效果时直接切换）；运行中唯一在动的仍是署名头像的呼吸。
 */
import { toolFailure } from "../../../shared/tool-error";
import { createContext, memo, useContext, useId, useState, type ReactNode } from "react";
import { Check, ChevronRight, Minus, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { locale, t } from "@/lib/i18n";
import type { TaskTitle } from "../../../shared/final-answer";
import { Collapse, StepDetail, StepWaitingForContext, stepDurationLabel } from "./Steps";
import { firstSentence } from "./stepSummary";
import { serverText } from "./serverText";
import { formatElapsed, workingMs, type RunActivity } from "./runActivity";
import { useNow } from "./RunStatus";
import { groupSteps, isDeclinedStep, isExpiredStep, isRevisedStep, workLayout, workStepNumber, type FailureOutcome, type WorkCardModel, type WorkRow } from "./workLayout";
import { formatDuration, formatTokens } from "@/lib/format";
import type { Step, StepProgress, StepStatus } from "./types";
import { announceText, progressText } from "./toolProgress";
import { isSubtaskStep, subtaskDegradedText, type SubtaskStepDetails } from "./subtaskSteps";
import { isSubtaskDetails, SUBTASK_TOOL } from "../../../shared/subtasks";
import { totalTokens } from "../../../shared/billing/credits";
import { offLanguage, plainHumanText } from "../../../shared/human-text";
import { runCreditsText } from "./stats";

/**
 * 「完成」里其实没做成（乔布斯评审 P0-6）：标题照实写、标记换成中性（不打绿勾）。按先后看：
 *   - 有步骤被人在确认卡上拒绝（后来也没再做）：接入类兜底标题给「先不接「X」」，模型自己起的标题（set_task_title）也不当完成——
 *     写「没继续：你拒绝了「<那一步>」」；
 *   - 有最终没做成的步骤：「没接上「X」」/「没做完：<那一步>没做成」；
 *   - 都做成了、但最后看到的集成还没连上（等人填凭据）：「还差一步：连接「X」」（模型起的标题按集成名写）。
 * 拒绝的步骤不算失败（不进「N 个失败」），见 workLayout.isDeclinedStep。
 */
const CONNECT_TOOLS = new Set(["save_integration", "test_integration", "save_mcp", "test_mcp"]);

export function notDoneOf(card: Pick<WorkCardModel, "state" | "failed"> & { declined?: number; expired?: number; rows?: WorkCardModel["rows"] }, task: TaskTitle | undefined): string | null {
  if (card.state !== "done") return null;
  const steps = (card.rows ?? []).flatMap((r) => r.steps.flatMap((s) => [s, ...(s.children ?? [])]));
  const declined = card.declined ?? steps.filter(isDeclinedStep).length;
  if (declined > 0) {
    if (task?.declined) return task.declined;
    const step = steps.filter(isDeclinedStep).at(-1);
    return step ? t("没继续：你拒绝了「{step}」", { step: step.name }) : t("没继续：你拒绝了其中一步");
  }
  // 确认卡等到时限没人点：没有执行，不算失败（回答下面给「重新提交」，Transcript）
  if ((card.expired ?? steps.filter(isExpiredStep).length) > 0) return t("没继续：确认过期了");
  if (card.failed > 0) {
    if (task?.undone) return task.undone;
    if (task?.declined || task?.waiting) return null;
    // 模型起的标题：接入这件事（集成的保存 / 试调用 / 集成动作）最终没做成才改写；别的个别步骤最终失败照旧只计入「N 个失败」
    const step = steps.filter((s) => s.status === "error" && !isDeclinedStep(s) && !isExpiredStep(s) && (CONNECT_TOOLS.has(s.toolName) || !!s.integrationTool || !!s.needsConnection)).at(-1);
    if (step) return t("没做完：「{step}」没做成", { step: step.name });
  }
  // 建好了、但最后看到的集成还没连上（等人填凭据）：不写「接入了」
  if (card.failed > 0 && !task?.waiting) return null;
  const last = steps.filter((s) => s.integration).at(-1);
  if (last?.integration?.connected === false) return task?.waiting ?? t("还差一步：连接「{name}」", { name: last.integration.name });
  return null;
}

/** 卡片标题（进行中 / 完成 / 没做完），输入框下的状态行也用它 */
export function workTitle(card: Pick<WorkCardModel, "state" | "reason"> & { failed?: number; rows?: WorkCardModel["rows"] }, task: TaskTitle | undefined, who?: string): string {
  const notDone = notDoneOf({ state: card.state, failed: card.failed ?? 0, rows: card.rows }, task);
  if (notDone && !offLanguage(notDone, locale())) return notDone;
  switch (card.state) {
    case "running":
    case "waiting":
      // 任务标题的语言和界面语言不一致（中文界面里的英文标题，演示主线缺陷 7）：用通用的说法
      return (task?.doing && !offLanguage(task.doing, locale()) ? task.doing : "") || t("正在处理");
    case "done":
      return (task?.done && !offLanguage(task.done, locale()) ? task.done : "") || t("已完成");
    case "limited":
      return t("已达到上限，先给出了总结");
    case "failed":
    case "stopped":
    case "unmet": {
      const reason = card.reason ? firstSentence(serverText(card.reason, who)).replace(/[。.]$/, "") : "";
      return reason ? t("没做完：{reason}", { reason }) : t("没做完");
    }
  }
}

const stepsText = (n: number) => (n === 1 ? t("1 步") : t("{n} 步", { n }));

/** 运行中的用时（不算等你的时间），每秒走 */
function LiveElapsed({ startedAt, waitedMs, waitingSince }: { startedAt: number; waitedMs: number; waitingSince: number | null }) {
  const now = useNow(true, startedAt);
  return <>{formatElapsed(workingMs({ startedAt, now, waitedMs, waitingSince }))}</>;
}

/** 标题前小标记的读屏文字 */
const markText = (s: WorkCardModel["state"]): string =>
  s === "running" ? t("进行中") : s === "waiting" ? t("等待确认") : s === "failed" ? t("失败") : s === "stopped" || s === "unmet" ? t("未完成") : t("完成");

/** 标题前的小标记：进行中 / 等你确认是静态小点（运行中在动的只有署名头像的呼吸），完成低饱和 ✓，失败红 ×，没做完灰 − */
function HeadMark({ state }: { state: WorkCardModel["state"] }) {
  const box = "inline-flex size-3.5 shrink-0 items-center justify-center [&>svg]:size-3.5";
  if (state === "running" || state === "waiting")
    return (
      <span className={box} role="img" aria-label={markText(state)} data-work-mark={state}>
        <span className={cn("size-1.5 rounded-full", state === "waiting" ? "bg-warn-fg" : "bg-ink-4")} />
      </span>
    );
  return (
    <span className={cn(box, state === "failed" ? "text-err-fg" : state === "stopped" || state === "unmet" ? "text-ink-4" : "text-ok-mark")} role="img" aria-label={markText(state)} data-work-mark={state}>
      {state === "failed" ? <X strokeWidth={2.5} /> : state === "stopped" || state === "unmet" ? <Minus strokeWidth={2.5} /> : <Check strokeWidth={2.5} />}
    </span>
  );
}

/**
 * 取数进度的读屏播报由谁播：false（默认）在进行中这一步下面播；true 时当前这一步不在视野里、底部「正在做」细条在播（LiveStrip），
 * 这里不再重复（会话页按细条显不显示给出）
 */
export const LiveAnnounceContext = createContext(false);

/** 失败的步骤后来怎样了（按步骤 id，workLayout.failureOutcomes）：卡片里每一步、展开后的子步骤都从这里读 */
const OutcomeContext = createContext<ReadonlyMap<string, FailureOutcome>>(new Map());

/** 中途失败的那一步右侧写什么（中性小字）；最终没做成的写「没成功」（错误色） */
/** 一步右侧的结局：失败后来怎样了，加上「没有执行」的两种——人拒绝了、确认过期了（中性小字，不算失败） */
type ShownOutcome = FailureOutcome | "declined" | "expired" | "revised";
export const OUTCOME_LABEL: Record<ShownOutcome, () => string> = {
  declined: () => t("你拒绝了"),
  revised: () => t("你要求修改"),
  expired: () => t("确认过期，没有执行"),
  retried: () => t("没成功，已重试"),
  worked_around: () => t("没成功，换了做法"),
  pending: () => t("没成功，正在处理"),
  final: () => t("没成功"),
  needs_sync: () => t("要先同步数据"),
};

/** 一步右侧的那一格：等你确认（警示色）、最终没做成（错误色）、中途失败（中性小字）、进行中、没做完，其余是用时 */
function StatusText({ status, current, outcome, durationMs, total, queued }: { status: StepStatus; current: boolean; outcome?: ShownOutcome; durationMs?: number; /** 合并的一行：用时写「共 N」 */ total?: boolean; /** 临时子任务还在排队 */ queued?: boolean }) {
  const waitingFor = useContext(StepWaitingForContext);
  const base = "shrink-0 self-start whitespace-nowrap pt-px font-sans text-caption tabular-nums";
  if (queued && status === "running") return <span className={cn(base, "text-ink-4")} data-step-queued>{t("排队中")}</span>;
  if (status === "awaiting") return <span className={cn(base, "text-warn-fg")}>{waitingFor ? t("等待 {name} 确认", { name: waitingFor }) : t("等待你确认")}</span>;
  if (status === "error") return <span className={cn(base, "text-err-fg")} data-step-outcome="final">{OUTCOME_LABEL.final()}</span>;
  if (current || status === "running") return <span className={cn(base, "text-ink-4")}>{t("进行中")}</span>;
  if (outcome && outcome !== "final")
    return (
      <span className={cn(base, "text-ink-4")} data-step-outcome={outcome}>
        {OUTCOME_LABEL[outcome]()}
      </span>
    );
  if (status === "stopped") return <span className={cn(base, "text-ink-4")}>{t("未完成")}</span>;
  const d = total ? (durationMs !== undefined && durationMs >= 100 ? t("共 {time}", { time: formatDuration(durationMs) }) : "") : stepDurationLabel(durationMs);
  return d ? <span className={cn(base, "text-ink-4")}>{d}</span> : null;
}

/** 这一步的显示状态：中途失败（不是 final）的一步按完成显示，右侧写它后来怎样了 */
function shownStatus(step: Step, outcomes: ReadonlyMap<string, FailureOutcome>): { status: StepStatus; outcome?: ShownOutcome } {
  if (step.status !== "error") return { status: step.status };
  // 「不，改成…」：不管后面有没有重新准备，这一行都写「你要求修改」（不是「没成功，换了做法」）
  if (isRevisedStep(step)) return { status: "done", outcome: "revised" };
  const outcome = outcomes.get(step.id) ?? "final";
  // 没有执行（人拒绝 / 确认过期）：中性，不按失败画
  if (outcome === "final" && isDeclinedStep(step)) return { status: "done", outcome: "declined" };
  if (outcome === "final" && isExpiredStep(step)) return { status: "done", outcome: "expired" };
  return outcome === "final" ? { status: "error", outcome } : { status: "done", outcome };
}

/**
 * 一步：一行人话 + 右侧状态 / 用时，下面附系统小字；有详情时整行是按钮（aria-expanded + aria-controls），点开才出现详情。
 * 行尾的小箭头只在悬停 / 键盘焦点 / 展开时出现（平时不占视觉）。
 */
function Line({
  text,
  status,
  current,
  outcome,
  reused,
  durationMs,
  total,
  notes,
  detail,
  attrs,
  queued,
  progress,
  defaultOpen = false,
}: {
  text: ReactNode;
  status: StepStatus;
  current: boolean;
  outcome?: ShownOutcome;
  reused?: boolean;
  durationMs?: number;
  total?: boolean;
  notes?: readonly string[];
  detail: (() => ReactNode) | null;
  attrs: Record<string, string | undefined>;
  queued?: boolean;
  /** 进行中这一步的取数进度：文字下面一行小字，每秒走 */
  progress?: StepProgress;
  /** 一开始就展开（「同时做 N 件事」在做的时候直接看到每件的进度） */
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  const stripAnnounces = useContext(LiveAnnounceContext);
  const body = (
    <>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={cn("min-w-0 break-words transition-colors duration-fast", current || open ? "text-ink-2" : "text-ink-3", detail && "group-hover:text-ink-2")}>
          {text}
          {reused && (
            <span className="text-caption text-ink-4" data-step-reused>
              {" · "}
              {t("重复调用，已复用结果")}
            </span>
          )}
        </span>
        {progress && <ProgressText progress={progress} />}
        {notes?.map((n) => (
          <span key={n} data-work-note className="text-caption text-ink-4">
            {serverText(n)}
          </span>
        ))}
      </span>
      <StatusText status={status} current={current} outcome={outcome} durationMs={durationMs} total={total} queued={queued} />
      {detail ? (
        <ChevronRight
          aria-hidden
          className={cn(
            "mt-0.5 size-3.5 shrink-0 self-start text-ink-4 transition-[opacity,transform] duration-fast",
            open ? "rotate-90 opacity-100" : "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100",
          )}
        />
      ) : (
        <span className="size-3.5 shrink-0" aria-hidden />
      )}
    </>
  );
  const cls = "flex w-full min-w-0 items-start gap-2.5 rounded-md text-left text-ui";
  return (
    <li className="flex min-w-0 flex-col" data-step-status={status} {...(outcome && outcome !== "final" ? { "data-step-outcome": outcome } : {})} {...(current ? { "data-work-current": "" } : {})} {...attrs}>
      {detail ? (
        <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)} className={cn(cls, "relative hit-area group outline-none focus-visible:shadow-focus")}>
          {body}
        </button>
      ) : (
        <div className={cls}>{body}</div>
      )}
      {progress && !stripAnnounces && <ProgressAnnounce progress={progress} />}
      {detail && open && (
        <div id={id} data-work-detail className="mb-1 mt-1 flex min-w-0 flex-col gap-1.5 pl-3">
          {detail()}
        </div>
      )}
    </li>
  );
}

/** 进行中这一步的取数进度（看得见的一行，每秒走：等待是否已过、这一步已用的时间） */
function ProgressText({ progress }: { progress: StepProgress }) {
  const now = useNow(true, progress.since);
  return (
    <span data-work-progress className="min-w-0 break-words text-caption tabular-nums text-ink-4">
      {progressText(progress, now)}
    </span>
  );
}

/** 读屏：只在「在做什么」变了时播一句（段数、秒数变化不播），不打断正在读的内容 */
function ProgressAnnounce({ progress }: { progress: StepProgress }) {
  const now = useNow(true, progress.since);
  return (
    <span data-work-progress-live className="sr-only" aria-live="polite" aria-atomic="true">
      {announceText(progress, now)}
    </span>
  );
}

/** 一组步骤里还在跑、带取数进度的那一步的进度 */
const runningProgress = (steps: readonly Step[]): StepProgress | undefined => steps.find((s) => s.status === "running" && s.progress)?.progress;

/** 一个工具步骤（没有过程话的那一行，或过程话下面的某一步）：步骤的人话标签；点开是原来的步骤详情，子步骤（子 Agent）接着串在下面 */
function ToolLine({ step, current = false, notes, showModel }: { step: Step; current?: boolean; notes?: readonly string[]; showModel: boolean }) {
  const outcomes = useContext(OutcomeContext);
  const shown = shownStatus(step, outcomes);
  const model = showModel ? stepDurationLabel(step.modelMs) : "";
  return (
    <>
      {model && (
        <li data-step-model className="flex min-w-0 items-start gap-2.5 text-caption text-ink-4">
          <span className="min-w-0 flex-1">{t("step::思考")}</span>
          <span className="shrink-0 tabular-nums">{model}</span>
          <span className="size-3.5 shrink-0" aria-hidden />
        </li>
      )}
      <Line
        text={step.name}
        status={shown.status}
        outcome={shown.outcome}
        current={current}
        reused={step.reused !== undefined}
        durationMs={step.durationMs}
        notes={notes}
        queued={step.queued}
        progress={step.status === "running" ? step.progress : undefined}
        defaultOpen={step.toolName === SUBTASK_TOOL && (step.status === "running" || step.status === "awaiting")}
        attrs={{ "data-work-step": step.id, ...(step.toolName === SUBTASK_TOOL ? { "data-work-subtasks": String(step.children.length) } : isSubtaskStep(step) ? { "data-work-subtask": step.name } : {}) }}
        detail={() =>
          step.toolName === SUBTASK_TOOL ? (
            <SubtasksDetail step={step} showModel={showModel} />
          ) : isSubtaskStep(step) ? (
            <SubtaskDetail step={step} showModel={showModel} />
          ) : (
            <>
              <StepDetail step={step} className="" quiet calm={shown.outcome !== undefined && shown.outcome !== "final"} />
              {step.children.length > 0 && <StepList steps={step.children} showModel={showModel} />}
            </>
          )
        }
      />
    </>
  );
}

/** 「同时做 N 件事」展开后：降级说明（名额不够按顺序做、用量到了上限）+ 每件一行 */
function SubtasksDetail({ step, showModel }: { step: Step; showModel: boolean }) {
  const note = subtaskDegradedText(isSubtaskDetails(step.details) ? step.details : null);
  return (
    <>
      {note && (
        <p data-work-subtasks-note className="m-0 break-words text-caption text-ink-4">
          {note}
        </p>
      )}
      {step.children.length > 0 && <StepList steps={step.children} showModel={showModel} />}
    </>
  );
}

/** 一件子任务展开后：它要做什么、没做成的原因、用量，再下面是它自己的步骤 */
function SubtaskDetail({ step, showModel }: { step: Step; showModel: boolean }) {
  const d = (step.details as SubtaskStepDetails | undefined)?.subtask;
  const usage = d?.usage;
  const credits = usage ? runCreditsText(usage.credits) : null;
  const tokens = usage ? totalTokens(usage) : 0;
  return (
    <>
      {d?.goal && <p className="m-0 break-words text-caption text-ink-3" data-subtask-goal>{plainHumanText(d.goal)}</p>}
      {step.result && step.status !== "done" && <p className="m-0 break-words text-caption text-ink-3" data-subtask-reason>{step.result}</p>}
      {(credits || tokens > 0) && (
        <p className="m-0 text-caption tabular-nums text-ink-4" data-subtask-usage>
          {t("用量：{usage}", { usage: credits ?? `${formatTokens(tokens)} tokens` })}
        </p>
      )}
      {step.children.length > 0 ? <StepList steps={step.children} showModel={showModel} /> : step.queued ? <p className="m-0 text-caption text-ink-4">{t("轮到它时开始")}</p> : null}
    </>
  );
}

/** 细线串起的一列（卡片的步骤、展开后的子步骤共用） */
const THREAD = "m-0 ml-1.5 flex list-none flex-col border-l border-border-strong p-0 pl-4";

function StepList({ steps, showModel }: { steps: readonly Step[]; showModel: boolean }) {
  return (
    <ul className={cn(THREAD, "gap-1")}>
      {groupSteps(steps).map((g) => (g.length > 1 ? <MergedLine key={g[0].id} id={g[0].id} steps={g} showModel={showModel} /> : <ToolLine key={g[0].id} step={g[0]} showModel={showModel} />))}
    </ul>
  );
}

/** 一组步骤的显示状态：在跑 / 等你 / 最终没做成 / 没做完，其余完成 */
function groupStatus(steps: readonly Step[], outcomes: ReadonlyMap<string, FailureOutcome>): StepStatus {
  const all = steps.map((s) => shownStatus(s, outcomes).status);
  return all.includes("running") ? "running" : all.includes("awaiting") ? "awaiting" : all.includes("error") ? "error" : all.includes("stopped") ? "stopped" : "done";
}

/**
 * 相邻的同一种步骤合成的一行：「构建应用 ×3」，右侧「共 1 分 20 秒」（在跑时「进行中」、最终没做成时「没成功」）；
 * 点开是每一次（各自再点开看详情）。中途失败、Kumi 已经重试的那几次也算在次数里。
 */
function MergedLine({ id, steps, current = false, notes, raw, showModel, status }: { id: string; steps: readonly Step[]; current?: boolean; notes?: readonly string[]; raw?: string; showModel: boolean; status?: StepStatus }) {
  const outcomes = useContext(OutcomeContext);
  const d = steps.map((s) => s.durationMs).filter((x): x is number => typeof x === "number");
  return (
    <Line
      text={
        <>
          {steps[0].name}
          <span className="text-ink-4" data-work-repeat={steps.length}>
            {" "}
            {`×${steps.length}`}
          </span>
        </>
      }
      status={status ?? groupStatus(steps, outcomes)}
      current={current}
      durationMs={d.length ? d.reduce((a, b) => a + b, 0) : undefined}
      total
      notes={notes}
      progress={runningProgress(steps)}
      attrs={{ "data-work-row": id, "data-work-merged": String(steps.length), "data-step-group-ids": steps.map((s) => s.id).join(" ") }}
      detail={() => (
        <>
          {raw && (
            <p data-work-raw className="m-0 break-words whitespace-pre-line text-caption text-ink-4">
              {t("原话：{text}", { text: raw })}
            </p>
          )}
          <ul className={cn(THREAD, "gap-1")}>
            {steps.map((s) => (
              <ToolLine key={s.id} step={s} showModel={showModel} />
            ))}
          </ul>
        </>
      )}
    />
  );
}

/** 一句过程话那一行：点开是它下面的工具步骤（一步时直接是那一步的详情）；露了实现细节被改写过的，原话也在这里 */
function SentenceLine({ row, current, showModel }: { row: WorkRow; current: boolean; showModel: boolean }) {
  const outcomes = useContext(OutcomeContext);
  const only = row.steps.length === 1 && !row.steps[0].children.length ? row.steps[0] : null;
  // 只有一步的那一行：右侧照那一步写（中途失败写它后来怎样了）
  const outcome = row.steps.length === 1 ? shownStatus(row.steps[0], outcomes).outcome : undefined;
  return (
    <Line
      text={row.text!}
      status={row.status}
      outcome={outcome}
      current={current}
      durationMs={row.durationMs}
      notes={row.notes}
      progress={runningProgress(row.steps)}
      attrs={{ "data-work-row": row.id, "data-step-group-ids": row.steps.map((s) => s.id).join(" ") || undefined }}
      detail={
        row.steps.length
          ? () => (
              <>
                {row.raw && (
                  <p data-work-raw className="m-0 break-words text-caption text-ink-4">
                    {t("原话：{text}", { text: row.raw })}
                  </p>
                )}
                {only ? (
                  <>
                    {showModel && stepDurationLabel(only.modelMs) && (
                      <p data-step-model className="m-0 text-caption text-ink-4">
                        {t("step::思考")} · {stepDurationLabel(only.modelMs)}
                      </p>
                    )}
                    <StepDetail step={only} className="" quiet calm={outcome !== undefined && outcome !== "final"} />
                  </>
                ) : (
                  <StepList steps={row.steps} showModel={showModel} />
                )}
              </>
            )
          : null
      }
    />
  );
}

export const WorkCard = memo(function WorkCard({
  card,
  task,
  who,
  durationMs,
  activity,
  liveStartedAt,
  liveWaitedMs = 0,
  liveWaitingSince = null,
  notes,
  defaultExpanded,
  summary,
  compact = false,
}: {
  card: WorkCardModel;
  /**
   * 单指标问数的快速通道（乔布斯评审 P2-5）：做完后标题行只留一个小勾和「1 步 · 3 秒」，不把用户的问题再念一遍（标题给读屏与悬停）
   */
  compact?: boolean;
  /** 多段时这一段做了什么：做完了（done）时用它当标题；在做、没做完时照旧按状态写 */
  summary?: string;
  task?: TaskTitle;
  who?: string;
  /** 运行结束后的总用时（不算等你的时间） */
  durationMs?: number | null;
  /** 运行中的当前阶段（只给最后一轮）：两步之间「正在思考…」、等你确认还是回答 */
  activity?: RunActivity | null;
  liveStartedAt?: number | null;
  liveWaitedMs?: number;
  liveWaitingSince?: number | null;
  /** 运行详情里的平台记录（提醒 Kumi 提问 / 收尾这类内部机制）：只在用户自己展开后出现 */
  notes?: readonly string[];
  /** 初始就当作用户展开过（测试、截图用） */
  defaultExpanded?: boolean;
}) {
  const live = card.state === "running" || card.state === "waiting";
  const [expanded, setExpanded] = useState<boolean | null>(defaultExpanded ?? null);
  const open = expanded ?? live;
  // 用户自己点开的才是「运行详情」：模型思考的耗时、平台记录只在这里出现（与原来的步骤组一致）
  const details = expanded === true;
  const listId = useId();
  const notDone = notDoneOf(card, task);
  const title = summary && card.state === "done" && !notDone ? summary : workTitle(card, task, who);
  const quiet = compact && card.state === "done" && !card.failed && !notDone;
  const n = workStepNumber(card);
  // 只数最终没做成的（中途失败、Kumi 已经重试 / 换了做法的不算，workLayout.failureOutcomes）
  const failed = card.failed;
  const waitText = activity?.kind === "question" ? activity.text : card.state === "waiting" ? (activity?.text ?? t("等待你确认")) : null;
  const meta = live ? (
    <>
      {card.rows.length ? t("第 {n} 步", { n }) : t("正在处理")}
      {waitText ? (
        <span className="text-warn-fg"> · {waitText}</span>
      ) : liveStartedAt ? (
        <>
          {" · "}
          <LiveElapsed startedAt={liveStartedAt} waitedMs={liveWaitedMs} waitingSince={liveWaitingSince} />
        </>
      ) : null}
    </>
  ) : (
    // 收起时也看得出有没做成的步骤（只数运行结束时仍没做成的）
    [stepsText(card.rows.length), failed ? t("{n} 个失败", { n: failed }) : "", card.declined ? t("你拒绝了 {n} 步", { n: card.declined }) : "", card.expired ? t("{n} 步确认过期", { n: card.expired }) : "", durationMs != null ? formatElapsed(durationMs) : ""].filter(Boolean).join(" · ")
  );
  // 两步之间（没有进行中的一步）在想下一步：末尾一行写当前阶段（思考 / 深入思考 / 准备运行环境）
  const thinking = card.state === "running" && card.current < 0 && activity && (activity.kind === "think" || activity.kind === "reason" || activity.kind === "prepare") ? activity : null;
  // 步骤都是不列出的准备（读技能说明，workLayout.quietStep）、已经做完：不出这一块
  if (!card.rows.length && !live) return null;
  return (
    <OutcomeContext.Provider value={card.outcomes}>
    <div data-work-card data-work-state={card.state} className="flex min-w-0 flex-col">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setExpanded(!open)}
        data-work-toggle
        className="relative hit-area group flex max-w-full min-w-0 items-center gap-2 self-start rounded-md text-left text-body outline-none focus-visible:shadow-focus"
      >
        <HeadMark state={notDone ? "unmet" : card.state} />
        <span data-work-title data-work-quiet={quiet || undefined} className={cn("min-w-0 truncate transition-colors duration-fast", quiet && !open ? "sr-only" : card.state === "failed" ? "text-err-fg" : "text-ink-3 group-hover:text-ink-2")} title={title}>
          {title}
        </span>
        <span data-work-meta className="shrink-0 whitespace-nowrap text-ui tabular-nums text-ink-4" title={quiet ? title : undefined}>
          {quiet && !open ? "" : "· "}
          {meta}
        </span>
        <ChevronRight aria-hidden className={cn("size-3.5 shrink-0 text-ink-4 transition-transform duration-fast", open && "rotate-90")} />
      </button>
      <Collapse open={open}>
        <ul id={listId} aria-label={title} className={cn(THREAD, "mt-1.5 gap-1.5 pb-1 pr-1")}>
          {card.rows.map((r, k) =>
            r.merged ? (
              <MergedLine key={r.id} id={r.id} steps={r.steps} current={k === card.current} notes={r.notes} raw={r.raw} showModel={details} status={r.status} />
            ) : r.text !== null ? (
              <SentenceLine key={r.id} row={r} current={k === card.current} showModel={details} />
            ) : (
              <ToolLine key={r.id} step={r.steps[0]} current={k === card.current} notes={r.notes} showModel={details} />
            ),
          )}
          {thinking && (
            <li data-work-thinking data-run-activity={thinking.kind} className="min-w-0 truncate text-ui text-ink-3">
              {thinking.text}
            </li>
          )}
          {details &&
            notes?.map((note) => (
              <li key={note} data-step-note className="min-w-0 break-words text-caption text-ink-4">
                {note}
              </li>
            ))}
        </ul>
      </Collapse>
    </div>
    </OutcomeContext.Provider>
  );
});

/**
 * 卡片刚出来、下一段工作卡片还没开始时的「正在思考…」（workLayout 的 pending）：写在卡片下面，样子同工作卡片的标题行（静态小点 + 浅色小字）
 */
export function WorkThinking({ activity }: { activity: RunActivity }) {
  return (
    <p data-work-thinking data-run-activity={activity.kind} className="m-0 flex min-w-0 items-center gap-2 text-body text-ink-3">
      <HeadMark state="running" />
      <span className="min-w-0 truncate">{activity.text}</span>
    </p>
  );
}

/** 输入框下的状态行（RunStatusBar）用的当前任务：最后一轮正在运行、有工作卡片时的标题与第几步（最后一段的，与它的标题行一致）；否则 null */
export function liveWorkStatus(turns: readonly import("./types").Turn[]): { title: string; step: number } | null {
  const last = turns.at(-1);
  if (!last?.running) return null;
  const card = workLayout(last).segments.at(-1);
  return card ? { title: workTitle(card, last.task), step: workStepNumber(card) } : null;
}
