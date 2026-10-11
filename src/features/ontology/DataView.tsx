import { useEffect, useMemo, useState } from "react";
import { ArrowRight, Link2 } from "lucide-react";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Cell } from "@/features/assets/TableParts";
import { t } from "@/lib/i18n";
import type { MetricDef, ObjectTypeDef, OntologyDef } from "../../../shared/ontology/types.ts";
import { getObject, liveQuery, objectRelated, queryObjects, tryMetric } from "./api";
import { keyMetricsFor, objectPeriod } from "./mapModel";
import { formatMetricValue, problemOf, type Problem } from "./metricsModel";
import { COUNT_OBJ, columnsOf, fullTypeName, objectTitle } from "./objectsModel";
import { ProblemNote } from "./ProblemNote";
import { Say } from "./parts";
import { msg } from "../../../shared/i18n/index.ts";
import type { MetricResult, ObjectRow, OntologyDetail, RelatedGroup } from "./types";

const ITEMS_SHOWN = 6;

type Tile = { m: MetricDef; result?: MetricResult; problem?: Problem };

/**
 * 数据视图（计划 §F.1）：从一个具体对象出发（例如营销活动「双 11」），看它关联了哪些对象、关键指标是多少。
 * 入口：对象抽屉的「在图上查看」、关系页签切到「数据视图」。上面选对象（团队维护的类型），左边是这个对象和它的关键指标
 * （按这个对象筛选试算；对象有开始、结束日期时按它的期间，否则最近 30 天），右边是按关系分组的关联对象，点了打开那个对象。
 */
