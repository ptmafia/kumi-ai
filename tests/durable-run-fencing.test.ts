/**
 * durable 运行（server/engine/durable/kumi-run.ts driveDurableRun + wiring 收尾）在存储提交失败时的最终状态：
 *   - 运行中会话被别的实例接管（fencing 拒绝本实例的提交）：本实例不收尾（不落终态、不释放会话锁、不发 run_finished），
 *     运行行留给接管方；接管方（这里模拟成：别的实例也失联，本实例按心跳过期回收）resume 接着跑完。
 *   - 提交遇到非 fencing 的数据库错误：运行落成终态（失败），会话锁释放，不卡在 running。
 * TEST_DB 选 sqlite / pg。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, stopInflightRuns, findRow, updateRows, eventsOfRun } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";

await setupTestDb("durable-run-fencing");

// ---------- 模型：带 BLOCK 的请求等测试放行，其余立即回答 ----------
let gate: { reached: () => void; release: Promise<void> } | null = null;
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
};
const fixture: Server = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
  if (!req.url?.endsWith("/chat/completions")) return void res.writeHead(404).end();
  const all = JSON.stringify(body.messages ?? []);
  const system = String(body.messages?.[0]?.content ?? "");
  if (gate && all.includes("BLOCK") && !system.includes("起标题")) {
    const g = gate;
    gate = null;
    g.reached();
    await g.release;
  }
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const chunk = (delta: unknown, finish: string | null = null) =>
    res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
  chunk({ role: "assistant" });
  chunk({ content: system.includes("起标题") ? "标题" : "回答完毕" });
  chunk({}, "stop");
  res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: body.model, choices: [], usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 } })}\n\n`);
  res.end("data: [DONE]\n\n");
});
await new Promise<void>((r) => fixture.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(fixture.address() as any).port}/v1`;

const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await new Promise<void>((r) => fixture.close(() => r()));
  await teardownTestDb();
});

const own = await import("../server/engine/durable/ownership.ts");
const { whenRunSettles } = await import("../server/engine/wiring.ts");
const { reclaimStaleRuns, INSTANCE_STALE_MS } = await import("../server/engine/instance.ts");

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Fixture", { protocol: "openai", baseUrl: base, model: "fence-model", contextWindow: 32000, maxRetries: 0 }, "k");
const agent = await created("agent", "Fencing", { prompt: "p", providerId: provider.id, model: "fence-model", memoryEnabled: false, status: "draft" });

async function startBlockedRun(): Promise<{ sessionId: string; runId: string; release: () => void }> {
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  assert.equal(s.status, 201, s.text);
  // 先跑一轮让会话的 durable 存储建好
  const first = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "你好" });
  assert.equal(first.status, 201, first.text);
  assert.equal((await app.waitRun(first.body.runId)).status, "completed");
  const reached = deferred();
  const release = deferred();
  gate = { reached: reached.resolve, release: release.promise };
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "BLOCK 这一轮" });
  assert.equal(r.status, 201, r.text);
  await reached.promise;
  return { sessionId: s.body.id, runId: r.body.runId, release: release.resolve };
}

test("运行中被别的实例接管（fencing）：本实例不收尾、运行行留给接管方；接管方 resume 后跑完", async () => {
  const { sessionId, runId, release } = await startBlockedRun();
  // 另一个实例强行接管这个会话（epoch + 1）：本实例之后的提交都被 fencing 拒绝
  const other = await own.takeoverSession(sessionId, { instance: "inst-other", leaseMs: 60_000 });
  assert.ok(other.ok);
  release();
  await whenRunSettles(runId);
  const run = await findRow<any>("runs", { id: runId });
  assert.equal(run.status, "running", "被接管的一方不落终态（不能把接管方正在跑的运行改成失败）");
  assert.equal((await findRow<any>("sessions", { id: sessionId })).activeRun, runId, "会话锁不释放");
  assert.ok(!(await eventsOfRun(runId)).some((e: any) => e.type === "run_finished"), "不发 run_finished");

  // 接管方也失联了：运行心跳过期，本实例按回收接管（resume），运行跑完
  await updateRows("runs", { id: runId }, { heartbeatAt: Date.now() - INSTANCE_STALE_MS - 1000 });
  await updateRows("session_owners", { sessionId }, { leaseUntil: 1 });
  const r = await reclaimStaleRuns();
  assert.equal(r.resumed, 1, JSON.stringify(r));
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  assert.equal((await findRow<any>("sessions", { id: sessionId })).activeRun, null);
});

/** 让这个会话的提交日志插入在数据库里报错（触发器；与 fencing 无关的真实数据库错误），返回撤掉它的函数 */
async function failCommitInserts(sessionId: string): Promise<() => Promise<void>> {
  const { getDataSource } = await import("../server/db/data-source.ts");
  const ds = getDataSource();
  const sid = sessionId.replace(/[^a-z0-9_]/gi, "");
  if (ds.options.type === "postgres") {
    await ds.query(`CREATE OR REPLACE FUNCTION kumi_test_fail_commit() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'injected: commit insert failed'; END $$ LANGUAGE plpgsql`);
    await ds.query(`CREATE TRIGGER kumi_test_fail_commit BEFORE INSERT ON session_commits FOR EACH ROW WHEN (NEW."sessionId" = '${sid}') EXECUTE FUNCTION kumi_test_fail_commit()`);
    return async () => {
      await ds.query(`DROP TRIGGER IF EXISTS kumi_test_fail_commit ON session_commits`);
      await ds.query(`DROP FUNCTION IF EXISTS kumi_test_fail_commit()`);
    };
  }
  await ds.query(`CREATE TRIGGER kumi_test_fail_commit BEFORE INSERT ON session_commits WHEN NEW."sessionId" = '${sid}' BEGIN SELECT RAISE(ABORT, 'injected: commit insert failed'); END`);
  return async () => void (await ds.query(`DROP TRIGGER IF EXISTS kumi_test_fail_commit`));
}

