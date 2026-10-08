import test from "node:test";
import assert from "node:assert/strict";
const registry = await import("../server/engine/registry");
const { acquireHarness, closeSessionHarness, closeAllHarnesses, _registrySize, _setIdleMsForTests } =
  registry;

const ctx = { workspaceId: "ws_reg", userId: "u", role: "owner" } as any;

/** 假 harness：只关心 close 有没有被调、调了几次。 */
function fakeBuild(log: string[], tag = "h") {
  let n = 0;
  return async () => {
    n++;
    const name = `${tag}${n}`;
    log.push("build:" + name);
    return {
      harness: { name, async close() { log.push("close:" + name); } } as any,
      configHash: "hash-" + n,
      mcpConnections: [{ async close() { log.push("mcp-close:" + name); } }],
    };
  };
}

test.afterEach(async () => {
  await closeAllHarnesses();
  _setIdleMsForTests(undefined);
});

test("同一会话两次 acquire 复用同一实例，build 只调一次；release 后实例仍在表里", async () => {
  const log: string[] = [];
  const build = fakeBuild(log);
  const a = await acquireHarness(ctx, "s1", build);
  const b = await acquireHarness(ctx, "s1", build);
  assert.equal(a.entry.harness, b.entry.harness);
  assert.deepEqual(log, ["build:h1"]);
  a.release();
  b.release();
  assert.equal(_registrySize(), 1, "refs 归零只是进入空闲，不立刻 close");
  assert.deepEqual(log, ["build:h1"]);
});

test("并发 acquire 同一会话共享同一个 build 结果", async () => {
  const log: string[] = [];
  const build = fakeBuild(log);
  const [a, b] = await Promise.all([acquireHarness(ctx, "s2", build), acquireHarness(ctx, "s2", build)]);
  assert.equal(a.entry.harness, b.entry.harness);
  assert.deepEqual(log, ["build:h1"]);
  a.release(); b.release();
});

test("不同会话、不同工作空间各自一个实例", async () => {
  const log: string[] = [];
  const build = fakeBuild(log);
  const a = await acquireHarness(ctx, "s3", build);
  const b = await acquireHarness(ctx, "s4", build);
  const c = await acquireHarness({ ...ctx, workspaceId: "ws_other" }, "s3", build);
  assert.notEqual(a.entry.harness, b.entry.harness);
  assert.notEqual(a.entry.harness, c.entry.harness);
  assert.equal(_registrySize(), 3);
  a.release(); b.release(); c.release();
});

test("refs 归零且空闲超时后 close harness 与 MCP 连接；之后再 acquire 会重新 build", async () => {
  _setIdleMsForTests(20);
  const log: string[] = [];
  const build = fakeBuild(log);
  const a = await acquireHarness(ctx, "s5", build);
  a.release();
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(log, ["build:h1", "close:h1", "mcp-close:h1"]);
  assert.equal(_registrySize(), 0);
  const b = await acquireHarness(ctx, "s5", build);
  assert.equal(log.at(-1), "build:h2");
  b.release();
});

test("空闲计时中再次 acquire 会取消淘汰，实例不会被 close", async () => {
  _setIdleMsForTests(30);
  const log: string[] = [];
  const build = fakeBuild(log);
  const a = await acquireHarness(ctx, "s6", build);
  a.release();
  await new Promise((r) => setTimeout(r, 10));
  const b = await acquireHarness(ctx, "s6", build);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(log, ["build:h1"], "持有期间不应 close");
  assert.equal(b.entry.harness, a.entry.harness);
  b.release();
});

test("closeSessionHarness 立刻 close 并从表中移除；对不存在的会话是 no-op", async () => {
  const log: string[] = [];
  const build = fakeBuild(log);
  const a = await acquireHarness(ctx, "s7", build);
  a.release();
  await closeSessionHarness(ctx.workspaceId, "s7");
  assert.deepEqual(log, ["build:h1", "close:h1", "mcp-close:h1"]);
  assert.equal(_registrySize(), 0);
  await closeSessionHarness(ctx.workspaceId, "s7");
  assert.equal(_registrySize(), 0);
});

test("close 失败只记日志，不抛出，实例仍从表中移除", async () => {
  const build = async () => ({
    harness: { async close() { throw new Error("boom"); } } as any,
    configHash: "x",
    mcpConnections: [],
  });
  const a = await acquireHarness(ctx, "s8", build);
  a.release();
  const origWarn = console.warn;
  const warned: string[] = [];
  console.warn = (m: any) => { warned.push(String(m)); };
  try {
    await closeSessionHarness(ctx.workspaceId, "s8");
  } finally {
    console.warn = origWarn;
  }
  assert.equal(_registrySize(), 0);
  assert.ok(warned.some((w) => w.includes("boom")));
});

test("build 抛错时不留下半个条目，下一次 acquire 会重试 build", async () => {
  let n = 0;
  const build = async () => {
    n++;
    if (n === 1) throw new Error("first build fails");
    return { harness: { async close() {} } as any, configHash: "x", mcpConnections: [] };
  };
  await assert.rejects(acquireHarness(ctx, "s9", build), /first build fails/);
  assert.equal(_registrySize(), 0);
  const a = await acquireHarness(ctx, "s9", build);
  assert.equal(n, 2);
  a.release();
});

test("closeAllHarnesses 关闭全部实例", async () => {
  const log: string[] = [];
  const build = fakeBuild(log);
  (await acquireHarness(ctx, "s10", build)).release();
  (await acquireHarness(ctx, "s11", build)).release();
  await closeAllHarnesses();
  assert.equal(_registrySize(), 0);
  assert.equal(log.filter((l) => l.startsWith("close:")).length, 2);
});

test("I3：关闭进行中再次 acquire，要等旧实例真正关完再 build（不会建在正在关闭的 Session 上）", async () => {
  const log: string[] = [];
  let n = 0;
  const build = async () => {
    n++;
    const name = "h" + n;
    log.push("build:" + name);
    return {
      harness: { name, async close() { log.push("closing:" + name); await new Promise((r) => setTimeout(r, 40)); log.push("closed:" + name); } } as any,
      configHash: "x",
      mcpConnections: [],
    };
  };
  const a = await acquireHarness(ctx, "s12", build);
  a.release();
  const closing = closeSessionHarness(ctx.workspaceId, "s12");
  const b = await acquireHarness(ctx, "s12", build);
  await closing;
  assert.deepEqual(log, ["build:h1", "closing:h1", "closed:h1", "build:h2"], "新实例必须在旧实例关完之后才 build");
  assert.equal((b.entry.harness as any).name, "h2");
  b.release();
});

test("M1：acquire 等待 build 期间实例被关闭，拿到的必须是重新 build 的活实例", async () => {
  let n = 0;
  const build = async () => {
    n++;
    await new Promise((r) => setTimeout(r, 20));
    return { harness: { name: "h" + n, async close() {} } as any, configHash: "x", mcpConnections: [] };
  };
  const first = acquireHarness(ctx, "s13", build);
  await new Promise((r) => setTimeout(r, 5));
  const closing = closeSessionHarness(ctx.workspaceId, "s13");
  const a = await first;
  await closing;
  assert.equal(a.entry.closing, false, "不能把一个已关闭的实例发给调用方");
  a.release();
});
