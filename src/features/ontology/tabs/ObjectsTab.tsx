import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Boxes, Download, Plus, RefreshCw, Table2, Upload, X } from "lucide-react";
import { toast } from "sonner";
import { download } from "@/api";
import { EmptyState } from "@/components/EmptyState";
import { FilterChips } from "@/components/FilterChips";
import { StatusPill } from "@/components/StatusPill";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Cell, FilterPopover, TYPE_ICON } from "@/features/assets/TableParts";
import { OP_LABEL, alignRight, filterOpsOf, nextSort, sortParam, sortable, whereOf, type Condition, type SortState } from "@/features/assets/tableModel";
import { isPiiProperty } from "../../../../shared/ontology/pii.ts";
import { piiFilterOps } from "../objectsModel";
import { formatFullTime, formatListTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { OntologyDef } from "../../../../shared/ontology/types.ts";
import type { TableColumn } from "../../../../shared/tables.ts";
import { liveQuery, objectsCsvPath, queryObjects } from "../api";
import { problemOf, coverageNote, type Problem } from "../metricsModel";
import { ObjectDrawer } from "../ObjectDrawer";
import { ObjectForm } from "../ObjectForm";
import { browseTypes, columnsOf, liveScopeLabel, rangeOf, sortLocal, typeNeedsRange, typeSegments, type BrowseType, type RangePreset } from "../objectsModel";
import { segmentSentence } from "../readable";
import { UserText } from "../parts";
import { ONTOLOGY_DATA_EVENT } from "../importModel";
import { ProblemNote } from "../ProblemNote";
import { msg } from "../../../../shared/i18n/index.ts";
import type { LiveResult, ObjectRow, OntologyDetail, Person } from "../types";

const PAGE = 50;
/** 实时数据一次显示这么多行，「显示更多」再加 */
const LIVE_PAGE = 200;
/** 「分群」下拉里「不按分群」的值 */
const ALL_SEGMENTS = "__all__";

/**
 * 对象页签（设计 §5.1 第 7 条，计划 M1-10）：左侧选类型（窄屏是下拉），右侧表格——列头排序、筛选、翻页、导出 CSV（团队维护的）；
 * 来自集成的类型按实时查询（用你自己的凭据，最多 1,000 条，截断时提示缩小范围）。点一行打开对象抽屉：属性、出处、关系、版本、违反；
 * 团队维护的类型能新建、编辑、删除、添加关联（写入时检查验证规则）。地址带 ?type=&oid=，刷新、分享都回到同一个对象。
 */
export function ObjectsTab({
  detail,
  core,
  people,
  type,
  oid,
  segment,
  eq,
  onRoute,
  onGoTypes,
  onImportData,
  me,
}: {
  detail: OntologyDetail;
  core: OntologyDef | null;
  people: Person[];
  type?: string;
  oid?: string;
  /** 只看这个分群（分群名，P1 N1） */
  segment?: string;
  /** 打开时先加的筛选：[属性, 值]（等于） */
  eq?: [string, string];
  onRoute: (o: { type?: string; oid?: string; segment?: string }) => void;
  onGoTypes: () => void;
  /** 上传文件导入（全名）；不传就不显示 */
  onImportData?: (type: string) => void;
  /** 当前用户（「只看我负责的」） */
  me?: string;
}) {
  const layer = detail.data.layer;
  const slug = detail.data.slug;
  const types = useMemo(
    () =>
      browseTypes({
        layer,
        slug,
        draft: detail.data.draft,
        published: detail.data.published,
        core,
      }),
    [layer, slug, detail.data.draft, detail.data.published, core],
  );
  const selected = types.find((x) => x.name === type) ?? types[0];

  if (!types.length)
    return (
      <EmptyState
        className="flex-none"
        icon={Boxes}
        title={t("还没有对象类型")}
        description={t("先在「对象类型」里定义业务里有哪些东西，发布后这里按类型列出实际数据。")}
        action={
          <Button variant="secondary" onClick={onGoTypes}>
            {t("去对象类型")}
          </Button>
        }
      />
    );

  const native = types.filter((x) => x.type.origin === "native");
  const live = types.filter((x) => x.type.origin !== "native");
  const groups = [
    { key: "native", label: t("团队维护"), items: native },
    { key: "live", label: t("实时"), items: live },
  ].filter((g) => g.items.length);

  return (
    <div className="flex min-w-0 flex-col gap-3 md:flex-row md:items-start md:gap-6">
      {/* 宽屏：左侧类型列表；窄屏：下拉 */}
      <nav aria-label={t("对象类型")} className="hidden w-52 shrink-0 flex-col gap-3 md:flex">
        {groups.map((g) => (
          <div key={g.key} className="flex flex-col gap-0.5">
            <span className="px-2 text-micro text-ink-3">{g.label}</span>
            {g.items.map((x) => (
              <button
                key={x.name}
                type="button"
                data-ontology-object-type={x.name}
                aria-current={x.name === selected.name ? "true" : undefined}
                onClick={() => onRoute({ type: x.name })}
                className={cn(
                  "flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui text-ink-2 outline-none hover:bg-hover focus-visible:shadow-focus",
                  x.name === selected.name && "bg-hover font-medium text-ink",
                )}
              >
                <span data-user-content className="min-w-0 flex-1 truncate" title={x.title}>
                  {x.title}
                </span>
                {x.core && <span className="shrink-0 text-micro text-ink-3">{t("公共")}</span>}
              </button>
            ))}
          </div>
        ))}
      </nav>
      <div className="md:hidden">
        <Select value={selected.name} onValueChange={(v) => onRoute({ type: v })}>
          <SelectTrigger aria-label={t("对象类型")} title={selected.title} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {groups.map((g) => (
              <SelectGroup key={g.key}>
                <SelectLabel>{g.label}</SelectLabel>
                {g.items.map((x) => (
                  <SelectItem key={x.name} value={x.name}>
                    <span data-user-content>{x.title}</span>
                  </SelectItem>
                ))}
              </SelectGroup>
            ))}
          </SelectContent>
        </Select>
      </div>
      <TypeObjects key={selected.name} detail={detail} core={core} people={people} bt={selected} oid={oid} segment={segment} eq={eq} onRoute={onRoute} onImportData={onImportData} me={me} />
    </div>
  );
}

/** 一个类型的对象：工具条（筛选、日期、导出、新建）+ 表格 + 抽屉 */
function TypeObjects({
  detail,
  core,
  people,
  bt,
  oid,
  segment: segmentRaw,
  eq,
  onRoute: onRouteRaw,
  onImportData,
  me,
}: {
  detail: OntologyDetail;
  core: OntologyDef | null;
  people: Person[];
  bt: BrowseType;
  oid?: string;
  segment?: string;
  eq?: [string, string];
  onRoute: (o: { type?: string; oid?: string; segment?: string }) => void;
  onImportData?: (type: string) => void;
  me?: string;
}) {
  const ty = bt.type;
  const isNative = ty.origin === "native";
  // 分群（P1 N1）：这个类型有分群时筛选栏多一个下拉；选中的分群跟着地址走（打开、关上对象时保留）
  const segments = useMemo(() => typeSegments(bt, detail.data.published, core), [bt, detail.data.published, core]);
  const seg = segments.find((s) => s.name === segmentRaw) ?? null;
  const segment = seg?.name;
  const onRoute = (o: { type?: string; oid?: string; segment?: string }) => onRouteRaw({ ...o, ...(o.segment === undefined && segment && o.type === bt.name ? { segment } : {}) });
  const columns = useMemo(() => columnsOf(ty, bt.extension), [ty, bt.extension]);
  // 个人信息属性：只能按完整值筛选（等于 / 为空），不能排序（服务端同样拦，见 server/ontology/objects.ts 的 assertPiiQuery）
  const piiColumns = useMemo(() => new Set([...ty.properties, ...bt.extension].filter((p) => !p.retired && isPiiProperty(p)).map((p) => p.name)), [ty, bt.extension]);
  const scenario = bt.core && bt.extension.length ? detail.id : null;
  // 场景页里引用的公共类型：在公共本体里维护
  const canWrite = isNative && detail.canEdit && !bt.core;
  const [conds, setConds] = useState<Condition[]>(() => (eq && columns.some((c) => c.name === eq[0]) ? [{ column: eq[0], op: "eq", value: eq[1] }] : []));
  const [sort, setSort] = useState<SortState>(null);
  // 负责人（P1 N2）：类型有负责人时筛选栏多一个「只看我负责的」；表格里没有负责人这一列时补一列（只读）
  const hasOwner = !!ty.owner && !!me;
  const [scope, setScope] = useState<"all" | "mine">("all");
  const tableColumns = useMemo(() => (ty.owner && !columns.some((c) => c.name === "owner") ? [...columns, { name: "owner", title: t("负责人"), type: "user" } as TableColumn] : columns), [ty.owner, columns]);
  const where = useMemo(() => ({ ...whereOf(conds, columns), ...(hasOwner && scope === "mine" ? { owner: "me" } : {}) }), [conds, columns, hasOwner, scope]);
  const whereKey = JSON.stringify(where);
  const needsRange = !isNative && typeNeedsRange(ty);
  const [preset, setPreset] = useState<RangePreset>("last_7_days");
  const [custom, setCustom] = useState(() => rangeOf("last_7_days"));
  const range = needsRange ? (preset === "custom" ? custom : rangeOf(preset)) : null;
  const rangeKey = range ? `${range.from}~${range.to}` : "";

  const [page, setPage] = useState<{
    rows: ObjectRow[];
    nextCursor: string | null;
  } | null>(null);
  const [live, setLive] = useState<LiveResult | null>(null);
  const [shown, setShown] = useState(LIVE_PAGE);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    if (!bt.published) return;
    setLoading(true);
    setProblem(null);
    try {
      if (isNative)
        setPage(
          await queryObjects(bt.name, {
            where,
            sort: sortParam(sort),
            limit: PAGE,
            scenario,
            ...(segment ? { segment } : {}),
          }),
        );
      else {
        setLive(await liveQuery(bt.name, { where, ...(range ?? {}), limit: 1000, ...(segment ? { segment } : {}) }));
        setShown(LIVE_PAGE);
      }
    } catch (e) {
      setPage(null);
      setLive(null);
      setProblem(problemOf(e as never));
    } finally {
      setLoading(false);
    }
    // where / range 用 key 比较；实时数据排序在本地做，不重新查
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bt.name, bt.published, isNative, whereKey, rangeKey, isNative ? sort : null, scenario, segment]);
  // 上传导入、所有者同意后重新查（importModel 的 ONTOLOGY_DATA_EVENT）
  useEffect(() => {
    const on = () => void load();
    window.addEventListener(ONTOLOGY_DATA_EVENT, on);
    return () => window.removeEventListener(ONTOLOGY_DATA_EVENT, on);
  }, [load]);
  useEffect(() => {
    void load();
  }, [load]);

  const loadMore = async () => {
    if (!page?.nextCursor) return;
    setLoadingMore(true);
    try {
      const more = await queryObjects(bt.name, {
        where,
        sort: sortParam(sort),
        limit: PAGE,
        cursor: page.nextCursor,
        scenario,
        ...(segment ? { segment } : {}),
      });
      setPage({
        rows: [...page.rows, ...more.rows],
        nextCursor: more.nextCursor,
      });
    } catch (e) {
      toast.error(t("加载失败：{error}", { error: (e as Error).message }));
    } finally {
      setLoadingMore(false);
    }
  };

  const liveRows = useMemo(() => (live ? sortLocal(live.rows, sort) : []), [live, sort]);
  const rows: ObjectRow[] = isNative ? (page?.rows ?? []) : liveRows.slice(0, shown);
  const filtering = conds.length > 0 || scope === "mine";
  const users = useMemo(() => {
    const out: Record<string, string> = Object.fromEntries(people.map((p) => [p.id, p.name || p.email]));
    for (const r of rows) if (typeof r.owner === "string" && r._ownerName) out[r.owner] = r._ownerLeft ? t("{name}（已离开）", { name: r._ownerName }) : r._ownerName;
    return out;
  }, [people, rows]);
  const openRow = oid ? (rows.find((r) => r._oid === oid) ?? null) : null;

  const header = (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <h2 data-user-content className="m-0 min-w-0 text-ui font-semibold text-ink">
          {bt.title}
        </h2>
        {isNative ? (
          <StatusPill tone="neutral" icon={null}>
            {t("团队维护")}
          </StatusPill>
        ) : (
          <StatusPill tone="info" icon={null} data-ontology-live-scope>
            {liveScopeLabel(ty)}
          </StatusPill>
        )}
        {bt.core && (
          <StatusPill tone="neutral" icon={null}>
            {t("公共")}
          </StatusPill>
        )}
      </div>
      <p className="m-0 text-caption text-ink-3">
        {isNative
          ? bt.core
            ? t("在公共本体里维护；这里能看，也能读写本场景加的扩展属性。")
            : canWrite
              ? t("在 Kumi 里新建和编辑，写入时按验证规则检查。")
              : t("在 Kumi 里维护，你可以查看；编辑者能新建和编辑。")
          : t("每次打开时按你的集成凭据实时查询，不保存；要改数据，在来源系统里改。")}
      </p>
    </div>
  );

  if (!bt.published)
    return (
      <section className="flex min-w-0 flex-1 flex-col gap-3">
        {header}
        <EmptyState compact className="flex-none" icon={Table2} title={t("这个类型还没发布")} description={t("发布后就能在这里查看和新建对象。")} />
      </section>
    );

  return (
    <section className="flex min-w-0 flex-1 flex-col gap-3" data-ontology-objects={bt.name}>
      {header}
      <div className="flex flex-wrap items-center gap-2">
        <FilterPopover columns={columns.filter((c) => c.type !== "json")} conds={conds} onChange={setConds} opsOf={(c) => (piiColumns.has(c.name) ? piiFilterOps(c) : filterOpsOf(c.type))} />
        {segments.length > 0 && (
          <Select value={segment ?? ALL_SEGMENTS} onValueChange={(v) => onRouteRaw({ type: bt.name, ...(v !== ALL_SEGMENTS ? { segment: v } : {}) })}>
            <SelectTrigger size="sm" className="w-auto max-w-56" aria-label={t("分群")} data-ontology-segment-filter>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_SEGMENTS}>{t("所有{type}", { type: bt.title })}</SelectItem>
              {segments.map((s) => (
                <SelectItem key={s.name} value={s.name}>
                  <span data-user-content>{s.title}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        {hasOwner && (
          <FilterChips
            aria-label={t("负责人")}
            value={scope}
            onChange={setScope}
            options={[
              { value: "all", label: t("全部") },
              { value: "mine", label: t("只看我负责的") },
            ]}
          />
        )}
        {conds.map((c, i) => {
          const col = columns.find((x) => x.name === c.column);
          if (!col) return null;
          return (
            <Badge key={i} variant="neutral" className="gap-1 pr-1">
              <span className="max-w-60 truncate">
                {col.title} {c.op === "empty" ? (c.value === "false" ? t("filter-op::不为空") : OP_LABEL.empty) : OP_LABEL[c.op]} {c.value}
              </span>
              <button type="button" className="relative hit-area rounded-xs p-0.5 text-ink-3 hover:bg-hover hover:text-ink" aria-label={t("去掉这个条件")} onClick={() => setConds(conds.filter((_, j) => j !== i))}>
                <X className="size-3" aria-hidden />
              </button>
            </Badge>
          );
        })}
        {needsRange && (
          <>
            <Select value={preset} onValueChange={(v) => setPreset(v as RangePreset)}>
              <SelectTrigger size="sm" className="w-32" aria-label={t("日期范围")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="last_7_days">{t("period::最近 7 天")}</SelectItem>
                <SelectItem value="last_30_days">{t("period::最近 30 天")}</SelectItem>
                <SelectItem value="last_90_days">{t("period::最近 90 天")}</SelectItem>
                <SelectItem value="custom">{t("period::自定义")}</SelectItem>
              </SelectContent>
            </Select>
            {preset === "custom" && (
              <span className="flex items-center gap-1">
                <Input type="date" aria-label={t("开始")} className="h-8 w-38" value={custom.from} onChange={(e) => e.target.value && setCustom({ ...custom, from: e.target.value })} />
                <span aria-hidden className="text-ink-3">
                  ~
                </span>
                <Input type="date" aria-label={t("结束")} className="h-8 w-38" value={custom.to} onChange={(e) => e.target.value && setCustom({ ...custom, to: e.target.value })} />
              </span>
            )}
          </>
        )}
        <span className="flex flex-wrap items-center gap-2 md:ml-auto">
          {!isNative && (
            <Button variant="ghost" size="sm" disabled={loading} onClick={() => void load()}>
              <RefreshCw aria-hidden />
              {t("重新查询")}
            </Button>
          )}
          {isNative && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() =>
                void download(
                  objectsCsvPath(bt.name, {
                    where,
                    sort: sortParam(sort),
                    scenario,
                    ...(segment ? { segment } : {}),
                  }),
                  `${bt.title}.csv`,
                ).catch((e) => toast.error(t("导出失败：{error}", { error: (e as Error).message })))
              }
            >
              <Download aria-hidden />
              {t("导出 CSV")}
            </Button>
          )}
          {canWrite && bt.published && onImportData && (
            <Button variant="secondary" size="sm" onClick={() => onImportData(bt.name)} data-ontology-object-import>
              <Upload aria-hidden />
              {t("上传文件导入")}
            </Button>
          )}
          {canWrite && (
            <Button size="sm" onClick={() => setCreating(true)} data-ontology-object-new>
              <Plus aria-hidden />
              {t("新建")}
            </Button>
          )}
        </span>
      </div>
      {seg && (
        <p data-ontology-segment-sentence className="m-0 text-caption break-words text-ink-3">
          {t("只看分群「{name}」：{sentence}", { name: seg.title, sentence: segmentSentence(seg, { def: (bt.core ? core : detail.data.published)!, core: bt.core || detail.data.layer === "core" ? null : core }) })}
        </p>
      )}

      {problem ? (
        <ProblemNote tone="error" problems={[problem]} def={detail.data.draft} core={core} onRetry={() => void load()} />
      ) : loading && !page && !live ? (
        <div className="flex flex-col gap-2" aria-busy>
          {!isNative && (
            <p className="m-0 flex items-center gap-2 text-caption text-ink-3">
              <Spinner aria-hidden className="size-3.5" />
              {t("正在实时查询…")}
            </p>
          )}
          <Skeleton className="h-40" />
        </div>
      ) : !rows.length ? (
        filtering ? (
          <EmptyState
            compact
            className="flex-none"
            title={t("没有符合条件的对象")}
            action={
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setConds([]);
                  setScope("all");
                }}
              >
                {t("清空筛选")}
              </Button>
            }
          />
        ) : isNative ? (
          <EmptyState
            compact
            className="flex-none"
            icon={Table2}
            title={<UserText source={msg("还没有{type}")} params={{ type: bt.title }} />}
            description={canWrite ? t("已有表格的话直接上传导入；也可以一条条新建，例如营销活动「双 11」，再在抽屉里把广告活动关联进来。") : t("编辑者新建后会出现在这里。")}
            action={
              canWrite ? (
                <span className="flex flex-wrap justify-center gap-2">
                  {onImportData && (
                    <Button size="sm" onClick={() => onImportData(bt.name)}>
                      <Upload aria-hidden />
                      {t("上传文件导入")}
                    </Button>
                  )}
                  <Button size="sm" variant={onImportData ? "secondary" : "primary"} onClick={() => setCreating(true)}>
                    <Plus aria-hidden />
                    <UserText source={msg("新建{type}")} params={{ type: bt.title }} />
                  </Button>
                </span>
              ) : undefined
            }
          />
        ) : (
          <EmptyState compact className="flex-none" icon={Table2} title={needsRange ? t("这段时间没有数据") : t("来源里没有数据")} description={needsRange ? t("换一个日期范围试试。") : undefined} />
        )
      ) : (
        <>
          {live && <LiveNotes live={live} def={detail.data.draft} core={core} onRetry={() => void load()} />}
          <ObjectTable
            columns={tableColumns}
            users={users}
            noSort={tableColumns !== columns ? new Set([...piiColumns, "owner"]) : piiColumns}
            rows={rows}
            sort={sort}
            title={bt.title}
            onSort={(c) => setSort(nextSort(sort, c))}
            onOpen={(r) => onRoute({ type: bt.name, oid: r._oid })}
            footer={
              isNative ? (
                <>
                  <span className="tabular-nums">{t("已显示 {n} 个", { n: rows.length })}</span>
                  {page?.nextCursor && (
                    <Button variant="secondary" size="sm" disabled={loadingMore} onClick={() => void loadMore()}>
                      {loadingMore && <Spinner aria-hidden className="size-3.5" />}
                      {loadingMore ? t("加载中…") : t("加载更多")}
                    </Button>
                  )}
                </>
              ) : (
                <>
                  <span className="tabular-nums">
                    {t("已显示 {n} / 共 {total} 条", {
                      n: rows.length,
                      total: liveRows.length,
                    })}{" "}
                    ·{" "}
                    <span title={formatFullTime(live!.fetchedAt)}>
                      {t("取于 {time}", {
                        time: formatListTime(live!.fetchedAt),
                      })}
                    </span>
                  </span>
                  {shown < liveRows.length && (
                    <Button variant="secondary" size="sm" onClick={() => setShown(shown + LIVE_PAGE)}>
                      {t("显示更多")}
                    </Button>
                  )}
                </>
              )
            }
          />
        </>
      )}

      {oid && (
        <ObjectDrawer
          key={oid}
          detail={detail}
          core={core}
          people={people}
          bt={bt}
          oid={oid}
          row={openRow}
          fetchedAt={live?.fetchedAt}
          canWrite={canWrite}
          scenario={scenario}
          me={me}
          onClose={() => onRoute({ type: bt.name })}
          onOpen={(type, id) => onRoute({ type, oid: id })}
          onChanged={() => void load()}
        />
      )}
      {creating && (
        <ObjectForm
          bt={bt}
          people={people}
          row={null}
          scenario={scenario}
          onClose={() => setCreating(false)}
          onSaved={(o) => {
            setCreating(false);
            void load();
            onRoute({ type: bt.name, oid: o._oid });
          }}
        />
      )}
    </section>
  );
}

