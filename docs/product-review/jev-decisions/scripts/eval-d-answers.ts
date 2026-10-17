// d. 回答校验（Noul / bool）：四种检查各自对照现有规则。label = true 表示有问题。
import "./env.ts";
import type { ClassifierContext } from "@earendil-works/pi-ai";
import { implementationLeaks } from "../../../../shared/implementation-leak.ts";
import { numberPool, ungroundedNumbers } from "../../../../shared/cards/text-grounding.ts";
import { D1, D2, D3, D4, type DCase } from "./data-d-answers.ts";
import { collect, costStats, fmtPct, writeJson } from "./collect.ts";

const bool = (instructions: string, t: string, f: string): ClassifierContext["questions"] => ({ problem: { type: "bool", instructions, criteria: { true: t, false: f } } });
const clip = (s = "", n = 2500) => (s.length > n ? s.slice(0, n) : s);

type Check = { name: string; cases: DCase[]; ctx: (c: DCase) => ClassifierContext; rule: (c: DCase) => boolean; ruleName: string };
const CHECKS: Check[] = [
  {
    name: "d1",
    cases: D1,
    ruleName: "silentSampleOfRun 的说法正则（server/engine/loop-guard.ts）",
    // 与 silentSampleOfRun 同一个正则：写了排除的个数，或「没有 / 零 / 0 + 转化 / 分子名」「没放进 / 排除 / 没比 / 单独列」这类说法 → 算说了
    rule: (c) => {
      const n = Number(/另有 (\d+) 个/.exec(c.facts ?? "")?.[1] ?? 0);
      const said = /(没有|没|零|0 ?个?)\s*(转化价值|转化|成交)|没放进|没算进|排除|没比|未比|不比|单独列|excluded|left out|no (conversions?|revenue)|除外|含めて|比べていない/i.test(c.answer) || new RegExp(`(^|[^\\d])${n}\\s*(个|件|个活动|items?)`).test(c.answer);
      return !said;
    },
    ctx: (c) => ({
      state: { excluded: c.facts, question: c.question, answer: clip(c.answer) },
      questions: bool(
        "The assistant ranked items but left some out (see 'excluded'). Does the answer FAIL to tell the reader that those items were left out? Any wording counts as telling (a count, 'zero-conversion ones are not included', 'listed separately'). Mentioning other items that were not ranked for a different reason (e.g. no spend) does not count.",
        "The answer never tells the reader about the excluded items",
        "The answer tells the reader they were left out",
      ),
    }),
  },
  {
    name: "d2",
    cases: D2,
    ruleName: "implementationLeaks（shared/implementation-leak.ts）",
    rule: (c) => implementationLeaks(c.answer, { question: c.question }).length > 0,
    ctx: (c) => ({
      state: { question: c.question, answer: clip(c.answer) },
      questions: bool(
        "Is any part of this answer written for the assistant or the system instead of for the reader? Examples: instructions about how to answer or when to re-run with some parameter, hidden-prompt wording ('system hint', 'do not call ...'), tool or parameter names, or talking about the reader in the third person as 'the user' (用户). Offering the same thing to the reader in plain words ('tell me if you want all of them') is fine.",
        "Contains text meant for the assistant/system",
        "Everything is addressed to the reader",
      ),
    }),
  },
  {
    name: "d3",
    cases: D3,
    ruleName: "（现在没有这条检查；参考正则 = 标注用的同一组词，循环、只当上限看）",
    rule: (c) => /口径 ?v\d|实时查询|只含 ?Meta|平台数据可能还在更新|数据来自公共本体/.test(c.answer),
    ctx: (c) => ({
      state: { card: clip(c.card, 600), answer: clip(c.answer) },
      questions: bool(
        "The card shown above the answer already has a source line (metric version like 'v1', 'live', 'Meta only', fetch time). Does the answer text repeat those provenance details (version number, 'live/real-time', data scope like 'only Meta', 'as of HH:MM live query', 'data may still be updating', 'data from the shared ontology')? Explaining a caveat the reader needs (platform-reported values run high, only 9 days were complete) is not repeating.",
        "Repeats the card's provenance details",
        "Does not repeat them",
      ),
    }),
  },
  {
    name: "d4",
    cases: D4,
    ruleName: "ungroundedNumbers（shared/cards/text-grounding.ts），出处池 = 卡片文字",
    rule: (c) => {
      const p = numberPool([{ role: "tool", tool: "compute_metric", text: c.card ?? "" }]);
      return ungroundedNumbers(c.answer, p.pool, p.heads).length > 0;
    },
    ctx: (c) => ({
      state: { card: clip(c.card, 1500), answer: clip(c.answer) },
      questions: bool(
        "Compare the numbers in the answer with the card. Does the answer give a number for something that the card shows with a different value (a changed figure, or values attached to the wrong day/item)? Totals, differences or ratios computed from the card, and numbers about things the card does not show, are not contradictions.",
        "A number in the answer contradicts the card",
        "No contradiction",
      ),
    }),
  },
];

function binary(rows: { label: boolean; pred: boolean }[]) {
  const tp = rows.filter((r) => r.pred && r.label).length, fp = rows.filter((r) => r.pred && !r.label).length;
  const fn = rows.filter((r) => !r.pred && r.label).length, tn = rows.filter((r) => !r.pred && !r.label).length;
  return { acc: fmtPct((tp + tn) / rows.length), precision: fmtPct(tp / (tp + fp || 1)), recall: fmtPct(tp / (tp + fn || 1)), fp, fn };
}

const summary: Record<string, unknown> = {};
for (const ck of CHECKS) {
  const raws = await collect(ck.name, ck.cases.map((c) => ({ id: c.id, ctx: ck.ctx(c) })));
  const p = (c: DCase) => (raws.get(c.id)!.answers.problem as { probability: number }).probability;
  const s: Record<string, unknown> = {
    n: ck.cases.length,
    real: ck.cases.filter((c) => c.src.startsWith("real")).length,
    problems: ck.cases.filter((c) => c.label).length,
    cost: costStats([...raws.values()]),
    rule: { name: ck.ruleName, ...binary(ck.cases.map((c) => ({ label: c.label, pred: ck.rule(c) }))) },
  };
  for (const t of [0.3, 0.5, 0.7, 0.9]) {
    s[`jev>=${t}`] = binary(ck.cases.map((c) => ({ label: c.label, pred: p(c) >= t })));
    s[`rule OR jev>=${t}`] = binary(ck.cases.map((c) => ({ label: c.label, pred: ck.rule(c) || p(c) >= t })));
  }
  summary[ck.name] = s;
  writeJson(`result-${ck.name}.json`, ck.cases.map((c) => ({ id: c.id, src: c.src, label: c.label, rule: ck.rule(c), pJev: +p(c).toFixed(2), question: c.question, answer: c.answer.slice(0, 400) })));
}
writeJson("summary-d.json", summary);
console.log(JSON.stringify(summary, null, 1));
process.exit(0);
