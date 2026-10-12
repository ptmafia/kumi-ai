/**
 * Phase 9：开启 sandboxTools 的 Agent 拿到 harness 内置 bash / read / write / edit 工具，
 * 技能包同步进沙箱并由 loadSkills 加载（server/engine/sandbox.ts + tools.ts）。
 * 沙箱后端是平台执行服务的测试替身（tests/helpers/fake-sandbox.ts，进程内起，协议与 sandbox/cloudflare-executor 一致）。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { zipSync, strToU8 } from "fflate";
import { setupTestDb, teardownTestDb, seedWorkspace, seedUser, insertRow } from "./helpers/db.ts";

await setupTestDb("sandbox-tools");
after(async () => {
  await teardownTestDb();
});
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";

const { addResource, now } = await import("../server/store");
const { importSkill } = await import("../server/skills");
const { compileTools, toolNeedsApproval, childToolContextFor } = await import("../server/engine/tools");
const { prepareSandbox, platformSandbox } = await import("../server/engine/sandbox");
const { startFakeSandbox } = await import("./helpers/fake-sandbox");
const { buildSystemPrompt } = await import("../server/runtime");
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

const sbx = await startFakeSandbox({ token: "tok" });
after(() => sbx.stop());
const executorUrl = sbx.url;

/** 平台执行服务（服务端 env）：url 为空 = 平台没开通 */
async function setWorkspaceSandbox(url: string, key?: string) {
  if (url) process.env.CF_SANDBOX_URL = url;
  else delete process.env.CF_SANDBOX_URL;
  if (key) process.env.CF_SANDBOX_TOKEN = key;
  else delete process.env.CF_SANDBOX_TOKEN;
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

test("compileTools：未开启 sandboxTools，或平台没开通执行服务，都不产出内置工具", async () => {
  await setWorkspaceSandbox(executorUrl, "tok");
  const plain = (await compileTools(tcFor(plainAgent.id))).map((t) => t.name);
  assert.ok(!plain.some((n) => ["bash", "read", "write", "edit"].includes(n)));
  await setWorkspaceSandbox("");
  const noUrl = (await compileTools(tcFor(sandboxAgent.id))).map((t) => t.name);
  assert.ok(!noUrl.some((n) => ["bash", "read", "write", "edit"].includes(n)));
});

test("prepareSandbox：打开沙箱、同步技能包、loadSkills 得到真实 filePath；系统提示词用真实位置", async () => {
  await setWorkspaceSandbox(executorUrl, "tok");
  const settings = platformSandbox();
  assert.ok(settings && settings.url === executorUrl && settings.token === "tok");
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
    assert.match(text, /^\/workspace$/m, "命令在沙箱工作目录 /workspace 里跑");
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

test("同一会话再准备一次复用同一个沙箱（按 workspaceId/sessionId）；技能在 /workspace/skills 下", async () => {
  await setWorkspaceSandbox(executorUrl, "tok");
  const before = sbx.roots.size;
  const setup = await prepareSandbox(ctx, "session_reuse", [skill as any]);
  assert.ok("env" in setup, JSON.stringify(setup));
  assert.equal(setup.env.cwd, "/workspace");
  assert.equal(setup.skills[0]?.filePath, "/workspace/skills/sbx-skill/SKILL.md");
  const again = await prepareSandbox(ctx, "session_reuse", []);
  assert.ok("env" in again);
  assert.equal(sbx.roots.size, before + 1, "同一会话复用沙箱");
  assert.ok(sbx.roots.has(`${workspaceId}/session_reuse`));
});

test("run_skill_script：直接在本会话的沙箱里跑脚本", async () => {
  await setWorkspaceSandbox(executorUrl, "tok");
  const tc = tcFor(sandboxAgent.id);
  const tools = await compileTools(tc);
  const names = tools.map((t) => t.name);
  for (const n of ["bash", "read", "write", "edit", "run_skill_script"]) assert.ok(names.includes(n), `缺少 ${n}：${names.join(",")}`);
  tc.activated.set(skill.id, "loaded");
  const r = await tools.find((t) => t.name === "run_skill_script")!.execute("c1", { name: "sbx-skill", path: "scripts/run.sh", arguments: ["甲 乙"] }, () => {}, tc, invocation, BACKGROUND_CONTEXT);
  const text = (r.content as any[]).map((c) => c.text ?? "").join("");
  assert.match(text, /from-skill/, text);
  assert.match(text, /"exitCode": 0/);
  assert.ok(sbx.roots.has(`${workspaceId}/${sessionId}`), "用的是本会话的沙箱");
});

test("平台执行服务：地址 / Token / 预览域名来自服务端 env；没配齐（缺 Token、地址不是 http(s)）就是没开通", async () => {
  const saved = { ...process.env };
  try {
    Object.assign(process.env, { CF_SANDBOX_URL: "https://sbx.example.com/", CF_SANDBOX_TOKEN: "cf-token", CF_SANDBOX_PREVIEW_DOMAIN: "Preview.Example.com" });
    assert.deepEqual(platformSandbox(), { url: "https://sbx.example.com/", token: "cf-token", previewDomain: "preview.example.com" });
    delete process.env.CF_SANDBOX_TOKEN;
    assert.equal(platformSandbox(), undefined);
    Object.assign(process.env, { CF_SANDBOX_URL: "sbx.example.com", CF_SANDBOX_TOKEN: "cf-token" });
    assert.equal(platformSandbox(), undefined);
  } finally {
    for (const k of ["CF_SANDBOX_URL", "CF_SANDBOX_TOKEN", "CF_SANDBOX_PREVIEW_DOMAIN"]) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  }
});

test("凭据核查：沙箱里拿不到平台与租户的凭据——执行服务收到的命令、环境变量、文件里都没有平台 Token、模型平台 Key 与集成密钥", async () => {
  const PLATFORM_SECRETS = { CF_API_TOKEN: "cf-api-token-SECRET-1234", KUMI_MODEL_KEY_DEEPSEEK: "sk-platform-SECRET-5678", STRIPE_SECRET_KEY: "sk_live_SECRET_9012" };
  const saved = { ...process.env };
  Object.assign(process.env, PLATFORM_SECRETS);
  await setWorkspaceSandbox(executorUrl, "tok");
  // 工作空间里存一把集成 / 模型密钥（加密在库里）
  await addResource(ctx, "provider", "模型连接", { protocol: "openai", baseUrl: "https://api.example.com/v1", model: "m" } as any, "sk-tenant-SECRET-3456");
  await insertRow("sessions", { id: "session_creds", workspaceId, agentId: sandboxAgent.id, name: "s", createdAt: now(), updatedAt: now() });
  sbx.requests.length = 0;
  try {
    const tc = tcFor(sandboxAgent.id);
    const setup = await prepareSandbox(ctx, "session_creds", [skill as any]);
    assert.ok("env" in setup, JSON.stringify(setup));
    tc.env = setup.env;
    tc.sessionId = "session_creds";
    const tools = await compileTools(tc);
    const bash = await tools.find((t) => t.name === "bash")!.execute("c1", { command: "env" }, () => {}, tc, invocation, BACKGROUND_CONTEXT);
    tc.activated.set(skill.id, "loaded");
    await tools.find((t) => t.name === "run_skill_script")!.execute("c2", { name: "sbx-skill", path: "scripts/run.sh", arguments: [] }, () => {}, tc, invocation, BACKGROUND_CONTEXT);
    const envOut = (bash.content as any[]).map((c) => c.text ?? "").join("");
    const sent = JSON.stringify(sbx.requests);
    for (const v of [...Object.values(PLATFORM_SECRETS), "sk-tenant-SECRET-3456", "tok"]) {
      assert.ok(!sent.includes(v), `发给执行服务的请求正文里不该有 ${v}`);
      assert.ok(!envOut.includes(v), `沙箱里的环境变量不该有 ${v}`);
    }
    // Kumi 发给执行服务的 env 只有空对象（bash）与 SKILL_NAME（run_skill_script）
    const envs = sbx.requests.filter((r) => r.path === "/env/exec").map((r) => r.body.env ?? {});
    for (const e of envs) assert.ok(Object.keys(e).every((k) => k === "SKILL_NAME"), JSON.stringify(e));
    // 写进沙箱的文件只有技能包
    const written = sbx.requests.filter((r) => r.path === "/env/fs" && r.body.op === "write").map((r) => r.body.path);
    assert.ok(written.length > 0 && written.every((p: string) => p.includes("/skills/sbx-skill/") || p.includes("/.skill-runs/")), written.join(","));
  } finally {
    for (const k of Object.keys(PLATFORM_SECRETS)) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  }
});
