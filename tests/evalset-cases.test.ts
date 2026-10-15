/**
 * 评估集用例按条增删改（规模化审查 S-53）：PATCH / DELETE /evals/sets/:id/cases/:caseId 只动这一条，
 * 读改写在事务里锁住工作空间——两个人同时改不同的用例不会互相覆盖；改不存在的用例 404；只读的人 403。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";

await setupTestDb("evalset-cases");
await import("../server/assets/hooks");
const { addMember } = await import("./helpers/apps.ts");
const { handleApi } = await import("../server/api.ts");
const server: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (server.address() as any).port;
const { sha } = await import("../server/store");
after(async () => {
  server.closeAllConnections();
  server.close();
  await teardownTestDb();
});
const ws = "ws_evalset_cases";
await seedWorkspace({ workspaceId: ws, userId: "u_ec_owner", name: "EC" });
await addMember(ws, "u_ec_editor", "editor");
await addMember(ws, "u_ec_viewer", "viewer");
const cookieOf = async (userId: string) => {
  await insertRow("auth_sessions", { token: sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
  return `kumi_session=tok_${userId}`;
};
const EDITOR = await cookieOf("u_ec_editor");
const VIEWER = await cookieOf("u_ec_viewer");
const call = async (auth: string, path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, { method, headers: { cookie: auth, "x-workspace-id": ws, "content-type": "application/json", origin: base }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const newSet = async (n: number) => {
  const r = await call(EDITOR, "/evals/sets", "POST", { name: "按条集 " + Math.random(), cases: Array.from({ length: n }, (_, i) => ({ input: `问题 ${i}`, expectedOutput: `答案 ${i}`, tags: ["t" + (i % 3)] })) });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body as { id: string; data: { cases: { id: string; input: string; expectedOutput?: string }[] } };
};
const casesOf = async (id: string) => (await call(EDITOR, `/evals/sets/${id}`)).body.data.cases as { id: string; input: string; expectedOutput?: string }[];

test("PATCH 一条：只改这一条，其余不动；id 不变；返回改好的用例", async () => {
  const set = await newSet(5);
  const target = set.data.cases[2];
  const r = await call(EDITOR, `/evals/sets/${set.id}/cases/${target.id}`, "PATCH", { input: "改过的问题", expectedOutput: "改过的答案" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.case.id, target.id);
  assert.equal(r.body.case.input, "改过的问题");
  const after = await casesOf(set.id);
  assert.equal(after.length, 5);
  assert.equal(after[2].input, "改过的问题");
  assert.deepEqual(after.filter((_, i) => i !== 2).map((c) => c.input), ["问题 0", "问题 1", "问题 3", "问题 4"]);
});

test("DELETE 一条：只删这一条；不存在的用例 404；输入为空 400；只读的人 403", async () => {
  const set = await newSet(3);
  const [a, b] = set.data.cases;
  assert.equal((await call(EDITOR, `/evals/sets/${set.id}/cases/${a.id}`, "DELETE")).status, 200);
  assert.deepEqual((await casesOf(set.id)).map((c) => c.id), [b.id, set.data.cases[2].id]);
  assert.equal((await call(EDITOR, `/evals/sets/${set.id}/cases/${a.id}`, "DELETE")).status, 404);
  assert.equal((await call(EDITOR, `/evals/sets/${set.id}/cases/${a.id}`, "PATCH", { input: "x" })).status, 404);
  assert.equal((await call(EDITOR, `/evals/sets/${set.id}/cases/${b.id}`, "PATCH", { input: "" })).status, 400);
  assert.equal((await call(VIEWER, `/evals/sets/${set.id}/cases/${b.id}`, "PATCH", { input: "y" })).status, 403);
  assert.equal((await call(VIEWER, `/evals/sets/${set.id}/cases/${b.id}`, "DELETE")).status, 403);
});

test("并发：同时改 20 条不同的用例、同时删 5 条、同时追加 3 条——全部生效，互不覆盖", async () => {
  const set = await newSet(30);
  const ids = set.data.cases.map((c) => c.id);
  await Promise.all([
    ...ids.slice(0, 20).map((id, i) => call(EDITOR, `/evals/sets/${set.id}/cases/${id}`, "PATCH", { input: `并发改 ${i}` })),
    ...ids.slice(25, 30).map((id) => call(EDITOR, `/evals/sets/${set.id}/cases/${id}`, "DELETE")),
    ...[1, 2, 3].map((n) => call(EDITOR, `/evals/sets/${set.id}/cases`, "POST", { cases: [{ input: `并发加 ${n}` }] })),
  ]);
  const after = await casesOf(set.id);
  assert.equal(after.length, 30 - 5 + 3);
  for (let i = 0; i < 20; i++) assert.equal(after.find((c) => c.id === ids[i])?.input, `并发改 ${i}`);
  for (const id of ids.slice(25)) assert.ok(!after.some((c) => c.id === id));
  assert.deepEqual(after.filter((c) => c.input.startsWith("并发加")).map((c) => c.input).sort(), ["并发加 1", "并发加 2", "并发加 3"]);
});

test("重复题（稳定性 M21）：加一条已有的题 409 并说是第几条；导入时跳过重复（含批内重复）并返回跳过几条；全角 / 大小写 / 句末标点 / 多余空白算同一题", async () => {
  const set = await newSet(2); // 问题 0、问题 1
  const one = await call(EDITOR, `/evals/sets/${set.id}/cases`, "POST", { cases: [{ input: "  问题 1？ ", expectedOutput: "别的答案" }] });
  assert.equal(one.status, 409, JSON.stringify(one.body));
  assert.equal(one.body.code, "duplicate_case");
  assert.match(one.body.error, /第 2 条/);
  const batch = await call(EDITOR, `/evals/sets/${set.id}/cases`, "POST", { cases: [{ input: "问题 0" }, { input: "新题 A" }, { input: "新题 Ａ。" }, { input: "新题 B" }] });
  assert.equal(batch.status, 200, JSON.stringify(batch.body));
  assert.equal(batch.body.added, 2);
  assert.equal(batch.body.skipped, 2);
  assert.deepEqual(batch.body.data.cases.map((c: any) => c.input), ["问题 0", "问题 1", "新题 A", "新题 B"]);
  // 全部重复：不报错，added 0（界面提示「都已经在评估集里」）
  const allDup = await call(EDITOR, `/evals/sets/${set.id}/cases`, "POST", { cases: [{ input: "新题 A" }, { input: "新题 B" }] });
  assert.equal(allDup.status, 200);
  assert.equal(allDup.body.added, 0);
  assert.equal(allDup.body.skipped, 2);
  assert.equal((await call(EDITOR, `/evals/sets/${set.id}`)).body.data.cases.length, 4);
  // 不同的题照常加
  const ok = await call(EDITOR, `/evals/sets/${set.id}/cases`, "POST", { cases: [{ input: "问题 10" }] });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.added, 1);
});

test("重复题（稳定性 M21 复测）：新建评估集时给的题里有重复，只留第一条并返回跳过几条", async () => {
  const r = await call(EDITOR, "/evals/sets", "POST", { name: "建集去重 " + Math.random(), cases: [{ input: "1 加 1 等于几？" }, { input: "１ 加 1  等于几" }, { input: "把你好翻成英文" }] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual(r.body.data.cases.map((c: { input: string }) => c.input), ["1 加 1 等于几？", "把你好翻成英文"]);
  assert.equal(r.body.added, 2);
  assert.equal(r.body.skipped, 1);
});