/** 实时数据的说明：截断（取到多少、覆盖多少，缩小范围）、部分来源出错（下一步）、其他提醒 */
function LiveNotes({ live, def, core, onRetry }: { live: LiveResult; def: OntologyDef; core: OntologyDef | null; onRetry: () => void }) {
  const note = coverageNote(live);
  const sourceErrors = live.sources.filter((s) => s.error).map((s) => ({ ...s.error!, source: s.label }));
  const sourceMessages = new Set(sourceErrors.map((e) => e.message));
  const others = live.warnings.filter((w) => !sourceMessages.has(w.message));
  return (
    <>
      {note && (
        <Alert variant="warning" data-ontology-truncated>
          <AlertDescription>{note}</AlertDescription>
        </Alert>
      )}
      <ProblemNote
        problems={sourceErrors.map((e) => ({
          message: t(e.message, e.params),
          ...(e.next ? { next: e.next } : {}),
        }))}
        def={def}
        core={core}
        onRetry={onRetry}
      />
      {others.length > 0 && (
        <ul className="m-0 list-disc pl-5 text-caption text-ink-3">
          {others.map((w, i) => (
            <li key={i}>{t(w.message, w.params)}</li>
          ))}
        </ul>
      )}
    </>
  );
}

/** 对象表格：表头吸顶（表格自己的滚动区里，横竖都能滚），点列头排序，点行打开抽屉；窄屏横向滑动 */
function ObjectTable({
  columns,
  rows,
  sort,
  title,
  onSort,
  onOpen,
  footer,
  noSort,
  users,
}: {
  /** 不能按它排序的列（个人信息） */
  noSort?: Set<string>;
  /** 成员 id → 名字（负责人、成员类型的属性） */
  users: Record<string, string>;
  columns: TableColumn[];
  rows: ObjectRow[];
  sort: SortState;
  title: string;
  onSort: (c: string) => void;
  onOpen: (r: ObjectRow) => void;
  footer: ReactNode;
}) {
  return (
    <div data-ontology-object-table className="flex max-h-[min(70vh,44rem)] min-h-40 flex-col overflow-hidden rounded-lg border border-border-soft bg-surface">
      <div className="min-h-0 flex-1 overflow-auto">
        <table data-user-content className="w-max min-w-full border-collapse text-ui" aria-label={title}>
          <thead className="sticky top-0 z-10 bg-surface-2">
            <tr>
              {columns.map((c) => {
                const Icon = TYPE_ICON[c.type];
                const active = sort?.column === c.name ? sort.direction : null;
                const head = (
                  <span className="flex items-center gap-1.5">
                    <Icon className="size-3.5 shrink-0 text-ink-4" aria-hidden />
                    <span data-user-content className="truncate" title={c.title}>
                      {c.title}
                    </span>
                    {active === "asc" && <ArrowUp className="size-3.5 shrink-0" aria-hidden />}
                    {active === "desc" && <ArrowDown className="size-3.5 shrink-0" aria-hidden />}
                  </span>
                );
                return (
                  <th
                    key={c.name}
                    scope="col"
                    aria-sort={active === "asc" ? "ascending" : active === "desc" ? "descending" : undefined}
                    title={c.description ? `${c.title}\n${c.description}` : c.title}
                    className={cn("h-9 max-w-72 border-b border-divider px-3 text-left align-middle text-caption font-medium whitespace-nowrap text-ink-3", alignRight(c.type) && "text-right")}
                  >
                    {sortable(c.type) && !noSort?.has(c.name) ? (
                      <button
                        type="button"
                        className={cn("relative hit-area flex w-full items-center rounded-xs hover:text-ink focus-visible:outline-2", alignRight(c.type) && "justify-end")}
                        onClick={() => onSort(c.name)}
                      >
                        {head}
                      </button>
                    ) : (
                      head
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr
                key={r._oid}
                tabIndex={0}
                data-ontology-object-row={r._oid}
                aria-label={t("打开这个对象")}
                className="cursor-pointer border-b border-divider last:border-0 hover:bg-hover/60 focus-visible:bg-hover/60 focus-visible:outline-none"
                onClick={() => onOpen(r)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onOpen(r);
                  }
                }}
              >
                {columns.map((c) => (
                  <td key={c.name} data-user-content className={cn("max-w-72 px-3 py-2 align-top", alignRight(c.type) && "text-right tabular-nums")}>
                    <Cell col={c} value={r[c.name]} users={users} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-3 border-t border-divider px-3 py-2 text-caption text-ink-3">{footer}</div>
    </div>
  );
}
