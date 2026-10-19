// 验收前真实复测 r14 P0-1：「用一张表对比：上周和上上周每天的花费和 ROAS」两次都是正文和表格对不上。
// q1：模型自己把「上上周」换算成 9/28–10/4（应为 10/5–10/11）；两次的正文都把涨跌说反——show_card 结果里的逐行事实只写了「高于的有 周二…」，
// 没写谁比谁（那一对是「上上周花费」对「上周花费」），模型当成了「上周比上上周高」，还把花费的事实套到 ROAS 上。
// 修法：compute_metric 的 compare: previous_period 按天也配对（每行带上一期同位置那天的 previous / previousDate / diff / direction，服务端算），
// 期间用预设（last_week + compare），模型不再自己换算日期、逐行口算；逐行事实写明主语、每个指标各一份。
// 夹具：tests/fixtures/trust/r14-sessions.json（3008 只读副本里那两轮的工具调用与结果原样）。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startFakePlatforms, metaCampaignId } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";
import { parseCardSpec } from "../shared/cards/schema.ts";
import { claimProblems, factsText, pairFacts, pairFactsAll } from "../shared/cards/compare-facts.ts";
import { addDays, resolvePeriod } from "../shared/ontology/time.ts";

await setupTestDb("r14-two-week");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const fake = await startFakePlatforms();
after(async () => {
  await fake.close();
  await teardownTestDb();
});
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { metricResult } = await import("../server/ontology/tools.ts");

const { ctx } = await seedWorkspace({ workspaceId: "ws_r14_two_week", userId: "u_r14", name: "R14" });
await addFakeIntegrations(ctx, fake);
const coreId = await publishDtcCore(ctx);
const rt = await loadRuntime(ctx, { ids: [coreId] });

// 上上周、上周各 7 天（Meta 一个活动）：花费 上上周 100…700，上周 150 / 100 / 300 / 410 / 250 / 900 / 700
const LAST = resolvePeriod("last_week", "Asia/Shanghai", Date.now(), { weekStart: "monday" });
const PREV = { from: addDays(LAST.from, -7), to: addDays(LAST.from, -1) };
const PREV_SPEND = [100, 200, 300, 400, 500, 600, 700];
const LAST_SPEND = [150, 100, 300, 410, 250, 900, 700];
const VALUE = (spend: number, i: number) => spend * (2 + i * 0.1);
const seed = () => {
  fake.reset();
  fake.meta.insights.length = 0;
  for (let i = 0; i < 7; i++) {
    for (const [from, spend] of [
      [PREV.from, PREV_SPEND[i]],
      [LAST.from, LAST_SPEND[i]],
    ] as const)
      fake.meta.insights.push({ campaign_id: metaCampaignId("m1"), date_start: addDays(from, i), spend: String(spend), account_currency: "USD", action_values: [{ action_type: "purchase", value: String(VALUE(spend, from === LAST.from ? i : 6 - i)) }] });
  }
};

test("r14 的参数形状 + compare：上周按天的花费，每行配上一期（服务端换算的上上周）同位置那天，带差值与涨跌方向", async () => {
  seed();
  // r14 两轮里模型的第一次调用原样（花费 · last_week · 按天），加上 compare: previous_period
  const r: any = await metricResult(ctx, rt, { metric: "花费", period: "last_week", groupBy: ["date"], grain: "day", compare: "previous_period" } as never, { userText: "用一张表对比：上周和上上周每天的花费和 ROAS" });
  assert.deepEqual(r.period, LAST);
  assert.deepEqual(r.previous.period, PREV, "上一期 = 上上周（服务端换算，不靠模型）");
  assert.equal(r.rows.length, 7);
  const want = ["up", "down", "flat", "flat", "down", "up", "flat"];
  r.rows.forEach((row: any, i: number) => {
    assert.equal(row.group.date, addDays(LAST.from, i));
    assert.equal(row.previousDate, addDays(PREV.from, i), "同位置那天（周一对周一）");
    assert.equal(row.value, LAST_SPEND[i]);
    assert.equal(row.previous, PREV_SPEND[i]);
    assert.equal(row.diff, LAST_SPEND[i] - PREV_SPEND[i]);
    assert.equal(row.direction, want[i], `第 ${i + 1} 天`);
    assert.match(row.previousText, /^US\$/);
    assert.match(row.diffText, /US\$/);
  });
  assert.equal(r.previous.total.value, 2800);
  assert.equal(r.previous.diff, 2810 - 2800);
  assert.equal(r.previous.direction, "flat");
  const notes = r.answerNotes.join("\n");
  assert.ok(notes.includes(PREV.from) && notes.includes(PREV.to), "说明里给出对比期的日期");
  assert.match(notes, /direction/);
});

