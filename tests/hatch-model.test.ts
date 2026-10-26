// 孵化你的 Kumi（docs/superpowers/specs/2026-10-25-hatch-your-kumi-design.md）：角色模板、格子状态、阶段、成员微调、「刚长出来」（纯函数）。
import test from "node:test";
import assert from "node:assert/strict";
import { ROLE_TEMPLATES, ROLE_PLATFORM, hatchCells, hatchSkipped, litCount, allReal, hatchPhase, memberTune, freshDiff, HATCH_VISIBLE_MS } from "../shared/hatch.ts";
import { parseUiConfig, productDefaultUiConfig, noteOf } from "../shared/ui-config.ts";
import { WORK_ROLES } from "../shared/onboarding.ts";

test("四份角色模板都过界面配置校验；「今天」只放上手里点得亮的板块，必含等你处理与连接", () => {
  for (const r of WORK_ROLES) {
    const c = parseUiConfig(ROLE_TEMPLATES[r]);
    // 广告落地页（site）接好广告平台和 Ptengine 就有
    assert.deepEqual([...c.today.sections].sort(), ["anomaly", "connection", "pending", "rule", "site"]);
    assert.ok(c.sidebar.promoted.length >= 1 && c.sidebar.promoted.length <= 3);
  }
  assert.equal(ROLE_PLATFORM.ads, "meta");
  assert.equal(ROLE_PLATFORM.ecommerce, "shopify");
  assert.equal(ROLE_PLATFORM.content, "ptengine");
  assert.equal(ROLE_PLATFORM.lead, "meta");
});

test("格子状态：真实优先；示例只点亮连接与本体；规则从不示例", () => {
  const none = { ui: false, connected: false, ontology: false, rule: false, sample: false };
  assert.deepEqual(hatchCells(none), { ui: "waiting", connection: "waiting", ontology: "waiting", rule: "waiting" });
  const s = hatchCells({ ...none, ui: true, sample: true });
  assert.deepEqual(s, { ui: "lit", connection: "sample", ontology: "sample", rule: "waiting" });
  assert.equal(litCount(s), 1, "示例不算进度：只数真实资产");
  assert.equal(allReal(s), false);
  const real = hatchCells({ ui: true, connected: true, ontology: true, rule: true, sample: true });
  assert.deepEqual(real, { ui: "lit", connection: "lit", ontology: "lit", rule: "lit" });
  assert.equal(allReal(real), true);
});

test("跳过：跳过了接数据（不是示例）→ 连接；跳过了「今天」的规则 → 规则；已经长出来的、示例的不算跳过；本体跟着连接走", () => {
  const none = { ui: true, connected: false, ontology: false, rule: false, sample: false };
  assert.deepEqual(hatchSkipped(hatchCells(none), ["connect"]), ["connection"]);
  assert.deepEqual(hatchSkipped(hatchCells({ ...none, sample: true }), ["connect"]), [], "示例点亮的不是跳过");
  assert.deepEqual(hatchSkipped(hatchCells({ ...none, connected: true, ontology: true }), ["today"]), ["rule"]);
  assert.deepEqual(hatchSkipped(hatchCells({ ...none, connected: true, ontology: true, rule: true }), ["connect", "today"]), [], "后来长出来了就不再是跳过");
  assert.deepEqual(hatchSkipped(hatchCells(none), []), []);
});

test("阶段：没确认是空白的 0；确认后孵化中；全亮已孵化；已孵化 7 天后、走完上手 7 天还没全亮都不再显示", () => {
  const w = hatchCells({ ui: false, connected: false, ontology: false, rule: false, sample: false });
  const lit = hatchCells({ ui: true, connected: true, ontology: true, rule: true, sample: false });
  const now = 10 * HATCH_VISIBLE_MS;
  assert.equal(hatchPhase({ confirmed: false, cells: w, hatchedAt: null, finishedAt: null, now }), "empty");
  assert.equal(hatchPhase({ confirmed: true, cells: w, hatchedAt: null, finishedAt: null, now }), "hatching");
  assert.equal(hatchPhase({ confirmed: true, cells: lit, hatchedAt: now - 1000, finishedAt: null, now }), "hatched");
  assert.equal(hatchPhase({ confirmed: true, cells: lit, hatchedAt: now - HATCH_VISIBLE_MS - 1, finishedAt: null, now }), null);
  assert.equal(hatchPhase({ confirmed: true, cells: w, hatchedAt: null, finishedAt: now - HATCH_VISIBLE_MS - 1, now }), null);
});

test("成员微调：只把角色模板里团队默认没有的侧栏入口加在后面；一样时不出卡", () => {
  const team = parseUiConfig(ROLE_TEMPLATES.ads);
  const t = memberTune(team, "ecommerce")!;
  assert.deepEqual(t.sidebar.promoted.slice(0, team.sidebar.promoted.length), team.sidebar.promoted);
  assert.ok(t.sidebar.promoted.some((x) => x.kind === "nav" && x.key === "ontology"));
  assert.deepEqual(t.today, team.today);
  assert.equal(memberTune(team, "ads"), null);
  assert.notEqual(memberTune(productDefaultUiConfig(), "ads"), null);
});

test("刚长出来：从等待变成亮（或示例）的格子；第一次看到时不算", () => {
  const a = hatchCells({ ui: true, connected: false, ontology: false, rule: false, sample: false });
  const b = hatchCells({ ui: true, connected: true, ontology: true, rule: false, sample: false });
  assert.deepEqual(freshDiff(null, b), []);
  assert.deepEqual(freshDiff(a, b), ["connection", "ontology"]);
  assert.deepEqual(freshDiff(b, b), []);
});

test("界面版本说明：来源「孵化」带角色", () => {
  const n = noteOf(productDefaultUiConfig(), ROLE_TEMPLATES.ads, "hatch", { role: "ads" });
  assert.equal(n.action, "hatch");
  assert.equal(n.role, "ads");
  assert.ok(n.changes.length > 0);
});

test("还能长出来的：用了示例 → 接上真实数据排第一；全亮只补一个还没接的平台；最多 2 条", async () => {
  const { birthNext } = await import("../shared/hatch.ts");
  const sample = hatchCells({ ui: true, connected: false, ontology: false, rule: false, sample: true });
  assert.deepEqual(birthNext({ cells: sample, sample: true, role: "ads", connected: [] }), [{ kind: "real" }]);
  const noRule = hatchCells({ ui: true, connected: true, ontology: true, rule: false, sample: false });
  assert.deepEqual(birthNext({ cells: noRule, sample: false, role: "ads", connected: ["meta"] }), [{ kind: "rule" }, { kind: "platform", platform: "shopify" }]);
  const all = hatchCells({ ui: true, connected: true, ontology: true, rule: true, sample: false });
  assert.deepEqual(birthNext({ cells: all, sample: false, role: "ecommerce", connected: ["shopify"] }), [{ kind: "platform", platform: "meta" }]);
  const skipped = hatchCells({ ui: true, connected: false, ontology: false, rule: false, sample: false });
  assert.deepEqual(birthNext({ cells: skipped, sample: false, role: "content", connected: [] }), [{ kind: "connect" }]);
});
