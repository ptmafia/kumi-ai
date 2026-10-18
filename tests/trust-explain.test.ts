// 「怎么算的」「我替你做了这些选择」的纯函数（shared/ontology/trust.ts，feat/trust-explain）：
// 只从工具调用的参数、结果与 details 确定地推出来；没有选择时不出；最多 4 条；按主推认的对象要真的按它算了才算。
import test from "node:test";
import assert from "node:assert/strict";
import { assumptionsOf, metricExplainOf, periodIsChoice, type MetricTrustDetails, type ResolveTrustDetails, type TrustCall } from "../shared/ontology/trust.ts";

const trust = (o: Partial<MetricTrustDetails> & { arg?: unknown; applies?: boolean } = {}): MetricTrustDetails => ({
  kind: "metric_trust",
  v: 1,
  formula: { kind: "ratio", numerator: "转化价值（平台自报）", denominator: "花费" },
  period: { arg: (o.arg ?? "last_7_days") as string, applies: o.applies ?? true, weekStart: "monday", tzSource: "metric" },
  ...(o.filters ? { filters: o.filters } : {}),
  ...(o.featured ? { featured: o.featured } : {}),
  ...(o.basis ? { basis: o.basis } : {}),
});
const result = (o: Record<string, unknown> = {}) =>
  "[step:c1]\n" +
  JSON.stringify({
    metric: { name: "platform_roas", title: "ROAS（平台口径）", format: "ratio", version: 1 },
    period: { from: "2026-10-08", to: "2026-10-14" },
    timezone: "Asia/Shanghai",
    groupBy: [],
    truncated: false,
    rows: [{ group: {}, value: 2.52, numerator: 187436, denominator: 74380.44 }],
    total: { value: 2.52 },
    ...o,
  });
const metricCall = (details: unknown, args: Record<string, unknown> = { metric: "platform_roas", periodKind: "rolling", period: "last_7_days" }, res = result()): TrustCall => ({ tool: "compute_metric", args, result: res, details, ok: true });

test("期间：最近 N 天（N≥2）、本周 / 上周、本月算选择；今天、昨天、上月、具体日期不算", () => {
  for (const p of ["last_7_days", "last_14_days", "last_30_days", "this_week", "last_week", "this_month", "last_3_days"]) assert.equal(periodIsChoice(p), true, p);
  for (const p of ["today", "yesterday", "last_month", "last_1_days", { from: "2026-10-01", to: "2026-10-07" }, undefined]) assert.equal(periodIsChoice(p), false, JSON.stringify(p));
});

test("最近 7 天：一条时间选择，写解析出的日期、时区与来源，选项去掉当前这个", () => {
  const [a, ...rest] = assumptionsOf([metricCall(trust())]);
  assert.equal(rest.length, 0);
  assert.equal(a.kind, "period");
  if (a.kind !== "period") return;
  assert.deepEqual([a.arg, a.from, a.to, a.timezone, a.tzSource], ["last_7_days", "2026-10-08", "2026-10-14", "Asia/Shanghai", "metric"]);
  assert.ok(!a.options.includes("last_7_days"));
  assert.ok(a.options.length >= 3);
});

test("没有歧义不出：具体日期、今天；库存这类不按日期的指标；只有一个口径；失败的调用", () => {
  assert.deepEqual(assumptionsOf([metricCall(trust({ arg: { from: "2026-10-01", to: "2026-10-07" } }))]), []);
  assert.deepEqual(assumptionsOf([metricCall(trust({ arg: "today" }))]), []);
  assert.deepEqual(assumptionsOf([metricCall(trust({ applies: false }))]), []);
  assert.deepEqual(assumptionsOf([{ ...metricCall(trust()), ok: false }]), []);
  // 没有 details（旧会话）：不推测
  assert.deepEqual(assumptionsOf([metricCall(undefined)]), []);
});

test("模型把用户说的期间（periodQuote，任何语言）换算成具体日期：照用户原话写出来，可以改", () => {
  const t = trust({ arg: { from: "2026-09-18", to: "2026-10-17" } });
  t.period.quote = "최근 30일";
  const [a] = assumptionsOf([metricCall(t, { metric: "spend", period: { from: "2026-09-18", to: "2026-10-17" } }, result({ period: { from: "2026-09-18", to: "2026-10-17" } }))]);
  assert.equal(a.kind, "period");
  assert.equal(a.kind === "period" && a.quote, "최근 30일");
});


