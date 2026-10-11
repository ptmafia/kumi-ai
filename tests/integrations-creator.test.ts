/**
 * 内置技能 integration-creator 与创建工具（docs/superpowers/plans/2026-10-07-integrations.md Task 5）：
 * 没开「允许创建系统集成」不提供工具与技能；save_integration 拒绝带密钥的定义、新建与更新（版本历史、改别人的要有 edit）；
 * get_integration（id 或 slug，不含凭据）；test_integration 未连接返回 needsConnection、连接后返回状态与截断的样本；
 * 写操作试调需要确认（按这次要试的动作判定）；集成构建助手每个工作空间只建一个（并发也只建一个）。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRows } from "./helpers/db.ts";

await setupTestDb("integrations-creator");
await import("../server/assets/hooks");
const { addMember } = await import("./helpers/apps.ts");
const { handleApi } = await import("../server/api.ts");
const { sha, now, resource, resourceVersions, ApiError } = await import("../server/store");
const { setCredential } = await import("../server/integrations/credentials.ts");
const { compileTools, toolNeedsApproval, toolIsIdempotent, INTEGRATION_SAMPLE_CHARS } = await import("../server/engine/tools");
const { BUILTIN_SKILLS, INTEGRATION_CREATOR_NAME, builtinNamesFor, builtinSkillsFor, builtinSkillAllowed } = await import("../server/engine/builtin-skills");
const { parseSkill, saveSkillFiles } = await import("../server/skills");
const { defaultAgent } = await import("../shared/types");
const { BACKGROUND_CONTEXT } = await import("@earendil-works/pi-agent-core");
import type { Context } from "../server/store";
import type { ToolContext } from "../server/engine/tools";
import type { AgentHarnessToolInvocation } from "@earendil-works/pi-agent-core";

// ---- 假平台 ----------------------------------------------------------------
const hits: { method: string; path: string; auth: string }[] = [];
const platform: Server = createServer((req, res) => {
  const u = new URL(req.url!, "http://x");
  hits.push({ method: req.method!, path: u.pathname, auth: String(req.headers.authorization ?? "") });
  res.writeHead(200, { "content-type": "application/json" });
  if (u.pathname === "/v1/big") return res.end(JSON.stringify({ blob: "y".repeat(20_000) }));
  res.end(JSON.stringify({ ok: true, method: req.method, path: u.pathname }));
});
await new Promise<void>((r) => platform.listen(0, "127.0.0.1", r));
const PLATFORM = "http://127.0.0.1:" + (platform.address() as any).port;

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

const ws = "ws_intcreator";
await seedWorkspace({ workspaceId: ws, userId: "u_ic_owner", name: "IC" });
const owner: Context = { workspaceId: ws, userId: "u_ic_owner", role: "owner" };
const alice = await addMember(ws, "u_ic_alice", "editor");
const bob = await addMember(ws, "u_ic_bob", "editor");
await addMember(ws, "u_ic_viewer", "viewer");
const cookieOf = async (userId: string) => {
  await insertRow("auth_sessions", { token: sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=tok_${userId}`;
};
const OWNER = await cookieOf("u_ic_owner");
const ALICE = await cookieOf("u_ic_alice");
const VIEWER = await cookieOf("u_ic_viewer");
const BOB = await cookieOf("u_ic_bob");
const call = async (cookie: string, path: string, method = "GET", body?: unknown, lang?: string) => {
  const r = await fetch(base + "/api" + path, {
    method,
    headers: { cookie, "x-workspace-id": ws, "content-type": "application/json", origin: base, ...(lang ? { "accept-language": lang } : {}) },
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
  { name: "get_item", title: "读取条目", description: "按 id 读取", method: "GET", path: "/items/{id}", input: { type: "object", properties: { id: { type: "string" } }, required: ["id"] }, effect: "read" },
  { name: "create_item", title: "新建条目", description: "", method: "POST", path: "/items", input: { type: "object", properties: { title: { type: "string" } } }, effect: "write" },
  { name: "archive_item", title: "归档", description: "", method: "POST", path: "/items/archive", input: { type: "object", properties: {} }, effect: "write", approval: false },
  { name: "peek", title: "敏感读取", description: "", method: "GET", path: "/peek", input: { type: "object", properties: {} }, effect: "read", approval: true },
  { name: "big", title: "大响应", description: "", method: "GET", path: "/big", input: { type: "object", properties: {} }, effect: "read" },
];
let slugN = 0;
const def = (extra: any = {}) => ({
  slug: `ic-${++slugN}`,
  description: "假平台的条目接口",
  baseUrl: PLATFORM + "/v1",
  auth: { type: "bearer" },
  credentialScope: "user",
  headers: {},
  actions,
  ...extra,
});

const makeAgent = async (cookie: string, extra: any = {}) => {
  const r = await call(cookie, "/resources", "POST", {
    kind: "agent",
    name: "建集成的 Agent " + Math.random().toString(36).slice(2, 6),
    data: { ...defaultAgent, prompt: "p", memoryEnabled: false, artifactEnabled: false, integrationCreator: true, ...extra },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body as { id: string; name: string; data: any };
};
let sessionN = 0;
const runTc = async (who: Context, agentId: string): Promise<ToolContext> => {
  const sessionId = `sess_ic_${++sessionN}`;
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
const invocation: AgentHarnessToolInvocation = { invocationId: "inv", operationId: "op", turnId: "turn", getMemo: async () => undefined, setMemo: async () => {} };
const run = (tool: any, tc: ToolContext, params: unknown) => tool.execute("tc-1", params, () => {}, tc, invocation, BACKGROUND_CONTEXT);
const json = (r: any) => JSON.parse(r.content[0].text as string);
const toolsOf = async (tc: ToolContext) => Object.fromEntries((await compileTools(tc)).map((t) => [t.name, t] as const));
const CREATOR_TOOLS = ["save_integration", "get_integration", "test_integration"];

test("内置 integration-creator：SKILL.md 符合规范，带五个平台的参考文件；名字是保留名", async () => {
  const files = BUILTIN_SKILLS[INTEGRATION_CREATOR_NAME];
  assert.ok(files, "已生成进 builtin-skills.generated.ts");
  const meta = parseSkill(files["SKILL.md"]);
  assert.equal(meta.name, "integration-creator");
  for (const p of ["google", "meta", "slack", "github", "notion"]) assert.ok(files[`references/${p}.md`], p);
  for (const tool of CREATOR_TOOLS) assert.match(files["SKILL.md"], new RegExp(tool));
  assert.match(files["SKILL.md"], /不在对话里向用户要密钥/);
  await assert.rejects(saveSkillFiles(owner, { "SKILL.md": Buffer.from(files["SKILL.md"]) }), /内置技能名/);
});

test("没开「允许创建系统集成」：不提供工具，也不带 integration-creator 技能；开了才有", async () => {
  const off = await makeAgent(ALICE, { integrationCreator: false });
  const tcOff = await runTc(alice, off.id);
  const offNames = Object.keys(await toolsOf(tcOff));
  for (const n of CREATOR_TOOLS) assert.ok(!offNames.includes(n), n);
  assert.ok(!(await builtinNamesFor(alice, off.data)).includes(INTEGRATION_CREATOR_NAME));

  const on = await makeAgent(ALICE);
  const tcOn = await runTc(alice, on.id);
  const onNames = Object.keys(await toolsOf(tcOn));
  for (const n of CREATOR_TOOLS) assert.ok(onNames.includes(n), n);
  const skills = await builtinSkillsFor(alice, on.data);
  const skill = skills.find((s) => s.name === INTEGRATION_CREATOR_NAME);
  assert.ok(skill, "开了就带内置技能（装进工作空间）");
  assert.equal(await builtinSkillAllowed(alice, on.data, skill!), true);
  assert.equal(await builtinSkillAllowed(alice, off.data, skill!), false);
});

test("确认策略：save_integration 每次要确认；get 不用；test 按要试的动作判定（approval ?? 写操作），读不到一律要确认", async () => {
  const agent = await makeAgent(ALICE);
  const tc = await runTc(alice, agent.id);
  const tools = await toolsOf(tc);
  const saved = json(await run(tools.save_integration, tc, { name: "确认测试", ...def() }));
  assert.equal(await toolNeedsApproval(tc, "save_integration", {}), true);
  assert.equal(await toolNeedsApproval(tc, "get_integration", { id: saved.id }), false);
  assert.equal(await toolNeedsApproval(tc, "test_integration", { id: saved.id, action: "get_item" }), false);
  assert.equal(await toolNeedsApproval(tc, "test_integration", { id: saved.id, action: "create_item" }), true);
  assert.equal(await toolNeedsApproval(tc, "test_integration", { id: saved.slug, action: "create_item" }), true, "按 slug 也认得");
  assert.equal(await toolNeedsApproval(tc, "test_integration", { id: saved.id, action: "archive_item" }), false, "写操作显式 approval:false");
  assert.equal(await toolNeedsApproval(tc, "test_integration", { id: saved.id, action: "peek" }), true, "读操作显式 approval:true");
  assert.equal(await toolNeedsApproval(tc, "test_integration", { id: saved.id, action: "nope" }), true);
  assert.equal(await toolNeedsApproval(tc, "test_integration", { id: "integration_missing", action: "get_item" }), true);
  assert.equal(await toolNeedsApproval(tc, "test_integration"), true);
  assert.equal(toolIsIdempotent(tc, "get_integration"), true);
  assert.equal(toolIsIdempotent(tc, "save_integration"), false);
});

test("save_integration 拒绝带密钥的定义（Authorization 头、token 参数默认值），什么都不建", async () => {
  const agent = await makeAgent(ALICE);
  const tc = await runTc(alice, agent.id);
  const { save_integration } = await toolsOf(tc);
  const before = (await findRows("assets", { workspaceId: ws, kind: "integration" })).length;
  await assert.rejects(run(save_integration, tc, { name: "带密钥", ...def({ headers: { Authorization: "Bearer sk-live-123" } }) }), /集成定义里不能放密钥/);
  await assert.rejects(
    run(save_integration, tc, {
      name: "带密钥 2",
      ...def({ actions: [{ ...actions[0], input: { type: "object", properties: { id: { type: "string" }, api_token: { type: "string", default: "tok-abc" } } } }] }),
    }),
    /集成定义里不能放密钥/,
  );
  await assert.rejects(run(save_integration, tc, { name: "坏地址", ...def({ baseUrl: "ftp://example.com" }) }), /基础地址必须是 https/);
  await assert.rejects(run(save_integration, tc, def()), /新建系统集成要给一个名称/);
  assert.equal((await findRows("assets", { workspaceId: ws, kind: "integration" })).length, before);
});

test("save_integration 新建与更新：返回 id / slug / status / version / connectUrl；更新留版本历史；改别人的集成要有 edit", async () => {
  const agent = await makeAgent(ALICE);
  const tc = await runTc(alice, agent.id);
  const { save_integration } = await toolsOf(tc);
  const d = def();
  const created = json(await run(save_integration, tc, { name: "条目平台", ...d }));
  assert.equal(created.saved, true);
  assert.equal(created.created, true);
  assert.equal(created.slug, d.slug);
  assert.equal(created.status, "draft", "默认草稿");
  assert.equal(created.version, 1);
  assert.equal(created.connected, false);
  assert.equal(created.connectUrl, `#/connections/integrations?id=${created.id}`);
  const r1 = await resource(alice, created.id, "integration");
  assert.equal(r1.ownerId, "u_ic_alice", "以运行用户的身份建");
  assert.equal(r1.name, "条目平台");

  // 同名 slug 再建：409
  await assert.rejects(run(save_integration, tc, { name: "重复", ...def({ slug: d.slug }) }), (e: any) => e instanceof ApiError && e.status === 409);

  // 更新：不传 name 沿用原名；status 传了也不生效（发布由人在界面里点）；多了一版历史
  const updated = json(await run(save_integration, tc, { id: created.id, ...d, description: "改过的说明", status: "ready" }));
  assert.equal(updated.created, false);
  assert.equal(updated.id, created.id);
  assert.equal(updated.name, "条目平台");
  assert.equal(updated.status, "draft", "集成构建助手只能保存草稿");
  assert.equal(updated.version, 2);
  const versions = await resourceVersions(alice, created.id);
  assert.equal(versions.length, 1);
  assert.equal(versions[0].data.description, "假平台的条目接口", "历史里是改之前的定义");
  assert.equal((await resource(alice, created.id, "integration")).data.description, "改过的说明");
  // 按 slug 指定也行
  const bySlug = json(await run(save_integration, tc, { id: d.slug, ...d, status: "ready" }));
  assert.equal(bySlug.id, created.id);

  // 所有者建的集成（默认全员可查看）：编辑者 bob 只有查看权限，不能借 AI 改
  const ownerAgent = await makeAgent(OWNER);
  const tcOwner = await runTc(owner, ownerAgent.id);
  const ownerSaved = json(await run((await toolsOf(tcOwner)).save_integration, tcOwner, { name: "所有者的", ...def() }));
  const bobAgent = await makeAgent(BOB);
  const tcBob = await runTc(bob, bobAgent.id);
  await assert.rejects(run((await toolsOf(tcBob)).save_integration, tcBob, { id: ownerSaved.id, ...def({ slug: ownerSaved.slug }) }), /只有查看权限/);
});

test("save_integration 确认卡预览：新建 / 更新已有集成分清；列出新增、删除、改名、修改的动作；被删的动作谁在用（Agent、本体的数据来源）", async () => {
  await import("../server/ontology/instance-hooks.ts");
  const { saveDraft, getOntology } = await import("../server/ontology/defs.ts");
  const agent = await makeAgent(ALICE);
  const tc = await runTc(alice, agent.id);
  const { save_integration } = await toolsOf(tc);
  const preview = (args: unknown) => tc.previews!.get("save_integration")!(args);
  const d = def();
  const fresh = (await preview({ name: "预览平台", ...d }))!;
  assert.equal(fresh.component, "integration_save");
  assert.equal((fresh.data as any).mode, "create");
  assert.equal((fresh.data as any).added.length, actions.length);
  const created = json(await run(save_integration, tc, { name: "预览平台", ...d }));
  // 绑定了这个集成的 Agent；本体的数据来源用到 get_item
  const user = await makeAgent(ALICE, { integrationCreator: false, integrationIds: [created.id] });
  const core = await getOntology(owner, "core");
  await saveDraft(owner, "core", {
    expectedDraftHash: core.data.draftHash,
    definition: {
      types: [{ name: "item", title: "条目", description: "平台上的条目", kind: "entity", origin: "source", storage: "live", primaryKey: ["id"], titleProperty: "id", properties: [{ name: "id", title: "编号", type: "identifier", description: "条目编号" }], sources: [{ id: "s1", integration: d.slug, action: "get_item", input: {}, items: "/items", map: { id: "/id" } }] }],
      links: [], constraints: [], guidance: [], measures: [], metrics: [], actions: [],
    },
  });
  const next = [
    ...actions.filter((a) => a.name !== "get_item" && a.name !== "peek" && a.name !== "create_item"),
    { ...actions.find((a) => a.name === "peek")!, name: "peek_v2" },
    { ...actions.find((a) => a.name === "create_item")!, path: "/items/new" },
    { name: "list_items", title: "列出条目", description: "", method: "GET", path: "/items", input: { type: "object", properties: {} }, effect: "read" },
  ];
  const upd = (await preview({ id: created.id, ...d, actions: next }))!.data as any;
  assert.equal(upd.mode, "update");
  assert.equal(upd.current.name, "预览平台");
  assert.deepEqual(upd.added.map((a: any) => a.name), ["list_items"]);
  assert.deepEqual(upd.removed.map((a: any) => a.name), ["get_item"]);
  assert.deepEqual(upd.renamed.map((r: any) => [r.from.name, r.to.name]), [["peek", "peek_v2"]]);
  assert.deepEqual(upd.changed.map((c: any) => [c.name, c.fields]), [["create_item", ["path"]]]);
  assert.equal(upd.unchanged, 2);
  assert.ok(upd.removed[0].users.agents.includes(user.name), JSON.stringify(upd.removed[0].users));
  assert.ok(upd.removed[0].users.ontologies.length === 1, JSON.stringify(upd.removed[0].users));
  assert.deepEqual(upd.renamed[0].users.ontologies, [], "本体只用了 get_item");
});

test("get_integration：id 或 slug 读出定义与连接状态，不含任何凭据；看不到的集成读不到", async () => {
  const agent = await makeAgent(ALICE);
  const tc = await runTc(alice, agent.id);
  const { save_integration, get_integration } = await toolsOf(tc);
  const d = def({ credentialScope: "workspace" });
  const saved = json(await run(save_integration, tc, { name: "读取测试", ...d }));
  await setCredential(owner, saved.id, "workspace", { token: "ws-secret-token-999" });
  for (const ref of [saved.id, d.slug]) {
    const out = await run(get_integration, tc, { id: ref });
    const got = json(out);
    assert.equal(got.id, saved.id);
    assert.equal(got.definition.slug, d.slug);
    assert.equal(got.definition.actions.length, actions.length);
    assert.deepEqual(got.connection, { connected: true, scope: "workspace" });
    assert.equal(got.canEdit, true);
    assert.doesNotMatch(out.content[0].text, /ws-secret-token-999/);
  }
  await assert.rejects(run(get_integration, tc, { id: "no-such-slug" }), /找不到系统集成「no-such-slug」/);

  // 移进所有者的私有目录：运行用户看不到就读不到（不因运行内部的 trusted 读取而放行）
  const ownerAgent = await makeAgent(OWNER);
  const tcOwner = await runTc(owner, ownerAgent.id);
  const hidden = json(await run((await toolsOf(tcOwner)).save_integration, tcOwner, { name: "藏起来的", ...def() }));
  const folder = await call(OWNER, "/assets/folders", "POST", { name: "私有集成" });
  const moved = await call(OWNER, `/assets/${hidden.id}`, "PATCH", { parentId: folder.body.id });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  await assert.rejects(run(get_integration, tc, { id: hidden.id }), (e: any) => e instanceof ApiError && e.status === 404);
  await assert.rejects(run(get_integration, tc, { id: hidden.slug }), (e: any) => e instanceof ApiError && e.status === 404);
});

test("test_integration：未连接返回 needsConnection 与连接链接（不抛错、不发请求）；连接后用运行用户的凭据，返回状态与截断的样本", async () => {
  const agent = await makeAgent(ALICE);
  const tc = await runTc(alice, agent.id);
  const { save_integration, test_integration } = await toolsOf(tc);
  const saved = json(await run(save_integration, tc, { name: "试调测试", ...def() }));
  const before = hits.length;
  const pending = json(await run(test_integration, tc, { id: saved.id, action: "get_item", input: { id: "1" } }));
  assert.equal(pending.needsConnection, true);
  assert.equal(pending.connectUrl, `#/connections/integrations?id=${saved.id}`);
  assert.deepEqual(pending.integration, { id: saved.id, name: "试调测试", slug: saved.slug, status: "draft" });
  assert.equal(hits.length, before, "没连接时不发请求");

  await setCredential(alice, saved.id, "user", { token: "alice-token-1" });
  const ok = json(await run(test_integration, tc, { id: saved.id, action: "get_item", input: { id: "42" } }));
  assert.equal(ok.tested, true);
  assert.equal(ok.ok, true);
  assert.equal(ok.status, 200);
  assert.equal(ok.truncated, false);
  assert.deepEqual(ok.sample, { ok: true, method: "GET", path: "/v1/items/42" });
  assert.equal(hits.at(-1)!.auth, "Bearer alice-token-1");

  const big = json(await run(test_integration, tc, { id: saved.slug, action: "big" }));
  assert.equal(big.truncated, true);
  assert.equal(typeof big.sample, "string");
  assert.equal(big.sample.length, INTEGRATION_SAMPLE_CHARS);

  await assert.rejects(run(test_integration, tc, { id: saved.id, action: "nope" }), /没有动作「nope」/);

  // 每个人凭据：bob 没连接，同样得到 needsConnection，不用 alice 的
  const bobAgent = await makeAgent(BOB);
  const tcBob = await runTc(bob, bobAgent.id);
  const bobOut = json(await run((await toolsOf(tcBob)).test_integration, tcBob, { id: saved.id, action: "get_item", input: { id: "1" } }));
  assert.equal(bobOut.needsConnection, true);
});

test("运行中关掉开关：创建工具拒绝执行", async () => {
  const agent = await makeAgent(ALICE);
  const tc = await runTc(alice, agent.id);
  const { save_integration } = await toolsOf(tc);
  const r = await call(ALICE, `/resources/${agent.id}`, "PUT", { kind: "agent", name: agent.name, data: { ...agent.data, integrationCreator: false } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await assert.rejects(run(save_integration, tc, { name: "关掉之后", ...def() }), /已关闭「集成构建」/);
});

test("集成构建助手：POST /integrations/assistant 返回开了 integrationCreator 的 Agent；并发也只建一个，之后复用；查看者不能建", async () => {
  const [a, b] = await Promise.all([call(ALICE, "/integrations/assistant", "POST", {}), call(OWNER, "/integrations/assistant", "POST", {})]);
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.equal(b.status, 200, JSON.stringify(b.body));
  assert.equal(a.body.agentId, b.body.agentId);
  const again = await call(ALICE, "/integrations/assistant", "POST", {});
  assert.equal(again.body.agentId, a.body.agentId);
  const agent = await resource(owner, a.body.agentId, "agent");
  assert.equal(agent.data.integrationCreator, true);
  assert.equal(agent.data.status, "ready");
  assert.ok(agent.data.starters.length > 0);
  assert.match(agent.data.prompt, /integration-creator/);
  const names = (await findRows("assets", { workspaceId: ws, kind: "agent" })).filter((r: any) => r.id === a.body.agentId || /集成构建助手|Integration/.test(r.name));
  assert.equal(names.length, 1);

  const denied = await call(VIEWER, "/integrations/assistant", "POST", {});
  assert.equal(denied.status, 403, JSON.stringify(denied.body));

  // 助手被删了：下次再建一个，按发起人的语言起名
  const del = await call(OWNER, `/resources/${a.body.agentId}`, "DELETE");
  assert.ok(del.status === 200 || del.status === 204, JSON.stringify(del.body));
  const fresh = await call(ALICE, "/integrations/assistant", "POST", {}, "en");
  assert.equal(fresh.status, 200, JSON.stringify(fresh.body));
  assert.notEqual(fresh.body.agentId, a.body.agentId);
  const en = await resource(owner, fresh.body.agentId, "agent");
  assert.equal(en.name, "Integration builder");
  assert.doesNotMatch(en.data.prompt, /[㐀-鿿]/);
});

test("技能说明：应用授权按集成标识（slug）记录（删后同名新建，已授权的应用可以调用新的）；DELETE / PUT / PATCH 必须是写操作", () => {
  const creator = BUILTIN_SKILLS[INTEGRATION_CREATOR_NAME]["SKILL.md"];
  const app = BUILTIN_SKILLS["app-creator"]["SKILL.md"];
  // 只在 integration-creator 第 4 步写一次，app-creator 引用它
  assert.match(creator, /授权按集成标识（slug）记录：集成删除后再用同一个标识新建，已授权的应用可以调用新的集成/);
  assert.match(app, /授权按集成标识记录（规则见 integration-creator 技能第 4 步）/);
  assert.match(creator, /`DELETE` \/ `PUT` \/ `PATCH` 必须是 `write`/);
});
