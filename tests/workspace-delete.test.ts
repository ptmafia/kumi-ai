// 删除工作空间（DELETE /api/workspaces/:id，server/workspace-delete.ts）：只有所有者、要输入工作空间名；
// 有运行在跑时拒绝（409，写明哪些会话）；删掉这个工作空间在所有表里的数据（带 workspaceId 的表逐张核对，
// 没有 workspaceId 的经父表核对），另一个工作空间的数据一行不动；文件正文只删自己目录里的，别的工作空间持有的同样内容保留；
// 凭据真正抹掉（sqlite 下库文件里找不到密文）；自动化不再触发；平台审计留一条；没有别的工作空间的人按注册时的逻辑补建一个。
// sqlite / pg 都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { setupTestDb, teardownTestDb, stopInflightRuns, testDialect } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("workspace-delete");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
const sched = await import("../server/engine/scheduler.ts");
after(async () => {
  sched._setSchedulerClock(undefined);
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const { repo, getDataSource } = await import("../server/db/data-source.ts");
const E = await import("../server/db/entities.ts");
const { DETAIL_TABLE } = await import("../server/assets/codecs.ts");
const { storeAssetBytes } = await import("../server/engine/assets.ts");
const { createApiKey, dataDir } = await import("../server/store.ts");
const S = await import("../server/automations/service.ts");
const { runHooksSettled } = await import("../server/engine/run-hooks.ts");
const { allEventsFlushed } = await import("../server/runtime.ts");
const W = await import("../server/workspace-delete.ts");

const kumiTurn = (i: ScriptInput) => /你是 Kumi/.test(i.system);
model.setScript("del-m", (i) => (kumiTurn(i) ? { text: "上周 ROAS 2.1。" } : { text: "会话" }));

const A = app.workspace;
const owner = (await repo(E.Memberships).findOneBy({ workspaceId: A, role: "owner" }))!.userId;
const created = await app.request("/workspaces", "POST", { name: "留下的工作空间" });
assert.equal(created.status, 201, created.text);
const B = created.body.id as string;
const inB = { headers: { "x-workspace-id": B } };
const nameA = (await repo(E.Workspaces).findOneBy({ id: A }))!.name;

// ---------------------------------------------------------------- 两个工作空间各造一份完整数据

/** 真实路径：模型连接（带密钥）、会话与运行（消息、事件、durable 正文、会话所有权）、自动化（定时任务）、文件正文 */
async function realData(ws: string, as?: { headers: Record<string, string> }) {
  const p = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "del-m", contextWindow: 64000, maxRetries: 0 }, secret: "sk-" + ws }, as);
  assert.equal(p.status, 201, p.text);
  const s = await app.request("/sessions", "POST", {}, as);
  assert.equal(s.status, 201, s.text);
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "看一下上周投放" }, as);
  assert.equal(r.status, 201, r.text);
  for (let n = 0; ; n++) {
    const st = await app.request("/runs/" + r.body.runId, "GET", undefined, as);
    assert.equal(st.status, 200, st.text);
    if (!["running", "awaiting_approval", "queued"].includes(st.body.status)) break;
    assert.ok(n < 600, "运行没有结束");
    await new Promise((res) => setTimeout(res, 20));
  }
  await runHooksSettled();
  await allEventsFlushed();
  const ctx = { workspaceId: ws, userId: owner, role: "owner" as const };
  // 同样的内容两个工作空间都存一份（各自持有），A 另有一份只有自己有的
  const shared = await storeAssetBytes(ctx, Buffer.from("两个工作空间都有的报表"));
  const own = await storeAssetBytes(ctx, Buffer.from("只属于 " + ws + " 的文件"));
  // 2026-10-19 是周一：A 的自动化周一 10:00，B 的周五 10:00（tick 到周一时 B 不到点）
  const auto = await S.createAutomation(ctx, { title: "周报", instruction: "算上周 ROAS", schedule: { freq: "weekly", days: [ws === A ? 1 : 5], time: "10:00" } }, { now: Date.parse("2026-10-14T00:00:00Z") });
  // 服务端数据目录下按工作空间分的目录：上传、技能文件、旧版会话正文
  for (const d of ["uploads", "sessions"]) {
    mkdirSync(join(dataDir, d, ws), { recursive: true });
    writeFileSync(join(dataDir, d, ws, "marker.txt"), ws);
  }
  return { sessionId: s.body.id as string, runId: r.body.runId as string, shared, own, automationId: auto.id };
}
const realA = await realData(A);
const realB = await realData(B, inB);
// A 有一个只在 A 里的编辑者：A 删掉后他没有工作空间了
const editorLogin = await app.addMember("editor");
const editorId = (await repo(E.Memberships).findOneBy({ workspaceId: A, role: "editor" }))!.userId;

