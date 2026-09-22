import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipSync, strToU8 } from "fflate";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "pi-studio-tools-"));

const { db, now, addResource, updateResource, resources } = await import(
  "../server/store"
);
const { importSkill } = await import("../server/skills");
const { compileTools, toolNeedsApproval } = await import("../server/studio/tools");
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
// Task 8：记忆工具按 AgentConfig.memoryEnabled/memoryWrite 在编译期门控（见
// server/studio/tools.ts 的 compileTools()），makeAgent() 的默认值把两者都关掉了
// （给技能测试用，跟记忆无关）。这里补开，好让下面 compileTools(baseToolContext)
// 真的能编译出 search_memory/remember/update_memory/forget_memory 这四个工具——
// 不影响已有的技能相关测试，它们不读这两个字段。
updateResource(ctx, agentFixture.id, agentFixture.name, {
  ...(agentFixture.data as AgentConfig),
  memoryEnabled: true,
  memoryWrite: true,
});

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
  approvalPolicy: new Map(),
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

// ---- Task 8：记忆工具 ----
//
// listMemories() 只看"有效"记忆（data.enabled），不是 resources(ctx,"memory") 的
// 全部原始行——这跟 forget_memory 的真实语义对齐：它是软删除（"记录会保留但不再
// 注入提示词，也不会被检索到"，见 server/studio/tools.ts 的 forgetMemory 工具描述
// 和 server/runtime.ts 原版同名工具），不是硬删除。断言"forget 之后存储里确实没有
// 了"，落地到这个语义上就是"不再出现在有效记忆列表里"，而不是"这一行从数据库物理
// 消失"。
function listMemories(c: Context) {
  return resources(c, "memory").filter((m) => m.data.enabled);
}
async function seedMemory(c: Context, content: string): Promise<string> {
  const m = addResource(c, "memory", content.slice(0, 80), {
    content,
    scope: "workspace",
    agentId: "",
    enabled: true,
    source: "test-seed",
  });
  return m.id;
}

test("search_memory 多关键词查询能命中（回归：曾整串匹配导致永远为空）", async () => {
  await seedMemory(ctx, "用户偏好深色主题");
  const tool = compileTools(baseToolContext).find(
    (t) => t.name === "search_memory",
  )!;
  const r = await tool.execute(
    "tc-mem-search",
    { query: "用户偏好 历史对话 分析" },
    () => {},
    baseToolContext,
    invocationStub,
    chordContext,
  );
  assert.match(
    JSON.stringify(r),
    /深色主题/,
    "多词查询必须能命中单词匹配的记忆",
  );
});

test("remember 写入后能在存储里查到（断言存储，不是断言返回值）", async () => {
  const tools = compileTools(baseToolContext);
  const remember = tools.find((t) => t.name === "remember")!;
  await remember.execute(
    "tc-mem-remember",
    { title: "用户时区偏好", content: "用户常用东京时区" },
    () => {},
    baseToolContext,
    invocationStub,
    chordContext,
  );
  const stored = listMemories(ctx);
  assert.ok(
    stored.some((m) => m.data.content.includes("东京时区")),
    "remember 之后存储里必须真的多出这条记忆",
  );
});

test("update_memory 改写已有条目而不是新增一条", async () => {
  const id = await seedMemory(ctx, "用户偏好浅色主题");
  const before = listMemories(ctx).length;
  const tool = compileTools(baseToolContext).find(
    (t) => t.name === "update_memory",
  )!;
  await tool.execute(
    "tc-mem-update",
    { id, content: "用户偏好深色主题" },
    () => {},
    baseToolContext,
    invocationStub,
    chordContext,
  );
  const after = listMemories(ctx);
  assert.equal(after.length, before, "update 不应新增条目");
  assert.ok(
    after.find((m) => m.id === id)!.data.content.includes("深色"),
    "原条目内容应被改写",
  );
});

