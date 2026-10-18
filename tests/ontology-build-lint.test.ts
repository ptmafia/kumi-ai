// 结构 lint 的构建补充（计划 M2-3）：系统孤岛、冗余属性、指标缺回补窗口说明（都只提醒）。
import test from "node:test";
import assert from "node:assert/strict";
import { lintDef } from "../shared/ontology/lint.ts";
import { dtcCore } from "./helpers/ontology-live.ts";
import type { OntologyDef } from "../shared/ontology/types.ts";

const codes = (d: OntologyDef, code: string) => lintDef(d).filter((i) => i.code === code);

test("系统孤岛：主键、标题、属性几乎一样的两个类型", () => {
  const d = dtcCore();
  assert.deepEqual(codes(d, "lint_silo"), []);
  const camp = d.types.find((t) => t.name === "campaign")!;
  d.types.push({ ...structuredClone(camp), name: "google_campaign", title: "Google 广告活动" });
  const w = codes(d, "lint_silo");
  assert.equal(w.length, 1);
  assert.equal(w[0].severity, "warn");
  assert.deepEqual(w[0].params, { a: "广告活动", b: "Google 广告活动" });
});

test("冗余属性：标题一样，或每个来源都取自同一个字段", () => {
  const d = dtcCore();
  assert.deepEqual(codes(d, "lint_redundant_property"), []);
  const t = d.types.find((x) => x.name === "ad_spend_daily")!;
  t.properties.push({ name: "cost", title: "花费", type: "currency" });
  assert.equal(codes(d, "lint_redundant_property")[0].message, "「{type}」里「{a}」和「{b}」标题一样，看起来是重复的属性：留一个，或者改个能区分的标题");
  const d2 = dtcCore();
  const t2 = d2.types.find((x) => x.name === "ad_spend_daily")!;
  t2.properties.push({ name: "amount", title: "金额", type: "currency" });
  for (const s of t2.sources!) s.map.amount = s.map.spend;
  const w = codes(d2, "lint_redundant_property");
  assert.equal(w.length, 1);
  assert.deepEqual(w[0].params, { type: "每日广告花费", a: "spend", b: "amount" });
});

test("指标缺回补窗口：广告平台 / GA4 的指标没写 restatementDays 就提醒；写了（0 也算）就不提醒；说明文字怎么写都不算（审计 #124）", () => {
  const d = dtcCore();
  for (const m of d.metrics) if ("name" in m) delete m.restatementDays;
  const w = codes(d, "lint_no_backfill_note");
  assert.equal(w.length, 1);
  assert.equal(w[0].severity, "warn");
  assert.equal(w[0].params?.names, "花费 · 转化价值（平台自报） · ROAS（平台口径） · ROAS");
  // 韩文、西语写的回补说明以前一直报警告；现在只看字段
  for (const m of d.metrics) if ("name" in m) m.description += "（최근 며칠 숫자는 나중에 바뀔 수 있음）";
  assert.equal(codes(d, "lint_no_backfill_note").length, 1, "说明文字不算");
  for (const m of d.metrics) if ("name" in m) m.restatementDays = m.name === "spend" ? 0 : 28;
  assert.deepEqual(codes(d, "lint_no_backfill_note"), []);
});
