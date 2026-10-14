/**
 * 工作卡片（docs/ui-patterns.md「工作卡片」，效果图 worklog.html）：一次运行里最终回答之前的过程——Kumi 的过程话与工具步骤——
 * 合成一张卡片。分组规则见 workLayout.ts（纯函数）。
 * - 进行中：标题是这次在做的事（set_task_title 的 doing；没有时「正在处理」），右侧「第 N 步 · 用时」；每一步一行人话，当前一步加深；
 *   两步之间在想下一步时，列表末尾一行「正在思考…」（取代署名后面的状态行：有卡片时活动只写在卡片里）。
 * - 等你确认 / 回答：卡片保持展开，右侧写「等你确认」，确认卡 / 提问卡在卡片下面的正文里。
 * - 完成后：收成一行「✓ <完成标题> · N 步 · 用时 ›」，点开每步一行；有步骤的那一行再点开是原来的步骤详情（命令、参数、原始输出）。
 * - 没做完（失败 / 停止 / 中断）：「没做完：<原因>」，已完成的步骤保留。
 * 不加新的动效：高度直接切换、内容淡入（Collapse，减少动态效果时直接切换）；运行中唯一在动的仍是署名头像的呼吸。
 */
import { memo, useId, useState } from "react";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatDuration } from "@/lib/format";
import { t } from "@/lib/i18n";
import type { TaskTitle } from "../../../shared/final-answer";
import { Collapse, DOT, StatusDot, StepRow } from "./Steps";
import { firstSentence } from "./stepSummary";
import { serverText } from "./serverText";
import { formatElapsed, workingMs, type RunActivity } from "./runActivity";
import { useNow } from "./RunStatus";
import { workLayout, workStepNumber, type WorkCardModel, type WorkRow } from "./workLayout";

