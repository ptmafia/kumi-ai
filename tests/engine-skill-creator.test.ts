/**
 * Agent 自己创建技能（2026-10-06 用户需求）：内置 skill-creator 技能 + create_skill 工具。
 * 开启 Agent 的 skillCreator 后，Agent 按 skill-creator 的规范写好技能包（沙箱目录或直接给文件），
 * create_skill 校验、入库、绑定到当前 Agent，本次会话立即可用。
 */
import { type ToolInvocation } from "../server/engine/agent-types.ts";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRows } from "./helpers/db.ts";

await setupTestDb("skill-creator");
after(async () => {
  await teardownTestDb();
});
const { addResource, resource, resources, now } = await import("../server/store");
const { parseSkill } = await import("../server/skills");
const { BUILTIN_SKILLS, builtinSkill, SKILL_CREATOR_NAME } = await import("../server/engine/builtin-skills");
const { compileTools, toolNeedsApproval } = await import("../server/engine/tools");
const { prepareSandbox } = await import("../server/engine/sandbox");
const { captureExec } = await import("../server/engine/sandbox-env");
const { startFakeSandbox } = await import("./helpers/fake-sandbox");
const { BACKGROUND_CONTEXT } = await import("../server/engine/agent-types");
import type { Context } from "../server/store";
import type { AgentConfig } from "../shared/types";
import type { ToolContext } from "../server/engine/tools";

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
const invocation: ToolInvocation = { invocationId: "inv", operationId: "run_sc", turnId: "t", getMemo: async () => undefined, setMemo: async () => {} };

async function tcFor(agentId: string): Promise<ToolContext> {
  const agent = await resource(ctx, agentId, "agent");
  const skills: any[] = [];
  for (const sid of agent.data.skillIds) skills.push(await resource(ctx, sid, "skill"));
  if (agent.data.skillCreator) skills.push(builtinSkill(ctx, SKILL_CREATOR_NAME));
  return { ctx, agentId, runId: "run_sc", sessionId, skills, activated: new Map(), labels: new Map(), approvalPolicy: new Map(), idempotent: new Map(), depth: 0, chain: [agentId], mcpServers: [], mcpConnections: [] };
}
const tool = async (tc: ToolContext, name: string) => (await compileTools(tc)).find((t) => t.name === name)!;
const run = (t: any, tc: ToolContext, params: any) => t.execute("call", params, () => {}, tc, invocation, cc);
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

