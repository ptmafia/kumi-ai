// 本体构建助手（计划 M2-4）：POST /ontology/assistant 幂等创建（并发也只建一个）、开关与限制、查看者不能建、按语言起名、
// 演示模型升级、关掉的开关补回来；以及「构建助手不当普通 Agent」在每一处都生效（推荐 / 最近 / 团队常用、@ 点名、质量概览、
// 起草 Agent 的能力目录、设置保存时保留记录、首页默认与选择器、@ 候选、绑定到 Agent、让 Agent 用它、子 Agent 勾选）。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import { startApp, startScriptedModel } from "./helpers/scripted-model.ts";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };

await setupTestDb("ontology-assistant");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await app.close();
  await model.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Workspaces, Memberships } = await import("../server/db/entities.ts");
const { resource } = await import("../server/store");
const { builderAgentIdsOf } = await import("../shared/builder-agents.ts");

const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" });
const owner = { workspaceId: ws, userId: ownerRow!.userId, role: "owner" as const };
const settingsOf = async () => JSON.parse((await repo(Workspaces).findOneBy({ id: ws }))!.settings || "{}");

let builderId = "";

test("POST /ontology/assistant：并发也只建一个、之后复用；开着本体构建与集成构建、交互卡片，不带记忆；查看者不能建", async () => {
  const [a, b] = await Promise.all([app.request("/ontology/assistant", "POST", {}), app.request("/ontology/assistant", "POST", {})]);
  assert.equal(a.status, 200, a.text);
  assert.equal(b.status, 200, b.text);
  assert.equal(a.body.agentId, b.body.agentId);
  builderId = a.body.agentId;
  assert.equal((await app.request("/ontology/assistant", "POST", {})).body.agentId, builderId);
  assert.equal((await settingsOf()).ontologyBuilder.agentId, builderId);

  const agent = await resource(owner, builderId, "agent");
  assert.equal(agent.name, "本体构建助手");
  const d = agent.data as any;
  assert.equal(d.ontologyCreator, true);
  assert.equal(d.integrationCreator, true, "缺平台数据时在同一个对话里用集成构建（不另造轮子）");
  assert.equal(d.interactiveUi, true);
  assert.equal(d.memoryEnabled, false);
  assert.equal(d.maxTurns, 80);
  assert.equal(d.timeoutSeconds, 3600);
  assert.equal(d.status, "ready");
  assert.equal(d.providerId, "demo", "没有模型连接时先用演示模型");
  assert.equal(d.starters.length, 4);
  assert.match(d.prompt, /ontology-builder/);
  assert.match(d.prompt, /integration-creator/);

  const viewer = await app.addMember("viewer");
  const denied = await app.request("/ontology/assistant", "POST", {}, viewer);
  assert.equal(denied.status, 403, denied.text);
});

test("已有的助手：有了模型连接换上默认模型；本体构建 / 集成构建被关掉了补回来；其余配置不动", async () => {
  const p = await app.request("/resources", "POST", { kind: "provider", name: "真模型", data: { protocol: "openai", baseUrl: model.base, model: "gpt-x", contextWindow: 32000 }, secret: "k" });
  assert.equal(p.status, 201, p.text);
  const cur = await resource(owner, builderId, "agent");
  const off = await app.request(`/resources/${builderId}`, "PUT", { kind: "agent", name: cur.name, data: { ...(cur.data as any), ontologyCreator: false, integrationCreator: false, maxTurns: 70 } });
  assert.equal(off.status, 200, off.text);
  const again = await app.request("/ontology/assistant", "POST", {});
  assert.equal(again.body.agentId, builderId);
  const d = (await resource(owner, builderId, "agent")).data as any;
  assert.equal(d.providerId, p.body.id);
  assert.equal(d.model, "gpt-x");
  assert.equal(d.ontologyCreator, true);
  assert.equal(d.integrationCreator, true);
  assert.equal(d.maxTurns, 70, "用户改过的配置不动");
});

