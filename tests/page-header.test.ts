/**
 * 页头吸顶（docs/ui-patterns.md「页头与表头吸顶」）：长列表滚下去后，搜索、主操作、筛选 / 排序、面包屑仍在（吸顶工具条）；
 * 大标题随内容滚走、不缩放，滚走后工具条里的小标题淡入（只改透明度，布局不变，不会闪）；表头贴在工具条下面（top = --page-header-h）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };
const { FilterRow, PageHeader, PageHeaderView, StickyBar, collapseRoom } = await import("../src/components/PageHeader.tsx");
const { SettingsHeader } = await import("../src/features/settings/SettingsHeader.tsx");
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("PageHeader：大标题区是普通内容（不吸顶），吸顶的是后面的工具条；小标题一直占位、默认透明且 aria-hidden", () => {
  const html = renderToStaticMarkup(h(PageHeader, { title: "资产库", description: "团队的资产都在这里", actions: h("button", null, "新建目录") }, h("div", null, "筛选行")));
  assert.match(html, /^<div data-slot="page-title" class="([^"]*)"><div[^>]*><h1[^>]*>资产库<\/h1><p[^>]*>团队的资产都在这里<\/p>/);
  assert.doesNotMatch(html.match(/data-slot="page-title" class="([^"]*)"/)![1], /sticky/);
  const bar = html.match(/<header data-slot="page-toolbar" data-stuck="false" class="([^"]*)"/)![1].split(" ");
  for (const c of ["sticky", "top-0", "z-20", "bg-canvas"]) assert.ok(bar.includes(c), c);
  assert.match(html, /<span data-slot="page-mini-title" aria-hidden="true" class="[^"]*opacity-0[^"]*">资产库<\/span>/);
  assert.match(html, /新建目录[\s\S]*筛选行/);
});

test("大标题滚走后：只改小标题与分隔线的透明度，工具条的布局类不变（高度从头到尾一样）；小标题不再 aria-hidden", () => {
  const props = { title: "资产库", description: "说明", actions: h("button", null, "新建目录") };
  const off = renderToStaticMarkup(h(PageHeaderView, { ...props, stuck: false }, h("div", null, "筛选行")));
  const on = renderToStaticMarkup(h(PageHeaderView, { ...props, stuck: true }, h("div", null, "筛选行")));
  const strip = (x: string) => x.replace(/opacity-(0|100)/g, "").replace(/ aria-hidden="true"/g, "").replace(/data-stuck="(true|false)"/, "");
  assert.equal(strip(off), strip(on), "除了透明度与 aria-hidden，两种状态的结构和类完全一样");
  assert.match(on, /data-slot="page-mini-title" class="[^"]*opacity-100/);
  assert.match(on, /data-slot="page-toolbar-divider" class="[^"]*opacity-100/);
  assert.match(on, /说明/, "大标题区的说明不收起");
  assert.match(on, /motion-reduce:transition-none/);
});

test("SettingsHeader 同一个组件：大标题小一号，主操作与筛选行在吸顶工具条里", () => {
  const html = renderToStaticMarkup(h(SettingsHeader, { title: "成员", description: "用邀请链接添加成员", action: h("button", null, "邀请成员") }, h("div", null, "搜索与角色筛选")));
  assert.match(html, /<h1 class="[^"]*text-title-sm[^"]*">成员<\/h1>/);
  assert.match(html, /data-slot="page-toolbar"[\s\S]*邀请成员[\s\S]*搜索与角色筛选/);
});

test("StickyBar：页签下面的工具条贴在页头下面", () => {
  const html = renderToStaticMarkup(h(StickyBar, null, h("input", null)));
  assert.match(html, /class="[^"]*sticky top-\(--page-header-h\)/);
});

test("表头贴在页头下面：资产库的表头、审计日志的表头用 top-(--page-header-h)，并把自己的高度算进 scroll-padding（useStickyBelow）", () => {
  for (const p of ["src/features/assets/AssetsPage.tsx", "src/features/settings/audit/AuditPage.tsx"]) assert.match(read(p), /ref=\{stickyHead\}/, p);
  assert.match(read("src/features/assets/AssetsPage.tsx"), /sticky top-\(--page-header-h\)[^"]*"[^>]*>\s*<span className="w-4 shrink-0" \/>/);
  assert.match(read("src/features/settings/audit/AuditPage.tsx"), /<TableHeader ref=\{stickyHead\} className="z-10 bg-surface md:sticky md:top-\(--page-header-h\)/);
});

test("列表页与长页面都用吸顶页头；搜索、筛选、页签在页头里（或页头下的 StickyBar），不会滚出视野", () => {
  const pages: [string, RegExp][] = [
    ["src/features/connections/ConnectionsPage.tsx", /<PageHeader[\s\S]*<TabsList[\s\S]*<\/PageHeader>/],
    ["src/features/connections/ConnectionsTab.tsx", /<StickyBar/],
    ["src/features/connections/skills/SkillsTab.tsx", /<StickyBar/],
    ["src/features/connections/memory/MemoryTab.tsx", /<StickyBar/],
    ["src/features/connections/integrations/IntegrationsTab.tsx", /<StickyBar/],
    ["src/features/connections/agents/AgentsTab.tsx", /<StickyBar/],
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

test("吸顶条太高时退回普通布局（sticky=false 时不吸顶）", () => {
  const html = renderToStaticMarkup(h(PageHeaderView, { stuck: false, sticky: false, title: "审计" }));
  const cls = html.match(/<header[^>]*class="([^"]*)"/)![1].split(" ");
  assert.ok(!cls.includes("sticky") && cls.includes("relative"));
});

test("collapseRoom：页面能滚、但滚不到大标题完全滚走（Agent 列表 8 个 Agent、1280×800 只能滚 7px）时，底部补足到正好能滚走大标题", () => {
  // 不能滚：不补（不为了吸顶让本来放得下的页面出现滚动条）
  assert.equal(collapseRoom({ overflow: 0, need: 85 }), 0);
  // 能滚 7px、大标题要滚 85px 才完全滚走：补 78px，滚到底时工具条吸顶、小标题淡入
  assert.equal(collapseRoom({ overflow: 7, need: 85 }), 78);
  assert.equal(collapseRoom({ overflow: 84.5, need: 85 }), 1);
  // 本来就够长：不补
  assert.equal(collapseRoom({ overflow: 85, need: 85 }), 0);
  assert.equal(collapseRoom({ overflow: 2283, need: 85 }), 0);
  // 亚像素误差（缩放后 scrollHeight 比 clientHeight 多 1px 以内）不算能滚
  assert.equal(collapseRoom({ overflow: 0.5, need: 85 }), 0);
});

test("详情页（titleActions）：发布、⋯ 和大标题在同一行右侧，随内容滚走；工具条里只有页签，不再空出一行小标题", () => {
  const html = renderToStaticMarkup(h(PageHeaderView, { title: "公共本体", description: "说明", titleActions: h("button", null, "⋯"), stuck: false }, h("div", null, "页签")));
  const titleArea = html.slice(0, html.indexOf("<header"));
  assert.match(titleArea, /<h1[^>]*>公共本体<\/h1>[\s\S]*<button>⋯<\/button>/);
  const bar = html.slice(html.indexOf("<header"));
  assert.doesNotMatch(bar, /page-mini-title/);
  assert.match(bar, /页签/);
});
