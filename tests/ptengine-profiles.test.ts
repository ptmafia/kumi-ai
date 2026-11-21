/**
 * Ptengine 档案导入与代理（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §14、§15、§15.1、§15.2）。
 * 假 Ptengine 后端（tests/helpers/fake-ptengine-backend.ts）+ 假 Ptengine MCP（回退）。sqlite 与 pg 都跑。
 * - login md5 and 2fa：密码 md5 后发；二次验证没过之前票据不能列档案 / 导入；验证码错了说人话；票据只给发起的人用；
 * - onlyPti rejected：旧版账号直接说明用不了；密码错不区分账号是否存在；
 * - import dedupes by sid per workspace：同一工作空间同一 sid 只导入一次（并发也是）；列表标出已导入；导入时初始化本体的 Ptengine 站点；
 * - renew once under concurrency (two nodes)：两路同时续期只去 Ptengine 换一次、只写一次；没到一半不续；续期被拒 → 需要重新连接 + 通知管理者；
 * - forged auth headers dropped：调用方带的 Authorization / Cookie / uid / sid / x-internal-* / x-account-id 不转发，服务端补档案凭证；
 * - sid in header or body outside profile rejected：头、查询串、JSON 正文任意深度、GraphQL 变量 / 字面量 / 变量默认值里的 sid 都核对；
 * - sse passthrough：SSE 边收边转（第一块先到，不等整段）；
 * - graphql unauthenticated marks reconnect：200 + UNAUTHENTICATED → 409 ptengine_reconnect、档案标需要重新连接、通知；之后不再打 Ptengine；
 *   重新连接（同一个账号登录一次）即恢复；PTX_PROFILE_2FA_* 原样交回并加提示头；
 * - permission by Kumi asset visibility：看得到才能读（看不到 404）；只读成员不能写；写要确认头并记审计；不收 API Key；
 * - profile in use cannot be trashed：本体用它当 Ptengine 站点时进回收站 409 profile_in_use，列出依赖；
 * - ontology ptengine source prefers proxy：同时有 MCP 连接时本体的 Ptengine 来源选导入的档案、经代理取数；站点没导入时回退到 MCP；
 * - Agent 只读工具 ptengine_query：读得到、写被拒、截断。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "localhost,127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
process.env.PTENGINE_LOGIN_PER_10MIN = "1000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { IsNull } from "typeorm";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";
import { md5, startFakeBackend } from "./helpers/fake-ptengine-backend.ts";
import { seedPtRows, startFakePtengine } from "./helpers/fake-ptengine-mcp.ts";

await setupTestDb("ptengine-profiles");
const backend = await startFakeBackend({ today: "2026-11-10" });
process.env.PTENGINE_BACKEND_URL = backend.url;
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const app = await startApp();
const mcp = await startFakePtengine({ today: "2026-11-10" });
after(async () => {
  await stopInflightRuns();
  await app.close();
  await backend.close();
  await mcp.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships, PtengineProfiles, Notifications, Audit, Assets } = await import("../server/db/entities.ts");
const P = await import("../server/integrations/ptengine/profiles.ts");
const { analyzeGraphql } = await import("../server/integrations/ptengine/proxy.ts");
const { runPtengineQuery } = await import("../server/integrations/ptengine/tool.ts");
const { encrypt } = await import("../server/store");

const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" });
const ctx = { workspaceId: ws, userId: ownerRow!.userId, role: "owner" as const };
seedPtRows({ rows: backend.data.rows, today: "2026-11-10" } as never, "2026-11-01", 7);
seedPtRows(mcp, "2026-11-01", 7);

/** 登录到选档案那一步（有二次验证时再填验证码） */
async function loginPick(email: string, password: string, as?: { cookie: string }) {
  const r = await app.request("/ptengine/login", "POST", { email, password }, as);
  assert.equal(r.status, 200, r.text);
  if (r.body.step === "verify") {
    const v = await app.request("/ptengine/login/verify", "POST", { ticket: r.body.ticket, code: "123456" }, as);
    assert.equal(v.status, 200, v.text);
    return v.body;
  }
  return r.body;
}
async function importSids(sids: string[]) {
  const pick = await loginPick("ops@kumi.example", "pw-ops-1");
  const r = await app.request("/ptengine/import", "POST", { ticket: pick.ticket, sids });
  assert.equal(r.status, 200, r.text);
  return r.body;
}
const rowOf = async (sid: string) => (await repo(PtengineProfiles).findOneBy({ workspaceId: ws, sid }))!;
const lastCall = (path: string) => [...backend.calls].reverse().find((c) => c.path.startsWith(path))!;

