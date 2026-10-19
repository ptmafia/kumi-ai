// WP15 · 质量把关管线（设计 §3.7，server/engine/quality/）：askNudgeFor 拆成有序的检查注册项，结论与拆分前一致；
// 补轮机会每次运行只有一次（正文数字另有一次）；规则只做「命中即确定」。
import { test } from "node:test";
import assert from "node:assert/strict";

const lg = await import("../server/engine/loop-guard.ts");
const q = await import("../server/engine/quality/pipeline.ts");

const rec = (id: string, tc: Record<string, unknown> = {}) => ({ runId: id, tc: { labels: new Map([["search_assets", "x"], ["compute_metric", "x"]]), approvalPolicy: new Map(), showCard: true, askUser: "on", ...tc }, locale: "zh" }) as never;
const say = (text: string, extra: Record<string, unknown> = {}) => [{ role: "user", content: "问题" }, { role: "assistant", content: [{ type: "text", text }], stopReason: "stop", ...extra }] as never;

test("确定性检查的顺序与拆分前的 askNudgeFor 一致（WP6 / WP7 / WP14 / WP19 在这串上逐项改）", () => {
  assert.deepEqual(
    q.RULE_CHECKS.map((c) => c.id),
    ["markup", "swallowed", "ask", "intent", "confirmed_card", "phantom_card", "confirm", "basis", "currency", "card_value", "rank_order", "card_text", "claims", "ungrounded", "leak", "copy_rule", "count", "total", "fetch"],
  );
  assert.deepEqual(q.RETRY_CHECKS.map((c) => c.id), ["ungrounded_retry"]);
  // 结构类（重发调用）不受「能不能再补一轮」限制，其余都要能补
  assert.deepEqual(q.RULE_CHECKS.filter((c) => !c.needsWrapUp).map((c) => c.id), ["markup", "swallowed"]);
});

test("排在前面的先用掉补轮机会：同时有调用标记和极限词时先重发调用；说要提问优先于极限词", () => {
  const both = lg.askNudgeFor(rec("p1"), say('全网最低价！<invoke name="compute_metric"><parameter name="metric">roas</parameter></invoke>'));
  assert.equal(both?.kind, "markup");
  assert.equal(both?.check, "markup");
  const ask = lg.askNudgeFor(rec("p2"), say("我先问清几个信息，再给你写全网最低价的文案"));
  assert.equal(ask?.kind, "ask");
  const copy = lg.askNudgeFor(rec("p3"), say("1. 双 11 返场，全网最低价等你来"));
  assert.equal(copy?.kind, "copyRule");
  assert.equal(copy?.check, "copy_rule");
});

test("补轮机会用过之后只剩正文数字那一次：别的检查不再触发", () => {
  const r = rec("p4");
  lg.guardOf(r).toolNudged = "copyRule";
  assert.equal(lg.askNudgeFor(r, say("1. 双 11 返场，全网最低价等你来")), null);
});

test("评估运行（不能再补一轮）只查结构：调用标记照样重发，极限词不重写", () => {
  const r = { ...(rec("p5") as object), noWrapUp: true } as never;
  assert.equal(lg.askNudgeFor(r, say("全网最低价")), null);
  assert.equal(lg.askNudgeFor({ ...(rec("p6") as object), noWrapUp: true } as never, say('<invoke name="compute_metric"></invoke>'))?.kind, "markup");
});

test("还在调工具、没正常结束、没有可用工具时不查", () => {
  assert.equal(lg.askNudgeFor(rec("p7"), [{ role: "assistant", content: [{ type: "text", text: "全网最低价" }, { type: "toolCall", name: "x" }], stopReason: "stop" }] as never), null);
  assert.equal(lg.askNudgeFor(rec("p8"), [{ role: "assistant", content: [{ type: "text", text: "全网最低价" }], stopReason: "length" }] as never), null);
  assert.equal(lg.askNudgeFor({ runId: "p9", tc: { labels: new Map(), approvalPolicy: new Map() } } as never, say("全网最低价")), null);
});

test("排除了没转化的分组时，不按字眼查「回答说没说」：西语、韩语、中文都不强制重写（排除说明在「我替你做了这些选择」里常显）", async () => {
  const g = await import("../server/ontology/grounding.ts");
  const sample = { threshold: 40, zeroNumerator: 6, belowThreshold: 0, kept: 10, numerator: "转化价值", denominator: "花费", dimension: "广告活动" };
  for (const [id, text] of [["s-es", "Las 3 campañas con peor ROAS fueron Otoño F, Novedad D y Similar H."], ["s-ko", "ROAS가 가장 낮은 3개 캠페인은 가을 F, 신상품 D, 유사 H입니다."], ["s-zh", "上周 ROAS 最差的 3 个是秋季清仓 F、新品种草 D、相似人群 H。"]] as const) {
    g.noteComputed(id, { metric: { name: "platform_roas" }, sample });
    assert.equal(lg.askNudgeFor(rec(id), say(text)), null, id);
  }
  assert.ok(!("silentSampleOfRun" in lg), "按字眼认「说了排除」的旧规则已删");
});
