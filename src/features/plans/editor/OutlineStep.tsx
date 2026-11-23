import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { ArrowDown, ArrowUp, ArrowUpRight, BookmarkPlus, ChartNoAxesColumn, ChevronDown, ChevronRight, GripVertical, LayoutList, MoreHorizontal, Pencil, Plus, RotateCw, Sparkles, Star, Trash2, X } from "lucide-react";
import { go } from "@/app/useRoute";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { resolveCoreCopyId, SECTION_PURPOSES, type AudienceGroup, type Outline, type OutlineSection, type PlanSectionMetrics, type SectionPurpose } from "../../../../shared/plans/schema.ts";
import { planSectionMetrics } from "../api";
import { gapText } from "../model";
import { BULLET_HINT, COPY_FIELD_LABEL, COPY_FIELDS, moveSection, PURPOSE_LABEL, removeSectionPatch, reviewRows, sectionDataRoute, sectionMetricsSource, sectionMetricView, uniqueSectionName, unmatchedSections, type CopyField, type ReviewRow } from "../outlineModel";
import { CardFrame, type CardReview } from "./Cards";
import { usePlanEditor } from "./context";
import { InlineText } from "./InlineText";
import { Group, Part } from "./MessagingStep";
import { OutlineSettings, RegenerateMenu } from "./OutlineSettings";

/**
 * 第 2 幕「构成」（设计 §5.3、§5.4；照 Ptengine DaiwariStep / DaiwariBoard / DaiwariReviewBoard / AudienceAnalysisCard）：
 *   01 核心价值主张（诉求设计里星标的那条，放首屏）+ 诉求假设（为什么能打动这位读者，可改）+ 生成设置（方法、页面偏好）+ 受众分析（AI 写、人可改）；
 *   02 页面构成提案：区块看板——拖拽或键盘重排、上下移、删除（二次确认）、折叠、改标题与角色、要点与完稿文案行内改、单块重新生成（带意见，对照后应用）；
 *   AI 交了构成提案时 02 换成差异审阅：插入 / 删除 / 替换 + 诉求假设 + 受众分析 + 顺序，逐项接受（勾上）或拒绝，用顶上的审阅条采用；
 *   少于 3 块不能进入线框（顶栏的下一步同样拦住）；
 *   做成的页面上线、区块数据接上后：看板上方写出处（哪一页第几版、哪几天），每段角色旁是对应区块的曝光率与平均停留，点了去编辑器数据层定位那一块（Task 17）。
 */