test("login md5 and 2fa：密码 md5 后发、不落库；开了二次验证要先验证码，没过之前票据什么都做不了；验证码错了说人话；票据只给发起的人用", async () => {
  backend.calls.length = 0;
  const r = await app.request("/ptengine/login", "POST", { email: "twofa@kumi.example", password: "pw-2fa-1" });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.step, "verify");
  const login = backend.calls.find((c) => c.path === "/graphql" && /newPtengineLogin/.test(String(c.body?.query)))!;
  assert.equal(login.body.variables.where.password, md5("pw-2fa-1"), "密码按 md5 发");
  assert.ok(!login.raw.includes("pw-2fa-1"), "明文不出 Kumi");
  assert.equal(login.body.variables.data.remeberMe, false);
  // 没过二次验证：列档案、导入都不行
  assert.equal((await app.request("/ptengine/login/profiles", "POST", { ticket: r.body.ticket })).body.code, "ptengine_verify_required");
  assert.equal((await app.request("/ptengine/import", "POST", { ticket: r.body.ticket, sids: ["site0001"] })).body.code, "ptengine_verify_required");
  // 验证码错
  const bad = await app.request("/ptengine/login/verify", "POST", { ticket: r.body.ticket, code: "000000" });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, "ptengine_code_invalid");
  // 别人拿着这张票据：当作过期
  const member = await app.addMember("editor");
  assert.equal((await app.request("/ptengine/login/verify", "POST", { ticket: r.body.ticket, code: "123456" }, member)).body.code, "ptengine_login_expired");
  // 验证码对：列出这个账号能看到的档案
  const ok = await app.request("/ptengine/login/verify", "POST", { ticket: r.body.ticket, code: "123456" });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.step, "pick");
  assert.deepEqual(ok.body.profiles.map((p: { sid: string }) => p.sid), ["site0001"]);
  // 库里任何地方都没有密码
  const audits = await repo(Audit).find({ where: { workspaceId: ws } });
  assert.ok(!JSON.stringify(audits).includes("pw-2fa-1"));
  // 坏票据
  assert.equal((await app.request("/ptengine/login/profiles", "POST", { ticket: "x".repeat(40) })).body.code, "ptengine_login_expired");
});

test("onlyPti rejected：旧版账号说明用不了、不发票据；密码错与账号不存在同一句话", async () => {
  const old = await app.request("/ptengine/login", "POST", { email: "old@kumi.example", password: "pw-old-1" });
  assert.equal(old.status, 400);
  assert.equal(old.body.code, "ptengine_only_pti");
  assert.ok(!old.body.ticket);
  const wrong = await app.request("/ptengine/login", "POST", { email: "ops@kumi.example", password: "nope" });
  const nobody = await app.request("/ptengine/login", "POST", { email: "nobody@kumi.example", password: "nope" });
  assert.equal(wrong.body.code, "ptengine_login_failed");
  assert.equal(nobody.body.code, "ptengine_login_failed");
  assert.equal(wrong.body.error, nobody.body.error, "不透露账号存不存在");
  // 查看者不能导入
  const viewer = await app.addMember("viewer");
  assert.equal((await app.request("/ptengine/login", "POST", { email: "ops@kumi.example", password: "pw-ops-1" }, viewer)).status, 403);
});

let ukId = "";
let jpId = "";

