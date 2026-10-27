// 孵化你的 Kumi 在真实界面里（docs/superpowers/specs/2026-10-25-hatch-your-kumi-design.md）：侧栏顶部名字与进度、首页空白画布 / 格子、
// 「刚长出来」、产品保证的部件在任何状态下都在。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };
const { hatchCells } = await import("../shared/hatch.ts");
const { formatHatchTime, offsetText, progressText, sectionLine, rememberCells, cellsAria } = await import("../src/features/hatch/model.ts");
const { HatchProgress } = await import("../src/features/hatch/HatchProgress.tsx");
const { HatchBoard } = await import("../src/features/hatch/HatchBoard.tsx");
const { Sidebar } = await import("../src/app/Sidebar.tsx");
const { TooltipProvider } = await import("../src/components/ui/tooltip.tsx");

const cells = (o: Partial<Record<"ui" | "connected" | "ontology" | "rule" | "sample", boolean>> = {}) => hatchCells({ ui: false, connected: false, ontology: false, rule: false, sample: false, ...o });
const view = (o: any = {}) => ({ phase: "hatching", name: "增长小队", role: "ads", platform: "meta", cells: cells({ ui: true }), lit: 1, skipped: [], startedAt: 0, detail: {}, platforms: [], hatchedAt: null, sessionId: "s1", current: "connect", ...o });

test("用时与进度：「2 分 5 秒」「42 秒」；孵化中 n / 4；全亮写「已孵化」与日期", () => {
  assert.equal(formatHatchTime(125_000), "2 分 5 秒");
  assert.equal(formatHatchTime(42_000), "42 秒");
  assert.equal(formatHatchTime(3 * 3_600_000 + 12 * 60_000), "3 小时 12 分", "跨了几个小时");
  assert.equal(formatHatchTime(26 * 3_600_000), "1 天 2 小时", "第二天才接好");
  assert.equal(offsetText(65_000), "+1:05");
  assert.equal(offsetText(3_600_000 + 65_000), "+1:01:05");
  assert.equal(progressText(view({ lit: 2 }) as any), "孵化中 · 2 / 4");
  assert.match(progressText(view({ phase: "hatched", lit: 4, hatchedAt: Date.UTC(2026, 9, 25, 4) }) as any), /^已孵化 · /);
  assert.match(cellsAria(cells({ ui: true })), /界面：已长出、连接：还没长出来/);
});

test("每个格子的一句话与去处：等接通写「接上 Meta 后亮起」并能回到对话里接；示例标明；亮了能点开；等你处理当场就是真的", () => {
  const v = view() as any;
  const a = sectionLine("anomaly", v)!;
  assert.equal(a.state, "waiting");
  assert.match(a.text, /接上 Meta 后亮起/);
  assert.deepEqual(a.action?.route, { name: "chat", sessionId: "s1" });
  assert.match(sectionLine("connection", { ...v, cells: cells({ ui: true, sample: true }) })!.text, /示例数据/);
  const rule = sectionLine("rule", { ...v, cells: cells({ ui: true, rule: true }) })!;
  assert.equal(rule.state, "lit");
  assert.deepEqual(rule.action?.route, { name: "automations" });
  assert.deepEqual(sectionLine("pending", v), { state: "lit", text: "现在没有要你拍板的事" });
  assert.match(sectionLine("pending", v, 2)!.text, /2 项等你拍板/);
  assert.equal(sectionLine("stock", v), null, "上手里点不亮的板块不画");
});

test("刚长出来：第一次看到不算；从等待变亮记进本次会话，一直标着；又灭了就不标", () => {
  const mem = new Map<string, string>();
  const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
  assert.deepEqual(rememberCells(store, "w", cells({ ui: true })), { fresh: [], changed: [] });
  assert.deepEqual(rememberCells(store, "w", cells({ ui: true, connected: true, ontology: true })), { fresh: ["connection", "ontology"], changed: ["connection", "ontology"] });
  assert.deepEqual(rememberCells(store, "w", cells({ ui: true, connected: true, ontology: true })), { fresh: ["connection", "ontology"], changed: [] });
  assert.deepEqual(rememberCells(null, "w", cells()), { fresh: [], changed: [] }, "没有存储也不出错");
});

