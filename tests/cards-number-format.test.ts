// 卡片数字格式统一（真实模型走查 9）：单客成本列没有 ¥、小数位不一（12.5 / 51.65）、百分比不一（2.35% / 25.2%）、来源行同一指标重复。
// - 表格数字列没写单位、引用的是金额指标的 compute_metric 结果：补成金额列（带币种）；百分比指标结果写成数字列：补成百分比列；
// - 一列数字统一小数位；
// - 「来源：」按显示的文字去重。
import test from "node:test";
import assert from "node:assert/strict";
import { resolveCard, type SourceLookup } from "../shared/cards/resolve.ts";
import type { CardSpec, CardSourceInfo, TableColumn } from "../shared/cards/types.ts";
import { columnDigits, formatCell } from "../src/features/cards/format.ts";
import { uniqueSources } from "../src/features/cards/sources.ts";

const metric = (name: string, title: string) => ({ name, title, perspective: "ours", version: 1, scope: "core", mode: "stored", platforms: [] }) as never;
const cost = { metric: { name: "cost_per_customer", format: "currency" }, rows: [{ group: { city: "上海" }, value: 12.5, currency: "CNY" }, { group: { city: "广州" }, value: 51.65, currency: "CNY" }], total: { value: 18.8, currency: "CNY" } };
const rate = { metric: { name: "visit_rate", format: "percent" }, rows: [{ group: { city: "上海" }, value: 0.189 }, { group: { city: "广州" }, value: 0.302 }] };
const fee = { metric: { name: "fee", format: "currency" }, rows: [{ value: 14000, currency: "CNY" }, { value: 12500, currency: "CNY" }] };
const visitors = { metric: { name: "visitors", format: "number" }, rows: [{ value: 1120 }, { value: 242 }] };
const steps: Record<string, unknown> = { c: cost, r: rate, f: fee, v: visitors };
const lookup: SourceLookup = (id) => (steps[id] ? { stepId: id, label: "计算指标", ok: true, value: steps[id], text: JSON.stringify(steps[id]), tool: "compute_metric", metric: metric(id, id) } : undefined);

test("表格数字列没写单位：按引用的指标结果补成金额（带币种）/ 百分比；$calc 金额 ÷ 人数也是金额", () => {
  const spec = {
    type: "table",
    title: "9 月各城市",
    data: {
      columns: [
        { key: "city", label: "城市", type: "text" },
        { key: "cost", label: "单客成本", type: "number" },
        { key: "rate", label: "到店转化率", type: "number" },
        { key: "calc", label: "人均费用", type: "currency" },
        { key: "visitors", label: "到店人数", type: "number" },
      ],
      rows: [0, 1].map((i) => ({
        city: i ? "广州" : "上海",
        cost: { $ref: `c#/rows/${i}/value` },
        rate: { $ref: `r#/rows/${i}/value` },
        calc: { $calc: { op: "ratio", args: [{ $ref: `f#/rows/${i}/value` }, { $ref: `v#/rows/${i}/value` }] } },
        visitors: { $ref: `v#/rows/${i}/value` },
      })),
    },
  } as unknown as CardSpec;
  const { card } = resolveCard(spec, lookup);
  const cols = (card.data as { columns: TableColumn[] }).columns;
  const by = (k: string) => cols.find((c) => c.key === k)!;
  assert.deepEqual([by("cost").type, by("cost").unit], ["currency", "currency:CNY"]);
  assert.equal(by("rate").type, "percent");
  assert.deepEqual([by("calc").type, by("calc").unit], ["currency", "currency:CNY"]);
  assert.deepEqual([by("visitors").type, by("visitors").unit], ["number", undefined], "计数不加单位");
  // 写了单位的列不动
  const kept = resolveCard({ ...spec, data: { ...(spec.data as object), columns: [{ key: "cost", label: "单客成本", type: "currency", unit: "currency:USD" }] } } as unknown as CardSpec, lookup);
  assert.equal((kept.card.data as { columns: TableColumn[] }).columns[0].unit, "currency:USD");
});

test("一列数字统一小数位：金额 2 位、百分比 1 位（有不到 1% 的 2 位）、整数 0 位", () => {
  const d = columnDigits([12.5, 15.9, 51.65], "currency", "currency:CNY");
  assert.equal(d, 2);
  const shown = [12.5, 51.65].map((v) => formatCell(v, "currency", "currency:CNY", d));
  assert.ok(shown.every((s) => /¥/.test(s) && /\.\d\d$/.test(s)), shown.join(" "));
  assert.equal(columnDigits([14000, 21500], "currency", "currency:CNY"), 0);
  const pd = columnDigits([0.189, 0.16, 0.302], "percent");
  assert.equal(pd, 1);
  assert.deepEqual([0.189, 0.16].map((v) => formatCell(v, "percent", undefined, pd)), ["18.9%", "16.0%"]);
  assert.equal(columnDigits([0.0235, 0.252], "percent"), 1);
  assert.equal(columnDigits([0.005, 0.252], "percent"), 2);
  assert.equal(columnDigits([0.2, 0.3], "percent"), 0);
  assert.equal(columnDigits([1120, 242], "number"), 0);
  assert.equal(columnDigits([12.5, 3], "number"), 1);
  assert.equal(columnDigits([], "number"), undefined);
});

test("来源行同一个指标只写一次", () => {
  const s = (stepId: string, name: string): CardSourceInfo => ({ stepId, label: "计算指标", metric: { name, title: name === "a" ? "单客成本" : "到店转化率", perspective: "ours", version: 1, scope: "core", mode: "stored", platforms: [] } as never });
  const out = uniqueSources([s("1", "a"), s("2", "b"), s("3", "a")], "zh");
  assert.deepEqual(out.map((x) => x.stepId), ["1", "2"]);
});

test("走查 10：每千次阅读成本这类金额比率——分子列（内容成本）补 ¥；不到 1 元的单价按需要到 3 位，和正文 ¥0.104 一致", () => {
  const cpm = { metric: { name: "cost_per_k_reads", format: "currency" }, rows: [{ group: { channel: "小红书" }, value: 0.104, numerator: 12800, denominator: 122898, currency: "CNY" }, { group: { channel: "公众号" }, value: 0.118, numerator: 12300, denominator: 104631, currency: "CNY" }] };
  const look: SourceLookup = (id) => (id === "k" ? { stepId: id, label: "计算指标", ok: true, value: cpm, text: JSON.stringify(cpm), tool: "compute_metric", metric: metric(id, id) } : undefined);
  const spec = {
    type: "table",
    title: "各渠道",
    data: {
      columns: [
        { key: "ch", label: "渠道", type: "text" },
        { key: "cpm", label: "每千次阅读成本", type: "number" },
        { key: "cost", label: "内容成本", type: "number" },
        { key: "reads", label: "阅读数", type: "number" },
      ],
      rows: [0, 1].map((i) => ({ ch: String(i), cpm: { $ref: `k#/rows/${i}/value` }, cost: { $ref: `k#/rows/${i}/numerator` }, reads: { $ref: `k#/rows/${i}/denominator` } })),
    },
  } as unknown as CardSpec;
  const cols = (resolveCard(spec, look).card.data as { columns: TableColumn[] }).columns;
  const by = (k: string) => cols.find((c) => c.key === k)!;
  assert.equal(by("cost").unit, "currency:CNY");
  assert.equal(by("reads").unit, undefined);
  const d = columnDigits([0.104, 0.118, 0.131], "currency", "currency:CNY");
  assert.equal(d, 3);
  assert.match(formatCell(0.104, "currency", "currency:CNY", d), /0\.104/);
});