test("import dedupes by sid per workspace：导入成资产、凭证加密、排续期；再导入同一个 sid 不重复（并发也是）；列表标出已导入", async () => {
  const r = await importSids(["site0001", "site0002"]);
  assert.deepEqual(r.imported.map((x: { sid: string }) => x.sid).sort(), ["site0001", "site0002"]);
  // 初始化：公共本体还没选 Ptengine 站点 → 选上第一个导入的档案（本体的 Ptengine 数据源接通）
  assert.deepEqual(r.ontology, { status: "set", sid: "site0001" });
  const { getOntology } = await import("../server/ontology/defs.ts");
  assert.equal((await getOntology(ctx, "core")).data.settings?.values?.ptengine_profile_id, "site0001");
  ukId = r.imported.find((x: { sid: string }) => x.sid === "site0001").assetId;
  jpId = r.imported.find((x: { sid: string }) => x.sid === "site0002").assetId;
  const row = await rowOf("site0001");
  assert.equal(row.status, "connected");
  assert.equal(row.area, "JP", "区域按登录账号");
  assert.deepEqual(JSON.parse(row.domains), ["uk.kumi.example", "shop.kumi.example"]);
  assert.ok(row.secret && !row.secret.startsWith("h."), "凭证加密存");
  const { getJob } = await import("../server/engine/scheduler.ts");
  const job = await getJob(ws, P.RENEW_JOB, ukId);
  assert.ok(job && Number(job.nextRunAt) === P.renewAtOf(row), "过半续期排上了");
  // 资产：类型、成员可查看、列表冗余
  const a = await app.request(`/assets/${ukId}`);
  assert.equal(a.body.asset.kind, "ptengine_profile");
  assert.equal(a.body.asset.visibility, "view");
  assert.equal(a.body.asset.summary.sid, "site0001");
  // 再导入：已导入的跳过
  const again = await importSids(["site0001"]);
  assert.deepEqual(again.imported, []);
  assert.equal(again.ontology.status, "none", "没有新导入的不碰本体");
  assert.deepEqual(again.skipped, [{ sid: "site0001", reason: "exists", assetId: ukId }]);
  // 并发导入同一个
  const pick1 = await loginPick("ops@kumi.example", "pw-ops-1");
  const pick2 = await loginPick("ops@kumi.example", "pw-ops-1");
  const [x, y] = await Promise.all([app.request("/ptengine/import", "POST", { ticket: pick1.ticket, sids: ["site0003"] }), app.request("/ptengine/import", "POST", { ticket: pick2.ticket, sids: ["site0003"] })]);
  assert.equal(x.body.imported.length + y.body.imported.length, 1, `${x.text} ${y.text}`);
  assert.equal(await repo(PtengineProfiles).countBy({ workspaceId: ws, sid: "site0003" }), 1);
  // 选档案时标出已导入、能打开
  const pick3 = await loginPick("ops@kumi.example", "pw-ops-1");
  const uk = pick3.profiles.find((p: { sid: string }) => p.sid === "site0001");
  assert.deepEqual(uk.imported, { assetId: ukId, trashed: false, canOpen: true });
  // 这个账号看不到的 sid：不导入
  const lost = await app.request("/ptengine/import", "POST", { ticket: pick3.ticket, sids: ["site0009"] });
  assert.deepEqual(lost.body.skipped, [{ sid: "site0009", reason: "not_visible" }]);
  // 审计
  assert.ok((await repo(Audit).find({ where: { workspaceId: ws, action: "ptengine.profile.import" } })).length >= 3);
  // 测试站不留着（后面的本体测试只用两个）
  const t3 = await rowOf("site0003");
  assert.equal((await app.request(`/assets/${t3.id}`, "DELETE")).status, 200);
});