test("forget_memory 删除后存储里确实没有了", async () => {
  const id = await seedMemory(ctx, "一条待删除的记忆");
  const tool = compileTools(baseToolContext).find(
    (t) => t.name === "forget_memory",
  )!;
  await tool.execute(
    "tc-mem-forget",
    { id },
    () => {},
    baseToolContext,
    invocationStub,
    chordContext,
  );
  assert.equal(
    listMemories(ctx).find((m) => m.id === id),
    undefined,
    "forget 之后存储里不应再有这条",
  );
  // 软删除：底层行仍在，只是 enabled 变成了 false——用未经 listMemories 过滤的原始
  // resources() 查询确认这一点，把"确实没有了（对 listMemories/检索而言）"和
  // "被物理删除（对数据库而言）"两件事分清楚。
  assert.equal(
    resources(ctx, "memory").find((m) => m.id === id)?.data.enabled,
    false,
  );
});

test("API Key 上下文（无 membership 行）应能正常调用记忆工具，不应被误伤", async () => {
  // 复审的靶向篡改点：check() 里 `ctx.apiKeyId ? requireEdit(tc.ctx) : requireEdit(authorize(...))`
  // 这个分支专门保护 API Key 路径不被要求一条它本来就没有的 memberships 行。这里
  // 构造一个只有 apiKeyId、workspaces 里没有对应 membership 的 Context，验证它能
  // 正常放行，而不是被 authorize() 误伤成 403。
  const apiKeyCtx: Context = {
    workspaceId,
    userId: "u_no_such_member",
    role: "editor",
    apiKeyId: "key_fixture_no_membership",
  };
  assert.equal(
    db
      .prepare(
        "SELECT 1 FROM memberships WHERE workspaceId=? AND userId=?",
      )
      .get(workspaceId, apiKeyCtx.userId),
    undefined,
    "前提：这个 userId 确实没有 membership 行",
  );
  const tc: StudioToolContext = { ...baseToolContext, ctx: apiKeyCtx };
  const tool = compileTools(tc).find((t) => t.name === "search_memory")!;
  const r = await tool.execute(
    "tc-mem-apikey",
    { query: "" },
    () => {},
    tc,
    invocationStub,
    chordContext,
  );
  assert.doesNotMatch(JSON.stringify(r), /你无权访问这个工作空间/);
});

// ---- Task 8b：审批需求映射（架构级缺口修复）----
//
// 旧架构里 approval 是 perform() 的一个布尔参数，三处调用点各不相同（见任务交底）：
// load_skill/read_skill_file/四个记忆工具/call_agent 根本不调 perform，天然不需要
// 审批。迁移到 before_tool 钩子后，如果对所有工具一视同仁地走审批流程，会是严重的
// 体验倒退（每次 search_memory 都要人工点确认）。compileTools 现在需要同时产出一份
// "工具名 -> 是否需要审批"的信息（tc.approvalPolicy），交给 createApprovalHook 使用。

test("compileTools 编译出的技能工具与记忆工具都标记为不需要审批", () => {
  const tc: StudioToolContext = {
    ...baseToolContext,
    skills: [skillFixture],
    activated: new Map(),
    approvalPolicy: new Map(),
  };
  compileTools(tc);
  assert.equal(toolNeedsApproval(tc, "load_skill"), false, "load_skill 不需要审批");
  assert.equal(
    toolNeedsApproval(tc, "read_skill_file"),
    false,
    "read_skill_file 不需要审批",
  );
  assert.equal(
    toolNeedsApproval(tc, "search_memory"),
    false,
    "search_memory 不需要审批",
  );
  assert.equal(toolNeedsApproval(tc, "remember"), false, "remember 不需要审批");
  assert.equal(
    toolNeedsApproval(tc, "update_memory"),
    false,
    "update_memory 不需要审批",
  );
  assert.equal(
    toolNeedsApproval(tc, "forget_memory"),
    false,
    "forget_memory 不需要审批",
  );
});

test("未登记在 approvalPolicy 里的工具名默认需要审批（安全默认值，覆盖未来的 MCP/脚本/自定义工具）", () => {
  const tc: StudioToolContext = { ...baseToolContext, approvalPolicy: new Map() };
  assert.equal(
    toolNeedsApproval(tc, "mcp_abc12345_deadbeef"),
    true,
    "MCP 工具本任务还没编译，未登记时必须默认需要审批，不能被误判为放行",
  );
  assert.equal(
    toolNeedsApproval(tc, "run_skill_script"),
    true,
    "脚本执行工具同理，默认必须需要审批",
  );
  assert.equal(
    toolNeedsApproval(tc, "tool_123456789012"),
    true,
    "自定义工具同理，默认必须需要审批",
  );
});
