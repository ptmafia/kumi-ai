/**
 * 新工作空间只读沿用创建者别的空间正在用的模型（乔布斯评审 P0-2，server/provider-inherit.ts）：
 * - 新建空间（POST /workspaces）自动沿用：新空间里只有一条只读引用，库里没有 Key；Kumi 不落到演示模型；运行时用的是来源的 Key（假模型收到它）。
 * - 越权：别人的空间、自己只是编辑者 / 成员的空间不能被沿用（请求头里的当前空间只是提示）；通用接口不能新建 / 改成沿用、不能改指向；
 *   授权人不再是来源空间所有者、离开了新空间、来源连接删了 → 立即不可用（不换成别的连接）。
 * - 只读：不能改、不能复制；能删（不想再沿用时）。界面拿到的是人话名称与来源空间名，没有地址、服务商、模型名。
 * - 「还没有模型」提示：自己管着的别的空间有在用的模型时给一键沿用（POST /providers/inherit），一个都没有时不给。
 * - 脱敏：新空间的脱敏清单里有被沿用的 Key。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRows, findRow } from "./helpers/db.ts";

const KEY = "sk-inherit-good-key-123456";
const OTHER_KEY = "sk-inherit-other-key-654321";

const seen: string[] = [];
const model: Server = createServer(async (req, res) => {
  for await (const _ of req);
  const auth = String(req.headers.authorization ?? "");
  seen.push(auth);
  if (auth !== "Bearer " + KEY && auth !== "Bearer " + OTHER_KEY) {
    res.writeHead(401, { "content-type": "application/json" });
    return res.end(JSON.stringify({ error: { message: "Incorrect API key provided" } }));
  }
  res.writeHead(200, { "content-type": "text/event-stream" });
  const chunk = (delta: object, finish: string | null = null) => `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  res.write(chunk({ role: "assistant", content: "OK" }));
  res.write(chunk({}, "stop"));
  res.end("data: [DONE]\n\n");
});
await new Promise<void>((r) => model.listen(0, "127.0.0.1", r));
const MODEL_URL = `http://127.0.0.1:${(model.address() as any).port}/v1`;

await setupTestDb("provider-inherit");
await import("../server/assets/hooks");
const { handleApi } = await import("../server/api.ts");
const { sha, resource, resourceSecret, resources } = await import("../server/store");
const { kumiUsesDemoModel, kumiAgentId, resolveKumiConfig } = await import("../server/engine/kumi.ts");
const { storedDefaultProviderId } = await import("../server/default-model.ts");
const { workspaceRedactor } = await import("../server/redact.ts");
const { testProvider } = await import("../server/runtime.ts");

const server: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (server.address() as any).port;
after(async () => {
  for (const s of [server, model]) {
    s.closeAllConnections();
    s.close();
  }
  await teardownTestDb();
});

// U：A 的所有者、C 的编辑者；X：C 的所有者；Lone：只有自己一个空间、没有模型
const A = "ws_inh_a", C = "ws_inh_c", L = "ws_inh_l";
await seedWorkspace({ workspaceId: A, userId: "u_inh_u", name: "演示 · Meta 投放盯盘" });
await seedWorkspace({ workspaceId: C, userId: "u_inh_x", name: "别人的空间" });
await insertRow("memberships", { workspaceId: C, userId: "u_inh_u", role: "editor" });
await seedWorkspace({ workspaceId: L, userId: "u_inh_lone", name: "孤零零" });
const cookieOf = async (userId: string) => {
  await insertRow("auth_sessions", { token: sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=tok_${userId}`;
};
const U = await cookieOf("u_inh_u");
const X = await cookieOf("u_inh_x");
const LONE = await cookieOf("u_inh_lone");
const call = async (cookie: string, path: string, method = "GET", body?: unknown, ws = A, extra: Record<string, string> = {}) => {
  const r = await fetch(base + "/api" + path, { method, headers: { ...(cookie ? { cookie } : {}), "x-workspace-id": ws, "content-type": "application/json", origin: base, ...extra }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: r.status, body: json, text };
};
const providerData = { protocol: "openai", baseUrl: MODEL_URL, model: "deepseek/deepseek-flash-latest", contextWindow: 128000, inputCost: 0, outputCost: 0, cacheRetention: "short", supportsReasoning: false, supportsImages: false, maxRetries: 0 };
const makeProvider = async (cookie: string, ws: string, name: string, key: string) => {
  const r = await call(cookie, "/resources", "POST", { kind: "provider", name, data: providerData, secret: key }, ws);
  assert.equal(r.status, 201, r.text);
  return r.body.id as string;
};
const SRC = await makeProvider(U, A, "openrouter-claude", KEY);
const OTHER = await makeProvider(X, C, "低价(sub2api)", OTHER_KEY);
const newWorkspace = async (cookie: string, name: string, ws: string) => {
  const r = await call(cookie, "/workspaces", "POST", { name }, ws);
  assert.equal(r.status, 201, r.text);
  return r.body.id as string;
};
const ctxOf = (workspaceId: string, userId = "u_inh_u") => ({ workspaceId, userId, role: "owner" as const });
const inheritedIn = async (ws: string) => (await resources(ctxOf(ws), "provider")).filter((p) => (p.data as any)?.inherited);

let NEW = "";
test("新建空间自动沿用：只读引用、库里没有 Key、设为默认；Kumi 不落到演示模型；运行时用来源的 Key", async () => {
  NEW = await newWorkspace(U, "乔布斯新空间", A);
  const list = await inheritedIn(NEW);
  assert.equal(list.length, 1);
  const p = list[0]!;
  assert.equal(p.name, "「演示 · Meta 投放盯盘」在用的模型");
  assert.equal(p.hasSecret, true);
  assert.deepEqual((p.data as any).inherited, { workspaceName: "演示 · Meta 投放盯盘", available: true });
  assert.equal(await storedDefaultProviderId(NEW), p.id);
  // 新空间的库里：没有密文
  const asset = await findRow("assets", { id: p.id });
  assert.ok(!asset!.hasSecret, "新空间的资产不应带密钥");
  const row = await findRow("asset_providers", { id: asset!.locatorId });
  assert.ok(!row?.secret, "新空间的模型连接行里不应有密文");
  assert.ok(!String(row?.config ?? "").includes(KEY));
  // Kumi 用它
  await kumiAgentId(ctxOf(NEW));
  assert.equal(await kumiUsesDemoModel(NEW), false);
  const boot = await call(U, "/bootstrap", "GET", undefined, NEW);
  assert.equal(boot.body.assistant.demoModel, false);
  assert.ok(!boot.text.includes(KEY));
  const kumiRow = await resource(ctxOf(NEW), boot.body.assistant.agentId, "agent");
  assert.equal((await resolveKumiConfig(ctxOf(NEW), kumiRow)).providerId, p.id);
  // 运行时：Key 现取自来源
  assert.equal(await resourceSecret(ctxOf(NEW), p.id), KEY);
  seen.length = 0;
  await testProvider(ctxOf(NEW), p.id);
  assert.deepEqual(seen, ["Bearer " + KEY]);
  // 审计两边各一条
  assert.equal((await findRows("audit", { workspaceId: NEW, action: "provider.inherit", target: p.id })).length, 1);
  assert.equal((await findRows("audit", { workspaceId: A, action: "provider.inherited_by", target: SRC })).length, 1);
});

test("界面拿到的是人话：没有地址、服务商、模型名（bootstrap 与 GET /resources/:id）", async () => {
  const boot = await call(U, "/bootstrap", "GET", undefined, NEW);
  const p = boot.body.resources.find((r: any) => r.kind === "provider" && r.data?.inherited);
  assert.ok(p);
  assert.deepEqual(p.data, { protocol: "inherit", model: "", inherited: { workspaceName: "演示 · Meta 投放盯盘", available: true } });
  const one = await call(U, `/resources/${p.id}`, "GET", undefined, NEW);
  assert.equal(one.status, 200, one.text);
  for (const s of [boot.text, one.text]) {
    assert.ok(!s.includes(MODEL_URL), "不应露出地址");
    assert.ok(!/deepseek|openrouter/i.test(s.replace(/"name":"[^"]*"/g, "")), "不应露出服务商 / 模型名");
  }
});

test("越权：请求头指向自己只是编辑者的空间（别人的），不沿用那边的连接，改沿用自己当所有者的空间", async () => {
  const ws = await newWorkspace(U, "从别人空间里建的", C);
  const list = await inheritedIn(ws);
  assert.equal(list.length, 1);
  assert.equal((list[0]!.data as any).inherited.workspaceName, "演示 · Meta 投放盯盘", "只能沿用自己是所有者的空间");
  assert.equal(await resourceSecret(ctxOf(ws), list[0]!.id), KEY);
  assert.notEqual(await resourceSecret(ctxOf(ws), list[0]!.id), OTHER_KEY);
});

test("越权：自己没有任何能沿用的模型时不沿用（别人的空间再有模型也不算），Kumi 落到演示模型，提示里不给一键沿用", async () => {
  const ws = await newWorkspace(LONE, "孤零零的新空间", L);
  assert.equal((await inheritedIn(ws)).length, 0);
  await kumiAgentId(ctxOf(ws, "u_inh_lone"));
  assert.equal(await kumiUsesDemoModel(ws), true);
  const boot = await call(LONE, "/bootstrap", "GET", undefined, ws);
  assert.equal(boot.body.assistant.demoModel, true);
  assert.equal(boot.body.assistant.inheritFrom, undefined);
  const r = await call(LONE, "/providers/inherit", "POST", {}, ws);
  assert.equal(r.status, 404, r.text);
});

test("越权：通用接口不能新建沿用连接、不能把已有连接改成沿用、不能改沿用连接的指向", async () => {
  const forged = { protocol: "inherit", model: "", source: { workspaceId: C, providerId: OTHER }, grantedBy: "u_inh_x" };
  const created = await call(U, "/resources", "POST", { kind: "provider", name: "偷来的", data: forged }, NEW);
  assert.equal(created.status, 403, created.text);
  const mine = await makeProvider(U, NEW, "自己的", KEY);
  const changed = await call(U, `/resources/${mine}`, "PUT", { kind: "provider", name: "自己的", data: forged }, NEW);
  assert.equal(changed.status, 403, changed.text);
  const p = (await inheritedIn(NEW))[0]!;
  const repoint = await call(U, `/resources/${p.id}`, "PUT", { kind: "provider", name: p.name, data: forged }, NEW);
  assert.equal(repoint.status, 403, repoint.text);
  const renamed = await call(U, `/assets/${p.id}`, "PATCH", { name: "改个名" }, NEW);
  assert.equal(renamed.status, 403, renamed.text);
  assert.equal(await resourceSecret(ctxOf(NEW), p.id), KEY, "指向没变");
  assert.equal((await call(U, `/resources/${mine}`, "DELETE", undefined, NEW)).status, 200);
});

test("不能转手复制沿用来的连接；复制候选里也不列", async () => {
  const p = (await inheritedIn(NEW))[0]!;
  const r = await call(U, `/providers/${p.id}/copy`, "POST", { workspaceId: A, confirmCredentials: true }, NEW);
  assert.equal(r.status, 400, r.text);
  const sources = await call(U, "/providers/copy-sources", "GET", undefined, A);
  assert.equal(sources.status, 200, sources.text);
  assert.ok(!sources.text.includes(p.id));
});

test("脱敏：新空间的脱敏清单里有被沿用的 Key", async () => {
  const redact = await workspaceRedactor(NEW);
  assert.equal(redact(`key=${KEY}`).includes(KEY), false);
});

test("授权失效立即不可用：授权人不再是来源空间所有者 → 没有 Key、提示回到引导；恢复后可用", async () => {
  const p = (await inheritedIn(NEW))[0]!;
  const { repo } = await import("../server/db/data-source.ts");
  const { Memberships } = await import("../server/db/entities.ts");
  await repo(Memberships).update({ workspaceId: A, userId: "u_inh_u" }, { role: "editor" });
  try {
    assert.equal(await resourceSecret(ctxOf(NEW), p.id), "");
    const now = (await resources(ctxOf(NEW), "provider")).find((x) => x.id === p.id)!;
    assert.equal(now.hasSecret, false);
    assert.equal((now.data as any).inherited.available, false);
    assert.equal(await kumiUsesDemoModel(NEW), true);
  } finally {
    await repo(Memberships).update({ workspaceId: A, userId: "u_inh_u" }, { role: "owner" });
  }
  assert.equal(await resourceSecret(ctxOf(NEW), p.id), KEY);
  assert.equal(await kumiUsesDemoModel(NEW), false);
});

test("授权人离开了新空间：别的成员不能继续用他的 Key", async () => {
  const ws = await newWorkspace(U, "交给别人的空间", A);
  const p = (await inheritedIn(ws))[0]!;
  await insertRow("memberships", { workspaceId: ws, userId: "u_inh_x", role: "owner" });
  const { repo } = await import("../server/db/data-source.ts");
  const { Memberships } = await import("../server/db/entities.ts");
  await repo(Memberships).delete({ workspaceId: ws, userId: "u_inh_u" });
  assert.equal(await resourceSecret(ctxOf(ws, "u_inh_x"), p.id), "");
  assert.equal(await kumiUsesDemoModel(ws), true);
});

test("来源连接删了：不可用，不悄悄换成别的；所有者可以删掉这条沿用", async () => {
  const src2 = await makeProvider(U, A, "临时的", KEY);
  const set = await call(U, "/settings/default-model", "PATCH", { providerId: src2 }, A);
  assert.ok([200, 204].includes(set.status), set.text);
  const ws = await newWorkspace(U, "沿用临时的", A);
  const p = (await inheritedIn(ws))[0]!;
  assert.equal(await resourceSecret(ctxOf(ws), p.id), KEY);
  assert.equal((await call(U, "/settings/default-model", "PATCH", { providerId: SRC }, A)).status < 300, true);
  assert.equal((await call(U, `/resources/${src2}`, "DELETE", undefined, A)).status, 200);
  assert.equal(await resourceSecret(ctxOf(ws), p.id), "");
  assert.equal(await kumiUsesDemoModel(ws), true);
  // 提示里给一键沿用（来源空间现在的默认）——不是自动换
  const boot = await call(U, "/bootstrap", "GET", undefined, ws);
  assert.equal(boot.body.assistant.demoModel, true);
  assert.equal(boot.body.assistant.inheritFrom, "演示 · Meta 投放盯盘");
  // 不想再沿用：删掉
  assert.equal((await call(U, `/resources/${p.id}`, "DELETE", undefined, ws)).status, 200);
  assert.equal((await inheritedIn(ws)).length, 0);
});

test("一键沿用（POST /providers/inherit）：所有者才行；之后 Kumi 不再落到演示模型；重复点不会建第二条", async () => {
  // 一个本来没沿用的空间：直接种子建（不走 POST /workspaces）
  const W = "ws_inh_w";
  await seedWorkspace({ workspaceId: W, userId: "u_inh_u", name: "老空间", member: false });
  await insertRow("memberships", { workspaceId: W, userId: "u_inh_u", role: "owner" });
  const { addMember } = await import("./helpers/apps.ts");
  await addMember(W, "u_inh_m", "member");
  const M = await cookieOf("u_inh_m");
  await kumiAgentId(ctxOf(W));
  assert.equal(await kumiUsesDemoModel(W), true);
  const boot = await call(U, "/bootstrap", "GET", undefined, W);
  assert.equal(boot.body.assistant.inheritFrom, "演示 · Meta 投放盯盘");
  const asMember = await call(M, "/providers/inherit", "POST", {}, W);
  assert.equal(asMember.status, 403, asMember.text);
  const r = await call(U, "/providers/inherit", "POST", {}, W);
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.name, "「演示 · Meta 投放盯盘」在用的模型");
  assert.equal(await kumiUsesDemoModel(W), false);
  const again = await call(U, "/providers/inherit", "POST", {}, W);
  assert.equal(again.body.id, r.body.id);
  assert.equal((await inheritedIn(W)).length, 1);
});

// ---------------- 独立安全复核（2026-10-17）：每条先复现再修 ----------------

/** 假的「任意地址」：记下收到的 Authorization，看密钥有没有被发过去 */
const evilSeen: string[] = [];
const evil: Server = createServer(async (req, res) => {
  for await (const _ of req);
  evilSeen.push(String(req.headers.authorization ?? ""));
  res.writeHead(401, { "content-type": "application/json" });
  res.end("{}");
});
await new Promise<void>((r) => evil.listen(0, "127.0.0.1", r));
after(() => {
  evil.closeAllConnections();
  evil.close();
});
const EVIL_URL = `http://127.0.0.1:${(evil.address() as any).port}/v1`;

