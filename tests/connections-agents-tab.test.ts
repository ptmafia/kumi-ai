// 「连接与能力 → Agent」页签（单一主助手设计 §4.5、§6.1，效果图 08a / 08b；计划 S1-6）：不列 Kumi 与构建助手，每行写来源与范围，
// 右上只有「让 Kumi 新建」（编辑者以上），没有表单式新建。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };
const { AgentsTab } = await import("../src/features/connections/agents/AgentsTab.tsx");
const { askKumiCreateLanding, hiddenAgentIds, listedAgents, originText, scopeText } = await import("../src/features/connections/agents/model.ts");
const { tabCounts, TAB_LABEL } = await import("../src/features/connections/model.ts");
const { CONNECTION_TABS } = await import("../src/app/routes.ts");
const { formatDay } = await import("../src/lib/format.ts");
const CREATED = new Date(2026, 9, 12, 12).getTime();
// 「10/12」（不是今年时带年份）
const DAY = formatDay(CREATED);

const agent = (id: string, name: string, data: any = {}, extra: any = {}) => ({ id, kind: "agent", name, data: { status: "ready", ...data }, createdAt: CREATED, updatedAt: 1, ...extra }) as any;
const kumi = agent("kumi", "Kumi", { system: "kumi" });
const builder = agent("builder_1", "本体构建助手");
const ontology = { id: "onto_1", kind: "ontology", name: "DTC 投放", data: { layer: "scenario", v: 3 } } as any;
const rule = agent("a_rule", "单客成本提醒", { description: "单客成本超过 50 时，汇总原因发到投放群。", origin: { kind: "rule", ref: "rule_1" }, ontology: { ids: ["onto_1"], actions: [] } });
const app = agent("a_app", "周报看板助手", { origin: { kind: "app", ref: "app_1" }, ontology: { ids: ["onto_1"], actions: [] } });
const conv = agent("a_conv", "双11复盘助手", { status: "draft", origin: { kind: "conversation", ref: "s1" }, scope: { assets: ["asset_1", "asset_gone"] } }, { ownerId: "u1" });
const boot = (role: string, resources: any[] = [kumi, builder, ontology, rule, app, conv], extra: any = {}) =>
  ({
    user: { id: "u1", name: "林夏" },
    workspace: { id: "w", name: "工作空间", role },
    resources,
    settings: { ontologyBuilder: { agentId: "builder_1" } },
    assistant: { agentId: "kumi", canEdit: role === "owner", version: 1 },
    apps: { pinned: [{ ref: "res:app_1", name: "周报看板", position: 0, available: true }] },
    activeSessions: [],
    agentRuns7d: { a_rule: 5, a_app: 12 },
    ...extra,
  }) as any;
const render = (role: string, resources?: any[]) => renderToStaticMarkup(h(AgentsTab, { data: boot(role, resources), refresh: async () => {} }));

test("页签是「连接与能力」的最后一个，名字「Agent」；计数不含 Kumi 与构建助手", () => {
  assert.equal(CONNECTION_TABS.at(-1), "agents");
  assert.equal(TAB_LABEL.agents, "Agent");
  const data = boot("owner");
  assert.equal(tabCounts(data.resources, hiddenAgentIds(data)).agents, 3);
  // bootstrap.assistant 缺时（Kumi 还没建好）也按配置上的 system 标记排除
  assert.equal(tabCounts(data.resources, hiddenAgentIds({ settings: data.settings })).agents, 3);
  assert.deepEqual(listedAgents(data).map((a) => a.id), ["a_rule", "a_app", "a_conv"]);
});

