import { useMemo, useState } from "react";
import { ChevronRight, Waypoints } from "lucide-react";
import { Drawer } from "@/components/Drawer";
import { EmptyState } from "@/components/EmptyState";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { t } from "@/lib/i18n";
import type { Layer, LinkDef, OntologyDef } from "../../../../shared/ontology/types.ts";
import { LinkGraph } from "../LinkGraph";
import { BASIS_LABEL, CARDINALITY_LABEL, type DiffMarks } from "../model";
import { graphData } from "../objectsModel";
import { Code, MarkPill } from "../parts";
import { TypeDrawer, type Opened } from "./TypesTab";

type View = "graph" | "table";

/** 窄屏默认表格（图在窄屏上太挤），宽屏默认关系图 */
const defaultView = (): View => (typeof window !== "undefined" && window.innerWidth < 768 ? "table" : "graph");

/**
 * 关系页签（设计 §5.1 第 3 条，计划 M1-10）：「图 / 表」切换。关系图：节点 = 对象类型、边 = 关系（名称 · 基数），
 * 场景页里引用的核心类型与核心的关系用虚线；点节点打开类型抽屉、点边打开关系抽屉。表格视图给读屏和窄屏用，内容相同。
 */
export function LinksTab({
  layer,
  slug,
  def,
  core,
  marks,
  typeTitle,
  onViewObjects,
}: {
  layer: Layer;
  slug: string;
  def: OntologyDef;
  /** 场景页：共享核心的已发布定义 */
  core: OntologyDef | null;
  marks: DiffMarks;
  typeTitle: (name: string) => string;
  onViewObjects: (type: string) => void;
}) {
  const [view, setView] = useState<View>(defaultView);
  const [openLink, setOpenLink] = useState<{
    id: string;
    link: LinkDef;
    core: boolean;
  } | null>(null);
  const [openType, setOpenType] = useState<Opened | null>(null);
  const data = useMemo(() => graphData({ layer, slug, def, core, typeTitle }), [layer, slug, def, core, typeTitle]);

  if (!data.edges.length)
    return (
      <EmptyState
        className="flex-none"
        icon={Waypoints}
        title={t("还没有关系")}
        description={
          layer === "scenario"
            ? t("关系说明对象类型之间怎么连。场景可以在自己的类型和引用的核心类型之间加关系，例如大促目标属于哪个营销活动。")
            : t("关系说明对象类型之间怎么连，例如每日花费属于哪个广告活动、一个营销活动包含哪些广告活动。")
        }
      />
    );

  const nodeType = (id: string): Opened | null => {
    const own = def.types.find((x) => x.name === id || `${slug}.${x.name}` === id);
    if (own) return { type: own, def, core: false, extension: [] };
    const src = layer === "scenario" ? core : def;
    const c = src?.types.find((x) => x.name === id);
    return c && src
      ? {
          type: c,
          def: src,
          core: layer === "scenario",
          extension: def.extends?.[id]?.properties ?? [],
        }
      : null;
  };
  const titleOf = (id: string) => data.nodes.find((n) => n.id === id)?.label ?? typeTitle(id);
  const edgeOf = (id: string) => data.edges.find((e) => e.id === id);
  const open = (id: string) => {
    const l = data.links.get(id);
    if (l) setOpenLink({ id, link: l, core: !!edgeOf(id)?.dashed });
  };
  const opened = openLink ? edgeOf(openLink.id) : undefined;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Segmented
          aria-label={t("关系的显示方式")}
          value={view}
          onChange={setView}
          options={[
            { value: "graph", label: t("view::图") },
            { value: "table", label: t("view::表") },
          ]}
        />
        {layer === "scenario" && <span className="text-caption text-ink-3">{t("实线：本场景的类型和关系；虚线：引用的共享核心")}</span>}
      </div>
      {view === "graph" ? (
        <LinkGraph
          label={t("关系图")}
          nodes={data.nodes}
          edges={data.edges}
          onNode={(id) => {
            const o = nodeType(id);
            if (o) setOpenType(o);
          }}
          onEdge={open}
        />
      ) : (
        <ul aria-label={t("tab::关系")} className="m-0 flex list-none flex-col rounded-lg border border-border-soft bg-surface p-0">
          {data.edges.map((e) => {
            const l = data.links.get(e.id)!;
            return (
              <li key={e.id} data-ontology-link={e.id} className="border-b border-divider last:border-b-0">
                <button type="button" onClick={() => open(e.id)} className="flex w-full items-center gap-3 px-4 py-3 text-left outline-none hover:bg-hover focus-visible:shadow-focus">
                  <span className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="flex flex-wrap items-center gap-2 text-ui text-ink">
                      <span data-user-content className="font-medium">
                        {titleOf(e.from)}
                      </span>
                      <span data-user-content className="text-ink-3">
                        {l.title} →
                      </span>
                      <span data-user-content className="font-medium">
                        {titleOf(e.to)}
                      </span>
                      {e.dashed ? (
                        <StatusPill tone="neutral" icon={null}>
                          {t("核心")}
                        </StatusPill>
                      ) : (
                        <MarkPill mark={marks.links.get(l.name)} />
                      )}
                    </span>
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-ink-3">
                      <Code>{e.id}</Code>
                      <span>{CARDINALITY_LABEL[l.cardinality] ?? l.cardinality}</span>
                      <span aria-hidden>·</span>
                      <span>{BASIS_LABEL[l.basis] ?? l.basis}</span>
                      {l.required && <span>· {t("必填")}</span>}
                    </span>
                  </span>
                  <ChevronRight aria-hidden className="size-4 shrink-0 text-ink-3" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {openLink && opened && (
        <LinkDrawer
          link={openLink.link}
          id={openLink.id}
          core={openLink.core}
          fromTitle={titleOf(opened.from)}
          toTitle={titleOf(opened.to)}
          mark={openLink.core ? undefined : marks.links.get(openLink.link.name)}
          onClose={() => setOpenLink(null)}
        />
      )}
      {openType && (
        <TypeDrawer
          opened={openType}
          marks={openType.core ? null : marks}
          typeTitle={typeTitle}
          onClose={() => setOpenType(null)}
          onViewObjects={(name) => {
            setOpenType(null);
            onViewObjects(name);
          }}
        />
      )}
    </div>
  );
}

/** 关系抽屉：两端、两个方向的名字、基数、依据（外键写出对应的属性）、必填、说明，以及怎么维护 */
function LinkDrawer({
  link: l,
  id,
  core,
  fromTitle,
  toTitle,
  mark,
  onClose,
}: {
  link: LinkDef;
  id: string;
  core: boolean;
  fromTitle: string;
  toTitle: string;
  mark: ReturnType<DiffMarks["links"]["get"]>;
  onClose: () => void;
}) {
  return (
    <Drawer
      open
      onClose={onClose}
      eyebrow={core ? t("共享核心 · 关系") : t("关系")}
      title={
        <span data-user-content>
          {fromTitle} {l.title} → {toTitle}
        </span>
      }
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
          <dt className="text-ink-3">{t("名称")}</dt>
          <dd className="m-0 min-w-0">
            <Code>{id}</Code>
          </dd>
          <dt className="text-ink-3">{t("正向")}</dt>
          <dd data-user-content className="m-0 min-w-0">
            {fromTitle} {l.title} {toTitle}
          </dd>
          <dt className="text-ink-3">{t("反向")}</dt>
          <dd data-user-content className="m-0 min-w-0">
            {toTitle} {l.inverseTitle} {fromTitle}
          </dd>
          <dt className="text-ink-3">{t("基数")}</dt>
          <dd className="m-0">{CARDINALITY_LABEL[l.cardinality] ?? l.cardinality}</dd>
          <dt className="text-ink-3">{t("依据")}</dt>
          <dd className="m-0">{BASIS_LABEL[l.basis] ?? l.basis}</dd>
          {l.foreignKey && (
            <>
              <dt className="text-ink-3">{t("外键")}</dt>
              <dd className="m-0 flex min-w-0 flex-wrap items-center gap-1">
                {l.foreignKey.from.map((k) => (
                  <Code key={`f${k}`}>{k}</Code>
                ))}
                <span aria-hidden>→</span>
                {l.foreignKey.to.map((k) => (
                  <Code key={`t${k}`}>{k}</Code>
                ))}
              </dd>
            </>
          )}
          <dt className="text-ink-3">{t("必填")}</dt>
          <dd className="m-0">{l.required ? t("是") : t("否")}</dd>
        </dl>
        <p className="m-0 text-caption text-ink-3">
          {l.basis === "manual"
            ? t("人工关联：在实例页签里打开一个实例，用「添加关联」把对象连起来，例如把广告活动加进营销活动。")
            : l.basis === "foreign_key"
              ? t("按外键：两端的键对得上就自动连上，不用手动维护。")
              : t("按 ID 映射：按规则匹配两边的标识（P0 只保存规则，不执行）。")}
        </p>
      </div>
    </Drawer>
  );
}
