// 计费 B8「用量」页（设计 7.2）：三种角色看到的控件不同——所有者 / 编辑者有「按成员」、看整个工作空间；成员 / 查看者只有
// 「按来源 / 按 Agent / 按模型」，说明写「你自己」，进度条标明是整个工作空间的积分池。表：自带 Key 一行（不扣积分，积分与占比是「—」）、
// 执行服务一行（显示分钟）；空状态「本周期还没有用量」；进度条下面的预计；运行详情的「约 X 积分」。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { canEdit, type Role } from "../src/app/permissions.ts";
import { UsageView, usageAmount, usageForecast, usageGroupings, usageShare } from "../src/features/billing/UsagePage.tsx";
import type { UsageResponse } from "../src/features/billing/api.ts";
import { runCreditsText } from "../src/features/conversation/stats.ts";

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 9, 11, 3);
const report = (o: Partial<UsageResponse> = {}): UsageResponse => ({
  range: { from: T0, to: T0 + 31 * DAY },
  by: "source",
  total: 21_445,
  rows: [
    { key: "conversation", label: "会话", credits: 16_346, inputTokens: 1400, outputTokens: 280, cacheReadTokens: 300, cacheWriteTokens: 50, minutes: 0, calls: 2, byok: false },
    { key: "sandbox", label: "执行服务（分钟）", credits: 5000, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, minutes: 5, calls: 0, byok: false },
    { key: "title", label: "会话标题", credits: 99, inputTokens: 30, outputTokens: 4, cacheReadTokens: 0, cacheWriteTokens: 0, minutes: 0, calls: 1, byok: false },
    { key: "rule", label: "自动规则", credits: 0, inputTokens: 5000, outputTokens: 500, cacheReadTokens: 0, cacheWriteTokens: 0, minutes: 0, calls: 3, byok: true },
  ],
  runOutAt: null,
  scope: "workspace",
  balance: { used: 21_445, total: 10_000_000, unlimited: false, periodStart: T0, periodEnd: T0 + 31 * DAY },
  forecast: null,
  ...o,
});
const noop = () => undefined;
const render = (role: Role, r: UsageResponse | null = report(), extra: Record<string, unknown> = {}) =>
  renderToStaticMarkup(h(UsageView, { report: r, self: !canEdit(role), range: "period", by: "source", onRange: noop, onBy: noop, onExport: noop, ...extra }));
const segments = (html: string) => [...html.matchAll(/role="radio"[^>]*>([^<]+)</g)].map((m) => m[1]);

test("所有者、编辑者：四个分组（含「按成员」），看整个工作空间", () => {
  for (const role of ["owner", "editor"] as const) {
    const html = render(role);
    assert.deepEqual(segments(html), ["按来源", "按成员", "按助手", "按模型"], role);
    assert.match(html, /本周期的积分用量，按来源、成员、助手或模型查看/); // 附录 A-19：「按 Agent」改「按助手」，说明同一叫法
    assert.match(html, /data-usage-meter[\s\S]*本周期积分/);
    assert.match(html, /data-usage-export[^>]*>[\s\S]*导出 CSV/);
  }
});

test("成员、查看者：没有「按成员」，说明写「你自己」，进度条标明是工作空间的积分池", () => {
  for (const role of ["member", "viewer"] as const) {
    const html = render(role, report({ scope: "self" }));
    assert.deepEqual(segments(html), ["按来源", "按助手", "按模型"], role);
    assert.doesNotMatch(html, /按成员/);
    assert.match(html, /你自己用了多少积分，按来源、助手或模型查看/);
    assert.match(html, /工作空间本周期的积分/);
    assert.match(html, /导出 CSV/);
  }
  assert.deepEqual(usageGroupings(true), ["source", "agent", "model"]);
  // 成员手里拿着 by=member（比如之前是编辑者）时退回「按来源」
  const html = render("member", report({ scope: "self" }), { by: "member" });
  assert.match(html, /role="radio" aria-checked="true"[^>]*>按来源</);
});

