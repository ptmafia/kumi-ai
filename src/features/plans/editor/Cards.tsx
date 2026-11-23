import { useEffect, useState, type ReactNode } from "react";
import { BookmarkPlus, Eye, EyeOff, Sparkles, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { segmentCount } from "@/features/ontology/api";
import type { FacetCard, Persona, PlanPoint } from "../../../../shared/plans/schema.ts";
import type { CandidateItemOp } from "../../../../shared/plans/ops.ts";
import { COMPETITOR_KIND_LABEL, FACET_DESC, FACET_TITLE, OP_LABEL, orderedRows, pointTitle, rowKeys } from "../model";
import { usePlanEditor } from "./context";
import { InlineText } from "./InlineText";
import { OnsitePersonaMenu } from "@/features/onsite/Touchpoints";

/** 卡片在候选审阅里的样子：新增 / 修改 / 删除标记、这一项采不采用、改了哪几栏、可以看原来的 */
export type CardReview = { op: CandidateItemOp; checked: boolean; onToggle: (v: boolean) => void; changed: string[]; before?: ReactNode; disabled?: boolean };

const OP_TONE: Record<CandidateItemOp, string> = { add: "bg-ok-bg text-ok-fg", replace: "bg-info-bg text-info-fg", remove: "bg-err-bg text-err-fg", order: "bg-info-bg text-info-fg" };

export function ReviewMark({ review }: { review: CardReview }) {
  return (
    <span className="flex items-center gap-2">
      <span className={cn("rounded-full px-2 py-0.5 text-micro font-medium", OP_TONE[review.op])} data-review-op={review.op}>
        {OP_LABEL[review.op]()}
      </span>
      <label className="flex cursor-pointer items-center gap-1.5 text-caption text-ink-2">
        <Checkbox checked={review.checked} onCheckedChange={(v) => review.onToggle(v === true)} disabled={review.disabled} data-review-check />
        {review.op === "remove" ? t("同意删除") : t("采用这项")}
      </label>
    </span>
  );
}

/** 一张卡的外框：标题、说明、右上的操作；审阅中加标记与「看原来的」 */
export function CardFrame({
  title,
  badge,
  actions,
  review,
  children,
  testId,
}: {
  title: ReactNode;
  badge?: ReactNode;
  actions?: ReactNode;
  review?: CardReview;
  children: ReactNode;
  testId?: string;
}) {
  const [showBefore, setShowBefore] = useState(false);
  return (
    <article
      data-plan-card={testId}
      className={cn(
        "group/card relative flex min-w-0 flex-col gap-3 rounded-lg border bg-surface p-4",
        review ? (review.op === "remove" ? "border-err-border" : review.op === "add" ? "border-ok-mark/50" : "border-accent-ink/40") : "border-border-soft",
        review && !review.checked && "opacity-70",
      )}
    >
      <header className="flex min-w-0 flex-wrap items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <div className="min-w-0 text-heading font-medium text-ink">{title}</div>
          {badge}
        </div>
        {review ? (
          <span className="flex items-center gap-2">
            {review.before && review.op === "replace" && (
              <Button variant="ghost" size="sm" aria-pressed={showBefore} onClick={() => setShowBefore((v) => !v)}>
                {showBefore ? <EyeOff /> : <Eye />}
                {showBefore ? t("看改后的") : t("看原来的")}
              </Button>
            )}
            <ReviewMark review={review} />
          </span>
        ) : (
          actions && <div className="flex shrink-0 items-center gap-0.5 opacity-100 transition-opacity duration-fast md:opacity-0 md:group-hover/card:opacity-100 md:group-focus-within/card:opacity-100">{actions}</div>
        )}
      </header>
      <div className={cn(review?.op === "remove" && "line-through decoration-ink-4")}>{showBefore && review?.before ? <div className="rounded-md bg-surface-2 p-2">{review.before}</div> : children}</div>
    </article>
  );
}

/** 卡片右上的 AI 修改 / 存回本体 */
export function CardActions({ refine, save }: { refine?: () => void; save?: () => Promise<void> }) {
  const ed = usePlanEditor();
  const [saving, setSaving] = useState(false);
  if (!ed.editable) return null;
  return (
    <>
      {refine && (
        <Button variant="ghost" size="sm" onClick={refine} data-card-refine>
          <Sparkles />
          {t("AI 修改")}
        </Button>
      )}
      {save && (
        <Button
          variant="ghost"
          size="sm"
          disabled={saving}
          onClick={async () => {
            setSaving(true);
            try {
              await save();
            } finally {
              setSaving(false);
            }
          }}
          data-card-save
        >
          <BookmarkPlus />
          {t("存回本体")}
        </Button>
      )}
    </>
  );
}

/** 一条要点：小标题、结论句、详情（出处在详情里） */
function PointView({ p, base, changed, readOnly, scope }: { p: PlanPoint; base: string | null; changed: boolean; readOnly: boolean; scope: string }) {
  const title = pointTitle(p);
  return (
    <div className={cn("flex min-w-0 flex-col gap-1 rounded-md bg-surface-2 px-3 py-2", changed && "ring-1 ring-accent-ink/50")} data-point={p.key ?? p.bullet}>
      <span className="flex items-center gap-1.5 text-caption font-medium text-ink-2">
        {title}
        {changed && <span className="rounded-full bg-info-bg px-1.5 text-micro text-info-fg">{t("改过")}</span>}
      </span>
      {p.point !== undefined && base !== null ? (
        <InlineText path={`${base}/point`} value={p.point ?? ""} label={t("{title}的结论", { title })} scopeTitle={scope} readOnly={readOnly} className="text-ui font-medium text-ink" />
      ) : p.point ? (
        <div className="text-ui font-medium text-ink">{p.point}</div>
      ) : null}
      {base !== null ? (
        <InlineText path={`${base}/details`} value={p.details} label={t("{title}的详情", { title })} scopeTitle={scope} readOnly={readOnly} className="text-caption text-ink-2" />
      ) : (
        <div className="whitespace-pre-wrap break-words text-caption text-ink-2">{p.details}</div>
      )}
    </div>
  );
}

/** 一组要点（base = 这组在草稿里的路径；null = 候选里的，只看） */
function Points({ rows, order, base, changed, scope, cols = 2 }: { rows: PlanPoint[]; order: "persona" | FacetCard["facet"]; base: string | null; changed: string[]; scope: string; cols?: 1 | 2 }) {
  const keys = rowKeys(rows);
  const sorted = orderedRows(rows, order);
  return (
    <div className={cn("grid gap-2", cols === 2 && "md:grid-cols-2")}>
      {sorted.map((p) => {
        const i = rows.indexOf(p);
        return <PointView key={keys[i]} p={p} base={base === null ? null : `${base}/${i}`} changed={changed.includes(keys[i]!)} readOnly={base === null} scope={scope} />;
      })}
    </div>
  );
}

/** 画像（JTBD 五栏）：要完成的任务作为领句，其余四栏两列；引用的分群有数据时显示真实人数作依据 */
export function PersonaCardView({ persona, index, review, evidence }: { persona: Persona; index: number | null; review?: CardReview; evidence?: ReactNode }) {
  const ed = usePlanEditor();
  const base = index === null ? null : `/messaging/personas/${index}/analysis`;
  const job = persona.analysis.find((p) => p.key === "situation");
  const rest = persona.analysis.filter((p) => p !== job);
  const jobIdx = job ? persona.analysis.indexOf(job) : -1;
  // 画像关联了 Ptengine 人群（站内触达采用 AI 推荐时记下，计划 2026-11-22-ptengine-native Task 28 / 30）：卡上写明；没有关联时卡片与原来一样
  const linked = index !== null ? (ed.record.draft.personaAudiences ?? []).find((x) => x.persona === persona.name) : undefined;
  return (
    <CardFrame
      testId={`persona:${persona.name}`}
      title={persona.name}
      badge={
        linked ? (
          <>
            {evidence}
            <span className="rounded-full bg-ok-bg px-2 py-0.5 text-micro text-ok-fg" title={t("关联的 Ptengine 人群：{name}", { name: linked.name })} data-persona-audience>
              {t("已关联人群")}
            </span>
          </>
        ) : (
          evidence
        )
      }
      review={review}
      actions={
        index !== null && (
          <>
            <CardActions refine={() => ed.openRefine({ kind: "persona", name: persona.name }, t("AI 修改画像「{name}」", { name: persona.name }))} save={() => ed.saveToOntology({ kind: "persona", name: persona.name })} />
            <OnsitePersonaMenu planId={ed.record.id} persona={persona.name} all={ed.record.draft.messaging.personas.map((p) => p.name)} />
          </>
        )
      }
    >
      {job && (
        <div className="mb-2">
          {base !== null ? (
            <InlineText path={`${base}/${jobIdx}/details`} value={job.details} label={t("要完成的任务")} scopeTitle={persona.name} className="text-body text-ink" />
          ) : (
            <p className="m-0 text-body text-ink">{job.details}</p>
          )}
        </div>
      )}
      <PointsSubset all={persona.analysis} rows={rest} base={base} changed={review?.changed ?? []} scope={persona.name} />
    </CardFrame>
  );
}

/** 只显示一部分要点、但路径按原数组下标 */
function PointsSubset({ all, rows, base, changed, scope }: { all: PlanPoint[]; rows: PlanPoint[]; base: string | null; changed: string[]; scope: string }) {
  const keys = rowKeys(all);
  const sorted = orderedRows(rows, "persona");
  return (
    <div className="grid gap-2 md:grid-cols-2">
      {sorted.map((p) => {
        const i = all.indexOf(p);
        return <PointView key={keys[i]} p={p} base={base === null ? null : `${base}/${i}`} changed={changed.includes(keys[i]!)} readOnly={base === null} scope={scope} />;
      })}
    </div>
  );
}

const SAVABLE = ["competitor", "channel", "goal", "data"] as const;

/** 前提信息卡（商品 / 竞品 / 渠道 / 数据 / 目标）；竞品分直接、间接两栏 + 行业常规 */
export function FacetCardView({ card, index, review }: { card: FacetCard; index: number | null; review?: CardReview }) {
  const ed = usePlanEditor();
  const base = index === null ? null : `/messaging/overview/${index}`;
  const changed = review?.changed ?? [];
  const savable = (SAVABLE as readonly string[]).includes(card.facet);
  const title = FACET_TITLE[card.facet]();
  let body: ReactNode;
  if (card.facet === "competitor") {
    const keys = rowKeys(card.points);
    const col = (kind: "direct" | "indirect" | "baseline") => {
      const list = card.points.map((p, i) => ({ p, i })).filter((x) => (x.p.kind ?? "direct") === kind);
      return (
        <div className="flex min-w-0 flex-col gap-2" data-competitor={kind}>
          <span className="text-caption font-medium text-ink-3">{COMPETITOR_KIND_LABEL[kind]()}</span>
          {list.length ? list.map(({ p, i }) => <PointView key={keys[i]} p={p} base={base === null ? null : `${base}/points/${i}`} changed={changed.includes(keys[i]!)} readOnly={base === null} scope={title} />) : <span className="text-caption text-ink-4">{t("还没有")}</span>}
        </div>
      );
    };
    body = (
      <div className="flex flex-col gap-3">
        <div className="grid gap-3 md:grid-cols-2">
          {col("direct")}
          {col("indirect")}
        </div>
        {col("baseline")}
      </div>
    );
  } else body = <Points rows={card.points} order={card.facet} base={base === null ? null : `${base}/points`} changed={changed} scope={title} cols={card.facet === "data" ? 1 : 2} />;
  return (
    <CardFrame
      testId={`card:${card.facet}`}
      title={title}
      review={review}
      actions={index !== null && <CardActions refine={() => ed.openRefine({ kind: "card", facet: card.facet }, t("AI 修改「{name}」", { name: title }))} save={savable ? () => ed.saveToOntology({ kind: "card", facet: card.facet as (typeof SAVABLE)[number] }) : undefined} />}
    >
      <p className="m-0 mb-2 text-caption text-ink-3">{FACET_DESC[card.facet]()}</p>
      {(card.summary || base !== null) && (
        <div className={cn("mb-2", changed.includes("summary") && "rounded-md ring-1 ring-accent-ink/50")}>
          {base !== null ? <InlineText path={`${base}/summary`} value={card.summary} label={t("「{name}」概要", { name: title })} scopeTitle={title} className="text-ui text-ink" placeholder={t("（没有概要）")} /> : <p className="m-0 text-ui text-ink">{card.summary}</p>}
        </div>
      )}
      {body}
    </CardFrame>
  );
}

/** 诉求轴：编号块两列 */
export function AxesView({ axes, editable, review }: { axes: PlanPoint[]; editable: boolean; review?: CardReview }) {
  const ed = usePlanEditor();
  const keys = rowKeys(axes);
  return (
    <CardFrame testId="axes" title={t("诉求轴")} review={review} actions={editable && <CardActions refine={() => ed.openRefine({ kind: "axes" }, t("AI 修改诉求轴"))} />}>
      <p className="m-0 mb-2 text-caption text-ink-3">{t("页面要回应的 3–5 条诉求，从画像一侧推导；后续每个区块至少对应其中一条。")}</p>
      <ol className="m-0 grid list-none gap-2 p-0 md:grid-cols-2">
        {axes.map((p, i) => (
          <li key={keys[i]} className={cn("flex min-w-0 gap-2 rounded-md border border-border-soft px-3 py-2", review?.changed.includes(keys[i]!) && "ring-1 ring-accent-ink/50")}>
            <span className="shrink-0 text-ui font-semibold text-accent-ink tabular-nums">{String(i + 1).padStart(2, "0")}</span>
            <div className="min-w-0 flex-1">
              {editable ? <InlineText path={`/messaging/axes/${i}/bullet`} value={p.bullet} label={t("诉求轴 {n}", { n: i + 1 })} className="text-ui font-medium text-ink" /> : <div className="text-ui font-medium text-ink">{p.bullet}</div>}
              {(p.details || editable) && (editable ? <InlineText path={`/messaging/axes/${i}/details`} value={p.details} label={t("诉求轴 {n} 的说明", { n: i + 1 })} className="text-caption text-ink-2" placeholder={t("（没有说明）")} /> : <div className="text-caption text-ink-2">{p.details}</div>)}
            </div>
          </li>
        ))}
      </ol>
    </CardFrame>
  );
}

/** 选择我们的理由：理由 / 回应的诉求 / 依据 / 胜出之处 四列 */
export function BenefitView({ card, index, review }: { card: FacetCard; index: number | null; review?: CardReview }) {
  const ed = usePlanEditor();
  const base = index === null ? null : `/messaging/overview/${index}/points`;
  const keys = rowKeys(card.points);
  const cell = (i: number, field: "bullet" | "axis" | "proof" | "edge", label: string, v: string | undefined) =>
    base !== null && (field === "bullet" || field === "proof" || field === "edge") ? (
      <InlineText path={`${base}/${i}/${field}`} value={v ?? ""} label={label} scopeTitle={t("选择我们的理由")} className="text-caption text-ink" />
    ) : (
      <span className="text-caption text-ink-2">{v || "—"}</span>
    );
  return (
    <CardFrame testId="card:benefit" title={t("选择我们的理由")} review={review} actions={index !== null && <CardActions refine={() => ed.openRefine({ kind: "card", facet: "benefit" }, t("AI 修改「选择我们的理由」"))} />}>
      <p className="m-0 mb-2 text-caption text-ink-3">{FACET_DESC.benefit()}</p>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] border-collapse text-left">
          <thead>
            <tr className="text-micro text-ink-3">
              <th className="w-1/4 px-2 py-1 font-medium">{t("理由")}</th>
              <th className="w-1/4 px-2 py-1 font-medium">{t("回应的诉求")}</th>
              <th className="w-1/4 px-2 py-1 font-medium">{t("依据")}</th>
              <th className="w-1/4 px-2 py-1 font-medium">{t("胜出之处")}</th>
            </tr>
          </thead>
          <tbody>
            {card.points.map((p, i) => (
              <tr key={keys[i]} className={cn("border-t border-divider align-top", review?.changed.includes(keys[i]!) && "bg-accent-soft/40")}>
                <td className="px-2 py-1.5">{cell(i, "bullet", t("理由 {n}", { n: i + 1 }), p.bullet)}</td>
                <td className="px-2 py-1.5">{cell(i, "axis", t("回应的诉求"), p.axis)}</td>
                <td className="px-2 py-1.5">{cell(i, "proof", t("理由 {n} 的依据", { n: i + 1 }), p.proof)}</td>
                <td className="px-2 py-1.5">{cell(i, "edge", t("理由 {n} 胜出之处", { n: i + 1 }), p.edge)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </CardFrame>
  );
}

/** 画像引用的分群：真实人数作依据（有数据才显示，注明来自本体） */
export function SegmentEvidence({ segments }: { segments: { name: string; title: string }[] }) {
  const [counts, setCounts] = useState<Record<string, number | null>>({});
  useEffect(() => {
    let alive = true;
    for (const s of segments)
      segmentCount("core", s.name)
        .then((r) => alive && setCounts((c) => ({ ...c, [s.name]: r.count })))
        .catch(() => alive && setCounts((c) => ({ ...c, [s.name]: null })));
    return () => {
      alive = false;
    };
  }, [segments.map((s) => s.name).join("|")]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = segments.filter((s) => typeof counts[s.name] === "number");
  if (!shown.length) return null;
  return (
    <span className="flex flex-wrap gap-1" data-persona-evidence>
      {shown.map((s) => (
        <span key={s.name} className="inline-flex items-center gap-1 rounded-full bg-info-bg px-2 py-0.5 text-micro text-info-fg" title={t("来自本体的分群，现在命中的数量")}>
          <Users aria-hidden className="size-3" />
          {t("本体 · 分群「{name}」{n} 个", { name: s.title, n: counts[s.name]! })}
        </span>
      ))}
    </span>
  );
}
