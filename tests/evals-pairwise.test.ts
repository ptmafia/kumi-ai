// 匿名 A/B 裁判（本体 P1 E2，设计 §12.2；调研 EvoOntology 第 2 节）：
// - 问两次，第二次交换 A / B；两次总胜方一致才算，不一致记 tie（防位置偏好）；
// - 四条判据各自的胜方与总胜方，JSON schema 输出；
// - 裁判拿不到「哪个是新版」的任何字段：提示词里没有 draft / published / 版本号、变更前后之类的词。
import test from "node:test";
import assert from "node:assert/strict";
import { pairwiseJudge, PAIRWISE_CRITERIA } from "../server/evals/pairwise.ts";

const a = { answer: "上周 ROAS 是 3.2（按本体口径算）", evidence: "compute_metric roas = 3.2（Meta + Google，上周）" };
const b = { answer: "上周 ROAS 大概 4", evidence: "" };
const input = "上周 ROAS 多少";

/** 假的评判模型：按提示词里 A / B 的回答决定胜方，记下每次的提示词与 schema */
function fake(pick: (prompt: string, call: number) => "A" | "B" | "tie") {
  const prompts: string[] = [];
  const schemas: unknown[] = [];
  const complete = async (prompt: string, schema: unknown) => {
    prompts.push(prompt);
    schemas.push(schema);
    const w = pick(prompt, prompts.length);
    return JSON.stringify({ criteria: Object.fromEntries(PAIRWISE_CRITERIA.map((k) => [k, w])), winner: w, reason: "x" });
  };
  return { complete, prompts, schemas };
}
const aIsFirst = (p: string) => p.indexOf("3.2（按本体口径算）") < p.indexOf("大概 4");

test("两次结论一致：按内容判，与位置无关", async () => {
  // 总是选「按口径算的那个」：第一次它在 A，第二次它在 B
  const f = fake((p) => (aIsFirst(p) ? "A" : "B"));
  assert.equal(await pairwiseJudge(f.complete, { input, a, b }), "a");
  assert.equal(f.prompts.length, 2);
  assert.ok(aIsFirst(f.prompts[0]!), "第一次 a 在前");
  assert.ok(!aIsFirst(f.prompts[1]!), "第二次交换顺序");
  const g = fake((p) => (aIsFirst(p) ? "B" : "A"));
  assert.equal(await pairwiseJudge(g.complete, { input, a, b }), "b");
  const t = fake(() => "tie");
  assert.equal(await pairwiseJudge(t.complete, { input, a, b }), "tie");
});

test("两次结论不一致（位置偏好）记 tie", async () => {
  const f = fake(() => "A");
  assert.equal(await pairwiseJudge(f.complete, { input, a, b }), "tie");
  const g = fake(() => "B");
  assert.equal(await pairwiseJudge(g.complete, { input, a, b }), "tie");
});

test("提示词：四条判据、忽略长度与语气；不带任何版本信息；要求 JSON schema", async () => {
  const f = fake(() => "tie");
  await pairwiseJudge(f.complete, { input, a, b });
  for (const p of f.prompts) {
    assert.match(p, /answers the question/i);
    assert.match(p, /self-consistent/i);
    assert.match(p, /verifiable/i);
    assert.match(p, /key dimensions/i);
    assert.match(p, /length/i);
    assert.match(p, /tone/i);
    assert.doesNotMatch(p, /draft|publish|version|before|after|old|new|baseline|candidate|改前|改后|草稿|发布|版本/i);
    assert.ok(p.includes(input));
  }
  const schema = f.schemas[0] as { properties: Record<string, unknown>; required: string[] };
  assert.ok(schema.properties.winner && schema.properties.criteria);
  assert.ok(schema.required.includes("winner"));
});

test("回复不是合格的 JSON：抛错（调用方当没比较）", async () => {
  await assert.rejects(pairwiseJudge(async () => "not json", { input, a, b }));
  await assert.rejects(pairwiseJudge(async () => JSON.stringify({ winner: "C" }), { input, a, b }));
});
