import type { ReactNode } from "react";
import { FileWarning, Sparkles } from "lucide-react";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { t } from "@/lib/i18n";
import type { FacetCard, Messaging } from "../../../../shared/plans/schema.ts";
import type { CandidateItem } from "../../../../shared/plans/ops.ts";
import { facetRows, fieldChanges, gapText, personaRows, type CopyAction } from "../model";
import { ValueView } from "./AiDialogs";
import { AxesView, BenefitView, FacetCardView, PersonaCardView, ReviewMark, SegmentEvidence, type CardReview } from "./Cards";
import { usePlanEditor } from "./context";
import { CopyBoard } from "./CopyBoard";
import type { PlanAiTask } from "../api";

/** 01 里前提信息卡的顺序（画像永远第一，数据洞察只在有时出现） */
const BRIEF_FACETS: FacetCard["facet"][] = ["product", "competitor", "channel", "data", "goal"];

export function Part({ no, title, desc, children, id }: { no: string; title: string; desc: string; children: ReactNode; id: string }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-4" data-plan-part={no}>
      <header className="flex flex-col gap-1">
        <h2 id={id} className="m-0 flex items-baseline gap-3 text-title-sm font-medium text-ink">
          <span className="font-serif text-title text-ink-3 tabular-nums">{no}</span>
          {title}
        </h2>
        <p className="m-0 max-w-[72ch] text-caption text-ink-3">{desc}</p>
      </header>
      {children}
    </section>
  );
}

export function Group({ title, desc, children }: { title: string; desc?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <div>
        <h3 className="m-0 text-ui font-semibold text-ink">{title}</h3>
        {desc && <p className="m-0 text-caption text-ink-3">{desc}</p>}
      </div>
      {children}
    </div>
  );
}

/**
 * 第 1 幕「诉求设计」（设计 §5.3、§5.4；照 Ptengine RequirementsStep）：01 前提信息 / 02 策略分析 / 03 价值主张。
 * 有待采用候选时，候选动到的卡片换成候选里的样子并标出新增 / 修改 / 删除、改了哪几栏，可以逐项勾、看原来的；没动到的照常可以改。
 */