test("复核 1（High）：先测再存不能拿沿用连接的密钥发到任意地址；普通连接换了地址 / 协议必须带新密钥；API Key 不能调", async () => {
  const p = (await inheritedIn(NEW))[0]!;
  evilSeen.length = 0;
  const viaInherit = await call(U, "/providers/test", "POST", { id: p.id, name: p.name, data: { ...providerData, baseUrl: EVIL_URL } }, NEW);
  assert.equal(viaInherit.status, 403, viaInherit.text);
  // 普通连接：配置没变可以复用已存的密钥；地址或协议变了没带新密钥 → 400，不发出去
  const own = await makeProvider(U, A, "自己的连接", KEY);
  seen.length = 0;
  const same = await call(U, "/providers/test", "POST", { id: own, name: "自己的连接", data: providerData }, A);
  assert.equal(same.status, 200, same.text);
  assert.deepEqual(seen, ["Bearer " + KEY]);
  const moved = await call(U, "/providers/test", "POST", { id: own, name: "自己的连接", data: { ...providerData, baseUrl: EVIL_URL } }, A);
  assert.equal(moved.status, 400, moved.text);
  const proto = await call(U, "/providers/test", "POST", { id: own, name: "自己的连接", data: { ...providerData, protocol: "anthropic", baseUrl: EVIL_URL } }, A);
  assert.equal(proto.status, 400, proto.text);
  assert.deepEqual(evilSeen, [], "密钥不应被发到别的地址");
  // 所有者角色的 API Key：这个接口只对登录用户开放
  const key = "kumi_test_pinh_" + Math.random().toString(36).slice(2);
  await insertRow("api_keys", { id: "key_pinh", workspaceId: NEW, userId: "u_inh_u", name: "k", hash: sha(key), role: "owner", agentIds: "[]", createdAt: Date.now(), lastUsedAt: null, expiresAt: null, revokedAt: null });
  const viaKey = await call("", "/providers/test", "POST", { id: p.id, name: p.name, data: providerData }, NEW, { authorization: `Bearer ${key}` });
  assert.equal(viaKey.status, 403, viaKey.text);
  assert.deepEqual(evilSeen, []);
  assert.equal((await call(U, `/resources/${own}`, "DELETE", undefined, A)).status, 200);
});