test("口径：按个人记忆里的偏好选了一个，列出另一个口径可以改；排在时间前面", () => {
  const basis = { why: "memory" as const, term: "ROAS", chosen: { name: "platform_roas", label: "平台口径" }, alternatives: [{ name: "attributed_roas", label: "归因口径" }] };
  const out = assumptionsOf([metricCall(trust({ basis }))]);
  assert.deepEqual(
    out.map((x) => x.kind),
    ["basis", "period"],
  );
  assert.equal(out[0].kind === "basis" && out[0].chosen, "平台口径");
  assert.deepEqual(out[0].kind === "basis" && out[0].options, ["归因口径"]);
});

const black = { oid: "oaaaaaaaaaaaaaaaaaaaa", title: "[Regina Pro] ブーツ", type: "product", detail: { 商品链接名: "boots-reginapro-black", 商品状态: "在售", 库存合计: 2583 } };
const red = { oid: "obbbbbbbbbbbbbbbbbbbb", title: "[Regina Pro] ブーツ", type: "product", detail: { 商品链接名: "boots-reginapro-blackrubyred", 商品状态: "在售", 库存合计: 1341 } };
const record = { title: "[Regina Pro]（ブラック、リンク名 boots-reginapro-black）", type: "本月主推", from: "2026-10-01", to: "2026-10-31", source: "对话录入" };
const resolveCall = (f: ResolveTrustDetails["featured"]): TrustCall => ({ tool: "resolve_entity", args: { text: "主推商品" }, result: "[step:c0]\n{}", details: { kind: "resolve_trust", v: 1, featured: f }, ok: true });

test("按主推记录认的商品：后面按它的编号算了才出；同名的其他几件是可换的选项", () => {
  const stock = metricCall(trust({ applies: false, filters: [{ key: "product", title: "商品", values: [black.oid] }] }), { metric: "stock_units", period: "today", filters: { product: black.oid } });
  const r = resolveCall({ via: "pick", record, picked: [black], alternatives: [red] });
  const [a, ...rest] = assumptionsOf([r, stock]);
  assert.equal(rest.length, 0);
  assert.equal(a.kind, "featured");
  if (a.kind !== "featured") return;
  assert.equal(a.picked[0].oid, black.oid);
  assert.deepEqual(a.options.map((o) => o.oid), [red.oid]);
  assert.equal(a.record?.type, "本月主推");
  // 认了却没按它算（例如后来用户选了别的）：不出
  assert.deepEqual(assumptionsOf([r, metricCall(trust({ applies: false }), { metric: "stock_units", period: "today", filters: { product: red.oid } })]), []);
});

test("compute_metric 自动按主推那件算（auto）与 resolve 认的是同一件：只写一次", () => {
  const f = { via: "auto" as const, record, picked: [black], alternatives: [] };
  const out = assumptionsOf([resolveCall({ ...f, via: "record" }), metricCall(trust({ applies: false, featured: f, filters: [{ key: "product", title: "商品", values: [black.oid] }] }), { metric: "out_of_stock_variants", period: "today" })]);
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, "featured");
});

test("最多 4 条（5 个指标各算一次）；同一个指标算了几次、没出卡片时按最后一次", () => {
  const periods = ["last_7_days", "last_14_days", "last_30_days", "this_week", "this_month"];
  const calls = periods.map((p, i) => metricCall(trust({ arg: p }), { metric: `m${i}`, period: p }, result({ metric: { name: `m${i}`, title: `指标 ${i}`, format: "number" }, period: { from: `2026-09-0${i + 1}`, to: "2026-10-14" } })));
  assert.equal(assumptionsOf(calls).length, 4);
  const same = periods.map((p, i) => metricCall(trust({ arg: p }), { metric: "spend", period: p }, result({ period: { from: `2026-09-0${i + 1}`, to: "2026-10-14" } })));
  const only = assumptionsOf(same);
  assert.equal(only.length, 1);
  assert.equal(only[0].kind === "period" && only[0].arg, "this_month");
});

