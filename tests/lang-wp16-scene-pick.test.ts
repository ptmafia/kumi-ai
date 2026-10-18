// WP16（场景选择收尾）的单元测试：候选英文写法从本体按版本存的多语言叫法里取（server/ontology/candidate-en.ts）、
// 场景说明的英文一句不被叫法的 60 字上限截断、题目写法与阈值（server/engine/decide/kinds/ontology-pick.ts）。端到端见 tests/jev-ontology-pick.test.ts。
import { test } from "node:test";
import assert from "node:assert/strict";
import { candidateEn } from "../server/ontology/candidate-en.ts";
import { candidateLine, NONE_CRITERION, PICK_BUDGET_MS, PICK_INSTRUCTIONS, PICK_THRESHOLDS } from "../server/engine/decide/kinds/ontology-pick.ts";
import { readOntologyPick, NO_ONTOLOGY } from "../server/engine/durable/classifier.ts";
import { cleanLabels, DESCRIBE_REF, type OntologyLabels } from "../shared/ontology/name-labels.ts";

const LONG = "Ad delivery recap for the 2025 Double 11 major promotion (11/1–11/11): spend and ROAS by channel.";
const labels: OntologyLabels = {
  langs: ["en", "ko"],
  at: 0,
  items: { scenario: { en: ["Double 11 campaigns"], ko: ["광군제"] }, "trigger:双11": { en: ["Singles' Day"] }, "metric:spend": { en: ["spend"] }, [DESCRIBE_REF]: { en: [LONG] } },
  src: { scenario: "双 11 投放", "trigger:双11": "双11", "metric:spend": "花费\u0001消耗", [DESCRIBE_REF]: "双 11 的复盘。" },
};
const terms: [string, number][] = [["双 11 投放", 3], ["double11", 3], ["双11", 2], ["高潜活动", 1], ["消耗", 1], ["花费", 1]];

test("候选英文写法：名称取场景名的英文叫法，说明取英文一句，叫法逐个换英文（同义词也认，没有英文的照用原文，去重）", () => {
  assert.deepEqual(candidateEn("ws", { terms, labels }), { name: "Double 11 campaigns", description: LONG, covers: ["Singles' Day", "高潜活动", "spend"] });
  assert.equal(candidateLine({ slug: "double11", title: "双 11 投放", description: "双 11 的复盘。", terms, en: candidateEn("ws", { terms, labels }) }), `双 11 投放 (Double 11 campaigns): ${LONG} Covers: Singles' Day, 高潜活动, spend`);
});

test("候选英文写法：没有叫法、只有别的条目时照用原文", () => {
  assert.equal(candidateEn("ws", { terms, labels: null }), undefined);
  assert.equal(candidateEn("ws", { terms, labels: { ...labels, items: { "metric:spend": { en: ["spend"] } } } }), undefined);
  // 只有说明的英文：名称照用原文
  assert.deepEqual(candidateEn("ws", { terms: [], labels: { ...labels, items: { [DESCRIBE_REF]: { en: [LONG] } } } }), { description: LONG });
});

test("叫法清洗：名字最多 60 字；场景说明的英文一句可以给更长的上限（不截掉日期）", () => {
  const raw = { [DESCRIBE_REF]: { en: [LONG] }, "metric:a": { en: ["x".repeat(80)] } };
  assert.equal(cleanLabels(raw, new Set(["metric:a"]), ["en"])["metric:a"]?.en?.[0]?.length, 60);
  assert.equal(cleanLabels(raw, new Set([DESCRIBE_REF]), ["en"], { max: 300 })[DESCRIBE_REF]?.en?.[0], LONG);
});

test("模型回的叫法 JSON：前后有说明文字、末尾多了一个右括号也能读出来；读不出来照样抛错", async () => {
  const { parseModelJson } = await import("../shared/ontology/name-labels.ts");
  assert.deepEqual(parseModelJson('好的：{"scenario":{"en":["Double 11"]}}'), { scenario: { en: ["Double 11"] } });
  assert.deepEqual(parseModelJson('{"scenario":{"en":["Double 11"]},"describe:scenario":{"en":["Recap."]}}}'), { scenario: { en: ["Double 11"] }, "describe:scenario": { en: ["Recap."] } });
  assert.throws(() => parseModelJson('{"scenario":'));
});

test("题目写法：泛指促销平摊、持续数据也答最近一段、「都不相关」不收泛指促销；阈值 0.8 / 0.65 / 0.1；预算 900ms", () => {
  assert.match(PICK_INSTRUCTIONS, /spread the probability evenly across all the promotion scenarios instead of choosing 'no specific scenario'/);
  assert.match(PICK_INSTRUCTIONS, /also answers questions about recent periods in that area/);
  assert.match(NONE_CRITERION, /Not for questions about past promotions or sales events in general/);
  assert.deepEqual(PICK_THRESHOLDS, { pick: 0.8, margin: 0.65, ask: 0.1 });
  assert.equal(PICK_BUDGET_MS, 900);
  const r = (probabilities: Record<string, number>) => ({ stopReason: "stop", answers: { ontology: { type: "choice", choice: "", probabilities, confidence: 1 } } }) as never;
  // 两个场景都有同一个叫法（会员积分 / 会员复购）：第二个也有 0.15 以上时按「几个都可能」，不再选错
  assert.deepEqual(readOntologyPick(r({ member_repurchase: 0.81, points: 0.18, [NO_ONTOLOGY]: 0.01 }), PICK_THRESHOLDS), { kind: "ask", slugs: ["member_repurchase", "points"] });
  assert.deepEqual(readOntologyPick(r({ promo618: 0.97, double11: 0.02 }), PICK_THRESHOLDS), { kind: "one", slug: "promo618" });
  // J04-26「Total spend across our promotions」：平摊到几个促销场景 → 先问
  assert.deepEqual(readOntologyPick(r({ double11: 0.44, promo618: 0.43, [NO_ONTOLOGY]: 0.07 }), PICK_THRESHOLDS), { kind: "ask", slugs: ["double11", "promo618"] });
});
