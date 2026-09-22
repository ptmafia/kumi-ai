import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipSync, strToU8 } from "fflate";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "pi-studio-tools-"));

const { db, now, addResource } = await import("../server/store");
const { importSkill } = await import("../server/skills");
const { compileTools } = await import("../server/studio/tools");
const { BACKGROUND_CONTEXT } = await import("@earendil-works/pi-agent-core");
import type { Context } from "../server/store";
import type { AgentConfig } from "../shared/types";
import type { StudioToolContext } from "../server/studio/tools";
import type { AgentHarnessToolInvocation } from "@earendil-works/pi-agent-core";

// 与 tests/studio-approval.test.ts / tests/studio-harness.test.ts 一致：单一共享
// 工作空间，只为满足外键/资源归属约束。
const workspaceId = "ws_studio_tools_fixture";
db.prepare("INSERT INTO workspaces(id,name,createdAt) VALUES(?,?,?)").run(
  workspaceId,
  "Studio Tools Fixture",
  now(),
);
// check() 现在会对没有 apiKeyId 的（cookie 会话）上下文重新查 memberships 表
// （见 server/studio/tools.ts 的 check()），所以这里必须有一条真实的 membership
// 行（以及它外键指向的 users 行），测试用的 ctx.role 才不只是个摆设。
function makeMember(userId: string, role: "owner" | "editor" | "viewer" = "owner") {
  db.prepare(
    "INSERT INTO users(id,email,name,password,createdAt) VALUES(?,?,?,?,?)",
  ).run(userId, userId + "@example.com", userId, "x", now());
  db.prepare(
    "INSERT INTO memberships(workspaceId,userId,role) VALUES(?,?,?)",
  ).run(workspaceId, userId, role);
}
makeMember("u_fixture", "owner");
const ctx: Context = { workspaceId, userId: "u_fixture", role: "owner" };
const chordContext = BACKGROUND_CONTEXT;

// 技能压缩包：SKILL.md + 一份 references 文件，供 read_skill_file 读取。用真实的
// importSkill() 走一遍完整的解包/落盘流程，而不是手工拼 SkillConfig——这样
// skillFile() 内部的 readFileSync 才能读到真实存在的文件，测试也就真的在验证
// "读出技能正文"而不是只验证返回值非空。
const skillZip = zipSync({
  "test-skill/SKILL.md": strToU8(
    "---\nname: test-skill\ndescription: 用于单元测试的技能\n---\n技能正文标记：test-skill-body\n",
  ),
  "test-skill/references/a.md": strToU8("参考资料内容"),
});
const skillFixture = importSkill(ctx, "test-skill.zip", skillZip);

// 技能权限校验（checkSkill）需要一个真实存在、且 skillIds 包含该技能的 agent 资源。
function makeAgent(overrides: Partial<AgentConfig> = {}) {
  const cfg: AgentConfig = {
    description: "",
    prompt: "你是测试助手",
    color: "blue",
    providerId: "provider_placeholder",
    model: "",
    skillIds: [skillFixture.id],
    toolIds: [],
    mcpIds: [],
    memoryEnabled: false,
    memoryWrite: false,
    maxTurns: 12,
    maxTokens: 4096,
    timeoutSeconds: 180,
    approvalTimeoutSeconds: 300,
    autoApprove: [],
    subAgentIds: [],
    reasoningLevel: "off",
    temperature: 0.3,
    status: "ready",
    ...overrides,
  };
  return addResource(ctx, "agent", "Fixture agent", cfg);
}
const agentFixture = makeAgent();

// load_skill 会调用 emit() 写 events 表，events.runId -> runs(id) -> runs.sessionId
// -> sessions(id) 这条外键链需要真实存在，跟 tests/studio-approval.test.ts 的
// makeRun() 做法一致。
const runId = "run_fixture";
const sessionIdForRun = "session_for_" + runId;
db.prepare(
  "INSERT INTO sessions(id,workspaceId,agentId,name,createdAt,updatedAt) VALUES(?,?,?,?,?,?)",
).run(sessionIdForRun, workspaceId, agentFixture.id, "fixture session", now(), now());
db.prepare(
  "INSERT INTO runs(id,workspaceId,sessionId,status,mode,snapshot,createdAt) VALUES(?,?,?,?,?,?,?)",
).run(runId, workspaceId, sessionIdForRun, "running", "live", "{}", now());