test("ROAS（比率）同样配对：previous / diff / direction 按比率值算", async () => {
  seed();
  const r: any = await metricResult(ctx, rt, { metric: "ROAS（平台口径）", period: "last_week", groupBy: ["date"], grain: "day", compare: "previous_period" } as never, {});
  assert.deepEqual(r.previous.period, PREV);
  for (const [i, row] of r.rows.entries()) {
    const cur = 2 + i * 0.1;
    const prev = 2 + (6 - i) * 0.1;
    assert.ok(Math.abs(row.value - cur) < 1e-9 && Math.abs(row.previous - prev) < 1e-9, JSON.stringify(row));
    const rel = (cur - prev) / prev;
    assert.equal(row.direction, rel > 0.05 ? "up" : rel < -0.05 ? "down" : "flat");
  }
});

test("本周（还没过完）+ compare：对上周的同几天（周一对上周一），不是紧挨着的前几天", async () => {
  seed();
  const THIS = resolvePeriod("this_week", "Asia/Shanghai", Date.now(), { weekStart: "monday" });
  fake.meta.insights.push({ campaign_id: metaCampaignId("m1"), date_start: THIS.from, spend: "77", account_currency: "USD", action_values: [] });
  const r: any = await metricResult(ctx, rt, { metric: "花费", period: "this_week", groupBy: ["date"], grain: "day", compare: "previous_period" } as never, {});
  assert.deepEqual(r.previous.period, { from: addDays(THIS.from, -7), to: addDays(THIS.to, -7) });
  for (const row of r.rows) assert.equal(row.previousDate, addDays(row.group.date, -7));
  assert.equal(r.rows[0].previous, LAST_SPEND[0], "本周一对上周一");
});

test("不按日期分组时照旧：按渠道分组也带 diff / direction，没有 previousDate", async () => {
  seed();
  const r: any = await metricResult(ctx, rt, { metric: "spend", period: "last_week", groupBy: ["platform"], compare: "previous_period" } as never, {});
  const meta = r.rows.find((x: any) => x.group.platform === "meta");
  assert.equal(meta.previous, 2800);
  assert.equal(meta.diff, 10);
  assert.equal(meta.direction, "flat");
  assert.equal(meta.previousDate, undefined);
});

// ---------------------------------------------------------------- 逐行事实（show_card 结果）

type Step = { id: string; step?: string; name: string; args: any; text?: string; isError?: boolean; details?: any };
type Session = { user: string; steps: Step[]; flow: ({ text: string } | { call: string })[] };
const R14 = JSON.parse(readFileSync(new URL("./fixtures/trust/r14-sessions.json", import.meta.url), "utf8")) as Record<string, Session>;
const json = (t = "") => {
  const s = t.replace(/^\[step:[^\]]+\]\s*/, "");
  return JSON.parse(s.slice(s.indexOf("{"), s.lastIndexOf("}") + 1));
};
function cardOf(s: Session) {
  const lookup = (id: string) => {
    const st = s.steps.find((x) => x.id === id || x.step === id);
    return st ? { ok: !st.isError && st.name !== "show_card", value: st.name === "compute_metric" ? json(st.text) : st.text } : undefined;
  };
  const st = s.steps.find((x) => x.name === "show_card" && !x.isError)!;
  const p = parseCardSpec(st.args);
  assert.ok(p.ok);
  const answer = s.flow.flatMap((f) => ("text" in f ? [f.text] : [])).at(-1)!;
  return { spec: p.spec, card: st.details.card, lookup, answer };
}

test("r14 q1：表里花费、ROAS 各一对——两个指标各给一份逐行事实，主语写明是上周（后一期）比上上周", () => {
  const { spec, card, lookup } = cardOf(R14.q1);
  const all = pairFactsAll(spec, card, lookup);
  assert.equal(all.length, 2, "花费一份、ROAS 一份");
  const spend = all.find((f) => /花费/.test(f.aLabel))!;
  assert.equal(spend.aLabel, "上周花费");
  assert.equal(spend.bLabel, "上上周花费");
  // 上周花费比上上周：周一高，周五持平，其余低（复测里正文写成「周二、周三、周六、周日都比上上周高」）
  assert.deepEqual(spend.higher, ["周一"]);
  assert.deepEqual(spend.flat, ["周五"]);
  assert.deepEqual(spend.lower, ["周二", "周三", "周四", "周六", "周日"]);
  const t = factsText(spend);
  assert.match(t, /「上周花费」比「上上周花费」高的：周一/);
  assert.match(t, /「上周花费」比「上上周花费」低的：周二、周三、周四、周六、周日/);
  const roas = all.find((f) => /ROAS/.test(f.aLabel))!;
  assert.equal(roas.aLabel, "上周 ROAS");
  // 两个指标都有事实时，按文字认不出一句话在说哪个指标：不拿某一个指标的事实去核对整段正文（复测里花费的事实被拿去核 ROAS 的句子）
  assert.equal(pairFacts(spec, card, lookup), null);
});

test("r14 q2：日期对了的那一轮——ROAS 逐行事实（上周比上上周低的只有周五，周二相差 1% 算持平），照事实写的句子不拦", () => {
  const { spec, card, lookup } = cardOf(R14.q2);
  const roas = pairFactsAll(spec, card, lookup).find((f) => /ROAS/.test(f.aLabel))!;
  assert.equal(roas.aLabel, "上周 ROAS");
  assert.deepEqual(roas.lower, ["周五"]);
  assert.ok(roas.flat.includes("周二"));
  assert.deepEqual(claimProblems("周三、周四、周六、周日都高于上上周同日。", [roas]), []);
});

