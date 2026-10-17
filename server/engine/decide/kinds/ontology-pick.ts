// 决策服务的一道题：多个场景本体时，这句话要用哪个（评估 docs/product-review/jev-decisions/README.md 的 a 项；多语言实测见设计 §3.4）。
// 选项：候选场景的标识（最多 12 个）+ 「都不相关」（NO_ONTOLOGY）。每个候选写「名称（英文名）: 英文说明 Covers: 英文叫法」：
//   名称保留原文（用户多半照原名说）；说明与叫法用英文（server/ontology/candidate-en.ts 按本体版本生成并缓存）——
//   西语 / 韩语问法上，候选英文比候选中文从 67.5% 回到 77.5%。还没有英文时用原文（与评估 v2 逐字节相同）。
// 读答案：最高概率 ≥ 0.8 且领先 ≥ 0.1 → one；≥ 2 个概率 ≥ 0.1 → ask；「都不相关」≥ 0.8 → none；其余拿不准（交给主模型）。
import type { ClassifierContext, ClassifierResult } from "@earendil-works/pi-ai";
import { NO_ONTOLOGY, readOntologyPick, type OntologyPick } from "../../durable/classifier.ts";
import type { DecisionKindSpec } from "../index.ts";

export const PICK_BUDGET_MS = 600;
export const PICK_THRESHOLDS = { pick: 0.8, margin: 0.1, ask: 0.1 } as const;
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

export const NONE_CRITERION =
  "No specific scenario: everyday questions about current/live advertising data (today, yesterday, last week, this month, by channel, Meta/Google spend or ROAS) that the shared live data answers, non-data requests (writing copy, translating, chit-chat), or data none of the scenarios has";
export const PICK_INSTRUCTIONS =
  "A marketing analytics assistant has several saved business scenarios (each a fixed dataset, often for one past promotion). Which scenario's data does the user's message need? Pick a scenario only when the message names it or clearly implies it (synonyms, its dates, its metrics). If several scenarios fit equally and the user did not say which (e.g. 'our big sales', 'which promotion'), spread the probability across them.";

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
