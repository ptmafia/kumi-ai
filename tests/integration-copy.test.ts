/**
 * 复制系统集成到调用者管理的另一个工作空间（server/integrations/copy.ts、POST /api/integrations/:id/copy）：
 * 权限（源 / 目标都要是所有者；只是成员、编辑者、不在目标里、同一个空间、API Key 一律拒绝）、
 * 凭据不外泄（响应、日志、审计、错误里都没有 token；库里是重新加密的另一份密文）、
 * 重新加密后在目标可用（假平台核对收到的 token）、重复复制换标识与名称、源被删后目标照常、
 * 每个人凭据只带调用者本人的、OAuth 的 refresh token 一并带走并提示、客户端凭据的缓存 token 不带、凭据失效时人话报错。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRows, findRow } from "./helpers/db.ts";

await setupTestDb("integration-copy");
await import("../server/assets/hooks");
const { addMember } = await import("./helpers/apps.ts");
const { handleApi } = await import("../server/api.ts");
const { sha, resource } = await import("../server/store");
const { callIntegration } = await import("../server/integrations/engine.ts");
const { getCredential } = await import("../server/integrations/credentials.ts");
const { slugCandidate, nameCandidate, probeAction } = await import("../server/integrations/copy.ts");

const TOKEN = "meta-secret-token-abc123";
const USER_TOKEN = "personal-token-owner-777";
const OTHER_USER_TOKEN = "personal-token-member-888";
const CLIENT_SECRET = "client-secret-zzz999";
const REFRESH = "refresh-token-qqq555";
const SECRETS = [TOKEN, USER_TOKEN, OTHER_USER_TOKEN, CLIENT_SECRET, REFRESH, "cc-cached-token-1"];

// ---- 假平台：/v1/me 只认指定的 Bearer token ----
const seen: string[] = [];
const valid = new Set([TOKEN, USER_TOKEN, OTHER_USER_TOKEN, "oauth-access-1", "cc-fresh-token"]);
const platform: Server = createServer((req, res) => {
  const u = new URL(req.url!, "http://x");
  const auth = String(req.headers.authorization ?? "");
  seen.push(auth);
  if (u.pathname === "/token") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ access_token: "cc-fresh-token", token_type: "Bearer", expires_in: 3600 }));
  }
  if (!valid.has(auth.replace(/^Bearer /, ""))) {
    res.writeHead(401, { "content-type": "application/json" });
    return res.end(JSON.stringify({ error: "invalid_token", echo: auth }));
  }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ id: "act_1", name: "Demo" }));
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

// ---- 工作空间与人 ----
// U：A、B 的所有者，C 的编辑者，不在 D；M：A 的成员；E：A 的编辑者；X：C、D 的所有者
const A = "ws_cpy_a", B = "ws_cpy_b", C = "ws_cpy_c", D = "ws_cpy_d";
await seedWorkspace({ workspaceId: A, userId: "u_cpy_u", name: "Martech" });
await seedWorkspace({ workspaceId: B, userId: "u_cpy_u", name: "演示 · Meta 投放盯盘", member: false });
await insertRow("memberships", { workspaceId: B, userId: "u_cpy_u", role: "owner" });
await seedWorkspace({ workspaceId: C, userId: "u_cpy_x", name: "别人的" });
await seedWorkspace({ workspaceId: D, userId: "u_cpy_y", name: "不相干" });
await insertRow("memberships", { workspaceId: C, userId: "u_cpy_u", role: "editor" });
await addMember(A, "u_cpy_m", "member");
await addMember(A, "u_cpy_e", "editor");
await insertRow("memberships", { workspaceId: B, userId: "u_cpy_e", role: "owner" });
// O2：A 的另一位所有者（复制后要收到站内通知）
await addMember(A, "u_cpy_o2", "owner");
const U = { workspaceId: A, userId: "u_cpy_u", role: "owner" as const };
const UB = { workspaceId: B, userId: "u_cpy_u", role: "owner" as const };
const cookieOf = async (userId: string) => {
  await insertRow("auth_sessions", { token: sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=tok_${userId}`;
};
const OWNER = await cookieOf("u_cpy_u");
const MEMBER = await cookieOf("u_cpy_m");
const EDITOR = await cookieOf("u_cpy_e");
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
  for (const x of SECRETS) assert.ok(!s.includes(x), `${where} 里出现了凭据 ${x}`);
};

const actions = [
  { name: "get_campaign", title: "读取活动", description: "", method: "GET", path: "/campaigns/{id}", input: { type: "object", properties: { id: { type: "string" } }, required: ["id"] }, effect: "read" },
  { name: "me", title: "当前账号", description: "", method: "GET", path: "/me", input: { type: "object", properties: {} }, effect: "read" },
  { name: "pause", title: "暂停", description: "", method: "POST", path: "/pause", input: { type: "object", properties: {} }, effect: "write" },
];
let n = 0;
const make = async (o: { slug?: string; name?: string; auth?: any; scope?: "workspace" | "user"; envelope?: object; status?: "draft" | "ready" } = {}) => {
  const slug = o.slug ?? `meta-${++n}`;
  const r = await call(OWNER, "/resources", "POST", {
    kind: "integration",
    name: o.name ?? `Meta ${n}`,
    data: { slug, description: "Meta 广告", baseUrl: PLATFORM + "/v1", auth: o.auth ?? { type: "bearer" }, credentialScope: o.scope ?? "workspace", headers: {}, actions, status: o.status ?? "ready" },
    ...(o.envelope ? { secret: JSON.stringify(o.envelope) } : {}),
  });
  assert.equal(r.status, 201, r.text);
  return r.body.id as string;
};
const copy = (id: string, target: string, cookie = OWNER, ws = A, confirm = true) => call(cookie, `/integrations/${id}/copy`, "POST", { workspaceId: target, ...(confirm ? { confirmCredentials: true } : {}) }, ws);

/** 抓住这段时间里所有 console 输出（核对日志里没有凭据） */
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

