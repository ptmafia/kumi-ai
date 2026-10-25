/**
 * 变更前后（P1 E2，设计 §12.2）：评审卡（本体变更清单的口径 / 动作分组）、发布对话框里的一行
 * 「前后对比：3 道变好 · 0 道退步 · 没有严重退步」。有严重退步或退步时用危险色；点这一行展开逐题列表（题目 + 结论 + 一句原因）。
 * 后台自动比较，用户什么都不用做；这里不加按钮。
 */
import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { StatusPill } from "@/components/StatusPill";
import { cn } from "@/lib/utils";
import { localeTag, t } from "@/lib/i18n";
import type { CompareView } from "../../../shared/ontology/compare.ts";
import { loadCompare } from "./api";

const OUTCOME: Record<CompareView["cases"][number]["outcome"], { label: () => string; tone: "ok" | "err" | "neutral" | "warn" }> = {
  better: { label: () => t("变好"), tone: "ok" },
  worse: { label: () => t("退步"), tone: "warn" },
  same: { label: () => t("持平"), tone: "neutral" },
  hard: { label: () => t("严重退步"), tone: "err" },
  skipped: { label: () => t("没比较"), tone: "neutral" },
};

/** 读当前的比较；pollMs 给了且还在比较时定时刷新。读不出来（没权限、本体删了）时 null，不显示 */
export function useCompare(ref: string | null, deps: unknown[] = [], pollMs?: number): [CompareView | null, () => void] {
  const [v, setV] = useState<CompareView | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!ref) return;
    let live = true;
    loadCompare(ref).then(
      (x) => live && setV(x),
      () => live && setV(null),
    );
    return () => {
      live = false;
    };
  }, [ref, n, ...deps]); // eslint-disable-line react-hooks/exhaustive-deps
  const pending = !!v?.needed && (v.status === null || v.status === "waiting" || v.status === "running");
  useEffect(() => {
    if (!pollMs || !pending) return;
    const id = setInterval(() => setN((x) => x + 1), pollMs);
    return () => clearInterval(id);
  }, [pollMs, pending]);
  return [v, () => setN((x) => x + 1)];
}

/** 改前改后的一个数：百分比指标算出来是小数，显示成「45.4%」 */
export function compareNumber(n: number, percent?: boolean): string {
  return percent ? `${(n * 100).toLocaleString(localeTag(), { maximumFractionDigits: 1 })}%` : n.toLocaleString(localeTag(), { maximumFractionDigits: 2 });
}

/** 一行结果；有逐题结论时可以展开（defaultOpen：有退步时发布对话框直接展开，看得到「45.4% → 40.1%」，走查 12 N8） */
export function CompareLine({ view, className, defaultOpen }: { view: CompareView | null; className?: string; defaultOpen?: boolean }) {
  const [toggled, setOpen] = useState<boolean | null>(null);
  const open = toggled ?? !!defaultOpen;
  if (!view?.needed || !view.line) return null;
  const tone = view.bad ? "text-err-fg" : "text-ink-2";
  if (!view.cases.length)
    return (
      <p data-ontology-compare={view.status ?? "pending"} className={cn("m-0 text-caption break-words", tone, className)}>
        {view.line}
      </p>
    );
  const Icon = open ? ChevronDown : ChevronRight;
  return (
    <div data-ontology-compare={view.status ?? "pending"} className={cn("flex min-w-0 flex-col gap-1", className)}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={cn("relative hit-area flex min-w-0 items-start gap-1 self-start text-left text-caption break-words hover:underline", tone)}>
        <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        <span className="min-w-0">{view.line}</span>
      </button>
      {open && (
        <ul data-ontology-compare-cases className="m-0 flex list-none flex-col gap-1.5 rounded-md bg-surface-2 p-2.5">
          {view.cases.map((c) => (
            <li key={c.caseId} className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-caption">
              <StatusPill tone={OUTCOME[c.outcome].tone} icon={null}>
                {OUTCOME[c.outcome].label()}
              </StatusPill>
              {c.verified && (
                <span data-ontology-compare-verified className="shrink-0 text-ok-fg">
                  {t("答案已核对")}
                </span>
              )}
              <span data-user-content className="min-w-0 break-words text-ink">
                {c.input}
              </span>
              {c.numbers && (
                <span data-ontology-compare-numbers className="shrink-0 tabular-nums text-ink-2">
                  {t("改前 {before} → 改后 {after}", { before: compareNumber(c.numbers.before, c.numbers.percent), after: compareNumber(c.numbers.after, c.numbers.percent) })}
                </span>
              )}
              <span className="min-w-0 basis-full break-words text-ink-3">{c.reason}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