test("renew once under concurrency (two nodes)：两路同时续期只换一次、只写一次；没到一半不续；续期被拒 → 需要重新连接 + 通知管理者", async () => {
  const row0 = await rowOf("site0002");
  // 没到一半
  assert.equal((await P.renewProfile(ws, jpId)).result, "not_due");
  // 造一枚已过半的令牌
  const now = Math.floor(Date.now() / 1000);
  const half = backend.sign("aid-ops", now - 5 * 86400, now + 2 * 86400);
  await repo(PtengineProfiles).update({ id: jpId }, { secret: encrypt(half), tokenIssuedAt: (now - 5 * 86400) * 1000, tokenExpiresAt: (now + 2 * 86400) * 1000 });
  backend.renewCount = 0;
  backend.renewDelayMs = 200;
  const [a, b] = await Promise.all([P.renewProfile(ws, jpId), P.renewProfile(ws, jpId)]);
  backend.renewDelayMs = 0;
  assert.deepEqual([a.result, b.result].sort(), ["busy", "renewed"]);
  assert.equal(backend.renewCount, 1, "只去 Ptengine 换一次");
  const row1 = await rowOf("site0002");
  assert.equal(row1.tokenVer, row0.tokenVer + 1, "只写一次");
  assert.ok(Number(row1.tokenExpiresAt) > (now + 6 * 86400) * 1000, "新凭证有效期计满");
  assert.equal(row1.renewingUntil, null);
  // 续期被拒（凭证被吊销）→ 需要重新连接 + 通知
  const revoked = backend.sign("aid-ops", now - 5 * 86400, now + 2 * 86400);
  backend.valid.delete(revoked);
  await repo(PtengineProfiles).update({ id: jpId }, { secret: encrypt(revoked), tokenIssuedAt: (now - 5 * 86400) * 1000, tokenExpiresAt: (now + 2 * 86400) * 1000 });
  const r = await P.renewProfile(ws, jpId);
  assert.equal(r.result, "reconnect");
  const row2 = await rowOf("site0002");
  assert.equal(row2.status, "reconnect");
  assert.equal(row2.statusReason, "renew_failed");
  const notes = await repo(Notifications).find({ where: { workspaceId: ws, kind: "ptengine_reconnect", assetId: jpId } });
  assert.equal(notes.length, 1);
  assert.equal(notes[0].userId, ctx.userId);
  assert.equal((await repo(Assets).findOneBy({ id: jpId }))!.summary.includes('"status":"reconnect"'), true);
  // 再标一次不重复通知
  await P.markReconnect(ws, jpId, "expired");
  assert.equal(await repo(Notifications).countBy({ workspaceId: ws, kind: "ptengine_reconnect", assetId: jpId }), 1);
  // 重新连接：同一个账号登录一次即恢复，提醒标已读
  const pick = await loginPick("ops@kumi.example", "pw-ops-1");
  const re = await app.request(`/ptengine/profiles/${jpId}/reconnect`, "POST", { ticket: pick.ticket });
  assert.equal(re.status, 200, re.text);
  const row3 = await rowOf("site0002");
  assert.equal(row3.status, "connected");
  assert.equal(row3.statusReason, null);
  assert.ok((await repo(Notifications).findOneBy({ workspaceId: ws, kind: "ptengine_reconnect", assetId: jpId }))!.readAt);
  // 看不到这个档案的账号不能拿来重新连接
  const otherPick = await loginPick("other@kumi.example", "pw-other-1");
  assert.equal((await app.request(`/ptengine/profiles/${jpId}/reconnect`, "POST", { ticket: otherPick.ticket })).body.code, "ptengine_profile_not_visible");
});

test("forged auth headers dropped：调用方的身份头一律不转发，服务端补档案凭证与 sid", async () => {
  const r = await app.request(`/ptengine/${ukId}/rest/insight-like/echo?x=1`, "GET", undefined, {
    headers: { authorization: "Bearer forged", uid: "uid-evil", "x-internal-call": "1", "x-account-id": "aid-evil", "x-forwarded-for": "1.2.3.4", "ptengine-page-path": "/evil0001/x" },
  });
  assert.equal(r.status, 200, r.text);
  const h = lastCall("/insight-like/echo").headers;
  const row = await rowOf("site0001");
  assert.match(String(h.authorization), /^Bearer h\./);
  assert.notEqual(h.authorization, "Bearer forged");
  assert.equal(h.uid, "aid-ops");
  assert.equal(h.sid, "site0001");
  assert.equal(h["ptengine-page-path"], "/site0001/kumi");
  assert.equal(h.cookie, undefined, "Kumi 的登录 Cookie 不出去");
  assert.equal(h["x-internal-call"], undefined);
  assert.equal(h["x-account-id"], undefined);
  assert.equal(h["x-forwarded-for"], undefined);
  assert.ok(row.secret);
  // 响应头只回传几项
  assert.equal(r.body.path, "/insight-like/echo?x=1");
  // 不经代理的：续期、登录、Open API
  assert.equal((await app.request(`/ptengine/${ukId}/rest/renewAuthToken`, "POST", {}, { headers: { "x-kumi-confirm": "write" } })).body.code, "ptengine_denied");
  const login = await app.request(`/ptengine/${ukId}/graphql`, "POST", { query: "query { newPtengineLogin(data:{remeberMe:true}, where:{email:\"a\"}) { token } }" });
  assert.equal(login.body.code, "ptengine_denied");
  const acct = await app.request(`/ptengine/${ukId}/graphql`, "POST", { query: "query A { me: getNewPtengineAccount { ptiPwd } }" });
  assert.equal(acct.body.code, "ptengine_denied", "别名也认得出");
});