test("候选标识与名称、连接测试用的动作", () => {
  assert.equal(slugCandidate("meta-ads", 1), "meta-ads");
  assert.equal(slugCandidate("meta-ads", 2), "meta-ads-2");
  const long = "a" + "b".repeat(39);
  assert.equal(slugCandidate(long, 12).length, 40);
  assert.ok(slugCandidate(long, 12).endsWith("-12"));
  assert.equal(nameCandidate("Meta", 2), "Meta (2)");
  assert.equal(probeAction({ actions } as any)?.name, "me", "跳过要路径参数 / 必填参数的、跳过写操作");
  assert.equal(probeAction({ actions: [actions[0], actions[2]] } as any), null);
});

test("复制到自己管理的另一个空间：定义、已发布、凭据重新加密，目标立即可用；响应、日志、审计里没有凭据", async () => {
  const src = await make({ slug: "meta-ads", name: "Meta 广告", envelope: { token: TOKEN } });
  seen.length = 0;
  const { out: r, logs } = await captureLogs(() => copy(src, B));
  assert.equal(r.status, 201, r.text);
  noSecret(r.text, "响应");
  noSecret(logs, "日志");
  assert.equal(r.body.workspaceId, B);
  assert.equal(r.body.workspaceName, "演示 · Meta 投放盯盘");
  assert.equal(r.body.slug, "meta-ads");
  assert.equal(r.body.name, "Meta 广告");
  assert.equal(r.body.renamed, false);
  assert.equal(r.body.status, "ready");
  assert.deepEqual(r.body.credentials, { workspace: true, user: false });
  assert.equal(r.body.test.ok, true, JSON.stringify(r.body.test));
  assert.equal(r.body.test.action, "me");
  assert.match(r.body.test.message, /连接正常/);
  // 假平台收到的是正确的 token
  assert.deepEqual(seen, ["Bearer " + TOKEN]);

  // 目标里是独立的资产：动作、地址都在；工作空间 B 里能调通
  const copied = await resource(UB, r.body.id, "integration");
  assert.equal(copied.workspaceId, B);
  assert.equal(copied.data.actions.length, 3);
  assert.equal(copied.data.status, "ready");
  const out = await callIntegration(UB, copied as any, "me", {});
  assert.equal(out.status, 200);

  // 库里：两份密文不同（重新加密），解出来相同
  const srcAsset = await findRow("assets", { id: src });
  const dstAsset = await findRow("assets", { id: r.body.id });
  const srcRow = await findRow("asset_integrations", { id: srcAsset!.locatorId });
  const dstRow = await findRow("asset_integrations", { id: dstAsset!.locatorId });
  assert.ok(srcRow!.secret && dstRow!.secret);
  assert.notEqual(srcRow!.secret, dstRow!.secret);
  noSecret(String(dstRow!.secret), "库里的密文");
  assert.deepEqual(await getCredential(UB, copied as any), { token: TOKEN });

  // 两边审计：源 copy_out、目标 copy_in + 连接测试的 integration.call；详情里没有凭据
  const outA = await findRows("audit", { workspaceId: A, action: "integration.copy_out", target: src });
  const inB = await findRows("audit", { workspaceId: B, action: "integration.copy_in", target: r.body.id });
  const callB = await findRows("audit", { workspaceId: B, action: "integration.call", target: r.body.id });
  assert.equal(outA.length, 1);
  assert.equal(inB.length, 1);
  assert.equal(callB.length, 1);
  assert.equal(JSON.parse(outA[0]!.detail).targetWorkspaceId, B);
  assert.equal(JSON.parse(inB[0]!.detail).sourceWorkspaceId, A);
  for (const row of [...outA, ...inB, ...callB]) noSecret(String(row.detail), "审计");
  // 目标的集成列表里能看到，并且是已连接
  const conns = await call(OWNER, "/integrations/connections", "GET", undefined, B);
  assert.equal(conns.body[r.body.id].connected, true);
  noSecret(conns.text, "连接状态");
});

