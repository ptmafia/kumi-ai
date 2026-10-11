/**
 * Agent 绑定系统集成与运行时工具（docs/superpowers/plans/2026-10-07-integrations.md Task 4）：
 * 编译出的工具名 / 标签 / 说明 / 参数、写操作需要确认（approval 实时读）、只读 GET 幂等、草稿不编译、
 * 运行用户的每个人凭据（A 的 token 不会给 B 用）、未连接时工具错误里告诉模型请用户去连接、集成被改（updatedAt）后拒绝执行、
 * 解除绑定后拒绝、平台非 2xx 与超大响应、子 Agent 工具集里也有、绑定校验（新加的要看得到、草稿能绑、最多 10 个）、
 * 绑定着但移进别人私有目录的保留（hiddenRefs）、被 Agent 绑定时不能删。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, updateRows, findRows } from "./helpers/db.ts";

await setupTestDb("integrations-agent");
await import("../server/assets/hooks");
const { addMember } = await import("./helpers/apps.ts");
const { handleApi } = await import("../server/api.ts");
const { sha, now, resource, ApiError } = await import("../server/store");
const { setCredential } = await import("../server/integrations/credentials.ts");
const { compileTools, compileAllTools, compileSubToolsetFor, childToolContextFor, toolNeedsApproval, toolIsIdempotent, uniqueIntegrationToolName } = await import(
  "../server/engine/tools"
);
const { mergeTools } = await import("../server/engine/toolsets");
const { defaultAgent } = await import("../shared/types");
const { BACKGROUND_CONTEXT } = await import("@earendil-works/pi-agent-core");
import type { Context } from "../server/store";
import type { ToolContext } from "../server/engine/tools";
import type { AgentHarnessToolInvocation } from "@earendil-works/pi-agent-core";

// ---- 假平台 ----------------------------------------------------------------
type Seen = { method: string; path: string; auth: string; body: string };
const seen: Seen[] = [];
const readBody = (req: IncomingMessage) =>
  new Promise<string>((r) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => r(Buffer.concat(chunks).toString("utf8")));
  });
const platform: Server = createServer(async (req, res) => {
  const u = new URL(req.url!, "http://x");
  const body = await readBody(req);
  seen.push({ method: req.method!, path: u.pathname, auth: String(req.headers.authorization ?? ""), body });
  if (u.pathname === "/v1/fail") {
    res.writeHead(403, { "content-type": "application/json" });
    // 平台把收到的凭据回显在错误里：交给模型前要脱敏
    return res.end(JSON.stringify({ error: "forbidden", echo: String(req.headers.authorization ?? "") }));
  }
  if (u.pathname === "/v1/medium") {
    // 100 KB：引擎读得下（256 KB 以内）、不截断，但给模型的结果超过 64 KB
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ items: Array.from({ length: 1000 }, (_, i) => ({ id: i, text: "y".repeat(90) })) }));
  }
  if (u.pathname === "/v1/big") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ blob: "x".repeat(300_000) }));
  }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ ok: true, method: req.method, path: u.pathname, query: Object.fromEntries(u.searchParams) }));
});
await new Promise<void>((r) => platform.listen(0, "127.0.0.1", r));
const PLATFORM = "http://127.0.0.1:" + (platform.address() as any).port;

// ---- 应用接口 --------------------------------------------------------------
const server: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (server.address() as any).port;
after(async () => {
  for (const s of [server, platform]) {
    s.closeAllConnections();
    s.close();
  }
  await teardownTestDb();
});

const ws = "ws_intagent";
await seedWorkspace({ workspaceId: ws, userId: "u_ia_owner", name: "IA" });
const owner: Context = { workspaceId: ws, userId: "u_ia_owner", role: "owner" };
const alice = await addMember(ws, "u_ia_alice", "editor");
const bob = await addMember(ws, "u_ia_bob", "editor");
const cookieOf = async (userId: string) => {
  await insertRow("auth_sessions", { token: sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=tok_${userId}`;
};
const OWNER = await cookieOf("u_ia_owner");
const ALICE = await cookieOf("u_ia_alice");
const BOB = await cookieOf("u_ia_bob");
const call = async (cookie: string, path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, {
    method,
    headers: { cookie, "x-workspace-id": ws, "content-type": "application/json", origin: base },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await r.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* 非 JSON */
  }
  return { status: r.status, body: json, text };
};