/** 卡片标题（进行中 / 完成 / 没做完），输入框下的状态行也用它 */
export function workTitle(card: Pick<WorkCardModel, "state" | "reason">, task: TaskTitle | undefined, who?: string): string {
  switch (card.state) {
    case "running":
    case "waiting":
      return task?.doing || t("正在处理");
    case "done":
      return task?.done || t("已完成");
    case "limited":
      return t("已达到上限，先给出了总结");
    case "failed":
    case "stopped": {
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

function HeadIcon({ state }: { state: WorkCardModel["state"] }) {
  // 进行中是静态小点（与步骤行同一个）：运行中在动的只有署名头像的呼吸（docs/ui-patterns.md「运行中与等待」）
  return <StatusDot status={state === "running" ? "running" : state === "waiting" ? "awaiting" : state === "done" ? "done" : state === "failed" ? "error" : "stopped"} />;
}

/** 一句过程话那一行：点开是它下面的工具步骤（原来的步骤详情） */
function SentenceRow({ row, current, showModel }: { row: WorkRow; current: boolean; showModel: boolean }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const can = row.steps.length > 0;
  const body = (
    <>
      <StatusDot status={row.status} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={cn("min-w-0 break-words", current ? "font-medium text-ink" : "text-ink-2")}>{row.text}</span>
        {row.notes.map((n) => (
          <span key={n} data-work-note className="text-caption text-ink-3">
            {serverText(n)}
          </span>
        ))}
      </span>
      <span className="ml-auto shrink-0 self-start pt-px font-sans text-micro tabular-nums text-ink-3">
        {current ? t("进行中") : row.durationMs !== undefined ? formatDuration(row.durationMs) : ""}
      </span>
      {can ? <ChevronRight aria-hidden className={cn("mt-0.5 size-3.5 shrink-0 self-start text-ink-4 transition-transform duration-fast", open && "rotate-90")} /> : <span className="size-3.5 shrink-0" aria-hidden />}
    </>
  );
  const cls = "-ml-2 flex w-full min-w-0 items-start gap-2 rounded-md px-2 py-1 text-left text-ui";
  return (
    <li className="flex flex-col" data-work-row={row.id} data-step-status={row.status} {...(current ? { "data-work-current": "" } : {})} data-step-group-ids={row.steps.map((s) => s.id).join(" ") || undefined}>
      {can ? (
        <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)} className={cn(cls, "outline-none transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus")}>
          {body}
        </button>
      ) : (
        <div className={cls}>{body}</div>
      )}
      {can && open && row.raw && (
        <p data-work-raw className="m-0 ml-6 break-words text-caption text-ink-3">
          {t("原话：{text}", { text: row.raw })}
        </p>
      )}
      {can && open && (
        <ul id={id} className="my-0.5 ml-2 flex list-none flex-col border-l border-dashed border-border-strong p-0 pl-3">
          {row.steps.map((s) => (
            <StepRow key={s.id} step={s} showModel={showModel} />
          ))}
        </ul>
      )}
    </li>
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
}: {
  card: WorkCardModel;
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
  const title = workTitle(card, task, who);
  const n = workStepNumber(card);
  const failed = card.rows.reduce((k, r) => k + r.steps.filter((x) => x.status === "error" && !x.retried).length, 0);
  const waitText = activity?.kind === "question" ? activity.text : card.state === "waiting" ? (activity?.text ?? t("等待你确认")) : null;
  const meta = live ? (
    <>
      {t("第 {n} 步", { n })}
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
    // 收起时也看得出有没做成的步骤（中性色，与原来步骤组的摘要同一规则：Kumi 自己改好重试过的不算）
    [stepsText(card.rows.length), failed ? t("{n} 个失败", { n: failed }) : "", durationMs != null ? formatElapsed(durationMs) : ""].filter(Boolean).join(" · ")
  );
  // 两步之间（没有进行中的一步）在想下一步：末尾一行写当前阶段（思考 / 深入思考 / 准备运行环境）
  const thinking = card.state === "running" && card.current < 0 && activity && (activity.kind === "think" || activity.kind === "reason" || activity.kind === "prepare") ? activity : null;
  return (
    <div data-work-card data-work-state={card.state} className={cn("flex min-w-0 flex-col rounded-lg border bg-surface", card.state === "failed" ? "border-err-border" : "border-border-soft")}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setExpanded(!open)}
        data-work-toggle
        className="flex w-full min-w-0 items-center gap-2.5 rounded-lg px-3.5 py-2.5 text-left outline-none transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus"
      >
        <HeadIcon state={card.state} />
        <span data-work-title className={cn("min-w-0 flex-1 truncate text-ui font-medium", card.state === "failed" ? "text-err-fg" : "text-ink")} title={title}>
          {title}
        </span>
        <span data-work-meta className="shrink-0 text-caption tabular-nums text-ink-3">
          {meta}
        </span>
        <ChevronRight aria-hidden className={cn("size-3.5 shrink-0 text-ink-4 transition-transform duration-fast", open && "rotate-90")} />
      </button>
      <Collapse open={open}>
        <ul id={listId} aria-label={title} className="m-0 flex list-none flex-col border-t border-border-soft px-3.5 py-1.5 pl-5">
          {card.rows.map((r, k) =>
            r.text !== null ? (
              <SentenceRow key={r.id} row={r} current={k === card.current} showModel={details} />
            ) : (
              <WorkStepRow key={r.id} row={r} current={k === card.current} showModel={details} />
            ),
          )}
          {thinking && (
            <li data-work-thinking data-run-activity={thinking.kind} className="flex items-center gap-2 py-1 text-ui text-ink-3">
              <span className={DOT} aria-hidden>
                <span className="size-1.5 rounded-full bg-ink-3" />
              </span>
              <span className="min-w-0 truncate">{thinking.text}</span>
            </li>
          )}
          {details &&
            notes?.map((note) => (
              <li key={note} data-step-note className="flex items-center gap-2 py-1 text-caption text-ink-3">
                <span className={DOT} aria-hidden>
                  <span className="size-1.5 rounded-full bg-border-strong" />
                </span>
                <span className="min-w-0 break-words">{note}</span>
              </li>
            ))}
        </ul>
      </Collapse>
    </div>
  );
});

/** 没有过程话的工具步骤：就是原来的步骤行（人话标签、耗时、点开看详情），当前一步加深；运行提示附在下面 */
function WorkStepRow({ row, current, showModel }: { row: WorkRow; current: boolean; showModel: boolean }) {
  return (
    <>
      <StepRow step={row.steps[0]} showModel={showModel} current={current} />
      {row.notes.map((n) => (
        <li key={n} data-work-note className="ml-6 text-caption text-ink-3">
          {serverText(n)}
        </li>
      ))}
    </>
  );
}

/** 输入框下的状态行（RunStatusBar）用的当前任务：最后一轮正在运行、有工作卡片时的标题与第几步；否则 null */
export function liveWorkStatus(turns: readonly import("./types").Turn[]): { title: string; step: number } | null {
  const last = turns.at(-1);
  if (!last?.running) return null;
  const card = workLayout(last).card;
  return card ? { title: workTitle(card, last.task), step: workStepNumber(card) } : null;
}
