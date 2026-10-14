import test from "node:test";
import assert from "node:assert/strict";
import { greeting } from "../src/features/home/greeting.ts";
import { homeSuggestionsFor, routeTarget, scopeLine, suggestionView } from "../src/features/home/homeModel.ts";
import { buildPrefill } from "../src/features/home/kumiBuild.ts";
import { composeSuggestions } from "../shared/home-suggestions.ts";

const at = (h: number) => new Date(2026, 8, 29, h, 0, 0);

test("greeting：上午 / 下午 / 晚上", () => {
  assert.equal(greeting(at(5)), "上午好");
  assert.equal(greeting(at(11)), "上午好");
  assert.equal(greeting(at(12)), "下午好");
  assert.equal(greeting(at(17)), "下午好");
  assert.equal(greeting(at(18)), "晚上好");
  assert.equal(greeting(at(2)), "晚上好");
});

// 单一主助手 S1-3：首页不再选 Agent（pickAgent / 上次用的 Agent 删除），会话都建在 Kumi 名下；?agent= 只决定预先 @ 谁

test("routeTarget：没给或是 Kumi → 问 Kumi；能 @ 的 → 预先 @ 它；其余（含原来的构建助手）→ 问 Kumi", () => {
  const o = { kumiId: "kumi", mentionable: [{ id: "a1" }] };
  assert.deepEqual(routeTarget(undefined, o), { kind: "kumi" });
  assert.deepEqual(routeTarget("kumi", o), { kind: "kumi" });
  assert.deepEqual(routeTarget("a1", o), { kind: "mention", agentId: "a1" });
  assert.deepEqual(routeTarget("b1", o), { kind: "kumi" }, "搭建都在 Kumi 的搭建模式里，不再把会话建在构建助手名下");
  assert.deepEqual(routeTarget("draft_or_gone", o), { kind: "kumi" }, "草稿、看不到、删了的不预选，也不当会话的 Agent");
});

test("scopeLine：只写按本体「…」回答，不写可用几个技能、工具（一致性审查附录 A-9）；多于 2 个本体写总数；没有本体时 null", () => {
  assert.equal(scopeLine({ ontologies: [{ id: "o1", name: "DTC 投放" }, { id: "o2", name: "达人营销" }], integrations: 2, skills: 6, tools: 0 }), "会按本体「DTC 投放」「达人营销」回答");
  assert.equal(scopeLine({ ontologies: [], integrations: 0, skills: 6, tools: 2 }), null);
  assert.equal(scopeLine({ ontologies: [{ id: "a", name: "A" }, { id: "b", name: "B" }, { id: "c", name: "C" }], integrations: 0, skills: 0, tools: 0 }), "会按「A」「B」等 3 套本体回答", "UX 审查 #28");
  assert.equal(scopeLine({ ontologies: [], integrations: 0, skills: 0, tools: 0 }), null);
  assert.equal(scopeLine(null), null);
});

test("composeSuggestions：有已发布本体时 基准问题（各本体轮流，≤2）→ 接着最近的会话 → 你建的自动规则 → 再用基准问题补满 4 条", () => {
  const ontologies = [
    { ontologyId: "o1", ontologyName: "DTC 投放", questions: ["双 11 各渠道 ROAS（平台口径）", "上周花费多少", "退款率"] },
    { ontologyId: "o2", ontologyName: "达人营销", questions: ["上个月各平台达人的单次互动成本"] },
  ];
  const all = composeSuggestions({ ontologies, hasPublishedOntology: true, session: { sessionId: "s1", name: "双11复盘" }, rule: { ruleId: "r1", title: "单客成本高于 50", ontologyId: "o1" } });
  assert.deepEqual(all.map((s) => s.kind), ["ontology", "ontology", "session", "rule"]);
  assert.deepEqual(all.slice(0, 2).map((s) => (s as any).ontologyId), ["o1", "o2"], "先给每个本体一次机会");
  const noExtras = composeSuggestions({ ontologies, hasPublishedOntology: true });
  assert.deepEqual(noExtras.map((s) => (s as any).text), ["双 11 各渠道 ROAS（平台口径）", "上个月各平台达人的单次互动成本", "上周花费多少", "退款率"]);
  assert.equal(composeSuggestions({ ontologies: [{ ontologyId: "o", ontologyName: "x", questions: ["a", "A", " "] }], hasPublishedOntology: true }).length, 1, "重复、空白的题去掉");
});

test("composeSuggestions：还没有已发布的本体（新用户）——新建本体 / 上传文件 / 接入数据 / 常见问题；有最近的会话时排第二", () => {
  assert.deepEqual(composeSuggestions({ ontologies: [], hasPublishedOntology: false }).map((s) => (s as any).starter), ["ontology", "upload", "connect", "about"]);
  const withSession = composeSuggestions({ ontologies: [], hasPublishedOntology: false, session: { sessionId: "s1", name: "复盘" } });
  assert.deepEqual(withSession.map((s) => s.kind), ["starter", "session", "starter", "starter"]);
});

