import { oldRuntimeOnly } from "./helpers/runtime.ts";
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { createServer, type Server } from "node:http";
import {
  setupTestDb, teardownTestDb, seedWorkspace, seedUser, insertRow, findRow, findRows, updateRows,
  deleteRows, countRows, eventsOfRun, actionsOfRun, actionById,
} from "./helpers/db.ts";
import { zipSync, strToU8 } from "fflate";

await setupTestDb("tools");
after(async () => { await teardownTestDb(); });
// Task 9 的 call_agent 测试需要真的跑通子 Agent 的一次 Harness 对话（走 fixture HTTP
// 服务器），跟 tests/engine-harness.test.ts 一致：显式允许私有地址。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";

const { id, now, sha, addResource, updateResource, resources, resource, encrypt } = await import("../server/store");
const { importSkill } = await import("../server/skills");
const { compileTools, compileAllTools, toolNeedsApproval } = await import(
  "../server/engine/tools"
);
const { createHarness } = await import("../server/engine/harness");
const { computeActionId, decideApproval } = await import(
  "../server/engine/approval"
);
const { subscribeLaneEvents } = await import("../server/engine/events");
const { openSessionStore } = await import("../server/engine/sessions");
const { harnessRuns, totalRunCount, MAX_CONCURRENT_RUNS } = await import(
  "../server/engine/concurrency"
);
const { BACKGROUND_CONTEXT } = await import("@earendil-works/pi-agent-core");
import type { Context } from "../server/store";
import type { AgentConfig } from "../shared/types";
import type { ToolContext } from "../server/engine/tools";
import type { AgentHarnessToolInvocation } from "@earendil-works/pi-agent-core";

// 与 tests/engine-approval.test.ts / tests/engine-harness.test.ts 一致：单一共享
// 工作空间，只为满足外键/资源归属约束。
const workspaceId = "ws_engine_tools_fixture";
await seedWorkspace({ workspaceId, name: "Kumi Tools Fixture", member: false });
// check() 现在会对没有 apiKeyId 的（cookie 会话）上下文重新查 memberships 表
// （见 server/engine/tools.ts 的 check()），所以这里必须有一条真实的 membership
// 行（以及它外键指向的 users 行），测试用的 ctx.role 才不只是个摆设。
async function makeMember(userId: string, role: "owner" | "editor" | "viewer" = "owner") {
  await seedUser(userId);
  await insertRow("memberships", { workspaceId, userId, role });
}
await makeMember("u_fixture", "owner");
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
const skillFixture = await importSkill(ctx, "test-skill.zip", skillZip);

// 技能权限校验（checkSkill）需要一个真实存在、且 skillIds 包含该技能的 agent 资源。
async function makeAgent(overrides: Partial<AgentConfig> = {}) {
  const cfg: AgentConfig = {
    description: "",
    prompt: "你是测试助手",
    color: "blue",
    providerId: "provider_placeholder",
    model: "",
    skillIds: [skillFixture.id],
    toolIds: [],
    mcpIds: [], integrationIds: [],
    memoryEnabled: false,
    memoryWrite: false,
    artifactEnabled: true,
    sandboxTools: false,
    maxTurns: 12,
    maxTokens: 4096,
    timeoutSeconds: 180,
    approvalTimeoutSeconds: 300,
    autoApprove: [],
    subAgentIds: [],
    reasoningLevel: "off",
    temperature: 0.3,
    starters: [],
    promptTemplates: [],
    status: "ready",
    ...overrides,
  };
  return await addResource(ctx, "agent", "Fixture agent", cfg);
}
const agentFixture = await makeAgent();
// Task 8：记忆工具按 AgentConfig.memoryEnabled/memoryWrite 在编译期门控（见
// server/engine/tools.ts 的 compileTools()），makeAgent() 的默认值把两者都关掉了
// （给技能测试用，跟记忆无关）。这里补开，好让下面 compileTools(baseToolContext)
// 真的能编译出 search_memory/remember/update_memory/forget_memory 这四个工具——
// 不影响已有的技能相关测试，它们不读这两个字段。
(await updateResource(ctx, agentFixture.id, agentFixture.name, {
  ...(agentFixture.data as AgentConfig),
  memoryEnabled: true,
  memoryWrite: true,
}));

// load_skill 会调用 emit() 写 events 表，events.runId -> runs(id) -> runs.sessionId
// -> sessions(id) 这条外键链需要真实存在，跟 tests/engine-approval.test.ts 的
// makeRun() 做法一致。
const runId = "run_fixture";
const sessionIdForRun = "session_for_" + runId;
await insertRow("sessions", {
  id: sessionIdForRun,
  workspaceId,
  agentId: agentFixture.id,
  name: "fixture session",
  createdAt: now(),
  updatedAt: now(),
});
await insertRow("runs", {
  id: runId,
  workspaceId,
  sessionId: sessionIdForRun,
  status: "running",
  mode: "live",
  snapshot: "{}",
  createdAt: now(),
});

const invocationStub: AgentHarnessToolInvocation = {
  invocationId: "inv_fixture",
  operationId: "op_fixture",
  turnId: "turn_fixture",
  async getMemo() {
    return undefined;
  },
  async setMemo() {},
};