// 产品缺陷（本分支上复现）：提交日志插入报普通数据库错误时，pi-durable 把会话标为 poisoned（"reopen it"），宿主只在 fencing 拒绝时
// 关会话，这里没人关 → 提交永远不落定，运行卡在 running 直到看门狗，会话锁不释放。修复在 fix/runtime-review b5bae4a7
// （storage.ts 结果不明时追平 / 重试、仍失败标失效，host.ts 据此关会话）——与本分支同改 storage.ts / host.ts，这里只写测试。
// 已在 fix/runtime-review 上验证 sqlite 与 pg 都通过；合并后去掉 skip。
test("提交遇到非 fencing 的数据库错误：运行落成终态、释放会话锁，不卡在 running；之后会话还能用", { skip: "等合并 fix/runtime-review b5bae4a7 后启用（修复在 storage.ts / host.ts）" }, async () => {
  const { sessionId, runId, release } = await startBlockedRun();
  const undo = await failCommitInserts(sessionId);
  let done: any;
  try {
    release();
    done = await app.waitRun(runId);
  } finally {
    await undo();
  }
  assert.ok(["failed", "interrupted"].includes(done.status), `运行落成终态：${done.status} ${done.error ?? ""}`);
  assert.equal((await findRow<any>("sessions", { id: sessionId })).activeRun, null, "会话锁已释放");
  assert.ok((await eventsOfRun(runId)).some((e: any) => e.type === "run_finished"), "发了 run_finished");
  // 数据库恢复后会话还能接着用（宿主重开会话、从库重放）
  const next = await app.request(`/sessions/${sessionId}/runs`, "POST", { input: "还能聊吗" });
  assert.equal(next.status, 201, next.text);
  assert.equal((await app.waitRun(next.body.runId)).status, "completed");
});