test("侧栏顶部：环（四段，按状态画线型）+ 环心的字 + 名字 + 文字；读屏写清每格并提示方向键；有礼貌播报区", () => {
  const html = renderToStaticMarkup(h(HatchProgress, { view: view({ lit: 1 }) as any, fresh: [], ws: "w" }));
  assert.match(html, /data-hatch-progress/);
  assert.match(html, /增长小队/);
  assert.match(html, /孵化中 · 1 \/ 4/);
  assert.equal((html.match(/data-ring-cell=/g) ?? []).length, 4);
  assert.match(html, /data-ring-cell="ui" data-state="lit"/);
  assert.match(html, /data-ring-cell="rule" data-state="waiting"/);
  assert.doesNotMatch(html, /data-ring-closed/);
  assert.match(html, /data-ring-glyph[^>]*>增</);
  assert.match(html, /aria-label="[^"]*界面：已长出[^"]*按下方向键看每一格/);
  assert.match(html, /aria-live="polite"/);
  assert.doesNotMatch(html, /看看它是怎么长出来的/);
});

test("侧栏环：示例画点线、跳过画虚线；emoji 名字放 Kumi 标志；已孵化画合上的整圆并出「看看它是怎么长出来的」", () => {
  const sample = renderToStaticMarkup(h(HatchProgress, { view: view({ cells: cells({ ui: true, sample: true }), lit: 1 }) as any, fresh: [], ws: "w" }));
  assert.match(sample, /data-ring-cell="connection" data-state="sample"/);
  assert.match(sample, /还差真实数据 · 1 \/ 4/);
  const skipped = renderToStaticMarkup(h(HatchProgress, { view: view({ cells: cells({ ui: true, connected: true, ontology: true }), lit: 3, skipped: ["rule"] }) as any, fresh: [], ws: "w" }));
  assert.match(skipped, /data-ring-cell="rule" data-state="skipped"/);
  assert.match(skipped, /还差自动规则 · 3 \/ 4/);
  const emoji = renderToStaticMarkup(h(HatchProgress, { view: view({ name: "🚀🔥" }) as any, fresh: [], ws: "w" }));
  assert.match(emoji, /data-ring-logo/);
  assert.doesNotMatch(emoji, /data-ring-glyph/);
  const done = renderToStaticMarkup(h(HatchProgress, { view: view({ phase: "hatched", cells: cells({ ui: true, connected: true, ontology: true, rule: true }), lit: 4, hatchedAt: Date.UTC(2026, 9, 26, 4) }) as any, fresh: [], ws: "w" }));
  assert.match(done, /data-ring-closed/);
  assert.match(done, /已孵化 · /);
  assert.match(done, /看看它是怎么长出来的/);
  assert.match(done, /aria-label="[^"]*打开诞生记录/);
});

