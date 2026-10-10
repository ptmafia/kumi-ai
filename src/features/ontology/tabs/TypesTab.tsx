import { useState } from "react";
import { Boxes, ChevronRight, Table2 } from "lucide-react";
import { Drawer } from "@/components/Drawer";
import { EmptyState } from "@/components/EmptyState";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { joinList, t } from "@/lib/i18n";
import type { ObjectTypeDef, OntologyDef, PropertyDef } from "../../../../shared/ontology/types.ts";
import { COUNT, KIND_LABEL, PII_LABEL, PROPERTY_TYPE_LABEL, SEVERITY_LABEL, relatedOf, scenarioTypeGroups, sourceFieldsOf, typeOrigin, type DiffMarks } from "../model";
import { Code, MarkPill, SectionHead } from "../parts";

export type Opened = { type: ObjectTypeDef; def: OntologyDef; core: boolean; extension: PropertyDef[] };

/**
 * 对象类型页签（设计 §5.1 第 2 条）：类型列表（名称、类型、来源、属性数、草稿标记）；点开右侧抽屉看属性表、来源、约束、
 * 相关指标与动作、「查看实例」。场景页分「本场景的」和「引用的核心类型」两组（核心类型只读，下面列本场景加的扩展属性）。
 */
export function TypesTab({
  layer,
  draft,
  core,
  marks,
  canEdit,
  onStart,
  onImport,
  onViewObjects,
  typeTitle,
}: {
  typeTitle: (name: string) => string;
  layer: "core" | "scenario";
  draft: OntologyDef;
  /** 场景页：共享核心的已发布定义（取引用类型的标题与属性） */
  core: OntologyDef | null;
  marks: DiffMarks;
  canEdit: boolean;
  onStart: () => void;
  onImport: () => void;
  onViewObjects: (type: string) => void;
}) {
  const [opened, setOpened] = useState<Opened | null>(null);
  const groups = layer === "scenario" ? scenarioTypeGroups(draft, core) : null;
  const empty = !draft.types.length && !(groups?.referenced.length ?? 0);
  if (empty)
    return (
      <EmptyState
        className="flex-none"
        icon={Boxes}
        title={t("还没有对象类型")}
        description={layer === "core" ? t("从平台映射包或模板开始最快。") : t("导入一份场景定义，或者在定义里引用共享核心的类型。")}
        action={canEdit ? <Button onClick={layer === "core" ? onStart : onImport}>{layer === "core" ? t("从模板开始") : t("导入定义")}</Button> : undefined}
      />
    );
  return (
    <div className="flex flex-col gap-6">
      {groups ? (
        <>
          <section className="flex flex-col gap-2">
            <SectionHead title={t("本场景的")} description={t("这个场景自己的对象类型，名字带场景标识前缀。")} />
            {groups.own.length ? (
              <TypeList types={groups.own} marks={marks} onOpen={(ty) => setOpened({ type: ty, def: draft, core: false, extension: [] })} />
            ) : (
              <p className="m-0 text-ui text-ink-3">{t("还没有本场景自己的对象类型。")}</p>
            )}
          </section>
          <section className="flex flex-col gap-2">
            <SectionHead title={t("引用的核心类型")} description={t("来自共享核心，只读；本场景可以给它们加扩展属性和关系。要改核心定义，在共享核心里改。")} />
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
                            {t("核心")}
                          </StatusPill>
                        </span>
                        <span className="text-caption text-ink-3">
                          <Code>{r.name}</Code>
                          {" · "}
                          {r.type ? typeOrigin(r.type) : t("共享核心里还没有发布这个类型")}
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
              <p className="m-0 text-ui text-ink-3">{t("还没有引用共享核心的类型。")}</p>
            )}
          </section>
        </>
      ) : (
        <TypeList types={draft.types} marks={marks} onOpen={(ty) => setOpened({ type: ty, def: draft, core: false, extension: [] })} />
      )}
      {opened && <TypeDrawer opened={opened} marks={opened.core ? null : marks} typeTitle={typeTitle} onClose={() => setOpened(null)} onViewObjects={onViewObjects} />}
    </div>
  );
}

