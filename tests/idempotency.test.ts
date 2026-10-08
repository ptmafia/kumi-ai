/** 幂等键（审查 D3）：按工作空间隔离；先占位再起运行——并发重试只起一个运行；起运行失败时释放占位允许重试；会话必须属于这个 Agent。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, countRows } from "./helpers/db.ts";

await setupTestDb("idempotency");
const { handleApi } = await import("../server/api.ts");
const app: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (app.address() as any).port;
const { whenRunSettles } = await import("../server/engine/wiring");
after(async () => {
  app.closeAllConnections();
  app.close();
  await teardownTestDb();
});
const { createApiKey } = await import("../server/store");
const { addAgent } = await import("./helpers/apps.ts");
const a = await seedWorkspace({ workspaceId: "ws_idem_a", userId: "u_idem_a", name: "A" });
const b = await seedWorkspace({ workspaceId: "ws_idem_b", userId: "u_idem_b", name: "B" });
const agentA = await addAgent(a.ctx, "A");
const agentA2 = await addAgent(a.ctx, "A2");
const agentB = await addAgent(b.ctx, "B");
const keyA = (await createApiKey(a.ctx, "a", "editor", [], null)).key;
const keyB = (await createApiKey(b.ctx, "b", "editor", [], null)).key;
const run = async (key: string, agent: string, idem: string, extra: object = {}) => {
  const r = await fetch(`${base}/api/agents/${agent}/runs`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "Idempotency-Key": idem },
    body: JSON.stringify({ input: "你好", ...extra }),
  });
  const body = await r.json();
  if (body.runId) await whenRunSettles(body.runId);
  return { status: r.status, body };
};

test("并发的同一个幂等键只起一个运行；之后的重试拿到同一个 runId", async () => {
  const results = await Promise.all([run(keyA, agentA, "dup-1"), run(keyA, agentA, "dup-1"), run(keyA, agentA, "dup-1")]);
  const ids = new Set(results.filter((r) => r.body.runId).map((r) => r.body.runId));
  assert.equal(ids.size, 1, JSON.stringify(results));
  for (const r of results) assert.ok([200, 201, 409].includes(r.status), JSON.stringify(r));
  const again = await run(keyA, agentA, "dup-1");
  assert.equal(again.body.runId, [...ids][0]);
  assert.equal(again.body.reused, true);
});

test("不同工作空间可以用同一个幂等键，互不影响；大小写不同是不同的键", async () => {
  const x = await run(keyA, agentA, "shared-key");
  const y = await run(keyB, agentB, "shared-key");
  assert.equal(y.status, 201, JSON.stringify(y));
  assert.notEqual(x.body.runId, y.body.runId);
  const z = await run(keyA, agentA, "SHARED-KEY");
  assert.notEqual(z.body.runId, x.body.runId);
});

test("起运行失败（会话不属于这个 Agent）时不留占位：换对的参数用同一个键能重试", async () => {
  const first = await run(keyA, agentA, "fix-me");
  const bad = await run(keyA, agentA2, "retry-key", { sessionId: first.body.sessionId });
  assert.equal(bad.status, 400, JSON.stringify(bad));
  const ok = await run(keyA, agentA2, "retry-key");
  assert.equal(ok.status, 201, JSON.stringify(ok));
  assert.equal(await countRows("runs", { id: ok.body.runId }), 1);
});

test("进程在占位与填写运行之间死掉留下的空占位：超过 2 分钟视为过期，同一个键可以重新起运行", async () => {
  const { insertRow } = await import("./helpers/db.ts");
  await insertRow("idempotency", { workspaceId: "ws_idem_a", key: "stale-key", runId: null, sessionId: null, createdAt: Date.now() - 5 * 60_000 });
  const r = await run(keyA, agentA, "stale-key");
  assert.equal(r.status, 201, JSON.stringify(r));
  const fresh = await insertRow("idempotency", { workspaceId: "ws_idem_a", key: "busy-key", runId: null, sessionId: null, createdAt: Date.now() });
  void fresh;
  assert.equal((await run(keyA, agentA, "busy-key")).status, 409, "刚占位的仍算进行中");
});