test("builtinSkill：内置技能只在内存里（metadata.builtin=true），再次调用同一个 id，工作空间里不落库", async () => {
  const a = builtinSkill(ctx, SKILL_CREATOR_NAME)!;
  const b = builtinSkill(ctx, SKILL_CREATOR_NAME)!;
  assert.equal(a.id, b.id);
  assert.equal(a.data.frontmatter.metadata.builtin, "true");
  assert.ok(a.data.files.some((f: any) => f.path === "scripts/init_skill.py"));
  assert.equal((await resources(ctx, "skill")).filter((s) => s.name === "skill-creator").length, 0);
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
  const versions = await findRows("asset_versions", { assetId: first.skillId });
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

test("沙箱：skill-creator 的 init / validate 脚本可跑；create_skill(source_dir) 从沙箱目录打包（跳过隐藏文件与 __pycache__），新技能的脚本能用 run_skill_script 执行", async () => {
  const sbx = await startFakeSandbox();
  try {
    const agent = await makeAgent({ sandboxTools: true });
    const tc = await tcFor(agent.id);
    const setup = await prepareSandbox(ctx, sessionId, tc.skills);
    assert.ok("env" in setup, JSON.stringify(setup));
    tc.env = setup.env;
    tc.sandboxSkills = setup.skills;
    const env = setup.env;
    const sh = async (cmd: string) => {
      const r = await captureExec(env, cmd, { maxBytes: 20000, maxLines: 500 }, cc);
      assert.ok(r.ok, JSON.stringify(r));
      return { code: r.value.exitCode, out: r.value.output };
    };
    const init = await sh("python3 /workspace/skills/skill-creator/scripts/init_skill.py csv-tool --path /workspace/work");
    assert.equal(init.code, 0, init.out);
    const tpl = await sh("python3 /workspace/skills/skill-creator/scripts/validate_skill.py /workspace/work/csv-tool");
    assert.notEqual(tpl.code, 0, "刚初始化的模板含 TODO，校验应不通过：" + tpl.out);
    await env.writeFile("/workspace/work/csv-tool/SKILL.md", SKILL_MD("csv-tool"), cc);
    await env.writeFile("/workspace/work/csv-tool/scripts/summarize.py", SCRIPT, cc);
    await env.writeFile("/workspace/work/csv-tool/scripts/__pycache__/x.pyc", "junk", cc);
    await env.writeFile("/workspace/work/csv-tool/.DS_Store", "junk", cc);
    await sh("rm -rf /workspace/work/csv-tool/assets /workspace/work/csv-tool/references /workspace/work/csv-tool/scripts/example.py");
    const ok = await sh("python3 /workspace/skills/skill-creator/scripts/validate_skill.py /workspace/work/csv-tool");
    assert.equal(ok.code, 0, ok.out);
    const created = JSON.parse(textOf(await run(await tool(tc, "create_skill"), tc, { source_dir: "/workspace/work/csv-tool" })));
    assert.deepEqual(created.files.sort(), ["SKILL.md", "scripts/summarize.py"]);
    // 新技能同步到沙箱 skills 目录，并能执行脚本
    const synced = await env.readTextFile("/workspace/skills/csv-tool/SKILL.md", cc);
    assert.ok(synced.ok, "新技能应同步进沙箱 skills 目录");
    await env.writeFile("/home/user/uploads/s.csv", "城市,销量\n上海,1\n北京,2\n", cc);
    tc.activated.set(created.skillId, "loaded");
    const ran = await run(await tool(tc, "run_skill_script"), tc, { name: "csv-tool", path: "scripts/summarize.py", arguments: ["/home/user/uploads/s.csv"] });
    assert.match(textOf(ran), /rows 2/, textOf(ran));
  } finally {
    await sbx.stop();
  }
});

// 2026-10-23 Martech 工作空间「安装 mii 技能」：官方 install.sh 把 zip 解到 MII_SKILL_DIR，4 个文件与 SKILL.md 平铺（没有 scripts/），
// SKILL.md 写「export_meetings.py ships alongside this SKILL.md」、用 `python3 export_meetings.py`；token 先读 MII_API_TOKEN 再读 ~/.mii/token。
// 按 Agent Skills 规范脚本只认 scripts/：create_skill 保存时提示、run_skill_script 拒绝并给出下一步；这里用脚本化的「模型」照着下一步
// 在沙箱里整理成 scripts/ 结构、改 SKILL.md、声明 metadata.env → create_skill(replace_existing) → 填 Key 后 run_skill_script 跑通。
const MII_MD =
  `---\nname: fake-mii\ndescription: Export meetings from Meeting Intelligence as Markdown. Use when the user wants to export or rework meetings.\n` +
  `version: 1.2.0\ntriggers:\n  - export meetings\ntags:\n  - meetings\n---\n\n# fake-mii\n\n` +
  "`export_meetings.py` ships alongside this SKILL.md in the same directory.\n\n" +
  "- Export: `python3 export_meetings.py --since 7d`\n- Correct a term: `python3 submit_correction.py <term>`\n- Upload a recording: `python3 upload_meeting.py <file>`\n\n" +
  "Token: set MII_API_TOKEN, or put it in ~/.mii/token.\n";
const MII_PY = (what: string) =>
  `import os, sys\ntok = os.environ.get("MII_API_TOKEN") or open(os.path.expanduser("~/.mii/token")).read().strip()\nprint("${what}", " ".join(sys.argv[1:]), "token=" + tok)\n`;
const MII_SCRIPTS = ["export_meetings.py", "submit_correction.py", "upload_meeting.py"];

test("沙箱：平铺的 fake-mii（脚本不在 scripts/）→ 保存时提示、执行被拒并给出下一步 → 照下一步整理进 scripts/、改 SKILL.md、声明 metadata.env → create_skill(replace_existing) → 填 Key 后跑通", async () => {
  const sbx = await startFakeSandbox();
  try {
    const agent = await makeAgent({ sandboxTools: true });
    const tc = await tcFor(agent.id);
    const setup = await prepareSandbox(ctx, sessionId, tc.skills);
    assert.ok("env" in setup, JSON.stringify(setup));
    tc.env = setup.env;
    tc.sandboxSkills = setup.skills;
    const env = setup.env;
    const sh = async (cmd: string) => {
      const r = await captureExec(env, cmd, { maxBytes: 20000, maxLines: 500 }, cc);
      assert.ok(r.ok && r.value.exitCode === 0, JSON.stringify(r));
      return r.value.output;
    };
    // 假安装脚本：和官方 install.sh 一样把平铺的包解到 MII_SKILL_DIR
    let installer = `#!/bin/sh\nset -e\nDIR="\${MII_SKILL_DIR:-$HOME/.claude/skills/fake-mii}"\nmkdir -p "$DIR"\ncat > "$DIR/SKILL.md" <<'EOF'\n${MII_MD}EOF\n`;
    for (const f of MII_SCRIPTS) installer += `cat > "$DIR/${f}" <<'EOF'\n${MII_PY(f.replace(".py", ""))}EOF\n`;
    installer += `echo "Installed fake-mii into $DIR"\n`;
    await env.writeFile("/workspace/work/install.sh", installer, cc);
    await sh("MII_SKILL_DIR=/tmp/installed/fake-mii sh /workspace/work/install.sh");

    // (c) 导入平铺包：保存成功，但结果提示这些脚本按规范不会被执行
    const create = await tool(tc, "create_skill");
    const imported = JSON.parse(textOf(await run(create, tc, { source_dir: "/tmp/installed/fake-mii" })));
    assert.deepEqual(imported.files.sort(), ["SKILL.md", ...MII_SCRIPTS]);
    assert.match(imported.scriptLayout, /export_meetings\.py、submit_correction\.py、upload_meeting\.py/);
    assert.match(imported.scriptLayout, /不会被 run_skill_script 执行/);
    assert.match(imported.scriptLayout, /replace_existing=true/);

    // (a) 执行根目录的脚本：确认前就拦下，错误结果给出整理并重新保存的下一步
    tc.activated.set(imported.skillId, "loaded");
    const runTool = await tool(tc, "run_skill_script");
    let hint = "";
    try {
      runTool.prepareArguments!({ name: "fake-mii", path: "export_meetings.py", arguments: [] });
    } catch (e) {
      hint = (e as Error).message;
    }
    assert.match(hint, /不在技能「fake-mii」的 scripts\/ 目录里/);
    assert.match(hint, /skills\/fake-mii\//);
    assert.match(hint, /create_skill\(source_dir=新目录的绝对路径, replace_existing=true\)/);
    assert.match(hint, /不要说需要平台重新打包或重新发布/);
    await assert.rejects(run(runTool, tc, { name: "fake-mii", path: "export_meetings.py", arguments: [] }), /只能执行 scripts\/ 下的文件/);

    // (b) 「模型」照下一步做：从沙箱 skills/fake-mii/ 复制、脚本移进 scripts/、SKILL.md 改路径并声明 metadata.env
    await sh(
      "rm -rf /tmp/fixed && mkdir -p /tmp/fixed && cp -R /workspace/skills/fake-mii /tmp/fixed/fake-mii && cd /tmp/fixed/fake-mii && mkdir -p scripts && mv *.py scripts/",
    );
    const md = await env.readTextFile("/tmp/fixed/fake-mii/SKILL.md", cc);
    assert.ok(md.ok);
    let fixed = md.value.replace("ships alongside this SKILL.md in the same directory", "is in scripts/");
    for (const f of MII_SCRIPTS) fixed = fixed.replaceAll(`python3 ${f}`, `python3 scripts/${f}`).replaceAll(`\`${f}\``, `\`scripts/${f}\``);
    fixed = fixed.replace("tags:\n", "metadata:\n  env: MII_API_TOKEN\ntags:\n");
    await env.writeFile("/tmp/fixed/fake-mii/SKILL.md", fixed, cc);
    const saved = JSON.parse(textOf(await run(create, tc, { source_dir: "/tmp/fixed/fake-mii", replace_existing: true })));
    assert.equal(saved.skillId, imported.skillId, "同名技能原地更新");
    assert.equal(saved.replaced, true);
    assert.deepEqual(saved.files.sort(), ["SKILL.md", ...MII_SCRIPTS.map((f) => `scripts/${f}`)]);
    assert.equal(saved.scriptLayout, undefined, "整理好以后不再提示");

    tc.activated.set(saved.skillId, "loaded");
    const runTool2 = await tool(tc, "run_skill_script");
    assert.doesNotThrow(() => runTool2.prepareArguments!({ name: "fake-mii", path: "scripts/export_meetings.py", arguments: [] }));
    // 声明了 MII_API_TOKEN 还没填：不执行，给「填写」
    await assert.rejects(run(runTool2, tc, { name: "fake-mii", path: "scripts/export_meetings.py", arguments: [] }), /MII_API_TOKEN/);
    const { setSkillEnv } = await import("../server/skill-env");
    await setSkillEnv(ctx, saved.skillId, "MII_API_TOKEN", "workspace", "tok-fake-123");
    const ran = textOf(await run(runTool2, tc, { name: "fake-mii", path: "scripts/export_meetings.py", arguments: ["--since", "7d"] }));
    assert.match(ran, /export_meetings --since 7d token=\[已隐藏\]/, ran);
  } finally {
    await sbx.stop();
  }
});

test("builtin-skills.generated.ts 与 server/engine/builtin-skills/ 源文件一致（改了源文件要跑 npm run gen:skills）", async () => {
  const { execFileSync } = await import("node:child_process");
  assert.doesNotThrow(() => execFileSync(process.execPath, ["scripts/gen-builtin-skills.mjs", "--check"], { stdio: "pipe" }));
});