function TypeList({ types, marks, onOpen }: { types: ObjectTypeDef[]; marks: DiffMarks; onOpen: (t: ObjectTypeDef) => void }) {
  return (
    <ul aria-label={t("tab::对象类型")} className="m-0 flex list-none flex-col rounded-lg border border-border-soft bg-surface p-0">
      {types.map((ty) => (
        <li key={ty.name} className="border-b border-divider last:border-b-0">
          <button type="button" data-ontology-type={ty.name} onClick={() => onOpen(ty)} className="flex w-full items-center gap-3 px-4 py-3 text-left outline-none hover:bg-hover focus-visible:shadow-focus">
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="flex flex-wrap items-center gap-2">
                <span data-user-content className="min-w-0 truncate text-ui font-medium text-ink">{ty.title || ty.name}</span>
                <MarkPill mark={marks.types.get(ty.name)} />
              </span>
              <span className="text-caption text-ink-3">
                <Code>{ty.name}</Code>
                {" · "}
                {[KIND_LABEL[ty.kind], typeOrigin(ty), COUNT.properties(ty.properties.filter((p) => !p.retired).length)].join(" · ")}
              </span>
              {!!ty.synonyms?.length && <span data-user-content className="truncate text-caption text-ink-3">{t("也叫：{names}", { names: joinList(ty.synonyms) })}</span>}
            </span>
            <ChevronRight aria-hidden className="size-4 shrink-0 text-ink-3" />
          </button>
        </li>
      ))}
    </ul>
  );
}