const actions = [
  {
    name: "get_item",
    title: "读取条目",
    description: "按 id 读取一个条目",
    method: "GET",
    path: "/items/{id}",
    input: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    effect: "read",
  },
  { name: "create_item", title: "新建条目", description: "新建一个条目", method: "POST", path: "/items", input: { type: "object", properties: { title: { type: "string" } } }, effect: "write" },
  { name: "archive_item", title: "归档", description: "", method: "POST", path: "/items/archive", input: { type: "object", properties: {} }, effect: "write", approval: false },
  { name: "peek", title: "敏感读取", description: "", method: "GET", path: "/peek", input: { type: "object", properties: {} }, effect: "read", approval: true },
  { name: "fail", title: "出错", description: "", method: "GET", path: "/fail", input: { type: "object", properties: {} }, effect: "read" },
  { name: "big", title: "大响应", description: "", method: "GET", path: "/big", input: { type: "object", properties: {} }, effect: "read" },
  { name: "medium", title: "中等响应", description: "", method: "GET", path: "/medium", input: { type: "object", properties: {} }, effect: "read" },
];
let slugN = 0;
const def = (extra: any = {}) => ({
  slug: `ia-${++slugN}`,
  description: "假平台的条目接口",
  baseUrl: PLATFORM + "/v1",
  auth: { type: "bearer" },
  credentialScope: "user",
  headers: {},
  actions,
  status: "ready",
  ...extra,
});
/** 所有者建一个集成（经接口校验） */
const makeIntegration = async (extra: any = {}, name = "Fake " + (slugN + 1), envelope?: object) => {
  const r = await call(OWNER, "/resources", "POST", { kind: "integration", name, data: def(extra), ...(envelope ? { secret: JSON.stringify(envelope) } : {}) });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body as { id: string; name: string; updatedAt: number };
};
/** 经接口建 Agent（走绑定校验） */
const makeAgent = async (cookie: string, integrationIds: string[], extra: any = {}) => {
  const r = await call(cookie, "/resources", "POST", {
    kind: "agent",
    name: "集成 Agent " + Math.random().toString(36).slice(2, 6),
    data: { ...defaultAgent, prompt: "p", memoryEnabled: false, artifactEnabled: false, integrationIds, ...extra },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body as { id: string; name: string; data: any };
};

let sessionN = 0;
/** 运行里的工具上下文：ctx 是运行用户（trusted，与 server/engine/wiring.ts 一致） */
const runTc = async (who: Context, agentId: string): Promise<ToolContext> => {
  const sessionId = `sess_ia_${++sessionN}`;
  await insertRow("sessions", { id: sessionId, workspaceId: ws, agentId, name: "s", createdAt: now(), updatedAt: now() });
  return {
    ctx: { ...who, trusted: true },
    agentId,
    runId: "",
    sessionId,
    skills: [],
    activated: new Map(),
    labels: new Map(),
    approvalPolicy: new Map(),
    idempotent: new Map(),
    depth: 0,
    chain: [agentId],
    mcpServers: [],
  };
};
const invocation: AgentHarnessToolInvocation = {
  invocationId: "inv",
  operationId: "op",
  turnId: "turn",
  async getMemo() {
    return undefined;
  },
  async setMemo() {},
};
const run = (tool: any, tc: ToolContext, params: unknown) => tool.execute("tc-1", params, () => {}, tc, invocation, BACKGROUND_CONTEXT);
const textOf = (r: any) => r.content[0].text as string;
const nameOf = (integrationId: string, action: string) => `int_${integrationId.slice(-8)}_${action}`;

test("编译：每个动作一个工具，名字 int_<集成 id 后 8 位>_<动作>（满足模型工具名约束），标签「集成名 · 动作标题」，说明带集成说明，参数是动作的 input", async () => {
  const integ = await makeIntegration({}, "条目平台");
  const agent = await makeAgent(ALICE, [integ.id]);
  const tc = await runTc(alice, agent.id);
  const tools = await compileAllTools(tc);
  const ints = tools.filter((t) => t.name.startsWith("int_"));
  assert.deepEqual(
    ints.map((t) => t.name),
    actions.map((a) => nameOf(integ.id, a.name)),
  );
  for (const t of ints) assert.match(t.name, /^[a-zA-Z0-9_-]{1,64}$/);
  const get = ints[0];
  assert.equal(get.label, "条目平台 · 读取条目");
  assert.equal(tc.labels.get(get.name), "条目平台 · 读取条目");
  assert.match(get.description, /按 id 读取一个条目/);
  assert.match(get.description, /条目平台/);
  assert.match(get.description, /假平台的条目接口/);
  assert.deepEqual(JSON.parse(JSON.stringify(get.parameters)), actions[0].input);
});

test("确认与幂等：写操作默认要确认，approval 显式值优先；只读 GET 幂等、写不是；approval 按集成最新定义实时判定", async () => {
  const integ = await makeIntegration();
  const agent = await makeAgent(ALICE, [integ.id]);
  const tc = await runTc(alice, agent.id);
  await compileTools(tc);
  assert.equal(await toolNeedsApproval(tc, nameOf(integ.id, "get_item")), false);
  assert.equal(await toolNeedsApproval(tc, nameOf(integ.id, "create_item")), true);
  assert.equal(await toolNeedsApproval(tc, nameOf(integ.id, "archive_item")), false, "写操作显式 approval:false");
  assert.equal(await toolNeedsApproval(tc, nameOf(integ.id, "peek")), true, "读操作显式 approval:true");
  assert.equal(toolIsIdempotent(tc, nameOf(integ.id, "get_item")), true);
  assert.equal(toolIsIdempotent(tc, nameOf(integ.id, "create_item")), false);

  // 运行期间把读操作改成要确认：下一次判定立即生效
  const changed = actions.map((a) => (a.name === "get_item" ? { ...a, approval: true } : a));
  const r = await call(OWNER, `/resources/${integ.id}`, "PUT", { kind: "integration", name: integ.name, data: { ...def({ slug: (await resource(owner, integ.id)).data.slug }), actions: changed } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(await toolNeedsApproval(tc, nameOf(integ.id, "get_item")), true);
});

test("草稿集成可以绑定，但不编译出工具；发布后下一次运行就有（发布前要有凭据）", async () => {
  const draft = await makeIntegration({ status: "draft" });
  await setCredential(alice, draft.id, "user", { token: "alice-token-draft" });
  const agent = await makeAgent(ALICE, [draft.id]);
  assert.deepEqual(agent.data.integrationIds, [draft.id]);
  const tc = await runTc(alice, agent.id);
  assert.equal((await compileTools(tc)).filter((t) => t.name.startsWith("int_")).length, 0);
  const slug = (await resource(owner, draft.id)).data.slug;
  const r = await call(OWNER, `/resources/${draft.id}`, "PUT", { kind: "integration", name: draft.name, data: def({ slug, status: "ready" }) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const tc2 = await runTc(alice, agent.id);
  assert.equal((await compileTools(tc2)).filter((t) => t.name.startsWith("int_")).length, actions.length);
});

test("每个人凭据：用运行用户自己的 token；B 没连接时工具错误告诉模型请用户去「连接与能力 → 系统集成」连接，不用 A 的", async () => {
  const integ = await makeIntegration({}, "个人平台");
  await setCredential(alice, integ.id, "user", { token: "alice-token-123" });
  const agent = await makeAgent(ALICE, [integ.id]);

  const tcA = await runTc(alice, agent.id);
  const toolA = (await compileTools(tcA)).find((t) => t.name === nameOf(integ.id, "get_item"))!;
  const out = await run(toolA, tcA, { id: "42" });
  assert.deepEqual(JSON.parse(textOf(out)), { ok: true, method: "GET", path: "/v1/items/42", query: {} });
  assert.equal(seen.at(-1)!.auth, "Bearer alice-token-123");

  const before = seen.length;
  const tcB = await runTc(bob, agent.id);
  const toolB = (await compileTools(tcB)).find((t) => t.name === nameOf(integ.id, "get_item"))!;
  await assert.rejects(run(toolB, tcB, { id: "42" }), (e: any) => {
    assert.ok(e instanceof ApiError);
    assert.equal(e.code, "integration_not_connected");
    assert.match(e.message, /还没有连接「个人平台」/);
    assert.match(e.message, /请让用户到「连接与能力 → 系统集成」里连接「个人平台」/);
    assert.doesNotMatch(e.message, /alice-token/);
    return true;
  });
  assert.equal(seen.length, before, "B 没连接时根本不发请求");

  // 授权失效（OAuth 刷新失败标记了 needsReauth）：说明要重新连接
  const oauthInteg = await makeIntegration({ auth: { type: "oauth2", oauth: { authorizeUrl: PLATFORM + "/authorize", tokenUrl: PLATFORM + "/token", scopes: ["r"], clientId: "c", tokenAuth: "body" } } }, "授权平台");
  await setCredential(bob, oauthInteg.id, "user", { oauth: { accessToken: "bob-access-1" } } as any);
  const { markNeedsReauth } = await import("../server/integrations/credentials.ts");
  await markNeedsReauth({ ...bob, trusted: true }, (await resource(owner, oauthInteg.id)) as any, undefined);
  const agent2 = await makeAgent(BOB, [oauthInteg.id]);
  const tcB2 = await runTc(bob, agent2.id);
  const tool2 = (await compileTools(tcB2)).find((t) => t.name === nameOf(oauthInteg.id, "get_item"))!;
  await assert.rejects(run(tool2, tcB2, { id: "1" }), /「授权平台」的授权已失效：请让用户到「连接与能力 → 系统集成」里重新连接「授权平台」/);
});

test("集成被编辑过（updatedAt 变了）后拒绝执行；Agent 解除绑定后同样拒绝", async () => {
  const integ = await makeIntegration({ credentialScope: "workspace" }, "被改的平台", { token: "ws-token-1" });
  const agent = await makeAgent(ALICE, [integ.id]);
  const tc = await runTc(alice, agent.id);
  const tool = (await compileTools(tc)).find((t) => t.name === nameOf(integ.id, "get_item"))!;
  assert.equal(JSON.parse(textOf(await run(tool, tc, { id: "1" }))).ok, true);
  assert.equal(seen.at(-1)!.auth, "Bearer ws-token-1");

  await updateRows("assets", { id: integ.id }, { updatedAt: Date.now() + 1000 });
  const before = seen.length;
  await assert.rejects(run(tool, tc, { id: "1" }), /系统集成「被改的平台」的配置已变更，请重新运行/);
  assert.equal(seen.length, before);

  // 解除绑定
  const tc2 = await runTc(alice, agent.id);
  const tool2 = (await compileTools(tc2)).find((t) => t.name === nameOf(integ.id, "get_item"))!;
  const cur = await call(ALICE, `/resources/${agent.id}`);
  const unbound = await call(ALICE, `/resources/${agent.id}`, "PUT", { kind: "agent", name: cur.body.name, data: { ...cur.body.data, integrationIds: [] } });
  assert.equal(unbound.status, 200, JSON.stringify(unbound.body));
  await assert.rejects(run(tool2, tc2, { id: "1" }), /系统集成「被改的平台」的权限已撤销/);
});

test("平台返回非 2xx：工具错误带 HTTP 状态与平台错误（凭据已脱敏）；给模型的结果最多 64 KB，超出截断并提示用分页 / fields 缩小范围", async () => {
  const integ = await makeIntegration({ credentialScope: "workspace" }, "出错平台", { token: "ws-secret-token-xyz" });
  const agent = await makeAgent(ALICE, [integ.id]);
  const tc = await runTc(alice, agent.id);
  const tools = await compileTools(tc);
  const fail = tools.find((t) => t.name === nameOf(integ.id, "fail"))!;
  await assert.rejects(run(fail, tc, {}), (e: any) => {
    assert.match(e.message, /「出错平台」返回了 HTTP 403/);
    assert.match(e.message, /forbidden/);
    assert.doesNotMatch(e.message, /ws-secret-token-xyz/);
    return true;
  });
  const big = tools.find((t) => t.name === nameOf(integ.id, "big"))!;
  const r = JSON.parse(textOf(await run(big, tc, {})));
  assert.equal(r.truncated, true);
  assert.equal(r.note, "结果太长已截断，可用分页 / fields 参数缩小范围");
  assert.equal(typeof r.content, "string");
  assert.ok(Buffer.byteLength(r.content) <= 64 * 1024);
  // 引擎没截断（256 KB 以内），但超过 64 KB：同样截断
  const medium = tools.find((t) => t.name === nameOf(integ.id, "medium"))!;
  const m = JSON.parse(textOf(await run(medium, tc, {})));
  assert.equal(m.truncated, true);
  assert.equal(m.note, "结果太长已截断，可用分页 / fields 参数缩小范围");
  assert.ok(Buffer.byteLength(m.content) <= 64 * 1024 && Buffer.byteLength(m.content) > 60 * 1024);
  assert.match(m.content, /^\{/);
});

test("子 Agent：子 Agent 绑定的集成也编译进它的工具集，合并进父运行的工具表后用子 Agent 的上下文能调用", async () => {
  const integ = await makeIntegration({ credentialScope: "workspace" }, "子平台", { token: "child-ws-token" });
  const child = await makeAgent(ALICE, [integ.id]);
  const parent = await makeAgent(ALICE, [], { subAgentIds: [child.id] });
  const rootTc = await runTc(alice, parent.id);
  const parentTools = await compileAllTools(rootTc);
  assert.equal(parentTools.some((t) => t.name.startsWith("int_")), false);
  const sub = await compileSubToolsetFor(rootTc, (await resource(alice, child.id)) as any);
  const name = nameOf(integ.id, "create_item");
  assert.ok(sub.tools.some((t) => t.name === name));
  assert.equal(await toolNeedsApproval(sub.tc, name), true, "子 Agent 的写操作同样要确认");
  const merged = mergeTools(parentTools, new Map([[child.id, sub]]));
  const tool = merged.find((t) => t.name === name)!;
  const childTc = childToolContextFor(rootTc, sub.tc, { childRunId: "", targetId: child.id });
  const out = JSON.parse(textOf(await run(tool, childTc, { title: "新条目" })));
  assert.equal(out.method, "POST");
  assert.deepEqual(JSON.parse(seen.at(-1)!.body), { title: "新条目" });
  assert.equal(seen.at(-1)!.auth, "Bearer child-ws-token");
  // 父 Agent 自己没绑定：用父的上下文调用被拒绝
  await assert.rejects(run(tool, rootTc, { title: "x" }), /权限已撤销/);
});

test("工具名撞名时（两个集成 id 后 8 位相同）改用更长的 id 后缀，仍不超过 64 个字符", () => {
  const a = "integration_aaaaaaaa1111111111111111deadbeef";
  const b = "integration_bbbbbbbb2222222222222222deadbeef";
  const action = "a".repeat(40);
  const taken = new Set<string>();
  const n1 = uniqueIntegrationToolName(taken, a, action);
  taken.add(n1);
  const n2 = uniqueIntegrationToolName(taken, b, action);
  taken.add(n2);
  assert.equal(n1, `int_deadbeef_${action}`);
  assert.equal(n2, `int_2222deadbeef_${action}`);
  assert.notEqual(n1, n2);
  taken.add(`int_${b.slice(-16)}_${action}`);
  const n3 = uniqueIntegrationToolName(new Set([...taken, `int_${b.slice(-12)}_${action}`]), b, action);
  assert.match(n3, /^[a-zA-Z0-9_-]{1,64}$/);
  assert.ok(!taken.has(n3));
});

test("绑定校验：新加的集成要调用者看得到（移进所有者私有目录的不行）；草稿能绑；最多 10 个", async () => {
  const folder = await call(OWNER, "/assets/folders", "POST", { name: "私有集成" });
  assert.equal(folder.status, 201, JSON.stringify(folder.body));
  const hidden = await makeIntegration({}, "藏起来的");
  const moved = await call(OWNER, `/assets/${hidden.id}`, "PATCH", { parentId: folder.body.id });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  const r = await call(BOB, "/resources", "POST", { kind: "agent", name: "看不到的", data: { ...defaultAgent, prompt: "p", integrationIds: [hidden.id] } });
  assert.equal(r.status, 404, JSON.stringify(r.body));
  // 不存在的 id、kind 不对的 id 同样拒绝
  const tool = await call(BOB, "/resources", "POST", { kind: "agent", name: "错类型", data: { ...defaultAgent, prompt: "p", integrationIds: [(await makeAgent(BOB, [])).id] } });
  assert.equal(tool.status, 404, JSON.stringify(tool.body));
  const many = await call(BOB, "/resources", "POST", { kind: "agent", name: "太多", data: { ...defaultAgent, prompt: "p", integrationIds: Array.from({ length: 11 }, (_, i) => `integration_${i}`) } });
  assert.equal(many.status, 400, JSON.stringify(many.body));
  const draft = await makeIntegration({ status: "draft" });
  await makeAgent(BOB, [draft.id]);
});

test("绑定着、但被移进别人私有目录的集成：GET 标在 hiddenRefs 上，原样保存不失败、不丢绑定；运行时照样提供（trusted 读取）", async () => {
  const integ = await makeIntegration({ credentialScope: "workspace" }, "后来藏起来的", { token: "hidden-ws-token" });
  const agent = await makeAgent(BOB, [integ.id]);
  const folder = await call(OWNER, "/assets/folders", "POST", { name: "私有集成 2" });
  const moved = await call(OWNER, `/assets/${integ.id}`, "PATCH", { parentId: folder.body.id });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  const got = await call(BOB, `/resources/${agent.id}`);
  assert.deepEqual(got.body.hiddenRefs, [integ.id]);
  const saved = await call(BOB, `/resources/${agent.id}`, "PUT", { kind: "agent", name: got.body.name, data: { ...got.body.data, prompt: "改了提示词" } });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.deepEqual(saved.body.data.integrationIds, [integ.id]);
  const tc = await runTc(bob, agent.id);
  const tool = (await compileTools(tc)).find((t) => t.name === nameOf(integ.id, "get_item"))!;
  assert.ok(tool, "运行时按 Agent 的配置加载，不检查运行者对集成的权限");
  assert.equal(JSON.parse(textOf(await run(tool, tc, { id: "7" }))).path, "/v1/items/7");
});

test("被 Agent 绑定的集成不能删；解除绑定后能删", async () => {
  const integ = await makeIntegration({}, "被绑定的");
  const agent = await makeAgent(OWNER, [integ.id]);
  const del = await call(OWNER, `/resources/${integ.id}`, "DELETE");
  assert.equal(del.status, 409, JSON.stringify(del.body));
  assert.match(del.body.error, new RegExp(agent.name));
  const cur = await call(OWNER, `/resources/${agent.id}`);
  const r = await call(OWNER, `/resources/${agent.id}`, "PUT", { kind: "agent", name: cur.body.name, data: { ...cur.body.data, integrationIds: [] } });
  assert.equal(r.status, 200);
  assert.equal((await call(OWNER, `/resources/${integ.id}`, "DELETE")).status, 200);
});

test("审计：Agent 调写动作记 integration.call（谁、哪个集成、哪个动作、结果、来源 Agent / 会话，参数经工作空间脱敏器）；读动作不记，与应用一致", async () => {
  const integ = await makeIntegration({ credentialScope: "workspace" }, "审计平台", { token: "ws-audit-secret-token-abc" });
  const agent = await makeAgent(ALICE, [integ.id]);
  const tc = await runTc(alice, agent.id);
  const tools = await compileTools(tc);
  const audits = async () => (await findRows("audit", { workspaceId: ws, target: integ.id })).filter((a: any) => a.action === "integration.call");

  await run(tools.find((t) => t.name === nameOf(integ.id, "get_item"))!, tc, { id: "1" });
  assert.equal((await audits()).length, 0, "读动作不记");

  await run(tools.find((t) => t.name === nameOf(integ.id, "create_item"))!, tc, { title: "带上 ws-audit-secret-token-abc 与 Bearer abcdefghij0123456789xyz" });
  const rows = await audits();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].userId, "u_ia_alice");
  const d = JSON.parse(rows[0].detail);
  assert.equal(d.action, "create_item");
  assert.equal(d.status, 200);
  assert.equal(d.ok, true);
  assert.equal(d.via, "agent");
  assert.equal(d.agentId, agent.id);
  assert.equal(d.sessionId, tc.sessionId);
  assert.match(d.input.title, /^带上 \[已隐藏\] 与 Bearer \[已隐藏\]$/);
  assert.doesNotMatch(rows[0].detail, /ws-audit-secret-token-abc|abcdefghij0123456789xyz/);

  // 免确认的写动作（approval:false）同样记
  await run(tools.find((t) => t.name === nameOf(integ.id, "archive_item"))!, tc, {});
  assert.equal((await audits()).length, 2);
});

test("审计：Agent 调写动作失败（没连接）也记一条 ok:false", async () => {
  const integ = await makeIntegration({}, "没连的平台");
  const agent = await makeAgent(BOB, [integ.id]);
  const tc = await runTc(bob, agent.id);
  const tool = (await compileTools(tc)).find((t) => t.name === nameOf(integ.id, "create_item"))!;
  await assert.rejects(run(tool, tc, { title: "x" }), (e: any) => e.code === "integration_not_connected");
  const rows = (await findRows("audit", { workspaceId: ws, target: integ.id })).filter((a: any) => a.action === "integration.call");
  assert.equal(rows.length, 1);
  const d = JSON.parse(rows[0].detail);
  assert.equal(d.ok, false);
  assert.equal(d.code, "integration_not_connected");
  assert.equal(d.via, "agent");
});
