// WP16（场景选择收尾）的 E-repro 判法：tests/fixtures/lang-repro/wp16.json 的 check.kind → 判法，由 tests/lang-wp2-repro.test.ts 登记调用。
// 例句当用户的话，放进「双 11 / 618 / 会员积分」三个场景的目录里，只看结构：关键词打分（只认目录里写的叫法）、要不要问意图判断、
// 意图判断拿不准时交给主模型的候选与「开头不强制先问」。端到端见 tests/jev-ontology-pick.test.ts。
import { handoffCandidates, relevantFromPick, shouldPick } from "../server/ontology/ontology-pick.ts";
import { rankCatalog, relevantScenarios, type CatalogEntry } from "../server/ontology/summary.ts";
import { submitSceneAsk } from "../server/ontology/scene-ask.ts";
import * as dict from "../shared/ontology/term-dictionary.ts";
import type { RankedEntry } from "../server/ontology/kumi-scope.ts";

type C = Record<string, any>;
const entry = (slug: string, title: string, triggers: string[], words: string[]): CatalogEntry => ({
  id: "onto_" + slug,
  slug,
  layer: "scenario",
  title,
  v: 1,
  description: `${title}的复盘。`,
  types: 2,
  triggers,
  terms: [[title, 3], [slug, 3], ...triggers.map((w) => [w, 2] as [string, number]), ...words.map((w) => [w, 1] as [string, number])],
});
const ENTRIES = [entry("double11", "双 11 投放", ["双 11", "双11", "大促"], ["花费", "ROAS"]), entry("promo618", "618 投放", ["618", "年中大促"], ["花费", "ROAS"]), entry("points", "会员积分", ["积分兑换量"], ["会员"])];
const slugs = (xs: { slug: string }[] | null | undefined) => (xs ?? []).map((e) => e.slug);

export const WP16_CHECKERS: Record<string, (c: C) => string[]> = {
  /** #90：没点名的说法（「광군제」）——要问意图判断；拿不准时交给主模型：relevant 清空、候选按判断给的概率列、开头不强制出场景卡 */
  wp16_handoff: (c) => {
    const out: string[] = [];
    const text = String(c.input);
    const ranked = rankCatalog(ENTRIES, { userText: text }) as RankedEntry[];
    const relevant = relevantScenarios(ranked) as RankedEntry[];
    if (!shouldPick(relevant, text, ranked)) out.push("没问意图判断（按关键词当成点名）");
    if (relevantFromPick(null, ranked) !== null) out.push("拿不准时改了 relevant");
    const handoff = handoffCandidates({ probs: c.probs }, ranked, relevant);
    if (slugs(handoff).join() !== String(c.handoff)) out.push(`交给模型的候选是 ${slugs(handoff).join(",")}，期望 ${c.handoff}`);
    const tc = { userText: text, askUser: "on", ontologyInUse: new Set<string>(), ontologyCatalog: { entries: ranked, relevant: [], scopes: new Map(), pick: { handoff, keyword: relevant } } } as never;
    if (submitSceneAsk(tc, [])) out.push("拿不准时开头就强制先问场景");
    return out;
  },
  /** #151：别的语言里的说法不再按英日词表换成中文叫法打分（词表已删）；关键词没命中 → 由意图判断按整句话选 */
  wp16_no_term_table: (c) => {
    const out: string[] = [];
    const text = String(c.input);
    if ("withZhTerms" in dict) out.push("词表 withZhTerms 还在");
    const ranked = rankCatalog(ENTRIES, { userText: text }) as RankedEntry[];
    if (ranked.some((e) => e.score > 0)) out.push(`关键词命中了 ${ranked.filter((e) => e.score > 0).map((e) => e.slug).join(",")}`);
    if (!shouldPick(relevantScenarios(ranked), text, ranked)) out.push("没问意图判断");
    return out;
  },
};