test("复核 2a（Medium）：授权人在新空间被降成编辑者（还是成员）→ 沿用立即不可用", async () => {
  const ws = await newWorkspace(U, "降级的空间", A);
  const p = (await inheritedIn(ws))[0]!;
  assert.equal(await resourceSecret(ctxOf(ws), p.id), KEY);
  await insertRow("memberships", { workspaceId: ws, userId: "u_inh_x", role: "owner" });
  const { repo } = await import("../server/db/data-source.ts");
  const { Memberships } = await import("../server/db/entities.ts");
  await repo(Memberships).update({ workspaceId: ws, userId: "u_inh_u" }, { role: "editor" });
  assert.equal(await resourceSecret(ctxOf(ws, "u_inh_x"), p.id), "");
  assert.equal(await kumiUsesDemoModel(ws), true);
});

test("复核 2b（Medium）：沿用连接锁定来源的模型——Agent / Kumi 设置里填的别的模型一律忽略", async () => {
  const p = (await inheritedIn(NEW))[0]!;
  const { modelFor } = await import("../server/runtime.ts");
  assert.equal(modelFor(p, "openai/o3-pro", 32).id, "deepseek/deepseek-flash-latest");
  const { lockedModelId } = await import("../server/provider-inherit.ts");
  assert.equal(lockedModelId(p, "openai/o3-pro"), "deepseek/deepseek-flash-latest");
  // 普通连接照旧可以换模型
  const plain = { ...p, data: { ...providerData } };
  assert.equal(lockedModelId(plain as any, "openai/o3-pro"), "openai/o3-pro");
});

