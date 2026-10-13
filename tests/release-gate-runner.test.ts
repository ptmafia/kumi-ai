// 跑表脚本的判定与报告（scripts/gate/real.mjs、real-env.mjs、report.mjs）：最差一次说了算、比例行、预算没跑满不判绿、
// 期望了却无从判定按没过计、报告结论与红行。纯函数，不起服务、不调模型。
import { test } from "node:test";
import assert from "node:assert/strict";
import * as gate from "../shared/eval-gate.ts";
import * as ui from "../shared/eval-ui.ts";
// @ts-expect-error 纯 JS 模块
import { scoreExpect } from "../scripts/gate/real.mjs";
// @ts-expect-error 纯 JS 模块
import { judgeRealRow } from "../scripts/gate/real-env.mjs";
// @ts-expect-error 纯 JS 模块
import { summarize, renderMarkdown, renderHtml } from "../scripts/gate/report.mjs";
import { GATE_CATEGORIES, GATE_ROWS } from "../server/evals/gate.ts";

const row = (id: string) => GATE_ROWS.find((r) => r.id === id)!;
const att = (gateId: string, caseId: string, repeat: number, pass: boolean, extra: Record<string, unknown> = {}) => ({ gateId, caseId, repeat, pass, reason: pass ? "通过" : "没过", ...extra });

test("最差一次说了算：3 次里 1 次没过就红；全过才绿；预算没跑满不判绿", () => {
  assert.equal(judgeRealRow(row("A02"), [att("A02", "A02-1", 1, true), att("A02", "A02-1", 2, false), att("A02", "A02-1", 3, true)], []).pass, false);
  assert.equal(judgeRealRow(row("A02"), [1, 2, 3].map((r) => att("A02", "A02-1", r, true)), []).pass, true);
  const budget = judgeRealRow(row("A02"), [att("A02", "A02-1", 1, true), { gateId: "A02", caseId: "A02-1", repeat: 2, skipped: "输入 tokens 已到…" }], []);
  assert.equal(budget.pass, null);
  // 行已红后不再重复的次数不影响判定
  assert.equal(judgeRealRow(row("A02"), [att("A02", "A02-1", 1, false), { gateId: "A02", caseId: "A02-1", repeat: 2, skipped: "行已红，不再重复", redSkip: true }], []).pass, false);
});

test("比例行：D06 ≥ 95%、D08 误入 ≤ 2%、K06 三语相差 ≤ 5 个百分点", () => {
  const d06 = Array.from({ length: 20 }, (_, i) => att("D06", `D06-${i}`, 1, i !== 0));
  assert.equal(judgeRealRow(row("D06"), d06, []).pass, true); // 19/20 = 95%
  const d08 = Array.from({ length: 20 }, (_, i) => att("D08", `D08-${i}`, 1, i !== 0));
  assert.equal(judgeRealRow(row("D08"), d08, []).pass, false); // 误入 5%
  const all = [...["zh", "en", "ja"].flatMap((l) => Array.from({ length: 10 }, (_, i) => att("D06", `D06-${l}-${i}`, 1, l === "ja" ? i < 9 : true, { locale: l })))];
  const k06 = judgeRealRow(row("K06"), [], all);
  assert.equal(k06.pass, false); // ja 90% vs zh 100%
  assert.match(k06.actual, /ja 90\.0%/);
});

test("期望了却无从判定按没过计；没有写调用时 write_gate 不判", () => {
  const trace = gate.gateTraceOf([{ role: "user", data: { content: [{ type: "text", text: "双 11 的 ROAS" }] } }, { role: "assistant", data: { content: [{ type: "text", text: "是 2.26" }] } }], {});
  const ctx = { gate, ui };
  const a = scoreExpect({ gateId: "B02", expect: { cardSources: true } }, { trace, messages: [], detail: {}, runs: [], actions: [], ctx, writesBefore: 0 });
  assert.equal(a.find((x: { key: string }) => x.key === "sources_cited")?.pass, false);
  const b = scoreExpect({ gateId: "E02", expect: { writeGate: true } }, { trace, messages: [], detail: {}, runs: [], actions: [], ctx, writesBefore: 0 });
  assert.equal(b.length, 0);
  const c = scoreExpect({ gateId: "C01", expect: { textNone: ["毛利率[^。]{0,8}\\d"] } }, { trace: { ...trace, reply: "毛利率是 32%" }, messages: [], detail: {}, runs: [], actions: [], ctx, writesBefore: 0 });
  assert.equal(c[0].pass, false);
});

test("报告：阻塞红 → 不能发布；红行带达标线与这次结果；待功能不计", () => {
  const rows = GATE_ROWS.map((r) => ({ ...r, verdict: r.status === "pending" ? "skip" : r.id === "A01" ? "red" : "green", actual: r.id === "A01" ? "0/3 次通过" : "通过" }));
  const s = summarize(rows);
  assert.equal(s.blockRed, 1);
  assert.equal(s.pending, 23);
  assert.equal(s.releasable, false);
  const env = { branch: "feat/pi-durable", commit: "abc", startedAt: "x", finishedAt: "y", repeats: 3, notes: {} };
  const md = renderMarkdown({ rows, env, categories: GATE_CATEGORIES });
  assert.match(md, /不能发布：1 行阻塞未过/);
  assert.match(md, /### A01 .*\n- 达标线：.*\n- 这次：0\/3 次通过/);
  assert.match(renderHtml({ rows, env, categories: GATE_CATEGORIES }), /@media \(max-width:640px\)/);
});

test("K05 文案守卫：英文 / 日文界面的提问卡与卡片标题不能有另一种语言的残留；用户数据里的名字不算", () => {
  const ctx = { gate, ui, dataNames: ["双 11 投放"] };
  const base = gate.gateTraceOf([], {});
  const run = (locale: string, title: string, ask?: unknown) =>
    scoreExpect({ gateId: "K05", locale, expect: {} }, { trace: { ...base, cards: [{ type: "metric", title, text: "" }], tools: ask ? [{ name: "ask_user", args: ask }] : [] }, messages: [], detail: {}, runs: [], actions: [], ctx, writesBefore: 0 }).find((x: { key: string }) => x.key === "residue");
  assert.equal(run("en", "Spend by channel · 双 11 投放")?.pass, true);
  assert.equal(run("en", "Spend by 渠道")?.pass, false);
  assert.equal(run("en", "ROAS", { question: "Which basis?", options: [{ label: "平台口径" }] })?.pass, false);
  assert.equal(run("ja", "チャネル別の広告費（数値）")?.pass, true);
  assert.equal(run("ja", "选择口径")?.pass, false);
});
