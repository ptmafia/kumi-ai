/**
 * Ptengine 体验记录适配器（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 21；server/integrations/ptengine/engage/*、proxy.ts 的服务端内部写）。
 * 假 Ptengine 后端按 backend engagev4 / engagev5 源码语义建模（tests/helpers/fake-ptengine-backend.ts）；不调用任何真实 Ptengine 接口。sqlite 与 pg 都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "localhost,127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
delete process.env.PTENGINE_ABTEST_WRITE;
delete process.env.PTENGINE_V5_PUBLISH_SIDS;
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";

const { startFakeBackend } = await import("./helpers/fake-ptengine-backend.ts");
const { setupTestDb, teardownTestDb, stopInflightRuns } = await import("./helpers/db.ts");
const { startApp } = await import("./helpers/scripted-model.ts");
const backend = await startFakeBackend();
process.env.PTENGINE_BACKEND_URL = backend.url;
await setupTestDb("engage-adapter");
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await backend.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships, PtengineProfiles, AbTests, Audit } = await import("../server/db/entities.ts");
const { createAsset } = await import("../server/assets/repo.ts");
const { encrypt } = await import("../server/store");
const { _resetRateLimitsForTests } = await import("../server/cluster/ratelimit.ts");
const E = await import("../server/integrations/ptengine/engage/index.ts");
const { gzipBase64, v4EngageId, controlIdOf } = await import("../server/integrations/ptengine/engage/v4.ts");
const { decodeGzipBase64, V4_CREATE_MUTATION, PREVIEW_KEY_MUTATION } = await import("../server/integrations/ptengine/engage/wire.ts");
const { callInternalGraphql, callInternalRest } = await import("../server/integrations/ptengine/proxy.ts");
const { loadProfile } = await import("../server/integrations/ptengine/profiles.ts");
const { toWire, ptSelector } = await import("../shared/abtests/diff.ts");

const ws = app.workspace;
const owner = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: owner, role: "owner" as const };
const TZ = "Asia/Tokyo";

beforeEach(async () => {
  await _resetRateLimitsForTests();
  process.env.PTENGINE_ABTEST_WRITE = "on";
  delete process.env.PTENGINE_V5_PUBLISH_SIDS;
  backend.engagePlanLimit.clear();
  backend.engageFail = null;
  for (const a of backend.accounts) delete a.role;
});

let seq = 0;
async function seedProfile(name: string): Promise<{ id: string; sid: string; token: string }> {
  const sid = `eg${String(++seq).padStart(4, "0")}${Math.random().toString(36).slice(2, 6)}`;
  backend.profiles.push({ sid, name, area: "JP", domain: "", primaryDomain: "", timeZone: TZ });
  backend.accounts.find((a) => a.aid === "aid-ops")!.profiles.push(sid);
  const nowSec = Math.floor(Date.now() / 1000);
  const token = backend.sign("aid-ops", nowSec, nowSec + 7 * 86400);
  const a = await createAsset(ctx, "ptengine_profile", name, { sid, area: "JP", status: "connected", domains: [] });
  const t = Date.now();
  await repo(PtengineProfiles).insert({
    id: a.id, workspaceId: ws, sid, area: "JP", accountId: "aid-ops", accountUid: "uid-ops", accountEmail: "ops@kumi.example", timeZone: TZ,
    domains: "[]", status: "connected", statusReason: null, secret: encrypt(token), tokenVer: 1, tokenIssuedAt: t, tokenExpiresAt: t + 86_400_000,
    renewingUntil: null, importedBy: owner, importedAt: t, connectedBy: owner, connectedAt: t, updatedAt: t,
  });
  return { id: a.id, sid, token };
}

async function seedTest(prof: { id: string; sid: string }, engageVersion: "v5" | "v4") {
  const t = Date.now();
  const row = {
    id: `abt_${Math.random().toString(36).slice(2, 12)}`, workspaceId: ws, pageId: `lp_${Math.random().toString(36).slice(2, 10)}`, activePageId: null, profileAssetId: prof.id, sid: prof.sid,
    engageId: null as string | null, engageVersion, status: "publishing", stage: null, error: null, variantDraftSha: "0".repeat(64), variantDraftSize: 0, variantDraftRev: 2, baseVersion: 1,
    settings: "{}", idemKey: null, planId: null, origin: null, createdBy: owner, createdAt: t, updatedAt: t, publishedAt: null, endedAt: null,
  };
  await repo(AbTests).insert(row as any);
  return row;
}
const setEngage = async (row: { id: string; engageId: string | null }, engageId: string) => {
  await repo(AbTests).update({ id: row.id }, { engageId });
  row.engageId = engageId;
};

const URL0 = "https://lp.engage.example/spring";
const CHANGES = [toWire({ type: "elementContent", selector: ptSelector("hero"), html: '<section data-pt-id="hero"><h2>新标题</h2></section>', mode: "replace" })];
const input = (idemKey: string) => ({ name: "首屏标题测试", hypothesis: "换成更具体的承诺", baseUrl: `${URL0}?utm_source=x`, variantName: "版本 B", changes: CHANGES, rates: { control: 0.4, variant: 0.6 }, goals: [{ id: "goal-lead-1" }], antiFlicker: true, idemKey });
const callsSince = (n: number) => backend.calls.slice(n);
const writeCalls = (n: number) =>
  callsSince(n).filter((c) => /mutation/.test(String(c.body?.query ?? "")) || (c.method === "POST" && /^\/api\/v1\/experience\//.test(c.path)));
const rejects = async (p: Promise<unknown>, code: string) => assert.rejects(p, (e: any) => (assert.equal(e.code, code, `${e.code} ${e.message}`), true));

test("switch off：PTENGINE_ABTEST_WRITE 没开时任何写路径都不调 Ptengine（适配器与内部写两层）", async () => {
  delete process.env.PTENGINE_ABTEST_WRITE;
  const prof = await seedProfile("开关档案");
  process.env.PTENGINE_V5_PUBLISH_SIDS = prof.sid;
  const t5 = await seedTest(prof, "v5");
  const t4 = await seedTest(prof, "v4");
  const n = backend.calls.length;
  for (const t of [t5, t4]) {
    await rejects(E.create(ctx, t, input(`${t.id}-1`)), "ptengine_abtest_write_off");
    const fake = { ...t, engageId: "11111111-2222-4333-8444-555555555555" };
    await setEngage(t, fake.engageId);
    await rejects(E.publish(ctx, t), "ptengine_abtest_write_off");
    await rejects(E.pause(ctx, t), "ptengine_abtest_write_off");
    await rejects(E.updateRates(ctx, t, { control: 0.5, variant: 0.5 }), "ptengine_abtest_write_off");
    await rejects(E.stopOthers(ctx, t, "variant"), "ptengine_abtest_write_off");
    await rejects(E.preview(ctx, t, { baseUrl: URL0 }), "ptengine_abtest_write_off");
  }
  const p = await loadProfile(ctx, prof.id, "edit");
  await rejects(callInternalGraphql(ctx, p, { query: V4_CREATE_MUTATION, variables: { input: {} } }), "ptengine_abtest_write_off");
  await rejects(callInternalRest(ctx, p, { method: "POST", path: "/api/v1/experience/assemble_experience", body: {} }), "ptengine_abtest_write_off");
  assert.equal(callsSince(n).length, 0, "一个请求都没有发");
});

test("ts and traceId generated for v5：5.0 建 / 详情 / 改流量 / 发布 / 预览 / 推全 / 停止 / 报告整条走通，每个请求带服务端生成的 ts 与 traceId", async () => {
  const prof = await seedProfile("新版档案");
  process.env.PTENGINE_V5_PUBLISH_SIDS = `other1,${prof.sid}`;
  const t = await seedTest(prof, "v5");
  const n = backend.calls.length;
  const before = Date.now();
  const made = await E.create(ctx, t, input(`${t.id}-2`));
  assert.equal(made.replayed, false);
  const assemble = callsSince(n).find((c) => c.path === "/api/v1/experience/assemble_experience")!;
  assert.ok(assemble, "调了 assemble_experience");
  const ts = Number(assemble.headers.ts);
  assert.ok(ts >= before && ts <= Date.now(), `ts 是毫秒时间戳：${assemble.headers.ts}`);
  assert.match(String(assemble.headers.traceid), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(assemble.headers.sid, prof.sid);
  assert.equal(assemble.headers.uid, "aid-ops");
  assert.match(String(assemble.headers.authorization), /^Bearer /);
  // 每个请求的 traceId 都不同
  const traces = callsSince(n).map((c) => c.headers.traceid);
  assert.equal(new Set(traces).size, traces.length);
  // 正文：INLINE、全部访客、只这一页、版本 B 两端、对照组 + 版本 B 的流量、幂等键
  const b = assemble.body;
  assert.deepEqual(b.page.when, [{ type: "CombinedPage", condition: "==", value: URL0 }]);
  assert.equal(b.audience.userSegmentId, "");
  assert.deepEqual(b.rates, [0.4, 0.6]);
  assert.equal(b.inlineVariants[0].device, "both");
  assert.deepEqual(b.inlineVariants[0].changes, CHANGES);
  assert.match(b.idempotencyKey, /^kumi_[0-9a-f]{40}$/);
  const e = backend.engages.get(made.engageId)!;
  assert.equal(e.engageVersion, "5.0");
  assert.equal(e.antiFlicker, true, "防闪烁由 update_experience 同步写上");
  assert.deepEqual(e.goals.map((g) => g.id), ["goal-lead-1"], "目标同步写上（assemble 里的只是尽力而为）");
  // 重试同一个幂等键：不多建
  const again = await E.create(ctx, t, input(`${t.id}-2`));
  assert.deepEqual(again, { engageId: made.engageId, replayed: true });
  assert.deepEqual(await E.status(ctx, t, `${t.id}-2`), { state: "done", engageId: made.engageId });
  assert.deepEqual(await E.status(ctx, t, `${t.id}-x`), { state: "none" });

  await setEngage(t, made.engageId);
  const d = await E.detail(ctx, t);
  assert.equal(d.engageVersion, "5.0");
  assert.equal(d.versions.length, 2);
  assert.equal(d.versions[0]!.control, true);
  assert.deepEqual(d.versions[1]!.changes, CHANGES);
  await E.updateRates(ctx, t, { control: 0.5, variant: 0.5 });
  assert.deepEqual(e.versions.map((v) => v.rate), [0.5, 0.5]);
  assert.equal((await E.publish(ctx, t)).status, "RUNNING");
  const pv = await E.preview(ctx, t, { baseUrl: URL0 });
  assert.match(pv.url, new RegExp(`^${URL0}\\?preview_ptx_token=v4-[0-9a-f-]+&hasAntiFlicker=1&hasInline=1&hasRedirect=0&pt_sid=${prof.sid}$`));
  backend.abData.set(d.versions[0]!.id, { views: 1000, conversions: 50 });
  backend.abData.set(d.versions[1]!.id, { views: 1000, conversions: 70 });
  const rep = await E.abReport(ctx, t);
  assert.deepEqual(
    rep.versions.map((v) => [v.control, v.views, v.goals[0]!.goalId, v.goals[0]!.conversions]),
    [
      [true, 1000, "goal-lead-1", 50],
      [false, 1000, "goal-lead-1", 70],
    ],
  );
  assert.equal(rep.versions[0]!.goals[0]!.uplift, null, "基线没有提升");
  assert.ok(Math.abs(rep.versions[1]!.goals[0]!.uplift! - 0.4) < 1e-9);
  await E.stopOthers(ctx, t, "variant");
  assert.deepEqual(e.versions.map((v) => v.rate), [0, 1]);
  assert.equal((await E.pause(ctx, t)).status, "PAUSE");
  const audits = await repo(Audit).find({ where: { workspaceId: ws, action: "ab_test.engage", target: t.id } });
  assert.deepEqual(new Set(audits.map((a) => JSON.parse(a.detail).op)), new Set(["create", "updateRates", "publish", "preview", "stopOthers", "pause"]));
});

test("v4 payload gzip base64 roundtrip：4.0 建草稿不压缩、改用 gzip + base64，固定 id 防重复、改流量整表带回版本与终端", async () => {
  const prof = await seedProfile("老版档案");
  const t = await seedTest(prof, "v4");
  // 编码与 Ptengine 后端同一解法（Buffer.from(b64) → gunzipSync → JSON）
  const sample = { id: "x", trafficMode: "CUSTOM", 名字: "首屏 🎯" };
  assert.deepEqual(JSON.parse(gunzipSync(Buffer.from(gzipBase64(sample), "base64")).toString()), sample);
  assert.deepEqual(decodeGzipBase64(gzipBase64(sample)), sample);

  const n = backend.calls.length;
  const made = await E.create(ctx, t, input(`${t.id}-1`));
  assert.equal(made.engageId, v4EngageId(prof.sid, `${t.id}-1`));
  const create = callsSince(n).find((c) => /createEngageV4/.test(String(c.body?.query)))!;
  const i = create.body.variables.input;
  assert.equal(typeof i, "object", "createEngageV4 的入参不压缩");
  assert.equal(i.engageType, "INLINE");
  assert.equal(i.isABTest, true);
  assert.equal(i.engageVersion, "4.0");
  assert.deepEqual(i.usergroups, [], "全部访客");
  assert.deepEqual(i.conditions, [{ when: [{ type: "CombinedPage", condition: "==", value: URL0 }] }]);
  assert.equal(i.schedule[0].timezone.profile, TZ);
  assert.deepEqual(i.schedule[0].versionData, []);
  assert.deepEqual(i.versions.map((v: any) => [v.controlGroup, v.rate, v.terminals.map((x: any) => x.type)]), [
    [false, 0.6, [2, 1]],
    [true, 0.4, []],
  ]);
  assert.equal(i.versions[1].id, controlIdOf(made.engageId));
  const upd = callsSince(n).find((c) => /updateEngageV4/.test(String(c.body?.query)))!;
  assert.deepEqual(JSON.parse(gunzipSync(Buffer.from(upd.body.variables.gzipBase64Input, "base64")).toString()), { id: made.engageId, trafficMode: "CUSTOM", goals: [{ id: "goal-lead-1", mode: "impression" }] });
  const e = backend.engages.get(made.engageId)!;
  assert.equal(e.trafficMode, "CUSTOM");
  assert.deepEqual(e.goals.map((g) => g.id), ["goal-lead-1"]);
  // 重试：先按 id 查在不在，不再建
  const m = backend.calls.length;
  assert.deepEqual(await E.create(ctx, t, input(`${t.id}-1`)), { engageId: made.engageId, replayed: true });
  assert.equal(callsSince(m).filter((c) => /createEngageV4/.test(String(c.body?.query))).length, 0);
  assert.deepEqual(await E.status(ctx, t, `${t.id}-1`), { state: "done", engageId: made.engageId });

  await setEngage(t, made.engageId);
  const ids = e.versions.map((v) => v.id);
  const terminalIds = e.versions.flatMap((v) => v.terminals.map((x) => x.id));
  const k = backend.calls.length;
  await E.updateRates(ctx, t, { control: 0.3, variant: 0.7 });
  const rates = callsSince(k).find((c) => /updateEngageV4/.test(String(c.body?.query)))!;
  const decoded = decodeGzipBase64(rates.body.variables.gzipBase64Input) as any;
  assert.equal(decoded.trafficMode, "CUSTOM");
  assert.deepEqual(decoded.versions.map((v: any) => [v.id, v.rate]), [
    [ids[0], 0.7],
    [ids[1], 0.3],
  ]);
  assert.deepEqual(e.versions.map((v) => v.id), ids, "版本 id 不变（报告按版本 id 统计）");
  assert.deepEqual(e.versions.flatMap((v) => v.terminals.map((x) => x.id)), terminalIds);
  assert.deepEqual(e.versions[0]!.terminals[0]!.inline, CHANGES, "改动原样带回");
  assert.equal((await E.publish(ctx, t)).status, "RUNNING");
  const pv = await E.preview(ctx, t, { baseUrl: URL0 });
  assert.match(pv.url, /preview_ptx_token=v4-/);
  backend.abData.set(ids[0]!, { views: 800, conversions: 80 });
  backend.abData.set(ids[1]!, { views: 800, conversions: 40 });
  const rep = await E.abReport(ctx, t, { goalId: "goal-lead-1", start: "2026-11-01", end: "2026-11-20" });
  assert.deepEqual(rep.versions.map((v) => [v.control, v.views, v.goals[0]!.conversions]), [
    [false, 800, 80],
    [true, 800, 40],
  ]);
  const q = backend.calls.filter((c) => /getMultiVersionDetailReport/.test(String(c.body?.query))).at(-1)!;
  assert.equal(q.body.variables.where.startTime, "2026/11/01");
  await E.stopOthers(ctx, t, "control");
  assert.deepEqual(e.versions.map((v) => v.rate), [0, 1]);
  assert.equal((await E.pause(ctx, t)).status, "PAUSE");
});

test("engage id outside asset record rejected：调用方给的记录 id 与 Kumi 资产记录不一致、或 Ptengine 那边不在这个档案名下，都不写", async () => {
  const prof = await seedProfile("归属档案");
  const other = await seedProfile("别的档案");
  const t = await seedTest(prof, "v4");
  const t2 = await seedTest(other, "v4");
  const mine = await E.create(ctx, t, input(`${t.id}-1`));
  const theirs = await E.create(ctx, t2, input(`${t2.id}-1`));
  await setEngage(t, mine.engageId);
  let n = backend.calls.length;
  // 调用方手里的 id 被换了（库里记的是 mine）
  await rejects(E.publish(ctx, { ...t, engageId: theirs.engageId }), "abtest_engage_mismatch");
  assert.equal(callsSince(n).length, 0, "Kumi 记录对不上：一个请求都不发");
  // 库里记的 id 是别的档案的记录：按档案查列表时不在 → 不发布
  await setEngage(t, theirs.engageId);
  n = backend.calls.length;
  await rejects(E.publish(ctx, t), "abtest_engage_mismatch");
  assert.equal(writeCalls(n).length, 0, "Ptengine 列表里不在这个档案名下：没有写");
  assert.equal(backend.engages.get(theirs.engageId)!.status, "DRAFT");
  // 已经建过的不能再建
  await rejects(E.create(ctx, t, input(`${t.id}-2`)), "abtest_engage_exists");
});

test("forged sid rejected：调用方的 sid / 库里的 sid 与档案不一致、内部写正文里带别的站点编号，都拒绝", async () => {
  const prof = await seedProfile("真档案");
  const other = await seedProfile("假档案");
  const t = await seedTest(prof, "v4");
  const n = backend.calls.length;
  await rejects(E.create(ctx, { ...t, sid: other.sid }, input(`${t.id}-1`)), "abtest_engage_mismatch");
  await repo(AbTests).update({ id: t.id }, { sid: other.sid });
  await rejects(E.create(ctx, { ...t, sid: other.sid }, input(`${t.id}-1`)), "abtest_engage_mismatch");
  assert.equal(callsSince(n).length, 0);
  // 内部写：正文里的站点编号不是这个档案的
  const p = await loadProfile(ctx, prof.id, "edit");
  const id = "11111111-2222-4333-8444-555555555555";
  await rejects(
    callInternalGraphql(ctx, p, { query: PREVIEW_KEY_MUTATION, variables: { data: { engageConfig: { engageId: id, engageVersion: "4.0", engageVersionId: id, previewId: "0a1b2c3d" }, sid: other.sid, uid: "aid-ops", isNotInEditor: true } } }),
    "ptengine_sid_mismatch",
  );
  // 内部写：文档不是固定写法 / 多带字段 → 403 ptengine_denied
  await rejects(callInternalGraphql(ctx, p, { query: "mutation publishEngageV4($id: ID!) { publishEngageV4(id: $id) { id status sid } }", variables: { id } }), "ptengine_denied");
  await rejects(callInternalRest(ctx, p, { method: "POST", path: "/api/v1/experience/update_experience", body: { experienceId: id, patch: { audienceUserSegmentId: "seg" } } }), "ptengine_denied");
  assert.equal(callsSince(n).length, 0);
});

test("v5 publish refused for unlisted sid：名单外的档案不调 5.0 发布 / 建 / 改流量 / 推全，停止照样能停", async () => {
  const prof = await seedProfile("名单档案");
  process.env.PTENGINE_V5_PUBLISH_SIDS = prof.sid;
  const t = await seedTest(prof, "v5");
  const made = await E.create(ctx, t, input(`${t.id}-1`));
  await setEngage(t, made.engageId);
  await E.publish(ctx, t);
  // 名单收回
  process.env.PTENGINE_V5_PUBLISH_SIDS = "someoneelse";
  const n = backend.calls.length;
  await rejects(E.publish(ctx, t), "abtest_v5_not_listed");
  await rejects(E.updateRates(ctx, t, { control: 0.5, variant: 0.5 }), "abtest_v5_not_listed");
  await rejects(E.stopOthers(ctx, t, "variant"), "abtest_v5_not_listed");
  await rejects(E.preview(ctx, t, { baseUrl: URL0 }), "abtest_v5_not_listed");
  const t2 = await seedTest(prof, "v5");
  await rejects(E.create(ctx, t2, input(`${t2.id}-1`)), "abtest_v5_not_listed");
  assert.equal(callsSince(n).length, 0);
  assert.equal((await E.pause(ctx, t)).status, "PAUSE", "进行中的测试仍能停下");
});

test("adapter maps ptengine errors and reconnect：4.0 与 5.0 各一遍（套餐不含、角色不够、暂时失败、正在建、凭证失效）", async () => {
  // 4.0
  const p4 = await seedProfile("错误老版");
  const t4 = await seedTest(p4, "v4");
  backend.engagePlanLimit.add(p4.sid);
  await rejects(E.create(ctx, t4, input(`${t4.id}-1`)), "abtest_engage_plan");
  backend.engagePlanLimit.clear();
  const made = await E.create(ctx, t4, input(`${t4.id}-1`));
  await setEngage(t4, made.engageId);
  backend.accounts.find((a) => a.aid === "aid-ops")!.role = "ANALYZER";
  await rejects(E.publish(ctx, t4), "abtest_engage_forbidden");
  delete backend.accounts.find((a) => a.aid === "aid-ops")!.role;
  backend.engageFail = { op: "publishEngageV4", status: 502, code: "PTX_SERVICE_ERROR", times: 1 };
  await rejects(E.publish(ctx, t4), "abtest_engage_unavailable");
  backend.engageFail = { op: "publishEngageV4", status: 400, code: "BAD_REQUEST", times: 1 };
  await assert.rejects(E.publish(ctx, t4), (e: any) => e.code === "abtest_engage_rejected" && e.details.ptengineCode === "BAD_REQUEST");
  const failed = await repo(Audit).find({ where: { workspaceId: ws, action: "ab_test.engage", target: t4.id } });
  assert.ok(failed.some((a) => JSON.parse(a.detail).result === "failed" && JSON.parse(a.detail).code === "abtest_engage_forbidden"), "失败也记审计");
  backend.valid.delete(p4.token);
  await rejects(E.publish(ctx, t4), "ptengine_reconnect");
  assert.equal((await repo(PtengineProfiles).findOneBy({ id: p4.id }))!.status, "reconnect");

  // 5.0
  const p5 = await seedProfile("错误新版");
  process.env.PTENGINE_V5_PUBLISH_SIDS = p5.sid;
  const t5 = await seedTest(p5, "v5");
  backend.engageFail = { op: "assemble_experience", status: 409, code: "ASSEMBLE_IN_PROGRESS", times: 1 };
  await rejects(E.create(ctx, t5, input(`${t5.id}-1`)), "abtest_engage_busy");
  const m5 = await E.create(ctx, t5, input(`${t5.id}-1`));
  await setEngage(t5, m5.engageId);
  backend.engageFail = { op: "experience", status: 404, code: "PTX_PROFILE_ACCESS_DENIED", times: 1 };
  await rejects(E.detail(ctx, t5), "abtest_engage_not_found");
  backend.engagePlanLimit.add(p5.sid);
  await rejects(E.publish(ctx, t5), "abtest_engage_plan");
  backend.engagePlanLimit.clear();
  backend.valid.delete(p5.token);
  await rejects(E.updateRates(ctx, t5, { control: 0.5, variant: 0.5 }), "ptengine_reconnect");
  assert.equal((await repo(PtengineProfiles).findOneBy({ id: p5.id }))!.status, "reconnect");
});

const CHANGES2 = [toWire({ type: "elementContent", selector: ptSelector("hero"), html: '<section data-pt-id="hero"><h2>又改了</h2></section>', mode: "replace" }), toWire({ type: "elementStyle", selector: ptSelector("faq"), property: "display", value: "none", important: true })];

test("updateChanges keeps ids names rates：草稿阶段换版本 B 的改动沿用同一条记录（两代），版本 id、名字、流量不变；不是草稿时拒绝", async () => {
  const prof = await seedProfile("换改动档案");
  process.env.PTENGINE_V5_PUBLISH_SIDS = prof.sid;
  for (const gen of ["v5", "v4"] as const) {
    const t = await seedTest(prof, gen);
    const made = await E.create(ctx, t, input(`${t.id}-1`));
    await setEngage(t, made.engageId);
    const e = backend.engages.get(made.engageId)!;
    const before = e.versions.map((v) => [v.id, v.name, v.rate, v.terminals.map((x) => x.id)]);
    const n = backend.calls.length;
    await E.updateChanges(ctx, t, CHANGES2);
    const after = e.versions.map((v) => [v.id, v.name, v.rate, v.terminals.map((x) => x.id)]);
    assert.deepEqual(after, before, `${gen}：版本 id、名字、流量、终端 id 都不变`);
    const b = e.versions.find((v) => !v.controlGroup)!;
    assert.deepEqual(b.terminals.map((x) => x.inline), [CHANGES2, CHANGES2], `${gen}：两端都换成新的改动`);
    assert.equal(e.trafficMode, "CUSTOM");
    assert.equal(callsSince(n).filter((c) => /createEngageV4/.test(String(c.body?.query)) || c.path.endsWith("/assemble_experience")).length, 0, "没有重建");
    if (gen === "v5") {
      const call = callsSince(n).find((c) => c.path.endsWith("/update_experience_creatives"))!;
      assert.deepEqual(Object.keys(call.body).sort(), ["experienceId", "inlineVariants", "rates"]);
    }
    assert.equal((await E.detail(ctx, t)).versions.find((v) => !v.control)!.changes.length, 2, "回读条数对得上");
    await E.publish(ctx, t);
    await rejects(E.updateChanges(ctx, t, CHANGES), "abtest_engage_not_draft");
  }
});

test("edited in ptengine or deleted：Ptengine 里被改过（某一端关了、多了版本）的记录不改流量 / 不换改动 / 不发布，停止照样能停；被删了的给找不到", async () => {
  const prof = await seedProfile("被改档案");
  process.env.PTENGINE_V5_PUBLISH_SIDS = prof.sid;
  const t4 = await seedTest(prof, "v4");
  const m4 = await E.create(ctx, t4, input(`${t4.id}-1`));
  await setEngage(t4, m4.engageId);
  const e4 = backend.engages.get(m4.engageId)!;
  e4.versions.find((v) => !v.controlGroup)!.terminals[1]!.status = 0;
  const n = backend.calls.length;
  await assert.rejects(E.updateRates(ctx, t4, { control: 0.5, variant: 0.5 }), (e: any) => e.code === "abtest_engage_mismatch" && e.details.what === "edited_in_ptengine");
  await assert.rejects(E.updateChanges(ctx, t4, CHANGES2), (e: any) => e.details?.what === "edited_in_ptengine");
  await assert.rejects(E.publish(ctx, t4), (e: any) => e.details?.what === "edited_in_ptengine");
  assert.equal(writeCalls(n).length, 0, "一笔都没写");
  assert.ok(["DRAFT", "PAUSE"].includes((await E.pause(ctx, t4)).status), "停止不受影响");
  const t5 = await seedTest(prof, "v5");
  const m5 = await E.create(ctx, t5, input(`${t5.id}-1`));
  await setEngage(t5, m5.engageId);
  const e5 = backend.engages.get(m5.engageId)!;
  e5.versions.push({ ...e5.versions[1]!, id: "99999999-2222-4333-8444-555555555555", name: "Ptengine 里加的" });
  await assert.rejects(E.stopOthers(ctx, t5, "variant"), (e: any) => e.details?.what === "edited_in_ptengine");
  e5.versions.pop();
  e5.status = "DELETED";
  await rejects(E.publish(ctx, t5), "abtest_engage_not_found");
  // 4.0 的详情照样回被删的记录（状态 DELETED）：同样给找不到
  e4.versions.find((v) => !v.controlGroup)!.terminals[1]!.status = 1;
  e4.status = "DELETED";
  await rejects(E.publish(ctx, t4), "abtest_engage_not_found");
  (e4 as any).status = "ARCHIVED";
  await assert.rejects(E.detail(ctx, t4), (e: any) => e.code === "abtest_engage_mismatch" && e.details.what === "status", "认不出的状态不猜");
});

test("refused writes are audited：前置校验没过（记录对不上、开关关着、名单外）也记审计 result: refused", async () => {
  const prof = await seedProfile("拒绝审计档案");
  const t = await seedTest(prof, "v4");
  await rejects(E.create(ctx, { ...t, sid: "forged01" }, input(`${t.id}-1`)), "abtest_engage_mismatch");
  delete process.env.PTENGINE_ABTEST_WRITE;
  await rejects(E.publish(ctx, t), "ptengine_abtest_write_off");
  const rows = await repo(Audit).find({ where: { workspaceId: ws, action: "ab_test.engage", target: t.id } });
  assert.deepEqual(rows.map((a) => JSON.parse(a.detail)).map((d) => [d.op, d.result, d.code]).sort(), [
    ["create", "refused", "abtest_engage_mismatch"],
    ["publish", "refused", "ptengine_abtest_write_off"],
  ]);
});

test("v5 assemble page and audience must match Kumi's exact shape：投放页面 / 受众多一个字段、换个写法都拒绝", async () => {
  const prof = await seedProfile("逐字档案");
  process.env.PTENGINE_V5_PUBLISH_SIDS = prof.sid;
  const p = await loadProfile(ctx, prof.id, "edit");
  const { v5Audience, v5Page } = await import("../server/integrations/ptengine/engage/wire.ts");
  const body = { brief: { summary: "x", scene: "other", rawGoal: "" }, audience: v5Audience(), page: v5Page(URL0), inlineVariants: [{ changes: CHANGES, summary: "B", device: "both" }], inlineBaseUrl: URL0, hasControl: true, rates: [0.5, 0.5], idempotencyKey: "kumi_0123456789abcdef" };
  const n = backend.calls.length;
  await rejects(callInternalRest(ctx, p, { method: "POST", path: "/api/v1/experience/assemble_experience", body: { ...body, page: { ...body.page, scope: "all" } } }), "ptengine_denied");
  await rejects(callInternalRest(ctx, p, { method: "POST", path: "/api/v1/experience/assemble_experience", body: { ...body, audience: { ...body.audience, userSegmentId: "seg1" } } }), "ptengine_denied");
  await rejects(callInternalRest(ctx, p, { method: "POST", path: "/api/v1/experience/assemble_experience", body: { ...body, page: { ...body.page, extra: 1 } } }), "ptengine_denied");
  assert.equal(callsSince(n).length, 0);
  const ok = await callInternalRest(ctx, p, { method: "POST", path: "/api/v1/experience/assemble_experience", body });
  assert.equal(ok.status, 200);
});