/** 类型抽屉：属性表、来源、约束、关系、相关指标与动作、「查看实例」（关系图点节点也打开它） */
export function TypeDrawer({ opened, marks, typeTitle, onClose, onViewObjects }: { opened: Opened; marks: DiffMarks | null; typeTitle: (name: string) => string; onClose: () => void; onViewObjects: (type: string) => void }) {
  const { type: ty, def } = opened;
  const rel = relatedOf(def, ty.name);
  const props = ty.properties.filter((p) => !p.retired);
  const key = (p: string) => ty.primaryKey.includes(p);
  return (
    <Drawer
      open
      onClose={onClose}
      width={640}
      eyebrow={opened.core ? t("共享核心 · 对象类型") : t("对象类型")}
      title={<span data-user-content>{ty.title || ty.name}</span>}
      description={ty.description ? <span data-user-content>{ty.description}</span> : undefined}
      footerStart={
        <Button variant="ghost" onClick={() => onViewObjects(ty.name)}>
          <Table2 />
          {t("查看实例")}
        </Button>
      }
      footer={
        <Button variant="secondary" onClick={onClose}>
          {t("关闭")}
        </Button>
      }
    >
      <div data-ontology-type-drawer={ty.name} className="flex flex-col gap-5">
        <dl className="m-0 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5 text-ui">
          <dt className="text-ink-3">{t("名称")}</dt>
          <dd className="m-0 min-w-0">
            <Code>{ty.name}</Code>
          </dd>
          <dt className="text-ink-3">{t("类别")}</dt>
          <dd className="m-0">{KIND_LABEL[ty.kind]}</dd>
          <dt className="text-ink-3">{t("数据")}</dt>
          <dd className="m-0">{typeOrigin(ty)}</dd>
          <dt className="text-ink-3">{t("主键")}</dt>
          <dd className="m-0 min-w-0">{ty.primaryKey.map((k) => <Code key={k} className="mr-1">{k}</Code>)}</dd>
          {ty.timeProperty && (
            <>
              <dt className="text-ink-3">{t("时间属性")}</dt>
              <dd className="m-0">
                <Code>{ty.timeProperty}</Code>
              </dd>
            </>
          )}
          {!!ty.synonyms?.length && (
            <>
              <dt className="text-ink-3">{t("同义词")}</dt>
              <dd data-user-content className="m-0">{joinList(ty.synonyms)}</dd>
            </>
          )}
        </dl>

        <section className="flex flex-col gap-2">
          <h3 className="m-0 text-ui font-semibold text-ink">{t("属性")}</h3>
          <Table containerClassName="rounded-lg border border-border-soft">
            <TableHeader>
              <TableRow>
                <TableHead>{t("名称")}</TableHead>
                <TableHead>{t("类型")}</TableHead>
                <TableHead>{t("标记")}</TableHead>
                <TableHead>{t("来源字段")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {props.map((p) => (
                <PropRow key={p.name} p={p} isKey={key(p.name)} fields={sourceFieldsOf(ty, p.name)} mark={marks?.properties.get(`${ty.name}/${p.name}`)} />
              ))}
              {opened.extension.map((p) => (
                <PropRow key={`ext:${p.name}`} p={p} isKey={false} fields={[]} extension />
              ))}
            </TableBody>
          </Table>
        </section>

        {!!ty.sources?.length && (
          <section className="flex flex-col gap-2">
            <h3 className="m-0 text-ui font-semibold text-ink">{t("来源")}</h3>
            <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-ui">
              {ty.sources.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center gap-x-2 text-ink-2">
                  <span className="font-medium text-ink">{s.integration}</span>
                  <span aria-hidden>·</span>
                  <Code>{s.action}</Code>
                  {s.pack && <span className="text-caption text-ink-3">{t("平台映射包 {platform} v{version}", { platform: s.pack.platform, version: s.pack.version })}</span>}
                </li>
              ))}
            </ul>
          </section>
        )}

        {(rel.constraints.length > 0 || rel.links.length > 0 || rel.metrics.length > 0 || rel.actions.length > 0) && (
          <section className="flex flex-col gap-2">
            <h3 className="m-0 text-ui font-semibold text-ink">{t("相关")}</h3>
            <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-ui text-ink-2">
              {rel.constraints.map((c) => (
                <li key={`c:${c.name}`} data-user-content>
                  {t("约束")} · {c.message} · <span className="text-caption text-ink-3">{SEVERITY_LABEL[c.severity]}</span>
                </li>
              ))}
              {rel.links.map((l) => (
                <li key={`l:${l.name}`} data-user-content>
                  {t("关系")} · {`${typeTitle(l.from)} ${l.title} → ${typeTitle(l.to)}`}
                </li>
              ))}
              {rel.metrics.map((m) => (
                <li key={`m:${m.name}`} data-user-content>
                  {t("指标")} · {m.title}
                </li>
              ))}
              {rel.actions.map((a) => (
                <li key={`a:${a.name}`} data-user-content>
                  {t("动作")} · {a.title}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </Drawer>
  );
}

function PropRow({ p, isKey, fields, mark, extension }: { p: PropertyDef; isKey: boolean; fields: string[]; mark?: ReturnType<DiffMarks["properties"]["get"]>; extension?: boolean }) {
  const flags = [isKey && t("主键"), p.required && t("必填"), p.unique && t("唯一"), p.pii && p.pii !== "none" && PII_LABEL[p.pii], extension && t("本场景扩展")].filter(Boolean) as string[];
  return (
    <TableRow data-ontology-prop={p.name}>
      <TableCell className="align-top">
        <span className="flex flex-col gap-0.5">
          <span className="flex flex-wrap items-center gap-1.5">
            <span data-user-content className="text-ink">{p.title || p.name}</span>
            <MarkPill mark={mark} />
          </span>
          {p.title && p.title !== p.name && <Code className="self-start">{p.name}</Code>}
        </span>
      </TableCell>
      <TableCell className="align-top whitespace-nowrap text-ink-2">{PROPERTY_TYPE_LABEL[p.type] ?? p.type}</TableCell>
      <TableCell className="align-top text-caption text-ink-2">{flags.join(" · ") || "—"}</TableCell>
      <TableCell className="align-top">{fields.length ? fields.map((f) => <Code key={f} className="mr-1">{f}</Code>) : <span className="text-ink-3">—</span>}</TableCell>
    </TableRow>
  );
}