test("suggestionView：每条写来源；会话打开原会话，上传文件同时打开选文件，其余填进输入框", () => {
  const o = suggestionView({ kind: "ontology", text: "双 11 各渠道 ROAS", ontologyId: "o1", ontologyName: "DTC 投放" });
  assert.equal(o.source, "本体 · DTC 投放");
  assert.deepEqual(o.action, { kind: "prompt", text: "双 11 各渠道 ROAS" });
  const s = suggestionView({ kind: "session", sessionId: "s1", name: "10 月投放复盘" });
  assert.equal(s.text, "接着做：10 月投放复盘");
  assert.equal(s.source, "接着最近的会话");
  assert.deepEqual(s.action, { kind: "session", sessionId: "s1" });
  const r = suggestionView({ kind: "rule", ruleId: "r1", title: "单客成本高于 50", ontologyId: "o1" });
  assert.equal(r.source, "你建的自动规则");
  assert.equal(r.text, "「单客成本高于 50」最近有没有触发？");
  assert.equal(suggestionView({ kind: "starter", starter: "upload" }).action.kind, "upload");
  assert.deepEqual(["ontology", "upload", "connect", "about"].map((k) => suggestionView({ kind: "starter", starter: k as any }).source), ["新建本体", "上传文件", "接入数据", "常见问题"]);
  // 新用户卡的两个按钮（批 2 S2-5 接上搭建模式：openKumiBuild 用这两句默认预填）
  assert.deepEqual([buildPrefill("ontology"), buildPrefill("integration")], ["帮我新建一个本体", "帮我接入数据："]);
});

test("demoNotice：没有模型连接时只有所有者有「添加模型连接」；已有连接时能编辑的人去「Kumi 助手」选模型，查看者不给链接", async () => {
  const { demoNotice } = await import("../src/features/home/demoNotice.ts");
  assert.deepEqual(demoNotice({ role: "owner", hasProvider: false }), { text: "现在是演示模式：回答来自固定流程，没有调用真实模型。添加模型连接后就能处理真实任务。", link: { label: "添加模型连接", href: "#/settings/models?add=1" }, primary: true });
  for (const role of ["editor", "viewer"] as const) assert.equal(demoNotice({ role, hasProvider: false }).link, undefined);
  assert.match(demoNotice({ role: "editor", hasProvider: false }).text, /联系工作空间所有者/);
  for (const role of ["owner", "editor"] as const) assert.deepEqual(demoNotice({ role, hasProvider: true }).link, { label: "去选择模型", href: "#/settings/assistant" });
  for (const role of ["member", "viewer"] as const) assert.deepEqual(demoNotice({ role, hasProvider: true }), { text: "演示模式 · Kumi 还没选模型。" }, `${role} 没有「Kumi 助手」分区，不给「去选择模型」`);
});

test("kumiView：Kumi 的 / 列表里看得到的技能都是「可用」（减去设置里关掉的、内置技能除外），不列「去开启」；不是 Kumi 时原样", async () => {
  const { kumiView, commandsFor } = await import("../src/features/conversation/slash.ts");
  const skill = (id: string, name: string, builtin = false) => ({ id, kind: "skill", name, data: { description: name, ...(builtin ? { frontmatter: { metadata: { builtin: "true" } } } : {}) } }) as any;
  const resources = [skill("s1", "team-weekly"), skill("s2", "secret"), skill("b1", "skill-creator", true)];
  const kumi = { id: "k", kind: "agent", name: "Kumi", data: { system: "kumi", skillIds: [], promptTemplates: [] } } as any;
  const settings = { assistant: { agentId: "k", disabled: { skills: ["s2"], mcps: [], integrations: [] } } };
  const env = { sandbox: false, publish: false } as any;
  const view = kumiView(kumi, resources, settings);
  assert.deepEqual(view.data.skillIds, ["s1"]);
  const cmds = commandsFor(view, resources, env);
  assert.deepEqual(cmds.filter((c: any) => c.group === "bound" && c.kind === "skill" && c.name === "team-weekly").length, 1, "team-weekly 是可用的");
  assert.ok(!cmds.some((c: any) => c.lock), "Kumi 不列没开启的内置技能");
  const other = { id: "a", kind: "agent", name: "A", data: { skillIds: [] } } as any;
  assert.equal(kumiView(other, resources, settings), other);
});

test("homeSuggestionsFor：显示「先让 Kumi 认识你的业务」卡时，「试试」不再放新建本体、接入数据两条起步建议（一致性审查附录 A-5）", () => {
  const list = (["ontology", "upload", "connect", "about"] as const).map((starter) => ({ kind: "starter" as const, starter }));
  assert.deepEqual(homeSuggestionsFor(list, { onboarding: true }).map((s: any) => s.starter), ["upload", "about"]);
  assert.equal(homeSuggestionsFor(list, { onboarding: false }).length, 4);
});
