// 第二轮真实复测（main ac80a229，/tmp/kumi-trust-real/r2）发现的问题（fix/trust-real-r2）。夹具是 r2 会话的真实工具调用与结果
// （tests/fixtures/trust/r2-sessions.json：q3b / q4b / q5 / q7 / q8，describe_ontology 的长结果省略）。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { rowLabelProblems, refNearMisses } from "../shared/cards/card-text.ts";
import { resolveCard } from "../shared/cards/resolve.ts";
import { parseCardSpec } from "../shared/cards/schema.ts";
import type { StepSource } from "../shared/cards/resolve.ts";
import { assumptionsOf, metricExplainOf, objectTitles, type TrustCall } from "../shared/ontology/trust.ts";

type Step = { id: string; name: string; args: any; text?: string; isError?: boolean; details?: unknown };
const R2 = JSON.parse(readFileSync(new URL("./fixtures/trust/r2-sessions.json", import.meta.url), "utf8")) as Record<string, { user: string; steps: Step[] }>;
const json = (t = "") => (t.includes("{") ? JSON.parse(t.slice(t.indexOf("{"))) : undefined);
const lookupOf = (q: string) => (id: string): StepSource | undefined => {
  const s = R2[q].steps.find((x) => x.id === id);
  if (!s) return undefined;
  const value = json(s.text);
  return { stepId: id, label: s.name, tool: s.name, ok: !s.isError && s.name !== "show_card", value, text: s.text ?? "" };
};
const cards = (q: string) => R2[q].steps.filter((s) => s.name === "show_card").map((s) => {
  const p = parseCardSpec(s.args);
  if (!p.ok) throw new Error(p.error);
  return p.spec;
});

test("1. q4b：卡片的配色行引用了别的商品那一行（行号对错）——按链接名比对分组标签，指出 4 处并给出正确的行", () => {
  const ps = rowLabelProblems(cards("q4b")[1], lookupOf("q4b"));
  const byLabel = Object.fromEntries(ps.map((p) => [p.label, [p.refRow, p.suggest]]));
  assert.deepEqual(byLabel["黑红（boots-reginapro-blackrubyred）"], [43, 42]);
  assert.deepEqual(byLabel["银灰（boots-reginapro-silvergrey）"], [48, 14]);
  assert.deepEqual(byLabel["杏黑（boots-reginapro-almondblack）"], [31, 6]);
  assert.deepEqual(byLabel["浓缩咖啡金属色（boots-reginapro-espresssometallic）"], [46, 32]);
  // 引用对了的两行（黑色 rows/30、黑杏 rows/47）不算
  assert.equal(ps.length, 4, JSON.stringify(ps));
});

test("2. q4b：「怎么算的」里的对象编号换成名字（分组结果、查询结果里都认）；实在认不出不露编号", () => {
  const values = R2.q4b.steps.filter((s) => !s.isError && ["resolve_entity", "query_objects", "compute_metric"].includes(s.name)).map((s) => ({ tool: s.name, value: json(s.text) }));
  const titles = objectTitles(values);
  assert.match(titles.get("olhrucdai3vl7kankeudt") ?? "", /^\[Regina Pro\].*（boots-reginapro-blackrubyred）$/);
  assert.match(titles.get("onorgfs237daqfk7xgm52") ?? "", /blackalmond/);
  const step = R2.q4b.steps.find((s) => s.id === "call_01a142ab6715724e8463fb4e")!;
  const e = metricExplainOf(json(step.text), step.details, (oid) => titles.get(oid))!;
  assert.doesNotMatch(JSON.stringify(e.filters), /o[a-z2-7]{20}/);
  const unknown = metricExplainOf(json(step.text), step.details, () => undefined)!;
  assert.doesNotMatch(JSON.stringify(unknown.filters), /o[a-z2-7]{20}/, "认不出时不露编号");
});