const SECRET_MARK = "wipe-me-" + randomBytes(6).toString("hex");
const rand = (p: string) => `${p}_${randomBytes(8).toString("hex")}`;
const NUMERIC = new Set(["bigint", "int", "integer", "double precision", "real", "float", "smallint"]);

/** 按实体元数据给一张表插一行：每一列都填上（外键列指向这个工作空间真实的用户 / 会话 / 运行），已存在就跳过 */
async function insertGeneric(table: string, ws: string, overrides: Record<string, unknown> = {}) {
  const ds = getDataSource();
  const m = ds.entityMetadatas.find((x) => x.tableName === table)!;
  const real = ws === A ? realA : realB;
  const row: Record<string, unknown> = {};
  for (const c of m.columns) {
    if (c.isGenerated) continue;
    const p = c.propertyName;
    const t = typeof c.type === "string" ? c.type : c.type === Boolean ? "boolean" : c.type === Number ? "int" : "varchar";
    if (p === "workspaceId") row[p] = ws;
    else if (p === "userId") row[p] = owner;
    else if (p === "sessionId") row[p] = real.sessionId;
    else if (p === "runId") row[p] = real.runId;
    else if (p === "secret") row[p] = SECRET_MARK + "-" + ws;
    else if (t === "boolean") row[p] = false;
    else if (NUMERIC.has(t)) row[p] = 1;
    else if (t === "text") row[p] = "{}";
    // 有长度上限的列（pg 的 varchar(n)）截到上限：随机部分在前，截断后仍不重复
    else row[p] = (randomBytes(8).toString("hex") + "_" + p).slice(0, Number(c.length) || 255);
  }
  Object.assign(row, overrides);
  await ds.createQueryBuilder().insert().into(m.target).values(row).orIgnore().execute();
  return row;
}

const wsTables = () => getDataSource().entityMetadatas.filter((m) => m.columns.some((c) => c.propertyName === "workspaceId")).map((m) => m.tableName);

/** 每张带 workspaceId 的表至少一行；每种有明细表的资产一行（资产 + 明细，进了回收站，不打扰正常读取）；没有 workspaceId 的子表各一行 */
async function fillEverything(ws: string) {
  for (const t of wsTables()) {
    if (t === "assets") continue;
    await insertGeneric(t, ws);
  }
  const ds = getDataSource();
  const tableOf = (name: string) => ds.entityMetadatas.find((m) => m.tableName === name)!;
  for (const [kind, detail] of Object.entries(DETAIL_TABLE)) {
    const locatorId = rand("loc");
    const assetId = rand(kind.slice(0, 6));
    await insertGeneric("assets", ws, { id: assetId, kind, locatorId: detail ? locatorId : null, parentId: null, deletedAt: Date.now(), ownerId: owner, createdBy: owner, updatedBy: owner, summary: "{}" });
    if (detail) await insertGeneric(detail, ws, { id: locatorId });
    if (detail === "asset_tables") await insertGeneric("table_rows", ws, { tableId: locatorId });
    if (kind === "folder") {
      await insertGeneric("asset_grants", ws, { assetId, userId: owner });
      await insertGeneric("asset_paths", ws, { ancestorId: assetId, assetId, depth: 0 });
    }
  }
  const review = await insertGeneric("asset_reviews", ws);
  await insertGeneric("review_reviewers", ws, { reviewId: review.id });
  await insertGeneric("review_responses", ws, { reviewId: review.id });
  void tableOf;
}
await fillEverything(A);
await fillEverything(B);