const baseToolContext: ToolContext = {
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

test("compileTools 在无技能绑定时不产出技能工具", async () => {
  const tools = await compileTools({ ...baseToolContext, skills: [] });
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
  const tc: ToolContext = {
    ...baseToolContext,
    skills: [skillFixture],
    activated: new Map(),
  };
  const tool = (await compileTools(tc)).find((t) => t.name === "load_skill")!;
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

// 第六轮走查：技能调用已把 SKILL.md 放进上下文，模型直接 read_skill_file 读 references 却得到「请先加载这个技能」，白白多一轮。
// 决定：这次运行可用（绑定在 Agent 上、checkSkill 通过）的技能，read_skill_file 直接读并算作已加载。
test("read_skill_file：技能可用但还没 load_skill 时直接读，并算作已加载", async () => {
  const tc: ToolContext = {
    ...baseToolContext,
    skills: [skillFixture],
    activated: new Map(),
  };
  const tool = (await compileTools(tc)).find((t) => t.name === "read_skill_file")!;
  assert.match(tool.description, /还没 load_skill 也可以直接读/);
  const r = await tool.execute("tc2", { name: skillFixture.name, path: "references/a.md" }, () => {}, tc, invocationStub, chordContext);
  assert.match(JSON.stringify(r), /参考资料内容/);
  assert.equal(tc.activated.get(skillFixture.id)?.includes("技能正文标记"), true, "读了就记入 activated（存 SKILL.md）");
});

test("read_skill_file：没绑定到当前 Agent 的技能照样拒绝", async () => {
  const tc: ToolContext = { ...baseToolContext, skills: [], activated: new Map() };
  const tools = await compileTools({ ...tc, skills: [skillFixture] });
  const tool = tools.find((t) => t.name === "read_skill_file")!;
  await assert.rejects(
    () => tool.execute("tc2b", { name: "not-bound", path: "references/a.md" }, () => {}, { ...tc, skills: [skillFixture] }, invocationStub, chordContext),
    /这个技能没有绑定到当前 Agent/,
  );
});

test("撤权后（memberships 行被删除）工具调用应被拒绝，而不是继续放行", async () => {
  // 用独立的 userId，只影响这一条 membership 行，不干扰其它测试共用的
  // u_fixture。ctx.role 仍标 "owner"——这正是要验证的场景：闭包里的 role 快照
  // 是陈旧的，必须靠重新查库才能感知到撤权。
  const revokedUserId = "u_revoked_mid_run";
  await makeMember(revokedUserId, "owner");
  const revokedCtx: Context = {
    workspaceId,
    userId: revokedUserId,
    role: "owner",
  };
  const tc: ToolContext = {
    ...baseToolContext,
    ctx: revokedCtx,
    skills: [skillFixture],
    activated: new Map(),
  };
  const tool = (await compileTools(tc)).find((t) => t.name === "load_skill")!;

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
  await deleteRows("memberships", { workspaceId, userId: revokedUserId });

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
  await insertRow("sessions", {
    id: deletedSessionId,
    workspaceId,
    agentId: agentFixture.id,
    name: "will be deleted",
    createdAt: now(),
    updatedAt: now(),
  });
  await insertRow("runs", {
    id: orphanRunId,
    workspaceId,
    sessionId: deletedSessionId,
    status: "running",
    mode: "live",
    snapshot: "{}",
    createdAt: now(),
  });

  const tc: ToolContext = {
    ...baseToolContext,
    runId: orphanRunId,
    sessionId: deletedSessionId,
    skills: [skillFixture],
    activated: new Map(),
  };
  const tool = (await compileTools(tc)).find((t) => t.name === "load_skill")!;

  // 删除会话：sessions -> runs -> events 是级联外键，删会话会把 run 一并冲掉。
  await deleteRows("sessions", { id: deletedSessionId });
  assert.equal(
    await findRow("runs", { id: orphanRunId }),
    null,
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
  await insertRow("sessions", {
    id: deletedSessionId,
    workspaceId,
    agentId: agentFixture.id,
    name: "will be deleted",
    createdAt: now(),
    updatedAt: now(),
  });
  await insertRow("runs", {
    id: orphanRunId,
    workspaceId,
    sessionId: deletedSessionId,
    status: "running",
    mode: "live",
    snapshot: "{}",
    createdAt: now(),
  });

  const tc: ToolContext = {
    ...baseToolContext,
    runId: orphanRunId,
    sessionId: deletedSessionId,
    skills: [skillFixture],
    activated: new Map([[skillFixture.id, "已加载占位正文"]]),
  };
  const tool = (await compileTools(tc)).find((t) => t.name === "read_skill_file")!;

  await deleteRows("sessions", { id: deletedSessionId });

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

/** 把某个技能从某个 agent 的 skillIds 里摘掉，模拟"运行期间技能与 Agent 解绑"
 * （比如另一个人在 Agent 设置页把这个技能取消勾选）。 */
async function unbindSkillFromAgent(context: Context, agentId: string, skillId: string) {
  const agent = await resource(context, agentId, "agent");
  const cfg = agent.data as AgentConfig;
  (await updateResource(context, agentId, agent.name, {
    ...cfg,
    skillIds: cfg.skillIds.filter((sid) => sid !== skillId),
  }));
}

// 缺口 3（Task 10 审查发现，见 task-13-brief.md）：checkSkill() 在 read_skill_file/
// load_skill/run_skill_script 三个工具的 execute() 里都会被调用一次，专门用来复核
// "这个技能是不是仍然绑定在这个 agent 身上"——如果整段调用被删掉，此前没有任何测试
// 会失败（技能一旦加载过就一直允许读，没有测试专门验证"运行期间解绑"这个场景）。
// 用一个独立的 agent（不复用共享的 agentFixture，避免解绑影响其它测试），把技能
// 已经标记为 activated（已加载）之后再解绑，验证 read_skill_file 仍然会被拒绝。
test("运行期间技能与 Agent 解绑后，工具调用被拒", async () => {
  const agent = (await makeAgent()); // 默认 skillIds: [skillFixture.id]
  const tc: ToolContext = {
    ...baseToolContext,
    agentId: agent.id,
    skills: [skillFixture],
    activated: new Map([[skillFixture.id, "已加载"]]),
  };
  const tool = (await compileTools(tc)).find((t) => t.name === "read_skill_file")!;
  await unbindSkillFromAgent(ctx, agent.id, skillFixture.id);
  await assert.rejects(
    () =>
      tool.execute(
        "tc-checkskill-unbound",
        { name: skillFixture.name, path: "references/a.md" },
        () => {},
        tc,
        invocationStub,
        chordContext,
      ),
    /技能权限已撤销/,
  );
});

test("工具执行遵守 context.abortSignal", async () => {
  const ac = new AbortController();
  ac.abort();
  const tc: ToolContext = {
    ...baseToolContext,
    skills: [skillFixture],
    activated: new Map(),
  };
  const tool = (await compileTools(tc)).find((t) => t.name === "load_skill")!;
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
// 注入提示词，也不会被检索到"，见 server/engine/tools.ts 的 forgetMemory 工具描述
// 和 server/runtime.ts 原版同名工具），不是硬删除。断言"forget 之后存储里确实没有
// 了"，落地到这个语义上就是"不再出现在有效记忆列表里"，而不是"这一行从数据库物理
// 消失"。
async function listMemories(c: Context) {
  return (await resources(c, "memory")).filter((m) => m.data.enabled);
}
async function seedMemory(c: Context, content: string): Promise<string> {
  const m = (await addResource(c, "memory", content.slice(0, 80), {
    content,
    scope: "workspace",
    agentId: "",
    enabled: true,
    source: "test-seed",
  }));
  return m.id;
}

test("search_memory 多关键词查询能命中（回归：曾整串匹配导致永远为空）", async () => {
  await seedMemory(ctx, "用户偏好深色主题");
  const tool = (await compileTools(baseToolContext)).find(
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
  const tools = await compileTools(baseToolContext);
  const remember = tools.find((t) => t.name === "remember")!;
  await remember.execute(
    "tc-mem-remember",
    { title: "用户时区偏好", content: "用户常用东京时区" },
    () => {},
    baseToolContext,
    invocationStub,
    chordContext,
  );
  const stored = await listMemories(ctx);
  assert.ok(
    stored.some((m) => m.data.content.includes("东京时区")),
    "remember 之后存储里必须真的多出这条记忆",
  );
});

test("update_memory 改写已有条目而不是新增一条", async () => {
  const id = await seedMemory(ctx, "用户偏好浅色主题");
  const before = (await listMemories(ctx)).length;
  const tool = (await compileTools(baseToolContext)).find(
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
  const after = await listMemories(ctx);
  assert.equal(after.length, before, "update 不应新增条目");
  assert.ok(
    after.find((m) => m.id === id)!.data.content.includes("深色"),
    "原条目内容应被改写",
  );
});

test("forget_memory 删除后存储里确实没有了", async () => {
  const id = await seedMemory(ctx, "一条待删除的记忆");
  const tool = (await compileTools(baseToolContext)).find(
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
    (await listMemories(ctx)).find((m) => m.id === id),
    undefined,
    "forget 之后存储里不应再有这条",
  );
  // 软删除：底层行仍在，只是 enabled 变成了 false——用未经 listMemories 过滤的原始
  // resources() 查询确认这一点，把"确实没有了（对 listMemories/检索而言）"和
  // "被物理删除（对数据库而言）"两件事分清楚。
  assert.equal(
    (await resources(ctx, "memory")).find((m) => m.id === id)?.data.enabled,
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
    await findRow("memberships", { workspaceId, userId: apiKeyCtx.userId }),
    null,
    "前提：这个 userId 确实没有 membership 行",
  );
  const tc: ToolContext = { ...baseToolContext, ctx: apiKeyCtx };
  const tool = (await compileTools(tc)).find((t) => t.name === "search_memory")!;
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

test("compileTools 编译出的技能工具与记忆工具都标记为不需要审批", async () => {
  const tc: ToolContext = {
    ...baseToolContext,
    skills: [skillFixture],
    activated: new Map(),
    approvalPolicy: new Map(),
  };
  await compileTools(tc);
  assert.equal((await toolNeedsApproval(tc, "load_skill")), false, "load_skill 不需要审批");
  assert.equal(
    (await toolNeedsApproval(tc, "read_skill_file")),
    false,
    "read_skill_file 不需要审批",
  );
  assert.equal(
    (await toolNeedsApproval(tc, "search_memory")),
    false,
    "search_memory 不需要审批",
  );
  assert.equal((await toolNeedsApproval(tc, "remember")), false, "remember 不需要审批");
  assert.equal(
    (await toolNeedsApproval(tc, "update_memory")),
    false,
    "update_memory 不需要审批",
  );
  assert.equal(
    (await toolNeedsApproval(tc, "forget_memory")),
    false,
    "forget_memory 不需要审批",
  );
});

test("未登记在 approvalPolicy 里的工具名默认需要审批（安全默认值，覆盖未来的 MCP/脚本/自定义工具）", async () => {
  const tc: ToolContext = { ...baseToolContext, approvalPolicy: new Map() };
  assert.equal(
    (await toolNeedsApproval(tc, "mcp_abc12345_deadbeef")),
    true,
    "MCP 工具本任务还没编译，未登记时必须默认需要审批，不能被误判为放行",
  );
  assert.equal(
    (await toolNeedsApproval(tc, "run_skill_script")),
    true,
    "脚本执行工具同理，默认必须需要审批",
  );
  assert.equal(
    (await toolNeedsApproval(tc, "tool_123456789012")),
    true,
    "自定义工具同理，默认必须需要审批",
  );
});

// ---- Task 9：call_agent ----
//
// 跟上面纯本地断言的技能/记忆工具不同，call_agent 的核心风险恰恰在于"递归构造子
// harness 是否真的能跑通"，所以这一节需要真的驱动一次子 Agent 的 Harness 对话——
// 走一个真实的 fixture HTTP 服务器（跟 tests/engine-harness.test.ts 同一套模式），
// 而不能只靠本地断言蒙混过关。

let fixture: Server;
let fixtureBase = "";
// model -> 只在第一轮（请求里还没有 role="tool" 的消息）时要求模型"调用"这个工具，
// 参数固定为 search_memory 期望的 {query:""}（当前只有一个用例需要这个分支，见
// 下面"子 Agent 自己的工具真的被豁免审批"那个测试，硬编码即可，不必做成通用参数
// 表）。第二轮（已经有 tool 结果）一律回一段可断言的纯文本，格式为
// `子回复:<最后一条 user 消息的文本>`，用来证明这次调用真的打了一次完整的模型
// 往返，而不是本地编造的结果。
//
// 值也可以是 { pick, args }：pick 从这次请求带上的工具名里挑一个（MCP 工具名含
// 资源 id 与哈希，测试里不好直接写死），args 是任意参数——call_agent 多层委派与
// 子 Agent 调 MCP 工具两个用例需要。
type FirstTurnCall =
  | string
  | { pick: (toolNames: string[]) => string | undefined; args: unknown };
const toolCallOnFirstTurn = new Map<string, FirstTurnCall>();

before(async () => {
  fixture = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    if (req.url === "/v1/chat/completions") {
      const messages = body.messages || [];
      const hasToolResult = messages.some((m: any) => m.role === "tool");
      const chunk = (delta: any, finish: any = null) =>
        res.write(
          "data: " +
            JSON.stringify({
              id: "chatcmpl-fixture",
              object: "chat.completion.chunk",
              created: 1,
              model: body.model,
              choices: [{ index: 0, delta, finish_reason: finish }],
            }) +
            "\n\n",
        );
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const behavior = toolCallOnFirstTurn.get(body.model);
      const offered = (body.tools || []).map((t: any) => t.function?.name);
      const behaviorTool =
        typeof behavior === "object" ? behavior.pick(offered) : behavior;
      const behaviorArgs =
        typeof behavior === "object"
          ? JSON.stringify(behavior.args)
          : '{"query":""}';
      if (behaviorTool && !hasToolResult) {
        chunk({ role: "assistant" });
        chunk({
          tool_calls: [
            {
              index: 0,
              id: "call_fixture_1",
              type: "function",
              function: { name: behaviorTool, arguments: behaviorArgs },
            },
          ],
        });
        chunk({}, "tool_calls");
      } else {
        const lastUser = [...messages].reverse().find((m: any) => m.role === "user");
        const userText =
          typeof lastUser?.content === "string"
            ? lastUser.content
            : (lastUser?.content || []).map((c: any) => c.text || "").join("");
        chunk({ role: "assistant" });
        chunk({ content: "子回复:" + userText });
        chunk({}, "stop");
      }
      res.write(
        "data: " +
          JSON.stringify({
            id: "chatcmpl-fixture",
            object: "chat.completion.chunk",
            created: 1,
            model: body.model,
            choices: [],
            usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
          }) +
          "\n\n",
      );
      res.end("data: [DONE]\n\n");
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((r) => fixture.listen(0, "127.0.0.1", r));
  fixtureBase = "http://127.0.0.1:" + (fixture.address() as any).port;
});

after(async () => {
  await new Promise<void>((r) => fixture.close(() => r()));
});

let realProviderCounter = 0;
async function makeRealProvider() {
  realProviderCounter++;
  return (await addResource(
    ctx,
    "provider",
    `Call-agent fixture provider ${realProviderCounter}`,
    {
      protocol: "openai",
      baseUrl: fixtureBase + "/v1",
      model: `call-agent-fixture-model-${realProviderCounter}`,
      contextWindow: 16000,
      inputCost: 0,
      outputCost: 0,
      cacheRetention: "short",
      supportsReasoning: false,
      supportsImages: false,
      maxRetries: 0,
    },
    "fixture-only-key",
  ));
}

/** name 是资源的展示名（call_agent 按名字查找子 Agent，见 params.name），不是
 * cfg.description。 */
async function makeRealAgent(
  providerId: string,
  name: string,
  overrides: Partial<AgentConfig> = {},
) {
  const cfg: AgentConfig = {
    description: "",
    prompt: "你是测试子 Agent",
    color: "blue",
    providerId,
    model: "",
    skillIds: [],
    toolIds: [],
    mcpIds: [], integrationIds: [],
    memoryEnabled: false,
    memoryWrite: false,
    artifactEnabled: true,
    sandboxTools: false,
    maxTurns: 12,
    maxTokens: 4096,
    timeoutSeconds: 180,
    approvalTimeoutSeconds: 300,
    autoApprove: [],
    subAgentIds: [],
    reasoningLevel: "off",
    temperature: 0.3,
    starters: [],
    promptTemplates: [],
    status: "ready",
    ...overrides,
  };
  return await addResource(ctx, "agent", name, cfg);
}

/** 构造一个"根"toolContext：真实的 sessions/runs 行（满足 events/actions 的外键），
 * 指定的 chain/depth，其余字段用 Task 7/8 已有的默认值。
 *
 * 注意：这里故意不设 `lane` 字段（ToolContext.lane 目前是可选的——
 * server/engine/tools.ts 里 `if (toolContext.lane) recordUsage(...)` 会在缺省时
 * 静默跳过用量上卷，不抛错）。以下至少 3 条依赖 makeChainToolContext 的测试
 * （depth/chain 累加、审批豁免那几组）因此隐式依赖"没有 lane 也能正常跑完
 * call_agent 链路"这件事。如果日后 `lane` 从可选变必填，这 3 条会连带报错，但
 * 报错信息会是类似 "Cannot read properties of undefined (reading 'recordUsage')"
 * 这种和测试名称（depth/chain 累加、审批豁免）完全对不上的低层异常，容易把人导向
 * 错误的排查方向——留这条注释，提醒那时候先看这里，不是真的测试逻辑坏了。 */
async function makeChainToolContext(
  agent: { id: string },
  chain: string[],
  depth: number,
  extra: Partial<ToolContext> = {},
): Promise<ToolContext> {
  const sessionId = "session_chain_" + id("run");
  const runId = "run_chain_" + id("run");
  await insertRow("sessions", {
    id: sessionId,
    workspaceId,
    agentId: agent.id,
    name: "call_agent chain fixture",
    createdAt: now(),
    updatedAt: now(),
  });
  await insertRow("runs", {
    id: runId,
    workspaceId,
    sessionId,
    status: "running",
    mode: "live",
    snapshot: "{}",
    createdAt: now(),
  });
  return {
    ctx,
    agentId: agent.id,
    runId,
    sessionId,
    skills: [],
    activated: new Map(),
    labels: new Map(),
    approvalPolicy: new Map(),
    depth,
    chain,
    mcpServers: [],
    ...extra,
  };
}

// ---- Task 15b 修复 P0-2 过程中发现的新差异：自定义工具（kind:"tool"，
// cfg.toolIds 绑定，builtin 或 http 类型）在本次修复之前从未被编译进 Harness 的
// 工具列表——不只是 demo 模式用不了 metrics_demo/calculator，任何绑定了自定义
// 工具的 Agent 切到 Harness 后都会静默丢失这部分能力。业务逻辑照搬
// runtime.ts:718-793，三层权限检查与 MCP 工具（下方 compileAllTools 测试）用
// 同一个模式。 ----

async function makeToolAgent(toolIds: string[], overrides: Partial<AgentConfig> = {}) {
  return (await makeRealAgent("provider_placeholder", "Tool-bound fixture agent " + id("run"), {
    toolIds,
    ...overrides,
  }));
}

async function makeBuiltinToolResource(
  builtin: "metrics_demo" | "calculator" | "current_time",
  overrides: Partial<Record<string, unknown>> = {},
) {
  return (await addResource(ctx, "tool", "内置工具 " + id("run"), {
    description: "内置工具 fixture",
    type: "builtin",
    builtin,
    url: "",
    method: "POST",
    schema: { type: "object", properties: {} },
    headers: {},
    approval: false,
    enabled: true,
    ...overrides,
  }));
}

test("compileTools 在没有绑定自定义工具时不产出任何 tool_* 工具", async () => {
  const tools = await compileTools({ ...baseToolContext, skills: [] });
  assert.equal(
    tools.find((t) => t.name.startsWith("tool_")),
    undefined,
  );
});

test("compileTools 编译出 builtin 类型的自定义工具：命名规则、label、description、schema 都正确", async () => {
  const toolRes = (await makeBuiltinToolResource("calculator", {
    description: "对输入数字进行计算",
  }));
  const agent = await makeToolAgent([toolRes.id]);
  const tc = await makeChainToolContext(agent, [agent.id], 0, { skills: [] });
  const tools = await compileTools(tc);
  const expectedName = "tool_" + toolRes.id.slice(-12);
  const found = tools.find((t) => t.name === expectedName);
  assert.ok(found, "应按 tool_<12位id后缀> 的命名规则出现在工具列表里");
  assert.equal(found!.label, toolRes.name);
  assert.equal(found!.description, "对输入数字进行计算");
  assert.equal(tc.labels.get(expectedName), toolRes.name, "labels 应登记人类可读标签");
});

test("compileTools 对 enabled:false 的自定义工具不产出", async () => {
  const toolRes = await makeBuiltinToolResource("calculator", { enabled: false });
  const agent = await makeToolAgent([toolRes.id]);
  const tc = await makeChainToolContext(agent, [agent.id], 0, { skills: [] });
  assert.equal(
    (await compileTools(tc)).find((t) => t.name.startsWith("tool_")),
    undefined,
  );
});

test("builtin 类型工具的 execute() 调用 executeBuiltin，返回真实计算结果", async () => {
  const toolRes = await makeBuiltinToolResource("calculator");
  const agent = await makeToolAgent([toolRes.id]);
  const tc = await makeChainToolContext(agent, [agent.id], 0, { skills: [] });
  const name = "tool_" + toolRes.id.slice(-12);
  const tool = (await compileTools(tc)).find((t) => t.name === name)!;
  const result = await tool.execute(
    "tc-calc",
    { operation: "add", a: 2, b: 3 },
    () => {},
    tc,
    invocationStub,
    chordContext,
  );
  assert.match(JSON.stringify(result), /result\\?"\s*:\s*5/);
});

test("自定义工具的 approvalPolicy 实时读取 r.data.approval（不在编译期固化）", async () => {
  const toolRes = await makeBuiltinToolResource("calculator", { approval: false });
  const agent = await makeToolAgent([toolRes.id]);
  const tc = await makeChainToolContext(agent, [agent.id], 0, { skills: [] });
  const name = "tool_" + toolRes.id.slice(-12);
  await compileTools(tc);
  assert.equal((await toolNeedsApproval(tc, name)), false, "approval:false 时不应要求审批");

  await updateResource(ctx, toolRes.id, toolRes.name, { ...toolRes.data, approval: true });
  assert.equal(
    (await toolNeedsApproval(tc, name)),
    true,
    "运行期间把 approval 改成 true 后，下一次调用就该立即要求审批",
  );
});

test("调用时权限复核：agent 已不再绑定这个自定义工具时拒绝（工具权限已撤销）", async () => {
  const toolRes = await makeBuiltinToolResource("calculator");
  const agent = await makeToolAgent([toolRes.id]);
  const tc = await makeChainToolContext(agent, [agent.id], 0, { skills: [] });
  const name = "tool_" + toolRes.id.slice(-12);
  const tool = (await compileTools(tc)).find((t) => t.name === name)!;

  await updateResource(ctx, agent.id, agent.name, { ...(agent.data as AgentConfig), toolIds: [] });
  await assert.rejects(
    tool.execute("tc-revoked", { operation: "add", a: 1, b: 1 }, () => {}, tc, invocationStub, chordContext),
    /工具权限已撤销/,
  );
});

test("调用时权限复核：自定义工具资源被禁用时拒绝", async () => {
  const toolRes = await makeBuiltinToolResource("calculator");
  const agent = await makeToolAgent([toolRes.id]);
  const tc = await makeChainToolContext(agent, [agent.id], 0, { skills: [] });
  const name = "tool_" + toolRes.id.slice(-12);
  const tool = (await compileTools(tc)).find((t) => t.name === name)!;

  await updateResource(ctx, toolRes.id, toolRes.name, { ...toolRes.data, enabled: false });
  await assert.rejects(
    tool.execute("tc-disabled", { operation: "add", a: 1, b: 1 }, () => {}, tc, invocationStub, chordContext),
    /工具权限已撤销/,
  );
});

test("执行前权限复核：自定义工具资源在注册之后被编辑过（updatedAt 漂移）时拒绝，要求重新发起任务", async () => {
  const toolRes = await makeBuiltinToolResource("calculator");
  const agent = await makeToolAgent([toolRes.id]);
  const tc = await makeChainToolContext(agent, [agent.id], 0, { skills: [] });
  const name = "tool_" + toolRes.id.slice(-12);
  const tool = (await compileTools(tc)).find((t) => t.name === name)!;

  // 直接改 updatedAt（不经过 updateResource 的 now()）：与
  // "执行前权限复核：MCP 资源在注册之后被编辑过..." 用同一个手法——保证漂移量
  // 确定为 1000ms，不依赖两次 Date.now() 调用之间是否跨过毫秒边界（编译与更新
  // 之间的同步代码非常快，同一毫秒内完成是完全可能的，会让这条测试偶发不稳定）。
  await updateRows("assets", { id: toolRes.id }, { updatedAt: toolRes.updatedAt + 1000 });
  await assert.rejects(
    tool.execute("tc-drift", { operation: "add", a: 1, b: 1 }, () => {}, tc, invocationStub, chordContext),
    /工具权限或配置已变更，请重新运行/,
  );
});

// ---- http 类型自定义工具：真实发起 safeFetch 请求 ----
let toolHttpFixture: Server;
let toolHttpFixtureBase = "";
let lastToolHttpRequest: {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
} | null = null;
let toolHttpResponseMode: "ok" | "error" | "not-json" = "ok";
before(async () => {
  toolHttpFixture = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    lastToolHttpRequest = {
      method: req.method || "GET",
      url: req.url || "",
      headers: req.headers,
      body: Buffer.concat(chunks).toString("utf8"),
    };
    if (toolHttpResponseMode === "error") {
      res.writeHead(502, { "Content-Type": "text/plain" });
      res.end("上游服务暂时不可用");
      return;
    }
    if (toolHttpResponseMode === "not-json") {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("纯文本响应，不是 JSON");
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, echoed: true }));
  });
  await new Promise<void>((r) => toolHttpFixture.listen(0, "127.0.0.1", r));
  toolHttpFixtureBase = "http://127.0.0.1:" + (toolHttpFixture.address() as any).port;
});
after(async () => {
  await new Promise<void>((r) => toolHttpFixture.close(() => r()));
});

async function makeHttpToolResource(overrides: Partial<Record<string, unknown>> = {}) {
  return (await addResource(
    ctx,
    "tool",
    "HTTP 工具 " + id("run"),
    {
      description: "http 类型工具 fixture",
      type: "http",
      url: toolHttpFixtureBase + "/echo",
      method: "POST",
      schema: { type: "object", properties: { q: { type: "string" } } },
      headers: {},
      approval: false,
      enabled: true,
      ...overrides,
    },
    "http-tool-secret",
  ));
}

test("http 类型工具：POST 请求带 JSON body、Authorization（来自解密后的密钥）、X-Idempotency-Key，返回体按 JSON 解析", async () => {
  toolHttpResponseMode = "ok";
  const toolRes = await makeHttpToolResource();
  const agent = await makeToolAgent([toolRes.id]);
  const tc = await makeChainToolContext(agent, [agent.id], 0, { skills: [] });
  const name = "tool_" + toolRes.id.slice(-12);
  const tool = (await compileTools(tc)).find((t) => t.name === name)!;

  const result = await tool.execute(
    "tc-http-post",
    { q: "hello" },
    () => {},
    tc,
    invocationStub,
    chordContext,
  );
  assert.match(JSON.stringify(result), /echoed\\?"\s*:\s*true/);

  assert.ok(lastToolHttpRequest, "应该真的发起了一次 HTTP 请求");
  assert.equal(lastToolHttpRequest!.method, "POST");
  assert.deepEqual(JSON.parse(lastToolHttpRequest!.body), { q: "hello" });
  assert.equal(lastToolHttpRequest!.headers.authorization, "Bearer http-tool-secret");
  assert.equal(
    typeof lastToolHttpRequest!.headers["x-idempotency-key"],
    "string",
    "应带上幂等键，与 before_tool 审批钩子算出的 actionId 同一公式",
  );
  const expectedId = computeActionId(invocationStub.operationId, "tc-http-post", name, { q: "hello" });
  assert.equal(lastToolHttpRequest!.headers["x-idempotency-key"], expectedId);
});

test("http 类型工具：GET 请求把参数编码进查询串，不带请求体", async () => {
  toolHttpResponseMode = "ok";
  const toolRes = await makeHttpToolResource({ method: "GET" });
  const agent = await makeToolAgent([toolRes.id]);
  const tc = await makeChainToolContext(agent, [agent.id], 0, { skills: [] });
  const name = "tool_" + toolRes.id.slice(-12);
  const tool = (await compileTools(tc)).find((t) => t.name === name)!;

  await tool.execute("tc-http-get", { q: "world" }, () => {}, tc, invocationStub, chordContext);
  assert.ok(lastToolHttpRequest, "应该真的发起了一次 HTTP 请求");
  assert.equal(lastToolHttpRequest!.method, "GET");
  assert.equal(lastToolHttpRequest!.body, "");
  assert.match(lastToolHttpRequest!.url, /[?&]q=world(&|$)/);
});

test("限制 A-2：自定义工具的幂等性分类——builtin 与 HTTP GET 幂等，HTTP POST/PUT/PATCH/DELETE 非幂等", async () => {
  const { toolIsIdempotent } = await import("../server/engine/tools");
  const cases: [Record<string, unknown>, boolean][] = [
    [{ method: "GET" }, true],
    [{ method: "POST" }, false],
    [{ method: "PUT" }, false],
    [{ method: "PATCH" }, false],
    [{ method: "DELETE" }, false],
  ];
  const resources: { id: string }[] = [];
  for (const [o] of cases) resources.push(await makeHttpToolResource(o));
  const builtin = await makeBuiltinToolResource("calculator");
  const agent = await makeToolAgent([...resources.map((r) => r.id), builtin.id]);
  const tc = await makeChainToolContext(agent, [agent.id], 0, { skills: [] });
  await compileTools(tc);
  cases.forEach(([o, want], i) =>
    assert.equal(toolIsIdempotent(tc, "tool_" + resources[i].id.slice(-12)), want, String(o.method)),
  );
  assert.equal(toolIsIdempotent(tc, "tool_" + builtin.id.slice(-12)), true, "builtin");
});

test("http 类型工具：响应不是合法 JSON 时原样返回文本，不报错", async () => {
  toolHttpResponseMode = "not-json";
  const toolRes = await makeHttpToolResource();
  const agent = await makeToolAgent([toolRes.id]);
  const tc = await makeChainToolContext(agent, [agent.id], 0, { skills: [] });
  const name = "tool_" + toolRes.id.slice(-12);
  const tool = (await compileTools(tc)).find((t) => t.name === name)!;

  const result = await tool.execute(
    "tc-http-notjson",
    { q: "x" },
    () => {},
    tc,
    invocationStub,
    chordContext,
  );
  assert.match(JSON.stringify(result), /纯文本响应，不是 JSON/);
});

test("http 类型工具：上游返回非 2xx 时报错，文案带真实 HTTP 状态码", async () => {
  toolHttpResponseMode = "error";
  const toolRes = await makeHttpToolResource();
  const agent = await makeToolAgent([toolRes.id]);
  const tc = await makeChainToolContext(agent, [agent.id], 0, { skills: [] });
  const name = "tool_" + toolRes.id.slice(-12);
  const tool = (await compileTools(tc)).find((t) => t.name === name)!;

  await assert.rejects(
    tool.execute("tc-http-error", { q: "x" }, () => {}, tc, invocationStub, chordContext),
    /工具请求失败（HTTP 502）/,
  );
});

test("compileTools 在无子 Agent 绑定时不产出 call_agent", async () => {
  const tools = await compileTools({ ...baseToolContext, chain: [agentFixture.id] });
  assert.equal(tools.find((t) => t.name === "call_agent"), undefined);
});

test("绑定子 Agent 后产出 call_agent，描述指向系统提示词的子 Agent 名单，且标记为不需要审批", async () => {
  const child = await makeAgent();
  const parent = await makeAgent({ subAgentIds: [child.id] });
  const tc: ToolContext = {
    ...baseToolContext,
    agentId: parent.id,
    chain: [parent.id],
    approvalPolicy: new Map(),
  };
  const tools = await compileTools(tc);
  const callAgent = tools.find((t) => t.name === "call_agent");
  assert.ok(callAgent, "绑定了子 Agent 后应该产出 call_agent 工具");
  // 评审 I3：描述不再写死某个 Agent 的名单（工具对象父子共用），名单在系统提示词里
  assert.match(callAgent!.description, /可委派的子 Agent/);
  assert.doesNotMatch(callAgent!.description, new RegExp(child.name));
  assert.equal(
    (await toolNeedsApproval(tc, "call_agent")),
    false,
    "旧架构里 call_agent 不调用 perform()，天然不需要审批",
  );
});

test("call_agent 对未绑定的子 Agent 名称返回 403", async () => {
  const child = await makeAgent();
  const parent = await makeAgent({ subAgentIds: [child.id] });
  const tc: ToolContext = {
    ...baseToolContext,
    agentId: parent.id,
    chain: [parent.id],
    approvalPolicy: new Map(),
  };
  const tool = (await compileTools(tc)).find((t) => t.name === "call_agent")!;
  await assert.rejects(
    () =>
      tool.execute(
        "tc-cg-404",
        { name: "不存在的子Agent", input: "随便什么" },
        () => {},
        tc,
        invocationStub,
        chordContext,
      ),
    /这个子 Agent 没有绑定到当前 Agent/,
  );
});

test("call_agent 超过 MAX_AGENT_DEPTH 时被拒绝，且不创建子会话", async () => {
  const child = await makeAgent();
  const parent = await makeAgent({ subAgentIds: [child.id] });
  // chain 长度已经是 3（MAX_AGENT_DEPTH），target 本身并不在 chain 里——专门验证
  // "深度上限"这一支单独也能触发拒绝，不是靠"环检测"顺带兜住的。
  const tc = await makeChainToolContext(parent, ["root_a", "root_b", parent.id], 2);
  const tool = (await compileTools(tc)).find((t) => t.name === "call_agent")!;
  const before = await countRows("sessions");
  await assert.rejects(
    () =>
      tool.execute(
        "tc-cg-depth",
        { name: child.name, input: "随便什么" },
        () => {},
        tc,
        invocationStub,
        chordContext,
      ),
    /Agent 调用深度已达上限 3/,
  );
  const after = await countRows("sessions");
  assert.equal(after, before, "深度检查应在创建子会话之前就拒绝，不留下孤儿会话");
});

test("call_agent 检测到调用环（目标 Agent 已出现在 chain 里）时被拒绝", async () => {
  const a = await makeAgent();
  // b 把 a 绑定为子 Agent，模拟 A→B→A 的环：这里的 tc 代表"B 正在处理 A 委派的任务，
  // 尝试再调用回 A"。
  const b = await makeAgent({ subAgentIds: [a.id] });
  const tc = await makeChainToolContext(b, [a.id, b.id], 1);
  const tool = (await compileTools(tc)).find((t) => t.name === "call_agent")!;
  await assert.rejects(
    () =>
      tool.execute(
        "tc-cg-cycle",
        { name: a.name, input: "随便什么" },
        () => {},
        tc,
        invocationStub,
        chordContext,
      ),
    /检测到 Agent 调用环/,
  );
});

test("call_agent 正常调用子 Agent：真实往返拿回回复，子会话/子运行落库正确，且用量累加回父运行", oldRuntimeOnly("收尾批 E3：旧运行时的子 lane 写法；durable 下已由恢复批 V3 重做：tests/durable-subagent.test.ts / durable-subagent-kill9.test.ts"), async () => {
  const childProvider = await makeRealProvider();
  const child = await makeRealAgent(childProvider.id, "小助手");
  const parentProvider = await makeRealProvider();
  const parent = (await makeRealAgent(parentProvider.id, "调度员", {
    subAgentIds: [child.id],
  }));

  const parentTc = await makeChainToolContext(parent, [parent.id], 0);
  const parentHarness = await createHarness(ctx, parent, parentTc.sessionId);
  const parentLane = await parentHarness.lane("main", chordContext);
  const statsBefore = await (
    await openSessionStore(ctx, parentTc.sessionId)
  ).getStats(chordContext);
  assert.deepEqual(
    { input: statsBefore.usage.input, output: statsBefore.usage.output },
    { input: 0, output: 0 },
    "前提：父运行自己的 lane 还没有跑过任何一次生成，usage 应当是 0",
  );

  const tc: ToolContext = { ...parentTc, lane: parentLane };
  const tool = (await compileTools(tc)).find((t) => t.name === "call_agent")!;
  const result = await tool.execute(
    "tc-cg-roundtrip",
    { name: child.name, input: "帮我查一下今天的天气" },
    () => {},
    tc,
    invocationStub,
    chordContext,
  );
  assert.match(
    JSON.stringify(result),
    /子回复:帮我查一下今天的天气/,
    "应当拿到子 Agent 真实的模型回复，而不是本地编造的文本",
  );

  // Phase 4：子运行跑在父会话 harness 的 sub lane 上，不再新建会话
  assert.equal((await findRows("sessions", { agentId: child.id })).length, 0, "子运行不应新建会话");
  const [childRunRow] = await findRows("runs", { parentRunId: parentTc.runId });
  assert.ok(childRunRow, "应当在父会话下创建一个子运行行");
  assert.equal(childRunRow.sessionId, parentTc.sessionId);
  assert.equal(childRunRow.lane, "sub:" + childRunRow.id);
  assert.equal(childRunRow.parentToolCallId, "tc-cg-roundtrip");
  assert.equal(childRunRow.status, "completed");
  assert.equal(childRunRow.inputTokens, 7);
  assert.equal(childRunRow.outputTokens, 3);
  assert.equal(childRunRow.toolCalls, 0);

  const events = await eventsOfRun(parentTc.runId, "subagent_finished");
  assert.equal(events.length, 1, "父运行应当收到一条 subagent_finished 事件");
  const eventData = JSON.parse(events[0].data);
  assert.equal(eventData.agent, child.name);
  assert.equal(eventData.status, "completed");

  const statsAfter = await (
    await openSessionStore(ctx, parentTc.sessionId)
  ).getStats(chordContext);
  assert.equal(
    statsAfter.usage.input,
    7,
    "子 lane 与父 lane 同属一个会话，子运行的 inputTokens 自然计入会话统计",
  );
  assert.equal(
    statsAfter.usage.output,
    3,
    "子运行的 outputTokens 同理应当累加回父运行",
  );
});

// ============================================================
// 切换前最后一批修复·问题 1：call_agent 自己构造子 harness 时，与
// server/engine/wiring.ts 的 driveKumiRun 同一处坑——AgentHarness.lane(
// "main", ctx) 只在 lane 第一次建立时把当前 model/provider 写进持久化配置。
//
// 这里的子会话（childSessionId = id("session")，见 server/engine/tools.ts 的
// call_agent execute()）每次调用都是全新生成的 id，天然不会撞上"同一个 lane
// 被跨次运行复用、进而读到过期持久化配置"这个可观察前置条件——不像
// driveKumiRun 面对的是同一个会话反复对话。所以下面这条测试证明不了"这里曾经
// 复现过打错地址的 bug"，只能证明：(a) 按要求接上的同一份防御代码没有破坏正常
// 调用链路，(b) 每次独立委派确实各自打中了当时正确的 provider，子 harness 的
// lane 配置与目标子 Agent 当时的真实配置一致。这个结论与差异已经写进任务报告。
// ============================================================
async function startCountingChildServer(
  replyTag: string,
): Promise<{ base: string; count: () => number; close: () => Promise<void> }> {
  let n = 0;
  const server = createServer(async (req, res) => {
    n++;
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const chunk = (delta: any, finish: any = null) =>
      res.write(
        "data: " +
          JSON.stringify({
            id: "chatcmpl-" + replyTag,
            object: "chat.completion.chunk",
            created: 1,
            model: body.model,
            choices: [{ index: 0, delta, finish_reason: finish }],
          }) +
          "\n\n",
      );
    chunk({ role: "assistant" });
    chunk({ content: "子回复来自:" + replyTag });
    chunk({}, "stop");
    res.write(
      "data: " +
        JSON.stringify({
          id: "chatcmpl-" + replyTag,
          object: "chat.completion.chunk",
          created: 1,
          model: body.model,
          choices: [],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }) +
        "\n\n",
    );
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + (server.address() as any).port;
  return {
    base,
    count: () => n,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

test("问题 1 防御代码验证：把子 Agent 的 provider 从 A 改成 B 后再次委派，call_agent 必须真的打 provider B，且子 harness 的 lane 配置与当时的真实配置一致", oldRuntimeOnly("收尾批 E3：旧运行时的子 lane 写法；durable 下已由恢复批 V3 重做：tests/durable-subagent.test.ts / durable-subagent-kill9.test.ts"), async () => {
  const childProviderA = await startCountingChildServer("child-providerA");
  const childProviderB = await startCountingChildServer("child-providerB");
  try {
    const providerA = await addResource(
      ctx,
      "provider",
      "Call-agent 防御测试 provider A",
      {
        protocol: "openai",
        baseUrl: childProviderA.base + "/v1",
        model: "child-model-a",
        contextWindow: 16000,
        inputCost: 0,
        outputCost: 0,
        cacheRetention: "short",
        supportsReasoning: false,
        supportsImages: false,
        maxRetries: 0,
      },
      "fixture-only-key",
    );
    const child = await makeRealAgent(providerA.id, "可切换 provider 的小助手");
    const parentProvider = await makeRealProvider();
    const parent = (await makeRealAgent(parentProvider.id, "调度员 2", {
      subAgentIds: [child.id],
    }));
    const parentTc = await makeChainToolContext(parent, [parent.id], 0);
    const parentHarness = await createHarness(ctx, parent, parentTc.sessionId);
    const parentLane = await parentHarness.lane("main", chordContext);
    const tc: ToolContext = { ...parentTc, lane: parentLane };
    const tool = (await compileTools(tc)).find((t) => t.name === "call_agent")!;

    const result1 = await tool.execute(
      "tc-cg-switch-1",
      { name: child.name, input: "第一次委派" },
      () => {},
      tc,
      invocationStub,
      chordContext,
    );
    assert.match(JSON.stringify(result1), /子回复来自:child-providerA/);
    assert.equal(childProviderA.count(), 1, "第一次委派应当打 provider A 恰好一次");
    assert.equal(childProviderB.count(), 0);

    const { peekHarness } = await import("../server/engine/registry");
    const childRun1 = (await findRows("runs", { parentRunId: parentTc.runId }, { createdAt: "ASC" }))[0];
    assert.ok(childRun1?.lane, "子运行行应记下 lane");
    const registryHarness = peekHarness(workspaceId, parentTc.sessionId)!.harness;
    const readLane1 = await registryHarness.lane(childRun1.lane, chordContext);
    const info1 = await readLane1.inspectExecution(chordContext);
    assert.equal(info1.configuredModel.provider, providerA.id);

    // 编辑子 Agent：只切换 providerId。
    const providerB = await addResource(
      ctx,
      "provider",
      "Call-agent 防御测试 provider B",
      {
        protocol: "openai",
        baseUrl: childProviderB.base + "/v1",
        model: "child-model-b",
        contextWindow: 16000,
        inputCost: 0,
        outputCost: 0,
        cacheRetention: "short",
        supportsReasoning: false,
        supportsImages: false,
        maxRetries: 0,
      },
      "fixture-only-key",
    );
    const updatedChild = (await updateResource(ctx, child.id, child.name, {
      ...(child.data as AgentConfig),
      providerId: providerB.id,
    }));

    const result2 = await tool.execute(
      "tc-cg-switch-2",
      { name: updatedChild.name, input: "第二次委派" },
      () => {},
      tc,
      invocationStub,
      chordContext,
    );
    assert.match(JSON.stringify(result2), /子回复来自:child-providerB/);
    assert.equal(
      childProviderB.count(),
      1,
      "换了 provider 之后再次委派，必须真的打 provider B",
    );
    assert.equal(
      childProviderA.count(),
      1,
      "provider A 不应该再收到第二次委派的请求",
    );

    const childRun2 = (await findRows("runs", { parentRunId: parentTc.runId }, { createdAt: "ASC" })).find(
      (r) => r.id !== childRun1.id,
    )!;
    // 换 provider 后 call_agent 会重建这个会话的 harness（旧实例已关闭），重新 peek
    const registryHarness2 = peekHarness(workspaceId, parentTc.sessionId)!.harness;
    assert.notEqual(registryHarness2, registryHarness, "子 Agent 换 provider 后应重建 harness");
    const readLane2 = await registryHarness2.lane(childRun2.lane, chordContext);
    const info2 = await readLane2.inspectExecution(chordContext);
    assert.equal(info2.configuredModel.provider, providerB.id);
  } finally {
    await childProviderA.close();
    await childProviderB.close();
  }
});

test("call_agent 的 depth/chain 逐层真实累加：A→B、B→C 成功，C→D 因深度上限被拒绝", oldRuntimeOnly("收尾批 E3：旧运行时的子 lane 写法；durable 下已由恢复批 V3 重做：tests/durable-subagent.test.ts / durable-subagent-kill9.test.ts"), async () => {
  const providerA = await makeRealProvider();
  const providerB = await makeRealProvider();
  const providerC = await makeRealProvider();
  const providerD = await makeRealProvider();
  const d = await makeRealAgent(providerD.id, "D_" + id("run"));
  const c = await makeRealAgent(providerC.id, "C_" + id("run"), { subAgentIds: [d.id] });
  const b = await makeRealAgent(providerB.id, "B_" + id("run"), { subAgentIds: [c.id] });
  const a = await makeRealAgent(providerA.id, "A_" + id("run"), { subAgentIds: [b.id] });

  // 第一跳：A → B，depth 0 → 1，chain=[A] 里没有 B，长度 1 < 3，应当成功且真的打了
  // 一次到 B 的 fixture 往返。
  const tcA = await makeChainToolContext(a, [a.id], 0);
  const toolA = (await compileTools(tcA)).find((t) => t.name === "call_agent")!;
  const r1 = await toolA.execute(
    "tc-chain-1",
    { name: b.name, input: "第一跳" },
    () => {},
    tcA,
    invocationStub,
    chordContext,
  );
  assert.match(JSON.stringify(r1), /子回复:第一跳/, "A→B 应当成功");

  // 第二跳：B → C（模拟 B 正处理 A 委派的任务，chain 已经是 [A,B]，depth=1），
  // 长度 2 < 3，应当成功且真的打了一次到 C 的 fixture 往返。
  const tcB = await makeChainToolContext(b, [a.id, b.id], 1);
  const toolB = (await compileTools(tcB)).find((t) => t.name === "call_agent")!;
  const r2 = await toolB.execute(
    "tc-chain-2",
    { name: c.name, input: "第二跳" },
    () => {},
    tcB,
    invocationStub,
    chordContext,
  );
  assert.match(JSON.stringify(r2), /子回复:第二跳/, "B→C 应当成功");

  // 第三跳：C → D。此时 chain=[A,B,C]，长度已经是 3（MAX_AGENT_DEPTH），必须被拒绝——
  // 且恰好只在这一跳失败（前两跳都真实成功过），证明深度是逐跳累加的真实计数，
  // 不是编译期就恒定的值。
  const tcC = await makeChainToolContext(c, [a.id, b.id, c.id], 2);
  const toolC = (await compileTools(tcC)).find((t) => t.name === "call_agent")!;
  await assert.rejects(
    () =>
      toolC.execute(
        "tc-chain-3",
        { name: d.name, input: "第三跳" },
        () => {},
        tcC,
        invocationStub,
        chordContext,
      ),
    /Agent 调用深度已达上限 3/,
  );
});

// ============================================================
// Task 14b 修复 3：call_agent 的子运行必须计入全局并发上限（server/engine/
// concurrency.ts 的 harnessRuns/totalRunCount），否则级联委派（MAX_AGENT_DEPTH=3
// 允许 A→B→C，每层又能调多个子 Agent）可以无视上限——这是旧运行时（runtime.ts:993
// 的 call_agent 走真正的 createRun，天然计入 liveRuns）与新运行时之间一个真实的
// 行为不对称。用 liveRuns 塞假记录模拟"已经有这么多运行在飞行中"，不需要真的跑满
// 12 个完整的 Harness 对话。
// ============================================================

/** 往 liveRuns 里塞 n 条假记录，模拟"已经有这么多运行在飞行中"。返回的 id 列表
 * 必须在 finally 里用 clearFakeLiveRuns 清理，否则会污染后续测试的并发计数。 */
function fillLiveRuns(n: number): string[] {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const fid = "fake_cap_" + id("run");
    harnessRuns.set(fid, new Promise<void>(() => {}));
    ids.push(fid);
  }
  return ids;
}
function clearFakeLiveRuns(ids: string[]) {
  for (const fid of ids) harnessRuns.delete(fid);
}

test("call_agent 的子运行计入全局并发上限：占满后被拒绝 429，且不留孤儿子会话/子运行", oldRuntimeOnly("收尾批 E3：旧运行时的子 lane 写法；durable 下已由恢复批 V3 重做：tests/durable-subagent.test.ts / durable-subagent-kill9.test.ts"), async () => {
  const child = await makeAgent();
  const parent = await makeAgent({ subAgentIds: [child.id] });
  const tc = await makeChainToolContext(parent, [parent.id], 0);
  const tool = (await compileTools(tc)).find((t) => t.name === "call_agent")!;

  assert.equal(totalRunCount(), 0, "前提：测试开始时不应有遗留的在途运行");
  const fakeIds = fillLiveRuns(MAX_CONCURRENT_RUNS);
  try {
    const sessionsBefore = await countRows("sessions");
    const runsBefore = await countRows("runs");
    await assert.rejects(
      () =>
        tool.execute(
          "tc-cg-cap",
          { name: child.name, input: "占满上限后的委派" },
          () => {},
          tc,
          invocationStub,
          chordContext,
        ),
      (err: any) => {
        assert.equal(err.status, 429);
        assert.match(err.message, /当前运行数量已达上限，请稍后重试/);
        return true;
      },
    );
    const sessionsAfter = await countRows("sessions");
    const runsAfter = await countRows("runs");
    assert.equal(
      sessionsAfter,
      sessionsBefore,
      "并发上限检查应在创建子会话之前就拒绝，不留下孤儿会话",
    );
    assert.equal(runsAfter, runsBefore, "同理不应留下孤儿子运行行");
  } finally {
    clearFakeLiveRuns(fakeIds);
  }
});

test("并发上限接近饱和时的委派链：还有余量时逐跳成功且释放槽位，恰好打满时下一跳返回 429 而不是挂起（验证不会自我死锁）", oldRuntimeOnly("收尾批 E3：旧运行时的子 lane 写法；durable 下已由恢复批 V3 重做：tests/durable-subagent.test.ts / durable-subagent-kill9.test.ts"), async () => {
  const providerA = await makeRealProvider();
  const providerB = await makeRealProvider();
  const providerC = await makeRealProvider();
  const c = await makeRealAgent(providerC.id, "CapChain_C_" + id("run"));
  const b = (await makeRealAgent(providerB.id, "CapChain_B_" + id("run"), {
    subAgentIds: [c.id],
  }));
  const a = (await makeRealAgent(providerA.id, "CapChain_A_" + id("run"), {
    subAgentIds: [b.id],
  }));

  assert.equal(totalRunCount(), 0, "前提：测试开始时不应有遗留的在途运行");
  // 先把 liveRuns 填到只剩 2 个空位，模拟"已经有别的运行占用了绝大多数并发槽位"：
  // 父运行（A、B 各自的顶层运行，本测试没有真的通过 runWithHarness 发起，故不占
  // 槽位）不重要，重要的是子运行申请槽位这一步——验证它不会因为"没有余量就一直等"
  // 而卡死，只会立即成功或立即被拒绝。
  const fakeIds = fillLiveRuns(MAX_CONCURRENT_RUNS - 2);
  try {
    const tcA = await makeChainToolContext(a, [a.id], 0);
    const toolA = (await compileTools(tcA)).find((t) => t.name === "call_agent")!;
    const r1 = await toolA.execute(
      "tc-cap-chain-1",
      { name: b.name, input: "第一跳" },
      () => {},
      tcA,
      invocationStub,
      chordContext,
    );
    assert.match(JSON.stringify(r1), /子回复:第一跳/, "还有余量时 A→B 应当成功");
    assert.equal(
      totalRunCount(),
      MAX_CONCURRENT_RUNS - 2,
      "A→B 落定后应当释放子运行占用的槽位，不应该有残留",
    );

    const tcB = await makeChainToolContext(b, [a.id, b.id], 1);
    const toolB = (await compileTools(tcB)).find((t) => t.name === "call_agent")!;
    const r2 = await toolB.execute(
      "tc-cap-chain-2",
      { name: c.name, input: "第二跳" },
      () => {},
      tcB,
      invocationStub,
      chordContext,
    );
    assert.match(JSON.stringify(r2), /子回复:第二跳/, "还有余量时 B→C 也应当成功");
    assert.equal(
      totalRunCount(),
      MAX_CONCURRENT_RUNS - 2,
      "B→C 落定后同样应当释放槽位",
    );

    // 现在把剩下的空位也占满，再试一次 B→C：必须立即返回 429，而不是挂起等待槽位
    // 释放——这正是"不会自我死锁"的证据：申请失败就是一次普通的工具错误（fail()
    // 同步抛出），调用方能立刻看到并处理，不存在"等一个永远不会被释放的槽位"这种
    // 悬挂状态。
    const moreFakeIds = fillLiveRuns(2);
    try {
      assert.equal(
        totalRunCount(),
        MAX_CONCURRENT_RUNS,
        "前提：这次应当已经打满上限",
      );
      await assert.rejects(
        () =>
          toolB.execute(
            "tc-cap-chain-3",
            { name: c.name, input: "打满上限后的第三次尝试" },
            () => {},
            tcB,
            invocationStub,
            chordContext,
          ),
        (err: any) => {
          assert.equal(err.status, 429);
          assert.match(err.message, /当前运行数量已达上限，请稍后重试/);
          return true;
        },
      );
    } finally {
      clearFakeLiveRuns(moreFakeIds);
    }
  } finally {
    clearFakeLiveRuns(fakeIds);
  }
});

// ============================================================
// Task 10（ORM 迁移）：call_agent 的并发上限检查与占位之间曾隔着建子会话/子运行的
// await transaction(...)——并发委派会同时通过检查、静默超限。占位现在紧跟检查、
// 同一 tick 登记；下面两条分别验证"不超限"和"占位期间父运行被中止时槽位不泄漏"。
// ============================================================

/** 在 harnessRuns.set 上挂一个同步观察点，返回还原函数。 */
function onHarnessRunsSet(cb: (key: string) => void): () => void {
  const orig = harnessRuns.set;
  harnessRuns.set = function (k: string, v: Promise<void>) {
    cb(k);
    return orig.call(this, k, v);
  };
  return () => {
    harnessRuns.set = orig;
  };
}

test("两个父运行同时委派、抢最后一个槽位：恰好一个子运行成功，另一个 429，结束后槽位全部归还", oldRuntimeOnly("收尾批 E3：旧运行时的子 lane 写法；durable 下已由恢复批 V3 重做：tests/durable-subagent.test.ts / durable-subagent-kill9.test.ts"), async () => {
  const childProvider = await makeRealProvider();
  const child = await makeRealAgent(childProvider.id, "抢槽位的子助手_" + id("run"));
  const parents = await Promise.all(
    [1, 2].map(async (i) => {
      const p = await makeRealAgent(
        (await makeRealProvider()).id,
        `抢槽位的调度员${i}_` + id("run"),
        { subAgentIds: [child.id] },
      );
      const tc = await makeChainToolContext(p, [p.id], 0);
      const tool = (await compileTools(tc)).find((t) => t.name === "call_agent")!;
      return { tc, tool };
    }),
  );

  assert.equal(totalRunCount(), 0, "前提：测试开始时不应有遗留的在途运行");
  const fakeIds = fillLiveRuns(MAX_CONCURRENT_RUNS - 1);
  try {
    const results = await Promise.allSettled(
      parents.map(({ tc, tool }, i) =>
        tool.execute(
          "tc-cg-race-" + i,
          { name: child.name, input: "抢最后一个槽位" },
          () => {},
          tc,
          invocationStub,
          chordContext,
        ),
      ),
    );
    const ok = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter(
      (r) => r.status === "rejected",
    ) as PromiseRejectedResult[];
    assert.equal(
      ok.length,
      1,
      JSON.stringify(
        results.map((r) => (r.status === "rejected" ? String(r.reason) : "ok")),
      ),
    );
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason?.status, 429, "失败的一方必须是 429");
    assert.equal(
      rejected[0].reason?.message,
      "当前运行数量已达上限，请稍后重试",
    );
    assert.equal(
      totalRunCount(),
      MAX_CONCURRENT_RUNS - 1,
      "两次委派都已落定：成功的释放了槽位，429 的不应占用槽位",
    );
  } finally {
    clearFakeLiveRuns(fakeIds);
  }
  assert.equal(totalRunCount(), 0);
});

test("call_agent 子运行在占位状态下（lane 尚未建好）父运行被中止：槽位释放，totalRunCount() 回落", oldRuntimeOnly("收尾批 E3：旧运行时的子 lane 写法；durable 下已由恢复批 V3 重做：tests/durable-subagent.test.ts / durable-subagent-kill9.test.ts"), async () => {
  const { transaction } = await import("../server/store");
  const { repo } = await import("../server/db/data-source.ts");
  const entities = await import("../server/db/entities.ts");
  const { cascadeLanes, abortRunCascade } = await import(
    "../server/engine/concurrency"
  );
  const isSqlite =
    (await import("../server/db/data-source.ts")).getDataSource().options.type ===
    "better-sqlite3";

  const childProvider = await makeRealProvider();
  const child = await makeRealAgent(childProvider.id, "占位期被中止的子助手_" + id("run"));
  const parent = await makeRealAgent(
    (await makeRealProvider()).id,
    "占位期被中止的调度员_" + id("run"),
    { subAgentIds: [child.id] },
  );
  const tc = await makeChainToolContext(parent, [parent.id], 0);
  const tool = (await compileTools(tc)).find((t) => t.name === "call_agent")!;
  const baseline = totalRunCount();

  // 占位登记的那一刻（同步回调里）立即开一个持锁事务：sqlite 下所有数据库访问按
  // 进程锁 FIFO 排队，这个事务排在 call_agent 随后发起的建子会话/子运行事务之前，
  // 于是子运行被真实地卡在"已占位、未建行、未建 lane"的窗口里，直到放行。
  let childRunId: string | undefined;
  let rowAtReserve: unknown = "未读取";
  let releaseGate!: () => void;
  const gate = new Promise<void>((r) => (releaseGate = r));
  let held: Promise<void> | undefined;
  const restore = onHarnessRunsSet((k) => {
    if (childRunId) return;
    childRunId = k;
    held = transaction(async () => {
      rowAtReserve = await repo(entities.Runs).findOneBy({ id: k });
      await gate;
    });
  });
  const ac = new AbortController();
  let outcome: PromiseSettledResult<unknown> | undefined;
  try {
    const pending = tool
      .execute(
        "tc-cg-abort-in-reserve",
        { name: child.name, input: "你会在占位期被中止" },
        () => {},
        tc,
        invocationStub,
        { ...chordContext, abortSignal: ac.signal },
      )
      .then(
        (value) => (outcome = { status: "fulfilled", value }),
        (reason) => (outcome = { status: "rejected", reason }),
      );
    // 按时间等（最多 5 秒）而不是按事件循环轮数：pg 下每次查询都是真实网络往返，
    // 占位前的权限查询（批量计算）轮数不固定
    for (let i = 0; i < 500 && !childRunId; i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(childRunId, "子运行应已登记占位");
    if (isSqlite) {
      // 持锁事务里第一条查询已跑完 → 读到的是占位那一刻的库状态
      for (let i = 0; i < 200 && rowAtReserve === "未读取"; i++)
        await new Promise((r) => setImmediate(r));
      assert.equal(
        rowAtReserve,
        null,
        "占位必须在建子运行行之前登记（并发检查与占位之间不得有 await）",
      );
      assert.equal(outcome, undefined, "放行之前子运行应仍卡在占位窗口里");
    }
    assert.equal(totalRunCount(), baseline + 1, "占位期间计入并发上限");
    assert.equal(cascadeLanes.has(childRunId!), false, "前提：子运行此时还没有 lane");

    // 父运行被中止：生产路径上两条通路同时生效——父 context 的 abortSignal（框架
    // 从父运行的 drive gate 派生）与 abortRunCascade（此刻够不着子运行，没有 lane）。
    ac.abort();
    abortRunCascade(tc.runId);
    releaseGate();
    await held;
    await pending;
  } finally {
    releaseGate();
    restore();
  }

  assert.equal(outcome?.status, "rejected", "父运行已中止，委派不应报告成功");
  assert.equal(totalRunCount(), baseline, "占位期间被中止后必须释放槽位，否则反复触发会耗尽上限");
  assert.equal(harnessRuns.has(childRunId!), false);
  assert.equal(cascadeLanes.has(childRunId!), false);
  const childRow = await repo(entities.Runs).findOneBy({ id: childRunId! });
  assert.notEqual(childRow?.status, "running", "子运行行应已落到终态，不留孤儿运行");
});

test("子 Agent 自己编译出的不需要审批的工具（search_memory）在子 harness 里真的被豁免，不会卡在审批等待上", oldRuntimeOnly("收尾批 E3：旧运行时的子 lane 写法；durable 下已由恢复批 V3 重做：tests/durable-subagent.test.ts / durable-subagent-kill9.test.ts"), async () => {
  const childProvider = await makeRealProvider();
  const parentProvider = await makeRealProvider();
  const child = (await makeRealAgent(childProvider.id, "会查记忆的子助手", {
    memoryEnabled: true,
    // 故意设一个很短的审批超时：如果 harness.ts 的第五参没有把子 Agent 自己的
    // approvalPolicy 真正传给 createApprovalHook，search_memory 会被当成"总是
    // 需要审批"，钩子会在这个短窗口后自动拒绝——用短超时让失败能在合理时间内被
    // 观察到，而不是拖到默认的 300 秒。
    approvalTimeoutSeconds: 0.2,
  }));
  const parent = (await makeRealAgent(parentProvider.id, "调度员2", {
    subAgentIds: [child.id],
  }));
  toolCallOnFirstTurn.set(childProvider.data.model, "search_memory");

  const parentTc = await makeChainToolContext(parent, [parent.id], 0);
  const tool = (await compileTools(parentTc)).find((t) => t.name === "call_agent")!;
  const result = await tool.execute(
    "tc-cg-noapproval",
    { name: child.name, input: "帮我查查有没有记住什么" },
    () => {},
    parentTc,
    invocationStub,
    chordContext,
  );
  assert.match(
    JSON.stringify(result),
    /子回复:/,
    "工具执行完后模型的最终回复应当正常返回，而不是卡在审批超时上",
  );

  const actionsForSearchMemory = await findRows("actions", { name: "search_memory" });
  assert.equal(
    actionsForSearchMemory.length,
    0,
    "被豁免审批的工具不应在 actions 表留下任何记录（完全不经过审批流程，而不是自动批准）",
  );
});

// 缺口 1（Task 9 审查发现，见 task-13-brief.md）：上面这条测试只断言了"最终文本回复
// 匹配 /子回复:/"和"actions 表没有留痕"，而 pi-agent-core 会把子 harness 里
// execute() 抛出的异常包装成一条 isError:true 的 toolResult、对话仍然正常继续到
// 最终文本——也就是说，即便 call_agent 传给子 harness 的 createHarness(...) 第六参
// （childToolContext）被误删，子 Agent 的 search_memory 工具会在 checkMemoryRead
// 里炸成 TypeError（见 server/engine/harness.ts 对第六参的注释），但上面那条测试
// 依然会通过。这里额外打开子会话本身，直接检查它历史里的 toolResult 消息，而不是
// 只看最终回复。
test("子 Agent 里 search_memory 这次工具调用本身必须真的成功，不能只看最终回复", oldRuntimeOnly("收尾批 E3：旧运行时的子 lane 写法；durable 下已由恢复批 V3 重做：tests/durable-subagent.test.ts / durable-subagent-kill9.test.ts"), async () => {
  const childProvider = await makeRealProvider();
  const parentProvider = await makeRealProvider();
  const child = (await makeRealAgent(childProvider.id, "会查记忆的子助手2", {
    memoryEnabled: true,
    approvalTimeoutSeconds: 0.2,
  }));
  const parent = (await makeRealAgent(parentProvider.id, "调度员3", {
    subAgentIds: [child.id],
  }));
  toolCallOnFirstTurn.set(childProvider.data.model, "search_memory");

  const parentTc = await makeChainToolContext(parent, [parent.id], 0);
  const tool = (await compileTools(parentTc)).find((t) => t.name === "call_agent")!;
  const result = await tool.execute(
    "tc-cg-toolmustsucceed",
    { name: child.name, input: "帮我查查有没有记住什么" },
    () => {},
    parentTc,
    invocationStub,
    chordContext,
  );
  assert.match(JSON.stringify(result), /子回复:/);

  const childRun = (await findRows("runs", { parentRunId: parentTc.runId }))[0];
  assert.ok(childRun?.lane, "前提：应当在父会话下有一条带 lane 的子运行行");
  // 子运行的条目在父会话的 sub lane 分支上
  const parentSession = await openSessionStore(ctx, parentTc.sessionId);
  const branch = await parentSession.branch(childRun.lane, chordContext);
  assert.ok(branch, "父会话里应有子 lane 的分支");
  const entries = await branch!.findEntries(undefined, chordContext);
  const toolResults = entries.filter(
    (e) => e.type === "message" && (e as any).message?.role === "toolResult",
  ) as { message: any }[];
  assert.ok(
    toolResults.length >= 1,
    "子会话历史里应至少有一条 search_memory 的 toolResult 消息",
  );
  for (const tr of toolResults)
    assert.notEqual(
      tr.message.isError,
      true,
      `search_memory 这次调用本身不应该失败：${JSON.stringify(tr.message).slice(0, 300)}`,
    );
});

// 缺口 2（Task 9 审查发现，见 task-13-brief.md）：toolContext.lane 缺失时，
// call_agent 里 `if (toolContext.lane) { ... }` 静默跳过用量上卷这个分支，现有测试
// 从未专门断言过它——上面几条测试要么显式传了 lane（812 行那条），要么根本没提到
// lane（946 行那条只是恰好没传，不是在验证这一点）。这里显式构造一个不传 lane 的
// toolContext，确认 call_agent 依然能跑完整个调用。
test("toolContext.lane 缺失时 call_agent 仍能完成，只是不上卷用量", oldRuntimeOnly("收尾批 E3：旧运行时的子 lane 写法；durable 下已由恢复批 V3 重做：tests/durable-subagent.test.ts / durable-subagent-kill9.test.ts"), async () => {
  const childProvider = await makeRealProvider();
  const child = await makeRealAgent(childProvider.id, "无 lane 的子助手");
  const parentProvider = await makeRealProvider();
  const parent = (await makeRealAgent(parentProvider.id, "无 lane 的调度员", {
    subAgentIds: [child.id],
  }));

  const tc = await makeChainToolContext(parent, [parent.id], 0);
  assert.equal(tc.lane, undefined, "前提：toolContext.lane 未设置");
  const tool = (await compileTools(tc)).find((t) => t.name === "call_agent")!;
  const result = await tool.execute(
    "tc-cg-nolane",
    { name: child.name, input: "你好" },
    () => {},
    tc,
    invocationStub,
    chordContext,
  );
  assert.match(
    JSON.stringify(result),
    /子回复:你好/,
    "lane 缺失不应导致调用失败",
  );
});

// ---- Task 10：run_skill_script ----
//
// 与 call_agent 一样，真正的风险不在本地断言而在"真的打了一次到执行服务的
// HTTP 请求"；本节起一个执行服务替身（tests/helpers/fake-sandbox.ts，协议与平台执行服务一致，
// 平台 env CF_SANDBOX_URL 指向它），并复用文件顶部已有的 fixture 聊天补全服务器
// 走一条真实的 harness accept/drive 驱动路径。

const scriptSkillZip = zipSync({
  "script-skill/SKILL.md": strToU8(
    "---\nname: script-skill\ndescription: 用于测试脚本执行的技能\n---\n技能正文\n",
  ),
  "script-skill/scripts/run.sh": strToU8("#!/bin/sh\necho hello\n"),
  "script-skill/references/note.md": strToU8("不是脚本，不应被允许执行"),
});
const scriptSkillFixture = await importSkill(ctx, "script-skill.zip", scriptSkillZip);

const { startFakeSandbox } = await import("./helpers/fake-sandbox");
const sbx = await startFakeSandbox({ token: "k", setEnv: false });
after(() => sbx.stop());
const sandboxBase = sbx.url;
/** 执行服务收到过多少个请求：证明某些失败在发请求之前就短路了 */
const sandboxHits = () => sbx.requests.length;
/** 最近一次 run_skill_script 用的 executionId：技能包写进沙箱的 .skill-runs/<executionId>/ */
const lastExecutionId = () => {
  const w = [...sbx.requests].reverse().find((r) => r.path === "/env/fs" && r.body.op === "write" && String(r.body.path).includes("/.skill-runs/"));
  return w ? /\/\.skill-runs\/([^/]+)\//.exec(String(w.body.path))?.[1] : undefined;
};

/** 平台执行服务（服务端 env）：url 为空 = 平台没开通 */
async function setWorkspaceSandbox(url: string, key?: string) {
  if (url) process.env.CF_SANDBOX_URL = url;
  else delete process.env.CF_SANDBOX_URL;
  if (key) process.env.CF_SANDBOX_TOKEN = key;
  else delete process.env.CF_SANDBOX_TOKEN;
}

/** run_skill_script 的技能权限校验（checkSkill）要求 agent.skillIds 真的包含这个
 * 技能，与顶部的 agentFixture（绑定的是另一个 skillFixture）无关，专门开一个。 */
async function makeScriptAgent(overrides: Partial<AgentConfig> = {}) {
  return await makeAgent({ skillIds: [scriptSkillFixture.id], ...overrides });
}

test("compileTools 在平台没开通执行服务时不产出 run_skill_script", async () => {
  await setWorkspaceSandbox("");
  const tc: ToolContext = {
    ...baseToolContext,
    skills: [scriptSkillFixture],
  };
  assert.equal(
    (await compileTools(tc)).find((t) => t.name === "run_skill_script"),
    undefined,
  );
});

test("compileTools 开通了执行服务但没有技能绑定时不产出 run_skill_script", async () => {
  await setWorkspaceSandbox(sandboxBase, "k");
  const tc: ToolContext = { ...baseToolContext, skills: [] };
  assert.equal(
    (await compileTools(tc)).find((t) => t.name === "run_skill_script"),
    undefined,
  );
});

test("配置齐全后产出 run_skill_script，且标记为总是需要审批", async () => {
  await setWorkspaceSandbox(sandboxBase, "k");
  const tc: ToolContext = {
    ...baseToolContext,
    skills: [scriptSkillFixture],
    approvalPolicy: new Map(),
  };
  const tool = (await compileTools(tc)).find((t) => t.name === "run_skill_script");
  assert.ok(tool, "应产出 run_skill_script");
  assert.equal(
    (await toolNeedsApproval(tc, "run_skill_script")),
    true,
    "旧架构里 run_skill_script 总是需要审批（runtime.ts:1040 perform 的 approval=true）",
  );
});

test("run_skill_script 在技能未加载时拒绝", async () => {
  await setWorkspaceSandbox(sandboxBase, "k");
  const agent = await makeScriptAgent();
  const tc: ToolContext = {
    ...baseToolContext,
    agentId: agent.id,
    skills: [scriptSkillFixture],
    activated: new Map(),
  };
  const tool = (await compileTools(tc)).find((t) => t.name === "run_skill_script")!;
  await assert.rejects(
    () =>
      tool.execute(
        "tc-rss-notloaded",
        { name: scriptSkillFixture.name, path: "scripts/run.sh", arguments: [] },
        () => {},
        tc,
        invocationStub,
        chordContext,
      ),
    /请先加载这个技能/,
  );
});

test("run_skill_script 拒绝执行 scripts/ 之外的路径", async () => {
  await setWorkspaceSandbox(sandboxBase, "k");
  const agent = await makeScriptAgent();
  const tc: ToolContext = {
    ...baseToolContext,
    agentId: agent.id,
    skills: [scriptSkillFixture],
    activated: new Map([[scriptSkillFixture.id, "已加载占位正文"]]),
  };
  const tool = (await compileTools(tc)).find((t) => t.name === "run_skill_script")!;
  await assert.rejects(
    () =>
      tool.execute(
        "tc-rss-badpath",
        { name: scriptSkillFixture.name, path: "references/note.md", arguments: [] },
        () => {},
        tc,
        invocationStub,
        chordContext,
      ),
    /只能执行 scripts\/ 下的文件/,
  );
});

// 缺口 4（Task 10 审查发现，见 task-13-brief.md）：run_skill_script 里
// `skillFile(toolContext.ctx, s.id, params.path)` 这行是纯粹的存在性预检——它先于
// checkSkill()、也先于打开沙箱、写入技能包；删掉它之后没有任何测试会
// 失败，因为此前没有一条测试用过不存在的脚本路径。这里显式验证：路径不存在时，
// 既要报中文错误，也不能真的向隔离执行服务发出请求（不能先发请求、服务端 404 之后
// 才报错——那是完全不同的失败模式，且会把不受信任的文件内容之外的东西发出去）。
test("run_skill_script 对不存在的脚本路径报错，且不向隔离执行服务发请求", async () => {
  await setWorkspaceSandbox(sandboxBase, "k");
  const agent = await makeScriptAgent();
  const tc: ToolContext = {
    ...baseToolContext,
    agentId: agent.id,
    skills: [scriptSkillFixture],
    activated: new Map([[scriptSkillFixture.id, "已加载占位正文"]]),
  };
  const tool = (await compileTools(tc)).find((t) => t.name === "run_skill_script")!;
  const hitsBefore = sandboxHits();
  await assert.rejects(
    () =>
      tool.execute(
        "tc-rss-missing",
        {
          name: scriptSkillFixture.name,
          path: "scripts/does-not-exist.sh",
          arguments: [],
        },
        () => {},
        tc,
        invocationStub,
        chordContext,
      ),
    /技能文件不存在/,
  );
  assert.equal(
    sandboxHits(),
    hitsBefore,
    "文件不存在时不应向执行服务发请求",
  );
});

test("执行服务返回非 2xx 时报错，报错文案带上真实 HTTP 状态码", async () => {
  await setWorkspaceSandbox(sandboxBase, "k");
  const agent = await makeScriptAgent();
  const tc: ToolContext = {
    ...baseToolContext,
    agentId: agent.id,
    skills: [scriptSkillFixture],
    activated: new Map([[scriptSkillFixture.id, "已加载占位正文"]]),
  };
  const tool = (await compileTools(tc)).find((t) => t.name === "run_skill_script")!;
  sbx.failNextOpen = 500;
  await assert.rejects(
    () =>
      tool.execute(
        "tc-rss-http500",
        { name: scriptSkillFixture.name, path: "scripts/run.sh", arguments: [] },
        () => {},
        tc,
        invocationStub,
        chordContext,
      ),
    /执行服务打开沙箱失败（HTTP 500）/,
  );
});

test("run_skill_script 发往执行服务的请求经过 safeFetch：未加白名单的私有地址会被拦截", async () => {
  // 这条测试专门针对"是否真的用了 safeFetch"这一约束：文件顶部的
  // PRIVATE_INTEGRATION_HOSTS 只放行了 127.0.0.1，这里故意把执行服务地址指向另一个
  // 私有地址（10.x），safeFetch 的 validateUrl 应当在真正发起连接之前就拒绝它。如果
  // 有人把 safeFetch 换成裸的全局 fetch，这条测试会变成请求真的发出去（对
  // 10.42.42.42 大概率是连接失败或挂起，而不是这句中文错误），从而失败或超时。
  await setWorkspaceSandbox("http://10.42.42.42/exec", "k");
  const agent = await makeScriptAgent();
  const tc: ToolContext = {
    ...baseToolContext,
    agentId: agent.id,
    skills: [scriptSkillFixture],
    activated: new Map([[scriptSkillFixture.id, "已加载占位正文"]]),
  };
  const tool = (await compileTools(tc)).find((t) => t.name === "run_skill_script")!;
  try {
    await assert.rejects(
      () =>
        tool.execute(
          "tc-rss-privateblock",
          { name: scriptSkillFixture.name, path: "scripts/run.sh", arguments: [] },
          () => {},
          tc,
          invocationStub,
          chordContext,
        ),
      /本地或内网/,
    );
  } finally {
    await setWorkspaceSandbox(sandboxBase, "k");
  }
});

test("run_skill_script 正常执行：技能包全部文件写进本会话沙箱的一次性目录、带平台 Token，返回脚本输出", async () => {
  await setWorkspaceSandbox(sandboxBase, "k");
  const agent = await makeScriptAgent();
  const tc: ToolContext = {
    ...baseToolContext,
    agentId: agent.id,
    skills: [scriptSkillFixture],
    activated: new Map([[scriptSkillFixture.id, "已加载占位正文"]]),
  };
  const tool = (await compileTools(tc)).find((t) => t.name === "run_skill_script")!;
  const params = {
    name: scriptSkillFixture.name,
    path: "scripts/run.sh",
    arguments: ["--flag", "value"],
  };
  const before = sbx.requests.length;
  const result = await tool.execute(
    "tc-rss-ok",
    params,
    () => {},
    tc,
    invocationStub,
    chordContext,
  );
  assert.match(JSON.stringify(result), /hello/);
  assert.match(JSON.stringify(result), /"exitCode\\": 0/);
  const sent = sbx.requests.slice(before);
  const writes = sent.filter((r) => r.path === "/env/fs" && r.body.op === "write").map((r) => String(r.body.path));
  assert.equal(writes.length, scriptSkillFixture.data.files.length, "应写入技能的全部文件，不只是被执行的那一个");
  const exec = sent.find((r) => r.path === "/env/exec")!;
  assert.match(exec.body.command, /'bash' 'scripts\/run\.sh' '--flag' 'value'/);
  assert.deepEqual(exec.body.env, { SKILL_NAME: scriptSkillFixture.name });

  // executionId 必须与 approval.ts 的 computeActionId 用同一公式、同一个
  // operationId 算出来的值完全一致——见 tools.ts 里 run_skill_script 的注释。
  const expectedId = computeActionId(
    invocationStub.operationId,
    "tc-rss-ok",
    "run_skill_script",
    params,
  );
  assert.equal(lastExecutionId(), expectedId.replace(/[^A-Za-z0-9_-]/g, "_"));
});

// ---- 真实 harness 驱动路径：run_skill_script 真的被模型调用一次 ----
//
// 与顶部纯本地 tool.execute() 断言不同，这里必须走 createHarness + lane.accept +
// lane.drive 的完整路径——Task 9 复审已经发现"Task 7/8 编译的工具从未在真实
// harness 流程里跑过"这个系统性盲区（所有测试直接调 execute()，绕过了
// AgentHarnessOptions.toolContext 的接线），且 pi-agent-core 会把 execute()
// 内部抛出的异常包装成一条 isError 的 toolResult、对话仍会继续给出最终文本——
// 所以断言不能只看"最终有没有文本回复"，必须直接检查这次工具调用对应的
// tool_finished 事件没有 isError:true。

let rssChatFixture: Server;
let rssChatFixtureBase = "";
/** 模型要执行的脚本路径（交互卡片走查 r2 第 5 条：不存在的脚本在确认之前就报错） */
let rssScriptPath = "scripts/run.sh";

before(async () => {
  rssChatFixture = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    const messages = body.messages || [];
    const hasToolResult = messages.some((m: any) => m.role === "tool");
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const chunk = (delta: any, finish: any = null) =>
      res.write(
        "data: " +
          JSON.stringify({
            id: "chatcmpl-rss",
            object: "chat.completion.chunk",
            created: 1,
            model: body.model,
            choices: [{ index: 0, delta, finish_reason: finish }],
          }) +
          "\n\n",
      );
    chunk({ role: "assistant" });
    if (!hasToolResult) {
      chunk({
        tool_calls: [
          {
            index: 0,
            id: "call_rss_1",
            type: "function",
            function: {
              name: "run_skill_script",
              arguments: JSON.stringify({
                name: "script-skill",
                path: rssScriptPath,
                arguments: [],
              }),
            },
          },
        ],
      });
      chunk({}, "tool_calls");
    } else {
      chunk({ content: "已完成脚本执行。" });
      chunk({}, "stop");
    }
    res.write(
      "data: " +
        JSON.stringify({
          id: "chatcmpl-rss",
          object: "chat.completion.chunk",
          created: 1,
          model: body.model,
          choices: [],
          usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
        }) +
        "\n\n",
    );
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => rssChatFixture.listen(0, "127.0.0.1", r));
  rssChatFixtureBase = "http://127.0.0.1:" + (rssChatFixture.address() as any).port;
});

after(async () => {
  await new Promise<void>((r) => rssChatFixture.close(() => r()));
});

test("run_skill_script 在真实 harness 驱动（accept/drive）下被模型调用一次：工具调用本身无 isError，executionId 与 actions 表落库一致", async () => {
  await setWorkspaceSandbox(sandboxBase, "k");

  realProviderCounter++;
  const provider = await addResource(
    ctx,
    "provider",
    `RSS harness fixture provider ${realProviderCounter}`,
    {
      protocol: "openai",
      baseUrl: rssChatFixtureBase + "/v1",
      model: `rss-harness-fixture-model-${realProviderCounter}`,
      contextWindow: 16000,
      inputCost: 0,
      outputCost: 0,
      cacheRetention: "short",
      supportsReasoning: false,
      supportsImages: false,
      maxRetries: 0,
    },
    "fixture-only-key",
  );
  const agent = (await makeRealAgent(provider.id, "脚本执行体_" + id("run"), {
    skillIds: [scriptSkillFixture.id],
    // autoApprove：本测试要验证的是"工具真的跑成功了"，不是审批等待流程本身
    // （审批流程已由 tests/engine-approval.test.ts 覆盖）；run_skill_script 仍然
    // 通过 approvalPolicy 登记为需要审批，只是这里选择自动批准放行。
    autoApprove: ["run_skill_script"],
  }));

  const runId = "run_rss_harness_" + id("run");
  const sessionId = "session_rss_harness_" + id("run");
  await insertRow("sessions", {
    id: sessionId,
    workspaceId,
    agentId: agent.id,
    name: "rss harness fixture",
    createdAt: now(),
    updatedAt: now(),
  });
  await insertRow("runs", {
    id: runId,
    workspaceId,
    sessionId,
    status: "running",
    mode: "live",
    snapshot: "{}",
    createdAt: now(),
  });

  const tc: ToolContext = {
    ctx,
    agentId: agent.id,
    runId,
    sessionId,
    skills: [scriptSkillFixture],
    // 预置为"已加载"：本测试只验证 run_skill_script 本身在 harness 里能否真的
    // 跑通，不重复验证 load_skill（Task 7 已覆盖）。
    activated: new Map([[scriptSkillFixture.id, "已加载占位正文"]]),
    labels: new Map(),
    approvalPolicy: new Map(),
    depth: 0,
    chain: [agent.id],
    mcpServers: [],
  };
  const tools = await compileTools(tc);
  assert.ok(
    tools.find((t) => t.name === "run_skill_script"),
    "前提：run_skill_script 应该被编译出来",
  );

  const harness = await createHarness(
    ctx,
    agent,
    sessionId,
    tools,
    async (name) => (await toolNeedsApproval(tc, name)),
    tc,
  );
  const lane = await harness.lane("main", chordContext);
  const stop = await subscribeLaneEvents(lane, ctx, runId);

  const admission = await lane.accept(
    { kind: "prompt", operationId: runId, prompt: "请执行技能里的脚本" },
    chordContext,
  );
  assert.ok(admission.ok, "accept 应成功：" + JSON.stringify(admission));
  const driven = await lane.drive(
    { operationId: runId, waitForRetry: true },
    chordContext,
  );
  await stop();
  assert.ok(driven.ok, "drive 应成功：" + JSON.stringify(driven));
  if (driven.ok) {
    assert.equal(
      driven.value.kind,
      "settled",
      "应在同步等待窗口内完成：" + JSON.stringify(driven.value),
    );
    assert.equal(
      (driven.value as any).outcome.status,
      "completed",
      "整轮运行应当成功完成：" + JSON.stringify((driven.value as any).outcome),
    );
  }

  // 核心断言：直接检查这次工具调用对应的 tool_finished 事件，而不是只看最终文本
  // 回复——pi-agent-core 会把 execute() 内部抛出的异常包装成一条 isError 的
  // toolResult，对话仍会继续给出最终文本，只看"有没有最终回复"测不出工具本身是
  // 否真的执行成功。
  const events = await eventsOfRun(runId);
  const toolFinished = events
    .map((e) => ({ type: e.type, data: JSON.parse(e.data) }))
    .find((e) => e.type === "tool_finished" && e.data.name === "run_skill_script");
  assert.ok(toolFinished, "应有一条 run_skill_script 的 tool_finished 事件");
  assert.equal(
    toolFinished!.data.isError,
    false,
    "run_skill_script 这次调用本身不应该失败：" + JSON.stringify(toolFinished),
  );
  assert.match(
    JSON.stringify(toolFinished!.data.result),
    /hello/,
    "工具结果应包含脚本在沙箱里的真实输出",
  );

  // executionId 一致性：沙箱里一次性目录用的 executionId，必须与 before_tool 审批
  // 钩子真正落库的 actions.id 完全一致——这是本任务最重要的一条断言，直接证明
  // execute() 内部用 invocation.operationId 重算的 actionId 与钩子当初算的是
  // 同一个值，而不是本文件单方面的假设。
  //
  // Task 15b 修复 P1-1 后，actions.name 落库的是人类可读标签（"执行技能脚本"），
  // 不再是内部原始工具名——createHarness 把 tc（本测试第 1787 行传入的 toolContext）
  // 的 labels 接进了审批钩子，与 server/runtime.ts 的 perform() 行为对齐（旧运行时
  // actions.name 存的同样是 label，不是原始工具名）。这里只有这一条 action 记录，
  // 直接按 runId 查，不再依赖 name 过滤条件区分内部工具名字符串。
  const [actionRow] = await actionsOfRun(runId);
  assert.ok(actionRow, "审批钩子应当为 run_skill_script 落一条 actions 记录");
  assert.equal(
    actionRow.name,
    "执行技能脚本",
    "actions.name 应为人类可读标签（P1-1），而不是内部工具名 run_skill_script",
  );
  // "completed" 而不是 "approved"——理由同 tests/engine-wiring.test.ts 里那条：
  // approved 是 autoApprove 落库时的初始状态，工具执行完要进终态。
  assert.equal(actionRow.status, "completed");
  assert.equal(actionRow.decidedBy, "auto");
  assert.equal(
    lastExecutionId(),
    actionRow.id.replace(/[^A-Za-z0-9_-]/g, "_"),
    "沙箱里用的 executionId 必须与审批钩子落库的 actionId 完全一致",
  );
});

test("run_skill_script 的脚本不存在、或在技能 scripts/ 之外：确认之前（prepareArguments）就报错，列出真有的脚本", async () => {
  await setWorkspaceSandbox(sandboxBase, "k");
  const tc: ToolContext = { ...baseToolContext, skills: [scriptSkillFixture], approvalPolicy: new Map() };
  const tool = (await compileTools(tc)).find((t) => t.name === "run_skill_script")!;
  const prep = tool.prepareArguments!;
  assert.throws(() => prep({ name: "script-skill", path: "scripts/nope.py", arguments: [] }), /技能「script-skill」里没有脚本 scripts\/nope\.py。这个技能里的脚本：scripts\/run\.sh/);
  assert.throws(() => prep({ name: "script-skill", path: "references/note.md", arguments: [] }), /references\/note\.md 不在技能「script-skill」的 scripts\/ 目录里，只能执行这个目录下的脚本。这个技能里的脚本：scripts\/run\.sh/);
  assert.throws(() => prep({ name: "script-skill", path: "scripts/../SKILL.md", arguments: [] }), /不在技能「script-skill」的 scripts\/ 目录里/);
  assert.throws(() => prep({ name: "other", path: "scripts/run.sh", arguments: [] }), /没有名为「other」的技能。可用的技能：script-skill/);
  assert.deepEqual(prep({ name: "script-skill", path: "scripts/run.sh", arguments: [] }), { name: "script-skill", path: "scripts/run.sh", arguments: [] });
});

test("run_skill_script 在真实 harness 里调用不存在的脚本：直接是错误结果，不落确认记录、不等人、不发请求", async () => {
  await setWorkspaceSandbox(sandboxBase, "k");
  realProviderCounter++;
  const provider = await addResource(
    ctx,
    "provider",
    `RSS missing fixture provider ${realProviderCounter}`,
    { protocol: "openai", baseUrl: rssChatFixtureBase + "/v1", model: `rss-missing-${realProviderCounter}`, contextWindow: 16000, inputCost: 0, outputCost: 0, cacheRetention: "short", supportsReasoning: false, supportsImages: false, maxRetries: 0 },
    "fixture-only-key",
  );
  // 需要确认（没有 autoApprove）；万一走到了确认，2 秒超时让测试失败而不是挂住
  const agent = await makeRealAgent(provider.id, "脚本缺失_" + id("run"), { skillIds: [scriptSkillFixture.id], approvalTimeoutSeconds: 2 } as Partial<AgentConfig>);
  const runId = "run_rss_missing_" + id("run");
  const sessionId = "session_rss_missing_" + id("run");
  await insertRow("sessions", { id: sessionId, workspaceId, agentId: agent.id, name: "rss missing", createdAt: now(), updatedAt: now() });
  await insertRow("runs", { id: runId, workspaceId, sessionId, status: "running", mode: "live", snapshot: "{}", createdAt: now() });
  const tc: ToolContext = {
    ctx,
    agentId: agent.id,
    runId,
    sessionId,
    skills: [scriptSkillFixture],
    activated: new Map([[scriptSkillFixture.id, "已加载占位正文"]]),
    labels: new Map(),
    approvalPolicy: new Map(),
    depth: 0,
    chain: [agent.id],
    mcpServers: [],
  };
  const tools = await compileTools(tc);
  const harness = await createHarness(ctx, agent, sessionId, tools, async (name) => await toolNeedsApproval(tc, name), tc);
  const lane = await harness.lane("main", chordContext);
  const stop = await subscribeLaneEvents(lane, ctx, runId);
  const hitsBefore = sandboxHits();
  rssScriptPath = "scripts/nope.py";
  try {
    assert.ok((await lane.accept({ kind: "prompt", operationId: runId, prompt: "执行脚本" }, chordContext)).ok);
    const driven = await lane.drive({ operationId: runId, waitForRetry: true }, chordContext);
    assert.ok(driven.ok && driven.value.kind === "settled" && (driven.value as any).outcome.status === "completed", JSON.stringify(driven));
  } finally {
    rssScriptPath = "scripts/run.sh";
    await stop();
  }
  const finished = (await eventsOfRun(runId)).map((e) => ({ type: e.type, data: JSON.parse(e.data) })).find((e) => e.type === "tool_finished" && e.data.name === "run_skill_script");
  assert.equal(finished?.data.isError, true);
  assert.match(JSON.stringify(finished?.data.result), /技能「script-skill」里没有脚本 scripts\/nope\.py。这个技能里的脚本：scripts\/run\.sh/);
  assert.deepEqual(await actionsOfRun(runId), [], "不应落确认记录（确认之前就拦下了）");
  assert.equal((await eventsOfRun(runId)).filter((e) => e.type === "approval_required").length, 0);
  assert.equal(sandboxHits(), hitsBefore);
});

// ---- Task 11：compileAllTools / MCP 动态工具编译 ----
//
// fixture MCP 服务器完全照抄 tests/integration.test.ts 里已经验证能被
// server/mcp.ts 的 connectMcp（StreamableHTTPClientTransport）正确对话的最小
// JSON-RPC over HTTP 实现：不用 @modelcontextprotocol/sdk 的 Server 类，手写
// initialize/tools/list/tools/call 三个方法的响应——connectMcp 只关心这三个方法，
// 用一个真的能被 Client.connect() 连上的 HTTP 服务器，比伪造 connectMcp 本身更贴近
// 生产行为，也顺带验证了本任务没有改动 server/mcp.ts（它仍然是被真实调用、而不是
// 被 mock 掉的那一层）。
//
// tools/list 固定返回三个工具：
//   - fixture_echo：正常回显 {message} 参数，用于大多数测试。
//   - dup_tool（两条完全独立的定义，描述不同）：只有当 enabledTools 包含
//     "dup_tool" 时才会被 filter 选中，两条都会被选中——用来在不依赖"伪造 MCP 资源
//     id 后缀相同"这种脆弱手法的前提下，稳定复现"同一个 MCP 服务器把同名工具报了
//     两遍"这种真实会发生的冲突场景（本任务对冲突处理的测试基于这个场景，理由见
//     下面冲突测试用例自己的注释）。
let mcpFixture: Server;
let mcpFixtureBase = "";
let mcpToolCalls: any[] = [];

before(async () => {
  mcpFixture = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const b = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    if (b.id == null) {
      res.writeHead(202);
      res.end();
      return;
    }
    let result: any = {};
    if (b.method === "initialize") {
      result = {
        protocolVersion: b.params?.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "fixture-mcp", version: "1.0" },
      };
    } else if (b.method === "tools/list") {
      result = {
        tools: [
          {
            name: "fixture_echo",
            description: "回显输入内容",
            inputSchema: {
              type: "object",
              properties: { message: { type: "string" } },
              required: ["message"],
            },
          },
          {
            name: "dup_tool",
            description: "重复工具定义 A",
            inputSchema: { type: "object", properties: {} },
          },
          {
            name: "dup_tool",
            description: "重复工具定义 B",
            inputSchema: { type: "object", properties: {} },
          },
        ],
      };
    } else if (b.method === "tools/call") {
      mcpToolCalls.push(b.params);
      const message = b.params?.arguments?.message;
      if (message === "__error__")
        result = {
          isError: true,
          content: [{ type: "text", text: "远端工具执行失败" }],
        };
      else if (message === "__huge__")
        result = { content: [{ type: "text", text: "x".repeat(200000) }] };
      else result = { content: [{ type: "text", text: "echo:" + message }] };
    }
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ jsonrpc: "2.0", id: b.id, result }));
  });
  await new Promise<void>((r) => mcpFixture.listen(0, "127.0.0.1", r));
  mcpFixtureBase = "http://127.0.0.1:" + (mcpFixture.address() as any).port;
});

after(async () => {
  await new Promise<void>((r) => mcpFixture.close(() => r()));
});

let mcpResourceCounter = 0;
async function makeMcpResource(
  enabledTools: string[],
  overrides: { url?: string; approval?: boolean } = {},
) {
  mcpResourceCounter++;
  return (await addResource(ctx, "mcp", `Fixture MCP ${mcpResourceCounter}`, {
    url: overrides.url ?? mcpFixtureBase + "/mcp",
    transport: "streamable-http",
    auth: "none",
    headers: {},
    tools: [],
    enabledTools,
    approval: overrides.approval ?? true,
    status: "unverified",
  }));
}

/** 捕获 console.warn 输出，测试结束后自动还原——用于断言"连接失败/名字冲突"确实
 * 记了一条可见警告，而不是静默吞掉。 */
async function captureWarnings(fn: () => Promise<void>): Promise<string[]> {
  const original = console.warn;
  const messages: string[] = [];
  console.warn = (...args: any[]) => {
    messages.push(args.map(String).join(" "));
  };
  try {
    await fn();
  } finally {
    console.warn = original;
  }
  return messages;
}

test("能把远端 MCP 工具编译进工具列表", async () => {
  const mcp = await makeMcpResource(["fixture_echo"]);
  const agent = await makeAgent({ mcpIds: [mcp.id] });
  const tc = (await makeChainToolContext(agent, [agent.id], 0, {
    skills: [],
    mcpServers: [mcp],
  }));
  const tools = await compileAllTools(tc);
  const expectedName =
    "mcp_" + mcp.id.slice(-8) + "_" + sha("fixture_echo").slice(0, 8);
  const found = tools.find((t) => t.name === expectedName);
  assert.ok(found, "远端发现的工具应按约定的哈希命名规则出现在列表里");
  assert.equal(found!.label, `${mcp.name} / fixture_echo`);
  assert.match(found!.description!, /回显输入内容/);
  assert.match(found!.description!, new RegExp(mcp.name));
});

test("MCP 连接失败时其它工具仍可用（不整体失败），且记一条可见警告", async () => {
  const mcp = (await makeMcpResource(["fixture_echo"], {
    url: "http://127.0.0.1:1/mcp", // 端口 1：本机几乎必然拒绝连接，快速失败不用等超时
  }));
  const agent = await makeAgent({ mcpIds: [mcp.id] });
  const tc = (await makeChainToolContext(agent, [agent.id], 0, {
    skills: [skillFixture],
    mcpServers: [mcp],
  }));
  const warnings = await captureWarnings(async () => {
    const tools = await compileAllTools(tc);
    assert.ok(
      tools.find((t) => t.name === "load_skill"),
      "一个 MCP 服务器连不上，不应导致内置工具也编译不出来",
    );
    assert.equal(
      tools.find((t) => t.name.startsWith("mcp_")),
      undefined,
      "连接失败的服务器不应贡献任何工具",
    );
  });
  assert.ok(
    warnings.some((w) => w.includes(mcp.name)),
    "连接失败应当记一条可见警告：" + JSON.stringify(warnings),
  );
});

// ---- Task 17c：compileAllTools 里 MCP 连接失败的 console.warn 密钥回显 ----
//
// 与 Task 17a 的 P1 修复同一类缺口在第二个出口（服务器日志，而不是 runs.error/SSE）
// 上的表现：MCP 资源配置了 bearer 密钥时（server/mcp.ts:26-28 的
// `headers.Authorization = \`Bearer ${key}\``），若远端认证失败并在响应体里把
// 收到的 Authorization 头原样回显（真实场景：pi-mcp 的 StreamableHttpTransport
// 在 401 以外的非 2xx 响应上，会把响应体前 500 字拼进
// `MCP HTTP request failed with status ${status}: ${body}` 这个异常 message——见
// node_modules/@earendil-works/pi-mcp 的 dist/transports/streamable-http.js
// describeHttpFailure；401 只报「MCP server requires authentication」不带响应体），compileAllTools 的
// catch 块此前直接 `(e instanceof Error ? e.message : String(e))` 塞进
// console.warn，未脱敏地进服务器日志。
//
// 三个子场景把同一个真实配置的 bearer 密钥分别放在响应体的开头（不带引号）/
// 中间（被双引号包裹）/结尾（不带引号，对齐真实观察到的 `...Bearer sk-XXX`
// 形态）——只用一种位置/引号形态验证的话，"检查捕获到的 console.warn 文本里没有
// 明文密钥"这条断言本身可能因为凑巧只在一种字符串形态下起作用而有盲区（这是本
// 项目已经吃过的教训：靶向篡改验证要覆盖多种写法，不只是构造的那一种）。
async function startLeakyMcpAuthServer(
  errorBodyMessage: string,
): Promise<{ base: string; close: () => Promise<void> }> {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    // 403（不是 insufficient_scope）：响应体会进异常 message
    res.writeHead(403, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: errorBodyMessage } }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + (server.address() as any).port;
  return {
    base,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

test("MCP 连接失败且错误体回显 Bearer token 时，console.warn 不应包含明文密钥（Task 17c）", async () => {
  const cases: {
    label: string;
    secret: string;
    body: (s: string) => string;
  }[] = [
    {
      label: "结尾-不带引号（对齐真实观察到的形态）",
      secret: "sk-REALMCP_SECRET_98765ZYXW",
      body: (s) =>
        `Unauthorized: invalid credentials, received Authorization: Bearer ${s}`,
    },
    {
      label: "中间-被双引号包裹",
      secret: "sk-MIDSECRET11223344",
      body: (s) =>
        `Rejected header "Authorization: Bearer ${s}" for this resource, please retry`,
    },
    {
      label: "开头-不带引号",
      secret: "sk-STARTSECRETAAAABBBBCCCC",
      body: (s) => `${s} was already used once, request denied`,
    },
  ];

  for (const c of cases) {
    const leaky = await startLeakyMcpAuthServer(c.body(c.secret));
    try {
      const mcp = (await addResource(
        ctx,
        "mcp",
        `Leaky MCP ${c.label}`,
        {
          url: leaky.base + "/mcp",
          transport: "streamable-http",
          auth: "bearer",
          headers: {},
          tools: [],
          enabledTools: ["fixture_echo"],
          approval: true,
          status: "unverified",
        },
        c.secret,
      ));
      const agent = await makeAgent({ mcpIds: [mcp.id] });
      const tc = (await makeChainToolContext(agent, [agent.id], 0, {
        skills: [],
        mcpServers: [mcp],
      }));

      const warnings = await captureWarnings(async () => {
        const tools = await compileAllTools(tc);
        assert.equal(
          tools.find((t) => t.name.startsWith("mcp_")),
          undefined,
          `[${c.label}] 连接失败的服务器不应贡献任何工具`,
        );
      });
      const joined = warnings.join("\n");

      assert.ok(
        joined.includes(mcp.name),
        `[${c.label}] 应记录一条包含服务器名的可见警告：` + joined,
      );
      assert.equal(
        joined.includes(c.secret),
        false,
        `[${c.label}] console.warn 不应包含明文密钥：` + joined,
      );
      assert.match(
        joined,
        /\[redacted\]/,
        `[${c.label}] 应能看到脱敏占位符（不能只是巧合般不包含密钥）：` + joined,
      );
    } finally {
      await leaky.close();
    }
  }
});

test("enabledTools 为空时跳过注册，压根不建立连接", async () => {
  const mcp = (await makeMcpResource([], {
    // 故意指向一个不存在的主机：如果代码误判"仍要连接"，会在这里连接失败并记警告；
    // 用它反证"根本没有尝试连接"。
    url: "http://127.0.0.1:1/mcp",
  }));
  const agent = await makeAgent({ mcpIds: [mcp.id] });
  const tc = (await makeChainToolContext(agent, [agent.id], 0, {
    skills: [],
    mcpServers: [mcp],
  }));
  const warnings = await captureWarnings(async () => {
    const tools = await compileAllTools(tc);
    assert.equal(
      tools.find((t) => t.name.startsWith("mcp_")),
      undefined,
    );
  });
  assert.equal(
    warnings.length,
    0,
    "enabledTools 为空应跳过整个连接尝试，不应有任何连接失败警告：" +
      JSON.stringify(warnings),
  );
});

test("MCP 工具名冲突时，先注册的保留、后来者丢弃并记录警告；不做自动改名", async () => {
  // 真实命名规则是 `mcp_${mid.slice(-8)}_${sha(mt.name).slice(0,8)}`，固定 21 个
  // 字符、"mcp_" 前缀 + 定长十六进制——结构上永远不可能等于任何内置工具的字面量
  // 名字（如 "load_skill"）,所以"MCP 工具撞上内置工具名"这个具体场景在真实命名
  // 规则下不可能发生（brief 里的示例伪代码假设了一种更简单、非哈希的命名方式,
  // 与本任务确认要保留的真实实现——server/runtime.ts:803 的哈希命名——不一致）。
  // 这里改用一个结构上真的会发生、且不需要伪造资源 id 的场景来验证同一段冲突处理
  // 代码：同一个 MCP 服务器的 tools/list 报告了两个同名工具（fixture 的 dup_tool，
  // 见文件顶部注释）——两者的 mid 和 mt.name 完全相同，必然计算出相同的本地工具名。
  // 冲突处理逻辑（先到先得、后来者丢弃并警告、不改名）与"MCP 工具撞上内置工具名"
  // 会走的是同一段代码（`taken` 集合从 compileTools() 的内置工具名开始播种，
  // 因此内置工具在结构上总是"先到"的那一个，永远不会被 MCP 工具顶替）。
  const mcp = await makeMcpResource(["dup_tool"]);
  const agent = await makeAgent({ mcpIds: [mcp.id] });
  const tc = (await makeChainToolContext(agent, [agent.id], 0, {
    skills: [skillFixture],
    mcpServers: [mcp],
  }));
  const expectedName =
    "mcp_" + mcp.id.slice(-8) + "_" + sha("dup_tool").slice(0, 8);
  const warnings = await captureWarnings(async () => {
    const tools = await compileAllTools(tc);
    const matches = tools.filter((t) => t.name === expectedName);
    assert.equal(matches.length, 1, "同名工具只能保留一个");
    assert.match(matches[0].description!, /重复工具定义 A/, "应保留先出现的那个定义");
    // 内置工具不受影响：load_skill 依然存在，证明"内置工具优先"在结构上成立
    // （compileAllTools 内部的 taken 集合从 compileTools(tc) 的产出开始播种）。
    assert.ok(tools.find((t) => t.name === "load_skill"));
  });
  assert.ok(
    warnings.some((w) => w.includes(expectedName)),
    "应记一条可见警告：" + JSON.stringify(warnings),
  );
});

test("调用时权限复核：agent 已不再绑定这个 MCP 服务器时拒绝（MCP 工具权限已撤销）", async () => {
  const mcp = await makeMcpResource(["fixture_echo"]);
  // 故意不把 mcp.id 放进 agent.mcpIds——模拟"编译工具列表时还绑定着，调用这一刻已经
  // 被撤销"。
  const agent = await makeAgent({ mcpIds: [] });
  const tc = (await makeChainToolContext(agent, [agent.id], 0, {
    skills: [],
    mcpServers: [mcp],
  }));
  const tools = await compileAllTools(tc);
  const expectedName =
    "mcp_" + mcp.id.slice(-8) + "_" + sha("fixture_echo").slice(0, 8);
  const tool = tools.find((t) => t.name === expectedName)!;
  assert.ok(tool, "前提：工具应该被编译出来");
  await assert.rejects(
    () =>
      tool.execute(
        "tc-mcp-1",
        { message: "hi" },
        () => {},
        tc,
        invocationStub,
        chordContext,
      ),
    /MCP 工具权限已撤销/,
  );
});

test("执行前权限复核：MCP 资源在注册之后被编辑过（updatedAt 漂移）时拒绝，要求重新发起任务", async () => {
  const mcp = await makeMcpResource(["fixture_echo"]);
  const agent = await makeAgent({ mcpIds: [mcp.id] });
  const tc = (await makeChainToolContext(agent, [agent.id], 0, {
    skills: [],
    mcpServers: [mcp],
  }));
  const tools = await compileAllTools(tc);
  const expectedName =
    "mcp_" + mcp.id.slice(-8) + "_" + sha("fixture_echo").slice(0, 8);
  const tool = tools.find((t) => t.name === expectedName)!;
  assert.ok(tool, "前提：工具应该被编译出来");

  // 直接改 updatedAt（而不是内容）：即便 enabledTools/agent.mcpIds 都没变，这个
  // MCP 资源本身被编辑过，也必须强制要求重新发起任务——不能静默复用可能已经过时的
  // 连接。
  await updateRows("assets", { id: mcp.id }, { updatedAt: mcp.updatedAt + 1000 });

  await assert.rejects(
    () =>
      tool.execute(
        "tc-mcp-2",
        { message: "hi" },
        () => {},
        tc,
        invocationStub,
        chordContext,
      ),
    /MCP 权限或配置已变更，请重新运行/,
  );
});

test("远端工具返回 isError 时，execute() 应该抛出（不能被吞掉当成功处理）", async () => {
  const mcp = await makeMcpResource(["fixture_echo"]);
  const agent = await makeAgent({ mcpIds: [mcp.id] });
  const tc = (await makeChainToolContext(agent, [agent.id], 0, {
    skills: [],
    mcpServers: [mcp],
  }));
  const tools = await compileAllTools(tc);
  const expectedName =
    "mcp_" + mcp.id.slice(-8) + "_" + sha("fixture_echo").slice(0, 8);
  const tool = tools.find((t) => t.name === expectedName)!;
  await assert.rejects(
    () =>
      tool.execute(
        "tc-mcp-3",
        { message: "__error__" },
        () => {},
        tc,
        invocationStub,
        chordContext,
      ),
    /远端工具执行失败/,
  );
});

test("超长响应被截断（120 KB，写明已截断），不原样吐回巨量文本；模型只拿 content 的文字（交互卡片 §5.7）", async () => {
  const mcp = await makeMcpResource(["fixture_echo"]);
  const agent = await makeAgent({ mcpIds: [mcp.id] });
  const tc = (await makeChainToolContext(agent, [agent.id], 0, {
    skills: [],
    mcpServers: [mcp],
  }));
  const tools = await compileAllTools(tc);
  const expectedName =
    "mcp_" + mcp.id.slice(-8) + "_" + sha("fixture_echo").slice(0, 8);
  const tool = tools.find((t) => t.name === expectedName)!;
  const r = await tool.execute(
    "tc-mcp-4",
    { message: "__huge__" },
    () => {},
    tc,
    invocationStub,
    chordContext,
  );
  const text = (r.content[0] as any).text as string;
  assert.ok(text.length < 120_200, "截到 120 KB 左右");
  assert.match(text, /结果超过 120 KB，已截断/);
});

test("approvalPolicy 里 MCP 工具的审批判定实时读取资源最新的 approval 字段（不在编译期固化）", async () => {
  const mcp = await makeMcpResource(["fixture_echo"], { approval: true });
  const agent = await makeAgent({ mcpIds: [mcp.id] });
  const tc = (await makeChainToolContext(agent, [agent.id], 0, {
    skills: [],
    mcpServers: [mcp],
  }));
  const tools = await compileAllTools(tc);
  const expectedName =
    "mcp_" + mcp.id.slice(-8) + "_" + sha("fixture_echo").slice(0, 8);
  assert.ok(tools.find((t) => t.name === expectedName), "前提：工具应该被编译出来");
  assert.equal(
    (await toolNeedsApproval(tc, expectedName)),
    true,
    "approval:true 时应判定需要审批",
  );

  await updateResource(ctx, mcp.id, mcp.name, { ...(mcp.data as any), approval: false });
  assert.equal(
    (await toolNeedsApproval(tc, expectedName)),
    false,
    "运行时把 approval 改成 false 后，同一个已编译的 approvalPolicy 判定应立即变化，" +
      "证明它不是编译期固化的静态布尔值",
  );

  await updateResource(ctx, mcp.id, mcp.name, { ...(mcp.data as any), approval: true });
  assert.equal(
    (await toolNeedsApproval(tc, expectedName)),
    true,
    "改回 true 后也应立即反映",
  );
});

// ---- 真实 harness 驱动路径：MCP 工具真的被模型调用一次 ----
//
// 与上面纯本地 tool.execute() 断言不同，这里走 createHarness + lane.accept +
// lane.drive 的完整路径，并直接检查 tool_finished 事件没有 isError:true——
// 理由与文件里 run_skill_script 的真实 harness 测试完全一致（Task 9 复审发现的
// 系统性盲区）。
//
// 顺带验证本任务给出的 MCP 连接清理方案：`tc.mcpConnections` 在 compileAllTools
// 内部被追加，真正驱动这次运行的调用方（这里就是本测试自己）在 lane.drive() 落定
// 之后、finally 块里逐个调用 close()——这是 compileAllTools/ToolContext 目前
// 唯一能提供的清理钩子，AgentHarness 本身没有"这次运行彻底结束"的生命周期钩子（见
// server/engine/tools.ts 里 ToolContext.mcpConnections 字段的注释）。

let mcpChatFixture: Server;
let mcpChatFixtureBase = "";

before(async () => {
  mcpChatFixture = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    const messages = body.messages || [];
    const hasToolResult = messages.some((m: any) => m.role === "tool");
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const chunk = (delta: any, finish: any = null) =>
      res.write(
        "data: " +
          JSON.stringify({
            id: "chatcmpl-mcp",
            object: "chat.completion.chunk",
            created: 1,
            model: body.model,
            choices: [{ index: 0, delta, finish_reason: finish }],
          }) +
          "\n\n",
      );
    chunk({ role: "assistant" });
    if (!hasToolResult) {
      const available = (body.tools || []).map((t: any) => t.function);
      const mcpToolName = available.find((t: any) =>
        t.name.startsWith("mcp_"),
      )?.name;
      chunk({
        tool_calls: [
          {
            index: 0,
            id: "call_mcp_1",
            type: "function",
            function: {
              name: mcpToolName,
              arguments: JSON.stringify({ message: "hello-from-harness" }),
            },
          },
        ],
      });
      chunk({}, "tool_calls");
    } else {
      chunk({ content: "已完成 MCP 工具调用。" });
      chunk({}, "stop");
    }
    res.write(
      "data: " +
        JSON.stringify({
          id: "chatcmpl-mcp",
          object: "chat.completion.chunk",
          created: 1,
          model: body.model,
          choices: [],
          usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
        }) +
        "\n\n",
    );
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((r) => mcpChatFixture.listen(0, "127.0.0.1", r));
  mcpChatFixtureBase =
    "http://127.0.0.1:" + (mcpChatFixture.address() as any).port;
});

after(async () => {
  await new Promise<void>((r) => mcpChatFixture.close(() => r()));
});

test("MCP 工具在真实 harness 驱动（accept/drive）下被模型调用一次：工具调用本身无 isError；调用后按方案关闭 MCP 连接", async () => {
  // approval:false——跳过审批流程本身不是本测试要验证的东西（人工审批已由
  // tests/engine-approval.test.ts 覆盖），这里只关心"MCP 工具在真实 harness 里能
  // 否真的跑通"。
  const mcp = await makeMcpResource(["fixture_echo"], { approval: false });

  realProviderCounter++;
  const provider = await addResource(
    ctx,
    "provider",
    `MCP harness fixture provider ${realProviderCounter}`,
    {
      protocol: "openai",
      baseUrl: mcpChatFixtureBase + "/v1",
      model: `mcp-harness-fixture-model-${realProviderCounter}`,
      contextWindow: 16000,
      inputCost: 0,
      outputCost: 0,
      cacheRetention: "short",
      supportsReasoning: false,
      supportsImages: false,
      maxRetries: 0,
    },
    "fixture-only-key",
  );
  const agent = (await makeRealAgent(provider.id, "MCP 工具体_" + id("run"), {
    mcpIds: [mcp.id],
  }));

  const runId = "run_mcp_harness_" + id("run");
  const sessionId = "session_mcp_harness_" + id("run");
  await insertRow("sessions", {
    id: sessionId,
    workspaceId,
    agentId: agent.id,
    name: "mcp harness fixture",
    createdAt: now(),
    updatedAt: now(),
  });
  await insertRow("runs", {
    id: runId,
    workspaceId,
    sessionId,
    status: "running",
    mode: "live",
    snapshot: "{}",
    createdAt: now(),
  });

  const tc: ToolContext = {
    ctx,
    agentId: agent.id,
    runId,
    sessionId,
    skills: [],
    activated: new Map(),
    labels: new Map(),
    approvalPolicy: new Map(),
    depth: 0,
    chain: [agent.id],
    mcpServers: [mcp],
  };
  const tools = await compileAllTools(tc);
  assert.ok(
    tools.find((t) => t.name.startsWith("mcp_")),
    "前提：MCP 工具应该被编译出来",
  );
  assert.ok(
    tc.mcpConnections && tc.mcpConnections.length === 1,
    "compileAllTools 应该把建立的连接登记进 tc.mcpConnections，供调用方后续关闭",
  );

  try {
    const harness = await createHarness(
      ctx,
      agent,
      sessionId,
      tools,
      async (name) => (await toolNeedsApproval(tc, name)),
      tc,
    );
    const lane = await harness.lane("main", chordContext);
    const stop = await subscribeLaneEvents(lane, ctx, runId);

    const admission = await lane.accept(
      { kind: "prompt", operationId: runId, prompt: "请调用 MCP 工具" },
      chordContext,
    );
    assert.ok(admission.ok, "accept 应成功：" + JSON.stringify(admission));
    const driven = await lane.drive(
      { operationId: runId, waitForRetry: true },
      chordContext,
    );
    await stop();
    assert.ok(driven.ok, "drive 应成功：" + JSON.stringify(driven));
    if (driven.ok) {
      assert.equal(driven.value.kind, "settled");
      assert.equal(
        (driven.value as any).outcome.status,
        "completed",
        "整轮运行应当成功完成：" + JSON.stringify((driven.value as any).outcome),
      );
    }

    // 核心断言：直接检查这次工具调用对应的 tool_finished 事件，不能只看最终文本
    // 回复是否存在（pi-agent-core 会把 execute() 内部抛出的异常包装成一条 isError
    // 的 toolResult，对话仍会继续给出最终文本）。
    const events = await eventsOfRun(runId);
    const toolFinished = events
      .map((e) => ({ type: e.type, data: JSON.parse(e.data) }))
      .find((e) => e.type === "tool_finished" && e.data.name.startsWith("mcp_"));
    assert.ok(toolFinished, "应有一条 MCP 工具的 tool_finished 事件");
    assert.equal(
      toolFinished!.data.isError,
      false,
      "MCP 工具这次调用本身不应该失败：" + JSON.stringify(toolFinished),
    );
    assert.match(
      JSON.stringify(toolFinished!.data.result),
      /echo:hello-from-harness/,
      "工具结果应包含远端 MCP 服务器真实返回的内容",
    );
  } finally {
    // MCP 连接清理方案：AgentHarness 没有"这次运行彻底结束"的生命周期钩子
    // （before_run_end 在运行结束之前触发，且允许通过 followUp 继续；
    // AgentHarness/AgentLane 都没有 close/dispose 方法——已用 dist 类型定义核实，
    // 见 tools.ts 里 ToolContext.mcpConnections 的注释），所以清理责任只能
    // 落在真正驱动这次运行的调用方身上：在 try/finally 里、drive() 落定之后，
    // 遍历 tc.mcpConnections 逐个关闭。这里用这次测试自己扮演"调用方"的角色，
    // 证明这条清理路径确实可行、不会抛错。
    await Promise.all((tc.mcpConnections || []).map((c) => c.close()));
  }
});

// ============================================================
// create_artifact：把模型产出的 HTML 落成资产库里的一条资产。
//
// 设计文档（docs/superpowers/specs/2026-09-23-artifacts-design.md）当初把这个工具
// 排到第二期，理由是它要改本文件而 harness 迁移正在这里做不可逆切换。切换已完成。
//
// 三条固化的判断（用户已确认）：平台工具、默认开、不需要审批。
// ============================================================

async function artifactAgentCtx(overrides: Partial<AgentConfig> = {}) {
  const a = await makeAgent({ memoryEnabled: false, memoryWrite: false, ...overrides });
  return {
    agent: a,
    tc: { ...baseToolContext, agentId: a.id } as ToolContext,
  };
}

test("create_artifact 默认装上，且不需要审批", async () => {
  const { tc } = await artifactAgentCtx();
  const names = (await compileTools(tc)).map((t) => t.name);
  assert.ok(
    names.includes("create_artifact"),
    "默认配置下必须装上 create_artifact",
  );
  assert.equal(
    (await toolNeedsApproval(tc, "create_artifact")),
    false,
    "用户已确认这个工具不需要审批——落到默认值 true 会变成每次产出都要人工点确认",
  );
  assert.equal(tc.labels.get("create_artifact"), "创建资产");
});

test("artifactEnabled 关掉后不装这个工具", async () => {
  const { tc } = await artifactAgentCtx({ artifactEnabled: false });
  assert.ok(
    !(await compileTools(tc)).map((t) => t.name).includes("create_artifact"),
    "显式关掉时不能再装",
  );
});

test("存量 Agent（data 里没有 artifactEnabled）仍然默认开", async () => {
  // 切换上线前保存的 Agent，data 里根本没有这个键。门控若写成直接取真值，
  // 这些 Agent 会静默失去工具——「默认开」就名存实亡。这条守的正是那个写法。
  const { agent, tc } = await artifactAgentCtx();
  const stripped = { ...(agent.data as AgentConfig) } as Record<string, unknown>;
  delete stripped.artifactEnabled;
  await updateRows("asset_agents", { id: ((await findRow("assets", { id: agent.id })) as any).locatorId }, { config: JSON.stringify(stripped) });
  assert.ok(
    (await compileTools(tc)).map((t) => t.name).includes("create_artifact"),
    "字段缺失必须视为开启，不能视为关闭",
  );
});

test("create_artifact 落一条 artifact 资源，并带上来源 agent/session", async () => {
  const { agent, tc } = await artifactAgentCtx();
  const tool = (await compileTools(tc)).find((t) => t.name === "create_artifact")!;
  const html = "<!doctype html><html><body><h1>转化漏斗</h1></body></html>";

  const before = (await resources(ctx, "artifact")).length;
  const out = await tool.execute(
    "call_artifact_1",
    { title: "漏斗速览", content: html, description: "本周转化漏斗" },
    () => {},
    tc,
    invocationStub,
    chordContext,
  );
  assert.match(
    out.content[0].type === "text" ? out.content[0].text : "",
    /"created": true/,
    "应把创建结果回给模型",
  );

  const list = await resources(ctx, "artifact");
  assert.equal(list.length, before + 1, "必须新增一条资产");
  const made = list.find((r) => r.name === "漏斗速览")!;
  assert.ok(made, "资产应按 title 命名");
  assert.equal(made.data.format, "html");
  assert.equal(made.data.content, html);
  assert.equal(made.data.description, "本周转化漏斗");
  assert.equal(made.data.agentId, agent.id, "必须记录产出它的 Agent");
  assert.equal(
    made.data.sessionId,
    baseToolContext.sessionId,
    "必须记录产出它的会话",
  );
});

test("create_artifact 分段写入：中途不落库，收尾才产出一条完整资产", async () => {
  // 动机：一次 tool call 的参数必须在模型的一次输出里写完，受 max_tokens 限制。
  // 长 HTML 看板会在中间被截断，而截断后的字符串仍是合法字符串、schema 照过，
  // 于是半成品被当成正式资产落库（真实发生过，资产库里留下两条不完整的页面）。
  // 分段写入按文件操作的语义解决：写若干段，最后一段才落库。
  const { tc } = await artifactAgentCtx();
  const tool = (await compileTools(tc)).find((t) => t.name === "create_artifact")!;
  const before = (await resources(ctx, "artifact")).length;
  const text = (r: any) => (r.content[0].type === "text" ? r.content[0].text : "");

  const r1 = await tool.execute(
    "call_seg_1",
    {
      title: "长看板",
      content: "<!doctype html><html><body><h1>看板</h1>",
      more: true,
    } as any,
    () => {},
    tc,
    invocationStub,
    chordContext,
  );
  const draftId = JSON.parse(text(r1)).draftId;
  assert.ok(draftId, "开头分段必须返回 draftId，否则模型无从追加");
  assert.equal(
    (await resources(ctx, "artifact")).length,
    before,
    "写到一半绝不能落库——半成品进资产库正是这次要修的问题",
  );

  // 中间这一段本身不含 <html>/<body>，不能被完整性校验拦下：校验的对象是拼接
  // 后的最终内容，不是每一个片段。
  await tool.execute(
    "call_seg_2",
    { draftId, content: "<table><tr><td>1</td></tr></table>", more: true } as any,
    () => {},
    tc,
    invocationStub,
    chordContext,
  );
  assert.equal(
    (await resources(ctx, "artifact")).length,
    before,
    "追加阶段同样不得落库",
  );

  await tool.execute(
    "call_seg_3",
    { draftId, content: "</body></html>" } as any,
    () => {},
    tc,
    invocationStub,
    chordContext,
  );
  const list = await resources(ctx, "artifact");
  assert.equal(list.length, before + 1, "收尾后必须恰好新增一条，不是三条");
  const made = list.find((r) => r.name === "长看板")!;
  assert.equal(
    made.data.content,
    "<!doctype html><html><body><h1>看板</h1><table><tr><td>1</td></tr></table></body></html>",
    "落库内容必须是各段按顺序拼接的结果",
  );
});

test("create_artifact 分段写入：draftId 不存在时明确报错", async () => {
  // 模型可能在新一次运行里沿用上一次的 draftId，或者干脆编一个。错误文案要告诉
  // 它正确做法（重新从第一段开始），而不是只报一句技术错误。
  const { tc } = await artifactAgentCtx();
  const tool = (await compileTools(tc)).find((t) => t.name === "create_artifact")!;
  await assert.rejects(
    () =>
      tool.execute(
        "call_seg_missing",
        { draftId: "draft_not_exist", content: "</body></html>" } as any,
        () => {},
        tc,
        invocationStub,
        chordContext,
      ),
    /草稿|draft/,
    "draftId 找不到时必须报错，不能静默新建一条只含收尾片段的资产",
  );
});

test("create_artifact 拒绝不像 HTML 文档的内容", async () => {
  // 防的是模型把一段普通文字/代码片段当成 artifact 存进资产库。资产库是给人看的
  // 成品页面，不是草稿箱。
  const { tc } = await artifactAgentCtx();
  const tool = (await compileTools(tc)).find((t) => t.name === "create_artifact")!;
  // 框架靠捕获异常把失败转成模型看得见的错误结果——AgentToolResult 这个接口本身
  // 没有 isError 字段（pi-agent-core types.d.ts:317），所以这里断言的是抛出。
  await assert.rejects(
    () =>
      tool.execute(
        "call_artifact_bad",
        { title: "不是页面", content: "这只是一段说明文字，没有任何 HTML 结构。" },
        () => {},
        tc,
        invocationStub,
        chordContext,
      ),
    /HTML/,
    "非 HTML 文档必须被拒绝，且错误里要说清原因",
  );
  assert.ok(
    !(await resources(ctx, "artifact")).some((r) => r.name === "不是页面"),
    "被拒绝时不能留下半条资产",
  );
});

test("create_artifact 的说明必须写明什么时候不要用它", async () => {
  // 隔壁 run_skill_script 的教训：描述只说「能做什么」时，模型会把「这个脚本
  // 是干什么的」当成「请执行它」。产出类工具同理——用户只是让它解释一段 HTML
  // 时不该在资产库里留下记录。这条断言守的是那句负面约束别在重构里被删掉。
  const { tc } = await artifactAgentCtx();
  const tool = (await compileTools(tc)).find((t) => t.name === "create_artifact")!;
  assert.match(
    tool.description,
    /不要|不得|不用/,
    "描述里必须含有明确的『什么时候不要调用』",
  );
});

// ============================================================
// 限制 B / D：call_agent 的子运行此前 mcpServers 写死为 []、childToolContext 不带
// lane。前者让子 Agent 静默失去全部 MCP 工具（没有任何报错，工具在它眼里根本
// 不存在）；后者让孙运行的用量在子运行那一层就断了，顶层只看得到第一层的用量。
// ============================================================

test("call_agent 的子 Agent 能用自己绑定的 MCP 工具（限制 B）", oldRuntimeOnly("收尾批 E3：旧运行时的子 lane 写法；durable 下已由恢复批 V3 重做：tests/durable-subagent.test.ts / durable-subagent-kill9.test.ts"), async () => {
  const mcp = await makeMcpResource(["fixture_echo"], { approval: false });
  const childProvider = await makeRealProvider();
  toolCallOnFirstTurn.set(childProvider.data.model, {
    pick: (names) => names.find((n) => n.startsWith("mcp_")),
    args: { message: "来自子 Agent" },
  });
  const child = (await makeRealAgent(childProvider.id, "MCP子_" + id("run"), {
    mcpIds: [mcp.id],
  }));
  const parent = (await makeRealAgent((await makeRealProvider()).id, "MCP父_" + id("run"), {
    subAgentIds: [child.id],
  }));
  const tc = await makeChainToolContext(parent, [parent.id], 0);
  const tool = (await compileTools(tc)).find((t) => t.name === "call_agent")!;
  const before = mcpToolCalls.length;
  await tool.execute(
    "tc-cg-mcp",
    { name: child.name, input: "用 MCP 回显一下" },
    () => {},
    tc,
    invocationStub,
    chordContext,
  );
  const calls = mcpToolCalls.slice(before);
  assert.equal(calls.length, 1, "子 Agent 应当真的调用了一次 MCP 工具");
  assert.equal(calls[0].arguments.message, "来自子 Agent");
  // 原先是 runs JOIN sessions ON agentId：先取子 Agent 的会话，再取挂在其下的运行
  const childRun = (await findRows("runs", { parentRunId: tc.runId }))[0];
  assert.equal(childRun.status, "completed");
  assert.equal(childRun.toolCalls, 1);
});

test("三层委派 A→B→C 时孙运行的用量一路上卷到顶层（限制 D）", oldRuntimeOnly("收尾批 E3：旧运行时的子 lane 写法；durable 下已由恢复批 V3 重做：tests/durable-subagent.test.ts / durable-subagent-kill9.test.ts"), async () => {
  const providerC = await makeRealProvider();
  const c = await makeRealAgent(providerC.id, "孙_" + id("run"));
  const providerB = await makeRealProvider();
  toolCallOnFirstTurn.set(providerB.data.model, {
    pick: (names) => names.find((n) => n === "call_agent"),
    args: { name: c.name, input: "孙任务" },
  });
  const b = (await makeRealAgent(providerB.id, "子_" + id("run"), {
    subAgentIds: [c.id],
  }));
  const a = (await makeRealAgent((await makeRealProvider()).id, "父_" + id("run"), {
    subAgentIds: [b.id],
  }));
  const aTc = await makeChainToolContext(a, [a.id], 0);
  const aLane = await (await createHarness(ctx, a, aTc.sessionId)).lane(
    "main",
    chordContext,
  );
  const tc: ToolContext = { ...aTc, lane: aLane };
  const tool = (await compileTools(tc)).find((t) => t.name === "call_agent")!;
  await tool.execute(
    "tc-cg-nested",
    { name: b.name, input: "子任务" },
    () => {},
    tc,
    invocationStub,
    chordContext,
  );
  // fixture 每次模型往返固定报 7/3。B 跑了两轮（发 call_agent、拿结果后作答），
  // C 跑一轮：B 自己 14/6，加上 C 的 7/3 才是 21/9。缺了上卷就停在 14/6。
  const stats = await (
    await openSessionStore(ctx, aTc.sessionId)
  ).getStats(chordContext);
  assert.deepEqual(
    { input: stats.usage.input, output: stats.usage.output },
    { input: 21, output: 9 },
  );
});

// ============================================================
// 限制 C：子运行的事件此前完全没人订阅。直接后果不止"看不见子 Agent 在做什么"：
// approval_required 只发在子 runId 上，而前端只订阅顶层 runId，子运行里任何需要
// 审批的工具都会干等到超时被拒；tool_end 负责把 actions 行推进到终态，也没人触发。
// ============================================================

async function waitForEvent(runId: string, type: string) {
  for (let n = 0; n < 300; n++) {
    const [row] = await findRows("events", { runId, type }, { id: "ASC" });
    if (row) return { ...row, data: JSON.parse(row.data) };
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail(`等不到 ${runId} 上的 ${type} 事件`);
}

test("子运行的审批出现在顶层运行的事件流上，批准后子 Agent 继续执行（限制 C）", oldRuntimeOnly("收尾批 E3：旧运行时的子 lane 写法；durable 下已由恢复批 V3 重做：tests/durable-subagent.test.ts / durable-subagent-kill9.test.ts"), async () => {
  const mcp = await makeMcpResource(["fixture_echo"], { approval: true });
  const childProvider = await makeRealProvider();
  toolCallOnFirstTurn.set(childProvider.data.model, {
    pick: (names) => names.find((n) => n.startsWith("mcp_")),
    args: { message: "要审批的调用" },
  });
  // 审批超时调短：修复前审批永远到不了人手里，不调短的话失败路径要干等 300 秒。
  const child = (await makeRealAgent(childProvider.id, "审批子_" + id("run"), {
    mcpIds: [mcp.id],
    approvalTimeoutSeconds: 4,
  }));
  const parent = (await makeRealAgent((await makeRealProvider()).id, "审批父_" + id("run"), {
    subAgentIds: [child.id],
  }));
  const tc = await makeChainToolContext(parent, [parent.id], 0);
  const tool = (await compileTools(tc)).find((t) => t.name === "call_agent")!;
  const before = mcpToolCalls.length;
  const running = tool.execute(
    "tc-cg-approval",
    { name: child.name, input: "需要审批" },
    () => {},
    tc,
    invocationStub,
    chordContext,
  );

  const required = await waitForEvent(tc.runId, "approval_required");
  assert.ok(required.data.name.includes(child.name), "审批卡片应注明是哪个子 Agent");
  assert.equal(mcpToolCalls.length, before, "批准之前不应执行");
  await decideApproval(ctx, required.data.actionId, true);
  await running;

  assert.equal(mcpToolCalls.length - before, 1, "批准后子 Agent 应真的调用了 MCP 工具");
  await waitForEvent(tc.runId, "approval_decided");
  const action = (await actionById(required.data.actionId)) as any;
  assert.equal(action.status, "completed", "执行完的动作应推进到终态，而不是停在 approved");
});

test("子运行的工具调用转发到顶层，文本与消息不转发（限制 C）", oldRuntimeOnly("收尾批 E3：旧运行时的子 lane 写法；durable 下已由恢复批 V3 重做：tests/durable-subagent.test.ts / durable-subagent-kill9.test.ts"), async () => {
  const mcp = await makeMcpResource(["fixture_echo"], { approval: false });
  const childProvider = await makeRealProvider();
  toolCallOnFirstTurn.set(childProvider.data.model, {
    pick: (names) => names.find((n) => n.startsWith("mcp_")),
    args: { message: "可见性" },
  });
  const child = (await makeRealAgent(childProvider.id, "可见子_" + id("run"), {
    mcpIds: [mcp.id],
  }));
  const parent = (await makeRealAgent((await makeRealProvider()).id, "可见父_" + id("run"), {
    subAgentIds: [child.id],
  }));
  const tc = await makeChainToolContext(parent, [parent.id], 0);
  const tool = (await compileTools(tc)).find((t) => t.name === "call_agent")!;
  await tool.execute(
    "tc-cg-visible",
    { name: child.name, input: "看得见吗" },
    () => {},
    tc,
    invocationStub,
    chordContext,
  );
  const types = async (runId: string) =>
    (
      await eventsOfRun(runId)
    ).map((e) => ({ type: e.type, data: JSON.parse(e.data) }));

  const onParent = await types(tc.runId);
  const started = onParent.filter((e) => e.type === "tool_started");
  assert.equal(started.length, 1, "子 Agent 的工具调用应出现在顶层");
  assert.ok(started[0].data.name.includes(child.name), "标签应注明是哪个子 Agent");
  assert.ok(onParent.some((e) => e.type === "tool_finished"));
  for (const t of ["text_delta", "message_saved", "assistant_started"])
    assert.ok(
      !onParent.some((e) => e.type === t),
      `子 Agent 的 ${t} 不能混进父运行的事件流`,
    );

  const started2 = onParent.find((e) => e.type === "subagent_started");
  assert.ok(started2, "父运行应收到 subagent_started，带上子 runId");
  const onChild = (await types(started2!.data.runId)).map((e) => e.type);
  for (const t of ["tool_started", "tool_finished", "message_saved"])
    assert.ok(onChild.includes(t), `子运行自己的 ${t} 应记在子 runId 下`);
});