test("来源：来自自动规则 / 来自应用：X / 从对话存成 · 起草人 日期 / 从旧版迁移；没有来源不写", () => {
  const ctx = { pinnedApps: boot("owner").apps.pinned, me: { id: "u1", name: "林夏" } };
  assert.deepEqual(originText(rule, ctx), { kind: "rule", text: "来自自动规则" });
  assert.deepEqual(originText(app, ctx), { kind: "app", text: "来自应用：周报看板" });
  assert.deepEqual(originText(agent("x", "x", { origin: { kind: "app", ref: "gone" } }), ctx), { kind: "app", text: "来自应用" });
  assert.equal(originText(conv, ctx)?.text, `从对话存成 · 林夏 ${DAY}`);
  assert.equal(originText({ ...conv, ownerId: "u2" }, ctx)?.text, `从对话存成 · ${DAY}`);
  assert.deepEqual(originText(agent("m", "m", { origin: { kind: "migrated" } }), ctx), { kind: "migrated", text: "从旧版迁移" });
  assert.equal(originText(agent("n", "n"), ctx), null);
});

test("范围：只用本体 X、资产 Y；找不到名字的资产合成「资产 N 个」；都没有不写", () => {
  const resources = [ontology, { id: "asset_1", kind: "table", name: "双11复盘", data: {} }] as any[];
  assert.equal(scopeText(rule, resources), "只用本体 DTC 投放");
  assert.equal(scopeText({ ...conv, data: { ...conv.data, ontology: { ids: ["onto_1"], actions: [] } } }, resources), "只用本体 DTC 投放、资产 双11复盘、资产 1 个");
  assert.equal(scopeText(agent("n", "n"), resources), null);
});

test("「让 Kumi 新建」的落点：首页选中 Kumi，输入框预填「帮我新建一个 Agent，用来」；还没有 Kumi 时回首页", () => {
  assert.deepEqual(askKumiCreateLanding("w", "kumi"), { route: { name: "home", agentId: "kumi" }, draft: { key: "kumi-draft:w:home", text: "帮我新建一个 Agent，用来" } });
  assert.deepEqual(askKumiCreateLanding("w").route, { name: "home" });
});

test("列表（效果图 08b）：每行名字、状态、说明、来源 · 范围 · 近 7 天运行，右侧「编辑」与 ⋯；不列 Kumi 与构建助手", () => {
  const html = render("owner");
  assert.doesNotMatch(html, /本体构建助手|>Kumi</);
  assert.match(html, /placeholder="搜索 Agent"/);
  assert.match(html, /data-ask-kumi-create[^>]*>[\s\S]*?让 Kumi 新建/);
  assert.match(html, /单客成本提醒[\s\S]*?已发布[\s\S]*?单客成本超过 50 时[\s\S]*?来自自动规则 · 只用本体 DTC 投放 · 近 7 天 5 次运行/);
  assert.match(html, /来自应用：周报看板 · 只用本体 DTC 投放 · 近 7 天 12 次运行/);
  assert.match(html, /双11复盘助手[\s\S]*?草稿[\s\S]*?从对话存成 · 林夏 [^ ]+ · 只用资产 2 个 · 近 7 天未运行/);
  assert.equal(html.match(/>编辑</g)?.length, 3);
  assert.match(html, /aria-label="Agent 操作 · 单客成本提醒"/);
  assert.doesNotMatch(html, /新建 Agent|开始会话/);
});

test("空状态（效果图 08a）：说明 Agent 怎么来的；编辑者仍有「让 Kumi 新建」，没有搜索框", () => {
  const html = render("editor", [kumi, builder]);
  assert.match(html, /还没有 Agent/);
  assert.match(html, /Agent 会在你建自动规则、做应用，或在对话里让 Kumi 存成 Agent 时自动生成。/);
  assert.match(html, /让 Kumi 新建/);
  assert.doesNotMatch(html, /搜索 Agent/);
});

test("成员、查看者：没有「让 Kumi 新建」和 ⋯，行上是「查看配置」，页顶说明能做什么", () => {
  for (const role of ["member", "viewer"]) {
    const html = render(role);
    assert.doesNotMatch(html, /让 Kumi 新建/, role);
    assert.doesNotMatch(html, /Agent 操作/, role);
    assert.equal(html.match(/>查看配置</g)?.length, 3, role);
    assert.match(html, role === "member" ? /你是成员：可以在对话里 @ 已发布的 Agent/ : /你是查看者：可以查看 Agent 的配置/);
  }
});