export function OutlineStep({ aiRunning, picked, onPick }: { aiRunning: boolean; picked: ReadonlySet<string>; onPick: (id: string, on: boolean) => void }) {
  const ed = usePlanEditor();
  const { record, editable } = ed;
  const o = record.draft.outline;
  const m = record.draft.messaging;
  const cand = record.candidates.outline;
  const live = cand && !cand.stale ? cand : null;
  const co = live ? (live.content as Outline) : null;
  const coreId = resolveCoreCopyId(m);
  const core = m.copies.find((c) => c.id === coreId) ?? null;
  const empty = !o.sections.length && !live;
  const rows = live && co ? reviewRows(o, co, live.items) : [];
  const storyRow = rows.find((r) => r.kind === "storyline") ?? null;
  const audRow = rows.find((r) => r.kind === "audience") ?? null;
  const reviewOf = (id: string, op: CardReview["op"], before?: ReactNode): CardReview => ({ op, checked: picked.has(id), onToggle: (v) => onPick(id, v), changed: [], before, disabled: !editable });
  const cta = o.sections.filter((s) => s.copy.cta).length;
  const sm = useSectionMetrics(record.id, record.draft.handoffs.map((h) => `${h.pageId}:${h.at}`).join(","));

  const coreBlock = (
    <Group title={t("核心价值主张")} desc={t("诉求设计里星标的那条：放在首屏，也是全页文案的主轴。要换的话回到诉求设计另选一条。")}>
      {core ? (
        <div className="flex items-start gap-3 rounded-lg border border-border-soft bg-surface p-4" data-outline-core>
          <Star aria-hidden className="mt-1 size-4 shrink-0 fill-current text-accent-ink" />
          <div className="min-w-0 flex-1">
            <p className="m-0 text-heading font-medium break-words text-ink">{core.text}</p>
            {core.subhead && <p className="m-0 mt-1 text-caption break-words text-ink-2">{core.subhead}</p>}
          </div>
          <Button variant="ghost" size="sm" onClick={() => go({ name: "planEdit", id: record.id })}>
            {t("在诉求设计里换")}
          </Button>
        </div>
      ) : (
        <p className="m-0 text-caption text-ink-3">{t("诉求设计里还没有核心文案：星标一条，构成会以它开头。")}</p>
      )}
    </Group>
  );
  const storyBlock = (
    <Group title={t("诉求假设")} desc={t("读者从了解到决定行动会怎么走；下面每一块各支撑其中一段。")}>
      {o.storyline || editable ? (
        <div className="rounded-lg border border-border-soft bg-surface p-4" data-outline-storyline>
          <InlineText path="/outline/storyline" act="outline" value={o.storyline} label={t("诉求假设")} className="text-ui text-ink" placeholder={t("还没写。重新生成构成时 AI 会写上，也可以自己写。")} />
        </div>
      ) : (
        <p className="m-0 text-caption text-ink-3">{t("还没写。重新生成构成时 AI 会写上。")}</p>
      )}
    </Group>
  );

  return (
    <div className="flex flex-col gap-10" data-outline-step>
      {!live && record.gaps.outline.length > 0 && o.sections.length > 0 && (
        <p className="m-0 rounded-md bg-surface-2 px-3 py-2 text-caption text-ink-2" data-outline-gaps>
          {editable ? t("还缺：{items}。可以在右边让 AI 补上。", { items: record.gaps.outline.map(gapText).join(t("plan-sentence::、")) }) : t("还缺：{items}。", { items: record.gaps.outline.map(gapText).join(t("plan-sentence::、")) })}
        </p>
      )}
      <Part no="01" id="plan-part-core" title={t("核心价值主张与诉求假设")} desc={t("构成从这里出发：首屏说的那句话，以及它为什么能打动这位读者。")}>
        {coreBlock}
        {/* 提案改了诉求假设 / 受众分析：就在它们原来的位置对照（不只出现在下面的对照带里） */}
        {storyRow ? <ReviewRowView row={storyRow} review={reviewOf} /> : storyBlock}
        <OutlineSettings />
        {audRow ? <ReviewRowView row={audRow} review={reviewOf} /> : <AudienceBlock audience={o.audience} />}
      </Part>
      <Part no="02" id="plan-part-structure" title={t("页面构成提案")} desc={t("把上面的核心价值主张展开成一块块内容：可以改名、拖动排序、删除，或让 AI 重写某一块。每块的文案是完稿，线框会原样使用。")}>
        {live && co ? (
          <ReviewBoard rows={rows} picked={picked} onPick={onPick} editable={editable} review={reviewOf} />
        ) : empty ? (
          aiRunning ? (
            <div className="flex flex-col gap-3" role="status" aria-label={t("AI 正在写构成")}>
              <Skeleton className="h-24" />
              <Skeleton className="h-24" />
              <Skeleton className="h-24" />
            </div>
          ) : (
            <EmptyState
              icon={LayoutList}
              title={t("还没有构成")}
              description={t("AI 按采用过的诉求设计、上面的方法与页面偏好排出区块：每块的角色、要点和能直接用的文案。写好的是提案，你逐项审阅后采用。")}
              action={
                editable && (
                  <Button onClick={() => ed.askAi(t("按采用过的诉求设计、方法与页面偏好写构成（交提案给我逐项审阅）"), true)} data-later-start="outline">
                    <Sparkles />
                    {t("让 AI 写构成")}
                  </Button>
                )
              }
            />
          )
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-surface-2 px-2.5 py-0.5 text-caption text-ink-2 tabular-nums" data-outline-count>
                {t("{n} 块 · {m} 个按钮", { n: o.sections.length, m: cta })}
              </span>
              {o.sections.length < 3 && <span className="text-caption text-warn-fg">{t("构成至少要有 3 块才能进入线框")}</span>}
              <span className="min-w-0 flex-1" />
              {editable && <RegenerateMenu act="outline" disabled={aiRunning} />}
            </div>
            {sm && <LiveDataSource sm={sm} names={o.sections.map((x) => x.name)} />}
            <Board sections={o.sections} metrics={sm} />
          </>
        )}
      </Part>
    </div>
  );
}

// ── 受众分析 ─────────────────────────────────────────────────────────

function AudienceBlock({ audience }: { audience: AudienceGroup[] }) {
  const ed = usePlanEditor();
  const [del, setDel] = useState<number | null>(null);
  if (!audience.length && !ed.editable) return null;
  const patch = (fn: (list: AudienceGroup[]) => AudienceGroup[]) => ed.edit((d) => ({ outline: { ...d.outline, audience: fn(d.outline.audience) } }));
  return (
    <Group title={t("受众分析")} desc={t("这页要面对的几群人：从哪来、知道多少、卡在哪里。它决定下面区块的先后与轻重；你改过的，AI 下次重新生成构成时以它为准。")}>
      {audience.length === 0 ? (
        <p className="m-0 text-caption text-ink-3">{t("还没有受众分析。重新生成构成时 AI 会写上，也可以在右边让 AI 补一份。")}</p>
      ) : (
        <div className="grid gap-3 md:grid-cols-2" data-outline-audience>
          {audience.map((g, i) => (
            <AudienceCard key={`${i}:${g.name}`} group={g} index={i} onPatch={patch} onDelete={() => setDel(i)} />
          ))}
        </div>
      )}
      <ConfirmDialog
        open={del !== null}
        onClose={() => setDel(null)}
        title={t("删掉这组受众分析？")}
        description={t("删掉「{name}」。删了可以撤回（⌘Z）。", { name: del !== null ? (audience[del]?.name ?? "") : "" })}
        onConfirm={async () => {
          const i = del!;
          await patch((list) => list.filter((_, k) => k !== i));
        }}
      />
    </Group>
  );
}

