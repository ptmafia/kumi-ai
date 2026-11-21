/**
 * ⌘K 的本体搜索索引（界面扫描 I3：⌘K 搜不到本体；docs/copy-style.md §6「搜索会话、本体、资产与设置」）。
 * 只给名字级的东西：看得到的本体（公共 / 场景）、它们的对象类型与指标（名称、标识、同义词、一句话说明），
 * 由界面用共用匹配函数（shared/match.ts：拼音、全半角、去空格）匹配——与本体页、选择器里的搜索同一口径。
 *
 * 权限：本体本身按资产权限过滤（listAssets 只给有查看权限的）；定义用已发布的版本，没发布过的只给能编辑的人看草稿里的
 * （查看者在本体页上也只看得到已发布的内容）。只读：不建公共本体（不像 GET /ontology 那样补建）。
 */
import { In } from "typeorm";
import { repo } from "../db/data-source.ts";
import { AssetOntologies } from "../db/entities.ts";
import type { Context } from "../store";
import { hydrateDetailRow, listAssets } from "../assets/repo";
import { atLeast } from "../assets/acl";
import { parseStoredDef } from "../../shared/ontology/upgrade.ts";
import { isMetricReuse } from "../../shared/ontology/types.ts";
import { coreDisplayName } from "../../shared/ontology/core-titles.ts";
import type { Locale } from "../../shared/i18n/index.ts";

export type OntologySearchIndex = {
  ontologies: { id: string; name: string; layer: "core" | "scenario"; description: string }[];
  types: { ontologyId: string; ontologyName: string; layer: "core" | "scenario"; name: string; title: string; synonyms: string[]; description: string }[];
  metrics: { ontologyId: string; ontologyName: string; layer: "core" | "scenario"; name: string; title: string; synonyms: string[]; description: string }[];
};

/** 每类最多给多少条（40+ 类型的规模下也只是几 KB） */
const CAP = 2000;

export async function ontologySearchIndex(ctx: Context, locale: Locale): Promise<OntologySearchIndex> {
  const visible = await listAssets(ctx, { kinds: ["ontology"] });
  const out: OntologySearchIndex = { ontologies: [], types: [], metrics: [] };
  const locators = visible.map((a) => a.locatorId).filter((x): x is string => !!x);
  const rows = locators.length
    ? await Promise.all((await repo(AssetOntologies).find({ where: { id: In(locators) }, select: { id: true, layer: true, draftSha: true, publishedSha: true, settings: true, v: true } })).map((d) => hydrateDetailRow("ontology", ctx.workspaceId, d)))
    : [];
  const byLocator = new Map(rows.map((r) => [r.id, r]));
  for (const a of visible) {
    const row = a.locatorId ? byLocator.get(a.locatorId) : undefined;
    const layer = row?.layer === "core" || (a.summary as { layer?: string } | undefined)?.layer === "core" ? "core" : "scenario";
    const name = layer === "core" ? coreDisplayName(a.name, locale) : a.name;
    out.ontologies.push({ id: a.id, name, layer, description: a.description ?? "" });
    if (!row) continue;
    // 已发布的定义；没发布过的草稿只给能编辑的人
    const json = row.published ?? (atLeast(a.permission, "edit") ? row.draft : null);
    if (!json) continue;
    let def;
    try {
      def = parseStoredDef(json, row.settings);
    } catch {
      continue;
    }
    for (const ty of def.types) {
      if (out.types.length >= CAP) break;
      out.types.push({ ontologyId: a.id, ontologyName: name, layer, name: ty.name, title: ty.title || ty.name, synonyms: ty.synonyms ?? [], description: ty.description ?? "" });
    }
    for (const m of def.metrics) {
      if (out.metrics.length >= CAP || isMetricReuse(m)) continue;
      out.metrics.push({ ontologyId: a.id, ontologyName: name, layer, name: m.name, title: m.title || m.name, synonyms: m.synonyms ?? [], description: m.description ?? "" });
    }
  }
  return out;
}