test("重复复制：标识与名称换下一个空位；源删除后目标不受影响", async () => {
  const src = await make({ slug: "meta-dup", name: "Meta 重复", envelope: { token: TOKEN } });
  const first = await copy(src, B);
  const second = await copy(src, B);
  assert.equal(first.status, 201, first.text);
  assert.equal(second.status, 201, second.text);
  assert.equal(second.body.slug, "meta-dup-2");
  assert.equal(second.body.name, "Meta 重复 (2)");
  assert.equal(second.body.renamed, true);
  assert.ok(second.body.notes.some((x: string) => x.includes("meta-dup-2")));
  noSecret(second.text, "响应");

  const del = await call(OWNER, `/resources/${src}`, "DELETE");
  assert.ok(del.status === 200 || del.status === 204, del.text);
  for (const id of [first.body.id, second.body.id]) {
    const r = await resource(UB, id, "integration");
    const out = await callIntegration(UB, r as any, "me", {});
    assert.equal(out.status, 200, "源删除后目标照常调用");
    assert.deepEqual(await getCredential(UB, r as any), { token: TOKEN });
  }
});

test("权限：源或目标不是所有者、不在目标里、同一个空间、API Key、不存在的集成——都拒绝，且没有建出任何东西", async () => {
  const src = await make({ envelope: { token: TOKEN } });
  const before = (await findRows("assets", { kind: "integration" })).length;
  const cases: [string, Awaited<ReturnType<typeof copy>>, number][] = [
    ["目标里只是编辑者", await copy(src, C), 403],
    ["不在目标里", await copy(src, D), 403],
    ["不存在的工作空间", await copy(src, "ws_nope"), 403],
    ["同一个空间", await copy(src, A), 400],
    ["源里是成员", await copy(src, B, MEMBER), 403],
    ["源里是编辑者（目标里是所有者）", await copy(src, B, EDITOR), 403],
    ["不存在的集成", await copy("int_nope", B), 404],
  ];
  for (const [why, r, status] of cases) {
    assert.equal(r.status, status, `${why}：${r.text}`);
    noSecret(r.text, `错误（${why}）`);
  }
  // 不在目标里与不是所有者同一句话：不透露那个空间存在与否
  assert.equal(cases[0]![1].body.error, cases[1]![1].body.error);
  assert.equal(cases[1]![1].body.error, cases[2]![1].body.error);
  // API Key 不能复制
  // 直接插一把「所有者」角色的 Key（正常建不出来）：即使角色够，API Key 也不能复制
  const key = "kumi_test_copy_" + Math.random().toString(36).slice(2);
  await insertRow("api_keys", { id: "key_cpy", workspaceId: A, userId: "u_cpy_u", name: "k", hash: sha(key), role: "owner", agentIds: "[]", createdAt: Date.now(), lastUsedAt: null, expiresAt: null, revokedAt: null });
  const viaKey = await call("", `/integrations/${src}/copy`, "POST", { workspaceId: B }, A, { authorization: `Bearer ${key}` });
  assert.equal(viaKey.status, 403, viaKey.text);
  // 未登录
  assert.equal((await call("", `/integrations/${src}/copy`, "POST", { workspaceId: B })).status, 401);
  assert.equal((await findRows("assets", { kind: "integration" })).length, before, "被拒绝时一个资产都没建");
  assert.equal((await findRows("audit", { action: "integration.copy_out", target: src })).length, 0);
});