function AudienceCard({ group, index, onPatch, onDelete }: { group: AudienceGroup; index: number; onPatch: (fn: (l: AudienceGroup[]) => AudienceGroup[]) => Promise<boolean>; onDelete: () => void }) {
  const ed = usePlanEditor();
  const base = `/outline/audience/${index}`;
  const rows = (fn: (rows: AudienceGroup["analysis"]) => AudienceGroup["analysis"]) => void onPatch((list) => list.map((g, k) => (k === index ? { ...g, analysis: fn(g.analysis) } : g)));
  return (
    <article className="group/card flex min-w-0 flex-col gap-2 rounded-lg border border-border-soft bg-surface p-4" data-audience-card={index}>
      <header className="flex items-start gap-2">
        <span aria-hidden className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-accent-soft text-micro font-medium text-accent-ink tabular-nums">
          {index + 1}
        </span>
        <div className="min-w-0 flex-1 text-ui font-semibold text-ink">
          <InlineText path={`${base}/name`} act="outline" value={group.name} label={t("人群名")} rewritable={false} />
        </div>
        {ed.editable && (
          <Button variant="ghost" size="icon-sm" aria-label={t("删掉「{name}」", { name: group.name })} onClick={onDelete} className="md:opacity-0 md:group-hover/card:opacity-100 md:focus-visible:opacity-100">
            <Trash2 />
          </Button>
        )}
      </header>
      {group.traffic && (
        <div className="flex flex-col gap-1" data-audience-traffic>
          <div className="flex h-2 overflow-hidden rounded-full bg-surface-2" role="img" aria-label={t("冷流量 {cold}% · 热流量 {warm}%", { cold: group.traffic.cold, warm: group.traffic.warm })}>
            <span className="h-full bg-info-bg" style={{ width: `${group.traffic.cold}%` }} />
            <span className="h-full bg-info-fg" style={{ width: `${group.traffic.warm}%` }} />
          </div>
          <p className="m-0 text-micro text-ink-3">{t("冷流量 {cold}% · 热流量 {warm}%（{source}）", { cold: group.traffic.cold, warm: group.traffic.warm, source: group.traffic.source })}</p>
        </div>
      )}
      <dl className="m-0 flex flex-col gap-1.5">
        {group.analysis.map((p, j) => (
          <div key={j} className="group/row grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)_auto] items-start gap-2">
            <dt className="text-caption text-ink-3">
              <InlineText path={`${base}/analysis/${j}/bullet`} act="outline" value={p.bullet} label={t("要点名")} rewritable={false} />
            </dt>
            <dd className="m-0 text-caption text-ink-2">
              <InlineText path={`${base}/analysis/${j}/details`} act="outline" value={p.details} label={p.bullet || t("要点")} rewritable={false} />
            </dd>
            {ed.editable ? (
              <Button variant="ghost" size="icon-sm" aria-label={t("删掉这一行")} onClick={() => rows((r) => r.filter((_, k) => k !== j))} className="md:opacity-0 md:group-hover/row:opacity-100 md:focus-visible:opacity-100">
                <X />
              </Button>
            ) : (
              <span />
            )}
          </div>
        ))}
      </dl>
      {ed.editable && (
        <Button variant="ghost" size="sm" className="self-start" onClick={() => rows((r) => [...r, { bullet: t("要点"), details: t("（写内容）") }])}>
          <Plus />
          {t("加一行")}
        </Button>
      )}
    </article>
  );
}

// ── 看板 ─────────────────────────────────────────────────────────────

const sectionIdOf = (name: string) => `outline-section-${encodeURIComponent(name)}`;

/**
 * 构成的上线数据（Task 17）：这份企划做成的页面上线、区块数据接上后才有（GET /plans/:id/section-metrics）；没有时 null，构成照原样显示。
 * 做过的页面变了（再做一页、更新）时重取；取不到不提示（不是构成的一部分）。
 */
function useSectionMetrics(planId: string, key: string): PlanSectionMetrics | null {
  const [v, setV] = useState<PlanSectionMetrics | null>(null);
  useEffect(() => {
    if (!key) return setV(null);
    let alive = true;
    planSectionMetrics(planId).then(
      (r) => alive && setV(r),
      () => alive && setV(null),
    );
    return () => {
      alive = false;
    };
  }, [planId, key]);
  return v;
}

