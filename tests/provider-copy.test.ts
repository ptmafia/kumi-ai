/**
 * 复制模型连接到调用者管理的另一个工作空间（server/provider-copy.ts、POST /api/providers/:id/copy）：
 * 权限（源 / 目标都要是所有者；成员、编辑者、不在目标里、同一个空间、API Key、未登录一律拒绝，且不透露空间存在与否）、
 * API Key 不外泄（响应、日志、审计、通知、错误里都没有；库里是重新加密的另一份密文）、复制后可用（假模型服务收到正确的 Key）、
 * 设为默认后 Kumi 实际用它（kumiModelChoice / resolveKumiConfig）、测试没通过不设默认、平台托管的「Kumi 模型」不能复制、
 * 重名换「名称 (2)」、并发复制不撞名、与新建同一套校验（私网地址拒绝）、「从其他工作空间复制」的候选、
 * 「还没有接模型」提示的判断（kumiUsesDemoModel，bootstrap 的 assistant.demoModel）。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRows, findRow } from "./helpers/db.ts";

const KEY = "sk-copy-good-key-123456";
const BAD_KEY = "sk-copy-bad-key-999999";
const SECRETS = [KEY, BAD_KEY];

// ---- 假模型：OpenAI 兼容的流式回复；只认 KEY，其他 Key 回 401 并把请求头回显出来（核对错误里没有 Key） ----
const seen: string[] = [];
const model: Server = createServer(async (req, res) => {
  for await (const _ of req);
  const auth = String(req.headers.authorization ?? "");
  seen.push(auth);
  if (auth !== "Bearer " + KEY) {
    res.writeHead(401, { "content-type": "application/json" });
    return res.end(JSON.stringify({ error: { message: "Incorrect API key provided: " + auth } }));
  }
  res.writeHead(200, { "content-type": "text/event-stream" });
  const chunk = (delta: object, finish: string | null = null) => `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  res.write(chunk({ role: "assistant", content: "OK" }));
  res.write(chunk({}, "stop"));
  res.end("data: [DONE]\n\n");
});
await new Promise<void>((r) => model.listen(0, "127.0.0.1", r));
const MODEL_URL = `http://127.0.0.1:${(model.address() as any).port}/v1`;

await setupTestDb("provider-copy");
await import("../server/assets/hooks");
const { addMember } = await import("./helpers/apps.ts");
const { handleApi } = await import("../server/api.ts");
const { sha, resource, resourceSecret, resources } = await import("../server/store");
const { createAsset } = await import("../server/assets/repo.ts");
const { kumiAgentId, kumiUsesDemoModel, resolveKumiConfig, assistantSettings } = await import("../server/engine/kumi.ts");
const { storedDefaultProviderId } = await import("../server/default-model.ts");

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

// U：A、B、B2、B3 的所有者，C 的编辑者，不在 D；M：A 的成员；E：A 的编辑者、B 的所有者；O2：A 的另一位所有者；X：C、D 的所有者
const A = "ws_pcp_a", B = "ws_pcp_b", C = "ws_pcp_c", D = "ws_pcp_d", B2 = "ws_pcp_b2", B3 = "ws_pcp_b3";
await seedWorkspace({ workspaceId: A, userId: "u_pcp_u", name: "Martech" });
for (const [id, name] of [[B, "演示空间"], [B2, "演示二"], [B3, "演示三"]] as const) {
  await seedWorkspace({ workspaceId: id, userId: "u_pcp_u", name, member: false });
  await insertRow("memberships", { workspaceId: id, userId: "u_pcp_u", role: "owner" });
}
await seedWorkspace({ workspaceId: C, userId: "u_pcp_x", name: "别人的" });
await seedWorkspace({ workspaceId: D, userId: "u_pcp_y", name: "不相干" });
await insertRow("memberships", { workspaceId: C, userId: "u_pcp_u", role: "editor" });
await addMember(A, "u_pcp_m", "member");
await addMember(A, "u_pcp_e", "editor");
await insertRow("memberships", { workspaceId: B, userId: "u_pcp_e", role: "owner" });
await addMember(A, "u_pcp_o2", "owner");
const ctxOf = (workspaceId: string) => ({ workspaceId, userId: "u_pcp_u", role: "owner" as const });
const cookieOf = async (userId: string) => {
  await insertRow("auth_sessions", { token: sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=tok_${userId}`;
};
const OWNER = await cookieOf("u_pcp_u");
const MEMBER = await cookieOf("u_pcp_m");
const EDITOR = await cookieOf("u_pcp_e");
const call = async (cookie: string, path: string, method = "GET", body?: unknown, ws = A, extra: Record<string, string> = {}) => {
  const r = await fetch(base + "/api" + path, { method, headers: { ...(cookie ? { cookie } : {}), "x-workspace-id": ws, "content-type": "application/json", origin: base, ...extra }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: r.status, body: json, text };
};
const noSecret = (s: string, where: string) => {
  for (const x of SECRETS) assert.ok(!s.includes(x), `${where} 里出现了 API Key ${x}`);
};
const providerData = (o: Record<string, unknown> = {}) => ({ protocol: "openai", baseUrl: MODEL_URL, model: "gpt-test", contextWindow: 128000, inputCost: 0, outputCost: 0, cacheRetention: "short", supportsReasoning: false, supportsImages: false, maxRetries: 0, ...o });
let n = 0;
const make = async (o: { name?: string; key?: string | null; ws?: string } = {}) => {
  const r = await call(OWNER, "/resources", "POST", { kind: "provider", name: o.name ?? `团队模型 ${++n}`, data: providerData(), ...(o.key === null ? {} : { secret: o.key ?? KEY }) }, o.ws ?? A);
  assert.equal(r.status, 201, r.text);
  return r.body.id as string;
};
const copy = (id: string, target: string, o: { cookie?: string; ws?: string; confirm?: boolean; makeDefault?: boolean } = {}) =>
  call(o.cookie ?? OWNER, `/providers/${id}/copy`, "POST", { workspaceId: target, ...(o.confirm === false ? {} : { confirmCredentials: true }), ...(o.makeDefault !== undefined ? { makeDefault: o.makeDefault } : {}) }, o.ws ?? A);

async function captureLogs<T>(fn: () => Promise<T>): Promise<{ out: T; logs: string }> {
  const lines: string[] = [];
  const keep = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  for (const k of Object.keys(keep) as (keyof typeof keep)[]) console[k] = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
  try {
    return { out: await fn(), logs: lines.join("\n") };
  } finally {
    Object.assign(console, keep);
  }
}

test("复制到自己管理的另一个空间：Key 重新加密，目标立即可用（假模型收到正确的 Key）；响应、日志、审计、通知里没有 Key", async () => {
  const src = await make({ name: "OpenAI 正式" });
  seen.length = 0;
  const { out: r, logs } = await captureLogs(() => copy(src, B));
  assert.equal(r.status, 201, r.text);
  noSecret(r.text, "响应");
  noSecret(logs, "日志");
  assert.equal(r.body.workspaceId, B);
  assert.equal(r.body.workspaceName, "演示空间");
  assert.equal(r.body.name, "OpenAI 正式");
  assert.equal(r.body.renamed, false);
  assert.deepEqual(r.body.credentials, { apiKey: true });
  assert.equal(r.body.madeDefault, false);
  assert.equal(r.body.test.ok, true, JSON.stringify(r.body.test));
  assert.match(r.body.test.message, /连接正常/);
  assert.deepEqual(seen, ["Bearer " + KEY], "连接测试用的是目标库里解出来的 Key");

  const copied = await resource(ctxOf(B), r.body.id, "provider");
  assert.equal(copied.workspaceId, B);
  assert.equal(copied.data.model, "gpt-test");
  assert.equal(copied.data.baseUrl, MODEL_URL);
  assert.equal(await resourceSecret(ctxOf(B), r.body.id), KEY);
  // 库里：两份密文不同（新的 IV），都不含明文
  const srcRow = await findRow("asset_providers", { id: (await findRow("assets", { id: src }))!.locatorId });
  const dstRow = await findRow("asset_providers", { id: (await findRow("assets", { id: r.body.id }))!.locatorId });
  assert.ok(srcRow!.secret && dstRow!.secret);
  assert.notEqual(srcRow!.secret, dstRow!.secret);
  noSecret(String(dstRow!.secret), "库里的密文");

  const outA = await findRows("audit", { workspaceId: A, action: "provider.copy_out", target: src });
  const inB = await findRows("audit", { workspaceId: B, action: "provider.copy_in", target: r.body.id });
  const createdB = await findRows("audit", { workspaceId: B, action: "resource.create", target: r.body.id });
  assert.equal(outA.length, 1);
  assert.equal(inB.length, 1);
  assert.equal(createdB.length, 1);
  assert.equal(JSON.parse(outA[0]!.detail).targetWorkspaceId, B);
  assert.equal(JSON.parse(inB[0]!.detail).sourceWorkspaceId, A);
  assert.deepEqual(JSON.parse(createdB[0]!.detail).copiedFrom, { workspaceId: A, id: src });
  for (const row of [...outA, ...inB, ...createdB]) noSecret(String(row.detail), "审计");
  // 源空间的另一位所有者收到通知（操作者本人不收），不含 Key
  const notes = await findRows("notifications", { workspaceId: A, kind: "provider_copied", assetId: src });
  assert.deepEqual(notes.map((x: any) => x.userId), ["u_pcp_o2"]);
  assert.deepEqual(JSON.parse(notes[0]!.data), { name: "OpenAI 正式", assetKind: "provider", wsName: "演示空间", credentials: true });
  // 目标的模型连接列表里能看到；列表与 bootstrap 不带 Key
  const list = await call(OWNER, "/resources", "GET", undefined, B);
  assert.ok(list.body.some((x: any) => x.id === r.body.id && x.hasSecret === true));
  noSecret(list.text, "资源列表");
  // 源删掉后副本照常
  assert.equal((await call(OWNER, `/resources/${src}`, "DELETE")).status, 200);
  assert.equal(await resourceSecret(ctxOf(B), r.body.id), KEY);
});

test("复制后设为默认：目标的默认模型与 Kumi 用的模型都换成它，Kumi 不再落到演示模型", async () => {
  await kumiAgentId(ctxOf(B2));
  assert.equal(await kumiUsesDemoModel(B2), true, "新空间没接模型：Kumi 落到演示模型");
  const boot0 = await call(OWNER, "/bootstrap", "GET", undefined, B2);
  assert.equal(boot0.body.assistant.demoModel, true);
  const src = await make({ name: "Kumi 要用的" });
  const r = await copy(src, B2, { makeDefault: true });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.madeDefault, true);
  noSecret(r.text, "响应");
  assert.equal(await storedDefaultProviderId(B2), r.body.id);
  assert.equal((await assistantSettings(B2))?.providerId, r.body.id);
  assert.equal(await kumiUsesDemoModel(B2), false);
  const boot = await call(OWNER, "/bootstrap", "GET", undefined, B2);
  assert.equal(boot.body.assistant.demoModel, false);
  noSecret(boot.text, "bootstrap");
  // Kumi 这次运行的有效配置用的就是它
  const kumiRow = await resource(ctxOf(B2), boot.body.assistant.agentId, "agent");
  const cfg = await resolveKumiConfig(ctxOf(B2), kumiRow);
  assert.equal(cfg.providerId, r.body.id);
  assert.equal(cfg.model, "gpt-test");
  assert.equal((await findRows("audit", { workspaceId: B2, action: "settings.defaultModel", target: r.body.id })).length, 1);
  assert.equal((await findRows("audit", { workspaceId: B2, action: "assistant.settings.update" })).length, 1);
});

test("测试没通过：照样复制，但不设为默认（Kumi 不受影响）；错误文案里没有 Key", async () => {
  const before = await storedDefaultProviderId(B3);
  const src = await make({ name: "过期的 Key", key: BAD_KEY });
  const { out: r, logs } = await captureLogs(() => copy(src, B3, { makeDefault: true }));
  assert.equal(r.status, 201, r.text);
  noSecret(r.text, "响应");
  noSecret(logs, "日志");
  assert.equal(r.body.test.ok, false);
  assert.match(r.body.test.message, /拒绝了这个 API Key/);
  assert.equal(r.body.madeDefault, false);
  assert.ok(r.body.notes.some((x: string) => /没有设为默认模型/.test(x)), r.text);
  assert.equal(await storedDefaultProviderId(B3), before);
  assert.equal((await assistantSettings(B3))?.providerId, undefined);
});

test("没有 API Key 的连接：不用确认、复制成功、说明没测", async () => {
  const src = await make({ name: "本地无 Key", key: null });
  const p = await call(OWNER, `/providers/${src}/copy-preview`);
  assert.deepEqual(p.body, { credentials: { kinds: [] } });
  const r = await copy(src, B3, { confirm: false });
  assert.equal(r.status, 201, r.text);
  assert.deepEqual(r.body.credentials, { apiKey: false });
  assert.equal(r.body.test.ok, null);
  assert.match(r.body.test.message, /没有 API Key/);
});

test("带走 API Key 要先确认：没确认 400 confirm_credentials、什么都不建；预览只给类别", async () => {
  const src = await make();
  const before = (await findRows("assets", { kind: "provider", workspaceId: B })).length;
  const r = await copy(src, B, { confirm: false });
  assert.equal(r.status, 400, r.text);
  assert.equal(r.body.code, "confirm_credentials");
  noSecret(r.text, "错误");
  assert.equal((await findRows("assets", { kind: "provider", workspaceId: B })).length, before);
  const p = await call(OWNER, `/providers/${src}/copy-preview`);
  assert.deepEqual(p.body, { credentials: { kinds: ["api_key"] } });
  noSecret(p.text, "预览");
  assert.equal((await call(MEMBER, `/providers/${src}/copy-preview`)).status, 403);
});

test("权限：源或目标不是所有者、不在目标里、不存在的空间、同一个空间、API Key、未登录——都拒绝，且没有建出任何东西", async () => {
  const src = await make();
  const before = (await findRows("assets", { kind: "provider" })).length;
  const cases: [string, Awaited<ReturnType<typeof copy>>, number][] = [
    ["目标里只是编辑者", await copy(src, C), 403],
    ["不在目标里", await copy(src, D), 403],
    ["不存在的工作空间", await copy(src, "ws_nope"), 403],
    ["同一个空间", await copy(src, A), 400],
    ["源里是成员", await copy(src, B, { cookie: MEMBER }), 403],
    ["源里是编辑者（目标里是所有者）", await copy(src, B, { cookie: EDITOR }), 403],
    ["不存在的连接", await copy("prv_nope", B), 404],
  ];
  for (const [why, r, status] of cases) {
    assert.equal(r.status, status, `${why}：${r.text}`);
    noSecret(r.text, `错误（${why}）`);
  }
  // 不在目标里、不存在、不是所有者：同一句话，不透露那个空间存在与否
  assert.equal(cases[0]![1].body.error, cases[1]![1].body.error);
  assert.equal(cases[1]![1].body.error, cases[2]![1].body.error);
  const key = "kumi_test_pcopy_" + Math.random().toString(36).slice(2);
  await insertRow("api_keys", { id: "key_pcp", workspaceId: A, userId: "u_pcp_u", name: "k", hash: sha(key), role: "owner", agentIds: "[]", createdAt: Date.now(), lastUsedAt: null, expiresAt: null, revokedAt: null });
  const viaKey = await call("", `/providers/${src}/copy`, "POST", { workspaceId: B, confirmCredentials: true }, A, { authorization: `Bearer ${key}` });
  assert.equal(viaKey.status, 403, viaKey.text);
  assert.equal((await call("", `/providers/${src}/copy-preview`, "GET", undefined, A, { authorization: `Bearer ${key}` })).status, 403);
  assert.equal((await call("", `/providers/copy-sources`, "GET", undefined, B, { authorization: `Bearer ${key}` })).status, 403);
  assert.equal((await call("", `/providers/${src}/copy`, "POST", { workspaceId: B })).status, 401);
  // 多余字段一律拒绝（不接受随请求带的 Key / 地址）
  assert.equal((await call(OWNER, `/providers/${src}/copy`, "POST", { workspaceId: B, confirmCredentials: true, secret: "x" })).status, 400);
  assert.equal((await findRows("assets", { kind: "provider" })).length, before, "被拒绝时一个连接都没建");
  assert.equal((await findRows("audit", { action: "provider.copy_out", target: src })).length, 0);
});

test("平台托管的「Kumi 模型」不能复制、不能预览，也不出现在候选里", async () => {
  const sys = { workspaceId: A, userId: "u_pcp_u", role: "owner" as const, system: true };
  const kumi = await createAsset(sys, "provider", "Kumi 模型", { protocol: "kumi", model: "" });
  const r = await copy(kumi.id, B);
  assert.equal(r.status, 400, r.text);
  assert.match(r.body.error, /Kumi 模型由平台提供/);
  assert.equal((await call(OWNER, `/providers/${kumi.id}/copy-preview`)).status, 400);
  const sources = await call(OWNER, "/providers/copy-sources", "GET", undefined, B);
  assert.equal(sources.status, 200, sources.text);
  assert.ok(!sources.body.some((w: any) => w.providers.some((p: any) => p.id === kumi.id)));
});

test("重名换「名称 (2)」；同时复制两次也不撞名", async () => {
  const src = await make({ name: "重名模型" });
  const first = await copy(src, B);
  const second = await copy(src, B);
  assert.equal(first.status, 201, first.text);
  assert.equal(second.status, 201, second.text);
  assert.equal(first.body.name, "重名模型");
  assert.equal(second.body.name, "重名模型 (2)");
  assert.equal(second.body.renamed, true);
  assert.ok(second.body.notes.some((x: string) => x.includes("重名模型 (2)")));
  const race = await make({ name: "并发模型" });
  const [a, b] = await Promise.all([copy(race, B), copy(race, B)]);
  assert.equal(a.status, 201, a.text);
  assert.equal(b.status, 201, b.text);
  assert.deepEqual([a.body.name, b.body.name].sort(), ["并发模型", "并发模型 (2)"]);
});

test("与新建同一套校验：源里的地址是内网（库里被改坏）→ 400，什么都不建、Key 不进错误", async () => {
  const src = await make({ name: "内网地址" });
  const a = await findRow("assets", { id: src });
  const row = await findRow("asset_providers", { id: a!.locatorId });
  const { repo } = await import("../server/db/data-source.ts");
  const { AssetProviders } = await import("../server/db/entities.ts");
  await repo(AssetProviders).update({ id: a!.locatorId }, { config: JSON.stringify({ ...JSON.parse(row!.config), baseUrl: "http://10.0.0.8/v1" }) } as never);
  const before = (await findRows("assets", { kind: "provider", workspaceId: B })).length;
  const r = await copy(src, B);
  assert.equal(r.status, 400, r.text);
  assert.match(r.body.error, /内网/);
  noSecret(r.text, "错误");
  assert.equal((await findRows("assets", { kind: "provider", workspaceId: B })).length, before);
  // 协议被改坏同样拒绝
  await repo(AssetProviders).update({ id: a!.locatorId }, { config: JSON.stringify({ ...JSON.parse(row!.config), protocol: "evil" }) } as never);
  assert.equal((await copy(src, B)).status, 400);
});

test("「从其他工作空间复制」的候选：只列自己是所有者的其他空间，只有名称、是不是那边在用的、有没有 Key（不给服务商 / 模型名）；完全一样的连接只列一次", async () => {
  const cand = await make({ name: "候选模型" });
  assert.equal((await copy(cand, B)).status, 201);
  const r = await call(OWNER, "/providers/copy-sources", "GET", undefined, B3);
  assert.equal(r.status, 200, r.text);
  const ids = r.body.map((w: any) => w.workspaceId);
  assert.ok(ids.includes(A));
  assert.ok(!ids.includes(B3), "不含当前空间");
  assert.ok(!ids.includes(C) && !ids.includes(D), "不含不是所有者的空间");
  const a = r.body.find((w: any) => w.workspaceId === A);
  const p = a.providers.find((x: any) => x.name === "候选模型");
  assert.deepEqual(Object.keys(p).sort(), ["hasSecret", "id", "inUse", "name"]);
  assert.ok(!r.text.includes("gpt-test"), "不带模型名");
  noSecret(r.text, "候选");
  assert.ok(!r.text.includes(MODEL_URL), "不带地址");
  // 同名、同模型、同地址的连接（例如复制出去的副本）跨空间只列一次
  const names = r.body.flatMap((w: any) => w.providers.map((x: any) => x.name));
  assert.equal(names.filter((n: string) => n === "候选模型").length, 1);
  // 在当前空间不是所有者：不给候选
  assert.equal((await call(EDITOR, "/providers/copy-sources", "GET", undefined, A)).status, 403);
});

test("kumiUsesDemoModel：没有连接 / 只有没 Key 的连接 → 演示；有 Key 的连接或「Kumi 助手」里选了 → 不是演示", async () => {
  const W = "ws_pcp_demo";
  await seedWorkspace({ workspaceId: W, userId: "u_pcp_d", name: "判断" });
  const ctx = { workspaceId: W, userId: "u_pcp_d", role: "owner" as const };
  await kumiAgentId(ctx);
  assert.equal(await kumiUsesDemoModel(W), true);
  const { addResource } = await import("../server/store");
  const noKey = await addResource(ctx, "provider", "没 Key", providerData());
  assert.equal(await kumiUsesDemoModel(W), true, "没 Key 的连接不算默认模型");
  const { updateAssistantSettings } = await import("../server/engine/kumi.ts");
  await updateAssistantSettings(ctx, { providerId: noKey.id });
  assert.equal(await kumiUsesDemoModel(W), false, "Kumi 助手里明确选了它：不是演示（会用它）");
  await updateAssistantSettings(ctx, { providerId: null });
  assert.equal(await kumiUsesDemoModel(W), true);
  await addResource(ctx, "provider", "有 Key", providerData(), KEY);
  assert.equal(await kumiUsesDemoModel(W), false);
  assert.equal((await resources(ctx, "provider")).length, 2);
});