test("每个人连自己账号的集成：只带调用者本人的连接，别人的不带", async () => {
  const src = await make({ scope: "user", status: "draft" });
  assert.equal((await call(OWNER, `/integrations/${src}/credentials`, "PUT", { scope: "user", credentials: { token: USER_TOKEN } })).status, 200);
  assert.equal((await call(MEMBER, `/integrations/${src}/credentials`, "PUT", { scope: "user", credentials: { token: OTHER_USER_TOKEN } })).status, 200);
  seen.length = 0;
  const r = await copy(src, B);
  assert.equal(r.status, 201, r.text);
  noSecret(r.text, "响应");
  assert.deepEqual(r.body.credentials, { workspace: false, user: true });
  assert.equal(r.body.status, "draft", "源是草稿，目标也是草稿");
  assert.equal(r.body.test.ok, true);
  assert.deepEqual(seen, ["Bearer " + USER_TOKEN], "连接测试用的是调用者自己的连接");
  assert.ok(r.body.notes.some((x: string) => x.includes("各自连接")));
  const rows = await findRows("integration_credentials", { integrationId: r.body.id });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.userId, "u_cpy_u");
  assert.equal(rows[0]!.workspaceId, B);
  noSecret(String(rows[0]!.secret), "库里的密文");
});

test("授权码 OAuth：令牌不复制（只带 Client ID 与 Client Secret），目标是「还没授权」、要在那边授权一次；客户端凭据的缓存 token 不带", async () => {
  const oauthAuth = { type: "oauth2", oauth: { authorizeUrl: PLATFORM + "/authorize", tokenUrl: PLATFORM + "/token", scopes: ["ads_read"], clientId: "cid-1" } };
  const env = { clientSecret: CLIENT_SECRET, oauth: { accessToken: "oauth-access-1", refreshToken: REFRESH, expiresAt: Date.now() + 86_400_000 } };
  const src = await make({ auth: oauthAuth, envelope: env });
  const preview = await call(OWNER, `/integrations/${src}/copy-preview`);
  assert.equal(preview.status, 200, preview.text);
  assert.deepEqual(preview.body, { workspace: { kinds: ["client_secret"], headers: 0 }, user: false, needsAuthorization: true });
  seen.length = 0;
  const r = await copy(src, B);
  assert.equal(r.status, 201, r.text);
  noSecret(r.text, "响应");
  assert.deepEqual(seen, [], "没拿任何令牌去调平台");
  assert.equal(r.body.test.ok, false);
  assert.equal(r.body.test.needsAuthorization, true);
  assert.match(r.body.test.message, /授权一次/);
  assert.equal(r.body.status, "draft", "还没授权，过不了发布前检查");
  assert.match(r.body.publishProblem, /还没有授权/);
  const copied = await resource(UB, r.body.id, "integration");
  assert.equal(copied.data.auth.oauth.clientId, "cid-1");
  assert.deepEqual(await getCredential(UB, copied as any), { clientSecret: CLIENT_SECRET }, "只有 Client Secret，没有 access / refresh token");
  const conn = await call(OWNER, `/integrations/${r.body.id}/connection`, "GET", undefined, B);
  assert.equal(conn.body.connected, false);
  // 源的授权原样不动
  assert.deepEqual(await getCredential(U, (await resource(U, src, "integration")) as any), env);

  const ccAuth = { type: "oauth2", oauth: { grantType: "client_credentials", tokenUrl: PLATFORM + "/token", scopes: [], clientId: "cid-2" } };
  const cc = await make({ auth: ccAuth, envelope: { clientSecret: CLIENT_SECRET, oauth: { accessToken: "cc-cached-token-1", expiresAt: Date.now() + 3600_000 } }, status: "draft" });
  seen.length = 0;
  const r2 = await copy(cc, B);
  assert.equal(r2.status, 201, r2.text);
  noSecret(r2.text, "响应");
  const copied2 = await resource(UB, r2.body.id, "integration");
  const env2 = await getCredential(UB, copied2 as any);
  assert.equal(env2?.clientSecret, CLIENT_SECRET);
  assert.equal(env2?.oauth?.accessToken, "cc-fresh-token", "缓存的 token 不带走：目标用自己的 Client Secret 换了新的");
  assert.ok(!(seen as string[]).includes("Bearer cc-cached-token-1"), "目标从没用过源的缓存 token");
  assert.equal(r2.body.test.ok, true, JSON.stringify(r2.body.test));
});

