import { useEffect, useState, type ReactNode } from "react";
import { Boxes, ChevronRight, Table2, Upload } from "lucide-react";
import { Drawer } from "@/components/Drawer";
import { EmptyState } from "@/components/EmptyState";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Cell } from "@/features/assets/TableParts";
import { joinList, locale, t } from "@/lib/i18n";
import { guidanceSentence } from "../../../../shared/ontology/guidance-sentence.ts";
import type { ObjectTypeDef, OntologyDef, PropertyDef, SegmentDef } from "../../../../shared/ontology/types.ts";
import type { ApiError } from "@/lib/apiClient";
import { liveQuery, queryObjects, segmentCount } from "../api";
import { typeDataStatus, type DataStatus, type StatusEnv } from "../dataStatus";
import { COUNT, KIND_LABEL, PII_LABEL, PROPERTY_TYPE_LABEL, relatedOf, scenarioTypeGroups, sourceFieldsOf, type DiffMarks } from "../model";
import { problemOf, type Problem } from "../metricsModel";
import { columnsOf, fullTypeName, objectTitle, rangeOf, typeNeedsRange } from "../objectsModel";
import { NextButton, ProblemNote } from "../ProblemNote";
import { Code, MarkPill, SectionHead, Say, TechDetails } from "../parts";
import { constraintText, linkEnds, linkSentence, metricFormula, segmentSentence, typeSentence } from "../readable";
import type { ObjectRow } from "../types";

export type Opened = { type: ObjectTypeDef; def: OntologyDef; core: boolean; extension: PropertyDef[] };

const SAMPLE_ROWS = 5;

/**
 * 对象类型页签（设计 §5.1 第 2 条；计划 §F.1 人可读性）：每个类型一行——名字、一句话（说明或「来自哪些平台 / 团队维护」）、数据状态。
 * 点开右侧抽屉：一句话、数据状态与下一步、3–5 条样例数据、属性、相关的关系 / 指标 / 验证规则 / 动作（都写成句子），
 * 标识、主键、来源字段这些放在底部的「技术细节」里。场景页分「本场景的」和「引用的公共类型」两组。
 */