test("sid in header or body outside profile rejected：头、查询串、正文任意深度、GraphQL 变量 / 字面量 / 默认值", async () => {
  const bad = async (path: string, method: string, body?: unknown, headers: Record<string, string> = {}) => (await app.request(`/ptengine/${ukId}${path}`, method, body, { headers })).body?.code;
  assert.equal(await bad("/rest/api/v1/data-query", "POST", { profile_id: "site0009", scenario: "traffic_insight", params: {} }), "ptengine_sid_mismatch");
  assert.equal(await bad("/rest/whatever", "POST", { input: { deep: [{ sid: "site0009" }] } }, { "x-kumi-confirm": "write" }), "ptengine_sid_mismatch");
  assert.equal(await bad("/rest/whatever?profileId=site0009", "GET"), "ptengine_sid_mismatch");
  assert.equal(await bad("/rest/whatever", "GET", undefined, { sid: "site0009" }), "ptengine_sid_mismatch");
  assert.equal(await bad("/graphql", "POST", { query: "query Q($input: In!) { getHeatMapData(input: $input) { baseData { pv } } }", variables: { input: { sid: "site0009" } } }), "ptengine_sid_mismatch");
  assert.equal(await bad("/graphql", "POST", { query: 'query { getHeatMapData(input: { sid: "site0009" }) { baseData { pv } } }' }), "ptengine_sid_mismatch");
  assert.equal(await bad("/graphql", "POST", { query: 'query Q($sid: String = "site0009") { getHeatMapData(input: { sid: $sid }) { baseData { pv } } }' }), "ptengine_sid_mismatch");
  assert.equal(await bad("/graphql", "POST", { query: "query { ...F } fragment F on Query { getNewPtengineAccount { ptiPwd } }" }), "ptengine_graphql_unsupported");
  // 自己的 sid：照常
  const ok = await app.request(`/ptengine/${ukId}/rest/api/v1/data-query`, "POST", { profile_id: "site0001", scenario: "traffic_insight", params: { dimension: "date", timeRange: { key: "custom", startTime: "2026-11-01", endTime: "2026-11-02" } } });
  assert.equal(ok.status, 201, ok.text);
  assert.equal(ok.body.results[0].rows.length, 2);
  const gql = await app.request(`/ptengine/${ukId}/graphql`, "POST", { query: 'query Q($sid: String = "site0001") { getHeatMapData(input: { sid: $sid }) { baseData { pv } } }' });
  assert.equal(gql.status, 200, gql.text);
  // 粗解析
  assert.deepEqual(analyzeGraphql("mutation M { a: saveLpoConfig(sid: \"x\") { ok } b }").fields, ["saveLpoConfig", "b"]);
  assert.deepEqual(analyzeGraphql("# c\n{ x(y: \"}\") { z } }").fields, ["x"]);
});

test("sse passthrough：SSE 原样边收边转，第一块不等整段", async () => {
  const t0 = Date.now();
  const r = await fetch(`${app.base}/api/ptengine/${ukId}/rest/stream/sse`, { headers: { cookie: app.cookie, "x-workspace-id": ws, accept: "text/event-stream" } });
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type") ?? "", /event-stream/);
  const reader = r.body!.getReader();
  const first = await reader.read();
  const firstAt = Date.now() - t0;
  assert.match(Buffer.from(first.value!).toString(), /"n":1/);
  let all = Buffer.from(first.value!).toString();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    all += Buffer.from(value).toString();
  }
  const total = Date.now() - t0;
  assert.ok(firstAt < total - 400, `第一块 ${firstAt}ms 就到，整段 ${total}ms`);
  assert.match(all, /\[DONE\]/);
});