test("带走全空间凭据要先确认：没确认 400 confirm_credentials（只给类别）、什么都不建；预览列出类别；没有全空间凭据的不用确认", async () => {
  const src = await make({ envelope: { token: TOKEN, headers: { "x-extra": "h1" } } });
  const before = (await findRows("assets", { kind: "integration", workspaceId: B })).length;
  const r = await copy(src, B, OWNER, A, false);
  assert.equal(r.status, 400, r.text);
  assert.equal(r.body.code, "confirm_credentials");
  noSecret(r.text, "错误");
  assert.ok(!r.text.includes("h1"));
  assert.equal((await findRows("assets", { kind: "integration", workspaceId: B })).length, before);
  const p = await call(OWNER, `/integrations/${src}/copy-preview`);
  assert.deepEqual(p.body, { workspace: { kinds: ["token", "headers"], headers: 1 }, user: false, needsAuthorization: false });
  noSecret(p.text, "预览");
  assert.ok(!p.text.includes("h1"));
  // 预览同样只给源空间的所有者
  assert.equal((await call(MEMBER, `/integrations/${src}/copy-preview`)).status, 403);
  const bare = await make({ status: "draft" });
  assert.equal((await copy(bare, B, OWNER, A, false)).status, 201);
});

test("复制后：源空间的其他所有者收到站内通知（不含凭据，操作者本人不收）；目标审计里有 resource.create", async () => {
  const src = await make({ name: "Meta 通知", envelope: { token: TOKEN } });
  const r = await copy(src, B);
  assert.equal(r.status, 201, r.text);
  const notes = await findRows("notifications", { workspaceId: A, kind: "integration_copied", assetId: src });
  assert.deepEqual(notes.map((x: any) => x.userId), ["u_cpy_o2"]);
  assert.equal(notes[0]!.actorId, "u_cpy_u");
  assert.deepEqual(JSON.parse(notes[0]!.data), { name: "Meta 通知", assetKind: "integration", wsName: "演示 · Meta 投放盯盘", credentials: true });
  noSecret(String(notes[0]!.data), "通知");
  const created = await findRows("audit", { workspaceId: B, action: "resource.create", target: r.body.id });
  assert.equal(created.length, 1);
  assert.equal(JSON.parse(created[0]!.detail).kind, "integration");
  noSecret(String(created[0]!.detail), "审计");
});

