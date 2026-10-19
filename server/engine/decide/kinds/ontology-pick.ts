// 决策服务的一道题：多个场景本体时，这句话要用哪个（评估 docs/product-review/jev-decisions/README.md 的 a 项；多语言实测见设计 §3.4）。
// 选项：候选场景的标识（最多 12 个）+ 「都不相关」（NO_ONTOLOGY）。每个候选写「名称（英文名）: 英文说明 Covers: 英文叫法」：
//   名称保留原文（用户多半照原名说）；说明与叫法用英文（server/ontology/candidate-en.ts 按本体版本生成并缓存）——
//   西语 / 韩语问法上，候选英文比候选中文从 67.5% 回到 77.5%。还没有英文时用原文（与评估 v2 逐字节相同）。
// 读答案：最高概率 ≥ 0.8 且领先 ≥ 0.8 → one；≥ 2 个概率 ≥ 0.1 → ask；「都不相关」≥ 0.8 → none；其余拿不准（交给主模型）。
import type { ClassifierContext, ClassifierResult } from "@earendil-works/pi-ai";
import { NO_ONTOLOGY, readOntologyPick, type OntologyPick } from "../../durable/classifier.ts";
import type { DecisionKindSpec } from "../index.ts";

/**
 * 预算 900ms（WP16）：稳定性里服务端的判断耗时 P50 约 430ms、P90 约 610ms（同一台机器单独测 P50 388 / P90 419ms，多出来的是启动时事件循环忙），
 * 600ms 时约四成超时、交给主模型后「연중 세일」这类问法选不出场景。等待和其余启动步骤并行，只在它们先做完时多等差额。
 */
export const PICK_BUDGET_MS = 900;
/**
 * margin 0.8（WP16）：最高的要领先第二个 0.8 才算选定，否则按「几个都可能」（≥ 2 个 ≥ 0.1）或拿不准处理——两个场景都有同一类叫法时
 * （会员积分 / 会员复购都按会员等级看订单金额）不再选错。评估（15 种写法）：0.1 → 0.8 平均 87.7% → 91.4%，选错超过 2 次的语言 12 → 0（选错比不问更糟）。
 */
export const PICK_THRESHOLDS = { pick: 0.8, margin: 0.8, ask: 0.1 } as const;
/** 每个候选最多写几个叫法 */
export const COVERS_MAX = 12;
/** 用户的话最多带多少字 */
const MESSAGE_MAX = 500;

/** 候选的英文写法（名称的英文、一句英文说明、英文叫法）；没有的字段用原文 */
export type CandidateEn = { name?: string; description?: string; covers?: string[] };
export type PickCandidate = { slug: string; title: string; description: string; terms: [string, number][]; en?: CandidateEn };
export type PickInput = { message: string; candidates: PickCandidate[] };

/** 一个候选覆盖的叫法（原文）：触发词、分群 / 指标 / 类型的叫法（目录匹配用的词里去掉名称与标识），最多 12 个 */
export function coversOf(e: Pick<PickCandidate, "terms">): string[] {
  return [...new Set(e.terms.filter(([, w]) => w < 3).map(([w]) => w.trim()).filter(Boolean))].slice(0, COVERS_MAX);
}

/** 一个候选给分类器看的一行（也用在交给主模型时的 ontology_hint 里） */
export function candidateLine(c: PickCandidate): string {
  const name = c.en?.name && c.en.name !== c.title ? `${c.title} (${c.en.name})` : c.title;
  // 有英文写法时叫法只写英文（实测「英文 + 原文叫法」：中文问法持平，但韩语 / 泰语掉回 70%，token 多 40%；见 eval-a-cand-en.ts）
  const covers = c.en?.covers?.length ? c.en.covers.slice(0, COVERS_MAX) : coversOf(c);
  return `${name}: ${c.en?.description || c.description} Covers: ${covers.join(", ")}`;
}

// 写法（WP16，server/evals/multilingual/run-pick-variants.ts 的 a 变体；15 种写法 1,174 条：平均 76.1% → 91.5%）：
//   - 说清场景多是「某次活动」、也有「一块持续的数据」（搜索广告、店铺订单…），后者也回答这块数据最近一段的问题（「搜索广告上周的 CPA」以前多判拿不准）；
//   - 泛指促销（比较几次、「哪次促销」「大促期间」「across our promotions」）时把概率平摊到各促销场景，不选「都不相关」（J04-26：以前「都不相关」0.9）；
//   - 「都不相关」只指全部广告最近一段的实时数据、非数据请求、没有的数据，并写明不用于泛指促销。
export const NONE_CRITERION =
  "No specific scenario: everyday questions about the shared live advertising data for a recent period across all ads (today, yesterday, last week, this month, by channel, Meta/Google spend or ROAS) that no scenario covers specifically, non-data requests (writing copy, translating, chit-chat), or data none of the scenarios has. Not for questions about past promotions or sales events in general";
export const PICK_INSTRUCTIONS =
  "A marketing analytics assistant has saved business scenarios. Each is a fixed dataset: most cover one past promotion or campaign event, some track one ongoing area (search ads, store orders, inventory...). Which scenario's data does the user's message need? Choose a scenario when the message names it or clearly points to it through its synonyms, dates, segments or metrics; a scenario that tracks an ongoing area also answers questions about recent periods in that area. When the message asks about promotions or sales events in general (comparing them, 'which promotion', 'our big sales', 'during the promotions', 'across our promotions') without naming one, spread the probability evenly across all the promotion scenarios instead of choosing 'no specific scenario'.";

export function ontologyPickPrompt(message: string, candidates: PickCandidate[]): ClassifierContext {
  const criteria: Record<string, string> = {};
  for (const c of candidates) criteria[c.slug] = candidateLine(c);
  criteria[NO_ONTOLOGY] = NONE_CRITERION;
  return { state: { message: message.slice(0, MESSAGE_MAX) }, questions: { ontology: { type: "choice", instructions: PICK_INSTRUCTIONS, criteria } } };
}

const showPick = (d: OntologyPick) => (d.kind === "one" ? `one:${d.slug}` : d.kind === "ask" ? `ask:${d.slugs.join(",")}` : "none");

export const ontologyPickKind: DecisionKindSpec<PickInput, OntologyPick> = {
  id: "ontology_pick",
  budgetMs: PICK_BUDGET_MS,
  thresholds: PICK_THRESHOLDS,
  evalSet: "server/evals/multilingual/pick",
  prompt: (i) => ontologyPickPrompt(i.message, i.candidates),
  read(result: ClassifierResult) {
    const v = readOntologyPick(result, PICK_THRESHOLDS);
    if (!v) return null;
    const a = result.answers.ontology;
    const probs = a?.type === "choice" ? a.probabilities : {};
    const p = v.kind === "one" ? probs[v.slug] : v.kind === "none" ? probs[NO_ONTOLOGY] : Math.max(...v.slugs.map((s) => probs[s] ?? 0));
    return { value: v, ...(p !== undefined ? { p } : {}) };
  },
  show: showPick,
};
