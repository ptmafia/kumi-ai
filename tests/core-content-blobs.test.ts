/**
 * 核心路径的大内容放对象存储（设计 §11、§12 ④，迁移 1758000080900-CoreContentBlobs）：
 * - 本体草稿 / 已发布定义、发布版本的定义以 sha 存，读写经本体接口照旧（保存、发布、回滚、版本读取）；
 * - 对话引擎：事件、会话提交、动作结果单条超过 64 KB 才转存，库里是引用（带顶层短字段摘要，按字段查库照常），读回一致；不超的完全不变；
 * - 迁移把现有内容搬进对象存储，可重复执行（先 down 回到旧表结构、写入旧格式的行，再 up 两次）；
 * - 保留期回收不删这些仍被引用的内容。
 * 行为层面的端到端（确认、多轮、会话 / 导出 / 运行详情 / 事件流 / 冷回放）在 tests/engine-large-payload.test.ts。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { setupTestDb, teardownTestDb, findRow, findRows, seedWorkspace, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { baseDef } from "./helpers/ontology-changes.ts";

await setupTestDb("core-content-blobs");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
const { getDataSource } = await import("../server/db/data-source.ts");
const { getBlobText, hasBlob, putBlob } = await import("../server/blobs/store.ts");
const { isPayloadRef, payloadSha, PAYLOAD_LIMIT } = await import("../server/blobs/payload.ts");
const { CoreContentBlobs1758000080900, moveCoreContent } = await import("../server/db/migrations/1758000080900-CoreContentBlobs.ts");
const { saveDraft, getOntology } = await import("../server/ontology/defs.ts");
const { publish, rollback, versions: listVersions } = await import("../server/ontology/publish.ts");

const MARKER = "BIG-PAYLOAD-START-55aa";
const bigText = JSON.stringify({ marker: MARKER, rows: Array.from({ length: 1000 }, (_, i) => ({ i, note: '"'.repeat(40) })) });
const api = createServer((_req, res) => void res.writeHead(200, { "content-type": "application/json" }).end(bigText));
await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));

after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await new Promise<void>((r) => api.close(() => r()));
  await teardownTestDb();
});

const { ctx } = await seedWorkspace({ workspaceId: "ws_ccb", userId: "u_ccb", name: "核心大内容" });
const ws = ctx.workspaceId;
/** 第二个测试里那次运行 / 会话（迁移测试往它名下插旧格式的行：事件、提交有外键） */
const engine = { runId: "", sessionId: "" };

async function columns(table: string): Promise<string[]> {
  const q = getDataSource().createQueryRunner();
  try {
    return q.connection.options.type === "postgres"
      ? ((await q.getTable(table))?.columns.map((c) => c.name) ?? [])
      : ((await q.query(`PRAGMA table_info("${table}")`)) as { name: string }[]).map((c) => c.name);
  } finally {
    await q.release();
  }
}