test("3 / 4. q8：引用到没取全的日子（value 为 null、incomplete）不算「没有出处」，记成「只取到一部分」；模型写「—」的格子按同一列引用的行认出来", () => {
  const [first, second] = cards("q8");
  const b = resolveCard(second, lookupOf("q8"));
  assert.ok(!b.verification.unverified.includes("data/rows/5/d1"), JSON.stringify(b.verification));
  assert.equal(b.verification.status, "verified");
  assert.deepEqual(b.card.gaps, { "data/rows/5/d1": "partial", "data/rows/6/d1": "partial" });
  const a = resolveCard(first, lookupOf("q8"));
  assert.ok(!a.verification.unverified.includes("data/rows/5/d1"), JSON.stringify(a.verification));
  assert.deepEqual(a.card.gaps, { "data/rows/5/d1": "partial", "data/rows/6/d1": "partial" });
});

test("4. 稳定性对照 T-slow：模型在数字列写「不完整」「未取到」这类说明（不带数字）——不算没有出处，照原样显示说明", () => {
  const p = parseCardSpec({ type: "table", title: "上周每天的 ROAS", data: { columns: [{ key: "date", label: "日期", type: "text" }, { key: "roas", label: "ROAS", type: "number" }], rows: [{ date: "10/5（周一）", roas: "不完整" }, { date: "10/6（周二）", roas: { $ref: "call_01a142b4fd1772cb870975b5#/rows/1/value" } }] } });
  if (!p.ok) throw new Error(p.error);
  const r = resolveCard(p.spec, lookupOf("q8"));
  assert.deepEqual(r.verification.unverified, []);
  assert.equal((r.card.data as any).rows[0].roas, "不完整");
});

test("5. q3b：重算了一次（9/17–10/16，含今天），卡片引用的是第二次——「我替你做了这些选择」按卡片引用的那次写", () => {
  const calls: TrustCall[] = R2.q3b.steps.map((s) => ({ id: s.id, tool: s.name, args: s.args, result: s.text, details: s.details, ok: !s.isError }));
  const [a, ...rest] = assumptionsOf(calls);
  assert.equal(rest.length, 0);
  assert.equal(a.kind, "period");
  if (a.kind !== "period") return;
  assert.deepEqual([a.from, a.to, a.arg], ["2026-09-17", "2026-10-16", "last_30_days"]);
  assert.equal(a.includesToday, true);
  // 没有出卡片：按最后一次
  const noCard = calls.filter((c) => c.tool !== "show_card");
  const [b] = assumptionsOf(noCard);
  assert.equal(b.kind === "period" && b.to, "2026-10-16");
});

test("6. q7：引用的是「设置任务标题」（…370），相邻编号（…371）才是取数结果——指出来", () => {
  const near = refNearMisses(cards("q7")[0], lookupOf("q7"));
  assert.deepEqual(near, [{ stepId: "call_01a142b3cda9704196dbc370", tool: "set_task_title", suggest: "call_01a142b3cda9704196dbc371" }]);
  // 引用的本来就是取数结果：不提示
  assert.deepEqual(refNearMisses(cards("q8")[1], lookupOf("q8")), []);
});

test("7. q5：卡片只引用了 ROAS 那次计算，出处里不挂没用到的花费那次", () => {
  const r = resolveCard(cards("q5")[0], lookupOf("q5"));
  assert.deepEqual(
    r.card.sources.map((s) => s.stepId),
    ["call_01a142ac23e8729eabbb3285"],
  );
});

test("7. 同名活动：状态、日期都分不出时，用状态 + 预算这类组合；仍分不出才写「同名 · 第 N 个」", async () => {
  const { sameNameTails } = await import("../server/ontology/metrics.ts");
  const campaign = {
    name: "campaign",
    title: "广告活动",
    primaryKey: ["platform", "external_id"],
    titleProperty: "name",
    properties: [
      { name: "platform", type: "single_select" },
      { name: "external_id", type: "identifier" },
      { name: "name", type: "text" },
      { name: "status", title: "状态", type: "single_select", options: [{ value: "ACTIVE", label: "投放中" }, { value: "PAUSED", label: "已暂停" }] },
      { name: "daily_budget", title: "日预算", type: "currency" },
    ],
  } as never;
  const item = (id: string, ext: string, status: string, budget: number) => ({ id, key: { platform: "meta", external_id: ext }, obj: { status, daily_budget: budget } });
  const t = sameNameTails(campaign, [item("a", "120247406914880009", "PAUSED", 3000), item("b", "120247406914880010", "PAUSED", 5000), item("c", "120247406914880011", "ACTIVE", 3000)], "zh");
  assert.deepEqual([...t.values()], ["已暂停 · 日预算 3,000", "已暂停 · 日预算 5,000", "投放中 · 日预算 3,000"]);
});