test("助手被删了：下次再建一个，按发起人的语言起名（英文 Ontology builder，提示词没有中文）", async () => {
  const del = await app.request(`/resources/${builderId}`, "DELETE");
  assert.ok(del.status === 200 || del.status === 204, del.text);
  const fresh = await app.request("/ontology/assistant", "POST", {}, { headers: { "accept-language": "en" } });
  assert.equal(fresh.status, 200, fresh.text);
  assert.notEqual(fresh.body.agentId, builderId);
  builderId = fresh.body.agentId;
  const en = await resource(owner, builderId, "agent");
  assert.equal(en.name, "Ontology builder");
  assert.doesNotMatch((en.data as any).prompt, /[㐀-鿿]/);
  assert.ok((en.data as any).starters.every((s: string) => !/[㐀-鿿]/.test(s)));
});

// ── 构建助手不当普通 Agent：每一处都排除 ──

test("服务端：推荐 / 最近 / 团队常用不算它；不能被 @ 点名；不进质量概览；改工作空间设置时保留它的记录", async () => {
  const normal = await app.request("/resources", "POST", { kind: "agent", name: "投放分析", data: { prompt: "p", providerId: "demo", status: "draft" } });
  assert.equal(normal.status, 201, normal.text);
  // 两边都用过：构建助手用得更多
  for (let i = 0; i < 3; i++) assert.equal((await app.request("/sessions", "POST", { agentId: builderId })).status, 201);
  const s = await app.request("/sessions", "POST", { agentId: normal.body.id });
  assert.equal(s.status, 201);
  const boot = (await app.request("/bootstrap")).body;
  assert.notEqual(boot.recommendedAgentId, builderId, "推荐");
  assert.ok(!boot.popularAgentIds.includes(builderId), "团队常用");
  assert.ok(!boot.recentAgentIds.includes(builderId), "最近用过");
  assert.equal(boot.workspace && boot.settings.ontologyBuilder?.agentId, builderId, "bootstrap 的设置里带着它（前端据此排除）");

  // @ 点名
  const { assertMentionable } = await import("../server/engine/mention.ts");
  const { Sessions } = await import("../server/db/entities.ts");
  const sess = await repo(Sessions).findOneBy({ id: s.body.id });
  await assert.rejects(assertMentionable(owner, sess!, builderId), (e: any) => e.code === "mention_not_allowed");

  // 质量概览
  const ov = await app.request("/evals/overview");
  assert.equal(ov.status, 200, ov.text);
  const ids = ov.body.agents.map((a: any) => a.agentId ?? a.id);
  assert.ok(ids.includes(normal.body.id));
  assert.ok(!ids.includes(builderId), "质量概览");

  // 工作空间设置（执行服务）保存时保留构建助手的记录
  const patch = await app.request("/settings", "PATCH", { sandboxMode: "external", sandboxUrl: "" });
  assert.equal(patch.status, 200, patch.text);
  assert.equal((await settingsOf()).ontologyBuilder?.agentId, builderId, "设置保存");
});

test("起草 Agent 的能力目录、新建页能加的能力：不列构建助手（与服务端同一份名单）", async () => {
  const { allowedCapabilities } = await import("../shared/agent-draft.ts");
  const { cardOptions } = await import("../src/features/agents/create/createModel.ts");
  const res = [
    { id: "a1", kind: "agent", name: "投放分析", data: { status: "ready", description: "看投放" } },
    { id: "b3", kind: "agent", name: "本体构建助手", data: { status: "ready", description: "建本体" } },
  ] as any[];
  const ids = builderAgentIdsOf({ ontologyBuilder: { agentId: "b3" } });
  assert.deepEqual(ids, ["b3"]);
  assert.deepEqual(allowedCapabilities(res, { builderIds: ids }).filter((o: any) => o.kind === "agent").map((o: any) => o.id), ["a1"], "起草");
  assert.deepEqual(cardOptions(res, ids).filter((o: any) => o.kind === "agent").map((o: any) => o.id), ["a1"], "新建页");
});