test("表：积分从高到低，自带 Key 的行积分写「不扣积分」、占比「—」，执行服务一行显示分钟，模型行写 tokens 与次数；合计；不出现实现词", () => {
  const html = render("owner");
  const rows = [...html.matchAll(/data-usage-row="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(rows, ["conversation", "sandbox", "title", "rule"]);
  assert.match(html, /data-usage-row="sandbox"[\s\S]*?5 分钟/);
  assert.match(html, /data-usage-row="rule"[\s\S]*?不扣积分[\s\S]*?5\.5k tokens<\/span>[\s\S]*?3 次[\s\S]*?—/);
  assert.match(html, /data-usage-row="conversation"[\s\S]*?2\.0k tokens<\/span>[\s\S]*?2 次/, "tokens 含缓存命中与写入（1400 + 300 + 50 + 280）");
  assert.equal(usageAmount({ key: "x", label: "x", credits: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, minutes: 0, calls: 0, byok: false }), "—");
  assert.equal(usageAmount(report().rows[3]), "5.5k tokens · 3 次", "宽屏一行用「·」隔开，窄屏上下两行");
  assert.match(html, /合计[\s\S]*?21\.4</, "合计按实际、不取整（B11 通读：各行取整后已用、还剩、合计三个数对不上）");
  assert.doesNotMatch(html, /毫积分|目录价|微美元|internal|渠道/);
  assert.equal(usageShare({ credits: 5000, byok: false }, 20_000), "25%");
  assert.equal(usageShare({ credits: 0, byok: true }, 20_000), "—");
  assert.equal(usageShare({ credits: 0, byok: false }, 0), "—");
});

test("进度条：已用 · 还剩；预计用完日期（够用时写周期结束日）；用完了写「本月积分已用完」；不限额没有进度条", () => {
  const html = render("owner");
  assert.match(html, /已用 21\.4 · 还剩 9,979/, "右边写还剩多少（B11 通读：「已用 / 总额」的总额是余额不是月额度，看不懂）");
  assert.match(html, /role="progressbar"[^>]*aria-valuenow="0"/);
  assert.match(usageForecast(report()), /^本周期到 .+ 结束$/);
  assert.match(usageForecast(report({ runOutAt: T0 + 17 * DAY })), /^按近 7 天的速度，约 .+ 用完$/);
  assert.equal(usageForecast(report({ balance: { used: 10_100_000, total: 10_000_000, unlimited: false, periodStart: T0, periodEnd: T0 + 31 * DAY } })), "本月积分已用完");
  const unlimited = render("owner", report({ balance: { used: 21_445, total: 21_445, unlimited: true, periodStart: T0, periodEnd: T0 + 31 * DAY } }));
  assert.match(unlimited, /本周期已用 21\.4 积分 · 不限额度/);
  assert.doesNotMatch(unlimited, /role="progressbar"/);
});

test("空状态：本周期还没有用量；上周期 / 近 30 天写「这段时间」", () => {
  assert.match(render("owner", report({ rows: [], total: 0 })), /本周期还没有用量/);
  assert.match(render("member", report({ rows: [], total: 0, scope: "self" }), { range: "30d" }), /这段时间还没有用量/);
  assert.doesNotMatch(render("owner", report({ rows: [], total: 0 })), /data-usage-table/);
});

test("运行详情：用 Kumi 模型（runs.credits > 0）时写「约 X 积分」，自带 Key 不写", () => {
  assert.equal(runCreditsText(1234), "约 1.2 积分", "与「用量」页同一种显示（B11 通读：会话里 3、用量页 2.4）");
  assert.equal(runCreditsText(0), null);
  assert.equal(runCreditsText(undefined), null);
  assert.equal(runCreditsText("5000" as unknown as number), "约 5 积分", "pg 的 BIGINT 可能是字符串");
});

// 走查 12 N2 / N3：三种工作空间——内部套餐（不限额度）、付费套餐、全部走自带 Key
test("内部套餐：进度条那一块写「本周期已用 X 积分 · 不限额度」，不出现「还剩」「用完」；预计只写周期结束", () => {
  // 走查里的样子：已用 54、余额行是 0（以前写成「已用 54 · 还剩 0 · 本月积分已用完」）
  const bal = { used: 54_000, total: 54_000, unlimited: true, periodStart: T0, periodEnd: T0 + 31 * DAY };
  const html = render("owner", report({ balance: bal, total: 54_000 }));
  assert.match(html, /data-usage-meter="unlimited"[\s\S]*本周期已用 54 积分 · 不限额度/);
  assert.doesNotMatch(html, /还剩|用完|role="progressbar"/);
  assert.doesNotMatch(usageForecast({ balance: bal, runOutAt: null }), /用完/);
  const self = render("member", report({ balance: bal, scope: "self" }));
  assert.match(self, /工作空间本周期的积分[\s\S]*不限额度/);
  assert.doesNotMatch(self, /还剩|用完/);
});

test("付费套餐：已用 · 还剩 + 进度条；用完时写「本月积分已用完」", () => {
  const html = render("owner");
  assert.match(html, /data-usage-meter="limited"[\s\S]*已用 21\.4 · 还剩/);
  assert.match(html, /role="progressbar"/);
  assert.doesNotMatch(html, /不限额度/);
  const out = render("owner", report({ balance: { used: 10_000_000, total: 10_000_000, unlimited: false, periodStart: T0, periodEnd: T0 + 31 * DAY } }));
  assert.match(out, /本月积分已用完/);
});

test("全部走自带 Key：按 Agent 每个 Agent 一行，积分写「不扣积分」，写 tokens 与次数；合计只有执行服务", () => {
  const byAgent = report({
    by: "agent",
    total: 54_000,
    rows: [
      { key: "sandbox", label: "执行服务（分钟）", credits: 54_000, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, minutes: 54, calls: 0, byok: false },
      { key: "ag_x", label: "会员分析", credits: 0, inputTokens: 34, outputTokens: 200, cacheReadTokens: 37_000, cacheWriteTokens: 600, minutes: 0, calls: 2, byok: true },
      { key: "ag_y", label: "活动复盘", credits: 0, inputTokens: 300, outputTokens: 40, cacheReadTokens: 0, cacheWriteTokens: 0, minutes: 0, calls: 1, byok: true },
    ],
  });
  const html = render("owner", byAgent, { by: "agent" });
  assert.deepEqual([...html.matchAll(/data-usage-row="([^"]+)"/g)].map((m) => m[1]), ["sandbox", "ag_x", "ag_y"]);
  assert.match(html, /data-usage-row="ag_x"[\s\S]*?会员分析[\s\S]*?不扣积分[\s\S]*?37\.8k tokens<\/span>[\s\S]*?2 次/);
  assert.match(html, /data-usage-row="ag_y"[\s\S]*?不扣积分[\s\S]*?340 tokens<\/span>[\s\S]*?1 次/);
  assert.match(html, /合计[\s\S]*?>54</);
  assert.doesNotMatch(html, /自带 API Key（不扣积分）/, "不再合成一行");
  assert.match(html, /积分写「不扣积分」的是用你们公司自己的模型账号/);
  // 计费审查 M-6：表头与「按助手」同一叫法（三语）
  assert.match(html, /<th[^>]*>助手名称<\/th>/);
  assert.doesNotMatch(html, /<th[^>]*>Agent<\/th>/);
});

test("计费审查 M-6：按助手的表头英日文有译文", async () => {
  const en = (await import("../shared/i18n/locales/en/billing.ts")).default as Record<string, string>;
  const ja = (await import("../shared/i18n/locales/ja/billing.ts")).default as Record<string, string>;
  assert.equal(en["usage::助手名称"], "Assistant name");
  assert.equal(ja["usage::助手名称"], "アシスタント名");
});