test("7. q5：卡片前面那句和最终回答第一段几乎一样时只留一处", async () => {
  const { duplicateLead } = await import("../src/features/conversation/workLayout.ts");
  const a = "上周 ROAS（平台口径）最差的 3 个活动都是零转化：合计花费 819.12 USD、ROAS 为 0，同期整体 ROAS 是 2.45（10/5–10/11，截至 10/16 11:06 实时查询）。";
  const b =
    "上周 ROAS（平台口径）最差的 3 个活动都是零转化，合计花费 819.12 USD、ROAS 为 0，而同期整体 ROAS 是 2.45（10/5–10/11，平台口径 v1，只含 Meta，截至 10/16 11:06 实时查询；平台数据可能还在更新）。\n\n需要说明的排名情况：这 3 个并列第 1。";
  assert.equal(duplicateLead(a, b), true);
  assert.equal(duplicateLead("我先算一下上周的数。", b), false);
});

test("7. 图表 x 轴：日期同一年时写「10/2」，标签按实际宽度隔几个显示一个，不重叠；说明里没取整的长小数取两位", async () => {
  const { axisLabels, labelEveryFor } = await import("../src/features/cards/charts/scale.ts");
  const days = Array.from({ length: 30 }, (_, i) => new Date(Date.UTC(2026, 8, 17 + i)).toISOString().slice(0, 10));
  const labels = axisLabels(days, "time");
  assert.equal(labels[0], "9/17");
  assert.equal(labels[29], "10/16");
  const every = labelEveryFor(labels, 360);
  // 每个标签约 7px / 字 + 间隔，360 宽放 30 个日期：要隔几个才显示一个
  assert.ok(every >= 3, String(every));
  const { tidyLongDecimals } = await import("../src/features/cards/format.ts");
  assert.equal(tidyLongDecimals("整体 ROAS（平台口径）2.68（2.67549760208），10/10–10/16 暂未取到"), "整体 ROAS（平台口径）2.68（2.68），10/10–10/16 暂未取到");
  assert.equal(tidyLongDecimals("v1.2.3 与 3.14"), "v1.2.3 与 3.14");
});

test("q8：开头漏出的英文半句（「I'll先把…」）在界面上去掉；「ROAS 下降」「Meta 花费」照留", async () => {
  const { humanText } = await import("../shared/human-text.ts");
  assert.equal(humanText("I'll先把两周每天的 ROAS 分别算出来。"), "先把两周每天的 ROAS 分别算出来。");
  assert.equal(humanText("Let me 先查一下"), "先查一下");
  assert.equal(humanText("ROAS 下降了"), "ROAS 下降了");
  assert.equal(humanText("Meta花费最多"), "Meta花费最多");
  assert.equal(humanText("I'll check the numbers first."), "I'll check the numbers first.");
});

test("q7 / q8 的界面：整列没有出处时照实说「这一列没有显示」；按格子认出的没取全日子写「只取到一部分」", async () => {
  const { partialNote, CardView } = await import("../src/features/cards/CardView.tsx");
  const { CardEnvContext } = await import("../src/features/cards/CardImage.tsx");
  const { createElement: h } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const q7 = resolveCard(cards("q7")[2], lookupOf("q7"));
  assert.match(partialNote(q7.card, q7.verification.unverified), /「上周花费」这一列的数字都没有找到出处，没有显示/);
  assert.doesNotMatch(partialNote(q7.card, q7.verification.unverified), /已在格子上标出/);
  const q8 = resolveCard(cards("q8")[1], lookupOf("q8"));
  const html = renderToStaticMarkup(h(CardEnvContext.Provider, { value: { sessionId: "s" } }, h(CardView, { details: { kind: "card", v: 1, ...q8 } as never })));
  assert.equal((html.match(/data-cell-gap="partial"/g) ?? []).length, 2, "周六、周日两格");
  assert.doesNotMatch(html, /没有找到出处/);
});