test("graphql unauthenticated marks reconnect：200 + UNAUTHENTICATED → 409、档案需要重新连接、通知；之后不再打 Ptengine；2FA 错误原样交回并提示", async () => {
  // 2FA：原样
  const tfa = await app.request(`/ptengine/${ukId}/rest/status/2fa`, "GET");
  assert.equal(tfa.status, 403);
  assert.equal(tfa.body.code, "PTX_PROFILE_2FA_VERIFY_REQUIRED");
  backend.gqlError = { code: "PTX_PROFILE_2FA_BIND_REQUIRED", times: 1 };
  const tfa2 = await fetch(`${app.base}/api/ptengine/${ukId}/graphql`, { method: "POST", headers: { cookie: app.cookie, "x-workspace-id": ws, "content-type": "application/json", origin: app.base }, body: JSON.stringify({ query: "{ getHeatmapPrivilege(profileId: \"site0001\") { heatMapDay } }" }) });
  assert.equal(tfa2.status, 200);
  assert.equal(tfa2.headers.get("x-kumi-ptengine-notice"), "profile_2fa");
  assert.equal((await rowOf("site0001")).status, "connected", "2FA 不是凭证失效");
  // 凭证失效
  backend.gqlError = { code: "UNAUTHENTICATED", times: 1 };
  const r = await app.request(`/ptengine/${ukId}/graphql`, "POST", { query: "{ getHeatmapPrivilege(profileId: \"site0001\") { heatMapDay } }" });
  assert.equal(r.status, 409);
  assert.equal(r.body.code, "ptengine_reconnect");
  assert.equal((await rowOf("site0001")).status, "reconnect");
  assert.equal(await repo(Notifications).countBy({ workspaceId: ws, kind: "ptengine_reconnect", assetId: ukId }), 1);
  const n = backend.calls.length;
  assert.equal((await app.request(`/ptengine/${ukId}/rest/anything`, "GET")).body.code, "ptengine_reconnect");
  assert.equal(backend.calls.length, n, "失效后不再拿旧凭证去打 Ptengine");
  // 详情
  const d = await app.request(`/ptengine/profiles/${ukId}`);
  assert.equal(d.body.status, "reconnect");
  assert.equal(d.body.statusReason, "rejected");
  assert.equal(d.body.canReconnect, true);
  // 401 同样算
  const pick = await loginPick("ops@kumi.example", "pw-ops-1");
  assert.equal((await app.request(`/ptengine/profiles/${ukId}/reconnect`, "POST", { ticket: pick.ticket })).status, 200);
  assert.equal((await app.request(`/ptengine/${ukId}/rest/status/401`, "GET")).body.code, "ptengine_reconnect");
  const pick2 = await loginPick("ops@kumi.example", "pw-ops-1");
  assert.equal((await app.request(`/ptengine/profiles/${ukId}/reconnect`, "POST", { ticket: pick2.ticket })).status, 200);
  assert.equal((await rowOf("site0001")).status, "connected");
});

test("permission by Kumi asset visibility：看得到才能读（看不到 404）；只读不能写；写要确认头并记审计；不收 API Key", async () => {
  const member = await app.addMember("member");
  // 成员可查看（默认分享到工作空间：查看）
  assert.equal((await app.request(`/ptengine/${ukId}/rest/read/echo`, "GET", undefined, member)).status, 200);
  assert.equal((await app.request(`/ptengine/${ukId}/rest/write/echo`, "POST", { a: 1 }, { ...member, headers: { "x-kumi-confirm": "write" } })).body.code, "ptengine_write_forbidden");
  // 读类 POST（data-query）照常
  assert.equal((await app.request(`/ptengine/${ukId}/rest/api/v1/data-query`, "POST", { profile_id: "site0001", scenario: "traffic_insight", params: {} }, member)).status, 201);
  // 改成私有：成员看不到 → 404
  await repo(Assets).update({ id: ukId }, { visibility: "private" });
  assert.equal((await app.request(`/ptengine/${ukId}/rest/read/echo`, "GET", undefined, member)).status, 404);
  assert.equal((await app.request(`/ptengine/profiles/${ukId}`, "GET", undefined, member)).status, 404);
  await repo(Assets).update({ id: ukId }, { visibility: "view" });
  // 所有者写：没确认头 428；有就转发、记审计（Kumi 用户 + 档案 + 请求）
  assert.equal((await app.request(`/ptengine/${ukId}/rest/write/echo`, "POST", { a: 1 })).status, 428);
  const mut = await app.request(`/ptengine/${ukId}/graphql`, "POST", { query: 'mutation { saveLpoConfig(sid: "site0001", data: {}) { ok } }' });
  assert.equal(mut.body.code, "ptengine_write_confirm");
  const w = await app.request(`/ptengine/${ukId}/rest/write/echo`, "POST", { a: 1 }, { headers: { "x-kumi-confirm": "write" } });
  assert.equal(w.status, 200, w.text);
  const audit = (await repo(Audit).find({ where: { workspaceId: ws, action: "ptengine.proxy.write" } })).at(-1)!;
  assert.equal(audit.userId, ctx.userId);
  assert.equal(audit.target, ukId);
  assert.match(JSON.stringify(audit.detail), /POST \/write\/echo/);
  // API Key：不收
  const key = await app.request("/api-keys", "POST", { name: "k" });
  assert.equal(key.status, 201, key.text);
  const viaKey = await fetch(`${app.base}/api/ptengine/${ukId}/rest/read/echo`, { headers: { authorization: `Bearer ${key.body.key}`, "x-workspace-id": ws } });
  assert.equal(viaKey.status, 403);
});