test("定义走与新建同一套校验：库里的定义坏了（地址不是 http）→ 400，什么都不建", async () => {
  const src = await make({ envelope: { token: TOKEN } });
  const a = await findRow("assets", { id: src });
  const { repo } = await import("../server/db/data-source.ts");
  const { AssetIntegrations } = await import("../server/db/entities.ts");
  const row = await findRow("asset_integrations", { id: a!.locatorId });
  await repo(AssetIntegrations).update({ id: a!.locatorId }, { config: JSON.stringify({ ...JSON.parse(row!.config), baseUrl: "ftp://evil.example/v1" }) } as never);
  const before = (await findRows("assets", { kind: "integration", workspaceId: B })).length;
  const r = await copy(src, B);
  assert.equal(r.status, 400, r.text);
  noSecret(r.text, "错误");
  assert.equal((await findRows("assets", { kind: "integration", workspaceId: B })).length, before);
});

test("同时复制两次到同一个空间：标识不冲突，两份都建成", async () => {
  const src = await make({ slug: "meta-race", envelope: { token: TOKEN } });
  const [a, b] = await Promise.all([copy(src, B), copy(src, B)]);
  assert.equal(a.status, 201, a.text);
  assert.equal(b.status, 201, b.text);
  assert.deepEqual([a.body.slug, b.body.slug].sort(), ["meta-race", "meta-race-2"]);
});

test("试连的文案经过脱敏：集成名里混进了令牌也不会原样出现在结果文案里", async () => {
  const src = await make({ name: "坏名字 " + TOKEN, envelope: { token: TOKEN } });
  // 指向一个没人听的端口：引擎报「无法连接「{name}」」
  const a = await findRow("assets", { id: src });
  const { repo } = await import("../server/db/data-source.ts");
  const { AssetIntegrations } = await import("../server/db/entities.ts");
  const row = await findRow("asset_integrations", { id: a!.locatorId });
  await repo(AssetIntegrations).update({ id: a!.locatorId }, { config: JSON.stringify({ ...JSON.parse(row!.config), baseUrl: "http://127.0.0.1:9/v1" }) } as never);
  const r = await copy(src, B);
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.test.ok, false);
  assert.ok(!r.body.test.message.includes(TOKEN), r.body.test.message);
});

test("凭据已失效：复制照样完成，连接测试用人话说明，不带 token；没有能直接调的读取动作就说明没测", async () => {
  valid.delete(TOKEN);
  try {
    const src = await make({ envelope: { token: TOKEN } });
    const r = await copy(src, B);
    assert.equal(r.status, 201, r.text);
    noSecret(r.text, "响应");
    assert.equal(r.body.test.ok, false);
    assert.equal(r.body.test.status, 401);
    assert.match(r.body.test.message, /重新填写或授权/);
  } finally {
    valid.add(TOKEN);
  }
  const r = await call(OWNER, "/resources", "POST", {
    kind: "integration",
    name: "只有写",
    data: { slug: "only-write", baseUrl: PLATFORM + "/v1", auth: { type: "bearer" }, actions: [actions[2]], status: "draft" },
    secret: JSON.stringify({ token: TOKEN }),
  });
  const c = await copy(r.body.id, B);
  assert.equal(c.status, 201, c.text);
  assert.equal(c.body.test.ok, null);
  assert.match(c.body.test.message, /没做连接测试/);
  // 没凭据的集成：复制成草稿、说清楚要去填
  const bare = await make({ status: "draft" });
  const c2 = await copy(bare, B);
  assert.equal(c2.status, 201, c2.text);
  assert.deepEqual(c2.body.credentials, { workspace: false, user: false });
  assert.equal(c2.body.test.ok, false);
  assert.match(c2.body.test.message, /还没有可用的凭据/);
});

test("源已发布但目标过不了发布前检查：留在草稿并说明原因", async () => {
  // 已发布的个人凭据集成，但调用者自己没连接：目标里没人连过 → 过不了发布前检查
  const src = await make({ scope: "user", status: "draft" });
  await call(MEMBER, `/integrations/${src}/credentials`, "PUT", { scope: "user", credentials: { token: OTHER_USER_TOKEN } });
  assert.equal((await call(OWNER, `/integrations/${src}/publish`, "POST", {})).status, 200);
  const r = await copy(src, B);
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.status, "draft");
  assert.match(r.body.publishProblem, /还没有成员连接过自己的账号/);
  noSecret(r.text, "响应");
});
