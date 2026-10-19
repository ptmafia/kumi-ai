import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, ArrowRight } from "lucide-react";
import type { BodyProps } from "./props";
import { StatusPill } from "@/components/StatusPill";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import { getPointer, setPointer } from "../../../../shared/cards/values";
import { CHANGE_FIELD_LABEL, CHANGE_SECTION_HINT, type ChangeGroupView, type ChangeItem, type OntologyChangesData, type OwnerPreview, type SegmentPreview } from "../../../../shared/ontology/changes";
import { readKnobs, writeKnobs } from "../../../../shared/ontology/readable";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PERIOD_OPTIONS } from "@/features/ontology/metricsModel";
import type { CompareView } from "../../../../shared/ontology/compare";
import { CompareLine, useCompare } from "@/features/ontology/CompareLine";
import { SayMsg } from "@/features/ontology/parts";
import { msgSay } from "@/features/ontology/readable";
import { useCardEnv } from "../CardImage";
import { autoAppliedLine, countsLine, evidenceParts, itemPills, itemTitle, markOf, measureText, rowSide, rowValue, sectionTitle, settingSide, ownerAssignLine, ownerUnmatchedLine, segmentHitLine, segmentUsageLine, sentenceWithKnobs, skippedOf, toggleAutoDimensions, toggleSkip, untitledConstraint } from "./ontologyChangesModel";
import { PROPERTY_TYPE_LABEL } from "@/features/ontology/model";
import { isDefaultCoreName } from "../../../../shared/ontology/core-titles.ts";
import { segmentCount } from "@/features/ontology/api";

const MARK_TONE = { added: "ok", changed: "info", removed: "err" } as const;
const MARK_TEXT = { added: () => t("diff::新增"), changed: () => t("diff::修改"), removed: () => t("diff::删除") };
/** 每组先显示这么多条，其余收起 */
const FOLD = 6;

/** 卡片正文（结果卡、评审页、本体页）：只读 */
export function OntologyChangesBody({ card }: BodyProps<"ontology_changes">) {
  // 评审页（只读）：口径 / 动作分组下多一行变更前后（P1 E2，读当前草稿的比较）；会话里的结果卡不读
  const env = useCardEnv();
  const wants = !!env.readOnly && card.data.groups.some((g) => g.section === "metric" || g.section === "action");
  const [compare] = useCompare(wants ? card.data.ontologyId : null);
  return <OntologyChangesView data={card.data} compare={compare} />;
}

/**
 * 本体变更清单（计划 M2-5，设计 §3.8）：按组（口径、身份、划分、动作、结构、AI 指令、设置）列出增 / 改 / 删，
 * 每条有前后对比、依据（画像 / 覆盖率 / 周报列 / 预览数字），标「必须评审」「会自动应用」「需要所有者同意」与评审结论。
 * 确认卡上（args + onArgs）：每条可以取消勾选（参数 skip）；editing 时名称和业务说明可以改（修改后执行）。
 */
