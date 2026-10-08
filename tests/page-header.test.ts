/**
 * 页头吸顶（docs/ui-patterns.md「页头与表头吸顶」）：长列表滚下去后，标题、搜索、主操作、筛选 / 排序、面包屑仍在；
 * 滚动后页头收紧（说明收起、标题变小、下方出现分隔线），表头贴在页头下面（top = --page-header-h）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };
const { FilterRow, PageHeader, PageHeaderView, StickyBar, compactAllowed } = await import("../src/components/PageHeader.tsx");
const { SettingsHeader } = await import("../src/features/settings/SettingsHeader.tsx");
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("PageHeader：吸顶（sticky top-0、z-20、页面底色），前面有一个探测是否滚动的哨兵；默认是完整形态", () => {
  const html = renderToStaticMarkup(h(PageHeader, { title: "资产库", description: "团队的资产都在这里", actions: h("button", null, "新建目录") }, h("div", null, "筛选行")));
  assert.match(html, /^<div aria-hidden="true" data-slot="page-header-sentinel"[^>]*><\/div><header data-slot="page-header" data-compact="false" class="([^"]*)"/);
  const cls = html.match(/<header[^>]*class="([^"]*)"/)![1].split(" ");
  for (const c of ["sticky", "top-0", "z-20", "bg-canvas"]) assert.ok(cls.includes(c), c);
  assert.match(html, /团队的资产都在这里/);
  assert.match(html, /text-title"/);
  assert.match(html, /筛选行/);
});

test("收紧形态：说明收起、标题变小、下方出现分隔线；标题、操作、筛选行都还在", () => {
  const html = renderToStaticMarkup(h(PageHeaderView, { compact: true, title: "资产库", description: "团队的资产都在这里", actions: h("button", null, "新建目录") }, h("div", null, "筛选行")));
  assert.match(html, /data-compact="true"/);
  assert.match(html, /border-divider/);
  assert.match(html, /text-title-sm/);
  assert.doesNotMatch(html, /团队的资产都在这里/);
  assert.match(html, /新建目录/);
  assert.match(html, /筛选行/);
});

test("SettingsHeader 同样吸顶，可以带筛选行（children）", () => {
  const html = renderToStaticMarkup(h(SettingsHeader, { title: "成员", description: "用邀请链接添加成员" }, h("div", null, "搜索与角色筛选")));
  const cls = html.match(/data-slot="page-header"[^>]*class="([^"]*)"/)![1].split(" ");
  assert.ok(cls.includes("sticky") && cls.includes("top-0"));
  assert.match(html, /搜索与角色筛选/);
});

test("StickyBar：页签下面的工具条贴在页头下面", () => {
  const html = renderToStaticMarkup(h(StickyBar, null, h("input", null)));
  assert.match(html, /class="[^"]*sticky top-\(--page-header-h\)/);
});

test("内容不够长时不收紧（收紧会让内容变短、又滚回顶部，来回跳）", () => {
  assert.equal(compactAllowed({ scrollHeight: 900, clientHeight: 800 }), false);
  assert.equal(compactAllowed({ scrollHeight: 2000, clientHeight: 800 }), true);
});

test("表头贴在页头下面：资产库的表头、审计日志的表头用 top-(--page-header-h)，并把自己的高度算进 scroll-padding（useStickyBelow）", () => {
  for (const p of ["src/features/assets/AssetsPage.tsx", "src/features/settings/audit/AuditPage.tsx"]) assert.match(read(p), /ref=\{stickyHead\}/, p);
  assert.match(read("src/features/assets/AssetsPage.tsx"), /sticky top-\(--page-header-h\)[^"]*"[^>]*>\s*<span className="w-4 shrink-0" \/>/);
  assert.match(read("src/features/settings/audit/AuditPage.tsx"), /<TableHeader ref=\{stickyHead\} className="z-10 bg-surface md:sticky md:top-\(--page-header-h\)/);
});

test("列表页与长页面都用吸顶页头；搜索、筛选、页签在页头里（或页头下的 StickyBar），不会滚出视野", () => {
  const pages: [string, RegExp][] = [
    ["src/features/agents/list/AgentListPage.tsx", /<PageHeader/],
    ["src/features/connections/ConnectionsPage.tsx", /<PageHeader[\s\S]*<TabsList[\s\S]*<\/PageHeader>/],
    ["src/features/connections/ConnectionsTab.tsx", /<StickyBar/],
    ["src/features/connections/skills/SkillsTab.tsx", /<StickyBar/],
    ["src/features/connections/memory/MemoryTab.tsx", /<StickyBar/],
    ["src/features/connections/integrations/IntegrationsTab.tsx", /<StickyBar/],
    ["src/features/assets/AssetsPage.tsx", /<PageHeader/],
    ["src/features/evals/EvalsPage.tsx", /<PageHeader/],
    ["src/features/evals/EvalSetPage.tsx", /<StickyPageBar/],
    ["src/features/evals/EvalRunPage.tsx", /<StickyPageBar/],
    ["src/features/apps/ExplorePage.tsx", /<PageHeader/],
    ["src/features/sessions/SessionsPage.tsx", /<PageHeader[\s\S]*<SearchInput[\s\S]*<\/PageHeader>/],
    ["src/features/settings/members/MembersPage.tsx", /<SettingsHeader[\s\S]*<SearchInput[\s\S]*<\/SettingsHeader>/],
    ["src/features/settings/audit/AuditPage.tsx", /<SettingsHeader[\s\S]*aria-label=\{t\("筛选"\)\}[\s\S]*<\/SettingsHeader>/],
  ];
  const bad = pages.filter(([p, re]) => !re.test(read(p))).map(([p]) => p);
  assert.deepEqual(bad, []);
});

test("FilterRow：窄屏排成一行横向滑动（吸顶区不被几行筛选撑高），宽屏换行", () => {
  const cls = renderToStaticMarkup(h(FilterRow, null, h("span", null, "全部"))).match(/class="([^"]*)"/)![1].split(" ");
  for (const c of ["md:flex-wrap", "max-md:overflow-x-auto", "max-md:*:shrink-0"]) assert.ok(cls.includes(c), c);
});

test("吸顶区太高时退回普通页头（sticky=false 时不吸顶）", () => {
  const html = renderToStaticMarkup(h(PageHeaderView, { compact: false, sticky: false, title: "审计" }));
  const cls = html.match(/<header[^>]*class="([^"]*)"/)![1].split(" ");
  assert.ok(!cls.includes("sticky") && cls.includes("relative"));
});