/** 一个工作空间的父行 id（删之前取下来：删后父行没了，靠它们核对子表） */
async function parentsOf(ws: string) {
  const assets = await repo(E.Assets).find({ where: { workspaceId: ws }, select: { id: true, kind: true, locatorId: true } });
  const sessions = await repo(E.Sessions).find({ where: { workspaceId: ws }, select: { id: true } });
  const tables = await repo(E.AssetTables).find({ where: { workspaceId: ws }, select: { id: true } });
  const reviews = await repo(E.AssetReviews).find({ where: { workspaceId: ws }, select: { id: true } });
  return { assets, sessionIds: sessions.map((s) => s.id), tableIds: tables.map((t) => t.id), reviewIds: reviews.map((r) => r.id) };
}
type Parents = Awaited<ReturnType<typeof parentsOf>>;

/** 每张表里属于这个工作空间的行数（带 workspaceId 的按列；没有的按父行 id） */
async function countsOf(ws: string, p: Parents): Promise<Record<string, number>> {
  const ds = getDataSource();
  const out: Record<string, number> = {};
  const cnt = async (table: string, col: string, ids: string[]) => {
    if (!ids.length) return 0;
    const m = ds.entityMetadatas.find((x) => x.tableName === table)!;
    let n = 0;
    for (let i = 0; i < ids.length; i += 300) n += await ds.getRepository(m.target).createQueryBuilder("x").where(`x.${col} IN (:...ids)`, { ids: ids.slice(i, i + 300) }).getCount();
    return n;
  };
  for (const t of wsTables()) {
    const m = ds.entityMetadatas.find((x) => x.tableName === t)!;
    out[t] = await ds.getRepository(m.target).count({ where: { workspaceId: ws } });
  }
  out.workspaces = await repo(E.Workspaces).countBy({ id: ws });
  out.session_owners = await cnt("session_owners", "sessionId", p.sessionIds);
  const assetIds = p.assets.map((a) => a.id);
  out.asset_grants = await cnt("asset_grants", "assetId", assetIds);
  out.asset_paths = await cnt("asset_paths", "assetId", assetIds);
  for (const [kind, detail] of Object.entries(DETAIL_TABLE)) {
    if (!detail || wsTables().includes(detail)) continue;
    const ids = p.assets.filter((a) => a.kind === kind && a.locatorId).map((a) => a.locatorId!);
    out[detail] = (out[detail] ?? 0) + (await cnt(detail, "id", ids));
  }
  out.table_rows = await cnt("table_rows", "tableId", p.tableIds);
  out.review_reviewers = await cnt("review_reviewers", "reviewId", p.reviewIds);
  out.review_responses = await cnt("review_responses", "reviewId", p.reviewIds);
  return out;
}

const parentsA = await parentsOf(A);
const parentsB = await parentsOf(B);

const del = (ws: string, body: unknown, as?: { cookie?: string; headers?: Record<string, string> }) => app.request(`/workspaces/${ws}`, "DELETE", body, as);

// ---------------------------------------------------------------- 表都归了类

test("每张表都归了类：带 workspaceId 的按列删，没有的要么经父表删、要么写明不属于工作空间", () => {
  const all = getDataSource().entityMetadatas.map((m) => m.tableName);
  const unknown = all.filter((t) => !wsTables().includes(t) && !(t in W.VIA_PARENT) && !(t in W.NOT_WORKSPACE_DATA) && t !== "workspaces");
  assert.deepEqual(unknown, [], "新表要在 server/workspace-delete.ts 里归类");
  for (const t of Object.keys(W.RETAINED)) assert.ok(wsTables().includes(t), `${t} 保留的理由要写明`);
});

// ---------------------------------------------------------------- 权限与确认

test("非所有者 403、API Key 403、不是成员 403；名称不一致 400；都不删任何东西", async () => {
  const before = await countsOf(A, parentsA);
  const r1 = await del(A, { confirmName: nameA }, { ...editorLogin, headers: { "x-workspace-id": A } });
  assert.equal(r1.status, 403, r1.text);
  const keyCtx = { workspaceId: A, userId: owner, role: "owner" as const };
  const key = (await createApiKey(keyCtx, "k", "editor", [], null)).key;
  const r2 = await app.request(`/workspaces/${A}`, "DELETE", { confirmName: nameA }, { cookie: "", headers: { authorization: `Bearer ${key}` } });
  assert.equal(r2.status, 403, r2.text);
  const r3 = await del("ws_not_mine", { confirmName: "x" });
  assert.equal(r3.status, 403, r3.text);
  const r4 = await del(A, { confirmName: nameA + " " });
  assert.equal(r4.status, 400, r4.text);
  assert.equal(r4.body.code, "workspace_name_mismatch");
  const r5 = await del(A, {});
  assert.equal(r5.status, 400, r5.text);
  // 刚建的 API Key 自己也是 A 的数据：计数里多一行，其余不变
  const after = await countsOf(A, parentsA);
  assert.equal(after.api_keys, before.api_keys + 1);
  assert.deepEqual({ ...after, api_keys: 0 }, { ...before, api_keys: 0 });
});