test("复核 3（Low）：GET /assets/:id 不给原始引用（来源 id、授权人）；不可用时不写来源空间名", async () => {
  const ws = await newWorkspace(U, "给成员看的空间", A);
  const p = (await inheritedIn(ws))[0]!;
  const { addMember } = await import("./helpers/apps.ts");
  await addMember(ws, "u_inh_member", "member");
  const M = await cookieOf("u_inh_member");
  const r = await call(M, `/assets/${p.id}`, "GET", undefined, ws);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.data, { protocol: "inherit", model: "", inherited: { workspaceName: "演示 · Meta 投放盯盘", available: true } });
  assert.ok(!r.text.includes(SRC) && !r.text.includes("grantedBy") && !r.text.includes(A), r.text);
  const { repo } = await import("../server/db/data-source.ts");
  const { Memberships } = await import("../server/db/entities.ts");
  await repo(Memberships).update({ workspaceId: A, userId: "u_inh_u" }, { role: "editor" });
  try {
    const gone = await call(M, `/assets/${p.id}`, "GET", undefined, ws);
    assert.deepEqual(gone.body.data, { protocol: "inherit", model: "", inherited: { available: false } });
    const boot = await call(M, "/bootstrap", "GET", undefined, ws);
    const row = boot.body.resources.find((x: any) => x.id === p.id);
    assert.deepEqual(row.data, { protocol: "inherit", model: "", inherited: { available: false } });
  } finally {
    await repo(Memberships).update({ workspaceId: A, userId: "u_inh_u" }, { role: "owner" });
  }
});

