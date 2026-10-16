// 对外工具用的本体范围（与主助手 Kumi 的目录模式同一套：server/ontology/kumi-scope.ts、summary.ts）：
// - 按调用者本人（去掉 trusted）的查看权限装全部已发布的本体；
// - 给了 ontology（标识、id 或名称）就用那一套（场景总带上公共本体）；
// - 没给：只有公共本体 + 至多一个场景时用全部；否则按名字找（「场景标识.名字」、公共本体里有、只在一个场景里有），找不到就请调用方先看目录、指明 ontology。
// 一次请求内缓存（工具调用之间不共享：权限、发布状态可能变）。
import { fail, type Context } from "../store.ts";
import { listAssets } from "../assets/repo.ts";
import { loadRuntime, type OntologyRuntime } from "../ontology/runtime.ts";
import { catalogEntries, type CatalogEntry } from "../ontology/summary.ts";
import { findEntry } from "../ontology/kumi-scope.ts";
import { normalizeText } from "../../shared/ontology/normalize-text.ts";

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });

export type Catalog = { rt: OntologyRuntime | null; entries: CatalogEntry[]; scopes: Map<string, OntologyRuntime> };

/** 调用者看得到的全部已发布本体（不装动作） */
export async function loadCatalog(ctx: Context): Promise<Catalog> {
  const user = asUser(ctx);
  const ids = (await listAssets(user, { kinds: ["ontology"], withData: false })).filter((a) => Number((a.summary as { v?: unknown } | undefined)?.v) > 0).map((a) => a.id);
  if (!ids.length) return { rt: null, entries: [], scopes: new Map() };
  const rt = await loadRuntime(user, { ids, actions: [] });
  if (!rt.types.size) return { rt: null, entries: [], scopes: new Map() };
  return { rt, entries: catalogEntries(rt), scopes: new Map() };
}

/** 没有可用的本体时的错误（人话，带下一步） */
export function noOntology(): never {
  fail(404, "这个工作空间还没有你能查看的已发布本体：先在 Kumi 里搭建并发布本体（或请有权限的人分享给你）", undefined, { code: "ontology_unavailable" });
}

const catalogList = (entries: CatalogEntry[]) =>
  entries
    .map((e) => `${e.title}（${e.slug}）`)
    .slice(0, 12)
    .join("、");

async function scopeRuntime(ctx: Context, cat: Catalog, e: CatalogEntry): Promise<OntologyRuntime> {
  const hit = cat.scopes.get(e.id);
  if (hit) return hit;
  const core = cat.entries.find((x) => x.layer === "core");
  const ids = e.layer === "core" || !core ? [e.id] : [core.id, e.id];
  const rt = await loadRuntime(asUser(ctx), { ids, actions: [] });
  if (!rt.types.size) fail(403, "你已经看不到本体「{name}」了", { name: e.title });
  cat.scopes.set(e.id, rt);
  return rt;
}

/** 名字在不在这个运行时里（类型 / 指标的全名、短名、标题、同义词） */
function hasName(rt: OntologyRuntime, name: string): boolean {
  const n = normalizeText(name);
  if (rt.types.has(name) || rt.metrics.has(name)) return true;
  for (const t of rt.types.values()) if ([t.name.split(".").pop(), t.title, ...(t.synonyms ?? [])].some((x) => x && normalizeText(x) === n)) return true;
  for (const m of rt.metrics.values()) if ([m.name.split(".").pop(), m.def.title, ...(m.def.synonyms ?? [])].some((x) => x && normalizeText(x) === n)) return true;
  return false;
}

/**
 * 这次调用在哪一套本体上算。want = ontology 参数；name = 要找的类型 / 指标名（没给 ontology 时据此推断）。
 * 返回运行时与目录条目（全部时 entry 为 null）。
 */
export async function pickScope(ctx: Context, cat: Catalog, want: string | undefined, name: string | undefined): Promise<{ rt: OntologyRuntime; entry: CatalogEntry | null }> {
  if (!cat.rt) noOntology();
  if (want?.trim()) {
    const e = findEntry(cat.entries, want);
    if (!e) fail(400, "没有本体「{name}」。可以用的有：{list}；先用 kumi_describe_ontology 看目录", { name: want.slice(0, 80), list: catalogList(cat.entries) }, { code: "unknown_ontology" });
    return { rt: await scopeRuntime(ctx, cat, e!), entry: e! };
  }
  const scenarios = cat.entries.filter((e) => e.layer === "scenario");
  if (scenarios.length <= 1) return { rt: cat.rt!, entry: null };
  if (name?.includes(".")) {
    const e = scenarios.find((x) => x.slug === name.split(".")[0]);
    if (e) return { rt: await scopeRuntime(ctx, cat, e), entry: e };
  }
  const core = cat.entries.find((e) => e.layer === "core");
  if (name && core) {
    const rt = await scopeRuntime(ctx, cat, core);
    if (hasName(rt, name)) return { rt, entry: core };
  }
  if (name) {
    const hits: CatalogEntry[] = [];
    for (const e of scenarios) if (hasName(await scopeRuntime(ctx, cat, e), name)) hits.push(e);
    if (hits.length === 1) return { rt: await scopeRuntime(ctx, cat, hits[0]), entry: hits[0] };
    if (hits.length > 1) fail(400, "「{name}」在几套本体里都有（{list}）：请在 ontology 参数里指明用哪一套", { name: name.slice(0, 80), list: catalogList(hits) }, { code: "ontology_ambiguous" });
  }
  fail(400, "请指明用哪个本体（ontology 参数写目录里的标识）。可以用的有：{list}；先用 kumi_describe_ontology 看目录", { list: catalogList(cat.entries) }, { code: "ontology_required" });
}
