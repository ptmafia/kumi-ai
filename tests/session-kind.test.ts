/**
 * 会话类型列（规模化审查 S-05）：sessions.kind（conversation / debug / eval / app / api）与发起人 createdBy。
 * - 迁移按旧规则回填存量会话（名称前缀、appRef），发起人取会话资产的所有者；只动没回填过的行（createdBy 为空），可重复执行；
 * - 建会话的地方写入类型：POST /sessions（会话 / 调试）、应用、外部 API；评估、应用见 evals.test.ts、apps-agents-chat.test.ts；
 * - shared/session-kind.ts 只读字段，名称前缀不再作为依据（调试会话改了名也还是调试会话）。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, findRow, updateRows } from "./helpers/db.ts";

await setupTestDb("session-kind");
const { handleApi } = await import("../server/api.ts");
const app: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (app.address() as any).port;
after(async () => {
  app.closeAllConnections();
  app.close();
  await teardownTestDb();
});
const { getDataSource } = await import("../server/db/data-source.ts");
const { sha } = await import("../server/store");
const { addAgent } = await import("./helpers/apps.ts");
const { sessionKind, SESSION_KINDS } = await import("../shared/session-kind.ts");
const ws = "ws_session_kind";
const { ctx: owner } = await seedWorkspace({ workspaceId: ws, userId: "u_sk_owner", name: "SK" });
await insertRow("auth_sessions", { token: sha("tok_sk_owner"), userId: "u_sk_owner", expiresAt: Date.now() + 3600_000 });
const call = async (path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, {
    method,
    headers: { cookie: "kumi_session=tok_sk_owner", "x-workspace-id": ws, origin: base, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
};
const agentId = await addAgent(owner, "周报助手");

async function indexNames(table: string): Promise<string[]> {
  const ds = getDataSource();
  const d = ds.options.type;
  if (d === "better-sqlite3") return ((await ds.query(`PRAGMA index_list(${table})`)) as any[]).map((r) => r.name);
  if (d === "postgres") return ((await ds.query(`SELECT indexname FROM pg_indexes WHERE tablename = $1`, [table])) as any[]).map((r) => r.indexname);
  return ((await ds.query(`SHOW INDEX FROM \`${table}\``)) as any[]).map((r) => r.Key_name);
}

test("迁移：存量会话按名称前缀与 appRef 回填类型，发起人取会话资产的所有者；只动没回填过的行，可重复执行", async () => {
  const t = Date.now();
  const legacy = (id: string, name: string, extra: Record<string, unknown> = {}) =>
    insertRow("sessions", { id, workspaceId: ws, agentId, name, archived: false, activeRun: null, createdAt: t, updatedAt: t, ...extra });
  await legacy("s_legacy_chat", "本周投放复盘");
  await legacy("s_legacy_debug_zh", "调试 · 周报助手");
  await legacy("s_legacy_debug_en", "Debug · Weekly");
  await legacy("s_legacy_debug_ja", "デバッグ · 週報");
  await legacy("s_legacy_eval", "[评估] 销售回归集 · 3", { archived: true });
  await legacy("s_legacy_app", "周报应用", { appRef: "res:app_1", appUserId: "u_sk_owner" });
  // 模拟迁移前的旧行：类型是默认值、没有发起人
  for (const id of ["s_legacy_chat", "s_legacy_debug_zh", "s_legacy_debug_en", "s_legacy_debug_ja", "s_legacy_eval", "s_legacy_app"])
    await updateRows("sessions", { id }, { kind: "conversation", createdBy: null });
  await updateRows("assets", { id: "s_legacy_chat" }, { ownerId: "u_sk_owner" });
  // 已经回填过（有发起人）的行不动：哪怕名字像调试会话
  await legacy("s_new_named_like_debug", "调试 · 其实是真实会话", { kind: "conversation", createdBy: "u_sk_owner" });

  const { SessionKind1758000028500 } = await import("../server/db/migrations/1758000028500-SessionKind.ts");
  for (let i = 0; i < 2; i++) {
    const q = getDataSource().createQueryRunner();
    try {
      await new SessionKind1758000028500().up(q);
    } finally {
      await q.release();
    }
  }
  const kindOf = async (id: string) => (await findRow("sessions", { id }))!.kind;
  assert.equal(await kindOf("s_legacy_chat"), "conversation");
  assert.equal(await kindOf("s_legacy_debug_zh"), "debug");
  assert.equal(await kindOf("s_legacy_debug_en"), "debug");
  assert.equal(await kindOf("s_legacy_debug_ja"), "debug");
  assert.equal(await kindOf("s_legacy_eval"), "eval");
  assert.equal(await kindOf("s_legacy_app"), "app");
  assert.equal(await kindOf("s_new_named_like_debug"), "conversation", "回填过的行不再按名字改类型");
  assert.equal((await findRow("sessions", { id: "s_legacy_chat" }))!.createdBy, "u_sk_owner", "发起人 = 会话资产的所有者");
  assert.equal((await findRow("sessions", { id: "s_legacy_app" }))!.createdBy, "u_sk_owner", "应用会话的发起人 = 使用者");
});

test("索引：工作空间 + 类型 + 归档 + 更新时间；工作空间 + 发起人 + 类型 + 更新时间", async () => {
  const names = await indexNames("sessions");
  assert.ok(names.includes("idx_sessions_kind"), String(names));
  assert.ok(names.includes("idx_sessions_creator"), String(names));
});

test("POST /sessions：默认是会话；调试面板传 kind=debug；评估 / 应用类型不能从这里建；发起人是当前用户", async () => {
  const plain = await call("/sessions", "POST", { agentId });
  assert.equal(plain.status, 201, JSON.stringify(plain.body));
  assert.equal(plain.body.kind, "conversation");
  assert.equal((await findRow("sessions", { id: plain.body.id }))!.createdBy, "u_sk_owner");
  const debug = await call("/sessions", "POST", { agentId, name: "随便起的名字", kind: "debug" });
  assert.equal(debug.status, 201, JSON.stringify(debug.body));
  assert.equal(debug.body.kind, "debug", "类型看字段，不看名字");
  assert.equal((await call("/sessions", "POST", { agentId, kind: "eval" })).status, 400);
  assert.equal((await call("/sessions", "POST", { agentId, kind: "app" })).status, 400);
});

test("POST /agents/:id/runs 不带 sessionId：新建的会话类型是 api（外部调用），不进「最近」", async () => {
  const r = await call(`/agents/${agentId}/runs`, "POST", { input: "你好" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal((await findRow("sessions", { id: r.body.sessionId }))!.kind, "api");
});

test("sessionKind 只读字段：改了名的调试会话仍是调试；叫「调试 · 」的真实会话仍是会话", () => {
  assert.deepEqual([...SESSION_KINDS], ["conversation", "debug", "eval", "app", "api", "automation"]); // automation：自动规则请 Agent 分析（本体 P1）
  assert.equal(sessionKind({ kind: "debug" }), "debug");
  assert.equal(sessionKind({ kind: "conversation" }), "conversation");
  assert.equal(sessionKind({ kind: "eval" }), "eval");
  // 字段缺失（不该出现）按会话处理
  assert.equal(sessionKind({ name: "[评估] x" } as any), "conversation");
});
