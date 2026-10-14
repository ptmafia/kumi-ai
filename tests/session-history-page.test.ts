/**
 * 长会话分段读取（规模化审查 S-11）：GET /sessions/:id?turns=N 只给最近 N 轮（从倒数第 N 条提问起）；
 * ?before=<消息 id>&turns=N 给这条之前的 N 轮（往上滚加载更早的）；?from=<消息 id> 给这条起到最后（运行结束后重拉当前窗口）。
 * 返回 history = { hasMore, first, earlier（窗口之前的提问数，页头「N 轮」按整个会话算）}；子 Agent 运行只带窗口里的运行派生出来的。不带参数时照旧给全部。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";

await setupTestDb("session-history-page");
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
const ws = "ws_hist";
const { ctx: owner } = await seedWorkspace({ workspaceId: ws, userId: "u_hist", name: "H" });
await insertRow("auth_sessions", { token: sha("tok_hist"), userId: "u_hist", expiresAt: Date.now() + 3600_000 });
const get = async (path: string) => {
  const r = await fetch(base + "/api" + path, { headers: { cookie: "kumi_session=tok_hist", "x-workspace-id": ws, origin: base } });
  return { status: r.status, body: (await r.json()) as any };
};
const agentId = await addAgent(owner, "长会话助手");
const sid = "session_long";
const t0 = 1_700_000_000_000;
await insertRow("sessions", { id: sid, workspaceId: ws, agentId, name: "长会话", archived: false, activeRun: null, createdAt: t0, updatedAt: t0 });
// 10 轮：每轮 1 条提问 + 2 条回答；第 i 轮的运行 run_i
let seq = 0;
for (let i = 0; i < 10; i++) {
  await insertRow("runs", { id: `run_${i}`, workspaceId: ws, sessionId: sid, status: "completed", mode: "demo", snapshot: "{}", createdAt: t0 + i * 100, finishedAt: t0 + i * 100 + 50 });
  for (const [j, role] of (["user", "assistant", "assistant"] as const).entries())
    await insertRow("messages", { seq: ++seq, id: `m${i}_${j}`, workspaceId: ws, sessionId: sid, runId: `run_${i}`, role, content: `${role} ${i}.${j}`, data: JSON.stringify({ role, content: [{ type: "text", text: `${role} ${i}.${j}` }], timestamp: t0 + i * 100 + j }), createdAt: t0 + i * 100 + j });
}
// 正文是 durable 会话存储：按旧格式（messages 表）造好，再走启动时的一次性迁移迁进来
await (await import("../server/engine/durable/migrate-sessions.ts")).migrateLegacySessions();
// 迁进来的条目号是 durable 的；用例按「m<轮>_<条>」的标签写，标签 ↔ 条目号按正文对上
const all = (await get(`/sessions/${sid}`)).body.messages as { id: string; content: string }[];
const labelOf = new Map(all.map((m) => [m.id, m.content.replace(/^\w+ (\d+)\.(\d+)$/, "m$1_$2")] as const));
const idOf = (label: string) => all.find((m) => labelOf.get(m.id) === label)?.id ?? label;
const ids = (b: any) => b.messages.map((m: any) => labelOf.get(m.id) ?? m.id);
const hist = (b: any) => (b.history ? { ...b.history, first: labelOf.get(b.history.first) ?? b.history.first } : b.history);

test("不带参数：全部消息（导出等照旧）", async () => {
  const r = await get(`/sessions/${sid}`);
  assert.equal(r.body.messages.length, 30);
  assert.equal(r.body.history, undefined);
});

test("turns=3：只给最近 3 轮，hasMore，first 是窗口第一条", async () => {
  const r = await get(`/sessions/${sid}?turns=3`);
  assert.deepEqual(ids(r.body), ["m7_0", "m7_1", "m7_2", "m8_0", "m8_1", "m8_2", "m9_0", "m9_1", "m9_2"]);
  assert.deepEqual(hist(r.body), { hasMore: true, first: "m7_0", earlier: 7 });
  assert.equal(r.body.runs.length, 10, "运行摘要仍是全部（页头统计）");
});

test("before + turns：往上再取 3 轮；取到头 hasMore = false", async () => {
  const r = await get(`/sessions/${sid}?before=${idOf("m7_0")}&turns=3`);
  assert.deepEqual(ids(r.body)[0], "m4_0");
  assert.equal(ids(r.body).at(-1), "m6_2");
  assert.deepEqual(hist(r.body), { hasMore: true, first: "m4_0", earlier: 4 });
  const top = await get(`/sessions/${sid}?before=${idOf("m1_0")}&turns=3`);
  assert.deepEqual(ids(top.body), ["m0_0", "m0_1", "m0_2"]);
  assert.deepEqual(hist(top.body), { hasMore: false, first: "m0_0", earlier: 0 });
});

test("from：从这条起到最后（运行结束后重拉当前窗口，不丢已加载的更早部分）；这条已不在主分支上时退回最近 N 轮", async () => {
  const r = await get(`/sessions/${sid}?from=${idOf("m4_0")}&turns=3`);
  assert.equal(ids(r.body)[0], "m4_0");
  assert.equal(ids(r.body).length, 18);
  assert.deepEqual(hist(r.body), { hasMore: true, first: "m4_0", earlier: 4 });
  const gone = await get(`/sessions/${sid}?from=m_gone&turns=3`);
  assert.equal(ids(gone.body)[0], "m7_0");
});

test("subRunsFor：只带窗口里的运行派生的子 Agent 运行（含嵌套）", async () => {
  const { subRunsFor } = await import("../server/engine/session-read.ts");
  const subs = [
    { runId: "s1", parentRunId: "run_9" },
    { runId: "s2", parentRunId: "s1" },
    { runId: "s3", parentRunId: "run_1" },
  ];
  assert.deepEqual(subRunsFor(subs, new Set(["run_9"])).map((s) => s.runId), ["s1", "s2"]);
});

test("limit：消息条数够了也停，在一轮的开头停（不把一轮切成两半）", async () => {
  const r = await get(`/sessions/${sid}?turns=100&limit=4`);
  assert.deepEqual(ids(r.body), ["m8_0", "m8_1", "m8_2", "m9_0", "m9_1", "m9_2"]);
  assert.equal(r.body.history.earlier, 8);
});