test("ontology draft, published and version definitions are blobs, not columns", async () => {
  const cols = await columns("asset_ontologies");
  assert.ok(!cols.includes("draft") && !cols.includes("published"));
  assert.ok(["draftSha", "draftSize", "publishedSha", "publishedSize", "draftHash", "publishedHash"].every((c) => cols.includes(c)));
  assert.ok(!(await columns("onto_versions")).includes("definition") && (await columns("onto_versions")).includes("definitionSha"));

  const cur = await getOntology(ctx, "core");
  const def = baseDef();
  await saveDraft(ctx, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
  const row = await findRow<any>("asset_ontologies", { workspaceId: ws, coreMarker: 1 });
  assert.equal(row.publishedSha, null, "没发布过：已发布定义为空");
  const draft = JSON.parse(await getBlobText(ws, row.draftSha));
  assert.deepEqual(draft.types.map((t: any) => t.name), def.types.map((t) => t.name));
  assert.equal(Number(row.draftSize), Buffer.byteLength(await getBlobText(ws, row.draftSha)));
  // 读回（资产层还原）
  const got = await getOntology(ctx, "core");
  assert.deepEqual(got.data.draft.types.map((t: any) => t.name), def.types.map((t) => t.name));

  // 发布：已发布定义与版本定义在对象存储
  await publish(ctx, "core");
  const pub = await findRow<any>("asset_ontologies", { workspaceId: ws, coreMarker: 1 });
  assert.ok(pub.publishedSha);
  const v1 = await findRow<any>("onto_versions", { workspaceId: ws, ontologyId: (await getOntology(ctx, "core")).id, v: 1 });
  assert.deepEqual(JSON.parse(await getBlobText(ws, v1.definitionSha)).types.map((t: any) => t.name), def.types.map((t) => t.name));
  const after1 = await getOntology(ctx, "core");
  assert.ok(after1.data.published, "读回已发布定义");
  assert.equal(after1.data.draftHash, after1.data.publishedHash);

  // 改草稿再发布、回滚到 v1：版本定义按 sha 读回
  const next = { ...after1.data.draft, types: after1.data.draft.types.map((t: any, i: number) => (i === 0 ? { ...t, title: t.title + "（改）" } : t)) };
  await saveDraft(ctx, "core", { definition: next, expectedDraftHash: after1.data.draftHash });
  await publish(ctx, "core");
  await rollback(ctx, "core", 1);
  const rolled = await getOntology(ctx, "core");
  assert.equal(rolled.data.published.types[0].title, def.types[0].title, "回滚读的是 v1 的定义");
  assert.ok((await listVersions(ctx, "core")).length >= 3);
});

test("large engine payloads are offloaded with a summary and restored on read; small ones unchanged", async () => {
  const provider = (await app.request("/resources", "POST", { kind: "provider", name: "OpenAI 兼容", data: { protocol: "openai", baseUrl: model.base, model: "ccb-model", contextWindow: 400_000, maxRetries: 0 }, secret: "k" })).body;
  const tool = (await app.request("/resources", "POST", { kind: "tool", name: "大报表", data: { description: "取整份报表", type: "http", url: `http://127.0.0.1:${(api.address() as any).port}/r`, method: "POST", schema: { type: "object", properties: {} }, headers: {}, approval: true, enabled: true } })).body;
  const agent = (await app.request("/resources", "POST", { kind: "agent", name: "报表助手", data: { prompt: "你是报表助手", providerId: provider.id, model: "ccb-model", toolIds: [tool.id], maxTokens: 2000, memoryEnabled: false, interactiveUi: false, artifactEnabled: false } })).body;
  assert.equal((await app.request(`/agents/${agent.id}/publish`, "POST", {})).status, 200);
  model.setScript("ccb-model", (i: ScriptInput) => (!i.toolResults.length ? { calls: [{ id: "c1", name: (t: string[]) => t.find((n) => n.startsWith("tool_")), args: {} }] } : { text: "好了" }));
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "取报表" });
  const waiting = await app.waitRun(r.body.runId, (x) => x.status === "awaiting_approval");
  await app.request(`/actions/${waiting.actions[0].id}/decision`, "POST", { approved: true });
  const done = await app.waitRun(r.body.runId);
  assert.equal(done.status, "completed", done.error);
  engine.runId = r.body.runId;
  engine.sessionId = s.body.id;
  const { eventsFlushed } = await import("../server/runtime.ts");
  await eventsFlushed(r.body.runId);

  // 事件：超过 64 KB 的是引用（摘要里有条目号、角色），小的原样
  const events = await findRows<any>("events", { runId: r.body.runId });
  const big = events.filter((e) => isPayloadRef(e.data));
  assert.ok(big.length >= 1, "至少一条大事件转存了");
  assert.ok(events.every((e) => isPayloadRef(e.data) || Buffer.byteLength(e.data) <= PAYLOAD_LIMIT), "库里没有超过 64 KB 的事件");
  assert.ok(events.some((e) => e.type === "run_finished" && !isPayloadRef(e.data)), "小事件不变");
  const saved = big.find((e) => e.type === "message_saved");
  assert.ok(saved, "保存的工具结果消息转存了");
  const summary = JSON.parse(saved.data);
  const full = JSON.parse(await getBlobText(app.workspace, payloadSha(saved.data)!));
  assert.equal(summary.id, full.id, "摘要里留着条目号（按字段查库照常）");
  assert.equal(summary.role, "toolResult");
  assert.ok(JSON.stringify(full).includes(MARKER));
  // 会话提交与动作结果
  const commits = await findRows<any>("session_commits", { sessionId: s.body.id });
  assert.ok(commits.some((c) => isPayloadRef(c.writes)), "大的会话提交转存了");
  assert.ok(commits.every((c) => isPayloadRef(c.writes) || Buffer.byteLength(c.writes) <= PAYLOAD_LIMIT));
  const action = await findRow<any>("actions", { runId: r.body.runId });
  assert.ok(isPayloadRef(action.result), "大的动作结果转存了");
  assert.ok((await getBlobText(app.workspace, payloadSha(action.result)!)).includes(MARKER));
  // 读路径还原：运行详情、会话详情
  assert.ok(JSON.stringify((await app.request(`/runs/${r.body.runId}`)).body.actions[0].result).includes(MARKER));
  assert.ok(JSON.stringify((await app.request(`/sessions/${s.body.id}`)).body.messages).includes(MARKER));
});