export function TypesTab({
  layer,
  slug,
  draft,
  core,
  marks,
  canEdit,
  env,
  published,
  onStart,
  onImport,
  onViewObjects,
  onImportData,
  typeTitle,
  ontologyId,
}: {
  typeTitle: (name: string) => string;
  /** 本体 id（分群「现在 N 个」用；场景页里引用的公共类型按公共本体算） */
  ontologyId?: string;
  layer: "core" | "scenario";
  slug: string;
  draft: OntologyDef;
  /** 场景页：公共本体的已发布定义（取引用类型的标题与属性） */
  core: OntologyDef | null;
  marks: DiffMarks;
  canEdit: boolean;
  env: StatusEnv;
  /** 发布过（样例数据按已发布的定义读） */
  published: boolean;
  onStart: () => void;
  onImport: () => void;
  onViewObjects: (type: string, segment?: string) => void;
  /** 上传文件导入（全名）：团队维护、已发布、你能编辑的类型才有；不传就不显示 */
  onImportData?: (type: string) => void;
}) {
  const [opened, setOpened] = useState<Opened | null>(null);
  const groups = layer === "scenario" ? scenarioTypeGroups(draft, core) : null;
  const empty = !draft.types.length && !(groups?.referenced.length ?? 0);
  // 场景自己的类型可能已经存成全名（「slug.member」）：用 fullTypeName，不重复加前缀（走查 11 X3）
  const full = (o: Opened) => (o.core ? o.type.name : fullTypeName(layer, slug, o.type.name));
  if (empty)
    return (
      <EmptyState
        className="flex-none"
        icon={Boxes}
        title={t("还没有对象类型")}
        description={layer === "core" ? t("从平台数据包或模板开始最快。") : t("导入一份场景定义，或者在定义里引用公共本体的类型。")}
        action={canEdit ? <Button onClick={layer === "core" ? onStart : onImport}>{layer === "core" ? t("用营销起步模板开始") : t("导入定义")}</Button> : undefined}
      />
    );
  const statusOf = (ty: ObjectTypeDef, isCore: boolean) => typeDataStatus(ty, env, isCore ? ty.name : fullTypeName(layer, slug, ty.name));
  return (
    <div className="flex flex-col gap-6">
      {groups ? (
        <>
          <section className="flex flex-col gap-2">
            <SectionHead title={t("本场景的")} description={t("这个场景自己的对象类型。")} />
            {groups.own.length ? (
              <TypeList types={groups.own} marks={marks} statusOf={(ty) => statusOf(ty, false)} onOpen={(ty) => setOpened({ type: ty, def: draft, core: false, extension: [] })} />
            ) : (
              <p className="m-0 text-ui text-ink-3">{t("还没有本场景自己的对象类型。")}</p>
            )}
          </section>
          <section className="flex flex-col gap-2">
            <SectionHead title={t("引用的公共类型")} description={t("来自公共本体，只读；本场景可以给它们加扩展属性和关系。要改公共本体定义，在公共本体里改。")} />
            {groups.referenced.length ? (
              <ul className="m-0 flex list-none flex-col rounded-lg border border-border-soft bg-surface p-0">
                {groups.referenced.map((r) => (
                  <li key={r.name} className="border-b border-divider last:border-b-0">
                    <button
                      type="button"
                      disabled={!r.type}
                      onClick={() => r.type && core && setOpened({ type: r.type, def: core, core: true, extension: draft.extends?.[r.name]?.properties ?? [] })}
                      className="flex w-full items-center gap-3 px-4 py-3 text-left outline-none hover:bg-hover focus-visible:shadow-focus disabled:cursor-default disabled:hover:bg-transparent"
                    >
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="flex flex-wrap items-center gap-2">
                          <span data-user-content className="truncate text-ui font-medium text-ink">{r.type?.title ?? r.name}</span>
                          <StatusPill tone="neutral" icon={null}>
                            {t("公共")}
                          </StatusPill>
                          {r.type && <StatusBadge s={statusOf(r.type, true)} />}
                        </span>
                        <span className="text-caption text-ink-3">
                          {r.type ? <Say p={typeSentence(r.type)} /> : t("公共本体里还没有发布这个类型")}
                          {r.extension > 0 && " · "}
                          {r.extension > 0 && COUNT.extensionsAdded(r.extension)}
                        </span>
                      </span>
                      {r.type && <ChevronRight aria-hidden className="size-4 shrink-0 text-ink-3" />}
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="m-0 text-ui text-ink-3">{t("还没有引用公共本体的类型。")}</p>
            )}
          </section>
        </>
      ) : (
        <TypeList types={draft.types} marks={marks} statusOf={(ty) => statusOf(ty, false)} onOpen={(ty) => setOpened({ type: ty, def: draft, core: false, extension: [] })} />
      )}
      {opened && <TypeDrawer opened={opened} marks={opened.core ? null : marks} typeTitle={typeTitle} env={env} fullName={full(opened)} published={published} onClose={() => setOpened(null)} onViewObjects={onViewObjects} onImportData={onImportData} {...(ontologyId ? { ontology: opened.core ? "core" : ontologyId } : {})} />}
    </div>
  );
}

/** 数据状态的小标签（悬停看原因） */
export function StatusBadge({ s }: { s: DataStatus | null }) {
  if (!s) return null;
  return (
    <span data-ontology-data-status={s.key} className="inline-flex">
      <StatusPill tone={s.tone} icon={null} title={s.detail}>
        {s.label}
      </StatusPill>
    </span>
  );
}

function TypeList({ types, marks, statusOf, onOpen }: { types: ObjectTypeDef[]; marks: DiffMarks; statusOf: (ty: ObjectTypeDef) => DataStatus | null; onOpen: (t: ObjectTypeDef) => void }) {
  return (
    <ul aria-label={t("tab::对象类型")} className="m-0 flex list-none flex-col rounded-lg border border-border-soft bg-surface p-0">
      {types.map((ty) => (
        <li key={ty.name} className="border-b border-divider last:border-b-0">
          <button type="button" data-ontology-type={ty.name} onClick={() => onOpen(ty)} className="flex w-full items-center gap-3 px-4 py-3 text-left outline-none hover:bg-hover focus-visible:shadow-focus">
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="flex flex-wrap items-center gap-2">
                <span data-user-content className="min-w-0 truncate text-ui font-medium text-ink" title={ty.title || ty.name}>{ty.title || ty.name}</span>
                <StatusBadge s={statusOf(ty)} />
                <MarkPill mark={marks.types.get(ty.name)} />
              </span>
              <Say p={typeSentence(ty)} className="text-caption text-ink-3" />
              {!!ty.synonyms?.length && <span data-user-content className="truncate text-caption text-ink-3">{t("同义词：{names}", { names: joinList(ty.synonyms) })}</span>}
            </span>
            <ChevronRight aria-hidden className="size-4 shrink-0 text-ink-3" />
          </button>
        </li>
      ))}
    </ul>
  );
}

/** 类型抽屉：一句话、数据状态与下一步、样例数据、属性、相关（句子）；技术细节在底部（关系图点节点也打开它） */
export function TypeDrawer({
  opened,
  marks,
  typeTitle,
  env,
  fullName,
  published,
  onClose,
  onViewObjects,
  onImportData,
  ontology,
}: {
  opened: Opened;
  marks: DiffMarks | null;
  typeTitle: (name: string) => string;
  env: StatusEnv;
  /** 对象接口用的全名 */
  fullName: string;
  published: boolean;
  onClose: () => void;
  onViewObjects: (type: string, segment?: string) => void;
  /** 上传文件导入：团队维护、已发布、你能编辑的类型才给（场景页里引用的公共类型在公共本体里导入） */
  onImportData?: (type: string) => void;
  /** 本体 id 或 core：分群的「现在 N 个」按它算；不给就只写句子 */
  ontology?: string;
}) {
  const { type: ty, def } = opened;
  const canImport = !!onImportData && ty.origin === "native" && published && !opened.core;
  const rel = relatedOf(def, ty.name);
  // 挂在这个类型上的说明（P1 E3：取数时随结果给 Agent；有触发词的写明问到什么时提醒）
  const guidance = def.guidance.filter((g) => g.on === ty.name);
  // 圈这个类型的分群（P1 N1）：没有就不出现这一节
  const segments = (def.segments ?? []).filter((s) => s.on === ty.name);
  const props = ty.properties.filter((p) => !p.retired);
  const status = typeDataStatus(ty, env, fullName);
  return (
    <Drawer
      open
      onClose={onClose}
      width={640}
      eyebrow={opened.core ? t("公共本体 · 对象类型") : t("对象类型")}
      title={<span data-user-content>{ty.title || ty.name}</span>}
      description={<Say p={typeSentence(ty)} />}
      footerStart={
        <span className="flex flex-wrap gap-2">
          <Button variant="ghost" onClick={() => onViewObjects(ty.name)}>
            <Table2 />
            {t("查看对象")}
          </Button>
          {canImport && (
            <Button variant="ghost" onClick={() => onImportData!(fullName)} data-ontology-type-import={ty.name}>
              <Upload />
              {t("上传文件导入")}
            </Button>
          )}
        </span>
      }
      footer={
        <Button variant="secondary" onClick={onClose}>
          {t("关闭")}
        </Button>
      }
    >
      <div data-ontology-type-drawer={ty.name} className="flex flex-col gap-5">
        {status && (
          <div className="flex flex-wrap items-center gap-2 text-ui" data-ontology-type-status={status.key}>
            <StatusBadge s={status} />
            <span className="text-ink-2">{status.detail}</span>
            {status.next && <NextButton next={status.next} def={def} core={null} />}
            {status.key === "empty" && canImport && (
              <Button size="sm" variant="secondary" onClick={() => onImportData!(fullName)}>
                <Upload />
                {t("上传文件导入")}
              </Button>
            )}
          </div>
        )}

        <Samples ty={ty} fullName={fullName} published={published} def={def} />

        {segments.length > 0 && (
          <section className="flex flex-col gap-2" data-ontology-type-segments>
            <h3 className="m-0 text-ui font-semibold text-ink">{t("分群")}</h3>
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {segments.map((s) => (
                <SegmentRow key={s.name} s={s} def={def} ontology={ontology} onView={() => onViewObjects(ty.name, s.name)} />
              ))}
            </ul>
          </section>
        )}

        <section className="flex flex-col gap-2">
          <h3 className="m-0 text-ui font-semibold text-ink">{t("属性")}</h3>
          <Table containerClassName="rounded-lg border border-border-soft">
            <TableHeader>
              <TableRow>
                <TableHead>{t("名称")}</TableHead>
                <TableHead>{t("类型")}</TableHead>
                <TableHead>{t("备注")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {props.map((p) => (
                <PropRow key={p.name} p={p} mark={marks?.properties.get(`${ty.name}/${p.name}`)} />
              ))}
              {opened.extension.map((p) => (
                <PropRow key={`ext:${p.name}`} p={p} extension />
              ))}
            </TableBody>
          </Table>
        </section>

        {(rel.constraints.length > 0 || rel.links.length > 0 || rel.metrics.length > 0 || rel.actions.length > 0 || guidance.length > 0) && (
          <section className="flex flex-col gap-3" data-ontology-type-related>
            <h3 className="m-0 text-ui font-semibold text-ink">{t("相关")}</h3>
            {rel.links.length > 0 && (
              <Related title={t("关系")}>
                {rel.links.map((l) => {
                  const e = linkEnds(l, def, null, typeTitle);
                  return (
                    <li key={`l:${l.name}`}>
                      <Say p={linkSentence(l, e.from, e.to)} />
                    </li>
                  );
                })}
              </Related>
            )}
            {rel.metrics.length > 0 && (
              <Related title={t("指标")}>
                {rel.metrics.map((m) => (
                  <li key={`m:${m.name}`}>
                    <Say p={metricFormula(m, def, null)} />
                  </li>
                ))}
              </Related>
            )}
            {rel.constraints.length > 0 && (
              <Related title={t("验证规则")}>
                {rel.constraints.map((c) => {
                  const x = constraintText(c, def, null);
                  return (
                    <li key={`c:${c.name}`}>
                      <span data-user-content>{x.sentence}</span>
                      <span className="text-caption text-ink-3">
                        {" · "}
                        {x.consequence}
                      </span>
                    </li>
                  );
                })}
              </Related>
            )}
            {guidance.length > 0 && (
              <Related title={t("AI 指令")}>
                {guidance.map((g) => (
                  <li key={`g:${g.name}`} data-ontology-guidance={g.name}>
                    <span data-user-content>{g.text}</span>
                    <span className="text-caption text-ink-3">
                      {" · "}
                      <Say p={guidanceSentence(g, { type: typeTitle, metric: (n) => n }, locale())} />
                    </span>
                  </li>
                ))}
              </Related>
            )}
            {rel.actions.length > 0 && (
              <Related title={t("能做的动作")}>
                {rel.actions.map((a) => (
                  <li key={`a:${a.name}`}>
                    <span data-user-content>{a.title}</span>
                    {a.description && (
                      <span data-user-content className="text-caption text-ink-3">
                        {" · "}
                        {a.description}
                      </span>
                    )}
                  </li>
                ))}
              </Related>
            )}
          </section>
        )}

        <TechDetails
          rows={[
            { label: t("标识"), value: ty.name },
            { label: t("类别"), value: <span>{KIND_LABEL[ty.kind]}</span> },
            { label: t("主键"), value: ty.primaryKey.join(", ") },
            { label: t("时间属性"), value: ty.timeProperty ?? "" },
            { label: t("标题属性"), value: ty.titleProperty },
            { label: t("同义词"), value: ty.synonyms?.length ? <span data-user-content>{joinList(ty.synonyms)}</span> : "" },
          ]}
        >
          {!!ty.sources?.length && (
            <div className="flex flex-col gap-1">
              <span className="text-caption text-ink-3">{t("来源（集成 · 标准读动作）")}</span>
              <ul className="m-0 flex list-none flex-col gap-1 p-0 text-caption">
                {ty.sources.map((s) => (
                  <li key={s.id} className="flex flex-wrap items-center gap-1">
                    <Code>{s.integration}</Code>
                    <span aria-hidden>·</span>
                    <Code>{s.action}</Code>
                    {s.pack && <span className="text-ink-3">{t("平台数据包 {platform} v{version}", { platform: s.pack.platform, version: s.pack.version })}</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="flex flex-col gap-1">
            <span className="text-caption text-ink-3">{t("属性标识与来源字段")}</span>
            <ul className="m-0 flex list-none flex-col gap-1 p-0 text-caption" data-ontology-tech-props>
              {props.map((p) => {
                const fields = sourceFieldsOf(ty, p.name);
                return (
                  <li key={p.name} className="flex flex-wrap items-center gap-1">
                    <Code>{p.name}</Code>
                    {fields.length > 0 && <span aria-hidden>←</span>}
                    {fields.map((f) => (
                      <Code key={f}>{f}</Code>
                    ))}
                  </li>
                );
              })}
            </ul>
          </div>
        </TechDetails>
      </div>
    </Drawer>
  );
}

/** 分群一行：名字 + 句子；发布了的写「现在 N 个」和「查看」（跳到对象页签并带上这个分群） */
function SegmentRow({ s, def, ontology, onView }: { s: SegmentDef; def: OntologyDef; ontology?: string; onView: () => void }) {
  const [state, setState] = useState<{ count: number; truncated: boolean } | "unpublished" | "loading" | { error: string } | null>(ontology ? "loading" : null);
  useEffect(() => {
    if (!ontology) return;
    let alive = true;
    segmentCount(ontology, s.name).then(
      (r) => alive && setState({ count: r.count, truncated: r.truncated }),
      (e: ApiError) => alive && setState(e.code === "unknown_segment" ? "unpublished" : { error: e.message }),
    );
    return () => {
      alive = false;
    };
  }, [ontology, s.name]);
  return (
    <li data-ontology-segment={s.name} className="flex min-w-0 flex-col gap-1 rounded-md border border-border-soft p-2.5">
      <p className="m-0 text-ui break-words text-ink-2">
        <span data-user-content className="font-medium text-ink">
          {s.title}
        </span>
        {t("segment-card::：")}
        <span data-user-content>{segmentSentence(s, { def, core: null })}</span>
      </p>
      <div className="flex flex-wrap items-center gap-2 text-caption text-ink-3">
        {state === "loading" && <Skeleton className="h-4 w-16" />}
        {state === "unpublished" && <span>{t("发布后能看到现在有几个")}</span>}
        {state && typeof state === "object" && "error" in state && <span className="text-warn-fg">{t("现在算不了：{reason}", { reason: state.error })}</span>}
        {state && typeof state === "object" && "count" in state && (
          <>
            <span data-ontology-segment-count className="tabular-nums">
              {state.truncated ? t("现在至少 {n} 个", { n: state.count }) : t("现在 {n} 个", { n: state.count })}
            </span>
            <Button variant="link" size="sm" className="h-auto p-0" onClick={onView}>
              {t("查看")}
            </Button>
          </>
        )}
      </div>
    </li>
  );
}

function Related({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-caption text-ink-3">{title}</span>
      <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-ui text-ink-2">{children}</ul>
    </div>
  );
}

/**
 * 样例数据：3–5 条。来自集成的实时取（要日期的取最近 7 天），团队维护的读已存的；没发布、取不到时写原因和下一步。
 * 列：标题属性 + 最多 3 个有值的属性。
 */
function Samples({ ty, fullName, published, def }: { ty: ObjectTypeDef; fullName: string; published: boolean; def: OntologyDef }) {
  const [rows, setRows] = useState<ObjectRow[] | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const live = ty.origin === "source";
  const range = live && typeNeedsRange(ty) ? rangeOf("last_7_days") : null;
  useEffect(() => {
    if (!published) return;
    setRows(null);
    setProblem(null);
    (live ? liveQuery(fullName, { limit: SAMPLE_ROWS, ...(range ?? {}) }).then((r) => r.rows) : queryObjects(fullName, { limit: SAMPLE_ROWS }).then((r) => r.rows)).then(
      (r) => setRows(r.slice(0, SAMPLE_ROWS)),
      (e) => setProblem(problemOf(e as never)),
    );
  }, [fullName, published, live]); // eslint-disable-line react-hooks/exhaustive-deps
  const cols = columnsOf(ty).filter((c) => c.name !== ty.titleProperty && !ty.primaryKey.includes(c.name));
  const shown = rows ? cols.filter((c) => rows.some((r) => r[c.name] !== null && r[c.name] !== undefined && r[c.name] !== "")).slice(0, 3) : [];
  const title = columnsOf(ty).find((c) => c.name === ty.titleProperty);
  return (
    <section className="flex flex-col gap-2" data-ontology-samples>
      <div>
        <h3 className="m-0 text-ui font-semibold text-ink">{t("样例数据")}</h3>
        <p className="m-0 mt-0.5 text-caption text-ink-3">{!published ? t("发布后能看到实际数据。") : live ? (range ? t("实时取的最近 7 天里的前几条。") : t("实时取的前几条。")) : t("团队录入的前几条。")}</p>
      </div>
      {!published ? null : problem ? (
        <ProblemNote problems={[problem]} def={def} core={null} />
      ) : rows === null ? (
        <Skeleton className="h-24" />
      ) : !rows.length ? (
        <p className="m-0 text-ui text-ink-3">{live ? t("这段时间来源里没有数据。") : t("还没有数据：上传文件导入，或者在「对象」页签里新建。")}</p>
      ) : (
        <div data-ontology-sample-table>
          <Table containerClassName="rounded-lg border border-border-soft">
            <TableHeader>
              <TableRow>
                <TableHead data-user-content>{title?.title ?? t("名称")}</TableHead>
                {shown.map((c) => (
                  <TableHead key={c.name} data-user-content>
                    {c.title}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r._oid}>
                  <TableCell data-user-content className="max-w-48 truncate text-ink">
                    {objectTitle(ty, r)}
                  </TableCell>
                  {shown.map((c) => (
                    <TableCell key={c.name} data-user-content className="max-w-40 truncate text-ink-2">
                      <Cell col={c} value={r[c.name]} users={{}} />
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  );
}

function PropRow({ p, mark, extension }: { p: PropertyDef; mark?: ReturnType<DiffMarks["properties"]["get"]>; extension?: boolean }) {
  const flags = [p.required && t("必填"), p.unique && t("不能重复"), p.pii && p.pii !== "none" && PII_LABEL[p.pii], extension && t("本场景扩展")].filter(Boolean) as string[];
  return (
    <TableRow data-ontology-prop={p.name}>
      <TableCell className="align-top">
        <span className="flex flex-col gap-0.5">
          <span className="flex flex-wrap items-center gap-1.5">
            <span data-user-content className="text-ink">{p.title || p.name}</span>
            <MarkPill mark={mark} />
          </span>
          {p.description && (
            <span data-user-content className="text-caption text-ink-3">
              {p.description}
            </span>
          )}
        </span>
      </TableCell>
      <TableCell className="align-top whitespace-nowrap text-ink-2">{PROPERTY_TYPE_LABEL[p.type] ?? p.type}</TableCell>
      <TableCell className="align-top text-caption text-ink-2">{flags.join(" · ") || "—"}</TableCell>
    </TableRow>
  );
}