const invocationStub: AgentHarnessToolInvocation = {
  invocationId: "inv_fixture",
  operationId: "op_fixture",
  turnId: "turn_fixture",
  async getMemo() {
    return undefined;
  },
  async setMemo() {},
};

const baseToolContext: StudioToolContext = {
  ctx,
  agentId: agentFixture.id,
  runId,
  sessionId: sessionIdForRun,
  skills: [],
  activated: new Map(),
  labels: new Map(),
  depth: 0,
  chain: [agentFixture.id],
  mcpServers: [],
};

test("compileTools 在无技能绑定时不产出技能工具", () => {
  const tools = compileTools({ ...baseToolContext, skills: [] });
  assert.equal(
    tools.find((t) => t.name === "load_skill"),
    undefined,
  );
  assert.equal(
    tools.find((t) => t.name === "read_skill_file"),
    undefined,
  );
});

test("load_skill 读出技能正文并写入 activated", async () => {
  const tc: StudioToolContext = {
    ...baseToolContext,
    skills: [skillFixture],
    activated: new Map(),
  };
  const tool = compileTools(tc).find((t) => t.name === "load_skill")!;
  const r = await tool.execute(
    "tc1",
    { name: skillFixture.name },
    () => {},
    tc,
    invocationStub,
    chordContext,
  );
  assert.match(JSON.stringify(r), /技能正文标记/);
  assert.ok(tc.activated.has(skillFixture.id), "加载后应记入 activated");
  assert.equal(tc.activated.get(skillFixture.id)?.includes("技能正文标记"), true);
});

test("read_skill_file 在技能未加载时拒绝", async () => {
  const tc: StudioToolContext = {
    ...baseToolContext,
    skills: [skillFixture],
    activated: new Map(),
  };
  const tool = compileTools(tc).find((t) => t.name === "read_skill_file")!;
  await assert.rejects(
    () =>
      tool.execute(
        "tc2",
        { name: skillFixture.name, path: "references/a.md" },
        () => {},
        tc,
        invocationStub,
        chordContext,
      ),
    /请先加载此技能/,
  );
});

test("撤权后（memberships 行被删除）工具调用应被拒绝，而不是继续放行", async () => {
  // 用独立的 userId，只影响这一条 membership 行，不干扰其它测试共用的
  // u_fixture。ctx.role 仍标 "owner"——这正是要验证的场景：闭包里的 role 快照
  // 是陈旧的，必须靠重新查库才能感知到撤权。
  const revokedUserId = "u_revoked_mid_run";
  makeMember(revokedUserId, "owner");
  const revokedCtx: Context = {
    workspaceId,
    userId: revokedUserId,
    role: "owner",
  };
  const tc: StudioToolContext = {
    ...baseToolContext,
    ctx: revokedCtx,
    skills: [skillFixture],
    activated: new Map(),
  };
  const tool = compileTools(tc).find((t) => t.name === "load_skill")!;

  // 撤权前：调用应当成功。
  const ok = await tool.execute(
    "tc-before-revoke",
    { name: skillFixture.name },
    () => {},
    tc,
    invocationStub,
    chordContext,
  );
  assert.match(JSON.stringify(ok), /技能正文标记/);

  // 撤权：删除 membership 行，模拟运行期间被踢出工作空间。
  db.prepare(
    "DELETE FROM memberships WHERE workspaceId=? AND userId=?",
  ).run(workspaceId, revokedUserId);

  await assert.rejects(
    () =>
      tool.execute(
        "tc-after-revoke",
        { name: skillFixture.name },
        () => {},
        tc,
        invocationStub,
        chordContext,
      ),
    /你无权访问这个工作空间/,
    "运行期间撤权后，工具调用必须被实时拒绝",
  );
});