test("前端：首页默认不选它、@ 候选与绑定到 Agent 不列、让 Agent 用它标内置、子 Agent 勾选不列", async () => {
  const { builderAgentIds, pickAgent } = await import("../src/features/home/lastAgent.ts");
  const { mentionableAgents } = await import("../src/features/conversation/mentionAgents.ts");
  const { bindOptions } = await import("../src/features/connections/integrations/bind.ts");
  const { applyModelCandidates } = await import("../src/features/settings/providers/applyModel.ts");
  const { SubAgentChoices } = await import("../src/features/agents/editor/CapabilitySections.tsx");
  const { draftFromConfig } = await import("../src/features/agents/model.ts");
  const agent = (id: string, name: string) => ({ id, kind: "agent", name, permission: "manage", data: { status: "ready", providerId: "demo", integrationIds: [] } }) as any;
  const settings = { appBuilder: { agentId: "b1" }, integrationBuilder: { agentId: "b2" }, ontologyBuilder: { agentId: "b3" } };
  const builders = builderAgentIds(settings);
  assert.deepEqual(builders, ["b1", "b2", "b3"]);
  const agents = [agent("b3", "本体构建助手"), agent("a1", "投放分析")];

  assert.equal(pickAgent(agents, { builderIds: builders, lastAgentId: null })?.id, "a1", "首页默认");
  assert.equal(pickAgent(agents, { builderIds: builders, recommendedAgentId: "b3" })?.id, "a1", "推荐了也不当默认");
  assert.deepEqual(mentionableAgents(agents, { mainAgentId: "x", builderIds: builders }).map((a) => a.id), ["a1"], "@ 候选");
  assert.deepEqual(bindOptions(agents, "integration_1", builders).map((o) => o.id), ["a1"], "绑定到 Agent");
  assert.deepEqual(applyModelCandidates(agents, "p1", builders).map((c) => [c.agent.id, !!c.builtin]), [["b3", true], ["a1", false]], "让 Agent 用它");
  const data = { resources: agents, settings, sessions: [], runs: [] } as any;
  const form = { draft: draftFromConfig("A", { prompt: "p", subAgentIds: [] }), shown: {}, set() {}, touch() {} } as any;
  const html = renderToStaticMarkup(h(SubAgentChoices, { form, readOnly: false, data, agentId: "a0" }));
  assert.doesNotMatch(html, /本体构建助手/, "子 Agent 勾选");
});

test("最近用过的 Agent 选择器：构建助手在最近用过 / 团队常用里也不出现（只在「内置助手」）", async () => {
  const { agentPickerOptions } = await import("../src/features/home/agentPickerModel.tsx");
  const agent = (id: string, name: string) => ({ id, kind: "agent", name, data: { status: "ready", providerId: "demo" } }) as any;
  const many = [agent("b3", "本体构建助手"), ...Array.from({ length: 9 }, (_, i) => agent("a" + i, "Agent " + i))];
  const r = agentPickerOptions(many, { recentIds: ["b3", "a1"], popularIds: ["b3", "a2"], builderIds: ["b3"], resources: many });
  const groupOf = (id: string) => r.options.find((o) => o.value === id)!.group;
  assert.notEqual(groupOf("b3"), groupOf("a1"), "不在最近用过");
  assert.notEqual(groupOf("b3"), groupOf("a2"), "不在团队常用");
  assert.equal(r.options.filter((o) => o.value === "b3").length, 1);
});

test("名单只有一份：代码里不再自己拼 [appBuilder, integrationBuilder]（加构建助手时不会漏）", () => {
  const root = new URL("..", import.meta.url).pathname;
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const n of readdirSync(dir)) {
      const p = join(dir, n);
      if (statSync(p).isDirectory()) {
        if (n !== "node_modules" && n !== "builtin-skills") walk(p);
      } else if (/\.(ts|tsx)$/.test(n) && !n.endsWith(".generated.ts")) files.push(p);
    }
  };
  for (const d of ["server", "src", "shared"]) walk(join(root, d));
  const offenders = files.filter((f) => /integrationBuilder\?\.agentId/.test(readFileSync(f, "utf8")) && !/server\/integrations\/assistant\.ts$/.test(f));
  assert.deepEqual(offenders.map((f) => f.slice(root.length)), []);
});