test("首页：空白的 0 是一块空白画布（一句话 + 回到对话）；孵化中按「今天」的板块顺序画格子，刚长出来的有角标", () => {
  const empty = renderToStaticMarkup(h(HatchBoard, { view: view({ phase: "empty", lit: 0, cells: cells(), current: "role" }) as any, sections: ["pending", "connection"], pending: 0, fresh: [], promoted: [] }));
  assert.match(empty, /data-hatch-canvas/);
  assert.match(empty, /你的 Kumi 还是空的。在「开始使用 Kumi」里选一个你负责的事，或用一句话说你做什么，我们一起把它做出来。/);
  assert.match(empty, /回到对话/);
  const board = renderToStaticMarkup(
    h(HatchBoard, { view: view({ cells: cells({ ui: true, connected: true, ontology: true }), lit: 3, platforms: ["Meta"] }) as any, sections: ["pending", "anomaly", "rule", "connection"], pending: 0, fresh: ["connection"], promoted: ["nav:automations", "nav:connections"] }),
  );
  const order = [...board.matchAll(/data-hatch-section="(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(order, ["pending", "anomaly", "rule", "connection"]);
  assert.match(board, /data-hatch-section="connection"[^>]*data-fresh/);
  assert.match(board, /刚长出来/);
  assert.match(board, /孵化中 · 3 \/ 4/);
  assert.match(board, /自动化、连接与能力|自动化 · 连接与能力/);
  assert.match(board, /建好第一条自动规则后亮起/);
  assert.match(board, /data-hatch-section="rule"[\s\S]*?还没亮/, "规则格不是在等连接：写「还没亮」");
  assert.doesNotMatch(board, /等接通/);
  assert.match(board, /data-hatch-section="connection"[^>]*>[\s\S]*?>连接</, "亮了的连接格标题写「连接」，不写「连接需要重新授权」（和「授权正常」打架）");
});

test("侧栏：孵化中也有产品保证的部件（新会话、搜索、工作空间、账号行），名字与进度在顶部；不在孵化里时没有进度", () => {
  const data = (hatch: any) =>
    ({ user: { id: "u", name: "小王", email: "w@example.com" }, workspaces: [], workspace: { id: "w", name: "增长小队", role: "owner" }, resources: [], recentSessions: [], activeSessions: [], agentRuns7d: {}, settings: {}, hatch }) as any;
  const render = (hatch: any) => renderToStaticMarkup(h(TooltipProvider, null, h(Sidebar, { data: data(hatch), route: { name: "home" }, refresh: async () => {}, onCollapse: () => {}, onSignedOut: () => {}, onSearch: () => {} })));
  const on = render(view({ phase: "empty", lit: 0, cells: cells(), current: "role" }));
  assert.match(on, /data-hatch-progress/);
  for (const x of [/>新会话</, /aria-label="搜索"/, /工作空间/, /小王/]) assert.match(on, x);
  assert.doesNotMatch(render(null), /data-hatch-progress/);
});

test("诞生记录：标题前是同一个环（四格都是真的 = 合上的）；四格对应的项前有各自那一段的小图标，「第一个答案」缩进挂在本体下面", async () => {
  const { BirthCard } = await import("../src/features/onboarding/BirthCard.tsx");
  const items = [
    { kind: "ui", at: 1, label: "团队默认 v1", route: { name: "asset", assetId: "a" } },
    { kind: "connection", at: 2, label: "Meta 广告", route: { name: "connection", id: "i" } },
    { kind: "ontology", at: 3, label: "公共本体", route: { name: "ontologyCore" } },
    { kind: "answer", at: 4, label: "上周花费和 ROAS", route: { name: "answer" } },
    { kind: "rule", at: 5, label: "ROAS 跌破 1.5", route: { name: "rule", ontologyId: "o", ruleId: "r" } },
  ];
  const closed = renderToStaticMarkup(h(BirthCard, { birth: { name: "增长小队", start: 0, ms: 372_000, items, next: [], cells: cells({ ui: true, connected: true, ontology: true, rule: true }), skipped: [] } as any, text: "", ob: null }));
  assert.match(closed, /<h3[^>]*>[\s\S]*data-hatch-ring[^>]*data-closed[\s\S]*增长小队 从 0\s到 1\s用了 6\s分 12\s秒/);
  for (const k of ["ui", "connection", "ontology", "rule"]) assert.match(closed, new RegExp(`data-birth-item="${k}"[\\s\\S]*?data-segment-icon="${k}"`));
  assert.match(closed, /data-birth-item="answer" data-indent/);
  const open = renderToStaticMarkup(h(BirthCard, { birth: { name: "增长小队", start: 0, ms: 1000, items: items.slice(0, 1), next: [], cells: cells({ ui: true }), skipped: [] } as any, text: "", ob: null }));
  assert.doesNotMatch(open, /data-closed/, "没合上的记录画没合上的环");
  assert.doesNotMatch(open, /data-indent/);
});

test("会话标签：「开始使用 Kumi」跟着孵化写「孵化中 / 已孵化」，不再显示「搭建」；别的搭建会话不受影响；7 天后（没有 hatch）回到原样", async () => {
  const { hatchListTag } = await import("../src/features/hatch/model.ts");
  assert.deepEqual(hatchListTag(view() as any, "s1"), { text: "孵化中", closed: false });
  assert.deepEqual(hatchListTag(view({ phase: "hatched" }) as any, "s1"), { text: "已孵化", closed: true });
  assert.equal(hatchListTag(view() as any, "other"), null);
  assert.equal(hatchListTag(null, "s1"), null);
  const session = (id: string, name: string) => ({ id, name, agentId: "k", kind: "conversation", status: "idle", createdAt: 1, updatedAt: 1, build: { kind: "integration", active: false } });
  const data = { user: { id: "u", name: "小王", email: "w@example.com" }, workspaces: [], workspace: { id: "w", name: "增长小队", role: "owner" }, resources: [], recentSessions: [session("s1", "开始使用 Kumi"), session("s2", "接 Shopify")], activeSessions: [], agentRuns7d: {}, settings: {}, assistant: { agentId: "k" }, hatch: view({ phase: "hatched", cells: cells({ ui: true, connected: true, ontology: true, rule: true }), lit: 4, hatchedAt: 1 }) } as any;
  const html = renderToStaticMarkup(h(TooltipProvider, null, h(Sidebar, { data, route: { name: "home" }, refresh: async () => {}, onCollapse: () => {}, onSignedOut: () => {}, onSearch: () => {} })));
  assert.match(html, /开始使用 Kumi[\s\S]*?data-session-hatch[^>]*>[\s\S]*?已孵化/);
  assert.match(html, /接 Shopify[\s\S]*?data-session-build[^>]*>搭建</);
  assert.equal((html.match(/data-session-build/g) ?? []).length, 1, "上手会话不挂「搭建」");
});

test("复核 I7–I9：没合上的诞生记录标题写已经长出几格；对话以外合上重写的那份顶上说明为什么；已经合上后旧记录的「还能长出来的」收起并指向下面最新那份", async () => {
  const { BirthCard } = await import("../src/features/onboarding/BirthCard.tsx");
  const items = [{ kind: "ui", at: 1, label: "团队默认 v1", route: { name: "asset", assetId: "a" } }];
  const open = renderToStaticMarkup(h(BirthCard, { birth: { name: "示例的空间", start: 0, ms: 1000, items, next: [{ label: "接上真实数据", resume: true }], cells: cells({ ui: true, sample: true }), skipped: [] } as any, text: "", ob: null }));
  assert.match(open, /示例的空间 已经长出 1\s\/ 4\s· 用了 1\s秒/);
  assert.doesNotMatch(open, /从 0 到 1/);
  const later = renderToStaticMarkup(h(BirthCard, { birth: { name: "增长小队", start: 0, ms: 1000, items, next: [], cells: cells({ ui: true, connected: true, ontology: true, rule: true }), skipped: [], later: true } as any, text: "", ob: null }));
  assert.match(later, /四样都长齐了，这是按现在的资产重写的诞生记录/);
  const ob = { state: { hatch: { birthClosed: true } }, busy: null, canSend: true, act: async () => {} } as any;
  const stale = renderToStaticMarkup(h(BirthCard, { birth: { name: "增长小队", start: 0, ms: 1000, items, next: [{ label: "建第一条自动规则", send: "x" }], cells: cells({ ui: true, connected: true, ontology: true }), skipped: ["rule"] } as any, text: "", ob }));
  assert.doesNotMatch(stale, /建第一条自动规则/, "已经合上：旧记录里过期的去做收起");
  assert.match(stale, /已经更新，见下面最新的诞生记录/);
});

test("复核 I11 与卡片标题：卡底写「四样都长出来，环就合上」，有示例时写「接上真实数据，点线就变实线」；标题「你的 Kumi · 四个部分」", async () => {
  const { cardFooter } = await import("../src/features/hatch/model.ts");
  assert.equal(cardFooter(view() as any), "四样都长出来，环就合上");
  assert.equal(cardFooter(view({ cells: cells({ ui: true, sample: true }) }) as any), "接上真实数据，点线就变实线");
  const html = renderToStaticMarkup(h(HatchProgress, { view: view() as any, fresh: [], ws: "w" }));
  assert.doesNotMatch(html, /aria-expanded/, "整行是跳转按钮，不标展开");
  assert.match(html, /aria-keyshortcuts="ArrowDown"/);
});

test("复核 M4：上线前写下的诞生记录没有 cells（3008 的演示数据）：按列出的项推出四格，不报错", async () => {
  const { BirthCard } = await import("../src/features/onboarding/BirthCard.tsx");
  const items = [
    { kind: "ui", at: 1, label: "团队默认 v1", route: { name: "asset", assetId: "a" } },
    { kind: "connection", at: 2, label: "Meta 广告", route: { name: "connection", id: "i" } },
  ];
  const html = renderToStaticMarkup(h(BirthCard, { birth: { name: "旧空间", start: 0, ms: 1000, items, next: [] } as any, text: "", ob: null }));
  assert.match(html, /旧空间 已经长出 2\s\/ 4/);
});
