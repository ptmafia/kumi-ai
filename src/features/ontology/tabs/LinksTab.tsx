import { useMemo, useState } from "react";
import { ChevronRight, Waypoints } from "lucide-react";
import { Drawer } from "@/components/Drawer";
import { EmptyState } from "@/components/EmptyState";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { joinList, t } from "@/lib/i18n";
import { isMetricReuse, metricKey, type LinkDef, type MetricDef, type OntologyDef } from "../../../../shared/ontology/types.ts";
import { buildOntology, ontologyTarget } from "../api";
import { BusinessMap } from "../BusinessMap";
import { DataView } from "../DataView";
import { metricDataStatus, typeDataStatus, type StatusEnv } from "../dataStatus";
import { mapData } from "../mapModel";
import { MetricDrawer, type OpenedMetric } from "../MetricDrawer";
import { BASIS_LABEL, CARDINALITY_LABEL, type DiffMarks } from "../model";
import { metricDefOf } from "../metricsModel";
import { fullTypeName } from "../objectsModel";
import { MarkPill, Say, TechDetails } from "../parts";
import { linkBasisSentence, linkEnds, linkSentence } from "../readable";
import type { OntologyDetail, Person } from "../types";
import { TypeDrawer, type Opened } from "./TypesTab";

type View = "map" | "data" | "table";

/** 窄屏默认表（图在窄屏上要拖着看），宽屏默认关系图；从对象抽屉「在图上查看」进来的是数据视图 */
const defaultView = (data: boolean): View => (data ? "data" : typeof window !== "undefined" && window.innerWidth < 768 ? "table" : "map");

/**
 * 关系页签（计划 §F.1）：「关系图 / 数据视图 / 表」。
 * - 关系图：按关系排（连通块分层，「一」在上、「多」在下），指标收进类型卡片、点类型在右侧栏看指标与公式，跨类型指标是胶囊；
 *   来源只作色条与图例；搜索、大图的连通块概览（BusinessMap）；
 * - 数据视图：从一个具体对象出发看关联的对象与关键指标（DataView）；
 * - 表：每条关系一句话 + 怎么连上的，给读屏和窄屏用。
 * 点类型打开类型抽屉，点指标打开指标抽屉，点关系打开关系抽屉。
 */