export function DataView({
  detail,
  core,
  type,
  oid,
  onPick,
  onOpenObject,
}: {
  detail: OntologyDetail;
  core: OntologyDef | null;
  /** 出发的对象（对象接口用的全名） */
  type?: string;
  oid?: string;
  onPick: (type: string, oid?: string) => void;
  onOpenObject: (type: string, oid: string) => void;
}) {
  const pub = detail.data.published;
  const ref = detail.data.layer === "core" ? "core" : detail.id;
  const natives = useMemo(
    () => (pub?.types ?? []).filter((x) => x.origin === "native" && !x.retired).map((x) => ({ name: fullTypeName(detail.data.layer, detail.data.slug, x.name), type: x })),
    [pub, detail.data.layer, detail.data.slug],
  );
  const current = type ?? natives[0]?.name;
  const ty: ObjectTypeDef | null = natives.find((x) => x.name === current)?.type ?? pub?.types.find((x) => x.name === current) ?? core?.types.find((x) => x.name === current) ?? null;
  const [options, setOptions] = useState<ObjectRow[] | null>(null);
  useEffect(() => {
    setOptions(null);
    if (!current || !ty || ty.origin !== "native") return setOptions([]);
    queryObjects(current, { limit: 50 }).then(
      (r) => setOptions(r.rows),
      () => setOptions([]),
    );
  }, [current, ty]);
  // 没选对象时：选第一个
  const chosen = oid ?? options?.[0]?._oid;

  if (!pub)
    return <EmptyState className="flex-none" title={t("发布后才能看数据")} description={t("数据视图按已发布的定义读对象和算指标。")} />;
  if (!natives.length && !oid)
    return <EmptyState className="flex-none" title={t("还没有可以出发的对象")} description={t("数据视图从一个团队维护的对象出发，例如营销活动「双 11」。先在定义里加一个团队维护的类型。")} />;

  return (
    <div className="flex flex-col gap-4" data-ontology-data-view>
      <div className="flex flex-wrap items-end gap-2">
        {natives.length > 0 && (
          <label className="flex flex-col gap-1 text-caption text-ink-3">
            {t("从哪类对象出发")}
            <Select value={current} onValueChange={(v) => onPick(v)}>
              <SelectTrigger size="sm" className="w-40" aria-label={t("从哪类对象出发")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {natives.map((n) => (
                  <SelectItem key={n.name} value={n.name}>
                    <span data-user-content>{n.type.title || n.name}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
        )}
        {ty && options && options.length > 0 && (
          <label className="flex flex-col gap-1 text-caption text-ink-3">
            {t("对象")}
            <Select value={chosen} onValueChange={(v) => onPick(current!, v)}>
              <SelectTrigger size="sm" className="w-48" aria-label={t("对象")} data-ontology-data-view-object>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {options.map((r) => (
                  <SelectItem key={r._oid} value={r._oid}>
                    <span data-user-content>{objectTitle(ty, r)}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
        )}
      </div>
      {options === null && !oid ? (
        <Skeleton className="h-48" />
      ) : !chosen || !ty ? (
        <EmptyState
          compact
          className="flex-none rounded-lg border border-border-soft"
          title={<Say p={{ source: msg("还没有{type}"), params: { type: ty?.title || current || "" } }} />}
          description={t("先在「对象」页签里新建一个，再回来看它关联了什么、数字是多少。")}
          action={
            current ? (
              <Button variant="secondary" onClick={() => onOpenObject(current, "")}>
                <ArrowRight />
                {t("去「对象」页签新建")}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <ObjectView key={`${current}/${chosen}`} detail={detail} core={core} ontologyRef={ref} typeName={current!} ty={ty} oid={chosen} onOpenObject={onOpenObject} />
      )}
    </div>
  );
}

function ObjectView({
  detail,
  core,
  ontologyRef,
  typeName,
  ty,
  oid,
  onOpenObject,
}: {
  detail: OntologyDetail;
  core: OntologyDef | null;
  ontologyRef: string;
  typeName: string;
  ty: ObjectTypeDef;
  oid: string;
  onOpenObject: (type: string, oid: string) => void;
}) {
  const pub = detail.data.published!;
  const [row, setRow] = useState<ObjectRow | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [related, setRelated] = useState<RelatedGroup[] | null>(null);
  const [tiles, setTiles] = useState<Tile[] | null>(null);
  const period = row ? objectPeriod(ty, row) : null;
  useEffect(() => {
    (ty.origin === "native" ? getObject(typeName, oid) : liveQuery(typeName, { where: { _oid: oid }, limit: 1 }).then((r) => r.rows[0] ?? null)).then(
      (r) => (r ? setRow(r) : setProblem({ message: t("找不到这个对象：可能已被删除。") })),
      (e) => setProblem(problemOf(e as never)),
    );
    objectRelated(typeName, oid).then(
      (r) => setRelated(r.groups),
      () => setRelated([]),
    );
  }, [typeName, oid, ty.origin]);
  const metrics = useMemo(() => {
    const availability = new Map(pub.metrics.flatMap((m) => ("name" in m ? [[m.name, m.availability] as const] : [])));
    return keyMetricsFor(pub, core, typeName, (n) => availability.get(n)?.live !== false);
  }, [pub, core, typeName]);
  useEffect(() => {
    if (!row) return;
    const bare = typeName.includes(".") ? typeName.slice(typeName.lastIndexOf(".") + 1) : typeName;
    setTiles(metrics.map((m) => ({ m })));
    metrics.forEach((m, i) => {
      const dim = (m.dimensions ?? []).find((d) => d === typeName) ?? bare;
      tryMetric(m.name, { ontology: ontologyRef, period: period ?? "last_30_days", filters: { [dim]: oid } }).then(
        (r) => setTiles((ts) => ts && ts.map((x, k) => (k === i ? { m, result: r } : x))),
        (e) => setTiles((ts) => ts && ts.map((x, k) => (k === i ? { m, problem: problemOf(e as never) } : x))),
      );
    });
  }, [row, metrics, ontologyRef, typeName, oid, period?.from, period?.to]); // eslint-disable-line react-hooks/exhaustive-deps

  if (problem) return <ProblemNote tone="error" problems={[problem]} def={detail.data.draft} core={core} />;
  if (!row) return <Skeleton className="h-48" />;
  const cols = columnsOf(ty).filter((c) => !ty.primaryKey.includes(c.name) && c.name !== ty.titleProperty && row[c.name] !== null && row[c.name] !== undefined && row[c.name] !== "").slice(0, 4);
  const caption = tiles?.find((x) => x.result)?.result;
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
      {/* 出发的对象 + 关键指标 */}
      <section className="flex flex-col gap-3 rounded-lg border-2 border-accent-ring bg-surface p-4" data-ontology-data-view-root>
        <div className="flex flex-col gap-0.5">
          <span data-user-content className="text-caption text-ink-3">
            {ty.title || typeName}
          </span>
          <span data-user-content className="text-title-sm font-semibold text-ink">
            {objectTitle(ty, row)}
          </span>
        </div>
        {cols.length > 0 && (
          <dl className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-1 text-caption">
            {cols.map((c) => (
              <div key={c.name} className="contents">
                <dt data-user-content className="text-ink-3">
                  {c.title}
                </dt>
                <dd data-user-content className="m-0 min-w-0 text-ink-2">
                  <Cell col={c} value={row[c.name]} users={{}} />
                </dd>
              </div>
            ))}
          </dl>
        )}
        <div className="flex flex-col gap-2 border-t border-divider pt-3">
          <h3 className="m-0 text-ui font-semibold text-ink">{t("关键指标")}</h3>
          <p className="m-0 text-caption text-ink-3">
            {period ? t("{from} ~ {to}，按这个对象的开始和结束日期", { from: period.from, to: period.to }) : t("最近 30 天")}
            {caption ? ` · ${caption.sourceLabel}` : ""}
          </p>
          {related !== null && related.every((g) => !g.items.length) && metrics.length > 0 && (
            // 例如营销活动「双 11」还没归进广告活动：数字按关联的对象算，全是 0，要说明为什么（M2-9 逐页阅读）
            <p className="m-0 text-caption text-warn-fg" data-ontology-data-view-unlinked>
              {t("它还没有关联任何对象，下面的数字按关联的对象算，所以是 0。先把相关的对象关联进来：对象抽屉里「添加关联」，或在概览「管理 → 分组规则」按名称自动归进来。")}
            </p>
          )}
          {!metrics.length ? (
            <p className="m-0 text-caption text-ink-3">{t("还没有能按它分组的指标。")}</p>
          ) : (
            <ul className="m-0 grid list-none grid-cols-2 gap-2 p-0" data-ontology-data-view-metrics>
              {(tiles ?? metrics.map((m) => ({ m }) as Tile)).map((x) => (
                <li key={x.m.name} className="flex flex-col gap-0.5 rounded-md bg-surface-2 px-3 py-2" data-ontology-data-view-metric={x.m.name}>
                  <span data-user-content className="truncate text-caption text-ink-3" title={x.m.title}>
                    {x.m.title || x.m.name}
                  </span>
                  {x.result ? (
                    <span className="text-title-sm font-semibold tabular-nums text-ink">{formatMetricValue(x.result.total.value, x.result.metric.format, x.result.currency ?? x.m.currency)}</span>
                  ) : x.problem ? (
                    <span className="text-caption text-warn-fg" title={x.problem.message}>
                      {t("这次没算出来")}
                    </span>
                  ) : (
                    <Skeleton className="h-6 w-20" />
                  )}
                </li>
              ))}
            </ul>
          )}
          {tiles?.find((x) => x.problem?.next) && <ProblemNote problems={[tiles.find((x) => x.problem?.next)!.problem!]} def={detail.data.draft} core={core} />}
        </div>
      </section>

      {/* 关联的对象：按关系分组，像从中心伸出去的枝 */}
      <section className="flex flex-col gap-2" aria-label={t("关联的对象")} data-ontology-data-view-related>
        <h3 className="m-0 text-ui font-semibold text-ink">{t("关联的对象")}</h3>
        {related === null ? (
          <Skeleton className="h-32" />
        ) : !related.length ? (
          <p className="m-0 text-ui text-ink-3">{t("还没有关联的对象。在对象抽屉里用「添加关联」连起来。")}</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-3 border-l-2 border-border-strong p-0 pl-4">
            {related.map((g) => (
              <li key={g.link + g.dir} className="relative flex flex-col gap-1.5 rounded-lg border border-border-soft bg-surface px-3 py-2.5" data-ontology-data-view-group={g.link}>
                <span aria-hidden className="absolute top-4 -left-4 h-0.5 w-4 bg-border-strong" />
                <span data-user-content className="text-ui font-medium text-ink">
                  {COUNT_OBJ.linked(g.items.length, g.title, g.peerTitle)}
                </span>
                {g.items.length > 0 && (
                  <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
                    {g.items.slice(0, ITEMS_SHOWN).map((it) => (
                      <li key={it.linkId}>
                        <Button variant="secondary" size="sm" className="h-7 max-w-56" onClick={() => onOpenObject(g.peerType, it.oid)}>
                          <Link2 className="size-3.5" />
                          <span data-user-content className="truncate">
                            {it.found ? it.title : it.oid}
                          </span>
                        </Button>
                      </li>
                    ))}
                    {g.items.length > ITEMS_SHOWN && <li className="self-center text-caption text-ink-3">{t("还有 {n} 个", { n: g.items.length - ITEMS_SHOWN })}</li>}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
