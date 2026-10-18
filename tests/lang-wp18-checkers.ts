// WP18（检索只作排序）的 E-repro 判法：tests/fixtures/lang-repro/wp18.json 的 check.kind → 判法，由 tests/lang-wp2-repro.test.ts 登记调用。
// 检索词只用来排序候选，不用来判「有 / 没有」；匹配按 shared/text 的 fold + words（整词），与语言无关。
import { historyAutoPicks, queryTokens, rankHistory } from "../shared/personal-memory.ts";
import { contextCountNote } from "../shared/ontology/context.ts";
import { CATALOG_QUERY_DESCRIPTION, findEntry, searchCatalog } from "../server/ontology/kumi-scope.ts";
import type { CatalogEntry } from "../server/ontology/summary.ts";

type C = Record<string, any>;

const entry = (o: Partial<CatalogEntry> & Pick<CatalogEntry, "id" | "slug" | "layer" | "title">): CatalogEntry => ({ v: 1, description: "", types: 1, triggers: [], terms: [[o.title, 3]], ...o });
/** 判法用的目录：公共本体（中文名）+ 一个场景（中文名，带英文叫法） */
export const WP18_CATALOG: CatalogEntry[] = [
  entry({ id: "ont_core", slug: "core", layer: "core", title: "公共本体" }),
  entry({ id: "ont_promo", slug: "promo", layer: "scenario", title: "大促复盘", terms: [["大促复盘", 3], ["promo", 3], ["销售额", 1], ["sales", 1]] }),
];

export const WP18_CHECKERS: Record<string, (c: C) => string[]> = {
  /** #74：往期对话自动注入——只因虚词（de / la / el / que）对上的不注入；有两个以上有区分度的整词对上才注入 */
  history_auto: (c) => {
    const got = historyAutoPicks(rankHistory(String(c.query), c.docs as { id: string; text: string }[])).map((h) => h.id);
    return JSON.stringify(got) === JSON.stringify(c.auto) ? [] : [`期望自动注入 ${JSON.stringify(c.auto)}，实际 ${JSON.stringify(got)}`];
  },
  /** #74：分词按 Intl.Segmenter 整词切（campaña 不会被切成 campa），整词才算对上 */
  history_tokens: (c) => {
    const t = queryTokens(String(c.text));
    const out: string[] = [];
    for (const w of c.has as string[]) if (!t.includes(w)) out.push(`缺词 ${w}：${t.join("|")}`);
    for (const w of (c.not as string[]) ?? []) if (t.includes(w)) out.push(`多了 ${w}：${t.join("|")}`);
    if (c.notMatch) {
      const r = rankHistory(String(c.text), [{ id: "x", text: String(c.notMatch) }]);
      if (r[0].score > 0) out.push(`「${c.notMatch}」被当成对上了：${r[0].matched.join("|")}`);
    }
    return out;
  },
  /** #91：有背景条目就附条数——不看用户的话怎么问（「¿por qué?」「왜」都一样） */
  context_count_note: (c) => {
    const note = contextCountNote(c.counts as { title: string; count: number }[], c.period);
    const out: string[] = [];
    if (!note) out.push("没有附上背景条数");
    else for (const s of c.contains as string[]) if (!note.includes(s)) out.push(`提示里没有「${s}」：${note}`);
    if (contextCountNote([], c.period) !== null) out.push("没有背景条目时也附了提示");
    return out;
  },
  /** #143：目录检索照旧（只认目录里的写法），工具说明让模型用英文或 id 查 */
  catalog_query: (c) => {
    const out: string[] = [];
    const got = (q: string) => searchCatalog(WP18_CATALOG, q).map((e) => e.slug);
    if (JSON.stringify(got(String(c.query))) !== JSON.stringify(c.hits)) out.push(`「${c.query}」找到 ${JSON.stringify(got(String(c.query)))}`);
    if (JSON.stringify(got(String(c.english))) !== JSON.stringify(c.englishHits)) out.push(`「${c.english}」找到 ${JSON.stringify(got(String(c.english)))}`);
    if (!/英文/.test(CATALOG_QUERY_DESCRIPTION) || !/标识|id/.test(CATALOG_QUERY_DESCRIPTION)) out.push(`工具说明没让模型用英文或 id 查：${CATALOG_QUERY_DESCRIPTION}`);
    return out;
  },
  /** #144：ontology 参数只认 id / 标识；名称（任何语言）都不认 */
  catalog_entry: (c) => {
    const out: string[] = [];
    if (findEntry(WP18_CATALOG, String(c.want))) out.push(`「${c.want}」不该认出`);
    for (const [want, slug] of Object.entries(c.ok as Record<string, string>)) if (findEntry(WP18_CATALOG, want)?.slug !== slug) out.push(`「${want}」应认成 ${slug}，实际 ${findEntry(WP18_CATALOG, want)?.slug ?? "没有"}`);
    for (const want of c.names as string[]) if (findEntry(WP18_CATALOG, want)) out.push(`名称「${want}」不该认出`);
    return out;
  },
};