test("同一次计算的本期（value）和上一期（previous）两列也认成一对：逐行事实照常给出、核对照常进行", () => {
  const { lookup } = cardOf(R14.q2);
  // 模拟 compare 之后：s9 是带 previous 的按天结果（取 q2 上周花费的行，previous 用上上周花费）
  const cur = lookup("s2")!.value;
  const prev = lookup("s4")!.value;
  const merged = { ...cur, rows: cur.rows.map((r: any, i: number) => ({ ...r, previous: prev.rows[i].value })), previous: { period: prev.period, total: prev.total } };
  const look = (id: string) => (id === "s9" ? { ok: true, value: merged } : lookup(id));
  const days = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
  const raw = {
    type: "table",
    title: "上周与上上周每天花费",
    data: {
      columns: [
        { key: "day", label: "星期", type: "text" },
        { key: "cur", label: "上周花费", type: "currency" },
        { key: "prev", label: "上上周花费", type: "currency" },
      ],
      rows: days.map((d, i) => ({ day: d, cur: { $ref: `s9#/rows/${i}/value` }, prev: { $ref: `s9#/rows/${i}/previous` } })),
    },
  };
  const p = parseCardSpec(raw);
  assert.ok(p.ok);
  const card = { type: "table", data: { columns: raw.data.columns, rows: days.map((d, i) => ({ day: d, cur: merged.rows[i].value, prev: merged.rows[i].previous })) } };
  const f = pairFacts(p.spec, card, look);
  assert.ok(f, "认出了两期");
  assert.equal(f!.aLabel, "上周花费");
  assert.deepEqual(f!.higher, ["周五"]);
  assert.ok(claimProblems("上周只有周二高于上上周。", [f!]).length, "说反了要拦");
});

test("正文核对（两个指标的表）：q1 终稿里按哪个指标都说不通的句子拦下（事实按指标逐个写）；q2 照事实写的不拦", async () => {
  const { noteCardFacts } = await import("../server/engine/cards/card-facts.ts");
  const { claimProblemsOfRun } = await import("../server/engine/quality/checks/facts.ts");
  const q1 = cardOf(R14.q1);
  noteCardFacts("run_r14_q1", { title: "t", rows: [], columnSums: [], numbers: [], pairs: pairFactsAll(q1.spec, q1.card, q1.lookup) });
  const bad = claimProblemsOfRun("run_r14_q1", q1.answer);
  assert.ok(bad.some((x) => /只有周一的 ROAS 比上上周低/.test(x.claim) && /按「上周花费」：.*；按「上周 ROAS」：/.test(x.fact)), JSON.stringify(bad));
  assert.ok(bad.some((x) => /周二、周三、周六、周日也都比上上周同日高/.test(x.claim)), JSON.stringify(bad));
  const q2 = cardOf(R14.q2);
  noteCardFacts("run_r14_q2", { title: "t", rows: [], columnSums: [], numbers: [], pairs: pairFactsAll(q2.spec, q2.card, q2.lookup) });
  assert.deepEqual(claimProblemsOfRun("run_r14_q2", "花费只有周五高于上上周同日。ROAS 只有周五低于上上周同日，周一、周三、周四、周六、周日都高于上上周同日。"), []);
});

test("指标口径一致：「花费差额」列引用 compute_metric 结果的 rows/N/diff 算一致（真实复跑里 7 个差额被当成自己算的、要求重发卡片）", async () => {
  const { cardMetricConsistency } = await import("../shared/ontology/metric-consistency.ts");
  const result = { metric: { name: "spend", title: "花费" }, rows: [{ group: { date: "2026-10-12" }, value: 120, previous: 100, diff: 20, direction: "up" }], total: { value: 120 }, previous: { period: PREV, total: { value: 100 }, diff: 20 } };
  const step = { stepId: "s2", label: "x", ok: true, text: "", value: result, metric: { name: "spend", title: "花费", perspective: "platform", version: 1, scope: "core", mode: "live", platforms: ["Meta"] } };
  const p = parseCardSpec({
    type: "table",
    title: "上周与上上周每天花费",
    data: {
      columns: [
        { key: "day", label: "日期", type: "text" },
        { key: "a", label: "上周花费", type: "currency" },
        { key: "b", label: "上上周花费", type: "currency" },
        { key: "d", label: "花费差额", type: "currency" },
      ],
      rows: [{ day: "周一", a: { $ref: "s2#/rows/0/value" }, b: { $ref: "s2#/rows/0/previous" }, d: { $ref: "s2#/rows/0/diff" } }],
    },
  });
  assert.ok(p.ok);
  const got = cardMetricConsistency(p.spec, ((id: string) => (id === "s2" ? step : undefined)) as never, [{ name: "spend", title: "花费", perspective: "platform" }] as never);
  assert.deepEqual(got, { labeled: 3, consistent: 3 });
});
