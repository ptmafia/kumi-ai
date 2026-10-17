// 回答里的合计 / 平均与读表统计的核对（稳定性审查 I2：CSV 13 行金额合计应为 25467，模型答 24646；@ CSV 10 行合计应 17535，答 19357）：
// 与计数核对（count-claims）同一套——对不上时运行保护补一轮重写（total），提醒里写这次读到的全表统计；对得上、说的是一部分、个数不补。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";

await setupTestDb("table-total-guard");
after(teardownTestDb);
const tc = await import("../shared/table-claims.ts");
const g = await import("../server/ontology/grounding.ts");
const lg = await import("../server/engine/loop-guard.ts");
const rs = await import("../server/engine/durable/run-state.ts");
const { readTable, inlineTableStats } = await import("../server/engine/tabular.ts");

const AMOUNTS = [1803, 2150, 1977, 2321, 1500, 2087, 1666, 2404, 1880, 2012, 1777, 2240, 1650];
const csvText = ["日期,渠道,金额", ...AMOUNTS.map((v, i) => `2026-09-${String(i + 1).padStart(2, "0")},${["小红书", "抖音", "微信"][i % 3]},${v}`)].join("\n");
const file = { name: "九月渠道花费.csv", mimeType: "text/csv", bytes: new TextEncoder().encode(csvText) };
const read = () => ({ id: "upload_1", name: file.name, ...readTable(file) });

test("认出合计 / 平均后面的数；对得上（含「2.55 万」「约 25,000」这类按写出精度）、个数、一部分都不算错", () => {
  const facts = tc.tableFacts(read());
  assert.equal(facts.length, 1);
  assert.deepEqual(facts[0].stat, { count: 13, sum: 25467, avg: 1959, min: 1500, max: 2404 });
  const bad = (t: string) => tc.totalClaimMismatch(t, facts);
  assert.ok(bad("「金额」列合计 **24,646**（各渠道：小红书 5 天、抖音 4 天、微信 4 天）。"), "审查记录里的错答");
  assert.ok(bad("这张表的金额合计 24646。"));
  assert.ok(bad("Total amount: $24,646."));
  assert.ok(bad("金额平均每天 2,100。"));
  assert.equal(bad("「金额」列合计 **25,467**，平均 1959。"), null);
  assert.equal(bad("金额合计约 2.55 万。"), null);
  assert.equal(bad("金额合计约 25,000。"), null, "约数按写出的有效数字");
  assert.ok(bad("金额合计 25,000。"), "没写约：按原数比");
  assert.equal(bad("一共 13 行数据，合计 13 行。"), null, "个数不核对");
  assert.equal(bad("其中小红书合计 8,000。"), null, "说的是一部分（分类值）不核对");
  assert.equal(bad("最高的一天是 2,404。"), null, "没有合计词");
  assert.equal(tc.totalClaimMismatch("合计 24646。", []), null, "这次没读表：不核对");
  // pool 里的数（compute_metric / query_table 算出的）写了也算对
  assert.equal(tc.totalClaimMismatch("金额合计 30,000。", facts, [30000]), null);
});

test("运行保护：read_attachment 读了表、回答合计写错时补一轮重写（total），提醒里写全表统计；写对不补", () => {
  const rec = (runId: string) => ({ runId, tc: { labels: new Map([["read_attachment", "x"]]), approvalPolicy: new Map(), showCard: true, askUser: "on" }, locale: "zh" }) as never;
  const answer = (text: string) => [{ role: "user", content: "附件金额合计多少？" }, { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" }] as never;
  g.noteTableRead("run-total-bad", read());
  g.noteTableRead("run-total-ok", read());
  const n = lg.askNudgeFor(rec("run-total-bad"), answer("「九月渠道花费.csv」这张表有 13 行数据，「金额」列合计 **24,646**。"));
  assert.equal(n?.kind, "total");
  assert.match(n!.content, /sum 25467/, "中性英文的提醒（fix/reply-language）");
  assert.match(n!.content, /13 rows/);
  assert.ok(rs.isNudgeText(n!.content), "会话里不显示这条提醒");
  assert.ok(rs.isRewriteNudgeText(n!.content), "重写后的回答替换被重写的那条");
  assert.equal(lg.askNudgeFor(rec("run-total-ok"), answer("这张表有 13 行数据，「金额」列合计 25,467。")), null);
  assert.equal(lg.askNudgeFor(rec("run-total-none"), answer("金额合计 24,646。")), null, "这次没读表不核对");
});

test("内联的表格附件 / @ 文件附全表统计，并能交给运行保护核对", () => {
  const s = inlineTableStats(file)!;
  assert.match(s.text, /全表 13 行/);
  assert.match(s.text, /金额：合计 25467/);
  g.noteTableRead("run-total-inline", s.result);
  assert.ok(g.totalMismatchOfRun("金额合计 19357。", "run-total-inline"));
  assert.equal(g.totalMismatchOfRun("金额合计 25467。", "run-total-inline"), null);
  assert.equal(inlineTableStats({ name: "a.txt", mimeType: "text/plain", bytes: new Uint8Array() }), null);
});

test("合计提醒整段是一个括号（走查的假模型按「（提醒：…）」整段剥掉），三种语言", async () => {
  const envPath = "../scripts/walkthrough-env.mjs";
  const { stripReminder } = (await import(envPath)) as { stripReminder: (t: string) => string };
  const { totalReminder } = await import("../shared/run-guard.ts");
  for (const lang of ["zh", "en", "ja"] as const) {
    const t = totalReminder(lang, [{ source: "流水（九月）.csv", column: "金额（元）", totalRows: 13, stat: { count: 13, sum: 25467, avg: 1959, min: 1500, max: 2404 } }]);
    assert.equal(stripReminder("答" + t).trim(), "答", lang);
    assert.ok(rs.isNudgeText(t), lang);
  }
});
