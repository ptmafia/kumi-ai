/**
 * pi-durable 会话所有权租约 + fencing（迁移基础批 B1，docs/superpowers/plans/2026-10-13-pi-durable-migration.md §5.1）。
 * 一个进程里用不同的 instance id 模拟多个实例：每个"实例"有自己的 DurableDbStorage（各自的内存态），共用一个库。
 * TEST_DB 选 sqlite / pg。
 */
import { describe, it, after, test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, countRows } from "./helpers/db.ts";

await setupTestDb("durable-ownership");
after(async () => {
  await teardownTestDb();
});

const { id } = await import("../server/store");
const { DurableDbStorage, SessionFencedError } = await import("../server/engine/durable/storage");
const own = await import("../server/engine/durable/ownership");
const { registerStorageConformance } = await import("@earendil-works/pi-durable/testing");
const { BACKGROUND_CONTEXT } = await import("@earendil-works/chord/context");
import type { StorageWrite } from "@earendil-works/pi-durable";

const cc = BACKGROUND_CONTEXT;
const workspaceId = "ws_durable_owner";
await seedWorkspace({ workspaceId, userId: "u_durable_owner", name: "Durable Owner" });

const A = "inst-a";
const B = "inst-b";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let convSeq = 0;
/** 一次最小的合法提交：新建一个会话（conversation id 全局递增，两个实例回放后也不冲突） */
const write = (): StorageWrite[] => [{ type: "conversation", value: { id: ++convSeq } } as never];
const newSession = async () => {
  const address = { workspaceId, sessionId: id("own") };
  await (await DurableDbStorage.create(address)).close(cc);
  return address;
};
const okLease = (r: Awaited<ReturnType<typeof own.acquireSession>>) => {
  assert.ok(r.ok, "应取得所有权");
  return r.lease;
};

beforeEach(() => own._resetHeldLeasesForTests());

test("首次 acquire 拿到第 1 代；别人的租约有效时另一实例拿不到", async () => {
  const { sessionId } = await newSession();
  const a = await own.acquireSession(sessionId, { instance: A });
  assert.ok(a.ok);
  assert.equal(a.lease.epoch, 1);
  assert.equal(a.previous, null);
  const b = await own.acquireSession(sessionId, { instance: B });
  assert.equal(b.ok, false);
  assert.deepEqual(!b.ok && { o: b.heldBy.ownerInstance, e: b.heldBy.epoch }, { o: A, e: 1 });
  assert.deepEqual(own.heldLeases(A).map((l) => l.sessionId), [sessionId]);
  assert.deepEqual(own.heldLeases(B), []);
});

test("两个实例同开一个会话：只有持租约的能提交，另一个被 fencing 拒绝且不落库、内存不变", async () => {
  const address = await newSession();
  const lease = okLease(await own.acquireSession(address.sessionId, { instance: A }));
  assert.equal((await own.acquireSession(address.sessionId, { instance: B })).ok, false);
  const sa = await DurableDbStorage.open(address, { fence: lease });
  // B 没拿到租约，只能拿一个不成立的凭据（自称第 1 代所有者）
  const sb = await DurableDbStorage.open(address, { fence: { ownerInstance: B, epoch: lease.epoch } });
  const [ra, rb] = await Promise.allSettled([sa.commit(write(), cc), sb.commit(write(), cc)]);
  assert.equal(ra.status, "fulfilled");
  assert.equal(rb.status, "rejected");
  assert.ok(rb.status === "rejected" && rb.reason instanceof SessionFencedError);
  assert.equal(sb.lastSeq, 0, "被拒的提交不进内存");
  assert.ok(sb.fencedError, "存储已毒化");
  assert.equal(await countRows("session_commits", { sessionId: address.sessionId }), 1);
  // A 继续提交不受影响
  await sa.commit(write(), cc);
  assert.equal(await countRows("session_commits", { sessionId: address.sessionId }), 2);
  await sa.close(cc);
  await sb.close(cc);
});