/** 构成上方的出处一行：哪一页、第几版、哪几天、哪种设备；去编辑器数据层、把这些数存回本体当数据洞察 */
function LiveDataSource({ sm, names }: { sm: PlanSectionMetrics; names: string[] }) {
  // 页面上的块记着做页面时的段落名；企划之后改了名的段落对不上，如实说
  const renamed = unmatchedSections(sm, names);
  const ed = usePlanEditor();
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    try {
      await ed.saveToOntology({ kind: "section_metrics" });
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-md bg-surface-2 py-1.5 pr-1.5 pl-3" data-outline-live>
      <ChartNoAxesColumn aria-hidden className="size-4 shrink-0 text-ink-3" />
      <span className="min-w-0 flex-1 text-caption text-ink-2" data-outline-live-source>
        {sectionMetricsSource(sm)}
        {renamed > 0 && <span className="text-warn-fg" data-outline-live-renamed>{t(" · {n} 段已改名，对不上区块", { n: renamed })}</span>}
      </span>
      <span className="flex shrink-0 items-center gap-0.5">
        <Button variant="ghost" size="sm" onClick={() => go(sectionDataRoute(sm))} data-outline-live-open>
          <ArrowUpRight />
          {t("在编辑器里看")}
        </Button>
        {ed.editable && (
          <Button variant="ghost" size="sm" disabled={saving} onClick={() => void save()} title={t("把每段的上线数据记成本体里的「数据洞察」，后续企划的诉求设计、构成能直接引用")} data-outline-live-save>
            <BookmarkPlus />
            {t("存回本体")}
          </Button>
        )}
      </span>
      {/* 口径直接写出来（触屏、读屏都看得到），不只放在悬停提示里 */}
      <p className="m-0 w-full pb-1 text-micro text-ink-3" data-outline-live-defs>
        {t("曝光：打开页面的人里有多少看到了这一块；停留：看到的人在这一块平均停留多久。数字和编辑器的区块数据层同一份。")}
      </p>
    </div>
  );
}

