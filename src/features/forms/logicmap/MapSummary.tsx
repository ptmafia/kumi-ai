/**
 * 逻辑图右上角的概况卡片（照 survey-form logicmap/MapSummary.tsx）：几条跳转规则、几道按条件显示的题、三种线的图例；
 * 有失效的规则 / 条件或到不了的步骤时，多一个「N 处需要处理」，点开逐条定位。
 */
import { AlertTriangle, Eye, GitBranch } from "lucide-react";
import { allQuestions, type FormDef } from "../../../../shared/forms/form.ts";
import { questionOrder } from "../../../../shared/forms/lint.ts";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { t } from "@/lib/i18n";
import { show } from "../model";
import { COLORS } from "./edges";
import { reachable, ruleProblem, showIfConditionBroken } from "./graph";
import { useLogicMap, type MapSelection } from "./selection";

/** 需要处理的地方：失效的跳转规则、失效的显示条件、到不了的步骤和结束页 */
export function mapIssues(draft: FormDef, locale: FormDef["defaultLocale"]): Array<{ key: string; text: string; go: MapSelection }> {
  const order = questionOrder(draft);
  const no = new Map(allQuestions(draft).map((x, i) => [x.q.id, i + 1]));
  const reach = reachable(draft);
  const txt = (v: Parameters<typeof show>[0]) => show(v, locale, draft);
  const issues: Array<{ key: string; text: string; go: MapSelection }> = [];
  draft.steps.forEach((s, si) => {
    const label = t("第 {n} 步 · {title}", { n: si + 1, title: txt(s.title) || t("未命名") });
    s.logic.forEach((r, ri) => {
      const p = ruleProblem(draft, si, r);
      if (p) issues.push({ key: r.id, text: t("{where}：{what}", { where: label, what: p === "target" ? t("第 {n} 条规则的跳转目标无效", { n: ri + 1 }) : t("第 {n} 条规则的条件已失效", { n: ri + 1 }) }), go: { kind: "step", stepId: s.id, ruleId: r.id } });
    });
    if (!reach.has(s.id)) issues.push({ key: `u-${s.id}`, text: t("{where}：{what}", { where: label, what: t("没有路线会到达这一步") }), go: { kind: "step", stepId: s.id } });
  });
  for (const { q } of allQuestions(draft))
    if (q.showIf?.conditions.some((c) => showIfConditionBroken(draft, q.id, c, order)))
      issues.push({ key: `s-${q.id}`, text: t("{where}：{what}", { where: `Q${no.get(q.id)} ${txt(q.title)}`, what: t("显示条件已失效") }), go: { kind: "question", questionId: q.id } });
  draft.endings.forEach((e) => {
    if (!reach.has(e.id)) issues.push({ key: `u-${e.id}`, text: t("{where}：{what}", { where: txt(e.title) || t("结束页"), what: t("没有路线会到达这个结束页") }), go: { kind: "ending", endingId: e.id } });
  });
  return issues;
}

export function MapSummary({ draft, locale }: { draft: FormDef; locale: FormDef["defaultLocale"] }) {
  const { select } = useLogicMap();
  const rules = draft.steps.reduce((n, s) => n + s.logic.length, 0);
  const shown = allQuestions(draft).filter((x) => x.q.showIf?.conditions.length).length;
  const issues = mapIssues(draft, locale);
  const legend = (stroke: string, dash: string | undefined, text: string) => (
    <span className="inline-flex items-center gap-1.5">
      <svg width="22" height="8" aria-hidden style={{ stroke }}>
        <line x1="0" y1="4" x2="22" y2="4" strokeWidth="1.8" strokeDasharray={dash} strokeLinecap="round" />
      </svg>
      {text}
    </span>
  );
  return (
    <div className="grid gap-1.5 rounded-lg border border-border-soft bg-surface px-3 py-2 text-caption text-ink-2 shadow-pop" data-lm-summary>
      <div className="flex items-center gap-3">
        <span className="inline-flex items-center gap-1.5">
          <GitBranch className="size-3.5 text-ok-fg" aria-hidden />
          <b className="font-medium tabular-nums text-ink">{rules}</b>
          {t("跳转规则")}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Eye className="size-3.5 text-info-fg" aria-hidden />
          <b className="font-medium tabular-nums text-ink">{shown}</b>
          {t("按条件显示的题")}
        </span>
        {issues.length > 0 && (
          <Popover>
            <PopoverTrigger asChild>
              <button type="button" className="hit-area relative inline-flex items-center gap-1 rounded-full bg-err-bg px-2 py-0.5 font-medium text-err-fg">
                <AlertTriangle className="size-3.5" aria-hidden />
                {t("{n} 处需要处理", { n: issues.length })}
              </button>
            </PopoverTrigger>
            <PopoverContent align="end" className="grid max-h-80 w-80 gap-1 overflow-y-auto p-2">
              {issues.map((x) => (
                <button key={x.key} type="button" className="rounded-md px-2.5 py-2 text-start text-caption text-ink hover:bg-hover" onClick={() => select(x.go)}>
                  {x.text}
                </button>
              ))}
            </PopoverContent>
          </Popover>
        )}
      </div>
      <div className="flex items-center gap-3 text-ink-3">
        {legend(COLORS.jump, undefined, t("跳转"))}
        {legend(COLORS.fallback, "5 4", t("默认去处"))}
        {legend(COLORS.showIf, "2 4", t("显示条件"))}
      </div>
    </div>
  );
}