export function LinksTab({
  detail,
  core,
  marks,
  people,
  env,
  typeTitle,
  onViewObjects,
  onImportData,
  dataType,
  dataOid,
  onDataPick,
  onOpenObject,
}: {
  detail: OntologyDetail;
  /** 场景页：公共本体的已发布定义 */
  core: OntologyDef | null;
  marks: DiffMarks;
  people: Person[];
  env: StatusEnv;
  typeTitle: (name: string) => string;
  onViewObjects: (type: string) => void;
  /** 类型抽屉里的「上传文件导入」（全名） */
  onImportData?: (type: string) => void;
  /** 数据视图从哪个对象出发（地址里的 type / oid） */
  dataType?: string;
  dataOid?: string;
  onDataPick: (type?: string, oid?: string) => void;
  onOpenObject: (type: string, oid: string) => void;
}) {
  const layer = detail.data.layer;
  const slug = detail.data.slug;
  const def = detail.data.draft;
  const published = detail.data.published;
  const [view, setView] = useState<View>(() => defaultView(!!dataType));
  const [openLink, setOpenLink] = useState<{ id: string; link: LinkDef; core: boolean } | null>(null);
  const [openType, setOpenType] = useState<Opened | null>(null);
  const [openMetric, setOpenMetric] = useState<OpenedMetric | null>(null);
  const availability = useMemo(() => new Map((published?.metrics ?? []).flatMap((m) => (isMetricReuse(m) ? [] : [[m.name, m.availability] as const]))), [published]);
  const data = useMemo(
    () =>
      mapData({
        layer,
        slug,
        def,
        core,
        typeTitle,
        status: (id) => {
          const ty = def.types.find((x) => x.name === id || `${slug}.${x.name}` === id) ?? core?.types.find((x) => x.name === id);
          return ty ? typeDataStatus(ty, env, id) : null;
        },
        metricStatus: (m) => metricDataStatus(m, def, core, env, availability.get(m.name)),
      }),
    [layer, slug, def, core, typeTitle, env, availability],
  );
  const links = data.edges.filter((e) => e.kind === "link");

  const nodeType = (id: string): Opened | null => {
    const own = def.types.find((x) => x.name === id || `${slug}.${x.name}` === id);
    if (own) return { type: own, def, core: false, extension: [] };
    const src = layer === "scenario" ? core : def;
    const c = src?.types.find((x) => x.name === id);
    return c && src ? { type: c, def: src, core: layer === "scenario", extension: def.extends?.[id]?.properties ?? [] } : null;
  };
  const openLinkById = (id: string) => {
    const l = data.links.get(id);
    if (l) setOpenLink({ id, link: l, core: !!links.find((e) => e.id === id)?.dashed });
  };
  const openMetricByName = (name: string) => {
    const found = metricDefOf(def, core, name) ?? (published ? metricDefOf(published, core, name) : null);
    if (!found) return;
    const p = published?.metrics.find((m) => metricKey(m) === name);
    const pub = !p ? null : isMetricReuse(p) ? ((core?.metrics.find((m) => !isMetricReuse(m) && m.name === name) as MetricDef | undefined) ?? null) : p;
    setOpenMetric({ name, def: found.def, reused: found.reused, published: pub, changed: marks.metrics.has(name) });
  };
  const allTypes = { ...def, types: [...def.types, ...(core?.types ?? [])] };

  if (!data.nodes.length)
    return (
      <EmptyState
        className="flex-none"
        icon={Waypoints}
        title={t("还没有对象类型")}
        description={t("关系图画出业务里有哪些东西、数据从哪来、怎么连在一起、能算哪些指标。先导入定义，或者用营销起步模板开始。")}
      />
    );

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Segmented
          aria-label={t("关系的显示方式")}
          value={view}
          onChange={setView}
          options={[
            { value: "map", label: t("view::关系图") },
            { value: "data", label: t("view::数据视图") },
            { value: "table", label: t("view::表") },
          ]}
        />
        <span className="text-caption text-ink-3">
          {view === "map"
            ? t("按关系排：箭头从「一」指向「多」。点一个类型，看它的指标和公式。")
            : view === "data"
              ? t("从一个具体对象出发，看它连着哪些对象、关键数字是多少。")
              : layer === "scenario"
                ? t("每条关系一句话；标「公共」的来自公共本体。")
                : t("每条关系一句话，以及它是怎么连上的。")}
        </span>
      </div>
      {view === "map" ? (
        <BusinessMap
          label={t("关系图")}
          data={data}
          onNode={(id, kind) => {
            if (kind === "metric") return openMetricByName(id.slice("metric:".length));
            const o = nodeType(id);
            if (o) setOpenType(o);
          }}
          onMetric={openMetricByName}
          onEdge={openLinkById}
          {...(detail.canEdit
            ? { onAskLinks: (types: string[]) => buildOntology(t("本体「{name}」（{id}）里的{types}还没有关系，帮我看看它们和谁有关", { name: detail.name, id: layer === "core" ? "core" : detail.id, types: joinList(types) }), ontologyTarget(detail)) }
            : {})}
        />
      ) : view === "data" ? (
        <DataView detail={detail} core={core} type={dataType} oid={dataOid} onPick={onDataPick} onOpenObject={onOpenObject} />
      ) : !links.length ? (
        <p className="m-0 text-ui text-ink-3">{t("还没有关系。关系说明对象之间怎么连，例如每日花费属于哪个广告活动、一个营销活动包含哪些广告活动。")}</p>
      ) : (
        <ul aria-label={t("tab::关系")} className="m-0 flex list-none flex-col rounded-lg border border-border-soft bg-surface p-0">
          {links.map((e) => {
            const l = data.links.get(e.id)!;
            const en = linkEnds(l, allTypes, core, typeTitle);
            return (
              <li key={e.id} data-ontology-link={e.id} className="border-b border-divider last:border-b-0">
                <button type="button" onClick={() => openLinkById(e.id)} className="flex w-full items-center gap-3 px-4 py-3 text-left outline-none hover:bg-hover focus-visible:shadow-focus">
                  <span className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="flex flex-wrap items-center gap-2 text-ui text-ink">
                      <Say p={linkSentence(l, en.from, en.to)} className="font-medium" />
                      {e.dashed ? (
                        <StatusPill tone="neutral" icon={null}>
                          {t("公共")}
                        </StatusPill>
                      ) : (
                        <MarkPill mark={marks.links.get(l.name)} />
                      )}
                    </span>
                    <Say p={linkBasisSentence(l, allTypes, core)} className="text-caption text-ink-3" />
                    {l.description && (
                      <span data-user-content className="text-caption text-ink-2">
                        {l.description}
                      </span>
                    )}
                  </span>
                  <ChevronRight aria-hidden className="size-4 shrink-0 text-ink-3" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {openLink && (
        <LinkDrawer
          link={openLink.link}
          id={openLink.id}
          core={openLink.core}
          def={allTypes}
          coreDef={core}
          typeTitle={typeTitle}
          mark={openLink.core ? undefined : marks.links.get(openLink.link.name)}
          onClose={() => setOpenLink(null)}
        />
      )}
      {openType && (
        <TypeDrawer
          opened={openType}
          marks={openType.core ? null : marks}
          typeTitle={typeTitle}
          env={env}
          fullName={openType.core ? openType.type.name : fullTypeName(layer, slug, openType.type.name)}
          published={!!published}
          onClose={() => setOpenType(null)}
          {...(onImportData ? { onImportData: (name: string) => (setOpenType(null), onImportData(name)) } : {})}
          onViewObjects={(name) => {
            setOpenType(null);
            onViewObjects(name);
          }}
        />
      )}
      {openMetric && (
        <MetricDrawer
          key={openMetric.name}
          opened={openMetric}
          ontologyRef={layer === "core" ? "core" : detail.id}
          ontologyName={detail.name}
          def={def}
          core={core}
          people={people}
          onClose={() => setOpenMetric(null)}
          onOpenMetric={openMetricByName}
        />
      )}
    </div>
  );
}

/** 关系抽屉：两个方向的句子、怎么连上的、说明；标识、基数、外键这些放在技术细节里 */
function LinkDrawer({
  link: l,
  id,
  core,
  def,
  coreDef,
  typeTitle,
  mark,
  onClose,
}: {
  link: LinkDef;
  id: string;
  core: boolean;
  def: OntologyDef;
  coreDef: OntologyDef | null;
  typeTitle: (name: string) => string;
  mark: ReturnType<DiffMarks["links"]["get"]>;
  onClose: () => void;
}) {
  const e = linkEnds(l, def, coreDef, typeTitle);
  const reverse = { title: l.inverseTitle, cardinality: l.cardinality === "one_to_many" ? "many_to_one" : l.cardinality === "many_to_one" ? "one_to_many" : l.cardinality } as const;
  return (
    <Drawer
      open
      onClose={onClose}
      eyebrow={core ? t("公共本体 · 关系") : t("关系")}
      title={<Say p={linkSentence(l, e.from, e.to)} />}
      description={l.description ? <span data-user-content>{l.description}</span> : undefined}
      footer={
        <Button variant="secondary" onClick={onClose}>
          {t("关闭")}
        </Button>
      }
    >
      <div data-ontology-link-drawer={id} className="flex flex-col gap-4">
        {mark && <MarkPill mark={mark} />}
        <dl className="m-0 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2 text-ui">
          <dt className="text-ink-3">{t("反过来看")}</dt>
          <dd className="m-0 min-w-0">
            <Say p={linkSentence(reverse, e.to, e.from)} />
          </dd>
          <dt className="text-ink-3">{t("怎么连上")}</dt>
          <dd className="m-0 min-w-0">
            <Say p={linkBasisSentence(l, def, coreDef)} />
          </dd>
          {l.required && (
            <>
              <dt className="text-ink-3">{t("必须关联")}</dt>
              <dd className="m-0">{t("新建时必须连上，不能空着")}</dd>
            </>
          )}
        </dl>
        <TechDetails
          rows={[
            { label: t("标识"), value: id },
            { label: t("基数"), value: CARDINALITY_LABEL[l.cardinality] ?? l.cardinality },
            { label: t("依据"), value: BASIS_LABEL[l.basis] ?? l.basis },
            { label: t("外键"), value: l.foreignKey ? `${l.foreignKey.from.join(", ")} → ${l.foreignKey.to.join(", ")}` : "" },
            { label: t("规则"), value: l.rule ?? "" },
          ]}
        />
      </div>
    </Drawer>
  );
}