test("租约过期后被另一实例接管（epoch + 1），旧所有者的下一次提交被拒、此后一直被拒", async () => {
  const address = await newSession();
  const la = okLease(await own.acquireSession(address.sessionId, { instance: A, leaseMs: 150 }));
  const sa = await DurableDbStorage.open(address, { fence: la });
  await sa.commit(write(), cc);
  assert.equal((await own.acquireSession(address.sessionId, { instance: B })).ok, false, "过期前接管不了");

  await sleep(200);
  const rb = await own.acquireSession(address.sessionId, { instance: B, leaseMs: 60_000 });
  assert.ok(rb.ok);
  assert.equal(rb.lease.epoch, la.epoch + 1);
  assert.deepEqual(rb.previous && { o: rb.previous.ownerInstance, e: rb.previous.epoch, x: rb.previous.expired }, { o: A, e: la.epoch, x: true });

  const sb = await DurableDbStorage.open(address, { fence: rb.lease });
  assert.equal(sb.lastSeq, sa.lastSeq, "接管方回放出旧所有者已落库的提交");
  await sb.commit(write(), cc);

  await assert.rejects(sa.commit(write(), cc), (e: unknown) => e instanceof SessionFencedError && e.fence.epoch === la.epoch);
  await assert.rejects(sa.commit(write(), cc), SessionFencedError, "毒化后一直拒绝");
  assert.equal(await countRows("session_commits", { sessionId: address.sessionId }), 2);

  // 旧所有者续租拿不回来
  assert.equal(await own.renewSession(la), null);
  const la2 = okLease(await own.acquireSession(address.sessionId, { instance: B, leaseMs: 60_000 })); // B 自己重新声明：epoch + 1
  assert.equal(la2.epoch, rb.lease.epoch + 1);
  await assert.rejects(sb.commit(write(), cc), SessionFencedError, "同一实例重新声明后，旧存储也失效");
  await sa.close(cc);
  await sb.close(cc);
});

test("renewHeldLeases：续本进程持有的租约；被接管的回调 onLost 并移出登记", async (t) => {
  const s1 = (await newSession()).sessionId;
  const s2 = (await newSession()).sessionId;
  // 租约按 Date.now() 计时：用假时钟推进，不依赖墙钟余量（机器忙时 sleep(100) 后续租可能已超过 150ms 租期）
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const lost: string[] = [];
  const onLost = (l: { sessionId: string }) => lost.push(l.sessionId);
  okLease(await own.acquireSession(s1, { instance: A, leaseMs: 150, onLost }));
  okLease(await own.acquireSession(s2, { instance: A, leaseMs: 150, onLost }));
  t.mock.timers.tick(100);
  assert.deepEqual(await own.renewHeldLeases(A).then((r) => ({ renewed: r.renewed, lost: r.lost.length })), { renewed: 2, lost: 0 });
  t.mock.timers.tick(100);
  // 续过租：距首次 acquire 已 200ms > 150ms，但仍未过期
  assert.equal((await own.acquireSession(s1, { instance: B })).ok, false, "续租后别人仍接管不了");
  await own.takeoverSession(s2, { instance: B }); // B 强行接管 s2
  const r = await own.renewHeldLeases(A);
  assert.equal(r.renewed, 1);
  assert.deepEqual(r.lost.map((l) => l.sessionId), [s2]);
  assert.deepEqual(lost, [s2]);
  assert.deepEqual(own.heldLeases(A).map((l) => l.sessionId), [s1]);
});

test("release 后另一实例立即可拿；epoch 不回退（行保留）", async () => {
  const address = await newSession();
  const la = okLease(await own.acquireSession(address.sessionId, { instance: A }));
  const sa = await DurableDbStorage.open(address, { fence: la });
  assert.equal(await own.releaseSession(la), true);
  assert.deepEqual(own.heldLeases(A), []);
  const lb = okLease(await own.acquireSession(address.sessionId, { instance: B }));
  assert.equal(lb.epoch, 2);
  await assert.rejects(sa.commit(write(), cc), SessionFencedError, "释放后旧存储不能再写");
  assert.equal(await own.releaseSession(la), false, "旧一代释放不了新所有者的租约");
  assert.equal((await own.sessionOwner(address.sessionId))?.ownerInstance, B);
  await sa.close(cc);
});

test("takeover 不等租约过期就接管，现任被 fencing", async () => {
  const address = await newSession();
  const la = okLease(await own.acquireSession(address.sessionId, { instance: A }));
  const sa = await DurableDbStorage.open(address, { fence: la });
  await sa.commit(write(), cc);
  const t = await own.takeoverSession(address.sessionId, { instance: B });
  assert.equal(t.lease.epoch, 2);
  assert.equal(t.previous?.expired, false);
  await assert.rejects(sa.commit(write(), cc), SessionFencedError);
  await sa.close(cc);
});

