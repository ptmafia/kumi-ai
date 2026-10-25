import { lazy, Suspense, useContext, useEffect, useId, useMemo, useState, type ComponentType } from "react";
import { AlertTriangle, BadgeCheck, Bookmark, BookmarkCheck, CircleDashed, ClipboardList, ExternalLink, MoreHorizontal } from "lucide-react";
import { isReviewableCard, isServerReviewCard } from "../../../shared/reviews";
import type { CardActionState } from "../../../shared/card-action";
import type { CardAction, CardDetails, CardSourceInfo, CardType, ChannelWarning } from "../../../shared/cards/types";
import type { BodyProps } from "./bodies/props";
import { KpiBody } from "./bodies/Kpi";
import { TableBody } from "./bodies/Table";
import { ChartBody } from "./bodies/ChartBody";
import { CompareBody } from "./bodies/Compare";
import { ChecklistBody } from "./bodies/Checklist";
import { TimelineBody } from "./bodies/Timeline";
import { DiffBody } from "./bodies/Diff";
import { MetaAdBody } from "./bodies/MetaAd";
import { GoogleAdBody } from "./bodies/GoogleAd";
import { EmailBody } from "./bodies/Email";
import { ChannelPostBody } from "./bodies/ChannelPost";
import { OntologyChangesBody } from "./bodies/OntologyChanges";
import { OntologyActionBody } from "./bodies/OntologyAction";
import { useCardEnv } from "./CardImage";
import { warningText } from "./warnings";
import { go } from "@/app/useRoute";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { NameDialog } from "@/components/NameDialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { joinList, t } from "@/lib/i18n";
import { metricDrawerTarget, sourceHint, sourceLabel, sourceNotes, supersededNote, trustMark, uniqueSources, type MetricDrawerTarget } from "./sources";
import { anyIncomplete, narrowSources, shortDate, supersededSources, syncingSources } from "./explain";
import { SyncSupersededContext } from "./syncSuperseded";
import { tidyLongDecimals } from "./format";
import { ExplainPanel } from "./ExplainPanel";
import { checkBasisOnce, useBasisConfirmed } from "./basisState";
import { CardCellGapsContext, CardGapsContext, gapLine, gapsOf } from "./gaps";
import { cn } from "@/lib/utils";

/** 「来源：」里的本体指标出处点开只读的指标抽屉（按需加载本体界面） */
const SourceMetricDrawer = lazy(() => import("@/features/ontology/SourceMetricDrawer").then((m) => ({ default: m.SourceMetricDrawer })));

/** 卡片注册表的第一半：show_card 的 type → 正文组件（另一半是工具名 → 卡片，见 registry.tsx） */
export const CARD_BODIES: { [K in CardType]: ComponentType<BodyProps<K>> } = {
  kpi: KpiBody,
  table: TableBody,
  chart: ChartBody,
  compare: CompareBody,
  checklist: ChecklistBody,
  timeline: TimelineBody,
  diff: DiffBody,
  meta_ad: MetaAdBody,
  google_ad: GoogleAdBody,
  email: EmailBody,
  channel_post: ChannelPostBody,
  ontology_changes: OntologyChangesBody,
  ontology_action: OntologyActionBody,
};

/** 服务端生成的卡片：标题、按钮文字按当前界面语言 */
export function localizeServerCard(card: CardDetails["card"]): CardDetails["card"] {
  if (card.type === "ontology_action") {
    const d = card.data as { title?: string; objectTitle?: string };
    if (!d.title) return card;
    return { ...card, title: d.objectTitle ? t("{action}「{object}」", { action: d.title, object: d.objectTitle }) : d.title };
  }
  if (card.type !== "ontology_changes") return card;
  const d = card.data as { ontologyName?: string };
  return { ...card, title: t("本体变更 · {name}", { name: d.ontologyName ?? "" }), actions: card.actions.map((a) => (a.kind === "review" ? { ...a, label: t("发起评审") } : a)) };
}

const NO_CELL_GAPS: Readonly<Record<string, "partial" | "missing">> = {};

/**
 * 表格有没核对上的格子时卡片顶上那句：整列都没有出处的列界面上藏起来了（全是空），要照实说「这一列没显示」，
 * 不能说「已在格子上标出」（真实复测 r2 q7：整列被去掉，顶上却写已在格子上标出）
 */
/**
 * 声明的对比期间（show_card 的 compare，语言无关设计 WP5，审计第 92、105 条）写成副标题的一段：「对比 10/5–10/11」。
 * 副标题里不再按文字认「对比 / vs」，对比说法只由这里按界面语言写
 */
