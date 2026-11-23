// 平台管理 · 域名健康（第 1 期整改 A15）：最近一次客户域名对账的报告——分发服务绑定、孤儿主机名、修过的路径表；没配 / 没跑过 / 在跑 / 出问题各有状态；不露供应商名。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };
const { HealthBody, BINDING_TEXT } = await import("../src/features/settings/domain-health/DomainHealthPage.tsx");
const { PLATFORM_LABEL, settingsSections } = await import("../src/features/settings/nav.ts");
const { parseHash, toHash } = await import("../src/app/routes.ts");
const { routeTitleName } = await import("../src/app/pageTitle.ts");

const NOW = Date.UTC(2026, 10, 22, 6, 0, 0);
const report = { startedAt: NOW - 60_000, finishedAt: NOW - 50_000, checked: 12, repaired: ["lp.a.com"], orphans: ["old.b.com", "old.c.com"], missing: [], counts: { repaired: 1, orphans: 5, missing: 0 }, binding: "ok" as const, errors: 0 };
const render = (data: Parameters<typeof HealthBody>[0]["data"]) => renderToStaticMarkup(h(HealthBody, { data, now: NOW }));
const vendor = /cloudflare|workers|\bkv\b/i;

test("入口：平台管理里多「域名健康」，#/domain-health 往返，页标题", () => {
  assert.equal(PLATFORM_LABEL["domain-health"], "域名健康");
  assert.ok(settingsSections("owner", true)[1]!.items.includes("domain-health"));
  assert.ok(!settingsSections("owner", false).some((s) => s.items.includes("domain-health" as never)));
  assert.deepEqual(parseHash("#/domain-health"), { name: "domainHealth" });
  assert.equal(toHash({ name: "domainHealth" }), "#/domain-health");
  assert.equal(routeTitleName({ name: "domainHealth" }, { recentSessions: [], activeSessions: [], resources: [] } as never), "域名健康");
});

test("报告：绑定正常、孤儿主机名列出并写还有几个没列、修过的路径表；没有供应商名", () => {
  const html = render({ configured: true, report, running: false, nextRunAt: NOW + 86_400_000, lastError: null });
  assert.match(html, /查了 12 个域名/);
  assert.match(html, /分发服务配置/);
  assert.match(html, /正常/);
  assert.match(html, /old\.b\.com/);
  assert.match(html, /还有 3 个没有列出/);
  assert.match(html, /这次修好的路径表/);
  assert.match(html, /lp\.a\.com/);
  assert.doesNotMatch(html, /域名服务里不见了的主机名/, "没有缺失的不显示这一节");
  assert.doesNotMatch(html, /role="alert"/);
  assert.doesNotMatch(html, vendor);
});

test("绑定出问题：红色提示写后果与怎么办；读不到绑定写这次没能检查；有错误与上次没跑完的提示", () => {
  for (const b of ["missing", "wrong_namespace", "worker_missing"] as const) {
    const html = render({ configured: true, report: { ...report, binding: b }, running: false, nextRunAt: null, lastError: null });
    assert.match(html, /role="alert"/, b);
    assert.ok(html.includes(BINDING_TEXT[b].label), b);
    assert.match(html, /立即对账/);
    assert.doesNotMatch(html, vendor, b);
  }
  const unknown = render({ configured: true, report: { ...report, binding: "unknown", errors: 2 }, running: false, nextRunAt: null, lastError: "timeout" });
  assert.match(unknown, /这次没能检查/);
  assert.doesNotMatch(unknown, /role="alert"/);
  assert.match(unknown, /有 2 项这次没能检查/);
  assert.match(unknown, /上一次对账没有跑完：timeout/);
});

test("空状态：平台没开、还没对账过、第一次对账在跑", () => {
  assert.match(render({ configured: false, report: null, running: false, nextRunAt: null, lastError: null }), /平台没有开启客户自定义域名/);
  assert.match(render({ configured: true, report: null, running: false, nextRunAt: NOW + 600_000, lastError: null }), /还没有对账过/);
  assert.match(render({ configured: true, report: null, running: true, nextRunAt: NOW, lastError: null }), /正在进行第一次对账/);
});

test("主机名显示：国际化域名显示 Unicode、悬停给 punycode；同形字只显示 punycode", () => {
  const html = render({ configured: true, report: { ...report, orphans: ["xn--fiq228c.example.com", "xn--pple-43d.com"], counts: { ...report.counts, orphans: 2 } }, running: false, nextRunAt: null, lastError: null });
  assert.match(html, /title="xn--fiq228c\.example\.com"[^>]*>中文\.example\.com</);
  assert.match(html, />xn--pple-43d\.com</, "同形字（西里尔 а + 拉丁）不显示 Unicode");
});