test("profile in use cannot be trashed：本体用它当 Ptengine 站点时 409 profile_in_use，列出依赖；不用了就能进回收站、恢复", async () => {
  const { templatesOverview, applyTemplate } = await import("../server/ontology/templates/apply.ts");
  await templatesOverview(ctx, "zh");
  await applyTemplate(ctx, "b2b", { timezone: "Asia/Tokyo", currency: "JPY", settings: { ptengine_profile_id: "site0001" } }, "zh");
  // 只有导入的档案、没有 Ptengine 的 MCP 连接：发布检查认得档案（不报「系统集成 ptengine 不存在」）
  const { publishCheck } = await import("../server/ontology/publish.ts");
  const check = await publishCheck(ctx, "core");
  assert.ok(!check.problems.some((p: { code: string }) => p.code === "integration_missing" || p.code === "integration_action"), JSON.stringify(check.problems.slice(0, 3)));
  const r = await app.request(`/assets/${ukId}`, "DELETE");
  assert.equal(r.status, 409, r.text);
  assert.equal(r.body.code, "profile_in_use");
  assert.equal(r.body.details.dependents.length, 1);
  const d = await app.request(`/ptengine/profiles/${ukId}`);
  assert.equal(d.body.dependents.length, 1);
  // 日本站没人用：能进回收站、恢复
  assert.equal((await app.request(`/assets/${jpId}`, "DELETE")).status, 200);
  assert.equal((await app.request(`/ptengine/${jpId}/rest/x`, "GET")).status, 404, "回收站里的档案不能经代理用");
  assert.equal((await app.request(`/assets/${jpId}/restore`, "POST", {})).status, 200);
});