test("有运行在跑时拒绝（409，带会话名），什么都不删", async () => {
  const run = (await repo(E.Runs).findOneBy({ id: realA.runId }))!;
  await repo(E.Runs).update({ id: run.id }, { status: "awaiting_approval" });
  try {
    const r = await del(A, { confirmName: nameA });
    assert.equal(r.status, 409, r.text);
    assert.equal(r.body.code, "workspace_busy");
    assert.ok(Array.isArray(r.body.details?.sessions) && r.body.details.sessions.some((s: { id: string }) => s.id === realA.sessionId), r.text);
    assert.equal(await repo(E.Workspaces).countBy({ id: A }), 1);
  } finally {
    await repo(E.Runs).update({ id: run.id }, { status: run.status });
  }
});

test("线上付款的订阅还在续费时拒绝（409），先取消订阅", async () => {
  const sub = (await repo(E.BillingSubscriptions).findOneBy({ workspaceId: A }))!;
  assert.ok(sub, "A 有订阅行");
  await repo(E.BillingSubscriptions).update({ id: sub.id }, { channel: "stripe", subscriptionRef: "sub_live", status: "active" });
  try {
    const r = await del(A, { confirmName: nameA });
    assert.equal(r.status, 409, r.text);
    assert.equal(r.body.code, "workspace_subscription_active");
  } finally {
    await repo(E.BillingSubscriptions).update({ id: sub.id }, { channel: sub.channel, subscriptionRef: sub.subscriptionRef, status: sub.status });
  }
});

// ---------------------------------------------------------------- 删除