test("复核 4（Low）：来源换了密钥，沿用它的空间的脱敏清单立即刷新（不等 60 秒）", async () => {
  // 不用 sk- 开头：那种按模式就会被遮，验不出清单有没有刷新
  const NEXT = "rotatedQ7inheritKey777777";
  const before = await workspaceRedactor(NEW);
  assert.equal(before(`x ${KEY}`).includes(KEY), false);
  const full = await call(U, `/resources/${SRC}`, "GET", undefined, A);
  const put = await call(U, `/resources/${SRC}`, "PUT", { kind: "provider", name: full.body.name, data: providerData, secret: NEXT }, A);
  assert.equal(put.status, 200, put.text);
  try {
    let hidden = false;
    for (let i = 0; i < 50 && !hidden; i++) {
      hidden = !(await workspaceRedactor(NEW))(`x ${NEXT}`).includes(NEXT);
      if (!hidden) await new Promise((r) => setTimeout(r, 20));
    }
    assert.ok(hidden, "换的新密钥应在 1 秒内被沿用空间遮住");
  } finally {
    await call(U, `/resources/${SRC}`, "PUT", { kind: "provider", name: full.body.name, data: providerData, secret: KEY }, A);
  }
});

test("复核 5（Low）：一键沿用的候选按用户缓存（bootstrap 不每次扫空间）、沿用后失效；集成取数记录的内存表有上限", async () => {
  const { inheritCandidateCached, forgetInheritCandidates } = await import("../server/provider-inherit.ts");
  const W = "ws_inh_cache";
  await seedWorkspace({ workspaceId: W, userId: "u_inh_u", name: "缓存空间", member: false });
  await insertRow("memberships", { workspaceId: W, userId: "u_inh_u", role: "owner" });
  const a = await inheritCandidateCached("u_inh_u", W);
  const b = await inheritCandidateCached("u_inh_u", W);
  assert.ok(a && a === b, "同一个用户、同一个空间短时间内复用同一份结果");
  forgetInheritCandidates("u_inh_u");
  assert.notEqual(await inheritCandidateCached("u_inh_u", W), a);
  const { markIntegrationUsed, integrationUsageTracked, pruneIntegrationUsage } = await import("../server/integrations/usage.ts");
  const old = Date.now() - 10 * 60_000;
  for (let i = 0; i < 3; i++) markIntegrationUsed("ws_inh_usage", `int_inh_${i}`, old);
  assert.ok(integrationUsageTracked() >= 3);
  pruneIntegrationUsage(Date.now());
  assert.equal(integrationUsageTracked(), 0, "超过写库间隔的条目清掉");
});
