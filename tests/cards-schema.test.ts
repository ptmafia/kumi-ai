/**
 * 交互卡片的结构校验（spec 2026-10-08-interactive-ui-design §3.4.3、§13.1）：每种 type 的边界（条数、长度、大小）、
 * 数值写法（直接数字 / $ref / $calc，嵌套最多 3 层）、动作、出处、64 KB 上限；prepareArguments 的容错。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { parseCardSpec, prepareCardArgs } from "../shared/cards/schema.ts";

const ok = (raw: unknown) => {
  const r = parseCardSpec(raw);
  if (!r.ok) assert.fail(r.error);
  return r.spec;
};
const bad = (raw: unknown, re: RegExp) => {
  const r = parseCardSpec(raw);
  assert.equal(r.ok, false, "应当被拒绝");
  if (!r.ok) assert.match(r.error, re);
};
const kpi = (items: unknown[]) => ({ type: "kpi", title: "投放日报", data: { items } });

test("kpi：1–6 项，值可以是数字、数字字符串、$ref、$calc；goodWhen 只能 up / down", () => {
  ok(kpi([{ label: "花费", value: 1234.5, unit: "currency:CNY" }]));
  ok(kpi([{ label: "CTR", value: { $calc: { op: "ratio", args: [{ $ref: "call_1#/clicks" }, { $ref: "call_1#/impressions" }] } }, unit: "percent", goodWhen: "up" }]));
  ok(kpi([{ label: "花费", value: "1,234.5", compare: { value: { $ref: "call_1#/prev" }, label: "上周" }, goodWhen: "down" }]));
  bad(kpi([]), /items/);
  bad(kpi(Array.from({ length: 7 }, (_, i) => ({ label: "x" + i, value: i }))), /items/);
  bad(kpi([{ label: "x", value: 1, goodWhen: "sideways" }]), /goodWhen/);
  bad(kpi([{ label: "x", value: { $ref: "没有井号" } }]), /\$ref/);
});

test("$calc：op 只认八种，嵌套最多 3 层", () => {
  const ref = { $ref: "call_1#/a" };
  const nest = (depth: number): unknown => (depth === 0 ? ref : { $calc: { op: "sum", args: [nest(depth - 1), 1] } });
  ok(kpi([{ label: "x", value: nest(3) }]));
  bad(kpi([{ label: "x", value: nest(4) }]), /3 层/);
  bad(kpi([{ label: "x", value: { $calc: { op: "pow", args: [1, 2] } } }]), /op/);
  bad(kpi([{ label: "x", value: { $calc: { op: "ratio", args: [1] } } }]), /ratio/);
});

test("table：1–12 列、行 ≤ 200 或整行 $ref + map；列类型与 priority", () => {
  const columns = [
    { key: "channel", label: "渠道", type: "text" },
    { key: "spend", label: "花费", type: "currency", priority: 1 },
  ];
  ok({ type: "table", title: "渠道明细", data: { columns, rows: [{ channel: "Meta", spend: 100 }], select: "multi" } });
  ok({ type: "table", title: "渠道明细", data: { columns, rows: { $ref: "call_1#/rows", map: { channel: "/name", spend: "/metrics/spend" } } } });
  bad({ type: "table", title: "t", data: { columns: [], rows: [] } }, /columns/);
  bad({ type: "table", title: "t", data: { columns: Array.from({ length: 13 }, (_, i) => ({ key: "k" + i, label: "l", type: "text" })), rows: [] } }, /columns/);
  bad({ type: "table", title: "t", data: { columns, rows: Array.from({ length: 201 }, () => ({ channel: "a", spend: 1 })) } }, /rows/);
  bad({ type: "table", title: "t", data: { columns: [{ key: "a", label: "a", type: "emoji" }], rows: [] } }, /type/);
  bad({ type: "table", title: "t", data: { columns: [{ key: "a", label: "a", type: "text" }, { key: "a", label: "b", type: "text" }], rows: [] } }, /重复/);
});

test("chart：四种 kind、1–8 个系列、≤ 366 个点", () => {
  const base = { kind: "line", x: { key: "day", label: "日期", type: "time" }, series: [{ key: "spend", label: "花费" }] };
  ok({ type: "chart", title: "趋势", data: { ...base, rows: [{ day: "2026-10-01", spend: 1 }] } });
  bad({ type: "chart", title: "趋势", data: { ...base, kind: "pie", rows: [] } }, /kind/);
  bad({ type: "chart", title: "趋势", data: { ...base, series: Array.from({ length: 9 }, (_, i) => ({ key: "s" + i, label: "s" })), rows: [] } }, /series/);
  bad({ type: "chart", title: "趋势", data: { ...base, rows: Array.from({ length: 367 }, (_, i) => ({ day: String(i), spend: i })) } }, /rows/);
});

test("compare：2–12 项、正文 ≤ 2000、id 唯一；select / score", () => {
  const item = (id: string) => ({ id, title: "版本 " + id, body: "正文" });
  ok({ type: "compare", title: "选稿", data: { items: [item("A"), item("B")], select: "multi", score: "stars" } });
  bad({ type: "compare", title: "选稿", data: { items: [item("A")] } }, /items/);
  bad({ type: "compare", title: "选稿", data: { items: [item("A"), { ...item("B"), body: "x".repeat(2001) }] } }, /body/);
  bad({ type: "compare", title: "选稿", data: { items: [item("A"), item("A")] } }, /重复/);
  bad({ type: "compare", title: "选稿", data: { items: [item("A"), { ...item("B"), image: { url: "http://x.com/a.png" } }] } }, /https/);
});

test("checklist ≤ 50、timeline ≤ 60、diff ≤ 30", () => {
  ok({ type: "checklist", title: "问题", data: { items: [{ id: "1", text: "缺少 H1", severity: "high" }] } });
  bad({ type: "checklist", title: "问题", data: { items: Array.from({ length: 51 }, (_, i) => ({ id: String(i), text: "x" })) } }, /items/);
  ok({ type: "timeline", title: "排期", data: { items: [{ id: "1", start: "2026-10-01", end: "2026-10-07", title: "预热" }] } });
  bad({ type: "timeline", title: "排期", data: { items: Array.from({ length: 61 }, (_, i) => ({ id: String(i), start: "2026-10-01", title: "x" })) } }, /items/);
  ok({ type: "diff", title: "预算变更", data: { rows: [{ label: "日预算", before: { $ref: "call_1#/budget" }, after: 800, unit: "currency:CNY" }, { label: "出价策略", before: "最低成本", after: "目标 CPA" }] } });
  bad({ type: "diff", title: "预算变更", data: { rows: [] } }, /rows/);
});

test("渠道卡片：Google 标题 3–15 条、描述 2–4 条是硬性的；Meta 媒体 1–10、CTA 枚举；邮件发件人必填", () => {
  const g = (headlines: number, descriptions: number) => ({
    type: "google_ad",
    title: "搜索广告",
    data: { type: "responsive_search", headlines: Array.from({ length: headlines }, (_, i) => "标题" + i), descriptions: Array.from({ length: descriptions }, (_, i) => "描述" + i), finalUrl: "https://example.com" },
  });
  ok(g(3, 2));
  bad(g(2, 2), /headlines/);
  bad(g(16, 2), /headlines/);
  bad(g(3, 5), /descriptions/);
  const meta = { pageName: "Kumi", placement: "feed", primaryText: "正文", media: [{ assetId: "art_1" }], cta: "LEARN_MORE", linkUrl: "https://example.com" };
  ok({ type: "meta_ad", title: "Meta 广告", data: meta });
  bad({ type: "meta_ad", title: "Meta 广告", data: { ...meta, media: [] } }, /media/);
  bad({ type: "meta_ad", title: "Meta 广告", data: { ...meta, cta: "CLICK_HERE" } }, /cta/);
  ok({ type: "email", title: "邮件", data: { fromName: "Kumi", fromAddress: "news@example.com", subject: "十月上新", html: "<p>hi</p>", recipients: { $ref: "call_1#/count" } } });
  bad({ type: "email", title: "邮件", data: { fromName: "Kumi", subject: "x" } }, /fromAddress/);
  ok({ type: "channel_post", title: "帖子", data: { platform: "LINE", account: "@kumi", text: "上新啦" } });
});

test("顶层：标题 ≤ 80、副标题 ≤ 160、出处 ≤ 10、动作 ≤ 4 且 id 唯一、按钮文字 ≤ 20、data ≤ 64 KB", () => {
  const base = kpi([{ label: "x", value: 1 }]);
  bad({ ...base, title: "x".repeat(81) }, /title/);
  bad({ ...base, subtitle: "x".repeat(161) }, /subtitle/);
  bad({ ...base, sources: Array.from({ length: 11 }, (_, i) => ({ stepId: "c" + i })) }, /sources/);
  ok({ ...base, actions: [{ id: "a", label: "用这个版本", kind: "reply", style: "primary", requires: "selection" }] });
  bad({ ...base, actions: Array.from({ length: 5 }, (_, i) => ({ id: "a" + i, label: "x", kind: "reply" })) }, /actions/);
  bad({ ...base, actions: [{ id: "a", label: "x", kind: "reply" }, { id: "a", label: "y", kind: "save" }] }, /重复/);
  bad({ ...base, actions: [{ id: "a", label: "x".repeat(21), kind: "reply" }] }, /label/);
  bad({ ...base, actions: [{ id: "a", label: "打开", kind: "open" }] }, /target/);
  bad({ type: "kpi", title: "x", data: { items: [{ label: "x".repeat(70_000), value: 1 }] } }, /64 KB|label/);
  bad({ type: "radar", title: "x", data: {} }, /type/);
});

test("prepareCardArgs：字符串化的 JSON 解析回对象、去掉多余的包裹", () => {
  const spec = { type: "kpi", title: "x", data: { items: [{ label: "a", value: 1 }] } };
  assert.deepEqual(prepareCardArgs({ ...spec, data: JSON.stringify(spec.data) }), spec);
  assert.deepEqual(prepareCardArgs({ card: spec }), spec);
  assert.deepEqual(prepareCardArgs(JSON.stringify(spec)), spec);
  assert.deepEqual(prepareCardArgs({ ...spec, sources: '[{"stepId":"call_1"}]', actions: "[]" }), { ...spec, sources: [{ stepId: "call_1" }], actions: [] });
  // data 解析不了：直接说清问题和位置（真实模型常写出截断的 JSON），不再交给 schema 报「要是对象」
  assert.throws(() => prepareCardArgs({ ...spec, data: "{坏的" }), /data 是字符串且不是合法 JSON（第 2 个字符附近），请直接传对象/);
});