test("所有者删除：A 在所有表里的数据清空，B 一行不动；文件正文只删 A 的；凭据抹掉；平台审计一条；跳到 B；只在 A 的成员补建工作空间", async () => {
  const beforeA = await countsOf(A, parentsA);
  const beforeB = await countsOf(B, parentsB);
  // 造的数据是完整的：每张表 A、B 都有行（保留的表除外也有）
  for (const [t, n] of Object.entries(beforeA)) assert.ok(n > 0, `A 的 ${t} 没有数据，测试不完整`);
  for (const [t, n] of Object.entries(beforeB)) assert.ok(n > 0, `B 的 ${t} 没有数据，测试不完整`);
  const providerSecretA = (await repo(E.AssetProviders).find({ where: { id: (await repo(E.Assets).find({ where: { workspaceId: A, kind: "provider" } })).map((a) => a.locatorId!)[0] } }))[0]!.secret!;
  assert.ok(providerSecretA);
  assert.ok(existsSync(join(dataDir, "artifacts", A, realA.shared)));
  // 技能包文件在对象存储里（按 sha，A 的目录下），随 artifacts/A 一起删
  const skillFiles: { sha?: string }[] = [];
  for (const a of await repo(E.Assets).find({ where: { workspaceId: A, kind: "skill" } })) {
    const row = await repo(E.AssetSkills).findOneBy({ id: a.locatorId! });
    const cfg = typeof row?.config === "string" ? JSON.parse(row.config) : row?.config;
    skillFiles.push(...((cfg?.files ?? []) as { sha?: string }[]));
  }
  assert.ok(skillFiles.length && skillFiles.every((f) => f.sha && existsSync(join(dataDir, "artifacts", A, f.sha))), "A 的示例技能文件在对象存储里");
  // A 的自动化本来周一会跑
  assert.equal(Number((await sched.getJob(A, S.AUTOMATION_JOB, realA.automationId))!.nextRunAt), Date.parse("2026-10-19T10:00:00Z"));

  const dbBytes = () => {
    const file = join(dataDir, "kumi.sqlite");
    return Buffer.concat([readFileSync(file), existsSync(file + "-wal") ? readFileSync(file + "-wal") : Buffer.alloc(0)]);
  };
  // 删之前密文确实在库文件里（下面「找不到」才有意义）
  if (testDialect() === "sqlite") {
    assert.ok(dbBytes().includes(Buffer.from(providerSecretA)), "删之前库文件里应有模型连接的密文");
    assert.ok(dbBytes().includes(Buffer.from(SECRET_MARK + "-" + A)), "删之前库文件里应有凭据");
  }

  const r = await del(A, { confirmName: nameA });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.deleted.id, A);
  assert.equal(r.body.next.id, B, "所有者还有 B：跳到 B");

  const afterA = await countsOf(A, parentsA);
  for (const [t, n] of Object.entries(afterA)) {
    if (t in W.RETAINED) continue;
    assert.equal(n, 0, `A 的 ${t} 还剩 ${n} 行`);
  }
  assert.deepEqual(await countsOf(B, parentsB), beforeB, "B 的数据一行不动");

  // 文件正文：A 的目录整个删掉；B 持有的同样内容还在、持有记录还在
  for (const d of ["artifacts", "uploads", "skills", "sessions"]) assert.equal(existsSync(join(dataDir, d, A)), false, `${d}/${A} 还在`);
  assert.ok(existsSync(join(dataDir, "artifacts", B, realB.shared)), "B 的同样内容保留");
  assert.ok(existsSync(join(dataDir, "uploads", B, "marker.txt")));
  assert.equal(await repo(E.BlobHolders).countBy({ workspaceId: B, sha: realB.shared }), 1);

  // 凭据：行没了；sqlite 下库文件（含 WAL）里也找不到密文与明文标记
  if (testDialect() === "sqlite") {
    const bytes = dbBytes();
    assert.equal(bytes.includes(Buffer.from(providerSecretA)), false, "模型连接的密文还在库文件里");
    assert.equal(bytes.includes(Buffer.from(SECRET_MARK + "-" + A)), false, "凭据还在库文件里");
  }

  // 平台审计：谁、何时、删了哪个
  const log = await repo(E.Audit).findOne({ where: { workspaceId: W.PLATFORM_AUDIT_WORKSPACE, action: "workspace.delete", target: A } });
  assert.ok(log, "平台审计有一条");
  assert.equal(log!.userId, owner);
  assert.ok(Number(log!.createdAt) > 0);
  assert.equal(JSON.parse(log!.detail).name, nameA);

  // 只在 A 的编辑者：按注册时的逻辑补建了一个自己的工作空间
  const mine = await repo(E.Memberships).find({ where: { userId: editorId } });
  assert.equal(mine.length, 1);
  assert.equal(mine[0].role, "owner");
  assert.notEqual(mine[0].workspaceId, A);
  // 已删的工作空间再访问：403（前端据此清掉本地记的工作空间）
  assert.equal((await app.request("/bootstrap", "GET", undefined, { headers: { "x-workspace-id": A } })).status, 403);
});

test("删掉之后 A 的自动化不再触发：到点也不建会话、不记运行", async () => {
  const MON = Date.parse("2026-10-19T10:00:00Z");
  await sched._tickSchedulerOnce(MON + 60_000);
  await runHooksSettled();
  assert.equal(await repo(E.ScheduledJobs).countBy({ workspaceId: A }), 0);
  assert.equal(await repo(E.AutomationRuns).countBy({ workspaceId: A }), 0);
  assert.equal(await repo(E.Sessions).countBy({ workspaceId: A }), 0);
  assert.equal(await repo(E.Runs).countBy({ workspaceId: A }), 0);
  // B 的自动化还在排（周五）
  assert.ok(await sched.getJob(B, S.AUTOMATION_JOB, realB.automationId));
});

test("删掉最后一个工作空间：按注册时的逻辑补建一个，跳过去", async () => {
  const nameB = (await repo(E.Workspaces).findOneBy({ id: B }))!.name;
  const r = await del(B, { confirmName: nameB }, inB);
  assert.equal(r.status, 200, r.text);
  assert.notEqual(r.body.next.id, B);
  assert.match(r.body.next.name, /owner/);
  const list = await repo(E.Memberships).find({ where: { userId: owner } });
  assert.deepEqual(list.map((m) => m.workspaceId), [r.body.next.id]);
  assert.equal(await repo(E.Workspaces).countBy({ id: B }), 0);
  assert.equal(existsSync(join(dataDir, "artifacts", B)), false);
});