function Board({ sections, metrics }: { sections: OutlineSection[]; metrics: PlanSectionMetrics | null }) {
  const ed = usePlanEditor();
  const { editable } = ed;
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [deleting, setDeleting] = useState<string | null>(null);
  // 拖拽：只有把手可拖（卡片里的文字照常能选），拖影是整张卡
  const [dragging, setDraggingState] = useState<number | null>(null);
  // dragover 在 dragstart 之后立刻连发，读 state 会是旧值：同时记在 ref 里
  const dragRef = useRef<number | null>(null);
  const setDragging = (v: number | null) => {
    dragRef.current = v;
    setDraggingState(v);
  };
  const [over, setOver] = useState<number | null>(null);
  // 键盘重排：拿起 → 方向键移动（先在界面上预览）→ 空格 / 回车放下（写一笔）/ Esc 取消
  const [grab, setGrab] = useState<{ name: string; order: string[] } | null>(null);
  const [announce, setAnnounce] = useState("");
  const handles = useRef(new Map<string, HTMLDivElement>());
  const focusName = useRef<string | null>(null);
  useEffect(() => {
    if (!focusName.current) return;
    handles.current.get(focusName.current)?.focus();
    focusName.current = null;
  });

  const shown = useMemo(() => (grab ? grab.order.map((n) => sections.find((s) => s.name === n)!).filter(Boolean) : sections), [grab, sections]);
  const reorder = (from: number, to: number) => {
    if (from === to) return;
    const name = sections[from]?.name;
    focusName.current = name ?? null;
    void ed.edit((d) => ({ outline: { ...d.outline, sections: moveSection(d.outline.sections, from, to) } }));
  };
  const remove = async (name: string) => {
    // 线框里同名的那块一起删（线框与构成逐块对应）
    const ok = await ed.edit((d) => removeSectionPatch(d, name));
    if (ok) toast.success(t("已删掉「{name}」", { name }), { action: { label: t("撤回"), onClick: () => void ed.undo() } });
  };
  const deletingHasWf = !!deleting && ed.record.draft.wireframe.sections.some((w) => w.name === deleting);
  const add = () => {
    const name = uniqueSectionName(sections, t("新区块"));
    focusName.current = name;
    void ed.edit((d) => ({ outline: { ...d.outline, sections: [...d.outline.sections, { name, purpose: "product", bullets: [], copy: { headline: "", description: "" } }] } }));
  };

  const onHandleKey = (e: KeyboardEvent<HTMLDivElement>, i: number, name: string) => {
    if (!editable) return;
    if (!grab) {
      if (e.key === " " || e.key === "Enter") {
        e.preventDefault();
        setGrab({ name, order: sections.map((s) => s.name) });
        setAnnounce(t("已拿起「{name}」（第 {n} 块）。用上下方向键移动，空格放下，Esc 取消。", { name, n: i + 1 }));
      } else if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        e.preventDefault();
        reorder(i, e.key === "ArrowUp" ? Math.max(0, i - 1) : Math.min(sections.length - 1, i + 1));
      }
      return;
    }
    const at = grab.order.indexOf(grab.name);
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      const to = e.key === "ArrowUp" ? Math.max(0, at - 1) : Math.min(grab.order.length - 1, at + 1);
      focusName.current = grab.name;
      setGrab({ ...grab, order: moveSection(grab.order, at, to) });
      setAnnounce(t("「{name}」移到第 {n} 块", { name: grab.name, n: to + 1 }));
    } else if (e.key === " " || e.key === "Enter") {
      e.preventDefault();
      const from = sections.findIndex((s) => s.name === grab.name);
      setGrab(null);
      setAnnounce(t("已放下「{name}」，在第 {n} 块", { name: grab.name, n: at + 1 }));
      reorder(from, at);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setGrab(null);
      setAnnounce(t("已取消移动"));
    }
  };
  const onDragOver = (e: DragEvent<HTMLLIElement>, i: number) => {
    if (dragRef.current === null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const r = e.currentTarget.getBoundingClientRect();
    setOver(e.clientY < r.top + r.height / 2 ? i : i + 1);
  };
  const onDrop = (e: DragEvent<HTMLLIElement>, i: number) => {
    e.preventDefault();
    const from = dragRef.current;
    const r = e.currentTarget.getBoundingClientRect();
    const at = e.clientY < r.top + r.height / 2 ? i : i + 1;
    if (from !== null) {
      const to = at > from ? at - 1 : at;
      reorder(from, Math.max(0, Math.min(sections.length - 1, to)));
    }
    setDragging(null);
    setOver(null);
  };

  return (
    <div className="flex flex-col gap-2">
      <p role="status" aria-live="assertive" className="sr-only">
        {announce}
      </p>
      <ol className="m-0 flex list-none flex-col p-0" data-outline-board onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOver(null)}>
        {shown.map((s, i) => {
          const open = !collapsed.has(s.name);
          return (
            <li
              key={s.name}
              id={sectionIdOf(s.name)}
              onDragOver={(e) => onDragOver(e, i)}
              onDrop={(e) => onDrop(e, i)}
              className="relative py-1.5"
              data-outline-section={s.name}
            >
              {over === i && dragging !== null && dragging !== i && dragging !== i - 1 && <span aria-hidden className="absolute inset-x-0 top-0 h-0.5 rounded-full bg-ink" />}
              {over === i + 1 && i === shown.length - 1 && dragging !== null && dragging !== i && <span aria-hidden className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-ink" />}
              <SectionCard
                section={s}
                live={metrics ? { sm: metrics, view: sectionMetricView(metrics, s.name) } : null}
                index={i}
                count={shown.length}
                open={open}
                grabbed={grab?.name === s.name}
                dragging={dragging === i}
                onToggle={() =>
                  setCollapsed((c) => {
                    const n = new Set(c);
                    if (n.has(s.name)) n.delete(s.name);
                    else n.add(s.name);
                    return n;
                  })
                }
                handle={
                  editable ? (
                    // 原生拖拽在 <button> 上起不来（Chrome 不从表单控件开始拖），把手用可聚焦的 div + role=button
                    <div
                      role="button"
                      tabIndex={0}
                      ref={(el) => {
                        if (el) handles.current.set(s.name, el);
                        else handles.current.delete(s.name);
                      }}
                      aria-label={t("调整「{name}」的位置：空格拿起，方向键移动", { name: s.name })}
                      aria-pressed={grab?.name === s.name}
                      draggable
                      onDragStart={(e) => {
                        setDragging(i);
                        e.dataTransfer.effectAllowed = "move";
                        e.dataTransfer.setData("text/plain", s.name);
                        const card = e.currentTarget.closest("li");
                        if (card) e.dataTransfer.setDragImage(card, 24, 20);
                      }}
                      onDragEnd={() => (setDragging(null), setOver(null))}
                      onKeyDown={(e) => onHandleKey(e, i, s.name)}
                      onBlur={() => grab?.name === s.name && (setGrab(null), setAnnounce(t("已取消移动")))}
                      className="relative hit-area flex size-6 cursor-grab items-center justify-center rounded-xs text-ink-4 outline-none hover:bg-hover hover:text-ink-2 focus-visible:shadow-focus active:cursor-grabbing"
                      data-section-handle
                    >
                      <GripVertical className="size-4" />
                    </div>
                  ) : null
                }
                onMove={(to) => reorder(i, to)}
                onDelete={() => setDeleting(s.name)}
              />
            </li>
          );
        })}
      </ol>
      {editable && (
        <Button variant="secondary" size="sm" className="self-start" onClick={add} data-outline-add>
          <Plus />
          {t("添加区块")}
        </Button>
      )}
      <ConfirmDialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title={t("删掉这一块？")}
        description={deletingHasWf ? t("删掉「{name}」（线框里对应的那块也一起删）。删了可以撤回（⌘Z）。", { name: deleting ?? "" }) : t("删掉「{name}」。删了可以撤回（⌘Z）。", { name: deleting ?? "" })}
        onConfirm={async () => {
          const n = deleting!;
          await remove(n);
        }}
      />
    </div>
  );
}