test("migration moves existing core content idempotently", async () => {
  const ds = getDataSource();
  const pg = ds.options.type === "postgres";
  const p = (i: number) => (pg ? `$${i}` : "?");
  const q = ds.createQueryRunner();
  const m = new CoreContentBlobs1758000080900();
  const row = await findRow<any>("asset_ontologies", { workspaceId: ws, coreMarker: 1 });
  const draftBefore = await getBlobText(ws, row.draftSha);
  const bigEvent = JSON.stringify({ id: 4242, role: "assistant", content: "旧库里的长回答".repeat(6000) });
  const bigCommit = JSON.stringify([{ kind: "put", value: "旧提交".repeat(12000) }]);
  try {
    await m.down(q);
    assert.ok((await columns("asset_ontologies")).includes("draft"));
    assert.ok(!(await columns("asset_ontologies")).includes("draftSha"));
    const old = ((await q.query(`SELECT "draft" FROM "asset_ontologies" WHERE "id" = ${p(1)}`, [row.id])) as { draft: string }[])[0]!;
    assert.equal(old.draft, draftBefore, "回退时草稿原样写回列");
    assert.ok(!(await findRows<any>("events", {})).some((e) => isPayloadRef(e.data)), "回退时事件引用还原成原文");
    // 旧格式的行：超过 64 KB 的事件、会话提交，一条小事件
    await q.query(`INSERT INTO "events" ("workspaceId", "runId", "type", "data", "createdAt") VALUES (${[1, 2, 3, 4, 5].map(p).join(", ")})`, [ws, engine.runId, "message_saved", bigEvent, Date.now()]);
    await q.query(`INSERT INTO "events" ("workspaceId", "runId", "type", "data", "createdAt") VALUES (${[1, 2, 3, 4, 5].map(p).join(", ")})`, [ws, engine.runId, "old_small", '{"status":"completed"}', Date.now()]);
    await q.query(`INSERT INTO "session_commits" ("sessionId", "seq", "workspaceId", "writes", "timestamp") VALUES (${[1, 2, 3, 4, 5].map(p).join(", ")})`, [engine.sessionId, 1_000_000, ws, bigCommit, Date.now()]);
    await moveCoreContent(q);
    assert.equal(await moveCoreContent(q), 0, "已经搬过的不再处理");
    await m.up(q);
    await m.up(q); // 旧列已删：什么都不做
  } finally {
    await q.release();
  }
  assert.ok(!(await columns("asset_ontologies")).includes("draft"));
  assert.ok(!(await columns("onto_versions")).includes("definition"));
  assert.equal(await getBlobText(ws, (await findRow<any>("asset_ontologies", { id: row.id })).draftSha), draftBefore);
  const ev = await findRows<any>("events", { runId: engine.runId, workspaceId: ws });
  const be = ev.find((e) => e.type === "message_saved");
  assert.ok(isPayloadRef(be.data));
  assert.equal(await getBlobText(ws, payloadSha(be.data)!), bigEvent);
  assert.equal(JSON.parse(be.data).id, 4242);
  assert.equal(ev.find((e) => e.type === "old_small").data, '{"status":"completed"}');
  const c = await findRow<any>("session_commits", { sessionId: engine.sessionId, seq: 1_000_000 });
  assert.equal(await getBlobText(ws, payloadSha(c.writes)!), bigCommit);
  // 迁移后主线照常：读、存、发布
  const o = await getOntology(ctx, "core");
  await saveDraft(ctx, "core", { definition: o.data.draft, expectedDraftHash: o.data.draftHash });
});

test("retention keeps referenced core content blobs", async () => {
  const { utimes } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { dataDir } = await import("../server/store.ts");
  const { runRetention } = await import("../server/engine/retention.ts");
  const o = await findRow<any>("asset_ontologies", { workspaceId: ws, coreMarker: 1 });
  const v = await findRow<any>("onto_versions", { workspaceId: ws, v: 1 });
  const ev = (await findRows<any>("events", { runId: engine.runId, workspaceId: ws })).find((e) => isPayloadRef(e.data));
  const c = await findRow<any>("session_commits", { sessionId: engine.sessionId, seq: 1_000_000 });
  const mine = [o.draftSha, o.publishedSha, v.definitionSha, payloadSha(ev.data)!, payloadSha(c.writes)!];
  const appCommits = (await findRows<any>("session_commits", { workspaceId: app.workspace })).filter((x) => isPayloadRef(x.writes) && Number(x.seq) !== 1_000_000);
  const appAction = (await findRows<any>("actions", { workspaceId: app.workspace })).find((x) => isPayloadRef(x.result));
  const theirs = [payloadSha(appCommits[0].writes)!, payloadSha(appAction.result)!];
  const old = new Date(Date.now() - 30 * 86_400_000);
  for (const sha of mine) await utimes(join(dataDir, "artifacts", ws, sha), old, old);
  for (const sha of theirs) await utimes(join(dataDir, "artifacts", app.workspace, sha), old, old);
  const orphan = await putBlob(ws, "没人引用的旧定义");
  await utimes(join(dataDir, "artifacts", ws, orphan.sha), old, old);
  await runRetention({ days: 90 });
  for (const sha of mine) assert.ok(await hasBlob(ws, sha), `仍被引用的 ${sha.slice(0, 8)} 保留`);
  for (const sha of theirs) assert.ok(await hasBlob(app.workspace, sha), `仍被引用的 ${sha.slice(0, 8)} 保留`);
  assert.equal(await hasBlob(ws, orphan.sha), false, "无引用的删掉");
});