test("两个实例同时 acquire 一个新会话：恰好一个成功", async () => {
  for (let i = 0; i < 5; i++) {
    const { sessionId } = await newSession();
    const rs = await Promise.all([own.acquireSession(sessionId, { instance: A }), own.acquireSession(sessionId, { instance: B })]);
    assert.equal(rs.filter((r) => r.ok).length, 1, "恰好一个拿到");
    assert.equal((await own.sessionOwner(sessionId))?.epoch, 1);
  }
});

test("instance.ts 心跳续本实例的会话租约", async () => {
  const inst = await import("../server/engine/instance");
  const { sessionId } = await newSession();
  const opts = inst.sessionLeaseOptions();
  assert.equal(opts.instance, inst.INSTANCE_ID);
  assert.ok(opts.leaseMs! >= inst.INSTANCE_STALE_MS);
  const l = okLease(await own.acquireSession(sessionId, { ...opts, leaseMs: 1000 }));
  await sleep(20);
  assert.deepEqual(await inst.heartbeatSessionLeases(), { renewed: 1, lost: 0 });
  // 心跳续租用 acquire 时登记的时长
  const after = await own.sessionOwner(sessionId);
  assert.ok(after!.leaseUntil > l.leaseUntil && after!.leaseUntil - Date.now() <= 1000);
});

test("提交延迟：fencing 多一条条件 UPDATE（同一事务）", async (t) => {
  const N = 60;
  const time = async (fenced: boolean) => {
    const address = await newSession();
    const lease = fenced ? okLease(await own.acquireSession(address.sessionId, { instance: A })) : undefined;
    const s = await DurableDbStorage.open(address, { fence: lease });
    await s.commit(write(), cc); // 预热
    const t0 = performance.now();
    for (let i = 0; i < N; i++) await s.commit(write(), cc);
    const per = (performance.now() - t0) / N;
    await s.close(cc);
    return per;
  };
  const plain = await time(false);
  const fenced = await time(true);
  t.diagnostic(`${process.env.TEST_DB || "sqlite"} 每次提交：无 fencing ${plain.toFixed(2)}ms，有 fencing ${fenced.toFixed(2)}ms`);
  assert.ok(fenced < 250, "单次提交远低于 settings.progress 的 250ms 提交间隔");
});

// 上游 Storage 一致性套件：带 fence 的存储语义不变（expect 垫片与 durable-spike.test.ts 相同）
/** 上游一致性套件用 Vitest/Jest 风格的 expect；这里用 node:assert 实现它用到的那几个匹配器 */
function stripUndefined(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stripUndefined);
  if (v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype)
    return Object.fromEntries(Object.entries(v as object).filter(([, x]) => x !== undefined).map(([k, x]) => [k, stripUndefined(x)]));
  return v;
}
function matchObject(actual: unknown, expected: unknown): void {
  if (expected && typeof expected === "object" && !Array.isArray(expected)) {
    assert.ok(actual && typeof actual === "object", `期望对象，实际 ${JSON.stringify(actual)}`);
    for (const [k, v] of Object.entries(expected)) matchObject((actual as Record<string, unknown>)[k], v);
  } else if (Array.isArray(expected)) {
    assert.ok(Array.isArray(actual) && actual.length === expected.length, `数组长度不同：${JSON.stringify(actual)}`);
    expected.forEach((v, i) => matchObject((actual as unknown[])[i], v));
  } else assert.deepStrictEqual(actual, expected);
}
const expect = (actual: unknown, message?: string) => ({
  toBe: (expected: unknown) => assert.strictEqual(actual, expected, message),
  toBeGreaterThan: (expected: number) => assert.ok((actual as number) > expected, message ?? `${actual} > ${expected}`),
  toEqual: (expected: unknown) => assert.deepStrictEqual(stripUndefined(actual), stripUndefined(expected), message),
  toMatchObject: (expected: unknown) => matchObject(actual, expected),
  toBeTruthy: () => assert.ok(actual, message),
  rejects: {
    toThrow: async (expected?: string | RegExp) => {
      await assert.rejects(actual as Promise<unknown>, (e: unknown) => {
        const msg = e instanceof Error ? e.message : String(e);
        if (expected === undefined) return true;
        return typeof expected === "string" ? msg.includes(expected) : expected.test(msg);
      });
    },
  },
});

registerStorageConformance(
  { describe, it, expect },
  `DurableDbStorage + fence 一致性（${process.env.TEST_DB || "sqlite"}）`,
  async (use) => {
    const address = await newSession();
    const lease = okLease(await own.acquireSession(address.sessionId, { instance: A }));
    const storage = await DurableDbStorage.open(address, { fence: lease });
    try {
      await use(storage);
    } finally {
      await storage.close(cc);
    }
  },
);