test("ontology ptengine source prefers proxy：有 MCP 连接时也选导入的档案、经代理取数；站点没导入时回退到 MCP", async () => {
  const { saveMcpConnection, discoverMcp } = await import("../server/mcp.ts");
  const saved = await saveMcpConnection(ctx, { name: "Ptengine MCP", data: { url: mcp.url, transport: "streamable-http", auth: "none", headers: {}, enabledTools: [], approval: true } });
  await discoverMcp(ctx, saved.id);
  const { platformSources } = await import("../server/ontology/packs/sources.ts");
  const s = (await platformSources(ctx, { platforms: ["ptengine"] }))[0];
  assert.ok(s.integration && s.integration.id.startsWith("ptengine_profile_"), JSON.stringify(s.integration));
  assert.ok(s.candidates.some((c) => c.id === saved.id), "MCP 连接还在候选里（回退）");
  // 站点设置项的候选：Kumi 里导入的档案
  const { settingOptions } = await import("../server/ontology/templates/apply.ts");
  const sites = await settingOptions(ctx, "ptengine_profile_id");
  assert.deepEqual(sites.options.map((x) => x.value).sort(), ["site0001", "site0002"]);
  // 发布后实时取数：经代理（假后端收到 data-query），MCP 不被调用
  const { publish } = await import("../server/ontology/publish.ts");
  const { getOntology } = await import("../server/ontology/defs.ts");
  await publish(ctx, "core");
  const { loadRuntime } = await import("../server/ontology/runtime.ts");
  const { fetchLive } = await import("../server/ontology/live.ts");
  const { invalidateLiveCache } = await import("../server/ontology/live-cache.ts");
  invalidateLiveCache(ws);
  backend.calls.length = 0;
  mcp.calls.length = 0;
  const rt = await loadRuntime(ctx, { ids: [(await getOntology(ctx, "core")).id] });
  const live = await fetchLive(ctx, rt, "site_visit_daily", { range: { from: "2026-11-01", to: "2026-11-03" } });
  assert.deepEqual(live.rows.map((x) => [x.visit_date, x.sessions]).sort(), [["2026-11-01", 180], ["2026-11-02", 360], ["2026-11-03", 540]]);
  const dq = backend.calls.filter((c) => c.path === "/api/v1/data-query");
  assert.equal(dq.length, 1);
  assert.deepEqual(dq[0].body, { profile_id: "site0001", scenario: "traffic_insight", params: { dimension: "date", timeRange: { key: "custom", startTime: "2026-11-01", endTime: "2026-11-03" } } });
  assert.equal(dq[0].headers.sid, "site0001");
  assert.equal(mcp.calls.filter((c) => c.name === "Run-Query").length, 0, "不走 MCP");
  // 站点换成没导入的（MCP 里的 pt_demo01）：回退到 MCP
  const { patchOntology } = await import("../server/ontology/defs.ts");
  const cur = await getOntology(ctx, "core");
  await patchOntology(ctx, "core", { settings: { ...(cur.data.settings as object), values: { ...(cur.data.settings?.values ?? {}), ptengine_profile_id: "pt_demo01" } } as never });
  await publish(ctx, "core").catch(() => undefined);
  invalidateLiveCache(ws);
  const rt2 = await loadRuntime(ctx, { ids: [(await getOntology(ctx, "core")).id] });
  const live2 = await fetchLive(ctx, rt2, "site_visit_daily", { range: { from: "2026-11-01", to: "2026-11-01" } });
  assert.equal(live2.rows.length, 1);
  assert.equal(mcp.calls.filter((c) => c.name === "Run-Query").length, 1, "没导入的站点回退到 MCP");
  // 换回导入的站点（留给后面的测试）
  const cur2 = await getOntology(ctx, "core");
  await patchOntology(ctx, "core", { settings: { ...(cur2.data.settings as object), values: { ...(cur2.data.settings?.values ?? {}), ptengine_profile_id: "site0001" } } as never });
});

test("Agent 只读工具 ptengine_query：按档案读得到（profile_id 自动补、sql 去掉）；写被拒；多个档案要写明哪个", async () => {
  const tc = { ctx } as never;
  const r = (await runPtengineQuery(tc, { profile: "site0001", path: "/api/v1/data-query", body: { scenario: "traffic_insight", params: { dimension: "date", timeRange: { key: "custom", startTime: "2026-11-01", endTime: "2026-11-01" } } } })) as any;
  assert.equal(r.status, 201);
  assert.equal(r.data.results[0].rows.length, 1);
  assert.ok(!JSON.stringify(r.data).includes("SELECT"), "sql 去掉");
  assert.equal(lastCall("/api/v1/data-query").body.profile_id, "site0001");
  await assert.rejects(() => runPtengineQuery(tc, { profile: "site0001", query: 'mutation { saveLpoConfig(sid: "site0001") { ok } }' }), (e: { code?: string }) => e.code === "ptengine_read_only");
  await assert.rejects(() => runPtengineQuery(tc, { path: "/x" }), (e: { status?: number }) => e.status === 400, "两个档案时要写明哪个");
  await assert.rejects(() => runPtengineQuery(tc, { profile: "site0009", path: "/x" }), (e: { status?: number }) => e.status === 404);
  // 本体里能用的：重新连接后清掉通知（之前的已读）
  assert.equal(await repo(Notifications).countBy({ workspaceId: ws, kind: "ptengine_reconnect", readAt: IsNull() }), 0);
});
