/**
 * Agent 自己创建技能（2026-10-06 用户需求）：内置 skill-creator 技能 + create_skill 工具。
 * 开启 Agent 的 skillCreator 后，Agent 按 skill-creator 的规范写好技能包（沙箱目录或直接给文件），
 * create_skill 校验、入库、绑定到当前 Agent，本次会话立即可用。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, updateRows, findRows } from "./helpers/db.ts";

await setupTestDb("skill-creator");
after(async () => {
  await teardownTestDb();
});
const { addResource, resource, resources, now, encrypt } = await import("../server/store");
const { parseSkill } = await import("../server/skills");
const { BUILTIN_SKILLS, ensureBuiltinSkill, SKILL_CREATOR_NAME } = await import("../server/studio/builtin-skills");
const { compileTools, toolNeedsApproval } = await import("../server/studio/tools");
const { _setE2bBackendForTests, _resetE2bPoolsForTests, prepareSandbox } = await import("../server/studio/sandbox");
const { fakeE2bBackend } = await import("./helpers/fake-e2b");
const { BACKGROUND_CONTEXT } = await import("@earendil-works/pi-agent-core");
import type { Context } from "../server/store";
import type { AgentConfig } from "../shared/types";
import type { StudioToolContext } from "../server/studio/tools";
import type { AgentHarnessToolInvocation } from "@earendil-works/pi-agent-core";

const workspaceId = "ws_skill_creator";
await seedWorkspace({ workspaceId, userId: "u_sc", name: "Skill Creator" });
const ctx: Context = { workspaceId, userId: "u_sc", role: "owner" };
const cc = BACKGROUND_CONTEXT;

async function makeAgent(overrides: Partial<AgentConfig> = {}) {
  return await addResource(ctx, "agent", "造技能的 Agent " + Math.random().toString(36).slice(2, 6), {
    description: "", prompt: "p", color: "blue", providerId: "demo", model: "", skillIds: [], toolIds: [], mcpIds: [],
    memoryEnabled: false, memoryWrite: false, artifactEnabled: false, sandboxTools: false, skillCreator: true,
    maxTurns: 12, maxTokens: 4096, timeoutSeconds: 180, approvalTimeoutSeconds: 300, autoApprove: [], subAgentIds: [],
    reasoningLevel: "off", temperature: 0.3, starters: [], promptTemplates: [], status: "ready", ...overrides,
  } as AgentConfig);
}
const sessionId = "session_sc";
await insertRow("sessions", { id: sessionId, workspaceId, agentId: "a", name: "s", createdAt: now(), updatedAt: now() });
await insertRow("runs", { id: "run_sc", workspaceId, sessionId, status: "running", mode: "live", snapshot: "{}", createdAt: now() });
const invocation: AgentHarnessToolInvocation = { invocationId: "inv", operationId: "run_sc", turnId: "t", getMemo: async () => undefined, setMemo: async () => {} };

async function tcFor(agentId: string): Promise<StudioToolContext> {
  const agent = await resource(ctx, agentId, "agent");
  const skills: any[] = [];
  for (const sid of agent.data.skillIds) skills.push(await resource(ctx, sid, "skill"));
  if (agent.data.skillCreator) skills.push(await ensureBuiltinSkill(ctx, SKILL_CREATOR_NAME));
  return { ctx, agentId, runId: "run_sc", sessionId, skills, activated: new Map(), labels: new Map(), approvalPolicy: new Map(), idempotent: new Map(), depth: 0, chain: [agentId], mcpServers: [], mcpConnections: [] };
}
const tool = async (tc: StudioToolContext, name: string) => (await compileTools(tc)).find((t) => t.name === name)!;
const run = (t: any, tc: StudioToolContext, params: any) => t.execute("call", params, () => {}, tc, invocation, cc);
const textOf = (r: any) => (r.content as any[]).map((c) => c.text ?? "").join("");

const SKILL_MD = (name: string, extra = "") => `---\nname: ${name}\ndescription: 把 CSV 汇总成按城市的销量表。用户给出销售 CSV 并要求汇总、透视或按城市统计时使用。\n---\n\n# ${name}\n\n运行 scripts/summarize.py <csv>。${extra}\n`;
const SCRIPT = "import csv,sys\nrows=list(csv.DictReader(open(sys.argv[1])))\nprint('rows', len(rows))\n";

test("内置 skill-creator：SKILL.md 符合平台规范，带 init / validate 脚本与参考资料", () => {
  const files = BUILTIN_SKILLS[SKILL_CREATOR_NAME];
  const meta = parseSkill(files["SKILL.md"]);
  assert.equal(meta.name, "skill-creator");
  assert.match(meta.description, /创建|技能/);
  for (const p of ["scripts/init_skill.py", "scripts/validate_skill.py", "references/best-practices.md"]) assert.ok(files[p], p);
  assert.match(files["SKILL.md"], /create_skill/);
});

test("ensureBuiltinSkill：工作空间里安装一次（metadata.builtin=true），再次调用复用同一个资源", async () => {
  const a = (await ensureBuiltinSkill(ctx, SKILL_CREATOR_NAME))!;
  const b = (await ensureBuiltinSkill(ctx, SKILL_CREATOR_NAME))!;
  assert.equal(a.id, b.id);
  assert.equal(a.data.frontmatter.metadata.builtin, "true");
  assert.ok(a.data.files.some((f: any) => f.path === "scripts/init_skill.py"));
  assert.equal((await resources(ctx, "skill")).filter((s) => s.name === "skill-creator").length, 1);
});

test("开启 skillCreator：编译出 create_skill（需审批）；未绑定的内置 skill-creator 也能 load_skill；关闭时没有 create_skill", async () => {
  const agent = await makeAgent();
  const tc = await tcFor(agent.id);
  const names = (await compileTools(tc)).map((t) => t.name);
  assert.ok(names.includes("create_skill"), names.join(","));
  assert.equal(await toolNeedsApproval(tc, "create_skill"), true);
  assert.equal(tc.labels.get("create_skill"), "创建技能");
  const loaded = await run(await tool(tc, "load_skill"), tc, { name: "skill-creator" });
  assert.match(textOf(loaded), /create_skill/);
  const off = await makeAgent({ skillCreator: false });
  assert.ok(!(await compileTools(await tcFor(off.id))).some((t) => t.name === "create_skill"));
});

test("create_skill（直接给文件）：入库、绑定到当前 Agent，本次会话立即可 load_skill / read_skill_file", async () => {
  const agent = await makeAgent();
  const tc = await tcFor(agent.id);
  const r = await run(await tool(tc, "create_skill"), tc, { files: [{ path: "SKILL.md", content: SKILL_MD("sales-summary") }, { path: "scripts/summarize.py", content: SCRIPT }] });
  const out = JSON.parse(textOf(r));
  assert.equal(out.name, "sales-summary");
  assert.equal(out.bound, true);
  assert.deepEqual(out.files.sort(), ["SKILL.md", "scripts/summarize.py"]);
  const skill = await resource(ctx, out.skillId, "skill");
  assert.equal(skill.name, "sales-summary");
  assert.ok((await resource(ctx, agent.id, "agent")).data.skillIds.includes(out.skillId), "应绑定到 Agent");
  assert.ok(tc.skills.some((s) => s.id === out.skillId), "本次运行的技能表也要有它");
  const loaded = await run(await tool(tc, "load_skill"), tc, { name: "sales-summary" });
  assert.match(textOf(loaded), /summarize\.py/);
  const script = await run(await tool(tc, "read_skill_file"), tc, { name: "sales-summary", path: "scripts/summarize.py" });
  assert.match(textOf(script), /DictReader/);
});

test("create_skill：同名已存在且没给 replace_existing 时报错并提示；给了就更新文件，绑定不重复", async () => {
  const agent = await makeAgent();
  const tc = await tcFor(agent.id);
  const create = await tool(tc, "create_skill");
  const first = JSON.parse(textOf(await run(create, tc, { files: [{ path: "SKILL.md", content: SKILL_MD("dup-skill") }] })));
  await assert.rejects(run(create, tc, { files: [{ path: "SKILL.md", content: SKILL_MD("dup-skill", "第二版") }] }), /replace_existing/);
  const second = JSON.parse(textOf(await run(create, tc, { files: [{ path: "SKILL.md", content: SKILL_MD("dup-skill", "第二版") }, { path: "references/a.md", content: "参考" }], replace_existing: true })));
  assert.equal(second.skillId, first.skillId);
  assert.equal(second.replaced, true);
  const skill = await resource(ctx, first.skillId, "skill");
  assert.match(skill.data.body, /第二版/);
  assert.ok(skill.data.files.some((f: any) => f.path === "references/a.md"));
  const ids = (await resource(ctx, agent.id, "agent")).data.skillIds.filter((x: string) => x === first.skillId);
  assert.equal(ids.length, 1);
  const versions = await findRows("resource_versions", { resourceId: first.skillId });
  assert.ok(versions.length >= 1, "更新要留版本");
});

test("create_skill：缺 SKILL.md、frontmatter 不合规、占用内置名、路径越界都拒绝", async () => {
  const agent = await makeAgent();
  const tc = await tcFor(agent.id);
  const create = await tool(tc, "create_skill");
  await assert.rejects(run(create, tc, { files: [{ path: "README.md", content: "x" }] }), /SKILL\.md/);
  await assert.rejects(run(create, tc, { files: [{ path: "SKILL.md", content: "---\nname: Bad Name\ndescription: x\n---\nbody" }] }), /name/);
  await assert.rejects(run(create, tc, { files: [{ path: "SKILL.md", content: SKILL_MD("skill-creator") }], replace_existing: true }), /内置/);
  await assert.rejects(run(create, tc, { files: [{ path: "SKILL.md", content: SKILL_MD("ok-skill") }, { path: "../x.py", content: "x" }] }), /不安全|路径/);
  await assert.rejects(run(create, tc, {}), /source_dir|files/);
});

test("E2B 沙箱：skill-creator 的 init / validate 脚本可跑；create_skill(source_dir) 从沙箱目录打包（跳过隐藏文件与 __pycache__），新技能的脚本能用 run_skill_script 执行", async () => {
  await updateRows("workspaces", { id: workspaceId }, { settings: JSON.stringify({ sandboxMode: "e2b", e2bTemplate: "base" }), secret: encrypt("e2b-test-key") });
  const backend = fakeE2bBackend();
  _setE2bBackendForTests(() => backend);
  try {
    const agent = await makeAgent({ sandboxTools: true });
    const tc = await tcFor(agent.id);
    const setup = await prepareSandbox(ctx, sessionId, tc.skills);
    assert.ok("env" in setup, JSON.stringify(setup));
    tc.env = setup.env;
    tc.sandboxSkills = setup.skills;
    const env = setup.env;
    const sh = async (cmd: string) => {
      let out = "";
      const r = await env.exec(cmd, { capture: { limits: { maxBytes: 20000, maxLines: 500 } }, onUpdate: (u: any) => { if (u.kind === "replace") out = u.output.text; } }, cc);
      assert.ok(r.ok, JSON.stringify(r));
      return { code: r.value.exitCode, out };
    };
    const init = await sh("python3 /home/user/skills/skill-creator/scripts/init_skill.py csv-tool --path /home/user/work");
    assert.equal(init.code, 0, init.out);
    const tpl = await sh("python3 /home/user/skills/skill-creator/scripts/validate_skill.py /home/user/work/csv-tool");
    assert.notEqual(tpl.code, 0, "刚初始化的模板含 TODO，校验应不通过：" + tpl.out);
    await env.writeFile("/home/user/work/csv-tool/SKILL.md", SKILL_MD("csv-tool"), cc);
    await env.writeFile("/home/user/work/csv-tool/scripts/summarize.py", SCRIPT, cc);
    await env.writeFile("/home/user/work/csv-tool/scripts/__pycache__/x.pyc", "junk", cc);
    await env.writeFile("/home/user/work/csv-tool/.DS_Store", "junk", cc);
    await sh("rm -rf /home/user/work/csv-tool/assets /home/user/work/csv-tool/references /home/user/work/csv-tool/scripts/example.py");
    const ok = await sh("python3 /home/user/skills/skill-creator/scripts/validate_skill.py /home/user/work/csv-tool");
    assert.equal(ok.code, 0, ok.out);
    const created = JSON.parse(textOf(await run(await tool(tc, "create_skill"), tc, { source_dir: "/home/user/work/csv-tool" })));
    assert.deepEqual(created.files.sort(), ["SKILL.md", "scripts/summarize.py"]);
    // 新技能同步到沙箱 skills 目录，并能执行脚本
    const synced = await env.readTextFile("/home/user/skills/csv-tool/SKILL.md", cc);
    assert.ok(synced.ok, "新技能应同步进沙箱 skills 目录");
    await env.writeFile("/home/user/uploads/s.csv", "城市,销量\n上海,1\n北京,2\n", cc);
    tc.activated.set(created.skillId, "loaded");
    const ran = await run(await tool(tc, "run_skill_script"), tc, { name: "csv-tool", path: "scripts/summarize.py", arguments: ["/home/user/uploads/s.csv"] });
    assert.match(textOf(ran), /rows 2/, textOf(ran));
  } finally {
    _setE2bBackendForTests(undefined);
    await _resetE2bPoolsForTests();
    await updateRows("workspaces", { id: workspaceId }, { settings: "{}", secret: null });
  }
});

test("builtin-skills.generated.ts 与 server/studio/builtin-skills/ 源文件一致（改了源文件要跑 npm run gen:skills）", async () => {
  const { execFileSync } = await import("node:child_process");
  assert.doesNotThrow(() => execFileSync(process.execPath, ["scripts/gen-builtin-skills.mjs", "--check"], { stdio: "pipe" }));
});
