/**
 * Phase 9：开启 sandboxTools 的 Agent 拿到 harness 内置 bash / read / write / edit 工具，
 * 技能包同步进沙箱并由 loadSkills 加载（server/engine/sandbox.ts + tools.ts）。
 * 沙箱后端是 sandbox/local-executor（进程内起）。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import { zipSync, strToU8 } from "fflate";
import { setupTestDb, teardownTestDb, seedWorkspace, seedUser, insertRow, updateRows } from "./helpers/db.ts";

await setupTestDb("sandbox-tools");
after(async () => {
  await teardownTestDb();
});
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";

const { addResource, encrypt, now } = await import("../server/store");
const { importSkill } = await import("../server/skills");
const { compileTools, toolNeedsApproval, childToolContextFor } = await import("../server/engine/tools");
const { prepareSandbox, sandboxSettingsFor, _setE2bBackendForTests, _resetE2bPoolsForTests } = await import("../server/engine/sandbox");
const { fakeE2bBackend } = await import("./helpers/fake-e2b");
const { buildSystemPrompt } = await import("../server/runtime");
const { createLocalExecutor } = await import("../sandbox/local-executor/server.mjs");
const { BACKGROUND_CONTEXT } = await import("@earendil-works/pi-agent-core");
import type { Context } from "../server/store";
import type { AgentConfig } from "../shared/types";
import type { ToolContext } from "../server/engine/tools";
import type { AgentHarnessToolInvocation } from "@earendil-works/pi-agent-core";

const workspaceId = "ws_sandbox_tools";
await seedWorkspace({ workspaceId, name: "Sandbox Tools", member: false });
await seedUser("u_sbx");
await insertRow("memberships", { workspaceId, userId: "u_sbx", role: "owner" });
const ctx: Context = { workspaceId, userId: "u_sbx", role: "owner" };

const skillZip = zipSync({
  "sbx-skill/SKILL.md": strToU8("---\nname: sbx-skill\ndescription: 沙箱技能\n---\n技能正文：sbx-body\n"),
  "sbx-skill/references/a.md": strToU8("参考资料 A"),
  "sbx-skill/scripts/run.sh": strToU8("echo from-skill\n"),
});
const skill = await importSkill(ctx, "sbx-skill.zip", skillZip);

async function makeAgent(overrides: Partial<AgentConfig> = {}) {
  const cfg = {
    description: "",
    prompt: "你是测试助手",
    color: "blue",
    providerId: "demo",
    model: "",
    skillIds: [skill.id],
    toolIds: [],
    mcpIds: [],
    memoryEnabled: false,
    memoryWrite: false,
    artifactEnabled: false,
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
    sandboxTools: true,
    status: "ready",
    ...overrides,
  } as AgentConfig;
  return await addResource(ctx, "agent", "沙箱 Agent", cfg);
}
const sandboxAgent = await makeAgent();
const plainAgent = await makeAgent({ sandboxTools: false });
const sessionId = "session_sbx";
await insertRow("sessions", { id: sessionId, workspaceId, agentId: sandboxAgent.id, name: "s", createdAt: now(), updatedAt: now() });
await insertRow("runs", { id: "run_sbx", workspaceId, sessionId, status: "running", mode: "live", snapshot: "{}", createdAt: now() });

const rootDir = mkdtempSync(join(tmpdir(), "kumi-sbx-tools-"));
const executor: Server = createLocalExecutor({ rootDir, authToken: "tok" });
await new Promise<void>((r) => executor.listen(0, "127.0.0.1", r));
const executorUrl = `http://127.0.0.1:${(executor.address() as { port: number }).port}/`;
after(() => new Promise<void>((r) => executor.close(() => r())));

async function setWorkspaceSandbox(url: string, key?: string) {
  await updateRows("workspaces", { id: workspaceId }, { settings: JSON.stringify({ sandboxUrl: url }) });
  await updateRows("workspaces", { id: workspaceId }, { secret: key ? encrypt(key) : null });
}
const tcFor = (agentId: string): ToolContext => ({
  ctx,
  agentId,
  runId: "run_sbx",
  sessionId,
  skills: [skill as any],
  activated: new Map(),
  labels: new Map(),
  approvalPolicy: new Map(),
  idempotent: new Map(),
  depth: 0,
  chain: [agentId],
  mcpServers: [],
  mcpConnections: [],
});
const invocation: AgentHarnessToolInvocation = {
  invocationId: "inv",
  operationId: "run_sbx",
  turnId: "turn",
  getMemo: async () => undefined,
  setMemo: async () => {},
};

test("compileTools：开启 sandboxTools 且配置了执行服务时产出 bash/read/write/edit；默认都免确认（只作用于隔离的沙箱，K-08）", async () => {
  await setWorkspaceSandbox(executorUrl, "tok");
  const tc = tcFor(sandboxAgent.id);
  const names = (await compileTools(tc)).map((t) => t.name);
  for (const n of ["bash", "read", "write", "edit"]) assert.ok(names.includes(n), `缺少 ${n}`);
  for (const n of ["bash", "write", "edit", "read"]) assert.equal(await toolNeedsApproval(tc, n), false, n);
  assert.equal(tc.labels.get("bash"), "执行命令");
  assert.equal(tc.idempotent?.get("read"), true);
  assert.equal(tc.idempotent?.get("bash"), false);
});

test("K-08：Agent 打开「沙箱里的操作也要确认」（sandboxConfirm）时 bash/write/edit 要确认、read 仍免；运行中改设置下一次调用就生效", async () => {
  await setWorkspaceSandbox(executorUrl, "tok");
  const strict = await makeAgent({ sandboxConfirm: true } as Partial<AgentConfig>);
  const tc = tcFor(strict.id);
  await compileTools(tc);
  for (const n of ["bash", "write", "edit"]) assert.equal(await toolNeedsApproval(tc, n), true, n);
  assert.equal(await toolNeedsApproval(tc, "read"), false);
  const { updateResource } = await import("../server/store");
  await updateResource(ctx, strict.id, strict.name, { ...strict.data, sandboxConfirm: false });
  assert.equal(await toolNeedsApproval(tc, "bash"), false, "按 Agent 最新配置判定");
});

test("compileTools：未开启 sandboxTools，或没配执行服务，都不产出内置工具", async () => {
  await setWorkspaceSandbox(executorUrl, "tok");
  const plain = (await compileTools(tcFor(plainAgent.id))).map((t) => t.name);
  assert.ok(!plain.some((n) => ["bash", "read", "write", "edit"].includes(n)));
  await setWorkspaceSandbox("");
  const noUrl = (await compileTools(tcFor(sandboxAgent.id))).map((t) => t.name);
  assert.ok(!noUrl.some((n) => ["bash", "read", "write", "edit"].includes(n)));
});

test("prepareSandbox：打开沙箱、同步技能包、loadSkills 得到真实 filePath；系统提示词用真实位置", async () => {
  await setWorkspaceSandbox(executorUrl, "tok");
  const settings = await sandboxSettingsFor(ctx);
  assert.ok(settings && settings.mode === "external" && settings.url === executorUrl && settings.token === "tok");
  const setup = await prepareSandbox(ctx, sessionId, [skill as any]);
  assert.ok("env" in setup, "应成功打开沙箱：" + JSON.stringify(setup));
  try {
    assert.equal(setup.skills.length, 1);
    assert.equal(setup.skills[0].name, "sbx-skill");
    assert.equal(setup.skills[0].filePath, `${setup.env.cwd}/skills/sbx-skill/SKILL.md`);
    assert.match(setup.skills[0].content, /sbx-body/);
    const ref = await setup.env.readTextFile(`${setup.env.cwd}/skills/sbx-skill/references/a.md`, BACKGROUND_CONTEXT);
    assert.ok(ref.ok && ref.value === "参考资料 A");
    const prompt = buildSystemPrompt(sandboxAgent.data as AgentConfig, [skill as any], [], [], setup.skills);
    assert.ok(prompt.includes(`<location>${setup.env.cwd}/skills/sbx-skill/SKILL.md</location>`), prompt);
    assert.match(prompt, /read/);
    assert.doesNotMatch(prompt, /load_skill\(name\)/);
  } finally {
    await setup.env.close();
  }
});

test("内置工具在真实沙箱上执行：write → read 回读，bash 输出命令结果；工具结果里是沙箱路径", async () => {
  await setWorkspaceSandbox(executorUrl, "tok");
  const tc = tcFor(sandboxAgent.id);
  const setup = await prepareSandbox(ctx, sessionId, []);
  assert.ok("env" in setup);
  tc.env = setup.env;
  try {
    const tools = await compileTools(tc);
    const by = (n: string) => tools.find((t) => t.name === n)!;
    const w = await by("write").execute("c1", { path: "hello.txt", content: "你好，沙箱" }, () => {}, tc, invocation, BACKGROUND_CONTEXT);
    assert.ok(!(w as any).isError, JSON.stringify(w));
    const r = await by("read").execute("c2", { path: "hello.txt" }, () => {}, tc, invocation, BACKGROUND_CONTEXT);
    assert.match(JSON.stringify(r.content), /你好，沙箱/);
    const b = await by("bash").execute("c3", { command: "echo from-bash; pwd" }, () => {}, tc, invocation, BACKGROUND_CONTEXT);
    const text = (b.content as any[]).map((c) => c.text ?? "").join("");
    assert.match(text, /from-bash/);
    assert.match(text, /sbx/); // cwd 是 <root>/<workspaceId>/<sessionId>
  } finally {
    await setup.env.close();
  }
});

test("沙箱不可用（tc.env 缺失）时内置工具返回 isError 结果，不抛错", async () => {
  await setWorkspaceSandbox(executorUrl, "tok");
  const tc = tcFor(sandboxAgent.id);
  const tools = await compileTools(tc);
  const b = await tools.find((t) => t.name === "bash")!.execute("c4", { command: "echo hi" }, () => {}, tc, invocation, BACKGROUND_CONTEXT);
  assert.equal((b as any).isError, true);
  assert.match(JSON.stringify(b.content), /沙箱/);
});

test("prepareSandbox：执行服务不可达时返回 error 而不是抛出", async () => {
  await setWorkspaceSandbox("http://127.0.0.1:9/", "tok");
  const setup = await prepareSandbox(ctx, sessionId, [skill as any]);
  assert.ok("error" in setup);
  assert.match(setup.error, /执行服务|沙箱/);
});

test("终审 I4：委派给子 Agent 时，子工具上下文继承父运行打开的沙箱 env（同一会话的沙箱）", async () => {
  await setWorkspaceSandbox(executorUrl, "tok");
  const parent = tcFor(sandboxAgent.id);
  const setup = await prepareSandbox(ctx, sessionId, []);
  assert.ok("env" in setup);
  parent.env = setup.env;
  try {
    const subTc = tcFor(sandboxAgent.id);
    const child = childToolContextFor(parent, subTc, { childRunId: "run_child", targetId: sandboxAgent.id });
    assert.equal(child.env, setup.env);
    assert.equal(child.runId, "run_child");
    assert.equal(child.depth, parent.depth + 1);
    assert.deepEqual(child.chain, [sandboxAgent.id, sandboxAgent.id]);
  } finally {
    await setup.env.close();
  }
});

// ---- 内置 E2B 模式 ----
async function setWorkspaceE2b(apiKey = "e2b-key", template = "base") {
  await updateRows("workspaces", { id: workspaceId }, { settings: JSON.stringify({ sandboxMode: "e2b", e2bTemplate: template }) });
  await updateRows("workspaces", { id: workspaceId }, { secret: apiKey ? encrypt(apiKey) : null });
}

test("E2B 模式：sandboxSettingsFor 给出 mode=e2b + apiKey + template；prepareSandbox 用 e2b SDK 开沙箱并同步技能", async () => {
  await setWorkspaceE2b("e2b-key", "my-template");
  const backend = fakeE2bBackend();
  _setE2bBackendForTests(() => backend);
  try {
    const settings = await sandboxSettingsFor(ctx);
    assert.deepEqual(settings, { mode: "e2b", apiKey: "e2b-key", template: "my-template" });
    const setup = await prepareSandbox(ctx, sessionId, [skill as any]);
    assert.ok("env" in setup, JSON.stringify(setup));
    assert.equal(setup.env.cwd, "/home/user");
    assert.equal(setup.skills[0]?.filePath, "/home/user/skills/sbx-skill/SKILL.md");
    assert.equal(backend.created.length, 1);
    // 同一会话再准备一次：复用同一个沙箱
    const again = await prepareSandbox(ctx, sessionId, []);
    assert.ok("env" in again);
    assert.equal(backend.created.length, 1, "同一会话复用沙箱");
    await setup.env.close();
  } finally {
    _setE2bBackendForTests(undefined);
    await _resetE2bPoolsForTests();
  }
});

test("E2B 模式：没有执行服务 URL 也编译出 bash/read/write/edit 与 run_skill_script；run_skill_script 直接在沙箱里跑脚本", async () => {
  await setWorkspaceE2b();
  const backend = fakeE2bBackend();
  _setE2bBackendForTests(() => backend);
  try {
    const tc = tcFor(sandboxAgent.id);
    const tools = await compileTools(tc);
    const names = tools.map((t) => t.name);
    for (const n of ["bash", "read", "write", "edit", "run_skill_script"]) assert.ok(names.includes(n), `缺少 ${n}：${names.join(",")}`);
    tc.activated.set(skill.id, "loaded");
    const r = await tools.find((t) => t.name === "run_skill_script")!.execute("c1", { name: "sbx-skill", path: "scripts/run.sh", arguments: ["甲 乙"] }, () => {}, tc, invocation, BACKGROUND_CONTEXT);
    const text = (r.content as any[]).map((c) => c.text ?? "").join("");
    assert.match(text, /from-skill/, text);
    assert.match(text, /"exitCode": 0/);
    assert.equal(backend.created.length, 1, "run_skill_script 用的是本会话的 E2B 沙箱");
  } finally {
    _setE2bBackendForTests(undefined);
    await _resetE2bPoolsForTests();
  }
});

test("E2B 模式：没填 API Key 时视为未配置执行服务（不编译沙箱工具）", async () => {
  await setWorkspaceE2b("");
  assert.equal(await sandboxSettingsFor(ctx), undefined);
  const names = (await compileTools(tcFor(sandboxAgent.id))).map((t) => t.name);
  assert.ok(!names.includes("bash") && !names.includes("run_skill_script"));
});

test("Cloudflare 模式（平台内置）：桥接 Worker 地址 / Token / 预览域名来自服务端 env，工作空间只选模式；平台没配时视为未配置，工作空间里存的旧地址与密钥不再使用", async () => {
  const { parseSandboxSettings } = await import("../server/engine/sandbox");
  const saved = { ...process.env };
  try {
    Object.assign(process.env, { CF_SANDBOX_URL: "https://sbx.example.workers.dev/", CF_SANDBOX_TOKEN: "cf-token", CF_SANDBOX_PREVIEW_DOMAIN: "Preview.Example.com" });
    assert.deepEqual(parseSandboxSettings(JSON.stringify({ sandboxMode: "cloudflare", sandboxUrl: "https://old.example.com/" }), "old-secret"), {
      mode: "external",
      provider: "cloudflare",
      url: "https://sbx.example.workers.dev/",
      token: "cf-token",
      previewDomain: "preview.example.com",
    });
    delete process.env.CF_SANDBOX_TOKEN;
    assert.equal(parseSandboxSettings(JSON.stringify({ sandboxMode: "cloudflare", sandboxUrl: "https://old.example.com/" }), "old-secret"), undefined);
  } finally {
    for (const k of ["CF_SANDBOX_URL", "CF_SANDBOX_TOKEN", "CF_SANDBOX_PREVIEW_DOMAIN"]) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  }
});

test("K-22：平台配置了 Cloudflare 执行服务时，没设置过执行服务的工作空间默认用它（开箱即用）；自带 E2B / 自建照常优先", async () => {
  const { parseSandboxSettings } = await import("../server/engine/sandbox");
  const saved = { ...process.env };
  try {
    Object.assign(process.env, { CF_SANDBOX_URL: "https://sbx.example.workers.dev/", CF_SANDBOX_TOKEN: "cf-token" });
    const hosted = { mode: "external", provider: "cloudflare", url: "https://sbx.example.workers.dev/", token: "cf-token" };
    assert.deepEqual(parseSandboxSettings("{}", undefined), hosted, "新工作空间");
    assert.deepEqual(parseSandboxSettings(null, undefined), hosted);
    assert.deepEqual(parseSandboxSettings(JSON.stringify({ sandboxMode: "external", sandboxUrl: "" }), undefined), hosted, "选过自建但没填地址：同样回落到平台托管");
    assert.deepEqual(parseSandboxSettings(JSON.stringify({ sandboxMode: "external", sandboxUrl: "https://mine.example.com/" }), "tok"), { mode: "external", url: "https://mine.example.com/", token: "tok" });
    assert.equal((parseSandboxSettings(JSON.stringify({ sandboxMode: "e2b" }), "e2b-key") as any).mode, "e2b");
    for (const k of ["CF_SANDBOX_URL", "CF_SANDBOX_TOKEN"]) delete process.env[k];
    assert.equal(parseSandboxSettings("{}", undefined), undefined, "平台没配置时仍是未配置");
  } finally {
    for (const k of ["CF_SANDBOX_URL", "CF_SANDBOX_TOKEN", "CF_SANDBOX_PREVIEW_DOMAIN"]) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  }
});
