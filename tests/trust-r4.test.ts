// 第四轮真实复测（main d1190339，/tmp/kumi-trust-real/r4）剩下的问题（fix/trust-real-r4）。夹具是 r4 会话的真实工具调用、结果与回答顺序
// （tests/fixtures/trust/r4-sessions.json：q4b 按颜色拆库存、q2 出处写成「call_…#/rows」；describe_ontology 的长结果截短）。
// 按维度的主键 / 外键分组、报错附业务说明、连续换参数试不算重复：见 tests/trust-model-visible.test.ts 末尾（要本体与假平台）。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseCardSpec } from "../shared/cards/schema.ts";
import { resolveCard, type StepSource } from "../shared/cards/resolve.ts";

type Step = { id: string; name: string; args: any; text?: string; isError?: boolean; details?: unknown };
const R4 = JSON.parse(readFileSync(new URL("./fixtures/trust/r4-sessions.json", import.meta.url), "utf8")) as Record<string, { user: string; steps: Step[]; flow: ({ text: string } | { call: string })[]; guard: unknown }>;
const json = (t = "") => (t.includes("{") ? JSON.parse(t.slice(t.indexOf("{"))) : undefined);

test("4. q4b：compute_metric 失败了 6 次、后面没有一次成功——工作卡片写「6 个失败」，不是「1 个失败」", async () => {
  const { failureOutcomes } = await import("../src/features/conversation/workLayout.ts");
  const steps = R4.q4b.steps.map((s) => ({ id: s.id, toolName: s.name, name: s.name === "compute_metric" ? `计算 ${s.args.metric}` : s.name, status: s.isError ? "error" : "done", children: [] })) as any[];
  const out = failureOutcomes(steps, false);
  assert.equal([...out.values()].filter((x) => x === "final").length, 6);
  // 失败之后同一件事做成了：仍算已重试，不计入失败
  const ok = failureOutcomes(
    [
      { id: "a", toolName: "compute_metric", name: "计算 可售库存", status: "error", children: [] },
      { id: "b", toolName: "compute_metric", name: "计算 可售库存", status: "done", children: [] },
    ] as any[],
    false,
  );
  assert.equal(ok.get("a"), "retried");
});

test("3. q4b：往期对话摘要里「Shopify 响应慢、数字可能偏小」只是那次的情况——参考说明里写明取全没取全只看这一轮的工具结果", async () => {
  const { chatHistoryText } = await import("../server/memory/inject.ts");
  const t = chatHistoryText([{ sessionId: "s", title: "Regina Pro 库存", at: Date.UTC(2026, 9, 16, 3, 35), summary: "助手按自有口径 v1 返回黑色 2,578 件；并说明 Shopify 响应慢数字可能偏小。", score: 3 }]);
  assert.match(t, /没取全|偏小/);
  assert.match(t, /只看这一轮的工具结果/);
  // q4b 里那次库存结果取全了：结果里没有任何「偏小 / 响应慢」的说法（这句是从往期对话摘要带过来的）
  const stock = json(R4.q4b.steps.find((s) => s.name === "compute_metric" && !s.isError)!.text);
  assert.equal(stock.truncated, false);
  assert.doesNotMatch(JSON.stringify(stock), /偏小|响应慢/);
});

test("q2：出处写成「call_…#/rows」（带了指针）——按那一步认，不报「出处无效」，「来源」里带上它的标签", () => {
  const card = R4.q2.steps.find((s) => s.name === "show_card")!;
  const p = parseCardSpec(card.args);
  if (!p.ok) throw new Error(p.error);
  const lookup = (id: string): StepSource | undefined => {
    const s = R4.q2.steps.find((x) => x.id === id);
    if (!s) return undefined;
    return { stepId: id, label: s.name, tool: s.name, ok: !s.isError && s.name !== "show_card", value: json(s.text), text: s.text ?? "" };
  };
  const r = resolveCard(p.spec, lookup);
  assert.deepEqual(r.verification.invalidSources, []);
  const roas = r.card.sources.find((s) => s.stepId === "call_01a143762e88776bab8d68f1");
  assert.equal(roas?.label, "ROAS（平台口径） · 平台口径 v1 · 实时 · 只含 Meta");
});