function SectionCard({
  section: s,
  live,
  index,
  count,
  open,
  grabbed,
  dragging,
  onToggle,
  handle,
  onMove,
  onDelete,
}: {
  section: OutlineSection;
  /** 页面上线后这一段对应区块的数字（对不上区块时 view 为 null） */
  live: { sm: PlanSectionMetrics; view: ReturnType<typeof sectionMetricView> } | null;
  index: number;
  count: number;
  open: boolean;
  grabbed: boolean;
  dragging: boolean;
  onToggle: () => void;
  handle: ReactNode;
  onMove: (to: number) => void;
  onDelete: () => void;
}) {
  const ed = usePlanEditor();
  const { editable } = ed;
  const [extra, setExtra] = useState<Set<CopyField>>(new Set());
  const base = `/outline/sections/${index}`;
  const role = PURPOSE_LABEL[s.purpose];
  const fields = COPY_FIELDS.filter((f) => f === "headline" || f === "description" || s.copy[f] || extra.has(f));
  const missing = COPY_FIELDS.filter((f) => !fields.includes(f));
  const setPurpose = (p: SectionPurpose) => void ed.edit((d) => ({ outline: { ...d.outline, sections: d.outline.sections.map((x) => (x.name === s.name ? { ...x, purpose: p } : x)) } }));
  return (
    <article
      className={cn("group/card flex min-w-0 flex-col rounded-lg border bg-surface transition-shadow duration-fast", grabbed ? "border-accent-ink shadow-pop" : "border-border-soft", dragging && "opacity-50")}
      aria-label={t("第 {n} 块：{name}", { n: index + 1, name: s.name })}
    >
      <header className="flex min-w-0 items-start gap-2 p-3 pb-2">
        <div className="flex shrink-0 items-center gap-1 pt-0.5">
          {handle}
          <span className="w-6 text-center font-serif text-heading text-ink-3 tabular-nums">{String(index + 1).padStart(2, "0")}</span>
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            {editable ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button type="button" className="relative hit-area flex items-center gap-1 rounded-full bg-accent-soft px-2 py-0.5 text-micro font-medium text-accent-ink outline-none hover:bg-accent-soft/70 focus-visible:shadow-focus" aria-label={t("角色：{role}（点了换）", { role: role.label() })} data-section-purpose>
                    {role.label()}
                    <ChevronDown className="size-3" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="max-h-80 w-64 overflow-y-auto">
                  <DropdownMenuLabel>{t("这一块的角色")}</DropdownMenuLabel>
                  {SECTION_PURPOSES.map((p) => (
                    <DropdownMenuItem key={p} onSelect={() => setPurpose(p)} className={cn(p === s.purpose && "font-medium")}>
                      <span className="flex min-w-0 flex-col">
                        <span>{PURPOSE_LABEL[p].label()}</span>
                        <span className="text-micro text-ink-3">{PURPOSE_LABEL[p].desc()}</span>
                      </span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <span className="rounded-full bg-accent-soft px-2 py-0.5 text-micro font-medium text-accent-ink" title={role.desc()}>
                {role.label()}
              </span>
            )}
            {live?.view && (
              // 上线数据：和角色同一行（标题独占下一行，窄屏也不挤标题）；点了去编辑器数据层并定位到这一块
              <button
                type="button"
                onClick={() => go(sectionDataRoute(live.sm, live.view!.blockId))}
                aria-label={live.view.label}
                title={live.view.label}
                className="relative hit-area inline-flex min-w-0 max-w-full items-center gap-1 rounded-full border border-border-soft bg-surface px-2 py-0.5 text-micro text-ink-2 tabular-nums outline-none hover:bg-hover hover:text-ink focus-visible:shadow-focus"
                data-section-metric={live.view.blockId}
              >
                <ChartNoAxesColumn aria-hidden className="size-3 shrink-0 text-ink-3" />
                <span className="truncate">{live.view.text}</span>
                {live.view.note && <span className="shrink-0 text-warn-fg">· {live.view.note}</span>}
              </button>
            )}
          </div>
          <div className="text-heading font-medium text-ink">
            <InlineText path={`${base}/name`} act="outline" value={s.name} label={t("区块名")} rewritable={false} />
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {editable && (
            <>
              <Button variant="ghost" size="icon-sm" aria-label={t("上移「{name}」", { name: s.name })} disabled={index === 0} onClick={() => onMove(index - 1)} data-section-up>
                <ArrowUp />
              </Button>
              <Button variant="ghost" size="icon-sm" aria-label={t("下移「{name}」", { name: s.name })} disabled={index === count - 1} onClick={() => onMove(index + 1)} data-section-down>
                <ArrowDown />
              </Button>
            </>
          )}
          <Button variant="ghost" size="icon-sm" aria-expanded={open} aria-label={open ? t("收起「{name}」", { name: s.name }) : t("展开「{name}」", { name: s.name })} onClick={onToggle} data-section-toggle>
            {open ? <ChevronDown /> : <ChevronRight />}
          </Button>
          {editable && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label={t("「{name}」的更多操作", { name: s.name })} data-section-more>
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuItem onSelect={() => ed.openRefine({ kind: "section", name: s.name }, t("重新生成「{name}」", { name: s.name }))} data-section-regenerate>
                  <RotateCw />
                  {t("重新生成这一块…")}
                </DropdownMenuItem>
                {missing.length > 0 && <DropdownMenuSeparator />}
                {missing.map((f) => (
                  <DropdownMenuItem key={f} onSelect={() => setExtra((x) => new Set(x).add(f))}>
                    <Pencil />
                    {t("加「{field}」", { field: COPY_FIELD_LABEL[f]() })}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onSelect={onDelete} data-section-delete>
                  <Trash2 />
                  {t("删除这一块")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </header>
      {open ? (
        <div className="grid gap-4 px-3 pb-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] md:pl-[4.25rem]">
          <ul className="m-0 flex list-none flex-col gap-2 p-0" aria-label={t("要点")}>
            {s.bullets.length === 0 && <li className="text-caption text-ink-4">{t("还没有要点")}</li>}
            {s.bullets.map((b, j) => (
              <li key={j} className="flex min-w-0 flex-col gap-0.5">
                <span className="text-micro text-ink-3">{b.bullet || BULLET_HINT[j]?.() || t("要点")}</span>
                {b.point !== undefined && <InlineText path={`${base}/bullets/${j}/point`} act="outline" value={b.point} label={t("「{name}」的要点结论", { name: s.name })} scopeTitle={s.name} className="text-ui font-medium text-ink" />}
                <InlineText path={`${base}/bullets/${j}/details`} act="outline" value={b.details} label={b.bullet || t("要点")} scopeTitle={s.name} className="text-caption text-ink-2" />
              </li>
            ))}
          </ul>
          <div className="flex min-w-0 flex-col gap-2 rounded-md bg-surface-2 p-3" data-section-copy>
            <span className="text-micro text-ink-3">{t("页面文案（完稿，线框原样使用）")}</span>
            {fields.map((f) => (
              <div key={f} className="flex min-w-0 flex-col">
                <span className="text-micro text-ink-4">{COPY_FIELD_LABEL[f]()}</span>
                <InlineText path={`${base}/copy/${f}`} act="outline" value={s.copy[f] ?? ""} label={t("「{name}」的{field}", { name: s.name, field: COPY_FIELD_LABEL[f]() })} scopeTitle={s.name} className={cn(f === "headline" ? "text-ui font-medium text-ink" : f === "cta" ? "text-ui text-accent-ink" : "text-caption text-ink-2")} />
              </div>
            ))}
          </div>
        </div>
      ) : (
        <p className="m-0 truncate px-3 pb-3 text-caption text-ink-3 md:pl-[4.25rem]">{s.copy.headline}</p>
      )}
    </article>
  );
}

// ── 差异审阅 ─────────────────────────────────────────────────────────

/** 区块的对照带（诉求假设与受众分析在 01 里原位对照；「n 处改动」与全部接受 / 拒绝算上它们） */
function ReviewBoard({ rows, picked, onPick, editable, review }: { rows: ReviewRow[]; picked: ReadonlySet<string>; onPick: (id: string, on: boolean) => void; editable: boolean; review: (id: string, op: CardReview["op"], before?: ReactNode) => CardReview }) {
  const changed = rows.filter((r) => r.kind !== "same");
  const accepted = changed.filter((r) => "id" in r && picked.has(r.id)).length;
  const setAll = (on: boolean) => changed.forEach((r) => "id" in r && onPick(r.id, on));
  return (
    <div className="flex flex-col gap-3" data-outline-review>
      <div className="flex flex-wrap items-center gap-2 rounded-md bg-accent-soft/50 px-3 py-2">
        <span className="min-w-0 flex-1 text-caption text-ink-2">
          {t("这是 AI 的构成提案：{n} 处改动，已勾上 {m} 处。勾上 = 接受，取消勾 = 拒绝；接受一部分时，以现在的构成为底只换上勾上的。", { n: changed.length, m: accepted })}
        </span>
        {editable && (
          <span className="flex shrink-0 gap-1">
            <Button variant="ghost" size="sm" onClick={() => setAll(true)} disabled={accepted === changed.length} data-review-accept-all>
              {t("全部勾上")}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setAll(false)} disabled={accepted === 0} data-review-reject-all>
              {t("全部取消")}
            </Button>
          </span>
        )}
      </div>
      {accepted === 0 && editable && <p className="m-0 text-caption text-warn-fg">{t("一项都不勾等于不要这份提案：在顶上点「丢弃」。")}</p>}
      <ol className="m-0 flex list-none flex-col gap-2 p-0">
        {rows
          .filter((r) => r.kind !== "storyline" && r.kind !== "audience")
          .map((r, i) => (
            <li key={r.kind === "same" ? `same:${r.section.name}` : r.id + i}>
              <ReviewRowView row={r} review={review} />
            </li>
          ))}
      </ol>
    </div>
  );
}

function SectionBody({ s }: { s: OutlineSection }) {
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
        {s.bullets.map((b, j) => (
          <li key={j} className="flex min-w-0 flex-col">
            <span className="text-micro text-ink-3">{b.bullet || BULLET_HINT[j]?.()}</span>
            {b.point && <span className="text-ui font-medium text-ink">{b.point}</span>}
            <span className="text-caption whitespace-pre-wrap text-ink-2">{b.details}</span>
          </li>
        ))}
      </ul>
      <div className="flex min-w-0 flex-col gap-1.5 rounded-md bg-surface-2 p-3">
        {COPY_FIELDS.filter((f) => s.copy[f]).map((f) => (
          <div key={f} className="flex min-w-0 flex-col">
            <span className="text-micro text-ink-4">{COPY_FIELD_LABEL[f]()}</span>
            <span className={cn("whitespace-pre-wrap break-words", f === "headline" ? "text-ui font-medium text-ink" : "text-caption text-ink-2")}>{s.copy[f]}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function sectionTitle(s: OutlineSection) {
  return (
    <span className="flex flex-wrap items-center gap-2">
      <span className="rounded-full bg-accent-soft px-2 py-0.5 text-micro font-medium text-accent-ink">{PURPOSE_LABEL[s.purpose].label()}</span>
      {s.name}
    </span>
  );
}

function AudienceView({ list }: { list: AudienceGroup[] }) {
  if (!list.length) return <p className="m-0 text-caption text-ink-4">—</p>;
  return (
    <div className="grid gap-2 md:grid-cols-2">
      {list.map((g, i) => (
        <div key={i} className="flex min-w-0 flex-col gap-1">
          <span className="text-ui font-medium text-ink">{g.name}</span>
          {g.analysis.map((p, j) => (
            <span key={j} className="text-caption text-ink-2">
              <span className="text-ink-3">{p.bullet}{t("plan-sentence::：")}</span>
              {p.details}
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}

function ReviewRowView({ row: r, review }: { row: ReviewRow; review: (id: string, op: CardReview["op"], before?: ReactNode) => CardReview }) {
  if (r.kind === "same")
    return (
      <div className="flex items-center gap-2 rounded-md border border-dashed border-border-soft px-3 py-2 text-caption text-ink-3" data-review-row="same">
        <span className="truncate">{r.section.name}</span>
        <span className="shrink-0 text-micro">{t("没变")}</span>
      </div>
    );
  if (r.kind === "storyline")
    return (
      <CardFrame title={t("诉求假设")} review={review(r.id, r.before ? "replace" : "add", r.before ? <p className="m-0 text-ui whitespace-pre-wrap text-ink">{r.before}</p> : undefined)} testId="review-storyline">
        <p className="m-0 text-ui whitespace-pre-wrap text-ink">{r.after || "—"}</p>
      </CardFrame>
    );
  if (r.kind === "audience")
    return (
      <CardFrame title={t("受众分析")} review={review(r.id, r.before.length ? (r.after.length ? "replace" : "remove") : "add", r.before.length ? <AudienceView list={r.before} /> : undefined)} testId="review-audience">
        <AudienceView list={r.after.length ? r.after : r.before} />
      </CardFrame>
    );
  if (r.kind === "order")
    return (
      <CardFrame title={t("区块顺序")} review={review(r.id, "order")} testId="review-order">
        <div className="grid gap-2 text-caption md:grid-cols-2">
          <div>
            <p className="m-0 mb-1 text-micro text-ink-3">{t("现在")}</p>
            <ol className="m-0 pl-5 text-ink-2">
              {r.before.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ol>
          </div>
          <div>
            <p className="m-0 mb-1 text-micro text-ink-3">{t("提案")}</p>
            <ol className="m-0 pl-5 text-ink">
              {r.after.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ol>
          </div>
        </div>
      </CardFrame>
    );
  if (r.kind === "insert")
    return (
      <CardFrame title={sectionTitle(r.after)} review={review(r.id, "add")} testId={`review-${r.after.name}`}>
        <SectionBody s={r.after} />
      </CardFrame>
    );
  if (r.kind === "delete")
    return (
      <CardFrame title={sectionTitle(r.before)} review={review(r.id, "remove")} testId={`review-${r.before.name}`}>
        <SectionBody s={r.before} />
      </CardFrame>
    );
  return (
    <CardFrame title={sectionTitle(r.after)} review={review(r.id, "replace", <SectionBody s={r.before} />)} testId={`review-${r.after.name}`}>
      <SectionBody s={r.after} />
    </CardFrame>
  );
}

