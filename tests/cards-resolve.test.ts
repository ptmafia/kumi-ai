/**
 * 数据来源核对（spec §3.5、§13.1）：直接数字的容差与百分比互认、数字字符串、$ref 取值失败、$calc 各运算与嵌套、
 * 整行引用 + map、出处不存在 / 是错误结果 / 是 show_card、降级判定、哪些字段要核对。
 * resolveCard 是纯函数：出处由调用方的 lookup 给出（服务端从会话里读工具结果）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { resolveCard, type StepSource } from "../shared/cards/resolve.ts";
import { parseCardSpec } from "../shared/cards/schema.ts";
import type { CardSpec } from "../shared/cards/types.ts";

const sources: Record<string, StepSource> = {
  call_meta: {
    stepId: "call_meta",
    label: "Meta Ads · 广告报表",
    ok: true,
    text: "",
    value: { data: { spend: 1234.56, revenue: 4938.24, clicks: 320, impressions: 12000, ctr: 0.02667, rows: [{ name: "Meta", metrics: { spend: 1000, conv: 20 } }, { name: "Google", metrics: { spend: "2,000", conv: 25 } }] } },
  },
  call_prev: { stepId: "call_prev", label: "Meta Ads · 上周报表", ok: true, text: "", value: { spend: 1000 } },
  call_text: { stepId: "call_text", label: "Ptengine · 查询指标", ok: true, text: "访问 12,000 次，转化率 2.5%，CPA ¥38.6", value: undefined },
  call_err: { stepId: "call_err", label: "出错的工具", ok: false, text: "HTTP 500", value: undefined },
};
const lookup = (id: string) => sources[id];
const spec = (raw: unknown): CardSpec => {
  const r = parseCardSpec(raw);
  if (!r.ok) assert.fail(r.error);
  return r.spec;
};
const kpiOf = (items: unknown[], src?: string[]) => spec({ type: "kpi", title: "日报", data: { items }, ...(src ? { sources: src.map((stepId) => ({ stepId })) } : {}) });

test("直接写的数字：在出处里找得到才通过，容差是显示精度的半个单位", () => {
  const r = resolveCard(kpiOf([{ label: "花费", value: 1234.6 }, { label: "点击", value: 320 }], ["call_meta"]), lookup);
  assert.equal(r.verification.status, "verified");
  assert.equal((r.card.data as any).items[0].value, 1234.6);
  assert.deepEqual(r.card.sources, [{ stepId: "call_meta", label: "Meta Ads · 广告报表" }]);
  const off = resolveCard(kpiOf([{ label: "花费", value: 1234.7 }], ["call_meta"]), lookup);
  assert.equal(off.verification.status, "degraded");
  assert.deepEqual(off.verification.unverified, ["data/items/0/value"]);
  const noSource = resolveCard(kpiOf([{ label: "点击", value: 320 }]), lookup);
  assert.equal(noSource.verification.status, "degraded", "没写出处的直接数字不算通过");
});

test("百分比互认：12.3 ↔ 0.123；文本结果里的数字字符串（12,000、2.5%、¥38.6）也能对上", () => {
  assert.equal(resolveCard(kpiOf([{ label: "CTR", value: 2.67, unit: "percent" }], ["call_meta"]), lookup).verification.status, "verified");
  assert.equal(resolveCard(kpiOf([{ label: "访问", value: 12000 }, { label: "转化率", value: 0.025 }, { label: "CPA", value: "38.6" }], ["call_text"]), lookup).verification.status, "verified");
  assert.equal(resolveCard(kpiOf([{ label: "访问", value: "12,000" }], ["call_text"]), lookup).verification.status, "verified");
});

test("$ref：取到数字（或数字字符串）就通过并自动记为出处；取不到 / 不是数字算未核对", () => {
  const r = resolveCard(kpiOf([{ label: "花费", value: { $ref: "call_meta#/data/spend" } }, { label: "Google 花费", value: { $ref: "call_meta#/data/rows/1/metrics/spend" } }]), lookup);
  assert.equal(r.verification.status, "verified");
  assert.deepEqual((r.card.data as any).items.map((i: any) => i.value), [1234.56, 2000]);
  assert.deepEqual(r.card.sources.map((s) => s.stepId), ["call_meta"]);
  const miss = resolveCard(kpiOf([{ label: "x", value: { $ref: "call_meta#/data/nope" } }, { label: "y", value: { $ref: "call_meta#/data/rows/0/name" } }]), lookup);
  assert.deepEqual(miss.verification.unverified, ["data/items/0/value", "data/items/1/value"]);
  assert.equal((miss.card.data as any).items[0].value, null);
});

test("$calc：八种运算、嵌套、除以 0 不通过", () => {
  const r = (calc: unknown) => resolveCard(kpiOf([{ label: "x", value: calc }]), lookup);
  const v = (calc: unknown) => (r(calc).card.data as any).items[0].value;
  const spend = { $ref: "call_meta#/data/spend" };
  const revenue = { $ref: "call_meta#/data/revenue" };
  assert.equal(v({ $calc: { op: "ratio", args: [revenue, spend] } }), 4);
  assert.equal(v({ $calc: { op: "diff", args: [revenue, spend] } }), 4938.24 - 1234.56);
  assert.ok(Math.abs(v({ $calc: { op: "pct_change", args: [spend, { $ref: "call_prev#/spend" }] } }) - 0.23456) < 1e-9);
  assert.equal(v({ $calc: { op: "sum", args: [{ $ref: "call_meta#/data/clicks" }, 80] } }), 400, "没核对上的参数照样算出值（降级时按文字显示）");
  assert.equal(r({ $calc: { op: "sum", args: [{ $ref: "call_meta#/data/clicks" }, 80] } }).verification.status, "degraded", "参数要逐个核对：80 找不到出处");
  assert.equal(v({ $calc: { op: "sum", args: [{ $ref: "call_meta#/data/clicks" }, { $ref: "call_meta#/data/impressions" }] } }), 12320);
  assert.equal(v({ $calc: { op: "avg", args: [{ $ref: "call_meta#/data/clicks" }, { $ref: "call_meta#/data/impressions" }] } }), 6160);
  assert.equal(v({ $calc: { op: "min", args: [spend, revenue] } }), 1234.56);
  assert.equal(v({ $calc: { op: "max", args: [spend, revenue] } }), 4938.24);
  assert.equal(v({ $calc: { op: "share", args: [{ $ref: "call_meta#/data/clicks" }, { $ref: "call_meta#/data/clicks" }, { $ref: "call_meta#/data/clicks" }] } }), 0.5);
  // 嵌套：ROAS 的环比
  assert.ok(Math.abs(v({ $calc: { op: "pct_change", args: [{ $calc: { op: "ratio", args: [revenue, spend] } }, { $ref: "call_meta#/data/rows/1/metrics/conv" }] } }) - (4 - 25) / 25) < 1e-9);
  const zero = r({ $calc: { op: "ratio", args: [spend, { $calc: { op: "diff", args: [spend, spend] } }] } });
  assert.equal(zero.verification.status, "degraded");
  assert.equal((zero.card.data as any).items[0].value, null);
});

test("$calc 的参数可以引用数组：sum / avg 把数组展开", () => {
  const card = spec({
    type: "kpi",
    title: "x",
    data: { items: [{ label: "总转化", value: { $calc: { op: "sum", args: [{ $ref: "call_meta#/data/rows/0/metrics/conv" }, { $ref: "call_meta#/data/rows/1/metrics/conv" }] } } }] },
  });
  assert.equal((resolveCard(card, lookup).card.data as any).items[0].value, 45);
});

test("表格整行引用 + map：按行取值，数字列由出处给出视为通过；超过 200 行不收", () => {
  const card = spec({
    type: "table",
    title: "渠道",
    data: {
      columns: [
        { key: "channel", label: "渠道", type: "text" },
        { key: "spend", label: "花费", type: "currency" },
        { key: "conv", label: "转化", type: "number" },
      ],
      rows: { $ref: "call_meta#/data/rows", map: { channel: "/name", spend: "/metrics/spend", conv: "/metrics/conv" } },
    },
  });
  const r = resolveCard(card, lookup);
  assert.equal(r.verification.status, "verified");
  assert.deepEqual((r.card.data as any).rows, [
    { channel: "Meta", spend: 1000, conv: 20 },
    { channel: "Google", spend: 2000, conv: 25 },
  ]);
  const big: Record<string, StepSource> = { call_big: { stepId: "call_big", label: "x", ok: true, text: "", value: { rows: Array.from({ length: 201 }, (_, i) => ({ n: i })) } } };
  const tooMany = resolveCard(
    spec({ type: "table", title: "x", data: { columns: [{ key: "n", label: "n", type: "number" }], rows: { $ref: "call_big#/rows" } } }),
    (id) => big[id],
  );
  assert.equal(tooMany.verification.status, "degraded");
  assert.deepEqual((tooMany.card.data as any).rows, []);
});

test("表格里直接写的数字列逐格核对；文本列、日期列不核对", () => {
  const card = spec({
    type: "table",
    title: "渠道",
    sources: [{ stepId: "call_meta" }],
    data: {
      columns: [
        { key: "channel", label: "渠道", type: "text" },
        { key: "spend", label: "花费", type: "currency" },
        { key: "day", label: "日期", type: "date" },
      ],
      rows: [
        { channel: "Meta 99", spend: 1000, day: "2026-10-01" },
        { channel: "Google", spend: 999, day: "2026-10-02" },
      ],
    },
  });
  const r = resolveCard(card, lookup);
  assert.equal(r.verification.status, "degraded");
  assert.deepEqual(r.verification.unverified, ["data/rows/1/spend"]);
});

test("出处：不存在、出错的结果、show_card 自己都无效，写进 invalidSources；无效出处里的数字不算", () => {
  const r = resolveCard(kpiOf([{ label: "x", value: 500 }], ["call_nope", "call_err"]), lookup);
  assert.deepEqual(r.verification.invalidSources, ["call_nope", "call_err"]);
  assert.equal(r.verification.status, "degraded");
  const ref = resolveCard(kpiOf([{ label: "x", value: { $ref: "call_err#/a" } }]), lookup);
  assert.deepEqual(ref.verification.invalidSources, ["call_err"]);
});

test("哪些字段要核对：compare / checklist / 广告文案不核对（no_numbers）；diff 的数字 before / after、email.recipients 要核对", () => {
  const compare = resolveCard(spec({ type: "compare", title: "选稿", data: { items: [{ id: "A", title: "A", body: "首单立减 50 元" }, { id: "B", title: "B", body: "满 300 减 80" }] } }), lookup);
  assert.equal(compare.verification.status, "no_numbers");
  const diff = resolveCard(
    spec({ type: "diff", title: "预算", sources: [{ stepId: "call_prev" }], data: { rows: [{ label: "日预算", before: 1000, after: 1200 }, { label: "策略", before: "最低成本", after: "目标 CPA" }] } }),
    lookup,
  );
  assert.deepEqual(diff.verification.unverified, ["data/rows/0/after"]);
  const email = resolveCard(spec({ type: "email", title: "邮件", data: { fromName: "K", fromAddress: "a@b.co", subject: "s", text: "退订", recipients: 4000 } }), lookup);
  assert.deepEqual(email.verification.unverified, ["data/recipients"]);
});

test("图表的系列值要核对；chart 降级后数据仍在（前端改成表格）", () => {
  const card = spec({
    type: "chart",
    title: "花费",
    sources: [{ stepId: "call_meta" }],
    data: { kind: "bar", x: { key: "ch", label: "渠道", type: "category" }, series: [{ key: "spend", label: "花费" }], rows: [{ ch: "Meta", spend: 1000 }, { ch: "Google", spend: 2001 }] },
  });
  const r = resolveCard(card, lookup);
  assert.equal(r.verification.status, "degraded");
  assert.deepEqual(r.verification.unverified, ["data/rows/1/spend"]);
  assert.equal((r.card.data as any).rows[1].spend, 2001);
});

test("图片：https 地址在本会话出现过才 trusted；资产 id 原样", () => {
  const card = spec({
    type: "meta_ad",
    title: "广告",
    data: { pageName: "K", placement: "feed", primaryText: "x", media: [{ url: "https://cdn.example.com/a.png" }, { url: "https://evil.example/b.png" }, { assetId: "art_1" }], cta: "SHOP_NOW", linkUrl: "https://example.com" },
  });
  const r = resolveCard(card, lookup, { knownUrls: new Set(["https://cdn.example.com/a.png"]) });
  assert.deepEqual((r.card.data as any).media, [{ url: "https://cdn.example.com/a.png", trusted: true }, { url: "https://evil.example/b.png", trusted: false }, { assetId: "art_1" }]);
});

test("渠道规则的提示随卡片带上（Google 标题超 30 宽度）", () => {
  const r = resolveCard(
    spec({ type: "google_ad", title: "RSA", data: { type: "responsive_search", headlines: ["十月上新全场满三百减八十元限时三天", "b", "c"], descriptions: ["d1", "d2"], finalUrl: "https://example.com" } }),
    lookup,
  );
  assert.deepEqual(r.card.warnings, [{ path: "headlines/0", rule: "google_headline_length", max: 30, actual: 34 }]);
});

test("走查 12 N9：表格文字列的 $ref 取到分组键（带点）里的标题；整行引用时分组值是对象也取标题", () => {
  const metric: StepSource = {
    stepId: "call_metric",
    label: "订单金额合计",
    ok: true,
    text: "",
    value: { rows: [{ group: { "member_points_12.member": { id: "o1", title: "M1002" } }, value: 2160 }, { group: { "member_points_12.member": { id: "o2", title: "M1004" } }, value: 1398 }] },
  };
  const look = (id: string) => (id === "call_metric" ? metric : undefined);
  const columns = [
    { key: "member", label: "会员", type: "text" },
    { key: "amount", label: "订单金额合计", type: "currency" },
  ];
  const cells = resolveCard(
    spec({
      type: "table",
      title: "名单",
      data: {
        columns,
        rows: [0, 1].map((i) => ({ member: { $ref: `call_metric#/rows/${i}/group/member_points_12.member/title` }, amount: { $ref: `call_metric#/rows/${i}/value` } })),
      },
    }),
    look,
  );
  assert.deepEqual((cells.card.data as any).rows, [
    { member: "M1002", amount: 2160 },
    { member: "M1004", amount: 1398 },
  ]);
  assert.equal(cells.verification.status, "verified");
  // 指到对象本身（少写了 /title）也显示标题
  const obj = resolveCard(spec({ type: "table", title: "名单", data: { columns, rows: [{ member: { $ref: "call_metric#/rows/0/group/member_points_12.member" }, amount: { $ref: "call_metric#/rows/0/value" } }] } }), look);
  assert.equal((obj.card.data as any).rows[0].member, "M1002");
  // 整行引用 + map
  const whole = resolveCard(spec({ type: "table", title: "名单", data: { columns, rows: { $ref: "call_metric#/rows", map: { member: "/group/member_points_12.member", amount: "/value" } } } }), look);
  assert.deepEqual((whole.card.data as any).rows, [
    { member: "M1002", amount: 2160 },
    { member: "M1004", amount: 1398 },
  ]);
});