export function OntologyChangesView({
  data,
  args,
  editing,
  onArgs,
  actions,
  compare,
}: {
  data: OntologyChangesData;
  args?: Record<string, unknown>;
  editing?: boolean;
  onArgs?: (next: Record<string, unknown>) => void;
  actions?: (i: ChangeItem) => ReactNode;
  /** 变更前后（P1 E2）：口径 / 动作分组（第一个）标题下多一行 */
  compare?: CompareView | null;
}) {
  const saved = !!data.saved;
  const compareAt = compare?.needed ? data.groups.find((g) => g.section === "metric" || g.section === "action")?.section : undefined;
  const autoApplied = !!data.saved?.autoApplied;
  const skipped = skippedOf(args);
  return (
    <div data-ontology-changes className="flex min-w-0 flex-col gap-3">
      {/* 改公共本体：卡头先写清会影响所有场景（稳定性 S3：场景搭建顺带改公共本体，用户没意识到） */}
      {data.layer === "core" && !!data.affectsScenarios && !saved && (
        <p role="note" className="m-0 rounded-md bg-warn-surface px-3 py-2 text-caption break-words text-warn-fg">
          {t("改的是公共本体：会影响所有场景（{n} 个）", { n: data.affectsScenarios })}
        </p>
      )}
      <p className="m-0 text-caption break-words text-ink-3">{countsLine(data.counts, { saved })}</p>
      {autoApplied && <p className="m-0 text-caption break-words text-ok-fg">{autoAppliedLine(data.saved!.autoApplied!.v, data.counts)}</p>}
      {data.segments?.map((p) => <SegmentBlock key={p.name} p={p} ontologyId={data.ontologyId} args={args} editing={editing} onArgs={onArgs} />)}
      {data.owners?.map((p) => <OwnerBlock key={p.type} p={p} />)}
      {data.groups.map((g) => (
        <Group key={g.section} g={g} saved={saved} autoApplied={autoApplied} args={args} editing={editing} onArgs={onArgs} skipped={skipped} actions={actions} compare={g.section === compareAt ? compare : null} />
      ))}
      {!!data.heldCore?.titles.length && (
        <p className="m-0 text-caption break-words text-ink-3">
          {t("另有 {n} 条改的是公共本体（{titles}），会影响所有场景，没放进这张卡：要改时会单独请你确认", { n: data.heldCore.titles.length, titles: data.heldCore.titles.join("、") })}
        </p>
      )}
      {data.split && (
        <section aria-label={t("拆出的公共本体变更")} className="flex min-w-0 flex-col gap-2 rounded-md border border-border-soft bg-surface-2 p-3">
          <p className="m-0 text-caption break-words text-ink-2">
            {/* 公共本体的名字就是默认名时不再拼在词后面（走查 11 G6：「公共本体「公共本体」」） */}
            {isDefaultCoreName(data.split.coreName)
              ? t("这些改的是公共本体，已拆成公共本体变更：写进公共本体的草稿，需要公共本体的管理者评审和发布")
              : t("这些改的是公共本体「{name}」，已拆成公共本体变更：写进公共本体的草稿，需要公共本体的管理者评审和发布", { name: data.split.coreName })}
          </p>
          {data.split.groups.map((g) => (
            <Group key={g.section} g={g} saved={saved} autoApplied={false} args={args} editing={editing} onArgs={onArgs} skipped={skipped} actions={actions} />
          ))}
        </section>
      )}
    </div>
  );
}

/**
 * 卡上改了分群的门槛、期间：停手半秒后按新条件试算命中人数（同一个计数接口带上条件，走查 11 严重 4）。
 * 没改过返回 null；算着返回 pending；算不出来返回 failed（照旧显示改之前的数并标出来）。
 */
function useSegmentRecount(ontologyId: string | undefined, p: SegmentPreview, where: string | undefined, window: string | undefined, changed: boolean) {
  const key = changed && ontologyId && p.on && where ? JSON.stringify([where, window ?? null]) : "";
  const [state, setState] = useState<{ key: string; hit?: Pick<SegmentPreview, "count" | "truncated" | "sample">; failed?: true } | null>(null);
  useEffect(() => {
    if (!key) return;
    let live = true;
    const timer = setTimeout(() => {
      segmentCount(ontologyId!, p.name, { on: p.on!, where: where!, ...(window ? { window } : {}), title: p.title })
        .then((r) => live && setState({ key, hit: { count: r.count, truncated: r.truncated, sample: r.sample.map((x) => x.title) } }))
        .catch(() => live && setState({ key, failed: true }));
    }, 500);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- key 就是条件本身
  }, [key]);
  if (!key) return null;
  return state?.key === key ? state : { key, pending: true as const };
}

/**
 * 分群（P1 N1）：新增的写「现在命中谁」（总数与前几个）；改 / 删的写有几条自动规则、几个应用在用它（没人用时不出现）。
 * 修改时阈值、期间可以改（写回参数里的条件与 window）；改过之后按新条件当场重算命中数，算不出来时才标「按改之前的条件」。
 */
