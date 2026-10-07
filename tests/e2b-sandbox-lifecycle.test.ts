/**
 * B5：内置 E2B 沙箱的生命周期——
 *   (a) 池里的沙箱已被 E2B 回收时，acquire 换一个新的，而不是把死沙箱交出去；release / 文件操作也给 E2B 侧续期；
 *   (b) 会话的沙箱 id 落库（session_sandboxes），任何实例都能 Sandbox.connect 回同一个沙箱；
 *       停机（closeAllE2bSandboxes）只释放本地句柄、不 kill 已落库的会话沙箱（由 E2B 空闲超时回收）；
 *       预览沙箱照旧 kill；删除会话时 kill 沙箱并删掉记录。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, updateRows, findRows, insertRow } from "./helpers/db.ts";

await setupTestDb("e2b-lifecycle");
after(async () => {
  await teardownTestDb();
});
const { encrypt, now } = await import("../server/store");
const { E2bSandboxPool } = await import("../server/studio/e2b-env");
const sandboxMod = await import("../server/studio/sandbox");
const { _setE2bBackendForTests, _resetE2bPoolsForTests, openSandboxFor, openPreviewSandbox, closeAllE2bSandboxes, destroySessionSandbox } = sandboxMod;
const { fakeE2bBackend } = await import("./helpers/fake-e2b");
const { BACKGROUND_CONTEXT } = await import("@earendil-works/pi-agent-core");
import type { Context } from "../server/store";

const { ctx, workspaceId } = await seedWorkspace({ workspaceId: "ws_e2b_life" });
const cc = BACKGROUND_CONTEXT;
async function useE2b(template = "base") {
  await updateRows("workspaces", { id: workspaceId }, {
    settings: JSON.stringify({ sandboxMode: "e2b", e2bTemplate: template }),
    secret: encrypt("e2b-key"),
  });
}
async function makeSession(): Promise<string> {
  const id = "s_life_" + Math.random().toString(36).slice(2, 8);
  await insertRow("sessions", { id, workspaceId, agentId: "a", name: "s", createdAt: now(), updatedAt: now() });
  return id;
}

test("池里的沙箱已被 E2B 回收（续期报 not found）：acquire 丢掉它并新建", async () => {
  const backend = fakeE2bBackend();
  const pool = new E2bSandboxPool(backend, { template: "base", idleMs: 60_000 });
  const a = await pool.acquire("ws/x");
  await backend.created[0].kill(); // E2B 侧已销毁
  const b = await pool.acquire("ws/x");
  assert.notEqual(b.sandboxId, a.sandboxId);
  assert.equal(backend.created.length, 2);
  await pool.closeAll();
});

test("release 与文件操作也给 E2B 侧续期", async () => {
  const backend = fakeE2bBackend();
  const pool = new E2bSandboxPool(backend, { template: "base", idleMs: 60_000, refreshEveryMs: 0 });
  const env = await pool.acquire("ws/y");
  const sb = backend.created[0];
  const n0 = sb.timeoutCalls.length;
  await env.writeFile("a.txt", "hi", cc);
  await new Promise((r) => setImmediate(r));
  assert.ok(sb.timeoutCalls.length > n0, "文件操作应续期");
  const n1 = sb.timeoutCalls.length;
  await env.close();
  assert.ok(sb.timeoutCalls.length > n1, "release 应续期");
  await pool.closeAll();
});

test("会话沙箱 id 落库；停机只释放句柄不 kill；之后（任意实例）重连回同一个沙箱，文件还在", async () => {
  await useE2b();
  const backend = fakeE2bBackend();
  _setE2bBackendForTests(() => backend);
  try {
    const sessionId = await makeSession();
    const env = await openSandboxFor(ctx, sessionId);
    assert.ok((await env.writeFile("keep.txt", "still here", cc)).ok);
    const rows = await findRows("session_sandboxes", { sessionId });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].sandboxId, backend.created[0].sandboxId);
    await env.close();

    await closeAllE2bSandboxes(); // 部署 / 重启
    assert.equal(backend.created[0].killed, false, "停机不 kill 已落库的会话沙箱");

    const again = await openSandboxFor(ctx, sessionId);
    assert.equal(backend.created.length, 1, "应重连而不是新建");
    const r = await again.readTextFile("keep.txt", cc);
    assert.ok(r.ok && r.value === "still here");
    await again.close();
  } finally {
    _setE2bBackendForTests(undefined);
    await _resetE2bPoolsForTests();
  }
});

test("落库的沙箱已经没了（E2B 空闲回收）：重连失败就新建并更新记录", async () => {
  await useE2b();
  const backend = fakeE2bBackend();
  _setE2bBackendForTests(() => backend);
  try {
    const sessionId = await makeSession();
    const env = await openSandboxFor(ctx, sessionId);
    await env.close();
    await closeAllE2bSandboxes();
    await backend.created[0].kill();
    const again = await openSandboxFor(ctx, sessionId);
    assert.equal(backend.created.length, 2);
    assert.equal((await findRows("session_sandboxes", { sessionId }))[0].sandboxId, (again as any).sandboxId);
    await again.close();
  } finally {
    _setE2bBackendForTests(undefined);
    await _resetE2bPoolsForTests();
  }
});

test("模板换了：不重连旧模板的沙箱", async () => {
  await useE2b("base");
  const backend = fakeE2bBackend();
  _setE2bBackendForTests(() => backend);
  try {
    const sessionId = await makeSession();
    await (await openSandboxFor(ctx, sessionId)).close();
    await closeAllE2bSandboxes();
    await useE2b("other-template");
    await (await openSandboxFor(ctx, sessionId)).close();
    assert.equal(backend.created.length, 2);
  } finally {
    _setE2bBackendForTests(undefined);
    await _resetE2bPoolsForTests();
    await useE2b();
  }
});

test("停机时预览沙箱照旧 kill（无法跨实例重连）", async () => {
  await useE2b();
  const backend = fakeE2bBackend();
  _setE2bBackendForTests(() => backend);
  try {
    await openPreviewSandbox(ctx, "asset-1");
    await closeAllE2bSandboxes();
    assert.equal(backend.created[0].killed, true);
  } finally {
    _setE2bBackendForTests(undefined);
    await _resetE2bPoolsForTests();
  }
});

test("删除会话：kill 它的沙箱（本实例开着的或只在库里的）并删掉记录", async () => {
  await useE2b();
  const backend = fakeE2bBackend();
  _setE2bBackendForTests(() => backend);
  try {
    const s1 = await makeSession();
    await (await openSandboxFor(ctx, s1)).close();
    await destroySessionSandbox(ctx, s1);
    assert.equal(backend.created[0].killed, true);
    assert.equal((await findRows("session_sandboxes", { sessionId: s1 })).length, 0);

    const s2 = await makeSession();
    await (await openSandboxFor(ctx, s2)).close();
    await closeAllE2bSandboxes(); // 只在库里，本实例没有句柄
    await destroySessionSandbox(ctx, s2);
    assert.equal(backend.created[1].killed, true);
    assert.equal((await findRows("session_sandboxes", { sessionId: s2 })).length, 0);
  } finally {
    _setE2bBackendForTests(undefined);
    await _resetE2bPoolsForTests();
  }
});
