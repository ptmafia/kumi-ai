/**
 * Agent 编辑页「本体」一节的纯函数（docs/superpowers/specs/2026-10-10-ontology-design.md §4.1；计划 M1-7）。
 * - 可选的本体：资源表里的本体摘要（server/resource-summary.ts：layer、slug、v），公共本体排在最前；没发布的也能选（发布后生效）。
 * - 动作：绑定的本体里已发布版本的动作，全名（公共本体原名，场景「slug.name」）；默认一个都不选。
 * - 移除一个本体时，它的动作一并去掉。
 */
import type { AgentConfig, AgentOntologyBinding, Resource } from "../../../shared/types";
import type { ActionDef, Layer, OntologyAssetData } from "../../../shared/ontology/types";
import { scopedName } from "../../../shared/ontology/names";
import { locale, t } from "@/lib/i18n";
import { coreDisplayName } from "../../../shared/ontology/core-titles.ts";
import { LIMITS } from "./model";

export type OntologyOption = { id: string; name: string; description: string; layer: Layer; slug: string; v: number };
export type ActionOption = { name: string; title: string; description?: string; ontologyId: string; ontologyName: string; approval?: string };

type SummaryData = { layer?: Layer; slug?: string; v?: number; description?: string };

export const emptyBinding = (): AgentOntologyBinding => ({ ids: [], actions: [] });
export const bindingOf = (d: Pick<AgentConfig, "ontology">): AgentOntologyBinding => d.ontology ?? emptyBinding();

/** 资源表里的本体（公共本体在前，其余按名字） */
export function ontologyOptions(resources: Resource[]): OntologyOption[] {
  return resources
    .filter((r) => r.kind === "ontology")
    .map((r) => {
      const d = (r.data ?? {}) as SummaryData;
      // 公共本体的默认名按界面语言（走查 12 N13）
      return { id: r.id, name: d.layer === "core" ? coreDisplayName(r.name, locale()) : r.name, description: d.description ?? "", layer: d.layer === "core" ? "core" : "scenario", slug: d.slug ?? "", v: Number(d.v) || 0 } as OntologyOption;
    })
    .sort((a, b) => (a.layer === b.layer ? a.name.localeCompare(b.name) : a.layer === "core" ? -1 : 1));
}

export const layerLabel = (layer: Layer) => (layer === "core" ? t("公共本体") : t("场景"));
/** 版本标签：「v3」；没发布过「未发布」 */
export const versionLabel = (o: Pick<OntologyOption, "v">) => (o.v > 0 ? `v${o.v}` : t("未发布"));

/** 一个本体（详情接口的 data）里已发布的动作 → 选项（全名） */
export function actionOptionsOf(o: { id: string; name: string; data: Pick<OntologyAssetData, "layer" | "slug" | "published"> }): ActionOption[] {
  const actions: ActionDef[] = o.data.published?.actions ?? [];
  return actions.map((a) => ({
    name: scopedName(o.data.layer, o.data.slug, a.name),
    title: a.title || a.name,
    ...(a.description ? { description: a.description } : {}),
    ontologyId: o.id,
    ontologyName: o.name,
    ...(a.approval?.note ? { approval: a.approval.note } : {}),
  }));
}

/** 勾选 / 取消一个本体；取消时去掉属于它的动作。达到上限时不再加 */
export function toggleOntology(b: AgentOntologyBinding, id: string, actionsOf: (id: string) => string[] = () => []): AgentOntologyBinding {
  if (b.ids.includes(id)) {
    const drop = new Set(actionsOf(id));
    return { ids: b.ids.filter((x) => x !== id), actions: b.actions.filter((a) => !drop.has(a)) };
  }
  if (b.ids.length >= LIMITS.ontologyIds) return b;
  return { ...b, ids: [...b.ids, id] };
}

export function toggleAction(b: AgentOntologyBinding, name: string): AgentOntologyBinding {
  if (b.actions.includes(name)) return { ...b, actions: b.actions.filter((x) => x !== name) };
  if (b.actions.length >= LIMITS.ontologyActions) return b;
  return { ...b, actions: [...b.actions, name] };
}

/** 达到上限后，没勾选的本体不能再勾（原因写在悬停里） */
export const ontologyLimitReason = (b: AgentOntologyBinding, id: string): string | null =>
  !b.ids.includes(id) && b.ids.length >= LIMITS.ontologyIds ? t("最多绑定 {n} 个本体", { n: LIMITS.ontologyIds }) : null;

/** 选了、但不在任何绑定本体的已发布版本里的动作（本体改了定义）：列出来好取消 */
export const orphanActions = (b: AgentOntologyBinding, options: ActionOption[]): string[] => b.actions.filter((a) => !options.some((o) => o.name === a));
