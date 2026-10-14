// 内置技能不落库（走查 2026-10-15 P3-6：第一次「新建 Agent」后工作空间里多出一个技能资产 agent-creator）。
// 内置技能的文件是构建时内嵌的（builtin-skills.generated.ts），运行时直接用内存里的一份（id 带 builtin: 前缀），
// 不再往工作空间写技能资源；load_skill / read_skill_file / 沙箱同步走 skillFile，同一份内容。
// 已经装进工作空间的旧副本由 cleanupInstalledBuiltinSkills 清掉（只删系统装的、没被人动过的），绑定在 Agent skillIds 里的 id 一并摘掉。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

await setupTestDb("builtin-skills-install");
after(teardownTestDb);
const B = await import("../server/engine/builtin-skills.ts");
const { resources, resource, addResource } = await import("../server/store.ts");
const { skillFile, saveSkillFiles } = await import("../server/skills.ts");
const { cleanupInstalledBuiltinSkills } = await import("../server/engine/builtin-skills-cleanup.ts");
const { getAsset } = await import("../server/assets/repo.ts");
const { repo } = await import("../server/db/data-source.ts");
const { AssetGrants } = await import("../server/db/entities.ts");

const agentCfg = (o: Record<string, unknown> = {}) => ({
  description: "", prompt: "p", color: "blue", providerId: "demo", model: "", skillIds: [], toolIds: [], mcpIds: [],
  memoryEnabled: false, memoryWrite: false, artifactEnabled: false, sandboxTools: false,
  maxTurns: 12, maxTokens: 4096, timeoutSeconds: 180, approvalTimeoutSeconds: 300, autoApprove: [], subAgentIds: [],
  reasoningLevel: "off", temperature: 0.3, starters: [], promptTemplates: [], status: "ready", ...o,
});

test("builtinSkillsFor：新建 Agent 模式带上 agent-creator，但工作空间里不多出技能资源", async () => {
  const { ctx } = await seedWorkspace({ workspaceId: "ws_builtin_virtual", userId: "u_builtin_virtual" });
  const owner = { ...ctx, role: "owner" as const };
  const got = await B.builtinSkillsFor(owner, { agentCreator: true, interactiveUi: false } as never);
  assert.deepEqual(got.map((s) => s.name), ["agent-creator"]);
  assert.equal((await resources(owner, "skill")).length, 0, "内置技能不落库");
  const [s] = got;
  assert.ok(B.isBuiltinSkill(s), "仍按内置技能判定（load_skill 授权要用）");
  assert.ok(await B.builtinSkillAllowed(owner, { agentCreator: true } as never, s));
  assert.ok(!(await B.builtinSkillAllowed(owner, {} as never, s)), "开关没开不放行");
  // 文件从内嵌的一份读：SKILL.md 与生成文件一致；描述 / 正文 / 文件表都有
  assert.equal((await skillFile(owner, s.id, "SKILL.md")).bytes.toString("utf8"), B.BUILTIN_SKILLS["agent-creator"]["SKILL.md"]);
  assert.ok(s.data.description.length > 10 && s.data.body.includes("新建 Agent"));
  assert.deepEqual(s.data.files.map((f) => f.path).sort(), Object.keys(B.BUILTIN_SKILLS["agent-creator"]).sort());
  await assert.rejects(() => skillFile(owner, s.id, "../../etc/passwd"));
  await assert.rejects(() => skillFile(owner, "builtin:no-such-skill", "SKILL.md"));
  // 两次调用拿到同一个 id（会话里 activated 按 id 记）
  const again = await B.builtinSkillsFor(owner, { agentCreator: true, interactiveUi: false } as never);
  assert.equal(again[0].id, s.id);
});

test("内置技能的 id 不能绑定进 Agent（按 id 查资源查不到）", async () => {
  const { ctx } = await seedWorkspace({ workspaceId: "ws_builtin_bind", userId: "u_builtin_bind" });
  const owner = { ...ctx, role: "owner" as const };
  const [s] = await B.builtinSkillsFor(owner, { skillCreator: true, interactiveUi: false } as never);
  await assert.rejects(() => resource(owner, s.id, "skill"));
});

/** 按旧版的做法把内置技能装进工作空间（升级前留下的数据） */
async function installOld(ctx: { workspaceId: string; userId: string; role: "owner" }, name: string) {
  const bytes: Record<string, Uint8Array> = {};
  for (const [p, c] of Object.entries(B.BUILTIN_SKILLS[name])) bytes[p] = Buffer.from(c, "utf8");
  return (await saveSkillFiles(ctx, bytes, { replace: true, allowReserved: true })).resource;
}
const toolData = (skillId: string) => ({ description: "附带工具", type: "builtin", builtin: "current_time", url: "", method: "POST", schema: { type: "object", properties: {} }, headers: {}, approval: false, enabled: true, skillId });

test("cleanupInstalledBuiltinSkills：删系统装的、没动过的旧副本，摘掉 Agent 里的绑定；被人动过的、普通技能不动；可重复执行", async () => {
  const { ctx } = await seedWorkspace({ workspaceId: "ws_builtin_cleanup", userId: "u_builtin_cleanup" });
  const owner = { ...ctx, role: "owner" as const };
  const plain = await installOld(owner, "agent-creator");
  const bound = await installOld(owner, "skill-creator");
  const withTool = await installOld(owner, "mcp-creator");
  const shared = await installOld(owner, "kumi-cards");
  // 普通技能（名字不在内置清单里）
  const userSkill = (await saveSkillFiles(owner, { "SKILL.md": Buffer.from("---\nname: my-skill\ndescription: 我自己的技能，用来测试清理不会误删。\n---\n\n# 我的技能\n") })).resource;
  // 老配置把内置技能勾进了 skillIds
  const agent = await addResource(owner, "agent", "老 Agent", agentCfg({ skillIds: [bound.id, userSkill.id] }) as never);
  // 有人在内置技能上挂了工具：算动过，不删
  await addResource(owner, "tool", "挂上的工具", toolData(withTool.id) as never);
  // 单独授权给别人：算动过，不删
  await repo(AssetGrants).insert({ assetId: shared.id, userId: "u_other", permission: "view", grantedBy: owner.userId, createdAt: Date.now() });

  const r1 = await cleanupInstalledBuiltinSkills();
  assert.equal(r1.removed, 2);
  const left = new Set((await resources(owner, "skill")).map((s) => s.name));
  assert.ok(!left.has("agent-creator"), "没动过的删掉");
  assert.ok(!left.has("skill-creator"), "绑定过的也删（绑定被摘掉）");
  assert.ok(left.has("kumi-cards"), "单独授权过的不删");
  assert.ok(left.has("mcp-creator"), "挂了工具的不删");
  assert.ok(left.has("my-skill"), "普通技能不动");
  await assert.rejects(() => getAsset({ ...owner, system: true } as never, plain.id, { includeDeleted: true }));
  const a = await resource(owner, agent.id, "agent");
  assert.deepEqual(a.data.skillIds, [userSkill.id], "Agent 里的内置技能绑定被摘掉，其余保留");
  // 可重复执行
  const r2 = await cleanupInstalledBuiltinSkills();
  assert.equal(r2.removed, 0);
});
