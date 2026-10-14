/**
 * 一致性审查 C 批（设计 docs/superpowers/specs/2026-10-13-reliability-coherence-share-trust-design.md 附录 A）的服务端部分：
 *   - A-10 工具并进技能：还没归到技能下的自定义工具在启动时归进「自定义工具」技能（server/engine/tools-to-skills.ts），
 *     绑定过这些工具的 Agent 同时绑定这个技能；幂等；内置工具不动；删技能时它附带的工具一起删；
 *   - A-1 / A-24 资产库：不列 Kumi 系统 Agent、工具、内置技能；按 id 查引用时照常返回；
 *   - A-9 技能显示名：SKILL.md 的一级标题进摘要（资产库列表、bootstrap），界面不露标识。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";

await setupTestDb("coherence-tools-skills");
await import("../server/assets/hooks");
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await teardownTestDb();
});

const { migrateWorkspaceTools, MIGRATED_TOOLS_SKILL } = await import("../server/engine/tools-to-skills.ts");
const { skillTitleFromBody, humanizeSkillName, skillTitle } = await import("../shared/skill-title.ts");
const ws = app.workspace;
const boot = async () => (await app.request("/bootstrap")).body;

const httpTool = (name: string) => ({ kind: "tool", name, data: { description: `${name}：查一个接口`, type: "http", url: "https://example.com/api", method: "GET", schema: { type: "object", properties: {} }, headers: {}, approval: true, enabled: true } });

test("A-9 技能标题：取正文第一个一级标题（跳过代码块），没有时把标识变得可读", () => {
  assert.equal(skillTitleFromBody("# 落地页诊断\n\n## 分析顺序"), "落地页诊断");
  assert.equal(skillTitleFromBody("```\n# 不是标题\n```\n# **周报**"), "周报");
  assert.equal(skillTitleFromBody("## 二级\n正文"), null);
  assert.equal(humanizeSkillName("landing-page-diagnosis"), "Landing page diagnosis");
  assert.equal(skillTitle({ name: "x_y", title: "  " }), "X y");
});

test("A-10 工具并进技能：自定义工具归进「自定义工具」技能，绑定过它们的 Agent 一并绑定技能；内置工具不动；再跑一次什么都不做", async () => {
  const t1 = await app.request("/resources", "POST", httpTool("查订单"));
  const t2 = await app.request("/resources", "POST", httpTool("查库存"));
  assert.equal(t1.status, 201, t1.text);
  const agent = await app.request("/resources", "POST", { kind: "agent", name: "订单助手", data: { prompt: "查订单", toolIds: [t1.body.id] } });
  assert.equal(agent.status, 201, agent.text);
  assert.equal(await migrateWorkspaceTools(ws), 2);
  const b = await boot();
  const skill = b.resources.find((r: any) => r.kind === "skill" && r.name === MIGRATED_TOOLS_SKILL);
  assert.ok(skill, "建了「自定义工具」技能");
  assert.equal(skill.data.title, "自定义工具", "显示名是 SKILL.md 的标题");
  for (const id of [t1.body.id, t2.body.id]) assert.equal(b.resources.find((r: any) => r.id === id).data.skillId, skill.id);
  const a = b.resources.find((r: any) => r.id === agent.body.id);
  assert.ok(a.data.skillIds.includes(skill.id), "绑定过工具的 Agent 同时绑定技能");
  for (const r of b.resources.filter((x: any) => x.kind === "tool" && x.data.type === "builtin")) assert.equal(r.data.skillId, undefined, "内置工具不归到技能下");
  assert.equal(await migrateWorkspaceTools(ws), 0, "幂等");
  assert.equal((await boot()).resources.filter((r: any) => r.kind === "skill" && r.name === MIGRATED_TOOLS_SKILL).length, 1);
});

test("A-10 删技能时它附带的工具一起删", async () => {
  const b = await boot();
  const skill = b.resources.find((r: any) => r.kind === "skill" && r.name === MIGRATED_TOOLS_SKILL);
  const tools = b.resources.filter((r: any) => r.kind === "tool" && r.data.skillId === skill.id).map((r: any) => r.id);
  assert.equal(tools.length, 2);
  // 先解绑 Agent（技能被用着时不能删）
  for (const a of b.resources.filter((r: any) => r.kind === "agent" && (r.data.skillIds ?? []).includes(skill.id))) {
    const full = (await app.request(`/resources/${a.id}`)).body;
    const r = await app.request(`/resources/${a.id}`, "PUT", { kind: "agent", name: full.name, data: { ...full.data, skillIds: [], toolIds: [] } });
    assert.equal(r.status, 200, r.text);
  }
  const del = await app.request(`/resources/${skill.id}`, "DELETE");
  assert.ok(del.status === 200 || del.status === 204, del.text);
  const after = (await boot()).resources;
  for (const id of tools) assert.ok(!after.some((r: any) => r.id === id), "附带的工具也删了");
});

test("A-1 / A-24 资产库：不列 Kumi 系统 Agent、工具、内置技能；示例技能显示标题；按 id 查引用照常返回", async () => {
  const b = await boot();
  const kumiId = b.assistant.agentId;
  const list = (await app.request("/assets?flat=1&limit=200")).body.items as any[];
  assert.ok(!list.some((x) => x.id === kumiId), "没有 Kumi 行");
  assert.ok(!list.some((x) => x.kind === "tool"), "没有工具");
  assert.ok(!list.some((x) => x.kind === "skill" && x.summary?.builtin === true), "没有内置技能");
  const example = list.find((x) => x.kind === "skill" && x.name === "landing-page-diagnosis");
  assert.ok(example, "示例技能还在");
  assert.equal(example.summary.title, "落地页诊断", "摘要里有 SKILL.md 的标题");
  const byId = (await app.request(`/assets?ids=${kumiId}`)).body.items as any[];
  assert.equal(byId.length, 1, "按 id 查（会话里的引用标签）照常返回");
});

// 运行时审查第 9 条：补绑按「绑了已归入该技能的工具却没绑该技能」判；整段在工作空间锁内，并发（多实例同时启动）不重复建技能
test("A-10 并发迁移（多实例同时启动）只建一个「自定义工具」技能", async () => {
  const t1 = await app.request("/resources", "POST", httpTool("查发票"));
  const t2 = await app.request("/resources", "POST", httpTool("查物流"));
  assert.equal(t1.status, 201, t1.text);
  const results = await Promise.allSettled([migrateWorkspaceTools(ws), migrateWorkspaceTools(ws), migrateWorkspaceTools(ws)]);
  assert.deepEqual(results.map((r) => r.status), ["fulfilled", "fulfilled", "fulfilled"], JSON.stringify(results.map((r) => (r as PromiseRejectedResult).reason?.message)));
  assert.equal((results as PromiseFulfilledResult<number>[]).reduce((n, r) => n + r.value, 0), 2, "两个工具只迁一次");
  const b = await boot();
  const skills = b.resources.filter((r: any) => r.kind === "skill" && r.name === MIGRATED_TOOLS_SKILL);
  assert.equal(skills.length, 1, "只有一个「自定义工具」技能");
  for (const id of [t1.body.id, t2.body.id]) assert.equal(b.resources.find((r: any) => r.id === id).data.skillId, skills[0].id);
});

test("A-10 补绑：Agent 绑了已归入技能的工具却没绑技能（上次迁到一半）→ 再跑一次补上技能", async () => {
  const b = await boot();
  const skill = b.resources.find((r: any) => r.kind === "skill" && r.name === MIGRATED_TOOLS_SKILL);
  const tool = b.resources.find((r: any) => r.kind === "tool" && r.data.skillId === skill.id);
  const agent = await app.request("/resources", "POST", { kind: "agent", name: "发票助手", data: { prompt: "查发票", toolIds: [tool.id] } });
  assert.equal(agent.status, 201, agent.text);
  assert.ok(!((await app.request(`/resources/${agent.body.id}`)).body.data.skillIds ?? []).includes(skill.id));
  assert.equal(await migrateWorkspaceTools(ws), 0, "没有新的工具要迁");
  assert.ok((await app.request(`/resources/${agent.body.id}`)).body.data.skillIds.includes(skill.id), "补绑了技能");
});