function SegmentBlock({ p, ontologyId, args, editing, onArgs }: { p: SegmentPreview; ontologyId?: string; args?: Record<string, unknown>; editing?: boolean; onArgs?: (next: Record<string, unknown>) => void }) {
  const hit = p.op === "add" ? segmentHitLine(p) : segmentUsageLine(p);
  const wherePtr = p.arg !== undefined ? `/changes/${p.arg}/value/where` : null;
  const windowPtr = p.arg !== undefined ? `/changes/${p.arg}/value/window` : null;
  const curWhere = wherePtr && args ? (getPointer(args, wherePtr) as string | undefined) : undefined;
  const curWindow = (windowPtr && args ? (getPointer(args, windowPtr) as string | undefined) : undefined) ?? p.window;
  const values = p.where && p.knobs?.length && curWhere !== undefined ? readKnobs(p.where, p.knobs, curWhere) : null;
  const changed = (curWhere !== undefined && curWhere !== p.where) || (p.window !== undefined && curWindow !== p.window);
  const recount = useSegmentRecount(ontologyId, p, curWhere ?? p.where, curWindow, p.op === "add" && changed);
  const hitText = !changed || !recount ? hit : "pending" in recount ? t("正在按改后的条件重算命中数……") : recount.hit ? segmentHitLine(recount.hit) : t("{hit}（按「改之前的条件」）", { hit });
  if (!hit && p.op !== "add") return null;
  const set = (ptr: string, v: string) => {
    if (!args || !onArgs) return;
    const next = structuredClone(args);
    setPointer(next, ptr, v);
    onArgs(next);
  };
  return (
    <section data-segment-preview={p.name} aria-label={t("分群「{name}」", { name: p.title })} className="flex min-w-0 flex-col gap-1.5 rounded-md border border-border-soft bg-surface-2 p-3">
      <p className="m-0 text-ui break-words text-ink">
        <span data-user-content className="font-semibold">{p.title}</span>
        {t("segment-card::：")}
        <SayMsg m={values && p.knobs ? sentenceWithKnobs(p.sentence, p.knobs.map((k) => k.value), values) : p.sentence} />
      </p>
      {hit && (
        <p data-segment-hit className={cn("m-0 text-caption break-words", p.error && !(recount && "hit" in recount && recount.hit) ? "text-warn-fg" : "text-ink-2")} aria-live="polite">
          {hitText}
        </p>
      )}
      {editing && p.op === "add" && wherePtr && (
        <div className="flex min-w-0 flex-wrap items-end gap-2">
          {values &&
            p.knobs!.map((k, i) => (
              <label key={k.pos} className="flex min-w-0 flex-col gap-0.5 text-caption text-ink-3">
                <SayMsg m={k.label} />
                <Input
                  type="number"
                  className="w-28"
                  aria-label={t("「{name}」的阈值", { name: msgSay(k.label) })}
                  value={String(values[i])}
                  onChange={(e) => set(wherePtr, writeKnobs(p.where!, p.knobs!, values.map((v, j) => (j === i ? Number(e.target.value) : v))))}
                />
              </label>
            ))}
          {p.window && windowPtr && (
            <label className="flex min-w-0 flex-col gap-0.5 text-caption text-ink-3">
              <span>{t("期间")}</span>
              <Select value={curWindow} onValueChange={(v) => set(windowPtr, v)}>
                <SelectTrigger size="sm" className="w-36" aria-label={t("期间")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PERIOD_OPTIONS.map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * 负责人（P1 N2）：改完以后负责人怎么定（几句）、新规则会归给谁（「名称以 JP_ 开头的 12 个广告活动 → 负责人 Yuki」与前几个）、
 * 已经有负责人所以不变的个数、负责人会变的对象。删除负责人时只写会变的对象。
 */
function OwnerBlock({ p }: { p: OwnerPreview }) {
  return (
    <section data-owner-preview={p.type} aria-label={t("「{type}」的负责人", { type: p.typeTitle })} className="flex min-w-0 flex-col gap-1.5 rounded-md border border-border-soft bg-surface-2 p-3">
      <p className="m-0 text-ui font-semibold break-words text-ink">
        {t("「{type}」的负责人", { type: p.typeTitle })}
      </p>
      {p.rules.map((r, i) => (
        <div key={i} className="flex min-w-0 flex-col gap-0.5">
          <p className="m-0 text-ui break-words text-ink">
            <SayMsg m={r.sentence} />
          </p>
          {r.sample.length > 0 && (
            <p className="m-0 text-caption break-words text-ink-2" data-user-content>
              {r.count > r.sample.length ? t("{names}……", { names: r.sample.join(t("、")) }) : r.sample.join(t("、"))}
            </p>
          )}
        </div>
      ))}
      {p.kept > 0 && <p className="m-0 text-caption break-words text-ink-3">{t("另有 {n} 个已经有负责人（手动指定或跟着所属的对象），不变", { n: p.kept })}</p>}
      {!p.error && ownerAssignLine(p) && (
        <p data-owner-assign className="m-0 text-caption break-words text-ink-2">
          {ownerAssignLine(p)}
        </p>
      )}
      {!p.error && ownerUnmatchedLine(p) && (
        <p data-owner-unmatched className="m-0 text-caption break-words text-warn-fg">
          {ownerUnmatchedLine(p)}
        </p>
      )}
      {!p.rules.length && p.lines.length > 0 && (
        <ul className="m-0 flex list-disc flex-col gap-0.5 pl-5 text-ui text-ink-2">
          {p.lines.map((l, i) => (
            <li key={i} className="break-words">
              <SayMsg m={l} />
            </li>
          ))}
        </ul>
      )}
      {p.error ? (
        <p className="m-0 text-caption break-words text-warn-fg">{t("现在算不了：{reason}", { reason: msgSay(p.error) })}</p>
      ) : !p.rules.length && p.changed > 0 ? (
        <p className="m-0 text-caption break-words text-ink-2">
          {t("{n} 个对象的负责人会变：", { n: p.changed })}
          {p.changedSample.map((m, i) => (
            <span key={i}>
              {i > 0 && t("、")}
              <SayMsg m={m} />
            </span>
          ))}
          {p.changed > p.changedSample.length && t("{names}……", { names: "" })}
        </p>
      ) : null}
      {p.truncated && <p className="m-0 text-caption text-ink-3">{t("只看了前 1,000 个")}</p>}
    </section>
  );
}

function Group({ g, saved, autoApplied, args, editing, onArgs, skipped, actions, compare }: { g: ChangeGroupView; saved: boolean; autoApplied: boolean; args?: Record<string, unknown>; editing?: boolean; onArgs?: (next: Record<string, unknown>) => void; skipped: Set<number>; actions?: (i: ChangeItem) => ReactNode; compare?: CompareView | null }) {
  const [open, setOpen] = useState(false);
  const shown = open ? g.items : g.items.slice(0, FOLD);
  return (
    <section aria-label={sectionTitle(g.section)} data-change-group={g.section} className="flex min-w-0 flex-col gap-1.5">
      <h4 className="m-0 flex flex-wrap items-baseline gap-x-2 text-ui font-semibold text-ink">
        {sectionTitle(g.section)} <span className="text-caption font-normal tabular-nums text-ink-3">{g.items.length}</span>
        <span className="text-caption font-normal break-words text-ink-3">{t(CHANGE_SECTION_HINT[g.section])}</span>
      </h4>
      {compare && <CompareLine view={compare} />}
      <ul className="m-0 flex list-none flex-col p-0">
        {shown.map((i) => (
          <Item key={i.id} i={i} saved={saved} autoApplied={autoApplied} args={args} editing={editing} onArgs={onArgs} skipped={i.arg !== undefined && skipped.has(i.arg)} actions={actions} />
        ))}
      </ul>
      {g.items.length > FOLD && (
        <Button variant="link" size="sm" className="self-start" onClick={() => setOpen(!open)}>
          {open ? t("收起") : t("再显示 {n} 条", { n: g.items.length - FOLD })}
        </Button>
      )}
    </section>
  );
}

function Item({ i, saved, autoApplied, args, editing, onArgs, skipped, actions }: { i: ChangeItem; saved: boolean; autoApplied: boolean; args?: Record<string, unknown>; editing?: boolean; onArgs?: (next: Record<string, unknown>) => void; skipped: boolean; actions?: (i: ChangeItem) => ReactNode }) {
  const [tech, setTech] = useState(false);
  const mark = markOf(i.op);
  const pills = itemPills(i, { saved, autoApplied });
  const ev = evidenceParts(i.evidence);
  const title = i.edit?.title && args ? (getPointer(args, i.edit.title) as string | undefined) : undefined;
  // 服务端补写的说明（自动写的草稿、按提议补的）不在参数里：显示和修改都从这一条的「业务说明」行取
  const descRow = i.rows.find((r) => r.field === CHANGE_FIELD_LABEL.description && !r.tech);
  const desc = i.edit?.description && args ? ((getPointer(args, i.edit.description) as string | undefined) ?? (i.autoDescribed && descRow ? rowValue(descRow.after) : undefined)) : undefined;
  const set = (ptr: string, v: string) => {
    if (!args || !onArgs) return;
    const next = structuredClone(args);
    setPointer(next, ptr, v);
    onArgs(next);
  };
  // 名称、业务说明按参数里的当前值显示（确认卡上改过的）；正在改的时候由输入框代替
  const live = (r: ChangeItem["rows"][number]) => (r.field === CHANGE_FIELD_LABEL.title && title !== undefined ? { ...r, after: title } : r.field === CHANGE_FIELD_LABEL.description && desc !== undefined ? { ...r, after: desc } : r);
  const editingField = (r: ChangeItem["rows"][number]) => editing && !skipped && ((r.field === CHANGE_FIELD_LABEL.title && !!i.edit?.title) || (r.field === CHANGE_FIELD_LABEL.description && !!i.edit?.description));
  const techRows = i.rows.filter((r) => r.tech);
  const canSkip = !!onArgs && i.arg !== undefined;
  const label = itemTitle(i, title);
  // 新增的说明：标题就是说明的原文，下面不再把同一句话写一遍（M2-9 逐页阅读）
  const business = i.rows
    .filter((r) => !r.tech && !editingField(r))
    .map(live)
    .filter((r) => !(i.op === "add" && label.endsWith(rowValue(r.after))));
  // 验证规则没有名字：给一个就地起名的入口（不用先点底部的「修改」）
  const [naming, setNaming] = useState(false);
  const untitled = untitledConstraint(i, title) && !!i.edit?.title && !!onArgs && !editing && !skipped;
  return (
    // 计算方式（度量）归在用它的指标下面：缩进、不画分隔线（走查 12「度量」）
    <li data-change-item={i.id} data-change-under={i.under} data-skipped={skipped || undefined} className={cn("flex min-w-0 gap-2 border-b border-divider py-2 last:border-b-0", i.under && "ml-6 border-l border-l-divider pl-3", skipped && "opacity-60")}>
      {canSkip && <Checkbox className="mt-0.5" checked={!skipped} aria-label={t("保存「{name}」", { name: label })} onCheckedChange={() => onArgs!(toggleSkip(args!, i.arg!))} />}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <StatusPill tone={MARK_TONE[mark]} icon={null} className="shrink-0">
            {MARK_TEXT[mark]()}
          </StatusPill>
          <span data-user-content className={cn("min-w-0 break-words text-ui text-ink", skipped && "line-through")}>
            {label}
          </span>
          {pills.map((p) => (
            <StatusPill key={p.key} tone={p.tone} icon={null} className="shrink-0" title={p.hint}>
              {p.text}
            </StatusPill>
          ))}
          {actions?.(i)}
          {untitled && !naming && (
            <button type="button" data-name-constraint className="relative hit-area text-caption text-accent-ink underline-offset-2 hover:underline" onClick={() => setNaming(true)}>
              {t("起个名字")}
            </button>
          )}
        </div>
        {naming && !editing && !skipped && i.edit?.title && (
          <Input autoFocus={naming} aria-label={t("「{name}」的名称", { name: label })} placeholder={t("例如：费用不能是负数")} value={title ?? ""} onChange={(e) => set(i.edit!.title!, e.target.value)} />
        )}
        {i.autoDimensions?.length ? (() => {
          // 取消与否以确认卡上的参数为准（点了之后马上反映，不用等服务端重算）
          const offNow = args && i.arg !== undefined ? (Array.isArray(args.noAutoDimensions) ? (args.noAutoDimensions as number[]).includes(i.arg) : false) : i.autoDimensions.some((d) => d.off);
          return (
          <p className="m-0 flex min-w-0 flex-wrap items-center gap-x-1.5 text-caption text-ink-2">
            <span className="break-words">
              {i.autoDimensions.map((d) => (offNow ? t("不自动加按「{name}」拆", { name: d.title }) : t("已自动加上按「{name}」拆", { name: d.title }))).join(t("；"))}
            </span>
            {onArgs && args && i.arg !== undefined && !skipped && (
              <button type="button" className="relative hit-area text-caption text-accent-ink underline-offset-2 hover:underline" onClick={() => onArgs(toggleAutoDimensions(args, i.arg!))}>
                {offNow ? t("恢复") : t("取消")}
              </button>
            )}
          </p>
          );
        })() : null}
        {i.autoDescribed && !skipped && <p data-auto-described className="m-0 text-caption break-words text-ink-3">{t("说明是按定义自动写的草稿，点「修改」可以写得更贴切")}</p>}
        {i.review?.verdict === "reject" && i.review.comment && <p className="m-0 text-caption break-words whitespace-pre-wrap text-err-fg">{t("退回意见：{comment}", { comment: i.review.comment })}</p>}
        {editing && !skipped && (i.edit?.title || i.edit?.description) && (
          <div className="flex min-w-0 flex-col gap-1.5">
            {/* 两个框都写上看得见的标签（P1 营销人员通读：两个框填着同样的字，分不清哪个是名称） */}
            {i.edit?.title && (
              <label className="flex min-w-0 flex-col gap-0.5 text-caption text-ink-3">
                {t("名称")}
                <Input aria-label={t("「{name}」的名称", { name: i.title })} value={title ?? ""} onChange={(e) => set(i.edit!.title!, e.target.value)} />
              </label>
            )}
            {i.edit?.description && (
              <label className="flex min-w-0 flex-col gap-0.5 text-caption text-ink-3">
                {t("业务说明")}
                <Textarea rows={2} aria-label={t("「{name}」的业务说明", { name: i.title })} value={desc ?? ""} onChange={(e) => set(i.edit!.description!, e.target.value)} />
              </label>
            )}
          </div>
        )}
        {desc !== undefined && i.op === "add" ? (
          !editing && 
          <p className="m-0 text-caption break-words text-ink-2">{desc}</p>
        ) : (
          business.length > 0 && (
            <dl className="m-0 flex min-w-0 flex-col gap-0.5">
              {business.map((r) => (
                <div key={r.field} className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-caption">
                  <dt className="text-ink-3">{t(r.field)}</dt>
                  <dd className="m-0 flex min-w-0 flex-wrap items-baseline gap-x-1.5 break-words text-ink-2">
                    {i.setting ? (
                      <>
                        <span data-user-content className="text-ink-3 line-through">{settingSide(i, "before")}</span>
                        <ArrowRight aria-hidden className="size-3 shrink-0 self-center text-ink-4" />
                        <span data-user-content>{settingSide(i, "after")}</span>
                      </>
                    ) : i.op === "update" ? (
                      <>
                        <span data-user-content className="text-ink-3 line-through">{rowSide(r, "before")}</span>
                        <ArrowRight aria-hidden className="size-3 shrink-0 self-center text-ink-4" />
                        <span data-user-content>{rowSide(r, "after")}</span>
                      </>
                    ) : (
                      <span data-user-content>{rowSide(r, i.op === "remove" ? "before" : "after")}</span>
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          )
        )}
        {i.setting?.impact && (
          <p data-change-setting-impact className="m-0 flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-caption">
            <span className="text-ink-3">{t("影响")}</span>
            <span className={cn("break-words", i.setting.unchanged ? "text-ink-2" : "text-warn-fg")}>{t(i.setting.impact)}</span>
          </p>
        )}
        {i.detail?.formula && (
          <p data-change-formula className="m-0 flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-caption">
            <span className="text-ink-3">{t("口径")}</span>
            <SayMsg m={i.detail.formula} className="break-words text-ink-2" />
          </p>
        )}
        {i.kind === "measure" && !i.under && i.usedBy?.length ? (
          <p data-change-used-by className="m-0 text-caption break-words text-ink-3">
            {t("用于{metrics}", { metrics: i.usedBy.map((u) => t("「{name}」", { name: u.title })).join(t("、")) })}
          </p>
        ) : null}
        {i.detail?.measure && (
          <div data-change-measure className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-caption">
            <span className="text-ink-3">{t("算法")}</span>
            {i.op === "update" ? (
              <>
                <span data-user-content className="text-ink-3 line-through">{measureText(i.detail.measure.before)}</span>
                <ArrowRight aria-hidden className="size-3 shrink-0 self-center text-ink-4" />
                <span data-user-content className="text-ink-2">{measureText(i.detail.measure.after)}</span>
              </>
            ) : (
              <span data-user-content className="text-ink-2">{measureText(i.op === "remove" ? i.detail.measure.before : i.detail.measure.after)}</span>
            )}
          </div>
        )}
        {i.detail?.properties && (
          <div data-change-properties className="flex min-w-0 flex-col gap-0.5 text-caption">
            <span className="text-ink-3">{t("属性（{n} 个）", { n: i.detail.properties.length })}</span>
            <ul className="m-0 flex list-none flex-wrap gap-x-3 gap-y-0.5 p-0 text-ink-2">
              {i.detail.properties.map((p, k) => (
                <li key={k} className="min-w-0 break-words">
                  <span data-user-content>{p.title}</span>
                  <span className="text-ink-3">
                    {" "}
                    {[PROPERTY_TYPE_LABEL[p.type] ?? p.type, p.key ? t("主键") : "", p.pii ? t("个人信息") : ""].filter(Boolean).join(t("、"))}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {(ev.length > 0 || i.reason) && (
          <p data-change-evidence className="m-0 flex flex-wrap gap-x-2 text-caption break-words text-ink-3">
            {i.reason && (
              <span>
                {t("理由")} <span data-user-content className="text-ink-2">{i.reason}</span>
              </span>
            )}
            {ev.map((p) => (
              <span key={p.label || p.value}>
                {p.label && `${p.label} `}
                <span data-user-content className="text-ink-2">{p.value}</span>
              </span>
            ))}
          </p>
        )}
        {techRows.length > 0 && (
          <div className="flex min-w-0 flex-col">
            <Button variant="ghost" size="sm" className="self-start" aria-expanded={tech} onClick={() => setTech(!tech)}>
              {tech ? <ChevronDown /> : <ChevronRight />}
              {t("技术细节（{n} 项）", { n: techRows.length })}
            </Button>
            {tech && (
              <dl className="m-0 flex min-w-0 flex-col gap-0.5 rounded-md bg-surface-2 px-2 py-1.5 font-mono text-caption">
                {techRows.map((r) => (
                  <div key={r.field} className="flex min-w-0 flex-wrap gap-x-1.5 break-all">
                    <dt className="text-ink-3">{r.field}</dt>
                    <dd className="m-0 text-ink-2">{i.op === "update" ? `${rowValue(r.before)} → ${rowValue(r.after)}` : rowValue(i.op === "remove" ? r.before : r.after)}</dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
        )}
      </div>
    </li>
  );
}