export function compareText(compare: { from: string; to: string } | undefined): string | null {
  if (!compare) return null;
  const range = compare.from === compare.to ? shortDate(compare.from) : `${shortDate(compare.from)}–${shortDate(compare.to)}`;
  return t("对比 {range}", { range });
}

/** 副标题：模型写的那段 + 按声明写的对比 */
export function subtitleText(card: Pick<CardDetails["card"], "subtitle" | "compare">): string | null {
  const parts = [card.subtitle ? tidyLongDecimals(card.subtitle) : "", compareText(card.compare) ?? ""].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

export function partialNote(card: CardDetails["card"], unverified: readonly string[]): string {
  const d = card.data as { columns?: { key: string; label: string }[]; rows?: unknown[] };
  const n = Array.isArray(d.rows) ? d.rows.length : 0;
  const bad = new Set(unverified);
  const whole = n ? (d.columns ?? []).filter((c) => d.rows!.every((_, i) => bad.has(`data/rows/${i}/${c.key}`))) : [];
  // 整列没有出处：格子全空时这一列界面上不显示；格子里有数（直接写的、算出来的）时照样显示、带标记——说法要和实际显示一致（真实复测 r10 q10）
  const empty = (v: unknown) => v === null || v === undefined || v === "";
  const hidden = whole.filter((c) => (d.rows as Record<string, unknown>[]).every((r) => empty(r?.[c.key])));
  const marked = whole.filter((c) => !hidden.includes(c));
  const rest = unverified.filter((p) => !whole.some((c) => p.endsWith(`/${c.key}`)));
  const parts = [
    ...(hidden.length ? [t("「{columns}」这一列的数字都没有找到出处，没有显示", { columns: joinList(hidden.map((c) => c.label)) })] : []),
    ...(marked.length ? [t("「{columns}」这一列的数字都没有找到出处，已在格子上标出", { columns: joinList(marked.map((c) => c.label)) })] : []),
    ...(rest.length ? [t("有 {n} 个数字没有找到出处，已在格子上标出", { n: rest.length })] : []),
  ];
  return parts.join(t("；"));
}

export function warnLookup(warnings: ChannelWarning[]) {
  const by = new Map(warnings.map((w) => [w.path, w]));
  return (path: string) => by.get(path);
}

export type CardViewProps = {
  details: CardDetails;
  /** reply 按钮：把卡片上的状态连同按钮发给 Agent；返回是否发出去了 */
  onAction?: (actionId: string, state: CardActionState) => Promise<boolean>;
  /** 存进资产库（save 按钮与 ⋯ 菜单；name 是用户起的名字）；已经存过时不带名字，打开那份资产；undefined 时不显示 */
  onSave?: (name?: string) => void;
  saved?: boolean;
  /** 发起评审（review 按钮与 ⋯ 菜单，交互卡片 §6.2）：能评审的卡片、对会话有编辑权限、这张卡片没有进行中的评审时才给 */
  onRequestReview?: () => void;
  /** 这张卡回答的那句提问（会话里这一轮用户的原话）：「怎么算的」里给能编辑本体的人「答对了，存为基准问题」（T 可信与可控） */
  question?: string;
};

/**
 * 一张交互卡片（spec §3.4、§3.8）：统一外壳——标题、副标题、降级说明、正文、渠道提示、说明、出处、动作栏。
 * 卡片宽度 = 会话正文列宽，不横向滚动；长文本一律换行，只有带 title 的单行标签可以省略号。
 */
export function CardView({ details, onAction, onSave, saved, onRequestReview, question }: CardViewProps) {
  const env = useCardEnv();
  const { card: raw, verification } = details;
  // 服务端生成的卡片（本体变更清单）：标题与按钮按界面语言重写（存的是发起人语言的文字）
  const card = useMemo(() => localizeServerCard(raw), [raw]);
  const readOnly = !!env.readOnly || !onAction;
  // 表格：只把没找到出处的那几个格子标出来，整张卡片照常显示来源（真实模型走查 8：2 个格子没出处整张表就降级）；
  // 指标卡、图表的数字没对上时仍整张改成文字
  const partial = verification.status === "degraded" && card.type === "table";
  const degraded = verification.status === "degraded" && !partial;
  const unverified = useMemo(() => new Set(partial ? verification.unverified : []), [partial, verification.unverified]);
  const [state, setState] = useState<CardActionState>({});
  const [busy, setBusy] = useState<string | null>(null);
  // 存进资产库前先起名（默认卡片标题，可改；真实模型走查 #6）；存过的直接打开
  const [naming, setNaming] = useState(false);
  const save = () => (saved ? onSave?.() : setNaming(true));
  const Body = CARD_BODIES[card.type] as ComponentType<BodyProps>;
  const warnAt = useMemo(() => warnLookup(card.warnings), [card.warnings]);
  // 只能由服务端发起评审的卡片（本体动作：通过会执行）不在卡片上再发起
  const canReview = !!onRequestReview && isReviewableCard(card.type) && !isServerReviewCard(card.type);
  const actions = card.actions.filter((a) => (a.kind !== "review" || canReview) && (a.kind !== "reply" || !readOnly) && (a.kind !== "save" || !!onSave));
  const run = async (a: CardAction) => {
    if (a.kind === "save") return save();
    if (a.kind === "review") return onRequestReview?.();
    if (a.kind === "open" && a.target && "assetId" in a.target) return go({ name: "asset", assetId: a.target.assetId });
    if (a.kind !== "reply" || !onAction) return;
    setBusy(a.id);
    try {
      if (await onAction(a.id, state)) setState({});
    } finally {
      setBusy(null);
    }
  };
  // 出处按卡片实际引用的行收窄：没取全的提示、「怎么算的」按格子引用的那几行写（真实复测 r5 q8）
  const sources = useMemo(() => narrowSources(card.sources), [card.sources]);
  const showSources = !degraded && sources.length > 0;
  // 「怎么算的」（feat/trust-explain）：出处里有本体指标时，出处那一行加开关，默认收起，展开在卡片底部
  const canExplain = showSources && sources.some((s) => !!s.metric);
  const [explaining, setExplaining] = useState(false);
  const explainId = useId();
  // 没取全、没给数的日子：表格、图表里写「只取到一部分 / 没取到」，不显示成 0 或空白
  const gaps = useMemo(() => gapsOf(sources), [sources]);
  // 正文下面一行写是哪几天没给数（没取到的日子在结果里没有行，表格、图表上看不到，所以一定要写出来）
  const gapNote = degraded ? null : gapLine([...gaps.keys()], gaps);
  // 要先选择才能点的按钮：不可点的原因写成一行字（docs/ui-patterns.md「状态」），不只放在 title 里
  const pickFirst = actions.find((a) => a.requires === "selection" && !state.selected?.length);
  const pickHint = pickFirst ? t("先在卡片上选择，再点「{label}」", { label: pickFirst.label }) : null;
  // 有动作时动作栏吸在滚动区底部：长的对比卡片往下看时按钮一直在（与确认卡一致，真实模型走查 #5）
  const sticky = actions.length > 0;
  return (
    <section aria-label={card.title} data-card={card.type} data-card-actions={sticky ? "" : undefined} className="flex w-full min-w-0 flex-col rounded-lg border border-border-soft bg-surface">
      <header className="flex items-start gap-2 px-4 pt-3">
        <div data-content className="flex min-w-0 flex-1 flex-col">
          <h3 className="m-0 text-ui font-semibold break-words text-ink">{card.title}</h3>
          {subtitleText(card) && (
            <p data-user-content className="m-0 text-caption break-words text-ink-3">
              {subtitleText(card)}
            </p>
          )}
        </div>
        {(onSave || canReview) && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={t("卡片操作")}>
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {onSave && (
                <DropdownMenuItem onSelect={save}>
                  {saved ? <BookmarkCheck /> : <Bookmark />}
                  {saved ? t("查看存下来的卡片") : t("存到资产库")}
                </DropdownMenuItem>
              )}
              {canReview && (
                <DropdownMenuItem onSelect={() => onRequestReview?.()}>
                  <ClipboardList />
                  {t("发起评审")}
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </header>
      {partial && (
        <p role="note" className="mx-4 mt-2 mb-0 flex items-start gap-1.5 text-caption text-warn-fg">
          <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          {partialNote(card, verification.unverified)}
        </p>
      )}
      {degraded && (
        <p role="note" className="mx-4 mt-2 mb-0 flex items-start gap-1.5 rounded-md border border-warn-border bg-warn-surface px-3 py-1.5 text-caption text-warn-fg">
          <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          {t("这些数字没有找到出处，只按文字显示")}
        </p>
      )}
      {/* data-content：卡片的标题、正文、备注是模型写的内容，不套日文界面的词组断行（设计走查 C-06） */}
      <div data-content className="min-w-0 px-4 py-3">
        <CardGapsContext.Provider value={gaps}>
          <CardCellGapsContext.Provider value={card.gaps ?? NO_CELL_GAPS}>
            <Body card={card} degraded={degraded} unverified={unverified} state={state} setState={setState} readOnly={readOnly} warnAt={warnAt} />
          </CardCellGapsContext.Provider>
        </CardGapsContext.Provider>
        {gapNote && (
          <p data-card-gaps className="m-0 mt-2 flex items-start gap-1.5 text-caption break-words text-warn-fg">
            <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            {gapNote}
          </p>
        )}
      </div>
      {card.warnings.length > 0 && (
        <ul aria-label={t("渠道提示")} className="m-0 mx-4 mb-2 flex list-none flex-col gap-0.5 p-0">
          {card.warnings.map((w) => (
            <li key={w.path + w.rule} className="flex items-start gap-1.5 text-caption break-words text-warn-fg">
              <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              {warningText(w)}
            </li>
          ))}
        </ul>
      )}
      {card.note && (
        <p data-content className="m-0 px-4 pb-2 text-caption break-words text-ink-2">
          {tidyLongDecimals(card.note)}
        </p>
      )}
      {(showSources || actions.length > 0) && (
        <footer data-sticky-actions={sticky ? "" : undefined} className={cn("flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-divider px-4 py-2.5", sticky && "sticky bottom-0 rounded-b-lg bg-surface")}>
          {showSources && <Sources sources={sources} onOpen={env.onOpenStep} explain={canExplain ? { open: explaining, toggle: () => setExplaining((x) => !x), controls: explainId } : undefined} />}
          {pickHint && <p className="m-0 min-w-0 flex-1 basis-40 text-caption text-ink-3">{pickHint}</p>}
          {actions.length > 0 && (
            <div className={cn("flex flex-wrap items-center gap-2", !showSources && "ml-auto")}>
              {actions.map((a) => {
                const needsPick = a.requires === "selection" && !state.selected?.length;
                const primary = a.style === "primary";
                if (a.kind === "open" && a.target && "url" in a.target)
                  return (
                    <Button key={a.id} asChild variant={primary ? "primary" : "secondary"} size="sm">
                      <a href={a.target.url} target="_blank" rel="noopener noreferrer">
                        {a.label}
                        <ExternalLink />
                      </a>
                    </Button>
                  );
                return (
                  <Button
                    key={a.id}
                    variant={primary ? "primary" : "secondary"}
                    size="sm"
                    disabled={!!busy || needsPick}
                    onClick={() => void run(a)}
                  >
                    {busy === a.id && <Spinner aria-hidden />}
                    {a.kind === "save" && saved ? t("已存到资产库") : a.label}
                  </Button>
                );
              })}
            </div>
          )}
        </footer>
      )}
      {canExplain && explaining && <ExplainPanel id={explainId} sources={sources} onOpenStep={env.onOpenStep} question={readOnly ? undefined : question} />}
      {naming && (
        <NameDialog
          title={t("存到资产库")}
          initial={card.title}
          allowUnchanged
          confirm={t("保存")}
          failure={(error) => t("保存失败：{message}", { message: error })}
          onClose={() => setNaming(false)}
          onSubmit={async (name) => onSave?.(name)}
        />
      )}
    </section>
  );
}

/**
 * 来源行每个指标前面的认证标记（T 可信与可控，设计 §1.2）：小胶囊，和后面「平台口径 · 实时」那串字分开——
 * 已认证：绿底 + 勾 +「已认证」；默认口径：暖色虚线框 + 虚线圈 +「默认口径」。悬停与读屏是完整的一句（谁、何时认证 / 还没确认）。
 * 第一次出现时查一次默认口径的现状（确认前算的卡片也按确认人显示已认证、认证人是自己时写「你」）。
 */
export function TrustMarkView({ source }: { source: CardSourceInfo }) {
  useBasisConfirmed();
  const mark = trustMark(source);
  const has = !!source.metric && (!!source.metric.defaultBasis || !!source.metric.certified);
  useEffect(() => {
    if (has) void checkBasisOnce();
  }, [has]);
  if (!mark) return null;
  const Icon = mark.kind === "certified" ? BadgeCheck : CircleDashed;
  return (
    <span
      data-trust-mark={mark.kind}
      title={mark.title}
      className={cn(
        "mr-1 inline-flex items-center gap-0.5 rounded-full px-1.5 align-[0.05em] text-micro leading-5 font-medium whitespace-nowrap",
        mark.kind === "certified" ? "bg-ok-bg text-ok-fg" : "border border-dashed border-warn-border bg-warn-surface text-warn-fg",
      )}
    >
      <Icon aria-hidden className="size-3 shrink-0" />
      {mark.label}
      <span className="sr-only"> · {mark.title}</span>
    </span>
  );
}

/**
 * 「来源：A、B」：每个出处可以点，滚到会话里对应的步骤；本体指标的出处点开只读的指标抽屉看口径（抽屉里「查看步骤」再滚到步骤）。本体指标的出处按界面语言写口径「ROAS（平台口径）· 平台口径 v1 · 实时 · 含 Meta、Google Ads」，
 * 悬停看口径一句话；标了自有口径指标名却引用平台自报字段的出处加「平台口径」；结果被截断、含多个币种时下面另起一行提示。
 */
function Sources({ sources: given, onOpen, explain }: { sources: CardSourceInfo[]; onOpen?: (stepId: string) => void; explain?: { open: boolean; toggle: () => void; controls: string } }) {
  // 回填完以后，这张是更早给的部分结果：不再写「回填中」（复评 I5）
  const superseded = useContext(SyncSupersededContext) && given.some((s) => !!s.metric?.syncPartial?.backfilling);
  const sources = superseded ? supersededSources(given) : given;
  const [before, after] = t("来源：{sources}", { sources: "\u0000" }).split("\u0000");
  const sep = joinList(["", ""]);
  const notes = sourceNotes(sources);
  const hint = sourceHint(sources);
  const [metric, setMetric] = useState<(MetricDrawerTarget & { stepId: string }) | null>(null);
  // 数据没取全：出处这一行本身变成提醒色，不用展开也看得到（下面一行写取到多少）
  const incomplete = anyIncomplete(sources);
  return (
    <div className="flex min-w-0 flex-1 basis-48 flex-col gap-0.5">
      {/* 来源文字至少占 14rem，放不下时「怎么算的」换到下一行（窄屏日文「「計算方法」を閉じる」很长，挤得来源一字一行） */}
      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <p data-card-sources className={cn("m-0 min-w-0 flex-1 basis-56 text-caption break-words", incomplete ? "text-warn-fg" : "text-ink-3")}>
        {incomplete && <span className="font-semibold">{syncingSources(sources) ? t("sync::回填中") : t("没取全")} · </span>}
        {superseded && !incomplete && <span className="font-semibold">{t("早先的部分结果")} · </span>}
        {before}
        {uniqueSources(sources).map((s, i) => {
          const label = sourceLabel(s);
          const hint = s.metric?.summary;
          const target = metricDrawerTarget(s);
          const open = target ? () => setMetric({ ...target, stepId: s.stepId }) : onOpen ? () => onOpen(s.stepId) : null;
          return (
            <span key={s.stepId}>
              {i > 0 && sep}
              <TrustMarkView source={s} />
              {open ? (
                <button type="button" title={hint} onClick={open} data-card-source={target ? "metric" : "step"} className={cn("relative hit-area rounded-xs text-left underline decoration-border-strong underline-offset-2 outline-none focus-visible:shadow-focus", incomplete ? "text-warn-fg" : "text-ink-2 hover:text-ink")}>
                  {label}
                </button>
              ) : (
                <span title={hint} className="text-ink-2">
                  {label}
                </span>
              )}
            </span>
          );
        })}
        {after}
        {/* 期间含今天或昨天的实时数：来源行末尾一句灰字（乔布斯评审 P0-3，以前写在正文里） */}
        {hint && <span data-card-source-hint> · {hint}</span>}
      </p>
      {explain && (
        <button type="button" aria-expanded={explain.open} aria-controls={explain.controls} onClick={explain.toggle} data-card-explain-toggle className="relative hit-area shrink-0 rounded-xs text-caption whitespace-nowrap text-accent-ink outline-none hover:underline focus-visible:shadow-focus">
          {explain.open ? t("收起「怎么算的」") : t("怎么算的")}
        </button>
      )}
      </div>
      {supersededNote(sources) && <p className="m-0 text-caption break-words text-ink-3" data-sync-superseded>{supersededNote(sources)}</p>}
      {notes.map((n) => (
        <p key={n} className="m-0 flex items-start gap-1 text-caption break-words text-warn-fg">
          <AlertTriangle aria-hidden className="mt-0.5 size-3 shrink-0" />
          {n}
        </p>
      ))}
      {metric && (
        <Suspense fallback={null}>
          <SourceMetricDrawer target={metric} onClose={() => setMetric(null)} onOpenStep={onOpen ? () => onOpen(metric.stepId) : undefined} />
        </Suspense>
      )}
    </div>
  );
}