test("怎么算的：口径算法、期间与时区、筛选值换成对象名、取全了；按天的结果行带分子分母", () => {
  const value = JSON.parse(
    result({
      groupBy: ["date"],
      grain: "day",
      groupByTitles: { date: "日期" },
      rows: [
        { group: { date: "2026-10-08" }, value: 2, numerator: 20, denominator: 10 },
        { group: { date: "2026-10-09" }, value: 2.5, numerator: 25, denominator: 10 },
      ],
      dataAgeSeconds: 40,
    }).replace(/^\[step:[^\]]+\]\s*/, ""),
  );
  const e = metricExplainOf(value, trust({ filters: [{ key: "campaign", title: "广告活动", values: ["oxxxxxxxxxxxxxxxxxxxx"] }] }), (oid) => (oid === "oxxxxxxxxxxxxxxxxxxxx" ? "双11 Meta m1" : undefined))!;
  assert.deepEqual(e.formula, { kind: "ratio", numerator: "转化价值（平台自报）", denominator: "花费" });
  assert.deepEqual(e.period, { from: "2026-10-08", to: "2026-10-14", arg: "last_7_days" });
  assert.equal(e.timezone, "Asia/Shanghai");
  assert.deepEqual(e.groupBy, ["日期"]);
  assert.deepEqual(e.filters, [{ title: "广告活动", values: ["双11 Meta m1"] }]);
  assert.equal(e.complete, true);
  assert.equal(e.cacheAgeSeconds, 40);
  assert.equal(e.rowCount, 2);
  assert.deepEqual(e.rows![1], { label: "2026-10-09", value: 2.5, numerator: 25, denominator: 10 });
  assert.deepEqual(e.parts, { numerator: "转化价值（平台自报）", denominator: "花费" });
});

test("怎么算的：没取全时写取到多少；库存这类是现在的数；单个数不列结果行；没有 details 的旧结果也能给出期间与数据", () => {
  const cut = metricExplainOf(JSON.parse(result({ truncated: true, coverage: { rows: 3300, ratio: 0.4, reason: "deadline" }, sourceErrors: [{ source: "Google Ads", code: "x", message: "超时" }] }).slice(10)), trust())!;
  assert.equal(cut.complete, false);
  assert.deepEqual(cut.coverage, { rows: 3300, ratio: 0.4, reason: "deadline" });
  assert.deepEqual(cut.failedSources, ["Google Ads"]);
  const stock = metricExplainOf(JSON.parse(result().slice(10)), trust({ applies: false }))!;
  assert.equal(stock.current, true);
  assert.equal(stock.period, undefined);
  assert.equal(stock.rows, undefined);
  const old = metricExplainOf(JSON.parse(result().slice(10)), undefined)!;
  assert.deepEqual(old.period, { from: "2026-10-08", to: "2026-10-14" });
  assert.equal(old.formula, undefined);
  assert.equal(metricExplainOf({ hello: 1 }, undefined), null);
});

test("口径闸：按记忆里的偏好 / 用户跳过 / 没人能回答选了口径时带 trust（给界面）；用户自己说了口径、只有一个口径时不带；给模型的 note 不变", async () => {
  const basis = await import("../server/ontology/basis.ts");
  const metric = (name: string, title: string, o: Record<string, unknown> = {}) => [name, { name, ontologyId: "s1", scope: "d11", v: 1, definitionHash: "h", def: { name, title, synonyms: [], description: `${title}的说明。`, perspective: "ours", type: "simple", ...o } }] as const;
  const rt = {
    metrics: new Map<string, any>([
      metric("d11.platform_roas", "ROAS（平台口径）", { synonyms: ["ROAS"], perspective: "platform" }),
      metric("d11.attributed_roas", "ROAS（归因口径）", { synonyms: ["ROAS"], counterpart: "platform_roas" }),
      metric("d11.spend", "花费"),
    ]),
  } as never;
  const tc = (userText: string) => ({ userText, ctx: { workspaceId: "w", userId: "u" }, sessionId: "s" }) as never;
  const inputs = (o: Partial<{ memories: string[]; nobody: boolean }>) => ({ questions: [], memories: [], nobody: false, lang: "zh" as const, ...o });
  const mem = await basis.basisGate(tc("双 11 的 ROAS"), rt, "d11.platform_roas", inputs({ memories: ["说 ROAS 默认用平台口径"] }));
  assert.deepEqual("trust" in mem && mem.trust, { why: "memory", term: "ROAS", chosen: { name: "d11.platform_roas", label: "平台口径" }, alternatives: [{ name: "d11.attributed_roas", label: "归因口径" }] });
  assert.match((mem as { note: string }).note, /个人记忆里的偏好/);
  const nobody = await basis.basisGate(tc("双 11 的 ROAS"), rt, "d11.platform_roas", inputs({ nobody: true }));
  assert.equal("trust" in nobody && nobody.trust?.why, "nobody");
  const said = await basis.basisGate(tc("双 11 的 ROAS（平台口径）"), rt, "d11.platform_roas", inputs({}));
  assert.ok(!("trust" in said) || !said.trust);
  const single = await basis.basisGate(tc("双 11 花费"), rt, "d11.spend", inputs({}));
  assert.ok(!("trust" in single) || !single.trust);
});