export function MessagingStep({
  picked,
  onPick,
  aiRunning,
  onAskAi,
  copies,
  onCopyAction,
}: {
  picked: ReadonlySet<string>;
  onPick: (id: string, on: boolean) => void;
  aiRunning: boolean;
  onAskAi: (text: string, send: boolean) => void;
  copies: { adding: boolean; addFailed: PlanAiTask | null; classifyFailed: PlanAiTask | null; classifying: boolean; onAdd: (direction: string) => Promise<void>; onClassify: () => void };
  onCopyAction: (a: CopyAction) => void;
}) {
  const ed = usePlanEditor();
  const { record, editable } = ed;
  const def = record.draft.messaging;
  const cand = record.candidates.messaging;
  const live = cand && !cand.stale ? cand : null;
  const cm = live ? (live.content as Messaging) : null;
  const items = new Map<string, CandidateItem>((live?.items ?? []).map((i) => [i.id, i]));
  const reviewOf = (id: string, changed: string[], before?: ReactNode): CardReview | undefined => {
    const it = items.get(id);
    if (!it) return undefined;
    return { op: it.op, checked: picked.has(id), onToggle: (v) => onPick(id, v), changed, before, disabled: !editable };
  };

  // 画像：定稿的顺序 + 候选里新加的
  const names = [...def.personas.map((p) => p.name), ...(cm?.personas ?? []).map((p) => p.name).filter((n) => !def.personas.some((p) => p.name === n))];
  const audienceSegments = record.draft.intake.refs.filter((r) => r.type === "segment" && (r.slot === "audience" || !r.slot)).map((r) => ({ name: String((r.fields as { segment?: string } | undefined)?.segment ?? ""), title: r.title })).filter((s) => s.name);
  const personaCards = names.map((name) => {
    const d = def.personas.find((p) => p.name === name) ?? null;
    const c = cm?.personas.find((p) => p.name === name) ?? null;
    const id = `persona:${name}`;
    const it = items.get(id);
    const evidence = <SegmentEvidence segments={audienceSegments} />;
    if (it && it.op !== "remove" && c)
      return <PersonaCardView key={id} persona={c} index={null} evidence={evidence} review={reviewOf(id, fieldChanges(personaRows(d), personaRows(c)), d ? <ValueView target={{ kind: "persona", name }} value={d} /> : undefined)} />;
    return d ? <PersonaCardView key={id} persona={d} index={it ? null : def.personas.indexOf(d)} evidence={evidence} review={it ? reviewOf(id, []) : undefined} /> : null;
  });

  const facetCard = (facet: FacetCard["facet"]) => {
    const d = def.overview.find((f) => f.facet === facet) ?? null;
    const c = cm?.overview.find((f) => f.facet === facet) ?? null;
    const id = `card:${facet}`;
    const it = items.get(id);
    const View = facet === "benefit" ? BenefitView : FacetCardView;
    if (it && it.op !== "remove" && c) return <View key={id} card={c} index={null} review={reviewOf(id, fieldChanges(facetRows(d), facetRows(c)), d ? <ValueView target={{ kind: "card", facet }} value={d} /> : undefined)} />;
    return d ? <View key={id} card={d} index={it ? null : def.overview.indexOf(d)} review={it ? reviewOf(id, []) : undefined} /> : null;
  };

  const axesIt = items.get("axes");
  const axes = axesIt && cm && axesIt.op !== "remove" ? cm.axes : def.axes;
  const copiesIt = items.get("copies");
  const shownCopies = copiesIt && cm ? cm : def;
  const empty = !def.personas.length && !def.overview.length && !def.axes.length && !def.copies.length && !cm;

  if (empty)
    return aiRunning ? (
      <div className="flex flex-col gap-4" role="status" aria-label={t("AI 正在调研并写诉求设计")} data-messaging-generating>
        <p className="m-0 flex items-center gap-2 text-ui text-ink-2">
          <Sparkles aria-hidden className="size-4 text-accent-ink" />
          {t("AI 正在查资料、写诉求设计……写好的会作为提案出现在这里，右边能看到它在做什么。")}
        </p>
        <Skeleton className="h-40" />
        <div className="grid gap-3 md:grid-cols-2">
          <Skeleton className="h-28" />
          <Skeleton className="h-28" />
        </div>
      </div>
    ) : (
      <EmptyState
        icon={Sparkles}
        title={t("还没有诉求设计")}
        description={t("让 AI 按你给的素材先查资料、再写画像、竞品、诉求轴和文案；写好的是提案，你逐项采用。")}
        action={
          editable && (
            <Button onClick={() => onAskAi(t("开始写诉求设计：先调研，再按企划的素材写前提信息、策略分析和第一批文案。"), true)} data-messaging-start>
              <Sparkles />
              {t("让 AI 开始写")}
            </Button>
          )
        }
      />
    );

  const has = (facet: FacetCard["facet"]) => def.overview.some((f) => f.facet === facet) || !!cm?.overview.some((f) => f.facet === facet);
  return (
    <div className="flex flex-col gap-10" data-messaging-step>
      {record.missingRefs.length > 0 && (
        <p role="status" className="m-0 flex items-center gap-2 rounded-md bg-warn-surface px-3 py-2 text-caption text-warn-fg">
          <FileWarning aria-hidden className="size-4 shrink-0" />
          {t("有 {n} 项素材读不到了（删掉了或没有权限）：{items}。AI 不会编它们的内容。", { n: record.missingRefs.length, items: record.missingRefs.join(t("plan-sentence::、")) })}
        </p>
      )}
      {!cand && record.gaps.messaging.length > 0 && (
        <p className="m-0 rounded-md bg-surface-2 px-3 py-2 text-caption text-ink-2" data-messaging-gaps>
          {editable ? t("还缺：{items}。可以在右边让 AI 补上。", { items: record.gaps.messaging.map(gapText).join(t("plan-sentence::、")) }) : t("还缺：{items}。", { items: record.gaps.messaging.map(gapText).join(t("plan-sentence::、")) })}
        </p>
      )}
      <Part no="01" id="plan-part-brief" title={t("前提信息")} desc={t("页面要知道的事：给谁看、卖什么、拿什么比、从哪来、要他们做什么。资料里没有的，AI 会上网调研补全并写明出处。")}>
        <Group title={t("用户画像")} desc={t("每类用户写清要完成的任务，以及让他想换做法的推力、拉力，和拉住他的焦虑、惯性。")}>
          {personaCards.length ? <div className="flex flex-col gap-3">{personaCards}</div> : <p className="m-0 text-caption text-ink-3">{t("还没有画像。至少要有一个画像才能往下做构成。")}</p>}
        </Group>
        {BRIEF_FACETS.filter(has).map((f) => (
          <div key={f}>{facetCard(f)}</div>
        ))}
      </Part>
      <Part no="02" id="plan-part-strategy" title={t("策略分析")} desc={t("从画像一侧定页面要回应的诉求，再挑出胜过竞品和行业常规的选择理由；构成按它来排。")}>
        {axes.length > 0 || axesIt ? (
          <AxesView axes={axes} editable={editable && !axesIt} review={reviewOf("axes", axesIt && cm ? fieldChanges({ rows: def.axes }, { rows: cm.axes }) : [], axesIt?.op === "replace" ? <ValueView target={{ kind: "axes" }} value={def.axes} /> : undefined)} />
        ) : (
          <p className="m-0 text-caption text-ink-3">{t("还没有诉求轴。")}</p>
        )}
        {has("benefit") && facetCard("benefit")}
      </Part>
      <Part no="03" id="plan-part-value" title={t("价值主张")} desc={t("AI 每批写 20 条「标题 + 一行描述」。星标一条做核心（放首屏），对勾采用（当后续区块标题），叉避免（以后不往这个方向写）。")}>
        {copiesIt && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-accent-soft/50 px-3 py-2">
            <span className="text-caption text-ink-2">{t("下面是提案里的文案，采用这份提案后才能标注与修改。")}</span>
            <ReviewMark review={reviewOf("copies", [])!} />
          </div>
        )}
        <CopyBoard m={shownCopies} readOnly={!editable || !!copiesIt} onAction={onCopyAction} {...copies} />
      </Part>
    </div>
  );
}

