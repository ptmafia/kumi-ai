/**
 * 评估在数据多时（规模化审查 S-50 / S-52）：
 * - 评估任务列表：游标分页 + 总数，按 Agent、类型、状态筛选（以前固定前 100 个，旧任务静默消失）；
 * - 运行中的结果只拉变化的部分：?changedSince=<asOf> 只给这之后结束的与正在处理的，回带新的 asOf（以前每 3 秒整份重拉）。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";

await setupTestDb("evals-scale");
const { handleApi } = await import("../server/api.ts");
const app: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (app.address() as any).port;
after(async () => {
  app.closeAllConnections();
  app.close();
  await teardownTestDb();
});
const { sha } = await import("../server/store");
const { addAgent } = await import("./helpers/apps.ts");
const ws = "ws_evscale";
const { ctx: owner } = await seedWorkspace({ workspaceId: ws, userId: "u_evs", name: "EVS" });
await insertRow("auth_sessions", { token: sha("tok_evs"), userId: "u_evs", expiresAt: Date.now() + 3600_000 });
const get = async (path: string) => {
  const r = await fetch(base + "/api" + path, { headers: { cookie: "kumi_session=tok_evs", "x-workspace-id": ws, origin: base } });
  return { status: r.status, body: (await r.json()) as any };
};
const a1 = await addAgent(owner, "客服助手");
const a2 = await addAgent(owner, "销售助手");
const T = 1_700_000_000_000;
const run = (id: string, agentId: string, kind: string, status: string, i: number) =>
  insertRow("eval_runs", { id, workspaceId: ws, kind, agentId, setId: null, day: null, config: "{}", status, total: 3, done: 0, passed: 0, failed: 0, summary: "{}", createdBy: "u_evs", createdAt: T + i, finishedAt: null, error: null });
for (let i = 0; i < 7; i++) await run(`er_${i}`, i % 2 ? a2 : a1, i % 3 === 0 ? "dataset" : "records", i === 6 ? "running" : "completed", i);

test("评估任务列表：游标分页（新的在前）、第一页带总数，翻到底不重不漏", async () => {
  const seen: string[] = [];
  let cursor: string | null = null;
  let first = true;
  do {
    const r: any = await get(`/evals/runs?limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    if (first) assert.equal(r.body.total, 7);
    first = false;
    seen.push(...r.body.items.map((x: any) => x.id));
    cursor = r.body.nextCursor;
  } while (cursor);
  assert.deepEqual(seen, ["er_6", "er_5", "er_4", "er_3", "er_2", "er_1", "er_0"]);
});

test("按 Agent、类型、状态筛选", async () => {
  const ids = async (q: string) => (await get(`/evals/runs?${q}`)).body.items.map((x: any) => x.id);
  assert.deepEqual(await ids(`agentId=${a2}`), ["er_5", "er_3", "er_1"]);
  assert.deepEqual(await ids("kind=dataset"), ["er_6", "er_3", "er_0"]);
  assert.deepEqual(await ids("status=running"), ["er_6"]);
  assert.deepEqual(await ids(`kind=records&agentId=${a1}`), ["er_4", "er_2"]);
  assert.equal((await get("/evals/runs?status=bogus")).status, 400);
});

test("运行中的结果：changedSince 只给之后结束的与正在处理的，回带新的 asOf；不带时给全部", async () => {
  const res = (id: string, status: string, finishedAt: number | null) =>
    insertRow("eval_results", { id, evalRunId: "er_6", workspaceId: ws, agentId: a1, caseId: null, sourceRunId: null, sessionId: null, input: "问题 " + id, actualOutput: "", expectedOutput: "", data: "{}", scores: "[]", passed: null, status, error: null, attempts: 0, heartbeatAt: null, instanceId: null, createdAt: T, finishedAt });
  const now = Date.now();
  await res("r_old", "done", now - 60_000);
  await res("r_new", "done", now - 1000);
  await res("r_run", "running", null);
  await res("r_pending", "pending", null);
  const full = await get("/evals/runs/er_6");
  assert.equal(full.body.results.length, 4);
  assert.equal(typeof full.body.asOf, "number");
  const part = await get(`/evals/runs/er_6?changedSince=${now - 5000}`);
  assert.equal(part.status, 200);
  assert.deepEqual(part.body.results.map((r: any) => r.id).sort(), ["r_new", "r_run"]);
  assert.equal(part.body.partial, true);
  assert.ok(part.body.asOf >= now - 5000);
  assert.equal(part.body.status, "running", "任务的进度与状态照样在");
});

test("索引：评估任务按工作空间 + 时间倒序翻页（不限定 Agent 时走得了索引）", async () => {
  const { getDataSource } = await import("../server/db/data-source.ts");
  const ds = getDataSource();
  const d = ds.options.type;
  const names: string[] =
    d === "better-sqlite3"
      ? ((await ds.query(`PRAGMA index_list(eval_runs)`)) as any[]).map((r) => r.name)
      : d === "postgres"
        ? ((await ds.query(`SELECT indexname FROM pg_indexes WHERE tablename = $1`, ["eval_runs"])) as any[]).map((r) => r.indexname)
        : ((await ds.query("SHOW INDEX FROM `eval_runs`")) as any[]).map((r) => r.Key_name);
  assert.ok(names.includes("idx_eval_runs_ws_created"), String(names));
});