test("会话被删除后 load_skill 返回干净的中文 404，而不是外键错误", async () => {
  const deletedSessionId = "session_deleted_" + runId;
  const orphanRunId = "run_orphan_session";
  db.prepare(
    "INSERT INTO sessions(id,workspaceId,agentId,name,createdAt,updatedAt) VALUES(?,?,?,?,?,?)",
  ).run(deletedSessionId, workspaceId, agentFixture.id, "will be deleted", now(), now());
  db.prepare(
    "INSERT INTO runs(id,workspaceId,sessionId,status,mode,snapshot,createdAt) VALUES(?,?,?,?,?,?,?)",
  ).run(orphanRunId, workspaceId, deletedSessionId, "running", "live", "{}", now());

  const tc: StudioToolContext = {
    ...baseToolContext,
    runId: orphanRunId,
    sessionId: deletedSessionId,
    skills: [skillFixture],
    activated: new Map(),
  };
  const tool = compileTools(tc).find((t) => t.name === "load_skill")!;

  // 删除会话：sessions -> runs -> events 是级联外键，删会话会把 run 一并冲掉。
  db.prepare("DELETE FROM sessions WHERE id=?").run(deletedSessionId);
  assert.equal(
    db.prepare("SELECT 1 FROM runs WHERE id=?").get(orphanRunId),
    undefined,
    "级联删除应当已经把 run 一并清掉（confirms the FK-cascade premise）",
  );

  await assert.rejects(
    () =>
      tool.execute(
        "tc-deleted-session",
        { name: skillFixture.name },
        () => {},
        tc,
        invocationStub,
        chordContext,
      ),
    /会话不存在/,
    "应得到 ownSession 的干净 404，而不是 emit() 触发的 FOREIGN KEY constraint failed",
  );
});

test("会话被删除后 read_skill_file 不应静默返回文件内容", async () => {
  const deletedSessionId = "session_deleted_2_" + runId;
  const orphanRunId = "run_orphan_session_2";
  db.prepare(
    "INSERT INTO sessions(id,workspaceId,agentId,name,createdAt,updatedAt) VALUES(?,?,?,?,?,?)",
  ).run(deletedSessionId, workspaceId, agentFixture.id, "will be deleted", now(), now());
  db.prepare(
    "INSERT INTO runs(id,workspaceId,sessionId,status,mode,snapshot,createdAt) VALUES(?,?,?,?,?,?,?)",
  ).run(orphanRunId, workspaceId, deletedSessionId, "running", "live", "{}", now());

  const tc: StudioToolContext = {
    ...baseToolContext,
    runId: orphanRunId,
    sessionId: deletedSessionId,
    skills: [skillFixture],
    activated: new Map([[skillFixture.id, "已加载占位正文"]]),
  };
  const tool = compileTools(tc).find((t) => t.name === "read_skill_file")!;

  db.prepare("DELETE FROM sessions WHERE id=?").run(deletedSessionId);

  await assert.rejects(
    () =>
      tool.execute(
        "tc-deleted-session-read",
        { name: skillFixture.name, path: "references/a.md" },
        () => {},
        tc,
        invocationStub,
        chordContext,
      ),
    /会话不存在/,
    "read_skill_file 不调用 emit()，此前会话被删后没有任何检查能拦住它，必须靠 check() 里的 ownSession 兜底",
  );
});

test("工具执行遵守 context.abortSignal", async () => {
  const ac = new AbortController();
  ac.abort();
  const tc: StudioToolContext = {
    ...baseToolContext,
    skills: [skillFixture],
    activated: new Map(),
  };
  const tool = compileTools(tc).find((t) => t.name === "load_skill")!;
  await assert.rejects(() =>
    tool.execute(
      "tc3",
      { name: skillFixture.name },
      () => {},
      tc,
      invocationStub,
      { ...chordContext, abortSignal: ac.signal },
    ),
  );
});
